"""Indian payroll engine: pure functions, no DB."""
from datetime import date
from decimal import Decimal as D

from app.core import payroll as pe


def test_structure_split_12_lpa():
    s = pe.build_structure(1_200_000)
    assert s.basic == 40000 and s.hra == 20000
    assert s.employer_pf == 1800                     # 12% of 15,000 ceiling
    assert s.gratuity == pe.rupees(D(40000) * 15 / 26 / 12)
    assert abs((s.gross + s.employer_pf + s.gratuity) * 12 - 1_200_000) <= 12  # CTC reconciles (rupee rounding)


def test_pf_esi_pt_rules():
    low = pe.build_structure(240_000)                # ₹20k/month CTC -> ESI applies
    p = pe.compute_payslip(low, 22)
    assert p.esi_employee > 0 and p.esi_employer > 0
    assert p.epf_employee == pe.rupees(min(low.basic, D(15000)) * D("0.12"))
    high = pe.compute_payslip(pe.build_structure(1_800_000), 22)
    assert high.esi_employee == 0 and high.professional_tax == 200


def test_professional_tax_slabs():
    assert pe.professional_tax(14000) == 0
    assert pe.professional_tax(18000) == 150
    assert pe.professional_tax(50000) == 200


def test_new_regime_87a_rebate_and_slabs():
    assert pe.income_tax(1_275_000, "NEW").total_tax == 0          # 12L taxable -> full rebate
    t = pe.income_tax(2_075_000, "NEW")                              # 20L taxable
    # 0-4L 0 | 4-8L 5% 20k | 8-12L 10% 40k | 12-16L 15% 60k | 16-20L 20% 80k = 2L + 4% cess
    assert t.taxable == 2_000_000 and t.slab_tax == 200_000 and t.total_tax == 208_000


def test_old_regime_deductions():
    d = pe.Declarations(sec_80c=200_000, sec_80d=25_000, rent_paid_annual=0)
    t = pe.income_tax(1_000_000, "OLD", 400_000, 200_000, d)
    assert t.lines["80C"] == 150_000                                # capped
    assert t.taxable == 1_000_000 - 50_000 - 150_000 - 25_000
    # 2.5-5L 12.5k + 5-7.75L 20% 55k = 67.5k + 4% cess
    assert t.total_tax == pe.rupees(D(67_500) * D("1.04"))


def test_lop_prorates_and_net():
    s = pe.build_structure(1_200_000)
    full, lop = pe.compute_payslip(s, 22), pe.compute_payslip(s, 22, lop_days=2)
    assert lop.basic < full.basic and lop.paid_days == 20
    assert full.net_pay == full.gross - full.total_deductions


def test_gratuity_and_fnf():
    assert pe.gratuity_payable(40000, date(2020, 1, 1), date(2024, 6, 1)) == 0      # < 5 years
    assert pe.gratuity_payable(40000, date(2015, 1, 1), date(2025, 3, 1)) == pe.rupees(D(40000) * 15 / 26 * 10)
    f = pe.full_and_final(pe.build_structure(1_200_000), date(2019, 1, 1), date(2026, 12, 31), 20, 10, notice_shortfall_days=5)
    assert f["gratuity"] > 0 and f["notice_recovery"] > 0
    assert f["net_settlement"] == f["pending_salary"] + f["leave_encashment"] + f["gratuity"] - f["notice_recovery"] - f["asset_recovery"]


def test_inr_format():
    assert pe.inr(1234567) == "₹12,34,567" and pe.inr(999) == "₹999"
