"""Regression checks for the HTTP hardening layer (app.core is shared, so these cover both APIs)."""
import httpx

from app.core.config import settings
from app.core.db import system_tx
from app.main import app

from .conftest import bearer, login


async def test_route_map_is_not_published(client):
    for path in ("/openapi.json", "/docs", "/redoc"):
        assert (await client.get(path)).status_code == 404, path


async def test_unknown_host_header_is_refused():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://evil.example") as c:
        assert (await c.get("/health")).status_code == 400          # DNS-rebinding page pointed at 127.0.0.1


async def test_oversized_body_is_refused(client):
    tok = await login(client, "employee")
    r = await client.post("/api/v1/ai/chat", headers={**bearer(tok), "content-type": "application/json"},
                          content=b'{"message": "' + b"a" * 1_100_000 + b'"}')
    assert r.status_code == 413


async def test_cookie_endpoints_refuse_foreign_origins(client):
    for path in ("/api/v1/auth/refresh", "/api/v1/auth/logout", "/api/v1/auth/login"):
        r = await client.post(path, headers={"origin": "http://localhost:5999"},
                              json={"email": "employee@creativegeniussolutions.in", "password": "Cgs@Demo2026!"})
        assert r.status_code == 403, path
    r = await client.post("/api/v1/auth/refresh", headers={"origin": settings.origins[0]})
    assert r.status_code != 403                                         # our own UI is allowed


async def test_upload_content_must_match_its_type(client):
    tok = await login(client, "employee")
    fake = {"file": ("receipt.png", b"<script>alert(1)</script>", "image/png")}
    assert (await client.post("/api/v1/expenses/ocr", headers=bearer(tok), files=fake)).status_code == 415
    wrong = {"file": ("x.html", b"<html></html>", "text/html")}
    assert (await client.post("/api/v1/expenses/ocr", headers=bearer(tok), files=wrong)).status_code == 415


async def test_deactivated_account_loses_access_on_the_next_request(client):
    tok = await login(client, "employee")
    uid = tok["user"]["user_id"]
    assert (await client.get("/api/v1/profile", headers=bearer(tok))).status_code == 200
    async with system_tx() as db:
        await db.exec("UPDATE users SET is_active = false WHERE id = :u", u=uid)
    try:
        assert (await client.get("/api/v1/profile", headers=bearer(tok))).status_code == 401   # same, still-unexpired token
    finally:
        async with system_tx() as db:
            await db.exec("UPDATE users SET is_active = true WHERE id = :u", u=uid)


async def test_security_headers_present(client):
    r = await client.get("/health")
    for h in ("content-security-policy", "x-frame-options", "x-content-type-options", "referrer-policy",
              "permissions-policy", "cross-origin-opener-policy", "cross-origin-resource-policy"):
        assert h in r.headers, h
