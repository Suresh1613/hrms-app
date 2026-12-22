import { Award, BookOpen, Briefcase, CheckCircle2, Compass, ListChecks, MessageCircle, RefreshCw, Star, Target, TrendingUp, XCircle } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { CartesianGrid, Line, LineChart, PolarAngleAxis, RadialBar, RadialBarChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useCopilot } from '../components/Copilot'
import { Markdown } from '../components/Markdown'
import { AiBadge, Badge, Button, Card, Empty, ErrorNote, Kpi, PageHeader, PageSkeleton, Progress, StatusBadge, Table, toast, toneColor, type Tone } from '../components/ui'
import { api } from '../lib/api'
import { title } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { axisStyle, gridStroke, tooltipStyle } from '../lib/theme'
import { useDataChanged } from '../lib/useDataChanged'

export default function Career() {
  const coach = useApi<any>('/api/v1/ai/career-coach')
  const copilot = useCopilot()
  const navigate = useNavigate()
  const [enrolling, setEnrolling] = useState<number | null>(null)
  const enroll = useAction(async (id: number, name: string) => {
    setEnrolling(id)
    try {
      await api(`/api/v1/lms/enroll/${id}`, { method: 'POST' })
      toast(`Enrolled in ${name}`)
      coach.reload()
    } finally {
      setEnrolling(null)
    }
  })
  // Copilot actions (enrolments, OKR updates) change the coach's inputs.
  useDataChanged(coach.reload)

  const header = (desc?: string, actions?: ReactNode) => (
    <PageHeader eyebrow="AI · Career" title="AI Career Coach" description={desc ?? 'Promotion readiness, skill gaps and a growth plan built from your own HR data.'} actions={actions} />
  )

  if (coach.loading && !coach.data) return <PageSkeleton />
  const d = coach.data
  if (!d)
    return (
      <div className="space-y-4">
        {header()}
        <Card>
          <ErrorNote error={coach.error} />
          <Empty icon={<Compass />} title="Career coach unavailable" hint="We couldn't load your career data. Try again in a moment." />
          <div className="flex justify-center"><Button variant="ghost" size="sm" icon={<RefreshCw />} onClick={() => coach.reload()}>Retry</Button></div>
        </Card>
      </div>
    )

  const r = Number(d.promotion_readiness)
  const next = d.next_level?.grade ?? d.current.grade
  const okr = d.okr_avg_progress != null ? Number(d.okr_avg_progress) : null
  const avgRating = d.avg_rating != null ? Number(d.avg_rating) : null
  const ratings: number[] = (d.ratings ?? []).map(Number)
  const ratingDelta = ratings.length > 1 && ratings[ratings.length - 2] ? (100 * (ratings[ratings.length - 1] - ratings[ratings.length - 2])) / ratings[ratings.length - 2] : undefined
  const skills: string[] = d.skills ?? []
  const missing: string[] = d.missing_skills ?? []
  const completed: string[] = d.completed_courses ?? []
  const courses: any[] = d.recommended_courses ?? []
  // Same weighting the coach uses: 40% OKR progress, 40% manager rating, up to 20% tenure (5 pts/year, max 4 years).
  const parts: { label: string; pts: number; max: number; tone: Tone; note?: string }[] = [
    { label: 'OKR progress', pts: Math.round((okr ?? 50) * 0.4), max: 40, tone: 'success', note: okr == null ? 'no OKRs yet, 50% assumed' : undefined },
    { label: 'Manager rating', pts: Math.round(((avgRating ?? 3) / 5) * 40), max: 40, tone: 'warning', note: avgRating == null ? 'no reviews yet, 3.0 assumed' : undefined },
    { label: 'Tenure', pts: Math.round(Math.min(d.current.tenure_years, 4) * 5), max: 20, tone: 'info' },
  ]
  const band: { label: string; tone: Tone } = r >= 75 ? { label: 'Ready to discuss', tone: 'success' } : r >= 50 ? { label: 'On track', tone: 'info' } : { label: 'Building up', tone: 'warning' }

  return (
    <div className="space-y-4">
      {header(`${d.current.designation} · ${d.current.grade} → ${next}`, (
        <>
          <Button variant="ghost" icon={<Target />} onClick={() => navigate('/performance')}>Update OKRs</Button>
          <Button icon={<MessageCircle />} onClick={() => copilot.ask(`How do I get promoted from ${d.current.grade} to ${next}?`)}>Ask Copilot</Button>
        </>
      ))}
      <ErrorNote error={coach.error || enroll.error} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Current grade" value={0} format={() => d.current.grade} icon={<Briefcase />} tone="primary" sub={d.current.designation} />
        <Kpi label="Tenure (years)" value={d.current.tenure_years} format={(n) => n.toFixed(1)} icon={<Award />} tone="info" sub="Counts up to 4 years" />
        <Kpi label="OKR avg progress" value={okr ?? 0} format={(n) => (okr == null ? '—' : `${n.toFixed(0)}%`)} icon={<Target />} tone="success" sub="Across your OKRs" />
        <Kpi label="Avg manager rating" value={avgRating ?? 0} format={(n) => (avgRating == null ? '—' : n.toFixed(2))} icon={<Star />} tone="warning"
          sub={`${ratings.length} cycle${ratings.length === 1 ? '' : 's'} · out of 5`} delta={ratingDelta} spark={ratings} />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card title="Promotion readiness" description={`${d.current.grade} → ${next}`} icon={<Compass />} action={<Badge tone={band.tone}>{band.label}</Badge>}>
          <div className="relative h-44">
            <ResponsiveContainer>
              <RadialBarChart innerRadius="74%" outerRadius="100%" data={[{ name: 'Readiness', value: r, fill: toneColor(band.tone) }]} startAngle={210} endAngle={-30}>
                <PolarAngleAxis type="number" domain={[0, 100]} tick={false} />
                <RadialBar dataKey="value" cornerRadius={20} background={{ fill: 'var(--field-inset)' }} />
              </RadialBarChart>
            </ResponsiveContainer>
            <div className="absolute inset-0 grid place-items-center text-center">
              <div>
                <div className="num text-[30px] font-semibold leading-none text-foreground">{r}%</div>
                <div className="mt-1.5 text-xs text-muted-foreground">ready for {next}</div>
              </div>
            </div>
          </div>
          <ul className="mt-2 space-y-2.5" aria-label="Readiness breakdown">
            {parts.map((p) => (
              <li key={p.label}>
                <div className="mb-1 flex items-baseline justify-between gap-2 text-[12.5px]">
                  <span className="text-medium">{p.label}{p.note && <span className="ml-1 text-soft">({p.note})</span>}</span>
                  <span className="num text-foreground">{p.pts}<span className="text-soft"> / {p.max}</span></span>
                </div>
                <Progress value={(100 * p.pts) / p.max} tone={p.tone} />
              </li>
            ))}
          </ul>
        </Card>

        <Card className="xl:col-span-2" title="Your growth plan" description="Built from your OKRs, review ratings, tenure and skill gaps" icon={<TrendingUp />} action={<AiBadge mode={d.ai_mode} />}>
          <Markdown text={d.narrative} className="text-sm" />
          {missing.length > 0 && (
            <div className="panel-inset mt-4 flex flex-wrap items-center gap-2 px-3 py-2.5 text-[12.5px]">
              <span className="text-muted-foreground">Focus skills for {next}:</span>
              {missing.slice(0, 3).map((s) => <Badge key={s} tone="neutral">{s}</Badge>)}
            </div>
          )}
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="Manager rating trend" description="Manager review score per cycle, 1–5 scale" icon={<Star />}>
          {ratings.length === 0 ? <Empty icon={<Star />} title="No manager ratings yet" hint="Ratings appear after your first review cycle." /> : (
            <div className="h-56">
              <ResponsiveContainer>
                <LineChart data={ratings.map((v, i) => ({ cycle: `Cycle ${i + 1}`, rating: v }))} margin={{ top: 12, right: 12, left: -20, bottom: 0 }}>
                  <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="cycle" tick={axisStyle} axisLine={false} tickLine={false} />
                  <YAxis domain={[1, 5]} ticks={[1, 2, 3, 4, 5]} tick={axisStyle} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={tooltipStyle} cursor={{ stroke: gridStroke }} />
                  {avgRating != null && (
                    <ReferenceLine y={avgRating} stroke="var(--text-soft)" strokeDasharray="4 4"
                      label={{ value: `Avg ${avgRating.toFixed(2)}`, position: 'insideTopRight', fill: 'var(--text-soft)', fontSize: 11 }} />
                  )}
                  <Line type="monotone" dataKey="rating" name="Rating" stroke="var(--warning)" strokeWidth={2} dot={{ r: 3, fill: 'var(--card)', strokeWidth: 2 }} activeDot={{ r: 5 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        <Card title="Skills gap" description={`What you have vs the ${next} track`} icon={<ListChecks />}>
          <div className="eyebrow mb-2">You have · <span className="num">{skills.length}</span></div>
          <div className="flex flex-wrap gap-1.5">
            {skills.length ? skills.map((s, i) => <Badge key={`${s}-${i}`} tone="success"><CheckCircle2 />{s}</Badge>) : <span className="text-[12.5px] text-muted-foreground">Add skills on your profile</span>}
          </div>
          <div className="eyebrow mb-2 mt-4">Missing for {next} · <span className="num">{missing.length}</span></div>
          <div className="flex flex-wrap gap-1.5">
            {missing.length ? missing.map((s) => <Badge key={s} tone="danger"><XCircle />{s}</Badge>) : <span className="text-[12.5px] text-success">No gaps for your department track</span>}
          </div>
          {completed.length > 0 && (
            <>
              <div className="eyebrow mb-2 mt-4">Completed courses · <span className="num">{completed.length}</span></div>
              <ul className="space-y-1 text-[12.5px] text-muted-foreground">
                {completed.map((c) => <li key={c} className="flex items-center gap-1.5"><CheckCircle2 className="size-3.5 shrink-0 text-success" aria-hidden /><span className="truncate">{c}</span></li>)}
              </ul>
            </>
          )}
        </Card>
      </div>

      <Card title="Recommended courses" description="Catalog courses that close your open skill gaps" icon={<BookOpen />}
        action={<Link to="/learning" className="rounded-[6px] text-xs text-info hover:underline focus-visible:outline-2 focus-visible:outline-[var(--ring)]">Course catalog →</Link>}>
        {courses.length === 0 ? <Empty icon={<BookOpen />} title="No course recommendations" hint="Nothing in the catalog matches your open skill gaps right now." /> : (
          <Table
            rows={courses}
            columns={[
              { key: 'title', label: 'Course', render: (c) => (
                <div className="min-w-0 py-1.5">
                  <div className="font-medium text-foreground">{c.title}</div>
                  {c.code && <div className="num text-[11px] text-soft">{c.code}</div>}
                </div>
              ) },
              { key: 'track', label: 'Track · level', className: 'whitespace-nowrap text-muted-foreground', render: (c) => `${title(c.track)} · ${title(c.level)}` },
              { key: 'duration_hours', label: 'Duration', className: 'text-right whitespace-nowrap', render: (c) => <span className="num">{c.duration_hours} h</span> },
              { key: 'skills', label: 'Skills covered', render: (c) => (
                <div className="flex flex-wrap gap-1 py-1.5">
                  {(c.skills ?? []).map((s: string) => missing.includes(s)
                    ? <Badge key={s} tone="danger"><Target />{s}<span className="sr-only"> (closes a gap)</span></Badge>
                    : <Badge key={s} tone="neutral">{s}</Badge>)}
                </div>
              ) },
              { key: 'status', label: 'Status', className: 'text-right whitespace-nowrap', render: (c) => c.enrollment_status ? <StatusBadge s={c.enrollment_status} /> : (
                <Button size="sm" aria-label={`Enroll in ${c.title}`} loading={enrolling === c.id} disabled={enroll.busy} onClick={() => enroll.run(c.id, c.title)}>Enroll</Button>
              ) },
            ]}
          />
        )}
        {courses.some((c) => (c.skills ?? []).some((s: string) => missing.includes(s))) && (
          <p className="mt-2 flex items-center gap-1.5 text-[11.5px] text-muted-foreground"><Target className="size-3 text-danger" aria-hidden />Highlighted skills close a gap for {next}.</p>
        )}
      </Card>
    </div>
  )
}
