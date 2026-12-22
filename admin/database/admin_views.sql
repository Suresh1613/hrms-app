-- Admin analytics views. Owned by cgs_app (security_invoker = false), so RLS is evaluated with the
-- session's app.* context; the API sets HR_MANAGER/SUPER_ADMIN context before querying them.
-- v_ro_* views are the ONLY objects granted to cgs_readonly (NL-to-SQL): no email, phone, PAN, Aadhaar,
-- bank or individual salary columns.

CREATE OR REPLACE VIEW v_department_headcount AS
SELECT d.id AS department_id, d.name AS department,
       count(e.id) FILTER (WHERE e.status IN ('ACTIVE','NOTICE')) AS headcount,
       count(e.id) FILTER (WHERE e.work_mode = 'WFH' AND e.status = 'ACTIVE') AS wfh,
       count(e.id) FILTER (WHERE e.work_mode = 'HYBRID' AND e.status = 'ACTIVE') AS hybrid,
       count(e.id) FILTER (WHERE e.work_mode = 'OFFICE' AND e.status = 'ACTIVE') AS office,
       count(e.id) FILTER (WHERE e.status = 'NOTICE') AS on_notice,
       round(avg(e.ctc_annual) FILTER (WHERE e.status <> 'EXITED'), 0) AS avg_ctc,
       round(avg((current_date - e.date_of_joining) / 365.25) FILTER (WHERE e.status <> 'EXITED'), 1) AS avg_tenure_years
FROM departments d LEFT JOIN employees e ON e.department_id = d.id
GROUP BY d.id, d.name;

CREATE OR REPLACE VIEW v_attendance_daily AS
SELECT a.work_date, d.name AS department,
       count(*) FILTER (WHERE a.status IN ('PRESENT','HALF_DAY')) AS present,
       count(*) FILTER (WHERE a.status IN ('PRESENT','HALF_DAY') AND a.work_mode = 'WFH') AS wfh,
       count(*) FILTER (WHERE a.status IN ('PRESENT','HALF_DAY') AND a.work_mode = 'OFFICE') AS office,
       count(*) FILTER (WHERE a.status = 'ON_LEAVE') AS on_leave,
       count(*) FILTER (WHERE a.is_late) AS late,
       round(avg(a.overtime_minutes) / 60.0, 2) AS avg_overtime_hours
FROM attendance_logs a JOIN employees e ON e.id = a.employee_id JOIN departments d ON d.id = e.department_id
GROUP BY a.work_date, d.name;

CREATE OR REPLACE VIEW v_payroll_aggregates AS
SELECT p.period_month, d.name AS department, r.status AS run_status, count(*) AS headcount,
       sum(p.gross) AS total_gross, sum(p.net_pay) AS total_net, sum(p.epf_employee + p.epf_employer) AS total_pf,
       sum(p.esi_employee + p.esi_employer) AS total_esi, sum(p.professional_tax) AS total_pt, sum(p.tds) AS total_tds
FROM payslips p JOIN payroll_runs r ON r.id = p.payroll_run_id
JOIN employees e ON e.id = p.employee_id JOIN departments d ON d.id = e.department_id
GROUP BY p.period_month, d.name, r.status;

