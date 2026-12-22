import { Activity, AlertTriangle, ArrowRight, ArrowUpRight, Check, CheckCheck, Copy, Database, Download, FileText, Flame, Frown, LifeBuoy, ListChecks, Loader2, Play, RefreshCw, ScanSearch, Search, ShieldAlert, ShieldCheck, Sparkles, Tags, TrendingDown, UserCheck, UserSearch, Users, Wallet, Wand2, X } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { AnomalyReport, type AnomalyReportData } from '../components/AnomalyReport'
import { useCopilot } from '../components/Copilot'
import { EChart } from '../components/EChart'
import { EmployeePicker, money, n, qs, shortDay, shortMonth, useDebounced, type EmpLite } from '../components/kit'
import { Markdown } from '../components/Markdown'
import { AiBadge, Avatar, Badge, Button, Card, cx, Empty, ErrorNote, Field, Kpi, Modal, PageHeader, Progress, Skeleton, StatusBadge, Table, Tabs, toast, toneColor, type Tone } from '../components/ui'
import { api, download } from '../lib/api'
import { fmtMonth, title } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { axisStyle, gridStroke, PALETTE, RISK_COLORS, tooltipStyle, useTheme } from '../lib/theme'

/* ---------- chart styling (Halcyon tokens) ---------- */
// theme.axisStyle carries `stroke`; on tick text that outlines the glyphs, so ticks get it as `fill`.
const AXIS = { tick: { fill: axisStyle.stroke, fontSize: axisStyle.fontSize }, axisLine: false, tickLine: false } as const
const TT = {
  contentStyle: tooltipStyle,
  cursor: { fill: 'var(--surface-hover)' },
  itemStyle: { color: 'var(--foreground)', padding: 0 },
  labelStyle: { color: 'var(--muted-foreground)', marginBottom: 2 },
}
const TT_LINE = { ...TT, cursor: { stroke: 'var(--border-strong)', strokeDasharray: '3 3' } }
const LEGEND = { wrapperStyle: { fontSize: 12, color: 'var(--muted-foreground)' }, iconType: 'circle', iconSize: 8 } as const
const pctOf = (part: number, whole: number) => (whole ? Math.round((100 * part) / whole) : 0)
const fmtN = (v: unknown) => n(v).toLocaleString('en-IN')

/** ECharts cannot read CSS variables, so resolve the axis/grid tokens for the active theme. */
function useInk() {
  const { theme } = useTheme()
  return useMemo(() => {
    const css = getComputedStyle(document.documentElement)
    const v = (k: string) => css.getPropertyValue(k).trim() || undefined
    return { theme, soft: v('--text-soft'), border: v('--border') }
  }, [theme])
}

const TABS = [
  { id: 'attrition', label: 'Attrition risk', icon: TrendingDown, ask: 'Which departments have the highest flight risk, and which retention actions should HR prioritise this month?' },
  { id: 'sql', label: 'NL → SQL', icon: Database, ask: 'Suggest five high-value HR analytics questions I should ask about our workforce data this week.' },
  { id: 'resume', label: 'Resume ranking', icon: UserSearch, ask: 'Which open requisitions have the weakest candidate pipelines, and what should recruiting do next?' },
  { id: 'anomalies', label: 'Payroll anomalies', icon: ScanSearch, ask: 'What should I check before locking this month\'s payroll run?' },
  { id: 'documents', label: 'Documents', icon: FileText, ask: 'Which HR letters are due this month (appraisals, experience certificates, offers)?' },
  { id: 'triage', label: 'Helpdesk triage', icon: LifeBuoy, ask: 'Summarise the open helpdesk tickets at risk of breaching SLA and who should pick them up.' },
] as const
type TabId = (typeof TABS)[number]['id']

export default function CommandCenter() {
  const [sp, setSp] = useSearchParams()
  const tab: TabId = TABS.find((t) => t.id === sp.get('tab'))?.id ?? 'attrition'
  const current = TABS.find((t) => t.id === tab) ?? TABS[0]
  const ai = useApi<any>('/api/v1/admin/ai/status')
  const copilot = useCopilot()
  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="AI workspace"
        title="AI Command Center"
        description="Explainable flight risk, read-only analytics, resume ranking, payroll controls, letters and ticket triage."
        actions={
          <>
            {ai.data && <AiBadge mode={ai.data.mode} />}
            <Button variant="ghost" icon={<Sparkles />} onClick={() => copilot.ask(current.ask)}>Ask Copilot</Button>
          </>
        }
      />
      {ai.data?.notice && <Notice>{ai.data.notice}</Notice>}
      <Tabs
        tabs={TABS.map(({ id, label, icon: Icon }) => ({ id, label: <><Icon className="size-3.5" aria-hidden />{label}</> }))}
        value={tab}
        onChange={(t) => setSp({ tab: t })}
      />
      {tab === 'attrition' && <Attrition />}
      {tab === 'sql' && <NlSql />}
      {tab === 'resume' && <ResumeRank />}
      {tab === 'anomalies' && <Anomalies />}
      {tab === 'documents' && <Documents />}
      {tab === 'triage' && <Triage />}
    </div>
  )
}

/* ---------- small local pieces ---------- */
function Notice({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex items-start gap-2 rounded-[10px] border border-warning/25 bg-warning/8 px-3 py-2.5 text-[13px] text-warning">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </div>
  )
}

/** Wrapping text chips (Badge look, but long factor strings may wrap). */
function Chips({ items, tone = 'neutral' }: { items?: (string | null | undefined)[] | null; tone?: Tone }) {
  const list = (items ?? []).filter(Boolean) as string[]
  if (!list.length) return <span className="text-xs text-soft">—</span>
  return (
    <div className="flex flex-wrap gap-1">
      {list.map((s, i) => <Badge key={i} tone={tone} className="!whitespace-normal">{s}</Badge>)}
    </div>
  )
}

function ChipGroup({ label, items, tone }: { label: string; items?: string[] | null; tone: Tone }) {
  return (
    <div>
      <div className="eyebrow mb-1">{label}</div>
      <Chips items={items} tone={tone} />
    </div>
  )
}

/* ---------------- Attrition ---------------- */
const BANDS = ['Low', 'Medium', 'High', 'Critical'] as const
const BAND_META: Record<(typeof BANDS)[number], { tone: Tone; icon: ReactNode }> = {
  Low: { tone: 'success', icon: <ShieldCheck /> },
  Medium: { tone: 'warning', icon: <Activity /> },
  High: { tone: 'danger', icon: <AlertTriangle /> },
  Critical: { tone: 'danger', icon: <Flame /> },
}
const riskTone = (s: number): Tone => (s >= 50 ? 'danger' : s >= 30 ? 'warning' : 'success')

