import { AlertTriangle, Check, Copy as Dup, IndianRupee, Inbox, Receipt, RefreshCw, ScanText, SearchX, ShieldAlert, X } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Json, money, n, SearchBox } from '../components/kit'
import { AiBadge, Avatar, Badge, Button, Card, Empty, ErrorNote, Field, Kpi, Modal, PageHeader, Progress, Skeleton, StatusBadge, Table, Tabs, toast, toneColor, type Tone } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate, fmtDateTime, inr, title } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { axisStyle, gridStroke, tooltipStyle } from '../lib/theme'

type Claim = Exclude<Status, 'ALL'>
type Status = 'PENDING_FINANCE' | 'PENDING_TL' | 'APPROVED' | 'REJECTED' | 'REIMBURSED' | 'ALL'
const STATUSES: Status[] = ['PENDING_FINANCE', 'PENDING_TL', 'APPROVED', 'REJECTED', 'REIMBURSED', 'ALL']
const META: Record<Claim, { label: string; tab: string; tone: Tone }> = {
  PENDING_FINANCE: { label: 'Awaiting finance', tab: 'Awaiting finance', tone: 'warning' },
  PENDING_TL: { label: 'Awaiting team lead', tab: 'Awaiting TL', tone: 'info' },
  APPROVED: { label: 'Approved', tab: 'Approved', tone: 'success' },
  REJECTED: { label: 'Rejected', tab: 'Rejected', tone: 'danger' },
  REIMBURSED: { label: 'Reimbursed', tab: 'Reimbursed', tone: 'violet' },
}
/** Bottom-to-top stacking: settled money first, open and rejected claims on top. */
const STACK: Claim[] = ['REIMBURSED', 'APPROVED', 'PENDING_FINANCE', 'PENDING_TL', 'REJECTED']
const pending = (s: string) => s === 'PENDING_FINANCE' || s === 'PENDING_TL'
const FINANCE_THRESHOLD = 10000

// Tick text uses fill (a `stroke` in `tick` would outline the glyphs in Recharts 3).
const tick = { fill: axisStyle.stroke, fontSize: axisStyle.fontSize }
const TT = { contentStyle: tooltipStyle, cursor: { fill: 'var(--surface-hover)' }, itemStyle: { color: 'var(--foreground)' }, labelStyle: { color: 'var(--muted-foreground)' } }

const catLabel = (c?: string | null) => title(c).replace(/^Wfh\b/, 'WFH')
/** TRAVEL_ABOVE_5000 -> "Travel above ₹5,000"; INVALID_GSTIN -> "Invalid GSTIN". */
const flagLabel = (f: string) => {
  const s = f.replace(/_/g, ' ').toLowerCase().replace(/\bgstin\b/g, 'GSTIN').replace(/\bwfh\b/g, 'WFH').replace(/above (\d+)/, (_, d) => `above ₹${Number(d).toLocaleString('en-IN')}`)
  return s.charAt(0).toUpperCase() + s.slice(1)
}
const Dot = ({ color }: { color: string }) => <i aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: color }} />

