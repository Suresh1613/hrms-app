/* Employees & Org Chart (admin portal) - Halcyon layout: KPI row, segmented views, hairline directory,
   lazy-loading reporting tree and department headcount. API contract: /api/v1/admin/{employees,departments,overview}. */
import { Activity, ArrowUp, Building2, ChevronDown, ChevronRight, Copy, Crosshair, Eye, KeyRound, Loader2, LogOut, Network, Pencil, ShieldAlert, ShieldCheck, UserPlus, Users, Wallet, X } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Chips, EmployeePicker, LockNote, n, qs, Row, SearchBox, Select, useDebounced, useIsSuper, type EmpLite } from '../components/kit'
import { Avatar, Badge, Button, Card, cx, Empty, ErrorNote, Field, IconButton, Kpi, Modal, PageHeader, Pager, Progress, Skeleton, StatusBadge, Table, Tabs, toast, type Tone } from '../components/ui'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { fmtDate, fmtDateTime, inr, title, todayIST } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { axisStyle, gridStroke, PALETTE, tooltipStyle } from '../lib/theme'

const STATUSES = ['ONBOARDING', 'ACTIVE', 'NOTICE', 'EXITED']
const ROLES = ['SUPER_ADMIN', 'HR_MANAGER', 'TEAM_LEAD', 'EMPLOYEE']
/** Roles the create endpoint accepts (Super Admin is only granted later via role assignment). */
const CREATE_ROLES = ['EMPLOYEE', 'TEAM_LEAD', 'HR_MANAGER']
const MODES = ['WFH', 'HYBRID', 'OFFICE']
const GRADES = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7']
const ROLE_LABEL: Record<string, string> = { SUPER_ADMIN: 'Super Admin', HR_MANAGER: 'HR Manager', TEAM_LEAD: 'Team Lead', EMPLOYEE: 'Employee' }
const ROLE_TONE: Record<string, Tone> = { SUPER_ADMIN: 'danger', HR_MANAGER: 'violet', TEAM_LEAD: 'info', EMPLOYEE: 'neutral' }
const MODE_LABEL: Record<string, string> = { WFH: 'WFH', HYBRID: 'Hybrid', OFFICE: 'Office' }
const LEAVE_TONE: Record<string, Tone> = { CL: 'info', SL: 'danger', EL: 'success', CO: 'warning', PL: 'violet', OH: 'primary' }
const roleLabel = (r?: string | null) => (r ? ROLE_LABEL[r] ?? title(r) : '—')
const roleOpts = (rs: string[]) => rs.map((r) => ({ value: r, label: roleLabel(r) }))
const modeOpts = MODES.map((m) => ({ value: m, label: MODE_LABEL[m] }))
const statusOpts = STATUSES.map((s) => ({ value: s, label: title(s) }))
const STATUS_TABS = [{ id: '', label: 'All' }, ...['ACTIVE', 'ONBOARDING', 'NOTICE', 'EXITED'].map((s) => ({ id: s, label: title(s) }))]

/* Chart styling from lib/theme (axisStyle.stroke is a text colour, so it becomes the tick fill). */
const tick = { fill: axisStyle.stroke, fontSize: axisStyle.fontSize }
const chartTip = { contentStyle: tooltipStyle, cursor: { fill: 'var(--surface-hover)' }, itemStyle: { color: 'var(--foreground)' }, labelStyle: { color: 'var(--muted-foreground)' } }

type View = 'directory' | 'org' | 'departments'
const VIEWS: { id: View; label: string }[] = [{ id: 'directory', label: 'Directory' }, { id: 'org', label: 'Org chart' }, { id: 'departments', label: 'Departments' }]

export default function Employees() {
  const [sp, setSp] = useSearchParams()
  const rawView = sp.get('view')
  const view: View = VIEWS.some((v) => v.id === rawView) ? (rawView as View) : 'directory'
  const depts = useApi<any[]>('/api/v1/admin/departments')
  const ov = useApi<any>('/api/v1/admin/overview')
  const [openId, setOpenId] = useState<number | null>(null)
  const [creating, setCreating] = useState(false)
  const [deptFilter, setDeptFilter] = useState('')
  const [bump, setBump] = useState(0)
  const { reload: reloadDepts } = depts
  const { reload: reloadOv } = ov
  // Any people-data change (this page, or a Copilot action confirmed elsewhere) refreshes KPIs, departments and the lists.
  const refresh = useCallback(() => {
    reloadDepts()
    reloadOv()
    setBump((b) => b + 1)
  }, [reloadDepts, reloadOv])
  useEffect(() => {
    window.addEventListener('cgs:data-changed', refresh)
    return () => window.removeEventListener('cgs:data-changed', refresh)
  }, [refresh])

  const deptList = depts.data ?? []
  const k = ov.data?.kpis
  const paidTrend: number[] = (ov.data?.payroll_trend ?? []).map((r: any) => n(r.employee_count))
  const riskBy: Record<string, number> = Object.fromEntries((ov.data?.risk_distribution ?? []).map((r: any) => [r.risk_band, n(r.n)]))

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="People"
        title="Employees & org chart"
        description="Directory with masked PII, flight-risk signals, role governance and a live reporting tree."
        actions={<Button icon={<UserPlus />} onClick={() => setCreating(true)}>Add employee</Button>}
      />

      {ov.loading && !ov.data ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[104px]" />)}</div>
      ) : ov.data ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Kpi label="Headcount" value={n(k?.headcount)} icon={<Users />} tone="info" sub={`Active + notice · ${deptList.length} departments`} spark={paidTrend} />
          <Kpi label="Onboarding" value={n(k?.onboarding)} icon={<UserPlus />} tone="success" sub="Joiners not yet active" />
          <Kpi label="On notice" value={n(k?.on_notice)} icon={<LogOut />} tone="warning" sub="Serving notice period" />
          <Kpi label="High flight risk" value={n(k?.high_flight_risk)} icon={<ShieldAlert />} tone="danger" sub={`${riskBy.Critical ?? 0} critical · ${riskBy.High ?? 0} high`} />
        </div>
      ) : null}
      <ErrorNote error={ov.error} />

      <Tabs<View> tabs={VIEWS} value={view} onChange={(v) => setSp({ view: v })} />

      {view === 'directory' && <Directory depts={deptList} dept={deptFilter} setDept={setDeptFilter} onOpen={setOpenId} bump={bump} />}
      {view === 'org' && <OrgChart onOpen={setOpenId} bump={bump} />}
      {view === 'departments' && (
        <Departments list={depts.data} error={depts.error} onPick={(id) => { setDeptFilter(String(id)); setSp({ view: 'directory' }) }} />
      )}

      <EmployeeDetail id={openId} depts={deptList} onClose={() => setOpenId(null)} onOpen={setOpenId} onChanged={refresh} />
      <CreateEmployee open={creating} depts={deptList} onClose={() => setCreating(false)} onCreated={refresh} onOpen={setOpenId} />
    </div>
  )
}

