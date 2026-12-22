import type { EChartsOption } from 'echarts'
import { BookOpen, GraduationCap, Percent, Plus, Send, ShieldCheck, Users } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { EChart } from '../components/EChart'
import { n, SearchBox, Select } from '../components/kit'
import { Badge, Button, Card, Empty, ErrorNote, Field, Kpi, Modal, PageHeader, PageSkeleton, Progress, StatusBadge, Table, Tabs, toast, type Tone } from '../components/ui'
import { api, ApiError } from '../lib/api'
import { title } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { axisStyle, gridStroke, PALETTE, tooltipStyle, useTheme } from '../lib/theme'

/* ---------- contract (GET /api/v1/admin/lms) ---------- */
type Num = number | string
type Course = {
  id: number; code: string; title: string; track: string; level: string; duration_hours: Num
  description?: string | null; skills?: string[] | null; mandatory: boolean
  enrolled: Num; completed: Num; avg_progress: Num | null
}
type LmsData = { courses: Course[]; by_track: { track: string; enrolled: Num; completed: Num }[]; posh_compliance: { done: Num; total: Num } | null }
type Dept = { id: number; name: string; headcount: Num | null }

const TRACKS = ['CLOUD', 'PYTHON', 'REACT_TS', 'AI_ML', 'SECURITY', 'POSH'] as const
type TrackFilter = 'ALL' | (typeof TRACKS)[number]
const TRACK_LABEL: Record<string, string> = { CLOUD: 'Cloud', PYTHON: 'Python', REACT_TS: 'React / TS', AI_ML: 'AI / ML', SECURITY: 'Security', POSH: 'POSH' }
const LEVELS = ['BEGINNER', 'INTERMEDIATE', 'ADVANCED']
const POSH_CODE = 'POSH-001'

const trackLabel = (t?: string | null) => (t ? TRACK_LABEL[t] ?? title(t) : '—')
const pct = (part: number, whole: number) => (whole ? (100 * part) / whole : 0)
const fmtInt = (v: number) => Math.round(v).toLocaleString('en-IN')
const completionTone = (p: number): Tone => (p >= 80 ? 'success' : p >= 40 ? 'info' : 'warning')
const SERIES = { enrolled: { label: 'Enrolled', color: PALETTE[1] }, completed: { label: 'Completed', color: PALETTE[2] } }

