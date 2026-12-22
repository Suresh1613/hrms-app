---
name: indian-payroll-engine
description: Indian payroll rules used by the CGS HRMS - INR formatting, CTC split, EPF, ESI, Professional Tax, Old/New regime TDS (FY 2026-27), gratuity, FnF and the reportlab payslip layout. Use when touching app\core\payroll.py, payroll runs, payslips, Form 16 or tax regime screens.
---

# Indian Payroll Engine

Source of truth: `employee\backend\app\core\payroll.py` (mirrored to admin). Pure functions, `Decimal`, rounded to whole rupees (`ROUND_HALF_UP`). Tests: `tests\test_payroll_math.py`.

## CTC split (monthly)
| Component | Rule |
|---|---|
| Basic | 40% of CTC/12 |
| HRA | 50% of Basic (metro) |
| Employer EPF | 12% × min(Basic, ₹15,000) → max ₹1,800 |
| Gratuity provision | Basic × 15/26 ÷ 12 |
| Performance bonus | 5% of CTC ÷ 12 (paid monthly) |
| Special allowance | balancing figure (must be ≥ 0) |

## Deductions
- **EPF** employee 12% × min(Basic, 15,000); employer matches (not deducted).
- **ESI** if monthly earned gross ≤ ₹21,000: employee 0.75%, employer 3.25% (ceil).
- **Professional Tax** (Karnataka): ≤15,000 → 0; 15,001–20,000 → ₹150; >20,000 → ₹200 (default).
- **TDS** = projected annual tax ÷ 12 on structure gross × 12 (reimbursements excluded).
- **LOP**: earnings prorated by (working_days − lop)/working_days; working days exclude weekends + NATIONAL holidays.

## Tax regimes (FY 2026-27)
- **New (default)**: std deduction ₹75,000; slabs 0–4L 0%, 4–8L 5%, 8–12L 10%, 12–16L 15%, 16–20L 20%, 20–24L 25%, >24L 30%; 87A full rebate if taxable ≤ ₹12L with marginal relief.
- **Old**: std deduction ₹50,000; HRA exemption min(HRA, rent − 10% basic, 50% basic); 80C ≤1.5L; 80D ≤75k; 24(b) ≤2L; 80CCD(1B) ≤50k; slabs 0–2.5L 0, 2.5–5L 5%, 5–10L 20%, >10L 30%; 87A rebate ≤₹12,500 if taxable ≤ ₹5L.
- Surcharge 10/15/25% (37% old >5Cr); 4% Health & Education cess. `compare_regimes()` drives the optimizer UI.

## Gratuity & FnF
- Payable = Basic × 15/26 × completed years (≥ 6 months rounds up), only after 5 years.
- FnF = pending salary (gross/30 × days) + EL encashment (Basic/26 × EL balance) + gratuity − notice shortfall − asset recovery.

## Formatting
- API/UI: `inr()` → `₹12,34,567` (Indian grouping). PDF uses "Rs." because built-in Helvetica lacks ₹.
- Payslip PDF (`core\pdf.py`, reportlab): header (company/address), employee block (masked PAN/bank, UAN, regime, days/LOP), Earnings | Deductions table, Net Pay, employer contributions footnote.

## Process
DRAFT → `POST /admin/payroll/runs` (PROCESSED, all eligible employees in one txn) → anomaly scan (net swing >15%, duplicate receipts, unapproved absence, PF/ESI/TDS mismatch) → SUPER_ADMIN lock (marks synced expenses REIMBURSED) → publish (notifies all) ; unlock is SUPER_ADMIN only and audited.
