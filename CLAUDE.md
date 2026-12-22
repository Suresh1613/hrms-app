# CLAUDE.md — Creative Genius Solutions AI HRMS

Native Windows, 3-tier, AI-native HRMS for an Indian IT company (1,000 employees, CGS-0001…CGS-1000).
**No Docker / containers / DevOps files** — everything runs on local PostgreSQL + Python venv + Node/Vite + PowerShell.

## Folder boundaries
| Path | Owns | Never put here |
|---|---|---|
| `admin\database\` | `init_db.sql` (roles+DB, superuser only), `schema.sql` + Alembic (`alembic\versions\0001_core_schema.py`), `admin_views.sql` (analytics + `mv_attrition_features` + read-only `v_ro_*` views), `seed_1000_employees.py`, `policies\*.md` (RAG source) | RLS policies |
| `employee\database\` | `rls_policies.sql`, `employee_views.sql` (security_invoker views), `indexes.sql` | Table DDL |
| `employee\backend\` | FastAPI :8001 (self-service, team lead, Copilot) | Admin-only endpoints |
| `admin\backend\` | FastAPI :8002 (SUPER_ADMIN/HR_MANAGER only, AI Command Center, `core\sqlguard.py`) | — |
| `employee\frontend\`, `admin\frontend\` | React 19 + TS strict + Vite + Tailwind v4 + Framer Motion + Recharts + ECharts + Lucide | Business rules |

`app\core\*` is **mirrored** in both backends (identical files except `admin\backend\app\core\sqlguard.py`). Edit the employee copy, then copy to admin:
`Copy-Item employee\backend\app\core\*.py admin\backend\app\core\ -Exclude sqlguard.py`. Same for `app\routers\auth.py`.
Frontend foundation (`src\components\{ui,Shell,Copilot,CommandPalette,EChart,Markdown,AccountSecurity}.tsx`, `src\lib\*` except `portal.ts`/`nav.ts`, `index.css`, `pages\Login.tsx`) is mirrored the same way.

## Port map
| Service | URL |
|---|---|
| Employee API | http://localhost:8001 (`/health`, `ws://localhost:8001/ws/employee`; `/docs` only with `-Dev`) |
| Admin API | http://localhost:8002 (`/health`, `ws://localhost:8002/ws/admin`; `/docs` only with `-Dev`) |
| Employee UI | http://localhost:5173 |
| Admin UI | http://localhost:5174 |

## PostgreSQL
- DB `cgs_hrms` (TZ Asia/Kolkata), owner/app role `cgs_app` (NOSUPERUSER, NOBYPASSRLS). Role passwords are random and live **only** in `backend\.env` (`DATABASE_URL` / `READONLY_DATABASE_URL`, same in both backends); `setup-db.ps1` and `reset-postgres-password.ps1` read them from `admin\backend\.env`. Never write them into scripts or docs.
- `cgs_readonly`: `default_transaction_read_only=on`, `statement_timeout=5s`, SELECT only on `v_department_headcount`, `v_attendance_daily`, `v_payroll_aggregates`, `v_ro_*` (no PII).
- pgvector optional: if absent, embeddings are `DOUBLE PRECISION[]` + `cgs_cosine_similarity()`; FTS fallback.
- RLS context per transaction: `set_config('app.current_user_id'|'app.current_employee_id'|'app.current_user_role', …, true)` (= `SET LOCAL`). Tables use `FORCE ROW LEVEL SECURITY` because `cgs_app` owns them. `SYSTEM` role context is for trusted internals (login, seed) only.
- `audit_logs` is append-only (trigger blocks UPDATE/DELETE/TRUNCATE).