function Attrition() {
  const [band, setBand] = useState('')
  const [dept, setDept] = useState('')
  const [q, setQ] = useState('')
  const dq = useDebounced(q.trim(), 300)
  const [planFor, setPlanFor] = useState<any>(null)
  // Search runs server-side (name / CGS code over the whole view), not over the top-60 page.
  const a = useApi<any>(`/api/v1/admin/ai/attrition${qs({ band, department: dept, q: dq })}`)
  const copilot = useCopilot()
  const ink = useInk()
  const refresh = useAction(async () => {
    const r = await api('/api/v1/admin/ai/attrition/refresh', { method: 'POST' })
    toast(`Risk model refreshed for ${fmtN(r.employees)} employees`)
    a.reload()
  })

  const scatter = useMemo(() => {
    const pts: any[] = a.data?.scatter ?? []
    const axis = (name: string, gap: number) => ({
      type: 'value', name, nameLocation: 'middle', nameGap: gap, nameTextStyle: { color: ink.soft, fontSize: 11 },
      axisLabel: { color: ink.soft, fontSize: 11 }, axisLine: { show: false }, axisTick: { show: false },
      splitLine: { lineStyle: { color: ink.border, type: 'dashed' } },
    })
    return {
      grid: { left: 56, right: 16, top: 36, bottom: 44 },
      legend: { top: 0, left: 0, data: [...BANDS] },
      tooltip: { trigger: 'item', formatter: (p: any) => `<b>${p.value[3]}</b> · ${p.seriesName} risk<br/>Tenure ${p.value[0]} yrs<br/>Overtime ${p.value[1]} h (90d)<br/>Risk score ${p.value[2]}` },
      xAxis: axis('Tenure (years)', 28),
      yAxis: axis('Overtime h (90d)', 40),
      series: BANDS.map((b) => ({
        name: b, type: 'scatter',
        data: pts.filter((p) => p.band === b).map((p) => [n(p.tenure), n(p.overtime), n(p.risk), p.emp_code]),
        symbolSize: (v: number[]) => 5 + v[2] / 9,
        itemStyle: { color: RISK_COLORS[b], opacity: 0.72 },
        emphasis: { focus: 'series' },
      })),
    }
  }, [a.data, ink])

  const byDept: { name: string; avg: number; high: number; headcount: number }[] = useMemo(
    () => (a.data?.by_department ?? []).map((d: any) => ({ name: d.department, avg: n(d.avg_risk), high: n(d.high_risk), headcount: n(d.headcount) })),
    [a.data],
  )
  const bandCount = (b: string) => n((a.data?.bands ?? []).find((x: any) => x.risk_band === b)?.n)
  const workforce = BANDS.reduce((s, b) => s + bandCount(b), 0)
  const rows: any[] = a.data?.employees ?? []
  const total = n(a.data?.total)
  const filtered = !!(band || dept || q)
  const clear = () => {
    setBand('')
    setDept('')
    setQ('')
  }

  if (a.loading && !a.data)
    return (
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{BANDS.map((b) => <Skeleton key={b} className="h-[104px]" />)}</div>
        <div className="grid gap-4 xl:grid-cols-5"><Skeleton className="h-96 xl:col-span-3" /><Skeleton className="h-96 xl:col-span-2" /></div>
      </div>
    )
  return (
    <div className="space-y-4">
      <ErrorNote error={a.error || refresh.error} />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {BANDS.map((b) => {
          const on = band === b
          const count = bandCount(b)
          return (
            <div key={b} className={cx('relative rounded-[16px]', on && 'ring-2 ring-primary/45 ring-offset-2 ring-offset-background')}>
              <Kpi label={`${b} risk`} value={count} icon={BAND_META[b].icon} tone={BAND_META[b].tone} sub={on ? 'Filtering the list below' : `${pctOf(count, workforce)}% of workforce`} />
              <button
                type="button" aria-pressed={on} onClick={() => setBand(on ? '' : b)}
                aria-label={`${on ? 'Clear the' : 'Show only'} ${b} risk filter (${count.toLocaleString('en-IN')} employees)`}
                className="absolute inset-0 rounded-[16px] transition-colors hover:bg-hover/40"
              />
            </div>
          )
        })}
      </div>

      <div className="grid gap-4 xl:grid-cols-5">
        <Card
          className="xl:col-span-3" title="Risk map: tenure vs overtime" icon={<TrendingDown />}
          description={`Bubble size = risk score · ${fmtN(total)} employees in view`}
          action={<Button size="sm" variant="ghost" icon={<RefreshCw />} loading={refresh.busy} onClick={() => refresh.run()}>Refresh model</Button>}
        >
          <div role="img" aria-label={`Scatter of tenure against 90-day overtime for ${fmtN(total)} employees, coloured by risk band`}>
            <EChart option={scatter as any} height={330} />
          </div>
          {a.data?.model && <p className="mt-2 text-xs text-soft">{a.data.model}</p>}
        </Card>
        <Card className="xl:col-span-2" title="Average risk by department" description="Click a bar, or use the department filter, to focus the list.">
          {byDept.length === 0 ? <Empty icon={<Users />} title="No department data" hint="Refresh the risk model to rebuild the features." /> : (
            <div style={{ height: Math.max(300, byDept.length * 30) }} role="img" aria-label="Horizontal bar chart of average attrition risk score by department">
              <ResponsiveContainer>
                <BarChart data={byDept} layout="vertical" margin={{ top: 0, left: 0, right: 12, bottom: 0 }} barCategoryGap="28%">
                  <CartesianGrid stroke={gridStroke} horizontal={false} strokeDasharray="3 3" />
                  <XAxis type="number" domain={[0, 100]} {...AXIS} />
                  <YAxis type="category" dataKey="name" width={140} {...AXIS} />
                  <Tooltip {...TT} formatter={(v: any, name: any) => [v, name]} />
                  <Bar
                    dataKey="avg" name="Avg risk score" radius={[0, 4, 4, 0]} cursor="pointer"
                    onClick={(d: any) => {
                      const name = String(d?.payload?.name ?? d?.name ?? '')
                      setDept(dept === name ? '' : name)
                    }}
                  >
                    {byDept.map((d) => (
                      <Cell key={d.name} fill={RISK_COLORS[d.avg >= 50 ? 'High' : d.avg >= 30 ? 'Medium' : 'Low']} fillOpacity={dept && dept !== d.name ? 0.3 : 1} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>
      </div>

      <Card
        title="Highest-risk employees" icon={<Users />}
        description={`${fmtN(total)} match${total === 1 ? 'es' : ''} · showing the top ${rows.length} by risk score`}
        action={filtered && <Button size="sm" variant="subtle" icon={<X />} onClick={clear}>Clear filters</Button>}
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Tabs tabs={[{ id: '', label: 'All bands' }, ...BANDS.map((b) => ({ id: b as string, label: b }))]} value={band} onChange={setBand} />
          <select aria-label="Department" className="field !w-auto min-w-[190px]" value={dept} onChange={(e) => setDept(e.target.value)}>
            <option value="">All departments</option>
            {byDept.map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
          </select>
          <div className="relative w-full sm:ml-auto sm:w-64">
            {a.loading
              ? <Loader2 className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 animate-spin text-soft" aria-hidden />
              : <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-soft" aria-hidden />}
            <input
              type="search" className="field !pl-8" aria-label="Search by name or CGS code" placeholder="Search name or CGS code…"
              maxLength={80} value={q} onChange={(e) => setQ(e.target.value)}
            />
          </div>
        </div>
        <Table
          rows={rows}
          empty={filtered ? 'No employees match these filters' : 'No risk data yet - refresh the model'}
          columns={[
            {
              key: 'emp', label: 'Employee', render: (e) => (
                <div className="flex min-w-[210px] items-center gap-2.5">
                  <Avatar name={e.full_name} size={28} />
                  <div className="min-w-0">
                    <div className="truncate font-medium text-foreground">{e.full_name}</div>
                    <div className="truncate text-xs text-muted-foreground"><span className="num">{e.emp_code}</span> · {e.designation} · {e.grade}</div>
                  </div>
                </div>
              ),
            },
            { key: 'department', label: 'Department', className: 'whitespace-nowrap' },
            {
              key: 'risk', label: 'Risk', render: (e) => (
                <div className="w-32">
                  <div className="mb-1 flex items-center justify-between gap-2"><span className="num text-[13px] font-semibold text-foreground">{e.risk_score}</span><StatusBadge s={e.risk_band} /></div>
                  <Progress value={n(e.risk_score)} tone={riskTone(n(e.risk_score))} />
                </div>
              ),
            },
            { key: 'factors', label: 'Why (explainable factors)', className: 'min-w-[260px] py-2', render: (e) => <Chips items={e.factors} tone="warning" /> },
            {
              key: 'metrics', label: 'Signals', render: (e) => (
                <span className="num whitespace-nowrap text-xs text-muted-foreground">
                  {n(e.overtime_hours_90d)}h OT · {e.late_days_90d} late · {n(e.tenure_years)}y · pay {n(e.comp_ratio).toFixed(2)}×
                </span>
              ),
            },
            {
              key: 'act', label: <span className="sr-only">Actions</span>, className: 'text-right', render: (e) => (
                <Button size="sm" variant="ghost" icon={<Wand2 />} aria-label={`Retention plan for ${e.full_name}`} onClick={() => setPlanFor(e)}>Retention plan</Button>
              ),
            },
          ]}
        />
      </Card>
      <PlanModal emp={planFor} onClose={() => setPlanFor(null)} onAsk={(t) => copilot.ask(t)} />
    </div>
  )
}

function PlanModal({ emp, onClose, onAsk }: { emp: any; onClose: () => void; onAsk: (t: string) => void }) {
  const p = useApi<any>(emp ? `/api/v1/admin/ai/attrition/${emp.employee_id}/plan` : null)
  // useApi keeps the previous employee's plan until the new one lands - only render a matching one.
  const d = p.data && emp && String(p.data.employee?.employee_id) === String(emp.employee_id) ? p.data : null
  return (
    <Modal open={!!emp} onClose={onClose} title={emp ? `Retention plan · ${emp.full_name}` : ''} wide>
      {p.loading ? <Skeleton className="h-64" /> : p.error ? <ErrorNote error={p.error} /> : !d ? <Skeleton className="h-64" /> : (
        <div className="grid gap-4 md:grid-cols-5">
          <div className="space-y-4 md:col-span-2">
            <div className="panel-inset p-4">
              <div className="flex items-center justify-between gap-2"><span className="text-[12.5px] text-muted-foreground">Risk score</span><StatusBadge s={d.employee.risk_band} /></div>
              <div className="mt-1.5 num text-[28px] font-semibold leading-none text-foreground">{d.employee.risk_score}<span className="text-sm font-normal text-soft">/100</span></div>
              <Progress value={n(d.employee.risk_score)} tone={riskTone(n(d.employee.risk_score))} className="mt-3" />
            </div>
            <section>
              <div className="eyebrow mb-1.5">Risk factors</div>
              <Chips items={d.factors} tone="warning" />
            </section>
            <section>
              <div className="eyebrow mb-1.5">Recommended actions</div>
              <ul className="space-y-1.5 text-[13px] text-foreground">
                {d.actions.map((x: string) => <li key={x} className="flex gap-2"><Check className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden />{x}</li>)}
              </ul>
            </section>
            <Button size="sm" variant="ghost" icon={<Sparkles />} onClick={() => onAsk(`Draft a stay-interview agenda for ${emp.emp_code} (${emp.full_name}) addressing: ${d.factors.join('; ')}`)}>
              Stay-interview agenda via Copilot
            </Button>
          </div>
          <div className="panel-inset p-4 md:col-span-3">
            <div className="mb-2 flex items-center justify-between gap-2"><span className="text-[13px] font-semibold text-foreground">30-60-90 day plan</span><AiBadge mode={d.ai_mode} /></div>
            <Markdown text={d.plan} />
          </div>
        </div>
      )}
    </Modal>
  )
}

/* ---------------- NL-to-SQL ---------------- */
const EXAMPLES = [
  'Headcount by department',
  'Which departments have the highest flight risk?',
  'WFH vs office days by department in the last 30 days',
  'Average overtime and late marks by department',
  'Helpdesk tickets and SLA breaches by category',
  'Approved leave days by type in the last 90 days',
  'Expense claims by category',
  'Recruitment pipeline by stage with average fit score',
  'Monthly payroll gross, net and TDS',
  'Learning completions by track',
]

function NlSql() {
  const [q, setQ] = useState('')
  const [res, setRes] = useState<any>(null)
  const run = useAction(async (question: string) => {
    setQ(question)
    setRes(await api('/api/v1/admin/ai/nl-sql', { body: { question } }))
  })
  const cols: string[] = res?.columns ?? []
  const numeric = useMemo(() => new Set((res?.columns ?? []).filter((c: string) => (res?.rows ?? []).some((r: any) => typeof r[c] === 'number'))), [res])
  const copy = (text: string, what: string) => navigator.clipboard.writeText(text).then(() => toast(`${what} copied`), () => toast('Clipboard unavailable', 'danger'))
  return (
    <div className="space-y-4">
      <Card title="Ask your HR data" icon={<Database />} description="Runs one read-only SELECT on the cgs_readonly role over non-PII analytics views (max 500 rows). Every query is audited.">
        <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); if (q.trim().length >= 3) run.run(q.trim()) }}>
          <input className="field flex-1" aria-label="Question about your HR data" value={q} maxLength={500} placeholder="e.g. Which departments have the most late marks this month?" onChange={(e) => setQ(e.target.value)} />
          <Button type="submit" loading={run.busy} disabled={q.trim().length < 3} icon={<Play />}>Run query</Button>
        </form>
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="eyebrow mr-1">Try</span>
          {EXAMPLES.map((x) => (
            <button key={x} type="button" onClick={() => run.run(x)} disabled={run.busy}
              className="rounded-[8px] border border-border bg-card px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50">
              {x}
            </button>
          ))}
        </div>
      </Card>
      <ErrorNote error={run.error} />
      {run.busy && !res && <div className="grid gap-4 xl:grid-cols-5"><Skeleton className="h-72 xl:col-span-2" /><Skeleton className="h-72 xl:col-span-3" /></div>}
      {res && (
        <div className="grid gap-4 xl:grid-cols-5">
          <Card className="xl:col-span-2" title="Generated SQL" icon={<Database />} description={res.explanation} action={<AiBadge mode={res.ai_mode} />}>
            <pre className="panel-inset max-h-72 overflow-auto whitespace-pre-wrap p-3 font-mono text-xs leading-relaxed text-foreground scrollbar-thin">{res.sql}</pre>
            <div className="mt-3 flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="num">{fmtN(res.rows.length)} row{res.rows.length === 1 ? '' : 's'} · {cols.length} column{cols.length === 1 ? '' : 's'}</span>
              <Button size="sm" variant="ghost" icon={<Copy />} onClick={() => copy(res.sql, 'SQL')}>Copy SQL</Button>
            </div>
            {res.notice && <p className="mt-2 text-xs text-warning">{res.notice}</p>}
          </Card>
          <Card className="xl:col-span-3" title={res.question} description={res.chart ? `${title(res.chart.type)} chart of ${res.chart.y.map(title).join(', ')} by ${title(res.chart.x)}` : undefined}>
            {res.chart ? <AutoChart chart={res.chart} rows={res.rows} /> : <Empty icon={<Database />} title="No chart for this shape" hint="Charts render when the result has a label column and numeric columns." />}
          </Card>
          <Card className="xl:col-span-5" title="Result" description={res.rows.length > 200 ? `Showing the first 200 of ${fmtN(res.rows.length)} rows` : undefined}>
            <Table
              rows={res.rows.slice(0, 200)}
              empty="Query returned no rows"
              columns={cols.map((c) => ({
                key: c, label: title(c), className: numeric.has(c) ? 'text-right' : undefined,
                render: (r: any) => <span className={typeof r[c] === 'number' ? 'num' : undefined}>{fmtCell(r[c])}</span>,
              }))}
            />
          </Card>
        </div>
      )}
    </div>
  )
}

const fmtCell = (v: unknown) => (v == null ? '—' : typeof v === 'number' ? v.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v))
const fmtX = (key: string, v: unknown) => {
  const s = String(v ?? '')
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return /month|period/i.test(key) ? shortMonth(s) : shortDay(s)
  return title(s) || s
}
const compact = (v: unknown) => Number(v).toLocaleString('en-IN', { notation: 'compact' })

function AutoChart({ chart, rows }: { chart: { type: 'bar' | 'line' | 'pie'; x: string; y: string[] }; rows: any[] }) {
  const data = rows.slice(0, 60).map((r) => ({ ...r, __x: fmtX(chart.x, r[chart.x]) }))
  const tilt = data.length > 6
  return (
    <div className="h-80" role="img" aria-label={`${chart.type} chart of ${chart.y.map(title).join(', ')} by ${title(chart.x)}`}>
      <ResponsiveContainer>
        {chart.type === 'pie' ? (
          <PieChart>
            <Pie data={data} dataKey={chart.y[0]} nameKey="__x" innerRadius="52%" outerRadius="82%" paddingAngle={2} stroke="var(--card)" strokeWidth={2} label={{ fontSize: 11, fill: 'var(--muted-foreground)' }}>
              {data.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}
            </Pie>
            <Tooltip {...TT} formatter={(v: any) => fmtCell(v)} />
            <Legend {...LEGEND} />
          </PieChart>
        ) : chart.type === 'line' ? (
          <LineChart data={data} margin={{ top: 8, left: 0, right: 12, bottom: 0 }}>
            <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
            <XAxis dataKey="__x" {...AXIS} minTickGap={12} />
            <YAxis {...AXIS} width={64} tickFormatter={compact} />
            <Tooltip {...TT_LINE} formatter={(v: any) => fmtCell(v)} />
            <Legend {...LEGEND} />
            {chart.y.map((y, i) => <Line key={y} type="monotone" dataKey={y} name={title(y)} stroke={PALETTE[i % PALETTE.length]} strokeWidth={2} dot={false} activeDot={{ r: 3.5 }} />)}
          </LineChart>
        ) : (
          <BarChart data={data} margin={{ top: 8, left: 0, right: 12, bottom: 0 }}>
            <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
            <XAxis dataKey="__x" {...AXIS} interval={0} angle={tilt ? -25 : 0} textAnchor={tilt ? 'end' : 'middle'} height={tilt ? 70 : 30} />
            <YAxis {...AXIS} width={64} tickFormatter={compact} />
            <Tooltip {...TT} formatter={(v: any) => fmtCell(v)} />
            <Legend {...LEGEND} />
            {chart.y.map((y, i) => <Bar key={y} dataKey={y} name={title(y)} fill={PALETTE[i % PALETTE.length]} radius={[4, 4, 0, 0]} maxBarSize={44} />)}
          </BarChart>
        )}
      </ResponsiveContainer>
    </div>
  )
}

/* ---------------- Resume ranking ---------------- */
const recTone = (r?: string): Tone => (r === 'ADVANCE' ? 'success' : r === 'REJECT' ? 'danger' : r === 'HOLD' ? 'warning' : 'neutral')

function ResumeRank() {
  const reqs = useApi<any[]>('/api/v1/admin/ats/requisitions')
  const [rid, setRid] = useState('')
  const [rescreen, setRescreen] = useState(false)
  const [res, setRes] = useState<any>(null)
  const reloadReqs = reqs.reload
  useEffect(() => {
    if (!rid && reqs.data?.length) setRid(String((reqs.data.find((r) => r.status === 'OPEN') ?? reqs.data[0]).id))
  }, [reqs.data, rid])
  // Copilot can create requisitions (Confirm & Execute) - keep the picker current.
  useEffect(() => {
    const h = () => reloadReqs()
    window.addEventListener('cgs:data-changed', h)
    return () => window.removeEventListener('cgs:data-changed', h)
  }, [reloadReqs])
  const run = useAction(async () => setRes(await api('/api/v1/admin/ai/resume-rank', { body: { requisition_id: Number(rid), rescreen } })))
  const cands: any[] = res?.candidates ?? []
  const chart = cands.slice(0, 15).map((c: any) => ({ name: c.full_name, fit: n(c.fit_score), rec: c.recommendation }))
  const recCount = (r: string) => cands.filter((c) => c.recommendation === r).length
  const scored = cands.filter((c) => c.fit_score != null)
  const avgFit = scored.length ? scored.reduce((s, c) => s + n(c.fit_score), 0) / scored.length : 0
  return (
    <div className="space-y-4">
      <Card title="Rank applicants against a requisition" icon={<UserSearch />} description="Bias-aware screening ignores name, gender, age and college prestige. Rejected candidates are excluded.">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[260px] flex-1 sm:max-w-md">
            <Field label="Requisition" hint={reqs.loading && !reqs.data ? 'Loading requisitions…' : undefined}>
              <select className="field" value={rid} onChange={(e) => { setRid(e.target.value); setRes(null) }}>
                {(reqs.data ?? []).length === 0 && <option value="">No requisitions</option>}
                {(reqs.data ?? []).map((r) => <option key={r.id} value={String(r.id)}>{`${r.title} · ${r.department} (${n(r.candidates)} cand.) · ${title(r.status)}`}</option>)}
              </select>
            </Field>
          </div>
          <label className="flex h-9 items-center gap-2 text-[13px] text-medium">
            <input type="checkbox" checked={rescreen} onChange={(e) => setRescreen(e.target.checked)} className="size-4" />
            Re-screen everyone <span className="text-soft">(slower; ignores cached analysis)</span>
          </label>
          <Button onClick={() => run.run()} loading={run.busy} disabled={!rid} icon={<Sparkles />}>Rank candidates</Button>
        </div>
      </Card>
      <ErrorNote error={reqs.error || run.error} />
      {run.busy && <div className="grid gap-4 xl:grid-cols-5"><Skeleton className="h-72 xl:col-span-2" /><Skeleton className="h-72 xl:col-span-3" /></div>}
      {!res && !run.busy && <Card><Empty icon={<UserSearch />} title="No ranking yet" hint="Pick a requisition and rank its active applicants by fit." /></Card>}
      {res && !run.busy && (cands.length === 0 ? <Card><Empty icon={<Users />} title="No active candidates" hint="Add candidates from Recruitment ATS first." /></Card> : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi label="Candidates ranked" value={cands.length} icon={<Users />} tone="info" sub={res.requisition} />
            <Kpi label="Recommended to advance" value={recCount('ADVANCE')} icon={<UserCheck />} tone="success" sub={`${pctOf(recCount('ADVANCE'), cands.length)}% of the pool`} />
            <Kpi label="On hold" value={recCount('HOLD')} icon={<ListChecks />} tone="warning" sub={`${recCount('REJECT')} flagged to reject`} />
            <Kpi label="Average fit score" value={avgFit} format={(v) => v.toFixed(0)} icon={<Sparkles />} tone="violet" sub={`${scored.length} screened · out of 100`} />
          </div>
          <div className="grid gap-4 xl:grid-cols-5">
            <Card className="xl:col-span-2" title="Fit scores" description={`Top ${chart.length} · ${res.requisition}`} action={<AiBadge mode={res.ai_mode} />}>
              <div style={{ height: Math.max(220, chart.length * 30) }} role="img" aria-label="Horizontal bar chart of candidate fit scores, coloured by recommendation">
                <ResponsiveContainer>
                  <BarChart data={chart} layout="vertical" margin={{ top: 0, left: 0, right: 12, bottom: 0 }} barCategoryGap="28%">
                    <CartesianGrid stroke={gridStroke} horizontal={false} strokeDasharray="3 3" />
                    <XAxis type="number" domain={[0, 100]} {...AXIS} />
                    <YAxis type="category" dataKey="name" width={120} {...AXIS} />
                    <Tooltip {...TT} />
                    <Bar dataKey="fit" name="Fit score" radius={[0, 4, 4, 0]}>
                      {chart.map((c, i) => <Cell key={i} fill={toneColor(recTone(c.rec))} />)}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {(['ADVANCE', 'HOLD', 'REJECT'] as const).map((r) => <Badge key={r} tone={recTone(r)}>{title(r)}</Badge>)}
              </div>
            </Card>
            <Card className="xl:col-span-3" title="Ranked shortlist" description="Sorted by fit score, highest first.">
              <ol className="divide-y divide-border">
                {cands.map((c, i) => (
                  <li key={c.id} className="py-3.5 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="num grid size-7 shrink-0 place-items-center rounded-[8px] bg-muted text-xs font-semibold text-medium"><span className="sr-only">Rank </span>{i + 1}</span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-foreground">{c.full_name}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"><span className="num">{n(c.experience_years)} yrs</span><StatusBadge s={c.stage} /></div>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <Badge tone={recTone(c.recommendation)}>{title(c.recommendation ?? 'UNSCREENED')}</Badge>
                        <span className="num text-[20px] font-semibold leading-none text-foreground"><span className="sr-only">Fit score </span>{c.fit_score ?? '—'}</span>
                      </div>
                    </div>
                    {c.summary && <p className="mt-2 text-[13px] text-muted-foreground">{c.summary}</p>}
                    <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
                      <ChipGroup label="Matched" items={c.matched_skills} tone="success" />
                      <ChipGroup label="Missing" items={c.missing_skills} tone="danger" />
                      <ChipGroup label="Green flags" items={c.green_flags} tone="info" />
                      <ChipGroup label="Red flags" items={c.red_flags} tone="warning" />
                    </div>
                    <Link to={`/recruitment?candidate=${c.id}`} className="mt-2.5 inline-flex items-center gap-1 text-xs font-medium text-info hover:underline">
                      Open candidate<ArrowUpRight className="size-3.5" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ol>
            </Card>
          </div>
        </>
      ))}
    </div>
  )
}

/* ---------------- Payroll anomalies ---------------- */
const asReport = (v: unknown): AnomalyReportData | null => {
  if (!v) return null
  if (typeof v !== 'string') return v as AnomalyReportData
  try {
    return JSON.parse(v) as AnomalyReportData
  } catch {
    return null
  }
}

function Anomalies() {
  const runs = useApi<any[]>('/api/v1/admin/payroll/runs')
  const [rid, setRid] = useState('')
  // The scan just run here, keyed by run id; it is dropped when the run changes so each run shows its own stored report.
  const [fresh, setFresh] = useState<{ rid: string; report: AnomalyReportData } | null>(null)
  useEffect(() => {
    if (!rid && runs.data?.length) setRid(String(runs.data[0].id))
  }, [runs.data, rid])
  const run = runs.data?.find((r) => String(r.id) === rid)
  const report = (fresh?.rid === rid ? fresh.report : null) ?? asReport(run?.anomaly_report)
  const pick = (v: string) => {
    setRid(v)
    setFresh(null)
  }
  const scan = useAction(async () => {
    const target = rid
    const r = await api<AnomalyReportData>('/api/v1/admin/ai/payroll-anomalies', { body: { run_id: Number(target) } })
    setFresh({ rid: target, report: r })
    toast(`Scan complete · ${r.summary.total} finding${r.summary.total === 1 ? '' : 's'}`, r.summary.high ? 'warning' : 'success')
    // Re-read the runs so the stored report (needed before a Super Admin can lock) and statuses are current.
    await runs.reload()
  })
  const checks = Object.values(report?.summary?.by_type ?? {})
  const flaggedTypes = checks.filter((v) => n(v) > 0).length
  const draft = run?.status === 'DRAFT'
  return (
    <div className="space-y-4">
      <Card title="Pre-finalization payroll scan" icon={<ScanSearch />} description="Checks net-pay swings over 15% vs last month, duplicate receipts, unapproved absences (LOP) and PF/ESI/TDS statutory mismatches. A scan is required before a Super Admin can lock the run.">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[240px] flex-1 sm:max-w-sm">
            <Field label="Payroll run" hint={draft ? 'Process this run on the Payroll page before scanning.' : undefined}>
              <select className="field" value={rid} disabled={scan.busy} onChange={(e) => pick(e.target.value)}>
                {(runs.data ?? []).length === 0 && <option value="">No payroll runs</option>}
                {(runs.data ?? []).map((r) => <option key={r.id} value={String(r.id)}>{`${fmtMonth(r.period_month)} · ${title(r.status)} · ${n(r.employee_count)} slips`}</option>)}
              </select>
            </Field>
          </div>
          <Button onClick={() => scan.run()} loading={scan.busy} disabled={!rid || draft} icon={<Sparkles />}>{report ? 'Re-run anomaly scan' : 'Run anomaly scan'}</Button>
          {run && <span className="flex h-9 items-center"><StatusBadge s={run.status} /></span>}
        </div>
      </Card>
      <ErrorNote error={runs.error || scan.error} />
      {runs.data?.length === 0 && <Card><Empty icon={<Wallet />} title="No payroll runs yet" hint="Process a month from the Payroll page first." /></Card>}
      {scan.busy ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[104px]" />)}</div>
          <Skeleton className="h-72" />
        </div>
      ) : report ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi label="Findings" value={n(report.summary.total)} icon={<ListChecks />} tone="warning" sub={`${flaggedTypes} of ${checks.length} checks flagged`} />
            <Kpi label="High severity" value={n(report.summary.high)} icon={<ShieldAlert />} tone="danger" sub="Resolve before locking" />
            <Kpi label="Payslips scanned" value={n(report.employees_scanned ?? run?.employee_count)} icon={<Users />} tone="info" sub={run ? fmtMonth(run.period_month) : undefined} />
            <Kpi label="Net payout" value={n(run?.total_net)} format={money} icon={<Wallet />} tone="success" sub={run ? `Gross ${money(run.total_gross)}` : undefined} />
          </div>
          <Card title={`Findings · ${run ? fmtMonth(run.period_month) : ''}`} description="Filter by type or severity; resolve before locking the run.">
            <AnomalyReport report={report} />
          </Card>
        </>
      ) : rid ? (
        <Card><Empty icon={<ScanSearch />} title="Not scanned yet" hint="Run the anomaly scan to review this payroll before it is locked." /></Card>
      ) : null}
    </div>
  )
}

/* ---------------- Documents ---------------- */
const LETTERS = [
  { id: 'OFFER', label: 'Offer letter', to: 'candidate' },
  { id: 'APPOINTMENT', label: 'Appointment letter', to: 'employee' },
  { id: 'APPRAISAL', label: 'Appraisal letter', to: 'employee' },
  { id: 'EXPERIENCE', label: 'Experience certificate', to: 'employee' },
  { id: 'POLICY_UPDATE', label: 'HR policy update', to: 'all' },
] as const
type LetterId = (typeof LETTERS)[number]['id']

function Documents() {
  const [sp] = useSearchParams()
  const presetCand = sp.get('candidate_id') ?? ''
  const [type, setType] = useState<LetterId>(presetCand ? 'OFFER' : 'APPRAISAL')
  const [emp, setEmp] = useState<EmpLite | null>(null)
  const [cand, setCand] = useState(presetCand)
  const [notes, setNotes] = useState('')
  const [doc, setDoc] = useState<any>(null)
  const letter = LETTERS.find((l) => l.id === type) ?? LETTERS[0]
  const pipeline = useApi<any>(letter.to === 'candidate' ? '/api/v1/admin/ats/pipeline' : null)
  const candidates: any[] = useMemo(() => Object.values(pipeline.data?.columns ?? {}).flat().filter((c: any) => c.stage !== 'REJECTED') as any[], [pipeline.data])
  // POST /ai/documents answers 400 for an OFFER without candidate_id and for employee letters without emp_code - catch both here.
  const missing =
    letter.to === 'candidate' && !/^\d+$/.test(cand) ? 'Choose a candidate - offer letters are issued to candidates.'
      : letter.to === 'employee' && !/^CGS-\d{4}$/.test(emp?.emp_code ?? '') ? `Choose an employee - the ${letter.label.toLowerCase()} is issued to an employee.`
        : letter.to === 'all' && !notes.trim() ? 'Describe the policy change in the notes.'
          : null
  const gen = useAction(async () => {
    if (missing) throw new Error(missing)
    const body: Record<string, unknown> = { letter_type: type, notes: notes.trim() || null }
    if (letter.to === 'employee') body.emp_code = emp?.emp_code
    if (letter.to === 'candidate') body.candidate_id = Number(cand)
    setDoc(await api('/api/v1/admin/ai/documents', { body }))
  })
  const pdf = useAction(async () => {
    await download('/api/v1/admin/ai/documents/pdf', `${doc.title}_${doc.recipient}.pdf`.replace(/[^A-Za-z0-9._-]+/g, '_'), { title: doc.title.slice(0, 120), recipient: doc.recipient.slice(0, 120), markdown: doc.markdown })
    toast('PDF downloaded')
  })
  const copy = () => navigator.clipboard.writeText(doc.markdown).then(() => toast('Markdown copied'), () => toast('Clipboard unavailable', 'danger'))
  const facts = doc?.facts ? Object.entries(doc.facts as Record<string, unknown>) : []
  return (
    <div className="grid gap-4 xl:grid-cols-5">
      <div className="space-y-4 xl:col-span-2">
        <Card title="Letter generator" icon={<FileText />} description="Offer letters go to candidates; appointment, appraisal and experience letters go to employees.">
          <form className="space-y-3.5" onSubmit={(e) => { e.preventDefault(); gen.run() }}>
            <Field label="Letter type">
              <select className="field" value={type} onChange={(e) => setType(e.target.value as LetterId)}>
                {LETTERS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
              </select>
            </Field>
            {letter.to === 'employee' && (
              <Field label="Employee"><EmployeePicker value={emp} onPick={setEmp} /></Field>
            )}
            {letter.to === 'candidate' && (
              <Field label="Candidate" hint={pipeline.loading ? 'Loading candidates…' : `${candidates.length} active candidates`}>
                <select className="field" value={cand} onChange={(e) => setCand(e.target.value)}>
                  <option value="">Choose a candidate</option>
                  {candidates.map((c) => <option key={c.id} value={String(c.id)}>{`${c.full_name} · ${c.requisition} · ${title(c.stage)}`}</option>)}
                </select>
              </Field>
            )}
            {letter.to === 'all' && (
              <div className="panel-inset flex items-center gap-2 px-3 py-2 text-[13px] text-muted-foreground"><Users className="size-4 shrink-0" aria-hidden />Addressed to all employees</div>
            )}
            <Field label={letter.to === 'all' ? 'Policy change (required)' : 'Notes for the drafter (optional)'}>
              <textarea className="field" rows={4} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)}
                placeholder={letter.to === 'all' ? 'Describe the policy change to announce…' : 'e.g. joining bonus ₹50,000; relocation support to Bengaluru'} />
            </Field>
            <Button type="submit" className="w-full" loading={gen.busy} disabled={!!missing} icon={<Wand2 />}>Generate draft</Button>
            {missing && <p className="text-xs text-muted-foreground" aria-live="polite">{missing}</p>}
            <ErrorNote error={gen.error} />
          </form>
        </Card>
        {facts.length > 0 && (
          <Card title="Facts used" description="Pulled from HRMS records for this draft.">
            <dl className="divide-y divide-border text-[13px]">
              {facts.map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 py-1.5 first:pt-0 last:pb-0">
                  <dt className="text-muted-foreground">{title(k)}</dt>
                  <dd className={cx('text-right text-foreground', typeof v === 'number' && 'num')}>{String(v ?? '—')}</dd>
                </div>
              ))}
            </dl>
          </Card>
        )}
      </div>
      <Card className="xl:col-span-3" title="Editable preview" description={doc ? 'Edit the markdown, then export a branded PDF.' : undefined} action={doc && <AiBadge mode={doc.ai_mode} />}>
        {!doc ? <Empty icon={<FileText />} title="No draft yet" hint="Generate a letter, edit the markdown, then export a branded PDF." /> : (
          <div className="space-y-3.5">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Title"><input className="field" maxLength={120} value={doc.title} onChange={(e) => setDoc({ ...doc, title: e.target.value })} /></Field>
              <Field label="Recipient"><input className="field" maxLength={120} value={doc.recipient} onChange={(e) => setDoc({ ...doc, recipient: e.target.value })} /></Field>
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
              <Field label="Markdown">
                <textarea className="field !min-h-[22rem] font-mono !text-xs" rows={18} maxLength={20000} value={doc.markdown} onChange={(e) => setDoc({ ...doc, markdown: e.target.value })} />
              </Field>
              <div>
                <span className="mb-1.5 block text-[12.5px] font-medium text-medium">Preview</span>
                <div className="panel-inset max-h-[22rem] min-h-[22rem] overflow-y-auto p-4 scrollbar-thin">
                  <div className="mb-2 text-[15px] font-semibold text-foreground">{doc.title}</div>
                  <Markdown text={doc.markdown} />
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => pdf.run()} loading={pdf.busy} disabled={!doc.title.trim() || !doc.markdown.trim()} icon={<Download />}>Download PDF</Button>
              <Button variant="ghost" icon={<Copy />} onClick={copy}>Copy markdown</Button>
              <Button variant="ghost" icon={<RefreshCw />} loading={gen.busy} onClick={() => gen.run()} disabled={!!missing}>Regenerate</Button>
            </div>
            <ErrorNote error={pdf.error} />
          </div>
        )}
      </Card>
    </div>
  )
}

