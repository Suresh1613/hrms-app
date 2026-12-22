import { AlertTriangle, Briefcase, Building2, CalendarClock, Check, Clock, HeartPulse, Home, Inbox, Receipt, Save, Sparkles, Star, Target, Timer, UserCheck, UserX, Users, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useCopilot } from '../components/Copilot'
import { Avatar, Badge, Button, Card, Empty, ErrorNote, Field, Kpi, Modal, PageHeader, PageSkeleton, Progress, StatusBadge, Table, Tabs, cx, toast } from '../components/ui'
import { api } from '../lib/api'
import { addDays, mondayOf, shortDate } from '../lib/dates'
import { fmtDate, fmtTime, inr, title, todayIST } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { PALETTE, axisStyle, gridStroke, tooltipStyle } from '../lib/theme'
import { useDataChanged } from '../lib/useDataChanged'

type TabId = 'members' | 'approvals' | 'roster' | 'attendance' | 'burnout' | 'okrs'
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']
const [ACCENT, INFO, SUCCESS, WARNING, , DANGER] = PALETTE
const cursor = { fill: 'var(--surface-hover)' }
const sum = (rows: any[], k: string) => rows.reduce((a, r) => a + Number(r[k] ?? 0), 0)
const Count = ({ n }: { n: number }) => <span className="num text-[11px] text-soft">{n}</span>
const Person = ({ r, sub }: { r: any; sub?: string }) => (
  <span className="flex items-center gap-2.5">
    <Avatar name={r.full_name} size={28} />
    <span className="min-w-0">
      <span className="block truncate font-medium text-foreground">{r.full_name}</span>
      {sub && <span className="block truncate text-xs text-muted-foreground">{sub}</span>}
    </span>
  </span>
)

export default function Team() {
  const [tab, setTab] = useState<TabId>('members')
  const members = useApi<any[]>('/api/v1/team/members')
  const approvals = useApi<any>('/api/v1/team/approvals')
  const copilot = useCopilot()
  useDataChanged(() => {
    members.reload()
    approvals.reload()
  })

  if (members.loading && !members.data) return <PageSkeleton />
  const rows = members.data ?? []
  const inn = rows.filter((r) => r.check_in)
  const direct = rows.filter((r) => r.direct).length
  const pending: number = approvals.data?.total ?? 0

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow={fmtDate(todayIST())}
        title="My team"
        description={`${rows.length} people in your reporting line · ${direct} direct reports · approvals, hybrid roster, attendance and reviews`}
        actions={
          <>
            <Button variant="ghost" icon={<Sparkles />} onClick={() => copilot.ask("Summarise my team's attendance and pending approvals today")}>Ask Copilot</Button>
            {tab !== 'approvals' && (
              <Button icon={<Inbox />} onClick={() => setTab('approvals')}>
                Review approvals{pending > 0 && <span className="num rounded-[6px] bg-white/20 px-1.5 text-[11px]">{pending}</span>}
              </Button>
            )}
          </>
        }
      />
      <ErrorNote error={members.error} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Team members" value={rows.length} icon={<Users />} tone="info" sub={`${direct} direct · ${rows.length - direct} indirect`} />
        <Kpi label="Checked in today" value={inn.length} icon={<Building2 />} tone="success"
          sub={`${inn.filter((r) => r.today_mode === 'OFFICE').length} office · ${inn.filter((r) => r.today_mode === 'WFH').length} WFH`} />
        <Kpi label="Not checked in" value={rows.length - inn.length} icon={<UserX />} tone="warning" sub={`${inn.filter((r) => r.is_late).length} late today`} />
        <Kpi label="Pending approvals" value={pending} icon={<Inbox />} tone="primary" sub={pending ? 'Direct reports, awaiting you' : 'Inbox zero'} />
      </div>

      <Tabs
        tabs={[
          { id: 'members', label: <>Members <Count n={rows.length} /></> },
          { id: 'approvals', label: <>Approvals{pending > 0 ? <Badge tone="warning" className="num">{pending}</Badge> : <Count n={0} />}</> },
          { id: 'roster', label: 'Roster' },
          { id: 'attendance', label: 'Attendance' },
          { id: 'burnout', label: 'Burnout alerts' },
          { id: 'okrs', label: 'OKRs & reviews' },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'members' && <Members rows={rows} />}
      {tab === 'approvals' && <Approvals data={approvals.data} loading={approvals.loading} error={approvals.error} reload={approvals.reload} />}
      {tab === 'roster' && <Roster />}
      {tab === 'attendance' && <TeamAttendance />}
      {tab === 'burnout' && <Burnout />}
      {tab === 'okrs' && <TeamOkrs />}
    </div>
  )
}

