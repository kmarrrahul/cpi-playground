from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
import os
import json
import urllib.request
import urllib.error
import ssl
import asyncio
from ..dependencies import _get_json_body, _extract_token, logger

router = APIRouter()

@router.get("/api/health")
async def health():
    return JSONResponse({"status": "ok", "service": "cpi-playground"})


@router.get("/api/version")
async def get_version():
    """Report Copilot CLI and SDK versions installed in this container/environment."""
    import importlib.metadata
    import subprocess
    import re

    # SDK version
    try:
        sdk_version = importlib.metadata.version("github-copilot-sdk")
    except importlib.metadata.PackageNotFoundError:
        sdk_version = "unknown"

    cli_path = "unknown"
    cli_version = "unknown"
    try:
        from ..copilot_service import _find_copilot_cli
        resolved_path, args_prefix = _find_copilot_cli()
        cli_path = resolved_path
        if args_prefix:
            cmd = [resolved_path] + args_prefix + ["--version"]
        elif resolved_path.endswith(".js"):
            cmd = ["node", resolved_path, "--version"]
        else:
            cmd = [resolved_path, "--version"]
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=8)
        raw = (result.stdout or result.stderr or "").strip()
        if raw:
            m = re.search(r'\d+\.\d+\.\d+', raw)
            cli_version = m.group(0) if m else raw.splitlines()[0]
    except Exception as exc:
        cli_version = f"error: {exc}"

    return JSONResponse({
        "sdk": {"installed": sdk_version},
        "cli": {"installed": cli_version, "path": cli_path},
    })


