import { motion } from 'framer-motion'
import { BarChart3, Building2, CalendarDays, CalendarPlus, Camera, CheckCircle2, Clock, Home, LogIn, LogOut, PartyPopper, RefreshCw, Save, ScanFace, ShieldCheck, Target, Timer, XCircle } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Badge, Button, Card, Empty, ErrorNote, Field, Kpi, Modal, PageHeader, PageSkeleton, Pager, StatusBadge, Table, Tabs, statusTone, toast, toneColor } from '../components/ui'
import { api } from '../lib/api'
import { addDays, mondayOf, shortDate, shortMonth, weekday } from '../lib/dates'
import { fmtDate, fmtTime, title, todayIST } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { PALETTE, axisStyle, gridStroke, tooltipStyle } from '../lib/theme'
import { useDataChanged } from '../lib/useDataChanged'

type Mode = 'OFFICE' | 'WFH'
type View = 'all' | 'late' | 'ot' | 'comp'
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']
const COMP_OFF_MIN_MINUTES = 480 // Leave Policy § Comp-Off (mirrors backend services.COMP_OFF_MIN_MINUTES)
const hrs = (m?: number | null) => (m ? `${(m / 60).toFixed(1)} h` : '—')
const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}
const CO_LABEL: Record<string, string> = { PENDING_TL: 'Awaiting Team Lead', APPROVED: 'Approved', REJECTED: 'Rejected' }