/* ---------------- small local building blocks ---------------- */
function RoleBadge({ role }: { role?: string | null }) {
  return <Badge tone={ROLE_TONE[role ?? ''] ?? 'neutral'}>{roleLabel(role)}</Badge>
}

/** Bordered block inside the detail modal. */
function Section({ title: heading, action, children, className }: { title: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx('min-w-0 rounded-[12px] border border-border bg-panel/50 p-3.5', className)}>
      <header className="mb-2 flex min-h-6 items-center justify-between gap-2">
        <h4 className="eyebrow flex items-center gap-1.5">{heading}</h4>
        {action}
      </header>
      {children}
    </section>
  )
}

/** Label for composite controls (e.g. the employee picker) - a <label> would forward clicks to its inner clear button. */
function Group({ label, children }: { label: string; children: ReactNode }) {
  const id = useId()
  return (
    <div role="group" aria-labelledby={id} className="text-sm">
      <span id={id} className="mb-1.5 block text-[12.5px] font-medium text-medium">{label}</span>
      {children}
    </div>
  )
}

/** Disables (and dims) the fields inside when the server would reject the change. */
function Lockable({ locked, children }: { locked: boolean; children: ReactNode }) {
  return <fieldset disabled={locked} className="min-w-0 disabled:opacity-60">{children}</fieldset>
}

function FormSection({ title: heading, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2.5 flex items-baseline gap-2">
        <span className="eyebrow">{heading}</span>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </legend>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{children}</div>
    </fieldset>
  )
}

/* ---------------- directory ---------------- */
function Directory({ depts, dept, setDept, onOpen, bump }: { depts: any[]; dept: string; setDept: (v: string) => void; onOpen: (id: number) => void; bump: number }) {
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [role, setRole] = useState('')
  const [mode, setMode] = useState('')
  const [page, setPage] = useState(1)
  const dq = useDebounced(q.trim(), 300)
  useEffect(() => setPage(1), [dq, dept, status, role, mode])
  const list = useApi<any>(`/api/v1/admin/employees${qs({ q: dq, department_id: dept, status, role, work_mode: mode, page, size: 25 })}`)
  const { reload } = list
  useEffect(() => {
    if (bump) reload()
  }, [bump, reload])
  const filtered = !!(q.trim() || dept || status || role || mode)
  const clear = () => {
    setQ('')
    setDept('')
    setStatus('')
    setRole('')
    setMode('')
  }
  const items: any[] = list.data?.items ?? []
  const total = n(list.data?.total)

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs<string> tabs={STATUS_TABS} value={status} onChange={setStatus} />
        {list.data && (
          <span className="text-xs text-muted-foreground" aria-live="polite">
            <span className="num text-foreground">{total.toLocaleString('en-IN')}</span> {total === 1 ? 'employee' : 'employees'}{filtered ? ' match' : ''}
          </span>
        )}
      </div>
      <div className="mb-3.5 mt-3 flex flex-wrap items-center gap-2">
        <SearchBox value={q} onChange={setQ} placeholder="Search name, CGS code or email" />
        <Select label="Department" value={dept} onChange={setDept} placeholder="All departments" options={depts.map((d) => ({ value: String(d.id), label: d.name }))} />
        <Select label="Role" value={role} onChange={setRole} placeholder="All roles" options={roleOpts(ROLES)} />
        <Select label="Work mode" value={mode} onChange={setMode} placeholder="All work modes" options={modeOpts} />
        {filtered && <Button variant="subtle" size="sm" icon={<X />} onClick={clear}>Clear filters</Button>}
      </div>
      <ErrorNote error={list.error} />
      {list.loading && !list.data ? <Skeleton className="h-96" /> : list.data && items.length === 0 ? (
        <Empty icon={<Users />} title="No employees match these filters" hint="Clear a filter or search by CGS code (e.g. CGS-0042)." />
      ) : list.data ? (
        <div className={cx('transition-opacity', list.loading && 'opacity-60')} aria-busy={list.loading}>
          <Table
            rows={items}
            onRowClick={(r) => onOpen(r.id)}
            columns={[
              { key: 'name', label: 'Employee', render: (e) => (
                <div className="flex max-w-[280px] items-center gap-2.5">
                  <Avatar name={e.full_name} size={30} />
                  <div className="min-w-0">
                    <button type="button" className="block max-w-full truncate text-left font-medium text-foreground underline-offset-2 hover:underline"
                      onClick={(ev) => { ev.stopPropagation(); onOpen(e.id) }}>{e.full_name}</button>
                    <div className="truncate text-xs text-muted-foreground"><span className="num">{e.emp_code}</span> · {e.email}</div>
                  </div>
                </div>
              ) },
              { key: 'department', label: 'Department', render: (e) => <span className="whitespace-nowrap">{e.department}</span> },
              { key: 'designation', label: 'Designation', render: (e) => <span className="whitespace-nowrap">{e.designation} <span className="num text-soft">· {e.grade}</span></span> },
              { key: 'role', label: 'Role', render: (e) => <RoleBadge role={e.role} /> },
              { key: 'work_mode', label: 'Mode', render: (e) => <span className="text-muted-foreground">{MODE_LABEL[e.work_mode] ?? e.work_mode}</span> },
              { key: 'status', label: 'Status', render: (e) => <StatusBadge s={e.status} /> },
              { key: 'risk', label: 'Flight risk', render: (e) => (e.risk_band
                ? <span className="flex items-center gap-1.5"><StatusBadge s={e.risk_band} /><span className="num text-xs text-muted-foreground">{e.risk_score}</span></span>
                : <span className="text-xs text-soft">Not scored</span>) },
              { key: 'mfa', label: 'MFA', render: (e) => (e.mfa_enabled
                ? <span className="inline-flex items-center gap-1 text-xs font-medium text-success"><ShieldCheck className="size-3.5" aria-hidden />On</span>
                : <span className="text-xs text-soft">Off</span>) },
            ]}
          />
          <Pager page={page} size={25} total={total} onPage={setPage} />
        </div>
      ) : null}
    </Card>
  )
}

