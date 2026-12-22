"""Read-only NL-to-SQL guardrails: exactly one SELECT over an allow-list of non-PII views, no dangerous
functions, enforced LIMIT; executed on the cgs_readonly role inside a READ ONLY transaction."""
import re
from datetime import date, datetime
from decimal import Decimal

import sqlglot
from fastapi import HTTPException
from sqlalchemy import text
from sqlglot import exp
from sqlglot.optimizer.normalize_identifiers import normalize_identifiers
from sqlglot.optimizer.scope import traverse_scope

from .db import ro_engine, set_context

ALLOWED_VIEWS = {
    "v_department_headcount", "v_attendance_daily", "v_payroll_aggregates", "v_ro_employees", "v_ro_attendance",
    "v_ro_leaves", "v_ro_tickets", "v_ro_expenses", "v_ro_assets", "v_ro_learning", "v_ro_recruitment", "v_ro_attrition",
}
BLOCKED_FUNCS = re.compile(r"^(pg_|lo_|dblink|set_config|current_setting|query_to_xml|table_to_xml|cursor_to_xml|txid_|"
                           r"inet_|version$|current_user$|session_user$|has_.*privilege)", re.I)
BLOCKED_WORDS = re.compile(r"\b(insert|update|delete|merge|drop|alter|create|grant|revoke|truncate|copy|vacuum|analyze|"
                           r"execute|call|listen|notify|lock|reindex|cluster|comment|security|prepare|deallocate|refresh)\b", re.I)
FORBIDDEN_NODES = (exp.Insert, exp.Update, exp.Delete, exp.Create, exp.Drop, exp.Alter, exp.Command, exp.Merge,
                   exp.Into, exp.Lock, exp.Copy, exp.TruncateTable, exp.Set)
MAX_ROWS = 500


def _strip_literals(sql: str) -> str:
    return re.sub(r"'(?:[^']|'')*'", "''", sql)


def _cte_references(tree: exp.Expr) -> set[int]:
    """ids of Table nodes that resolve to a CTE visible in their own scope (PostgreSQL resolution rules:
    a non-recursive CTE cannot see itself, a CTE inside a subquery is invisible outside it)."""
    refs: set[int] = set()
    try:
        scopes = traverse_scope(tree)
    except Exception:
        return refs  # fail closed: every non-allow-listed name is then rejected
    for sc in scopes:
        for t in sc.tables:
            if not t.db and t.name in sc.cte_sources:
                refs.add(id(t))
    return refs


def validate(sql: str) -> str:
    """Returns the normalized, LIMIT-wrapped SELECT or raises HTTPException(400)."""
    s = (sql or "").strip().rstrip(";").strip()
    if not s:
        raise HTTPException(400, "Empty query")
    bare = _strip_literals(s)
    if ";" in bare or "--" in bare or "/*" in bare:
        raise HTTPException(400, "Only a single statement without comments is allowed")
    if BLOCKED_WORDS.search(bare):
        raise HTTPException(400, "Only read-only SELECT queries are allowed")
    try:
        stmts = sqlglot.parse(s, read="postgres")
    except sqlglot.errors.SqlglotError as e:  # ParseError and TokenError (e.g. an unterminated quote)
        raise HTTPException(400, f"SQL parse error: {str(e)[:160]}")
    if len(stmts) != 1 or stmts[0] is None:
        raise HTTPException(400, "Exactly one statement is required")
    tree = normalize_identifiers(stmts[0], dialect="postgres")
    if not isinstance(tree, (exp.Select, exp.Union, exp.Intersect, exp.Except)):
        raise HTTPException(400, "Only SELECT statements are allowed")
    for node in tree.walk():
        if isinstance(node, FORBIDDEN_NODES):
            raise HTTPException(400, f"Forbidden construct: {type(node).__name__}")
    cte_refs = _cte_references(tree)
    for t in tree.find_all(exp.Table):
        name = t.name.lower()
        if t.db and t.db.lower() != "public":
            raise HTTPException(400, f"Schema '{t.db}' is not allowed")
        if name not in ALLOWED_VIEWS and id(t) not in cte_refs:
            raise HTTPException(400, f"Table '{name}' is not in the analytics allow-list")
    for f in tree.find_all(exp.Func):
        fname = f.name if isinstance(f, exp.Anonymous) else (f.sql_name() or "")
        if BLOCKED_FUNCS.match(fname or ""):
            raise HTTPException(400, f"Function '{fname}' is not allowed")
    return f"SELECT * FROM ({tree.sql(dialect='postgres')}) AS q LIMIT {MAX_ROWS}"


def _json_safe(v):
    if isinstance(v, Decimal):
        return float(v)
    if isinstance(v, (date, datetime)):
        return v.isoformat()
    return v


async def run_readonly(sql: str, role: str, user_id: int, employee_id: int) -> dict:
    safe = validate(sql)
    async with ro_engine.connect() as conn:
        await conn.execute(text("SET TRANSACTION READ ONLY"))
        try:
            await set_context(conn, user_id, employee_id, role)
            res = await conn.execute(text(safe))
            cols = list(res.keys())
            rows = [{c: _json_safe(v) for c, v in zip(cols, r)} for r in res.fetchall()]
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(400, f"Query failed: {str(e).splitlines()[0][:200]}")
        finally:
            await conn.rollback()
    return {"sql": safe, "columns": cols, "rows": rows, "chart": chart_spec(cols, rows)}


def chart_spec(cols: list[str], rows: list[dict]) -> dict | None:
    if not rows or len(cols) < 2:
        return None
    numeric = [c for c in cols if all(isinstance(r[c], (int, float)) or r[c] is None for r in rows)]
    labels = [c for c in cols if c not in numeric]
    if not numeric:
        return None
    x = labels[0] if labels else cols[0]
    y = [c for c in numeric if c != x][:4]
    if not y:
        return None
    is_time = bool(re.search(r"date|month|day|week|period|_at$", x, re.I))
    kind = "line" if is_time else ("pie" if len(y) == 1 and len(rows) <= 8 else "bar")
    return {"type": kind, "x": x, "y": y}
