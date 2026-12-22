"""Deterministic seed for Creative Genius Solutions HRMS: exactly 1,000 employees (CGS-0001..CGS-1000) plus
90 days of attendance, leaves, 3 payroll runs, OKRs, reviews, assets, expenses, tickets, LMS, ATS,
onboarding/offboarding and embedded HR policies.  Run:  admin\\backend\\.venv\\Scripts\\python seed_1000_employees.py
Idempotent: truncates domain tables (audit_logs is append-only and is kept)."""
import asyncio
import hashlib
import json
import os
import random
import sys
from datetime import date, datetime, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "backend"))

import asyncpg  # noqa: E402

from app.core import crypto, rag  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.core.payroll import Declarations, build_structure, compute_payslip  # noqa: E402
from app.core.security import hash_password  # noqa: E402

IST = ZoneInfo("Asia/Kolkata")
# Reference date = today in IST (override: CGS_SEED_DATE=YYYY-MM-DD). Attendance is seeded up to yesterday so today's
# check-in is live. Randomness stays deterministic for a given date via the fixed seed.
TODAY = date.fromisoformat(os.environ["CGS_SEED_DATE"]) if os.environ.get("CGS_SEED_DATE") else datetime.now(IST).date()
NOW = datetime.combine(TODAY, datetime.now(IST).time().replace(microsecond=0), IST)
R = random.Random(20261216)
DEMO_PASSWORD = "Cgs@Demo2026!"
DEFAULT_PASSWORD = "Welcome@2026"
DOMAIN = "creativegeniussolutions.in"

# Regional naming communities: (male first names, female first names, surnames). Names, surname and office stay coherent,
# the way a real Indian payroll looks (a Kulkarni in Pune, a Reddy in Hyderabad, a Bengali in Noida).
COMMUNITIES = {
    "north": ("Rahul Amit Ankit Gaurav Rohit Vikas Saurabh Abhishek Nitin Manish Varun Akash Kunal Mohit Prateek Sachin Tarun Vivek "
              "Ashish Deepak Ajay Vijay Pankaj Ravi Anuj Shubham Aman Harsh Siddharth Aditya Rajat Yash Kartik Mayank Ritesh Vaibhav",
              "Priya Neha Pooja Shweta Swati Ritu Nidhi Ankita Shruti Kritika Megha Sakshi Tanvi Aditi Ruchi Garima Shikha Jyoti Divya "
              "Pallavi Aakriti Isha Komal Mansi Shivani Ayushi Simran Prachi Vandana Richa",
              "Sharma Verma Gupta Agarwal Bansal Goel Mittal Jain Saxena Srivastava Mishra Tiwari Pandey Dubey Shukla Tripathi Yadav "
              "Chauhan Rathore Malhotra Kapoor Khanna Arora Chopra Bhatia Mehra Ahuja Tandon Singhal Garg Rastogi Awasthi"),
    "punjabi": ("Gurpreet Harpreet Jaspreet Manpreet Amandeep Harjot Karanveer Gurjot Navdeep Inderjit Paramjit Sukhwinder",
                "Harleen Simran Jasleen Navneet Gurleen Manpreet Kiranjot Amrit Rupinder Sukhmani",
                "Singh Gill Sandhu Dhillon Grewal Sidhu Bajwa Brar Randhawa Bedi Sethi Anand"),
    "bengali": ("Arnab Sourav Anirban Debashish Subhajit Soumya Rajarshi Abhijit Indranil Sayan Tanmoy Kaushik Partha Arijit",
                "Ananya Moumita Payel Sreya Tanushree Rituparna Debolina Sohini Ishani Paromita Madhumita Riya",
                "Banerjee Chatterjee Mukherjee Bhattacharya Chakraborty Ganguly Das Bose Ghosh Sen Dutta Roy Sarkar Mitra Basu Saha"),
    "marathi": ("Omkar Aniket Tejas Prathamesh Saurabh Ninad Sagar Amol Vishal Yogesh Rohan Chinmay Aditya Shantanu Kedar",
                "Sayali Rutuja Ketaki Gauri Mrunal Pallavi Snehal Prajakta Ashwini Shraddha Manasi Aditi Madhura",
                "Kulkarni Deshpande Patil Pawar Joshi Gokhale Jadhav Shinde More Bhosale Apte Deshmukh Gaikwad Kale Phadke Sawant"),
    "gujarati": ("Parth Jay Dhaval Chirag Nirav Hardik Kunal Harsh Rushabh Jigar Mihir Ronak",
                 "Hetal Krupa Dhara Nidhi Khushi Riddhi Bhoomi Jinal Foram Pooja Krina",
                 "Patel Shah Mehta Desai Parikh Modi Trivedi Thakkar Joshi Dave Vyas Bhatt"),
    "tamil": ("Karthik Arun Vignesh Prakash Senthil Ganesh Ashwin Hari Balaji Dinesh Saravanan Ramesh Gokul Naveen Arvind Surya",
              "Lakshmi Revathi Priya Divya Keerthana Harini Janani Sowmya Gayathri Nithya Deepa Aarthi Kavitha Sangeetha Vaishnavi",
              "Iyer Krishnan Subramanian Raman Venkatesan Ramachandran Sundaram Natarajan Rajendran Murugan Srinivasan Raghavan "
              "Narayanan Balakrishnan Gopalan"),
    "telugu": ("Srinivas Venkat Sai Ravi Pavan Mahesh Chaitanya Teja Harsha Kiran Naresh Praveen Sandeep Vamsi Rakesh Anil",
               "Sravani Swathi Lavanya Bhavana Mounika Sindhu Haritha Divya Keerthi Sirisha Sneha Ramya Navya",
               "Reddy Rao Naidu Chowdary Raju Goud Varma Prasad Kumar Murthy Yadav Babu"),
    "kannada": ("Raghav Prajwal Darshan Manjunath Kiran Chethan Sudeep Nagaraj Puneeth Vinay Sharath Abhishek",
                "Ramya Shwetha Deepa Vidya Spoorthi Pavithra Rashmi Kavya Bhoomika Anusha Shilpa",
                "Gowda Hegde Shetty Bhat Kamath Prabhu Nayak Rao Acharya Shenoy Pai"),
    "malayali": ("Vishnu Akhil Anoop Jithin Arjun Rahul Sreejith Nikhil Ajith Sanjay Sarath Unnikrishnan",
                 "Aswathy Lekshmi Neethu Anjali Divya Arya Reshma Athira Gopika Parvathy",
                 "Nair Menon Pillai Kurup Nambiar Warrier Panicker"),
    "syrian": ("Jobin Alan Bibin Tony Jijo Sebin Jithu Kevin Abin",
               "Ann Teena Nimmy Jincy Merin Rose Liya Ancy",
               "Thomas Varghese Mathew Kurian George Joseph Abraham Chacko"),
    "muslim": ("Imran Faisal Arif Sameer Zaid Irfan Aamir Salman Tariq Nadeem Shahid Rizwan",
               "Fatima Sana Ayesha Zoya Nazia Rukhsar Heena Shabana Mehreen Farah Alisha",
               "Khan Siddiqui Ansari Qureshi Sheikh Syed Mirza Hussain Ali Pathan"),
    "catholic": ("Joel Ryan Clive Gavin Neil Kevin Royston Melvin Dylan",
                 "Sharon Melissa Reshma Glenda Natasha Sonia Pamela Leona",
                 "Fernandes D'Souza Pereira Rodrigues D'Costa Pinto Lobo Coutinho Gomes"),
}
COMMUNITIES = {k: tuple(x.split() for x in v) for k, v in COMMUNITIES.items()}
# who works in which office (weights), roughly like Indian IT hubs
OFFICE_MIX = {
    "Bengaluru": {"kannada": 18, "tamil": 14, "telugu": 14, "malayali": 8, "syrian": 4, "north": 16, "bengali": 6, "marathi": 4,
                  "gujarati": 2, "punjabi": 2, "muslim": 7, "catholic": 5},
    "Hyderabad": {"telugu": 45, "tamil": 10, "north": 15, "kannada": 4, "malayali": 3, "syrian": 2, "bengali": 5, "marathi": 3, "muslim": 12, "catholic": 1},
    "Pune": {"marathi": 40, "north": 20, "gujarati": 8, "tamil": 6, "telugu": 5, "malayali": 2, "syrian": 2, "bengali": 5, "punjabi": 3,
             "muslim": 6, "catholic": 3},
    "Chennai": {"tamil": 60, "telugu": 12, "malayali": 6, "syrian": 4, "north": 8, "kannada": 2, "muslim": 6, "catholic": 2},
    "Noida": {"north": 55, "punjabi": 14, "bengali": 14, "muslim": 9, "marathi": 2, "tamil": 2, "telugu": 2, "malayali": 1, "syrian": 1},
}
EXP_BY_LEVEL = {0: (0, 2.5), 1: (2, 6), 2: (5, 10), 3: (8, 14), 4: (11, 18), 5: (15, 24), 6: (22, 30)}  # total career, years
# Salary-account tie-ups: most staff bank where payroll has an account. (bank code, account-number length)
BANKS = [("HDFC", 14), ("ICIC", 12), ("SBIN", 11), ("UTIB", 15), ("KKBK", 10), ("YESB", 15), ("IDFB", 11), ("INDB", 13)]
BANK_WEIGHTS = [44, 24, 10, 9, 6, 3, 2, 2]

