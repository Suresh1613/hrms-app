import { Briefcase, CalendarClock, FilePlus2, FileText, GripVertical, Handshake, Inbox, RefreshCw, Sparkles, Star, Trophy, Upload, UserPlus, Users, Video } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Bar, BarChart, CartesianGrid, Cell, PolarAngleAxis, RadialBar, RadialBarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Chips, EmployeePicker, istLocalToIso, n, Row, Select, type EmpLite } from '../components/kit'
import { AiBadge, Avatar, Badge, Button, Card, cx, Empty, ErrorNote, Field, Kpi, Modal, PageHeader, Skeleton, StatusBadge, Table, Tabs, toast, toneColor, type Tone } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate, fmtDateTime, inr, title } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { axisStyle, gridStroke, PALETTE, tooltipStyle } from '../lib/theme'

/* ---------------- constants & helpers ---------------- */
const STAGES = ['APPLIED', 'SCREENING', 'TECHNICAL', 'HR_ROUND', 'OFFER', 'HIRED', 'REJECTED']
const CLOSED_STAGES = ['HIRED', 'REJECTED']
/** Stage hues: status tokens + a calm palette hue (orange stays reserved for primary actions/focus). */
const STAGE_COLOR: Record<string, string> = {
  APPLIED: 'var(--text-soft)', SCREENING: toneColor('info'), TECHNICAL: toneColor('violet'), HR_ROUND: PALETTE[6],
  OFFER: toneColor('warning'), HIRED: toneColor('success'), REJECTED: toneColor('danger'),
}
const stageLabel = (s?: string | null) => (s === 'HR_ROUND' ? 'HR round' : title(s))
const ROUNDS = ['Technical 1', 'Technical 2', 'System design', 'Managerial', 'HR round']
type View = 'pipeline' | 'requisitions' | 'interviews'
type Cols = Record<string, any[]>
const recTone = (r?: string): Tone => (r === 'ADVANCE' ? 'success' : r === 'REJECT' ? 'danger' : r === 'HOLD' ? 'warning' : 'neutral')

type FitTone = 'success' | 'warning' | 'danger' | 'neutral'
const fitTone = (f?: number | null): FitTone => (f == null ? 'neutral' : f >= 70 ? 'success' : f >= 50 ? 'warning' : 'danger')
const FIT_WORD: Record<FitTone, string> = { success: 'strong', warning: 'moderate', danger: 'weak', neutral: 'not screened' }
const FIT_CHIP: Record<FitTone, string> = {
  success: 'bg-success/10 text-success', warning: 'bg-warning/12 text-warning', danger: 'bg-danger/10 text-danger', neutral: 'bg-muted text-muted-foreground',
}

// theme.axisStyle carries `stroke`; on tick text that outlines the glyphs, so ticks get it as `fill`.
const AXIS = { tick: { fill: axisStyle.stroke, fontSize: axisStyle.fontSize }, axisLine: false, tickLine: false } as const
const TIP = { contentStyle: tooltipStyle, cursor: { fill: 'var(--surface-hover)' }, itemStyle: { color: 'var(--foreground)' }, labelStyle: { color: 'var(--muted-foreground)' } }

/** AI JD-fit score chip: number + tone, with the band spelled out for screen readers (never colour alone). */
function FitChip({ score, size = 'md' }: { score?: number | null; size?: 'sm' | 'md' }) {
  const t = fitTone(score)
  return (
    <span title={`AI fit score${score != null ? `: ${score}/100 (${FIT_WORD[t]})` : ': not screened'}`}
      className={cx('num inline-flex shrink-0 items-center justify-center rounded-[8px] font-semibold', size === 'md' ? 'size-8 text-[12px]' : 'h-6 min-w-8 px-1.5 text-[11px]', FIT_CHIP[t])}>
      <span className="sr-only">AI fit </span>
      {score ?? '—'}
      <span className="sr-only">{score != null ? ` of 100, ${FIT_WORD[t]}` : ' (not screened)'}</span>
    </span>
  )
}

const Count = ({ value }: { value: number }) => <span className="num text-[11px] text-soft">{value}</span>
const Section = ({ label, children }: { label: string; children: ReactNode }) => (
  <div>
    <div className="eyebrow mb-1.5">{label}</div>
    {children}
  </div>
)
const Footer = ({ children }: { children: ReactNode }) => <div className="flex justify-end gap-2 border-t border-border pt-4">{children}</div>
function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-[11.5px] text-muted-foreground">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-[3px]" style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
    </div>
  )
}

/* ---------------- pipeline data (lifted so KPIs + board share one optimistic state) ---------------- */
function usePipeline(rid: string) {
  const pl = useApi<{ stages: string[]; columns: Cols }>(`/api/v1/admin/ats/pipeline${rid ? `?requisition_id=${rid}` : ''}`)
  const [cols, setCols] = useState<Cols>({})
  const [moveError, setMoveError] = useState<unknown>(null)
  useEffect(() => setCols(pl.data?.columns ?? {}), [pl.data])

  /** Optimistic stage change: the card moves at once; if the PATCH fails it returns to its old column and slot. */
  const move = async (id: number, to: string) => {
    const from = STAGES.find((s) => (cols[s] ?? []).some((c) => c.id === id))
    if (!from || from === to) return
    const slot = cols[from].findIndex((c) => c.id === id)
    const card = cols[from][slot]
    setCols((cur) => ({ ...cur, [from]: (cur[from] ?? []).filter((c) => c.id !== id), [to]: [{ ...card, stage: to }, ...(cur[to] ?? []).filter((c) => c.id !== id)] }))
    setMoveError(null)
    try {
      await api(`/api/v1/admin/ats/candidates/${id}/stage`, { method: 'PATCH', body: { stage: to } })
      toast(`${card.full_name} → ${stageLabel(to)}`, to === 'REJECTED' ? 'warning' : 'success')
    } catch (e) {
      setCols((cur) => {
        const back = (cur[from] ?? []).filter((c) => c.id !== id)
        back.splice(Math.min(slot, back.length), 0, card)
        return { ...cur, [to]: (cur[to] ?? []).filter((c) => c.id !== id), [from]: back }
      })
      setMoveError(e)
      toast(`Couldn't move ${card.full_name} - returned to ${stageLabel(from)}`, 'danger')
    }
  }
  return { ...pl, cols, move, moveError }
}

