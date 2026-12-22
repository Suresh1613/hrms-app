import { Download, FileText, Landmark, PieChart as PieIcon, Printer, Save, Sparkles, Wallet } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { EChart } from '../components/EChart'
import { Markdown } from '../components/Markdown'
import { AiBadge, Badge, Button, Card, Empty, ErrorNote, Field, Kpi, PageHeader, PageSkeleton, Progress, StatusBadge, Table, Tabs, cx, toast } from '../components/ui'
import { api, download } from '../lib/api'
import { useAuth } from '../lib/auth'
import { shortMonth } from '../lib/dates'
import { fmtMonth, inr, lakhs, title, todayIST } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { PALETTE, axisStyle, gridStroke, tooltipStyle, useTheme } from '../lib/theme'

type TabId = 'slips' | 'tax' | 'structure' | 'form16'
type Money = number | string | null | undefined
type SlipList = { data: any[] | null; loading: boolean; error: unknown }

/** Indian fiscal year (April-March) of an ISO date: '2026-12-01' -> '2026-27'. */
const fyOf = (iso: string) => {
  const y = Number(iso.slice(0, 4)) - (Number(iso.slice(5, 7)) < 4 ? 1 : 0)
  return `${y}-${String(y + 1).slice(-2)}`
}
/** % change vs the previous value; undefined when there is no previous value. */
const pct = (cur: number, prev: number) => (prev ? (100 * (cur - prev)) / prev : undefined)
const slipPdf = (p: any, code = 'CGS') =>
  download(`/api/v1/payroll/my-payslips/${p.id}/pdf`, `Payslip_${code}_${String(p.period_month).slice(0, 7)}.pdf`)

export default function Payroll() {
  const { user } = useAuth()
  const [tab, setTab] = useState<TabId>('slips')
  const list = useApi<any[]>('/api/v1/payroll/my-payslips')
  const latest = list.data?.[0]
  const latestPdf = useAction(() => slipPdf(latest, user?.emp_code))

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow={`FY ${fyOf(todayIST())}`}
        title="Payslips & tax"
        description="Monthly payslips, old vs new regime, salary structure and Form 16 · amounts in INR"
        actions={latest && (
          <Button loading={latestPdf.busy} onClick={() => latestPdf.run()} icon={<Download />}>
            Download {shortMonth(latest.period_month)} payslip
          </Button>
        )}
      />
      <ErrorNote error={latestPdf.error} />
      <Tabs
        tabs={[
          { id: 'slips', label: 'Payslips' },
          { id: 'tax', label: 'Tax regime' },
          { id: 'structure', label: 'Salary structure' },
          { id: 'form16', label: 'Form 16' },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'slips' && <Payslips list={list} />}
      {tab === 'tax' && <TaxRegime />}
      {tab === 'structure' && <Structure />}
      {tab === 'form16' && <Form16 />}
    </div>
  )
}

/* ---------------- shared bits ---------------- */
function Mini({ label, value, warn, mono }: { label: string; value: ReactNode; warn?: boolean; mono?: boolean }) {
  return (
    <div className="panel-inset min-w-0 px-3 py-2">
      <div className="eyebrow">{label}</div>
      <div className={cx('mt-0.5 truncate text-[13.5px] font-semibold', mono && 'num', warn && 'text-danger')}>{value}</div>
    </div>
  )
}

/** Label/amount ledger with a ruled total (payslip earnings/deductions, regime breakdowns, Form 16 parts). */
function Ledger({ title: t, rows, total, totalLabel = 'Total', tone }: { title: ReactNode; rows: [string, Money][]; total: Money; totalLabel?: string; tone?: string }) {
  return (
    <div className="panel-inset p-3.5 text-[13px]">
      <div className="eyebrow mb-2">{t}</div>
      <dl className="space-y-1">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="num">{inr(v)}</dd>
          </div>
        ))}
      </dl>
      <div className={cx('mt-2.5 flex justify-between gap-3 border-t border-border pt-2.5 font-semibold', tone)}>
        <span>{totalLabel}</span>
        <span className="num">{inr(total)}</span>
      </div>
    </div>
  )
}

