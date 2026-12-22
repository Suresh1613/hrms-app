"""Indian payroll engine (FY 2026-27 rules). Pure functions, Decimal money, rounded to whole rupees.

CTC split (monthly):  Basic 40% of CTC | HRA 50% of Basic | Employer PF 12% of min(Basic, 15,000)
                      Gratuity provision Basic*15/26/12 | Performance bonus 5% of CTC / 12 | Special = balance
Deductions:           EPF 12% of min(Basic, 15,000) | ESI 0.75% if monthly gross <= 21,000 (employer 3.25%)
                      PT (Karnataka slab) | TDS = projected annual tax / 12 (Old or New regime) x paid-days ratio,
                      capped so net pay is never negative
"""
from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_CEILING, ROUND_HALF_UP, Decimal

D = Decimal
PF_RATE = D("0.12")
PF_WAGE_CEILING = D("15000")
ESI_THRESHOLD = D("21000")
ESI_EMPLOYEE = D("0.0075")
ESI_EMPLOYER = D("0.0325")
CESS = D("0.04")

NEW_SLABS = [(400000, 0), (800000, 5), (1200000, 10), (1600000, 15), (2000000, 20), (2400000, 25), (None, 30)]
OLD_SLABS = [(250000, 0), (500000, 5), (1000000, 20), (None, 30)]


def rupees(x) -> Decimal:
    return D(x).quantize(D("1"), rounding=ROUND_HALF_UP)


def inr(x) -> str:
    """Indian digit grouping: 1234567 -> ₹12,34,567."""
    n = int(rupees(x))
    sign, s = ("-" if n < 0 else ""), str(abs(n))
    if len(s) > 3:
        head, tail = s[:-3], s[-3:]
        groups = []
        while len(head) > 2:
            groups.insert(0, head[-2:])
            head = head[:-2]
        if head:
            groups.insert(0, head)
        s = ",".join(groups) + "," + tail
    return f"{sign}₹{s}"


@dataclass
class SalaryStructure:
    ctc_annual: Decimal
    basic: Decimal
    hra: Decimal
    special: Decimal
    bonus: Decimal
    employer_pf: Decimal
    gratuity: Decimal

    @property
    def gross(self) -> Decimal:
        return self.basic + self.hra + self.special + self.bonus

    def as_dict(self) -> dict:
        return {k: float(v) for k, v in self.__dict__.items()} | {"gross_monthly": float(self.gross)}


def build_structure(ctc_annual) -> SalaryStructure:
    ctc = D(ctc_annual)
    monthly = ctc / 12
    basic = rupees(monthly * D("0.40"))
    hra = rupees(basic * D("0.50"))
    employer_pf = rupees(min(basic, PF_WAGE_CEILING) * PF_RATE)
    gratuity = rupees(basic * 15 / 26 / 12)
    bonus = rupees(ctc * D("0.05") / 12)
    special = rupees(monthly - basic - hra - employer_pf - gratuity - bonus)
    if special < 0:
        raise ValueError("CTC too low for standard structure")
    return SalaryStructure(rupees(ctc), basic, hra, special, bonus, employer_pf, gratuity)


def professional_tax(gross_monthly) -> Decimal:
    g = D(gross_monthly)
    if g <= 15000:
        return D(0)
    if g <= 20000:
        return D(150)
    return D(200)


def _slab_tax(taxable: Decimal, slabs) -> Decimal:
    tax, lower = D(0), D(0)
    for upper, rate in slabs:
        top = taxable if upper is None else min(taxable, D(upper))
        if top > lower:
            tax += (top - lower) * D(rate) / 100
        if upper is None or taxable <= upper:
            break
        lower = D(upper)
    return tax


def _surcharge(tax: Decimal, taxable: Decimal, regime: str) -> Decimal:
    # ponytail: no marginal relief on surcharge thresholds; add if salaries cross ₹50L often.
    if taxable > 50_000_000:
        rate = D("0.25") if regime == "NEW" else D("0.37")
    elif taxable > 20_000_000:
        rate = D("0.25")
    elif taxable > 10_000_000:
        rate = D("0.15")
    elif taxable > 5_000_000:
        rate = D("0.10")
    else:
        rate = D(0)
    return tax * rate


