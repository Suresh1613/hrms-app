import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { Building2, CalendarCheck, Check, ClipboardCheck, Clock, Fingerprint, Flame, Home, Radio, Search, Timer, UserCheck, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { EChart } from '../components/EChart'
import { n } from '../components/kit'
import { Avatar, Badge, Button, Card, Empty, ErrorNote, Kpi, PageHeader, Skeleton, StatusBadge, Table, Tabs, toast } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate, fmtTime, title } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { axisStyle, gridStroke, PALETTE, tooltipStyle } from '../lib/theme'
import { useWs } from '../lib/ws'

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const WINDOWS = [7, 14, 30, 60, 90]
const hourLabel = (h: number) => `${((h + 11) % 12) + 1} ${h < 12 ? 'AM' : 'PM'}`
const fmtN = (v: number) => v.toLocaleString('en-IN')
const C = { office: PALETTE[0], wfh: PALETTE[1], late: PALETTE[3], violet: PALETTE[4], danger: PALETTE[5] }
/** Warm grey that reads on both themes (same ink as the reference heatmap). */
const ECHART_INK = '#8a8172'
// theme.axisStyle carries `stroke`; on tick text that outlines the glyphs, so ticks get it as `fill`.
const AXIS = { tick: { fill: axisStyle.stroke, fontSize: axisStyle.fontSize }, axisLine: false, tickLine: false } as const
const TT = { contentStyle: tooltipStyle, cursor: { fill: 'var(--surface-hover)' }, itemStyle: { color: 'var(--foreground)' }, labelStyle: { color: 'var(--muted-foreground)' } }

type View = 'analytics' | 'live' | 'regularizations'
type Regs = ReturnType<typeof useApi<any[]>>

function heatmap(rows: { dow: number; hour: number; n: number }[], noun: string, ramp: [string, string]) {
  const hrs = rows.map((r) => r.hour)
  const lo = hrs.length ? Math.min(...hrs) : 8
  const hi = hrs.length ? Math.max(...hrs) : 20
  const hours = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)
  const max = Math.max(1, ...rows.map((r) => n(r.n)))
  return {
    tooltip: { formatter: (p: any) => `${DAYS[p.value[1]]} · ${hourLabel(hours[p.value[0]])}–${hourLabel(hours[p.value[0]] + 1)}<br/><b>${p.value[2].toLocaleString('en-IN')}</b> ${noun}` },
    grid: { left: 44, right: 12, top: 8, bottom: 56 },
    xAxis: { type: 'category', data: hours.map(hourLabel), axisLabel: { color: ECHART_INK }, axisLine: { show: false }, axisTick: { show: false } },
    yAxis: { type: 'category', data: DAYS, axisLabel: { color: ECHART_INK }, axisLine: { show: false }, axisTick: { show: false } },
    visualMap: { min: 0, max, calculable: true, orient: 'horizontal', left: 'center', bottom: 0, itemWidth: 10, itemHeight: 140, textStyle: { color: ECHART_INK }, inRange: { color: ramp } },
    series: [{ type: 'heatmap', data: rows.map((r) => [r.hour - lo, r.dow - 1, n(r.n)]), itemStyle: { borderRadius: 4, borderColor: 'transparent', borderWidth: 2 } }],
  }
}

/** Text legend for chart series so colour is never the only cue. */
function Swatches({ items }: { items: { label: string; color: string; line?: boolean }[] }) {
  return (
    <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-muted-foreground">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          <span aria-hidden className={i.line ? 'h-0.5 w-3 rounded-full' : 'size-2 rounded-[3px]'} style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
    </div>
  )
}