-- Attrition / flight-risk features + explainable score (0-100). Refresh: REFRESH MATERIALIZED VIEW mv_attrition_features
-- Base tables FORCE RLS: without context the WITH DATA build below sees 0 rows. Trusted setup session -> SYSTEM.
SET app.current_user_role = 'SYSTEM';
DROP MATERIALIZED VIEW IF EXISTS mv_attrition_features CASCADE;
CREATE MATERIALIZED VIEW mv_attrition_features AS
WITH att AS (
  SELECT employee_id,
         sum(overtime_minutes) / 60.0 AS overtime_hours_90d,
         count(*) FILTER (WHERE is_late) AS late_days_90d,
         coalesce(stddev_samp(extract(epoch FROM check_in::time) / 60.0), 0) AS checkin_stddev_min,
         count(*) FILTER (WHERE check_out IS NOT NULL AND check_out::time > time '20:30') AS very_late_exits_90d
  FROM attendance_logs WHERE work_date >= current_date - 90 GROUP BY employee_id
), lv AS (
  SELECT employee_id, coalesce(sum(days) FILTER (WHERE start_date >= current_date - 180), 0) AS leave_days_180d,
         current_date - max(end_date) AS days_since_last_leave
  FROM leave_requests WHERE status = 'APPROVED' GROUP BY employee_id
), rv AS (
  SELECT DISTINCT ON (employee_id) employee_id, rating AS last_rating,
         rating - lag(rating) OVER (PARTITION BY employee_id ORDER BY cycle_id) AS rating_trend
  FROM performance_reviews WHERE review_type = 'MANAGER'
  ORDER BY employee_id, cycle_id DESC
), comp AS (
  SELECT id AS employee_id, ctc_annual / nullif(avg(ctc_annual) OVER (PARTITION BY grade), 0) AS comp_ratio FROM employees
), tk AS (
  SELECT employee_id, count(*) AS tickets_90d FROM helpdesk_tickets WHERE created_at >= now() - interval '90 days' GROUP BY employee_id
), f AS (
  SELECT e.id AS employee_id, e.emp_code, e.full_name, e.department_id, d.name AS department, e.designation, e.grade,
         e.work_mode, e.manager_id,
         round(((current_date - e.date_of_joining) / 365.25)::numeric, 1) AS tenure_years,
         round(coalesce(att.overtime_hours_90d, 0)::numeric, 1) AS overtime_hours_90d,
         coalesce(att.late_days_90d, 0) AS late_days_90d,
         round(coalesce(att.checkin_stddev_min, 0)::numeric, 1) AS checkin_stddev_min,
         coalesce(att.very_late_exits_90d, 0) AS very_late_exits_90d,
         coalesce(lv.leave_days_180d, 0) AS leave_days_180d,
         coalesce(lv.days_since_last_leave, (current_date - e.date_of_joining)) AS days_since_last_leave,
         rv.last_rating, coalesce(rv.rating_trend, 0) AS rating_trend,
         round(coalesce(comp.comp_ratio, 1)::numeric, 2) AS comp_ratio,
         coalesce(tk.tickets_90d, 0) AS tickets_90d
  FROM employees e JOIN departments d ON d.id = e.department_id
  LEFT JOIN att ON att.employee_id = e.id LEFT JOIN lv ON lv.employee_id = e.id
  LEFT JOIN rv ON rv.employee_id = e.id LEFT JOIN comp ON comp.employee_id = e.id
  LEFT JOIN tk ON tk.employee_id = e.id
  WHERE e.status IN ('ACTIVE','NOTICE')
), s AS (
  SELECT f.*,
    least(100, round(
        least(overtime_hours_90d / 80.0, 1) * 22                                     -- sustained overtime
      + least(late_days_90d / 20.0, 1) * 8                                          -- punctuality drift
      + least(checkin_stddev_min / 60.0, 1) * 10                                    -- attendance variance
      + CASE WHEN tenure_years BETWEEN 1.5 AND 3.5 THEN 14 WHEN tenure_years < 1 THEN 6 ELSE 3 END  -- tenure band
      + least(greatest(days_since_last_leave - 90, 0) / 120.0, 1) * 12              -- no recent break
      + CASE WHEN last_rating IS NULL THEN 4 WHEN last_rating < 2.5 THEN 14 WHEN last_rating < 3.5 THEN 6 ELSE 0 END
      + CASE WHEN rating_trend < 0 THEN 8 ELSE 0 END
      + CASE WHEN comp_ratio < 0.9 THEN 12 WHEN comp_ratio < 1 THEN 5 ELSE 0 END    -- below-band pay
    ))::int AS risk_score
  FROM f
)
SELECT s.*, CASE WHEN risk_score >= 70 THEN 'Critical' WHEN risk_score >= 50 THEN 'High'
                 WHEN risk_score >= 30 THEN 'Medium' ELSE 'Low' END AS risk_band
