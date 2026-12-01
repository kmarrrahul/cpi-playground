"""
Infra Agent — FastAPI application routes.

Provides SSE-streamed AI agent sessions for AWS/Terraform/Filesystem operations.
Supports multiple AI providers: GitHub Copilot, Google Antigravity (and future
providers: Cursor, Claude Agent).
"""
from __future__ import annotations

import os
import pathlib
import logging
import platform
import re
import sys
from fastapi import FastAPI, HTTPException, Request
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates


if sys.platform == "win32" and sys.version_info[:3] == (3, 12, 0) and hasattr(platform, "_wmi_query"):
    # A stalled WMI query can block provider imports; OSError selects Python's fallback.
    def _skip_wmi(*_args):
        raise OSError("Use the Windows platform fallback.")

    platform._wmi_query = _skip_wmi

from .dependencies import APP_SESSION_KEY

logging.basicConfig(
    level=logging.DEBUG,
    format="%(levelname)s:%(name)s:%(message)s",
)
# Keep third-party loggers quiet so our CLI output isn't drowned out
logging.getLogger("uvicorn").setLevel(logging.INFO)
logging.getLogger("uvicorn.access").setLevel(logging.WARNING)
logging.getLogger("fastapi").setLevel(logging.INFO)
logging.getLogger("watchfiles").setLevel(logging.WARNING)
logger = logging.getLogger(__name__)

# ── Paths ──────────────────────────────────────────────────────────────────
_APP_DIR = pathlib.Path(__file__).resolve().parent
_STATIC = _APP_DIR / "static"
_TEMPLATES = _APP_DIR / "templates"

# ── Base path for reverse-proxy setups ─────────────────────────────────────
_BASE_PATH = os.environ.get("BASE_PATH", "").strip("/")
if _BASE_PATH:
    _BASE_PATH = "/" + _BASE_PATH + "/"
else:
    _BASE_PATH = "/"

app = FastAPI(docs_url=None, redoc_url=None)
app.mount("/static", StaticFiles(directory=str(_STATIC)), name="static")
templates = Jinja2Templates(directory=str(_TEMPLATES))

# ── Routers ──────────────────────────────────────────────────────────────────
from .routers import core, auth, skills, agent, transformation

app.include_router(core.router)
app.include_router(auth.router)
app.include_router(skills.router)
app.include_router(agent.router)
app.include_router(transformation.router)


def _build_arg_enabled(name: str) -> bool:
    return os.environ.get(name, "true").strip().lower() in {"1", "true", "yes", "on"}


@app.get("/")
async def index(request: Request):
    return _render_playground(request)


@app.get("/share", include_in_schema=False)
@app.get("/share/", include_in_schema=False)
async def xslt_share_import(request: Request):
    return _render_playground(request, no_store=True)


@app.get("/{legacy_token}", include_in_schema=False)
async def legacy_trace_import(request: Request, legacy_token: str):
    if not re.fullmatch(r"[A-Za-z0-9_-]{32,}", legacy_token):
        raise HTTPException(status_code=404)
    return _render_playground(request, legacy_import=True, no_store=True)


def _render_playground(request: Request, *, legacy_import: bool = False, no_store: bool = False):
    return templates.TemplateResponse(request, "index.html", {
        "base_path": _BASE_PATH,
        "legacy_import": legacy_import,
        "encryption_key": APP_SESSION_KEY,
        "enable_antigravity": _build_arg_enabled("ENABLE_ANTIGRAVITY"),
        "enable_claude": _build_arg_enabled("ENABLE_CLAUDE"),
        "enable_codex": _build_arg_enabled("ENABLE_CODEX"),
    }, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"} if (legacy_import or no_store) else None)
