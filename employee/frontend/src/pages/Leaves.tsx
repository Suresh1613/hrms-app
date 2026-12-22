import { Briefcase, CalendarCheck, CalendarClock, CalendarDays, ChevronLeft, ChevronRight, Hourglass, PartyPopper, Plane, Plus, Send, Sparkles, Users, XCircle } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts'
import { useCopilot } from '../components/Copilot'
import { Badge, Button, Card, cx, Empty, ErrorNote, Field, IconButton, Kpi, Modal, PageHeader, PageSkeleton, Progress, StatusBadge, Table, Tabs, toast } from '../components/ui'
import { api } from '../lib/api'
import { addDays, shortDate, weekday } from '../lib/dates'
import { fmtDate, fmtMonth, fmtTime, todayIST } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { PALETTE, tooltipStyle } from '../lib/theme'
import { useDataChanged } from '../lib/useDataChanged'

const ALLOWED = ['CL', 'SL', 'EL', 'CO', 'PL', 'OH']
const PENDING = ['PENDING_TL', 'PENDING_HR']
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
// Halcyon data hues per leave type (the seeded leave_types.color values are the old neon clay colours).
const TYPE_COLOR: Record<string, string> = { CL: PALETTE[1], SL: PALETTE[5], EL: PALETTE[2], CO: PALETTE[3], PL: PALETTE[4], OH: PALETTE[6] }
const typeColor = (code?: string, i = 0) => TYPE_COLOR[code ?? ''] ?? PALETTE[i % PALETTE.length]
const days = (n: number) => String(Math.round(n * 2) / 2)
const sum = (rows: any[], k: string) => rows.reduce((a, r) => a + Number(r[k] ?? 0), 0)
const addMonths = (m: string, n: number) => {
  const [y, mo] = m.split('-').map(Number)
  return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 10)
}
const weekdaysBetween = (a: string, b: string) => {
  let n = 0
  for (let d = a; d <= b; d = addDays(d, 1)) if (weekday(d) < 5) n++
  return n
}
const Dot = ({ code, i }: { code?: string; i?: number }) => <span className="size-2 shrink-0 rounded-full" style={{ background: typeColor(code, i) }} aria-hidden />
const Count = ({ n }: { n: number }) => <span className="num text-[11px] text-soft">{n}</span>

type View = 'all' | 'pending' | 'upcoming' | 'compoff'