FROM s;

CREATE UNIQUE INDEX ix_mv_attrition_emp ON mv_attrition_features (employee_id);

-- ---------- read-only (NL-to-SQL) surface ----------
CREATE OR REPLACE VIEW v_ro_employees AS
SELECT e.emp_code, e.full_name, d.name AS department, e.designation, e.grade, e.work_mode, e.location, e.status,
       e.date_of_joining, round(((current_date - e.date_of_joining) / 365.25)::numeric, 1) AS tenure_years,
       u.role, m.emp_code AS manager_code
FROM employees e JOIN departments d ON d.id = e.department_id
LEFT JOIN users u ON u.employee_id = e.id LEFT JOIN employees m ON m.id = e.manager_id;

CREATE OR REPLACE VIEW v_ro_attendance AS
SELECT e.emp_code, d.name AS department, a.work_date, a.work_mode, a.status, a.is_late,
       round(a.worked_minutes / 60.0, 2) AS worked_hours, round(a.overtime_minutes / 60.0, 2) AS overtime_hours
FROM attendance_logs a JOIN employees e ON e.id = a.employee_id JOIN departments d ON d.id = e.department_id;

CREATE OR REPLACE VIEW v_ro_leaves AS
SELECT e.emp_code, d.name AS department, l.leave_type, l.start_date, l.end_date, l.days, l.status
FROM leave_requests l JOIN employees e ON e.id = l.employee_id JOIN departments d ON d.id = e.department_id;

CREATE OR REPLACE VIEW v_ro_tickets AS
SELECT t.ticket_no, d.name AS department, t.category, t.team, t.priority, t.status, t.sentiment, t.created_at,
       t.resolved_at, (coalesce(t.resolved_at, now()) > t.sla_due_at) AS sla_breached
FROM helpdesk_tickets t JOIN employees e ON e.id = t.employee_id JOIN departments d ON d.id = e.department_id;

CREATE OR REPLACE VIEW v_ro_expenses AS
SELECT d.name AS department, x.category, x.amount, x.status, x.invoice_date
FROM expense_claims x JOIN employees e ON e.id = x.employee_id JOIN departments d ON d.id = e.department_id;

CREATE OR REPLACE VIEW v_ro_assets AS
SELECT asset_type, brand, model, status, purchase_date, warranty_until, purchase_cost FROM it_assets;

CREATE OR REPLACE VIEW v_ro_learning AS
SELECT c.track, c.title AS course, d.name AS department, en.status, en.progress
FROM lms_enrollments en JOIN lms_courses c ON c.id = en.course_id
JOIN employees e ON e.id = en.employee_id JOIN departments d ON d.id = e.department_id;

CREATE OR REPLACE VIEW v_ro_recruitment AS
SELECT r.title AS requisition, d.name AS department, r.status AS requisition_status, c.stage, c.fit_score,
       c.experience_years, c.created_at
FROM candidates c JOIN job_requisitions r ON r.id = c.requisition_id JOIN departments d ON d.id = r.department_id;

CREATE OR REPLACE VIEW v_ro_attrition AS
SELECT emp_code, department, designation, tenure_years, overtime_hours_90d, late_days_90d, risk_score, risk_band
FROM mv_attrition_features;

GRANT SELECT ON v_department_headcount, v_attendance_daily, v_payroll_aggregates, v_ro_employees, v_ro_attendance,
  v_ro_leaves, v_ro_tickets, v_ro_expenses, v_ro_assets, v_ro_learning, v_ro_recruitment, v_ro_attrition TO cgs_readonly;
GRANT USAGE ON SCHEMA public TO cgs_readonly;
