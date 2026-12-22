"""Settings loaded from backend/.env (pydantic-settings)."""
from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BACKEND_DIR / ".env", extra="ignore")

    app_env: str = "production"   # "development" only drops the Secure flag from the refresh cookie (plain-http test clients)
    enable_docs: bool = False     # /docs, /redoc and /openapi.json publish the whole route map - opt in for local dev only
    portal: Literal["employee", "admin"] = "employee"
    port: int = 8001
    database_url: str
    readonly_database_url: str
    jwt_secret_key: str
    jwt_refresh_secret_key: str
    pii_encryption_key: str
    access_token_expire_minutes: int = 15
    refresh_token_expire_days: int = 7
    allowed_origins: str = ""     # empty = this portal's own UI only (employee :5173, admin :5174)
    allowed_hosts: str = "localhost,127.0.0.1"   # Host header allow-list: blocks DNS-rebinding pages from reaching the API
    gemini_api_key: str = ""
    gemini_flash_model: str = "gemini-3.5-flash"
    gemini_pro_model: str = "gemini-3.8-flash"
    gemini_embedding_model: str = "gemini-embedding-001"
    timezone: str = "Asia/Kolkata"
    rate_limit_enabled: bool = True

    @property
    def origins(self) -> list[str]:
        explicit = [o.strip() for o in self.allowed_origins.split(",") if o.strip()]
        return explicit or [{"employee": "http://localhost:5173", "admin": "http://localhost:5174"}[self.portal]]

    @property
    def hosts(self) -> list[str]:
        return [h.strip() for h in self.allowed_hosts.split(",") if h.strip()]

    @property
    def refresh_cookie(self) -> str:
        # Both APIs live on "localhost"; cookies ignore ports, so names must differ.
        return f"cgs_{self.portal}_rt"


settings = Settings()