export default function Attendance() {
  const [view, setView] = useState<View>('analytics')
  const [days, setDays] = useState('30')
  const regs = useApi<any[]>('/api/v1/admin/attendance/regularizations')
  const pending = regs.data?.length ?? 0
  const reloadRegs = regs.reload

  // Copilot can file regularizations; refresh the queue after any confirmed AI action.
  useEffect(() => {
    const h = () => reloadRegs()
    window.addEventListener('cgs:data-changed', h)
    return () => window.removeEventListener('cgs:data-changed', h)
  }, [reloadRegs])

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Workforce"
        title="Attendance"
        description="Hybrid 10:00 AM – 7:00 PM IST shift · grace till 10:15 AM · overtime after 7:00 PM"
        actions={
          <>
            {view === 'analytics' && (
              <label className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
                Window
                <select className="field !w-auto" value={days} onChange={(e) => setDays(e.target.value)}>
                  {WINDOWS.map((d) => <option key={d} value={d}>Last {d} days</option>)}
                </select>
              </label>
            )}
            {view !== 'regularizations' && pending > 0 && (
              <Button variant="ghost" icon={<ClipboardCheck />} onClick={() => setView('regularizations')}>Review <span className="num">{pending}</span> pending</Button>
            )}
          </>
        }
      />
      <Tabs<View>
        tabs={[
          { id: 'analytics', label: 'Analytics' },
          { id: 'live', label: 'Live today' },
          { id: 'regularizations', label: <>Regularizations {pending > 0 && <Badge tone="warning" className="num">{pending}</Badge>}</> },
        ]}
        value={view}
        onChange={setView}
      />
      {view === 'analytics' && <Analytics days={days} />}
      {view === 'live' && <Live />}
      {view === 'regularizations' && <Regularizations regs={regs} />}
    </div>
  )
}