export default function Learning() {
  const lms = useApi<LmsData>('/api/v1/admin/lms')
  const { reload } = lms
  const { theme } = useTheme()
  const [creating, setCreating] = useState(false)
  const [assigning, setAssigning] = useState<Course | null>(null)
  const [q, setQ] = useState('')
  const [track, setTrack] = useState<TrackFilter>('ALL')

  // Copilot-executed actions broadcast this; keep the catalogue numbers fresh.
  useEffect(() => {
    const h = () => void reload()
    window.addEventListener('cgs:data-changed', h)
    return () => window.removeEventListener('cgs:data-changed', h)
  }, [reload])

  const courses = useMemo(() => lms.data?.courses ?? [], [lms.data])
  const stats = useMemo(() => {
    let enrolled = 0, completed = 0, weighted = 0
    for (const c of courses) {
      const e = n(c.enrolled)
      enrolled += e
      completed += n(c.completed)
      if (c.avg_progress != null) weighted += n(c.avg_progress) * e
    }
    return {
      enrolled, completed,
      mandatory: courses.filter((c) => c.mandatory).length,
      tracks: new Set(courses.map((c) => c.track)).size,
      avgProgress: enrolled ? weighted / enrolled : 0,
      rate: pct(completed, enrolled),
    }
  }, [courses])

  const byTrack = useMemo(
    () => (lms.data?.by_track ?? []).map((t) => ({ name: trackLabel(t.track), enrolled: n(t.enrolled), completed: n(t.completed), rate: pct(n(t.completed), n(t.enrolled)) })),
    [lms.data],
  )
  const hasEnrolments = byTrack.some((t) => t.enrolled > 0)

  const posh = lms.data?.posh_compliance
  const poshTotal = n(posh?.total)
  const poshDone = n(posh?.done)
  const poshPct = pct(poshDone, poshTotal)
  const poshState = poshPct >= 95 ? 'ON_TRACK' : poshPct >= 80 ? 'AT_RISK' : 'OFF_TRACK'
  const poshCourse = courses.find((c) => c.code === POSH_CODE) ?? null

  // Canvas charts cannot read CSS variables, so resolve the Halcyon tokens for the active theme.
  const gauge = useMemo<EChartsOption>(() => {
    const css = getComputedStyle(document.documentElement)
    const token = (k: string, fallback: string) => css.getPropertyValue(k).trim() || fallback
    const fill = poshPct >= 95 ? token('--success', '#2f9e6b') : poshPct >= 80 ? token('--warning', '#c98a1b') : token('--danger', '#d4553a')
    const dark = theme === 'dark'
    return {
      series: [{
        type: 'gauge', startAngle: 210, endAngle: -30, min: 0, max: 100, radius: '96%', center: ['50%', '56%'],
        progress: { show: true, width: 12, roundCap: true, itemStyle: { color: fill } },
        axisLine: { roundCap: true, lineStyle: { width: 12, color: [[1, token('--surface-active', dark ? '#222222' : '#efe7d8')]] } },
        axisTick: { show: false }, splitLine: { show: false }, axisLabel: { show: false }, pointer: { show: false }, anchor: { show: false },
        title: { show: true, offsetCenter: [0, '30%'], color: token('--muted-foreground', dark ? 'rgba(237,237,237,0.58)' : 'rgba(23,23,23,0.56)'), fontSize: 12 },
        detail: {
          valueAnimation: true, offsetCenter: [0, '-6%'], fontSize: 28, fontWeight: 600, formatter: '{value}%', color: 'inherit',
          fontFamily: token('--font-mono', 'JetBrains Mono, Cascadia Mono, Consolas, monospace'),
        },
        data: [{ value: Math.round(poshPct * 10) / 10, name: 'POSH completion' }],
      }],
    }
  }, [poshPct, theme])

  const counts = useMemo(() => {
    const m: Record<string, number> = {}
    for (const c of courses) m[c.track] = (m[c.track] ?? 0) + 1
    return m
  }, [courses])
  const trackTabs = useMemo(
    () => [
      { id: 'ALL' as TrackFilter, label: <>All <span className="num text-[11px] text-soft">{courses.length}</span></> },
      ...TRACKS.map((t) => ({ id: t as TrackFilter, label: <>{TRACK_LABEL[t]} <span className="num text-[11px] text-soft">{counts[t] ?? 0}</span></> })),
    ],
    [courses.length, counts],
  )
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return courses.filter((c) => (track === 'ALL' || c.track === track) && (!needle || `${c.code} ${c.title}`.toLowerCase().includes(needle)))
  }, [courses, track, q])

  if (lms.loading && !lms.data) return <PageSkeleton />
  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Learning & development"
        title="Learning (LMS)"
        description="Skill tracks, mandatory POSH compliance and bulk course assignment."
        actions={<Button icon={<Plus />} onClick={() => setCreating(true)}>New course</Button>}
      />
      <ErrorNote error={lms.error} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Courses" value={courses.length} icon={<BookOpen />} tone="primary" sub={`${stats.mandatory} mandatory · ${stats.tracks} tracks`} />
        <Kpi label="Enrolments" value={stats.enrolled} icon={<Users />} tone="info" sub={`${fmtInt(stats.enrolled - stats.completed)} not yet completed`} />
        <Kpi label="Completions" value={stats.completed} icon={<GraduationCap />} tone="success" sub={`Avg progress ${stats.avgProgress.toFixed(1)}%`} />
        <Kpi label="Completion rate" value={stats.rate} format={(v) => `${v.toFixed(1)}%`} icon={<Percent />} tone={completionTone(stats.rate)} sub="Completed ÷ enrolled" />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card
          className="xl:col-span-2"
          title="Enrolled vs completed by track"
          description="All enrolments across the catalogue, grouped by skill track"
          action={hasEnrolments && <LegendKey items={[SERIES.enrolled, SERIES.completed]} />}
        >
          {!hasEnrolments ? (
            <Empty icon={<Users />} title="No enrolments yet" hint="Assign a course to a department or to all active employees to start tracking progress." />
          ) : (
            <div className="h-72" role="img" aria-label={`Bar chart of enrolled and completed learners per track: ${byTrack.map((t) => `${t.name} ${t.completed} of ${t.enrolled}`).join(', ')}`}>
              <ResponsiveContainer>
                <BarChart data={byTrack} margin={{ top: 6, left: -14, right: 4, bottom: 0 }} barGap={4} barCategoryGap="28%">
                  <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="name" tick={axisStyle} axisLine={false} tickLine={false} />
                  <YAxis tick={axisStyle} axisLine={false} tickLine={false} allowDecimals={false} tickFormatter={(v: number) => fmtInt(v)} />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    cursor={{ fill: 'var(--surface-hover)' }}
                    itemStyle={{ color: 'var(--foreground)' }}
                    labelStyle={{ color: 'var(--muted-foreground)', marginBottom: 2 }}
                    formatter={(v) => fmtInt(Number(v))}
                    labelFormatter={(label, payload) => {
                      const row = payload?.[0]?.payload as { rate?: number } | undefined
                      return row?.rate != null ? `${label} · ${row.rate.toFixed(0)}% complete` : label
                    }}
                  />
                  <Bar dataKey="enrolled" name={SERIES.enrolled.label} fill={SERIES.enrolled.color} radius={[4, 4, 0, 0]} maxBarSize={36} />
                  <Bar dataKey="completed" name={SERIES.completed.label} fill={SERIES.completed.color} radius={[4, 4, 0, 0]} maxBarSize={36} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        <Card
          title="POSH compliance"
          description={`Mandatory ${POSH_CODE} · statutory target 100%`}
          icon={<ShieldCheck />}
          action={poshCourse && (
            <Button size="sm" variant="ghost" icon={<Send />} aria-label={`Assign ${POSH_CODE} to employees`} onClick={() => setAssigning(poshCourse)}>Assign</Button>
          )}
        >
          {!poshTotal ? (
            <Empty icon={<ShieldCheck />} title={`${POSH_CODE} has no enrolments`} hint="Assign the POSH course to all employees." />
          ) : (
            <>
              <div role="img" aria-label={`POSH completion ${poshPct.toFixed(1)} percent`}>
                <EChart option={gauge} height={196} />
              </div>
              <div className="-mt-1 flex justify-center"><StatusBadge s={poshState} /></div>
              <dl className="mt-3.5 grid grid-cols-2 gap-2">
                <Stat label="Completed" value={poshDone} />
                <Stat label="Pending" value={poshTotal - poshDone} />
              </dl>
              <p className="mt-3 text-center text-xs text-muted-foreground">
                <span className="num text-foreground">{fmtInt(poshDone)}</span> of <span className="num text-foreground">{fmtInt(poshTotal)}</span> enrolled employees completed
              </p>
            </>
          )}
        </Card>
      </div>

      <Card title="Course catalogue" description={courses.length ? `${shown.length} of ${courses.length} courses · ordered by track and level` : undefined}>
        {courses.length === 0 ? (
          <Empty
            icon={<BookOpen />}
            title="No courses yet"
            hint="Create your first course, then assign it to a department or to all active employees."
          />
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <Tabs tabs={trackTabs} value={track} onChange={setTrack} />
              <SearchBox value={q} onChange={setQ} placeholder="Search code or title" className="w-full sm:w-60" />
            </div>
            <Table
              rows={shown}
              empty="No courses match these filters"
              columns={[
                {
                  key: 'course', label: 'Course', className: 'min-w-[220px]',
                  render: (c: Course) => (
                    <div className="min-w-0 py-1.5">
                      <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                        <span>{c.title}</span>
                        {c.mandatory && <Badge tone="danger">Mandatory</Badge>}
                      </div>
                      <div className="num mt-0.5 text-[11.5px] text-muted-foreground">{c.code}</div>
                    </div>
                  ),
                },
                {
                  key: 'track', label: 'Track',
                  render: (c: Course) => (
                    <div className="whitespace-nowrap">
                      <div className="text-foreground">{trackLabel(c.track)}</div>
                      <div className="text-[11.5px] text-muted-foreground">{title(c.level)}</div>
                    </div>
                  ),
                },
                { key: 'skills', label: 'Skills', className: 'min-w-[160px]', render: (c: Course) => <SkillList skills={c.skills} /> },
                { key: 'hours', label: 'Hours', className: 'text-right', render: (c: Course) => <span className="num">{n(c.duration_hours)}</span> },
                { key: 'enrolled', label: 'Enrolled', className: 'text-right', render: (c: Course) => <span className="num">{fmtInt(n(c.enrolled))}</span> },
                {
                  key: 'done', label: 'Completion', className: 'min-w-[150px]',
                  render: (c: Course) => {
                    const e = n(c.enrolled)
                    if (!e) return <span className="text-xs text-soft">Not assigned</span>
                    const done = n(c.completed)
                    const p = pct(done, e)
                    return (
                      <div className="w-36">
                        <div className="mb-1 flex items-baseline justify-between text-[11.5px]">
                          <span className="num text-foreground">{fmtInt(done)} done</span>
                          <span className="num text-muted-foreground">{p.toFixed(0)}%</span>
                        </div>
                        <Progress value={p} tone={completionTone(p)} />
                      </div>
                    )
                  },
                },
                {
                  key: 'avg', label: 'Avg progress', className: 'text-right',
                  render: (c: Course) => (c.avg_progress != null ? <span className="num">{n(c.avg_progress).toFixed(1)}%</span> : <span className="text-soft">—</span>),
                },
                {
                  key: 'act', label: <span className="sr-only">Actions</span>, className: 'text-right',
                  render: (c: Course) => (
                    <Button size="sm" variant="ghost" icon={<Send />} aria-label={`Assign ${c.code}`} onClick={() => setAssigning(c)}>Assign</Button>
                  ),
                },
              ]}
            />
          </>
        )}
      </Card>

      <CreateCourse open={creating} onClose={() => setCreating(false)} onCreated={() => { setCreating(false); reload() }} />
      <AssignCourse course={assigning} onClose={() => setAssigning(null)} onDone={() => { setAssigning(null); reload() }} />
    </div>
  )
}

