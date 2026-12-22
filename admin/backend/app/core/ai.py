"""Gemini (google-genai) wrapper. Every call degrades to None when GEMINI_API_KEY is blank or the API fails,
so callers always have a rule-based fallback and the app never crashes."""
import asyncio
import json
import logging
import re
from typing import Any, AsyncIterator

from .config import settings

log = logging.getLogger("cgs.ai")
FALLBACK_NOTICE = "Gemini API key not configured - showing rule-based fallback. Add GEMINI_API_KEY to backend/.env and restart."
_client = None
_last_error: str | None = None
AI_TIMEOUT_S = 30   # a slow or stuck Gemini call falls back to the rule-based answer instead of hanging the request


def enabled() -> bool:
    return bool(settings.gemini_api_key.strip())


def mode() -> str:
    return "gemini" if enabled() else "fallback"


def status() -> dict:
    return {"enabled": enabled(), "mode": mode(), "flash_model": settings.gemini_flash_model,
            "pro_model": settings.gemini_pro_model, "embedding_model": settings.gemini_embedding_model,
            "notice": None if enabled() else FALLBACK_NOTICE, "last_error": _last_error}


def client():
    global _client
    if not enabled():
        return None
    if _client is None:
        from google import genai
        from google.genai import types
        _client = genai.Client(api_key=settings.gemini_api_key, http_options=types.HttpOptions(timeout=AI_TIMEOUT_S * 1000))
    return _client


def _fail(e: Exception) -> None:
    global _last_error
    _last_error = f"{type(e).__name__}: {str(e)[:200]}"
    log.warning("Gemini call failed: %s", _last_error)


def _model(pro: bool) -> str:
    return settings.gemini_pro_model if pro else settings.gemini_flash_model


def _parts(prompt: str, images: list[tuple[bytes, str]] | None):
    from google.genai import types
    return [types.Part.from_bytes(data=b, mime_type=m) for b, m in (images or [])] + [prompt]


async def generate(prompt: str, system: str | None = None, pro: bool = False, json_mode: bool = False,
                   images: list[tuple[bytes, str]] | None = None) -> str | None:
    c = client()
    if not c:
        return None
    from google.genai import types
    cfg = types.GenerateContentConfig(system_instruction=system, temperature=0.3,
                                      response_mime_type="application/json" if json_mode else None)
    try:
        r = await asyncio.wait_for(c.aio.models.generate_content(model=_model(pro), contents=_parts(prompt, images), config=cfg),
                                   AI_TIMEOUT_S)
        return r.text
    except Exception as e:  # network, quota, bad key, timeout
        _fail(e)
        return None


def parse_json(text: str | None) -> Any:
    if not text:
        return None
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip())
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return None


async def generate_json(prompt: str, system: str | None = None, pro: bool = False,
                        images: list[tuple[bytes, str]] | None = None) -> Any:
    return parse_json(await generate(prompt, system, pro, json_mode=True, images=images))


async def embed(texts: list[str], model: str | None = None) -> list[list[float]] | None:
    """model: embed with the model the stored vectors were made with (defaults to the configured one)."""
    c = client()
    if not c:
        return None
    try:
        r = await asyncio.wait_for(c.aio.models.embed_content(model=model or settings.gemini_embedding_model, contents=texts),
                                   AI_TIMEOUT_S)
        return [list(e.values) for e in r.embeddings]
    except Exception as e:
        _fail(e)
        return None


async def agent_stream(message: str, history: list[dict], system: str, tools: list[dict]) -> AsyncIterator[dict]:
    """Streams {'type':'token','text'} or {'type':'tool','name','args'}. Raises RuntimeError if Gemini unavailable."""
    c = client()
    if not c:
        raise RuntimeError("gemini disabled")
    from google.genai import types
    contents = [types.Content(role="model" if h.get("role") == "assistant" else "user",
                              parts=[types.Part(text=str(h.get("content", ""))[:4000])]) for h in history[-10:]]
    contents.append(types.Content(role="user", parts=[types.Part(text=message)]))
    decls = [types.FunctionDeclaration(name=t["name"], description=t["description"],
                                       parameters_json_schema=t["parameters"]) for t in tools]
    cfg = types.GenerateContentConfig(
        system_instruction=system, temperature=0.4,
        tools=[types.Tool(function_declarations=decls)] if decls else None,
        automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
    )
    try:
        async for chunk in await c.aio.models.generate_content_stream(model=settings.gemini_flash_model,
                                                                         contents=contents, config=cfg):
            for fc in chunk.function_calls or []:
                yield {"type": "tool", "name": fc.name, "args": dict(fc.args or {})}
            if chunk.text:
                yield {"type": "token", "text": chunk.text}
    except Exception as e:
        _fail(e)
        raise RuntimeError(str(e)) from e
