import { CalendarDays, CalendarPlus, Check, Hourglass, Inbox, PartyPopper, Pencil, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { n } from '../components/kit'
import { Avatar, Badge, Button, Card, Empty, ErrorNote, Field, IconButton, Kpi, Modal, PageHeader, Pager, Skeleton, StatusBadge, statusTone, Table, Tabs, toast, toneColor } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate, fmtDateTime, todayIST } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { axisStyle, gridStroke, PALETTE, tooltipStyle } from '../lib/theme'

type Status = 'PENDING_HR' | 'PENDING_TL' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'ALL'
const LABEL: Record<Status, string> = { PENDING_HR: 'Awaiting HR', PENDING_TL: 'Awaiting TL', APPROVED: 'Approved', REJECTED: 'Rejected', CANCELLED: 'Cancelled', ALL: 'All' }
const CHART_ORDER = ['PENDING_TL', 'PENDING_HR', 'APPROVED', 'REJECTED', 'CANCELLED'] as const
const SIZE = 50
// Tick text uses fill (a `stroke` in `tick` would outline the glyphs in Recharts 3).
const tick = { fill: axisStyle.stroke, fontSize: axisStyle.fontSize }
const tip = { contentStyle: tooltipStyle, cursor: { fill: 'var(--surface-hover)' }, itemStyle: { color: 'var(--foreground)' }, labelStyle: { color: 'var(--muted-foreground)' } }
const Dot = ({ color }: { color: string }) => <i aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: color }} />

