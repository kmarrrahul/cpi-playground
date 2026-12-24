import asyncio
import json
import os
import secrets
import shutil
import ssl
import subprocess
import tempfile
import threading
import uuid
from pathlib import Path
from typing import Any, Literal, get_args
from urllib.parse import urlsplit
from xml.etree import ElementTree

import httpx
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, ValidationError

router = APIRouter(prefix="/api/cpi")
_MAX_REQUEST = 1024 * 1024
_MAX_RESULT = 2 * 1024 * 1024
_RUN_SLOTS = asyncio.Semaphore(2)
_RUNNER_DIR = Path(__file__).resolve().parents[2] / "runner"
_LOOPBACK_NAMES = ("localhost", "127.0.0.1", "::1")
DataFormat = Literal["JSON", "JAVA", "XML", "TXT"]
_DATA_FORMATS = get_args(DataFormat)


class TransformInput(BaseModel):
    id: str
    role: Literal["payload", "headers", "exchangeProperties", "xsltParam"] | None = None
    format: DataFormat = "JSON"
    content: str = ""
    formats: dict[str, DataFormat] = Field(default_factory=dict)


class UdfInvocation(BaseModel):
    function: str = Field(min_length=1, max_length=256)
    args: list[Any] = Field(default_factory=list, max_length=32)
    output_names: list[str] = Field(default_factory=list, max_length=32)


class TransformRequest(BaseModel):
    transformation_type: Literal["groovy", "xslt"] = "groovy"
    transform_script: str = Field(min_length=1)
    inputs: list[TransformInput] | None = Field(default=None, max_length=65)
    input_payload: str = ""
    input_format: DataFormat | None = None
    output_format: DataFormat | None = None
    udf: UdfInvocation | None = None


def _build_job(req: TransformRequest) -> dict:
    if not req.transform_script.strip():
        raise ValueError("Enter a transformation script.")

    xslt = req.transformation_type == "xslt"
    if xslt and req.udf is not None:
        raise ValueError("UDF execution is only valid for Groovy scripts.")
    output_format = req.output_format or ("XML" if xslt else "JSON")
    if xslt and output_format != "XML":
        raise ValueError("XSLT output format must be XML.")
    inputs = req.inputs if req.inputs is not None else (
        [] if req.udf is not None else [TransformInput(
            id="payload", role="payload", content=req.input_payload,
            format=req.input_format or ("XML" if xslt else "JSON"),
        )]
    )
    job = {
        "language": req.transformation_type, "script": req.transform_script,
        "output_format": output_format,
        "headers": {}, "properties": {}, "parameters": {},
        "header_formats": {}, "property_formats": {},
    }
    if req.udf is not None:
        udf_job: dict[str, Any] = {"function": req.udf.function, "args": req.udf.args}
        if req.udf.output_names:
            udf_job["output_names"] = req.udf.output_names
        job["udf"] = udf_job
    ids, seen_roles = set(), set()
    for item in inputs:
        role = item.role or ("payload" if item.id == "payload" else None)
        if not item.id.strip() or item.id in ids:
            raise ValueError("Input names must be nonempty and unique.")
        ids.add(item.id)
        if role != "xsltParam" and role in seen_roles:
            raise ValueError(f"Only one {role} input is allowed.")
        seen_roles.add(role)

        if item.formats and (xslt or role not in ("headers", "exchangeProperties")):
            raise ValueError("Per-entry formats are only valid for Groovy headers and exchange properties.")
        if role == "payload":
            job["body_format"] = (
                item.format if "format" in item.model_fields_set else None
            ) if req.inputs else req.input_format
            if xslt and (item.format != "XML" or not item.content.strip()):
                raise ValueError("XSLT requires a nonempty XML payload.")
            if item.format == "JAVA":
                if xslt:
                    raise ValueError("XSLT payloads must be XML.")
                try:
                    job["body"] = json.loads(item.content, parse_constant=_reject_constant)
                except (ValueError, RecursionError):
                    raise ValueError("Java payload must contain a valid JSON representation.") from None
            else:
                job["body"] = item.content
        elif xslt and role == "xsltParam":
            if item.format not in ("XML", "TXT"):
                raise ValueError("XSLT parameters must be String (TXT) or XML.")
            job["parameters"][item.id] = {"format": item.format, "value": item.content}
        elif not xslt and role in ("headers", "exchangeProperties"):
            try:
                # Reject NaN and Infinity, which are not JSON values.
                value = json.loads(item.content or "{}", parse_constant=_reject_constant)
            except (ValueError, RecursionError):
                raise ValueError(f"{role} must be a JSON object.") from None
            if item.format not in ("JSON", "JAVA") or not isinstance(value, dict):
                raise ValueError(f"{role} must be a JSON object or Java Map represented as JSON.")
            for name, fmt in item.formats.items():
                if name not in value:
                    raise ValueError(f"{role} format labels must refer to existing entries.")
                if fmt != "JAVA" and not isinstance(value[name], str):
                    raise ValueError(f"{role} entries labeled {fmt} must contain strings.")
                if fmt == "JSON":
                    try:
                        json.loads(value[name], parse_constant=_reject_constant)
                    except (ValueError, RecursionError):
                        raise ValueError(f"{role} entries labeled JSON must contain valid JSON text.") from None
            if role == "headers":
                job["headers"], job["header_formats"] = value, item.formats
            else:
                job["properties"], job["property_formats"] = value, item.formats
        else:
            raise ValueError(f"Input {item.id!r} is not valid for {req.transformation_type}.")
    if "body" not in job:
        if req.udf is None:
            raise ValueError("A payload input is required.")
        job["body"] = ""
        job["body_format"] = None
    return job


