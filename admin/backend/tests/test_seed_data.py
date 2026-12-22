"""Invariants of the seeded data (admin/database/seed_1000_employees.py) that the payroll / leave code relies on.
Read-only; requires the seeded DB. Data written by an older seed (before these fixes) is skipped: re-run setup-db.ps1."""
import pytest

from .test_payroll_rules import sandbox


async def _require_fixed_seed(db):
    # payslips of the seeded (PUBLISHED) runs carry the proration breakdown only since the seed fixes
    if not await db.val("SELECT count(*) FROM payslips p JOIN payroll_runs r ON r.id = p.payroll_run_id"
                        " WHERE r.status = 'PUBLISHED' AND p.breakdown->>'not_employed_days' IS NOT NULL"):
        pytest.skip("cgs_hrms was seeded by an older seed - run setup-db.ps1 to re-seed")


async def test_org_settings_survive_the_seed():
    async with sandbox() as (db, _):
        keys = {r["key"] for r in await db.all("SELECT key FROM org_settings")}
        assert {"security", "shift", "statutory"} <= keys


async def test_pending_leave_reserves_the_balance_of_its_own_year():
    async with sandbox() as (db, _):
        await _require_fixed_seed(db)
        orphans = await db.val(
            "SELECT count(*) FROM (SELECT employee_id, leave_type, extract(year FROM start_date)::int AS y, sum(days) AS d"
            " FROM leave_requests WHERE status IN ('PENDING_TL','PENDING_HR') GROUP BY 1, 2, 3) r"
            " LEFT JOIN leave_balances b ON b.employee_id = r.employee_id AND b.leave_type = r.leave_type AND b.year = r.y"
            " WHERE b.id IS NULL OR b.pending < r.d")
        assert orphans == 0


async def test_payslips_never_pay_days_before_joining():
    async with sandbox() as (db, _):
        await _require_fixed_seed(db)
        bad = await db.val(
            "SELECT count(*) FROM payslips p JOIN employees e ON e.id = p.employee_id WHERE e.date_of_joining > p.period_month"
            " AND p.lop_days < (SELECT count(*) FROM generate_series(CAST(p.period_month AS timestamp), CAST(e.date_of_joining AS timestamp)"
            " - interval '1 day', interval '1 day') g WHERE extract(isodow FROM g) < 6 AND NOT EXISTS (SELECT 1 FROM holidays h"
            " WHERE h.type = 'NATIONAL' AND h.holiday_date = CAST(g AS date)))")
        assert bad == 0


async def test_reimbursed_claims_are_listed_on_the_payslip_that_paid_them():
    async with sandbox() as (db, _):
        await _require_fixed_seed(db)
        bad = await db.val(
            "SELECT count(*) FROM expense_claims c WHERE c.status = 'REIMBURSED' AND NOT EXISTS (SELECT 1 FROM payslips p"
            " WHERE p.payroll_run_id = c.payroll_run_id AND p.employee_id = c.employee_id"
            " AND p.breakdown->'reimbursement_claim_ids' @> to_jsonb(c.id))")
        assert bad == 0


async def test_not_yet_joined_employees_have_no_leave_history():
    async with sandbox() as (db, _):
        await _require_fixed_seed(db)
        bad = await db.val(
            "SELECT count(*) FROM leave_balances b JOIN employees e ON e.id = b.employee_id WHERE e.status = 'ONBOARDING'"
            " AND (b.used > 0 OR b.pending > 0 OR (b.leave_type = 'CO' AND b.entitled > 0) OR (b.leave_type = 'EL' AND b.entitled > 18))")
        assert bad == 0


async def test_attrition_view_is_populated():
    async with sandbox() as (db, _):
        assert await db.val("SELECT count(*) FROM mv_attrition_features") > 900