export default function Leaves() {
  const [status, setStatus] = useState<Status>('PENDING_HR')
  const [page, setPage] = useState(1)
  const lv = useApi<any>(`/api/v1/admin/leaves?status=${status}&page=${page}&size=${SIZE}`)
  const types = useApi<any[]>('/api/v1/admin/leaves/types')
  const [deciding, setDeciding] = useState<{ row: any; approve: boolean } | null>(null)
  const [editing, setEditing] = useState<any>(null)
  const [addingHoliday, setAddingHoliday] = useState(false)

  // Copilot actions (e.g. an approved leave) broadcast this; refresh the queue and policy.
  const { reload: reloadLeaves } = lv
  const { reload: reloadTypes } = types
  useEffect(() => {
    const h = () => {
      reloadLeaves()
      reloadTypes()
    }
    window.addEventListener('cgs:data-changed', h)
    return () => window.removeEventListener('cgs:data-changed', h)
  }, [reloadLeaves, reloadTypes])

  // Leave-type colours from the Halcyon palette (the seeded DB colours belong to the old theme).
  const typeColor = useMemo(() => {
    const m = new Map((types.data ?? []).map((t, i) => [t.code, PALETTE[i % PALETTE.length]]))
    return (code: string) => m.get(code) ?? PALETTE[PALETTE.length - 1]
  }, [types.data])
  const stat = (s: string) => n((lv.data?.stats ?? []).find((x: any) => x.status === s)?.n)
  const allCount = (lv.data?.stats ?? []).reduce((a: number, x: any) => a + n(x.n), 0)
  const byType = useMemo(
    () =>
      (lv.data?.by_type ?? [])
        .map((t: any) => ({ code: t.leave_type, name: types.data?.find((x) => x.code === t.leave_type)?.name ?? t.leave_type, days: n(t.days) }))
        .sort((a: any, b: any) => b.days - a.days),
    [lv.data, types.data],
  )
  const approvedDays = byType.reduce((a: number, t: any) => a + t.days, 0)
  const statusChart = CHART_ORDER.map((s) => ({ name: LABEL[s].replace('Awaiting', 'Pending'), n: stat(s), fill: toneColor(statusTone(s)) }))
  const decided = stat('APPROVED') + stat('REJECTED')
  const items: any[] = lv.data?.items ?? []

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="People"
        title="Leave & Holidays"
        description="HR approval queue (requests over 3 days or Parental Leave), leave policy and the holiday calendar."
        actions={<Button icon={<CalendarPlus />} onClick={() => setAddingHoliday(true)}>Add holiday</Button>}
      />
      <ErrorNote error={lv.error} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Awaiting HR" value={stat('PENDING_HR')} icon={<Inbox />} tone="warning" sub="Your queue" />
        <Kpi label="Awaiting Team Lead" value={stat('PENDING_TL')} icon={<Hourglass />} tone="info" sub="HR can decide these too" />
        <Kpi label="Approved (all time)" value={stat('APPROVED')} icon={<Check />} tone="success" sub={<span className="num">{approvedDays.toLocaleString('en-IN')} days in last 90d</span>} />
        <Kpi label="Rejected (all time)" value={stat('REJECTED')} icon={<X />} tone="danger" sub={decided ? <span className="num">{Math.round((100 * stat('REJECTED')) / decided)}% of decided</span> : undefined} />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="Leave requests" description="Newest start date first. Approve or reject pending requests; Team Lead items can be finalised by HR.">
          <div className="mb-3">
            <Tabs<Status>
              value={status}
              onChange={(s) => {
                setStatus(s)
                setPage(1)
              }}
              tabs={(Object.keys(LABEL) as Status[]).map((s) => ({
                id: s,
                label: <>{LABEL[s]}<span className="num text-[11px] text-soft">{(s === 'ALL' ? allCount : stat(s)).toLocaleString('en-IN')}</span></>,
              }))}
            />
          </div>
          {lv.loading && !lv.data ? <Skeleton className="h-80" /> : items.length === 0 ? (
            <Empty icon={<Inbox />} title={`No ${LABEL[status].toLowerCase()} requests`} hint={status === 'PENDING_HR' ? 'Nothing is waiting on HR right now.' : 'Try another status.'} />
          ) : (
            <Table
              rows={items}
              columns={[
                { key: 'emp', label: 'Employee', render: (l) => (
                  <div className="flex items-center gap-2.5">
                    <Avatar name={l.full_name} size={28} />
                    <div className="min-w-0">
                      <div className="truncate font-medium text-foreground">{l.full_name}</div>
                      <div className="truncate text-xs text-muted-foreground"><span className="num">{l.emp_code}</span> · {l.department}</div>
                    </div>
                  </div>
                ) },
                { key: 'type', label: 'Type', render: (l) => <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><Dot color={typeColor(l.leave_type)} />{l.type_name}</span> },
                { key: 'dates', label: 'Dates', render: (l) => <span className="num whitespace-nowrap text-xs">{fmtDate(l.start_date)}{l.end_date !== l.start_date && <> → {fmtDate(l.end_date)}</>}</span> },
                { key: 'days', label: 'Days', className: 'text-right', render: (l) => <span className="num font-medium">{n(l.days)}{l.half_day && <span className="text-xs text-muted-foreground"> (½)</span>}</span> },
                { key: 'reason', label: 'Reason', className: 'max-w-[220px]', render: (l) => <span className="line-clamp-2 text-xs text-muted-foreground" title={l.reason}>{l.reason}</span> },
                { key: 'status', label: 'Status', render: (l) => <StatusBadge s={l.status} /> },
                { key: 'act', label: <span className="sr-only">Actions</span>, render: (l) => (l.status === 'PENDING_HR' || l.status === 'PENDING_TL') ? (
                  <div className="flex justify-end gap-1.5">
                    <Button size="sm" variant="success" icon={<Check />} aria-label={`Approve leave for ${l.full_name}`} onClick={() => setDeciding({ row: l, approve: true })}>Approve</Button>
                    <Button size="sm" variant="ghost" icon={<X />} aria-label={`Reject leave for ${l.full_name}`} onClick={() => setDeciding({ row: l, approve: false })}>Reject</Button>
                  </div>
                ) : <span className="line-clamp-2 text-xs text-muted-foreground">{l.hr_comment ?? l.tl_comment ?? ''}</span> },
              ]}
            />
          )}
          {lv.data && (items.length > 0 || page > 1) && <Pager page={page} size={SIZE} total={n(lv.data.total)} onPage={setPage} />}
        </Card>

        <div className="space-y-4">
          <Card title="Approved days by type" description="Last 90 days, by leave start date">
            {byType.length === 0 ? <Empty icon={<CalendarDays />} title="No approved leave in 90 days" /> : (
              <>
                <div className="relative h-44">
                  <ResponsiveContainer>
                    <PieChart>
                      <Pie data={byType} dataKey="days" nameKey="name" innerRadius="62%" outerRadius="92%" paddingAngle={2} stroke="none">
                        {byType.map((t: any) => <Cell key={t.code} fill={typeColor(t.code)} />)}
                      </Pie>
                      <Tooltip {...tip} formatter={(v: any) => `${v} days`} />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
                    <div><div className="num text-xl font-semibold text-foreground">{approvedDays.toLocaleString('en-IN')}</div><div className="text-[11px] text-muted-foreground">days</div></div>
                  </div>
                </div>
                <ul className="mt-3 space-y-1.5 text-[12.5px]">
                  {byType.map((t: any) => (
                    <li key={t.code} className="flex items-center gap-2">
                      <Dot color={typeColor(t.code)} />
                      <span className="min-w-0 flex-1 truncate text-foreground">{t.name}</span>
                      <span className="num text-muted-foreground">{t.days.toLocaleString('en-IN')} d</span>
                      <span className="num w-10 text-right text-soft">{approvedDays ? Math.round((100 * t.days) / approvedDays) : 0}%</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>
          <Card title="Requests by status" description="All time">
            <div className="h-48">
              <ResponsiveContainer>
                <BarChart data={statusChart} margin={{ left: -18, right: 4, top: 4 }}>
                  <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="name" tick={tick} axisLine={false} tickLine={false} interval={0} />
                  <YAxis allowDecimals={false} tick={tick} axisLine={false} tickLine={false} />
                  <Tooltip {...tip} />
                  <Bar dataKey="n" name="Requests" radius={[4, 4, 0, 0]} maxBarSize={36}>
                    {statusChart.map((s) => <Cell key={s.name} fill={s.fill} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Holidays adding={addingHoliday} onAdding={setAddingHoliday} />
        <Card title="Leave policy" icon={<CalendarDays />} description="Annual quota and rules per leave type. Changes are audited.">
          <ErrorNote error={types.error} />
          {types.loading && !types.data ? <Skeleton className="h-56" /> : (
            <Table
              rows={types.data ?? []}
              empty="No leave types configured"
              columns={[
                { key: 'name', label: 'Type', render: (t) => (
                  <span className="inline-flex min-w-0 items-center gap-1.5"><Dot color={typeColor(t.code)} /><span className="truncate">{t.name}</span><span className="num text-[11px] text-soft">{t.code}</span></span>
                ) },
                { key: 'annual_quota', label: 'Quota', className: 'text-right', render: (t) => <span className="num">{n(t.annual_quota)} d</span> },
                { key: 'rules', label: 'Rules', render: (t) => (
                  <div className="flex flex-wrap gap-1">
                    {t.carry_forward && <Badge tone="success">Carry fwd</Badge>}
                    {t.requires_document && <Badge tone="warning">Document</Badge>}
                    {!t.carry_forward && !t.requires_document && <span className="text-xs text-soft">—</span>}
                  </div>
                ) },
                { key: 'edit', label: <span className="sr-only">Edit</span>, className: 'w-10', render: (t) => <IconButton label={`Edit ${t.name}`} onClick={() => setEditing(t)}><Pencil /></IconButton> },
              ]}
            />
          )}
        </Card>
      </div>

      <DecisionModal d={deciding} onClose={() => setDeciding(null)} onDone={() => { setDeciding(null); lv.reload() }} />
      <LeaveTypeModal t={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); types.reload() }} />
    </div>
  )
}

function DecisionModal({ d, onClose, onDone }: { d: { row: any; approve: boolean } | null; onClose: () => void; onDone: () => void }) {
  const [comment, setComment] = useState('')
  useEffect(() => setComment(''), [d])
  const act = useAction(async () => {
    const r = await api(`/api/v1/admin/leaves/${d!.row.id}/decision`, { body: { approve: d!.approve, comment: comment.trim() || null } })
    toast(`Leave ${String(r.status).replace(/_/g, ' ').toLowerCase()}`, d!.approve ? 'success' : 'warning')
    onDone()
  })
  const l = d?.row
  return (
    <Modal open={!!d} onClose={onClose} title={d?.approve ? 'Approve leave' : 'Reject leave'}>
      {l && (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); act.run() }}>
          <div className="panel-inset space-y-1 p-3.5 text-[13px]">
            <div className="flex items-center gap-2.5">
              <Avatar name={l.full_name} size={28} />
              <div className="min-w-0"><div className="truncate font-medium text-foreground">{l.full_name}</div><div className="num text-xs text-muted-foreground">{l.emp_code}</div></div>
              <span className="ml-auto"><StatusBadge s={l.status} /></span>
            </div>
            <div className="pt-1.5 text-foreground">{l.type_name} · <span className="num">{n(l.days)}</span> day(s) · <span className="num">{fmtDate(l.start_date)} → {fmtDate(l.end_date)}</span></div>
            <div className="text-muted-foreground">“{l.reason}”</div>
            {l.tl_action_at && <div className="pt-1 text-xs text-muted-foreground">Team Lead acted {fmtDateTime(l.tl_action_at)}{l.tl_comment ? `: ${l.tl_comment}` : ''}</div>}
            {l.status === 'PENDING_TL' && <div className="pt-1 text-xs text-warning">Still with the Team Lead. Your HR decision finalises it.</div>}
          </div>
          <Field label="Comment to employee (optional)"><textarea className="field min-h-20" maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
          <ErrorNote error={act.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant={d?.approve ? 'success' : 'danger'} loading={act.busy}>{d?.approve ? 'Approve' : 'Reject'}</Button>
          </div>
        </form>
      )}
    </Modal>
  )
}

/** PATCH /admin/leaves/types/{code}: sends only the fields that changed. */
function LeaveTypeModal({ t, onClose, onDone }: { t: any; onClose: () => void; onDone: () => void }) {
  const [quota, setQuota] = useState('')
  const [cf, setCf] = useState(false)
  const [rd, setRd] = useState(false)
  useEffect(() => {
    if (!t) return
    setQuota(String(n(t.annual_quota)))
    setCf(!!t.carry_forward)
    setRd(!!t.requires_document)
  }, [t])
  const q = Number(quota)
  const valid = quota.trim() !== '' && q >= 0 && q <= 365
  const body: Record<string, unknown> = {}
  if (t && valid && q !== n(t.annual_quota)) body.annual_quota = q
  if (t && cf !== !!t.carry_forward) body.carry_forward = cf
  if (t && rd !== !!t.requires_document) body.requires_document = rd
  const changed = Object.keys(body).length > 0
  const save = useAction(async () => {
    await api(`/api/v1/admin/leaves/types/${encodeURIComponent(t.code)}`, { method: 'PATCH', body })
    toast(`${t.name} updated`)
    onDone()
  })
  return (
    <Modal open={!!t} onClose={onClose} title={t ? `Edit ${t.name}` : 'Edit leave type'}>
      {t && (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (valid && changed) save.run() }}>
          <Field label="Annual quota (days)" hint="0 to 365, in steps of 0.5 days.">
            <input className="field num" type="number" inputMode="decimal" min={0} max={365} step={0.5} required value={quota} onChange={(e) => setQuota(e.target.value)} />
          </Field>
          <div className="panel-inset divide-y divide-border">
            <Toggle label="Carry forward" hint="Unused balance rolls over to next year." checked={cf} onChange={setCf} />
            <Toggle label="Requires document" hint="Employees must attach proof when applying." checked={rd} onChange={setRd} />
          </div>
          <ErrorNote error={save.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!valid || !changed} loading={save.busy}>Save changes</Button>
          </div>
        </form>
      )}
    </Modal>
  )
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 px-3.5 py-3">
      <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span><span className="block text-[13px] font-medium text-foreground">{label}</span><span className="block text-xs text-muted-foreground">{hint}</span></span>
    </label>
  )
}

