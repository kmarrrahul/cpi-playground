import os
import json
import uuid
import pathlib
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from sse_starlette.sse import EventSourceResponse

from ..schemas.models import RunRequest, FollowupRequest
from .. import skills
from ..dependencies import _get_json_body, _extract_token, _SUPPORTED_PROVIDERS, _PROMPT_BUILDERS, logger
from ..dependencies import copilot_service, antigravity_service, cursor_service, claude_service, codex_service
from .dataweave import execute_dw_transform_internal
import re
import asyncio

router = APIRouter()

async def agentic_retry_loop(provider_func, initial_prompt, body):
    max_retries = 3
    current_prompt = initial_prompt
    session_id = body.session_id
    
    for attempt in range(max_retries):
        full_text = ""
        try:
            async for event in provider_func(current_prompt):
                event_type = event.get("type")
                if event_type == "delta":
                    full_text += event.get("content", "")
                if event_type == "done":
                    if event.get("session_id"):
                        session_id = event.get("session_id")
                    continue
                yield json.dumps(event)
        except Exception as exc:
            logger.exception("provider error")
            yield json.dumps({"type": "error", "message": str(exc)})
            yield json.dumps({"type": "done", "session_id": session_id})
            return
            
        auto_recover = body.params.get("agent_auto_recover", "true").lower() == "true"
        if body.feature != "dw_generate_transform_from_expected" or not auto_recover:
            yield json.dumps({"type": "done", "session_id": session_id})
            return
            
        match = re.search(r'```(?:dataweave|dw)?\s*([\s\S]*?)```', full_text, re.IGNORECASE)
        script = match.group(1).strip() if match else full_text.strip()
        
        yield json.dumps({"type": "status", "message": f"Verifying attempt {attempt + 1} internally..."})
        
        loop = asyncio.get_running_loop()
        result = await loop.run_in_executor(None, execute_dw_transform_internal, 
            body.params.get("input_payload", ""), script, body.params.get("input_format", "JSON"))
        
        if "error" in result:
            error_msg = result["error"]
            err_short = error_msg.splitlines()[0] if error_msg else "Unknown error"
            yield json.dumps({"type": "status", "message": f"Execution failed: {err_short}"})
            if attempt < max_retries - 1:
                yield json.dumps({"type": "status", "message": "Retrying generation with error context..."})
                current_prompt = f"{initial_prompt}\n\nThe previous script failed with error:\n```\n{error_msg}\n```\nPlease fix the script. Output ONLY the updated DataWeave 2.0 script in a markdown code block."
                continue
            else:
                yield json.dumps({"type": "status", "message": "Max retries reached. Returning best effort."})
                yield json.dumps({"type": "done", "session_id": session_id})
                return
                
        expected = body.params.get("expected_output", "").strip()
        actual = result["output"].strip()
        
        def strip_ws(s): return re.sub(r'\s+', '', s)
        
        if strip_ws(expected) == strip_ws(actual):
            yield json.dumps({"type": "status", "message": "Verification passed! Output matches expected."})
            yield json.dumps({"type": "done", "session_id": session_id})
            return
        else:
            yield json.dumps({"type": "status", "message": "Output did not match expected output."})
            if attempt < max_retries - 1:
                yield json.dumps({"type": "status", "message": "Retrying generation with mismatch context..."})
                current_prompt = f"{initial_prompt}\n\nThe previous script ran successfully but the output did not match.\nActual Output:\n```\n{actual}\n```\nExpected Output:\n```\n{expected}\n```\nPlease fix the script to match the Expected Output. Output ONLY the updated DataWeave 2.0 script in a markdown code block."
                continue
            else:
                yield json.dumps({"type": "status", "message": "Max retries reached. Returning best effort."})
                yield json.dumps({"type": "done", "session_id": session_id})
                return

