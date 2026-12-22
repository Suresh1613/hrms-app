-- Fast self-service views. security_invoker = true -> the caller's RLS context applies.

CREATE OR REPLACE VIEW v_employee_directory WITH (security_invoker = true) AS
SELECT e.id, e.emp_code, e.full_name, e.first_name, e.last_name, e.email, e.phone, e.designation, e.grade,
       e.work_mode, e.location, e.status, e.date_of_joining, e.skills, e.manager_id,
       d.id AS department_id, d.name AS department, m.full_name AS manager_name, u.role
FROM employees e
JOIN departments d ON d.id = e.department_id
LEFT JOIN employees m ON m.id = e.manager_id
LEFT JOIN app_employee_roles() u ON u.employee_id = e.id   -- users is own-row only under RLS
WHERE e.status <> 'EXITED';

CREATE OR REPLACE VIEW v_my_leave_balances WITH (security_invoker = true) AS
SELECT b.employee_id, b.year, b.leave_type, t.name, t.color, b.entitled, b.used, b.pending,
       (b.entitled - b.used - b.pending) AS available
FROM leave_balances b JOIN leave_types t ON t.code = b.leave_type;

CREATE OR REPLACE VIEW v_attendance_monthly WITH (security_invoker = true) AS
SELECT a.employee_id, date_trunc('month', a.work_date)::date AS month,
       count(*) FILTER (WHERE a.status IN ('PRESENT','HALF_DAY')) AS present_days,
       count(*) FILTER (WHERE a.work_mode = 'WFH' AND a.status = 'PRESENT') AS wfh_days,
       count(*) FILTER (WHERE a.work_mode = 'OFFICE' AND a.status = 'PRESENT') AS office_days,
       count(*) FILTER (WHERE a.is_late) AS late_days,
       round(sum(a.overtime_minutes) / 60.0, 1) AS overtime_hours,
       round(avg(a.worked_minutes) FILTER (WHERE a.worked_minutes > 0) / 60.0, 2) AS avg_worked_hours,
       to_char(make_time(0, 0, 0) + avg(a.check_in::time - time '00:00') FILTER (WHERE a.check_in IS NOT NULL), 'HH24:MI') AS avg_check_in
FROM attendance_logs a
GROUP BY a.employee_id, date_trunc('month', a.work_date);

CREATE OR REPLACE VIEW v_my_payslips WITH (security_invoker = true) AS
SELECT p.id, p.employee_id, p.period_month, r.status AS run_status, p.gross, p.total_deductions, p.net_pay,
       p.epf_employee, p.professional_tax, p.tds, p.esi_employee, p.tax_regime
FROM payslips p JOIN payroll_runs r ON r.id = p.payroll_run_id
WHERE r.status IN ('LOCKED', 'PUBLISHED');

CREATE OR REPLACE VIEW v_team_members WITH (security_invoker = true) AS
SELECT e.id, e.emp_code, e.full_name, e.designation, e.work_mode, e.manager_id, d.name AS department
FROM employees e JOIN departments d ON d.id = e.department_id
WHERE e.id = ANY ((SELECT app_team_ids())::bigint[]) AND e.id <> app_employee_id() AND e.status <> 'EXITED';