DEPTS = [  # code, name, size, location bias, designations by level, skills
    ("SE", "Software Engineering", 260, ["Software Engineer", "Senior Software Engineer", "Tech Lead", "Engineering Manager", "VP Engineering"],
     ["Python", "Java", "Go", "React", "TypeScript", "Node.js", "PostgreSQL", "Microservices", "System Design", "Kafka"]),
    ("CLD", "Cloud & DevOps", 110, ["DevOps Engineer", "Senior Cloud Engineer", "SRE Lead", "Cloud Architect", "Head of Cloud"],
     ["AWS", "Azure", "GCP", "Terraform", "Kubernetes", "Linux", "CI/CD", "Observability", "Networking", "Python"]),
    ("AI", "AI & Data Science", 100, ["Data Scientist", "ML Engineer", "Lead Data Scientist", "AI Architect", "Head of AI"],
     ["Python", "PyTorch", "TensorFlow", "LLMs", "RAG", "SQL", "Spark", "MLOps", "Statistics", "NLP"]),
    ("QA", "QA & Automation", 100, ["QA Engineer", "Senior SDET", "QA Lead", "QA Manager", "Head of Quality"],
     ["Selenium", "Playwright", "Cypress", "Java", "Python", "API Testing", "JMeter", "Appium", "TestRail", "CI/CD"]),
    ("PM", "Product Management", 50, ["Associate PM", "Product Manager", "Senior PM", "Group PM", "Chief Product Officer"],
     ["Roadmapping", "Agile", "Jira", "SQL", "Analytics", "User Research", "PRDs", "Stakeholder Management"]),
    ("UX", "UI/UX Design", 50, ["UI Designer", "Senior Product Designer", "Design Lead", "Design Manager", "Head of Design"],
     ["Figma", "Design Systems", "Prototyping", "User Research", "Accessibility", "Motion Design", "Illustration"]),
    ("HR", "HR & People Ops", 40, ["HR Executive", "HR Business Partner", "Talent Acquisition Lead", "HR Manager", "Head of People"],
     ["Talent Acquisition", "HRMS", "Employee Relations", "POSH", "Labour Law", "Onboarding", "L&D"]),
    ("FIN", "Finance & Payroll", 35, ["Accounts Executive", "Payroll Specialist", "Finance Lead", "Finance Manager", "CFO"],
     ["Payroll", "TDS", "GST", "Tally", "Excel", "Statutory Compliance", "FP&A"]),
    ("ITS", "IT Support", 75, ["IT Support Engineer", "System Administrator", "IT Lead", "IT Manager", "Head of IT & Security"],
     ["Windows", "Active Directory", "Networking", "Intune", "ITIL", "Security", "M365", "Jamf"]),
    ("DEL", "Delivery & Client Success", 180, ["Business Analyst", "Delivery Consultant", "Delivery Lead", "Delivery Manager", "VP Delivery"],
     ["Client Management", "Agile", "Scrum", "Jira", "Pre-sales", "Account Management", "SLA Management"]),
]
GRADES = {  # level -> (grade, ctc range INR)
    0: ("L1", 450_000, 700_000), 1: ("L2", 700_000, 1_200_000), 2: ("L3", 1_200_000, 2_000_000),
    3: ("L4", 2_000_000, 3_200_000), 4: ("L5", 3_000_000, 4_500_000), 5: ("L6", 4_500_000, 7_000_000),
    6: ("L7", 8_000_000, 15_000_000),
}
LOCATIONS = ["Bengaluru"] * 9 + ["Hyderabad"] * 4 + ["Pune"] * 3 + ["Chennai"] * 2 + ["Noida"] * 2
LOC_CODE = {"Bengaluru": "BLR", "Hyderabad": "HYD", "Pune": "PUN", "Chennai": "CHN", "Noida": "NOI"}
FESTIVALS_2026 = [
    ("2026-01-26", "Republic Day", "NATIONAL"), ("2026-03-04", "Holi", "NATIONAL"), ("2026-03-20", "Eid-ul-Fitr", "NATIONAL"),
    ("2026-04-03", "Good Friday", "NATIONAL"), ("2026-05-01", "May Day / Maharashtra Day", "NATIONAL"),
    ("2026-08-15", "Independence Day", "NATIONAL"), ("2026-09-14", "Ganesh Chaturthi", "NATIONAL"),
    ("2026-10-02", "Gandhi Jayanti", "NATIONAL"), ("2026-10-20", "Dussehra", "NATIONAL"),
    ("2026-11-09", "Diwali (observed)", "NATIONAL"), ("2026-12-25", "Christmas", "NATIONAL"),
    ("2026-01-14", "Pongal / Makar Sankranti", "RESTRICTED"), ("2026-03-19", "Ugadi / Gudi Padwa", "RESTRICTED"),
    ("2026-08-26", "Onam", "RESTRICTED"), ("2026-08-28", "Raksha Bandhan", "RESTRICTED"),
    ("2026-09-04", "Janmashtami", "RESTRICTED"), ("2026-11-11", "Bhai Dooj", "RESTRICTED"),
    ("2026-11-24", "Guru Nanak Jayanti", "RESTRICTED"),
]
FIXED_HOLIDAYS = [("01-01", "New Year's Day", "RESTRICTED"), ("01-14", "Pongal / Makar Sankranti", "RESTRICTED"),
                  ("01-26", "Republic Day", "NATIONAL"), ("05-01", "May Day / Maharashtra Day", "NATIONAL"),
                  ("08-15", "Independence Day", "NATIONAL"), ("10-02", "Gandhi Jayanti", "NATIONAL"), ("12-25", "Christmas", "NATIONAL")]
# ponytail: lunar festival dates are listed for 2026 only; other years get the fixed-date holidays - add a year's festivals when needed.
HOLIDAYS = [(d, n, t) for (d, n), t in sorted({(d, n): t for d, n, t in FESTIVALS_2026 + [
    (f"{y}-{md}", n, t) for y in range(TODAY.year - 1, TODAY.year + 2) for md, n, t in FIXED_HOLIDAYS]}.items())]
HOLIDAY_DATES = {date.fromisoformat(d) for d, _, t in HOLIDAYS if t == "NATIONAL"}


def add_months(d: date, n: int) -> date:
    y, m = divmod(d.year * 12 + d.month - 1 + n, 12)
    return date(y, m + 1, 1)


def fy_start(d: date) -> date:
    return date(d.year if d.month >= 4 else d.year - 1, 4, 1)


def fy_label(d: date) -> str:
    y = fy_start(d).year
    return f"{y}-{str(y + 1)[-2:]}"


MONTH0 = TODAY.replace(day=1)
PAY_MONTHS = [add_months(MONTH0, k) for k in (-3, -2, -1)]  # 3 locked + published runs before the current month
ATT_START = min(TODAY - timedelta(days=90), PAY_MONTHS[0])  # >= 90 days and every seeded payroll month fully covered


def dt(d: date, h: int, m: int) -> datetime:
    return datetime.combine(d, time(0, 0), IST) + timedelta(hours=h, minutes=m)


def workdays(start: date, end: date) -> list[date]:
    out, d = [], start
    while d <= end:
        if d.weekday() < 5 and d not in HOLIDAY_DATES:
            out.append(d)
        d += timedelta(days=1)
    return out


def pan(surname: str) -> str:
    # AAAPS1234A: 4th char P = individual, 5th = first letter of the surname
    L = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    return "".join(R.choice(L) for _ in range(3)) + "P" + surname[0].upper() + f"{R.randint(1, 9999):04d}" + R.choice(L)


_VD = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
       [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1], [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
       [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]]
_VP = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4]]
for _i in range(2, 8):
    _VP.append([_VP[1][_VP[_i - 1][j]] for j in range(10)])
_VINV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9]


def verhoeff_ok(num: str) -> bool:
    c = 0
    for i, ch in enumerate(reversed(num)):
        c = _VD[c][_VP[i % 8][int(ch)]]
    return c == 0


def aadhaar() -> str:
    # UIDAI format: 12 digits, never starts with 0/1, last digit is a Verhoeff check digit
    body = f"{R.randint(2, 9)}{R.randint(0, 10**10 - 1):010d}"
    c = 0
    for i, ch in enumerate(reversed(body + "0")):
        c = _VD[c][_VP[i % 8][int(ch)]]
    return body + str(_VINV[c])


def mobile() -> str:
    first = R.choices("9876", [45, 25, 20, 10])[0]
    n = f"{first}{R.randint(0, 10**9 - 1):09d}"
    return f"+91 {n[:5]} {n[5:]}"