/* ---------------- payslips ---------------- */
function Payslips({ list }: { list: SlipList }) {
  const { user } = useAuth()
  const [sel, setSel] = useState<number | null>(null)
  const detail = useApi<any>(sel ? `/api/v1/payroll/my-payslips/${sel}` : null)
  const [explain, setExplain] = useState<any>(null)

  useEffect(() => {
    if (!sel && list.data?.length) setSel(list.data[0].id)
  }, [list.data, sel])
  useEffect(() => setExplain(null), [sel])

  const trend = useMemo(
    () => [...(list.data ?? [])].reverse().map((p) => ({ month: shortMonth(p.period_month), Net: Number(p.net_pay), Gross: Number(p.gross), TDS: Number(p.tds) })),
    [list.data],
  )

  const pdf = useAction(() => slipPdf(detail.data, user?.emp_code))
  const ai = useAction(async () => {
    setExplain(await api('/api/v1/ai/payslip-explainer', { body: { payslip_id: sel } }))
  })

  if (list.loading && !list.data) return <PageSkeleton />
  if (!list.data?.length)
    return (
      <Card>
        <ErrorNote error={list.error} />
        <Empty title="No payslips yet" icon={<Wallet />} hint="Payslips appear here once a payroll run is locked or published." />
      </Card>
    )

  const s = detail.data
  const slips = list.data
  const latest = slips[0]
  const prev = slips[1]
  const fy = fyOf(latest.period_month)
  const ytd = slips.filter((p) => fyOf(p.period_month) === fy)
  const last12 = trend.slice(-12)

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label={`Net pay · ${shortMonth(latest.period_month)}`} value={Number(latest.net_pay)} format={(n) => inr(n)} icon={<Wallet />} tone="success"
          delta={prev ? pct(Number(latest.net_pay), Number(prev.net_pay)) : undefined} sub={prev ? 'vs last month' : undefined} spark={last12.map((t) => t.Net)} />
        <Kpi label="Gross · latest" value={Number(latest.gross)} format={(n) => inr(n)} icon={<Landmark />} tone="info"
          delta={prev ? pct(Number(latest.gross), Number(prev.gross)) : undefined} sub={prev ? 'vs last month' : undefined} spark={last12.map((t) => t.Gross)} />
        <Kpi label={`TDS · FY ${fy} to date`} value={ytd.reduce((a, p) => a + Number(p.tds), 0)} format={(n) => inr(n)} icon={<FileText />} tone="warning"
          sub={`${title(latest.tax_regime)} regime`} spark={ytd.map((p) => Number(p.tds)).reverse()} />
        <Kpi label={`Net · FY ${fy} to date`} value={ytd.reduce((a, p) => a + Number(p.net_pay), 0)} format={(n) => inr(n)} icon={<PieIcon />} tone="primary"
          sub={`${ytd.length} payslip${ytd.length === 1 ? '' : 's'}`} />
      </div>

      <Card title="Pay trend" description={`Gross, net and TDS by month · ${trend.length} payslip${trend.length === 1 ? '' : 's'}`}>
        <div className="h-60" role="img" aria-label={`Monthly gross, net pay and TDS for ${trend.length} payslips`}>
          <ResponsiveContainer>
            <AreaChart data={trend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
              <XAxis dataKey="month" tick={axisStyle} axisLine={false} tickLine={false} />
              <YAxis tick={axisStyle} axisLine={false} tickLine={false} tickFormatter={(v) => lakhs(v)} width={48} />
              <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => inr(v)} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Area dataKey="Gross" stroke={PALETTE[1]} fill={PALETTE[1]} fillOpacity={0.06} strokeWidth={1.75} />
              <Area dataKey="Net" stroke={PALETTE[2]} fill={PALETTE[2]} fillOpacity={0.1} strokeWidth={2} />
              <Area dataKey="TDS" stroke={PALETTE[3]} fill="none" strokeWidth={1.5} strokeDasharray="4 4" />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </Card>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card title="Payslips" description={`${slips.length} on file · newest first`} className="xl:col-span-1">
          <div className="max-h-[520px] overflow-y-auto scrollbar-thin">
            <Table
              rows={slips}
              onRowClick={(p) => setSel(p.id)}
              columns={[
                {
                  key: 'period_month', label: 'Month', render: (p) => (
                    <button type="button" aria-pressed={sel === p.id} onClick={() => setSel(p.id)} className="block rounded-[6px] py-1 text-left">
                      <span className={cx('block', sel === p.id ? 'font-semibold text-primary-ink' : 'font-medium')}>{fmtMonth(p.period_month)}</span>
                      <span className="num block text-[11.5px] text-muted-foreground">TDS {inr(p.tds)}</span>
                    </button>
                  ),
                },
                { key: 'net_pay', label: 'Net pay', className: 'text-right', render: (p) => <span className="num font-medium">{inr(p.net_pay)}</span> },
                { key: 'run_status', label: 'Status', render: (p) => <StatusBadge s={p.run_status} /> },
              ]}
            />
          </div>
        </Card>
        <Card
          className="xl:col-span-2"
          title={s ? `Payslip · ${fmtMonth(s.period_month)}` : 'Payslip'}
          description="Earnings, deductions and employer contributions"
          action={s && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="ghost" loading={pdf.busy} onClick={() => pdf.run()} icon={<Download />}>PDF</Button>
              <Button size="sm" variant="ghost" loading={ai.busy} onClick={() => ai.run()} icon={<Sparkles />}>Explain with AI</Button>
            </div>
          )}
        >
          <ErrorNote error={detail.error || pdf.error || ai.error} />
          {s ? <SlipDetail s={s} /> : !detail.error && <div className="skeleton h-80" />}
        </Card>
      </div>

      {explain && (
        <Card title="AI payslip explainer" description="Plain-English breakdown and old vs new regime check" icon={<Sparkles />} action={<AiBadge mode={explain.ai_mode} />}>
          <div className="grid gap-6 lg:grid-cols-2">
            <Markdown text={explain.explanation} />
            <RegimeCompare cmp={explain.comparison} />
          </div>
        </Card>
      )}
    </div>
  )
}

