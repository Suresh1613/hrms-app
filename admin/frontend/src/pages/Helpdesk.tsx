import { AlertTriangle, CircleCheck, Clock, Frown, Inbox, LifeBuoy, Lock, MessageSquare, Radio, RefreshCw, Send, Sparkles, Ticket, Timer, UserX } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { n, Row, SearchBox, Select, useNow } from '../components/kit'
import { Markdown } from '../components/Markdown'
import { AiBadge, Avatar, Badge, Button, Card, cx, Empty, ErrorNote, Field, Kpi, Modal, PageHeader, Skeleton, StatusBadge, Table, Tabs, toast, toneColor, type Tone } from '../components/ui'
import { api } from '../lib/api'
import { fmtDateTime, timeLeft, title } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { axisStyle, gridStroke, PALETTE, tooltipStyle } from '../lib/theme'
import { useWs } from '../lib/ws'

/* ---------- constants (mirror admin_ops.py: GET /helpdesk?status=&team=, TicketPatch, CommentIn) ---------- */
type StatusView = 'ACTIVE' | 'OPEN' | 'IN_PROGRESS' | 'WAITING' | 'RESOLVED' | 'CLOSED' | 'ALL'
const VIEWS: { id: StatusView; label: string }[] = [
  { id: 'ACTIVE', label: 'Active' },
  { id: 'OPEN', label: 'Open' },
  { id: 'IN_PROGRESS', label: 'In progress' },
  { id: 'WAITING', label: 'Waiting' },
  { id: 'RESOLVED', label: 'Resolved' },
  { id: 'CLOSED', label: 'Closed' },
  { id: 'ALL', label: 'All' },
]
type TeamView = 'ALL' | 'IT' | 'HR'
const TEAMS: { id: TeamView; label: string }[] = [
  { id: 'ALL', label: 'IT + HR' },
  { id: 'IT', label: 'IT' },
  { id: 'HR', label: 'HR' },
]
const TICKET_STATUSES = ['OPEN', 'IN_PROGRESS', 'WAITING', 'RESOLVED', 'CLOSED']
const PRIORITIES = ['P1', 'P2', 'P3', 'P4'] as const
const PRI_TONE: Record<string, Tone> = { P1: 'danger', P2: 'warning', P3: 'info', P4: 'neutral' }
const PRI_SLA: Record<string, string> = { P1: '4h', P2: '8h', P3: '24h', P4: '72h' }
const CATEGORIES = ['IT_HARDWARE', 'IT_SOFTWARE', 'IT_ACCESS', 'HR_PAYROLL', 'HR_LEAVE', 'HR_POLICY', 'FACILITIES']
const CAT_LABEL: Record<string, string> = {
  IT_HARDWARE: 'IT hardware', IT_SOFTWARE: 'IT software', IT_ACCESS: 'IT access',
  HR_PAYROLL: 'HR payroll', HR_LEAVE: 'HR leave', HR_POLICY: 'HR policy', FACILITIES: 'Facilities',
}
const catLabel = (c?: string | null) => (c ? CAT_LABEL[c] ?? title(c) : '—')
// Stable per-category hue (skip the accent so orange stays reserved for actions).
const catColor = (c: string) => PALETTE[(Math.max(0, CATEGORIES.indexOf(c)) + 1) % PALETTE.length]
const teamLabel = (t?: string | null) => (t === 'IT' ? 'IT Services' : t === 'HR' ? 'HR' : '—')
const SOON_MS = 2 * 3_600_000
const isActive = (s: string) => ['OPEN', 'IN_PROGRESS', 'WAITING'].includes(s)

type Bucket = 'breached' | 'soon' | 'ok'
const BUCKETS: { id: Bucket; label: string; tone: Tone; icon: typeof AlertTriangle }[] = [
  { id: 'breached', label: 'Breached', tone: 'danger', icon: AlertTriangle },
  { id: 'soon', label: 'Due within 2h', tone: 'warning', icon: Clock },
  { id: 'ok', label: 'On track', tone: 'success', icon: CircleCheck },
]
const bucketOf = (dueIso: string, now: number): Bucket => {
  const left = new Date(dueIso).getTime() - now
  return left < 0 ? 'breached' : left < SOON_MS ? 'soon' : 'ok'
}

