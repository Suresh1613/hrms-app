import os

os.environ.setdefault("RATE_LIMIT_ENABLED", "false")
os.environ["GEMINI_API_KEY"] = ""  # tests run the deterministic rule-based fallback, never live Gemini
os.environ["APP_ENV"] = "development"   # the in-process client speaks plain http, so the refresh cookie is not Secure
os.environ["ALLOWED_HOSTS"] = "localhost,127.0.0.1,test"   # httpx base_url http://test

import httpx  # noqa: E402
import pytest  # noqa: E402

from app.main import app  # noqa: E402

DEMO_PASSWORD = "Cgs@Demo2026!"
DOMAIN = "creativegeniussolutions.in"


@pytest.fixture(scope="session")
async def client():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        yield c


async def login(client: httpx.AsyncClient, who: str) -> dict:
    r = await client.post("/api/v1/auth/login", json={"email": f"{who}@{DOMAIN}", "password": DEMO_PASSWORD})
    assert r.status_code == 200, r.text
    return r.json()


def bearer(tok: dict) -> dict:
    return {"Authorization": f"Bearer {tok['access_token']}"}