export default function Leaves() {
  const todayStr = todayIST()
  const curYear = Number(todayStr.slice(0, 4))
  // Balances follow the leave year of the start date picked in the apply form.
  const [year, setYear] = useState(curYear)
  const balances = useApi<any[]>(`/api/v1/leaves/balances?year=${year}`)
  const types = useApi<any[]>('/api/v1/leaves/types')
  const requests = useApi<any[]>('/api/v1/leaves/requests')
  const compOffs = useApi<any[]>('/api/v1/leaves/comp-off')
  const copilot = useCopilot()
  const [month, setMonth] = useState(todayStr.slice(0, 8) + '01')
  const cal = useApi<any>(`/api/v1/leaves/team-calendar?month=${month}`)
  const [view, setView] = useState<View>('all')
  const [compOffOpen, setCompOffOpen] = useState(false)

  const reloadAll = () => {
    balances.reload()
    requests.reload()
    compOffs.reload()
    cal.reload()
  }
  useDataChanged(reloadAll)

  const cancel = useAction(async (id: number) => {
    if (!window.confirm('Cancel this leave request? The days will be returned to your balance.')) return
    await api(`/api/v1/leaves/requests/${id}/cancel`, { method: 'POST' })
    toast('Leave cancelled')
    reloadAll()
  })

  const donut = useMemo(
    () => (balances.data ?? []).map((b, i) => ({ name: b.name, code: b.leave_type, value: Number(b.used), color: typeColor(b.leave_type, i) })).filter((d) => d.value > 0),
    [balances.data],
  )
  const usedTotal = donut.reduce((a, d) => a + d.value, 0)

  if (balances.loading && !balances.data) return <PageSkeleton />

  const bal = balances.data ?? []
  const reqs = requests.data ?? []
  const inYear = reqs.filter((r) => r.start_date.startsWith(String(year)))
  const approvedInYear = inYear.filter((r) => r.status === 'APPROVED')
  const pendingReqs = reqs.filter((r) => PENDING.includes(r.status))
  const upcoming = reqs.filter((r) => r.status === 'APPROVED' && r.start_date > todayStr).sort((a, b) => a.start_date.localeCompare(b.start_date))
  // Approved days per month of the shown year (Jan .. current month), from the requests already loaded.
  const usedSpark = Array.from({ length: year === curYear ? Number(todayStr.slice(5, 7)) : 12 }, (_, m) =>
    sum(approvedInYear.filter((r) => Number(r.start_date.slice(5, 7)) === m + 1), 'days'),
  )
  const rows = view === 'pending' ? pendingReqs : view === 'upcoming' ? upcoming : reqs
  const cancellable = (r: any) => PENDING.includes(r.status) || (r.status === 'APPROVED' && r.start_date > todayStr)

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow={`Leave year ${year}`}
        title="Leave"
        description={
          year === curYear
            ? 'Balances, requests and team availability · weekends and national holidays are excluded automatically'
            : `Showing ${year} balances for the start date you picked · weekends and national holidays are excluded`
        }
        actions={
          <>
            <Button variant="ghost" icon={<Briefcase />} onClick={() => setCompOffOpen(true)}>Request comp-off</Button>
            <Button icon={<Plus />} onClick={() => document.getElementById('leave-type')?.focus()}>Apply for leave</Button>
          </>
        }
      />
      <ErrorNote error={balances.error || requests.error} />

      <div className={cx('grid gap-3 sm:grid-cols-2 xl:grid-cols-4 transition-opacity', balances.loading && 'opacity-60')} aria-busy={balances.loading}>
        <Kpi label={`Available · ${year}`} value={sum(bal, 'available')} format={days} icon={<CalendarCheck />} tone="success"
          sub={bal.length ? `of ${days(sum(bal, 'entitled'))} entitled` : 'Not credited yet'} />
        <Kpi label={`Used · ${year}`} value={sum(bal, 'used')} format={days} icon={<Plane />} tone="info"
          sub={`${approvedInYear.length} approved request${approvedInYear.length === 1 ? '' : 's'}`} spark={usedSpark} />
        <Kpi label={`Pending · ${year}`} value={sum(bal, 'pending')} format={days} icon={<Hourglass />} tone="warning"
          sub={`${inYear.filter((r) => PENDING.includes(r.status)).length} awaiting approval`} />
        <Kpi label="Upcoming leave" value={sum(upcoming, 'days')} format={days} icon={<CalendarClock />} tone="primary"
          sub={upcoming[0] ? `Next ${fmtDate(upcoming[0].start_date)}` : 'Nothing booked'} />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <ApplyForm types={(types.data ?? []).filter((t) => ALLOWED.includes(t.code))} balances={bal} onYear={setYear} onDone={reloadAll} />
        <Card title="Balance by type" description={`${year} · available of entitled days`} icon={<CalendarDays />}
          action={year !== curYear && <Badge tone="info">{year}</Badge>}>
          {bal.length === 0 ? (
            <Empty icon={<CalendarDays />} title={`No ${year} balances yet`}
              hint={year > curYear ? `Your ${year} quota is credited when you first apply for leave starting in ${year}; EL carry-forward is added on 1 Jan.` : 'HR credits balances at the start of the year.'} />
          ) : (
            <ul className="space-y-3.5">
              {bal.map((b, i) => {
                const ent = Number(b.entitled)
                const avail = Number(b.available)
                return (
                  <li key={b.leave_type}>
                    <div className="flex items-center justify-between gap-2 text-[13px]">
                      <span className="flex min-w-0 items-center gap-2">
                        <Dot code={b.leave_type} i={i} />
                        <span className="truncate text-foreground">{b.name}</span>
                        <Badge tone="neutral">{b.leave_type}</Badge>
                      </span>
                      <span className="num shrink-0"><b className="font-semibold text-foreground">{avail}</b><span className="text-soft"> / {ent}</span></span>
                    </div>
                    <Progress className="mt-1.5" value={ent ? (avail / ent) * 100 : 0} tone={avail <= 1 ? 'danger' : 'success'} />
                    <div className="num mt-1 flex justify-between text-[11.5px] text-muted-foreground">
                      <span>Used {Number(b.used)}</span>
                      <span>Pending {Number(b.pending)}</span>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="My requests" description="Pending and future approved leave can be cancelled; the days go back to your balance.">
          <div className="mb-3">
            <Tabs<View>
              value={view}
              onChange={setView}
              tabs={[
                { id: 'all', label: <>All leave <Count n={reqs.length} /></> },
                { id: 'pending', label: <>Pending <Count n={pendingReqs.length} /></> },
                { id: 'upcoming', label: <>Upcoming <Count n={upcoming.length} /></> },
                { id: 'compoff', label: <>Comp-off <Count n={(compOffs.data ?? []).length} /></> },
              ]}
            />
          </div>
          {view === 'compoff' ? (
            <>
              <Table
                rows={compOffs.data ?? []}
                empty="No comp-off requests yet. Worked a weekend or national holiday? Use Request comp-off."
                columns={[
                  { key: 'work_date', label: 'Date worked', render: (r) => <span className="whitespace-nowrap">{fmtDate(r.work_date)} <span className="text-soft">· {WD[weekday(r.work_date)]}</span></span> },
                  { key: 'hours', label: 'Hours (IST)', render: (r) => <span className="num whitespace-nowrap">{fmtTime(r.check_in)}–{fmtTime(r.check_out)} <span className="text-soft">· {(Number(r.worked_minutes) / 60).toFixed(1)} h</span></span> },
                  { key: 'days', label: 'Credit', render: (r) => <span className="num">{Number(r.days)} d</span> },
                  { key: 'reason', label: 'Reason', render: (r) => <span className="line-clamp-1 max-w-xs text-muted-foreground" title={r.reason}>{r.reason}</span> },
                  { key: 'status', label: 'Status', render: (r) => <StatusBadge s={r.status} /> },
                  { key: 'approver', label: 'Approver', render: (r) => <span className="text-xs text-muted-foreground">{r.approver_name ? `${r.approver_name}${r.approver_comment ? ` · ${r.approver_comment}` : ''}` : '—'}</span> },
                ]}
              />
              <ErrorNote error={compOffs.error} />
            </>
          ) : (
            <>
              <Table
                rows={rows}
                empty={view === 'all' ? "You haven't applied for leave yet" : view === 'pending' ? 'Nothing awaiting approval' : 'No approved leave coming up'}
                columns={[
                  { key: 'type', label: 'Type', render: (r) => <span className="flex items-center gap-2 whitespace-nowrap"><Dot code={r.leave_type} />{r.type_name}</span> },
                  { key: 'dates', label: 'Dates', render: (r) => <span className="whitespace-nowrap">{fmtDate(r.start_date)}{r.end_date !== r.start_date && ` → ${fmtDate(r.end_date)}`}</span> },
                  { key: 'days', label: 'Days', render: (r) => <span className="num whitespace-nowrap">{Number(r.days)}{r.half_day && <Badge tone="info" className="ml-1">Half</Badge>}</span> },
                  { key: 'reason', label: 'Reason', render: (r) => <span className="line-clamp-1 max-w-xs text-muted-foreground" title={r.reason}>{r.reason}</span> },
                  { key: 'status', label: 'Status', render: (r) => <StatusBadge s={r.status} /> },
                  { key: 'comment', label: 'Approver note', render: (r) => <span className="text-xs text-muted-foreground">{r.hr_comment || r.tl_comment || '—'}</span> },
                  {
                    key: 'act',
                    label: <span className="sr-only">Actions</span>,
                    className: 'text-right',
                    render: (r) =>
                      cancellable(r) ? (
                        <Button size="sm" variant="subtle" disabled={cancel.busy} onClick={() => cancel.run(r.id)} icon={<XCircle />}
                          aria-label={`Cancel ${r.type_name} from ${fmtDate(r.start_date)}`}>Cancel</Button>
                      ) : null,
                  },
                ]}
              />
              <ErrorNote error={cancel.error} />
            </>
          )}
        </Card>

        <Card title="Days used by type" description={`${year} · approved leave`} icon={<Plane />}>
          {donut.length === 0 ? (
            <Empty icon={<Plane />} title={`No leave taken in ${year} yet`} hint="Time off matters, plan a break." />
          ) : (
            <div className="relative h-48" role="img" aria-label={`Days used in ${year}: ${donut.map((d) => `${d.name} ${d.value}`).join(', ')}`}>
              <ResponsiveContainer>
                <PieChart>
                  <Pie data={donut} dataKey="value" nameKey="name" innerRadius="66%" outerRadius="92%" paddingAngle={2} stroke="var(--card)" strokeWidth={2}>
                    {donut.map((d) => <Cell key={d.code} fill={d.color} />)}
                  </Pie>
                  <Tooltip contentStyle={tooltipStyle} />
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
                <div>
                  <div className="num text-[24px] font-semibold leading-none text-foreground">{days(usedTotal)}</div>
                  <div className="mt-1 text-xs text-muted-foreground">days used</div>
                </div>
              </div>
            </div>
          )}
          {donut.length > 0 && (
            <ul className="mt-3 space-y-1.5 text-[12.5px]">
              {donut.map((d) => (
                <li key={d.code} className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2 text-muted-foreground"><Dot code={d.code} /><span className="truncate">{d.name}</span></span>
                  <span className="num text-foreground">{d.value}</span>
                </li>
              ))}
            </ul>
          )}
          <Button size="sm" variant="ghost" className="mt-4 w-full" onClick={() => copilot.ask('Suggest a long weekend using my leave balance and upcoming holidays')} icon={<Sparkles />}>
            Plan a long weekend with AI
          </Button>
        </Card>
      </div>

      <TeamCalendar month={month} setMonth={setMonth} data={cal.data} loading={cal.loading} error={cal.error} />
      <CompOffModal open={compOffOpen} onClose={() => setCompOffOpen(false)} onDone={reloadAll} />
    </div>
  )
}

function ApplyForm({ types, balances, onYear, onDone }: { types: any[]; balances: any[]; onYear: (y: number) => void; onDone: () => void }) {
  const todayStr = todayIST()
  const curYear = Number(todayStr.slice(0, 4))
  const empty = { leave_type: 'CL', start_date: todayStr, end_date: todayStr, reason: '', half_day: false }
  const [f, setF] = useState(empty)
  const yr = Number(f.start_date.slice(0, 4)) || curYear
  useEffect(() => onYear(yr), [yr, onYear])
  const bal = balances.find((b) => b.leave_type === f.leave_type)
  const type = types.find((t) => t.code === f.leave_type)
  const est = f.half_day ? 0.5 : f.end_date >= f.start_date ? weekdaysBetween(f.start_date, f.end_date) : 0
  const short = !!bal && f.leave_type !== 'PL' && est > Number(bal.available)
  const valid = f.reason.trim().length >= 3 && f.end_date >= f.start_date && est > 0
  const hint = bal
    ? `${Number(bal.available)} of ${Number(bal.entitled)} day(s) available in ${yr}`
    : f.leave_type === 'PL'
      ? 'Parental leave, no balance check'
      : type && yr > curYear
        ? `${yr} not credited yet · ${Number(type.annual_quota)} day(s) quota is credited when you apply`
        : undefined

  const submit = useAction(async () => {
    const res = await api('/api/v1/leaves/requests', { body: { ...f, end_date: f.half_day ? f.start_date : f.end_date } })
    toast(`Leave applied · ${res.days} day(s) · ${res.status.replace('_', ' ')}`)
    setF(empty)
    onDone()
  })

  return (
    <Card className="xl:col-span-2" title="Apply for leave" description="Requests over 3 days and parental leave also need HR approval." icon={<Send />}>
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) submit.run()
        }}
      >
        <Field label="Leave type" hint={hint}>
          <select id="leave-type" className="field" value={f.leave_type} onChange={(e) => setF({ ...f, leave_type: e.target.value })}>
            {types.map((t) => <option key={t.code} value={t.code}>{t.name} ({t.code})</option>)}
          </select>
        </Field>
        <div className="flex items-end">
          <label className="panel-inset flex h-9 w-full cursor-pointer items-center gap-2.5 px-3 text-[13px] text-foreground">
            <input type="checkbox" className="size-4 accent-primary" checked={f.half_day} onChange={(e) => setF({ ...f, half_day: e.target.checked, end_date: f.start_date })} />
            Half day (0.5)
          </label>
        </div>
        <Field label="From">
          <input type="date" className="field" required value={f.start_date} min={addDays(todayStr, -30)}
            onChange={(e) => setF({ ...f, start_date: e.target.value, end_date: f.half_day || f.end_date < e.target.value ? e.target.value : f.end_date })} />
        </Field>
        <Field label="To">
          <input type="date" className="field" required value={f.half_day ? f.start_date : f.end_date} min={f.start_date} disabled={f.half_day} onChange={(e) => setF({ ...f, end_date: e.target.value })} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Reason">
            <textarea className="field min-h-20" required minLength={3} maxLength={500} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="e.g. Family function in Mysuru" />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <Button type="submit" loading={submit.busy} disabled={!valid} icon={<Send />}>Apply</Button>
          <span className="text-xs text-muted-foreground" aria-live="polite">
            ≈ <span className="num text-foreground">{est}</span> working day(s) before holidays ·{' '}
            {f.leave_type === 'CL' && est > 3 ? (
              <b className="font-medium text-danger">CL is capped at 3 consecutive days</b>
            ) : short ? (
              <b className="font-medium text-danger">More than your {yr} balance</b>
            ) : (
              'weekends & national holidays are excluded'
            )}
          </span>
        </div>
        <div className="sm:col-span-2"><ErrorNote error={submit.error} /></div>
      </form>
    </Card>
  )
}

function CompOffModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const todayStr = todayIST()
  const empty = { work_date: '', check_in: '10:00', check_out: '19:00', reason: '' }
  const [f, setF] = useState(empty)
  const mins = (t: string) => {
    const [h, m] = t.split(':').map(Number)
    return h * 60 + m
  }
  const worked = f.check_in && f.check_out ? mins(f.check_out) - mins(f.check_in) : 0
  const valid = !!f.work_date && worked >= 480 && f.reason.trim().length >= 5

  const submit = useAction(async () => {
    await api('/api/v1/leaves/comp-off', { body: f })
    toast('Comp-off requested · awaiting Team Lead approval')
    setF(empty)
    onDone()
    onClose()
  })

  return (
    <Modal open={open} onClose={onClose} title="Request comp-off credit">
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) submit.run()
        }}
      >
        <p className="panel-inset px-3 py-2.5 text-xs text-muted-foreground sm:col-span-2">
          For a full day (8 h or more) worked on a weekend or national holiday in the last 30 days. When your Team Lead approves, 1 day is added to your {todayStr.slice(0, 4)} Comp-Off (CO) balance.
        </p>
        <div className="sm:col-span-2">
          <Field label="Date worked" hint={f.work_date ? (weekday(f.work_date) >= 5 ? `${WD[weekday(f.work_date)]} · weekend, eligible` : `${WD[weekday(f.work_date)]} · eligible only if it was a national holiday`) : undefined}>
            <input type="date" className="field" required min={addDays(todayStr, -30)} max={todayStr} value={f.work_date} onChange={(e) => setF({ ...f, work_date: e.target.value })} />
          </Field>
        </div>
        <Field label="Check-in (IST)">
          <input type="time" className="field" required value={f.check_in} onChange={(e) => setF({ ...f, check_in: e.target.value })} />
        </Field>
        <Field label="Check-out (IST)">
          <input type="time" className="field" required value={f.check_out} onChange={(e) => setF({ ...f, check_out: e.target.value })} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="What did you work on?">
            <textarea className="field min-h-20" required minLength={5} maxLength={500} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="e.g. Production release support for the payments cut-over" />
          </Field>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2">
          <span className="text-xs text-muted-foreground" aria-live="polite">
            Worked <span className={cx('num font-medium', worked >= 480 ? 'text-success' : 'text-danger')}>{worked > 0 ? `${Math.floor(worked / 60)}h ${worked % 60}m` : '—'}</span> · 8h needed
          </span>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={submit.busy} disabled={!valid} icon={<Send />}>Submit request</Button>
          </div>
        </div>
        <div className="sm:col-span-2"><ErrorNote error={submit.error} /></div>
      </form>
    </Modal>
  )
}

