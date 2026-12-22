import { AlertTriangle, CheckCircle2, EyeOff, Lock, MessageSquareHeart, Plus, Save, Search, Star, Target, Trash2, TrendingUp } from 'lucide-react'
import { useEffect, useId, useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Avatar, Badge, Button, Card, Empty, ErrorNote, Field, Kpi, Modal, PageHeader, PageSkeleton, Progress, StatusBadge, Table, Tabs, statusTone, toast, toneColor, type Tone } from '../components/ui'
import { ApiError, api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { fmtDate, title } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { PALETTE, axisStyle, gridStroke, tooltipStyle } from '../lib/theme'
import { useDataChanged } from '../lib/useDataChanged'

type KR = { title: string; target: number; current: number; unit: string; weight: number }
const normKr = (k: any): KR => ({ title: String(k.title ?? ''), target: Number(k.target ?? 100), current: Number(k.current ?? 0), unit: k.unit ?? '%', weight: Number(k.weight ?? 33) })
const krPct = (k: KR) => Math.min(100, (100 * k.current) / (k.target || 100))
const TYPE_TONE: Record<string, Tone> = { MANAGER: 'primary', SELF: 'info', PEER: 'success' }
const fmtRating = (v: unknown) => (v == null ? '—' : Number(v).toFixed(1))
/** Same thresholds the API uses to derive OKR status (55 / 30). */
const progressTone = (p: number): Tone => (p >= 55 ? 'success' : p >= 30 ? 'warning' : 'danger')

export default function Performance() {
  const cycles = useApi<any[]>('/api/v1/okrs/cycles')
  const [cycleId, setCycleId] = useState<number | null>(null)
  const okrs = useApi<any>(cycleId ? `/api/v1/okrs?cycle_id=${cycleId}` : '/api/v1/okrs')
  const reviews = useApi<any[]>('/api/v1/okrs/reviews')
  const given = useApi<any[]>('/api/v1/okrs/reviews/given')
  const [adding, setAdding] = useState(false)
  const [view, setView] = useState<'received' | 'given'>('received')
  useDataChanged(() => {
    okrs.reload()
    reviews.reload()
    given.reload()
  })

  const active = (cycles.data ?? []).find((c) => c.status === 'ACTIVE')
  const shownCycle = (cycles.data ?? []).find((c) => c.id === (cycleId ?? okrs.data?.cycle_id))
  const editable = !!shownCycle && shownCycle.status === 'ACTIVE'

  const bars = useMemo(
    () => (okrs.data?.okrs ?? []).map((o: any) => ({ name: o.objective.length > 34 ? o.objective.slice(0, 32) + '…' : o.objective, progress: Number(o.progress), status: o.status })),
    [okrs.data],
  )
  // Average rating per cycle and review type (oldest -> newest); feeds the trend chart and the rating KPI.
  const trend = useMemo(() => {
    const byCycle = new Map<string, Record<string, number[]>>()
    ;[...(reviews.data ?? [])].reverse().forEach((r) => {
      const e = byCycle.get(r.cycle) ?? {}
      if (r.rating != null) (e[r.review_type] ??= []).push(Number(r.rating))
      byCycle.set(r.cycle, e)
    })
    const avg = (a?: number[]) => (a?.length ? Math.round((10 * a.reduce((x, y) => x + y, 0)) / a.length) / 10 : null)
    return [...byCycle].map(([cycle, r]) => ({ cycle, Manager: avg(r.MANAGER), Self: avg(r.SELF), Peer: avg(r.PEER) }))
  }, [reviews.data])

  if ((okrs.loading && !okrs.data) || (cycles.loading && !cycles.data)) return <PageSkeleton />
  const list: any[] = okrs.data?.okrs ?? []
  const wp = Number(okrs.data?.weighted_progress ?? 0)
  const count = (...s: string[]) => list.filter((o) => s.includes(o.status)).length
  const mgrRows = trend.filter((t) => t.Manager != null)
  const mgr = mgrRows.map((t) => t.Manager as number)
  const lastMgr = mgrRows[mgrRows.length - 1]
  const mgrDelta = mgr.length > 1 ? (100 * (mgr[mgr.length - 1] - mgr[mgr.length - 2])) / mgr[mgr.length - 2] : undefined
  const received = reviews.data ?? []
  const gave = given.data ?? []

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow={shownCycle ? `${shownCycle.name} · ${fmtDate(shownCycle.start_date)} – ${fmtDate(shownCycle.end_date)}` : undefined}
        title="Performance"
        description="Your OKRs, review history and 360° feedback. Peer feedback is anonymous."
        actions={
          <>
            <label className="sr-only" htmlFor="okr-cycle">OKR cycle</label>
            <select id="okr-cycle" className="field !w-auto" value={cycleId ?? okrs.data?.cycle_id ?? ''} onChange={(e) => setCycleId(Number(e.target.value))}>
              {(cycles.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name} · {c.status.toLowerCase()}</option>)}
            </select>
            {active && <Button onClick={() => setAdding(true)} icon={<Plus />}>Add OKR</Button>}
          </>
        }
      />
      <ErrorNote error={okrs.error || cycles.error} />
      {shownCycle && !editable && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-[10px] border border-border bg-panel px-3 py-2 text-[12.5px] text-muted-foreground">
          <Lock className="size-3.5 shrink-0" aria-hidden />
          <span>{shownCycle.name} is {shownCycle.status.toLowerCase()}, so its OKRs are read-only. Progress can only be updated in the active cycle.</span>
          {active && <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setCycleId(active.id)}>Open {active.name}</Button>}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Weighted progress" value={wp} format={(n) => `${n.toFixed(1)}%`} icon={<Target />} tone={progressTone(wp)} sub={`${list.length} objective${list.length === 1 ? '' : 's'} · by weight`} />
        <Kpi label="On track" value={count('ON_TRACK', 'DONE')} icon={<CheckCircle2 />} tone="success" sub={`${count('DONE')} done · of ${list.length}`} />
        <Kpi label="Needs attention" value={count('AT_RISK', 'OFF_TRACK')} icon={<AlertTriangle />} tone={count('AT_RISK', 'OFF_TRACK') ? 'warning' : 'neutral'} sub={`${count('AT_RISK')} at risk · ${count('OFF_TRACK')} off track`} />
        <Kpi
          label="Manager rating"
          value={lastMgr?.Manager ?? 0}
          format={(n) => (lastMgr ? n.toFixed(1) : '—')}
          icon={<Star />}
          tone="primary"
          sub={lastMgr ? `${lastMgr.cycle} · out of 5` : 'No manager review yet'}
          delta={mgrDelta}
          spark={mgr}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-5">
        <Card className="xl:col-span-3" title="Progress by objective" description="Weighted key-result progress, coloured by status" icon={<Target />}>
          {bars.length === 0 ? (
            <Empty icon={<Target />} title="No OKRs in this cycle" hint={editable ? 'Add your first objective for the active cycle.' : undefined} />
          ) : (
            <div style={{ height: Math.max(180, bars.length * 40 + 28) }}>
              <ResponsiveContainer>
                <BarChart data={bars} layout="vertical" margin={{ top: 4, right: 16, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke={gridStroke} horizontal={false} strokeDasharray="3 3" />
                  <XAxis type="number" domain={[0, 100]} tick={axisStyle} axisLine={false} tickLine={false} unit="%" />
                  <YAxis type="category" dataKey="name" width={190} tick={axisStyle} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--surface-hover)' }} formatter={(v: any, _n: any, item: any) => [`${v}% · ${title(item?.payload?.status)}`, 'Progress']} />
                  <Bar dataKey="progress" radius={[0, 4, 4, 0]} barSize={16}>
                    {bars.map((b: any, i: number) => <Cell key={i} fill={toneColor(statusTone(b.status))} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>
        <Card className="xl:col-span-2" title="Rating trend" description="Average rating per cycle, 1–5" icon={<TrendingUp />}>
          {trend.length === 0 ? (
            <Empty icon={<TrendingUp />} title="No ratings yet" hint="Manager, self and anonymous peer ratings appear here each cycle." />
          ) : (
            <div className="h-60">
              <ResponsiveContainer>
                <LineChart data={trend} margin={{ top: 8, right: 12, left: -20, bottom: 0 }}>
                  <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="cycle" tick={axisStyle} axisLine={false} tickLine={false} />
                  <YAxis domain={[1, 5]} ticks={[1, 2, 3, 4, 5]} tick={axisStyle} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: 12 }} iconType="circle" iconSize={8} />
                  <Line dataKey="Manager" stroke={PALETTE[0]} strokeWidth={2} dot={{ r: 3 }} connectNulls />
                  <Line dataKey="Self" stroke={PALETTE[1]} strokeWidth={2} strokeDasharray="5 3" dot={{ r: 3 }} connectNulls />
                  <Line dataKey="Peer" name="Peer (anonymous)" stroke={PALETTE[2]} strokeWidth={2} dot={{ r: 3 }} connectNulls />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>
      </div>

      {list.length > 0 && (
        <section aria-labelledby="okr-list" className="space-y-3">
          <h2 id="okr-list" className="eyebrow">Objectives · <span className="num">{list.length}</span></h2>
          <div className="grid gap-4 lg:grid-cols-2">
            {list.map((o) => (
              <OkrCard
                key={o.id}
                okr={o}
                editable={editable}
                onSaved={okrs.reload}
                onClosed={() => {
                  cycles.reload()
                  okrs.reload()
                }}
              />
            ))}
          </div>
        </section>
      )}

      <div className="grid gap-4 xl:grid-cols-5">
        <Card
          className="xl:col-span-3"
          title="Reviews"
          icon={<MessageSquareHeart />}
          description={view === 'received' ? 'Manager, self and peer reviews you received. Peer reviewers stay anonymous.' : 'Feedback you shared with colleagues. Peers see it as “Anonymous peer”.'}
          action={
            <Tabs
              tabs={[
                { id: 'received', label: <>Received <span className="num text-soft">{received.length}</span></> },
                { id: 'given', label: <>Given <span className="num text-soft">{gave.length}</span></> },
              ]}
              value={view}
              onChange={setView}
            />
          }
        >
          {view === 'received' ? (
            <>
              <ErrorNote error={reviews.error} />
              <Table
                empty="No reviews yet. They appear here each cycle."
                rows={received}
                columns={[
                  { key: 'cycle', label: 'Cycle', className: 'whitespace-nowrap' },
                  { key: 'review_type', label: 'Type', render: (r) => <Badge tone={TYPE_TONE[r.review_type] ?? 'neutral'}>{title(r.review_type)}</Badge> },
                  {
                    key: 'reviewer',
                    label: 'From',
                    className: 'whitespace-nowrap',
                    render: (r) =>
                      r.review_type === 'PEER' ? (
                        <span className="inline-flex items-center gap-1.5 text-muted-foreground"><EyeOff className="size-3.5" aria-hidden />Anonymous peer</span>
                      ) : (
                        <span className="inline-flex items-center gap-2"><Avatar name={r.reviewer} size={22} />{r.reviewer}</span>
                      ),
                  },
                  {
                    key: 'rating',
                    label: 'Rating',
                    render: (r) => (
                      <div className="whitespace-nowrap">
                        <RatingCell v={r.rating} />
                        {r.increment_recommendation != null && <div className="num text-[11px] text-muted-foreground">Increment {Number(r.increment_recommendation)}%</div>}
                      </div>
                    ),
                  },
                  { key: 'feedback', label: 'Feedback', render: (r) => <FeedbackText r={r} /> },
                ]}
              />
            </>
          ) : (
            <>
              <ErrorNote error={given.error} />
              <Table
                empty="You haven't shared feedback yet."
                rows={gave}
                columns={[
                  { key: 'cycle', label: 'Cycle', className: 'whitespace-nowrap' },
                  { key: 'employee', label: 'Colleague', className: 'whitespace-nowrap', render: (r) => <span className="inline-flex items-center gap-2"><Avatar name={r.employee} size={22} />{r.employee}</span> },
                  {
                    key: 'review_type',
                    label: 'Type',
                    render: (r) => (
                      <Badge tone={TYPE_TONE[r.review_type] ?? 'neutral'}>
                        {r.review_type === 'PEER' && <EyeOff aria-hidden />}
                        {r.review_type === 'PEER' ? 'Peer · anonymous' : title(r.review_type)}
                      </Badge>
                    ),
                  },
                  { key: 'rating', label: 'Rating', render: (r) => <RatingCell v={r.rating} /> },
                  { key: 'feedback', label: 'Feedback', render: (r) => <FeedbackText r={r} /> },
                ]}
              />
            </>
          )}
        </Card>
        <FeedbackForm
          activeCycleId={active?.id}
          reviews={received}
          onDone={() => {
            reviews.reload()
            given.reload()
          }}
        />
      </div>

      <AddOkrModal
        open={adding}
        cycleName={active?.name}
        onClose={() => setAdding(false)}
        onDone={() => {
          setCycleId(active?.id ?? null)
          okrs.reload()
        }}
      />
    </div>
  )
}

function RatingCell({ v }: { v: unknown }) {
  return (
    <span className="num inline-flex items-center gap-1 font-medium text-foreground">
      <Star className="size-3.5 fill-current text-warning" aria-hidden />
      {fmtRating(v)}
      <span className="sr-only"> out of 5</span>
    </span>
  )
}

function FeedbackText({ r }: { r: any }) {
  if (!r.strengths && !r.improvements && !r.comments) return <span className="text-soft">—</span>
  return (
    <div className="min-w-[240px] max-w-[440px] space-y-0.5 whitespace-normal py-2 text-[12.5px] leading-snug text-medium">
      {r.strengths && <p><span className="font-medium text-foreground">Strengths: </span>{r.strengths}</p>}
      {r.improvements && <p><span className="font-medium text-foreground">Grow: </span>{r.improvements}</p>}
      {r.comments && <p className="text-muted-foreground">{r.comments}</p>}
    </div>
  )
}

function OkrCard({ okr, editable, onSaved, onClosed }: { okr: any; editable: boolean; onSaved: () => void; onClosed: () => void }) {
  const original = useMemo(() => (okr.key_results ?? []).map(normKr), [okr.key_results])
  const [krs, setKrs] = useState<KR[]>(original)
  useEffect(() => setKrs(original), [original])
  const dirty = krs.some((k, i) => k.current !== original[i]?.current)
  const tw = krs.reduce((a, k) => a + k.weight, 0) || 1
  const preview = Math.round((10 * krs.reduce((a, k) => a + krPct(k) * k.weight, 0)) / tw) / 10
  const shown = dirty ? preview : Number(okr.progress)

  const save = useAction(async () => {
    try {
      const res = await api(`/api/v1/okrs/${okr.id}`, { method: 'PATCH', body: { key_results: krs } })
      toast(`OKR updated · ${Number(res.progress)}% · ${res.status.replace('_', ' ').toLowerCase()}`)
      onSaved()
    } catch (e) {
      // The API only accepts edits in the ACTIVE cycle (404 otherwise): refresh so the page turns read-only.
      if (e instanceof ApiError && e.status === 404) {
        toast('This cycle is closed, so the OKR is read-only now', 'warning')
        onClosed()
      }
      throw e
    }
  })

  return (
    <Card
      title={<span className="line-clamp-2">{okr.objective}</span>}
      description={<>Weight <span className="num">{okr.weight}%</span> · Due {fmtDate(okr.due_date)}</>}
      action={<StatusBadge s={okr.status} />}
    >
      <div className="flex items-center gap-3">
        <Progress className="flex-1" value={shown} tone={statusTone(okr.status)} />
        <span className="num text-[13px] font-semibold text-foreground">{shown}%</span>
        {dirty && <Badge tone="warning">Unsaved</Badge>}
      </div>
      <ul className="mt-3 divide-y divide-border border-t border-border">
        {krs.map((k, i) => (
          <li key={i} className="py-2.5">
            <div className="mb-1.5 flex items-start justify-between gap-2 text-[13px]">
              <span className="text-foreground">{k.title}</span>
              <span className="num shrink-0 text-[11px] text-soft">w {k.weight}</span>
            </div>
            <div className="flex items-center gap-3">
              <Progress className="flex-1" value={krPct(k)} tone="info" />
              {editable ? (
                <span className="flex items-center gap-1.5 text-xs">
                  <input
                    type="number"
                    aria-label={`Current value for ${k.title}`}
                    className="field num !h-7 !w-20 !px-2 text-right"
                    min={0}
                    step="any"
                    value={k.current}
                    onChange={(e) => setKrs((x) => x.map((y, j) => (j === i ? { ...y, current: Math.max(0, Number(e.target.value)) } : y)))}
                  />
                  <span className="num whitespace-nowrap text-muted-foreground">/ {k.target} {k.unit}</span>
                </span>
              ) : (
                <span className="num whitespace-nowrap text-xs text-muted-foreground">{k.current} / {k.target} {k.unit}</span>
              )}
            </div>
          </li>
        ))}
      </ul>
      {editable && (
        <div className="mt-2 flex items-center gap-2">
          <Button size="sm" loading={save.busy} disabled={!dirty} onClick={() => save.run()} icon={<Save />}>Save progress</Button>
          {dirty && <Button size="sm" variant="subtle" onClick={() => setKrs(original)}>Reset</Button>}
        </div>
      )}
      <div className="mt-2"><ErrorNote error={save.error} /></div>
    </Card>
  )
}

function AddOkrModal({ open, cycleName, onClose, onDone }: { open: boolean; cycleName?: string; onClose: () => void; onDone: () => void }) {
  const blank = (): KR => ({ title: '', target: 100, current: 0, unit: '%', weight: 50 })
  const [objective, setObjective] = useState('')
  const [weight, setWeight] = useState(25)
  const [krs, setKrs] = useState<KR[]>([blank()])
  useEffect(() => {
    if (open) {
      setObjective('')
      setWeight(25)
      setKrs([blank()])
    }
  }, [open])
  const valid = objective.trim().length >= 5 && krs.every((k) => k.title.trim() && k.target > 0 && k.weight >= 1 && k.weight <= 100)

  const submit = useAction(async () => {
    await api('/api/v1/okrs', { body: { objective: objective.trim(), weight, key_results: krs.map((k) => ({ ...k, title: k.title.trim() })) } })
    toast('Objective added')
    onDone()
    onClose()
  })
  const patch = (i: number, p: Partial<KR>) => setKrs((x) => x.map((k, j) => (j === i ? { ...k, ...p } : k)))

  return (
    <Modal open={open} onClose={onClose} title={cycleName ? `Add objective · ${cycleName}` : 'Add objective'} wide>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) submit.run()
        }}
      >
        <div className="grid gap-3 sm:grid-cols-4">
          <div className="sm:col-span-3">
            <Field label="Objective">
              <input className="field" required minLength={5} maxLength={300} value={objective} onChange={(e) => setObjective(e.target.value)} placeholder="e.g. Cut p95 API latency for the payroll service" />
            </Field>
          </div>
          <Field label="Weight %">
            <input type="number" className="field num" min={1} max={100} value={weight} onChange={(e) => setWeight(Math.min(100, Math.max(1, Number(e.target.value))))} />
          </Field>
        </div>
        <div className="space-y-2">
          <div className="eyebrow">Key results · <span className="num">{krs.length}/5</span></div>
          <div className="hidden gap-2 px-3 text-[11px] font-medium text-soft sm:grid sm:grid-cols-12" aria-hidden>
            <span className="sm:col-span-5">Key result</span>
            <span className="sm:col-span-2">Target</span>
            <span className="sm:col-span-2">Unit</span>
            <span className="sm:col-span-2">Weight</span>
          </div>
          {krs.map((k, i) => (
            <div key={i} className="panel-inset grid gap-2 p-2.5 sm:grid-cols-12">
              <input aria-label={`Key result ${i + 1} title`} className="field sm:col-span-5" required maxLength={200} placeholder="Key result" value={k.title} onChange={(e) => patch(i, { title: e.target.value })} />
              <input aria-label={`Key result ${i + 1} target`} type="number" className="field num sm:col-span-2" min={0} step="any" value={k.target} onChange={(e) => patch(i, { target: Number(e.target.value) })} />
              <input aria-label={`Key result ${i + 1} unit`} className="field sm:col-span-2" maxLength={12} value={k.unit} onChange={(e) => patch(i, { unit: e.target.value })} />
              <input aria-label={`Key result ${i + 1} weight`} type="number" className="field num sm:col-span-2" min={1} max={100} value={k.weight} onChange={(e) => patch(i, { weight: Number(e.target.value) })} />
              <button
                type="button"
                aria-label={`Remove key result ${i + 1}`}
                title="Remove key result"
                disabled={krs.length === 1}
                onClick={() => setKrs((x) => x.filter((_, j) => j !== i))}
                className="grid h-9 place-items-center rounded-[9px] text-muted-foreground transition-colors hover:bg-hover hover:text-danger disabled:cursor-not-allowed disabled:opacity-30 sm:col-span-1"
              >
                <Trash2 className="size-4" />
              </button>
            </div>
          ))}
        </div>
        <ErrorNote error={submit.error} />
        <div className="flex flex-wrap justify-between gap-2 border-t border-border pt-4">
          <Button type="button" variant="ghost" disabled={krs.length >= 5} onClick={() => setKrs((x) => [...x, blank()])} icon={<Plus />}>Key result</Button>
          <Button type="submit" loading={submit.busy} disabled={!valid}>Create OKR</Button>
        </div>
      </form>
    </Modal>
  )
}

function FeedbackForm({ activeCycleId, reviews, onDone }: { activeCycleId?: number; reviews: any[]; onDone: () => void }) {
  const { user } = useAuth()
  const listId = useId()
  const [type, setType] = useState<'SELF' | 'PEER'>('SELF')
  const [peer, setPeer] = useState<any>(null)
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const [rating, setRating] = useState(4)
  const [strengths, setStrengths] = useState('')
  const [improvements, setImprovements] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 300)
    return () => clearTimeout(t)
  }, [q])
  const search = useApi<any>(type === 'PEER' && !peer && dq.length >= 2 ? `/api/v1/directory?q=${encodeURIComponent(dq)}&size=8` : null)

  const mySelf = reviews.find((r) => r.review_type === 'SELF' && r.cycle_id === activeCycleId)
  useEffect(() => {
    if (type === 'SELF' && mySelf) {
      setRating(Number(mySelf.rating ?? 4))
      setStrengths(mySelf.strengths ?? '')
      setImprovements(mySelf.improvements ?? '')
    } else {
      setRating(4)
      setStrengths('')
      setImprovements('')
    }
  }, [type, mySelf?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const submit = useAction(async () => {
    await api('/api/v1/okrs/reviews', { body: { employee_id: type === 'SELF' ? user!.employee_id : peer.id, review_type: type, rating, strengths: strengths.trim(), improvements: improvements.trim() } })
    toast(type === 'SELF' ? 'Self review saved' : `Anonymous feedback shared with ${peer.full_name}`)
    if (type === 'PEER') {
      setPeer(null)
      setQ('')
      setStrengths('')
      setImprovements('')
    }
    onDone()
  })
  const valid = !!activeCycleId && strengths.trim().length > 0 && improvements.trim().length > 0 && (type === 'SELF' || !!peer)
  const open = dq.length >= 2
  const matches = (search.data?.items ?? []).filter((p: any) => p.id !== user?.employee_id)

  return (
    <Card
      className="xl:col-span-2"
      title="Self review & 360° feedback"
      icon={<MessageSquareHeart />}
      description={type === 'PEER' ? 'Peer feedback is anonymous: your colleague sees it as from “Anonymous peer”.' : 'One self review per cycle; saving again updates it.'}
    >
      {!activeCycleId ? (
        <Empty icon={<Lock />} title="No active review cycle" hint="Reviews open when HR starts the next cycle." />
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            if (valid) submit.run()
          }}
        >
          <Tabs tabs={[{ id: 'SELF', label: 'Self review' }, { id: 'PEER', label: 'Peer feedback' }]} value={type} onChange={setType} />
          {type === 'SELF' && mySelf && <p className="text-xs text-muted-foreground">You already submitted a self review this cycle. Saving updates it.</p>}
          {type === 'PEER' &&
            (peer ? (
              <div className="text-sm">
                <span className="mb-1.5 block text-[12.5px] font-medium text-medium">Colleague</span>
                <div className="panel-inset flex items-center gap-3 px-3 py-2">
                  <Avatar name={peer.full_name} size={32} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{peer.full_name}</div>
                    <div className="truncate text-xs text-muted-foreground">{peer.designation} · {peer.department}</div>
                  </div>
                  <Button type="button" size="sm" variant="subtle" onClick={() => setPeer(null)}>Change</Button>
                </div>
              </div>
            ) : (
              <Field label="Colleague">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-soft" aria-hidden />
                  <input
                    className="field !pl-9"
                    placeholder="Search name, code, skill…"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    role="combobox"
                    aria-autocomplete="list"
                    aria-expanded={open}
                    aria-controls={listId}
                  />
                  {open && (
                    <ul id={listId} className="surface absolute left-0 right-0 top-full z-20 mt-1 max-h-60 overflow-y-auto p-1 scrollbar-thin" role="listbox">
                      {search.loading && <li className="px-3 py-2 text-xs text-muted-foreground">Searching…</li>}
                      {matches.map((p: any) => (
                        <li key={p.id}>
                          <button type="button" role="option" aria-selected={false} onClick={() => setPeer(p)} className="flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[13px] transition-colors hover:bg-hover focus-visible:bg-hover">
                            <Avatar name={p.full_name} size={26} />
                            <span className="min-w-0">
                              <span className="block truncate text-foreground">{p.full_name}</span>
                              <span className="block truncate text-[11px] text-muted-foreground">{p.designation} · <span className="num">{p.emp_code}</span></span>
                            </span>
                          </button>
                        </li>
                      ))}
                      {!search.loading && matches.length === 0 && <li className="px-3 py-2 text-xs text-muted-foreground">No matches</li>}
                    </ul>
                  )}
                </div>
              </Field>
            ))}
          <Field label={`Rating · ${rating.toFixed(1)} / 5`}>
            <input type="range" min={1} max={5} step={0.5} value={rating} onChange={(e) => setRating(Number(e.target.value))} className="w-full" aria-valuetext={`${rating} out of 5`} />
          </Field>
          <Field label="Strengths">
            <textarea className="field min-h-20" required maxLength={2000} value={strengths} onChange={(e) => setStrengths(e.target.value)} placeholder={type === 'SELF' ? 'What went well this cycle?' : 'What does your colleague do brilliantly?'} />
          </Field>
          <Field label="Areas to improve">
            <textarea className="field min-h-20" required maxLength={2000} value={improvements} onChange={(e) => setImprovements(e.target.value)} placeholder="Specific, kind, actionable" />
          </Field>
          {type === 'PEER' && (
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
              <EyeOff className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>Your colleague is notified that new 360° feedback is available. Your name is never shown to them; you can find what you shared under Reviews → Given.</span>
            </p>
          )}
          <ErrorNote error={submit.error} />
          <Button type="submit" className="w-full" loading={submit.busy} disabled={!valid}>{type === 'SELF' ? 'Submit self review' : 'Share anonymously'}</Button>
        </form>
      )}
    </Card>
  )
}
