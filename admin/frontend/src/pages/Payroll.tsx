import { Banknote, Calculator, Check, Download, FileSpreadsheet, Landmark, Lock, PiggyBank, Play, RefreshCw, ScanSearch, Send, Unlock, Users, Wallet } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Legend, Line, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { AnomalyReport, type AnomalyReportData } from '../components/AnomalyReport'
import { money, n, qs, Row, SearchBox, Select, shortMonth, useDebounced, useIsSuper } from '../components/kit'
import { Avatar, Badge, Button, Card, cx, Empty, ErrorNote, Field, Kpi, PageHeader, Pager, Skeleton, StatusBadge, Table, Tabs, toast } from '../components/ui'
import { api, download } from '../lib/api'
import { fmtDate, fmtDateTime, fmtMonth, inr, title } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { axisStyle, gridStroke, PALETTE, tooltipStyle } from '../lib/theme'

type View = 'runs' | 'structure'
type RunsApi = ReturnType<typeof useApi<any[]>>
const thisMonth = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7)

// Series colours match the KPI tones: payslips = primary, gross = info, net = success, deductions = warning.
const C = { emp: PALETTE[0], gross: PALETTE[1], net: PALETTE[2], ded: PALETTE[3], tds: PALETTE[5] }
// Tick text uses fill (a `stroke` in `tick` would outline the glyphs in Recharts 3).
const tick = { fill: axisStyle.stroke, fontSize: axisStyle.fontSize }
const axis = { tick, axisLine: false, tickLine: false } as const
const tip = { contentStyle: tooltipStyle, cursor: { fill: 'var(--surface-hover)' }, itemStyle: { color: 'var(--foreground)' }, labelStyle: { color: 'var(--muted-foreground)' } }
const legend = { wrapperStyle: { fontSize: 12 }, iconType: 'circle' as const, iconSize: 8, formatter: (v: string) => <span className="text-muted-foreground">{v}</span> }
const lakhTick = (v: number) => money(v).replace('₹', '')

/** Warning note in the ErrorNote shape (kit's LockNote still carries the old rounded-2xl look). */
function Note({ children }: { children: ReactNode }) {
  return (
    <div role="note" className="flex items-start gap-2 rounded-[10px] border border-warning/25 bg-warning/8 px-3 py-2.5 text-[12.5px] text-medium">
      <Lock aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />
      <span>{children}</span>
    </div>
  )
}

export default function Payroll() {
  const [view, setView] = useState<View>('runs')
  const runs = useApi<any[]>('/api/v1/admin/payroll/runs')
  const [sel, setSel] = useState<number | null>(null)
  const [month, setMonth] = useState(thisMonth())

  // Copilot / AI Command Center actions (e.g. an anomaly scan) broadcast this; refresh the run list.
  const { reload } = runs
  useEffect(() => {
    window.addEventListener('cgs:data-changed', reload)
    return () => window.removeEventListener('cgs:data-changed', reload)
  }, [reload])
  useEffect(() => {
    if (sel == null && runs.data?.length) setSel(runs.data[0].id)
  }, [runs.data, sel])

  const existing = runs.data?.find((r) => String(r.period_month).startsWith(month))
  const blocked = !!existing && ['LOCKED', 'PUBLISHED'].includes(existing.status)
  const process = useAction(async () => {
    if (existing?.status === 'PROCESSED' && !window.confirm(`Re-process ${fmtMonth(existing.period_month)}? This replaces ${n(existing.employee_count)} payslips and clears the anomaly report.`)) return
    const r = await api('/api/v1/admin/payroll/runs', { body: { period_month: `${month}-01` } })
    toast(`${fmtMonth(r.period_month)} processed: ${n(r.employees).toLocaleString('en-IN')} payslips over ${r.working_days} working days · net ${money(r.total_net)}`)
    setSel(r.run_id)
    runs.reload()
  })

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Finance"
        title="Payroll"
        description="Batch-process 1,000 payslips, AI anomaly scan, Super Admin lock & publish, register and statutory breakdowns."
        actions={view === 'runs' && (
          <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); process.run() }}>
            {existing && <StatusBadge s={existing.status} />}
            <input className="field num w-[156px]" type="month" required aria-label="Payroll month" value={month} onChange={(e) => setMonth(e.target.value)} />
            <Button type="submit" loading={process.busy} disabled={blocked} icon={existing ? <RefreshCw /> : <Play />}>{existing ? 'Re-process run' : 'Run payroll'}</Button>
          </form>
        )}
      />
      <Tabs<View> tabs={[{ id: 'runs', label: 'Payroll runs' }, { id: 'structure', label: 'Salary structure builder' }]} value={view} onChange={setView} />
      {view === 'runs' ? (
        <>
          {blocked && <Note>{fmtMonth(existing.period_month)} is {existing.status.toLowerCase()}. A Super Admin must unlock it before re-processing.</Note>}
          <ErrorNote error={runs.error || process.error} />
          <Runs runs={runs} sel={sel} setSel={setSel} />
        </>
      ) : <Structure />}
    </div>
  )
}