function Analytics({ days }: { days: string }) {
  const s = useApi<any>(`/api/v1/admin/attendance/summary?days=${days}`)
  const dept = useMemo(() => (s.data?.by_department ?? []).map((d: any) => ({ name: d.department, wfh: n(d.wfh), office: n(d.office), late: n(d.late), ot: n(d.avg_overtime_hours) })), [s.data])
  const inMap = useMemo(() => heatmap(s.data?.checkin_heatmap ?? [], 'check-ins', ['rgba(59,127,196,0.08)', C.wfh]), [s.data])
  const outMap = useMemo(() => heatmap(s.data?.checkout_heatmap ?? [], 'check-outs', ['rgba(139,111,214,0.08)', C.violet]), [s.data])
  const ot = useMemo(() => (s.data?.top_overtime ?? []).map((o: any) => ({ name: o.full_name, code: o.emp_code, dept: o.department, h: n(o.overtime_hours) })), [s.data])
  const tot = dept.reduce((a: any, d: any) => ({ wfh: a.wfh + d.wfh, office: a.office + d.office, late: a.late + d.late }), { wfh: 0, office: 0, late: 0 })
  const present = tot.wfh + tot.office
  const otTone = (h: number) => (h > 40 ? C.danger : h > 20 ? C.late : C.wfh)

  if (s.loading && !s.data)
    return (
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[104px]" />)}</div>
        <Skeleton className="h-80" />
      </div>
    )

  return (
    <div className="space-y-4">
      <ErrorNote error={s.error} />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Present-days" value={present} icon={<CalendarCheck />} tone="info" sub={`Last ${days} days · all departments`} />
        <Kpi label="Office share" value={present ? Math.round((100 * tot.office) / present) : 0} format={(v) => `${Math.round(v)}%`} icon={<Building2 />} tone="primary" sub={`${fmtN(tot.office)} office · ${fmtN(tot.wfh)} WFH`} />
        <Kpi label="Late marks" value={tot.late} icon={<Timer />} tone="warning" sub={present ? `${((100 * tot.late) / present).toFixed(1)}% of present-days` : 'No present-days'} />
        <Kpi label="Top overtime" value={ot[0]?.h ?? 0} format={(v) => `${v.toFixed(1)} h`} icon={<Flame />} tone="danger" sub={ot[0] ? `${ot[0].name} · ${ot[0].dept}` : 'None recorded'} />
      </div>

      <Card title="Department attendance mix" description={`Present-days by work mode with late marks, last ${days} days`}>
        {dept.length === 0 ? <Empty icon={<CalendarCheck />} title="No attendance in this window" hint="Try a longer window." /> : (
          <>
            <Swatches items={[{ label: 'Office', color: C.office }, { label: 'WFH', color: C.wfh }, { label: 'Late marks (right axis)', color: C.late, line: true }]} />
            <div className="h-80">
              <ResponsiveContainer>
                <ComposedChart data={dept} margin={{ left: 0, right: 4, top: 4 }}>
                  <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="name" {...AXIS} interval={0} angle={-20} textAnchor="end" height={64} />
                  <YAxis yAxisId="l" {...AXIS} width={44} />
                  <YAxis yAxisId="r" orientation="right" {...AXIS} width={36} />
                  <Tooltip {...TT} />
                  <Bar yAxisId="l" dataKey="office" name="Office" stackId="p" fill={C.office} />
                  <Bar yAxisId="l" dataKey="wfh" name="WFH" stackId="p" fill={C.wfh} radius={[4, 4, 0, 0]} />
                  <Line yAxisId="r" dataKey="late" name="Late marks" stroke={C.late} strokeWidth={2} dot={{ r: 2.5 }} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </>
        )}
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Check-in heatmap" description="IST hour × weekday · darker = more check-ins">
          {s.data?.checkin_heatmap?.length ? <EChart option={inMap as any} height={300} /> : <Empty icon={<Clock />} title="No check-ins" hint="Nothing recorded in this window." />}
        </Card>
        <Card title="Check-out heatmap" description="IST hour × weekday · darker = more check-outs">
          {s.data?.checkout_heatmap?.length ? <EChart option={outMap as any} height={300} /> : <Empty icon={<Clock />} title="No check-outs" hint="Nothing recorded in this window." />}
        </Card>
      </div>

      <Card title="Top overtime" icon={<Flame />} description="Hours after 7:00 PM IST · more than 40 h in 90 days is a flight-risk factor in the attrition model">
        {ot.length === 0 ? <Empty icon={<Flame />} title="No overtime recorded" /> : (
          <>
            <Swatches items={[{ label: 'Over 40 h', color: C.danger }, { label: '20–40 h', color: C.late }, { label: 'Under 20 h', color: C.wfh }]} />
            <div style={{ height: Math.max(240, ot.length * 28) }}>
              <ResponsiveContainer>
                <BarChart data={ot} layout="vertical" margin={{ left: 8, right: 16 }}>
                  <CartesianGrid stroke={gridStroke} horizontal={false} strokeDasharray="3 3" />
                  <XAxis type="number" {...AXIS} unit=" h" />
                  <YAxis type="category" dataKey="name" width={150} {...AXIS} />
                  <Tooltip {...TT} formatter={(v: any) => `${v} h`} labelFormatter={(l: any) => { const r = ot.find((o: any) => o.name === l); return r ? `${l} · ${r.code} · ${r.dept}` : l }} />
                  <Bar dataKey="h" name="Overtime" radius={[0, 4, 4, 0]} maxBarSize={18}>
                    {ot.map((o: any) => <Cell key={o.code} fill={otTone(o.h)} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </>
        )}
      </Card>
    </div>
  )
}

type LiveRow = { key: string; emp_code: string; full_name: string; department: string; check_in?: string | null; check_out?: string | null; time?: string; work_mode: string; is_late: boolean; source: string; live?: boolean }
const LIVE_COLS = ['Employee', 'Department', 'Check-in', 'Check-out', 'Mode', 'Source', 'Flags']

function Live() {
  const live = useApi<any[]>('/api/v1/admin/attendance/live')
  const ws = useWs()
  const reduce = useReducedMotion()
  const [rows, setRows] = useState<LiveRow[]>([])
  const [q, setQ] = useState('')
  useEffect(() => {
    if (live.data) setRows(live.data.map((r, i) => ({ ...r, key: `r${i}-${r.emp_code}` })))
  }, [live.data])
  useEffect(
    () =>
      ws.subscribe((m) => {
        if (m.type !== 'checkin' || !m.data) return
        const d = m.data
        setRows((r) => [{ key: `ws${Date.now()}-${d.emp_code}`, emp_code: d.emp_code, full_name: d.full_name, department: d.department, check_in: d.check_in ?? null, time: d.time, work_mode: d.work_mode, is_late: d.is_late, source: d.face_id ? 'FACE_ID' : 'WEB', live: true }, ...r])
      }),
    [ws],
  )
  const shown = rows.filter((r) => !q || `${r.full_name} ${r.emp_code} ${r.department}`.toLowerCase().includes(q.toLowerCase()))
  const wfh = rows.filter((r) => r.work_mode === 'WFH').length
  const late = rows.filter((r) => r.is_late).length

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Checked in" value={rows.length} icon={<UserCheck />} tone="info" sub="Today, IST" />
        <Kpi label="In office" value={rows.length - wfh} icon={<Building2 />} tone="primary" sub={rows.length ? `${Math.round((100 * (rows.length - wfh)) / rows.length)}% of check-ins` : undefined} />
        <Kpi label="WFH" value={wfh} icon={<Home />} tone="success" sub={rows.length ? `${Math.round((100 * wfh) / rows.length)}% of check-ins` : undefined} />
        <Kpi label="Late" value={late} icon={<Timer />} tone="warning" sub="After 10:15 AM grace" />
      </div>
      <Card
        title={<>Checked in today <Badge tone={ws.connected ? 'success' : 'neutral'}><Radio />{ws.connected ? 'Live' : 'Offline'}</Badge></>}
        description="REST shows the latest 100; new check-ins stream in over the socket."
        action={
          <div className="relative w-56">
            <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-soft" />
            <input type="search" aria-label="Filter live check-ins" className="field !pl-9" placeholder="Name, code or department" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        }
      >
        <ErrorNote error={live.error} />
        {live.loading && !live.data ? <Skeleton className="h-80" /> : shown.length === 0 ? (
          rows.length ? <Empty icon={<Search />} title="No matching check-ins" hint="Clear the filter to see everyone." /> : <Empty icon={<Clock />} title="No check-ins yet" hint="Shift starts 10:00 AM IST." />
        ) : (
          <div className="max-h-[32rem] overflow-auto rounded-[12px] border border-border scrollbar-thin">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead className="sticky top-0 z-10 bg-panel">
                <tr>{LIVE_COLS.map((h) => <th key={h} className="h-9 whitespace-nowrap border-b border-border px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-soft">{h}</th>)}</tr>
              </thead>
              <tbody>
                <AnimatePresence initial={false}>
                  {shown.map((r) => (
                    <motion.tr key={r.key} layout={!reduce}
                      initial={reduce ? false : { opacity: 0, backgroundColor: 'rgba(47,158,107,0.14)' }}
                      animate={{ opacity: 1, backgroundColor: 'rgba(47,158,107,0)' }}
                      transition={{ duration: 1.6 }}
                      className="border-b border-border last:border-b-0 hover:bg-hover">
                      <td className="h-11 px-3"><div className="flex items-center gap-2"><Avatar name={r.full_name} size={28} /><div className="min-w-0"><div className="truncate font-medium text-foreground">{r.full_name}</div><div className="num text-[11.5px] text-muted-foreground">{r.emp_code}</div></div></div></td>
                      <td className="h-11 px-3 text-muted-foreground">{r.department}</td>
                      <td className="num h-11 px-3">{r.check_in ? fmtTime(r.check_in) : r.time ?? '—'}</td>
                      <td className="num h-11 px-3">{r.check_out ? fmtTime(r.check_out) : '—'}</td>
                      <td className="h-11 px-3"><StatusBadge s={r.work_mode} /></td>
                      <td className="h-11 px-3"><Badge tone={r.source === 'FACE_ID' ? 'success' : 'neutral'}>{r.source === 'FACE_ID' && <Fingerprint />}{title(r.source)}</Badge></td>
                      <td className="h-11 px-3"><div className="flex gap-1">{r.is_late && <Badge tone="warning">Late</Badge>}{r.live && <Badge tone="info">New</Badge>}</div></td>
                    </motion.tr>
                  ))}
                </AnimatePresence>
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}

function Regularizations({ regs }: { regs: Regs }) {
  const decide = useAction(async (id: number, approve: boolean) => {
    await api(`/api/v1/admin/attendance/regularizations/${id}/decision`, { body: { approve } })
    toast(approve ? 'Regularization approved' : 'Regularization rejected', approve ? 'success' : 'warning')
    regs.reload()
  })
  const span = (a?: string | null, b?: string | null) => `${fmtTime(a)} – ${fmtTime(b)}`
  return (
    <Card title="Pending regularization requests" icon={<ClipboardCheck />} description="Allowed for the past 7 days (Hybrid Policy). Approving applies the requested times and marks the day present."
      action={regs.data && <Badge tone={regs.data.length ? 'warning' : 'success'} className="num">{regs.data.length} pending</Badge>}>
      <div className="space-y-3">
        <ErrorNote error={regs.error || decide.error} />
        {regs.loading && !regs.data ? <Skeleton className="h-64" /> : !regs.data?.length ? (
          <Empty icon={<Check />} title="No pending regularizations" hint="New requests from employees and Copilot land here." />
        ) : (
          <Table
            rows={regs.data}
            columns={[
              { key: 'emp', label: 'Employee', render: (r) => <div className="flex items-center gap-2"><Avatar name={r.full_name} size={28} /><div className="min-w-0"><div className="truncate font-medium text-foreground">{r.full_name}</div><div className="num text-[11.5px] text-muted-foreground">{r.emp_code}</div></div></div> },
              { key: 'work_date', label: 'Date', render: (r) => <span className="num whitespace-nowrap">{fmtDate(r.work_date)}</span> },
              { key: 'req', label: 'Requested', render: (r) => <span className="num whitespace-nowrap">{span(r.requested_check_in ?? r.check_in, r.requested_check_out ?? r.check_out)}</span> },
              { key: 'recorded', label: 'Recorded', render: (r) => (r.check_in ? <span className="num whitespace-nowrap text-muted-foreground">{span(r.check_in, r.check_out)}</span> : <StatusBadge s={r.status} />) },
              { key: 'regularization_reason', label: 'Reason', className: 'max-w-xs', render: (r) => <span className="line-clamp-2 text-muted-foreground" title={r.regularization_reason ?? undefined}>{r.regularization_reason || '—'}</span> },
              { key: 'manager_name', label: 'Manager', render: (r) => <span className="whitespace-nowrap">{r.manager_name ?? '—'}</span> },
              { key: 'act', label: <span className="sr-only">Actions</span>, render: (r) => (
                <div className="flex justify-end gap-1.5">
                  <Button size="sm" variant="success" icon={<Check />} disabled={decide.busy} aria-label={`Approve regularization for ${r.full_name} on ${fmtDate(r.work_date)}`} onClick={() => decide.run(r.id, true)}>Approve</Button>
                  <Button size="sm" variant="ghost" icon={<X />} disabled={decide.busy} aria-label={`Reject regularization for ${r.full_name} on ${fmtDate(r.work_date)}`} onClick={() => decide.run(r.id, false)}>Reject</Button>
                </div>
              ) },
            ]}
          />
        )}
      </div>
    </Card>
  )
}
