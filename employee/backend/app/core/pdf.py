"""reportlab PDFs: payslips and HR letters (pure Python, Windows-friendly)."""
import re
from io import BytesIO
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from .payroll import rupees

COMPANY = "Creative Genius Solutions Pvt. Ltd."
ADDRESS = "Tech Park, Outer Ring Road, Bengaluru, Karnataka 560103 | creativegeniussolutions.in"
INDIGO = colors.HexColor("#4F46E5")
_styles = getSampleStyleSheet()
H = ParagraphStyle("h", parent=_styles["Title"], textColor=INDIGO, fontSize=16, spaceAfter=2)
SMALL = ParagraphStyle("s", parent=_styles["Normal"], fontSize=8, textColor=colors.HexColor("#475569"))
BODY = ParagraphStyle("b", parent=_styles["Normal"], fontSize=10, leading=15)


def rs(x) -> str:
    # Built-in Helvetica has no ₹ glyph; "Rs." keeps the PDF font-dependency free.
    n = int(rupees(x or 0))
    s = f"{abs(n):,}"
    return ("-" if n < 0 else "") + "Rs. " + s


def _header(story: list, title: str) -> None:
    story += [Paragraph(COMPANY, H), Paragraph(ADDRESS, SMALL), Spacer(1, 4 * mm),
              Paragraph(f"<b>{title}</b>", ParagraphStyle("t", parent=BODY, fontSize=12, textColor=colors.black)),
              Spacer(1, 3 * mm)]


def payslip_pdf(emp: dict, slip: dict) -> bytes:
    buf = BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=16 * mm, rightMargin=16 * mm, topMargin=14 * mm)
    story: list = []
    period = slip["period_month"].strftime("%B %Y")
    _header(story, f"Payslip for {period}")
    info = [["Employee", emp["full_name"], "Employee Code", emp["emp_code"]],
            ["Designation", emp["designation"], "Department", emp["department"]],
            ["PAN", emp.get("pan_masked") or "-", "UAN", emp.get("uan") or "-"],
            ["Bank A/c", emp.get("bank_masked") or "-", "Tax Regime", slip["tax_regime"]],
            ["Working Days", str(slip["working_days"]), "Paid Days / LOP", f"{slip['paid_days']} / {slip['lop_days']}"]]
    t = Table(info, colWidths=[30 * mm, 60 * mm, 32 * mm, 56 * mm])
    t.setStyle(TableStyle([("FONTSIZE", (0, 0), (-1, -1), 9), ("TEXTCOLOR", (0, 0), (0, -1), colors.grey),
                           ("TEXTCOLOR", (2, 0), (2, -1), colors.grey), ("BOTTOMPADDING", (0, 0), (-1, -1), 4)]))
    story += [t, Spacer(1, 5 * mm)]
    earn = [("Basic Salary", slip["basic"]), ("House Rent Allowance", slip["hra"]),
            ("Special Allowance", slip["special_allowance"]), ("Performance Bonus", slip["performance_bonus"]),
            ("Reimbursements", slip["reimbursements"])]
    ded = [("EPF (Employee 12%)", slip["epf_employee"]), ("ESI (0.75%)", slip["esi_employee"]),
           ("Professional Tax", slip["professional_tax"]), ("Income Tax (TDS)", slip["tds"]), ("", None)]
    rows = [["Earnings", "Amount", "Deductions", "Amount"]]
    rows += [[e[0], rs(e[1]), d[0], rs(d[1]) if d[1] is not None else ""] for e, d in zip(earn, ded)]
    rows.append(["Gross Earnings", rs(slip["gross"]), "Total Deductions", rs(slip["total_deductions"])])
    t2 = Table(rows, colWidths=[52 * mm, 37 * mm, 52 * mm, 37 * mm])
    t2.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), INDIGO), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"), ("FONTNAME", (0, -1), (-1, -1), "Helvetica-Bold"),
        ("ALIGN", (1, 0), (1, -1), "RIGHT"), ("ALIGN", (3, 0), (3, -1), "RIGHT"), ("FONTSIZE", (0, 0), (-1, -1), 9),
        ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#CBD5E1")),
        ("BACKGROUND", (0, -1), (-1, -1), colors.HexColor("#EEF2FF")),
    ]))
    story += [t2, Spacer(1, 5 * mm)]
    story.append(Paragraph(f"<b>Net Pay: {rs(slip['net_pay'])}</b>", ParagraphStyle("n", parent=BODY, fontSize=13, textColor=INDIGO)))
    story.append(Spacer(1, 3 * mm))
    story.append(Paragraph(
        f"Employer contributions (not deducted): EPF {rs(slip['epf_employer'])}, ESI {rs(slip['esi_employer'])}, "
        f"Gratuity provision {rs(slip['gratuity_accrual'])}.", SMALL))
    story.append(Spacer(1, 8 * mm))
    story.append(Paragraph("This is a system-generated payslip and does not require a signature.", SMALL))
    doc.build(story)
    return buf.getvalue()


def letter_pdf(title: str, recipient: str, body_markdown: str) -> bytes:
    buf = BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=20 * mm, rightMargin=20 * mm, topMargin=16 * mm)
    story: list = []
    # User text is escaped so reportlab markup (<img src=...>, <a>, unbalanced tags) can never be injected;
    # only the **bold** and # heading markdown we understand is turned back into <b>.
    _header(story, escape(title))
    story.append(Paragraph(f"To: {escape(recipient)}", BODY))
    story.append(Spacer(1, 4 * mm))
    for para in body_markdown.split("\n\n"):
        para = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", escape(para.strip()), flags=re.S).replace("**", "")
        if para.startswith("#"):
            para = f"<b>{para.lstrip('# ')}</b>"
        if para:
            story += [Paragraph(para.replace("\n", "<br/>"), BODY), Spacer(1, 3 * mm)]
    story += [Spacer(1, 10 * mm), Paragraph("For Creative Genius Solutions Pvt. Ltd.", BODY),
              Spacer(1, 10 * mm), Paragraph("Authorised Signatory - People Operations", BODY)]
    doc.build(story)
    return buf.getvalue()