@dataclass
class Declarations:
    sec_80c: Decimal = D(0)
    sec_80d: Decimal = D(0)
    rent_paid_annual: Decimal = D(0)
    home_loan_interest: Decimal = D(0)
    nps_80ccd1b: Decimal = D(0)


@dataclass
class TaxResult:
    regime: str
    gross_annual: Decimal
    exemptions: Decimal
    deductions: Decimal
    taxable: Decimal
    slab_tax: Decimal
    rebate: Decimal
    surcharge: Decimal
    cess: Decimal
    total_tax: Decimal
    lines: dict = field(default_factory=dict)

    @property
    def monthly_tds(self) -> Decimal:
        return rupees(self.total_tax / 12)

    def as_dict(self) -> dict:
        d = {k: (float(v) if isinstance(v, Decimal) else v) for k, v in self.__dict__.items() if k != "lines"}
        return d | {"monthly_tds": float(self.monthly_tds), "lines": {k: float(v) for k, v in self.lines.items()}}


def income_tax(gross_annual, regime: str = "NEW", basic_annual=0, hra_annual=0, decl: Declarations | None = None) -> TaxResult:
    gross, decl = D(gross_annual), decl or Declarations()
    lines: dict[str, Decimal] = {}
    if regime == "NEW":
        lines["standard_deduction"] = D(75000)
        exemptions = D(0)
        deductions = lines["standard_deduction"]
        taxable = max(D(0), gross - deductions)
        slab = _slab_tax(taxable, NEW_SLABS)
        rebate = slab if taxable <= 1_200_000 else D(0)
        if taxable > 1_200_000:  # marginal relief under 87A
            slab = min(slab, taxable - 1_200_000)
    else:
        basic, hra = D(basic_annual), D(hra_annual)
        hra_exempt = D(0)
        if decl.rent_paid_annual > 0:
            hra_exempt = max(D(0), min(hra, D(decl.rent_paid_annual) - basic * D("0.10"), basic * D("0.50")))
        lines["hra_exemption"] = hra_exempt
        lines["standard_deduction"] = D(50000)
        lines["80C"] = min(D(decl.sec_80c), D(150000))
        lines["80D"] = min(D(decl.sec_80d), D(75000))
        lines["24b_home_loan"] = min(D(decl.home_loan_interest), D(200000))
        lines["80CCD_1B"] = min(D(decl.nps_80ccd1b), D(50000))
        exemptions = hra_exempt
        deductions = sum((v for k, v in lines.items() if k != "hra_exemption"), D(0))
        taxable = max(D(0), gross - exemptions - deductions)
        slab = _slab_tax(taxable, OLD_SLABS)
        rebate = min(slab, D(12500)) if taxable <= 500_000 else D(0)
    after_rebate = slab - rebate
    surcharge = _surcharge(after_rebate, taxable, regime)
    cess = (after_rebate + surcharge) * CESS
    total = rupees(after_rebate + surcharge + cess)
    return TaxResult(regime, rupees(gross), rupees(exemptions), rupees(deductions), rupees(taxable), rupees(slab),
                     rupees(rebate), rupees(surcharge), rupees(cess), total, lines)


def compare_regimes(s: SalaryStructure, decl: Declarations | None = None) -> dict:
    gross_annual = s.gross * 12
    old = income_tax(gross_annual, "OLD", s.basic * 12, s.hra * 12, decl)
    new = income_tax(gross_annual, "NEW")
    better = "NEW" if new.total_tax <= old.total_tax else "OLD"
    return {"old": old.as_dict(), "new": new.as_dict(), "recommended": better,
            "annual_saving": float(abs(old.total_tax - new.total_tax))}


