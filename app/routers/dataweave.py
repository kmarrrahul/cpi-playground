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
    transform_script: str
    input_payload: str | None = None
    input_format: str = "JSON"
    inputs: list[dict] | None = None

@router.post("/transform")
async def run_transform(req: TransformRequest):
    """
    Executes a DataWeave transformation using the local `dw` CLI.
    """
    return execute_dw_transform_internal(req.transform_script, req.inputs, req.input_payload, req.input_format)

def execute_dw_transform_internal(transform_script: str, inputs: list[dict] | None = None, input_payload: str | None = None, input_format: str = "JSON") -> dict:
    dw_path = shutil.which("dw")
    if not dw_path:
        return {"error": "DataWeave CLI (dw) not found on the system."}

    # Create temporary files for input and script
    with tempfile.TemporaryDirectory() as tmpdir:
        cmd = [dw_path, "run"]
        
        if inputs:
            for inp in inputs:
                ext = (inp.get("format") or "json").lower()
                if ext not in ["json", "xml", "csv", "txt"]:
                    ext = "json"
                input_path = os.path.join(tmpdir, f"input_{inp['id']}.{ext}")
                with open(input_path, "w", encoding="utf-8") as f:
                    f.write(inp.get("content", ""))
                cmd.extend(["-i", f"{inp['id']}={input_path}"])
        else:
            ext = input_format.lower()
            if ext not in ["json", "xml", "csv", "txt"]:
                ext = "json"
            input_path = os.path.join(tmpdir, f"input.{ext}")
            with open(input_path, "w", encoding="utf-8") as f:
                f.write(input_payload or "")
            cmd.extend(["-i", f"payload={input_path}"])
            
        script_path = os.path.join(tmpdir, "script.dwl")
        with open(script_path, "w", encoding="utf-8") as f:
            f.write(transform_script)

        cmd.extend(["-f", script_path])
        env = os.environ.copy()

        try:
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=10, env=env)
            
            import re
            def strip_ansi(s):
                return re.sub(r'\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])', '', s)
            
            if result.returncode != 0:
                error_msg = strip_ansi(result.stderr.strip() or result.stdout.strip())
                return {"error": f"Execution failed (Code {result.returncode}):\n{error_msg}"}
            
            out = result.stdout.strip()
            err = strip_ansi(result.stderr.strip())
            
            # Filter out GraalVM / Unsafe warnings and DW home directory warnings
            def is_junk_warning(line):
                return "sun.misc.Unsafe" in line or "WARNING:" in line or "Weave Home Directory" in line
                
            clean_err = "\n".join([line for line in err.split('\n') if line and not is_junk_warning(line)]).strip()

            final_output = out
            if clean_err:
                final_output = f"{clean_err}\n\n{out}"

            return {"output": final_output}

        except subprocess.TimeoutExpired:
            return {"error": "Execution timed out (10 seconds max)."}
        except Exception as e:
            logger.exception("Error executing dw CLI")
            return {"error": str(e)}