/** Everything here is derived from the fetched pipeline rows (no invented numbers). */
function pipelineStats(cols: Cols) {
  const count = (s: string) => (cols[s] ?? []).length
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0)
  const all = STAGES.flatMap((s) => cols[s] ?? [])
  const active = STAGES.filter((s) => !CLOSED_STAGES.includes(s)).flatMap((s) => cols[s] ?? [])
  // Applications per week over the last 8 weeks (oldest -> newest), from candidates.created_at.
  const now = Date.now()
  const weeks = Array<number>(8).fill(0)
  for (const c of all) {
    const age = (now - Date.parse(c.created_at)) / 864e5
    if (age >= 0 && age < 56) weeks[7 - Math.floor(age / 7)] += 1
  }
  const recent = sum(weeks.slice(4))
  const prior = sum(weeks.slice(0, 4))
  const scored = active.filter((c) => c.fit_score != null)
  return {
    count, weeks, recent,
    total: all.length,
    active: active.length,
    recentDelta: prior ? (100 * (recent - prior)) / prior : undefined,
    interviewing: count('TECHNICAL') + count('HR_ROUND'),
    avgFit: scored.length ? Math.round(sum(scored.map((c) => n(c.fit_score))) / scored.length) : null,
    top: [...scored].sort((a, b) => n(b.fit_score) - n(a.fit_score)).slice(0, 5),
  }
}
type Stats = ReturnType<typeof pipelineStats>

/* ---------------- page ---------------- */
export default function Recruitment() {
  const [sp, setSp] = useSearchParams()
  const view = (['pipeline', 'requisitions', 'interviews'].includes(sp.get('tab') ?? '') ? sp.get('tab') : 'pipeline') as View
  const reqs = useApi<any[]>('/api/v1/admin/ats/requisitions')
  const [rid, setRid] = useState('')
  const pipe = usePipeline(rid)
  const [cand, setCand] = useState<number | null>(sp.get('candidate') ? Number(sp.get('candidate')) : null)
  const [adding, setAdding] = useState(false)
  const [creatingReq, setCreatingReq] = useState(false)
  const [scheduleFor, setScheduleFor] = useState<{ candidate_id?: number } | null>(null)
  const [bump, setBump] = useState(0)
  const { reload: reloadReqs } = reqs
  const { reload: reloadPipe } = pipe
  const changed = useCallback(() => {
    setBump((b) => b + 1)
    reloadPipe()
    reloadReqs()
  }, [reloadPipe, reloadReqs])
  // Copilot "Confirm & Execute" (schedule interview, open requisition, ...) broadcasts this event.
  useEffect(() => {
    window.addEventListener('cgs:data-changed', changed)
    return () => window.removeEventListener('cgs:data-changed', changed)
  }, [changed])
  // The requisition filter belongs to the pipeline view (it reset when that view unmounted before).
  useEffect(() => {
    if (view !== 'pipeline') setRid('')
  }, [view])
  const openCand = (id: number | null) => {
    setCand(id)
    const next = new URLSearchParams(sp)
    if (id) next.set('candidate', String(id))
    else next.delete('candidate')
    setSp(next, { replace: true })
  }

  const reqList = reqs.data ?? []
  const openReqs = reqList.filter((r) => r.status === 'OPEN')
  const scopeReq = reqList.find((r) => String(r.id) === rid)
  const scope = scopeReq ? scopeReq.title : 'All requisitions'
  const stats = useMemo(() => pipelineStats(pipe.cols), [pipe.cols])

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Talent acquisition"
        title="Recruitment"
        description="Requisitions, drag-and-drop pipeline, bias-aware AI screening and interview scheduling (IST)."
        actions={
          <>
            <Button variant="ghost" icon={<CalendarClock />} onClick={() => setScheduleFor({})}>Schedule interview</Button>
            <Button icon={<UserPlus />} onClick={() => setAdding(true)}>Add candidate</Button>
          </>
        }
      />
      <ErrorNote error={reqs.error} />

      {pipe.loading && !pipe.data ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[104px]" />)}</div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Kpi label="Active candidates" value={stats.active} icon={<Users />} tone="info" sub={`of ${stats.total} · ${scopeReq ? 'this requisition' : `${openReqs.length} open reqs`}`} />
          <Kpi label="New applicants · 28d" value={stats.recent} icon={<Inbox />} tone="violet" delta={stats.recentDelta}
            spark={stats.weeks.some(Boolean) ? stats.weeks : undefined} sub={stats.recentDelta !== undefined ? 'vs prior 28 days' : 'Weekly, last 8 weeks'} />
          <Kpi label="In interviews" value={stats.interviewing} icon={<CalendarClock />} tone="warning" sub={`${stats.count('TECHNICAL')} technical · ${stats.count('HR_ROUND')} HR round`} />
          <Kpi label="Offers out" value={stats.count('OFFER')} icon={<Handshake />} tone="success" sub={`${stats.count('HIRED')} hired · ${stats.count('REJECTED')} rejected`} />
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs<View>
          tabs={[
            { id: 'pipeline', label: <>Pipeline <Count value={stats.active} /></> },
            { id: 'requisitions', label: <>Requisitions <Count value={openReqs.length} /></> },
            { id: 'interviews', label: 'Interviews' },
          ]}
          value={view}
          onChange={(v) => setSp({ tab: v })}
        />
        {view === 'pipeline' && (
          <div className="flex flex-wrap items-center gap-2">
            <Select label="Filter pipeline by requisition" className="w-auto min-w-[240px] max-w-full" value={rid} onChange={setRid} placeholder="All requisitions"
              options={reqList.map((r) => ({ value: String(r.id), label: `${r.title} · ${r.department} (${title(r.status)})` }))} />
            <Button variant="ghost" icon={<RefreshCw />} loading={pipe.loading} onClick={() => pipe.reload()}>Refresh</Button>
          </div>
        )}
        {view === 'requisitions' && <Button variant="ghost" icon={<FilePlus2 />} onClick={() => setCreatingReq(true)}>New requisition</Button>}
      </div>

      {view === 'pipeline' && <Pipeline pipe={pipe} rid={rid} scope={scope} stats={stats} onOpen={openCand} onAdd={() => setAdding(true)} />}
      {view === 'requisitions' && <Requisitions reqs={reqs} />}
      {view === 'interviews' && <Interviews bump={bump} onOpen={openCand} />}

      <CandidateDrawer id={cand} onClose={() => openCand(null)} onChanged={changed} onSchedule={(id) => setScheduleFor({ candidate_id: id })} />
      <AddCandidate open={adding} reqs={reqList} onClose={() => setAdding(false)} onAdded={(id) => { changed(); setAdding(false); openCand(id) }} />
      <CreateRequisition open={creatingReq} onClose={() => setCreatingReq(false)} onCreated={() => { setCreatingReq(false); reloadReqs() }} />
      <ScheduleInterview preset={scheduleFor} onClose={() => setScheduleFor(null)} onDone={() => { setScheduleFor(null); changed() }} />
    </div>
  )
}

