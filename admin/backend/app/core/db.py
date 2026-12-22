"""Async PostgreSQL access with per-transaction RLS context (SET LOCAL via set_config(..., true))."""
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine

from .config import settings

engine = create_async_engine(settings.database_url, pool_size=10, max_overflow=20, pool_pre_ping=True)
ro_engine = create_async_engine(settings.readonly_database_url, pool_size=2, max_overflow=3, pool_pre_ping=True)


class DB:
    """Thin helper over a transaction-bound connection. All SQL is parameterized."""

    def __init__(self, conn: AsyncConnection):
        self.conn = conn

    async def all(self, sql: str, **params: Any) -> list[dict]:
        res = await self.conn.execute(text(sql), params)
        return [dict(r) for r in res.mappings()]

    async def one(self, sql: str, **params: Any) -> dict | None:
        res = await self.conn.execute(text(sql), params)
        row = res.mappings().first()
        return dict(row) if row else None

    async def val(self, sql: str, **params: Any) -> Any:
        res = await self.conn.execute(text(sql), params)
        return res.scalar()

    async def exec(self, sql: str, **params: Any) -> int:
        res = await self.conn.execute(text(sql), params)
        return res.rowcount


async def set_context(conn: AsyncConnection, user_id: int | None, employee_id: int | None, role: str) -> None:
    await conn.execute(
        text(
            "SELECT set_config('app.current_user_id', :u, true),"
            " set_config('app.current_employee_id', :e, true),"
            " set_config('app.current_user_role', :r, true)"
        ),
        {"u": str(user_id or ""), "e": str(employee_id or ""), "r": role},
    )


@asynccontextmanager
async def transaction(user_id: int | None, employee_id: int | None, role: str) -> AsyncIterator[DB]:
    async with engine.begin() as conn:
        await set_context(conn, user_id, employee_id, role)
        yield DB(conn)


def system_tx() -> Any:
    """Trusted internal context (login lookups, WS fan-out). Never exposed to user-supplied SQL."""
    return transaction(None, None, "SYSTEM")
