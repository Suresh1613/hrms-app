"""Comp-Off credit requests; deferred EL carry-forward marker on leave_balances.

Revision ID: 0003
Revises: 0002
RLS for comp_off_requests lives in employee/database/rls_policies.sql (team-visible table).
"""
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    conn = op.get_bind()
    conn.exec_driver_sql("""
        CREATE TABLE IF NOT EXISTS comp_off_requests (
          id               BIGSERIAL PRIMARY KEY,
          employee_id      BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
          work_date        DATE NOT NULL,
          check_in         TIMESTAMPTZ NOT NULL,
          check_out        TIMESTAMPTZ NOT NULL,
          worked_minutes   INT NOT NULL,
          days             NUMERIC(3,1) NOT NULL DEFAULT 1 CHECK (days > 0),
          reason           TEXT NOT NULL,
          status           TEXT NOT NULL DEFAULT 'PENDING_TL' CHECK (status IN ('PENDING_TL','APPROVED','REJECTED')),
          approver_id      BIGINT REFERENCES employees(id),
          approver_comment TEXT,
          decided_at       TIMESTAMPTZ,
          created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
          CHECK (check_out > check_in)
        )""")
    # one live request per employee and day (a rejected one may be re-requested)
    conn.exec_driver_sql("CREATE UNIQUE INDEX IF NOT EXISTS ux_comp_off_active ON comp_off_requests (employee_id, work_date)"
                         " WHERE status <> 'REJECTED'")
    conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_comp_off_status ON comp_off_requests (status, employee_id)")
    # true = row was created before its year began; the EL carry-forward is added on first use on/after 1 Jan
    conn.exec_driver_sql("ALTER TABLE leave_balances ADD COLUMN IF NOT EXISTS cf_pending BOOLEAN NOT NULL DEFAULT false")


def downgrade() -> None:
    conn = op.get_bind()
    conn.exec_driver_sql("ALTER TABLE leave_balances DROP COLUMN IF EXISTS cf_pending")
    conn.exec_driver_sql("DROP TABLE IF EXISTS comp_off_requests")