/* ---------------- Kanban pipeline (native HTML5 drag-and-drop + Alt+Arrow keyboard moves) ---------------- */
function Pipeline({ pipe, rid, scope, stats, onOpen, onAdd }: {
  pipe: ReturnType<typeof usePipeline>; rid: string; scope: string; stats: Stats; onOpen: (id: number) => void; onAdd: () => void
}) {
  const { cols, move } = pipe
  const [over, setOver] = useState<string | null>(null)
  const [dragging, setDragging] = useState<number | null>(null)
  const hintId = useId()
  const funnel = STAGES.map((s) => ({ name: stageLabel(s), n: (cols[s] ?? []).length, c: STAGE_COLOR[s] }))
  const hired = stats.count('HIRED')

  const focusCard = (id: number) => requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-cand="${id}"]`)?.focus())
  const keyMove = (e: ReactKeyboardEvent<HTMLButtonElement>, id: number, at: number) => {
    if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
    e.preventDefault()
    const to = STAGES[at + (e.key === 'ArrowRight' ? 1 : -1)]
    if (!to) return
    const done = move(id, to)
    focusCard(id)
    done.then(() => focusCard(id))
  }

  if (pipe.loading && !pipe.data) return <div className="space-y-4"><Skeleton className="h-60" /><Skeleton className="h-96" /></div>
  return (
    <div className="space-y-4">
      <ErrorNote error={pipe.error || pipe.moveError} />
      {stats.total > 0 && (
        <div className="grid gap-4 xl:grid-cols-3">
          <Card className="xl:col-span-2" title="Stage funnel" icon={<Users />}
            description={<>{scope} · <span className="num">{stats.total}</span> candidates, <span className="num">{hired}</span> hired (<span className="num">{Math.round((100 * hired) / stats.total)}%</span>)</>}
            action={stats.avgFit != null && <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">Avg active fit <FitChip score={stats.avgFit} size="sm" /></span>}>
            <div className="h-48">
              <ResponsiveContainer>
                <BarChart data={funnel} margin={{ top: 4, left: -18, right: 4, bottom: 0 }}>
                  <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="name" {...AXIS} interval={0} />
                  <YAxis allowDecimals={false} {...AXIS} width={40} />
                  <Tooltip {...TIP} />
                  <Bar dataKey="n" name="Candidates" radius={[4, 4, 0, 0]} maxBarSize={44}>{funnel.map((f) => <Cell key={f.name} fill={f.c} />)}</Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
          <Card title="Top matches" icon={<Trophy />} description="Active candidates ranked by AI JD fit">
            {stats.top.length === 0 ? (
              <Empty icon={<Sparkles />} title="No screened candidates" hint="Open a candidate and run the AI screen to rank them by JD fit." />
            ) : (
              <ul className="-mx-1.5 space-y-0.5">
                {stats.top.map((c) => (
                  <li key={c.id}>
                    <button type="button" onClick={() => onOpen(c.id)} className="flex w-full items-center gap-2.5 rounded-[9px] px-1.5 py-1.5 text-left transition-colors hover:bg-hover">
                      <Avatar name={c.full_name} size={28} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium text-foreground">{c.full_name}</span>
                        <span className="block truncate text-[11.5px] text-muted-foreground">{stageLabel(c.stage)} · {c.requisition}</span>
                      </span>
                      <FitChip score={c.fit_score} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}

      <Card title="Pipeline board" icon={<GripVertical />}
        description="Drag a card to another stage, or focus a card and press Alt + ← / →. Moves save instantly and roll back if the server rejects them."
        action={<span className="text-xs text-muted-foreground"><span className="num">{stats.total}</span> candidates</span>}>
        <p id={hintId} className="sr-only">Press Alt plus Left or Right arrow to move this candidate to the previous or next stage. Press Enter to open details.</p>
        {stats.total === 0 ? (
          <div className="flex flex-col items-center pb-4">
            <Empty icon={<Inbox />} title={rid ? 'No candidates for this requisition' : 'No candidates yet'} hint="Add a candidate - the AI parser reads the resume and scores JD fit." />
            <Button icon={<UserPlus />} onClick={onAdd}>Add candidate</Button>
          </div>
        ) : (
          <div className="-mx-1 flex gap-2.5 overflow-x-auto px-1 pb-2 scrollbar-thin">
            {STAGES.map((s, i) => {
              const list = cols[s] ?? []
              return (
                <section
                  key={s}
                  aria-label={`${stageLabel(s)} stage, ${list.length} candidates`}
                  onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== s) setOver(s) }}
                  onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null) }}
                  onDrop={(e) => { e.preventDefault(); setOver(null); const id = Number(e.dataTransfer.getData('text/plain')); if (id) move(id, s) }}
                  className={cx('panel-inset flex w-[16.5rem] shrink-0 flex-col p-1.5 transition-colors', over === s && 'border-primary/60 bg-primary-soft')}
                >
                  <header className="flex items-center justify-between gap-2 px-2 py-1.5">
                    <span className="flex items-center gap-2 text-[12.5px] font-semibold text-foreground">
                      <span aria-hidden className="size-2 rounded-full" style={{ background: STAGE_COLOR[s] }} />
                      {stageLabel(s)}
                    </span>
                    <span className="num rounded-[6px] border border-border bg-card px-1.5 text-[11px] text-muted-foreground">{list.length}</span>
                  </header>
                  <div className="flex max-h-[34rem] min-h-24 flex-col gap-1.5 overflow-y-auto p-0.5 scrollbar-thin">
                    {list.map((c) => (
                      <div
                        key={c.id}
                        draggable
                        onDragStart={(e) => { e.dataTransfer.setData('text/plain', String(c.id)); e.dataTransfer.effectAllowed = 'move'; setDragging(c.id) }}
                        onDragEnd={() => setDragging(null)}
                        className={cx('surface-sm group cursor-grab transition-[opacity,border-color] hover:border-border-strong active:cursor-grabbing', dragging === c.id && 'opacity-50')}
                      >
                        <button
                          type="button"
                          data-cand={c.id}
                          className="w-full rounded-[11px] p-2.5 text-left"
                          onClick={() => onOpen(c.id)}
                          onKeyDown={(e) => keyMove(e, c.id, i)}
                          aria-label={`${c.full_name}, ${stageLabel(s)}, AI fit ${c.fit_score ?? 'not screened'}. Open details`}
                          aria-describedby={hintId}
                          aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
                        >
                          <div className="flex items-start gap-2">
                            <GripVertical aria-hidden className="mt-0.5 size-3.5 shrink-0 text-faint transition-colors group-hover:text-soft" />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-medium text-foreground">{c.full_name}</div>
                              {!rid && <div className="truncate text-[11.5px] text-muted-foreground">{c.requisition}</div>}
                              <div className="num mt-0.5 truncate text-[11px] text-soft">
                                {n(c.experience_years)} yrs{c.notice_days != null && ` · ${c.notice_days}d notice`}{c.expected_ctc && ` · ${inr(c.expected_ctc)}`}
                              </div>
                            </div>
                            <FitChip score={c.fit_score} />
                          </div>
                          {(c.recommendation || (c.skills ?? []).length > 0) && (
                            <div className="mt-2 flex flex-wrap gap-1 pl-5">
                              {c.recommendation && <Badge tone={recTone(c.recommendation)}>{title(c.recommendation)}</Badge>}
                              {(c.skills ?? []).slice(0, 3).map((k: string, i: number) => <span key={`${k}-${i}`} className="rounded-[6px] bg-muted px-1.5 py-[2px] text-[10.5px] text-muted-foreground">{k}</span>)}
                            </div>
                          )}
                        </button>
                      </div>
                    ))}
                    {list.length === 0 && <div className="grid h-20 place-items-center rounded-[10px] border border-dashed border-border-strong text-xs text-soft">Drop here</div>}
                  </div>
                </section>
              )
            })}
          </div>
        )}
      </Card>
    </div>
  )
}

/* ---------------- candidate drawer ---------------- */
function CandidateDrawer({ id, onClose, onChanged, onSchedule }: { id: number | null; onClose: () => void; onChanged: () => void; onSchedule: (id: number) => void }) {
  const c = useApi<any>(id ? `/api/v1/admin/ats/candidates/${id}` : null)
  const rescreen = useAction(async () => {
    const a = await api(`/api/v1/admin/ats/candidates/${id}/screen`, { method: 'POST' })
    toast(`Re-screened: fit ${a.fit_score}/100 (${title(a.recommendation)})`)
    c.reload()
    onChanged()
  })
  const stage = useAction(async (s: string) => {
    await api(`/api/v1/admin/ats/candidates/${id}/stage`, { method: 'PATCH', body: { stage: s } })
    toast(`Moved to ${stageLabel(s)}`)
    c.reload()
    onChanged()
  })
  const d = c.data
  const a = d?.ai_analysis
  return (
    <Modal open={id != null} onClose={onClose} title={d && d.id === id ? `${d.full_name} · ${d.requisition}` : 'Candidate'} wide>
      <ErrorNote error={c.error || rescreen.error || stage.error} />
      {!d || d.id !== id ? <Skeleton className="h-96" /> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <Avatar name={d.full_name} size={44} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[15px] font-semibold text-foreground">{d.full_name}</span>
                <StatusBadge s={d.stage} />
              </div>
              <div className="mt-0.5 text-[12.5px] text-muted-foreground">
                <span className="num">{n(d.experience_years)}</span> yrs{d.current_company ? ` · ${d.current_company}` : ''} · source {title(d.source)} · applied {fmtDate(d.created_at)}
              </div>
            </div>
            <div className="w-48">
              <Field label="Move to stage">
                <select className="field" value={d.stage} disabled={stage.busy} onChange={(e) => stage.run(e.target.value)}>
                  {STAGES.map((s) => <option key={s} value={s}>{stageLabel(s)}</option>)}
                </select>
              </Field>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <div className="panel-inset flex flex-col items-center p-4 text-center">
              <div className="relative size-36" role="img" aria-label={d.fit_score != null ? `JD fit ${d.fit_score} of 100 (${FIT_WORD[fitTone(d.fit_score)]})` : 'JD fit not screened'}>
                <ResponsiveContainer>
                  <RadialBarChart innerRadius="74%" outerRadius="100%" data={[{ v: n(d.fit_score), fill: toneColor(fitTone(d.fit_score)) }]} startAngle={90} endAngle={-270}>
                    <PolarAngleAxis type="number" domain={[0, 100]} tick={false} />
                    <RadialBar dataKey="v" cornerRadius={20} background={{ fill: 'var(--surface-active)' }} />
                  </RadialBarChart>
                </ResponsiveContainer>
                <div className="absolute inset-0 grid place-items-center">
                  <div>
                    <div className="num text-[28px] font-semibold leading-none text-foreground">{d.fit_score ?? '—'}</div>
                    <div className="eyebrow mt-1.5">JD fit</div>
                  </div>
                </div>
              </div>
              {a && <div className="mt-2 flex flex-wrap justify-center gap-1.5"><Badge tone={recTone(a.recommendation)}>{title(a.recommendation)}</Badge><AiBadge mode={a.ai_mode} /></div>}
              <Button size="sm" variant="ghost" className="mt-3" loading={rescreen.busy} icon={<Sparkles />} onClick={() => rescreen.run()}>{a ? 'Re-screen' : 'Screen now'}</Button>
            </div>
            <div className="panel-inset p-4 md:col-span-2">
              {a ? (
                <div className="space-y-3.5">
                  <p className="text-[13px] leading-relaxed text-foreground">{a.summary}</p>
                  <div className="grid gap-3.5 sm:grid-cols-2">
                    <Section label="Matched skills"><Chips items={a.matched_skills} tone="success" /></Section>
                    <Section label="Missing skills"><Chips items={a.missing_skills} tone="danger" /></Section>
                    <Section label="Green flags"><Chips items={a.green_flags} tone="info" /></Section>
                    <Section label="Red flags"><Chips items={a.red_flags} tone="warning" /></Section>
                  </div>
                  <Section label="Required for the role"><Chips items={d.required_skills} /></Section>
                </div>
              ) : <Empty icon={<Sparkles />} title="Not screened yet" hint="Run the AI screen to get a 0-100 fit score, skill gaps and tailored questions." />}
            </div>
          </div>

          {a?.interview_questions?.length > 0 && (
            <div className="panel-inset p-4">
              <Section label="Tailored interview questions">
                <ol className="list-decimal space-y-1 pl-5 text-[13px] marker:text-soft">{a.interview_questions.map((q: string, i: number) => <li key={i}>{q}</li>)}</ol>
              </Section>
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            <div className="panel-inset p-4">
              <div className="eyebrow mb-1.5">Contact & compensation</div>
              <Row k="Email">{d.email}</Row>
              <Row k="Phone"><span className="num">{d.phone ?? '—'}</span></Row>
              <Row k="Current CTC"><span className="num">{inr(d.current_ctc)}</span></Row>
              <Row k="Expected CTC"><span className="num">{inr(d.expected_ctc)}</span></Row>
              <Row k="Notice period">{d.notice_days != null ? <span className="num">{d.notice_days} days</span> : '—'}</Row>
              <div className="mt-2"><Chips items={d.skills} /></div>
              <Link to={`/ai?tab=documents&candidate_id=${d.id}`} className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-info hover:underline"><FileText className="size-3.5" aria-hidden />Draft offer letter →</Link>
            </div>
            <div className="panel-inset p-4">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="eyebrow">Interviews</span>
                <Button size="sm" variant="ghost" icon={<CalendarClock />} onClick={() => onSchedule(d.id)}>Schedule</Button>
              </div>
              {(d.interviews ?? []).length === 0 ? <p className="py-2 text-[13px] text-muted-foreground">None scheduled</p> : d.interviews.map((iv: any) => (
                <div key={iv.id} className="flex items-center justify-between gap-2 border-t border-border py-2 text-[13px]">
                  <div className="min-w-0">
                    <div className="font-medium text-foreground">{iv.round}</div>
                    <div className="text-xs text-muted-foreground"><span className="num">{fmtDateTime(iv.scheduled_at)}</span> · {iv.interviewer ?? 'TBD'}</div>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-0.5">
                    <StatusBadge s={iv.status} />
                    {iv.rating && <span role="img" aria-label={`Rated ${iv.rating} of 5`} className="text-xs text-warning">{'★'.repeat(iv.rating)}</span>}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {d.resume_text && (
            <details className="panel-inset p-4">
              <summary className="cursor-pointer text-[13px] font-medium">Resume text</summary>
              <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap font-sans text-xs text-muted-foreground scrollbar-thin">{d.resume_text}</pre>
            </details>
          )}
        </div>
      )}
    </Modal>
  )
}

/* ---------------- add candidate (AI resume parser) ---------------- */
function AddCandidate({ open, reqs, onClose, onAdded }: { open: boolean; reqs: any[]; onClose: () => void; onAdded: (id: number) => void }) {
  const [rid, setRid] = useState('')
  const [text, setText] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [res, setRes] = useState<any>(null)
  const openReqs = useMemo(() => reqs.filter((r) => r.status === 'OPEN'), [reqs])
  useEffect(() => {
    if (open && !rid && openReqs.length) setRid(String(openReqs[0].id))
  }, [open, rid, openReqs])
  const add = useAction(async () => {
    const form = new FormData()
    form.set('requisition_id', rid)
    form.set('resume_text', text)
    if (file) form.set('file', file)
    setRes(await api('/api/v1/admin/ats/candidates', { form }))
  })
  const close = () => {
    setText('')
    setFile(null)
    setRes(null)
    add.setError(null)
    onClose()
  }
  return (
    <Modal open={open} onClose={close} title="Add candidate (AI resume parser)" wide>
      {res ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <Avatar name={res.candidate.full_name} size={40} />
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-foreground">{res.candidate.full_name}</div>
              <div className="text-xs text-muted-foreground">{res.candidate.email} · <span className="num">{n(res.candidate.experience_years)}</span> yrs</div>
            </div>
            <div className="flex items-center gap-2">
              <FitChip score={res.analysis.fit_score} />
              <Badge tone={recTone(res.analysis.recommendation)}>{title(res.analysis.recommendation)}</Badge>
              <AiBadge mode={res.analysis.ai_mode} />
            </div>
          </div>
          <p className="text-[13px] leading-relaxed">{res.analysis.summary}</p>
          <div className="grid gap-3.5 sm:grid-cols-2">
            <Section label="Matched skills"><Chips items={res.analysis.matched_skills} tone="success" /></Section>
            <Section label="Missing skills"><Chips items={res.analysis.missing_skills} tone="danger" /></Section>
          </div>
          <Footer>
            <Button variant="ghost" onClick={() => { setRes(null); setText(''); setFile(null) }}>Add another</Button>
            <Button onClick={() => { const id = res.candidate.id; close(); onAdded(id) }}>Open candidate</Button>
          </Footer>
        </div>
      ) : (
        <form className="space-y-3.5" onSubmit={(e) => { e.preventDefault(); add.run() }}>
          <Field label="Requisition" hint={openReqs.length === 0 ? 'No open requisitions - open one under Requisitions first.' : undefined}>
            <select className="field" required value={rid} onChange={(e) => setRid(e.target.value)}>
              <option value="">Choose…</option>
              {openReqs.map((r) => <option key={r.id} value={String(r.id)}>{r.title} · {r.department}</option>)}
            </select>
          </Field>
          <Field label="Resume file (optional)" hint="PDF/PNG/JPG/WEBP are read with Gemini Vision; .txt works offline. Max 8 MB.">
            <span className="panel-inset flex cursor-pointer items-center gap-3 px-3 py-2.5 text-[13px] transition-colors hover:border-border-strong focus-within:border-primary focus-within:ring-[3px] focus-within:ring-primary-soft">
              <Upload className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate">
                {file ? <>{file.name} <span className="num text-muted-foreground">({(file.size / 1024).toFixed(0)} KB)</span></> : <span className="text-soft">Choose a PDF, image or .txt file…</span>}
              </span>
              {file && <span className="text-xs text-muted-foreground">Change</span>}
              <input type="file" className="sr-only" accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,application/pdf,image/*,text/plain" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </span>
          </Field>
          <Field label="Or paste resume text">
            <textarea className="field min-h-48 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder={'Priya Raman\npriya@example.com · +91 98450 12345\n6 years · React, TypeScript, Node.js, AWS…'} />
          </Field>
          <ErrorNote error={add.error} />
          <Footer>
            <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
            <Button type="submit" loading={add.busy} disabled={!rid || (!text.trim() && !file)} icon={<Sparkles />}>Parse & screen</Button>
          </Footer>
        </form>
      )}
    </Modal>
  )
}

/* ---------------- requisitions ---------------- */
type ReqFilter = 'ALL' | 'OPEN' | 'ON_HOLD' | 'CLOSED'
function Requisitions({ reqs }: { reqs: { data: any[] | null; loading: boolean; reload: () => void } }) {
  const [filter, setFilter] = useState<ReqFilter>('ALL')
  const setStatus = useAction(async (id: number, status: string) => {
    await api(`/api/v1/admin/ats/requisitions/${id}/status?status=${status}`, { method: 'PATCH' })
    toast(`Requisition ${title(status).toLowerCase()}`)
    reqs.reload()
  })
  const all = reqs.data ?? []
  const count = (s: ReqFilter) => (s === 'ALL' ? all.length : all.filter((r) => r.status === s).length)
  const rows = filter === 'ALL' ? all : all.filter((r) => r.status === filter)
  const chart = all.filter((r) => r.status === 'OPEN').map((r) => ({ name: r.title, active: n(r.active), openings: n(r.openings) }))
  return (
    <div className="space-y-4">
      <ErrorNote error={setStatus.error} />
      <Card title="Open requisitions" icon={<Briefcase />} description="Active candidates vs openings, per role"
        action={chart.length > 0 && <Legend items={[{ label: 'Active candidates', color: PALETTE[1] }, { label: 'Openings', color: PALETTE[3] }]} />}>
        {reqs.loading && !reqs.data ? <Skeleton className="h-52" /> : chart.length === 0 ? (
          <Empty icon={<Briefcase />} title="No open requisitions" hint="Open a requisition to start sourcing candidates." />
        ) : (
          <div style={{ height: Math.max(200, chart.length * 34) }}>
            <ResponsiveContainer>
              <BarChart data={chart} layout="vertical" margin={{ left: 4, right: 16, top: 0, bottom: 0 }} barGap={2}>
                <CartesianGrid stroke={gridStroke} horizontal={false} strokeDasharray="3 3" />
                <XAxis type="number" allowDecimals={false} {...AXIS} />
                <YAxis type="category" dataKey="name" width={180} {...AXIS} tickFormatter={(v: string) => (v.length > 26 ? `${v.slice(0, 25)}…` : v)} />
                <Tooltip {...TIP} />
                <Bar dataKey="active" name="Active candidates" fill={PALETTE[1]} radius={[0, 4, 4, 0]} maxBarSize={14} />
                <Bar dataKey="openings" name="Openings" fill={PALETTE[3]} radius={[0, 4, 4, 0]} maxBarSize={14} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>
      <Card title="All requisitions" description="Status changes apply immediately; closed roles drop out of the candidate parser."
        action={
          <Tabs<ReqFilter>
            tabs={(['ALL', 'OPEN', 'ON_HOLD', 'CLOSED'] as const).map((s) => ({ id: s, label: <>{s === 'ALL' ? 'All' : title(s)} <Count value={count(s)} /></> }))}
            value={filter}
            onChange={setFilter}
          />
        }>
        {reqs.loading && !reqs.data ? <Skeleton className="h-64" /> : (
          <Table
            rows={rows}
            empty={filter === 'ALL' ? 'No requisitions yet' : `No ${title(filter).toLowerCase()} requisitions`}
            columns={[
              { key: 't', label: 'Role', className: 'min-w-[200px]', render: (r) => <div className="py-1.5"><div className="font-medium text-foreground">{r.title}</div><div className="text-xs text-muted-foreground">{r.department} · {r.location} · {title(r.work_mode)}</div></div> },
              { key: 'exp', label: 'Experience', render: (r) => <span className="num whitespace-nowrap">{r.min_experience}–{r.max_experience} yrs</span> },
              { key: 'openings', label: 'Openings', className: 'text-right', render: (r) => <span className="num">{n(r.openings)}</span> },
              { key: 'c', label: 'Candidates', render: (r) => <span className="num whitespace-nowrap">{n(r.active)} <span className="text-soft">active / {n(r.candidates)}</span></span> },
              { key: 'fit', label: 'Avg fit', render: (r) => (r.avg_fit != null ? <FitChip score={n(r.avg_fit)} size="sm" /> : <span className="text-soft">—</span>) },
              { key: 'budget', label: 'Budget (max CTC)', className: 'text-right', render: (r) => <span className="num whitespace-nowrap">{inr(r.budget_ctc_max)}</span> },
              { key: 'hiring_manager', label: 'Hiring manager', render: (r) => r.hiring_manager ?? <span className="text-soft">—</span> },
              { key: 'skills', label: 'Skills', className: 'min-w-[180px]', render: (r) => <Chips items={(r.skills ?? []).slice(0, 4)} /> },
              { key: 'status', label: 'Status', render: (r) => <StatusBadge s={r.status} /> },
              { key: 'set', label: <span className="sr-only">Change status</span>, render: (r) => (
                <select aria-label={`Change status of ${r.title}`} className="field !h-7 !w-28 !px-2 text-xs" value={r.status} disabled={setStatus.busy} onChange={(e) => setStatus.run(r.id, e.target.value)}>
                  {['OPEN', 'ON_HOLD', 'CLOSED'].map((s) => <option key={s} value={s}>{title(s)}</option>)}
                </select>
              ) },
            ]}
          />
        )}
      </Card>
    </div>
  )
}

function CreateRequisition({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const depts = useApi<any[]>(open ? '/api/v1/admin/departments' : null)
  const empty = { title: '', department_id: '', location: 'Bengaluru', work_mode: 'HYBRID', openings: '1', min_experience: '2', max_experience: '5', skills: '', description: '', budget_ctc_max: '' }
  const [f, setF] = useState(empty)
  const [hm, setHm] = useState<EmpLite | null>(null)
  const set = (k: keyof typeof empty) => (v: string) => setF((x) => ({ ...x, [k]: v }))
  const save = useAction(async () => {
    const r = await api('/api/v1/admin/ats/requisitions', {
      body: {
        title: f.title, department_id: Number(f.department_id), location: f.location, work_mode: f.work_mode, openings: Number(f.openings),
        min_experience: Number(f.min_experience), max_experience: Number(f.max_experience), description: f.description,
        skills: f.skills.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20), budget_ctc_max: f.budget_ctc_max ? Number(f.budget_ctc_max) : null, hiring_manager_id: hm?.id ?? null,
      },
    })
    toast(`Requisition #${r.id} opened`)
    setF(empty)
    setHm(null)
    onCreated()
  })
  return (
    <Modal open={open} onClose={onClose} title="New job requisition" wide>
      <form className="space-y-3.5" onSubmit={(e) => { e.preventDefault(); save.run() }}>
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Job title"><input className="field" required minLength={3} maxLength={120} value={f.title} onChange={(e) => set('title')(e.target.value)} placeholder="Senior React Engineer" /></Field>
          <Field label="Department" hint={depts.loading ? 'Loading departments…' : undefined}>
            <select className="field" required value={f.department_id} onChange={(e) => set('department_id')(e.target.value)}>
              <option value="">Choose…</option>
              {(depts.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </Field>
          <Field label="Hiring manager (optional)"><EmployeePicker value={hm} onPick={setHm} placeholder="Search…" /></Field>
          <Field label="Location"><input className="field" maxLength={40} value={f.location} onChange={(e) => set('location')(e.target.value)} /></Field>
          <Field label="Work mode"><Select label="Work mode" className="w-full" value={f.work_mode} onChange={set('work_mode')} options={[{ value: 'HYBRID', label: 'Hybrid' }, { value: 'OFFICE', label: 'Office' }, { value: 'WFH', label: 'WFH' }]} /></Field>
          <Field label="Openings"><input className="field num" type="number" min={1} max={50} required value={f.openings} onChange={(e) => set('openings')(e.target.value)} /></Field>
          <Field label="Min experience (yrs)"><input className="field num" type="number" min={0} max={30} value={f.min_experience} onChange={(e) => set('min_experience')(e.target.value)} /></Field>
          <Field label="Max experience (yrs)"><input className="field num" type="number" min={Number(f.min_experience) || 0} max={40} value={f.max_experience} onChange={(e) => set('max_experience')(e.target.value)} /></Field>
          <Field label="Budget max CTC (₹, optional)" hint={f.budget_ctc_max ? inr(f.budget_ctc_max) : undefined}><input className="field num" type="number" min={1} value={f.budget_ctc_max} onChange={(e) => set('budget_ctc_max')(e.target.value)} /></Field>
        </div>
        <Field label="Required skills (comma separated)"><input className="field" value={f.skills} onChange={(e) => set('skills')(e.target.value)} placeholder="React, TypeScript, Testing, System Design" /></Field>
        <Field label="Job description"><textarea className="field min-h-32" required minLength={10} maxLength={8000} value={f.description} onChange={(e) => set('description')(e.target.value)} /></Field>
        <ErrorNote error={save.error || depts.error} />
        <Footer>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.busy} icon={<FilePlus2 />}>Open requisition</Button>
        </Footer>
      </form>
    </Modal>
  )
}