## RBAC matrix
| Capability | SUPER_ADMIN | HR_MANAGER | TEAM_LEAD | EMPLOYEE |
|---|---|---|---|---|
| Admin portal (:5174) | ✅ | ✅ | ❌ | ❌ |
| Self-service (own attendance, leave, payslips, OKRs, expenses, assets, tickets, LMS, Copilot) | ✅ | ✅ | ✅ | ✅ |
| Team approvals, rosters, OKR reviews, burnout alerts (reporting subtree) | ✅ | ✅ | ✅ | ❌ |
| Employee lifecycle, ATS, payroll run + anomaly scan, policies, LMS, helpdesk, assets | ✅ | ✅ | ❌ | ❌ |
| Payroll lock/unlock/publish, role assignment, PII reveal, security settings, audit logs | ✅ | ❌ | ❌ | ❌ |
| Payslips visibility | all | all | **own only** | own only |

Guards: FastAPI `require_roles(...)` + admin-portal audience check + PostgreSQL RLS (defense in depth).

## Security baseline (keep these when changing code)
- Each API trusts only its own UI origin (`ALLOWED_ORIGINS`, default employee :5173 / admin :5174): CORS, the WebSocket `Origin` check and `_check_origin` on login/refresh/logout (SameSite does not separate localhost ports). `ALLOWED_HOSTS` blocks DNS rebinding.
- WebSockets authenticate with a first frame `{"type":"auth","token":...}` - never put tokens in URLs.
- `get_db`/`auth_db` re-check the users row (active + same role) on every request.
- `BodyLimit` caps bodies (1 MB JSON, 9 MB multipart); uploads go through `common.read_upload` (type allow-list, size cap, magic bytes).
- Docs/OpenAPI are off unless `ENABLE_DOCS=true`; `APP_ENV=production` (Secure refresh cookie). Tests force `APP_ENV=development` + host `test` in `conftest.py`.
- Seeded non-demo accounts must change `Welcome@2026` at first sign-in.

## UI design system - "Halcyon" (see `.claude\skills\halcyon-ui\SKILL.md`)
Replaced claymorphism on 2026-12-16 at the user's request; built from 21st.dev components (Dashboard Shell by isaiahbjork, Command Palette by vovalopuh13, Split Sign In by diarmuradi).
Light canvas `#f7f3ea` / card `#fffcf6` (default), dark `#111111` / `#141414`; single accent `#ec7d43` (dark `#ec5c13`); status success `#2f9e6b`, warning `#c98a1b`, danger `#d4553a`, info `#3b7fc4`.
Classes `surface`, `surface-sm`, `panel-inset`, `field`, `num`; tokens use shadcn names (`bg-card`, `text-muted-foreground`, `border-border`, `bg-primary`). 21st design context: `<app>\frontend\.21st\design.json`.

## Gemini
`google-genai` SDK. `.env`: `GEMINI_API_KEY` (blank ⇒ rule-based fallback + UI banner, never crashes), `GEMINI_FLASH_MODEL=gemini-3.5-flash`, `GEMINI_PRO_MODEL=gemini-3.8-flash`, `GEMINI_EMBEDDING_MODEL=gemini-embedding-001`.
All state-changing AI tool calls → `ai_action_logs` PENDING → Confirm & Execute card → `confirm_action()`.
After adding a key, re-embed policies: Admin → HR Policies → "Re-embed all".

## Commands (PowerShell, from repo root)
```powershell
.\setup-db.ps1                      # bootstrap (asks postgres pw once) + alembic + views + RLS + seed
.\start-all.ps1                     # 4 windows: :8001 :8002 :5173 :5174 - production mode (built UIs + CSP, no reload, no /docs)
.\start-all.ps1 -Dev                # hot reload + /docs on both APIs
.\start-all.ps1 -EmployeeUiPort 5175 # if another app holds :5173 (employee API CORS follows)
cd employee\backend; .\.venv\Scripts\python -m pytest -q
cd admin\backend;    .\.venv\Scripts\python -m pytest -q
cd employee\frontend; npm run build
cd admin\frontend;    npm run build
```
If the postgres password is unknown: `reset-postgres-password.ps1` (Administrator).
