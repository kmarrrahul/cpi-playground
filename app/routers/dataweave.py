import os
import shutil
import tempfile
import subprocess
import logging
from pydantic import BaseModel
from fastapi import APIRouter

logger = logging.getLogger(__name__)

router = APIRouter()

class TransformRequest(BaseModel):
    input_payload: str
    transform_script: str
    input_format: str = "JSON"

@router.post("/transform")
async def run_transform(req: TransformRequest):
    """
    Executes a DataWeave transformation using the local `dw` CLI.
    """
    return execute_dw_transform_internal(req.input_payload, req.transform_script, req.input_format)

def execute_dw_transform_internal(input_payload: str, transform_script: str, input_format: str) -> dict:
    dw_path = shutil.which("dw")
    if not dw_path:
        # Fallback to hardcoded paths if not in PATH
        if os.path.exists("/usr/local/bin/dw"):
            dw_path = "/usr/local/bin/dw"
        elif os.path.exists("/home/codespace/.local/bin/dw"):
            dw_path = "/home/codespace/.local/bin/dw"
        else:
            return {"error": "DataWeave CLI (dw) not found on the system."}

    # Create temporary files for input and script
    with tempfile.TemporaryDirectory() as tmpdir:
        ext = input_format.lower()
        if ext not in ["json", "xml", "csv", "txt"]:
            ext = "json"
        input_path = os.path.join(tmpdir, f"input.{ext}")
        script_path = os.path.join(tmpdir, "script.dwl")

        with open(input_path, "w", encoding="utf-8") as f:
            f.write(input_payload)
            
        with open(script_path, "w", encoding="utf-8") as f:
            f.write(transform_script)

        # Build the command: dw run -i payload=input.json -f script.dwl
        cmd = [dw_path, "run", "-i", f"payload={input_path}", "-f", script_path]

        # Pass DW_HOME explicitly
        env = os.environ.copy()
        env["DW_HOME"] = "/opt/dw-cli" if os.path.exists("/opt/dw-cli") else "/home/codespace/.local/bin"

        try:
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=10, env=env)
            
            if result.returncode != 0:
                error_msg = result.stderr.strip() or result.stdout.strip()
                return {"error": f"Execution failed (Code {result.returncode}):\n{error_msg}"}
            
            out = result.stdout.strip()
            err = result.stderr.strip()
            
            # Filter out GraalVM / Unsafe warnings
            clean_err = "\n".join([line for line in err.split('\n') if "sun.misc.Unsafe" not in line and "WARNING:" not in line]).strip()

            final_output = out
            if clean_err:
                final_output = f"{clean_err}\n\n{out}"

            return {"output": final_output}

        except subprocess.TimeoutExpired:
            return {"error": "Execution timed out (10 seconds max)."}
        except Exception as e:
            logger.exception("Error executing dw CLI")
            return {"error": str(e)}