/* ---------------- interviews ---------------- */
type IvFilter = 'all' | 'upcoming' | 'due' | 'closed'
function Interviews({ bump, onOpen }: { bump: number; onOpen: (id: number) => void }) {
  const iv = useApi<any[]>('/api/v1/admin/ats/interviews')
  const [outcome, setOutcome] = useState<any>(null)
  const [filter, setFilter] = useState<IvFilter>('all')
  const { reload } = iv
  useEffect(() => {
    if (bump) reload()
  }, [bump, reload])
  const groups = useMemo(() => {
    const now = Date.now()
    const all = iv.data ?? []
    const isDue = (i: any) => i.status === 'SCHEDULED' && Date.parse(i.scheduled_at) < now
    return {
      all,
      upcoming: all.filter((i) => i.status === 'SCHEDULED' && Date.parse(i.scheduled_at) >= now),
      due: all.filter(isDue),
      closed: all.filter((i) => i.status !== 'SCHEDULED'),
      dueIds: new Set<number>(all.filter(isDue).map((i) => i.id)),
    }
  }, [iv.data])
  const rows = groups[filter]
  return (
    <Card title="Interviews" icon={<CalendarClock />} description="Last 14 days and upcoming · times in IST"
      action={
        <Tabs<IvFilter>
          tabs={[
            { id: 'all', label: <>All <Count value={groups.all.length} /></> },
            { id: 'upcoming', label: <>Upcoming <Count value={groups.upcoming.length} /></> },
            { id: 'due', label: <>Outcome due <Count value={groups.due.length} /></> },
            { id: 'closed', label: <>Closed <Count value={groups.closed.length} /></> },
          ]}
          value={filter}
          onChange={setFilter}
        />
      }>
      <div className="space-y-3">
        <ErrorNote error={iv.error} />
        {iv.loading && !iv.data ? <Skeleton className="h-64" /> : (
          <Table
            rows={rows}
            empty={filter === 'all' ? 'No interviews in this window' : 'Nothing here'}
            columns={[
              { key: 'when', label: 'When (IST)', render: (i) => <span className="num whitespace-nowrap">{fmtDateTime(i.scheduled_at)}</span> },
              { key: 'cand', label: 'Candidate', render: (i) => (
                <div className="py-1.5">
                  <button type="button" className="font-medium text-foreground hover:underline" onClick={() => onOpen(i.candidate_id)}>{i.candidate}</button>
                  <div className="text-xs text-muted-foreground">{i.requisition}</div>
                </div>
              ) },
              { key: 'round', label: 'Round' },
              { key: 'interviewer', label: 'Interviewer', render: (i) => i.interviewer ?? <span className="text-soft">TBD</span> },
              { key: 'mode', label: 'Mode', render: (i) => (i.mode === 'VIDEO' && i.meeting_link ? (
                <a href={i.meeting_link} target="_blank" rel="noreferrer" aria-label={`Join video interview with ${i.candidate} (opens in a new tab)`} className="inline-flex items-center gap-1 font-medium text-info hover:underline">
                  <Video className="size-3.5" aria-hidden />Join
                </a>
              ) : title(i.mode)) },
              { key: 'status', label: 'Status', render: (i) => (
                <span className="flex flex-wrap items-center gap-1.5">
                  <StatusBadge s={i.status} />
                  {groups.dueIds.has(i.id) && <Badge tone="warning">Outcome due</Badge>}
                  {i.rating && <span role="img" aria-label={`Rated ${i.rating} of 5`} className="text-xs text-warning">{'★'.repeat(i.rating)}</span>}
                </span>
              ) },
              { key: 'act', label: <span className="sr-only">Actions</span>, className: 'text-right', render: (i) => (
                <Button size="sm" variant="ghost" icon={<Star />} aria-label={`${i.status === 'SCHEDULED' ? 'Record outcome' : 'Edit outcome'} for ${i.candidate}, ${i.round}`} onClick={() => setOutcome(i)}>
                  {i.status === 'SCHEDULED' ? 'Record outcome' : 'Edit'}
                </Button>
              ) },
            ]}
          />
        )}
      </div>
      <OutcomeModal iv={outcome} onClose={() => setOutcome(null)} onSaved={() => { setOutcome(null); iv.reload() }} />
    </Card>
  )
}

