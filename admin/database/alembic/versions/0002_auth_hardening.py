"""Auth hardening: forced password change flag, TOTP replay guard.

Revision ID: 0002
Revises: 0001
"""
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    conn = op.get_bind()
    conn.exec_driver_sql("ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false")
    # last accepted TOTP time-step: a code is accepted once, so it cannot be replayed inside its 90 s window
    conn.exec_driver_sql("ALTER TABLE mfa_secrets ADD COLUMN IF NOT EXISTS last_totp_step BIGINT")


def downgrade() -> None:
    conn = op.get_bind()
    conn.exec_driver_sql("ALTER TABLE mfa_secrets DROP COLUMN IF EXISTS last_totp_step")
    conn.exec_driver_sql("ALTER TABLE users DROP COLUMN IF EXISTS must_change_password")