/* ---------------- members ---------------- */
type MemberView = 'all' | 'direct' | 'out' | 'late'
function Members({ rows }: { rows: any[] }) {
  const [view, setView] = useState<MemberView>('all')
  const filters: Record<MemberView, (r: any) => boolean> = { all: () => true, direct: (r) => r.direct, out: (r) => !r.check_in, late: (r) => r.is_late }
  const shown = rows.filter(filters[view])
  const count = (v: MemberView) => rows.filter(filters[v]).length
  return (
    <Card
      title="Today's status"
      icon={<Users />}
      description={`${fmtDate(todayIST())} · IST · direct reports listed first`}
      action={
        <Tabs
          tabs={[
            { id: 'all', label: <>All <Count n={count('all')} /></> },
            { id: 'direct', label: <>Direct <Count n={count('direct')} /></> },
            { id: 'out', label: <>Not in <Count n={count('out')} /></> },
            { id: 'late', label: <>Late <Count n={count('late')} /></> },
          ]}
          value={view}
          onChange={setView}
        />
      }
    >
      <Table
        rows={shown}
        empty={rows.length ? 'Nobody matches this view' : 'No team members'}
        columns={[
          { key: 'name', label: 'Member', render: (r) => <Person r={r} sub={`${r.emp_code} · ${r.designation}`} /> },
          { key: 'department', label: 'Department', render: (r) => <span className="text-muted-foreground">{r.department ?? '—'}</span> },
          { key: 'work_mode', label: 'Work mode', render: (r) => <StatusBadge s={r.work_mode} /> },
          { key: 'direct', label: 'Reports', render: (r) => (r.direct ? <Badge tone="primary">Direct</Badge> : <Badge tone="neutral">Indirect</Badge>) },
          {
            key: 'today',
            label: 'Today',
            render: (r) =>
              r.check_in ? (
                <span className="flex flex-wrap items-center gap-1.5">
                  <StatusBadge s={r.today_mode} />
                  <span className="num text-xs">{fmtTime(r.check_in)}{r.check_out && ` – ${fmtTime(r.check_out)}`}</span>
                  {r.is_late && <Badge tone="warning"><Timer />Late</Badge>}
                </span>
              ) : r.today_status ? <StatusBadge s={r.today_status} /> : <span className="text-xs text-soft">Not checked in</span>,
          },
        ]}
      />
    </Card>
  )
}

/* ---------------- approvals ---------------- */
function Decide({ path, onDone, label, who }: { path: string; onDone: () => void; label: string; who: string }) {
  const [comment, setComment] = useState('')
  const act = useAction(async (approve: boolean) => {
    const res = await api(path, { body: { approve, comment: comment.trim() || null } })
    const s = res?.status ? String(res.status) : ''
    const extra = s && !['APPROVED', 'REJECTED'].includes(s) ? ` · now ${title(s)}` : res?.days_credited ? ` · ${Number(res.days_credited)} day comp-off credited` : ''
    toast(`${label} ${approve ? 'approved' : 'rejected'}${extra}`, approve ? 'success' : 'warning')
    onDone()
  })
  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5 py-1.5">
      <input aria-label={`Comment for ${who} (optional)`} className="field !h-7 !w-40 !py-1 text-xs" maxLength={500} placeholder="Comment (optional)" value={comment} onChange={(e) => setComment(e.target.value)} />
      <Button size="sm" variant="success" disabled={act.busy} aria-label={`Approve ${label.toLowerCase()} for ${who}`} onClick={() => act.run(true)} icon={<Check />}>Approve</Button>
      <Button size="sm" variant="outline" disabled={act.busy} aria-label={`Reject ${label.toLowerCase()} for ${who}`} onClick={() => act.run(false)} icon={<X />}>Reject</Button>
      {act.error ? <span role="alert" className="w-full text-right text-xs text-danger">{act.error instanceof Error ? act.error.message : String(act.error)}</span> : null}
    </div>
  )
}