export default function Expenses() {
  const [status, setStatus] = useState<Status>('PENDING_FINANCE')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<any>(null)
  const [acting, setActing] = useState<string | null>(null)
  const ex = useApi<any>(`/api/v1/admin/expenses?status=${status}`)

  // Copilot actions (e.g. a submitted or approved claim) broadcast this; refresh the queue.
  const { reload } = ex
  useEffect(() => {
    const h = () => reload()
    window.addEventListener('cgs:data-changed', h)
    return () => window.removeEventListener('cgs:data-changed', h)
  }, [reload])

  const decide = useAction(async (row: any, approve: boolean, comment?: string) => {
    const note = comment?.trim()
    const r = await api(`/api/v1/admin/expenses/${row.id}/decision`, { body: note ? { approve, comment: note } : { approve } })
    toast(`${inr(row.amount)} at ${row.merchant}: ${title(r.status)}`, approve ? 'success' : 'warning')
    setOpen(null)
    ex.reload()
  })
  const act = (row: any, approve: boolean, comment?: string) => {
    setActing(`${row.id}:${approve}`)
    decide.run(row, approve, comment).finally(() => setActing(null))
  }

  const all: any[] = ex.data?.items ?? []
  const needle = q.trim().toLowerCase()
  const items = needle ? all.filter((x) => `${x.full_name} ${x.emp_code} ${x.merchant} ${x.department}`.toLowerCase().includes(needle)) : all
  const groups: any[] = useMemo(() => ex.data?.by_category ?? [], [ex.data])

  const byCat = useMemo(() => {
    const m: Record<string, any> = {}
    groups.forEach((r: any) => {
      m[r.category] ??= { name: catLabel(r.category), total: 0 }
      m[r.category][r.status] = n(r.total)
      m[r.category].total += n(r.total)
    })
    return Object.values(m).sort((a: any, b: any) => b.total - a.total)
  }, [groups])
  const sumBy = (pred: (r: any) => boolean) => groups.filter(pred).reduce((a, r: any) => ({ n: a.n + n(r.n), t: a.t + n(r.total) }), { n: 0, t: 0 })
  const byStatus = (s: string) => sumBy((r) => r.status === s)
  const everything = sumBy(() => true)
  const pf = byStatus('PENDING_FINANCE')
  const paid = sumBy((r) => r.status === 'APPROVED' || r.status === 'REIMBURSED')
  const rejected = byStatus('REJECTED')
  const approvalRate = paid.n + rejected.n ? Math.round((100 * paid.n) / (paid.n + rejected.n)) : null
  const dupes = all.filter((x) => n(x.duplicates) > 0).length
  const flagged = all.filter((x) => (x.policy_flags ?? []).length > 0).length

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Finance"
        title="Expenses"
        description={`Finance queue for claims above ₹${FINANCE_THRESHOLD.toLocaleString('en-IN')} or with policy flags. Duplicate receipts are detected by SHA-256 hash.`}
        actions={<Button variant="ghost" icon={<RefreshCw />} loading={ex.loading && !!ex.data} onClick={() => ex.reload()}>Refresh</Button>}
      />
      <ErrorNote error={ex.error || decide.error} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Awaiting finance" value={pf.n} icon={<Receipt />} tone="warning" sub={<><span className="num">{money(pf.t)}</span> to review</>} />
        <Kpi
          label="Approved / reimbursed" value={paid.t} format={money} icon={<IndianRupee />} tone="success"
          sub={<><span className="num">{paid.n.toLocaleString('en-IN')}</span> claims{approvalRate !== null && <> · <span className="num">{approvalRate}%</span> approval rate</>}</>}
        />
        <Kpi label="Duplicate receipts" value={dupes} icon={<Dup />} tone="danger" sub={<>of <span className="num">{all.length.toLocaleString('en-IN')}</span> claims in view</>} />
        <Kpi label="Policy-flagged" value={flagged} icon={<AlertTriangle />} tone="warning" sub={<>of <span className="num">{all.length.toLocaleString('en-IN')}</span> claims in view</>} />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card
          className="xl:col-span-2" title="Spend by category" description="All time, stacked by claim status (INR)"
          action={
            <ul className="hidden flex-wrap justify-end gap-x-3 gap-y-1 text-[11.5px] text-muted-foreground sm:flex" aria-label="Chart legend">
              {STACK.map((s) => <li key={s} className="flex items-center gap-1.5"><Dot color={toneColor(META[s].tone)} />{META[s].label}</li>)}
            </ul>
          }
        >
          {ex.loading && !ex.data ? <Skeleton className="h-60" /> : byCat.length === 0 ? (
            <Empty icon={<Receipt />} title="No expense claims yet" hint="Spend appears here once employees submit claims." />
          ) : (
            <div className="h-60" role="img" aria-label={`Spend by category: ${byCat.map((c: any) => `${c.name} ${inr(c.total)}`).join(', ')}`}>
              <ResponsiveContainer>
                <BarChart data={byCat} margin={{ left: -4, right: 4, top: 4 }}>
                  <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="name" tick={tick} axisLine={false} tickLine={false} interval={0} />
                  <YAxis tick={tick} axisLine={false} tickLine={false} width={60} tickFormatter={(v) => money(v).replace('₹', '')} />
                  <Tooltip {...TT} formatter={(v: any) => inr(v)} />
                  {STACK.map((s, i) => (
                    <Bar key={s} dataKey={s} name={META[s].label} stackId="s" fill={toneColor(META[s].tone)} maxBarSize={56} radius={i === STACK.length - 1 ? [4, 4, 0, 0] : undefined} />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        <Card title="Claims by status" description="All time · count, value and share of spend">
          {ex.loading && !ex.data ? <Skeleton className="h-60" /> : (
            <>
              <ul className="space-y-3">
                {STACK.map((s) => {
                  const g = byStatus(s)
                  return (
                    <li key={s}>
                      <div className="mb-1.5 flex items-center gap-2 text-[12.5px]">
                        <Dot color={toneColor(META[s].tone)} />
                        <span className="min-w-0 flex-1 truncate text-foreground">{META[s].label}</span>
                        <span className="num text-muted-foreground">{g.n.toLocaleString('en-IN')}</span>
                        <span className="num w-20 text-right font-medium text-foreground">{money(g.t)}</span>
                      </div>
                      <Progress value={everything.t ? (100 * g.t) / everything.t : 0} tone={META[s].tone} />
                    </li>
                  )
                })}
              </ul>
              <div className="mt-4 flex items-center justify-between border-t border-border pt-3 text-[12.5px]">
                <span className="text-muted-foreground">Total claimed</span>
                <span className="num font-semibold text-foreground"><span className="font-normal text-muted-foreground">{everything.n.toLocaleString('en-IN')} claims · </span>{money(everything.t)}</span>
              </div>
            </>
          )}
        </Card>
      </div>

      <Card
        title="Claims" description="Newest first, up to 200 per view. Open a claim for OCR details, the receipt hash and a note to the employee."
        action={<SearchBox value={q} onChange={setQ} placeholder="Search employee, code, merchant…" className="w-full sm:w-64" />}
      >
        <div className="mb-3 overflow-x-auto scrollbar-thin">
          <Tabs<Status>
            value={status}
            onChange={setStatus}
            tabs={STATUSES.map((s) => ({
              id: s,
              label: <>{s === 'ALL' ? 'All' : META[s].tab}<span className="num text-[11px] text-soft">{(s === 'ALL' ? everything.n : byStatus(s).n).toLocaleString('en-IN')}</span></>,
            }))}
          />
        </div>
        {ex.loading && !ex.data ? <Skeleton className="h-80" /> : items.length === 0 ? (
          needle && all.length ? (
            <Empty icon={<SearchX />} title={`No claims match “${q.trim()}”`} hint="Search covers employee name, CGS code, merchant and department." />
          ) : (
            <Empty icon={<Inbox />} title={status === 'ALL' ? 'No claims yet' : `No ${META[status].label.toLowerCase()} claims`} hint={status === 'PENDING_FINANCE' ? 'Nothing is waiting on finance right now.' : 'Try another status.'} />
          )
        ) : (
          <div aria-busy={ex.loading} className={ex.loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
            <Table
              rows={items}
              onRowClick={setOpen}
              columns={[
                { key: 'emp', label: 'Employee', render: (x) => (
                  <div className="flex items-center gap-2.5">
                    {n(x.duplicates) > 0 && <span className="h-7 w-[3px] shrink-0 rounded-full bg-danger" aria-hidden />}
                    <Avatar name={x.full_name} size={28} />
                    <div className="min-w-0">
                      <button type="button" onClick={(e) => { e.stopPropagation(); setOpen(x) }} className="block max-w-[200px] truncate rounded-[4px] text-left font-medium text-foreground hover:underline" aria-label={`Open claim details for ${x.full_name}, ${inr(x.amount)} at ${x.merchant}`}>
                        {x.full_name}
                      </button>
                      <div className="truncate text-xs text-muted-foreground"><span className="num">{x.emp_code}</span> · {x.department}</div>
                    </div>
                  </div>
                ) },
                { key: 'cat', label: 'Category', render: (x) => <span className="whitespace-nowrap">{catLabel(x.category)}</span> },
                { key: 'merchant', label: 'Merchant', render: (x) => (
                  <div className="min-w-0 max-w-[200px]">
                    <div className="truncate">{x.merchant}</div>
                    {x.gstin && <div className="num truncate text-[11px] text-soft">GSTIN {x.gstin}</div>}
                  </div>
                ) },
                { key: 'date', label: 'Invoice', render: (x) => <span className="num whitespace-nowrap text-xs">{fmtDate(x.invoice_date)}</span> },
                { key: 'amount', label: 'Amount', className: 'text-right', render: (x) => {
                  const big = n(x.amount) > FINANCE_THRESHOLD
                  return (
                    <span className={`num whitespace-nowrap font-medium ${big ? 'text-warning' : 'text-foreground'}`} title={big ? `Above ₹${FINANCE_THRESHOLD.toLocaleString('en-IN')} finance threshold` : undefined}>
                      {inr(x.amount)}{big && <span className="sr-only"> (above finance threshold)</span>}
                    </span>
                  )
                } },
                { key: 'flags', label: 'Checks', render: (x) => (
                  <div className="flex max-w-[260px] flex-wrap gap-1">
                    {n(x.duplicates) > 0 && <Badge tone="danger"><Dup />Duplicate ×{n(x.duplicates) + 1}</Badge>}
                    {(x.policy_flags ?? []).map((f: string) => <span key={f} title={f}><Badge tone="warning">{flagLabel(f)}</Badge></span>)}
                    {!n(x.duplicates) && !(x.policy_flags ?? []).length && <span className="inline-flex items-center gap-1 text-xs text-soft"><Check className="size-3" aria-hidden />Clean</span>}
                  </div>
                ) },
                { key: 'status', label: 'Status', render: (x) => <StatusBadge s={x.status} /> },
                { key: 'act', label: <span className="sr-only">Actions</span>, className: 'w-px', render: (x) => pending(x.status) && (
                  <div className="flex justify-end gap-1.5">
                    <Button
                      size="sm" variant="success" icon={<Check />} title="Approve for payroll" aria-label={`Approve ${inr(x.amount)} claim from ${x.full_name}`}
                      loading={acting === `${x.id}:true`} disabled={decide.busy} onClick={(e) => { e.stopPropagation(); act(x, true) }}
                    />
                    <Button
                      size="sm" variant="ghost" icon={<X />} title="Reject" aria-label={`Reject ${inr(x.amount)} claim from ${x.full_name}`}
                      loading={acting === `${x.id}:false`} disabled={decide.busy} onClick={(e) => { e.stopPropagation(); act(x, false) }}
                    />
                  </div>
                ) },
              ]}
            />
            <p className="mt-3 text-xs text-muted-foreground">
              <span className="num">{items.length.toLocaleString('en-IN')}</span> of <span className="num">{all.length.toLocaleString('en-IN')}</span> claims shown
              {all.length >= 200 && ' · view capped at the newest 200'}
            </p>
          </div>
        )}
      </Card>

      <Modal open={!!open} onClose={() => setOpen(null)} title={open ? `${catLabel(open.category)} claim · ${inr(open.amount)}` : ''} wide>
        {open && (
          <div className="grid gap-5 md:grid-cols-2">
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <Avatar name={open.full_name} size={36} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-foreground">{open.full_name}</div>
                  <div className="truncate text-xs text-muted-foreground"><span className="num">{open.emp_code}</span> · {open.department}</div>
                </div>
                <StatusBadge s={open.status} />
              </div>

              <dl className="panel-inset divide-y divide-border px-3 text-[13px]">
                <Detail k="Merchant">{open.merchant}</Detail>
                <Detail k="GSTIN"><span className="num">{open.gstin ?? '—'}</span></Detail>
                <Detail k="Invoice date"><span className="num">{fmtDate(open.invoice_date)}</span></Detail>
                <Detail k="Amount"><span className={`num font-semibold ${n(open.amount) > FINANCE_THRESHOLD ? 'text-warning' : ''}`}>{inr(open.amount)}</span></Detail>
                <Detail k="Submitted"><span className="num">{fmtDateTime(open.created_at)}</span></Detail>
                {open.approved_at && <Detail k="Last decision"><span className="num">{fmtDateTime(open.approved_at)}</span></Detail>}
                <Detail k="Receipt hash"><span className="num break-all text-[11px] text-muted-foreground">{open.receipt_hash ?? '—'}</span></Detail>
              </dl>

              {open.description && <p className="text-[13px] leading-relaxed text-foreground">{open.description}</p>}

              <div>
                <div className="eyebrow mb-1.5">Policy checks</div>
                {(open.policy_flags ?? []).length ? (
                  <div className="flex flex-wrap gap-1">
                    {(open.policy_flags as string[]).map((f) => <span key={f} title={f}><Badge tone="warning"><ShieldAlert />{flagLabel(f)}</Badge></span>)}
                  </div>
                ) : <span className="inline-flex items-center gap-1 text-xs text-soft"><Check className="size-3" aria-hidden />No policy flags</span>}
              </div>

              {n(open.duplicates) > 0 && (
                <div role="note" className="flex items-start gap-2 rounded-[10px] border border-danger/25 bg-danger/8 px-3 py-2.5 text-[13px] text-danger">
                  <Dup className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span>This receipt hash appears on <span className="num font-semibold">{n(open.duplicates)}</span> other claim(s). Reject unless it is a legitimate split.</span>
                </div>
              )}

              {pending(open.status) && (
                <DecisionBox key={open.id} busy={decide.busy} acting={acting} id={open.id} onDecide={(approve, note) => act(open, approve, note)} />
              )}
            </div>

            <OcrPanel claim={open} />
          </div>
        )}
      </Modal>
    </div>
  )
}

function Detail({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 py-2">
      <dt className="shrink-0 text-muted-foreground">{k}</dt>
      <dd className="min-w-0 text-right text-foreground">{children}</dd>
    </div>
  )
}

/** Finance decision with an optional note that is included in the employee's notification. */
function DecisionBox({ id, busy, acting, onDecide }: { id: number; busy: boolean; acting: string | null; onDecide: (approve: boolean, note: string) => void }) {
  const [note, setNote] = useState('')
  return (
    <div className="space-y-3 border-t border-border pt-4">
      <Field label="Note to employee (optional)" hint={<span className="num">{note.length}/500</span>}>
        <textarea className="field" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Split bill confirmed with the travel desk" />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button variant="success" icon={<Check />} loading={acting === `${id}:true`} disabled={busy} onClick={() => onDecide(true, note)}>Approve for payroll</Button>
        <Button variant="danger" icon={<X />} loading={acting === `${id}:false`} disabled={busy} onClick={() => onDecide(false, note)}>Reject</Button>
      </div>
    </div>
  )
}

function OcrPanel({ claim }: { claim: any }) {
  const o = claim.ocr_data
  return (
    <div className="min-w-0">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="eyebrow">OCR extraction</div>
        {o?.ai_mode && <AiBadge mode={o.ai_mode} />}
      </div>
      {!o ? (
        <div className="panel-inset"><Empty icon={<ScanText />} title="Entered manually" hint="No OCR data: the employee typed the claim details." /></div>
      ) : (
        <OcrBody o={o} claimed={n(claim.amount)} />
      )}
    </div>
  )
}

function OcrBody({ o, claimed }: { o: any; claimed: number }) {
  const ocrAmt = o.amount != null && o.amount !== '' ? n(o.amount) : null
  const diff = ocrAmt === null ? null : claimed - ocrAmt
  const conf = o.confidence != null ? Math.round(Math.max(0, Math.min(1, n(o.confidence))) * 100) : null
  const lines: any[] = Array.isArray(o.line_items) ? o.line_items : []
  return (
    <div className="space-y-3">
      <dl className="panel-inset divide-y divide-border px-3 text-[13px]">
        <Detail k="OCR total">
          {ocrAmt === null ? <span className="text-soft">Not read</span> : (
            <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
              <span className="num font-medium">{inr(ocrAmt)}</span>
              {Math.abs(diff ?? 0) < 1 ? <Badge tone="success"><Check />Matches claim</Badge> : <Badge tone="danger"><AlertTriangle />Claim differs by <span className="num">{inr(Math.abs(diff ?? 0))}</span></Badge>}
            </span>
          )}
        </Detail>
        {o.merchant && <Detail k="Merchant (OCR)">{o.merchant}</Detail>}
        {o.invoice_date && <Detail k="Invoice date (OCR)"><span className="num">{fmtDate(o.invoice_date)}</span></Detail>}
        {o.category && <Detail k="Category (OCR)">{catLabel(o.category)}</Detail>}
        {conf !== null && (
          <div className="flex items-center justify-between gap-3 py-2">
            <dt className="shrink-0 text-muted-foreground">Confidence</dt>
            <dd className="flex min-w-0 flex-1 items-center justify-end gap-2">
              <Progress value={conf} tone={conf >= 80 ? 'success' : conf >= 50 ? 'warning' : 'danger'} className="w-24" />
              <span className="num w-9 text-right">{conf}%</span>
            </dd>
          </div>
        )}
      </dl>
      {o.notice && <p className="text-xs text-muted-foreground">{o.notice}</p>}
      {lines.length > 0 && (
        <Table
          rows={lines}
          columns={[
            { key: 'description', label: 'Line item', render: (l) => <span className="line-clamp-2">{l.description ?? '—'}</span> },
            { key: 'amount', label: 'Amount', className: 'text-right', render: (l) => <span className="num whitespace-nowrap">{inr(l.amount)}</span> },
          ]}
        />
      )}
      <details>
        <summary className="cursor-pointer select-none rounded-[6px] text-xs font-medium text-muted-foreground hover:text-foreground">Raw OCR payload</summary>
        <div className="mt-2"><Json value={o} /></div>
      </details>
    </div>
  )
}