// Recharts 3: tick text uses fill (a stroke would outline the glyphs).
const tick = { fill: axisStyle.stroke, fontSize: axisStyle.fontSize }
const tip = { contentStyle: tooltipStyle, cursor: { fill: 'var(--surface-hover)' }, itemStyle: { color: 'var(--foreground)' }, labelStyle: { color: 'var(--muted-foreground)' } }

/* ---------- small local pieces ---------- */
function Sla({ t }: { t: any }) {
  const now = useNow(1000) // only the countdown re-renders each second
  if (!isActive(t.status))
    return <span className="num whitespace-nowrap text-xs text-muted-foreground">{t.resolved_at ? `Resolved ${fmtDateTime(t.resolved_at)}` : '—'}</span>
  const tl = timeLeft(t.sla_due_at)
  const b = BUCKETS.find((x) => x.id === bucketOf(t.sla_due_at, now)) ?? BUCKETS[2]
  const Icon = b.icon
  return (
    <span className={cx('num inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium', b.tone === 'danger' ? 'text-danger' : b.tone === 'warning' ? 'text-warning' : 'text-success')}>
      <Icon className="size-3 shrink-0" aria-hidden />
      {tl.text}
    </span>
  )
}

function PriorityBadge({ p }: { p?: string | null }) {
  if (!p) return <span className="text-soft">—</span>
  const t = PRI_TONE[p] ?? 'neutral'
  return (
    <Badge tone={t}>
      <span aria-hidden className="size-1.5 rounded-full" style={{ background: toneColor(t) }} />
      <span className="num">{p}</span>
    </Badge>
  )
}

function Mood({ s }: { s?: string | null }) {
  if (!s) return <span className="text-soft">—</span>
  return <Badge tone={s === 'NEGATIVE' ? 'danger' : s === 'POSITIVE' ? 'success' : 'neutral'}>{s === 'NEGATIVE' && <Frown aria-hidden />}{title(s)}</Badge>
}

function LiveBadge({ on }: { on: boolean }) {
  return (
    <Badge tone={on ? 'success' : 'neutral'} className="h-7 px-2">
      <Radio aria-hidden />
      {on ? 'Live updates' : 'Offline'}
    </Badge>
  )
}