def _reject_constant(_):
    raise ValueError("Not a JSON value.")


def _attach_logs(target: dict, source: dict) -> None:
    logs = source.get("logs")
    if isinstance(logs, str) and logs:
        target["logs"] = logs


def _error_result(payload: dict, status: int) -> tuple[dict, int]:
    error_payload = {"error": payload["error"]}
    _attach_logs(error_payload, payload)
    return error_payload, status


def _successful_result(result: dict) -> dict | None:
    if not isinstance(result.get("output"), str):
        return None
    response = {"output": result["output"]}
    if "outputFormat" in result:
        if result["outputFormat"] not in _DATA_FORMATS:
            return None
        response["outputFormat"] = result["outputFormat"]
    for field in ("headers", "exchangeProperties"):
        if field in result:
            if not isinstance(result[field], dict):
                return None
            response[field] = result[field]
    for field in ("headerFormats", "exchangePropertyFormats"):
        if field in result:
            formats = result[field]
            if not isinstance(formats, dict) or any(fmt not in _DATA_FORMATS for fmt in formats.values()):
                return None
            response[field] = formats
    if "logs" in result:
        if not isinstance(result["logs"], str):
            return None
        _attach_logs(response, result)
    return response


def _detect_format(value) -> DataFormat:
    if not isinstance(value, str):
        return "JAVA"
    text = value.strip().removeprefix("\ufeff")
    if text.startswith("<") and "<!DOCTYPE" not in text:
        try:
            ElementTree.fromstring(text)
            return "XML"
        except (ElementTree.ParseError, UnicodeError, LookupError):
            pass
    if text.startswith(("{", "[", '"')):
        try:
            json.loads(text, parse_constant=_reject_constant)
            return "JSON"
        except (ValueError, RecursionError):
            pass
    return "TXT"


def _same_value(before, after) -> bool:
    # Python otherwise treats true and 1 as equal, even inside containers.
    if type(before) is not type(after):
        return False
    if isinstance(before, dict):
        return before.keys() == after.keys() and all(_same_value(value, after[key]) for key, value in before.items())
    if isinstance(before, list):
        return len(before) == len(after) and all(_same_value(a, b) for a, b in zip(before, after))
    return before == after


def _transform_response(result: dict, status: int, job: dict) -> JSONResponse:
    result = dict(result)
    if status != 200:
        if not isinstance(result.get("logs"), str) or not result["logs"]:
            result.pop("logs", None)
        return JSONResponse(result, status_code=status)
    if "logs" in result:
        if not isinstance(result["logs"], str):
            return JSONResponse({"error": "The transformation runner returned an invalid result."}, status_code=422)
        if not result["logs"]:
            result.pop("logs", None)
    if job["language"] == "xslt":
        return JSONResponse({**result, "outputFormat": "XML"})

    output = result["output"]
    if result.get("outputFormat") not in _DATA_FORMATS:
        result.pop("outputFormat", None)
    if "outputFormat" not in result:
        input_format = job["body_format"]
        if input_format and _same_value(job["body"], output):
            result["outputFormat"] = input_format
        else:
            result["outputFormat"] = _detect_format(output)
    for field, labels, inputs, input_formats in (
        ("headers", "headerFormats", "headers", "header_formats"),
        ("exchangeProperties", "exchangePropertyFormats", "properties", "property_formats"),
    ):
        formats = result.get(labels)
        if isinstance(formats, dict) and all(fmt in _DATA_FORMATS for fmt in formats.values()):
            continue
        result.pop(labels, None)
        result[labels] = {
            name: job[input_formats][name]
            if name in job[input_formats] and _same_value(job[inputs][name], value)
            else _detect_format(value)
            for name, value in result.get(field, {}).items()
        }
    return JSONResponse(result)


