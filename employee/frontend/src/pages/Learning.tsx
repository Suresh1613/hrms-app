import { Award, BookOpen, CheckCircle2, Clock, GraduationCap, PlayCircle, Save, Sparkles, Target } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useCopilot } from '../components/Copilot'
import { AiBadge, Badge, Button, Card, Empty, ErrorNote, Kpi, PageHeader, PageSkeleton, Progress, Skeleton, StatusBadge, Table, Tabs, toast } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate, title } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { PALETTE, axisStyle, gridStroke, tooltipStyle } from '../lib/theme'

const TRACKS: Record<string, string> = { CLOUD: 'Cloud', PYTHON: 'Python', REACT_TS: 'React + TS', AI_ML: 'AI / ML', SECURITY: 'Security', POSH: 'POSH' }
const LEVEL_TONE = { BEGINNER: 'success', INTERMEDIATE: 'info', ADVANCED: 'violet' } as const
const IST = 'Asia/Kolkata'
const monthKey = (v?: string | null) => (v ? new Date(v).toLocaleDateString('en-CA', { timeZone: IST }).slice(0, 7) : '')
const trackLabel = (t: string) => TRACKS[t] ?? t

/** Per-month counts for the last 6 IST months; undefined when there is nothing to plot. */
function monthly(rows: any[], key: string) {
  const now = new Date()
  const months = Array.from({ length: 6 }, (_, i) => monthKey(new Date(now.getFullYear(), now.getMonth() - 5 + i, 15).toISOString()))
  const s = months.map((m) => rows.filter((r) => monthKey(r[key]) === m).length)
  return s.some(Boolean) ? s : undefined
}

function LevelBadge({ level }: { level: string }) {
  return <Badge tone={LEVEL_TONE[level as keyof typeof LEVEL_TONE] ?? 'neutral'}>{title(level)}</Badge>
}