/* ---------------- runs ---------------- */
function Runs({ runs, sel, setSel }: { runs: RunsApi; sel: number | null; setSel: (id: number) => void }) {
  const isSuper = useIsSuper()
  const list = runs.data ?? []
  const idx = list.findIndex((r) => r.id === sel)
  const run = idx >= 0 ? list[idx] : undefined
  const prev = idx >= 0 ? list[idx + 1] : undefined // newest first, so the previous month is the next row
  const [report, setReport] = useState<AnomalyReportData | null>(null)
  useEffect(() => setReport(run?.anomaly_report ?? null), [run?.id, run?.anomaly_report]) // reset when the run (or its stored report) changes

  const scan = useAction(async () => {
    setReport(await api(`/api/v1/admin/payroll/runs/${sel}/anomaly-scan`, { method: 'POST' }))
    runs.reload()
  })
  const act = useAction(async (kind: 'lock' | 'publish' | 'unlock') => {
    if (kind === 'unlock' && !window.confirm('Unlock this run? It returns to PROCESSED and can be re-processed.')) return
    if (kind === 'publish' && !window.confirm(`Publish payslips to all ${n(run?.employee_count)} employees? Each will be notified.`)) return
    const r = await api(`/api/v1/admin/payroll/runs/${sel}/${kind}`, { method: 'POST' })
    toast(kind === 'publish' ? `Published · ${n(r.notified)} employees notified` : `Run ${String(r.status).toLowerCase()}`)
    runs.reload()
  })

  const trend = useMemo(() => [...list].reverse().map((r) => ({ m: shortMonth(r.period_month), gross: n(r.total_gross), net: n(r.total_net), emp: n(r.employee_count) })), [list])
  // KPI sparklines run oldest -> selected run; deltas compare with the run before it.
  const series = (k: string) => (idx >= 0 ? list.slice(idx).reverse().map((r) => n(r[k])) : [])
  const delta = (k: string) => (run && prev && n(prev[k]) ? (100 * (n(run[k]) - n(prev[k]))) / n(prev[k]) : undefined)
  const vs = prev ? `vs ${shortMonth(prev.period_month)}` : fmtMonth(run?.period_month)

  const locked = run && ['LOCKED', 'PUBLISHED'].includes(run.status)
  const steps = run ? [
    { label: 'Processed', done: run.status !== 'DRAFT', meta: run.processed_at ? <><span className="num">{fmtDateTime(run.processed_at)}</span> · <span className="num">{n(run.employee_count).toLocaleString('en-IN')}</span> payslips</> : 'Not processed yet' },
    { label: 'AI anomaly scan', done: !!run.anomaly_report, meta: run.anomaly_report ? <><span className="num">{n(run.anomaly_report.summary?.total)}</span> findings, <span className="num">{n(run.anomaly_report.summary?.high)}</span> high{run.anomaly_report.scanned_at && <> · {fmtDate(run.anomaly_report.scanned_at)}</>}</> : 'Required before locking' },
    { label: 'Locked', done: !!locked, meta: run.locked_at ? <><span className="num">{fmtDateTime(run.locked_at)}</span>{run.locked_by_email && <> · {run.locked_by_email}</>}</> : 'Super Admin only' },
    { label: 'Published', done: run.status === 'PUBLISHED', meta: run.status === 'PUBLISHED' ? 'Payslips released to employees' : 'Notifies every employee' },
  ] : []

  return (
    <div className="space-y-4">
      {run && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Kpi label="Payslips" value={n(run.employee_count)} icon={<Users />} tone="primary" sub={vs} delta={delta('employee_count')} spark={series('employee_count')} />
          <Kpi label="Gross payout" value={n(run.total_gross)} format={money} icon={<Wallet />} tone="info" sub={vs} delta={delta('total_gross')} spark={series('total_gross')} />
          <Kpi label="Deductions" value={n(run.total_deductions)} format={money} icon={<Calculator />} tone="warning" sub="EPF + ESI + PT + TDS" spark={series('total_deductions')} />
          <Kpi label="Net pay" value={n(run.total_net)} format={money} icon={<Banknote />} tone="success" sub={vs} delta={delta('total_net')} spark={series('total_net')} />
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className={run ? 'xl:col-span-2' : 'xl:col-span-3'} title="Payroll trend" description="Gross and net pay per run, with the payslip count on the right axis.">
          {runs.loading && !runs.data ? <Skeleton className="h-60" /> : trend.length === 0 ? <Empty icon={<FileSpreadsheet />} title="No runs yet" hint="Pick a month above and select Run payroll." /> : (
            <div className="h-60">
              <ResponsiveContainer>
                <ComposedChart data={trend} margin={{ top: 4, left: 0, right: 0 }}>
                  <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="m" {...axis} />
                  <YAxis yAxisId="l" {...axis} width={64} tickFormatter={lakhTick} />
                  <YAxis yAxisId="r" orientation="right" {...axis} width={44} />
                  <Tooltip {...tip} formatter={(v: any, name: any) => (name === 'Payslips' ? n(v).toLocaleString('en-IN') : money(v))} />
                  <Legend {...legend} />
                  <Bar yAxisId="l" dataKey="gross" name="Gross" fill={C.gross} radius={[4, 4, 0, 0]} maxBarSize={28} />
                  <Bar yAxisId="l" dataKey="net" name="Net pay" fill={C.net} radius={[4, 4, 0, 0]} maxBarSize={28} />
                  <Line yAxisId="r" dataKey="emp" name="Payslips" stroke={C.emp} strokeWidth={2} dot={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        {run && (
          <Card title={`${fmtMonth(run.period_month)} run`} description="Process, scan, lock, then publish." action={<StatusBadge s={run.status} />}>
            <ol className="space-y-2.5">
              {steps.map((st, i) => (
                <li key={st.label} className="flex items-start gap-3">
                  <span aria-hidden className={cx('num mt-px grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-semibold', st.done ? 'bg-success/10 text-success' : 'bg-muted text-muted-foreground')}>
                    {st.done ? <Check className="size-3.5" /> : i + 1}
                  </span>
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-foreground">{st.label}<span className="sr-only">{st.done ? ': done' : ': pending'}</span></div>
                    <div className="text-xs text-muted-foreground">{st.meta}</div>
                  </div>
                </li>
              ))}
            </ol>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="ghost" icon={<ScanSearch />} loading={scan.busy} disabled={run.status === 'DRAFT'} onClick={() => scan.run()}>{run.anomaly_report ? 'Re-run scan' : 'Run anomaly scan'}</Button>
              {isSuper && run.status === 'PROCESSED' && <Button icon={<Lock />} loading={act.busy} disabled={!run.anomaly_report} title={run.anomaly_report ? undefined : 'Run the AI anomaly scan first'} onClick={() => act.run('lock')}>Lock</Button>}
              {isSuper && run.status === 'LOCKED' && <Button variant="success" icon={<Send />} loading={act.busy} onClick={() => act.run('publish')}>Publish payslips</Button>}
              {isSuper && locked && <Button variant="danger" icon={<Unlock />} loading={act.busy} onClick={() => act.run('unlock')}>Unlock</Button>}
            </div>
            <div className="mt-3 space-y-2">
              {!isSuper && <Note>Locking, publishing and unlocking payroll are Super Admin controls. HR Managers can process runs and run the anomaly scan.</Note>}
              {isSuper && run.status === 'PROCESSED' && !run.anomaly_report && <Note>Run the AI anomaly scan before locking. The API enforces it.</Note>}
              <ErrorNote error={scan.error || act.error} />
            </div>
          </Card>
        )}
      </div>

      <Card title="Payroll runs" description="Each run computes Basic/HRA/Special, EPF 12% (₹15k ceiling), ESI up to ₹21k, Karnataka PT, Old/New regime TDS, LOP from unapproved absences and approved reimbursements in one transaction. Select a run to review it.">
        {runs.loading && !runs.data ? <Skeleton className="h-40" /> : (
          <Table
            rows={list}
            onRowClick={(r) => setSel(r.id)}
            empty="No payroll runs yet"
            columns={[
              { key: 'm', label: 'Period', render: (r) => (
                <button type="button" aria-pressed={r.id === sel} onClick={() => setSel(r.id)} className={cx('inline-flex items-center gap-2 whitespace-nowrap rounded-[6px] font-medium', r.id === sel ? 'text-primary-ink' : 'text-foreground')}>
                  <span aria-hidden className={cx('size-1.5 rounded-full', r.id === sel ? 'bg-primary' : 'bg-border-strong')} />
                  {fmtMonth(r.period_month)}
                </button>
              ) },
              { key: 'status', label: 'Status', render: (r) => <StatusBadge s={r.status} /> },
              { key: 'employee_count', label: 'Payslips', className: 'text-right', render: (r) => <span className="num">{n(r.employee_count).toLocaleString('en-IN')}</span> },
              { key: 'g', label: 'Gross', className: 'text-right', render: (r) => <span className="num">{money(r.total_gross)}</span> },
              { key: 'd', label: 'Deductions', className: 'text-right', render: (r) => <span className="num text-muted-foreground">{money(r.total_deductions)}</span> },
              { key: 'nn', label: 'Net', className: 'text-right', render: (r) => <span className="num font-semibold text-foreground">{money(r.total_net)}</span> },
              { key: 'scan', label: 'AI scan', render: (r) => (r.anomaly_report ? <Badge tone={r.anomaly_report.summary?.high ? 'danger' : 'success'}><span className="num">{r.anomaly_report.summary?.total ?? 0}</span> findings</Badge> : <span className="text-xs text-soft">Not scanned</span>) },
              { key: 'lk', label: 'Locked', render: (r) => (r.locked_at ? <div className="leading-tight"><div className="num whitespace-nowrap text-xs">{fmtDateTime(r.locked_at)}</div><div className="text-xs text-muted-foreground">{r.locked_by_email}</div></div> : <span className="text-soft">—</span>) },
            ]}
          />
        )}
      </Card>

      {run && (
        <>
          {scan.busy ? <Skeleton className="h-64" /> : report && (
            <Card title="AI anomaly report" icon={<ScanSearch />} description="Net-pay swings over 15%, duplicate receipts, unapproved absences and PF/ESI/TDS mismatches.">
              <AnomalyReport report={report} />
            </Card>
          )}
          {/* keyed on processed_at so a re-processed run (new payslip ids) refetches its register */}
          <Register key={`${run.id}:${run.processed_at}`} runId={run.id} period={String(run.period_month).slice(0, 7)} />
        </>
      )}
    </div>
  )
}

function Register({ runId, period }: { runId: number; period: string }) {
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const dq = useDebounced(q.trim(), 300)
  useEffect(() => setPage(1), [dq, runId])
  const reg = useApi<any>(`/api/v1/admin/payroll/runs/${runId}/payslips${qs({ q: dq, page, size: 50 })}`)
  const [dl, setDl] = useState<number | null>(null)
  const [err, setErr] = useState<unknown>(null)
  const pdf = async (s: any) => {
    setDl(s.id)
    setErr(null)
    try {
      await download(`/api/v1/admin/payroll/payslips/${s.id}/pdf`, `Payslip_${s.emp_code}_${period}.pdf`)
    } catch (e) {
      setErr(e)
    } finally {
      setDl(null)
    }
  }
  const dept = useMemo(() => (reg.data?.by_department ?? []).map((d: any) => ({ name: d.department, net: n(d.total_net), tds: n(d.total_tds), pf: n(d.total_pf), esi: n(d.total_esi), pt: n(d.total_pt), gross: n(d.total_gross), hc: n(d.headcount) })), [reg.data])
  return (
    <div className="grid gap-4 xl:grid-cols-5">
      <Card className="xl:col-span-2" title="Department breakdown" icon={<FileSpreadsheet />} description="Net pay and statutory components per department (PF and ESI include the employer share).">
        {reg.loading && !reg.data ? <Skeleton className="h-72" /> : dept.length === 0 ? <Empty icon={<FileSpreadsheet />} title="No payslips" hint="This run has no payslips yet." /> : (
          <div style={{ height: Math.max(300, dept.length * 34) }}>
            <ResponsiveContainer>
              <BarChart data={dept} layout="vertical" margin={{ left: 0, right: 12 }}>
                <CartesianGrid stroke={gridStroke} horizontal={false} strokeDasharray="3 3" />
                <XAxis type="number" {...axis} tickFormatter={lakhTick} />
                <YAxis type="category" dataKey="name" width={130} {...axis} />
                <Tooltip {...tip} formatter={(v: any) => money(v)} />
                <Legend {...legend} />
                <Bar dataKey="net" name="Net pay" stackId="c" fill={C.net} maxBarSize={18} />
                <Bar dataKey="tds" name="TDS" stackId="c" fill={C.tds} maxBarSize={18} />
                <Bar dataKey="pf" name="PF (EE+ER)" stackId="c" fill={C.emp} maxBarSize={18} />
                <Bar dataKey="esi" name="ESI (EE+ER)" stackId="c" fill={C.ded} maxBarSize={18} />
                <Bar dataKey="pt" name="PT" stackId="c" fill={C.gross} radius={[0, 4, 4, 0]} maxBarSize={18} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>
      <Card className="xl:col-span-3" title="Payroll register" description="Every payslip in this run. Download individual PDFs." action={<SearchBox value={q} onChange={setQ} placeholder="Name or CGS code" className="w-full sm:w-60" />}>
        <div className="space-y-3">
          <ErrorNote error={reg.error || err} />
          {reg.loading && !reg.data ? <Skeleton className="h-80" /> : (
            <div>
              <Table
                rows={reg.data?.items ?? []}
                empty={dq ? `No payslips match "${dq}"` : 'No payslips in this run'}
                columns={[
                  { key: 'emp', label: 'Employee', render: (s) => (
                    <div className="flex items-center gap-2.5">
                      <Avatar name={s.full_name} size={28} />
                      <div className="min-w-0">
                        <div className="truncate font-medium text-foreground">{s.full_name}</div>
                        <div className="truncate text-xs text-muted-foreground"><span className="num">{s.emp_code}</span> · {s.department}</div>
                      </div>
                    </div>
                  ) },
                  { key: 'days', label: 'Paid days', render: (s) => <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><span className="num">{n(s.paid_days)}/{s.working_days}</span>{n(s.lop_days) > 0 && <Badge tone="warning">LOP <span className="num">{n(s.lop_days)}</span></Badge>}</span> },
                  { key: 'gross', label: 'Gross', className: 'text-right', render: (s) => <span className="num">{inr(s.gross)}</span> },
                  { key: 'stat', label: 'EPF / ESI / PT', className: 'text-right', render: (s) => <span className="num whitespace-nowrap text-xs text-muted-foreground">{inr(s.epf_employee)} / {inr(s.esi_employee)} / {inr(s.professional_tax)}</span> },
                  { key: 'tds', label: 'TDS', className: 'text-right', render: (s) => <span className="whitespace-nowrap"><span className="num">{inr(s.tds)}</span> <span className="text-[10.5px] text-soft">{title(s.tax_regime)}</span></span> },
                  { key: 'net', label: 'Net', className: 'text-right', render: (s) => <span className="num font-semibold text-foreground">{inr(s.net_pay)}</span> },
                  { key: 'pdf', label: <span className="sr-only">Payslip PDF</span>, className: 'text-right', render: (s) => <Button size="sm" variant="ghost" aria-label={`Download payslip PDF for ${s.full_name}`} loading={dl === s.id} icon={<Download />} onClick={() => pdf(s)}>PDF</Button> },
                ]}
              />
              <Pager page={page} size={50} total={n(reg.data?.total)} onPage={setPage} />
            </div>
          )}
        </div>
      </Card>
    </div>
  )
}

/* ---------------- structure builder ---------------- */
function Structure() {
  const [f, setF] = useState({ ctc_annual: '1200000', regime: 'NEW', sec_80c: '150000', sec_80d: '25000', rent_paid_annual: '240000' })
  const [res, setRes] = useState<any>(null)
  const calc = useAction(async () => {
    setRes(await api('/api/v1/admin/payroll/structure-preview', { body: { ctc_annual: Number(f.ctc_annual), regime: f.regime, sec_80c: Number(f.sec_80c) || 0, sec_80d: Number(f.sec_80d) || 0, rent_paid_annual: Number(f.rent_paid_annual) || 0 } }))
  })
  useEffect(() => {
    calc.run()
  }, []) // initial preview with the default inputs
  const s = res?.structure
  const split = s ? [
    { name: 'Basic', v: n(s.basic) }, { name: 'HRA', v: n(s.hra) }, { name: 'Special allowance', v: n(s.special) },
    { name: 'Performance bonus', v: n(s.bonus) }, { name: 'Employer PF', v: n(s.employer_pf) }, { name: 'Gratuity provision', v: n(s.gratuity) },
  ] : []
  const reg = res?.regimes
  const regimeChart = reg ? [
    { k: 'Exemptions + deductions', old: n(reg.old.exemptions) + n(reg.old.deductions), new: n(reg.new.exemptions) + n(reg.new.deductions) },
    { k: 'Taxable income', old: n(reg.old.taxable), new: n(reg.new.taxable) },
    { k: 'Annual tax', old: n(reg.old.total_tax), new: n(reg.new.total_tax) },
  ] : []
  const p = res?.sample_payslip
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }))
  return (
    <div className="space-y-4">
      {!res ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[104px]" />)}</div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Kpi label="Monthly gross" value={n(s.gross_monthly)} format={inr} icon={<Wallet />} tone="info" sub={<>CTC <span className="num">{money(s.ctc_annual)}</span> / yr</>} />
          <Kpi label="Net take-home" value={n(p.net_pay)} format={inr} icon={<Banknote />} tone="success" sub={`Per month · ${title(p.tax_regime)} regime`} />
          <Kpi label="Monthly TDS" value={n(p.tds)} format={inr} icon={<Landmark />} tone="warning" sub={`${title(p.tax_regime)} regime, incl. 4% cess`} />
          <Kpi label="Regime saving" value={n(reg.annual_saving)} format={inr} icon={<PiggyBank />} tone="primary" sub={`Per year with the ${title(reg.recommended)} regime`} />
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-3">
        <Card title="Inputs" icon={<Calculator />} description="CTC above ₹3 L. Declarations only affect the old regime.">
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); calc.run() }}>
            {/* API requires ctc_annual > 300000; no `step`, so any whole-rupee CTC (e.g. 12,00,000) is valid */}
            <Field label="Annual CTC (₹)" hint={<span className="num">{inr(f.ctc_annual)}</span>}><input className="field num" type="number" inputMode="numeric" required min={300001} max={50000000} value={f.ctc_annual} onChange={(e) => set('ctc_annual')(e.target.value)} /></Field>
            <Field label="Payslip regime"><Select label="Payslip regime" className="w-full" value={f.regime} onChange={set('regime')} options={[{ value: 'NEW', label: 'New regime (default)' }, { value: 'OLD', label: 'Old regime' }]} /></Field>
            <div className="eyebrow pt-1">Old-regime declarations</div>
            <Field label="Section 80C (₹, cap 1.5 L)"><input className="field num" type="number" inputMode="numeric" min={0} value={f.sec_80c} onChange={(e) => set('sec_80c')(e.target.value)} /></Field>
            <Field label="Section 80D (₹)"><input className="field num" type="number" inputMode="numeric" min={0} value={f.sec_80d} onChange={(e) => set('sec_80d')(e.target.value)} /></Field>
            <Field label="Rent paid per year (₹)" hint="Drives HRA exemption under the old regime"><input className="field num" type="number" inputMode="numeric" min={0} value={f.rent_paid_annual} onChange={(e) => set('rent_paid_annual')(e.target.value)} /></Field>
            <Button type="submit" className="w-full" loading={calc.busy} icon={<Calculator />}>Preview structure</Button>
            <ErrorNote error={calc.error} />
          </form>
        </Card>
        {!res ? <div className="xl:col-span-2"><Skeleton className="h-96" /></div> : (
          <div className="space-y-4 xl:col-span-2">
            <div className="grid gap-4 lg:grid-cols-2">
              <Card title="Monthly CTC split" description="Share of annual CTC per component." action={<span className="text-xs text-muted-foreground">Gross <span className="num text-foreground">{inr(s.gross_monthly)}</span>/mo</span>}>
                <div className="h-48">
                  <ResponsiveContainer>
                    <PieChart>
                      <Pie data={split} dataKey="v" nameKey="name" innerRadius="56%" outerRadius="90%" stroke="var(--card)" strokeWidth={2}>{split.map((_, i) => <Cell key={i} fill={PALETTE[i]} />)}</Pie>
                      <Tooltip {...tip} formatter={(v: any) => inr(v)} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-2 divide-y divide-border">
                  {split.map((x, i) => (
                    <Row key={x.name} k={<span className="flex items-center gap-2"><i aria-hidden className="size-2 rounded-full" style={{ background: PALETTE[i] }} />{x.name}</span>}>
                      <span className="num">{inr(x.v)}</span> <span className="num text-xs text-soft">{n(s.ctc_annual) ? ((1200 * x.v) / n(s.ctc_annual)).toFixed(1) : 0}%</span>
                    </Row>
                  ))}
                </div>
              </Card>
              <Card title="Old vs New regime" description="Annual figures with the declarations entered." action={<Badge tone="success">{title(reg.recommended)} saves <span className="num">{inr(reg.annual_saving)}</span>/yr</Badge>}>
                <div className="h-48">
                  <ResponsiveContainer>
                    <BarChart data={regimeChart} margin={{ top: 4, left: 0, right: 0 }}>
                      <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                      <XAxis dataKey="k" {...axis} tick={{ ...tick, fontSize: 10 }} interval={0} />
                      <YAxis {...axis} width={56} tickFormatter={lakhTick} />
                      <Tooltip {...tip} formatter={(v: any) => inr(v)} />
                      <Legend {...legend} />
                      <Bar dataKey="old" name="Old regime" fill={C.ded} radius={[4, 4, 0, 0]} maxBarSize={32} />
                      <Bar dataKey="new" name="New regime" fill={C.gross} radius={[4, 4, 0, 0]} maxBarSize={32} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-3">
                  {(['old', 'new'] as const).map((k) => {
                    const best = reg.recommended === k.toUpperCase()
                    return (
                      <div key={k} className={cx('panel-inset p-3', best && 'ring-1 ring-success/40')}>
                        <div className="mb-1 flex items-center justify-between gap-2 text-[13px] font-semibold">{title(k)} regime{best && <Badge tone="success"><Check />Recommended</Badge>}</div>
                        <Row k="Slab tax"><span className="num">{inr(reg[k].slab_tax)}</span></Row>
                        <Row k="87A rebate"><span className="num">−{inr(reg[k].rebate)}</span></Row>
                        <Row k="Cess 4%"><span className="num">{inr(reg[k].cess)}</span></Row>
                        <Row k="Monthly TDS"><span className="num font-semibold text-foreground">{inr(reg[k].monthly_tds)}</span></Row>
                      </div>
                    )
                  })}
                </div>
              </Card>
            </div>
            <Card title="Sample payslip" description={`22 working days · ${title(p.tax_regime)} regime · no LOP`}>
              <div className="grid gap-6 sm:grid-cols-2">
                <div>
                  <div className="eyebrow mb-1 flex items-center gap-1.5"><i aria-hidden className="size-1.5 rounded-full bg-success" />Earnings</div>
                  <Row k="Basic"><span className="num">{inr(p.basic)}</span></Row><Row k="HRA"><span className="num">{inr(p.hra)}</span></Row><Row k="Special allowance"><span className="num">{inr(p.special_allowance)}</span></Row><Row k="Performance bonus"><span className="num">{inr(p.performance_bonus)}</span></Row>
                  <div className="mt-1 flex justify-between border-t border-border pt-1.5 text-sm font-semibold"><span>Gross</span><span className="num">{inr(p.gross)}</span></div>
                </div>
                <div>
                  <div className="eyebrow mb-1 flex items-center gap-1.5"><i aria-hidden className="size-1.5 rounded-full bg-danger" />Deductions</div>
                  <Row k="EPF (12%)"><span className="num">{inr(p.epf_employee)}</span></Row><Row k="ESI (0.75%)"><span className="num">{inr(p.esi_employee)}</span></Row><Row k="Professional tax"><span className="num">{inr(p.professional_tax)}</span></Row><Row k="TDS"><span className="num">{inr(p.tds)}</span></Row>
                  <div className="mt-1 flex justify-between border-t border-border pt-1.5 text-sm font-semibold"><span>Total</span><span className="num">{inr(p.total_deductions)}</span></div>
                </div>
              </div>
              <div className="panel-inset mt-4 flex items-center justify-between p-4">
                <span className="text-[13px] text-muted-foreground">Net take-home</span>
                <span className="num text-[22px] font-semibold text-success">{inr(p.net_pay)}</span>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">Employer cost on top: EPF <span className="num">{inr(p.epf_employer)}</span> · ESI <span className="num">{inr(p.esi_employer)}</span> · gratuity accrual <span className="num">{inr(p.gratuity_accrual)}</span> per month.</p>
            </Card>
          </div>
        )}
      </div>
    </div>
  )
}
