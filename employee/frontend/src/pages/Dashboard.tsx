import { Building2, CalendarDays, Clock, Home, LogIn, LogOut, Sparkles, Target, Timer } from 'lucide-react'
import { useEffect, useMemo } from 'react'
import { Link } from 'react-router-dom'
import { PolarAngleAxis, RadialBar, RadialBarChart, ResponsiveContainer } from 'recharts'
import { useCopilot } from '../components/Copilot'
import { EChart } from '../components/EChart'
import { Markdown } from '../components/Markdown'
import { AiBadge, Badge, Button, Card, Empty, ErrorNote, Kpi, PageHeader, PageSkeleton, Progress, StatusBadge, toast } from '../components/ui'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { fmtDate, fmtTime, todayIST } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'

export default function Dashboard() {
  const { user } = useAuth()
  const brief = useApi<any>('/api/v1/ai/daily-brief')
  const today = useApi<any>('/api/v1/attendance/today')
  const hist = useApi<any>('/api/v1/attendance/history?days=90')
  const copilot = useCopilot()

  useEffect(() => {
    const h = () => {
      today.reload()
      brief.reload()
    }
    window.addEventListener('cgs:data-changed', h)
    return () => window.removeEventListener('cgs:data-changed', h)
  }, [today, brief])

  const punch = useAction(async (kind: 'in' | 'out') => {
    if (kind === 'in') await api('/api/v1/attendance/check-in', { body: { work_mode: today.data?.planned_mode ?? 'OFFICE' } })
    else await api('/api/v1/attendance/check-out', { method: 'POST' })
    toast(kind === 'in' ? 'Checked in — have a great day!' : 'Checked out — see you tomorrow')
    today.reload()
    hist.reload()
  })

  const heat = useMemo(() => {
    const recs: any[] = hist.data?.records ?? []
    const data = recs.filter((r) => r.check_in).map((r) => {
      const d = new Date(r.work_date + 'T00:00:00+05:30')
      const ci = new Date(r.check_in)
      const mins = ci.getUTCHours() * 60 + ci.getUTCMinutes() + 330
      return [r.work_date, d.getDay(), Math.round(((mins % 1440) - 600) / 1) /* minutes vs 10:00 */, r.overtime_minutes]
    })
    return {
      tooltip: { formatter: (p: any) => `${p.value[0]}<br/>Check-in ${p.value[2] >= 0 ? '+' : ''}${p.value[2]} min vs 10:00<br/>Overtime ${p.value[3]} min` },
      grid: { left: 40, right: 12, top: 10, bottom: 30 },
      xAxis: { type: 'category', data: [...new Set(data.map((d) => d[0]))], axisLabel: { show: false }, axisLine: { show: false } },
      yAxis: { type: 'category', data: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], axisLabel: { color: '#8a8172', fontSize: 11 }, axisLine: { show: false }, axisTick: { show: false } },
      visualMap: { min: -30, max: 45, dimension: 2, show: false, inRange: { color: ['#2f9e6b', '#3b7fc4', '#c98a1b', '#d4553a'] } },
      series: [{ type: 'heatmap', data: data.map((d) => [d[0], d[1], d[2], d[3]]), itemStyle: { borderRadius: 4, borderColor: 'transparent', borderWidth: 2 } }],
    }
  }, [hist.data])

  if (brief.loading && !brief.data) return <PageSkeleton />
  const b = brief.data
  const rec = today.data?.record
  const s = hist.data?.summary
  const hybridPct = s && s.present_days ? Math.round((100 * s.office_days) / s.present_days) : 0
  // Monthly series (oldest -> newest) feed the KPI sparklines and month-over-month deltas.
  const monthly: any[] = hist.data?.monthly ?? []
  const series = (k: string) => monthly.map((m) => Number(m[k] ?? 0))
  const delta = (k: string) => {
    const v = series(k)
    return v.length > 1 && v[v.length - 2] ? (100 * (v[v.length - 1] - v[v.length - 2])) / v[v.length - 2] : undefined
  }
  const hour = Number(new Date().toLocaleString('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }))
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow={fmtDate(todayIST())}
        title={`${greeting}, ${user?.first_name ?? ''}`}
        description={`${user?.designation ?? ''} · ${user?.department ?? ''} · shift 10:00 AM – 7:00 PM IST`}
        actions={
          <>
            <Button variant="ghost" icon={<Sparkles />} onClick={() => copilot.ask('What should I focus on today?')}>Ask Copilot</Button>
            {!today.data?.is_weekend && !rec?.check_in && <Button loading={punch.busy} icon={<LogIn />} onClick={() => punch.run('in')}>Check in</Button>}
            {rec?.check_in && !rec?.check_out && <Button variant="ghost" loading={punch.busy} icon={<LogOut />} onClick={() => punch.run('out')}>Check out</Button>}
          </>
        }
      />
      <ErrorNote error={brief.error || today.error} />
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" title={<>Your 10:00 AM IST brief</>} icon={<Sparkles className="h-4 w-4 text-info" />} action={b && <AiBadge mode={b.ai_mode} />}>
          {b ? <Markdown text={b.brief} className="text-[15px]" /> : <Empty title="Brief unavailable" />}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => copilot.ask('What should I focus on today?')}>What should I focus on?</Button>
            <Button size="sm" variant="ghost" onClick={() => copilot.ask('Show my leave balance and suggest a long weekend')}>Plan a long weekend</Button>
            {b?.pending_approvals && <Link to="/team"><Button size="sm" variant="ghost">Review approvals</Button></Link>}
          </div>
        </Card>
        <Card title="Today" icon={<Clock className="h-4 w-4 text-primary" />} action={<Badge tone={today.data?.planned_mode === 'WFH' ? 'info' : 'primary'}>{today.data?.planned_mode === 'WFH' ? <Home className="h-3 w-3" /> : <Building2 className="h-3 w-3" />}{today.data?.planned_mode}</Badge>}>
          <div className="space-y-3 text-sm">
            <div className="flex justify-between"><span className="text-muted-foreground">Shift</span><span>10:00 AM – 7:00 PM IST</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Check-in</span><span>{rec?.check_in ? fmtTime(rec.check_in) : '—'} {rec?.is_late && <Badge tone="warning">Late</Badge>}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Check-out</span><span>{fmtTime(rec?.check_out)}</span></div>
            {today.data?.desk_code && <div className="flex justify-between"><span className="text-muted-foreground">Desk</span><span className="font-mono">{today.data.desk_code}</span></div>}
            {today.data?.is_weekend ? (
              <Empty title="It's the weekend" hint="Enjoy your time off!" />
            ) : !rec?.check_in ? (
              <Button className="w-full" loading={punch.busy} onClick={() => punch.run('in')} icon={<LogIn className="h-4 w-4" />}>Check in ({today.data?.planned_mode})</Button>
            ) : !rec?.check_out ? (
              <Button className="w-full" variant="danger" loading={punch.busy} onClick={() => punch.run('out')} icon={<LogOut className="h-4 w-4" />}>Check out</Button>
            ) : (
              <StatusBadge s={rec.status} />
            )}
            <ErrorNote error={punch.error} />
            <Link to="/attendance" className="block text-center text-xs text-info">Face-ID check-in & roster →</Link>
          </div>
        </Card>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Present days · 90d" value={s?.present_days ?? 0} icon={<CalendarDays />} tone="info" sub={`${s?.wfh_days ?? 0} WFH · ${s?.office_days ?? 0} office`} spark={series('present_days')} />
        <Kpi label="Late marks · 90d" value={s?.late_days ?? 0} icon={<Timer />} tone="warning" sub="Grace till 10:15 IST" delta={delta('late_days')} inverse spark={series('late_days')} />
        <Kpi label="Overtime hours" value={s?.overtime_hours ?? 0} icon={<Clock />} tone="danger" sub="After 7:00 PM IST" delta={delta('overtime_hours')} inverse spark={series('overtime_hours')} />
        <Kpi label="Avg hours / day" value={s?.avg_worked_hours ?? 0} format={(n) => n.toFixed(1)} icon={<Target />} tone="success" sub="Worked, per present day" spark={series('avg_worked_hours')} />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card title="Hybrid split (90 days)">
          <div className="relative h-52">
            <ResponsiveContainer>
              <RadialBarChart innerRadius="70%" outerRadius="100%" data={[{ name: 'Office', value: hybridPct, fill: '#ec7d43' }]} startAngle={90} endAngle={-270}>
                <PolarAngleAxis type="number" domain={[0, 100]} tick={false} />
                <RadialBar dataKey="value" cornerRadius={20} background={{ fill: 'var(--field-inset)' }} />
              </RadialBarChart>
            </ResponsiveContainer>
            <div className="absolute inset-0 grid place-items-center text-center">
              <div>
                <div className="text-3xl font-bold">{hybridPct}%</div>
                <div className="text-xs text-muted-foreground">in office · {100 - hybridPct}% WFH</div>
              </div>
            </div>
          </div>
        </Card>
        <Card className="xl:col-span-2" title="Check-in heatmap vs 10:00 AM IST (90 days)">
          {hist.data ? <EChart option={heat as any} height={230} /> : <div className="skeleton h-56" />}
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card title="Leave balance" action={<Link to="/leaves" className="text-xs text-info">Apply →</Link>}>
          <div className="space-y-3">
            {(b?.leave_balances ?? []).filter((l: any) => Number(l.available) > 0 || ['CL', 'SL', 'EL'].includes(l.leave_type)).map((l: any) => (
              <div key={l.leave_type}>
                <div className="mb-1 flex justify-between text-sm"><span>{l.name}</span><b>{Number(l.available)}</b></div>
                <Progress value={(Number(l.available) / 18) * 100} tone={l.leave_type === 'SL' ? 'danger' : l.leave_type === 'EL' ? 'success' : 'info'} />
              </div>
            ))}
          </div>
        </Card>
        <Card title="OKRs due soon" action={<Link to="/performance" className="text-xs text-info">Update →</Link>}>
          {(b?.okrs_due ?? []).length === 0 ? <Empty title="Nothing due in 30 days" /> : (
            <div className="space-y-3">
              {b.okrs_due.map((o: any) => (
                <div key={o.objective}>
                  <div className="mb-1 flex items-center justify-between gap-2 text-sm"><span className="truncate">{o.objective}</span><StatusBadge s={o.status} /></div>
                  <Progress value={Number(o.progress)} tone={Number(o.progress) > 55 ? 'success' : 'warning'} />
                  <div className="mt-0.5 text-[11px] text-muted-foreground">Due {fmtDate(o.due_date)}</div>
                </div>
              ))}
            </div>
          )}
        </Card>
        <Card title="Learning reminders" action={<Link to="/learning" className="text-xs text-info">Continue →</Link>}>
          {(b?.learning ?? []).length === 0 ? <Empty title="All courses complete" /> : (
            <div className="space-y-3">
              {b.learning.map((c: any) => (
                <div key={c.title}>
                  <div className="mb-1 flex items-center justify-between gap-2 text-sm"><span className="truncate">{c.title}</span>{c.mandatory && <Badge tone="danger">Mandatory</Badge>}</div>
                  <Progress value={c.progress} tone="primary" />
                </div>
              ))}
            </div>
          )}
          {b?.next_holiday && <div className="mt-4 text-xs text-muted-foreground">Next holiday: <b className="text-foreground">{b.next_holiday.name}</b> · {fmtDate(b.next_holiday.holiday_date)}</div>}
        </Card>
      </div>
      <p className="text-center text-xs text-muted-foreground">Signed in as {user?.full_name} · {user?.department}</p>
    </div>
  )
}
