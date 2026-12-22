"""NL-to-SQL guardrails (pure, no DB)."""
import pytest
from fastapi import HTTPException

from app.core.sqlguard import chart_spec, validate

OK = [
    "SELECT department, headcount FROM v_department_headcount",
    "WITH x AS (SELECT department, risk_score FROM v_ro_attrition) SELECT department, avg(risk_score) FROM x GROUP BY 1",
    "select work_date, sum(present) from v_attendance_daily group by 1 order by 1",
]
BAD = [
    "DELETE FROM employees",
    "SELECT * FROM employees",                                   # base table not allowed
    "SELECT * FROM users",
    "SELECT 1; DROP TABLE users",
    "SELECT * FROM v_ro_employees -- comment",
    "SELECT pg_sleep(10)",
    "SELECT * FROM pg_catalog.pg_user",
    "SELECT set_config('app.current_user_role', 'SYSTEM', true)",
    "UPDATE v_ro_employees SET status = 'EXITED'",
    "SELECT * INTO hack FROM v_ro_employees",
    "SELECT * FROM v_ro_employees FOR UPDATE",
    "COPY (SELECT 1) TO 'c:/x.csv'",
    "SELECT * FROM information_schema.tables",
]


@pytest.mark.parametrize("sql", OK)
def test_allows_safe_selects(sql):
    out = validate(sql)
    assert out.startswith("SELECT * FROM (") and out.endswith("LIMIT 500")


@pytest.mark.parametrize("sql", BAD)
def test_blocks_dangerous_sql(sql):
    with pytest.raises(HTTPException):
        validate(sql)


def test_chart_spec():
    rows = [{"department": "QA", "n": 3}, {"department": "SE", "n": 9}]
    assert chart_spec(["department", "n"], rows) == {"type": "pie", "x": "department", "y": ["n"]}
    assert chart_spec(["work_date", "present"], [{"work_date": "2026-12-01", "present": 1}])["type"] == "line"