/* Colours keyed by component so a line item keeps its hue whichever items are zero. */
const SLICE: Record<string, string> = {
  Basic: PALETTE[1], HRA: PALETTE[2], 'Special allowance': PALETTE[6], 'Performance bonus': PALETTE[0], Reimbursements: PALETTE[7],
  'EPF (employee)': PALETTE[3], 'ESI (employee)': PALETTE[7], 'Professional tax': PALETTE[4], TDS: PALETTE[5],
}

function SlipDetail({ s }: { s: any }) {
  const { theme } = useTheme()
  const earnings: [string, number][] = [
    ['Basic', s.basic], ['HRA', s.hra], ['Special allowance', s.special_allowance], ['Performance bonus', s.performance_bonus], ['Reimbursements', s.reimbursements],
  ].map(([k, v]) => [k as string, Number(v)] as [string, number]).filter(([, v]) => v > 0)
  const deductions: [string, number][] = [
    ['EPF (employee)', s.epf_employee], ['ESI (employee)', s.esi_employee], ['Professional tax', s.professional_tax], ['TDS', s.tds],
  ].map(([k, v]) => [k as string, Number(v)] as [string, number]).filter(([, v]) => v > 0)

  const option = useMemo(() => {
    // ECharts paints on canvas, so CSS variables don't resolve: mirror the theme's muted ink + hairline here.
    const dark = theme === 'dark'
    const muted = dark ? 'rgba(237,237,237,0.55)' : 'rgba(23,23,23,0.5)'
    const hair = dark ? '#252525' : '#eee6db'
    const bar = (name: string, data: number[]) => ({ name, type: 'bar', stack: 'pay', barWidth: 22, data, itemStyle: { color: SLICE[name] } })
    return {
      tooltip: { trigger: 'item', valueFormatter: (v: number) => inr(v) },
      legend: { bottom: 0, type: 'scroll' },
      grid: { left: 84, right: 16, top: 8, bottom: 40 },
      xAxis: { type: 'value', axisLabel: { color: muted, formatter: (v: number) => lakhs(v) }, splitLine: { lineStyle: { color: hair, type: 'dashed' } } },
      yAxis: { type: 'category', data: ['Deductions', 'Earnings'], axisLabel: { color: muted }, axisLine: { show: false }, axisTick: { show: false } },
      series: [...earnings.map(([n, v]) => bar(n, [0, v])), ...deductions.map(([n, v]) => bar(n, [v, 0]))],
    }
  }, [s, theme]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Mini label="Working days" value={s.working_days} mono />
        <Mini label="Paid days" value={Number(s.paid_days)} mono />
        <Mini label="LOP days" value={Number(s.lop_days)} mono warn={Number(s.lop_days) > 0} />
        <Mini label="Regime" value={title(s.tax_regime)} />
      </div>
      <div role="img" aria-label={`Earnings ${inr(s.gross)} versus deductions ${inr(s.total_deductions)}, by component`}>
        <EChart option={option as any} height={180} />
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <Ledger title="Earnings" rows={earnings} total={s.gross} tone="text-success" />
        <Ledger title="Deductions" rows={deductions} total={s.total_deductions} tone="text-danger" />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-success/25 bg-success/8 px-4 py-3">
        <span className="text-[13px] font-medium">Net pay</span>
        <span className="num text-[22px] font-semibold text-success">{inr(s.net_pay)}</span>
      </div>
      <p className="text-xs text-muted-foreground">
        Employer contributions (not deducted): EPF <span className="num">{inr(s.epf_employer)}</span> · ESI <span className="num">{inr(s.esi_employer)}</span> · Gratuity accrual <span className="num">{inr(s.gratuity_accrual)}</span>
      </p>
    </div>
  )
}