type ApprovalView = 'all' | 'leaves' | 'expenses' | 'regularizations' | 'comp_offs'
function Approvals({ data, loading, error, reload }: { data: any; loading: boolean; error: unknown; reload: () => void }) {
  const [view, setView] = useState<ApprovalView>('all')
  if (loading && !data) return <PageSkeleton />
  if (!data) return <ErrorNote error={error} />
  const list = (k: Exclude<ApprovalView, 'all'>): any[] => data[k] ?? []
  const show = (k: Exclude<ApprovalView, 'all'>) => (view === 'all' || view === k) && list(k).length > 0
  const decide = (kind: string, label: string) => ({
    key: 'act', label: <span className="sr-only">Decision</span>, className: 'text-right',
    render: (r: any) => <Decide path={`/api/v1/team/${kind}/${r.id}/decision`} onDone={reload} label={label} who={r.full_name} />,
  })
  const who = { key: 'who', label: 'Employee', render: (r: any) => <Person r={r} sub={r.emp_code} /> }
  const reason = (k: string) => ({ key: 'reason', label: 'Reason', render: (r: any) => <span className="line-clamp-2 max-w-xs text-xs text-muted-foreground">{r[k]}</span> })
  const nothing = view === 'all' ? data.total === 0 : list(view).length === 0

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          tabs={[
            { id: 'all', label: <>All <Count n={data.total ?? 0} /></> },
            { id: 'leaves', label: <>Leave <Count n={list('leaves').length} /></> },
            { id: 'expenses', label: <>Expenses <Count n={list('expenses').length} /></> },
            { id: 'regularizations', label: <>Regularizations <Count n={list('regularizations').length} /></> },
            { id: 'comp_offs', label: <>Comp-off <Count n={list('comp_offs').length} /></> },
          ]}
          value={view}
          onChange={setView}
        />
        <span className="text-xs text-muted-foreground">Direct reports only · indirect requests go to their own lead</span>
      </div>
      <ErrorNote error={error} />
      {nothing && <Card><Empty title="Inbox zero" hint="No pending approvals from your direct reports in this view." icon={<Inbox />} /></Card>}

      {show('leaves') && (
        <Card title="Leave requests" icon={<CalendarClock />} description="More than 3 days, or parental leave (PL), also goes to HR after you approve" action={<Badge tone="warning" className="num">{list('leaves').length} pending</Badge>}>
          <Table
            rows={list('leaves')}
            columns={[
              who,
              { key: 'type', label: 'Type', render: (r) => <Badge tone="neutral">{r.leave_type}</Badge> },
              { key: 'dates', label: 'Dates', render: (r) => <span className="num whitespace-nowrap text-xs">{fmtDate(r.start_date)}{r.end_date !== r.start_date && ` → ${fmtDate(r.end_date)}`}</span> },
              { key: 'days', label: 'Days', render: (r) => <span className="flex items-center gap-1.5"><span className="num">{Number(r.days)}</span>{Number(r.days) > 3 || r.leave_type === 'PL' ? <Badge tone="info">+ HR</Badge> : null}</span> },
              reason('reason'),
              decide('leaves', 'Leave'),
            ]}
          />
        </Card>
      )}

      {show('expenses') && (
        <Card title="Expense claims" icon={<Receipt />} description="Policy flags are raised automatically against the expense policy limits" action={<Badge tone="warning" className="num">{inr(sum(list('expenses'), 'amount'))}</Badge>}>
          <Table
            rows={list('expenses')}
            columns={[
              who,
              { key: 'merchant', label: 'Merchant', render: (r) => <span><span className="font-medium">{r.merchant}</span><span className="block text-xs text-muted-foreground">{title(r.category)} · <span className="num">{fmtDate(r.invoice_date)}</span></span></span> },
              { key: 'amount', label: 'Amount', className: 'text-right', render: (r) => <span className="num font-medium">{inr(r.amount)}</span> },
              { key: 'flags', label: 'Policy', render: (r) => (r.policy_flags?.length ? <div className="flex flex-wrap gap-1">{r.policy_flags.map((f: string) => <Badge key={f} tone="warning"><AlertTriangle />{title(f)}</Badge>)}</div> : <Badge tone="success"><Check />Within policy</Badge>) },
              decide('expenses', 'Expense'),
            ]}
          />
        </Card>
      )}

      {show('regularizations') && (
        <Card title="Attendance regularizations" icon={<Clock />} description="Recorded punches vs the times the employee asked for" action={<Badge tone="warning" className="num">{list('regularizations').length} pending</Badge>}>
          <Table
            rows={list('regularizations')}
            columns={[
              who,
              { key: 'date', label: 'Date', render: (r) => <span className="num text-xs">{fmtDate(r.work_date)}</span> },
              { key: 'was', label: 'Recorded', render: (r) => <span className="num text-xs text-muted-foreground">{fmtTime(r.check_in)} – {fmtTime(r.check_out)}</span> },
              { key: 'req', label: 'Requested', render: (r) => <span className="num text-xs font-medium text-foreground">{fmtTime(r.requested_check_in)} – {fmtTime(r.requested_check_out)}</span> },
              reason('regularization_reason'),
              decide('regularizations', 'Regularization'),
            ]}
          />
        </Card>
      )}

      {show('comp_offs') && (
        <Card title="Comp-off requests" icon={<Briefcase />} description="Work on a weekend or holiday · approving credits the days to the employee's CO balance" action={<Badge tone="warning" className="num">{list('comp_offs').length} pending</Badge>}>
          <Table
            rows={list('comp_offs')}
            columns={[
              who,
              { key: 'date', label: 'Worked on', render: (r) => <span className="num text-xs">{fmtDate(r.work_date)}</span> },
              { key: 'claimed', label: 'Claimed', render: (r) => <span className="num text-xs"><span className="text-foreground">{fmtTime(r.check_in)} – {fmtTime(r.check_out)}</span><span className="block text-muted-foreground">{(Number(r.worked_minutes) / 60).toFixed(1)} h</span></span> },
              {
                key: 'evidence',
                label: 'Attendance log',
                render: (r) => (r.attendance_check_in ? <span className="num text-xs text-muted-foreground">{fmtTime(r.attendance_check_in)} – {fmtTime(r.attendance_check_out)}</span> : <Badge tone="warning"><AlertTriangle />No punch</Badge>),
              },
              { key: 'days', label: 'Days', render: (r) => <span className="num">{Number(r.days)}</span> },
              reason('reason'),
              decide('comp-off', 'Comp-off'),
            ]}
          />
        </Card>
      )}
    </div>
  )
}