/* ---------------- Helpdesk triage ---------------- */
const CATEGORIES = ['IT_HARDWARE', 'IT_SOFTWARE', 'IT_ACCESS', 'HR_PAYROLL', 'HR_LEAVE', 'HR_POLICY', 'FACILITIES']
// Only offer values the PATCH validator accepts (Gemini output is not guaranteed to match the enums).
const okPriority = (p?: string) => !!p && /^P[1-4]$/.test(p)
const okCategory = (c?: string) => !!c && CATEGORIES.includes(c)
type TriageField = 'priority' | 'category'
const SENTIMENT_FILL: Record<string, string> = { NEGATIVE: 'var(--danger)', POSITIVE: 'var(--success)', NEUTRAL: 'var(--info)' }

function Change({ label, from, to, applicable }: { label: string; from: string; to: string; applicable: boolean }) {
  const differs = !!to && from !== to
  return (
    <div className="flex items-center gap-1.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex items-center gap-1">
        <Badge tone="neutral">{from || '—'}</Badge>
        {differs && (
          <>
            <ArrowRight className="size-3 text-soft" aria-hidden />
            <span className="sr-only">suggested</span>
            <Badge tone={applicable ? 'warning' : 'neutral'}>{to}</Badge>
          </>
        )}
      </dd>
    </div>
  )
}