function RegimeCompare({ cmp }: { cmp: any }) {
  if (!cmp) return null
  const rows = [
    { name: 'Exemptions + deductions', Old: Number(cmp.old.exemptions) + Number(cmp.old.deductions), New: Number(cmp.new.exemptions) + Number(cmp.new.deductions) },
    { name: 'Taxable income', Old: Number(cmp.old.taxable), New: Number(cmp.new.taxable) },
    { name: 'Total tax', Old: Number(cmp.old.total_tax), New: Number(cmp.new.total_tax) },
  ]
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-[13px]">
        <span className="text-muted-foreground">Recommended</span>
        <Badge tone="success">{title(cmp.recommended)} regime</Badge>
        <span className="text-muted-foreground">saves <b className="num font-semibold text-foreground">{inr(cmp.annual_saving)}</b> / year</span>
      </div>
      <div className="h-56" role="img" aria-label={`Total tax: old regime ${inr(cmp.old.total_tax)}, new regime ${inr(cmp.new.total_tax)}`}>
        <ResponsiveContainer>
          <BarChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
            <XAxis dataKey="name" tick={axisStyle} axisLine={false} tickLine={false} interval={0} />
            <YAxis tick={axisStyle} axisLine={false} tickLine={false} tickFormatter={(v) => lakhs(v)} width={48} />
            <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => inr(v)} cursor={{ fill: 'var(--surface-hover)' }} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="Old" fill={PALETTE[3]} radius={[4, 4, 0, 0]} maxBarSize={36} />
            <Bar dataKey="New" fill={PALETTE[1]} radius={[4, 4, 0, 0]} maxBarSize={36} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <Mini label="Old · monthly TDS" value={inr(cmp.old.monthly_tds)} mono />
        <Mini label="New · monthly TDS" value={inr(cmp.new.monthly_tds)} mono />
      </div>
    </div>
  )
}

