"""Admin-portal side of the account gate and WebSocket re-validation (auth/security core is mirrored from employee)."""
import asyncio
from datetime import timedelta

import jwt
from fastapi import WebSocketDisconnect

from app.core.config import settings
from app.core.security import create_access_token, now_utc
from app.main import ws_admin

from .conftest import bearer, login


async def test_profile_flags_and_gate(client):
    tok = await login(client, "hrmanager")
    assert tok["user"]["must_change_password"] is False and tok["user"]["mfa_setup_required"] is False
    for flag, prefix in (("must_change_password", "PASSWORD_CHANGE_REQUIRED"), ("mfa_setup_required", "MFA_SETUP_REQUIRED")):
        h = {"Authorization": f"Bearer {create_access_token({**tok['user'], flag: True})}"}
        r = await client.get("/api/v1/admin/overview", headers=h)
        assert r.status_code == 403 and r.json()["detail"].startswith(prefix)
        assert (await client.get("/api/v1/auth/me", headers=h)).status_code == 200
    assert (await client.get("/api/v1/admin/ai/status")).status_code == 401      # model + last-error detail needs a login
    assert (await client.get("/api/v1/admin/ai/status", headers=bearer(tok))).status_code == 200
    assert (await client.get("/api/v1/admin/overview", headers=bearer(tok))).status_code == 200


class FakeWS:
    def __init__(self, token: str):
        self.headers, self.sent, self.closed, self.authed = {}, [], None, False
        self.token = token

    async def accept(self):
        pass

    async def close(self, code: int = 1000):
        self.closed = code

    async def send_json(self, m):
        self.sent.append(m)

    async def receive_json(self):
        if not self.authed:                      # first frame authenticates (never the URL)
            self.authed = True
            return {"type": "auth", "token": self.token}
        await asyncio.sleep(3600)
        raise WebSocketDisconnect()


async def test_ws_admin_closes_4401_on_expiry_and_refuses_gated(client):
    u = (await login(client, "hrmanager"))["user"]

    def tok(seconds: int, **claims) -> str:
        return jwt.encode({"sub": str(u["user_id"]), "emp": u["employee_id"], "role": u["role"], "email": u["email"],
                           "aud": settings.portal, "typ": "access", "exp": now_utc() + timedelta(seconds=seconds), **claims},
                          settings.jwt_secret_key, algorithm="HS256")

    ws = FakeWS(tok(2))
    await asyncio.wait_for(ws_admin(ws), 10)
    assert ws.sent[0]["type"] == "hello" and ws.closed == 4401
    ws = FakeWS(tok(60, mfa_setup_required=True))
    await asyncio.wait_for(ws_admin(ws), 10)
    assert ws.closed == 4401 and not ws.sent


async def test_payroll_structure_preview_needs_a_login(client):
    body = {"ctc_annual": 1200000, "regime": "NEW"}
    assert (await client.post("/api/v1/admin/payroll/structure-preview", json=body)).status_code == 401
