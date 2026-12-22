"""Append-only audit trail (UPDATE/DELETE blocked by trigger)."""
import json

from .config import settings
from .db import DB
from .security import Principal


async def audit(db: DB, p: Principal | None, action: str, entity: str | None = None, entity_id=None,
                details: dict | None = None, ip: str | None = None, email: str | None = None) -> None:
    await db.exec(
        "INSERT INTO audit_logs (actor_user_id, actor_email, portal, action, entity, entity_id, ip, details)"
        " VALUES (:u, :em, :po, :a, :en, :ei, :ip, CAST(:d AS jsonb))",
        u=p.user_id if p else None, em=(p.email if p else email), po=settings.portal, a=action, en=entity,
        ei=str(entity_id) if entity_id is not None else None, ip=ip, d=json.dumps(details or {}, default=str),
    )