/* ---------------- tax regime & declarations ---------------- */
const DECL_FIELDS: { key: string; label: string; hint: string }[] = [
  { key: 'sec_80c', label: 'Section 80C', hint: 'PPF, ELSS, LIC, tuition — capped at ₹1,50,000' },
  { key: 'sec_80d', label: 'Section 80D', hint: 'Health insurance premium — capped at ₹75,000' },
  { key: 'rent_paid_annual', label: 'Annual rent paid', hint: 'Used for HRA exemption (Old regime)' },
  { key: 'home_loan_interest', label: 'Home-loan interest (24b)', hint: 'Capped at ₹2,00,000' },
  { key: 'nps_80ccd1b', label: 'NPS 80CCD(1B)', hint: 'Additional — capped at ₹50,000' },
]

function TaxRegime() {
  const tr = useApi<any>('/api/v1/payroll/tax-regime')
  const [f, setF] = useState<Record<string, string>>({ regime: 'NEW' })
  useEffect(() => {
    if (!tr.data) return
    const d = tr.data.declaration ?? {}
    setF({ regime: tr.data.current_regime ?? 'NEW', ...Object.fromEntries(DECL_FIELDS.map((x) => [x.key, String(Number(d[x.key] ?? 0))])) })
  }, [tr.data])

  const save = useAction(async () => {
    const body = { regime: f.regime, ...Object.fromEntries(DECL_FIELDS.map((x) => [x.key, Number(f[x.key] || 0)])) }
    tr.setData(await api('/api/v1/payroll/tax-regime', { method: 'PUT', body }))
    toast(`Declaration saved · ${f.regime} regime for FY ${tr.data?.fiscal_year}`)
  })

  if (tr.loading && !tr.data) return <PageSkeleton />
  const d = tr.data
  if (!d) return <ErrorNote error={tr.error} />
  const cmp = d.comparison
  const oldLines = Object.entries(cmp.old.lines ?? {}).map(([k, v]): [string, Money] => [title(k), v as Money])

  return (
    <div className="grid gap-4 xl:grid-cols-5">
      <Card className="xl:col-span-3" title="Old vs new regime" description={`FY ${d.fiscal_year} · projected from your salary structure and declarations`}
        action={<Badge tone="info">Current: {title(d.current_regime)}</Badge>}>
        <RegimeCompare cmp={cmp} />
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <Ledger title="Old regime breakdown" rows={oldLines} total={cmp.old.total_tax} totalLabel="Tax incl. cess" />
          <Ledger
            title="New regime breakdown"
            rows={[['Gross annual', cmp.new.gross_annual], ['Standard deduction', cmp.new.deductions], ['87A rebate', cmp.new.rebate], ['Cess (4%)', cmp.new.cess]]}
            total={cmp.new.total_tax}
            totalLabel="Tax incl. cess"
          />
        </div>
      </Card>
      <Card className="xl:col-span-2" title="Regime & investment declaration" description="Declarations only reduce tax under the Old regime. Saving recalculates the comparison and future TDS."
        action={d.declaration && <StatusBadge s={d.declaration.status} />}>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            save.run()
          }}
        >
          <div>
            <div id="regime-label" className="mb-1.5 text-[12.5px] font-medium text-medium">Tax regime</div>
            <div role="radiogroup" aria-labelledby="regime-label" className="grid grid-cols-2 gap-2">
              {['NEW', 'OLD'].map((r) => {
                const on = f.regime === r
                return (
                  <button type="button" key={r} role="radio" aria-checked={on} onClick={() => setF({ ...f, regime: r })}
                    className={cx('flex h-10 items-center gap-2 rounded-[9px] border px-3 text-[13px] font-medium transition-colors',
                      on ? 'border-primary bg-primary-soft text-primary-ink' : 'border-border bg-card text-muted-foreground hover:bg-hover hover:text-foreground')}>
                    <span aria-hidden className={cx('size-3.5 shrink-0 rounded-full border', on ? 'border-[4px] border-primary' : 'border-border-strong')} />
                    {r === 'NEW' ? 'New regime' : 'Old regime'}
                    {cmp.recommended === r && <Badge tone="success" className="ml-auto">Saves more</Badge>}
                  </button>
                )
              })}
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
            {DECL_FIELDS.map((x) => (
              <Field key={x.key} label={x.label} hint={x.hint}>
                <input type="number" min={0} step={100} inputMode="numeric" className="field num" value={f[x.key] ?? '0'} onChange={(e) => setF({ ...f, [x.key]: e.target.value })} />
              </Field>
            ))}
          </div>
          <ErrorNote error={save.error} />
          <Button type="submit" className="w-full" loading={save.busy} icon={<Save />}>Save declaration</Button>
        </form>
      </Card>
    </div>
  )
}