/* ---------- local pieces ---------- */
function LegendKey({ items }: { items: { label: string; color: string }[] }) {
  return (
    <ul className="flex items-center gap-3 text-xs text-muted-foreground" aria-label="Chart legend">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span className="size-2 rounded-[3px]" style={{ background: i.color }} aria-hidden />
          {i.label}
        </li>
      ))}
    </ul>
  )
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="panel-inset px-3 py-2">
      <dt className="text-[11.5px] text-muted-foreground">{label}</dt>
      <dd className="num mt-0.5 text-[15px] font-semibold text-foreground">{fmtInt(value)}</dd>
    </div>
  )
}

function SkillList({ skills }: { skills?: string[] | null }) {
  const list = (skills ?? []).filter(Boolean)
  if (!list.length) return <span className="text-xs text-soft">—</span>
  const extra = list.length - 3
  return (
    <div className="flex flex-wrap gap-1">
      {list.slice(0, 3).map((s) => <Badge key={s} tone="neutral">{s}</Badge>)}
      {extra > 0 && <Badge tone="neutral"><span className="num">+{extra}</span></Badge>}
    </div>
  )
}

const BLANK = { code: '', title: '', track: 'CLOUD', level: 'BEGINNER', duration_hours: '8', description: '', skills: '', mandatory: false }
type Draft = typeof BLANK