async def fetch_openai_models(base_url: str, api_key: str) -> list:
    import httpx
    url = base_url.rstrip("/") + "/models"
    try:
        async with httpx.AsyncClient() as client:
            resp = await client.get(url, headers={"Authorization": f"Bearer {api_key}"}, timeout=5.0)
            resp.raise_for_status()
            data = resp.json()
            models = data.get("data", [])
            result = []
            for m in models:
                mid = m.get("id")
                if not mid: continue
                if mid.startswith("models/"):
                    mid = mid[7:]
                result.append({"id": mid, "name": mid, "supportsReasoning": False})
            return result
    except Exception as e:
        logger.error("Error fetching models from %s: %s", url, e)
        return []

@router.post("/api/models")
async def get_models(request: Request):
    """Return available models for the specified provider."""
    raw_body = await _get_json_body(request)
    provider = raw_body.get("provider", "copilot")
    auth_method = raw_body.get("auth_method", "anthropic")
    base_url = raw_body.get("base_url", "")
    region = raw_body.get("region", "us-east-1")
    
    token = raw_body.get("__auth_token") if "__auth_token" in raw_body else _extract_token(request)
    
    if not token:
        return JSONResponse({"error": "Missing Authorization header"}, status_code=401)

    if provider == "antigravity":
        if not antigravity_service:
            return JSONResponse({"error": "Antigravity SDK is not installed."}, status_code=501)
        models = await antigravity_service.list_models(token)
    elif provider == "cursor":
        if not cursor_service:
            return JSONResponse({"error": "Cursor SDK is not installed."}, status_code=501)
        models = await cursor_service.list_models(token)
    elif provider == "claude":
        if not claude_service:
            return JSONResponse({"error": "Claude Agent is not installed."}, status_code=501)
        models = await claude_service.list_models(token, auth_method, region, base_url)
    elif provider == "codex":
        if not codex_service:
            return JSONResponse({"error": "Codex SDK is not installed."}, status_code=501)
        models = await codex_service.list_models(
            token, auth_method=auth_method, bedrock_region=region, ollama_base_url=base_url
        )
    else:
        if auth_method in ("openai", "azure", "anthropic") and base_url:
            models = await fetch_openai_models(base_url, token)
        else:
            if not copilot_service:
                return JSONResponse({"error": "GitHub Copilot SDK is not installed."}, status_code=501)
            models = await copilot_service.list_models(token)
    return JSONResponse({"models": models})

