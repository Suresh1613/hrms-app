import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Building2, CalendarOff, Clock, Fingerprint, Home, Inbox, LifeBuoy, RefreshCw, ShieldCheck, Sparkles, TrendingDown, UserCheck, UserPlus, Users, Wallet } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useCopilot } from '../components/Copilot'
import { money, n, shortDay, shortMonth, useNow } from '../components/kit'
import { Avatar, Badge, Button, Card, cx, Empty, ErrorNote, Kpi, PageHeader, PageSkeleton, Progress, StatusBadge, Tabs, toast } from '../components/ui'
import { fmtDate, fmtMonth, fmtTime, timeLeft, title, todayIST } from '../lib/format'
import { useApi } from '../lib/hooks'
import { axisStyle, gridStroke, PALETTE, RISK_COLORS, tooltipStyle } from '../lib/theme'
import { useWs } from '../lib/ws'

type Feed = { key: string; emp_code: string; full_name: string; department: string; check_in?: string | null; time?: string; work_mode: string; is_late: boolean; face_verified?: boolean; live?: boolean }
type Alert = { key: string; id?: number; ticket_no: string; subject: string; priority: string; team?: string | null; sla_due_at: string; requester?: string | null; category?: string | null; live?: boolean }
type TrendView = 'mix' | 'exceptions'
type DeptView = 'today' | 'roster'

