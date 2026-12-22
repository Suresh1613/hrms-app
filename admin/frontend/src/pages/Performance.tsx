import { Archive, Award, CalendarPlus, CalendarRange, ChartColumn, Play, Rows3, Sparkles, Star, Target, TrendingUp, Users } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useCopilot } from '../components/Copilot'
import { n, qs, Select } from '../components/kit'
import { Avatar, Badge, Button, Card, cx, Empty, ErrorNote, Field, Kpi, Modal, PageHeader, PageSkeleton, Progress, Table, Tabs, toast, type Tone, toneColor } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { axisStyle, gridStroke, PALETTE, RISK_COLORS, tooltipStyle } from '../lib/theme'

type CycleStatus = 'PLANNED' | 'ACTIVE' | 'CLOSED'
type Cycle = { id: number; name: string; start_date: string; end_date: string; status: CycleStatus }
type Transition = { cycle: Cycle; to: 'ACTIVE' | 'CLOSED' }

// Rating 1..5 -> danger .. success (status tokens; 2 uses the "High" risk hue between danger and warning).
const RATING_COLORS = [toneColor('danger'), RISK_COLORS.High, toneColor('warning'), toneColor('info'), toneColor('success')]
const RATING_COLOR = PALETTE[1]
const INCREMENT_COLOR = PALETTE[2]
// Tick text uses fill (a `stroke` in `tick` would outline the glyphs in Recharts 3).
const tick = { fill: axisStyle.stroke, fontSize: axisStyle.fontSize }
const tip = { contentStyle: tooltipStyle, cursor: { fill: 'var(--surface-hover)' }, itemStyle: { color: 'var(--foreground)' }, labelStyle: { color: 'var(--muted-foreground)' } }
const Dot = ({ color }: { color: string }) => <i aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: color }} />

/* StatusBadge maps CLOSED to success (green), which would read like ACTIVE here - cycles get their own tones. */
const CYCLE_TONE: Record<CycleStatus, Tone> = { ACTIVE: 'success', PLANNED: 'info', CLOSED: 'neutral' }
function CycleBadge({ s }: { s: CycleStatus }) {
  const t = CYCLE_TONE[s] ?? 'neutral'
  return (
    <Badge tone={t}>
      <span className="size-1.5 rounded-full" style={{ background: toneColor(t) }} />
      {s.charAt(0) + s.slice(1).toLowerCase()}
    </Badge>
  )
}

const days = (c: Cycle) => Math.round((Date.parse(c.end_date) - Date.parse(c.start_date)) / 86_400_000) + 1

function LifecycleAction({ c, onPick }: { c: Cycle; onPick: (t: Transition) => void }) {
  if (c.status === 'PLANNED')
    return <Button size="sm" variant="ghost" icon={<Play />} aria-label={`Activate ${c.name}`} onClick={() => onPick({ cycle: c, to: 'ACTIVE' })}>Activate</Button>
  if (c.status === 'ACTIVE')
    return <Button size="sm" variant="outline" icon={<Archive />} aria-label={`Close ${c.name}`} onClick={() => onPick({ cycle: c, to: 'CLOSED' })}>Close</Button>
  return null
}