async def _run_remote(raw: bytearray, url: str) -> tuple[dict, int]:
    token = os.environ.get("CPI_RUNNER_TOKEN", "")
    try:
        target = urlsplit(url)
        loopback = target.scheme == "http" and target.hostname in _LOOPBACK_NAMES
        if not token or not target.hostname or not (target.scheme == "https" or loopback):
            return {"error": "The CPI runner relay requires HTTPS and a configured token."}, 503
        async with httpx.AsyncClient(verify=ssl.create_default_context(), timeout=20, trust_env=False) as client:
            async with client.stream(
                "POST", url, content=bytes(raw),
                headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            ) as response:
                status = response.status_code
                if status in (200, 400, 413, 422, 503, 504):
                    content = bytearray()
                    async for chunk in response.aiter_bytes():
                        if len(content) + len(chunk) > _MAX_RESULT:
                            return {"error": "Transformation output exceeded the size limit."}, 422
                        content.extend(chunk)
                    result = json.loads(content)
                    if isinstance(result, dict) and status == 200:
                        decoded = _successful_result(result)
                        if decoded is not None:
                            return decoded, status
                        return {"error": "The transformation runner returned an invalid result."}, 422
                    if isinstance(result, dict) and isinstance(result.get("error"), str):
                        return _error_result(result, status)
    except httpx.TimeoutException:
        return {"error": "Transformation timed out."}, 504
    except (httpx.HTTPError, httpx.InvalidURL, ValueError, RecursionError, OSError):
        pass
    return {"error": "The isolated CPI runner relay is unavailable."}, 503


