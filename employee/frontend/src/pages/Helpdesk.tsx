import { AlarmClock, CheckCircle2, Hourglass, LifeBuoy, Loader2, MessageSquare, Plus, RotateCcw, Send, ShieldCheck, Sparkles, Ticket, Wand2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Markdown } from '../components/Markdown'
import { AiBadge, Avatar, Badge, Button, Card, Empty, ErrorNote, Field, IconButton, Kpi, Modal, PageHeader, PageSkeleton, StatusBadge, Table, Tabs, cx, toast } from '../components/ui'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { fmtDateTime, timeLeft, title } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { PALETTE, axisStyle, gridStroke, tooltipStyle } from '../lib/theme'
import { useDataChanged } from '../lib/useDataChanged'

const CATS = ['IT_HARDWARE', 'IT_SOFTWARE', 'IT_ACCESS', 'HR_PAYROLL', 'HR_LEAVE', 'HR_POLICY', 'FACILITIES']
const CAT_SHORT: Record<string, string> = { IT_HARDWARE: 'Hardware', IT_SOFTWARE: 'Software', IT_ACCESS: 'Access', HR_PAYROLL: 'Payroll', HR_LEAVE: 'Leave', HR_POLICY: 'Policy', FACILITIES: 'Facilities' }
const catShort = (c?: string) => (c && CAT_SHORT[c]) || title(c)
/** IT_HARDWARE -> "IT · Hardware", FACILITIES -> "Facilities". */
const catLabel = (c?: string) => (c?.includes('_') ? `${c.split('_')[0]} · ${catShort(c)}` : catShort(c))
const DONE = ['RESOLVED', 'CLOSED']
const SOON_MS = 2 * 3_600_000
const isOpen = (t: any) => !DONE.includes(t.status)
const msLeft = (t: any) => new Date(t.sla_due_at).getTime() - Date.now()

type View = 'all' | 'open' | 'breached' | 'resolved'
const VIEWS: { id: View; label: string; match: (t: any) => boolean }[] = [
  { id: 'all', label: 'All', match: () => true },
  { id: 'open', label: 'Open', match: isOpen },
  { id: 'breached', label: 'SLA breached', match: (t) => isOpen(t) && msLeft(t) < 0 },
  { id: 'resolved', label: 'Resolved', match: (t) => !isOpen(t) },
]
const EMPTY_HINT: Record<View, string> = {
  all: 'Raise your first ticket above; AI triage routes it to the right desk.',
  open: 'Nothing open right now. Everything is working.',
  breached: 'No open ticket is past its SLA.',
  resolved: 'Resolved and closed tickets will appear here.',
}

/** Live SLA chip: re-renders with the page's 30 s tick. Text carries the meaning, colour only reinforces it. */
function Sla({ t }: { t: any }) {
  if (!isOpen(t)) {
    const met = t.resolved_at && new Date(t.resolved_at) <= new Date(t.sla_due_at)
    return <Badge tone={met ? 'success' : 'neutral'}>{t.resolved_at ? (met ? 'SLA met' : 'Resolved late') : 'Closed'}</Badge>
  }
  const l = timeLeft(t.sla_due_at)
  const soon = !l.overdue && msLeft(t) < SOON_MS
  return (
    <Badge tone={l.overdue ? 'danger' : soon ? 'warning' : 'info'}>
      <AlarmClock aria-hidden />
      <span className="num">{l.text}</span>
    </Badge>
  )
}