export default function Attendance() {
  const today = useApi<any>('/api/v1/attendance/today')
  const hist = useApi<any>('/api/v1/attendance/history?days=90')
  const hols = useApi<any[]>('/api/v1/attendance/holidays')
  const comp = useApi<any[]>('/api/v1/leaves/comp-off')
  const [mode, setMode] = useState<Mode>('OFFICE')
  const [faceOpen, setFaceOpen] = useState(false)
  const [compOpen, setCompOpen] = useState(false)
  const [regDate, setRegDate] = useState<string | null>(null)
  const [view, setView] = useState<View>('all')
  const [page, setPage] = useState(1)

  useEffect(() => {
    if (today.data?.planned_mode) setMode(today.data.planned_mode)
  }, [today.data?.planned_mode])

  const refresh = useCallback(() => {
    today.reload()
    hist.reload()
    comp.reload()
  }, [today.reload, hist.reload, comp.reload]) // eslint-disable-line react-hooks/exhaustive-deps
  useDataChanged(refresh)

  const punch = useAction(async (kind: 'in' | 'out') => {
    if (kind === 'in') await api('/api/v1/attendance/check-in', { body: { work_mode: mode } })
    else await api('/api/v1/attendance/check-out', { method: 'POST' })
    toast(kind === 'in' ? `Checked in (${mode === 'WFH' ? 'WFH' : 'Office'})` : 'Checked out — see you tomorrow')
    refresh()
  })

  const monthlyRaw: any[] = useMemo(() => hist.data?.monthly ?? [], [hist.data])
  const monthly = useMemo(
    () =>
      monthlyRaw.slice(-6).map((m: any) => ({
        month: shortMonth(m.month),
        Office: Number(m.office_days),
        WFH: Number(m.wfh_days),
        Late: Number(m.late_days),
        Overtime: Number(m.overtime_hours ?? 0),
      })),
    [monthlyRaw],
  )

  if (today.loading && !today.data) return <PageSkeleton />
  const t = today.data
  const rec = t?.record
  const s = hist.data?.summary
  const records: any[] = hist.data?.records ?? []
  const comps: any[] = comp.data ?? []
  const todayStr = todayIST()
  const canRegularize = (d: string) => d < todayStr && d >= addDays(todayStr, -7)
  const blocked = t?.is_weekend || !!rec?.check_in
  const nationalToday = t?.holiday?.type === 'NATIONAL' && !t?.is_weekend

  // Sparklines + month-over-month deltas come from the monthly view already fetched (oldest -> newest).
  const series = (k: string) => monthlyRaw.map((m) => Number(m[k] ?? 0))
  const delta = (k: string) => {
    const v = series(k)
    return v.length > 1 && v[v.length - 2] ? (100 * (v[v.length - 1] - v[v.length - 2])) / v[v.length - 2] : undefined
  }

  const late = records.filter((r) => r.is_late)
  const ot = records.filter((r) => r.overtime_minutes > 0)
  const rows = view === 'late' ? late : view === 'ot' ? ot : records
  const pageRows = (view === 'comp' ? comps : rows).slice((page - 1) * 10, page * 10)
  const upcoming = (hols.data ?? []).find((h: any) => h.holiday_date >= todayStr)

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow={`${fmtDate(t?.date)} · IST`}
        title="Attendance"
        description={`Check in, plan your hybrid week and keep your log clean · shift ${t?.shift?.start ?? '10:00'}–${t?.shift?.end ?? '19:00'} IST`}
        actions={
          <>
            <Button variant="ghost" icon={<RefreshCw />} onClick={() => setRegDate('')}>Regularize</Button>
            <Button variant="ghost" icon={<CalendarPlus />} onClick={() => setCompOpen(true)}>Request Comp-Off</Button>
          </>
        }
      />
      <ErrorNote error={today.error || hist.error} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Present days · 90d" value={s?.present_days ?? 0} icon={<CalendarDays />} tone="info" sub={`${s?.office_days ?? 0} office · ${s?.wfh_days ?? 0} WFH`} spark={series('present_days')} />
        <Kpi label="Late marks · 90d" value={s?.late_days ?? 0} icon={<Timer />} tone="warning" sub={`After ${t?.shift?.grace_until ?? '10:15'} IST grace`} delta={delta('late_days')} inverse spark={series('late_days')} />
        <Kpi label="Overtime hours · 90d" value={s?.overtime_hours ?? 0} format={(n) => n.toFixed(1)} icon={<Clock />} tone="danger" sub={`Beyond ${t?.shift?.end ?? '19:00'} IST`} delta={delta('overtime_hours')} inverse spark={series('overtime_hours')} />
        <Kpi label="Avg hours / day" value={s?.avg_worked_hours ?? 0} format={(n) => n.toFixed(1)} icon={<Target />} tone="success" sub="Worked, per present day" spark={series('avg_worked_hours')} />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card
          title="Today"
          description={`Shift ${t?.shift?.start ?? '10:00'} – ${t?.shift?.end ?? '19:00'} IST · grace till ${t?.shift?.grace_until ?? '10:15'}`}
          icon={<Clock />}
          action={rec?.status ? <StatusBadge s={rec.status} /> : <Badge tone="neutral">Not checked in</Badge>}
        >
          <div className="space-y-4 text-[13px]">
            {t?.holiday && (
              <div className="flex items-center gap-2 rounded-[10px] border border-success/25 bg-success/10 px-3 py-2 text-success">
                <PartyPopper className="size-4 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1">{t.holiday.name} · {title(t.holiday.type)} holiday</span>
                {nationalToday && <Button size="sm" variant="ghost" onClick={() => setCompOpen(true)}>Comp-Off</Button>}
              </div>
            )}
            <div>
              <div id="att-mode-label" className="eyebrow mb-1.5">Work mode</div>
              <ModeSwitch value={mode} onChange={setMode} disabled={!!rec?.check_in || !!t?.is_weekend} />
              {t?.planned_mode && t.planned_mode !== mode && !rec?.check_in && (
                <p className="mt-1.5 text-xs text-warning">Your roster plans {t.planned_mode === 'WFH' ? 'WFH' : 'Office'} today.</p>
              )}
            </div>
            <dl className="grid grid-cols-2 gap-2">
              <Stat label="Check-in" value={fmtTime(rec?.check_in)} extra={rec?.is_late && <Badge tone="warning">Late <span className="num">{rec.late_minutes}m</span></Badge>} />
              <Stat label="Check-out" value={fmtTime(rec?.check_out)} />
              <Stat label="Desk" value={t?.desk_code ?? (mode === 'WFH' ? 'Remote' : 'Hot desk')} />
              <Stat label="Worked" value={hrs(rec?.worked_minutes)} extra={rec?.overtime_minutes ? <Badge tone="danger">OT <span className="num">{rec.overtime_minutes}m</span></Badge> : null} />
            </dl>
            {rec?.face_verified && <Badge tone="success"><ShieldCheck /> Face-ID verified</Badge>}
            {t?.is_weekend ? (
              <div className="panel-inset flex flex-col items-center gap-2 px-4 py-5 text-center">
                <CalendarPlus className="size-5 text-muted-foreground" aria-hidden />
                <div className="font-medium text-foreground">Check-in is closed on weekends</div>
                <p className="max-w-xs text-xs text-muted-foreground">Worked a full day ({COMP_OFF_MIN_MINUTES / 60} h or more)? Request Comp-Off credit after your shift — your Team Lead approves it.</p>
                <Button className="mt-1" icon={<CalendarPlus />} onClick={() => setCompOpen(true)}>Request Comp-Off</Button>
              </div>
            ) : !rec?.check_in ? (
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
                <Button loading={punch.busy} onClick={() => punch.run('in')} icon={<LogIn />}>Check in · {mode === 'WFH' ? 'WFH' : 'Office'}</Button>
                <Button variant="ghost" onClick={() => setFaceOpen(true)} icon={<ScanFace />}>Face-ID check-in</Button>
              </div>
            ) : !rec?.check_out ? (
              <Button className="w-full" variant="danger" loading={punch.busy} onClick={() => punch.run('out')} icon={<LogOut />}>Check out</Button>
            ) : (
              <div className="flex items-center gap-2 rounded-[10px] border border-success/25 bg-success/10 px-3 py-2 text-success">
                <CheckCircle2 className="size-4 shrink-0" aria-hidden />
                <span>Done for today · <span className="num">{hrs(rec.worked_minutes)}</span> worked{rec.overtime_minutes ? <> · <span className="num">{rec.overtime_minutes}</span> min overtime</> : null}</span>
              </div>
            )}
            <ErrorNote error={punch.error} />
          </div>
        </Card>
        <RosterPlanner />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="Hybrid mix, late marks & overtime" description="Last 6 months · office vs WFH days (bars), late marks and overtime hours (lines)" icon={<BarChart3 />}>
          {monthly.length === 0 ? (
            <Empty icon={<BarChart3 />} title="No attendance yet" hint="Your monthly trend appears after your first check-in." />
          ) : (
            <div className="h-72" role="img" aria-label="Monthly office and WFH days with late marks and overtime hours">
              <ResponsiveContainer>
                <ComposedChart data={monthly} margin={{ top: 8, right: 0, left: -16, bottom: 0 }}>
                  <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="month" tick={axisStyle} axisLine={false} tickLine={false} />
                  <YAxis yAxisId="d" tick={axisStyle} axisLine={false} tickLine={false} allowDecimals={false} />
                  <YAxis yAxisId="h" orientation="right" tick={axisStyle} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--surface-hover)' }} />
                  <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, paddingTop: 8 }} />
                  <Bar yAxisId="d" dataKey="Office" stackId="m" fill={PALETTE[0]} maxBarSize={36} />
                  <Bar yAxisId="d" dataKey="WFH" stackId="m" fill={PALETTE[1]} radius={[4, 4, 0, 0]} maxBarSize={36} />
                  <Line yAxisId="d" dataKey="Late" stroke={PALETTE[3]} strokeWidth={2} dot={{ r: 2.5, strokeWidth: 0, fill: PALETTE[3] }} />
                  <Line yAxisId="h" dataKey="Overtime" name="Overtime (h)" stroke={PALETTE[5]} strokeWidth={2} dot={{ r: 2.5, strokeWidth: 0, fill: PALETTE[5] }} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>
        <Card
          title={`Holidays ${todayStr.slice(0, 4)}`}
          description={upcoming ? `Next: ${upcoming.name} · ${fmtDate(upcoming.holiday_date)}` : 'National and restricted holidays'}
          icon={<PartyPopper />}
        >
          <ErrorNote error={hols.error} />
          {hols.loading && !hols.data ? <div className="skeleton h-60" /> : (hols.data ?? []).length === 0 ? <Empty icon={<PartyPopper />} title="No holidays published" /> : (
            <ul className="-mx-1 max-h-72 divide-y divide-border overflow-y-auto px-1 scrollbar-thin">
              {(hols.data ?? []).map((h: any) => {
                const past = h.holiday_date < todayStr
                return (
                  <li key={h.holiday_date + h.name} className="flex items-center justify-between gap-2 py-2">
                    <span className="min-w-0">
                      <span className={`block truncate text-[13px] font-medium ${past ? 'text-soft' : 'text-foreground'}`}>{h.name}</span>
                      <span className="num text-[11.5px] text-muted-foreground">{fmtDate(h.holiday_date)}{past ? ' · past' : h === upcoming ? ' · next' : ''}</span>
                    </span>
                    <Badge tone={h.type === 'NATIONAL' ? 'success' : 'neutral'}>{h.type === 'NATIONAL' ? 'National' : 'Restricted'}</Badge>
                  </li>
                )
              })}
            </ul>
          )}
        </Card>
      </div>

      <Card
        title="Attendance log"
        description="Last 90 days · regularize up to 7 days back; Comp-Off for weekend or national-holiday work in the last 30 days"
        icon={<CalendarDays />}
        action={
          <Tabs<View>
            value={view}
            onChange={(v) => {
              setView(v)
              setPage(1)
            }}
            tabs={[
              { id: 'all', label: <>All <span className="num text-soft">{records.length}</span></> },
              { id: 'late', label: <>Late <span className="num text-soft">{late.length}</span></> },
              { id: 'ot', label: <>Overtime <span className="num text-soft">{ot.length}</span></> },
              { id: 'comp', label: <>Comp-Off <span className="num text-soft">{comps.length}</span></> },
            ]}
          />
        }
      >
        {view === 'comp' ? (
          <>
            <ErrorNote error={comp.error} />
            {comps.length === 0 && !comp.loading ? (
              <Empty icon={<CalendarPlus />} title="No Comp-Off requests" hint="Worked a full weekend day or national holiday? Request Comp-Off credit and your Team Lead will review it." />
            ) : (
              <Table
                rows={pageRows}
                columns={[
                  { key: 'work_date', label: 'Worked on', render: (r) => <span className="num whitespace-nowrap">{fmtDate(r.work_date)}</span> },
                  { key: 'time', label: 'In – Out', render: (r) => <span className="num whitespace-nowrap">{fmtTime(r.check_in)} – {fmtTime(r.check_out)}</span> },
                  { key: 'worked', label: 'Worked', render: (r) => <span className="num">{hrs(r.worked_minutes)}</span> },
                  { key: 'days', label: 'Credit', render: (r) => <span className="num">{Number(r.days)} d</span> },
                  { key: 'status', label: 'Status', render: (r) => <Badge tone={statusTone(r.status)}>{CO_LABEL[r.status] ?? title(r.status)}</Badge> },
                  { key: 'approver', label: 'Reviewer', render: (r) => <span className="text-muted-foreground">{r.approver_name ?? '—'}{r.approver_comment ? ` · ${r.approver_comment}` : ''}</span> },
                  { key: 'created_at', label: 'Requested', render: (r) => <span className="num whitespace-nowrap text-muted-foreground">{fmtDate(r.created_at)}</span> },
                ]}
              />
            )}
            {comps.length > 10 && <Pager page={page} size={10} total={comps.length} onPage={setPage} />}
          </>
        ) : (
          <>
            <Table
              rows={pageRows}
              empty={view === 'all' ? 'No attendance records in the last 90 days' : view === 'late' ? 'No late marks in the last 90 days' : 'No overtime in the last 90 days'}
              columns={[
                { key: 'work_date', label: 'Date', render: (r) => <span className="num whitespace-nowrap">{fmtDate(r.work_date)}</span> },
                { key: 'work_mode', label: 'Mode', render: (r) => <StatusBadge s={r.work_mode} /> },
                { key: 'check_in', label: 'In', render: (r) => <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><span className="num">{fmtTime(r.check_in)}</span>{r.is_late && <Badge tone="warning">Late <span className="num">+{r.late_minutes}m</span></Badge>}</span> },
                { key: 'check_out', label: 'Out', render: (r) => <span className="num whitespace-nowrap">{fmtTime(r.check_out)}</span> },
                { key: 'worked', label: 'Worked', className: 'text-right', render: (r) => <span className="num">{hrs(r.worked_minutes)}</span> },
                { key: 'ot', label: 'Overtime', className: 'text-right', render: (r) => <span className="num">{r.overtime_minutes ? `${r.overtime_minutes} min` : '—'}</span> },
                { key: 'status', label: 'Status', render: (r) => <StatusBadge s={r.status} /> },
                { key: 'source', label: 'Source', render: (r) => <span className="text-xs text-muted-foreground">{title(r.source)}</span> },
                {
                  key: 'reg',
                  label: 'Regularization',
                  render: (r) =>
                    r.regularization_status ? <StatusBadge s={r.regularization_status} /> : canRegularize(r.work_date) ? (
                      <Button size="sm" variant="outline" onClick={() => setRegDate(r.work_date)} aria-label={`Regularize ${fmtDate(r.work_date)}`}>Regularize</Button>
                    ) : <span className="text-soft">—</span>,
                },
              ]}
            />
            <Pager page={page} size={10} total={rows.length} onPage={setPage} />
          </>
        )}
      </Card>

      <FaceIdModal open={faceOpen} mode={mode} disabled={blocked} onClose={() => setFaceOpen(false)} onCheckedIn={refresh} />
      <RegularizeModal date={regDate} onClose={() => setRegDate(null)} onDone={refresh} />
      <CompOffModal
        open={compOpen}
        holidays={hols.data ?? []}
        onClose={() => setCompOpen(false)}
        onDone={() => {
          comp.reload()
          setView('comp')
          setPage(1)
        }}
      />
    </div>
  )
}

