"""Real-time fan-out. Writers call publish()/notify() inside their transaction (pg_notify is delivered on
COMMIT); every backend LISTENs on 'cgs_events' and forwards to its own WebSocket clients. This lets the
employee API's check-ins reach the admin Org Pulse without any broker."""
import asyncio
import json
import logging
from collections import defaultdict
from datetime import datetime, timezone

import asyncpg
from fastapi import WebSocket

from .config import settings
from .db import DB

log = logging.getLogger("cgs.events")
CHANNEL = "cgs_events"


class Hub:
    def __init__(self) -> None:
        self.conns: dict[int, set[WebSocket]] = defaultdict(set)

    def add(self, emp_id: int, ws: WebSocket) -> None:
        self.conns[emp_id].add(ws)

    def remove(self, emp_id: int, ws: WebSocket) -> None:
        self.conns[emp_id].discard(ws)

    async def send(self, emp_id: int, msg: dict) -> None:
        for ws in list(self.conns.get(emp_id, ())):
            try:
                await ws.send_json(msg)
            except Exception:
                self.remove(emp_id, ws)

    async def broadcast(self, msg: dict) -> None:
        for emp_id in list(self.conns):
            await self.send(emp_id, msg)

    @property
    def online(self) -> int:
        return sum(len(v) for v in self.conns.values())


hub = Hub()


async def publish(db: DB, target: str, type_: str, data: dict) -> None:
    """target: 'employee:<id>' | 'admins' | 'all'."""
    payload = json.dumps({"target": target, "type": type_, "data": data}, default=str)[:7900]
    await db.exec("SELECT pg_notify(:c, :p)", c=CHANNEL, p=payload)


async def notify(db: DB, employee_id: int, title: str, body: str, kind: str = "INFO", link: str | None = None) -> None:
    # No RETURNING: the recipient is usually someone else, and RLS only lets the recipient read the row.
    await db.exec("INSERT INTO notifications (employee_id, title, body, kind, link) VALUES (:e, :t, :b, :k, :l)",
                  e=employee_id, t=title, b=body, k=kind, l=link)
    await publish(db, f"employee:{employee_id}", "notification",
                  {"title": title, "body": body, "kind": kind, "link": link, "created_at": datetime.now(timezone.utc)})


async def _dispatch(raw: str) -> None:
    try:
        msg = json.loads(raw)
    except json.JSONDecodeError:
        return
    target, out = msg.get("target", ""), {"type": msg.get("type"), "data": msg.get("data")}
    if target.startswith("employee:"):
        await hub.send(int(target.split(":", 1)[1]), out)
    elif target == "all" or (target == "admins" and settings.portal == "admin"):
        await hub.broadcast(out)


async def listen_forever() -> None:
    dsn = settings.database_url.replace("postgresql+asyncpg://", "postgresql://")
    while True:
        try:
            conn = await asyncpg.connect(dsn)
            await conn.add_listener(CHANNEL, lambda *a: asyncio.create_task(_dispatch(a[3])))
            log.info("listening on %s", CHANNEL)
            while not conn.is_closed():
                await asyncio.sleep(15)
                await conn.execute("SELECT 1")
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.warning("event listener reconnecting: %s", e)
            await asyncio.sleep(3)