def _run_isolated(job: bytes, docker: str, image: str) -> tuple[dict, int]:
    name = f"cpi-run-{uuid.uuid4().hex}"
    command = [
        docker, "run", "--rm", "-i", "--name", name, "--pull=never",
        "--network=none", "--read-only", "--cap-drop=ALL",
        "--security-opt=no-new-privileges", "--user=65532:65532",
        "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777",
        "--memory=512m", "--memory-swap=512m", "--cpus=1", "--pids-limit=64",
        "--log-driver=none", image,
    ]
    result = bytearray()
    overflow = False

    def collect(proc):
        nonlocal overflow
        while chunk := proc.stdout.read1(65536):
            if len(result) + len(chunk) > _MAX_RESULT:
                overflow = True
                proc.kill()
                return
            result.extend(chunk)

    remove = True
    try:
        with tempfile.TemporaryFile() as source:
            source.write(job)
            source.seek(0)
            with subprocess.Popen(command, stdin=source, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL) as proc:
                reader = threading.Thread(target=collect, args=(proc,))
                reader.start()
                try:
                    status = proc.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
                    return {"error": "Transformation timed out."}, 504
                finally:
                    reader.join()
                if overflow:
                    return {"error": "Transformation output exceeded the size limit."}, 422
                if status in (124, 137):
                    return {"error": "Transformation exceeded its time or resource limit."}, 504
                if status == 125:
                    return {"error": "The isolated CPI runner is unavailable."}, 503
                if status:
                    return {"error": "The transformation runner exited without a result."}, 422
                remove = False
        return _decode_result(result)
    except OSError:
        return {"error": "The isolated CPI runner is unavailable."}, 503
    finally:
        if remove:
            try:
                subprocess.run([docker, "rm", "-f", name], timeout=3, check=False,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            except (OSError, subprocess.TimeoutExpired):
                pass


def _decode_result(result: bytes | bytearray) -> tuple[dict, int]:
    try:
        output = json.loads(result)
    except (ValueError, RecursionError):
        output = None
    if isinstance(output, dict):
        if isinstance(output.get("error"), str):
            return _error_result(output, 422)
        decoded = _successful_result(output)
        if decoded is not None:
            return decoded, 200
    return {"error": "The transformation runner returned an invalid result."}, 422


def _run_local(job: bytes) -> tuple[dict, int]:
    java = shutil.which("java")
    jar = _RUNNER_DIR / "groovy-runner.jar"
    if not java or not jar.is_file():
        return {"error": "Local execution requires JDK 17 on PATH and runner/groovy-runner.jar."}, 503

    command = [
        os.path.abspath(java), "-Xmx192m", "-XX:+UseSerialGC", "-XX:ActiveProcessorCount=1",
        "-Dfile.encoding=UTF-8", "--class-path", str(jar), str(_RUNNER_DIR / "CpiRunner.java"),
    ]
    try:
        with tempfile.TemporaryDirectory(prefix="cpi-local-") as workdir, tempfile.TemporaryFile() as output:
            # Don't copy app credentials or Java option overrides into the subprocess environment.
            env = {key: os.environ[key] for key in ("SYSTEMROOT", "WINDIR") if key in os.environ}
            env.update(TEMP=workdir, TMP=workdir, TMPDIR=workdir)
            proc = subprocess.run(
                command, input=job, stdout=output, stderr=subprocess.DEVNULL,
                cwd=workdir, env=env, timeout=10,
            )
            if proc.returncode:
                return {"error": "Local Java runner exited without a result. Check that java on PATH is from JDK 17."}, 422
            output.seek(0)
            result = output.read(_MAX_RESULT + 1)
            if len(result) > _MAX_RESULT:
                return {"error": "Transformation output exceeded the size limit."}, 422
            return _decode_result(result)
    except subprocess.TimeoutExpired:
        return {"error": "Transformation timed out."}, 504
    except OSError:
        return {"error": "Could not start the local Java runner."}, 503


def _is_local_request(request: Request) -> bool:
    try:
        return (
            request.client is not None
            and request.client.host in _LOOPBACK_NAMES
            and request.url.hostname in _LOOPBACK_NAMES
            and not any(header in request.headers for header in ("forwarded", "x-forwarded-for", "x-forwarded-host"))
        )
    except ValueError:
        return False


@router.post("/transform")
async def transform(request: Request):
    local = os.environ.get("CPI_RUNNER_MODE") == "local"
    if local and not _is_local_request(request):
        return JSONResponse({"error": "Local execution only accepts direct localhost requests."}, status_code=403)

    if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json":
        return JSONResponse({"error": "Transformation requests require application/json."}, status_code=415)
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > _MAX_REQUEST:
            return JSONResponse({"error": "Transformation request exceeds 1 MiB."}, status_code=413)
        raw.extend(chunk)
    try:
        req = TransformRequest.model_validate_json(raw)
        input_job = _build_job(req)
        job = json.dumps(input_job, ensure_ascii=False, allow_nan=False).encode("utf-8")
    except ValidationError as exc:
        issue = exc.errors(include_input=False)[0]
        field = ".".join(map(str, issue["loc"])) or "request"
        return JSONResponse({"error": f"{field}: {issue['msg']}"}, status_code=400)
    except (ValueError, RecursionError) as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)

    relay_url = os.environ.get("CPI_RUNNER_URL", "") if request.app is not runner_app else ""
    if relay_url and not local:
        result, status = await _run_remote(raw, relay_url)
        return _transform_response(result, status, input_job)

    if not local:
        image = os.environ.get("CPI_RUNNER_IMAGE", "")
        docker = shutil.which("docker") if image and not image.startswith("-") else None
        if not docker:
            return JSONResponse(
                {"error": "Isolated execution is not configured. For trusted localhost use, set CPI_RUNNER_MODE=local."},
                status_code=503,
            )
    if _RUN_SLOTS.locked():
        return JSONResponse({"error": "The transformation runner is busy. Try again shortly."}, status_code=503)
    async with _RUN_SLOTS:
        if local:
            result, status = await asyncio.to_thread(_run_local, job)
        else:
            result, status = await asyncio.to_thread(_run_isolated, job, docker, image)
    return _transform_response(result, status, input_job)


async def _check_runner_token(request: Request):
    token = os.environ.get("CPI_RUNNER_TOKEN", "")
    supplied = request.headers.get("authorization", "")
    if not token or not secrets.compare_digest(supplied.encode(), f"Bearer {token}".encode()):
        raise HTTPException(status_code=401, detail="Invalid runner credentials.")


runner_app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
runner_app.include_router(router, dependencies=[Depends(_check_runner_token)])


@runner_app.get("/health")
async def runner_health():
    return {"status": "ok"}