/* ---------------- salary structure ---------------- */
function Structure() {
  const st = useApi<any>('/api/v1/payroll/salary-structure')
  if (st.loading && !st.data) return <PageSkeleton />
  const s = st.data
  if (!s) return <Card><ErrorNote error={st.error} /><Empty title="No salary structure on file" icon={<Landmark />} hint="HR adds your structure when your offer is processed." /></Card>
  const parts = [
    { name: 'Basic', value: s.basic }, { name: 'HRA', value: s.hra }, { name: 'Special allowance', value: s.special },
    { name: 'Performance bonus', value: s.bonus }, { name: 'Employer PF', value: s.employer_pf }, { name: 'Gratuity', value: s.gratuity },
  ].map((p) => ({ ...p, value: Number(p.value) }))
  const monthlyCtc = parts.reduce((a, p) => a + p.value, 0)
  const rows = [
    ...parts.map((p) => ({ id: p.name, name: p.name, monthly: p.value, annual: p.value * 12 })),
    { id: 'gross', name: 'Gross salary', monthly: Number(s.gross_monthly), annual: Number(s.gross_monthly) * 12, strong: true },
    { id: 'ctc', name: 'Cost to company', monthly: monthlyCtc, annual: Number(s.ctc_annual), strong: true },
  ]
  const strong = (r: any, v: ReactNode) => <span className={cx(r.strong && 'font-semibold text-foreground')}>{v}</span>

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="CTC split" description="Monthly components, including employer PF and gratuity">
        <div className="relative h-72" role="img" aria-label={`Annual CTC ${inr(s.ctc_annual)} split across ${parts.length} components`}>
          <ResponsiveContainer>
            <PieChart>
              <Pie data={parts} dataKey="value" nameKey="name" innerRadius="62%" outerRadius="90%" paddingAngle={2} stroke="none">
                {parts.map((p, i) => <Cell key={p.name} fill={PALETTE[i]} />)}
              </Pie>
              <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => inr(v)} />
            </PieChart>
          </ResponsiveContainer>
          <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
            <div>
              <div className="num text-[22px] font-semibold">{lakhs(s.ctc_annual)}</div>
              <div className="text-xs text-muted-foreground">annual CTC</div>
            </div>
          </div>
        </div>
        <ul className="mt-3 flex flex-wrap justify-center gap-x-4 gap-y-1.5">
          {parts.map((p, i) => (
            <li key={p.name} className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span aria-hidden className="size-2 rounded-full" style={{ background: PALETTE[i] }} />
              {p.name} <span className="num text-foreground">{monthlyCtc ? Math.round((100 * p.value) / monthlyCtc) : 0}%</span>
            </li>
          ))}
        </ul>
      </Card>
      <Card title="Component breakdown" description="Basic is 40% of CTC, HRA 50% of Basic, employer PF 12% of Basic (₹15,000 wage ceiling), gratuity Basic × 15/26/12, performance bonus 5% of CTC.">
        <Table
          rows={rows}
          columns={[
            { key: 'name', label: 'Component', render: (r) => strong(r, r.name) },
            { key: 'monthly', label: 'Monthly', className: 'text-right', render: (r) => strong(r, <span className="num">{inr(r.monthly)}</span>) },
            { key: 'annual', label: 'Annual', className: 'text-right', render: (r) => strong(r, <span className="num">{inr(r.annual)}</span>) },
          ]}
        />
      </Card>
    </div>
  )
}