/* ---------------- roster ---------------- */
function Roster() {
  const [which, setWhich] = useState<'this' | 'next'>('this')
  const ws = which === 'this' ? mondayOf(todayIST()) : addDays(mondayOf(todayIST()), 7)
  const r = useApi<any>(`/api/v1/team/roster?week=${ws}`)
  const [edit, setEdit] = useState<Record<number, string[]>>({})
  const [warnings, setWarnings] = useState<string[]>([])
  useEffect(() => {
    if (r.data) setEdit(Object.fromEntries(r.data.members.map((m: any) => [m.id, [...m.days]])))
  }, [r.data])
  useEffect(() => setWarnings([]), [ws])

  const members: any[] = r.data?.members ?? []
  const dirty = members.filter((m) => edit[m.id]?.some((d, i) => d !== m.days[i]))
  const perDay = DAYS.map((d, i) => ({ day: d, Office: members.filter((m) => (edit[m.id] ?? m.days)[i] === 'OFFICE').length }))
  const lowDays = perDay.filter((p) => members.length && p.Office / members.length < 0.3)

  const save = useAction(async () => {
    const warn: string[] = []
    for (const m of dirty) {
      const res = await api(`/api/v1/team/roster/${m.id}`, { method: 'PUT', body: { week_start: ws, days: edit[m.id].map((mode, i) => ({ day_of_week: i, mode })) } })
      if (res.warning) warn.push(`${m.full_name}: ${res.warning}`)
    }
    await r.reload()
    setWarnings(warn)
    toast(`Roster saved for ${dirty.length} member(s)`, warn.length ? 'warning' : 'success')
  })
  const toggle = (m: any, i: number) => setEdit((e) => ({ ...e, [m.id]: (e[m.id] ?? [...m.days]).map((x, j) => (j === i ? (x === 'OFFICE' ? 'WFH' : 'OFFICE') : x)) }))

  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <Card
        className="xl:col-span-2"
        title="Hybrid roster"
        icon={<CalendarClock />}
        description={`Week of ${fmtDate(ws)} · select a day to switch between Office and WFH`}
        action={<Tabs tabs={[{ id: 'this', label: 'This week' }, { id: 'next', label: 'Next week' }]} value={which} onChange={setWhich} />}
      >
        <div className="space-y-3">
          <ErrorNote error={r.error || save.error} />
          {!r.data ? <div className="skeleton h-64" /> : members.length === 0 ? <Empty title="No direct reports" hint="The roster lists people who report to you directly." icon={<Users />} /> : (
            <>
              <Table
                rows={members}
                columns={[
                  { key: 'name', label: 'Member', render: (m) => <Person r={m} sub={title(m.work_mode)} /> },
                  ...DAYS.map((d, i) => ({
                    key: d,
                    className: 'text-center',
                    label: <>{d}<span className="num ml-1 font-normal normal-case tracking-normal">{shortDate(addDays(ws, i))}</span></>,
                    render: (m: any) => {
                      const v = (edit[m.id] ?? m.days)[i]
                      const office = v === 'OFFICE'
                      const changed = v !== m.days[i]
                      return (
                        <button
                          type="button"
                          aria-label={`${m.full_name}, ${d}: ${office ? 'Office' : 'WFH'}${changed ? ' (unsaved)' : ''}. Switch to ${office ? 'WFH' : 'Office'}`}
                          onClick={() => toggle(m, i)}
                          className={cx(
                            'relative inline-flex h-7 w-[68px] items-center justify-center gap-1 rounded-[8px] text-xs font-medium transition-colors [&>svg]:size-3.5',
                            office ? 'bg-primary-soft text-primary-ink hover:bg-primary-soft/70' : 'bg-info/10 text-info hover:bg-info/15',
                            changed && 'ring-1 ring-warning',
                          )}
                        >
                          {office ? <Building2 /> : <Home />}
                          {office ? 'Office' : 'WFH'}
                          {changed && <span className="absolute -right-1 -top-1 size-2 rounded-full bg-warning ring-2 ring-card" aria-hidden />}
                        </button>
                      )
                    },
                  })),
                ]}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button loading={save.busy} disabled={!dirty.length} onClick={() => save.run()} icon={<Save />}>Save{dirty.length ? <span className="num">({dirty.length})</span> : null}</Button>
                {dirty.length > 0 && <Button variant="subtle" onClick={() => setEdit(Object.fromEntries(members.map((m) => [m.id, [...m.days]])))}>Discard</Button>}
                <span className="text-xs text-muted-foreground">Desks are auto-assigned for office days · hybrid policy expects at least 3 office days · a dot marks unsaved changes</span>
              </div>
              {warnings.length > 0 && (
                <div role="status" className="flex items-start gap-2 rounded-[10px] border border-warning/25 bg-warning/10 px-3 py-2.5 text-xs text-warning">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  <ul className="space-y-1">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
                </div>
              )}
            </>
          )}
        </div>
      </Card>
      <Card title="Office headcount per day" icon={<Building2 />} description="Includes unsaved edits · amber bars are under 30% of the team">
        <div className="h-60">
          <ResponsiveContainer>
            <BarChart data={perDay} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
              <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
              <XAxis dataKey="day" tick={axisStyle} axisLine={false} tickLine={false} />
              <YAxis allowDecimals={false} tick={axisStyle} axisLine={false} tickLine={false} domain={[0, Math.max(1, members.length)]} />
              <Tooltip contentStyle={tooltipStyle} cursor={cursor} />
              <Bar dataKey="Office" radius={[4, 4, 0, 0]} maxBarSize={36}>
                {perDay.map((p) => <Cell key={p.day} fill={members.length && p.Office / members.length < 0.3 ? WARNING : ACCENT} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {lowDays.length ? <>Low collaboration risk on <span className="font-medium text-warning">{lowDays.map((p) => p.day).join(', ')}</span></> : 'Every day has at least 30% of the team in office.'}
        </p>
      </Card>
    </div>
  )
}

/* ---------------- attendance ---------------- */
const RANGES = ['7', '30', '60', '90'] as const
function TeamAttendance() {
  const [days, setDays] = useState<(typeof RANGES)[number]>('30')
  const a = useApi<any>(`/api/v1/team/attendance?days=${days}`)
  const daily = useMemo(() => (a.data?.daily ?? []).map((d: any) => ({ day: shortDate(d.work_date), Office: Number(d.office), WFH: Number(d.wfh), Late: Number(d.late), 'On leave': Number(d.on_leave) })), [a.data])
  const people: any[] = a.data?.people ?? []
  const series = (k: string) => daily.map((d: any) => d[k] as number)
  const avg = (k: string) => (daily.length ? sum(daily, k) / daily.length : 0)
  const heavyOt = people.filter((p) => Number(p.overtime_hours) > 20).length

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs tabs={RANGES.map((d) => ({ id: d, label: `${d} days` }))} value={days} onChange={setDays} />
        <span className="text-xs text-muted-foreground">Your whole reporting line · IST working days</span>
      </div>
      <ErrorNote error={a.error} />
      {!a.data ? <PageSkeleton /> : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi label="In office / day" value={avg('Office')} format={(n) => n.toFixed(1)} icon={<Building2 />} tone="primary" sub={`Average over ${daily.length} days`} spark={series('Office')} />
            <Kpi label="WFH / day" value={avg('WFH')} format={(n) => n.toFixed(1)} icon={<Home />} tone="info" sub="Average check-ins from home" spark={series('WFH')} />
            <Kpi label="Late marks" value={sum(daily, 'Late')} icon={<Timer />} tone="warning" sub="After the 10:15 IST grace" spark={series('Late')} />
            <Kpi label="Team overtime" value={sum(people, 'overtime_hours')} format={(n) => `${n.toFixed(1)} h`} icon={<Clock />} tone="danger" sub={`${heavyOt} above 20 h`} />
          </div>
          <Card title="Daily presence" icon={<Users />} description="Office and WFH check-ins, approved leave and late marks per working day">
            {daily.length === 0 ? <Empty title="No attendance in range" icon={<CalendarClock />} /> : (
              <div className="h-72">
                <ResponsiveContainer>
                  <ComposedChart data={daily} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                    <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                    <XAxis dataKey="day" tick={axisStyle} axisLine={false} tickLine={false} minTickGap={14} />
                    <YAxis allowDecimals={false} tick={axisStyle} axisLine={false} tickLine={false} />
                    <Tooltip contentStyle={tooltipStyle} cursor={cursor} />
                    <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, color: 'var(--text-soft)' }} />
                    <Bar dataKey="Office" stackId="p" fill={ACCENT} maxBarSize={28} />
                    <Bar dataKey="WFH" stackId="p" fill={INFO} maxBarSize={28} />
                    <Bar dataKey="On leave" stackId="p" fill={SUCCESS} radius={[4, 4, 0, 0]} maxBarSize={28} />
                    <Line dataKey="Late" stroke={WARNING} strokeWidth={2} dot={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            )}
          </Card>
          <Card title="Per person" icon={<UserCheck />} description="Sorted by overtime · more than 20 h overtime or 5 late days is flagged">
            <Table
              rows={people}
              empty="No team members"
              columns={[
                { key: 'full_name', label: 'Member', render: (r) => <Person r={r} /> },
                { key: 'late_days', label: 'Late days', render: (r) => <Badge tone={Number(r.late_days) >= 5 ? 'warning' : 'neutral'} className="num"><Timer />{r.late_days}</Badge> },
                {
                  key: 'overtime_hours',
                  label: 'Overtime',
                  render: (r) => (
                    <span className="flex items-center gap-1.5">
                      <span className={cx('num', Number(r.overtime_hours) > 20 && 'font-medium text-danger')}>{r.overtime_hours != null ? `${Number(r.overtime_hours)} h` : '—'}</span>
                      {Number(r.overtime_hours) > 20 && <Badge tone="danger">High</Badge>}
                    </span>
                  ),
                },
                { key: 'avg_hours', label: 'Avg hours / day', render: (r) => <span className="num">{r.avg_hours != null ? `${Number(r.avg_hours)} h` : '—'}</span> },
              ]}
            />
          </Card>
        </>
      )}
    </div>
  )
}