const EMPTY_HOLIDAY = { holiday_date: '', name: '', type: 'NATIONAL' }
const weekday = (d: string) => new Date(d + 'T00:00:00+05:30').toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'Asia/Kolkata' })

function Holidays({ adding, onAdding }: { adding: boolean; onAdding: (v: boolean) => void }) {
  const h = useApi<any[]>('/api/v1/admin/leaves/holidays')
  const [view, setView] = useState<'upcoming' | 'past'>('upcoming')
  const [f, setF] = useState(EMPTY_HOLIDAY)
  const add = useAction(async () => {
    const r = await api('/api/v1/admin/leaves/holidays', { body: f })
    if (r?.duplicate) {
      toast('That holiday already exists', 'warning')
      return
    }
    toast(`${f.name} added to the calendar`)
    setF(EMPTY_HOLIDAY)
    onAdding(false)
    h.reload()
  })
  const today = todayIST()
  const upcoming = (h.data ?? []).filter((x) => x.holiday_date >= today)
  const past = (h.data ?? []).filter((x) => x.holiday_date < today).reverse()
  const next = upcoming[0]
  const inDays = next ? Math.round((Date.parse(next.holiday_date) - Date.parse(today)) / 86_400_000) : 0
  const rows = view === 'upcoming' ? upcoming : past
  return (
    <Card
      className="xl:col-span-2"
      title="Holiday calendar"
      icon={<PartyPopper />}
      description={next ? <>Next: {next.name} · <span className="num">{fmtDate(next.holiday_date)}</span> · {inDays === 0 ? 'today' : `in ${inDays} day${inDays === 1 ? '' : 's'}`}</> : 'No upcoming holidays configured'}
      action={<Button size="sm" variant="ghost" icon={<CalendarPlus />} onClick={() => onAdding(true)}>Add</Button>}
    >
      <ErrorNote error={h.error} />
      <div className="mb-3">
        <Tabs
          value={view}
          onChange={setView}
          tabs={[
            { id: 'upcoming', label: <>Upcoming<span className="num text-[11px] text-soft">{upcoming.length}</span></> },
            { id: 'past', label: <>Past<span className="num text-[11px] text-soft">{past.length}</span></> },
          ]}
        />
      </div>
      {h.loading && !h.data ? <Skeleton className="h-56" /> : rows.length === 0 ? (
        <Empty icon={<PartyPopper />} title={view === 'upcoming' ? 'No upcoming holidays' : 'No past holidays'} hint={view === 'upcoming' ? 'Add National or Restricted holidays for the year.' : undefined} />
      ) : (
        <div className="max-h-80 overflow-y-auto scrollbar-thin">
          <Table
            rows={rows}
            columns={[
              { key: 'date', label: 'Date', render: (x) => <span className="num whitespace-nowrap">{fmtDate(x.holiday_date)}</span> },
              { key: 'day', label: 'Day', render: (x) => <span className="text-muted-foreground">{weekday(x.holiday_date)}</span> },
              { key: 'name', label: 'Holiday', render: (x) => <span className="font-medium text-foreground">{x.name}</span> },
              { key: 'type', label: 'Type', render: (x) => <Badge tone={x.type === 'NATIONAL' ? 'info' : 'warning'}>{x.type === 'NATIONAL' ? 'National' : 'Restricted'}</Badge> },
            ]}
          />
        </div>
      )}

      <Modal open={adding} onClose={() => onAdding(false)} title="Add holiday">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); add.run() }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Date"><input className="field num" type="date" required value={f.holiday_date} onChange={(e) => setF({ ...f, holiday_date: e.target.value })} /></Field>
            <Field label="Type">
              <select className="field" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>
                <option value="NATIONAL">National</option>
                <option value="RESTRICTED">Restricted</option>
              </select>
            </Field>
          </div>
          <Field label="Holiday name"><input className="field" required minLength={2} maxLength={80} placeholder="e.g. Diwali" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <ErrorNote error={add.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onAdding(false)}>Cancel</Button>
            <Button type="submit" loading={add.busy} icon={<CalendarPlus />}>Add holiday</Button>
          </div>
        </form>
      </Modal>
    </Card>
  )
}