function TeamCalendar({ month, setMonth, data, loading, error }: { month: string; setMonth: (m: string) => void; data: any; loading: boolean; error: unknown }) {
  const todayStr = todayIST()
  const cells = useMemo(() => {
    const lead = weekday(month)
    const next = addMonths(month, 1)
    const out: (string | null)[] = Array.from({ length: lead }, () => null)
    for (let d = month; d < next; d = addDays(d, 1)) out.push(d)
    while (out.length % 7) out.push(null)
    return out
  }, [month])
  const leaves: any[] = data?.leaves ?? []
  const hols = new Map<string, any>((data?.holidays ?? []).map((h: any) => [h.holiday_date, h]))
  const teamSize = Number(data?.team_size ?? 0)

  return (
    <Card
      title={<>Team calendar · {fmtMonth(month)}</>}
      description="Your peers (same manager) and your direct reports · dashed = pending approval"
      icon={<Users />}
      action={
        <div className="flex items-center gap-1">
          <IconButton label="Previous month" onClick={() => setMonth(addMonths(month, -1))}><ChevronLeft /></IconButton>
          <Button size="sm" variant="ghost" onClick={() => setMonth(todayStr.slice(0, 8) + '01')}>Today</Button>
          <IconButton label="Next month" onClick={() => setMonth(addMonths(month, 1))}><ChevronRight /></IconButton>
        </div>
      }
    >
      <ErrorNote error={error} />
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
        <span>Team size <span className="num text-foreground">{teamSize || '—'}</span></span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-[3px] bg-warning/30 ring-1 ring-warning/50" /> 2+ away</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-[3px] bg-danger/25 ring-1 ring-danger/50" /> 30%+ of team away</span>
        <span className="flex items-center gap-1.5"><PartyPopper className="size-3 text-success" /> Holiday</span>
      </div>
      <div className={cx('overflow-x-auto scrollbar-thin transition-opacity', loading && 'opacity-60')} aria-busy={loading}>
        <div className="grid min-w-[640px] grid-cols-7 gap-1.5">
          {WD.map((d) => <div key={d} className="eyebrow px-1 text-center">{d}</div>)}
          {cells.map((d, i) => {
            if (!d) return <div key={`x${i}`} />
            const wk = weekday(d) >= 5
            const away = wk ? [] : leaves.filter((l) => l.start_date <= d && l.end_date >= d)
            const people = new Set(away.map((l) => l.employee_id)).size
            const hol = hols.get(d)
            const heavy = teamSize > 0 && people / teamSize >= 0.3
            const isToday = d === todayStr
            return (
              <div
                key={d}
                className={cx(
                  'panel-inset min-h-24 p-1.5 text-xs',
                  wk && 'opacity-50',
                  heavy ? 'bg-danger/10 ring-1 ring-danger/40' : people >= 2 && 'bg-warning/10 ring-1 ring-warning/40',
                  isToday && '!ring-2 !ring-primary',
                )}
              >
                <div className="mb-1 flex items-center justify-between gap-1">
                  <span className={cx('num font-semibold', isToday ? 'text-primary-ink' : 'text-foreground')}>
                    {Number(d.slice(8))}
                    {isToday && <span className="ml-1 font-sans text-[10px] font-medium">Today</span>}
                  </span>
                  {people > 0 && <span className="num text-[10px] text-muted-foreground">{people} away</span>}
                </div>
                {hol && (
                  <div className="mb-1 flex items-center gap-1 truncate rounded-[6px] bg-success/12 px-1 py-0.5 text-success" title={hol.name}>
                    <PartyPopper className="size-3 shrink-0" />
                    <span className="truncate">{hol.name}</span>
                  </div>
                )}
                <div className="space-y-0.5">
                  {away.slice(0, 3).map((l) => {
                    const c = typeColor(l.leave_type)
                    return (
                      <div
                        key={l.id}
                        title={`${l.full_name} · ${l.leave_type} · ${shortDate(l.start_date)}–${shortDate(l.end_date)} · ${l.status.replace('_', ' ')}`}
                        className={cx('truncate rounded-[6px] px-1 py-0.5 font-medium', l.status !== 'APPROVED' && 'border border-dashed')}
                        style={{ background: `${c}1f`, color: c, borderColor: c }}
                      >
                        {l.full_name.split(' ')[0]} · {l.leave_type}
                      </div>
                    )
                  })}
                  {away.length > 3 && <div className="num text-[10px] text-muted-foreground">+{away.length - 3} more</div>}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </Card>
  )
}
