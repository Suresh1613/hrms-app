import { Calculator, CheckCircle2, ClipboardCheck, DoorOpen, Laptop, ListChecks, LogOut, MessageSquare, UserPlus, Workflow } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { EmployeePicker, money, n, Row, Select, type EmpLite } from '../components/kit'
import { Avatar, Badge, Button, Card, cx, Empty, ErrorNote, Field, Kpi, Modal, PageHeader, PageSkeleton, Progress, StatusBadge, statusTone, Table, Tabs, toast, toneColor } from '../components/ui'
import { api, ApiError } from '../lib/api'
import { fmtDate, inr, title, todayIST } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { axisStyle, gridStroke, tooltipStyle } from '../lib/theme'

type View = 'onboarding' | 'offboarding'
type JoinerFilter = 'all' | 'open' | 'overdue' | 'complete'
type CaseFilter = 'all' | 'open' | 'fnf' | 'closed'
const TASK_STATUSES = ['PENDING', 'IN_PROGRESS', 'DONE', 'VERIFIED']
const CASE_STATUSES = ['REQUESTED', 'APPROVED', 'CLEARANCE', 'FNF_PENDING', 'CLOSED']
const CASE_LABEL: Record<string, string> = { REQUESTED: 'Requested', APPROVED: 'Approved', CLEARANCE: 'Clearance', FNF_PENDING: 'FnF pending', CLOSED: 'Closed' }
const CLEARANCES = [{ k: 'manager', l: 'Manager handover' }, { k: 'it', l: 'IT assets & access' }, { k: 'finance', l: 'Finance dues' }, { k: 'hr', l: 'HR documents' }]
const EXIT_REASONS = ['Compensation', 'Career growth', 'Manager / team', 'Work-life balance', 'Relocation', 'Higher studies', 'Health / personal', 'Other']
// Recharts 3: tick text needs `fill` (a `stroke` would outline the glyphs).
const tick = { fill: axisStyle.stroke, fontSize: axisStyle.fontSize }
const tip = { contentStyle: tooltipStyle, cursor: { fill: 'var(--surface-hover)' }, itemStyle: { color: 'var(--foreground)' }, labelStyle: { color: 'var(--muted-foreground)' } }

const isDone = (s: string) => s === 'DONE' || s === 'VERIFIED'
const isOverdue = (t: any, today: string) => !isDone(t.status) && t.due_date < today
const clearedCount = (c: any) => CLEARANCES.filter((x) => c?.clearance?.[x.k]).length
/** Owner teams: keep acronyms (HR, IT), title-case the rest. */
const team = (s?: string) => (!s ? '—' : s.length <= 2 ? s : title(s))
/** Whole days between today (IST) and an ISO date: "in 3d", "today", "5d ago". */
function relDay(d: string | null | undefined, today: string) {
  if (!d) return ''
  const k = Math.round((Date.parse(d.slice(0, 10)) - Date.parse(today)) / 864e5)
  return k === 0 ? 'today' : k > 0 ? `in ${k}d` : `${-k}d ago`
}
/** 403s (e.g. an HR manager offboarding or closing a SUPER_ADMIN's exit) also toast: the inline note can be scrolled out of view. */
function surface(e: unknown): never {
  if (e instanceof ApiError && e.status === 403) toast(`Not permitted: ${e.message}`, 'danger')
  throw e
}
const Count = ({ v }: { v: number }) => <span className="num text-[11px] text-soft">{v}</span>
const Dot = ({ color }: { color: string }) => <i aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: color }} />