/* ---------- page ---------- */
export default function Helpdesk() {
  const [status, setStatus] = useState<StatusView>('ACTIVE')
  const [team, setTeam] = useState<TeamView>('ALL')
  const [q, setQ] = useState('')
  const [openId, setOpenId] = useState<number | null>(null)
  const hd = useApi<any>(`/api/v1/admin/helpdesk?status=${status}${team !== 'ALL' ? `&team=${team}` : ''}`)
  const ws = useWs()
  const navigate = useNavigate()
  const now = useNow(30_000) // keeps the SLA-risk breakdown fresh without re-rendering the page every second
  const { reload } = hd

  // New tickets arrive over the admin WebSocket ("ticket" event from services.create_ticket).
  useEffect(
    () =>
      ws.subscribe((m) => {
        if (m.type === 'ticket' && m.data) {
          toast(`New ${m.data.priority} ticket ${m.data.ticket_no}: ${m.data.subject}`, m.data.priority === 'P1' ? 'danger' : 'info')
          reload()
        }
      }),
    [ws, reload],
  )
  // Copilot actions that change data broadcast this; refresh the queue.
  useEffect(() => {
    const h = () => reload()
    window.addEventListener('cgs:data-changed', h)
    return () => window.removeEventListener('cgs:data-changed', h)
  }, [reload])

  const all: any[] = useMemo(() => hd.data?.items ?? [], [hd.data])
  const needle = q.trim().toLowerCase()
  const items = needle ? all.filter((t) => `${t.ticket_no} ${t.subject} ${t.requester} ${t.emp_code} ${t.assignee_name ?? ''}`.toLowerCase().includes(needle)) : all
  const st = hd.data?.stats ?? {}
  const active = n(st.active)
  const breached = n(st.breached)
  const slaMet = n(st.sla_met_pct)

  const byPri = useMemo(() => PRIORITIES.map((p) => ({ name: p, n: all.filter((t) => t.priority === p).length, fill: toneColor(PRI_TONE[p]) })), [all])
  const byCat = useMemo(() => {
    const m: Record<string, number> = {}
    all.forEach((t) => { m[t.category] = (m[t.category] ?? 0) + 1 })
    return Object.entries(m).map(([k, v]) => ({ key: k, name: catLabel(k), n: v })).sort((a, b) => b.n - a.n)
  }, [all])
  const risk = useMemo(() => {
    const act = all.filter((t) => isActive(t.status))
    const c: Record<Bucket, number> = { breached: 0, soon: 0, ok: 0 }
    act.forEach((t) => { c[bucketOf(t.sla_due_at, now)]++ })
    return { ...c, total: act.length, unassigned: act.filter((t) => !t.assignee_id).length, negative: act.filter((t) => t.sentiment === 'NEGATIVE').length }
  }, [all, now])

  const viewLabel = VIEWS.find((v) => v.id === status)?.label ?? status
  const capped = all.length >= 200

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Operations"
        title="Helpdesk"
        description="IT & HR service desk with live SLA timers (P1 4h · P2 8h · P3 24h · P4 72h) and AI triage."
        actions={
          <>
            <LiveBadge on={ws.connected} />
            <Button variant="ghost" icon={<RefreshCw />} loading={hd.loading && !!hd.data} onClick={() => reload()}>Refresh</Button>
            <Button icon={<Sparkles />} onClick={() => navigate('/ai?tab=triage')}>AI triage</Button>
          </>
        }
      />
      <ErrorNote error={hd.error} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Active tickets" value={active} icon={<Ticket />} tone="info" sub="Open, in progress or waiting" />
        <Kpi label="SLA breached" value={breached} icon={<AlertTriangle />} tone="danger" sub={active ? <span className="num">{((100 * breached) / active).toFixed(1)}% of active</span> : 'Active and past due'} />
        <Kpi label="Avg resolution" value={n(st.avg_resolution_hours)} format={(v) => `${v.toFixed(1)} h`} icon={<Clock />} tone="violet" sub={st.avg_resolution_hours == null ? 'No resolved tickets yet' : 'Opened to resolved'} />
        <Kpi label="SLA met" value={slaMet} format={(v) => `${v.toFixed(1)}%`} icon={<Timer />} tone={slaMet >= 90 ? 'success' : 'warning'} sub="Of resolved tickets · target 90%" />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="By priority" description={<>In this view · SLA <span className="num">4h / 8h / 24h / 72h</span></>}>
          {hd.loading && !hd.data ? <Skeleton className="h-44" /> : all.length === 0 ? <Empty icon={<Ticket />} title="No tickets in view" /> : (
            <div className="h-44" role="img" aria-label={`Tickets by priority: ${byPri.map((p) => `${p.name} ${p.n}`).join(', ')}`}>
              <ResponsiveContainer>
                <BarChart data={byPri} margin={{ top: 4, left: -18, right: 4, bottom: 0 }}>
                  <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="name" tick={tick} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={tick} axisLine={false} tickLine={false} />
                  <Tooltip {...tip} labelFormatter={(l: any) => `${l} · SLA ${PRI_SLA[String(l)] ?? ''}`} />
                  <Bar dataKey="n" name="Tickets" radius={[4, 4, 0, 0]} maxBarSize={36}>
                    {byPri.map((p) => <Cell key={p.name} fill={p.fill} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        <Card title="By category" description="In this view, most tickets first">
          {hd.loading && !hd.data ? <Skeleton className="h-44" /> : byCat.length === 0 ? <Empty icon={<LifeBuoy />} title="No tickets in view" /> : (
            <div className="h-44" role="img" aria-label={`Tickets by category: ${byCat.map((c) => `${c.name} ${c.n}`).join(', ')}`}>
              <ResponsiveContainer>
                <BarChart data={byCat} layout="vertical" margin={{ top: 0, left: 0, right: 8, bottom: 0 }}>
                  <CartesianGrid stroke={gridStroke} horizontal={false} strokeDasharray="3 3" />
                  <XAxis type="number" allowDecimals={false} tick={tick} axisLine={false} tickLine={false} />
                  <YAxis type="category" dataKey="name" width={86} tick={tick} axisLine={false} tickLine={false} />
                  <Tooltip {...tip} />
                  <Bar dataKey="n" name="Tickets" radius={[0, 4, 4, 0]} maxBarSize={18}>
                    {byCat.map((c) => <Cell key={c.key} fill={catColor(c.key)} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        <Card title="SLA risk" description="Active tickets in this view">
          {hd.loading && !hd.data ? <Skeleton className="h-44" /> : risk.total === 0 ? (
            <Empty icon={<CircleCheck />} title="No active tickets in view" hint={status === 'RESOLVED' || status === 'CLOSED' ? 'Switch to Active to see SLA risk.' : undefined} />
          ) : (
            <div className="space-y-3">
              <div className="flex h-2 overflow-hidden rounded-full bg-muted" role="img"
                aria-label={BUCKETS.map((b) => `${b.label} ${risk[b.id]}`).join(', ')}>
                {BUCKETS.map((b) => risk[b.id] > 0 && (
                  <span key={b.id} style={{ width: `${(100 * risk[b.id]) / risk.total}%`, background: toneColor(b.tone) }} />
                ))}
              </div>
              <ul className="space-y-1.5 text-[13px]">
                {BUCKETS.map((b) => (
                  <li key={b.id} className="flex items-center gap-2">
                    <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: toneColor(b.tone) }} />
                    <span className="text-muted-foreground">{b.label}</span>
                    <span className="num ml-auto font-medium text-foreground">{risk[b.id].toLocaleString('en-IN')}</span>
                    <span className="num w-10 text-right text-xs text-soft">{Math.round((100 * risk[b.id]) / risk.total)}%</span>
                  </li>
                ))}
              </ul>
              <div className="grid grid-cols-2 gap-2 border-t border-border pt-3">
                <div className="panel-inset px-3 py-2">
                  <div className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground"><UserX className="size-3.5" aria-hidden />Unassigned</div>
                  <div className={cx('num mt-0.5 text-lg font-semibold', risk.unassigned ? 'text-warning' : 'text-foreground')}>{risk.unassigned.toLocaleString('en-IN')}</div>
                </div>
                <div className="panel-inset px-3 py-2">
                  <div className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground"><Frown className="size-3.5" aria-hidden />Negative mood</div>
                  <div className={cx('num mt-0.5 text-lg font-semibold', risk.negative ? 'text-danger' : 'text-foreground')}>{risk.negative.toLocaleString('en-IN')}</div>
                </div>
              </div>
            </div>
          )}
        </Card>
      </div>

      <Card
        title="Queue"
        icon={<Inbox />}
        description={
          <>
            Sorted by SLA due · <span className="num">{items.length.toLocaleString('en-IN')}</span>
            {needle ? <> of <span className="num">{all.length.toLocaleString('en-IN')}</span></> : null} shown
            {capped && ' (first 200)'} · select a ticket to reply, reassign or change status
          </>
        }
        action={<SearchBox value={q} onChange={setQ} placeholder="Search ticket, subject, person" className="w-full sm:w-64" />}
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Tabs<StatusView> tabs={VIEWS} value={status} onChange={setStatus} />
          <Tabs<TeamView> tabs={TEAMS} value={team} onChange={setTeam} />
        </div>
        {hd.loading && !hd.data ? <Skeleton className="h-80" /> : items.length === 0 ? (
          needle ? (
            <Empty icon={<Inbox />} title="No matching tickets" hint={`Nothing in ${viewLabel.toLowerCase()} matches "${q.trim()}".`} />
          ) : (
            <Empty icon={<CircleCheck />} title={`No ${viewLabel.toLowerCase()} tickets`} hint={status === 'ACTIVE' ? 'The queue is clear. New tickets appear here live.' : 'Try another status or team.'} />
          )
        ) : (
          <Table
            rows={items}
            onRowClick={(t) => setOpenId(t.id)}
            columns={[
              {
                key: 'no', label: 'Ticket', render: (t) => (
                  <button type="button" className="block max-w-[300px] rounded-[6px] text-left" onClick={(e) => { e.stopPropagation(); setOpenId(t.id) }}>
                    <span className="num block text-[11px] text-soft">{t.ticket_no}</span>
                    <span className="block truncate font-medium text-foreground">{t.subject}</span>
                  </button>
                ),
              },
              {
                key: 'req', label: 'Requester', render: (t) => (
                  <div className="flex items-center gap-2">
                    <Avatar name={t.requester} size={26} />
                    <div className="min-w-0">
                      <div className="truncate text-foreground">{t.requester}</div>
                      <div className="num text-[11px] text-soft">{t.emp_code}</div>
                    </div>
                  </div>
                ),
              },
              {
                key: 'cat', label: 'Category', render: (t) => (
                  <div className="whitespace-nowrap">
                    <div className="flex items-center gap-1.5"><span aria-hidden className="size-2 rounded-full" style={{ background: catColor(t.category) }} />{catLabel(t.category)}</div>
                    <div className="text-[11px] text-soft">{teamLabel(t.team)}</div>
                  </div>
                ),
              },
              { key: 'priority', label: 'Priority', render: (t) => <PriorityBadge p={t.priority} /> },
              { key: 'status', label: 'Status', render: (t) => <StatusBadge s={t.status} /> },
              { key: 'sentiment', label: 'Mood', render: (t) => <Mood s={t.sentiment} /> },
              {
                key: 'assignee_name', label: 'Assignee', render: (t) =>
                  t.assignee_name ? <span className="whitespace-nowrap">{t.assignee_name}</span> : <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-warning"><UserX className="size-3.5" aria-hidden />Unassigned</span>,
              },
              { key: 'sla', label: 'SLA', render: (t) => <Sla t={t} /> },
            ]}
          />
        )}
      </Card>

      <TicketModal id={openId} agents={hd.data?.agents ?? []} onClose={() => setOpenId(null)} onChanged={reload} />
    </div>
  )
}

/* ---------- ticket detail ---------- */
type Mode = 'reply' | 'note'
const MODES: { id: Mode; label: ReactNode }[] = [
  { id: 'reply', label: <><Send className="size-3.5" aria-hidden />Reply to requester</> },
  { id: 'note', label: <><Lock className="size-3.5" aria-hidden />Internal note</> },
]

function TicketModal({ id, agents, onClose, onChanged }: { id: number | null; agents: any[]; onClose: () => void; onChanged: () => void }) {
  const t = useApi<any>(id ? `/api/v1/admin/helpdesk/${id}` : null)
  const [body, setBody] = useState('')
  const [internal, setInternal] = useState(false)
  useEffect(() => {
    setBody('')
    setInternal(false)
  }, [id])
  const patch = useAction(async (data: Record<string, unknown>) => {
    await api(`/api/v1/admin/helpdesk/${id}`, { method: 'PATCH', body: data })
    toast('Ticket updated')
    t.reload()
    onChanged()
  })
  const reply = useAction(async () => {
    await api(`/api/v1/admin/helpdesk/${id}/comments`, { body: { body: body.trim(), is_internal: internal } })
    toast(internal ? 'Internal note added' : 'Reply sent to requester')
    setBody('')
    t.reload()
  })
  const d = t.data
  const ready = !!d && d.id === id
  const tri = d?.ai_triage
  const teamAgents = agents.filter((a) => !d || (d.team === 'IT' ? a.team === 'ITS' : a.team === 'HR'))
  // Keep the current assignee selectable even if they sit outside the ticket's team.
  const agentOptions = [
    ...(d?.assignee_id && !teamAgents.some((a) => a.id === d.assignee_id) ? [{ value: String(d.assignee_id), label: d.assignee_name ?? `Employee #${d.assignee_id}` }] : []),
    ...teamAgents.map((a) => ({ value: String(a.id), label: a.full_name })),
  ]
  const thread: any[] = d?.thread ?? []

  return (
    <Modal open={id != null} onClose={onClose} title={ready ? `${d.ticket_no} · ${d.subject}` : 'Ticket'} wide>
      <ErrorNote error={t.error || patch.error} />
      {!ready ? (t.error ? null : <Skeleton className="h-96" />) : (
        <div className="mt-1 grid gap-4 lg:grid-cols-5">
          <div className="min-w-0 space-y-4 lg:col-span-3">
            <section className="panel-inset p-4" aria-label="Original request">
              <div className="mb-2.5 flex items-center gap-2.5">
                <Avatar name={d.requester} size={30} />
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-medium text-foreground">{d.requester} <span className="num text-xs font-normal text-soft">{d.emp_code}</span></div>
                  <div className="num text-[11.5px] text-muted-foreground">Opened {fmtDateTime(d.created_at)}</div>
                </div>
                <div className="ml-auto flex shrink-0 items-center gap-1.5"><PriorityBadge p={d.priority} /><StatusBadge s={d.status} /></div>
              </div>
              <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-foreground">{d.description}</p>
            </section>

            <section aria-label="Conversation">
              <div className="eyebrow mb-2">Conversation · <span className="num">{thread.length}</span></div>
              <div className="space-y-2" aria-live="polite">
                {thread.length === 0 ? (
                  <div className="rounded-[12px] border border-dashed border-border">
                    <Empty icon={<MessageSquare />} title="No replies yet" hint="Reply to the requester, or add an internal note only agents can see." />
                  </div>
                ) : thread.map((c: any) => {
                  const kind = c.is_internal ? 'internal' : c.author_id === d.employee_id ? 'requester' : 'agent'
                  return (
                    <article key={c.id} className={cx('rounded-[12px] border p-3 text-[13px]',
                      kind === 'internal' ? 'border-dashed border-warning/40 bg-warning/5' : kind === 'requester' ? 'border-border bg-panel' : 'border-info/20 bg-info/5')}>
                      <header className="mb-1.5 flex items-center gap-2 text-xs text-muted-foreground">
                        <Avatar name={c.author} size={20} />
                        <span className="truncate font-medium text-foreground">{c.author}</span>
                        {kind === 'internal' ? <Badge tone="warning"><Lock aria-hidden />Internal</Badge> : kind === 'requester' ? <Badge tone="neutral">Requester</Badge> : <Badge tone="info">Agent</Badge>}
                        <time className="num ml-auto shrink-0" dateTime={c.created_at}>{fmtDateTime(c.created_at)}</time>
                      </header>
                      <p className="whitespace-pre-wrap leading-relaxed text-foreground">{c.body}</p>
                    </article>
                  )
                })}
              </div>
            </section>

            <form className="surface-sm space-y-2.5 p-3" onSubmit={(e) => { e.preventDefault(); if (body.trim()) reply.run() }}>
              <Tabs<Mode> tabs={MODES} value={internal ? 'note' : 'reply'} onChange={(m) => setInternal(m === 'note')} />
              <Field label={internal ? 'Internal note (agents only)' : 'Reply to requester'} hint={internal ? 'Not visible to the requester and sends no notification.' : 'The requester is notified in the employee portal.'}>
                <textarea className="field min-h-24" maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)}
                  placeholder={internal ? 'Context for other agents…' : 'Write a reply…'} />
              </Field>
              <div className="flex items-center gap-3">
                <span className="num text-[11px] text-soft" aria-live="polite">{body.length.toLocaleString('en-IN')} / 4,000</span>
                <Button type="submit" size="sm" variant={internal ? 'ghost' : 'primary'} className="ml-auto" loading={reply.busy} disabled={!body.trim()}
                  icon={internal ? <MessageSquare /> : <Send />}>{internal ? 'Add note' : 'Send reply'}</Button>
              </div>
              <ErrorNote error={reply.error} />
            </form>
          </div>

          <div className="min-w-0 space-y-4 lg:col-span-2">
            <section className="panel-inset space-y-3 p-4" aria-label="Ticket details">
              <div className="divide-y divide-border">
                <Row k="SLA"><Sla t={d} /></Row>
                <Row k="Due"><span className="num text-xs">{fmtDateTime(d.sla_due_at)}</span></Row>
                <Row k="Category">{catLabel(d.category)}</Row>
                <Row k="Team">{teamLabel(d.team)}</Row>
                <Row k="Mood"><Mood s={d.sentiment} /></Row>
              </div>
              <Field label="Status">
                <Select label="Status" className="w-full" value={d.status} onChange={(v) => patch.run({ status: v })} options={TICKET_STATUSES} />
              </Field>
              <Field label="Priority" hint={`SLA target ${PRI_SLA[d.priority] ?? '—'} from creation`}>
                <Select label="Priority" className="w-full" value={d.priority} onChange={(v) => patch.run({ priority: v })} options={[...PRIORITIES]} />
              </Field>
              <Field label={`Assignee (${teamLabel(d.team)})`}>
                <Select label="Assignee" className="w-full" value={d.assignee_id ? String(d.assignee_id) : ''} onChange={(v) => v && patch.run({ assignee_id: Number(v) })} placeholder="Unassigned" options={agentOptions} />
              </Field>
              <p className="h-4 text-xs text-muted-foreground" aria-live="polite">{patch.busy ? 'Saving…' : ''}</p>
            </section>

            <section className="surface-sm p-4" aria-label="AI triage">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <span className="eyebrow flex items-center gap-1.5"><Sparkles className="size-3.5 text-info" aria-hidden />AI triage</span>
                {tri && <AiBadge mode={tri.ai_mode} />}
              </div>
              {!tri ? (
                <p className="text-[13px] text-muted-foreground">
                  Not triaged yet. Run <Link to="/ai?tab=triage" className="font-medium text-primary-ink underline-offset-2 hover:underline">Helpdesk triage</Link> in the AI Command Center.
                </p>
              ) : (
                <div className="space-y-2.5 text-[13px]">
                  {tri.summary && <p className="leading-relaxed text-foreground">{tri.summary}</p>}
                  <div className="flex flex-wrap gap-1.5">
                    <Badge tone="neutral">{catLabel(tri.category)}</Badge>
                    <Badge tone="info">{teamLabel(tri.team)}</Badge>
                    <PriorityBadge p={tri.priority} />
                    {tri.sentiment && <Mood s={tri.sentiment} />}
                  </div>
                  {tri.suggested_resolution && (
                    <div className="border-t border-border pt-2.5">
                      <div className="mb-1 text-xs font-medium text-muted-foreground">Suggested resolution</div>
                      <Markdown text={Array.isArray(tri.suggested_resolution) ? tri.suggested_resolution.map((s: string) => `- ${s}`).join('\n') : String(tri.suggested_resolution)} />
                    </div>
                  )}
                  {(tri.policy_citations ?? []).length > 0 && (
                    <div className="text-xs text-muted-foreground">Sources: {tri.policy_citations.map((c: any) => `${c.policy} § ${c.section}`).join(' · ')}</div>
                  )}
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </Modal>
  )
}