@dataclass
class Payslip:
    working_days: int
    paid_days: Decimal
    lop_days: Decimal
    basic: Decimal
    hra: Decimal
    special_allowance: Decimal
    performance_bonus: Decimal
    reimbursements: Decimal
    gross: Decimal
    epf_employee: Decimal
    epf_employer: Decimal
    esi_employee: Decimal
    esi_employer: Decimal
    professional_tax: Decimal
    tds: Decimal
    total_deductions: Decimal
    net_pay: Decimal
    gratuity_accrual: Decimal
    tax_regime: str

    def as_dict(self) -> dict:
        return {k: (float(v) if isinstance(v, Decimal) else v) for k, v in self.__dict__.items()}


def compute_payslip(s: SalaryStructure, working_days: int, lop_days=0, reimbursements=0, regime: str = "NEW",
                    decl: Declarations | None = None) -> Payslip:
    lop = D(lop_days)
    paid = D(working_days) - lop
    ratio = paid / D(working_days)
    basic, hra = rupees(s.basic * ratio), rupees(s.hra * ratio)
    special, bonus = rupees(s.special * ratio), rupees(s.bonus * ratio)
    reimb = rupees(reimbursements)
    earned = basic + hra + special + bonus
    gross = earned + reimb
    epf = rupees(min(basic, PF_WAGE_CEILING) * PF_RATE)
    esi_applicable = earned <= ESI_THRESHOLD
    esi_emp = (earned * ESI_EMPLOYEE).quantize(D("1"), rounding=ROUND_CEILING) if esi_applicable else D(0)
    esi_er = (earned * ESI_EMPLOYER).quantize(D("1"), rounding=ROUND_CEILING) if esi_applicable else D(0)
    pt = professional_tax(earned)
    tax = income_tax(s.gross * 12, regime, s.basic * 12, s.hra * 12, decl)
    # TDS follows the salary actually paid (LOP / proration) and can never push net pay below zero.
    tds = min(rupees(tax.monthly_tds * ratio), max(D(0), earned - epf - esi_emp - pt))
    total_ded = epf + esi_emp + pt + tds
    return Payslip(working_days, paid, lop, basic, hra, special, bonus, reimb, gross, epf, epf, esi_emp, esi_er, pt,
                   tds, total_ded, gross - total_ded, rupees(s.basic * 15 / 26 / 12), regime)


def gratuity_payable(basic_monthly, joining: date, exit_date: date) -> Decimal:
    """Payment of Gratuity Act: Basic * 15/26 * completed years, eligible after 5 years."""
    years = (exit_date - joining).days / 365.25
    completed = int(years + (0.5 if years % 1 >= 0.5 else 0))  # >6 months rounds up
    return rupees(D(basic_monthly) * 15 / 26 * completed) if years >= 5 else D(0)


def full_and_final(s: SalaryStructure, joining: date, last_day: date, days_worked_in_month: int, el_balance,
                   notice_shortfall_days: int = 0, asset_recovery=0) -> dict:
    per_day_gross = s.gross / 30
    salary = rupees(per_day_gross * days_worked_in_month)
    leave_encash = rupees(s.basic / 26 * D(el_balance))
    grat = gratuity_payable(s.basic, joining, last_day)
    notice_recovery = rupees(per_day_gross * notice_shortfall_days)
    net = salary + leave_encash + grat - notice_recovery - rupees(asset_recovery)
    return {"pending_salary": float(salary), "leave_encashment": float(leave_encash), "gratuity": float(grat),
            "notice_recovery": float(notice_recovery), "asset_recovery": float(rupees(asset_recovery)),
            "net_settlement": float(net)}


if __name__ == "__main__":
    s = build_structure(1_200_000)
    p = compute_payslip(s, 22)
    assert s.basic == 40000 and s.hra == 20000 and s.employer_pf == 1800, s
    assert p.epf_employee == 1800 and p.esi_employee == 0 and p.professional_tax == 200, p
    assert income_tax(1_275_000, "NEW").total_tax == 0  # 12L taxable after std deduction -> 87A rebate
    assert inr(1234567) == "₹12,34,567"
    print("payroll self-check ok", p.as_dict())