function OutcomeModal({ iv, onClose, onSaved }: { iv: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ status: 'COMPLETED', rating: '4', feedback: '' })
  useEffect(() => {
    if (iv) setF({ status: iv.status === 'SCHEDULED' ? 'COMPLETED' : iv.status, rating: String(iv.rating ?? 4), feedback: iv.feedback ?? '' })
  }, [iv])
  const save = useAction(async () => {
    await api(`/api/v1/admin/ats/interviews/${iv.id}`, { method: 'PATCH', body: { status: f.status, rating: f.status === 'COMPLETED' ? Number(f.rating) : null, feedback: f.feedback || null } })
    toast('Interview updated')
    onSaved()
  })
  return (
    <Modal open={!!iv} onClose={onClose} title={iv ? `${iv.round} · ${iv.candidate}` : ''}>
      {iv && (
        <form className="space-y-3.5" onSubmit={(e) => { e.preventDefault(); save.run() }}>
          <p className="text-xs text-muted-foreground"><span className="num">{fmtDateTime(iv.scheduled_at)}</span> IST · {iv.interviewer ?? 'Interviewer TBD'}</p>
          <Field label="Status"><Select label="Status" className="w-full" value={f.status} onChange={(v) => setF({ ...f, status: v })} options={[{ value: 'SCHEDULED', label: 'Scheduled' }, { value: 'COMPLETED', label: 'Completed' }, { value: 'CANCELLED', label: 'Cancelled' }]} /></Field>
          {f.status === 'COMPLETED' && (
            <fieldset>
              <legend className="mb-1.5 text-[12.5px] font-medium text-medium">Rating <span className="num text-soft">({f.rating}/5)</span></legend>
              <div className="flex gap-0.5" role="radiogroup" aria-label="Rating">
                {[1, 2, 3, 4, 5].map((r) => (
                  <button key={r} type="button" role="radio" aria-checked={Number(f.rating) === r} aria-label={`${r} star${r > 1 ? 's' : ''}`} onClick={() => setF({ ...f, rating: String(r) })}
                    className="rounded-[8px] p-1 transition-colors hover:bg-hover">
                    <Star className={cx('size-6', r <= Number(f.rating) ? 'fill-warning text-warning' : 'text-faint')} aria-hidden />
                  </button>
                ))}
              </div>
            </fieldset>
          )}
          <Field label="Feedback"><textarea className="field min-h-28" maxLength={4000} value={f.feedback} onChange={(e) => setF({ ...f, feedback: e.target.value })} /></Field>
          <ErrorNote error={save.error} />
          <Footer>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={save.busy}>Save</Button>
          </Footer>
        </form>
      )}
    </Modal>
  )
}