function Triage() {
  const [res, setRes] = useState<any>(null)
  const [applied, setApplied] = useState<Record<string, TriageField[]>>({})
  const [pending, setPending] = useState<string | null>(null)
  const run = useAction(async () => {
    setApplied({})
    setRes(await api('/api/v1/admin/ai/helpdesk-triage', { method: 'POST' }))
  })
  // Triage items carry the ticket id, so a suggestion is one PATCH; a category change also re-routes the team server-side.
  const apply = useAction(async (t: any, fields: TriageField[]) => {
    const body: Partial<Record<TriageField, string>> = {}
    fields.forEach((f) => (body[f] = t.suggested[f]))
    setPending(`${t.id}:${fields.join('+')}`)
    try {
      await api(`/api/v1/admin/helpdesk/${t.id}`, { method: 'PATCH', body })
    } finally {
      setPending(null)
    }
    setRes((r: any) => r && { ...r, tickets: r.tickets.map((x: any) => (x.id === t.id ? { ...x, current: { ...x.current, ...body } } : x)) })
    setApplied((a) => ({ ...a, [t.id]: [...new Set([...(a[t.id] ?? []), ...fields])] }))
    toast(`${t.ticket_no} updated · ${fields.map((f) => (f === 'priority' ? body.priority : title(body.category))).join(', ')}`)
  })
  const tickets: any[] = res?.tickets ?? []
  const sentiment = useMemo(() => {
    const c: Record<string, number> = {}
    tickets.forEach((t) => {
      const s = t.suggested?.sentiment ?? 'NEUTRAL'
      c[s] = (c[s] ?? 0) + 1
    })
    return Object.entries(c).map(([key, value]) => ({ key, name: title(key), value }))
  }, [tickets])
  const priPending = tickets.filter((t) => okPriority(t.suggested?.priority) && t.current.priority !== t.suggested.priority).length
  const catPending = tickets.filter((t) => okCategory(t.suggested?.category) && t.current.category !== t.suggested.category).length
  const negative = tickets.filter((t) => t.suggested?.sentiment === 'NEGATIVE').length
  return (
    <div className="space-y-4">
      <Card
        title="AI triage for untriaged open tickets" icon={<LifeBuoy />}
        description="Classifies up to 20 open tickets without AI triage: category, team, priority, sentiment and a policy-grounded suggested resolution. Suggestions are stored on the ticket; apply the changes you agree with."
        action={<Button onClick={() => run.run()} loading={run.busy} icon={<Sparkles />}>Triage now</Button>}
      >
        {!res && !run.busy && <Empty icon={<LifeBuoy />} title="No triage run yet" hint="New tickets are triaged automatically on creation; run this to catch any that were missed." />}
        {res && <p className="text-xs text-soft"><span className="num">{fmtN(res.triaged)}</span> ticket{res.triaged === 1 ? '' : 's'} triaged in the last run.</p>}
      </Card>
      <ErrorNote error={run.error || apply.error} />
      {run.busy && <div className="grid gap-4 xl:grid-cols-4"><Skeleton className="h-64" /><Skeleton className="h-64 xl:col-span-3" /></div>}
      {res && !run.busy && (res.triaged === 0 ? <Card><Empty icon={<CheckCheck />} title="Nothing to triage" hint="Every open ticket already has an AI triage. New tickets are triaged automatically on creation." /></Card> : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi label="Tickets triaged" value={n(res.triaged)} icon={<LifeBuoy />} tone="info" sub="Open, previously untriaged" />
            <Kpi label="Negative sentiment" value={negative} icon={<Frown />} tone="danger" sub={`${pctOf(negative, tickets.length)}% of triaged`} />
            <Kpi label="Priority changes pending" value={priPending} icon={<ListChecks />} tone="warning" sub="Suggested ≠ current" />
            <Kpi label="Category changes pending" value={catPending} icon={<Tags />} tone="violet" sub="Re-routes the team on apply" />
          </div>
          <div className="grid gap-4 xl:grid-cols-4">
            <Card title="Sentiment" description="Across this triage run" action={<AiBadge mode={res.ai_mode} />}>
              <div className="relative h-56" role="img" aria-label={`Donut chart of ticket sentiment: ${sentiment.map((s) => `${s.name} ${s.value}`).join(', ')}`}>
                <ResponsiveContainer>
                  <PieChart>
                    <Pie data={sentiment} dataKey="value" nameKey="name" innerRadius="58%" outerRadius="84%" stroke="var(--card)" strokeWidth={2} paddingAngle={2}>
                      {sentiment.map((s) => <Cell key={s.key} fill={SENTIMENT_FILL[s.key] ?? 'var(--text-faint)'} />)}
                    </Pie>
                    <Tooltip {...TT} />
                    <Legend {...LEGEND} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="pointer-events-none absolute inset-x-0 top-[38%] text-center">
                  <div className="num text-[22px] font-semibold leading-none text-foreground">{fmtN(res.triaged)}</div>
                  <div className="mt-1 text-[11px] text-muted-foreground">tickets</div>
                </div>
              </div>
            </Card>
            <Card className="xl:col-span-3" title="Suggestions" description="Each change is a single update on the ticket.">
              <ul className="divide-y divide-border">
                {tickets.map((t) => {
                  const priOk = okPriority(t.suggested.priority) && t.current.priority !== t.suggested.priority
                  const catOk = okCategory(t.suggested.category) && t.current.category !== t.suggested.category
                  const done = applied[t.id] ?? []
                  const busy = (k: string) => pending === `${t.id}:${k}`
                  return (
                    <li key={t.id ?? t.ticket_no} className="py-3.5 first:pt-0 last:pb-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="num text-xs text-soft">{t.ticket_no}</span>
                        <span className="min-w-0 flex-1 truncate font-medium text-foreground" title={t.subject}>{t.subject}</span>
                        <StatusBadge s={t.suggested.sentiment} />
                      </div>
                      <dl className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
                        <Change label="Category" from={title(t.current.category)} to={title(t.suggested.category)} applicable={catOk} />
                        <Change label="Priority" from={t.current.priority} to={t.suggested.priority} applicable={priOk} />
                        <div className="flex items-center gap-1.5"><dt className="text-muted-foreground">Team</dt><dd><Badge tone="neutral">{t.suggested.team ?? '—'}</Badge></dd></div>
                      </dl>
                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        {catOk && (
                          <Button size="sm" variant="ghost" icon={<Tags />} loading={busy('category')} disabled={apply.busy} onClick={() => apply.run(t, ['category'])}>
                            Set category · {title(t.suggested.category)}
                          </Button>
                        )}
                        {priOk && (
                          <Button size="sm" variant="ghost" icon={<ListChecks />} loading={busy('priority')} disabled={apply.busy} onClick={() => apply.run(t, ['priority'])}>
                            Set priority · {t.suggested.priority}
                          </Button>
                        )}
                        {catOk && priOk && (
                          <Button size="sm" variant="outline" icon={<CheckCheck />} loading={busy('priority+category')} disabled={apply.busy} onClick={() => apply.run(t, ['priority', 'category'])}>
                            Apply both
                          </Button>
                        )}
                        {!catOk && !priOk && (done.length > 0
                          ? <Badge tone="success"><Check /> Applied {done.map((f) => (f === 'priority' ? 'priority' : 'category')).join(' + ')}</Badge>
                          : <span className="text-xs text-soft">Current routing already matches the suggestion</span>)}
                      </div>
                      {t.suggested_resolution && (
                        <details className="group mt-2 text-sm">
                          <summary className="cursor-pointer select-none text-xs font-medium text-info">Suggested resolution</summary>
                          <div className="panel-inset mt-2 p-3">
                            <Markdown text={Array.isArray(t.suggested_resolution) ? t.suggested_resolution.map((x: string) => `- ${x}`).join('\n') : String(t.suggested_resolution)} />
                          </div>
                        </details>
                      )}
                    </li>
                  )
                })}
              </ul>
            </Card>
          </div>
        </>
      ))}
    </div>
  )
}
