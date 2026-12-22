# Creative Genius Solutions — AI-Native HRMS

A complete, native-Windows, 3-tier HRMS for an Indian IT company with **1,000 employees** (`CGS-0001`…`CGS-1000`), built with
PostgreSQL 14+ · Python FastAPI · React 19 + TypeScript + Vite + Tailwind · Google Gemini 2.5 (`google-genai`).
No Docker, no containers, no CI/DevOps files.

| Portal | UI | API | Who |
|---|---|---|---|
| Employee Portal | http://localhost:5173 | http://localhost:8001 | Everyone (self-service, Team Lead tools, AI Copilot) |
| Admin Portal / AI Command Center | http://localhost:5174 | http://localhost:8002 | SUPER_ADMIN, HR_MANAGER |

## Quick start (PowerShell)
Prerequisites: PostgreSQL 14+ (Windows service), Python 3.12, Node 20+.

```powershell
cd "C:\Users\Support\Desktop\3 tier"
powershell -ExecutionPolicy Bypass -File .\setup-db.ps1     # asks the postgres password once, then migrates + seeds 1,000 employees
powershell -ExecutionPolicy Bypass -File .\start-all.ps1    # opens 4 windows: :8001 :8002 :5173 :5174 (production mode)
```
Development (hot reload, API docs at `/docs`): `.\start-all.ps1 -Dev`.
Port 5173 taken by another app? `.\start-all.ps1 -EmployeeUiPort 5175` runs the employee UI there and lets the employee API accept it.
Forgot the postgres password? Run `reset-postgres-password.ps1` once from an **Administrator** PowerShell (it restores original auth afterwards).

## Demo accounts
Password for all four: **`Cgs@Demo2026!`**

| Email | Role |
|---|---|
| `superadmin@creativegeniussolutions.in` | SUPER_ADMIN (CEO, CGS-0001) |
| `hrmanager@creativegeniussolutions.in` | HR_MANAGER (Head of People) |
| `teamlead@creativegeniussolutions.in` | TEAM_LEAD (Software Engineering) |
| `employee@creativegeniussolutions.in` | EMPLOYEE (reports to the demo team lead) |

All other seeded employees: `<first>.<last>@creativegeniussolutions.in` / `Welcome@2026` - a one-time password that must be changed at first sign-in.

## Gemini API key
AI works out of the box in **rule-based fallback mode** (UI shows a banner). To enable Gemini:
1. Get a key at https://aistudio.google.com/apikey
2. Put it in **both** `employee\backend\.env` and `admin\backend\.env`: `GEMINI_API_KEY=...`
3. Restart the two API windows, then Admin Portal → *HR Policies (RAG)* → **Re-embed all** to switch RAG to Gemini embeddings.

Models are configurable: `GEMINI_FLASH_MODEL=gemini-3.5-flash`, `GEMINI_PRO_MODEL=gemini-3.8-flash`, `GEMINI_EMBEDDING_MODEL=gemini-embedding-001`.

## What's inside
**11 HRMS modules** (DB tables + APIs + UI): Directory & interactive org chart · Attendance, hybrid roster & shifts (10:00–19:00 IST, 15-min grace, late/overtime, regularization, opt-in webcam Face-ID with consent + fallback) · Leave (CL/SL/EL/Comp-Off/Parental/Optional, balances, team calendar, TL→HR approvals) · Indian payroll (CTC builder, EPF/ESI/PT/TDS old & new regime, batch run for 1,000, AI anomaly scan, lock/publish, PDF payslips, Form 16) · Recruitment ATS (Kanban, interviews, AI resume parsing + fit score) · Onboarding/Offboarding (checklists, KYC, IT asset trigger, exit interview, clearance, FnF) · Performance & OKRs (weighted KRs, self/manager/360) · Expenses (Gemini Vision receipt OCR, policy checks, payroll sync) · IT Assets · HR & IT Helpdesk (SLA timers, AI triage, policy-grounded suggestions) · Learning (tracks, certificates, AI skill-gap).

**AI**: Copilot dock + **Ctrl+K** palette with voice (Web Speech API) and **Confirm & Execute** cards for every state change · daily 10 AM brief · career coach · private burnout score · payslip explainer + regime optimizer · policy RAG with citations · attrition/flight-risk (Low→Critical, explainable) · resume ranking · payroll anomaly detection · read-only **NL-to-SQL** with auto charts · letter generator (offer/appointment/appraisal/experience, PDF) · helpdesk triage · live Org Pulse over WebSockets.

**Security**: Argon2id · 15-min JWT + HttpOnly rotating refresh tokens with reuse detection · TOTP MFA + recovery codes (enforceable) · FastAPI RBAC + PostgreSQL RLS (`SET LOCAL` context, FORCE RLS) · Fernet-encrypted PAN/Aadhaar/bank with masking · append-only audit log · each API trusts only its own UI (CORS, WebSocket Origin, CSRF Origin check on cookie endpoints, Host allow-list) · WebSocket auth by first frame, never the URL · per-request account re-check · request-size limits and magic-byte upload checks · CSP and security headers on API and UI · rate limits · random DB role passwords kept only in `backend\.env` · NL-to-SQL via `sqlglot` allow-list on a read-only role.

## UI
The "Halcyon" design system (warm-neutral light by default, one-click dark mode, single orange accent) is built from 21st.dev components — [Dashboard Shell](https://21st.dev/@isaiahbjork/components/app-dashboard-shell), [Command Palette](https://21st.dev/@vovalopuh13/components/command-palette) and a split sign-in layout — adapted to the project's tokens. Rules: `.claude\skills\halcyon-ui\SKILL.md`.

## Layout
```
CLAUDE.md  README.md  setup-db.ps1  start-all.ps1  reset-postgres-password.ps1
.claude\skills\{halcyon-ui, indian-payroll-engine, gemini-ai-orchestrator, postgres-rls-security}\SKILL.md
admin\database\     init_db.sql, schema.sql, alembic\ (0001), admin_views.sql, seed_1000_employees.py, policies\*.md
employee\database\  rls_policies.sql, employee_views.sql, indexes.sql
employee\backend\   FastAPI :8001   (app\core shared, app\routers, tests\)
admin\backend\      FastAPI :8002   (app\core shared + sqlguard, app\routers, tests\)
employee\frontend\  React/Vite :5173
admin\frontend\     React/Vite :5174
```

## Tests & builds
```powershell
cd employee\backend; .\.venv\Scripts\python -m pytest -q     # health, login, refresh rotation/reuse, RBAC, RLS, payroll math, Copilot HITL
cd ..\..\admin\backend; .\.venv\Scripts\python -m pytest -q  # + NL-to-SQL guardrails, read-only role, 1,000-employee payroll batch
cd ..\..\employee\frontend; npm run build
cd ..\..\admin\frontend; npm run build
```
Note: `test_payroll_batch_for_1000_and_anomaly_scan` creates/re-processes the December 2026 payroll run.