/* ---------------- burnout ---------------- */
function Burnout() {
  const b = useApi<any[]>('/api/v1/team/burnout')
  if (b.loading && !b.data) return <PageSkeleton />
  const rows = b.data ?? []
  const high = rows.filter((r) => r.score >= 65).length
  return (
    <div className="space-y-4">
      <ErrorNote error={b.error} />
      <Card
        title="Burnout alerts"
        icon={<HeartPulse />}
        description="Elevated (40+) or High (65+) scores from overtime, late exits, time since leave and ticket load · use it to start a supportive conversation, not for appraisal"
        action={rows.length > 0 && <span className="flex gap-1.5"><Badge tone="danger" className="num">{high} high</Badge><Badge tone="warning" className="num">{rows.length - high} elevated</Badge></span>}
      >
        {rows.length === 0 ? <Empty title="No burnout alerts" hint="Everyone on your team is in the healthy band." icon={<HeartPulse />} /> : (
          <Table
            rows={rows.map((r) => ({ ...r, id: r.employee_id }))}
            columns={[
              { key: 'who', label: 'Member', render: (r) => <Person r={r} /> },
              {
                key: 'score',
                label: 'Score',
                render: (r) => (
                  <div className="flex w-44 items-center gap-2">
                    <StatusBadge s={r.band} />
                    <Progress className="flex-1" value={r.score} tone={r.score >= 65 ? 'danger' : 'warning'} />
                    <span className="num w-6 text-right text-xs">{r.score}</span>
                  </div>
                ),
              },
              { key: 'ot', label: 'OT · 30d', render: (r) => <span className="num">{r.overtime_hours_30d} h</span> },
              { key: 'exits', label: 'Exits after 8:30 PM', render: (r) => <span className="num">{r.late_exits_30d}</span> },
              { key: 'leave', label: 'Since leave', render: (r) => <span className="num">{r.days_since_leave} d</span> },
              { key: 'avg', label: 'Avg / day', render: (r) => <span className="num">{r.avg_hours} h</span> },
              {
                key: 'factors',
                label: 'Drivers',
                render: (r) => (
                  <ul className="max-w-sm space-y-0.5 py-2 text-xs text-muted-foreground">
                    {(r.factors ?? []).map((f: string) => <li key={f} className="flex gap-1.5"><AlertTriangle className="mt-0.5 size-3 shrink-0 text-warning" aria-hidden />{f}</li>)}
                  </ul>
                ),
              },
            ]}
          />
        )}
      </Card>
    </div>
  )
}