export default function Learning() {
  const courses = useApi<any[]>('/api/v1/lms/courses')
  const my = useApi<any[]>('/api/v1/lms/my')
  const coach = useApi<any>('/api/v1/ai/career-coach')
  const copilot = useCopilot()
  const [tab, setTab] = useState<'catalog' | 'my' | 'certs'>('catalog')
  const [track, setTrack] = useState('ALL')

  const reload = () => {
    courses.reload()
    my.reload()
    coach.reload()
  }
  const enroll = useAction(async (id: number, name: string) => {
    await api(`/api/v1/lms/enroll/${id}`, { method: 'POST' })
    toast(`Enrolled in ${name}`)
    reload()
  })

  const mine = my.data ?? []
  const chart = useMemo(
    () =>
      Object.entries(TRACKS)
        .map(([k, label]) => {
          const rows = mine.filter((m) => m.track === k)
          const done = rows.reduce((a, m) => a + (m.duration_hours * m.progress) / 100, 0)
          const total = rows.reduce((a, m) => a + m.duration_hours, 0)
          return { track: label, Completed: Math.round(done * 10) / 10, Remaining: Math.round((total - done) * 10) / 10 }
        })
        .filter((r) => r.Completed + r.Remaining > 0),
    [mine],
  )

  if (courses.loading && !courses.data) return <PageSkeleton />
  const all = courses.data ?? []
  const shown = track === 'ALL' ? all : all.filter((c) => c.track === track)
  const certs = mine.filter((m) => m.status === 'COMPLETED')
  const open = mine.filter((m) => m.status !== 'COMPLETED')
  const mandatoryOpen = open.filter((m) => m.mandatory)
  const hoursDone = mine.reduce((a, m) => a + (m.duration_hours * m.progress) / 100, 0)
  const hoursTotal = mine.reduce((a, m) => a + Number(m.duration_hours), 0)
  const recs: any[] = coach.data?.recommended_courses ?? []
  const gaps: string[] = coach.data?.missing_skills ?? []

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Self-service · Growth"
        title="Learning"
        description="CGS Academy courses, your progress by track, AI skill-gap picks and certificates."
        actions={
          <>
            <Button variant="ghost" icon={<Sparkles />} onClick={() => copilot.ask('Which course should I take next to close my skill gaps?')}>Ask Copilot</Button>
            {open.length > 0 && tab !== 'my' && <Button icon={<PlayCircle />} onClick={() => setTab('my')}>Continue learning</Button>}
          </>
        }
      />
      <ErrorNote error={courses.error || my.error || enroll.error} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Enrolled" value={mine.length} icon={<BookOpen />} tone="info" sub={`${mine.filter((m) => m.status === 'IN_PROGRESS').length} in progress`} spark={monthly(mine, 'enrolled_at')} />
        <Kpi label="Certificates" value={certs.length} icon={<Award />} tone="success" sub={mine.length ? `${Math.round((100 * certs.length) / mine.length)}% of enrolments` : 'Complete a course to earn one'} spark={monthly(certs, 'completed_at')} />
        <Kpi label="Learning hours" value={hoursDone} format={(n) => n.toFixed(1)} icon={<Clock />} tone="primary" sub={`of ${hoursTotal.toFixed(1)} h enrolled`} />
        <Kpi label="Mandatory pending" value={mandatoryOpen.length} icon={<Target />} tone={mandatoryOpen.length ? 'danger' : 'success'} sub={mandatoryOpen.length ? mandatoryOpen.map((m) => m.title).join(', ') : 'All compliance courses done'} />
      </div>

      <div className="grid gap-4 xl:grid-cols-5">
        <Card className="xl:col-span-3" title="Hours by track" description="Completed vs remaining hours across your enrolled courses" icon={<GraduationCap />}>
          {chart.length === 0 ? (
            <Empty icon={<GraduationCap />} title="Enroll in a course to start tracking" hint="Hours appear here per track as you make progress." />
          ) : (
            <div className="h-60">
              <ResponsiveContainer>
                <BarChart data={chart} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                  <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="track" tick={axisStyle} axisLine={false} tickLine={false} />
                  <YAxis tick={axisStyle} axisLine={false} tickLine={false} unit="h" />
                  <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--surface-hover)' }} formatter={(v: any) => `${v} h`} />
                  <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="Completed" stackId="h" fill={PALETTE[2]} maxBarSize={40} />
                  <Bar dataKey="Remaining" stackId="h" fill={PALETTE[1]} fillOpacity={0.3} radius={[4, 4, 0, 0]} maxBarSize={40} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        <Card
          className="xl:col-span-2"
          title="AI skill-gap picks"
          description={coach.data?.next_level?.grade ? `Skills to close for ${coach.data.next_level.grade}` : 'Courses matched to your next grade'}
          icon={<Sparkles />}
          action={coach.data && <AiBadge mode={coach.data.ai_mode} />}
        >
          <ErrorNote error={coach.error} />
          {!coach.data ? (
            coach.loading ? <Skeleton className="h-48" /> : null
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-1.5">
                {gaps.length ? gaps.map((s) => <Badge key={s} tone="warning">{s}</Badge>) : <Badge tone="success"><CheckCircle2 /> No gaps for your track</Badge>}
              </div>
              {recs.length === 0 ? (
                <p className="text-[13px] text-muted-foreground">No matching courses right now.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {recs.map((c) => (
                    <li key={c.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                      <span className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-info/10 text-info" aria-hidden><BookOpen className="size-4" /></span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium text-foreground">{c.title}</div>
                        <div className="text-xs text-muted-foreground">{trackLabel(c.track)} · {title(c.level)} · <span className="num">{c.duration_hours} h</span></div>
                      </div>
                      {c.enrollment_status ? (
                        <StatusBadge s={c.enrollment_status} />
                      ) : (
                        <Button size="sm" variant="ghost" disabled={enroll.busy} aria-label={`Enroll in ${c.title}`} onClick={() => enroll.run(c.id, c.title)}>Enroll</Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </Card>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs tabs={[{ id: 'catalog', label: 'Catalog' }, { id: 'my', label: <>My learning <span className="num text-soft">{mine.length}</span></> }, { id: 'certs', label: <>Certificates <span className="num text-soft">{certs.length}</span></> }]} value={tab} onChange={setTab} />
        {tab === 'catalog' && <Tabs tabs={[{ id: 'ALL', label: 'All tracks' }, ...Object.entries(TRACKS).map(([id, label]) => ({ id, label }))]} value={track} onChange={setTrack} />}
      </div>

      {tab === 'catalog' && (
        <Card title="Course catalog" description={`${shown.length} course(s) · ${shown.filter((c) => c.mandatory).length} mandatory · ${shown.filter((c) => c.enrollment_id).length} enrolled`} icon={<BookOpen />}>
          {shown.length === 0 ? (
            <Empty icon={<BookOpen />} title="No courses in this track" hint="Try another track or All tracks." />
          ) : (
            <Table
              rows={shown}
              columns={[
                {
                  key: 'title', label: 'Course',
                  render: (c) => (
                    <div className="min-w-[240px] max-w-[420px] py-2">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-foreground">{c.title}</span>
                        {c.mandatory && <Badge tone="danger">Mandatory</Badge>}
                      </div>
                      <div className="line-clamp-1 text-xs text-muted-foreground" title={c.description}><span className="num">{c.code}</span> · {c.description}</div>
                    </div>
                  ),
                },
                { key: 'track', label: 'Track', className: 'whitespace-nowrap', render: (c) => <span className="text-muted-foreground">{trackLabel(c.track)}</span> },
                { key: 'level', label: 'Level', render: (c) => <LevelBadge level={c.level} /> },
                { key: 'duration_hours', label: 'Hours', className: 'text-right', render: (c) => <span className="num">{c.duration_hours}</span> },
                {
                  key: 'skills', label: 'Skills',
                  render: (c) => {
                    const sk: string[] = c.skills ?? []
                    return (
                      <div className="flex flex-wrap gap-1">
                        {sk.slice(0, 3).map((s) => <Badge key={s} tone="neutral">{s}</Badge>)}
                        {sk.length > 3 && <Badge tone="neutral"><span title={sk.slice(3).join(', ')}>+{sk.length - 3}</span></Badge>}
                      </div>
                    )
                  },
                },
                {
                  key: 'status', label: 'Your status',
                  render: (c) =>
                    c.enrollment_id ? (
                      <div className="flex min-w-[170px] items-center gap-2">
                        <StatusBadge s={c.enrollment_status} />
                        <Progress className="w-14" value={c.progress} tone={c.enrollment_status === 'COMPLETED' ? 'success' : 'primary'} />
                        <span className="num text-xs text-muted-foreground">{c.progress}%</span>
                      </div>
                    ) : (
                      <Button size="sm" variant="ghost" disabled={enroll.busy} icon={<BookOpen />} aria-label={`Enroll in ${c.title}`} onClick={() => enroll.run(c.id, c.title)}>Enroll</Button>
                    ),
                },
              ]}
            />
          )}
        </Card>
      )}

      {tab === 'my' && (
        <Card title="My learning" description="Drag the slider and save; reaching 100% issues your CGS certificate." icon={<PlayCircle />}>
          {mine.length === 0 ? (
            <Empty icon={<BookOpen />} title="You're not enrolled in any course" hint="Pick one from the catalog or the AI skill-gap picks." />
          ) : (
            <Table
              rows={mine}
              columns={[
                {
                  key: 'title', label: 'Course',
                  render: (e) => (
                    <div className="min-w-[220px] py-2">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-foreground">{e.title}</span>
                        {e.mandatory && <Badge tone="danger">Mandatory</Badge>}
                      </div>
                      <div className="text-xs text-muted-foreground">{trackLabel(e.track)} · {title(e.level)} · <span className="num">{e.duration_hours} h</span></div>
                    </div>
                  ),
                },
                { key: 'enrolled_at', label: 'Enrolled', className: 'whitespace-nowrap', render: (e) => <span className="text-muted-foreground">{fmtDate(e.enrolled_at)}</span> },
                { key: 'status', label: 'Status', render: (e) => <StatusBadge s={e.status} /> },
                { key: 'progress', label: 'Progress', render: (e) => <ProgressEditor e={e} onSaved={reload} /> },
              ]}
            />
          )}
        </Card>
      )}

      {tab === 'certs' && (
        <Card title="Certificates" description="Issued automatically when a course reaches 100%." icon={<Award />}>
          {certs.length === 0 ? (
            <Empty icon={<Award />} title="No certificates yet" hint="Complete a course to earn a CGS certificate." />
          ) : (
            <Table
              rows={certs}
              columns={[
                { key: 'certificate_no', label: 'Certificate no.', className: 'whitespace-nowrap', render: (c) => <span className="num text-foreground">{c.certificate_no}</span> },
                { key: 'title', label: 'Course', render: (c) => <span className="font-medium text-foreground">{c.title}</span> },
                { key: 'track', label: 'Track', className: 'whitespace-nowrap', render: (c) => <span className="text-muted-foreground">{trackLabel(c.track)}</span> },
                { key: 'level', label: 'Level', render: (c) => <LevelBadge level={c.level} /> },
                { key: 'duration_hours', label: 'Hours', className: 'text-right', render: (c) => <span className="num">{c.duration_hours}</span> },
                { key: 'completed_at', label: 'Completed', className: 'whitespace-nowrap', render: (c) => fmtDate(c.completed_at) },
              ]}
            />
          )}
        </Card>
      )}
    </div>
  )
}

function ProgressEditor({ e, onSaved }: { e: any; onSaved: () => void }) {
  const [v, setV] = useState<number>(e.progress)
  useEffect(() => setV(e.progress), [e.progress])
  const save = useAction(async () => {
    const res = await api(`/api/v1/lms/enrollments/${e.id}`, { method: 'PATCH', body: { progress: v } })
    toast(res.status === 'COMPLETED' ? `Completed! Certificate ${res.certificate_no}` : `Progress saved · ${res.progress}%`)
    onSaved()
  })
  if (e.status === 'COMPLETED') {
    return (
      <div className="flex min-w-[260px] items-center gap-2 text-xs text-muted-foreground">
        <CheckCircle2 className="size-3.5 text-success" aria-hidden />
        Completed {fmtDate(e.completed_at)} · <span className="num text-foreground">{e.certificate_no}</span>
      </div>
    )
  }
  const dirty = v !== e.progress
  return (
    <div className="min-w-[300px] py-2">
      <div className="flex items-center gap-3">
        <input type="range" min={0} max={100} step={5} value={v} onChange={(ev) => setV(Number(ev.target.value))} className="w-32" aria-label={`Progress for ${e.title}`} />
        <span className="num w-10 text-right text-[13px] font-medium text-foreground">{v}%</span>
        <Button size="sm" variant={dirty ? 'primary' : 'ghost'} loading={save.busy} disabled={!dirty} onClick={() => save.run()} icon={<Save />}>{v >= 100 ? 'Mark complete' : 'Save'}</Button>
      </div>
      <div className="mt-1 text-[11.5px] text-muted-foreground">≈ <span className="num">{((e.duration_hours * (100 - v)) / 100).toFixed(1)}</span> h left</div>
      {save.error != null && <div role="alert" className="mt-1 text-xs text-danger">{save.error instanceof Error ? save.error.message : String(save.error)}</div>}
    </div>
  )
}