@router.post("/api/run")
async def run_feature(request: Request):
    raw_body = await _get_json_body(request)
    body = RunRequest(**raw_body)
    token = raw_body.get("__auth_token") if "__auth_token" in raw_body else _extract_token(request)
    
    if not token:
        return JSONResponse({"error": "Missing Authorization header"}, status_code=401)

    if not body.session_id:
        body.session_id = str(uuid.uuid4())

    provider = body.provider or "copilot"
    if provider not in _SUPPORTED_PROVIDERS:
        return JSONResponse({"error": f"Unknown provider: {provider}"}, status_code=400)

    auth_method = "OAuth" if token.startswith(("gho_", "ghu_")) else "PAT/API-Key"
    logger.info("run_feature: provider=%s feature=%s model=%s reasoning_effort=%s auth=%s",
                provider, body.feature, body.model, body.reasoning_effort or "(none)", auth_method)

    builder = _PROMPT_BUILDERS.get(body.feature)
    if not builder:
        return JSONResponse({"error": f"Unknown feature: {body.feature}"}, status_code=400)

    prompt = builder(body.params, body.generate_diagram)
    gh_cli_token = body.gh_cli_token.strip()
    if not gh_cli_token:
        gh_cli_token = os.environ.get("GH_TOKEN_CLI", "").strip()

    active_skills_dir = None
    if body.enabled_skills:
        workspace_id = copilot_service._token_key(token) if copilot_service else "default"
        run_session_id = body.session_id
        active_skills_dir = skills.compile_active_skills(body.enabled_skills, workspace_id, run_session_id)

    if provider == "antigravity":
        async def _run_ag(prompt_text):
            async for event in antigravity_service.run_feature(
                api_key=token, prompt=prompt_text, model=body.model,
                feature_id=body.feature, reasoning_effort=body.reasoning_effort,
                system_instructions="", gh_cli_token=gh_cli_token, gh_cli_hostname=body.gh_cli_hostname,
                active_skills_dir=active_skills_dir, inherit_github_env=body.inherit_github_env,
            ):
                yield event
        return EventSourceResponse(agentic_retry_loop(_run_ag, prompt, body))

    elif provider == "cursor":
        async def _run_cursor(prompt_text):
            async for event in cursor_service.run_feature(
                api_key=token, prompt=prompt_text, model=body.model,
                feature_id=body.feature, reasoning_effort=body.reasoning_effort,
                system_instructions="", gh_cli_token=gh_cli_token, gh_cli_hostname=body.gh_cli_hostname,
                active_skills_dir=active_skills_dir, inherit_github_env=body.inherit_github_env,
            ):
                yield event
        return EventSourceResponse(agentic_retry_loop(_run_cursor, prompt, body))

    elif provider == "claude":
        async def _run_claude(prompt_text):
            async for event in claude_service.run_feature(
                api_key=token, prompt=prompt_text, session_id=body.session_id, model=body.model,
                feature_id=body.feature, reasoning_effort=body.reasoning_effort, system_instructions="",
                auth_method=body.claude_auth_method, bedrock_region=body.claude_bedrock_region,
                vertex_project=body.claude_vertex_project, vertex_region=body.claude_vertex_region,
                base_url=body.claude_base_url, gh_cli_token=gh_cli_token, gh_cli_hostname=body.gh_cli_hostname,
                active_skills_dir=active_skills_dir, inherit_github_env=body.inherit_github_env,
            ):
                yield event
        return EventSourceResponse(agentic_retry_loop(_run_claude, prompt, body))

    elif provider == "codex":
        async def _run_codex(prompt_text):
            async for event in codex_service.run_feature(
                api_key=token or body.codex_api_key, prompt=prompt_text, session_id=body.session_id, model=body.model,
                feature_id=body.feature, reasoning_effort=body.reasoning_effort,
                auth_method=body.codex_auth_method, bedrock_region=body.codex_bedrock_region,
                ollama_base_url=body.codex_ollama_base_url,
                active_skills_dir=active_skills_dir,
                gh_cli_token=gh_cli_token,
                gh_cli_hostname=body.gh_cli_hostname,
                inherit_github_env=body.inherit_github_env,
                app_session_key=body.app_session_key,
            ):
                yield event
        return EventSourceResponse(agentic_retry_loop(_run_codex, prompt, body))

    else:
        async def _run_copilot(prompt_text):
            byok_dict = {}
            if body.copilot_byok_type:
                byok_dict = {
                    "type": body.copilot_byok_type, "base_url": body.copilot_byok_base_url,
                    "wire_api": body.copilot_byok_wire_api, "api_key": body.copilot_byok_api_key,
                }
            async for event in copilot_service.run_feature(
                token, prompt_text, body.model, feature_id=body.feature, gh_cli_token=gh_cli_token,
                gh_cli_hostname=body.gh_cli_hostname, byok=byok_dict, active_skills_dir=active_skills_dir,
                inherit_github_env=body.inherit_github_env,
            ):
                yield event
        return EventSourceResponse(agentic_retry_loop(_run_copilot, prompt, body))