/* ---------------- Form 16 ---------------- */
function Form16() {
  const y0 = Number(fyOf(todayIST()).slice(0, 4))
  const years = [0, 1, 2].map((i) => `${y0 - i}-${String(y0 - i + 1).slice(-2)}`)
  const [fy, setFy] = useState(years[0])
  const f = useApi<any>(`/api/v1/payroll/form16?fy=${fy}`)
  const d = f.data
  const a = d?.part_a
  const b = d?.part_b_projection
  const tdsPct = b && Number(b.total_tax) > 0 ? Math.min(100, (100 * Number(a?.tds_deducted ?? 0)) / Number(b.total_tax)) : 0

  return (
    <Card
      title="Form 16 summary"
      description="Part A from locked payslips · Part B projected for the full year"
      icon={<FileText />}
      action={
        <div className="flex items-center gap-2">
          <label className="sr-only" htmlFor="fy">Fiscal year</label>
          <select id="fy" className="field !h-7 !w-auto !px-2 text-xs" value={fy} onChange={(e) => setFy(e.target.value)}>
            {years.map((y) => <option key={y} value={y}>FY {y}</option>)}
          </select>
          <Button size="sm" variant="ghost" onClick={() => window.print()} icon={<Printer />}>Print</Button>
        </div>
      }
    >
      <ErrorNote error={f.error} />
      {!d ? !f.error && <div className="skeleton h-80" /> : (
        <div className="space-y-4">
          <div className="grid gap-3 md:grid-cols-3">
            <Mini label="Employer" value={`${d.employer.name} · TAN ${d.employer.tan}`} />
            <Mini label="Employee" value={`${d.employee.full_name} (${d.employee.emp_code}) · PAN ${d.employee.pan_masked ?? '—'}`} />
            <Mini label="Assessment year" value={`AY ${d.assessment_year} · ${title(d.regime)} regime`} />
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <Ledger
              title={`Part A · TDS deducted (${Number(a.months)} month${Number(a.months) === 1 ? '' : 's'})`}
              rows={[
                ['Taxable salary paid', a.taxable_salary], ['Basic', a.basic], ['HRA', a.hra], ['Reimbursements (exempt)', a.reimbursements],
                ['EPF (employee)', a.epf], ['Professional tax', a.professional_tax], ['Net salary credited', a.net_paid],
              ]}
              total={a.tds_deducted}
              totalLabel="TDS deducted"
              tone="text-warning"
            />
            <Ledger
              title="Part B · full-year projection"
              rows={[
                ['Gross annual salary', b.gross_annual], ['Exemptions', b.exemptions], ['Deductions', b.deductions], ['Taxable income', b.taxable],
                ['Tax on slabs', b.slab_tax], ['Rebate u/s 87A', b.rebate], ['Surcharge', b.surcharge], ['Health & education cess', b.cess],
              ]}
              total={b.total_tax}
              totalLabel="Total tax liability"
            />
          </div>
          <div className="panel-inset p-3.5">
            <div className="mb-2 flex justify-between text-[13px]">
              <span>TDS deducted vs projected liability</span>
              <b className="num font-semibold">{Math.round(tdsPct)}%</b>
            </div>
            <Progress value={tdsPct} tone={tdsPct >= 100 ? 'success' : 'warning'} className="h-2" />
            <p className="mt-2 text-xs text-muted-foreground">Projected monthly TDS <span className="num">{inr(b.monthly_tds)}</span>. Final Form 16 (TRACES) is issued by HR after 31 March.</p>
          </div>
        </div>
      )}
    </Card>
  )
}