export default function Lifecycle() {
  const [view, setView] = useState<View>('onboarding')
  const [creating, setCreating] = useState(false)
  const ob = useApi<any[]>('/api/v1/admin/lifecycle/onboarding')
  const ex = useApi<any[]>('/api/v1/admin/lifecycle/offboarding')
  const today = todayIST()
  if ((ob.loading && !ob.data) || (ex.loading && !ex.data)) return <PageSkeleton />

  const joiners = ob.data ?? []
  const cases = ex.data ?? []
  const tasks: any[] = joiners.flatMap((j) => j.checklist ?? [])
  const done = tasks.filter((t) => isDone(t.status)).length
  const overdue = tasks.filter((t) => isOverdue(t, today)).length
  const open = cases.filter((c) => c.status !== 'CLOSED')
  const fnfPending = cases.filter((c) => c.status === 'FNF_PENDING')
  const viewTabs = (
    <Tabs<View>
      tabs={[{ id: 'onboarding', label: <>Onboarding <Count v={joiners.length} /></> }, { id: 'offboarding', label: <>Offboarding <Count v={cases.length} /></> }]}
      value={view}
      onChange={setView}
    />
  )

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="People"
        title="Onboarding & exits"
        description="Joiner checklists with automatic laptop allocation, exit clearances, exit interviews and Full & Final settlement."
        actions={<Button icon={<LogOut />} onClick={() => setCreating(true)}>Initiate exit</Button>}
      />
      <ErrorNote error={ob.error || ex.error} />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Joiners · 45 days + upcoming" value={joiners.length} icon={<UserPlus />} tone="info" sub={`${joiners.filter((j) => j.status === 'ONBOARDING').length} still onboarding`} />
        <Kpi label="Checklist completion" value={tasks.length ? (100 * done) / tasks.length : 0} format={(v) => `${Math.round(v)}%`} icon={<ListChecks />} tone="success" sub={`${done}/${tasks.length} tasks · ${overdue} overdue`} />
        <Kpi label="Open exit cases" value={open.length} icon={<DoorOpen />} tone="warning" sub={`${open.filter((c) => clearedCount(c) < CLEARANCES.length).length} awaiting clearance`} />
        <Kpi label="FnF pending" value={fnfPending.length} icon={<Calculator />} tone="violet" sub={`${money(fnfPending.reduce((a, c) => a + n(c.fnf_amount), 0))} net · ${cases.length - open.length} closed`} />
      </div>
      {view === 'onboarding' ? <Onboarding list={joiners} reload={ob.reload} toolbar={viewTabs} today={today} /> : <Offboarding list={cases} reload={ex.reload} toolbar={viewTabs} today={today} />}
      <CreateExit
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={() => {
          setCreating(false)
          setView('offboarding')
          ex.reload()
          ob.reload()
        }}
      />
    </div>
  )
}