function CreateCourse({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const [f, setF] = useState<Draft>(BLANK)
  const [dup, setDup] = useState<string | null>(null)
  const codeRef = useRef<HTMLInputElement>(null)
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setF((x) => ({ ...x, [k]: v }))

  const save = useAction(async () => {
    setDup(null)
    try {
      const r = await api<Course>('/api/v1/admin/lms/courses', {
        body: { ...f, code: f.code.toUpperCase(), duration_hours: Number(f.duration_hours), skills: f.skills.split(',').map((s) => s.trim()).filter(Boolean) },
      })
      toast(`${r.code} created — assign it to employees next`)
      setF(BLANK)
      onCreated()
    } catch (e) {
      // 409: the course code is already taken - show the server's message next to the code field.
      if (e instanceof ApiError && e.status === 409) {
        setDup(e.message)
        codeRef.current?.focus()
        codeRef.current?.select()
        return
      }
      throw e
    }
  })
  const close = () => {
    setDup(null)
    save.setError(null)
    onClose()
  }

  return (
    <Modal open={open} onClose={close} title="New course">
      <form className="space-y-3.5" onSubmit={(e) => { e.preventDefault(); save.run() }}>
        <p className="-mt-2 text-[12.5px] text-muted-foreground">Create the course, then assign it to a department or to all active employees.</p>
        <div className="grid gap-3 sm:grid-cols-[1fr_150px]">
          <Field
            label="Course code"
            hint={dup ? <span id="course-code-error" role="alert" className="font-medium text-danger">{dup}</span> : '2–5 letters, a hyphen and 3 digits, e.g. AWS-201'}
          >
            <input
              ref={codeRef}
              className="field num uppercase"
              required
              autoComplete="off"
              pattern="^[A-Za-z]{2,5}-\d{3}$"
              aria-invalid={dup ? true : undefined}
              aria-describedby={dup ? 'course-code-error' : undefined}
              style={dup ? { borderColor: 'var(--danger)' } : undefined}
              value={f.code}
              onChange={(e) => { set('code', e.target.value); if (dup) setDup(null) }}
            />
          </Field>
          <Field label="Duration (hours)">
            <input className="field num" type="number" inputMode="numeric" min={1} max={200} required value={f.duration_hours} onChange={(e) => set('duration_hours', e.target.value)} />
          </Field>
        </div>
        <Field label="Title">
          <input className="field" required minLength={3} maxLength={120} value={f.title} onChange={(e) => set('title', e.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Track">
            <Select label="Track" className="w-full" value={f.track} onChange={(v) => set('track', v)} options={TRACKS.map((t) => ({ value: t, label: TRACK_LABEL[t] }))} />
          </Field>
          <Field label="Level">
            <Select label="Level" className="w-full" value={f.level} onChange={(v) => set('level', v)} options={LEVELS.map((l) => ({ value: l, label: title(l) }))} />
          </Field>
        </div>
        <Field label="Skills" hint="Comma separated, e.g. AWS, Terraform">
          <input className="field" value={f.skills} onChange={(e) => set('skills', e.target.value)} placeholder="AWS, Terraform" />
        </Field>
        <Field label="Description">
          <textarea className="field min-h-24" maxLength={1000} value={f.description} onChange={(e) => set('description', e.target.value)} />
        </Field>
        <label className="panel-inset flex cursor-pointer items-start gap-2.5 px-3 py-2.5">
          <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={f.mandatory} onChange={(e) => set('mandatory', e.target.checked)} />
          <span>
            <span className="block text-[13px] font-medium text-foreground">Mandatory for assignees</span>
            <span className="block text-xs text-muted-foreground">Shown with a Mandatory badge in every assignee's learning plan.</span>
          </span>
        </label>
        <ErrorNote error={save.error} />
        <div className="flex justify-end gap-2 border-t border-border pt-3.5">
          <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
          <Button type="submit" loading={save.busy}>Create course</Button>
        </div>
      </form>
    </Modal>
  )
}

function AssignCourse({ course, onClose, onDone }: { course: Course | null; onClose: () => void; onDone: () => void }) {
  const depts = useApi<Dept[]>(course ? '/api/v1/admin/departments' : null)
  const [dept, setDept] = useState('')
  const save = useAction(async () => {
    if (!course) return
    const r = await api<{ enrolled: Num }>(`/api/v1/admin/lms/courses/${course.id}/assign`, { body: { department_id: dept ? Number(dept) : null } })
    toast(n(r.enrolled) ? `${fmtInt(n(r.enrolled))} new enrolments for ${course.code}` : 'Everyone in scope was already enrolled', n(r.enrolled) ? 'success' : 'warning')
    setDept('')
    onDone()
  })
  return (
    <Modal open={!!course} onClose={onClose} title={course ? `Assign ${course.code}` : 'Assign course'}>
      <form className="space-y-3.5" onSubmit={(e) => { e.preventDefault(); save.run() }}>
        {course && (
          <div className="panel-inset flex items-start justify-between gap-3 px-3 py-2.5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-foreground">
                <span className="truncate">{course.title}</span>
                {course.mandatory && <Badge tone="danger">Mandatory</Badge>}
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {trackLabel(course.track)} · {title(course.level)} · <span className="num">{n(course.duration_hours)}</span> h
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="num text-[15px] font-semibold text-foreground">{fmtInt(n(course.enrolled))}</div>
              <div className="text-[11px] text-muted-foreground">already enrolled</div>
            </div>
          </div>
        )}
        <Field label="Audience" hint="Only active employees are enrolled; existing enrolments are skipped.">
          <Select
            label="Audience"
            className="w-full"
            value={dept}
            onChange={setDept}
            placeholder="All active employees"
            options={(depts.data ?? []).map((d) => ({ value: String(d.id), label: `${d.name} (${n(d.headcount)})` }))}
          />
        </Field>
        <ErrorNote error={depts.error || save.error} />
        <div className="flex justify-end gap-2 border-t border-border pt-3.5">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.busy} icon={<Send />}>Assign</Button>
        </div>
      </form>
    </Modal>
  )
}