function ScheduleInterview({ preset, onClose, onDone }: { preset: { candidate_id?: number } | null; onClose: () => void; onDone: () => void }) {
  const open = preset != null
  const pl = useApi<any>(open ? '/api/v1/admin/ats/pipeline' : null)
  const candidates = useMemo(() => (Object.values(pl.data?.columns ?? {}).flat() as any[]).filter((c) => !CLOSED_STAGES.includes(c.stage)), [pl.data])
  const [f, setF] = useState({ candidate_id: '', round: 'Technical 1', when: '', mode: 'VIDEO' })
  const [who, setWho] = useState<EmpLite | null>(null)
  useEffect(() => {
    if (open) setF((x) => ({ ...x, candidate_id: preset?.candidate_id ? String(preset.candidate_id) : '' }))
  }, [open, preset])
  const save = useAction(async () => {
    const r = await api('/api/v1/admin/ats/interviews', { body: { candidate_id: Number(f.candidate_id), round: f.round, scheduled_at: istLocalToIso(f.when), interviewer_id: who?.id ?? null, mode: f.mode } })
    toast(`${f.round} scheduled · ${fmtDateTime(r.scheduled_at)}`)
    setWho(null)
    setF({ candidate_id: '', round: 'Technical 1', when: '', mode: 'VIDEO' })
    onDone()
  })
  return (
    <Modal open={open} onClose={onClose} title="Schedule interview">
      <form className="space-y-3.5" onSubmit={(e) => { e.preventDefault(); save.run() }}>
        <Field label="Candidate" hint={pl.loading ? 'Loading candidates…' : undefined}>
          <select className="field" required value={f.candidate_id} onChange={(e) => setF({ ...f, candidate_id: e.target.value })}>
            <option value="">Choose…</option>
            {candidates.map((c) => <option key={c.id} value={c.id}>{c.full_name} · {c.requisition} · {stageLabel(c.stage)}</option>)}
          </select>
        </Field>
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="Round">
            <input className="field" list="cgs-rounds" required minLength={2} maxLength={60} value={f.round} onChange={(e) => setF({ ...f, round: e.target.value })} />
            <datalist id="cgs-rounds">{ROUNDS.map((r) => <option key={r} value={r} />)}</datalist>
          </Field>
          <Field label="Mode"><Select label="Mode" className="w-full" value={f.mode} onChange={(v) => setF({ ...f, mode: v })} options={[{ value: 'VIDEO', label: 'Video (Meet link)' }, { value: 'IN_PERSON', label: 'In person' }]} /></Field>
        </div>
        <Field label="Date & time (IST)" hint="Rounds containing “HR” move the candidate to HR round; others to Technical.">
          <input className="field num" type="datetime-local" required value={f.when} onChange={(e) => setF({ ...f, when: e.target.value })} />
        </Field>
        <Field label="Interviewer (optional, notified)"><EmployeePicker value={who} onPick={setWho} placeholder="Search interviewer…" /></Field>
        <ErrorNote error={pl.error || save.error} />
        <Footer>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.busy} icon={<CalendarClock />}>Schedule</Button>
        </Footer>
      </form>
    </Modal>
  )
}