function Stat({ label, value, extra }: { label: string; value: string; extra?: React.ReactNode }) {
  return (
    <div className="panel-inset px-3 py-2">
      <dt className="eyebrow">{label}</dt>
      <dd className="mt-0.5 flex flex-wrap items-center gap-1.5 font-semibold text-foreground"><span className="num">{value}</span>{extra}</dd>
    </div>
  )
}

/** Office / WFH radio pair styled like the Halcyon segmented control (Tabs has no disabled state). */
function ModeSwitch({ value, onChange, disabled }: { value: Mode; onChange: (m: Mode) => void; disabled: boolean }) {
  return (
    <div role="radiogroup" aria-labelledby="att-mode-label" className="grid grid-cols-2 gap-0.5 rounded-[11px] border border-border bg-field-inset p-[3px] shadow-[var(--shadow-inset)]">
      {(['OFFICE', 'WFH'] as Mode[]).map((m) => {
        const on = value === m
        return (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled}
            onClick={() => onChange(m)}
            className={`relative flex h-8 items-center justify-center rounded-[8px] text-[12.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${on ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
          >
            {on && <motion.span layoutId="att-mode" transition={{ type: 'spring', stiffness: 520, damping: 34 }} className="absolute inset-0 rounded-[8px] bg-card shadow-[var(--shadow-surface),0_0_0_1px_var(--border)]" />}
            <span className="relative z-10 flex items-center gap-1.5">
              {m === 'WFH' ? <Home className="size-3.5" aria-hidden /> : <Building2 className="size-3.5" aria-hidden />}
              {m === 'WFH' ? 'WFH' : 'Office'}
            </span>
          </button>
        )
      })}
    </div>
  )
}

/* ---------------- weekly hybrid planner ---------------- */
function RosterPlanner() {
  const [which, setWhich] = useState<'this' | 'next'>('this')
  const todayStr = todayIST()
  const ws = which === 'this' ? mondayOf(todayStr) : addDays(mondayOf(todayStr), 7)
  const r = useApi<any>(`/api/v1/attendance/roster?week=${ws}`)
  const [days, setDays] = useState<Mode[]>([])
  const [result, setResult] = useState<any>(null)
  useDataChanged(r.reload)

  useEffect(() => {
    if (r.data) setDays(r.data.days.map((d: any) => d.mode))
  }, [r.data])
  useEffect(() => setResult(null), [ws])

  const save = useAction(async () => {
    const res = await api('/api/v1/attendance/roster', { method: 'PUT', body: { week_start: ws, days: days.map((mode, i) => ({ day_of_week: i, mode })) } })
    await r.reload()
    setResult(res)
    toast(`Roster saved · ${res.office_days} office day(s)`, res.warning ? 'warning' : 'success')
  })

  const dirty = r.data && days.some((m, i) => m !== r.data.days[i]?.mode)
  const office = days.filter((d) => d === 'OFFICE').length
  const hybrid = r.data?.work_mode === 'HYBRID'

  return (
    <Card
      className="xl:col-span-2"
      title="Hybrid planner"
      description={r.data ? `Week of ${fmtDate(ws)} · tap a day to switch Office / WFH` : undefined}
      icon={<CalendarDays />}
      action={<Tabs tabs={[{ id: 'this', label: 'This week' }, { id: 'next', label: 'Next week' }]} value={which} onChange={setWhich} />}
    >
      <ErrorNote error={r.error} />
      {!r.data ? <div className="skeleton h-40" /> : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
            Work mode <StatusBadge s={r.data.work_mode} />
            <span aria-hidden>·</span>
            <span className={hybrid && office < 3 ? 'text-warning' : ''}>
              <span className="num">{office}</span> office day{office === 1 ? '' : 's'}{hybrid && ' (policy: at least 3)'}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {DAYS.map((d, i) => {
              const date = addDays(ws, i)
              const past = date < todayStr
              const isToday = date === todayStr
              const m = days[i]
              const desk = r.data.days[i]?.desk_code
              return (
                <motion.button
                  key={d}
                  type="button"
                  whileTap={past ? undefined : { scale: 0.97 }}
                  disabled={past}
                  aria-pressed={m === 'OFFICE'}
                  aria-label={`${d} ${shortDate(date)}${isToday ? ' (today)' : ''}: ${m === 'OFFICE' ? 'Office' : 'WFH'}. Click to toggle`}
                  onClick={() => setDays((x) => x.map((v, j) => (j === i ? (v === 'OFFICE' ? 'WFH' : 'OFFICE') : v)))}
                  className={`surface-sm flex flex-col items-center gap-1.5 px-2 py-3 text-[13px] transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45 ${isToday ? 'border-border-strong' : ''}`}
                >
                  <span className="eyebrow flex items-center gap-1">
                    {d} · <span className="num">{shortDate(date)}</span>
                  </span>
                  <span className={`grid size-9 place-items-center rounded-[10px] ${m === 'OFFICE' ? 'bg-primary-soft text-primary-ink' : 'bg-info/10 text-info'}`}>
                    {m === 'OFFICE' ? <Building2 className="size-4" aria-hidden /> : <Home className="size-4" aria-hidden />}
                  </span>
                  <span className="font-semibold text-foreground">{m === 'OFFICE' ? 'Office' : 'WFH'}</span>
                  <span className="num h-4 text-[10.5px] text-muted-foreground">{isToday ? 'Today' : m === 'OFFICE' && m === r.data.days[i]?.mode ? desk ?? '' : ''}</span>
                </motion.button>
              )
            })}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button loading={save.busy} disabled={!dirty} onClick={() => save.run()} icon={<Save />}>Save roster</Button>
            {dirty && <span className="text-xs text-warning">Unsaved changes — desks are auto-assigned for office days on save.</span>}
            {result?.warning && <Badge tone="warning">{result.warning}</Badge>}
            {result && !result.warning && <Badge tone="success"><CheckCircle2 /> Saved · policy compliant</Badge>}
          </div>
          <ErrorNote error={save.error} />
        </>
      )}
    </Card>
  )
}

/* ---------------- Face-ID check-in ---------------- */
/** `detector` = the browser Shape Detection API ran (the backend only trusts local results from it). */
type LocalCheck = { ok: boolean; method: string; detail: string; detector: boolean }

function frameStats(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const px = ctx.getImageData(0, 0, w, h).data
  let sum = 0
  let sq = 0
  let n = 0
  for (let i = 0; i < px.length; i += 16) {
    const l = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]
    sum += l
    sq += l * l
    n++
  }
  const mean = sum / n
  return { brightness: Math.round(mean), contrast: Math.round(Math.sqrt(Math.max(0, sq / n - mean * mean))) }
}

function FaceIdModal({ open, mode, disabled, onClose, onCheckedIn }: { open: boolean; mode: Mode; disabled: boolean; onClose: () => void; onCheckedIn: () => void }) {
  const [consent, setConsent] = useState(false)
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [camErr, setCamErr] = useState<string | null>(null)
  const [shot, setShot] = useState<string | null>(null)
  const [local, setLocal] = useState<LocalCheck | null>(null)
  const [result, setResult] = useState<any>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const openRef = useRef(open)

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    setStream(null)
  }, [])

  useEffect(() => {
    openRef.current = open
    if (!open) {
      stopCamera()
      setConsent(false)
      setShot(null)
      setLocal(null)
      setResult(null)
      setCamErr(null)
    }
  }, [open, stopCamera])
  useEffect(() => () => stopCamera(), [stopCamera])

  useEffect(() => {
    const v = videoRef.current
    if (v && stream && !shot) {
      v.srcObject = stream
      v.play().catch(() => undefined)
    }
  }, [stream, shot])

  const startCamera = async () => {
    setCamErr(null)
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamErr('Camera API unavailable — Face-ID needs HTTPS or localhost.')
      return
    }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false })
      if (!openRef.current) {
        s.getTracks().forEach((t) => t.stop())
        return
      }
      streamRef.current = s
      setStream(s)
    } catch (e) {
      setCamErr(e instanceof Error && e.name === 'NotAllowedError' ? 'Camera permission denied. Allow camera access or use standard check-in.' : 'Could not start the camera.')
    }
  }

  const toggleConsent = () => {
    const next = !consent
    setConsent(next)
    if (!next) {
      stopCamera()
      setShot(null)
      setLocal(null)
    }
  }

  const capture = async () => {
    const v = videoRef.current
    if (!v || !v.videoWidth) return
    const w = 480
    const h = Math.round((w * v.videoHeight) / v.videoWidth)
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const ctx = c.getContext('2d', { willReadFrequently: true })
    if (!ctx) return
    ctx.drawImage(v, 0, 0, w, h)
    let check: LocalCheck | null = null
    const FD = (window as any).FaceDetector
    if (FD) {
      try {
        const faces = await new FD({ fastMode: true, maxDetectedFaces: 3 }).detect(c)
        check = { ok: faces.length === 1, method: 'On-device FaceDetector', detector: true, detail: faces.length === 1 ? '1 face detected' : `${faces.length} faces detected — exactly one is required` }
      } catch {
        check = null
      }
    }
    if (!check) {
      const st = frameStats(ctx, w, h)
      const ok = st.brightness >= 45 && st.brightness <= 225 && st.contrast >= 18
      check = { ok, method: 'Brightness / contrast', detector: false, detail: `brightness ${st.brightness}, contrast ${st.contrast}${ok ? '' : ' — improve lighting'}` }
    }
    setShot(c.toDataURL('image/jpeg', 0.85))
    setLocal(check)
    setResult(null)
  }

  const verify = useAction(async () => {
    const res = await api('/api/v1/attendance/face-id', {
      body: { work_mode: mode, consent: true, image: shot, local_face_detected: local?.ok ?? null, local_method: local?.detector ? 'FaceDetector' : null },
    })
    setResult(res)
    if (res.verified) {
      stopCamera()
      toast('Face verified — checked in')
      onCheckedIn()
    }
  })

  const standard = useAction(async () => {
    await api('/api/v1/attendance/check-in', { body: { work_mode: mode } })
    toast(`Checked in (${mode === 'WFH' ? 'WFH' : 'Office'})`)
    onCheckedIn()
    onClose()
  })

  const ring = toneColor(local ? (local.ok ? 'success' : 'danger') : 'info')

  return (
    <Modal open={open} onClose={onClose} title="Face-ID check-in">
      <div className="space-y-4 text-[13px]">
        <div className="panel-inset flex items-start gap-3 p-3">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
          <div className="flex-1">
            <div className="font-medium text-foreground">Privacy first</div>
            <p className="text-xs text-muted-foreground">Your snapshot is verified in memory for liveness and immediately discarded — it is never stored or used for training. Face-ID is optional; standard check-in is always available.</p>
          </div>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span id="face-consent-label" className="font-medium text-foreground">I consent to a one-time Face-ID verification</span>
          <button
            type="button"
            role="switch"
            aria-checked={consent}
            aria-labelledby="face-consent-label"
            onClick={toggleConsent}
            className={`relative h-6 w-11 shrink-0 rounded-full border transition-colors ${consent ? 'border-success bg-success' : 'border-border bg-field-inset'}`}
          >
            <motion.span layout transition={{ type: 'spring', stiffness: 520, damping: 34 }} className={`absolute top-0.5 size-[18px] rounded-full bg-white shadow-[var(--shadow-soft)] ${consent ? 'right-0.5' : 'left-0.5'}`} />
          </button>
        </div>

        {consent && (
          <div className="relative aspect-[4/3] overflow-hidden rounded-[12px] border border-border bg-black">
            {shot ? (
              <img src={shot} alt="Captured snapshot" className="h-full w-full -scale-x-100 object-cover" />
            ) : stream ? (
              <video ref={videoRef} muted playsInline className="h-full w-full -scale-x-100 object-cover" aria-label="Live camera preview" />
            ) : (
              <div className="grid h-full place-items-center p-6 text-center">
                <div className="space-y-3">
                  <Camera className="mx-auto size-8 text-white/60" aria-hidden />
                  <Button onClick={startCamera} icon={<Camera />}>Start camera</Button>
                  {camErr && <p role="alert" className="text-xs text-danger">{camErr}</p>}
                </div>
              </div>
            )}
            {(stream || shot) && (
              <svg viewBox="0 0 320 240" preserveAspectRatio="xMidYMid slice" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
                <defs>
                  <mask id="face-cutout">
                    <rect width="320" height="240" fill="white" />
                    <ellipse cx="160" cy="112" rx="64" ry="84" fill="black" />
                  </mask>
                </defs>
                <rect width="320" height="240" fill="rgba(0,0,0,.5)" mask="url(#face-cutout)" />
                <ellipse cx="160" cy="112" rx="64" ry="84" fill="none" style={{ stroke: ring }} strokeOpacity=".35" strokeWidth="6" />
                <motion.ellipse
                  cx="160" cy="112" rx="64" ry="84" fill="none" style={{ stroke: ring }} strokeWidth="2.5" strokeLinecap="round" strokeDasharray="10 8"
                  animate={shot ? { strokeDashoffset: 0 } : { strokeDashoffset: [0, -36] }}
                  transition={shot ? { duration: 0 } : { repeat: Infinity, duration: 1.2, ease: 'linear' }}
                />
                {!shot && <text x="160" y="226" textAnchor="middle" fill="white" fontSize="10">Align your face inside the ring</text>}
              </svg>
            )}
          </div>
        )}

        {local && (
          <div className={`flex items-center gap-2 rounded-[10px] border px-3 py-2 text-xs ${local.ok ? 'border-success/25 bg-success/10 text-success' : 'border-warning/25 bg-warning/10 text-warning'}`}>
            {local.ok ? <CheckCircle2 className="size-4 shrink-0" aria-hidden /> : <XCircle className="size-4 shrink-0" aria-hidden />}
            <span>{local.ok ? 'Passed' : 'Needs attention'} · local check ({local.method}): {local.detail}</span>
          </div>
        )}

        {result && (
          <div role="status" className={`space-y-2 rounded-[10px] border p-3 ${result.verified ? 'border-success/25 bg-success/10' : 'border-danger/25 bg-danger/10'}`}>
            <div className={`flex items-center gap-2 font-semibold ${result.verified ? 'text-success' : 'text-danger'}`}>
              {result.verified ? <CheckCircle2 className="size-4 shrink-0" aria-hidden /> : <XCircle className="size-4 shrink-0" aria-hidden />}
              {result.verified ? `Verified · checked in at ${fmtTime(result.record?.check_in)}` : result.message}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(result.verdict ?? {}).map(([k, v]) => (
                <Badge key={k} tone="neutral">{title(k)}: {typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v)}</Badge>
              ))}
            </div>
          </div>
        )}

        <ErrorNote error={verify.error || standard.error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" loading={standard.busy} disabled={disabled || result?.verified} onClick={() => standard.run()} icon={<LogIn />}>Standard check-in</Button>
          {result?.verified ? (
            <Button onClick={onClose}>Done</Button>
          ) : shot ? (
            <>
              <Button variant="ghost" onClick={() => { setShot(null); setLocal(null); setResult(null) }} icon={<RefreshCw />}>Retake</Button>
              <Button loading={verify.busy} disabled={disabled} onClick={() => verify.run()} icon={<ScanFace />}>Verify & check in ({mode === 'WFH' ? 'WFH' : 'Office'})</Button>
            </>
          ) : (
            <Button disabled={!consent || !stream} onClick={capture} icon={<Camera />}>Capture</Button>
          )}
        </div>
        {disabled && !result?.verified && <p className="text-right text-xs text-muted-foreground">Already checked in today (or it's a weekend).</p>}
      </div>
    </Modal>
  )
}

/* ---------------- regularization ---------------- */
function RegularizeModal({ date, onClose, onDone }: { date: string | null; onClose: () => void; onDone: () => void }) {
  const todayStr = todayIST()
  const min = addDays(todayStr, -7)
  const max = addDays(todayStr, -1)
  const [f, setF] = useState({ work_date: '', check_in: '10:00', check_out: '19:00', reason: '' })
  useEffect(() => {
    if (date !== null) setF({ work_date: date || (weekday(max) > 4 ? addDays(max, -(weekday(max) - 4)) : max), check_in: '10:00', check_out: '19:00', reason: '' })
  }, [date]) // eslint-disable-line react-hooks/exhaustive-deps

  const submit = useAction(async () => {
    await api('/api/v1/attendance/regularize', { body: f })
    toast('Regularization sent to your Team Lead')
    onDone()
    onClose()
  })
  const valid = f.work_date >= min && f.work_date <= max && f.check_out > f.check_in && f.reason.trim().length >= 5

  return (
    <Modal open={date !== null} onClose={onClose} title="Request attendance regularization">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) submit.run()
        }}
      >
        <p className="text-xs text-muted-foreground">Allowed for the past 7 days only (Hybrid Policy § Regularization). Times are IST.</p>
        <Field label="Work date">
          <input type="date" className="field" required min={min} max={max} value={f.work_date} onChange={(e) => setF({ ...f, work_date: e.target.value })} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Check-in (IST)">
            <input type="time" className="field" required value={f.check_in} onChange={(e) => setF({ ...f, check_in: e.target.value })} />
          </Field>
          <Field label="Check-out (IST)">
            <input type="time" className="field" required value={f.check_out} onChange={(e) => setF({ ...f, check_out: e.target.value })} />
          </Field>
        </div>
        {f.check_out <= f.check_in && <p role="alert" className="text-xs text-danger">Check-out must be after check-in.</p>}
        <Field label="Reason" hint="Minimum 5 characters">
          <textarea className="field min-h-20" required minLength={5} maxLength={500} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="e.g. Forgot to check out after client call" />
        </Field>
        <ErrorNote error={submit.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={submit.busy} disabled={!valid}>Submit</Button>
        </div>
      </form>
    </Modal>
  )
}

/* ---------------- Comp-Off (POST /api/v1/leaves/comp-off; Team Lead approves in /team) ---------------- */
function CompOffModal({ open, holidays, onClose, onDone }: { open: boolean; holidays: any[]; onClose: () => void; onDone: () => void }) {
  const todayStr = todayIST()
  const min = addDays(todayStr, -30)
  const national = new Set(holidays.filter((h) => h.type === 'NATIONAL').map((h) => String(h.holiday_date).slice(0, 10)))
  const eligible = (d: string) => weekday(d) >= 5 || national.has(d)
  const [f, setF] = useState({ work_date: '', check_in: '10:00', check_out: '19:00', reason: '' })
  useEffect(() => {
    if (!open) return
    let d = todayStr
    for (let i = 1; i <= 30 && !eligible(d); i++) d = addDays(todayStr, -i) // most recent weekend / national holiday
    setF({ work_date: d, check_in: '10:00', check_out: '19:00', reason: '' })
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const submit = useAction(async () => {
    await api('/api/v1/leaves/comp-off', { body: f })
    toast('Comp-Off request sent to your Team Lead')
    onDone()
    onClose()
  })
  const worked = toMin(f.check_out) - toMin(f.check_in)
  const inRange = f.work_date >= min && f.work_date <= todayStr
  const valid = inRange && worked >= COMP_OFF_MIN_MINUTES && f.reason.trim().length >= 5

  return (
    <Modal open={open} onClose={onClose} title="Request Comp-Off">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) submit.run()
        }}
      >
        <p className="text-xs text-muted-foreground">
          Earn 1 day of Comp-Off for a full day ({COMP_OFF_MIN_MINUTES / 60} h or more) worked on a weekend or national holiday in the last 30 days (Leave Policy § Comp-Off). Times are IST; your Team Lead approves it and the credit lands in your CO balance.
        </p>
        <Field label="Day worked">
          <input type="date" className="field" required min={min} max={todayStr} value={f.work_date} onChange={(e) => setF({ ...f, work_date: e.target.value })} />
        </Field>
        {f.work_date && inRange && !eligible(f.work_date) && (
          <p role="alert" className="text-xs text-warning">This looks like a regular working day — Comp-Off is only earned for weekend or national-holiday work.</p>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Started (IST)">
            <input type="time" className="field" required value={f.check_in} onChange={(e) => setF({ ...f, check_in: e.target.value })} />
          </Field>
          <Field label="Finished (IST)">
            <input type="time" className="field" required value={f.check_out} onChange={(e) => setF({ ...f, check_out: e.target.value })} />
          </Field>
        </div>
        <p className={`text-xs ${worked >= COMP_OFF_MIN_MINUTES ? 'text-muted-foreground' : 'text-danger'}`} role={worked >= COMP_OFF_MIN_MINUTES ? undefined : 'alert'}>
          Worked <span className="num">{worked > 0 ? (worked / 60).toFixed(1) : '0.0'} h</span>
          {worked >= COMP_OFF_MIN_MINUTES ? ' · qualifies for 1 day' : ` · needs at least ${COMP_OFF_MIN_MINUTES / 60} h`}
        </p>
        <Field label="What did you work on?" hint="Minimum 5 characters">
          <textarea className="field min-h-20" required minLength={5} maxLength={500} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="e.g. Weekend production release for the client go-live" />
        </Field>
        <ErrorNote error={submit.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={submit.busy} disabled={!valid} icon={<CalendarPlus />}>Submit request</Button>
        </div>
      </form>
    </Modal>
  )
}