/* ---------------- detail ---------------- */
function EmployeeDetail({ id, depts, onClose, onOpen, onChanged }: { id: number | null; depts: any[]; onClose: () => void; onOpen: (id: number) => void; onChanged: () => void }) {
  const { user } = useAuth()
  const isSuper = useIsSuper()
  const d = useApi<any>(id ? `/api/v1/admin/employees/${id}` : null)
  const [pii, setPii] = useState<any>(null)
  const [editing, setEditing] = useState(false)
  const [role, setRole] = useState('')
  const reveal = useAction(async () => setPii(await api(`/api/v1/admin/employees/${id}/pii`)))
  const saveRole = useAction(async () => {
    const r = await api(`/api/v1/admin/employees/${id}/role`, { method: 'PUT', body: { role } })
    toast(`Role changed ${roleLabel(r.previous)} → ${roleLabel(r.role)}; their sessions were revoked`)
    d.reload()
    onChanged()
  })
  const { setError: setRevealError } = reveal
  const { setError: setRoleError } = saveRole
  useEffect(() => {
    setPii(null)
    setEditing(false)
    setRevealError(null)
    setRoleError(null)
  }, [id, setRevealError, setRoleError])
  useEffect(() => setRole(d.data?.role ?? ''), [d.data])

  const e = d.data && d.data.id === id ? d.data : null
  const salary = e?.salary
  const slices = salary ? [
    { name: 'Basic', value: n(salary.basic_monthly) },
    { name: 'HRA', value: n(salary.hra_monthly) },
    { name: 'Special', value: n(salary.special_monthly) },
    { name: 'Perf. bonus', value: Math.round(n(salary.performance_bonus_annual) / 12) },
    { name: 'Employer PF', value: n(salary.employer_pf_monthly) },
    { name: 'Gratuity', value: n(salary.gratuity_monthly) },
  ] : []
  const monthlyCost = slices.reduce((a, s) => a + s.value, 0)
  const self = user?.employee_id === id
  const score = n(e?.risk?.risk_score)
  const year = todayIST().slice(0, 4)

  return (
    <Modal open={id != null} onClose={onClose} title="Employee profile" wide>
      <ErrorNote error={d.error} />
      {!e ? (d.error ? null : <Skeleton className="h-96" />) : (
        <div className="space-y-3">
          <header className="flex flex-wrap items-start gap-3.5">
            <Avatar name={e.full_name} size={48} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <h4 className="text-[17px] font-semibold tracking-[-0.01em] text-foreground">{e.full_name}</h4>
                <span className="num text-xs text-muted-foreground">{e.emp_code}</span>
              </div>
              <p className="text-[13px] text-muted-foreground">{e.designation} · <span className="num">{e.grade}</span> · {e.department}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <StatusBadge s={e.status} />
                <RoleBadge role={e.role} />
                <Badge tone="neutral">{MODE_LABEL[e.work_mode] ?? e.work_mode}</Badge>
                {e.mfa_enabled ? <Badge tone="success"><ShieldCheck />MFA on</Badge> : <Badge tone="neutral">No MFA</Badge>}
                {!e.is_active && <Badge tone="danger">Login disabled</Badge>}
              </div>
            </div>
            <Button variant={editing ? 'subtle' : 'ghost'} size="sm" icon={editing ? <X /> : <Pencil />} aria-expanded={editing} onClick={() => setEditing((x) => !x)}>
              {editing ? 'Close editor' : 'Edit details'}
            </Button>
          </header>

          {editing && (
            <EditEmployee key={e.id} e={e} depts={depts} isSuper={isSuper} self={self} onCancel={() => setEditing(false)}
              onSaved={() => { setEditing(false); d.reload(); onChanged() }} />
          )}

          <div className="grid gap-3 md:grid-cols-2">
            <Section title="Profile">
              <Row k="Email">{e.email}</Row>
              <Row k="Phone"><span className="num">{e.phone ?? '—'}</span></Row>
              <Row k="Manager">{e.manager_id ? <button type="button" className="text-info underline-offset-2 hover:underline" onClick={() => onOpen(e.manager_id)}>{e.manager_name}</button> : '—'}</Row>
              <Row k="Location">{e.location}</Row>
              <Row k="Joined"><span className="num">{fmtDate(e.date_of_joining)}</span></Row>
              {e.date_of_exit && <Row k="Exit"><span className="num">{fmtDate(e.date_of_exit)}</span></Row>}
              <Row k="Tax regime">{e.tax_regime ? `${title(e.tax_regime)} regime` : '—'}</Row>
              <Row k="Last login"><span className="num">{fmtDateTime(e.last_login_at)}</span></Row>
              <div className="mt-2"><Chips items={e.skills} /></div>
            </Section>
            <Section title="Sensitive identifiers"
              action={isSuper && !pii && <Button size="sm" variant="ghost" loading={reveal.busy} icon={<Eye />} onClick={() => reveal.run()}>Reveal</Button>}>
              <Row k="PAN"><span className="num">{pii?.pan ?? e.pan_masked ?? '—'}</span></Row>
              <Row k="Aadhaar"><span className="num">{pii?.aadhaar ?? e.aadhaar_masked ?? '—'}</span></Row>
              <Row k="Bank A/C"><span className="num">{pii?.bank_account ?? e.bank_masked ?? '—'}</span></Row>
              <Row k="IFSC"><span className="num">{pii?.bank_ifsc ?? e.bank_ifsc ?? '—'}</span></Row>
              <Row k="UAN"><span className="num">{e.uan ?? '—'}</span></Row>
              <div className="mt-2 space-y-2">
                {isSuper
                  ? <p className="text-xs text-muted-foreground">{pii ? 'Decrypted - this access was written to the audit log.' : 'Values are Fernet-encrypted at rest; revealing is audit-logged.'}</p>
                  : <LockNote>Only a Super Admin can decrypt PAN, Aadhaar and bank details. Every reveal is audit-logged.</LockNote>}
                <ErrorNote error={reveal.error} />
              </div>
            </Section>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <Section title="Salary structure · monthly" action={<span className="text-xs text-muted-foreground">CTC <span className="num font-medium text-foreground">{inr(salary?.ctc_annual ?? e.ctc_annual)}</span>/yr</span>}>
              {salary ? (
                <div className="flex flex-wrap items-center gap-3 sm:flex-nowrap">
                  <div className="h-36 w-36 shrink-0" role="img" aria-label={`Monthly salary split: ${slices.map((s) => `${s.name} ${inr(s.value)}`).join(', ')}`}>
                    <ResponsiveContainer>
                      <PieChart>
                        <Pie data={slices} dataKey="value" nameKey="name" innerRadius="58%" outerRadius="92%" stroke="var(--card)" strokeWidth={2} paddingAngle={1}>
                          {slices.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}
                        </Pie>
                        <Tooltip {...chartTip} formatter={(v: any) => inr(v)} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="min-w-0 flex-1 text-[13px]">
                    {slices.map((s, i) => (
                      <div key={s.name} className="flex items-center justify-between gap-2 py-0.5">
                        <span className="flex items-center gap-1.5 text-muted-foreground"><i className="size-2 rounded-full" style={{ background: PALETTE[i % PALETTE.length] }} aria-hidden />{s.name}</span>
                        <span className="num">{inr(s.value)}</span>
                      </div>
                    ))}
                    <div className="mt-1 flex items-center justify-between gap-2 border-t border-border pt-1.5 font-medium">
                      <span>Monthly cost</span><span className="num">{inr(monthlyCost)}</span>
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">Effective <span className="num">{fmtDate(salary.effective_from)}</span></div>
                  </div>
                </div>
              ) : <Empty icon={<Wallet />} title="No salary structure" />}
            </Section>
            <Section title="Flight risk" action={<Link to="/ai?tab=attrition" className="text-xs text-info underline-offset-2 hover:underline">Attrition model →</Link>}>
              {e.risk ? (
                <>
                  <div className="flex items-center gap-2.5"><span className="num text-[28px] font-semibold leading-none text-foreground">{e.risk.risk_score}</span><StatusBadge s={e.risk.risk_band} /></div>
                  <Progress value={score} tone={score >= 50 ? 'danger' : score >= 30 ? 'warning' : 'success'} className="my-3" />
                  <Row k="Overtime (90d)"><span className="num">{n(e.risk.overtime_hours_90d)} h</span></Row>
                  <Row k="Late marks (90d)"><span className="num">{e.risk.late_days_90d}</span></Row>
                  <Row k="Days since leave"><span className="num">{e.risk.days_since_last_leave ?? '—'}</span></Row>
                  <Row k="Last rating"><span className="num">{e.risk.last_rating ?? '—'}</span></Row>
                  <Row k="Pay vs grade"><span className="num">{n(e.risk.comp_ratio).toFixed(2)}×</span></Row>
                </>
              ) : <Empty icon={<Activity />} title="Not scored" hint="Only active and notice-period employees are scored." />}
            </Section>
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            <Section title={`Leave balance ${year}`}>
              {(e.leave_balances ?? []).length === 0 ? <p className="text-[13px] text-muted-foreground">No balances</p> : (
                <div className="space-y-2.5">
                  {e.leave_balances.map((l: any) => (
                    <div key={l.leave_type}>
                      <div className="mb-1 flex justify-between gap-2 text-[13px]">
                        <span className="truncate">{l.name}</span>
                        <span className="num shrink-0"><span className="font-semibold">{n(l.available)}</span><span className="text-muted-foreground"> / {n(l.entitled)}</span></span>
                      </div>
                      <Progress value={n(l.entitled) ? Math.min(100, (100 * n(l.available)) / n(l.entitled)) : 0} tone={LEAVE_TONE[l.leave_type] ?? 'info'} />
                    </div>
                  ))}
                </div>
              )}
            </Section>
            <Section title="Assets in custody">
              {(e.assets ?? []).length === 0 ? <p className="text-[13px] text-muted-foreground">None</p> : (
                <ul className="divide-y divide-border">
                  {e.assets.map((a: any) => (
                    <li key={a.asset_tag} className="py-1.5 text-[13px] first:pt-0 last:pb-0">
                      <div className="font-medium">{a.brand} {a.model}</div>
                      <div className="text-xs text-muted-foreground"><span className="num">{a.asset_tag}</span> · {title(a.asset_type)} · since <span className="num">{fmtDate(a.assigned_at)}</span></div>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
            <Section title={<>Direct reports <span className="num">({(e.reports ?? []).length})</span></>}>
              {(e.reports ?? []).length === 0 ? <p className="text-[13px] text-muted-foreground">None</p> : (
                <div className="-mx-1 max-h-48 space-y-0.5 overflow-y-auto scrollbar-thin">
                  {e.reports.map((r: any) => (
                    <button key={r.id} type="button" onClick={() => onOpen(r.id)} className="flex w-full items-center gap-2 rounded-[8px] px-1 py-1 text-left text-[13px] transition-colors hover:bg-hover">
                      <Avatar name={r.full_name} size={24} /><span className="min-w-0 flex-1 truncate">{r.full_name}</span><span className="num text-xs text-muted-foreground">{r.emp_code}</span>
                    </button>
                  ))}
                </div>
              )}
            </Section>
          </div>

          <Section title={<><KeyRound className="size-3.5" aria-hidden /> Access role</>}>
            <div className="space-y-2">
              {isSuper ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Lockable locked={self}><Select label="Access role" value={role} onChange={setRole} options={roleOpts(ROLES)} /></Lockable>
                  <Button size="sm" disabled={self || role === e.role} loading={saveRole.busy} onClick={() => saveRole.run()}>Change role</Button>
                  <span className="text-xs text-muted-foreground">{self ? 'You cannot change your own role.' : 'Changing a role revokes their active sessions and notifies them.'}</span>
                </div>
              ) : <LockNote>Role assignment is restricted to Super Admins. Current role: {roleLabel(e.role)}.</LockNote>}
              <ErrorNote error={saveRole.error} />
            </div>
          </Section>
        </div>
      )}
    </Modal>
  )
}

function EditEmployee({ e, depts, isSuper, self, onSaved, onCancel }: { e: any; depts: any[]; isSuper: boolean; self: boolean; onSaved: () => void; onCancel: () => void }) {
  const [f, setF] = useState({ designation: e.designation, grade: e.grade, department_id: String(e.department_id), work_mode: e.work_mode, location: e.location, status: e.status, ctc_annual: String(n(e.ctc_annual)) })
  const [mgr, setMgr] = useState<EmpLite | null>(e.manager_id ? { id: e.manager_id, full_name: e.manager_name, emp_code: '' } : null)
  const [confirmExit, setConfirmExit] = useState(false)
  // Mirrors the PATCH guards: HR cannot touch a Super Admin or an HR Manager's status; nobody changes their own status/grade/CTC.
  const lockAll = !isSuper && e.role === 'SUPER_ADMIN'
  const lockStatus = self || (!isSuper && e.role === 'HR_MANAGER')
  const lockPay = self
  const diff = () => {
    const body: Record<string, unknown> = {}
    if (f.designation !== e.designation) body.designation = f.designation
    if (f.grade !== e.grade) body.grade = f.grade
    if (Number(f.department_id) !== e.department_id) body.department_id = Number(f.department_id)
    if (f.work_mode !== e.work_mode) body.work_mode = f.work_mode
    if (f.location !== e.location) body.location = f.location
    if (f.status !== e.status) body.status = f.status
    if (Number(f.ctc_annual) !== n(e.ctc_annual)) body.ctc_annual = Number(f.ctc_annual)
    if (mgr && mgr.id !== e.manager_id) body.manager_id = mgr.id
    return body
  }
  const save = useAction(async () => {
    const body = diff()
    if (!Object.keys(body).length) return onSaved()
    // 403 (Super Admin target / own status, grade or CTC) and 400 (reporting cycle) surface below via ErrorNote.
    await api(`/api/v1/admin/employees/${e.id}`, { method: 'PATCH', body })
    toast(body.ctc_annual ? 'Saved - a new salary structure is effective this month' : 'Employee updated')
    onSaved()
  })
  const set = (key: keyof typeof f) => (v: string) => {
    if (key === 'status') setConfirmExit(false)
    setF((x) => ({ ...x, [key]: v }))
  }
  const submit = (ev: FormEvent) => {
    ev.preventDefault()
    if (diff().status === 'EXITED' && !confirmExit) return setConfirmExit(true)
    save.run()
  }
  return (
    <form onSubmit={submit} aria-label={`Edit ${e.full_name}`} className="rounded-[12px] border border-border-strong bg-card p-4 shadow-[var(--shadow-soft)]">
      <h4 className="eyebrow mb-3">Edit employment details</h4>
      {(lockAll || lockStatus) && (
        <div className="mb-3">
          <LockNote>
            {lockAll ? 'Only a Super Admin can change a Super Admin account.'
              : self ? 'You cannot change your own status, grade or CTC - another admin has to do it.'
                : "Only a Super Admin can change an HR Manager's employment status."}
          </LockNote>
        </div>
      )}
      <fieldset disabled={lockAll} className="min-w-0 disabled:opacity-60">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Designation"><input className="field" required maxLength={80} value={f.designation} onChange={(x) => set('designation')(x.target.value)} /></Field>
          <Lockable locked={lockPay}><Field label="Grade"><Select label="Grade" className="w-full" value={f.grade} onChange={set('grade')} options={GRADES} /></Field></Lockable>
          <Field label="Department"><Select label="Department" className="w-full" value={f.department_id} onChange={set('department_id')} options={depts.map((d) => ({ value: String(d.id), label: d.name }))} /></Field>
          <Field label="Work mode"><Select label="Work mode" className="w-full" value={f.work_mode} onChange={set('work_mode')} options={modeOpts} /></Field>
          <Field label="Location"><input className="field" maxLength={40} value={f.location} onChange={(x) => set('location')(x.target.value)} /></Field>
          <Lockable locked={lockStatus}><Field label="Status"><Select label="Status" className="w-full" value={f.status} onChange={set('status')} options={statusOpts} /></Field></Lockable>
          <Lockable locked={lockPay}>
            <Field label="Annual CTC (₹)" hint={<span className="num">{inr(f.ctc_annual)}</span>}>
              <input className="field num" type="number" min={300001} max={50000000} required value={f.ctc_annual} onChange={(x) => set('ctc_annual')(x.target.value)} />
            </Field>
          </Lockable>
          <Group label="Manager"><EmployeePicker value={mgr} onPick={setMgr} placeholder="Search manager…" /></Group>
        </div>
      </fieldset>
      {confirmExit && f.status === 'EXITED' && (
        <div role="alert" className="mt-3 rounded-[10px] border border-danger/25 bg-danger/8 p-3">
          <p className="text-[13px] text-danger">Mark {e.full_name} as exited? Their login is disabled immediately and today is recorded as the exit date if none is set.</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="danger" loading={save.busy} onClick={() => save.run()}>Mark exited & save</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmExit(false)}>Keep editing</Button>
          </div>
        </div>
      )}
      <div className="mt-3 space-y-2">
        <ErrorNote error={save.error} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
          <Button type="submit" loading={save.busy} disabled={lockAll}>Save changes</Button>
        </div>
      </div>
    </form>
  )
}

/* ---------------- create ---------------- */
const blank = { first_name: '', last_name: '', email: '', phone: '', gender: 'O', department_id: '', designation: '', grade: 'L2', work_mode: 'HYBRID', location: 'Bengaluru', date_of_joining: '', ctc_annual: '', role: 'EMPLOYEE', pan: '', aadhaar: '', bank_account: '', bank_ifsc: '', skills: '' }

function CreateEmployee({ open, depts, onClose, onCreated, onOpen }: { open: boolean; depts: any[]; onClose: () => void; onCreated: () => void; onOpen: (id: number) => void }) {
  const isSuper = useIsSuper()
  const navigate = useNavigate()
  const [f, setF] = useState(blank)
  const [mgr, setMgr] = useState<EmpLite | null>(null)
  const [done, setDone] = useState<any>(null)
  const set = (k: keyof typeof blank) => (v: string) => setF((x) => ({ ...x, [k]: v }))
  const create = useAction(async () => {
    const opt = (v: string) => v.trim() || null
    const r = await api('/api/v1/admin/employees', {
      body: {
        ...f, phone: opt(f.phone), pan: opt(f.pan.toUpperCase()), aadhaar: opt(f.aadhaar), bank_account: opt(f.bank_account), bank_ifsc: opt(f.bank_ifsc.toUpperCase()),
        // HR Managers may only create EMPLOYEE accounts (the API answers 403 otherwise).
        role: isSuper ? f.role : 'EMPLOYEE',
        department_id: Number(f.department_id), ctc_annual: Number(f.ctc_annual), manager_id: mgr?.id ?? null,
        skills: f.skills.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 25),
      },
    })
    setDone(r)
    onCreated()
  })
  const close = () => {
    setF(blank)
    setMgr(null)
    setDone(null)
    create.setError(null)
    onClose()
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    create.run()
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(done.temporary_password)
      toast('Password copied')
    } catch {
      toast('Could not copy - select the password and copy it manually', 'danger')
    }
  }
  return (
    <Modal open={open} onClose={close} title={done ? 'Employee created' : 'Add employee'} wide>
      {done ? (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <Avatar name={done.full_name} size={44} />
            <div>
              <div className="text-[15px] font-semibold text-foreground">{done.full_name}</div>
              <div className="mt-0.5 flex items-center gap-2 text-[13px] text-muted-foreground"><span className="num">{done.emp_code}</span><StatusBadge s={done.status} /></div>
            </div>
          </div>
          <section className="rounded-[12px] border border-warning/30 bg-warning/8 p-4" aria-labelledby="temp-pw-label">
            <div id="temp-pw-label" className="text-[12.5px] font-semibold text-warning">Temporary password · shown only once</div>
            <div className="mt-2 flex items-center gap-2">
              <code className="num min-w-0 flex-1 select-all truncate rounded-[9px] border border-border bg-card px-3 py-2 text-[15px] text-foreground">{done.temporary_password}</code>
              <Button size="sm" variant="ghost" icon={<Copy />} onClick={copy}>Copy</Button>
            </div>
          </section>
          <div className="flex items-start gap-2.5 rounded-[12px] border border-border bg-panel/50 p-3.5 text-[13px]">
            <KeyRound className="mt-0.5 size-4 shrink-0 text-info" aria-hidden />
            <div>
              <p className="font-medium text-foreground">{done.full_name} must change this temporary password at first sign-in.</p>
              <p className="mt-0.5 text-muted-foreground">The account is created with a forced password change - the portal blocks everything else until a new password is set (and MFA is enrolled if your security policy enforces it). Share the password over a secure channel.</p>
            </div>
          </div>
          <p className="text-[13px] text-muted-foreground"><span className="num font-medium text-foreground">{done.onboarding_tasks}</span> onboarding tasks, leave balances, salary structure and POSH enrolment were created automatically.</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={() => { close(); navigate('/lifecycle') }}>Open onboarding</Button>
            <Button variant="ghost" onClick={() => { const newId = done.id; close(); onOpen(newId) }}>View profile</Button>
            <Button onClick={close}>Done</Button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-5">
          <FormSection title="Identity">
            <Field label="First name"><input className="field" required maxLength={60} autoComplete="off" value={f.first_name} onChange={(e) => set('first_name')(e.target.value)} /></Field>
            <Field label="Last name"><input className="field" required maxLength={60} autoComplete="off" value={f.last_name} onChange={(e) => set('last_name')(e.target.value)} /></Field>
            <Field label="Work email"><input className="field" type="email" required autoComplete="off" value={f.email} onChange={(e) => set('email')(e.target.value)} placeholder="name@creativegeniussolutions.in" /></Field>
            <Field label="Phone (optional)"><input className="field num" type="tel" pattern="^\+?[0-9 ]{10,16}$" value={f.phone} onChange={(e) => set('phone')(e.target.value)} placeholder="+91 98450 12345" /></Field>
            <Field label="Gender"><Select label="Gender" className="w-full" value={f.gender} onChange={set('gender')} options={[{ value: 'F', label: 'Female' }, { value: 'M', label: 'Male' }, { value: 'O', label: 'Other / undisclosed' }]} /></Field>
          </FormSection>
          <FormSection title="Role & placement">
            <Field label="Department">
              <select className="field" required value={f.department_id} onChange={(e) => set('department_id')(e.target.value)}>
                <option value="">Choose…</option>
                {depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </Field>
            <Field label="Designation"><input className="field" required minLength={2} maxLength={80} value={f.designation} onChange={(e) => set('designation')(e.target.value)} /></Field>
            <Field label="Grade"><Select label="Grade" className="w-full" value={f.grade} onChange={set('grade')} options={GRADES} /></Field>
            {isSuper ? (
              <Field label="Portal role" hint="Super Admin can be granted later via role assignment">
                <Select label="Portal role" className="w-full" value={f.role} onChange={set('role')} options={roleOpts(CREATE_ROLES)} />
              </Field>
            ) : (
              <Field label="Portal role" hint="HR Managers can create Employee accounts only">
                <input className="field text-muted-foreground" value="Employee" readOnly aria-readonly="true" />
              </Field>
            )}
            <Field label="Work mode"><Select label="Work mode" className="w-full" value={f.work_mode} onChange={set('work_mode')} options={modeOpts} /></Field>
            <Field label="Location"><input className="field" maxLength={40} value={f.location} onChange={(e) => set('location')(e.target.value)} /></Field>
            <Field label="Date of joining" hint="Future dates start in Onboarding"><input className="field num" type="date" required value={f.date_of_joining} onChange={(e) => set('date_of_joining')(e.target.value)} /></Field>
            <Group label="Manager (optional)"><EmployeePicker value={mgr} onPick={setMgr} placeholder="Search manager…" /></Group>
          </FormSection>
          <FormSection title="Compensation & skills">
            <Field label="Annual CTC (₹)" hint={f.ctc_annual ? <span className="num">{inr(f.ctc_annual)}</span> : 'Above ₹3,00,000'}>
              <input className="field num" type="number" required min={300001} max={50000000} value={f.ctc_annual} onChange={(e) => set('ctc_annual')(e.target.value)} />
            </Field>
            <Field label="Skills (comma separated)"><input className="field" value={f.skills} onChange={(e) => set('skills')(e.target.value)} placeholder="React, TypeScript, AWS" /></Field>
          </FormSection>
          <FormSection title="KYC & bank" hint="Optional · encrypted at rest">
            <Field label="PAN"><input className="field num uppercase" pattern="^[A-Za-z]{5}[0-9]{4}[A-Za-z]$" maxLength={10} autoComplete="off" value={f.pan} onChange={(e) => set('pan')(e.target.value)} placeholder="ABCDE1234F" /></Field>
            <Field label="Aadhaar"><input className="field num" pattern="^[2-9][0-9]{11}$" maxLength={12} inputMode="numeric" autoComplete="off" value={f.aadhaar} onChange={(e) => set('aadhaar')(e.target.value)} /></Field>
            <Field label="Bank account"><input className="field num" pattern="^[0-9]{9,18}$" inputMode="numeric" autoComplete="off" value={f.bank_account} onChange={(e) => set('bank_account')(e.target.value)} /></Field>
            <Field label="IFSC"><input className="field num uppercase" pattern="^[A-Za-z]{4}0[A-Za-z0-9]{6}$" maxLength={11} autoComplete="off" value={f.bank_ifsc} onChange={(e) => set('bank_ifsc')(e.target.value)} placeholder="HDFC0001234" /></Field>
          </FormSection>
          <ErrorNote error={create.error} />
          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
            <Button type="submit" loading={create.busy} icon={<UserPlus />}>Create employee</Button>
          </div>
        </form>
      )}
    </Modal>
  )
}

/* ---------------- org chart ---------------- */
type OrgNodeT = { id: number; emp_code: string; full_name: string; designation: string; department: string; work_mode: string; role: string; manager_id: number | null; risk_band: string | null; reports: number; children: OrgNodeT[] }
const graft = (t: OrgNodeT, id: number, children: OrgNodeT[]): OrgNodeT => (t.id === id ? { ...t, children } : { ...t, children: t.children.map((c) => graft(c, id, children)) })
const DEPTHS = ['1', '2', '3', '4'].map((d) => ({ id: d, label: d === '1' ? '1 level' : `${d} levels` }))

function OrgChart({ onOpen, bump }: { onOpen: (id: number) => void; bump: number }) {
  const [root, setRoot] = useState<number | undefined>(undefined)
  const [depth, setDepth] = useState('2')
  const oc = useApi<{ root: OrgNodeT }>(`/api/v1/admin/employees/org-chart${qs({ root, depth })}`)
  const [tree, setTree] = useState<OrgNodeT | null>(null)
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set())
  const [loadingId, setLoadingId] = useState<number | null>(null)
  const [err, setErr] = useState<unknown>(null)
  const { reload } = oc
  useEffect(() => {
    if (bump) reload()
  }, [bump, reload])
  useEffect(() => {
    setTree(oc.data?.root ?? null)
    setCollapsed(new Set())
  }, [oc.data])
  const count = useMemo(() => {
    const walk = (t: OrgNodeT | null): number => (t ? 1 + t.children.reduce((a, c) => a + walk(c), 0) : 0)
    return walk(tree)
  }, [tree])
  const toggle = async (node: OrgNodeT) => {
    if (node.children.length) {
      setCollapsed((s) => {
        const x = new Set(s)
        if (x.has(node.id)) x.delete(node.id)
        else x.add(node.id)
        return x
      })
      return
    }
    setLoadingId(node.id)
    setErr(null)
    try {
      const r = await api<{ root: OrgNodeT }>(`/api/v1/admin/employees/org-chart?root=${node.id}&depth=1`)
      setTree((t) => (t ? graft(t, node.id, r.root.children) : t))
    } catch (e) {
      setErr(e)
    } finally {
      setLoadingId(null)
    }
  }
  return (
    <Card title="Reporting tree" icon={<Network />} description="Expand a manager to load their team on demand, re-root with the target button, or open a name for the full profile.">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground" aria-live="polite">
          <span className="num text-foreground">{count}</span> {count === 1 ? 'person' : 'people'} shown{root !== undefined && tree ? ` · rooted at ${tree.full_name}` : ''}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {tree?.manager_id && <Button size="sm" variant="ghost" icon={<ArrowUp />} onClick={() => setRoot(tree.manager_id ?? undefined)}>Up one level</Button>}
          {root !== undefined && <Button size="sm" variant="ghost" onClick={() => setRoot(undefined)}>Top of org</Button>}
          <span className="text-xs text-muted-foreground">Depth</span>
          <Tabs<string> tabs={DEPTHS} value={depth} onChange={setDepth} />
        </div>
      </div>
      <ErrorNote error={oc.error || err} />
      {oc.loading && !tree ? <Skeleton className="h-80" /> : tree && (
        <ul className={cx('space-y-1.5 transition-opacity', oc.loading && 'opacity-60')} role="tree" aria-label="Organisation chart" aria-busy={oc.loading}>
          <OrgNode node={tree} collapsed={collapsed} loadingId={loadingId} onToggle={toggle} onFocus={(id) => setRoot(id)} onOpen={onOpen} isRoot />
        </ul>
      )}
    </Card>
  )
}

function OrgNode({ node, collapsed, loadingId, onToggle, onFocus, onOpen, isRoot }: { node: OrgNodeT; collapsed: Set<number>; loadingId: number | null; onToggle: (n: OrgNodeT) => void; onFocus: (id: number) => void; onOpen: (id: number) => void; isRoot?: boolean }) {
  const open = node.children.length > 0 && !collapsed.has(node.id)
  const hasReports = n(node.reports) > 0
  return (
    <li role="treeitem" aria-expanded={hasReports ? open : undefined} aria-label={`${node.full_name}, ${node.designation}`}>
      <div className={cx('flex items-center gap-2 rounded-[11px] border border-border px-2 py-1.5 transition-colors', isRoot ? 'bg-panel' : 'bg-card hover:bg-hover')}>
        {hasReports ? (
          <IconButton label={open ? `Collapse ${node.full_name}` : `Expand ${node.full_name}`} onClick={() => onToggle(node)}>
            {loadingId === node.id ? <Loader2 className="animate-spin" /> : open ? <ChevronDown /> : <ChevronRight />}
          </IconButton>
        ) : <span className="w-8 shrink-0" aria-hidden />}
        <Avatar name={node.full_name} size={30} />
        <button type="button" className="group min-w-0 flex-1 text-left" onClick={() => onOpen(node.id)}>
          <div className="truncate text-[13px] font-medium text-foreground underline-offset-2 group-hover:underline">
            {node.full_name} <span className="num font-normal text-muted-foreground">· {node.emp_code}</span>
          </div>
          <div className="truncate text-xs text-muted-foreground">{node.designation} · {node.department}</div>
        </button>
        <div className="hidden items-center gap-1 sm:flex">
          <RoleBadge role={node.role} />
          {node.risk_band && <StatusBadge s={node.risk_band} />}
          {hasReports && <Badge tone="neutral"><Users aria-hidden /><span className="num">{node.reports}</span><span className="sr-only"> direct reports</span></Badge>}
        </div>
        {!isRoot && hasReports && (
          <IconButton label={`Re-root chart at ${node.full_name}`} onClick={() => onFocus(node.id)}><Crosshair /></IconButton>
        )}
      </div>
      {open && (
        <ul role="group" className="ml-4 mt-1.5 space-y-1.5 border-l border-border pl-3.5">
          {node.children.map((c) => <OrgNode key={c.id} node={c} collapsed={collapsed} loadingId={loadingId} onToggle={onToggle} onFocus={onFocus} onOpen={onOpen} />)}
        </ul>
      )}
    </li>
  )
}

/* ---------------- departments ---------------- */
function Departments({ list, error, onPick }: { list: any[] | null; error: unknown; onPick: (id: number) => void }) {
  const total = (list ?? []).reduce((a, d) => a + n(d.headcount), 0)
  const data = (list ?? []).map((d) => ({ id: d.id, name: d.name, headcount: n(d.headcount) })).sort((a, b) => b.headcount - a.headcount)
  const pick = (d: any) => {
    const id = d?.payload?.id ?? d?.id
    if (id != null) onPick(id)
  }
  return (
    <div className="space-y-4">
      <ErrorNote error={error} />
      <div className="grid gap-4 xl:grid-cols-5">
        <Card className="xl:col-span-2" title="Headcount by department" icon={<Building2 />} description="Active + notice. Click a bar to open that department in the directory.">
          {!list ? <Skeleton className="h-80" /> : data.length === 0 ? <Empty icon={<Building2 />} title="No departments yet" /> : (
            <div style={{ height: Math.max(280, data.length * 30) }} role="img" aria-label={`Headcount by department: ${data.map((d) => `${d.name} ${d.headcount}`).join(', ')}`}>
              <ResponsiveContainer>
                <BarChart data={data} layout="vertical" margin={{ left: 0, right: 12, top: 4, bottom: 0 }}>
                  <CartesianGrid stroke={gridStroke} horizontal={false} strokeDasharray="3 3" />
                  <XAxis type="number" tick={tick} axisLine={false} tickLine={false} allowDecimals={false} />
                  <YAxis type="category" dataKey="name" width={140} tick={tick} axisLine={false} tickLine={false} />
                  <Tooltip {...chartTip} />
                  <Bar dataKey="headcount" name="Headcount" fill={PALETTE[1]} radius={[0, 4, 4, 0]} maxBarSize={18} onClick={pick} style={{ cursor: 'pointer' }} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>
        <Card className="xl:col-span-3" title="Departments" description={list ? <><span className="num">{(list ?? []).length}</span> departments · <span className="num">{total.toLocaleString('en-IN')}</span> people. Select one to filter the directory.</> : undefined}>
          {!list ? <Skeleton className="h-80" /> : (
            <Table
              rows={list}
              onRowClick={(d) => onPick(d.id)}
              empty="No departments yet"
              columns={[
                { key: 'code', label: 'Code', render: (d) => <span className="num text-xs text-muted-foreground">{d.code}</span> },
                { key: 'name', label: 'Department', render: (d) => (
                  <button type="button" className="whitespace-nowrap text-left font-medium text-foreground underline-offset-2 hover:underline" onClick={(ev) => { ev.stopPropagation(); onPick(d.id) }}>{d.name}</button>
                ) },
                { key: 'head_name', label: 'Head', render: (d) => <span className="whitespace-nowrap">{d.head_name ?? '—'}</span> },
                { key: 'location', label: 'Location', render: (d) => d.location ?? '—' },
                { key: 'cost_center', label: 'Cost centre', render: (d) => <span className="num text-xs">{d.cost_center ?? '—'}</span> },
                { key: 'headcount', label: 'Headcount', className: 'text-right', render: (d) => <span className="num font-medium">{n(d.headcount).toLocaleString('en-IN')}</span> },
                { key: 'share', label: 'Share', render: (d) => {
                  const pct = total ? (100 * n(d.headcount)) / total : 0
                  return <div className="flex items-center gap-2"><Progress value={pct} tone="info" className="w-16" /><span className="num w-10 text-xs text-muted-foreground">{pct.toFixed(1)}%</span></div>
                } },
              ]}
            />
          )}
        </Card>
      </div>
    </div>
  )
}