/* ---------- local helpers ---------- */
/** Mirrors org-pulse: `sla_due_at < now() + interval '2 hours'`. */
const SLA_WINDOW_MS = 2 * 3_600_000
const RISK_BANDS = ['Low', 'Medium', 'High', 'Critical'] as const
/** Socket payloads are json.dumps(default=str): "2026-12-16 15:04:05.123456+05:30" -> strict ISO, ms precision. */
const iso = (v?: string | null) => (v ? v.trim().replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1') : '')
const istDay = (v?: string | null) => (v ? new Date(iso(v)).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : todayIST())
/** One check-in per employee per IST day, so REST rows and socket rows share a key (dedupe, stable animation). */
const feedKey = (code: string, checkIn?: string | null) => `ci-${code}-${istDay(checkIn)}`
const dueMs = (a: Alert) => new Date(iso(a.sla_due_at)).getTime()
const fmtN = (v: unknown) => n(v).toLocaleString('en-IN')
const pct = (part: number, whole: number) => (whole ? Math.round((100 * part) / whole) : 0)

/* ---------- chart styling (Halcyon tokens) ---------- */
const MODE = { OFFICE: PALETTE[0], WFH: PALETTE[1], HYBRID: PALETTE[4] }
const SENTIMENT = { positive: 'var(--success)', neutral: 'var(--text-faint)', negative: 'var(--danger)' }
const TRACK = 'var(--surface-active)'
// theme.axisStyle carries `stroke`; on tick text that outlines the glyphs, so ticks get it as `fill`.
const AXIS = { tick: { fill: axisStyle.stroke, fontSize: axisStyle.fontSize }, axisLine: false, tickLine: false } as const
const TT = {
  contentStyle: tooltipStyle,
  cursor: { fill: 'var(--surface-hover)' },
  itemStyle: { color: 'var(--foreground)', padding: 0 },
  labelStyle: { color: 'var(--muted-foreground)', marginBottom: 2 },
}
const countFmt = (v: any) => fmtN(v)

export default function Overview() {
  const ov = useApi<any>('/api/v1/admin/overview')
  const pulse = useApi<any>('/api/v1/admin/overview/org-pulse')
  const ws = useWs()
  const copilot = useCopilot()
  const [feed, setFeed] = useState<Feed[]>([])
  const [alerts, setAlerts] = useState<Alert[]>([])
  const [trendView, setTrendView] = useState<TrendView>('mix')
  const [deptView, setDeptView] = useState<DeptView>('today')

  // Seed the live lists from REST. Keyed on the arrays themselves: socket patches below replace
  // department_split / open_tickets_by_category on pulse.data but keep these references, so our own
  // optimistic updates no longer wipe the rows that just streamed in.
  const restFeed: any[] | undefined = pulse.data?.checkin_feed
  const restAlerts: any[] | undefined = pulse.data?.sla_alerts
  useEffect(() => {
    if (restFeed) setFeed(restFeed.map((f) => ({ ...f, key: feedKey(f.emp_code, f.check_in) })))
  }, [restFeed])
  useEffect(() => {
    if (restAlerts) setAlerts(restAlerts.map((a) => ({ ...a, key: `t${a.id}` })))
  }, [restAlerts])

  const { reload: reloadOv, setData: setOv } = ov
  const { reload: reloadPulse, setData: setPulse } = pulse

  // Copilot-executed actions (approve leave, resolve ticket, ...) change these numbers.
  useEffect(() => {
    const h = () => {
      reloadOv()
      reloadPulse()
    }
    window.addEventListener('cgs:data-changed', h)
    return () => window.removeEventListener('cgs:data-changed', h)
  }, [reloadOv, reloadPulse])

  useEffect(
    () =>
      ws.subscribe((m) => {
        if (m.type === 'checkin' && m.data) {
          const d = m.data
          const wfh = d.work_mode === 'WFH' ? 1 : 0
          const office = d.work_mode === 'OFFICE' ? 1 : 0
          const checkIn = d.check_in ? iso(d.check_in) : null
          const row: Feed = { key: feedKey(d.emp_code, checkIn), emp_code: d.emp_code, full_name: d.full_name, department: d.department, check_in: checkIn, time: d.time, work_mode: d.work_mode, is_late: !!d.is_late, face_verified: !!d.face_id, live: true }
          setFeed((f) => [row, ...f.filter((x) => x.key !== row.key)].slice(0, 40))
          setOv((o: any) => o && { ...o, kpis: { ...o.kpis, checked_in_today: n(o.kpis.checked_in_today) + 1, wfh_today: n(o.kpis.wfh_today) + wfh, office_today: n(o.kpis.office_today) + office, late_today: n(o.kpis.late_today) + (d.is_late ? 1 : 0) } })
          setPulse((p: any) => p && { ...p, department_split: p.department_split.map((s: any) => (s.department === d.department ? { ...s, wfh: n(s.wfh) + wfh, office: n(s.office) + office } : s)) })
        }
        if (m.type === 'ticket' && m.data) {
          const d = m.data
          // Only tickets already inside the 2-hour SLA window belong in the alert list (same rule as the REST query).
          const dueAt = iso(d.sla_due_at)
          const due = new Date(dueAt).getTime()
          if (Number.isFinite(due) && due - Date.now() < SLA_WINDOW_MS) {
            const alert: Alert = { key: `t${d.id}`, id: d.id, ticket_no: d.ticket_no, subject: d.subject, priority: d.priority, team: d.team, category: d.category, sla_due_at: dueAt, live: true }
            setAlerts((a) => [alert, ...a.filter((x) => x.key !== alert.key)].sort((x, y) => dueMs(x) - dueMs(y)).slice(0, 25))
          }
          setOv((o: any) => o && { ...o, kpis: { ...o.kpis, open_tickets: n(o.kpis.open_tickets) + 1 } })
          setPulse((p: any) => {
            if (!p) return p
            const has = p.open_tickets_by_category.some((c: any) => c.category === d.category)
            const cats = has ? p.open_tickets_by_category.map((c: any) => (c.category === d.category ? { ...c, n: n(c.n) + 1 } : c)) : [...p.open_tickets_by_category, { category: d.category, n: 1 }]
            return { ...p, open_tickets_by_category: cats }
          })
          if (d.priority === 'P1' || d.priority === 'P2') toast(`${d.priority} ticket ${d.ticket_no}: ${d.subject}`, 'danger')
        }
      }),
    [ws, setOv, setPulse],
  )

  const trend = useMemo(() => (ov.data?.attendance_trend ?? []).map((t: any) => ({ day: shortDay(t.work_date), present: n(t.present), wfh: n(t.wfh), office: n(t.office), late: n(t.late), on_leave: n(t.on_leave) })), [ov.data])
  const depts = useMemo(() => (ov.data?.departments ?? []).map((d: any) => ({ name: d.department, wfh: n(d.wfh), hybrid: n(d.hybrid), office: n(d.office), headcount: n(d.headcount) })), [ov.data])
  const risk = useMemo(() => RISK_BANDS.map((b) => ({ name: b, value: n((ov.data?.risk_distribution ?? []).find((r: any) => r.risk_band === b)?.n) })), [ov.data])
  const payroll = useMemo(() => (ov.data?.payroll_trend ?? []).map((p: any) => ({ month: shortMonth(p.period_month), gross: n(p.total_gross), net: n(p.total_net), status: p.status })), [ov.data])
  const split = useMemo(() => (pulse.data?.department_split ?? []).map((s: any) => ({ name: s.department, office: n(s.office), wfh: n(s.wfh), away: Math.max(0, n(s.headcount) - n(s.office) - n(s.wfh)) })), [pulse.data])
  const sentiment = useMemo(() => (pulse.data?.sentiment ?? []).map((s: any) => ({ week: shortDay(s.week), positive: n(s.positive), neutral: n(s.neutral), negative: n(s.negative) })), [pulse.data])
  const cats = useMemo(() => [...(pulse.data?.open_tickets_by_category ?? [])].map((c: any) => ({ category: c.category as string, n: n(c.n) })).sort((a, b) => b.n - a.n), [pulse.data])

  if (ov.loading && !ov.data) return <PageSkeleton />
  const k = ov.data?.kpis ?? {}
  const lp = ov.data?.last_payroll
  const riskTotal = risk.reduce((a, r) => a + r.value, 0)
  const catTotal = cats.reduce((a, c) => a + c.n, 0)
  const admins = n(ov.data?.online_admins)
  const prevRun = payroll.length > 1 ? payroll[payroll.length - 2] : undefined
  const lastRun = payroll.length ? payroll[payroll.length - 1] : undefined
  const netDelta = prevRun && lastRun && prevRun.net ? (100 * (lastRun.net - prevRun.net)) / prevRun.net : undefined
  const deptRows = deptView === 'today' ? split : depts

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow={fmtDate(pulse.data?.date ?? todayIST())}
        title="Org Pulse Overview"
        description={`Creative Genius Solutions · ${admins} admin${admins === 1 ? '' : 's'} online · all times IST`}
        actions={
          <>
            <span role="status" title={ws.connected ? 'Real-time feed connected' : 'Real-time feed disconnected — reconnecting'}>
              <Badge tone={ws.connected ? 'success' : 'neutral'} className="h-7 px-2"><LiveDot on={ws.connected} />{ws.connected ? 'Live' : 'Offline'}</Badge>
            </span>
            <Button variant="ghost" icon={<RefreshCw />} loading={ov.loading || pulse.loading} onClick={() => { reloadOv(); reloadPulse() }}>Refresh</Button>
            <Button icon={<Sparkles />} onClick={() => copilot.ask('Give me a 5-bullet executive summary of today\'s org pulse: attendance, flight risk, SLA breaches and payroll.')}>AI summary</Button>
          </>
        }
      />
      <ErrorNote error={ov.error || pulse.error} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Headcount" value={n(k.headcount)} icon={<Users />} tone="primary" sub={`${fmtN(k.onboarding)} onboarding · ${fmtN(k.on_notice)} on notice`} />
        <Kpi label="Checked in today" value={n(k.checked_in_today)} icon={<UserCheck />} tone="success" sub={`${fmtN(k.late_today)} late · ${pct(n(k.checked_in_today), n(k.headcount))}% of headcount`} spark={trend.map((t: any) => t.present)} />
        <Kpi label="WFH today" value={n(k.wfh_today)} icon={<Home />} tone="info" sub={`${fmtN(k.office_today)} in office`} spark={trend.map((t: any) => t.wfh)} />
        <Kpi label="On leave today" value={n(k.on_leave_today)} icon={<CalendarOff />} tone="warning" sub={<InlineLink to="/leaves">{fmtN(k.pending_leaves)} pending approvals</InlineLink>} />
        <Kpi label="Open tickets" value={n(k.open_tickets)} icon={<LifeBuoy />} tone="violet" sub={<InlineLink to="/helpdesk">Open helpdesk</InlineLink>} />
        <Kpi label="SLA breaches" value={n(k.sla_breaches)} icon={<AlertTriangle />} tone="danger" inverse sub="Active tickets past due" />
        <Kpi label="High flight risk" value={n(k.high_flight_risk)} icon={<TrendingDown />} tone="danger" inverse sub={<InlineLink to="/ai?tab=attrition">High + Critical bands</InlineLink>} />
        <Kpi label="Open requisitions" value={n(k.open_requisitions)} icon={<UserPlus />} tone="info" sub={`${fmtN(k.active_candidates)} active candidates`} />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card
          className="xl:col-span-2"
          title="Attendance · last 30 days"
          description={trendView === 'mix' ? 'Daily check-ins by work mode, with total present' : 'Late marks and employees on leave per day'}
          icon={<Clock />}
          action={<Tabs<TrendView> value={trendView} onChange={setTrendView} tabs={[{ id: 'mix', label: 'Work mode' }, { id: 'exceptions', label: 'Late & leave' }]} />}
        >
          {trend.length === 0 ? (
            <Empty icon={<Clock />} title="No attendance yet" hint="Daily totals appear once employees start checking in." />
          ) : trendView === 'mix' ? (
            <>
              <Swatches items={[{ label: 'Office', color: MODE.OFFICE }, { label: 'WFH', color: MODE.WFH }, { label: 'Present', color: 'var(--text-medium)', line: true }]} />
              <div className="h-64" role="img" aria-label="Stacked daily bars of office and WFH check-ins for the last 30 days, with a line for total present">
                <ResponsiveContainer>
                  <ComposedChart data={trend} margin={{ top: 4, left: -12, right: 4, bottom: 0 }} barCategoryGap="24%">
                    <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                    <XAxis dataKey="day" {...AXIS} minTickGap={18} />
                    <YAxis {...AXIS} allowDecimals={false} width={44} />
                    <Tooltip {...TT} formatter={countFmt} />
                    <Bar dataKey="office" name="Office" stackId="m" fill={MODE.OFFICE} />
                    <Bar dataKey="wfh" name="WFH" stackId="m" fill={MODE.WFH} radius={[4, 4, 0, 0]} />
                    <Line type="monotone" dataKey="present" name="Present" stroke="var(--text-medium)" strokeWidth={1.5} strokeDasharray="4 3" dot={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </>
          ) : (
            <>
              <Swatches items={[{ label: 'Late', color: PALETTE[3] }, { label: 'On leave', color: PALETTE[4] }]} />
              <div className="h-64" role="img" aria-label="Daily late marks and employees on leave for the last 30 days">
                <ResponsiveContainer>
                  <BarChart data={trend} margin={{ top: 4, left: -12, right: 4, bottom: 0 }} barCategoryGap="24%" barGap={2}>
                    <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                    <XAxis dataKey="day" {...AXIS} minTickGap={18} />
                    <YAxis {...AXIS} allowDecimals={false} width={44} />
                    <Tooltip {...TT} formatter={countFmt} />
                    <Bar dataKey="late" name="Late" fill={PALETTE[3]} radius={[4, 4, 0, 0]} />
                    <Bar dataKey="on_leave" name="On leave" fill={PALETTE[4]} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </>
          )}
        </Card>

        <Card title="Flight-risk distribution" description="Attrition model bands across scored employees" icon={<TrendingDown />} action={<InlineLink to="/ai?tab=attrition">Analyse</InlineLink>}>
          {riskTotal === 0 ? (
            <Empty icon={<TrendingDown />} title="No risk scores" hint="Refresh the attrition model from the AI Command Center." />
          ) : (
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center xl:flex-col xl:items-stretch">
              <div className="relative mx-auto size-40 shrink-0" role="img" aria-label={`Flight-risk donut: ${risk.map((r) => `${r.name} ${r.value}`).join(', ')}`}>
                <ResponsiveContainer>
                  <PieChart>
                    <Pie data={risk.filter((r) => r.value > 0)} dataKey="value" nameKey="name" innerRadius="72%" outerRadius="100%" paddingAngle={2} startAngle={90} endAngle={-270} stroke="none">
                      {risk.filter((r) => r.value > 0).map((r) => <Cell key={r.name} fill={RISK_COLORS[r.name]} />)}
                    </Pie>
                    <Tooltip {...TT} formatter={countFmt} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
                  <div>
                    <div className="num text-[22px] font-semibold leading-none text-foreground">{fmtN(riskTotal)}</div>
                    <div className="mt-1 text-[11px] text-muted-foreground">scored</div>
                  </div>
                </div>
              </div>
              <ul className="min-w-0 flex-1 divide-y divide-border">
                {risk.map((r) => (
                  <li key={r.name} className="flex items-center justify-between gap-3 py-2 text-[13px]">
                    <span className="flex items-center gap-2">
                      <span aria-hidden className="size-2 rounded-[3px]" style={{ background: RISK_COLORS[r.name] }} />
                      {r.name}
                    </span>
                    <span className="num text-foreground">
                      {fmtN(r.value)} <span className="text-muted-foreground">· {pct(r.value, riskTotal)}%</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card
          className="xl:col-span-2"
          title="Departments"
          description={deptView === 'today' ? 'Live: checked in at office vs WFH vs not yet in, by department' : 'Roster work-mode policy of active employees, by department'}
          icon={<Building2 />}
          action={<Tabs<DeptView> value={deptView} onChange={setDeptView} tabs={[{ id: 'today', label: 'Today' }, { id: 'roster', label: 'Roster' }]} />}
        >
          {deptRows.length === 0 ? (
            <Empty icon={<Building2 />} title="No departments" />
          ) : (
            <>
              <Swatches
                items={
                  deptView === 'today'
                    ? [{ label: 'Office', color: MODE.OFFICE }, { label: 'WFH', color: MODE.WFH }, { label: 'Not checked in', color: TRACK }]
                    : [{ label: 'Office', color: MODE.OFFICE }, { label: 'Hybrid', color: MODE.HYBRID }, { label: 'WFH', color: MODE.WFH }]
                }
              >
                <InlineLink to="/employees?view=departments">Departments</InlineLink>
              </Swatches>
              <div style={{ height: Math.max(220, deptRows.length * 30 + 24) }} role="img" aria-label={deptView === 'today' ? "Today's office, WFH and not-checked-in counts per department" : 'Office, hybrid and WFH roster counts per department'}>
                <ResponsiveContainer>
                  <BarChart data={deptRows} layout="vertical" margin={{ top: 0, left: 0, right: 8, bottom: 0 }} barCategoryGap="28%">
                    <CartesianGrid stroke={gridStroke} horizontal={false} strokeDasharray="3 3" />
                    <XAxis type="number" {...AXIS} allowDecimals={false} />
                    <YAxis type="category" dataKey="name" width={140} {...AXIS} />
                    <Tooltip {...TT} formatter={countFmt} />
                    {deptView === 'today' ? [
                      <Bar key="o" dataKey="office" name="Office" stackId="d" fill={MODE.OFFICE} />,
                      <Bar key="w" dataKey="wfh" name="WFH" stackId="d" fill={MODE.WFH} />,
                      <Bar key="a" dataKey="away" name="Not checked in" stackId="d" fill={TRACK} radius={[0, 4, 4, 0]} />,
                    ] : [
                      <Bar key="o" dataKey="office" name="Office" stackId="d" fill={MODE.OFFICE} />,
                      <Bar key="h" dataKey="hybrid" name="Hybrid" stackId="d" fill={MODE.HYBRID} />,
                      <Bar key="w" dataKey="wfh" name="WFH" stackId="d" fill={MODE.WFH} radius={[0, 4, 4, 0]} />,
                    ]}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </>
          )}
        </Card>

        <Card title="Payroll trend" description="Gross vs net pay per payroll run" icon={<Wallet />} action={<InlineLink to="/payroll">Payroll</InlineLink>}>
          {payroll.length === 0 ? (
            <Empty icon={<Wallet />} title="No payroll runs yet" hint="Runs appear here once HR processes a month." />
          ) : (
            <>
              <Swatches items={[{ label: 'Gross', color: PALETTE[4] }, { label: 'Net pay', color: PALETTE[2] }]} />
              <div className="h-52" role="img" aria-label="Gross and net payroll totals per month">
                <ResponsiveContainer>
                  <BarChart data={payroll} margin={{ top: 4, left: 0, right: 4, bottom: 0 }} barCategoryGap="24%" barGap={2}>
                    <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                    <XAxis dataKey="month" {...AXIS} />
                    <YAxis {...AXIS} tickFormatter={(v) => money(v).replace('₹', '')} width={56} />
                    <Tooltip {...TT} formatter={(v: any) => money(v)} />
                    <Bar dataKey="gross" name="Gross" fill={PALETTE[4]} radius={[4, 4, 0, 0]} />
                    <Bar dataKey="net" name="Net pay" fill={PALETTE[2]} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </>
          )}
          {lp && (
            <div className="mt-3 flex items-center justify-between gap-3 border-t border-border pt-3">
              <div className="min-w-0">
                <div className="truncate text-xs text-muted-foreground">
                  {fmtMonth(lp.period_month)} · <span className="num">{fmtN(lp.employee_count)}</span> payslips
                </div>
                <div className="mt-0.5 flex items-center gap-2">
                  <span className="num text-[14px] font-semibold text-foreground">{money(lp.total_net)}</span>
                  <span className="text-[11.5px] text-muted-foreground">net</span>
                  {netDelta !== undefined && prevRun && (
                    <span className="num inline-flex items-center gap-0.5 rounded-[6px] bg-muted px-1.5 py-[2px] text-[11px] text-muted-foreground" title={`Net pay vs ${prevRun.month} run`}>
                      {netDelta >= 0 ? <ArrowUpRight className="size-3" aria-hidden /> : <ArrowDownRight className="size-3" aria-hidden />}
                      {Math.abs(netDelta).toFixed(1)}% vs {prevRun.month}
                    </span>
                  )}
                </div>
              </div>
              <StatusBadge s={lp.status} />
            </div>
          )}
        </Card>
      </div>

      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pt-2">
        <LiveDot on={ws.connected} />
        <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">Live org pulse</h2>
        <span className="text-[12.5px] text-muted-foreground">Check-ins and tickets stream in real time{ws.connected ? '' : ' · reconnecting…'}</span>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card
          className="xl:col-span-2"
          title="Live check-ins"
          description={feed.length ? `${fmtN(feed.length)} most recent today · newest first` : 'Shift 10:00 AM – 7:00 PM IST'}
          icon={<Fingerprint />}
          action={<InlineLink to="/attendance">Attendance</InlineLink>}
        >
          {feed.length === 0 ? <Empty icon={<Fingerprint />} title="No check-ins yet today" hint="Shift starts 10:00 AM IST; new check-ins appear instantly." /> : <FeedTable rows={feed} />}
        </Card>

        <Card title="SLA alerts" description="Open tickets due within 2 hours or already overdue" icon={<AlertTriangle />} action={<InlineLink to="/helpdesk">Helpdesk</InlineLink>}>
          {alerts.length === 0 ? <Empty icon={<ShieldCheck />} title="No tickets near SLA" hint="Tickets due within 2 hours appear here." /> : <SlaList alerts={alerts} />}
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Ticket sentiment" description="Tickets raised per week by AI-triaged sentiment · last 8 weeks" icon={<LifeBuoy />}>
          {sentiment.length === 0 ? (
            <Empty icon={<LifeBuoy />} title="No tickets in 8 weeks" />
          ) : (
            <>
              <Swatches items={[{ label: 'Positive', color: SENTIMENT.positive }, { label: 'Neutral', color: SENTIMENT.neutral }, { label: 'Negative', color: SENTIMENT.negative }]} />
              <div className="h-60" role="img" aria-label="Weekly ticket counts split into positive, neutral and negative sentiment">
                <ResponsiveContainer>
                  <BarChart data={sentiment} margin={{ top: 4, left: -16, right: 4, bottom: 0 }} barCategoryGap="30%">
                    <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                    <XAxis dataKey="week" {...AXIS} />
                    <YAxis {...AXIS} allowDecimals={false} width={44} />
                    <Tooltip {...TT} formatter={countFmt} />
                    <Bar dataKey="positive" name="Positive" stackId="s" fill={SENTIMENT.positive} />
                    <Bar dataKey="neutral" name="Neutral" stackId="s" fill={SENTIMENT.neutral} />
                    <Bar dataKey="negative" name="Negative" stackId="s" fill={SENTIMENT.negative} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </>
          )}
        </Card>

        <Card
          title="Open tickets by category"
          description={catTotal ? `${fmtN(catTotal)} open across ${cats.length} categor${cats.length === 1 ? 'y' : 'ies'} · share of queue` : 'Open, in progress and waiting'}
          icon={<Inbox />}
          action={<InlineLink to="/helpdesk">Queue</InlineLink>}
        >
          {cats.length === 0 ? (
            <Empty icon={<Inbox />} title="Queue is empty" />
          ) : (
            <ul className="space-y-3">
              {cats.map((c) => (
                <li key={c.category}>
                  <div className="mb-1.5 flex items-center justify-between gap-3 text-[13px]">
                    <span className="truncate text-foreground">{title(c.category)}</span>
                    <span className="num shrink-0">
                      <span className="font-medium text-foreground">{fmtN(c.n)}</span> <span className="text-muted-foreground">· {pct(c.n, catTotal)}%</span>
                    </span>
                  </div>
                  <Progress value={pct(c.n, catTotal)} tone="info" />
                </li>
              ))}
            </ul>
          )}
          {n(k.expenses_pending_finance) > 0 && (
            <div className="mt-4 border-t border-border pt-3 text-[12.5px]">
              <InlineLink to="/expenses">{fmtN(k.expenses_pending_finance)} expense claims awaiting finance</InlineLink>
            </div>
          )}
        </Card>
      </div>
    </div>
  )
}

/* ---------- local components ---------- */
function InlineLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="inline-flex items-center gap-0.5 rounded-[6px] text-xs font-medium text-info hover:underline">
      {children}
      <ArrowUpRight className="size-3 shrink-0" aria-hidden />
    </Link>
  )
}

function LiveDot({ on }: { on: boolean }) {
  return (
    <span className="relative inline-flex size-2 shrink-0" aria-hidden>
      {on && <span className="absolute inline-flex size-full animate-ping rounded-full bg-success/60" />}
      <span className={cx('relative inline-flex size-2 rounded-full', on ? 'bg-success' : 'bg-faint')} />
    </span>
  )
}

/** Text legend for charts, so series are never identified by colour alone. */
function Swatches({ items, children }: { items: { label: string; color: string; line?: boolean }[]; children?: ReactNode }) {
  return (
    <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-muted-foreground">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          <span aria-hidden className={i.line ? 'h-0.5 w-3 rounded-full' : 'size-2 rounded-[3px]'} style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
      {children && <span className="ml-auto">{children}</span>}
    </div>
  )
}

const TH = 'h-9 whitespace-nowrap border-b border-border px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-soft'

/** Hairline table (same look as ui.Table) with keyed, animated rows for the socket stream. */
function FeedTable({ rows }: { rows: Feed[] }) {
  const reduce = useReducedMotion()
  return (
    <div className="max-h-[22rem] overflow-auto rounded-[12px] border border-border scrollbar-thin">
      <table className="w-full border-collapse text-left text-[13px]">
        <caption className="sr-only">Today's check-ins, newest first</caption>
        <thead className="sticky top-0 z-10 bg-panel">
          <tr>
            <th scope="col" className={TH}>Employee</th>
            <th scope="col" className={cx(TH, 'hidden md:table-cell')}>Department</th>
            <th scope="col" className={TH}>Mode</th>
            <th scope="col" className={cx(TH, 'text-right')}>Check-in</th>
            <th scope="col" className={TH}>Status</th>
          </tr>
        </thead>
        <tbody aria-live="polite" aria-relevant="additions">
          <AnimatePresence initial={false}>
            {rows.map((f) => (
              <motion.tr
                key={f.key}
                initial={reduce ? false : { opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.25, ease: [0.23, 1, 0.32, 1] }}
                className={cx('border-b border-border transition-colors last:border-b-0 hover:bg-hover', f.live && 'bg-success/5')}
              >
                <td className="h-11 px-3 align-middle">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Avatar name={f.full_name} size={28} />
                    <div className="min-w-0">
                      <div className="truncate font-medium text-foreground">{f.full_name}</div>
                      <div className="num truncate text-[11.5px] text-muted-foreground">{f.emp_code}</div>
                    </div>
                  </div>
                </td>
                <td className="hidden h-11 max-w-[12rem] truncate px-3 align-middle text-muted-foreground md:table-cell">{f.department}</td>
                <td className="h-11 px-3 align-middle">
                  <Badge tone={f.work_mode === 'WFH' ? 'info' : f.work_mode === 'OFFICE' ? 'primary' : 'neutral'}>
                    {f.work_mode === 'WFH' ? <Home /> : <Building2 />}
                    {f.work_mode === 'WFH' ? 'WFH' : title(f.work_mode)}
                  </Badge>
                </td>
                <td className="num h-11 whitespace-nowrap px-3 text-right align-middle text-foreground">{f.check_in ? fmtTime(f.check_in) : f.time ?? '—'}</td>
                <td className="h-11 px-3 align-middle">
                  <div className="flex flex-wrap items-center gap-1">
                    {f.is_late ? <StatusBadge s="LATE" /> : <Badge tone="success">On time</Badge>}
                    {f.face_verified && <Badge tone="success"><Fingerprint />Face ID</Badge>}
                    {f.live && <Badge tone="info">New</Badge>}
                  </div>
                </td>
              </motion.tr>
            ))}
          </AnimatePresence>
        </tbody>
      </table>
    </div>
  )
}

/** SLA countdowns; one ticking clock for the whole list instead of one per row. */
function SlaList({ alerts }: { alerts: Alert[] }) {
  useNow(10_000)
  const reduce = useReducedMotion()
  return (
    <ul className="max-h-[22rem] divide-y divide-border overflow-y-auto rounded-[12px] border border-border scrollbar-thin" aria-live="polite" aria-relevant="additions">
      <AnimatePresence initial={false}>
        {alerts.map((a) => {
          const tl = timeLeft(iso(a.sla_due_at))
          return (
            <motion.li key={a.key} initial={reduce ? false : { opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25, ease: [0.23, 1, 0.32, 1] }} className={cx('px-3 py-2.5', a.live && 'bg-info/5')}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <StatusBadge s={a.priority} />
                  <span className="num truncate text-[11.5px] text-muted-foreground">{a.ticket_no}</span>
                  {a.live && <Badge tone="info">New</Badge>}
                </div>
                <span className={cx('num inline-flex shrink-0 items-center gap-1 text-xs font-medium', tl.overdue ? 'text-danger' : 'text-warning')}>
                  {tl.overdue ? <AlertTriangle className="size-3" aria-hidden /> : <Clock className="size-3" aria-hidden />}
                  {tl.text}
                </span>
              </div>
              <div className="mt-1 truncate text-[13px] font-medium text-foreground" title={a.subject}>{a.subject}</div>
              <div className="mt-0.5 truncate text-[11.5px] text-muted-foreground">{[a.requester || title(a.category), a.team].filter(Boolean).join(' · ')}</div>
            </motion.li>
          )
        })}
      </AnimatePresence>
    </ul>
  )
}