export default function Performance() {
  const [cycle, setCycle] = useState('')
  const p = useApi<any>(`/api/v1/admin/performance${qs({ cycle_id: cycle })}`)
  const [creating, setCreating] = useState(false)
  const [transition, setTransition] = useState<Transition | null>(null)
  const [deptView, setDeptView] = useState<'chart' | 'table'>('chart')
  const copilot = useCopilot()

  // Copilot actions broadcast this after executing; refresh the calibration view.
  const { reload } = p
  useEffect(() => {
    const h = () => reload()
    window.addEventListener('cgs:data-changed', h)
    return () => window.removeEventListener('cgs:data-changed', h)
  }, [reload])

  const cycles: Cycle[] = p.data?.cycles ?? []
  const cid = String(p.data?.cycle_id ?? '')
  const cur = cycles.find((c) => String(c.id) === cid)
  const active = cycles.find((c) => c.status === 'ACTIVE')

  const dist = useMemo(() => (p.data?.rating_distribution ?? []).map((r: any) => ({ rating: n(r.rating).toFixed(1), n: n(r.n), r: n(r.rating) })), [p.data])
  const reviews = dist.reduce((a: number, d: any) => a + d.n, 0)
  const avg = reviews ? dist.reduce((a: number, d: any) => a + d.r * d.n, 0) / reviews : 0
  const dept = useMemo(() => (p.data?.by_department ?? []).map((d: any) => ({ name: d.department, rating: n(d.avg_rating), inc: n(d.avg_increment), reviews: n(d.reviews) })), [p.data])
  const deptReviews = dept.reduce((a: number, d: any) => a + d.reviews, 0)
  const avgInc = deptReviews ? dept.reduce((a: number, d: any) => a + d.inc * d.reviews, 0) / deptReviews : 0
  const okr = useMemo(
    () => (p.data?.okr_progress ?? []).map((d: any) => ({ name: d.department, progress: n(d.avg_progress), at_risk: n(d.at_risk) })).sort((a: any, b: any) => b.progress - a.progress),
    [p.data],
  )
  const atRisk = okr.reduce((a: number, d: any) => a + d.at_risk, 0)
  const top: any[] = p.data?.top_performers ?? []
  const pct = (v: number) => (reviews ? Math.round((100 * v) / reviews) : 0)

  if (p.loading && !p.data) return <PageSkeleton />
  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="People"
        title="Performance & OKRs"
        description="Manager-review calibration, department benchmarks, live OKR progress and increment recommendations."
        actions={
          <>
            <Select label="Review cycle" value={cid} onChange={setCycle} options={cycles.map((c) => ({ value: String(c.id), label: `${c.name} · ${c.status.charAt(0)}${c.status.slice(1).toLowerCase()}` }))} />
            <Button icon={<CalendarPlus />} onClick={() => setCreating(true)}>New cycle</Button>
          </>
        }
      />
      <ErrorNote error={p.error} />

      {cur && (
        <div className="surface-sm flex flex-wrap items-center gap-x-4 gap-y-2 px-3.5 py-2.5 text-[13px]">
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <CalendarRange className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="text-muted-foreground">Viewing</span>
            <span className="font-medium text-foreground">{cur.name}</span>
            <span className="num text-muted-foreground">{fmtDate(cur.start_date)} → {fmtDate(cur.end_date)}</span>
            <CycleBadge s={cur.status} />
          </span>
          <span aria-hidden className="hidden h-4 w-px bg-border sm:block" />
          <span className="text-muted-foreground">
            Active OKR cycle: <span className="font-medium text-foreground">{active ? active.name : 'none'}</span>
          </span>
          <div className="ml-auto"><LifecycleAction c={cur} onPick={setTransition} /></div>
        </div>
      )}

      <div className={cx('space-y-4 transition-opacity', p.loading && 'opacity-60')} aria-busy={p.loading}>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Kpi label="Manager reviews" value={reviews} icon={<Star />} tone="info" sub={cur ? `Rating spread · ${cur.name}` : 'In selected cycle'} spark={dist.map((d: any) => d.n)} />
          <Kpi label="Average rating" value={avg} format={(v) => v.toFixed(2)} icon={<Award />} tone="success" sub="Out of 5.0 · manager reviews" />
          <Kpi label="Avg increment rec." value={avgInc} format={(v) => `${v.toFixed(1)}%`} icon={<TrendingUp />} tone="violet" sub="Weighted by review count" />
          <Kpi label="OKRs at risk" value={atRisk} icon={<Target />} tone="danger" sub={active ? `${active.name} · at risk + off track` : 'No active cycle'} />
        </div>

        <div className="grid gap-4 xl:grid-cols-3">
          <Card title="Rating distribution" description="Bell-curve check of manager ratings in the selected cycle.">
            {dist.length === 0 ? (
              <Empty icon={<Star />} title="No manager reviews in this cycle" hint="Ratings appear here once team leads submit manager reviews." />
            ) : (
              <>
                <div className="h-56">
                  <ResponsiveContainer>
                    <BarChart data={dist} margin={{ left: -18, right: 6, top: 6 }}>
                      <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                      <XAxis dataKey="rating" tick={tick} axisLine={false} tickLine={false} />
                      <YAxis allowDecimals={false} tick={tick} axisLine={false} tickLine={false} />
                      <Tooltip {...tip} labelFormatter={(l: any) => `Rating ${l}`} formatter={(v: any) => [`${v} employees (${pct(Number(v))}%)`, 'Reviews']} />
                      <Bar dataKey="n" name="Reviews" radius={[4, 4, 0, 0]} maxBarSize={40}>
                        {dist.map((d: any, i: number) => <Cell key={i} fill={RATING_COLORS[Math.min(4, Math.max(0, Math.round(d.r) - 1))]} />)}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <p className="mt-2 flex justify-between text-[11.5px] text-muted-foreground"><span>1.0 · needs improvement</span><span>5.0 · outstanding</span></p>
              </>
            )}
          </Card>

          <Card
            className="xl:col-span-2"
            title="Department calibration"
            description="Average manager rating and increment recommendation per department."
            action={<Tabs<'chart' | 'table'> value={deptView} onChange={setDeptView} tabs={[{ id: 'chart', label: <><ChartColumn className="size-3.5" aria-hidden />Chart</> }, { id: 'table', label: <><Rows3 className="size-3.5" aria-hidden />Table</> }]} />}
          >
            {dept.length === 0 ? (
              <Empty icon={<Users />} title="No reviews yet" hint="Department benchmarks need at least one manager review in this cycle." />
            ) : deptView === 'chart' ? (
              <>
                <div className="h-56">
                  <ResponsiveContainer>
                    <ComposedChart data={dept} margin={{ left: -12, right: 4, top: 6 }}>
                      <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                      <XAxis dataKey="name" tick={tick} axisLine={false} tickLine={false} interval={0} angle={-20} textAnchor="end" height={60} />
                      <YAxis yAxisId="l" domain={[0, 5]} tick={tick} axisLine={false} tickLine={false} />
                      <YAxis yAxisId="r" orientation="right" unit="%" tick={tick} axisLine={false} tickLine={false} />
                      <Tooltip {...tip} formatter={(v: any, name: any) => [name === 'Avg increment' ? `${Number(v).toFixed(1)}%` : Number(v).toFixed(2), name]} />
                      <Bar yAxisId="l" dataKey="rating" name="Avg rating" fill={RATING_COLOR} radius={[4, 4, 0, 0]} maxBarSize={36} />
                      <Line yAxisId="r" dataKey="inc" name="Avg increment" stroke={INCREMENT_COLOR} strokeWidth={2} dot={{ r: 3, fill: INCREMENT_COLOR, strokeWidth: 0 }} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-muted-foreground">
                  <span className="flex items-center gap-1.5"><Dot color={RATING_COLOR} />Avg rating (left axis, out of 5)</span>
                  <span className="flex items-center gap-1.5"><Dot color={INCREMENT_COLOR} />Avg increment % (right axis)</span>
                </div>
              </>
            ) : (
              <Table
                rows={dept}
                columns={[
                  { key: 'name', label: 'Department', render: (d) => <span className="font-medium">{d.name}</span> },
                  { key: 'reviews', label: 'Reviews', className: 'text-right', render: (d) => <span className="num">{d.reviews.toLocaleString('en-IN')}</span> },
                  { key: 'rating', label: 'Avg rating', className: 'text-right', render: (d) => <span className="num">{d.rating.toFixed(2)}</span> },
                  { key: 'inc', label: 'Avg increment', className: 'text-right', render: (d) => <span className="num">{d.inc.toFixed(1)}%</span> },
                ]}
              />
            )}
          </Card>
        </div>

        <div className="grid gap-4 xl:grid-cols-5">
          <Card
            className="xl:col-span-2"
            title="OKR progress by department"
            description={active ? `Active cycle · ${active.name} (${fmtDate(active.start_date)} → ${fmtDate(active.end_date)}). Not affected by the cycle selector.` : 'Always shows the active cycle, independent of the cycle selector.'}
            action={active && <CycleBadge s="ACTIVE" />}
          >
            {okr.length === 0 ? (
              <Empty icon={<Target />} title={active ? 'No OKRs in the active cycle' : 'No active OKR cycle'} hint={active ? 'Employees have not set objectives yet.' : 'Activate a planned cycle below to start tracking OKRs.'} />
            ) : (
              <ul className="space-y-3">
                {okr.map((d: any) => (
                  <li key={d.name}>
                    <div className="mb-1 flex items-center justify-between gap-2 text-[13px]">
                      <span className="truncate">{d.name}</span>
                      <span className="flex shrink-0 items-center gap-2">
                        {d.at_risk > 0 && <Badge tone="danger"><span className="num">{d.at_risk}</span> at risk</Badge>}
                        <span className="num font-medium text-foreground">{d.progress.toFixed(1)}%</span>
                      </span>
                    </div>
                    <Progress value={d.progress} tone={d.progress >= 60 ? 'success' : d.progress >= 40 ? 'info' : 'warning'} />
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card
            className="xl:col-span-3"
            title="Top performers & increment recommendations"
            description={cur ? `Top 20 manager ratings in ${cur.name}; peer average is from the same cycle.` : 'Top 20 manager ratings in the selected cycle.'}
          >
            <Table
              rows={top}
              empty="No reviews in this cycle"
              columns={[
                { key: 'rank', label: '#', className: 'w-8 text-soft', render: (t) => <span className="num">{top.indexOf(t) + 1}</span> },
                {
                  key: 'emp',
                  label: 'Employee',
                  render: (t) => (
                    <div className="flex items-center gap-2.5">
                      <Avatar name={t.full_name} size={28} />
                      <div className="min-w-0">
                        <div className="truncate font-medium text-foreground">{t.full_name}</div>
                        <div className="truncate text-xs text-muted-foreground"><span className="num">{t.emp_code}</span> · {t.department}</div>
                      </div>
                    </div>
                  ),
                },
                { key: 'rating', label: 'Manager', className: 'text-right', render: (t) => <span className="inline-flex items-center gap-1 font-medium"><Star className="size-3.5 fill-warning text-warning" aria-hidden /><span className="num">{n(t.rating).toFixed(1)}</span></span> },
                { key: 'peer_avg', label: 'Peer avg', className: 'text-right', render: (t) => <span className="num text-muted-foreground">{t.peer_avg != null ? n(t.peer_avg).toFixed(2) : '—'}</span> },
                { key: 'inc', label: 'Increment', className: 'text-right', render: (t) => <Badge tone="success"><span className="num">+{n(t.increment_recommendation)}%</span></Badge> },
                {
                  key: 'act',
                  label: <span className="sr-only">Actions</span>,
                  className: 'text-right',
                  render: (t) => (
                    <Button size="sm" variant="subtle" icon={<Sparkles />} aria-label={`Generate appraisal letter for ${t.full_name}`} onClick={() => copilot.ask(`Generate an appraisal letter for ${t.emp_code}`)}>
                      Appraisal letter
                    </Button>
                  ),
                },
              ]}
            />
          </Card>
        </div>
      </div>

      <Card
        title="Review cycles"
        description="Exactly one cycle is active at a time. Activating a planned cycle closes the current one; closed cycles cannot be reopened."
        icon={<CalendarRange />}
      >
        <Table
          rows={cycles}
          empty="No review cycles yet - create one to get started"
          columns={[
            {
              key: 'name',
              label: 'Cycle',
              render: (c: Cycle) => (
                <span className="flex items-center gap-2">
                  <span className="font-medium text-foreground">{c.name}</span>
                  {String(c.id) === cid && <Badge tone="neutral">Viewing</Badge>}
                </span>
              ),
            },
            { key: 'period', label: 'Period', render: (c: Cycle) => <span className="num text-muted-foreground">{fmtDate(c.start_date)} → {fmtDate(c.end_date)}</span> },
            { key: 'len', label: 'Length', className: 'text-right', render: (c: Cycle) => <span className="num">{days(c)} days</span> },
            { key: 'status', label: 'Status', render: (c: Cycle) => <CycleBadge s={c.status} /> },
            {
              key: 'act',
              label: <span className="sr-only">Actions</span>,
              className: 'text-right',
              render: (c: Cycle) => (
                <span className="inline-flex items-center justify-end gap-1.5">
                  {String(c.id) !== cid && <Button size="sm" variant="subtle" aria-label={`View ${c.name}`} onClick={() => setCycle(String(c.id))}>View</Button>}
                  <LifecycleAction c={c} onPick={setTransition} />
                </span>
              ),
            },
          ]}
        />
      </Card>

      <CreateCycle open={creating} onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); setCycle(String(id)); p.reload() }} />
      <ConfirmTransition t={transition} active={active} onClose={() => setTransition(null)} onDone={() => { setTransition(null); p.reload() }} />
    </div>
  )
}

function ConfirmTransition({ t: open, active, onClose, onDone }: { t: Transition | null; active?: Cycle; onClose: () => void; onDone: () => void }) {
  // Keep the last transition so the dialog content stays put during its exit animation.
  const [t, setT] = useState<Transition | null>(open)
  if (open && open !== t) setT(open)
  const save = useAction(async () => {
    if (!t) return
    const r = await api<{ cycle: Cycle; closed: { id: number; name: string }[] }>(`/api/v1/admin/performance/cycles/${t.cycle.id}`, { method: 'PATCH', body: { status: t.to } })
    const closed = (r.closed ?? []).map((c) => c.name).join(', ')
    toast(t.to === 'ACTIVE' ? `${r.cycle.name} is now active${closed ? ` · ${closed} closed` : ''}` : `${r.cycle.name} closed`)
    onDone()
  })
  const close = () => {
    save.setError(null)
    onClose()
  }
  const activating = t?.to === 'ACTIVE'
  const other = activating && active && active.id !== t?.cycle.id ? active : undefined
  return (
    <Modal open={!!open} onClose={close} title={activating ? 'Activate review cycle' : 'Close review cycle'}>
      {t && (
        <div className="space-y-4 text-[13px]">
          <div className="panel-inset flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
            <span>
              <span className="font-medium text-foreground">{t.cycle.name}</span>
              <span className="num ml-2 text-muted-foreground">{fmtDate(t.cycle.start_date)} → {fmtDate(t.cycle.end_date)}</span>
            </span>
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <CycleBadge s={t.cycle.status} /> <span aria-hidden>→</span> <span className="sr-only">becomes</span> <CycleBadge s={t.to} />
            </span>
          </div>
          <ul className="list-disc space-y-1.5 pl-5 text-muted-foreground marker:text-soft">
            {activating ? (
              <>
                {other ? (
                  <li><span className="font-medium text-foreground">{other.name}</span> is currently active and will be closed.</li>
                ) : (
                  <li>No cycle is active right now, so nothing else changes.</li>
                )}
                <li>OKR progress across the HRMS switches to <span className="font-medium text-foreground">{t.cycle.name}</span>.</li>
              </>
            ) : (
              <li>No cycle will be active until you activate a planned one; OKR progress will be empty until then.</li>
            )}
            <li>Closed cycles cannot be reopened. The change is recorded in the audit log.</li>
          </ul>
          <ErrorNote error={save.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
            <Button type="button" variant={activating ? 'primary' : 'danger'} icon={activating ? <Play /> : <Archive />} loading={save.busy} onClick={() => save.run()}>
              {activating ? 'Activate cycle' : 'Close cycle'}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  )
}

function CreateCycle({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: number) => void }) {
  const [f, setF] = useState({ name: '', start_date: '', end_date: '' })
  const save = useAction(async () => {
    const r = await api('/api/v1/admin/performance/cycles', { body: f })
    toast(`${r.name} created as planned`)
    setF({ name: '', start_date: '', end_date: '' })
    onCreated(r.id)
  })
  return (
    <Modal open={open} onClose={onClose} title="New OKR / review cycle">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.run() }}>
        <Field label="Name" hint="e.g. FY27 H1"><input className="field" required minLength={3} maxLength={40} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Start date"><input className="field" type="date" required value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value })} /></Field>
          <Field label="End date"><input className="field" type="date" required min={f.start_date || undefined} value={f.end_date} onChange={(e) => setF({ ...f, end_date: e.target.value })} /></Field>
        </div>
        <p className="text-xs text-muted-foreground">New cycles start as planned. Activate one from Review cycles when it begins.</p>
        <ErrorNote error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" loading={save.busy}>Create cycle</Button></div>
      </form>
    </Modal>
  )
}