export default function Helpdesk() {
  const tickets = useApi<any[]>('/api/v1/helpdesk/tickets')
  const [, setTick] = useState(0)
  const [openId, setOpenId] = useState<number | null>(null)
  const [view, setView] = useState<View>('all')
  useDataChanged(tickets.reload)
  useEffect(() => {
    const i = setInterval(() => setTick((x) => x + 1), 30_000)
    return () => clearInterval(i)
  }, [])

  const list = tickets.data ?? []
  const byCat = useMemo(
    () =>
      CATS.map((c) => {
        const rows = list.filter((t) => t.category === c)
        const open = rows.filter(isOpen).length
        return { name: catShort(c), Open: open, Resolved: rows.length - open }
      }).filter((d) => d.Open + d.Resolved > 0),
    [list],
  )
  // Tickets raised per month (oldest -> newest, last 6 months with tickets) for the KPI sparkline.
  const monthly = useMemo(() => {
    const m = new Map<string, number>()
    for (const t of list) {
      const k = String(t.created_at ?? '').slice(0, 7)
      if (k) m.set(k, (m.get(k) ?? 0) + 1)
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-6).map(([, v]) => v)
  }, [list])

  if (tickets.loading && !tickets.data) return <PageSkeleton />
  const open = list.filter(isOpen)
  const breached = open.filter((t) => msLeft(t) < 0).length
  const dueSoon = open.filter((t) => msLeft(t) >= 0 && msLeft(t) < SOON_MS).length
  const resolved = list.filter((t) => !isOpen(t) && t.resolved_at)
  const met = resolved.filter((t) => new Date(t.resolved_at) <= new Date(t.sla_due_at)).length
  const watch = [...open].sort((a, b) => msLeft(a) - msLeft(b)).slice(0, 5)
  const current = VIEWS.find((v) => v.id === view)!
  const rows = list.filter(current.match)
  const newTicket = () => document.getElementById('ticket-subject')?.focus()

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Self-service · Support"
        title="Helpdesk"
        description="Raise IT, HR and facilities tickets. AI triage routes them and every SLA counts down live in IST."
        actions={<Button icon={<Plus />} onClick={newTicket}>New ticket</Button>}
      />
      <ErrorNote error={tickets.error} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Tickets raised · last 100" value={list.length} icon={<Ticket />} tone="info" sub={`${open.length} still open`} spark={monthly} />
        <Kpi label="SLA breached" value={breached} icon={<AlarmClock />} tone={breached ? 'danger' : 'success'} sub="Open and past due" />
        <Kpi label="Due within 2 hours" value={dueSoon} icon={<Hourglass />} tone="warning" sub="Open, SLA still running" />
        <Kpi
          label="Resolved within SLA"
          value={resolved.length ? (100 * met) / resolved.length : 0}
          format={(n) => `${Math.round(n)}%`}
          icon={<ShieldCheck />}
          tone="success"
          sub={resolved.length ? `${met} of ${resolved.length} on time` : 'No resolved tickets yet'}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-5">
        <NewTicket onCreated={tickets.reload} />
        <div className="flex min-w-0 flex-col gap-4 xl:col-span-2">
          <Card title="SLA watch" description="Open tickets closest to breach · P1 4h · P2 8h · P3 24h · P4 72h" icon={<AlarmClock />}>
            {watch.length === 0 ? (
              <Empty icon={<CheckCircle2 />} title="Nothing open" hint="All your tickets are resolved or closed." />
            ) : (
              <ul className="-mx-1.5 space-y-0.5">
                {watch.map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => setOpenId(t.id)}
                      className="flex w-full items-center gap-3 rounded-[9px] px-1.5 py-2 text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium text-foreground">{t.subject}</span>
                        <span className="num block text-[11.5px] text-muted-foreground">{t.ticket_no} · {t.priority} · {catLabel(t.category)}</span>
                      </span>
                      <Sla t={t} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Tickets by category" description="Open vs resolved, last 100 tickets">
            {byCat.length === 0 ? (
              <Empty icon={<LifeBuoy />} title="No tickets yet" />
            ) : (
              <div style={{ height: Math.max(150, byCat.length * 34 + 48) }}>
                <ResponsiveContainer>
                  {/* Horizontal bars so category names stay readable; grid runs along the value axis only. */}
                  <BarChart data={byCat} layout="vertical" margin={{ top: 0, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke={gridStroke} horizontal={false} strokeDasharray="3 3" />
                    <XAxis type="number" allowDecimals={false} tick={axisStyle} axisLine={false} tickLine={false} />
                    <YAxis type="category" dataKey="name" width={76} tick={axisStyle} axisLine={false} tickLine={false} />
                    <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--surface-hover)' }} />
                    <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="Open" stackId="t" fill={PALETTE[1]} barSize={14} />
                    <Bar dataKey="Resolved" stackId="t" fill={PALETTE[2]} radius={[0, 4, 4, 0]} barSize={14} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </Card>
        </div>
      </div>

      <Card title="My tickets" description="Open a ticket to read the thread, reply, close or reopen it." icon={<LifeBuoy />}>
        <div className="mb-3">
          <Tabs
            value={view}
            onChange={setView}
            tabs={VIEWS.map((v) => ({ id: v.id, label: <>{v.label}<span className="num text-[11px] text-soft">{list.filter(v.match).length}</span></> }))}
          />
        </div>
        {rows.length === 0 ? (
          <Empty icon={<Ticket />} title={view === 'all' ? 'No tickets yet' : `No ${current.label.toLowerCase()} tickets`} hint={EMPTY_HINT[view]} />
        ) : (
          <Table
            rows={rows}
            onRowClick={(r) => setOpenId(r.id)}
            columns={[
              { key: 'ticket_no', label: 'Ticket', render: (r) => <span className="num whitespace-nowrap text-xs text-muted-foreground">{r.ticket_no}</span> },
              {
                key: 'subject',
                label: 'Subject',
                render: (r) => (
                  <button type="button" onClick={() => setOpenId(r.id)} className="line-clamp-1 max-w-sm rounded-[4px] text-left font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    {r.subject}
                  </button>
                ),
              },
              { key: 'category', label: 'Category', render: (r) => <span className="whitespace-nowrap text-xs text-muted-foreground">{catLabel(r.category)}</span> },
              { key: 'priority', label: 'Priority', render: (r) => <StatusBadge s={r.priority} /> },
              { key: 'status', label: 'Status', render: (r) => <StatusBadge s={r.status} /> },
              { key: 'sla', label: 'SLA', render: (r) => <Sla t={r} /> },
              {
                key: 'assignee_name',
                label: 'Assignee',
                render: (r) =>
                  r.assignee_name ? (
                    <span className="flex items-center gap-2 whitespace-nowrap text-xs"><Avatar name={r.assignee_name} size={22} />{r.assignee_name}</span>
                  ) : (
                    <span className="text-xs text-soft">Unassigned</span>
                  ),
              },
              {
                key: 'comments',
                label: 'Replies',
                className: 'text-right',
                render: (r) => (
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    <MessageSquare aria-hidden className="size-3.5" />
                    <span className="num">{r.comments}</span>
                  </span>
                ),
              },
            ]}
          />
        )}
      </Card>
      <TicketModal id={openId} onClose={() => setOpenId(null)} onChanged={tickets.reload} />
    </div>
  )
}

function NewTicket({ onCreated }: { onCreated: () => void }) {
  const [f, setF] = useState({ subject: '', description: '', category: '', priority: '' })
  const [sug, setSug] = useState<any>(null)
  const [sugBusy, setSugBusy] = useState(false)
  const [created, setCreated] = useState<any>(null)
  const seq = useRef(0)

  useEffect(() => {
    const subject = f.subject.trim()
    if (subject.length < 3) {
      setSug(null)
      return
    }
    const n = ++seq.current
    const t = setTimeout(async () => {
      setSugBusy(true)
      try {
        const res = await api('/api/v1/helpdesk/suggest', { body: { subject: subject.slice(0, 200), description: f.description.trim().slice(0, 4000) } })
        if (n === seq.current) setSug(res)
      } catch {
        if (n === seq.current) setSug(null)
      } finally {
        if (n === seq.current) setSugBusy(false)
      }
    }, 800)
    return () => clearTimeout(t)
  }, [f.subject, f.description])

  const submit = useAction(async () => {
    const res = await api('/api/v1/helpdesk/tickets', {
      body: { subject: f.subject.trim(), description: f.description.trim() || f.subject.trim(), ...(f.category ? { category: f.category } : {}), ...(f.priority ? { priority: f.priority } : {}) },
    })
    setCreated(res)
    setF({ subject: '', description: '', category: '', priority: '' })
    setSug(null)
    toast(`${res.ticket_no} raised · ${res.priority} · ${res.team}`)
    onCreated()
  })
  const desc = f.description.trim().length
  const valid = f.subject.trim().length >= 4 && (desc >= 4 || desc === 0)

  return (
    <Card
      className="xl:col-span-3"
      title="Raise a ticket"
      description="Leave category and priority on Auto and AI triage routes it to the IT or HR desk."
      icon={<LifeBuoy />}
    >
      {created && (
        <div className="mb-4 space-y-2 rounded-[12px] border border-success/25 bg-success/8 p-3 text-[13px]" role="status">
          <div className="flex flex-wrap items-center gap-2">
            <CheckCircle2 aria-hidden className="size-4 text-success" />
            <span><b className="num">{created.ticket_no}</b> created</span>
            <StatusBadge s={created.priority} />
            <Badge tone="neutral">{catLabel(created.category)}</Badge>
            <Badge tone="neutral">{created.team} desk</Badge>
            <Sla t={created} />
            {created.triage?.ai_mode && <AiBadge mode={created.triage.ai_mode} />}
            <IconButton label="Dismiss confirmation" className="ml-auto" onClick={() => setCreated(null)}><X /></IconButton>
          </div>
          {created.triage?.summary && <p className="text-xs text-muted-foreground">Triage: {created.triage.summary} · sentiment {String(created.triage.sentiment ?? 'NEUTRAL').toLowerCase()}</p>}
          {created.suggested_resolution && <Markdown text={String(created.suggested_resolution)} />}
        </div>
      )}
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) submit.run()
        }}
      >
        <div className="sm:col-span-2">
          <Field label="Subject">
            <input id="ticket-subject" className="field" required minLength={4} maxLength={200} value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} placeholder="e.g. VPN disconnects every 10 minutes" />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Description" hint="Optional. If you add one, use at least 4 characters.">
            <textarea className="field min-h-24" maxLength={4000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Steps, error messages, since when…" />
          </Field>
        </div>
        <Field label="Category">
          <select className="field" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
            <option value="">Auto (AI triage)</option>
            {CATS.map((c) => <option key={c} value={c}>{catLabel(c)}</option>)}
          </select>
        </Field>
        <Field label="Priority">
          <select className="field" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>
            <option value="">Auto (AI triage)</option>
            {['P1', 'P2', 'P3', 'P4'].map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </Field>

        {(sugBusy || sug) && (
          <div className="panel-inset space-y-2 p-3 text-[13px] sm:col-span-2" aria-live="polite">
            <div className="flex flex-wrap items-center gap-2">
              <Sparkles aria-hidden className="size-4 text-info" />
              <span className="font-medium text-foreground">AI suggestion</span>
              {sugBusy && <Loader2 role="img" aria-label="Analysing" className="size-3.5 animate-spin text-muted-foreground" />}
              {sug && (
                <>
                  <Badge tone="neutral">{catLabel(sug.category)}</Badge>
                  <StatusBadge s={sug.priority} />
                  <Badge tone="neutral">{sug.team} desk</Badge>
                  <AiBadge mode={sug.ai_mode} />
                  <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={() => setF((x) => ({ ...x, category: sug.category ?? '', priority: sug.priority ?? '' }))} icon={<Wand2 />}>Use triage</Button>
                </>
              )}
            </div>
            {sug?.suggested_resolution && <Markdown text={String(sug.suggested_resolution)} />}
            {(sug?.policy_citations ?? []).length > 0 && (
              <div className="flex flex-wrap gap-1.5">{sug.policy_citations.map((c: any, i: number) => <Badge key={i} tone="info">{c.policy} § {c.section}</Badge>)}</div>
            )}
            {sug && <p className="text-xs text-muted-foreground">Solved it already? No need to submit.</p>}
          </div>
        )}
        <div className="sm:col-span-2"><ErrorNote error={submit.error} /></div>
        <div className="flex items-center gap-3 sm:col-span-2">
          <Button type="submit" loading={submit.busy} disabled={!valid} icon={<Send />}>Submit ticket</Button>
          <span className="text-xs text-muted-foreground">Subject needs at least 4 characters.</span>
        </div>
      </form>
    </Card>
  )
}

function TicketModal({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged: () => void }) {
  const { user } = useAuth()
  const t = useApi<any>(id ? `/api/v1/helpdesk/tickets/${id}` : null)
  const [body, setBody] = useState('')
  useEffect(() => setBody(''), [id])
  const reply = useAction(async () => {
    await api(`/api/v1/helpdesk/tickets/${id}/comments`, { body: { body: body.trim() } })
    setBody('')
    await t.reload()
    onChanged()
  })
  const setStatus = useAction(async (status: 'CLOSED' | 'OPEN') => {
    await api(`/api/v1/helpdesk/tickets/${id}/status`, { body: { status } })
    await t.reload()
    onChanged()
    toast(status === 'CLOSED' ? 'Ticket closed' : 'Ticket reopened · assignee notified')
  })
  const d = id && t.data?.id === id ? t.data : null
  const tri = d?.ai_triage
  const done = d ? !isOpen(d) : false

  return (
    <Modal open={id !== null} onClose={onClose} title={d ? `${d.ticket_no} · ${d.subject}` : 'Ticket'} wide>
      <ErrorNote error={t.error} />
      {!d ? <div className="skeleton h-64" /> : (
        <div className="space-y-4 text-[13px]">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge s={d.status} />
            <StatusBadge s={d.priority} />
            <Badge tone="neutral">{catLabel(d.category)}</Badge>
            <Sla t={d} />
            <span className="ml-auto">
              {done ? (
                <Button size="sm" variant="ghost" loading={setStatus.busy} icon={<RotateCcw />} onClick={() => setStatus.run('OPEN')}>Reopen ticket</Button>
              ) : (
                <Button size="sm" variant="ghost" loading={setStatus.busy} icon={<CheckCircle2 />} onClick={() => setStatus.run('CLOSED')}>Close ticket</Button>
              )}
            </span>
          </div>
          <ErrorNote error={setStatus.error} />

          <dl className="grid gap-3 rounded-[12px] border border-border p-3 sm:grid-cols-4">
            {[
              ['Opened', <span className="num">{fmtDateTime(d.created_at)}</span>],
              ['SLA due', <span className="num">{fmtDateTime(d.sla_due_at)}</span>],
              ['Desk', `${d.team} team`],
              ['Assignee', d.assignee_name ?? 'Unassigned'],
            ].map(([k, v]) => (
              <div key={k as string} className="min-w-0">
                <dt className="eyebrow">{k}</dt>
                <dd className="mt-1 truncate text-foreground">{v}</dd>
              </div>
            ))}
          </dl>

          <p className="panel-inset whitespace-pre-wrap p-3 text-foreground">{d.description}</p>
          {tri && (tri.summary || tri.suggested_resolution) && (
            <details className="rounded-[12px] border border-border p-3">
              <summary className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
                <Sparkles aria-hidden className="size-4 text-info" />AI triage {tri.ai_mode && <AiBadge mode={tri.ai_mode} />}
              </summary>
              {tri.summary && <p className="mt-2 text-muted-foreground">{tri.summary}</p>}
              {tri.suggested_resolution && <Markdown className="mt-2" text={String(tri.suggested_resolution)} />}
            </details>
          )}

          <section aria-label="Conversation">
            <div className="eyebrow mb-2">Conversation · <span className="num">{d.thread.length}</span></div>
            {d.thread.length === 0 ? (
              <Empty icon={<MessageSquare />} title="No replies yet" hint="Add details below; the assignee is notified." />
            ) : (
              <ol className="max-h-72 space-y-2 overflow-y-auto pr-1 scrollbar-thin">
                {d.thread.map((c: any) => {
                  const mine = c.author_id === user?.employee_id
                  return (
                    <li key={c.id} className={cx('flex gap-2', mine && 'flex-row-reverse')}>
                      <Avatar name={c.author} size={28} />
                      <div className={cx('max-w-[80%] rounded-[12px] px-3 py-2', mine ? 'border border-primary/20 bg-primary-soft' : 'panel-inset')}>
                        <div className="text-[11px] text-muted-foreground">{mine ? 'You' : c.author} · <span className="num">{fmtDateTime(c.created_at)}</span></div>
                        <div className="whitespace-pre-wrap text-foreground">{c.body}</div>
                      </div>
                    </li>
                  )
                })}
              </ol>
            )}
          </section>

          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (body.trim()) reply.run()
            }}
          >
            <label className="flex-1">
              <span className="sr-only">Reply</span>
              <textarea className="field min-h-16" maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} placeholder={done ? 'Ticket is closed — reply to add a note' : 'Write a reply…'} />
            </label>
            <Button type="submit" loading={reply.busy} disabled={!body.trim()} icon={<Send />}>Reply</Button>
          </form>
          <ErrorNote error={reply.error} />
        </div>
      )}
    </Modal>
  )
}