/* ---------------- OKRs & manager reviews ---------------- */
const okrColor = (p: number) => (p >= 55 ? SUCCESS : p >= 30 ? WARNING : DANGER)
function TeamOkrs() {
  const o = useApi<any[]>('/api/v1/team/okrs')
  const [review, setReview] = useState<any>(null)
  if (o.loading && !o.data) return <PageSkeleton />
  const rows = o.data ?? []
  const chart = rows.map((r) => ({ name: r.full_name.split(' ')[0], progress: Number(r.weighted_progress ?? 0) }))
  return (
    <div className="space-y-4">
      <ErrorNote error={o.error} />
      <Card title="Weighted OKR progress" icon={<Target />} description="Active cycle · direct reports · green from 55%, amber from 30%, red below">
        {chart.length === 0 ? <Empty title="No direct reports" icon={<Users />} /> : (
          <div className="h-60">
            <ResponsiveContainer>
              <BarChart data={chart} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                <XAxis dataKey="name" tick={axisStyle} axisLine={false} tickLine={false} interval={0} />
                <YAxis domain={[0, 100]} tick={axisStyle} axisLine={false} tickLine={false} unit="%" />
                <Tooltip contentStyle={tooltipStyle} cursor={cursor} formatter={(v: any) => `${v}%`} />
                <Bar dataKey="progress" name="Progress" radius={[4, 4, 0, 0]} maxBarSize={36}>
                  {chart.map((c, i) => <Cell key={i} fill={okrColor(c.progress)} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>
      <Card title="Direct reports" icon={<UserCheck />} description="Submit or update your manager review for the active cycle">
        <Table
          rows={rows}
          empty="No direct reports"
          columns={[
            { key: 'full_name', label: 'Member', render: (r) => <Person r={r} sub={r.designation} /> },
            { key: 'progress', label: 'Progress', render: (r) => <div className="flex w-40 items-center gap-2"><Progress className="flex-1" value={Number(r.weighted_progress ?? 0)} tone="primary" /><span className="num w-10 text-right text-xs">{r.weighted_progress != null ? `${Number(r.weighted_progress)}%` : '—'}</span></div> },
            { key: 'okr_count', label: 'OKRs', render: (r) => <span className="num">{r.okr_count}</span> },
            { key: 'at_risk', label: 'At risk', render: (r) => (Number(r.at_risk) ? <Badge tone="danger" className="num"><AlertTriangle />{r.at_risk}</Badge> : <span className="num text-soft">0</span>) },
            { key: 'last_rating', label: 'Last rating', render: (r) => (r.last_rating != null ? <span className="num flex items-center gap-1"><Star className="size-3.5 fill-current text-warning" aria-hidden />{Number(r.last_rating).toFixed(1)}</span> : <span className="text-soft">—</span>) },
            { key: 'act', label: <span className="sr-only">Actions</span>, className: 'text-right', render: (r) => <Button size="sm" variant="ghost" aria-label={`Review ${r.full_name}`} onClick={() => setReview(r)} icon={<UserCheck />}>Review</Button> },
          ]}
        />
      </Card>
      <ReviewModal person={review} onClose={() => setReview(null)} onDone={o.reload} />
    </div>
  )
}

function ReviewModal({ person, onClose, onDone }: { person: any; onClose: () => void; onDone: () => void }) {
  const [rating, setRating] = useState(3.5)
  const [strengths, setStrengths] = useState('')
  const [improvements, setImprovements] = useState('')
  const [inc, setInc] = useState('')
  useEffect(() => {
    if (person) {
      setRating(person.last_rating != null ? Number(person.last_rating) : 3.5)
      setStrengths('')
      setImprovements('')
      setInc('')
    }
  }, [person])
  const auto = Math.round(Math.max(0, (rating - 2.5) * 4) * 10) / 10
  const submit = useAction(async () => {
    const res = await api('/api/v1/team/reviews', {
      body: { employee_id: person.id, rating, strengths: strengths.trim(), improvements: improvements.trim(), increment_recommendation: inc === '' ? null : Number(inc) },
    })
    toast(`Review saved for ${person.full_name} · ${Number(res.increment_recommendation)}% increment recommended`)
    onDone()
    onClose()
  })
  const valid = strengths.trim() && improvements.trim() && (inc === '' || (Number(inc) >= 0 && Number(inc) <= 40))
  return (
    <Modal open={!!person} onClose={onClose} title={person ? `Manager review · ${person.full_name}` : 'Manager review'}>
      {person && (
        <form
          className="space-y-3.5"
          onSubmit={(e) => {
            e.preventDefault()
            if (valid) submit.run()
          }}
        >
          <div className="panel-inset flex flex-wrap gap-x-4 gap-y-1 px-3 py-2 text-xs text-muted-foreground">
            <span>Active cycle</span>
            <span>OKR progress <span className="num text-foreground">{person.weighted_progress != null ? `${Number(person.weighted_progress)}%` : '—'}</span></span>
            <span><span className="num text-foreground">{person.at_risk}</span> at risk</span>
            <span>Re-submitting updates your review</span>
          </div>
          <Field label={`Rating · ${rating.toFixed(1)} / 5`}>
            <input type="range" min={1} max={5} step={0.5} value={rating} onChange={(e) => setRating(Number(e.target.value))} className="w-full accent-primary" aria-valuetext={`${rating} out of 5`} />
          </Field>
          <Field label="Strengths">
            <textarea className="field min-h-20" required maxLength={2000} value={strengths} onChange={(e) => setStrengths(e.target.value)} />
          </Field>
          <Field label="Improvements">
            <textarea className="field min-h-20" required maxLength={2000} value={improvements} onChange={(e) => setImprovements(e.target.value)} />
          </Field>
          <Field label="Increment recommendation (%)" hint={`Leave blank to use the rating-based default (${auto}%). Max 40%.`}>
            <input type="number" className="field num" min={0} max={40} step={0.5} value={inc} onChange={(e) => setInc(e.target.value)} placeholder={String(auto)} />
          </Field>
          <ErrorNote error={submit.error} />
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={submit.busy} disabled={!valid}>Submit review</Button>
          </div>
        </form>
      )}
    </Modal>
  )
}