@router.post("/api/followup")
async def followup(request: Request):
    raw_body = await _get_json_body(request)
    body = FollowupRequest(**raw_body)
    token = raw_body.get("__auth_token") if "__auth_token" in raw_body else _extract_token(request)
    
    if not token:
        return JSONResponse({"error": "Missing Authorization header"}, status_code=401)

    if not body.session_id or not body.query.strip():
        return JSONResponse({"error": "session_id and query are required"}, status_code=400)

    provider = body.provider or "copilot"
    logger.info("followup: provider=%s session_id=%s", provider, body.session_id)

    gh_cli_token = body.gh_cli_token.strip()
    if not gh_cli_token:
        gh_cli_token = os.environ.get("GH_TOKEN_CLI", "").strip()

    active_skills_dir = None
    if body.enabled_skills:
        workspace_id = copilot_service._token_key(token) if copilot_service else "default"
        active_skills_dir = skills.compile_active_skills(body.enabled_skills, workspace_id, body.session_id)

    if provider == "antigravity":
        async def _run_ag_followup(query_text):
            async for event in antigravity_service.run_followup(
                api_key=token, session_id=body.session_id, query=query_text,
                model=body.model, reasoning_effort=body.reasoning_effort, gh_cli_token=gh_cli_token,
                gh_cli_hostname=body.gh_cli_hostname, active_skills_dir=active_skills_dir,
            ):
                yield event
        return EventSourceResponse(agentic_retry_loop(_run_ag_followup, body.query, body))

    elif provider == "cursor":
        async def _run_cursor_followup(query_text):
            async for event in cursor_service.run_followup(
                api_key=token, session_id=body.session_id, query=query_text,
                model=body.model, reasoning_effort=body.reasoning_effort, gh_cli_token=gh_cli_token,
                gh_cli_hostname=body.gh_cli_hostname, active_skills_dir=active_skills_dir,
                inherit_github_env=body.inherit_github_env,
            ):
                yield event
        return EventSourceResponse(agentic_retry_loop(_run_cursor_followup, body.query, body))

    elif provider == "claude":
        async def _run_claude_followup(query_text):
            async for event in claude_service.run_followup(
                api_key=token, session_id=body.session_id, query=query_text,
                model=body.model, reasoning_effort=body.reasoning_effort, auth_method=body.claude_auth_method,
                bedrock_region=body.claude_bedrock_region, vertex_project=body.claude_vertex_project,
                vertex_region=body.claude_vertex_region, base_url=body.claude_base_url,
                gh_cli_token=gh_cli_token, gh_cli_hostname=body.gh_cli_hostname, active_skills_dir=active_skills_dir,
                inherit_github_env=body.inherit_github_env,
            ):
                yield event
        return EventSourceResponse(agentic_retry_loop(_run_claude_followup, body.query, body))

    elif provider == "codex":
        async def _run_codex_followup(query_text):
            async for event in codex_service.run_followup(
                api_key=token or body.codex_api_key, session_id=body.session_id, query=query_text,
                model=body.model, reasoning_effort=body.reasoning_effort,
                auth_method=body.codex_auth_method, bedrock_region=body.codex_bedrock_region,
                ollama_base_url=body.codex_ollama_base_url,
                active_skills_dir=active_skills_dir,
                gh_cli_token=gh_cli_token,
                gh_cli_hostname=body.gh_cli_hostname,
                inherit_github_env=body.inherit_github_env,
                app_session_key=body.app_session_key,
            ):
                yield event
        return EventSourceResponse(agentic_retry_loop(_run_codex_followup, body.query, body))

    else:
        async def _run_copilot_followup(query_text):
            byok_dict = {}
            if body.copilot_byok_type:
                byok_dict = {
                    "type": body.copilot_byok_type, "base_url": body.copilot_byok_base_url,
                    "wire_api": body.copilot_byok_wire_api, "api_key": body.copilot_byok_api_key,
                }
            async for event in copilot_service.run_followup(
                token, body.session_id, query_text, body.model,
                reasoning_effort=body.reasoning_effort, byok=byok_dict, gh_cli_token=body.gh_cli_token,
                gh_cli_hostname=body.gh_cli_hostname, active_skills_dir=active_skills_dir,
                inherit_github_env=body.inherit_github_env,
            ):
                yield event
        return EventSourceResponse(agentic_retry_loop(_run_copilot_followup, body.query, body))
