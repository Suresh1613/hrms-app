"""Employee Portal API — http://localhost:8001"""
import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from .core import agent, ai
from .core.common import BodyLimit, limiter, ws_ai_allowed
from .core.config import settings
from .core.db import engine, transaction
from .core.events import hub, listen_forever
from .core.security import Principal, ws_authenticate
from .routers import ai as ai_router
from .routers import attendance, auth, leaves_payroll, people, team, work

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def lifespan(app: FastAPI):
    task = asyncio.create_task(listen_forever())
    yield
    task.cancel()
    await engine.dispose()


docs = settings.enable_docs   # off by default: the OpenAPI document is a map of every (admin) route
app = FastAPI(title="CGS HRMS - Employee API", version="1.0.0", lifespan=lifespan,
              docs_url="/docs" if docs else None, redoc_url="/redoc" if docs else None, openapi_url="/openapi.json" if docs else None)
app.state.limiter = limiter


@app.exception_handler(IntegrityError)
async def integrity_error(request: Request, exc: IntegrityError):
    return JSONResponse({"detail": "That record conflicts with existing data (duplicate or invalid reference)"}, status_code=409)


@app.exception_handler(RateLimitExceeded)
async def rate_limited(request: Request, exc: RateLimitExceeded):
    return JSONResponse({"detail": "Too many requests - slow down"}, status_code=429)


app.add_middleware(BodyLimit)           # innermost: oversized bodies are refused before they are buffered
app.add_middleware(SlowAPIMiddleware)  # inside CORS, so 429s / 413s keep CORS headers
app.add_middleware(CORSMiddleware, allow_origins=settings.origins, allow_credentials=True,
                   allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"], allow_headers=["Authorization", "Content-Type"])
app.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.hosts)   # outermost: DNS-rebinding defence


@app.middleware("http")
async def security_headers(request: Request, call_next):
    resp = await call_next(request)
    resp.headers["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'"
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    resp.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    resp.headers["Cache-Control"] = "no-store"
    resp.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    resp.headers["Cross-Origin-Resource-Policy"] = "same-site"
    resp.headers["X-Permitted-Cross-Domain-Policies"] = "none"
    return resp


for r in (auth.router, people.router, attendance.router, leaves_payroll.router, work.router, team.router, ai_router.router):
    app.include_router(r)


@app.get("/health")
async def health():
    async with engine.connect() as c:
        db_ok = (await c.execute(text("SELECT 1"))).scalar() == 1
    return {"status": "ok", "service": "employee-api", "port": settings.port, "database": db_ok, "ai": ai.status()["mode"],
            "websocket_clients": hub.online}


@app.websocket("/ws/employee")
async def ws_employee(ws: WebSocket):
    """Authenticated by a first {"type":"auth","token":<access JWT>} frame. Server -> client: notification | checkin | token | confirmation | navigate | done.
    Client -> server: {"type":"chat","message":..., "history":[...]} streams the Copilot answer."""
    s = await ws_authenticate(ws)   # first frame {"type":"auth","token":...}; refuses foreign origins, bad/expired/gated tokens
    if not s:
        return
    p = s.p
    hub.add(p.employee_id, ws)
    await ws.send_json({"type": "hello", "data": {"employee_id": p.employee_id, "ai": ai.status()}})
    try:
        while True:
            try:   # wake up for the expiry / users-row checks even when the client is silent
                msg = await asyncio.wait_for(ws.receive_json(), s.wait())
            except TimeoutError:
                msg = {}
            if not isinstance(msg, dict):
                msg = {}
            chat = msg.get("type") == "chat" and isinstance(msg.get("message"), str) and msg["message"].strip()
            if not await s.valid(recheck=bool(chat)):   # token expired, account deactivated or role changed
                if chat:   # let the Copilot UI leave its busy state
                    await ws.send_json({"type": "done", "request_id": msg.get("request_id")})
                await ws.close(code=4401)
                break
            if msg.get("type") == "ping":
                await ws.send_json({"type": "pong"})
            elif chat:
                rid = msg.get("request_id")
                if not ws_ai_allowed(p.user_id):
                    await ws.send_json({"type": "token", "text": "Too many requests - slow down", "request_id": rid})
                    await ws.send_json({"type": "done", "request_id": rid})
                    continue
                try:
                    await _ws_chat(ws, p, msg, rid)
                except WebSocketDisconnect:
                    raise
                except Exception:
                    logging.getLogger("cgs.ws").exception("copilot chat failed")
                    await ws.send_json({"type": "token", "text": "Sorry - that request failed. Please try again.", "request_id": rid})
                    await ws.send_json({"type": "done", "request_id": rid})
    except WebSocketDisconnect:
        pass
    finally:
        hub.remove(p.employee_id, ws)


async def _ws_chat(ws: WebSocket, p: Principal, msg: dict, rid: str | None) -> None:
    """Streams one Copilot answer; any exception is turned into a closing message by the caller."""
    async with transaction(p.user_id, p.employee_id, p.role) as db:
        ctx = await ai_router.user_context(db, p)
        async for ev in agent.chat_events(db, p, "employee", msg["message"][:2000], msg.get("history") or [],
                                          agent.EMPLOYEE_TOOLS, ctx, ai_router.NAV):
            await ws.send_json({**ev, "request_id": rid})