def bank_details() -> tuple[str, str]:
    code, length = R.choices(BANKS, BANK_WEIGHTS)[0]
    acct = f"{R.randint(1, 9)}{R.randint(0, 10**(length - 1) - 1):0{length - 1}d}"
    return acct, f"{code}0{R.randint(100, 9999):06d}"


# ------------------------------------------------------------------ people
def build_people() -> list[dict]:
    people: list[dict] = []
    used_emails: set[str] = set()

    used_names: set[str] = set()

    def person(dept_idx: int, level: int, role: str, title: str, doj_range: tuple[int, int], loc: str | None = None) -> dict:
        female = R.random() < 0.36
        location = loc or R.choice(LOCATIONS)
        mix = OFFICE_MIX[location]
        for _ in range(20):  # a few same-name colleagues are real; 90 of them in 1,000 is not
            males, females, surnames = COMMUNITIES[R.choices(list(mix), list(mix.values()))[0]]
            first, last = R.choice(females if female else males), R.choice(surnames)
            if female and last == "Singh" and R.random() < 0.8:
                last = "Kaur"
            if f"{first} {last}" not in used_names:
                break
        used_names.add(f"{first} {last}")
        base = f"{first}.{last}".lower().replace("'", "")
        email, n = f"{base}@{DOMAIN}", 1
        while email in used_emails:
            n += 1
            email = f"{base}{n}@{DOMAIN}"
        used_emails.add(email)
        grade, lo, hi = GRADES[level]
        dept = DEPTS[dept_idx]
        y0, y1 = doj_range
        exp = R.uniform(*EXP_BY_LEVEL[level])
        doj = date(R.randint(y0, y1), 1, 1) + timedelta(days=R.randint(0, 364))
        doj = max(doj, TODAY - timedelta(days=int(exp * 365)))  # can't have been here longer than their whole career
        if doj > TODAY - timedelta(days=95):
            doj = TODAY - timedelta(days=R.randint(100, 400))
        # graduate at ~21-23, then `exp` years of work (a career gap now and then)
        dob = TODAY - timedelta(days=int((R.uniform(21, 23.5) + max(exp, (TODAY - doj).days / 365) + R.choice([0, 0, 0, 0.5, 1.5])) * 365.25))
        while doj.weekday() >= 5:  # people join on working days
            doj += timedelta(days=1)
        skills = R.sample(dept[4], k=min(len(dept[4]), R.randint(3, 6)))
        return {"first_name": first, "last_name": last, "email": email, "gender": "F" if female else "M",
                "dept_idx": dept_idx, "level": level, "grade": grade, "role": role, "designation": title,
                "ctc": round(R.uniform(lo, hi) / 1000) * 1000, "doj": doj, "skills": skills,
                "work_mode": R.choices(["HYBRID", "WFH", "OFFICE"], [50, 30, 20])[0],
                "location": location, "status": "ACTIVE", "manager": None, "dob": dob}

    ceo = person(4, 6, "SUPER_ADMIN", "Chief Executive Officer", (2012, 2012))
    people.append(ceo)
    heads = []
    for i, d in enumerate(DEPTS):
        role = "HR_MANAGER" if d[0] in ("HR", "FIN") else ("SUPER_ADMIN" if d[0] == "ITS" else "TEAM_LEAD")
        h = person(i, 5, role, d[3][4], (2013, 2018))
        h["manager"] = ceo
        heads.append(h)
        people.append(h)
    leads_by_dept: dict[int, list[dict]] = {}
    for i, d in enumerate(DEPTS):
        size = d[2] - 1 - (1 if d[0] == "PM" else 0)  # minus head (and CEO in PM)
        n_leads = max(2, round(size / 10))
        leads = []
        for _ in range(n_leads):
            lvl = R.choice([3, 3, 4])
            le = person(i, lvl, "TEAM_LEAD", d[3][2] if lvl == 3 else d[3][3], (2015, 2022))
            le["manager"] = heads[i]
            leads.append(le)
            people.append(le)
        leads_by_dept[i] = leads
        for k in range(size - n_leads):
            lvl = R.choices([0, 1, 2], [25, 45, 30])[0]
            title = d[3][0] if lvl < 2 else d[3][1]
            role = "HR_MANAGER" if d[0] == "HR" and lvl == 2 and k < 4 else "EMPLOYEE"
            lead = leads[k % n_leads]
            e = person(i, lvl, role, title, (2016, TODAY.year), lead["location"] if R.random() < 0.8 else None)
            e["manager"] = lead
            people.append(e)
    assert len(people) == 1000, len(people)

    # Order: CEO, heads, then by department (leads before members) -> CGS-0001..CGS-1000
    rest = [p for p in people if p is not ceo and p not in heads]
    rest.sort(key=lambda p: (p["dept_idx"], 0 if p["role"] == "TEAM_LEAD" else 1))
    ordered = [ceo] + heads + rest
    for n, p in enumerate(ordered, start=1):
        p["code"] = f"CGS-{n:04d}"

    # Well-known demo accounts
    ceo["email"] = f"superadmin@{DOMAIN}"
    heads[6]["email"] = f"hrmanager@{DOMAIN}"  # Head of People
    demo_lead = leads_by_dept[0][0]
    demo_lead["email"] = f"teamlead@{DOMAIN}"
    demo_emp = next(p for p in rest if p["manager"] is demo_lead and p["role"] == "EMPLOYEE")
    demo_emp["email"] = f"employee@{DOMAIN}"
    demo_emp.update(work_mode="HYBRID", location="Bengaluru", level=1, grade="L2", ctc=1_150_000,
                    designation="Software Engineer", doj=date(2023, 7, 10), dob=date(1998, 3, 14))
    for p in (ceo, heads[6], demo_lead, demo_emp):
        p["demo"] = True

    # Notice period (offboarding) and onboarding joiners among regular employees
    members = [p for p in rest if p["role"] == "EMPLOYEE" and not p.get("demo")]
    for p in R.sample(members, 12):
        p["status"] = "NOTICE"
    for p in R.sample([m for m in members if m["status"] == "ACTIVE"], 8):
        p["status"] = "ONBOARDING"
        p["doj"] = TODAY + timedelta(days=R.randint(3, 30))
    return ordered


# ------------------------------------------------------------------ helpers
async def many(conn, sql: str, rows: list[tuple]) -> None:
    if rows:
        await conn.executemany(sql, rows)


