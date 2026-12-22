import { AlertTriangle, CheckCircle2, Clock, FileText, Flag, IndianRupee, Loader2, Receipt, ScanLine, Send, Upload, Wallet, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { AiBadge, Badge, Button, Card, Empty, ErrorNote, Field, Kpi, PageHeader, PageSkeleton, StatusBadge, Table, Tabs, cx, toast } from '../components/ui'
import { ApiError, api } from '../lib/api'
import { fmtDate, inr, title, todayIST } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { PALETTE, axisStyle, gridStroke, tooltipStyle } from '../lib/theme'
import { useDataChanged } from '../lib/useDataChanged'

const CATEGORIES = ['TRAVEL', 'INTERNET', 'WFH_EQUIPMENT', 'CLIENT_MEAL']
const FLAG_TEXT: Record<string, string> = {
  OLDER_THAN_30_DAYS: 'Invoice older than 30 days',
  FUTURE_DATED: 'Invoice is future-dated',
  INVALID_GSTIN: 'GSTIN format looks invalid',
  FINANCE_REVIEW_REQUIRED: 'Above ₹10,000 — Finance review required',
  DUPLICATE_RECEIPT: 'This receipt was already claimed',
  NO_RECEIPT: 'No receipt attached',
  UNVERIFIED_RECEIPT: 'Receipt not verified by scan',
}
const flagText = (f: string) => FLAG_TEXT[f] ?? (/_ABOVE_(\d+)$/.test(f) ? `Above the ${inr(Number(f.match(/_ABOVE_(\d+)$/)![1]))} ${title(f.replace(/_ABOVE_\d+$/, ''))} limit` : title(f))
const ACCEPT = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
// Status tokens (success / warning / danger) from the shared chart palette.
const C = { approved: PALETTE[2], pending: PALETTE[3], rejected: PALETTE[5] }

type View = 'all' | 'pending' | 'approved' | 'reimbursed' | 'rejected'
const VIEWS: { id: View; label: string; match: (s: string) => boolean }[] = [
  { id: 'all', label: 'All', match: () => true },
  { id: 'pending', label: 'Pending', match: (s) => s.startsWith('PENDING') },
  { id: 'approved', label: 'Approved', match: (s) => s === 'APPROVED' },
  { id: 'reimbursed', label: 'Reimbursed', match: (s) => s === 'REIMBURSED' },
  { id: 'rejected', label: 'Rejected', match: (s) => s === 'REJECTED' },
]

type Form = { category: string; merchant: string; gstin: string; invoice_date: string; amount: string; description: string }
const blank = (): Form => ({ category: 'TRAVEL', merchant: '', gstin: '', invoice_date: todayIST(), amount: '', description: '' })

export default function Expenses() {
  const ex = useApi<any>('/api/v1/expenses')
  useDataChanged(ex.reload)
  const [f, setF] = useState<Form>(blank)
  const [ocr, setOcr] = useState<any>(null)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [drag, setDrag] = useState(false)
  const [view, setView] = useState<View>('all')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!file || !file.type.startsWith('image/')) return setPreview(null)
    const u = URL.createObjectURL(file)
    setPreview(u)
    return () => URL.revokeObjectURL(u)
  }, [file])

  const scan = useAction(async (fl: File) => {
    if (!ACCEPT.includes(fl.type)) throw new Error('Upload a JPG, PNG, WEBP or PDF receipt')
    if (fl.size > 8 * 1024 * 1024) throw new Error('Receipt larger than 8 MB')
    setFile(fl)
    setOcr(null)
    const form = new FormData()
    form.append('file', fl)
    const res = await api('/api/v1/expenses/ocr', { form })
    setOcr(res)
    const items: any[] = res.line_items ?? []
    setF((x) => ({
      category: CATEGORIES.includes(res.category) ? res.category : x.category,
      merchant: res.merchant ?? x.merchant,
      gstin: res.gstin ?? x.gstin,
      invoice_date: res.invoice_date ? String(res.invoice_date).slice(0, 10) : x.invoice_date,
      amount: res.amount != null ? String(res.amount) : x.amount,
      description: items.length ? items.map((i) => `${i.description}${i.amount != null ? ` (${inr(i.amount)})` : ''}`).join('; ').slice(0, 500) : x.description,
    }))
  })

  const reset = () => {
    setF(blank())
    setOcr(null)
    setFile(null)
    scan.setError(null)
    submit.setError(null)
  }

  const submit = useAction(async () => {
    let ocrData: any = null
    if (ocr) {
      const { policy_flags: _pf, limits: _l, receipt_sig: _s, ...rest } = ocr
      void _pf
      void _l
      void _s
      ocrData = rest
    }
    try {
      const res = await api('/api/v1/expenses', {
        body: {
          category: f.category,
          merchant: f.merchant.trim(),
          gstin: f.gstin.trim().toUpperCase() || null,
          invoice_date: f.invoice_date,
          amount: Number(f.amount),
          description: f.description.trim() || null,
          receipt_hash: ocr?.receipt_hash ?? null,
          // Server-issued proof of the scan; without it the claim is flagged UNVERIFIED_RECEIPT.
          receipt_sig: ocr?.receipt_sig ?? null,
          ocr_data: ocrData,
        },
      })
      toast(`Claim submitted · ${res.status.replace('_', ' ')}${res.policy_flags?.length ? ` · ${res.policy_flags.length} policy flag(s)` : ''}`, res.policy_flags?.length ? 'warning' : 'success')
      reset()
      ex.reload()
    } catch (e) {
      // Duplicate receipt (or any other conflict): the server's message is the useful bit.
      if (e instanceof ApiError && e.status === 409) toast(e.message, 'danger')
      throw e
    }
  })

  const items: any[] = ex.data?.items ?? []
  const limits: Record<string, number> = ex.data?.limits ?? {}
  const chart = useMemo(
    () =>
      CATEGORIES.map((c) => {
        const rows = items.filter((i) => i.category === c)
        const sum = (pred: (s: string) => boolean) => rows.filter((r) => pred(r.status)).reduce((a, r) => a + Number(r.amount), 0)
        return {
          category: title(c),
          Approved: sum((s) => s === 'APPROVED' || s === 'REIMBURSED'),
          Pending: sum((s) => s.startsWith('PENDING')),
          Rejected: sum((s) => s === 'REJECTED'),
        }
      }),
    [items],
  )
  // Claimed amount per month (oldest -> newest, last 6 months with claims) for the KPI sparkline.
  const monthly = useMemo(() => {
    const m = new Map<string, number>()
    for (const i of items) {
      const k = String(i.created_at ?? '').slice(0, 7)
      if (k) m.set(k, (m.get(k) ?? 0) + Number(i.amount))
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-6).map(([, v]) => v)
  }, [items])

  if (ex.loading && !ex.data) return <PageSkeleton />
  const limit = limits[f.category]
  const amt = Number(f.amount)
  const valid = f.merchant.trim().length >= 2 && amt > 0 && amt <= 500000 && !!f.invoice_date && (!f.gstin || f.gstin.trim().length <= 15)
  const sumOf = (pred: (s: string) => boolean) => items.filter((i) => pred(String(i.status))).reduce((a, i) => a + Number(i.amount), 0)
  const total = sumOf(() => true)
  const pending = sumOf((s) => s.startsWith('PENDING'))
  const paid = sumOf((s) => s === 'REIMBURSED')
  const flagged = items.filter((i) => i.policy_flags?.length).length
  const rejected = items.filter((i) => i.status === 'REJECTED').length
  const count = (v: View) => items.filter((i) => VIEWS.find((x) => x.id === v)!.match(String(i.status))).length
  const rows = items.filter((i) => VIEWS.find((x) => x.id === view)!.match(String(i.status)))
  const browse = () => inputRef.current?.click()
  const ocrFlags: string[] = ocr?.policy_flags ?? []

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Self-service · Finance"
        title="Expenses"
        description="Scan a receipt, file a claim and track it through Team Lead, Finance and payroll reimbursement."
        actions={<Button icon={<ScanLine />} loading={scan.busy} onClick={browse}>Scan receipt</Button>}
      />
      <ErrorNote error={ex.error} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Claimed · last 100" value={total} format={(n) => inr(n)} icon={<Receipt />} tone="info" sub={`${items.length} claim(s)`} spark={monthly} />
        <Kpi label="Awaiting approval" value={pending} format={(n) => inr(n)} icon={<Clock />} tone="warning" sub={`${count('pending')} with TL / Finance`} />
        <Kpi label="Reimbursed via payroll" value={paid} format={(n) => inr(n)} icon={<Wallet />} tone="success" sub={`${count('reimbursed')} paid out`} />
        <Kpi label="Flagged claims" value={flagged} icon={<Flag />} tone="danger" sub={`${rejected} rejected`} />
      </div>

      <div className="grid gap-4 xl:grid-cols-5">
        <Card
          className="xl:col-span-3"
          title="New claim"
          description="Drop a receipt to auto-fill the form; you can edit every field before submitting."
          icon={<ScanLine />}
          action={ocr && <AiBadge mode={ocr.ai_mode} />}
        >
          <input ref={inputRef} type="file" accept={ACCEPT.join(',')} className="hidden" aria-hidden tabIndex={-1} onChange={(e) => { const fl = e.target.files?.[0]; if (fl) scan.run(fl); e.target.value = '' }} />
          <button
            type="button"
            aria-label="Upload receipt: drop a file or click to browse"
            aria-busy={scan.busy}
            onClick={browse}
            onDragOver={(e) => {
              e.preventDefault()
              setDrag(true)
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDrag(false)
              const fl = e.dataTransfer.files?.[0]
              if (fl) scan.run(fl)
            }}
            className={cx(
              // .panel-inset is unlayered CSS, so overrides need `!` to beat it.
              'panel-inset flex min-h-[132px] w-full cursor-pointer flex-col items-center justify-center gap-1.5 !border-dashed p-5 text-center transition-colors',
              drag ? '!border-primary !bg-primary-soft' : 'hover:!border-border-strong',
            )}
          >
            {scan.busy ? (
              <>
                <Loader2 className="size-6 animate-spin text-primary" />
                <span className="text-[13px] font-medium text-foreground">Reading receipt…</span>
                <span className="text-xs text-muted-foreground">Extracting merchant, GSTIN, date and amount</span>
              </>
            ) : file ? (
              <span className="flex w-full items-center gap-4 text-left">
                {preview ? (
                  <img src={preview} alt="Receipt preview" className="h-20 w-16 shrink-0 rounded-[8px] border border-border object-cover" />
                ) : (
                  <span className="grid h-20 w-16 shrink-0 place-items-center rounded-[8px] border border-border bg-card text-muted-foreground"><FileText className="size-6" /></span>
                )}
                <span className="min-w-0 text-[13px]">
                  <span className="block truncate font-medium text-foreground">{file.name}</span>
                  <span className="block text-xs text-muted-foreground"><span className="num">{(file.size / 1024).toFixed(0)} KB</span> · drop another to replace</span>
                  {ocr && (
                    <span className="mt-1 block text-xs text-muted-foreground">
                      Confidence <span className="num text-foreground">{Math.round(Number(ocr.confidence ?? 0) * 100)}%</span> · hash <span className="num">{String(ocr.receipt_hash).slice(0, 10)}…</span>
                    </span>
                  )}
                </span>
              </span>
            ) : (
              <>
                <Upload className="size-6 text-muted-foreground" />
                <span className="text-[13px] font-medium text-foreground">Drop a receipt or click to browse</span>
                <span className="text-xs text-muted-foreground">JPG, PNG, WEBP or PDF up to 8 MB · AI extracts merchant, GSTIN, date &amp; amount</span>
              </>
            )}
          </button>

          <div className="mt-3 space-y-2" aria-live="polite">
            <ErrorNote error={scan.error} />
            {ocr?.notice && (
              <div className="flex items-start gap-2 rounded-[10px] border border-warning/25 bg-warning/8 px-3 py-2 text-xs text-warning">
                <AlertTriangle className="mt-px size-3.5 shrink-0" />
                <span>{ocr.notice}</span>
              </div>
            )}
            {ocrFlags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {ocrFlags.map((p) => <Badge key={p} tone={p === 'DUPLICATE_RECEIPT' ? 'danger' : 'warning'}><AlertTriangle />{flagText(p)}</Badge>)}
              </div>
            )}
            {ocr && ocrFlags.length === 0 && ocr.amount != null && <Badge tone="success"><CheckCircle2 /> Within policy</Badge>}
          </div>

          <form
            className="mt-4 grid gap-3 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (valid) submit.run()
            }}
          >
            <Field label="Category" hint={limit ? <>Policy limit <span className="num">{inr(limit)}</span> per claim</> : undefined}>
              <select className="field" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
                {CATEGORIES.map((c) => <option key={c} value={c}>{title(c)}</option>)}
              </select>
            </Field>
            <Field label="Amount (₹, incl. GST)" hint={limit && amt > limit ? <span className="text-warning">Above the {inr(limit)} limit — will be flagged</span> : undefined}>
              <input type="number" className="field num" required min={1} max={500000} step="0.01" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="0.00" />
            </Field>
            <Field label="Merchant">
              <input className="field" required minLength={2} maxLength={120} value={f.merchant} onChange={(e) => setF({ ...f, merchant: e.target.value })} placeholder="e.g. Uber India" />
            </Field>
            <Field label="GSTIN (optional)">
              <input className="field num uppercase" maxLength={15} value={f.gstin} onChange={(e) => setF({ ...f, gstin: e.target.value })} placeholder="29ABCDE1234F1Z5" />
            </Field>
            <Field label="Invoice date">
              <input type="date" className="field" required max={todayIST()} value={f.invoice_date} onChange={(e) => setF({ ...f, invoice_date: e.target.value })} />
            </Field>
            <Field label="Description">
              <input className="field" maxLength={500} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Client visit — Whitefield" />
            </Field>
            <div className="sm:col-span-2"><ErrorNote error={submit.error} /></div>
            <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
              <Button type="submit" loading={submit.busy} disabled={!valid} icon={<Send />}>Submit claim</Button>
              <Button type="button" variant="ghost" onClick={reset} icon={<X />}>Clear</Button>
              {!ocr && <span className="text-xs text-muted-foreground">Claims without a scanned receipt are flagged for review.</span>}
            </div>
          </form>
        </Card>

        <div className="space-y-4 xl:col-span-2">
          <Card title="Policy limits" description="Per claim, incl. GST" icon={<IndianRupee />}>
            {Object.keys(limits).length === 0 ? (
              <Empty icon={<IndianRupee />} title="No limits published" />
            ) : (
              <ul className="divide-y divide-border text-[13px]">
                {Object.entries(limits).map(([k, v]) => {
                  const on = k === f.category
                  return (
                    <li key={k} className={cx('flex items-center justify-between py-2', on && 'font-medium')}>
                      <span className={on ? 'text-foreground' : 'text-muted-foreground'}>
                        {title(k)}
                        {on && <Badge tone="primary" className="ml-2">Selected</Badge>}
                      </span>
                      <span className="num text-foreground">{inr(v)}</span>
                    </li>
                  )
                })}
              </ul>
            )}
            <p className="mt-3 text-xs text-muted-foreground">Claims above <span className="num">₹10,000</span> or with policy flags go to Finance after your Team Lead. Invoices must be ≤ 30 days old.</p>
          </Card>

          <Card title="Spend by category" description="Amount by claim outcome, last 100 claims">
            {items.length === 0 ? (
              <Empty icon={<Receipt />} title="No spend yet" hint="Your first claim will show up here." />
            ) : (
              <div className="h-56">
                <ResponsiveContainer>
                  <BarChart data={chart} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                    <XAxis dataKey="category" tick={axisStyle} axisLine={false} tickLine={false} interval={0} />
                    <YAxis tick={axisStyle} axisLine={false} tickLine={false} tickFormatter={(v) => `₹${Number(v) >= 1000 ? `${Math.round(Number(v) / 1000)}k` : v}`} width={44} />
                    <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => inr(v)} cursor={{ fill: 'var(--surface-hover)' }} />
                    <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12 }} />
                    <Bar dataKey="Approved" stackId="s" fill={C.approved} />
                    <Bar dataKey="Pending" stackId="s" fill={C.pending} />
                    <Bar dataKey="Rejected" stackId="s" fill={C.rejected} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </Card>
        </div>
      </div>

      <Card
        title="My claims"
        description="Approved claims are paid with the next payroll run."
        action={
          items.length > 0 && (
            <Tabs
              tabs={VIEWS.map((v) => ({ id: v.id, label: <>{v.label}<span className="num text-soft">{count(v.id)}</span></> }))}
              value={view}
              onChange={setView}
            />
          )
        }
      >
        {items.length === 0 ? (
          <Empty icon={<Receipt />} title="No expense claims yet" hint="Scan a receipt above to file your first claim." />
        ) : (
          <Table
            rows={rows}
            empty={`No ${view} claims`}
            columns={[
              { key: 'invoice_date', label: 'Invoice', render: (r) => <span className="num whitespace-nowrap">{fmtDate(r.invoice_date)}</span> },
              { key: 'merchant', label: 'Merchant', render: (r) => <span><span className="font-medium text-foreground">{r.merchant}</span>{r.gstin && <span className="num block text-[11px] text-muted-foreground">{r.gstin}</span>}</span> },
              { key: 'category', label: 'Category', render: (r) => <span className="text-muted-foreground">{title(r.category)}</span> },
              { key: 'amount', label: 'Amount', className: 'text-right', render: (r) => <span className="num font-medium text-foreground">{inr(r.amount)}</span> },
              {
                key: 'flags', label: 'Policy',
                render: (r) => (r.policy_flags?.length
                  ? <div className="flex flex-wrap gap-1">{r.policy_flags.map((p: string) => <Badge key={p} tone={p === 'DUPLICATE_RECEIPT' ? 'danger' : 'warning'}>{flagText(p)}</Badge>)}</div>
                  : <Badge tone="success"><CheckCircle2 /> OK</Badge>),
              },
              { key: 'receipt', label: 'Receipt', render: (r) => (r.receipt_hash ? <Badge tone="neutral"><ScanLine /> Scanned</Badge> : <span className="text-soft">—</span>) },
              { key: 'status', label: 'Status', render: (r) => <StatusBadge s={r.status} /> },
              { key: 'created_at', label: 'Submitted', render: (r) => <span className="num whitespace-nowrap text-xs text-muted-foreground">{fmtDate(r.created_at)}</span> },
            ]}
          />
        )}
      </Card>
    </div>
  )
}
