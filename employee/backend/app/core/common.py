"""Small shared helpers: IST clock, rate limiter, client IP."""
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from fastapi import HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse
from limits import parse
from slowapi import Limiter
from slowapi.util import get_remote_address

from .config import settings

IST = ZoneInfo("Asia/Kolkata")
SHIFT_START, SHIFT_END, GRACE_MIN = time(10, 0), time(19, 0), 15

# DEFAULT_LIMIT covers every route without its own @limiter.limit (per route, per IP; applied by SlowAPIMiddleware)
DEFAULT_LIMIT = "300/minute"
limiter = Limiter(key_func=get_remote_address, default_limits=[DEFAULT_LIMIT], enabled=settings.rate_limit_enabled)
AUTH_LIMIT = "20/minute"
AI_LIMIT = "40/minute"
WS_AI_LIMIT = parse(AI_LIMIT)


def ws_ai_allowed(user_id: int) -> bool:
    """AI_LIMIT per user for Copilot chat over the WebSocket (HTTP /ai/chat is limited by @limiter.limit)."""
    return not limiter.enabled or limiter.limiter.hit(WS_AI_LIMIT, "ws-ai", str(user_id))


def now_ist() -> datetime:
    return datetime.now(IST)


def today_ist() -> date:
    return now_ist().date()


def ist(d: date, t: time) -> datetime:
    return datetime.combine(d, t, IST)


def client_ip(request: Request) -> str:
    return request.client.host if request.client else ""


def week_start(d: date) -> date:
    return d - timedelta(days=d.weekday())


def attendance_metrics(check_in: datetime, check_out: datetime | None) -> dict:
    """10:00-19:00 IST shift, 15-min grace (late after 10:15), overtime after 19:00."""
    ci = check_in.astimezone(IST)
    start = ist(ci.date(), SHIFT_START)
    late_min = max(0, int((ci - start).total_seconds() // 60))
    out = {"is_late": late_min > GRACE_MIN, "late_minutes": late_min if late_min > GRACE_MIN else 0,
           "worked_minutes": 0, "overtime_minutes": 0}
    if check_out:
        co = check_out.astimezone(IST)
        out["worked_minutes"] = max(0, int((co - ci).total_seconds() // 60))
        out["overtime_minutes"] = max(0, int((co - ist(ci.date(), SHIFT_END)).total_seconds() // 60))
    return out


# ---------- request size + upload checks ----------
JSON_BODY_LIMIT = 1_000_000          # every JSON / form body
UPLOAD_BODY_LIMIT = 9 * 1024 * 1024  # multipart uploads (an 8 MB file plus form overhead)


class BodyLimit:
    """ASGI middleware: refuses oversized request bodies before they are buffered (Content-Length up front,
    streamed/chunked bodies as they arrive), so a single request cannot exhaust memory."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = dict(scope["headers"])
        limit = UPLOAD_BODY_LIMIT if headers.get(b"content-type", b"").startswith(b"multipart/") else JSON_BODY_LIMIT
        declared = headers.get(b"content-length", b"")
        if declared.isdigit() and int(declared) > limit:
            return await JSONResponse({"detail": "Request body too large"}, status_code=413)(scope, receive, send)
        seen = 0

        async def guarded():
            nonlocal seen
            msg = await receive()
            if msg["type"] == "http.request":
                seen += len(msg.get("body", b""))
                if seen > limit:
                    raise HTTPException(413, "Request body too large")
            return msg

        await self.app(scope, guarded, send)


# magic bytes: the declared Content-Type is client-controlled, the first bytes are not
_SIGNATURES = {"image/jpeg": b"\xff\xd8\xff", "image/png": b"\x89PNG\r\n\x1a\n", "application/pdf": b"%PDF-", "image/webp": b"RIFF"}


async def read_upload(file: UploadFile, allowed: tuple[str, ...], max_bytes: int = 8 * 1024 * 1024) -> bytes:
    """Read an upload safely: allowed type only, at most max_bytes (never the whole stream), and content that really is
    that type. Text types (no signature) must be valid UTF-8."""
    ctype = (file.content_type or "").split(";")[0].strip().lower()
    if ctype not in allowed:
        raise HTTPException(415, f"Unsupported file type - allowed: {', '.join(allowed)}")
    content = await file.read(max_bytes + 1)
    if len(content) > max_bytes:
        raise HTTPException(413, f"File larger than {max_bytes // (1024 * 1024)} MB")
    sig = _SIGNATURES.get(ctype)
    ok = content.startswith(sig) if sig else True
    if ctype == "image/webp":
        ok = ok and content[8:12] == b"WEBP"
    if ctype.startswith("text/"):
        try:
            content.decode("utf-8")
        except UnicodeDecodeError:
            ok = False
    if not ok or not content:
        raise HTTPException(415, "File content does not match its type")
    return content