/* ---------------- onboarding ---------------- */
function Onboarding({ list, reload, toolbar, today }: { list: any[]; reload: () => void; toolbar: ReactNode; today: string }) {
  const [filter, setFilter] = useState<JoinerFilter>('all')
  const [selId, setSelId] = useState<number | null>(null)
  const [busyTask, setBusyTask] = useState<number | null>(null)
  const [err, setErr] = useState<unknown>(null)
  const rows = useMemo(
    () =>
      list.map((j) => {
        const checklist: any[] = j.checklist ?? []
        return { ...j, checklist, overdue: checklist.filter((t) => isOverdue(t, today)).length, pct: n(j.tasks) ? (100 * n(j.done)) / n(j.tasks) : 0 }
      }),
    [list, today],
  )
  const byTeam = useMemo(() => {
    const m = new Map<string, { team: string; done: number; open: number; overdue: number }>()
    for (const t of rows.flatMap((r) => r.checklist)) {
      const k = team(t.owner_team)
      const e = m.get(k) ?? { team: k, done: 0, open: 0, overdue: 0 }
      if (isDone(t.status)) e.done++
      else if (t.due_date < today) e.overdue++
      else e.open++
      m.set(k, e)
    }
    return [...m.values()].sort((a, b) => b.overdue + b.open - (a.overdue + a.open))
  }, [rows, today])

  const match: Record<JoinerFilter, (r: any) => boolean> = { all: () => true, open: (r) => r.pct < 100, overdue: (r) => r.overdue > 0, complete: (r) => r.pct >= 100 }
  const shown = rows.filter(match[filter])
  const sel = shown.find((r) => r.id === selId) ?? shown[0] ?? null

  const setTask = async (task: any, status: string) => {
    setBusyTask(task.id)
    setErr(null)
    try {
      const r = await api<any>(`/api/v1/admin/lifecycle/onboarding/tasks/${task.id}`, { method: 'PATCH', body: { status } })
      toast(r.asset_allocated ? `Laptop auto-allocated (asset #${r.asset_allocated})` : `${task.title}: ${title(status)}`, r.asset_allocated ? 'info' : 'success')
      reload()
    } catch (e) {
      setErr(e)
    } finally {
      setBusyTask(null)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {toolbar}
        <Tabs<JoinerFilter>
          tabs={[
            { id: 'all', label: <>All <Count v={rows.length} /></> },
            { id: 'open', label: <>In progress <Count v={rows.filter(match.open).length} /></> },
            { id: 'overdue', label: <>Overdue <Count v={rows.filter(match.overdue).length} /></> },
            { id: 'complete', label: <>Complete <Count v={rows.filter(match.complete).length} /></> },
          ]}
          value={filter}
          onChange={setFilter}
        />
      </div>
      <ErrorNote error={err} />
      {rows.length === 0 ? (
        <Card>
          <Empty icon={<UserPlus />} title="No recent joiners" hint="Employees added with a future joining date appear here with an 8-step checklist." />
        </Card>
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-5">
          <Card className="xl:col-span-3" title="Joiners" description="Joined in the last 45 days or still onboarding · select one to work its checklist">
            <Table
              rows={shown}
              onRowClick={(j) => setSelId(j.id)}
              empty="No joiners in this view"
              columns={[
                {
                  key: 'emp',
                  label: 'Employee',
                  render: (j) => {
                    const on = sel?.id === j.id
                    return (
                      <button type="button" aria-current={on || undefined} onClick={() => setSelId(j.id)} className="flex min-w-0 items-center gap-2.5 rounded-[6px] text-left">
                        <span aria-hidden className={cx('h-7 w-[3px] shrink-0 rounded-full', on ? 'bg-primary' : 'bg-transparent')} />
                        <Avatar name={j.full_name} size={28} />
                        <span className="min-w-0">
                          <span className="block truncate font-medium text-foreground">{j.full_name}</span>
                          <span className="block truncate text-[11.5px] text-muted-foreground"><span className="num">{j.emp_code}</span> · {j.designation}</span>
                        </span>
                      </button>
                    )
                  },
                },
                { key: 'department', label: 'Department', className: 'hidden md:table-cell' },
                {
                  key: 'doj',
                  label: 'Joining',
                  render: (j) => (
                    <div className="whitespace-nowrap">
                      <div className="num">{fmtDate(j.date_of_joining)}</div>
                      <div className="text-[11.5px] text-muted-foreground">{relDay(j.date_of_joining, today)}</div>
                    </div>
                  ),
                },
                {
                  key: 'progress',
                  label: 'Checklist',
                  render: (j) => (
                    <div className="flex items-center gap-2">
                      <Progress value={j.pct} tone={j.pct >= 100 ? 'success' : 'info'} className="w-16" />
                      <span className="num text-xs text-muted-foreground">{j.done}/{j.tasks}</span>
                    </div>
                  ),
                },
                { key: 'overdue', label: 'Overdue', className: 'hidden sm:table-cell', render: (j) => (j.overdue ? <Badge tone="danger">{j.overdue} overdue</Badge> : <span className="text-soft">—</span>) },
                { key: 'status', label: 'Status', render: (j) => <StatusBadge s={j.status} /> },
              ]}
            />
          </Card>

          <div className="xl:sticky xl:top-4 xl:col-span-2">
            {sel ? (
              <Card title={sel.full_name} icon={<ClipboardCheck />} description={`${sel.emp_code} · ${sel.designation} · ${sel.department}`} action={<StatusBadge s={sel.status} />}>
                <div className="mb-1.5 flex items-center justify-between gap-3 text-xs text-muted-foreground">
                  <span>Joins <span className="num">{fmtDate(sel.date_of_joining)}</span> · {relDay(sel.date_of_joining, today)}</span>
                  <span className="num">{sel.done}/{sel.tasks} done</span>
                </div>
                <Progress value={sel.pct} tone={sel.pct >= 100 ? 'success' : 'info'} />
                <ul className="mt-2 divide-y divide-border">
                  {sel.checklist.map((t: any) => {
                    const fin = isDone(t.status)
                    return (
                      <li key={t.id} className="flex items-center gap-3 py-2.5">
                        <span aria-hidden className={cx('grid size-7 shrink-0 place-items-center rounded-[8px] [&>svg]:size-3.5', fin ? 'bg-success/10 text-success' : t.category === 'IT_ASSET' ? 'bg-info/10 text-info' : 'bg-muted text-muted-foreground')}>
                          {fin ? <CheckCircle2 /> : t.category === 'IT_ASSET' ? <Laptop /> : <ClipboardCheck />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className={cx('truncate text-[13px]', fin ? 'text-muted-foreground line-through' : 'text-foreground')}>{t.title}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] text-muted-foreground">
                            <span>{title(t.category)} · {team(t.owner_team)} · due <span className="num">{fmtDate(t.due_date)}</span></span>
                            {isOverdue(t, today) && <Badge tone="danger">Overdue</Badge>}
                          </div>
                        </div>
                        <select aria-label={`Status for ${t.title}`} className="field !h-8 !w-[124px] !px-2 !text-xs" value={t.status} disabled={busyTask === t.id} onChange={(e) => setTask(t, e.target.value)}>
                          {TASK_STATUSES.map((s) => <option key={s} value={s}>{title(s)}</option>)}
                        </select>
                      </li>
                    )
                  })}
                </ul>
                {sel.checklist.some((t: any) => t.category === 'IT_ASSET' && t.status === 'PENDING') && (
                  <p className="mt-2 flex items-start gap-1.5 text-[11.5px] text-muted-foreground">
                    <Laptop aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                    <span>Moving the laptop task to <b className="font-medium text-foreground">In progress</b> auto-allocates the newest available laptop.</span>
                  </p>
                )}
              </Card>
            ) : (
              <Card>
                <Empty icon={<ClipboardCheck />} title="No joiner selected" hint="No joiners match this view." />
              </Card>
            )}
          </div>
        </div>
      )}

      {byTeam.length > 0 && (
        <Card
          title="Checklist load by owner team"
          description="Every joiner task in the window, split by the team that owns it"
          icon={<Workflow />}
          action={
            <div className="flex items-center gap-3 text-[11.5px] text-muted-foreground">
              <span className="flex items-center gap-1.5"><Dot color={toneColor('success')} />Done</span>
              <span className="flex items-center gap-1.5"><Dot color={toneColor('info')} />Open</span>
              <span className="flex items-center gap-1.5"><Dot color={toneColor('danger')} />Overdue</span>
            </div>
          }
        >
          <div style={{ height: 40 + byTeam.length * 34 }}>
            <ResponsiveContainer>
              <BarChart data={byTeam} layout="vertical" margin={{ left: 0, right: 12, top: 0, bottom: 0 }} barSize={14}>
                <CartesianGrid stroke={gridStroke} horizontal={false} strokeDasharray="3 3" />
                <XAxis type="number" allowDecimals={false} tick={tick} axisLine={false} tickLine={false} />
                <YAxis type="category" dataKey="team" tick={tick} axisLine={false} tickLine={false} width={80} />
                <Tooltip {...tip} />
                <Bar dataKey="done" name="Done" stackId="t" fill={toneColor('success')} />
                <Bar dataKey="open" name="Open" stackId="t" fill={toneColor('info')} />
                <Bar dataKey="overdue" name="Overdue" stackId="t" fill={toneColor('danger')} radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}
    </div>
  )
}

/* ---------------- offboarding ---------------- */
function Offboarding({ list, reload, toolbar, today }: { list: any[]; reload: () => void; toolbar: ReactNode; today: string }) {
  const [filter, setFilter] = useState<CaseFilter>('all')
  const [openId, setOpenId] = useState<number | null>(null)
  const match: Record<CaseFilter, (c: any) => boolean> = { all: () => true, open: (c) => c.status !== 'CLOSED', fnf: (c) => c.status === 'FNF_PENDING', closed: (c) => c.status === 'CLOSED' }
  const shown = list.filter(match[filter])
  const open = list.find((c) => c.id === openId) ?? null
  const pipeline = CASE_STATUSES.map((s) => ({ name: CASE_LABEL[s], n: list.filter((c) => c.status === s).length, fill: toneColor(statusTone(s)) }))
  const interviews: any[] = list.map((c) => c.exit_interview).filter((x) => x?.primary_reason)
  const reasons = Object.entries(interviews.reduce<Record<string, number>>((a, x) => ({ ...a, [x.primary_reason]: (a[x.primary_reason] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1])
  const avgRating = interviews.length ? interviews.reduce((a, x) => a + n(x.overall_rating), 0) / interviews.length : 0
  const rehire = interviews.filter((x) => x.rehire_eligible).length

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {toolbar}
        <Tabs<CaseFilter>
          tabs={[
            { id: 'all', label: <>All <Count v={list.length} /></> },
            { id: 'open', label: <>Open <Count v={list.filter(match.open).length} /></> },
            { id: 'fnf', label: <>FnF pending <Count v={list.filter(match.fnf).length} /></> },
            { id: 'closed', label: <>Closed <Count v={list.filter(match.closed).length} /></> },
          ]}
          value={filter}
          onChange={setFilter}
        />
      </div>
      <div className="grid items-start gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="Exit cases" description="Ordered by last working day · open a case for clearances, exit interview and FnF">
          <Table
            rows={shown}
            onRowClick={(c) => setOpenId(c.id)}
            empty={list.length ? 'No cases in this view' : 'No exit cases yet. Use “Initiate exit” to start one.'}
            columns={[
              {
                key: 'emp',
                label: 'Employee',
                render: (c) => (
                  <button type="button" aria-label={`Open exit case for ${c.full_name}`} onClick={() => setOpenId(c.id)} className="flex min-w-0 items-center gap-2.5 rounded-[6px] text-left">
                    <Avatar name={c.full_name} size={28} />
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-foreground">{c.full_name}</span>
                      <span className="block truncate text-[11.5px] text-muted-foreground"><span className="num">{c.emp_code}</span> · {c.designation}</span>
                    </span>
                  </button>
                ),
              },
              { key: 'department', label: 'Department', className: 'hidden md:table-cell' },
              {
                key: 'lwd',
                label: 'Last working day',
                render: (c) => (
                  <div className="whitespace-nowrap">
                    <div className="num">{fmtDate(c.last_working_day)}</div>
                    <div className="text-[11.5px] text-muted-foreground">{relDay(c.last_working_day, today)}</div>
                  </div>
                ),
              },
              { key: 'reason', label: 'Reason', className: 'hidden max-w-[200px] lg:table-cell', render: (c) => <span title={c.reason} className="line-clamp-1 text-xs text-muted-foreground">{c.reason}</span> },
              {
                key: 'clr',
                label: 'Clearance',
                render: (c) => (
                  <span className="flex items-center gap-2" title={CLEARANCES.map((x) => `${x.l}: ${c.clearance?.[x.k] ? 'cleared' : 'pending'}`).join('\n')}>
                    <span className="flex gap-0.5" aria-hidden>
                      {CLEARANCES.map((x) => <i key={x.k} className={cx('size-1.5 rounded-full', c.clearance?.[x.k] ? 'bg-success' : 'bg-border-strong')} />)}
                    </span>
                    <span className="num text-xs text-muted-foreground">{clearedCount(c)}/{CLEARANCES.length}</span>
                  </span>
                ),
              },
              { key: 'fnf', label: 'FnF', className: 'text-right', render: (c) => (c.fnf_amount != null ? <span className="num">{inr(c.fnf_amount)}</span> : <span className="text-soft">—</span>) },
              { key: 'status', label: 'Status', render: (c) => <StatusBadge s={c.status} /> },
            ]}
          />
        </Card>

        <div className="space-y-4">
          <Card title="Exit pipeline" description="Cases at each stage" icon={<Workflow />}>
            <div className="h-[180px]">
              <ResponsiveContainer>
                <BarChart data={pipeline} margin={{ left: -20, right: 4, top: 4, bottom: 0 }}>
                  <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="name" tick={tick} axisLine={false} tickLine={false} interval={0} />
                  <YAxis allowDecimals={false} tick={tick} axisLine={false} tickLine={false} width={44} />
                  <Tooltip {...tip} />
                  <Bar dataKey="n" name="Cases" radius={[4, 4, 0, 0]} maxBarSize={28}>
                    {pipeline.map((d) => <Cell key={d.name} fill={d.fill} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
          <Card
            title="Exit interview reasons"
            icon={<MessageSquare />}
            description={interviews.length ? `${interviews.length} recorded · avg experience ${avgRating.toFixed(1)}/5 · ${rehire} rehire-eligible` : 'From recorded exit interviews'}
          >
            {reasons.length ? (
              <ul className="space-y-2.5">
                {reasons.map(([r, k]) => (
                  <li key={r}>
                    <div className="mb-1 flex items-center justify-between gap-3 text-[12.5px]">
                      <span className="text-foreground">{r}</span>
                      <span className="num text-muted-foreground">{k}</span>
                    </div>
                    <Progress value={(100 * k) / interviews.length} tone="info" />
                  </li>
                ))}
              </ul>
            ) : (
              <Empty icon={<MessageSquare />} title="No exit interviews yet" hint="Record one from an exit case to see reasons here." />
            )}
          </Card>
        </div>
      </div>
      <CaseModal c={open} today={today} onClose={() => setOpenId(null)} onChanged={reload} />
    </div>
  )
}

function CaseModal({ c, today, onClose, onChanged }: { c: any; today: string; onClose: () => void; onChanged: () => void }) {
  const [iv, setIv] = useState<any>({})
  const [fnfIn, setFnfIn] = useState({ notice_shortfall_days: '0', asset_recovery: '0' })
  const [fnf, setFnf] = useState<any>(null)
  const patch = useAction(async (body: any, msg: string) => {
    await api(`/api/v1/admin/lifecycle/offboarding/${c.id}`, { method: 'PATCH', body }).catch(surface)
    toast(msg)
    onChanged()
  })
  const calc = useAction(async () => {
    const r = await api<any>(`/api/v1/admin/lifecycle/offboarding/${c.id}/fnf`, { body: { notice_shortfall_days: Number(fnfIn.notice_shortfall_days), asset_recovery: Number(fnfIn.asset_recovery) } }).catch(surface)
    setFnf(r)
    toast(`FnF computed: ${inr(r.net_settlement)}`)
    onChanged()
  })
  const { setError: setPatchError } = patch
  const { setError: setCalcError } = calc
  useEffect(() => {
    setIv(c?.exit_interview ?? { primary_reason: '', overall_rating: '3', would_recommend: 'yes', rehire_eligible: true, feedback: '' })
    setFnf(c?.fnf ?? null)
    setFnfIn({ notice_shortfall_days: '0', asset_recovery: '0' })
    setPatchError(null)
    setCalcError(null)
  }, [c?.id]) // reset only when a different case opens
  const clearance: Record<string, boolean> = c?.clearance ?? {}
  const allClear = clearedCount(c) === CLEARANCES.length
  const chart = useMemo(
    () =>
      fnf
        ? [
            { name: 'Pending salary', v: n(fnf.pending_salary) },
            { name: 'Leave encashment', v: n(fnf.leave_encashment) },
            { name: 'Gratuity', v: n(fnf.gratuity) },
            { name: 'Notice recovery', v: -n(fnf.notice_recovery) },
            { name: 'Asset recovery', v: -n(fnf.asset_recovery) },
            { name: 'Net settlement', v: n(fnf.net_settlement), net: true },
          ]
        : [],
    [fnf],
  )

  return (
    <Modal open={!!c} onClose={onClose} title={c ? `Exit · ${c.full_name} (${c.emp_code})` : ''} wide>
      {c && (
        <div className="space-y-4">
          <ErrorNote error={patch.error} />
          <div className="grid gap-4 md:grid-cols-2">
            <section className="panel-inset p-4">
              <div className="eyebrow mb-2">Case</div>
              <Row k="Department">{c.department}</Row>
              <Row k="Joined"><span className="num">{fmtDate(c.date_of_joining)}</span></Row>
              <Row k="Resigned"><span className="num">{fmtDate(c.resignation_date)}</span></Row>
              <Row k="Last working day"><span className="num">{fmtDate(c.last_working_day)}</span> <span className="text-xs text-muted-foreground">· {relDay(c.last_working_day, today)}</span></Row>
              <Row k="Reason">{c.reason}</Row>
              <div className="mt-3">
                <Field label="Case status">
                  <select className="field" value={c.status} disabled={patch.busy} onChange={(e) => patch.run({ status: e.target.value }, `Case moved to ${CASE_LABEL[e.target.value]}`)}>
                    {CASE_STATUSES.map((s) => (
                      <option key={s} value={s} disabled={s === 'CLOSED' && !allClear}>
                        {CASE_LABEL[s]}{s === 'CLOSED' && !allClear ? ' (needs all clearances)' : ''}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              {c.status === 'CLOSED' && <p className="mt-2 text-xs text-muted-foreground">Closed. The employee is EXITED and their login is disabled.</p>}
            </section>
            <section className="panel-inset p-4">
              <div className="mb-2 flex items-center justify-between gap-3">
                <span className="eyebrow">Clearances</span>
                <span className="num text-xs text-muted-foreground">{clearedCount(c)}/{CLEARANCES.length}</span>
              </div>
              {CLEARANCES.map((x) => (
                <label key={x.k} className="flex cursor-pointer items-center justify-between gap-3 border-b border-border py-2 text-[13px] last-of-type:border-b-0">
                  <span>{x.l}</span>
                  <span className="flex items-center gap-2">
                    <span className={cx('text-[11.5px]', clearance[x.k] ? 'text-success' : 'text-muted-foreground')}>{clearance[x.k] ? 'Cleared' : 'Pending'}</span>
                    <input
                      type="checkbox"
                      className="size-4 accent-success"
                      checked={!!clearance[x.k]}
                      disabled={patch.busy || c.status === 'CLOSED'}
                      onChange={(e) => patch.run({ clearance: { [x.k]: e.target.checked } }, `${x.l} ${e.target.checked ? 'cleared' : 'reopened'}`)}
                    />
                  </span>
                </label>
              ))}
              <Progress value={(100 * clearedCount(c)) / CLEARANCES.length} tone={allClear ? 'success' : 'warning'} className="mt-3" />
              {!allClear && c.status !== 'CLOSED' && <p className="mt-2 text-[11.5px] text-muted-foreground">All four clearances are required before the case can be closed.</p>}
            </section>
          </div>

          <form
            className="panel-inset space-y-3 p-4"
            onSubmit={(e) => {
              e.preventDefault()
              patch.run({ exit_interview: { ...iv, recorded_on: todayIST() } }, 'Exit interview saved')
            }}
          >
            <div className="eyebrow">Exit interview</div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Primary reason"><Select label="Primary reason" className="w-full" value={iv.primary_reason ?? ''} onChange={(v) => setIv({ ...iv, primary_reason: v })} placeholder="Choose…" options={EXIT_REASONS} /></Field>
              <Field label="Overall experience (1-5)"><Select label="Overall experience" className="w-full" value={String(iv.overall_rating ?? '3')} onChange={(v) => setIv({ ...iv, overall_rating: v })} options={['1', '2', '3', '4', '5']} /></Field>
              <Field label="Would recommend CGS?"><Select label="Would recommend" className="w-full" value={iv.would_recommend ?? 'yes'} onChange={(v) => setIv({ ...iv, would_recommend: v })} options={[{ value: 'yes', label: 'Yes' }, { value: 'maybe', label: 'Maybe' }, { value: 'no', label: 'No' }]} /></Field>
              <label className="flex items-center gap-2 self-end pb-2.5 text-[13px]">
                <input type="checkbox" className="size-4 accent-info" checked={!!iv.rehire_eligible} onChange={(e) => setIv({ ...iv, rehire_eligible: e.target.checked })} /> Eligible for rehire
              </label>
            </div>
            <Field label="Feedback"><textarea className="field !min-h-20" maxLength={2000} value={iv.feedback ?? ''} onChange={(e) => setIv({ ...iv, feedback: e.target.value })} placeholder="What could we have done better?" /></Field>
            <div className="flex items-center gap-3">
              <Button type="submit" size="sm" loading={patch.busy} disabled={!iv.primary_reason}>Save interview</Button>
              {c.exit_interview?.recorded_on && <span className="text-xs text-muted-foreground">Last saved <span className="num">{fmtDate(c.exit_interview.recorded_on)}</span></span>}
            </div>
          </form>

          <section className="panel-inset p-4">
            <div className="eyebrow mb-3 flex items-center gap-1.5"><Calculator aria-hidden className="size-3.5" /> Full & Final settlement</div>
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault()
                calc.run()
              }}
            >
              <Field label="Notice shortfall (days)"><input className="field num !w-40" type="number" min={0} max={90} value={fnfIn.notice_shortfall_days} onChange={(e) => setFnfIn({ ...fnfIn, notice_shortfall_days: e.target.value })} /></Field>
              <Field label="Asset recovery (₹)"><input className="field num !w-48" type="number" min={0} value={fnfIn.asset_recovery} onChange={(e) => setFnfIn({ ...fnfIn, asset_recovery: e.target.value })} /></Field>
              <Button type="submit" loading={calc.busy} icon={<Calculator />}>Compute FnF</Button>
            </form>
            <p className="mt-1.5 text-xs text-muted-foreground">Asset recovery 0 = auto: 30% of unreturned asset cost until IT clears.</p>
            {!!calc.error && <div className="mt-3"><ErrorNote error={calc.error} /></div>}
            {fnf ? (
              <div className="mt-4 grid gap-4 lg:grid-cols-5">
                <div className="h-64 lg:col-span-3">
                  <ResponsiveContainer>
                    <BarChart data={chart} margin={{ left: 0, right: 8, top: 4, bottom: 0 }}>
                      <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                      <XAxis dataKey="name" tick={{ ...tick, fontSize: 10 }} axisLine={false} tickLine={false} interval={0} />
                      <YAxis tick={tick} axisLine={false} tickLine={false} width={64} tickFormatter={(v) => `₹${Number(v).toLocaleString('en-IN', { notation: 'compact' })}`} />
                      <ReferenceLine y={0} stroke="var(--border-strong)" />
                      <Tooltip {...tip} formatter={(v: any) => inr(v)} />
                      <Bar dataKey="v" name="Amount" radius={[4, 4, 0, 0]} maxBarSize={40}>
                        {chart.map((d: any) => <Cell key={d.name} fill={toneColor(d.net ? 'info' : d.v >= 0 ? 'success' : 'danger')} />)}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="lg:col-span-2">
                  <Row k="Pending salary"><span className="num">{inr(fnf.pending_salary)}</span></Row>
                  <Row k={`Leave encashment (${n(fnf.el_balance)} EL)`}><span className="num">{inr(fnf.leave_encashment)}</span></Row>
                  <Row k={`Gratuity (${n(fnf.tenure_years)} yrs)`}>{n(fnf.gratuity) ? <span className="num">{inr(fnf.gratuity)}</span> : <span className="text-muted-foreground">Not eligible (&lt; 5 yrs)</span>}</Row>
                  <Row k="Notice recovery"><span className="num text-danger">−{inr(fnf.notice_recovery)}</span></Row>
                  <Row k="Asset recovery"><span className="num text-danger">−{inr(fnf.asset_recovery)}</span></Row>
                  <div className="mt-2 flex items-center justify-between border-t border-border pt-2 text-[15px] font-semibold">
                    <span>Net settlement</span>
                    <span className={cx('num', n(fnf.net_settlement) < 0 ? 'text-danger' : 'text-success')}>{inr(fnf.net_settlement)}</span>
                  </div>
                  {fnf.basic_monthly != null && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Basic <span className="num">{inr(fnf.basic_monthly)}</span>/month · gratuity = Basic × 15/26 × completed years (eligible after 5 years).
                      {fnf.exit_month_paid_by && <> Exit-month salary paid via {fnf.exit_month_paid_by === 'PAYROLL' ? 'payroll' : <>FnF (<span className="num">{n(fnf.pending_salary_days)}</span> days)</>}.</>}
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <p className="mt-3 text-sm text-muted-foreground">Not computed yet.</p>
            )}
          </section>
        </div>
      )}
    </Modal>
  )
}

function CreateExit({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const [emp, setEmp] = useState<EmpLite | null>(null)
  const [f, setF] = useState({ resignation_date: todayIST(), last_working_day: '', reason: '' })
  const save = useAction(async () => {
    await api('/api/v1/admin/lifecycle/offboarding', { body: { employee_id: emp!.id, ...f } }).catch(surface)
    toast(`${emp!.full_name} moved to NOTICE`)
    setEmp(null)
    setF({ resignation_date: todayIST(), last_working_day: '', reason: '' })
    onCreated()
  })
  return (
    <Modal open={open} onClose={onClose} title="Initiate exit">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          save.run()
        }}
      >
        <Field label="Employee"><EmployeePicker value={emp} onPick={setEmp} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Resignation date"><input className="field num" type="date" required value={f.resignation_date} onChange={(e) => setF({ ...f, resignation_date: e.target.value })} /></Field>
          <Field label="Last working day" hint="Standard notice: 60 days"><input className="field num" type="date" required min={f.resignation_date} value={f.last_working_day} onChange={(e) => setF({ ...f, last_working_day: e.target.value })} /></Field>
        </div>
        <Field label="Reason"><textarea className="field !min-h-20" required minLength={3} maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        <ErrorNote error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.busy} disabled={!emp}>Create exit case</Button>
        </div>
      </form>
    </Modal>
  )
}
