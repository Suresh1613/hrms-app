import { CalendarHeart, Clock, HeartPulse, Home, Lock, Moon, Plane, Sparkles, TriangleAlert } from 'lucide-react'
import { useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useCopilot } from '../components/Copilot'
import { EChart } from '../components/EChart'
import { Markdown } from '../components/Markdown'
import { AiBadge, Badge, Button, Card, cx, Empty, ErrorNote, Kpi, PageHeader, PageSkeleton, StatusBadge } from '../components/ui'
import { shortDate } from '../lib/dates'
import { useApi } from '../lib/hooks'
import { axisStyle, gridStroke, PALETTE, tooltipStyle, useTheme } from '../lib/theme'
import { useDataChanged } from '../lib/useDataChanged'

// Canvas (ECharts) cannot read CSS variables, so the status hues come from PALETTE.
const INFO = PALETTE[1], SUCCESS = PALETTE[2], WARNING = PALETTE[3], DANGER = PALETTE[5]
const BANDS: [name: string, range: string, color: string][] = [['Healthy', '0–39', SUCCESS], ['Elevated', '40–64', WARNING], ['High', '65+', DANGER]]
const BAND_COLOR: Record<string, string> = Object.fromEntries(BANDS.map(([n, , c]) => [n, c]))

export default function Wellness() {
  const w = useApi<any>('/api/v1/ai/wellness')
  const copilot = useCopilot()
  const navigate = useNavigate()
  const { theme } = useTheme()
  useDataChanged(w.reload)

  const gauge = useMemo(() => {
    if (!w.data) return null
    const dark = theme === 'dark'
    const muted = dark ? 'rgba(237,237,237,0.55)' : 'rgba(23,23,23,0.5)'
    const card = dark ? '#141414' : '#fffcf6'
    const band = BAND_COLOR[w.data.band] ?? PALETTE[0]
    return {
      series: [
        {
          type: 'gauge',
          min: 0,
          max: 100,
          startAngle: 210,
          endAngle: -30,
          radius: '95%',
          center: ['50%', '58%'],
          progress: { show: false },
          axisLine: { lineStyle: { width: 14, color: [[0.4, SUCCESS], [0.65, WARNING], [1, DANGER]] } },
          pointer: { width: 4, length: '56%', itemStyle: { color: band } },
          anchor: { show: true, size: 12, itemStyle: { color: card, borderColor: band, borderWidth: 3 } },
          axisTick: { show: false },
          splitLine: { distance: -14, length: 14, lineStyle: { width: 2, color: card } },
          axisLabel: { distance: 20, color: muted, fontSize: 10 },
          detail: { valueAnimation: true, offsetCenter: [0, '40%'], fontSize: 28, fontWeight: 600, fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono') || 'monospace', color: 'inherit', formatter: '{value}' },
          title: { offsetCenter: [0, '64%'], color: muted, fontSize: 12 },
          data: [{ value: w.data.score, name: 'burnout risk' }],
        },
      ],
    }
  }, [w.data, theme])

  const trend = useMemo(() => (w.data?.trend ?? []).map((t: any) => ({ day: shortDate(t.work_date), Worked: Number(t.hours), Overtime: Number(t.overtime) })), [w.data])

  const header = (
    <PageHeader
      eyebrow="Wellbeing · last 30 days"
      title="Wellness"
      description="Your private burnout-risk score, built from your own attendance, leave and helpdesk patterns."
      actions={
        <>
          <Button variant="ghost" icon={<Home />} onClick={() => copilot.ask('Mark WFH on Monday and Friday next week')}>Plan WFH days</Button>
          <Button icon={<Plane />} onClick={() => navigate('/leaves')}>Plan a leave</Button>
        </>
      }
    />
  )

  if (w.loading && !w.data) return <PageSkeleton />
  const d = w.data
  if (!d) {
    return (
      <div className="space-y-4">
        {header}
        <Card><ErrorNote error={w.error} /><Empty icon={<HeartPulse />} title="Wellness insights unavailable" hint="Try again in a moment." /></Card>
      </div>
    )
  }
  const factors: string[] = d.factors ?? []

  return (
    <div className="space-y-4">
      {header}
      <ErrorNote error={w.error} />

      <div className="panel-inset flex items-start gap-2.5 px-3.5 py-3 text-[13px] text-muted-foreground">
        <Lock className="mt-0.5 size-4 shrink-0 text-foreground" aria-hidden />
        <p>
          <span className="font-medium text-foreground">Private to you.</span> No message content or webcam data is used. If your score reaches{' '}
          <span className="font-medium text-foreground">Elevated (40+)</span>, your Team Lead sees a burnout alert so they can help rebalance work.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Overtime · 30d" value={d.overtime_hours_30d} format={(n) => `${n.toFixed(1)} h`} icon={<Clock />} tone="danger" sub="After 7:00 PM IST" spark={trend.map((t: any) => t.Overtime)} />
        <Kpi label="Exits after 8:30 PM" value={d.late_exits_30d} icon={<Moon />} tone="warning" sub="Check-outs · 30d" />
        <Kpi label="Days since leave" value={d.days_since_leave} icon={<Plane />} tone={d.days_since_leave > 90 ? 'danger' : 'info'} sub="Since last approved leave" />
        <Kpi label="Avg hours / day" value={d.avg_hours} format={(n) => `${n.toFixed(1)} h`} icon={<CalendarHeart />} tone="success" sub="Per worked day · 9 h shift" spark={trend.map((t: any) => t.Worked)} />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card title="Burnout risk" description="Score out of 100 · last 30 days" icon={<HeartPulse />} action={<StatusBadge s={d.band} />}>
          <div role="img" aria-label={`Burnout risk score ${d.score} out of 100, ${d.band}`}>
            {gauge && <EChart option={gauge as any} height={230} />}
          </div>
          <ul className="mt-1 grid grid-cols-3 gap-1.5 text-center text-[11.5px]">
            {BANDS.map(([name, range, color]) => (
              <li key={name} aria-current={name === d.band ? 'true' : undefined}
                className={cx('rounded-[8px] px-2 py-1.5', name === d.band ? 'bg-hover font-medium text-foreground' : 'text-muted-foreground')}>
                <span className="mr-1.5 inline-block size-1.5 rounded-full align-middle" style={{ background: color }} aria-hidden />
                {name} <span className="num">{range}</span>
              </li>
            ))}
          </ul>
        </Card>

        <Card className="xl:col-span-2" title="Daily hours" description={`${trend.length} present days · dashed line marks the 9 h shift`}>
          {trend.length === 0 ? <Empty icon={<CalendarHeart />} title="No attendance in the last 30 days" /> : (
            <div className="h-64">
              <ResponsiveContainer>
                <ComposedChart data={trend} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                  <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="day" tick={axisStyle} axisLine={false} tickLine={false} minTickGap={16} />
                  <YAxis tick={axisStyle} axisLine={false} tickLine={false} unit="h" />
                  <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--hover)' }} formatter={(v: any) => `${v} h`} />
                  <Legend wrapperStyle={{ fontSize: 12 }} iconType="circle" iconSize={8} />
                  <ReferenceLine y={9} stroke={SUCCESS} strokeDasharray="4 4" label={{ value: '9 h shift', fill: SUCCESS, fontSize: 10, position: 'insideTopRight' }} />
                  <Bar dataKey="Worked" name="Worked" fill={INFO} radius={[4, 4, 0, 0]} maxBarSize={18} />
                  <Line dataKey="Overtime" name="Overtime (after 7 PM)" stroke={DANGER} strokeWidth={2} dot={false} type="monotone" />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="What's driving it" description="Signals from the last 30 days that raised your score" icon={<TriangleAlert />}
          action={factors.length > 0 && <Badge tone="warning"><span className="num">{factors.length}</span> {factors.length === 1 ? 'signal' : 'signals'}</Badge>}>
          {factors.length === 0 ? (
            <Empty icon={<HeartPulse className="text-success" />} title="No risk factors detected" hint="Your hours, late exits and time off look balanced. Keep it up!" />
          ) : (
            <ul className="divide-y divide-border rounded-[12px] border border-border">
              {factors.map((f) => (
                <li key={f} className="flex items-start gap-2.5 px-3 py-2.5 text-[13px] text-foreground">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />{f}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Wellbeing tips" description="Personalised from your private profile" icon={<Sparkles />} action={<AiBadge mode={d.ai_mode} />}>
          <Markdown text={d.tips} />
        </Card>
      </div>
    </div>
  )
}