async def main() -> None:
    dsn = settings.database_url.replace("postgresql+asyncpg://", "postgresql://")
    conn = await asyncpg.connect(dsn)
    await conn.execute("SELECT set_config('app.current_user_role', 'SYSTEM', false)")
    await conn.set_type_codec("jsonb", encoder=json.dumps, decoder=json.loads, schema="pg_catalog")
    print("Seeding Creative Genius Solutions (deterministic)...")

    await conn.execute("""TRUNCATE departments, employees, users, refresh_tokens, mfa_secrets, attendance_logs,
        hybrid_rosters, leave_balances, leave_requests, holidays, salary_structures, payroll_runs, payslips,
        tax_declarations, job_requisitions, candidates, interviews, onboarding_tasks, offboarding_cases, okr_cycles,
        okrs, performance_reviews, expense_claims, it_assets, asset_assignments, helpdesk_tickets, ticket_comments,
        lms_courses, lms_enrollments, hr_policies, policy_chunks, notifications, ai_action_logs RESTART IDENTITY CASCADE""")

    # TRUNCATE users CASCADE also empties org_settings (FK updated_by) - restore the defaults.
    await conn.execute("""INSERT INTO org_settings (key, value) VALUES
        ('security', '{"enforce_mfa": false, "session_idle_minutes": 30}'),
        ('shift', '{"start": "10:00", "end": "19:00", "grace_minutes": 15, "timezone": "Asia/Kolkata"}'),
        ('statutory', '{"pf_rate": 0.12, "pf_wage_ceiling": 15000, "esi_threshold": 21000, "esi_employee_rate": 0.0075, "esi_employer_rate": 0.0325, "pt_state": "Karnataka"}')
        ON CONFLICT (key) DO NOTHING""")

    people = build_people()

    # departments
    for d in DEPTS:
        await conn.execute("INSERT INTO departments (code, name, cost_center, location) VALUES ($1,$2,$3,'Bengaluru')",
                           d[0], d[1], f"CC-{d[0]}")
    dept_ids = {r["code"]: r["id"] for r in await conn.fetch("SELECT id, code FROM departments")}

    # employees (managers first so FK resolves)
    for p in people:
        acct, ifsc = bank_details()
        aad = aadhaar()
        pn = pan(p["last_name"])
        p["id"] = await conn.fetchval(
            """INSERT INTO employees (emp_code, first_name, last_name, email, phone, gender, date_of_birth, department_id,
               designation, grade, manager_id, work_mode, location, date_of_joining, status, skills, ctc_annual, tax_regime,
               pan_enc, aadhaar_enc, bank_account_enc, pan_last4, aadhaar_last4, bank_last4, bank_ifsc, uan)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)
               RETURNING id""",
            p["code"], p["first_name"], p["last_name"], p["email"], mobile(),
            p["gender"], p["dob"], dept_ids[DEPTS[p["dept_idx"]][0]], p["designation"], p["grade"],
            p["manager"]["id"] if p["manager"] else None, p["work_mode"], p["location"], p["doj"], p["status"],
            p["skills"], p["ctc"], "OLD" if R.random() < 0.3 else "NEW",
            crypto.encrypt(pn), crypto.encrypt(aad), crypto.encrypt(acct), pn[-4:], aad[-4:], acct[-4:],
            ifsc, f"10{R.randint(10**9, 10**10 - 1)}")
    for i, d in enumerate(DEPTS):
        head = next(p for p in people if p["dept_idx"] == i and p["level"] == 5)
        await conn.execute("UPDATE departments SET head_employee_id = $1 WHERE code = $2", head["id"], d[0])

    demo_hash, default_hash = hash_password(DEMO_PASSWORD), hash_password(DEFAULT_PASSWORD)
    # every non-demo account shares the first-login password, so it must be changed before anything else works
    await many(conn, "INSERT INTO users (employee_id, email, password_hash, role, must_change_password) VALUES ($1,$2,$3,$4,$5)",
               [(p["id"], p["email"], demo_hash if p.get("demo") else default_hash, p["role"], not p.get("demo"))
                for p in people])
    print("  1,000 employees + users")

    active = [p for p in people if p["status"] in ("ACTIVE", "NOTICE")]
    by_id = {p["id"]: p for p in people}

    # holidays
    await many(conn, "INSERT INTO holidays (holiday_date, name, type) VALUES ($1,$2,$3)",
               [(date.fromisoformat(d), n, t) for d, n, t in HOLIDAYS])

    # behaviour profiles drive attendance + AI signals
    for p in active:
        p["late_prone"] = R.random() < 0.14
        p["overtime_prone"] = R.random() < 0.18
        p["office_days"] = {0: [1, 2, 3], 1: [0, 1, 2], 2: [1, 2, 3], 3: [1, 3, 4]}[R.randint(0, 3)]
    demo_emp = next(p for p in people if p["email"].startswith("employee@"))
    demo_emp["overtime_prone"] = True

    # leave requests (approved ones also block attendance days). used/pending are keyed by the request's start year,
    # like the backend (leave_balances.year = start_date.year), and never exceed the yearly quota.
    att_days = workdays(ATT_START, TODAY - timedelta(days=1))
    quotas = {"CL": 12, "SL": 10, "EL": 18, "OH": 2}
    leave_rows, leave_days_by_emp, used, pending = [], {}, {}, {}

    def fits(pid: int, lt: str, span: list[date]) -> bool:
        k = (pid, lt, span[0].year)
        return lt not in quotas or used.get(k, 0) + pending.get(k, 0) + len(span) <= quotas[lt]

    for p in active:
        n = 0 if p["overtime_prone"] and R.random() < 0.6 else R.randint(1, 3)
        taken = set()
        for _ in range(n):
            ltype = R.choices(["CL", "SL", "EL", "OH", "CO"], [40, 25, 25, 6, 4])[0]
            length = 1 if ltype in ("OH", "CO") else R.choice([1, 1, 2, 3, 5]) if ltype == "EL" else R.choice([1, 1, 2])
            s = R.choice(att_days)
            span = [d for d in att_days if s <= d][:length]
            if not span or span[0] < p["doj"] or any(d in taken for d in span) or not fits(p["id"], ltype, span):
                continue
            taken.update(span)
            approver = p["manager"]["id"] if p["manager"] else None
            status = "APPROVED" if R.random() < 0.93 else "REJECTED"
            leave_rows.append((p["id"], ltype, span[0], span[-1], float(len(span)), "Personal work" if ltype == "CL" else
                               "Fever and rest" if ltype == "SL" else "Family vacation" if ltype == "EL" else "Festival",
                               status, approver, dt(span[0], 9, 0) - timedelta(days=3)))
            if status == "APPROVED":
                leave_days_by_emp.setdefault(p["id"], set()).update(span)
                k = (p["id"], ltype, span[0].year)
                used[k] = used.get(k, 0) + len(span)
    # pending + upcoming requests (team lead approval queue demo)
    upcoming, busy = workdays(TODAY + timedelta(days=1), TODAY + timedelta(days=40)), {}
    for p in R.sample([a for a in active if a["manager"]], 90) + [p for p in active if p["manager"] and p["manager"]["email"].startswith("teamlead@")][:4]:
        s = R.choice(upcoming)
        length = R.choice([1, 2, 3, 5])
        span = [d for d in upcoming if d >= s][:length]
        ltype = R.choice(["CL", "EL", "EL", "SL"])
        if ltype == "CL":
            span = span[:3]  # Leave Policy: CL max 3 consecutive days
        status = "PENDING_HR" if length > 3 and R.random() < 0.5 else "PENDING_TL"
        if not fits(p["id"], ltype, span) or busy.get(p["id"], set()) & set(span):
            continue
        busy.setdefault(p["id"], set()).update(span)
        leave_rows.append((p["id"], ltype, span[0], span[-1], float(len(span)), "Planned time off", status,
                           p["manager"]["id"] if status == "PENDING_HR" else None, dt(TODAY, 11, 0)))
        k = (p["id"], ltype, span[0].year)
        pending[k] = pending.get(k, 0) + len(span)
    await many(conn, """INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, days, reason, status,
                        tl_approver_id, created_at, tl_action_at) VALUES ($1,$2,$3,$4,$5,$6,$7::text,$8,$9::timestamptz,
                        CASE WHEN $7::text IN ('APPROVED','REJECTED','PENDING_HR') THEN $9::timestamptz + interval '1 day' END)""", leave_rows)
    # Balances: used/pending = exactly the seeded requests. EL carry-forward (current year) only for people who joined
    # before that year. A future year (requests starting next January) gets its quota only with cf_pending = true for EL,
    # like services.ensure_balances: the carry-forward is added on first use on/after 1 Jan.
    bal_rows = []
    for p in people:
        for y in sorted({TODAY.year} | {k[2] for k in (*used, *pending) if k[0] == p["id"]}):
            future = y > TODAY.year
            carry = 0 if future or p["doj"].year >= y else R.randint(0, 12)
            for lt, q in quotas.items():
                u, pe = used.get((p["id"], lt, y), 0), pending.get((p["id"], lt, y), 0)
                bal_rows.append((p["id"], lt, y, float(q + (carry if lt == "EL" else 0)), float(u), float(pe), future and lt == "EL"))
            co = used.get((p["id"], "CO", y), 0)
            earned = R.randint(0, 2) if y == TODAY.year else 0
            if p["status"] == "ONBOARDING":  # not joined yet: no comp-off earned (R call kept so the random stream is unchanged)
                earned = 0
            bal_rows.append((p["id"], "CO", y, float(co + earned), float(co), 0.0, False))
    await many(conn, "INSERT INTO leave_balances (employee_id, leave_type, year, entitled, used, pending, cf_pending)"
                     " VALUES ($1,$2,$3,$4,$5,$6,$7)", bal_rows)
    print(f"  {len(leave_rows)} leave requests, {len(bal_rows)} balances")

    # attendance (>= 90 days, IST shift 10:00-19:00, 15 min grace). absent = unpaid days per (employee, month), counted
    # like the payroll run: ABSENT = 1, HALF_DAY = 0.5 (leave days have ON_LEAVE rows + an APPROVED request).
    att_rows, absent = [], {}
    for p in active:
        lv = leave_days_by_emp.get(p["id"], set())
        for d in att_days:
            if d < p["doj"]:
                continue
            if d in lv:
                att_rows.append((p["id"], d, None, None, "WFH", "ON_LEAVE", False, 0, 0, 0, "SEED"))
                continue
            if R.random() < 0.008:
                att_rows.append((p["id"], d, None, None, "OFFICE", "ABSENT", False, 0, 0, 0, "SEED"))
                absent.setdefault((p["id"], d.replace(day=1)), 0)
                absent[(p["id"], d.replace(day=1))] += 1
                continue
            mode = ("WFH" if p["work_mode"] == "WFH" else "OFFICE" if p["work_mode"] == "OFFICE"
                    else ("OFFICE" if d.weekday() in p["office_days"] else "WFH"))
            ci_min = R.gauss(-12, 9) if not p["late_prone"] else R.gauss(12, 14)
            ci = dt(d, 10, 0) + timedelta(minutes=round(ci_min))
            co_min = R.gauss(150, 70) if p["overtime_prone"] else R.gauss(8, 15)
            co = dt(d, 19, 0) + timedelta(minutes=round(co_min))
            if co <= ci:
                co = ci + timedelta(hours=8)
            late = max(0, int((ci - dt(d, 10, 0)).total_seconds() // 60))
            ot = max(0, int((co - dt(d, 19, 0)).total_seconds() // 60))
            worked = int((co - ci).total_seconds() // 60)
            att_rows.append((p["id"], d, ci, co, mode, "PRESENT" if worked >= 300 else "HALF_DAY", late > 15,
                             late if late > 15 else 0, worked, ot, "SEED"))
            if worked < 300:
                absent[(p["id"], d.replace(day=1))] = absent.get((p["id"], d.replace(day=1)), 0) + 0.5
    await many(conn, """INSERT INTO attendance_logs (employee_id, work_date, check_in, check_out, work_mode, status,
                        is_late, late_minutes, worked_minutes, overtime_minutes, source)
                        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)""", att_rows)
    # a few pending regularizations for the demo team
    await conn.execute("""UPDATE attendance_logs SET regularization_status = 'PENDING',
        regularization_reason = 'Forgot to check out - was in client call', requested_check_out = check_out + interval '45 minutes'
        WHERE id IN (SELECT a.id FROM attendance_logs a JOIN employees e ON e.id = a.employee_id
                     JOIN employees m ON m.id = e.manager_id
                     WHERE m.email = $1 AND a.status = 'PRESENT' ORDER BY a.work_date DESC LIMIT 3)""", f"teamlead@{DOMAIN}")
    print(f"  {len(att_rows)} attendance logs")

    # hybrid rosters (this week + next week)
    ws = TODAY - timedelta(days=TODAY.weekday())
    roster = []
    for p in active:
        if p["work_mode"] != "HYBRID":
            continue
        for w in (ws, ws + timedelta(days=7)):
            for dow in range(5):
                office = dow in p["office_days"]
                desk = f"{LOC_CODE[p['location']]}-{R.randint(2, 6)}F-D{R.randint(1, 120):03d}" if office else None
                roster.append((p["id"], w, dow, "OFFICE" if office else "WFH", desk))
    await many(conn, "INSERT INTO hybrid_rosters (employee_id, week_start, day_of_week, mode, desk_code) VALUES ($1,$2,$3,$4,$5)", roster)

    # salary structures + tax declarations
    structs = {}
    for p in people:
        s = build_structure(p["ctc"])
        structs[p["id"]] = s
        await conn.execute("""INSERT INTO salary_structures (employee_id, effective_from, ctc_annual, basic_monthly, hra_monthly,
                              special_monthly, employer_pf_monthly, gratuity_monthly, performance_bonus_annual)
                              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)""",
                           p["id"], max(p["doj"], min(fy_start(TODAY), PAY_MONTHS[0])), s.ctc_annual, s.basic, s.hra, s.special, s.employer_pf,
                           s.gratuity, s.bonus * 12)
    regimes = {r["id"]: r["tax_regime"] for r in await conn.fetch("SELECT id, tax_regime FROM employees")}
    decls = {}
    for p in people:
        old = regimes[p["id"]] == "OLD"
        d = Declarations(sec_80c=150000 if old else 0, sec_80d=R.choice([0, 25000, 50000]) if old else 0,
                         rent_paid_annual=R.choice([0, 240000, 360000, 480000]) if old else 0,
                         home_loan_interest=R.choice([0, 0, 180000]) if old else 0, nps_80ccd1b=R.choice([0, 50000]) if old else 0)
        decls[p["id"]] = d
        for fy in sorted({fy_label(m) for m in PAY_MONTHS} | {fy_label(TODAY)}):  # every FY a seeded or current run falls in
            await conn.execute("""INSERT INTO tax_declarations (employee_id, fiscal_year, regime, sec_80c, sec_80d, rent_paid_annual,
                                  home_loan_interest, nps_80ccd1b, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'VERIFIED')""",
                               p["id"], fy, regimes[p["id"]], d.sec_80c, d.sec_80d, d.rent_paid_annual, d.home_loan_interest, d.nps_80ccd1b)

    # expense claims (approved ones sync into payroll reimbursements)
    exp_rows, reimb = [], {}
    merchants = {"TRAVEL": ["Uber India", "Ola Cabs", "IndiGo Airlines", "IRCTC", "Rapido"],
                 "INTERNET": ["ACT Fibernet", "Airtel Xstream Fiber", "JioFiber", "Hathway"],
                 "WFH_EQUIPMENT": ["Croma", "Amazon India", "Reliance Digital", "Flipkart"],
                 "CLIENT_MEAL": ["Truffles", "Toit Brewpub", "Barbeque Nation", "Mainland China", "MTR"]}
    limits = {"TRAVEL": (300, 6000), "INTERNET": (699, 1499), "WFH_EQUIPMENT": (1500, 16000), "CLIENT_MEAL": (900, 9000)}
    for _ in range(1500):
        p = R.choice(active)
        cat = R.choices(list(merchants), [35, 35, 10, 20])[0]
        inv = TODAY - timedelta(days=R.randint(1, 100))
        amt = round(R.uniform(*limits[cat]), 2)
        flags = []
        if cat == "INTERNET" and amt > 1500:
            flags.append("INTERNET_ABOVE_1500")
        if cat == "WFH_EQUIPMENT" and amt > 15000:
            flags.append("WFH_EQUIPMENT_ABOVE_15000")
        age = (TODAY - inv).days
        paid_in = add_months(inv, 1)  # reimbursed with the payroll of the month after the invoice
        if age > 45:
            status = "REIMBURSED" if paid_in in PAY_MONTHS else "APPROVED"  # else: waits for the current month's run
        else:
            status = (R.choice(["APPROVED", "APPROVED", "PENDING_FINANCE", "PENDING_TL", "REJECTED"]) if age > 10
                      else R.choice(["PENDING_TL", "PENDING_TL", "PENDING_FINANCE"]))
        rh = hashlib.sha256(f"{p['id']}-{inv}-{amt}-{R.random()}".encode()).hexdigest()
        gst = f"29{''.join(R.choice('ABCDEFGHJKLMNPQRSTUVWXYZ') for _ in range(5))}{R.randint(1000, 9999)}{R.choice('ABCDEFGH')}1Z{R.randint(1, 9)}"
        exp_rows.append((p["id"], cat, R.choice(merchants[cat]), gst, inv, amt, f"{cat.replace('_', ' ').title()} expense",
                         rh, flags, status, p["manager"]["id"] if p["manager"] and status != "PENDING_TL" else None))
        if status == "REIMBURSED":
            reimb[(p["id"], paid_in)] = reimb.get((p["id"], paid_in), 0) + amt
    # duplicate receipts for the anomaly detector
    for row in R.sample(exp_rows, 6):
        exp_rows.append(row[:8] + (["DUPLICATE_RECEIPT"], "PENDING_FINANCE", row[10]))
    await many(conn, """INSERT INTO expense_claims (employee_id, category, merchant, gstin, invoice_date, amount, description,
                        receipt_hash, policy_flags, status, approver_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)""", exp_rows)
    print(f"  {len(exp_rows)} expense claims")

    # payroll: the 3 months before the current one (locked + published); same LOP/proration rules as the payroll run
    for month in PAY_MONTHS:
        nxt = (month + timedelta(days=32)).replace(day=1)
        wd = len(workdays(month, nxt - timedelta(days=1)))
        run_id = await conn.fetchval("""INSERT INTO payroll_runs (period_month, status, processed_at, locked_at)
                                         VALUES ($1, 'PUBLISHED', $2, $2) RETURNING id""", month, dt(nxt - timedelta(days=3), 18, 0))
        rows, tg, tn, td = [], 0, 0, 0
        for p in people:
            if p["doj"] >= nxt or p["status"] == "ONBOARDING":
                continue
            not_employed = len(workdays(month, p["doj"] - timedelta(days=1))) if p["doj"] > month else 0  # joined mid-month
            unpaid = absent.get((p["id"], month), 0)
            ps = compute_payslip(structs[p["id"]], wd, min(wd, not_employed + unpaid), reimb.get((p["id"], month), 0),
                                 regimes[p["id"]], decls[p["id"]])
            rows.append((run_id, p["id"], month, ps.working_days, ps.paid_days, ps.lop_days, ps.basic, ps.hra,
                         ps.special_allowance, ps.performance_bonus, ps.reimbursements, ps.gross, ps.epf_employee,
                         ps.epf_employer, ps.esi_employee, ps.esi_employer, ps.professional_tax, ps.tds,
                         ps.total_deductions, ps.net_pay, ps.gratuity_accrual, ps.tax_regime,
                         {"eligible_days": wd - not_employed, "not_employed_days": not_employed, "unpaid_days": float(unpaid),
                          "reimbursement_claim_ids": []}))
            tg, tn, td = tg + ps.gross, tn + ps.net_pay, td + ps.total_deductions
        await many(conn, """INSERT INTO payslips (payroll_run_id, employee_id, period_month, working_days, paid_days, lop_days,
                            basic, hra, special_allowance, performance_bonus, reimbursements, gross, epf_employee, epf_employer,
                            esi_employee, esi_employer, professional_tax, tds, total_deductions, net_pay, gratuity_accrual,
                            tax_regime, breakdown) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)""",
                   rows)
        await conn.execute("UPDATE payroll_runs SET employee_count=$1, total_gross=$2, total_net=$3, total_deductions=$4 WHERE id=$5",
                           len(rows), tg, tn, td, run_id)
    # each reimbursed claim belongs to the run of the month after its invoice; payslips list the claims they paid
    await conn.execute("""UPDATE expense_claims c SET payroll_run_id = r.id FROM payroll_runs r WHERE c.status = 'REIMBURSED'
                          AND r.period_month = CAST(date_trunc('month', c.invoice_date) + interval '1 month' AS date)""")
    await conn.execute("""UPDATE payslips p SET breakdown = p.breakdown || jsonb_build_object('reimbursement_claim_ids', x.ids)
                          FROM (SELECT payroll_run_id, employee_id, jsonb_agg(id ORDER BY id) AS ids FROM expense_claims
                                WHERE payroll_run_id IS NOT NULL GROUP BY payroll_run_id, employee_id) x
                          WHERE p.payroll_run_id = x.payroll_run_id AND p.employee_id = x.employee_id""")
    # salary revisions effective this month -> >15% net swings for the anomaly scan
    for p in R.sample(active, 5):
        new_ctc = round(p["ctc"] * R.uniform(1.25, 1.45) / 1000) * 1000
        await conn.execute("UPDATE employees SET ctc_annual = $1 WHERE id = $2", new_ctc, p["id"])
        s = build_structure(new_ctc)
        await conn.execute("UPDATE salary_structures SET is_current = false WHERE employee_id = $1", p["id"])
        await conn.execute("""INSERT INTO salary_structures (employee_id, effective_from, ctc_annual, basic_monthly, hra_monthly,
                              special_monthly, employer_pf_monthly, gratuity_monthly, performance_bonus_annual)
                              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)""",
                           p["id"], MONTH0, s.ctc_annual, s.basic, s.hra, s.special, s.employer_pf, s.gratuity, s.bonus * 12)
    print(f"  3 payroll runs ({PAY_MONTHS[0]:%b}-{PAY_MONTHS[-1]:%b %Y}) + payslips")

    # OKR cycles, OKRs, reviews
    def cycle(qs: date, status: str) -> tuple:  # Indian FY quarters: Q1 = Apr-Jun ... Q4 = Jan-Mar
        fy = fy_start(qs).year
        return (f"Q{(qs.month - 4) % 12 // 3 + 1} FY{fy % 100:02d}-{(fy + 1) % 100:02d}", qs, add_months(qs, 3) - timedelta(days=1), status)
    q0 = date(TODAY.year, (TODAY.month - 1) // 3 * 3 + 1, 1)
    cycles = [cycle(add_months(q0, -6), "CLOSED"), cycle(add_months(q0, -3), "CLOSED"), cycle(q0, "ACTIVE")]
    cyc_ids = []
    for c in cycles:
        cyc_ids.append(await conn.fetchval("INSERT INTO okr_cycles (name, start_date, end_date, status) VALUES ($1,$2,$3,$4) RETURNING id", *c))
    objectives = {
        "SE": ["Ship v3 payments microservice", "Reduce p95 API latency below 200 ms", "Raise unit test coverage to 80%"],
        "CLD": ["Cut cloud spend by 15%", "Achieve 99.95% uptime SLO", "Migrate CI to ephemeral runners"],
        "AI": ["Launch GenAI support copilot", "Improve churn model AUC to 0.85", "Productionize feature store"],
        "QA": ["Automate 90% of regression suite", "Reduce escaped defects by 30%", "Introduce contract testing"],
        "PM": ["Define FY27 product roadmap", "Increase activation rate by 10%", "Run 20 customer discovery calls"],
        "UX": ["Ship design system 2.0", "Raise SUS score to 80", "Complete WCAG 2.2 AA audit"],
        "HR": ["Reduce time-to-hire to 30 days", "Launch hybrid wellness program", "Achieve 100% POSH completion"],
        "FIN": ["Close books in 5 working days", "Zero statutory compliance misses", "Automate expense reconciliation"],
        "ITS": ["Resolve 95% P2 tickets within SLA", "Roll out MFA to 100% users", "Refresh 200 laptops"],
        "DEL": ["Achieve CSAT above 4.5", "Grow top-5 account revenue by 12%", "Zero SLA penalties"],
    }
    okr_rows, rev_rows = [], []
    for p in active:
        objs = objectives[DEPTS[p["dept_idx"]][0]]
        for ci, cid in enumerate(cyc_ids[1:], start=1):
            for j, o in enumerate(objs):
                prog = R.uniform(60, 100) if ci == 1 else R.uniform(10, 95)
                krs = [{"title": f"KR{k + 1}: milestone {k + 1} for {o.lower()}", "target": 100,
                        "current": round(min(100, prog + R.uniform(-15, 15))), "unit": "%", "weight": [40, 30, 30][k]} for k in range(3)]
                status = "DONE" if prog > 95 else "ON_TRACK" if prog > 55 else "AT_RISK" if prog > 30 else "OFF_TRACK"
                okr_rows.append((cid, p["id"], o, krs, [40, 30, 30][j], round(prog, 1), status, cycles[ci][2]))
        mgr = p["manager"]
        if mgr:
            base = R.uniform(2.6, 4.8)
            for cid, drift in ((cyc_ids[0], 0), (cyc_ids[1], R.uniform(-0.8, 0.5))):
                r = round(max(1, min(5, base + drift)) * 2) / 2
                rev_rows.append((cid, p["id"], mgr["id"], "MANAGER", r, "Strong ownership and delivery",
                                 "Delegate more and document decisions", None, round(max(0, (r - 2.5) * 4), 1)))
            rev_rows.append((cyc_ids[1], p["id"], p["id"], "SELF", round(R.uniform(3, 5) * 2) / 2, "Delivered key milestones",
                             "Improve estimation", None, None))
    peers = R.sample(active, 300)
    for p in peers:
        q = R.choice(active)
        if q["id"] != p["id"]:
            rev_rows.append((cyc_ids[1], p["id"], q["id"], "PEER", round(R.uniform(3, 5) * 2) / 2, "Great collaborator",
                             "Share context earlier", None, None))
    await many(conn, """INSERT INTO okrs (cycle_id, employee_id, objective, key_results, weight, progress, status, due_date)
                        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)""", okr_rows)
    await many(conn, """INSERT INTO performance_reviews (cycle_id, employee_id, reviewer_id, review_type, rating, strengths,
                        improvements, comments, increment_recommendation) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
                        ON CONFLICT DO NOTHING""", rev_rows)
    print(f"  {len(okr_rows)} OKRs, {len(rev_rows)} reviews")

    # IT assets
    asset_rows, assign = [], []
    tag = 0

    def new_asset(atype, brand, model, cost, status, assignee=None):
        nonlocal tag
        tag += 1
        pd = TODAY - timedelta(days=R.randint(30, 1400))
        asset_rows.append((f"CGS-{atype[:3]}-{tag:05d}", atype, brand, model, f"SN{R.randint(10**9, 10**10 - 1)}{tag}",
                           pd, cost, pd + timedelta(days=365 * (3 if atype == "LAPTOP" else 1 if atype == "LICENSE" else 2)),
                           status, "Awaiting OEM part" if status == "IN_REPAIR" else None))
        if assignee:
            assign.append((tag, assignee["id"], dt(max(pd, assignee["doj"]), 11, 0)))

    laptops = [("Dell", "Latitude 7440", 112000), ("Lenovo", "ThinkPad T14 Gen 4", 118000), ("Apple", "MacBook Pro 14 M3", 189000), ("HP", "EliteBook 840 G10", 109000)]
    for p in active:
        b, m, c = R.choice(laptops)
        new_asset("LAPTOP", b, m, c, "ASSIGNED", p)
        if p["work_mode"] != "WFH" or R.random() < 0.4:
            new_asset("MONITOR", R.choice(["Dell", "LG", "Samsung"]), R.choice(["P2723DE 27\"", "27UL850", "S27A600"]), 24000, "ASSIGNED", p)
        if R.random() < 0.45:
            new_asset("PERIPHERAL", R.choice(["Jabra", "Logitech"]), R.choice(["Evolve2 65", "MX Keys + MX Master 3S"]), 9500, "ASSIGNED", p)
        if DEPTS[p["dept_idx"]][0] in ("SE", "UX", "AI") and R.random() < 0.5:
            lic = {"SE": ("JetBrains", "All Products Pack"), "UX": ("Figma", "Professional Seat"), "AI": ("JetBrains", "PyCharm Professional")}[DEPTS[p["dept_idx"]][0]]
            new_asset("LICENSE", lic[0], lic[1], 25000, "ASSIGNED", p)
    for _ in range(40):
        b, m, c = R.choice(laptops)
        new_asset("LAPTOP", b, m, c, "AVAILABLE")
    for _ in range(15):
        b, m, c = R.choice(laptops)
        new_asset("LAPTOP", b, m, c, "IN_REPAIR")
    await many(conn, """INSERT INTO it_assets (asset_tag, asset_type, brand, model, serial_number, purchase_date, purchase_cost,
                        warranty_until, status, repair_status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)""", asset_rows)
    await many(conn, "INSERT INTO asset_assignments (asset_id, employee_id, assigned_at) VALUES ($1,$2,$3)", assign)
    print(f"  {len(asset_rows)} IT assets")

    # helpdesk
    it_staff = [p for p in active if DEPTS[p["dept_idx"]][0] == "ITS"]
    hr_staff = [p for p in active if DEPTS[p["dept_idx"]][0] == "HR"]
    subjects = {"IT_HARDWARE": ["Laptop battery draining fast", "Monitor flickering", "Keyboard keys not working"],
                "IT_SOFTWARE": ["VPN disconnects frequently", "Docker Desktop license error", "Outlook not syncing"],
                "IT_ACCESS": ["Need AWS console access", "GitHub org access request", "Jira project permission"],
                "HR_PAYROLL": ["TDS higher than expected", "Reimbursement not credited", "Form 16 query"],
                "HR_LEAVE": ["Comp-off not credited", "Leave balance mismatch", "Parental leave query"],
                "HR_POLICY": ["Clarification on hybrid office days", "Internet reimbursement limit", "Notice period buyout"],
                "FACILITIES": ["Desk booking not available", "AC not working on 3rd floor", "Parking access card"]}
    sla_hours = {"P1": 4, "P2": 8, "P3": 24, "P4": 72}
    tickets, comments = [], []
    for n in range(1, 601):
        p = R.choice(active)
        cat = R.choice(list(subjects))
        team = "IT" if cat.startswith("IT") or cat == "FACILITIES" else "HR"
        pr = R.choices(["P1", "P2", "P3", "P4"], [5, 20, 55, 20])[0]
        created = NOW - timedelta(hours=R.randint(1, 90 * 24))
        due = created + timedelta(hours=sla_hours[pr])
        age_h = (NOW - created).total_seconds() / 3600
        status = (R.choice(["RESOLVED", "CLOSED"]) if age_h > 120 else R.choice(["OPEN", "IN_PROGRESS", "WAITING", "RESOLVED"]))
        resolved = created + timedelta(hours=R.uniform(1, sla_hours[pr] * 1.6)) if status in ("RESOLVED", "CLOSED") else None
        assignee = R.choice(it_staff if team == "IT" else hr_staff)
        tickets.append((f"TKT-{TODAY.year}{n:05d}", p["id"], cat, team, pr, R.choice(subjects[cat]),
                        "Please help - details shared in the description. Impacting my daily work.", status, assignee["id"],
                        due, resolved, R.choice(["NEUTRAL", "NEUTRAL", "NEGATIVE", "POSITIVE"]), created))
        for k in range(R.randint(0, 2)):
            comments.append((n, assignee["id"] if k % 2 == 0 else p["id"],
                             "Looking into this, will update shortly." if k % 2 == 0 else "Thanks, sharing more details.",
                             created + timedelta(hours=k + 1)))
    await many(conn, """INSERT INTO helpdesk_tickets (ticket_no, employee_id, category, team, priority, subject, description,
                        status, assignee_id, sla_due_at, resolved_at, sentiment, created_at)
                        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)""", tickets)
    await many(conn, "INSERT INTO ticket_comments (ticket_id, author_id, body, created_at) VALUES ($1,$2,$3,$4)", comments)
    print(f"  {len(tickets)} helpdesk tickets")

    # LMS
    courses = [
        ("CLD-101", "AWS Cloud Practitioner Essentials", "CLOUD", "BEGINNER", 12, ["AWS"]),
        ("CLD-201", "Kubernetes for Developers", "CLOUD", "INTERMEDIATE", 20, ["Kubernetes", "Docker"]),
        ("CLD-301", "Terraform Infrastructure as Code", "CLOUD", "INTERMEDIATE", 16, ["Terraform"]),
        ("CLD-401", "Azure Solutions Architect Prep", "CLOUD", "ADVANCED", 30, ["Azure"]),
        ("PY-101", "Python Foundations", "PYTHON", "BEGINNER", 10, ["Python"]),
        ("PY-201", "FastAPI & Async Python", "PYTHON", "INTERMEDIATE", 14, ["Python", "FastAPI"]),
        ("PY-301", "High-Performance Python & Profiling", "PYTHON", "ADVANCED", 12, ["Python"]),
        ("FE-101", "Modern React with TypeScript", "REACT_TS", "BEGINNER", 16, ["React", "TypeScript"]),
        ("FE-201", "Advanced React Patterns & Performance", "REACT_TS", "INTERMEDIATE", 18, ["React"]),
        ("FE-301", "Design Systems Engineering", "REACT_TS", "ADVANCED", 14, ["Design Systems", "TypeScript"]),
        ("AI-101", "Generative AI Fundamentals", "AI_ML", "BEGINNER", 8, ["LLMs"]),
        ("AI-201", "Building RAG Applications with Gemini", "AI_ML", "INTERMEDIATE", 16, ["RAG", "LLMs", "Python"]),
        ("AI-301", "MLOps in Production", "AI_ML", "ADVANCED", 24, ["MLOps"]),
        ("AI-302", "Deep Learning with PyTorch", "AI_ML", "ADVANCED", 30, ["PyTorch"]),
        ("SEC-101", "Secure Coding (OWASP Top 10)", "SECURITY", "BEGINNER", 8, ["Security"]),
        ("SEC-201", "Cloud Security Posture", "SECURITY", "INTERMEDIATE", 12, ["Security", "AWS"]),
        ("SEC-301", "Threat Modeling for Architects", "SECURITY", "ADVANCED", 10, ["Security", "System Design"]),
        ("POSH-001", f"POSH Awareness {TODAY.year}", "POSH", "BEGINNER", 2, ["POSH"]),
        ("POSH-002", "Inclusive Leadership & Respectful Workplace", "POSH", "INTERMEDIATE", 3, ["Leadership"]),
    ]
    for c in courses:
        await conn.execute("""INSERT INTO lms_courses (code, title, track, level, duration_hours, description, skills, mandatory)
                              VALUES ($1,$2,$3,$4,$5,$6,$7,$8)""", c[0], c[1], c[2], c[3], c[4],
                           f"{c[1]} - hands-on {c[3].lower()} track with labs and a certification assessment.", c[5], c[0] == "POSH-001")
    cids = {r["code"]: r["id"] for r in await conn.fetch("SELECT id, code FROM lms_courses")}
    enr = []
    for p in active:
        picks = {"POSH-001"} | set(R.sample([c[0] for c in courses if c[2] != "POSH"], R.randint(1, 3)))
        for code in picks:
            prog = 100 if (code == "POSH-001" and R.random() < 0.9) or R.random() < 0.35 else R.randint(0, 90)
            st = "COMPLETED" if prog == 100 else "IN_PROGRESS" if prog > 0 else "ENROLLED"
            comp = dt(TODAY - timedelta(days=R.randint(1, 200)), 16, 0) if st == "COMPLETED" else None
            enr.append((cids[code], p["id"], prog, st, comp, f"CGS-CERT-{code}-{p['code'][-4:]}" if comp else None))
    await many(conn, """INSERT INTO lms_enrollments (course_id, employee_id, progress, status, completed_at, certificate_no)
                        VALUES ($1,$2,$3,$4,$5,$6)""", enr)
    print(f"  {len(courses)} courses, {len(enr)} enrollments")

    # Recruitment
    reqs = [("Senior Python Engineer", "SE", ["Python", "FastAPI", "PostgreSQL", "AWS"], 4, 8),
            ("React + TypeScript Developer", "SE", ["React", "TypeScript", "Tailwind", "Testing"], 2, 5),
            ("Site Reliability Engineer", "CLD", ["Kubernetes", "Terraform", "AWS", "Observability"], 3, 7),
            ("GenAI Engineer (RAG)", "AI", ["Python", "LLMs", "RAG", "Vector DBs"], 3, 6),
            ("Data Scientist - Forecasting", "AI", ["Python", "Statistics", "SQL", "Time Series"], 2, 6),
            ("SDET - Playwright", "QA", ["Playwright", "TypeScript", "API Testing", "CI/CD"], 2, 5),
            ("Product Manager - Platform", "PM", ["Roadmapping", "SQL", "APIs", "Agile"], 4, 9),
            ("Senior Product Designer", "UX", ["Figma", "Design Systems", "User Research"], 4, 8),
            ("Talent Acquisition Partner", "HR", ["Tech Hiring", "Sourcing", "Stakeholder Management"], 2, 6),
            ("Payroll Specialist", "FIN", ["Payroll", "TDS", "PF/ESI", "Excel"], 2, 5),
            ("IT Support Engineer L2", "ITS", ["Windows", "Intune", "Networking", "ITIL"], 1, 4),
            ("Delivery Manager - BFSI", "DEL", ["Delivery Management", "Agile", "BFSI", "Client Management"], 8, 14)]
    hr_lead = next(p for p in people if p["email"].startswith("hrmanager@"))
    cand_rows = []
    for title, dcode, skills, mn, mx in reqs:
        hm = next(p for p in people if DEPTS[p["dept_idx"]][0] == dcode and p["level"] == 5)
        rid = await conn.fetchval("""INSERT INTO job_requisitions (title, department_id, location, work_mode, openings, min_experience,
                                     max_experience, skills, description, budget_ctc_max, status, hiring_manager_id)
                                     VALUES ($1,$2,'Bengaluru','HYBRID',$3,$4,$5,$6,$7,$8,'OPEN',$9) RETURNING id""",
                                  title, dept_ids[dcode], R.randint(1, 4), mn, mx, skills,
                                  f"We are hiring a {title} to join {next(d[1] for d in DEPTS if d[0] == dcode)} at Creative Genius Solutions. "
                                  f"You will work with {', '.join(skills)} in a hybrid 10 AM - 7 PM IST setup.",
                                  float(GRADES[min(5, 1 + mx // 3)][2]), hm["id"])
        for _ in range(R.randint(9, 15)):
            female = R.random() < 0.4
            males, females, surnames = COMMUNITIES[R.choice(list(COMMUNITIES))]
            nm = f"{R.choice(females if female else males)} {R.choice(surnames)}"
            exp = round(R.uniform(max(0, mn - 2), mx + 2), 1)
            have = list(dict.fromkeys(R.sample(skills, R.randint(1, len(skills))) + R.sample(["Git", "Docker", "Java", "Agile", "SQL"], 2)))
            stage = R.choices(["APPLIED", "SCREENING", "TECHNICAL", "HR_ROUND", "OFFER", "HIRED", "REJECTED"], [30, 20, 18, 10, 6, 4, 12])[0]
            fit = min(100, int(35 + 50 * len(set(have) & set(skills)) / len(skills) + R.randint(-8, 10)))
            resume = (f"{nm}\n{exp} years experience. Currently at {R.choice(['Infosys', 'TCS', 'Wipro', 'Freshworks', 'Zoho', 'Razorpay', 'Swiggy', 'Accenture'])}.\n"
                      f"Skills: {', '.join(have)}.\nEducation: B.Tech, {R.choice(['VIT', 'NIT Trichy', 'BITS Pilani', 'PES University', 'Anna University'])}.")
            cand_rows.append((rid, nm, f"{nm.lower().replace(' ', '.').replace(chr(39), '')}{R.randint(1, 99)}@gmail.com",
                              mobile(), exp, R.randint(6, 40) * 100000, None, R.choice([15, 30, 60, 90]),
                              have, resume, stage, fit if stage != "APPLIED" else None, hm["id"]))
    for r in cand_rows:
        cid = await conn.fetchval("""INSERT INTO candidates (requisition_id, full_name, email, phone, experience_years, current_ctc,
                                     expected_ctc, notice_days, skills, resume_text, stage, fit_score, created_at)
                                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
                                     RETURNING id""", *r[:12], NOW - timedelta(days=R.randint(1, 40)))
        if r[10] in ("TECHNICAL", "HR_ROUND", "OFFER", "HIRED"):
            when = dt(TODAY + timedelta(days=R.randint(-10, 10)), R.choice([11, 14, 16]), 0)
            await conn.execute("""INSERT INTO interviews (candidate_id, round, scheduled_at, interviewer_id, mode, meeting_link, status, rating)
                                  VALUES ($1::bigint,$2,$3,$4,'VIDEO','https://meet.google.com/cgs-' || $1::bigint::text, $5, $6)""",
                               cid, "Technical Round" if r[10] == "TECHNICAL" else "HR Round", when,
                               r[12] if r[10] == "TECHNICAL" else hr_lead["id"],
                               "COMPLETED" if when < NOW else "SCHEDULED",
                               R.randint(3, 5) if when < NOW else None)
    print(f"  {len(reqs)} requisitions, {len(cand_rows)} candidates")

    # Onboarding / offboarding
    ob = []
    task_tpl = [("Offer letter acceptance", "PRE_JOINING", "HR"), ("Background verification", "PRE_JOINING", "HR"),
                ("PAN & Aadhaar KYC verification", "KYC", "HR"), ("Bank account & UAN details", "KYC", "EMPLOYEE"),
                ("Laptop & accessories allocation", "IT_ASSET", "IT"), ("Email, SSO & MFA setup", "IT_ASSET", "IT"),
                ("Buddy assignment & team intro", "ORIENTATION", "MANAGER"), ("POSH & security induction", "ORIENTATION", "EMPLOYEE")]
    for p in people:
        if p["status"] == "ONBOARDING":
            for k, (t, c, o) in enumerate(task_tpl):
                st = "DONE" if k < 2 else R.choice(["PENDING", "IN_PROGRESS"])
                ob.append((p["id"], t, c, o, p["doj"] - timedelta(days=7 - k), st))
        elif (TODAY - p["doj"]).days < 130 and p["status"] == "ACTIVE":
            for t, c, o in task_tpl:
                ob.append((p["id"], t, c, o, p["doj"], "VERIFIED"))
    await many(conn, "INSERT INTO onboarding_tasks (employee_id, title, category, owner_team, due_date, status) VALUES ($1,$2,$3,$4,$5,$6)", ob)
    reasons = ["Higher studies abroad", "Better compensation offer", "Relocation to hometown", "Career change", "Health reasons"]
    for p in [p for p in people if p["status"] == "NOTICE"]:
        res = TODAY - timedelta(days=R.randint(5, 60))
        st = R.choice(["REQUESTED", "APPROVED", "CLEARANCE", "FNF_PENDING"])
        clearance = {"manager": st != "REQUESTED", "it": st in ("CLEARANCE", "FNF_PENDING") and R.random() < 0.7,
                     "finance": st == "FNF_PENDING", "hr": st == "FNF_PENDING"}
        await conn.execute("""INSERT INTO offboarding_cases (employee_id, resignation_date, last_working_day, reason, status, clearance)
                              VALUES ($1,$2,$3,$4,$5,$6)""", p["id"], res, res + timedelta(days=60), R.choice(reasons), st, clearance)

    # HR policies + RAG chunks
    pol_meta = [("LEAVE", "Leave Policy", "Leave"), ("HYBRID", "Hybrid & WFH Policy (10-7 IST)", "Attendance"),
                ("PAYROLL", "Indian Payroll & Tax Policy", "Payroll"), ("EXPENSE", "Expense & Reimbursement Policy", "Finance"),
                ("IT_SECURITY", "IT Asset & Security Policy", "IT"), ("POSH", "POSH & Code of Conduct", "Compliance")]
    n_chunks, model = 0, None
    for code, title, cat in pol_meta:
        content = (HERE / "policies" / f"{code}.md").read_text(encoding="utf-8")
        pid = await conn.fetchval("""INSERT INTO hr_policies (code, title, category, version, content, effective_from)
                                     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id""", code, title, cat, f"{fy_start(TODAY).year}.1", content,
                                  fy_start(TODAY))
        chunks = rag.chunk_policy(content)
        vecs, model = await rag.embed_texts([f"{title} - {s}\n{c}" for s, c in chunks])
        await many(conn, """INSERT INTO policy_chunks (policy_id, chunk_index, section, content, embedding, embedding_model)
                            VALUES ($1,$2,$3,$4,$5,$6)""", [(pid, i, s, c, v, model) for i, ((s, c), v) in enumerate(zip(chunks, vecs))])
        n_chunks += len(chunks)
    print(f"  6 HR policies -> {n_chunks} RAG chunks ({model})")

    # welcome notifications for demo users
    for p in people:
        if p.get("demo"):
            await conn.execute("INSERT INTO notifications (employee_id, title, body, kind, link) VALUES ($1,$2,$3,'INFO','/')",
                               p["id"], "Welcome to CGS HRMS", "Your AI Copilot is ready - press Ctrl+K to ask anything.")

    await conn.execute("REFRESH MATERIALIZED VIEW mv_attrition_features")
    await conn.execute("ANALYZE")
    count = await conn.fetchval("SELECT count(*) FROM employees")
    await conn.close()
    print(f"\nDone. employees = {count}")
    print("\nDemo accounts (password for all four: %s)" % DEMO_PASSWORD)
    for e, r in (("superadmin", "SUPER_ADMIN"), ("hrmanager", "HR_MANAGER"), ("teamlead", "TEAM_LEAD"), ("employee", "EMPLOYEE")):
        print(f"  {e}@{DOMAIN:<28} {r}")
    print(f"All other employees: <first>.<last>@{DOMAIN} / {DEFAULT_PASSWORD} (must be changed at first sign-in)")


if __name__ == "__main__":
    asyncio.run(main())
