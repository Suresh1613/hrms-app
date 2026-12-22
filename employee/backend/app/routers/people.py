"""/api/v1/profile/*, /api/v1/directory/* — self profile (masked PII), notifications, directory + org chart."""
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from ..core.crypto import mask
from ..core.db import DB
from ..core.security import Principal, current_principal, get_db

router = APIRouter(prefix="/api/v1", tags=["people"])


class ProfilePatch(BaseModel):
    phone: str | None = Field(default=None, pattern=r"^(\+?[0-9 ]{10,16})?$")
    skills: list[str] | None = Field(default=None, max_length=25)


@router.get("/profile")
async def profile(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    e = await db.one(
        "SELECT e.*, d.name AS department, m.full_name AS manager_name, u.role, u.mfa_enabled FROM employees e"
        " JOIN departments d ON d.id = e.department_id LEFT JOIN employees m ON m.id = e.manager_id"
        " JOIN users u ON u.employee_id = e.id WHERE e.id = :e", e=p.employee_id)
    for k in ("pan_enc", "aadhaar_enc", "bank_account_enc"):
        e.pop(k, None)
    e["pan_masked"], e["aadhaar_masked"] = mask(e.pop("pan_last4"), 10), mask(e.pop("aadhaar_last4"), 12)
    e["bank_masked"] = mask(e.pop("bank_last4"), 12)
    e["salary"] = await db.one("SELECT * FROM salary_structures WHERE employee_id = :e AND is_current ORDER BY effective_from DESC LIMIT 1",
                               e=p.employee_id)
    e["reports"] = await db.all("SELECT id, emp_code, full_name, designation FROM employees WHERE manager_id = :e ORDER BY full_name", e=p.employee_id)
    return e


@router.patch("/profile")
async def update_profile(body: ProfilePatch, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    if body.phone is not None:
        await db.exec("UPDATE employees SET phone = :v, updated_at = now() WHERE id = :e", v=body.phone or None, e=p.employee_id)
    if body.skills is not None:
        await db.exec("UPDATE employees SET skills = :v, updated_at = now() WHERE id = :e",
                      v=[s.strip()[:40] for s in body.skills if s.strip()], e=p.employee_id)
    return {"ok": True}


@router.get("/profile/notifications")
async def notifications(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    rows = await db.all("SELECT * FROM notifications WHERE employee_id = :e ORDER BY created_at DESC LIMIT 30", e=p.employee_id)
    return {"items": rows, "unread": sum(1 for r in rows if not r["is_read"])}


@router.post("/profile/notifications/read")
async def read_notifications(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    await db.exec("UPDATE notifications SET is_read = true WHERE employee_id = :e AND NOT is_read", e=p.employee_id)
    return {"ok": True}


@router.get("/directory")
async def directory(q: str = "", department_id: int | None = None, work_mode: str | None = None, location: str | None = None,
                    role: str | None = None, page: int = Query(1, ge=1), size: int = Query(24, ge=1, le=100),
                    db: DB = Depends(get_db)):
    where = ["(:q = '' OR full_name ILIKE '%' || :q || '%' OR emp_code ILIKE '%' || :q || '%' OR designation ILIKE '%' || :q || '%'"
             " OR EXISTS (SELECT 1 FROM unnest(skills) s WHERE s ILIKE '%' || :q || '%'))"]
    params: dict = {"q": q.strip()}
    for col, val in (("department_id", department_id), ("work_mode", work_mode), ("location", location), ("role", role)):
        if val:
            where.append(f"{col} = :{col}")
            params[col] = val
    sql_where = " AND ".join(where)
    total = await db.val(f"SELECT count(*) FROM v_employee_directory WHERE {sql_where}", **params)
    rows = await db.all(f"SELECT * FROM v_employee_directory WHERE {sql_where} ORDER BY emp_code LIMIT :lim OFFSET :off",
                        **params, lim=size, off=(page - 1) * size)
    return {"items": rows, "total": total, "page": page, "size": size}


@router.get("/directory/filters")
async def directory_filters(db: DB = Depends(get_db)):
    return {"departments": await db.all("SELECT id, name, code FROM departments ORDER BY name"),
            "locations": [r["location"] for r in await db.all("SELECT DISTINCT location FROM employees ORDER BY 1")],
            "work_modes": ["HYBRID", "WFH", "OFFICE"], "roles": ["SUPER_ADMIN", "HR_MANAGER", "TEAM_LEAD", "EMPLOYEE"]}


@router.get("/directory/org-chart")
async def org_chart(root: int | None = None, depth: int = Query(2, ge=1, le=4), db: DB = Depends(get_db)):
    """Returns a subtree (lazy-expandable). Default root = CEO (no manager)."""
    if root is None:
        root = await db.val("SELECT id FROM employees WHERE manager_id IS NULL ORDER BY id LIMIT 1")
    rows = await db.all(
        "WITH RECURSIVE t AS (SELECT id, manager_id, 0 AS lvl FROM employees WHERE id = :r"
        " UNION ALL SELECT e.id, e.manager_id, t.lvl + 1 FROM employees e JOIN t ON e.manager_id = t.id WHERE t.lvl < :d)"
        " SELECT v.id, v.emp_code, v.full_name, v.designation, v.department, v.work_mode, v.role, v.manager_id, t.lvl,"
        " (SELECT count(*) FROM employees c WHERE c.manager_id = v.id) AS reports"
        " FROM t JOIN v_employee_directory v ON v.id = t.id ORDER BY t.lvl, v.full_name", r=root, d=depth)
    if not rows:
        raise HTTPException(404, "Employee not found")
    nodes = {r["id"]: {**r, "children": []} for r in rows}
    for r in rows[1:]:
        if r["manager_id"] in nodes:
            nodes[r["manager_id"]]["children"].append(nodes[r["id"]])
    chain = await db.all("WITH RECURSIVE up AS (SELECT id, manager_id, full_name FROM employees WHERE id = :r"
                         " UNION ALL SELECT e.id, e.manager_id, e.full_name FROM employees e JOIN up ON e.id = up.manager_id)"
                         " SELECT id, full_name FROM up", r=root)
    return {"root": nodes[root], "breadcrumb": list(reversed(chain))}


@router.get("/directory/{emp_id}")
async def directory_person(emp_id: int, db: DB = Depends(get_db)):
    row = await db.one("SELECT * FROM v_employee_directory WHERE id = :i", i=emp_id)
    if not row:
        raise HTTPException(404, "Employee not found")
    row["reports"] = await db.all("SELECT id, full_name, designation FROM employees WHERE manager_id = :i ORDER BY full_name", i=emp_id)
    return row
