import { AlertTriangle, CircleCheck, History, KeyRound, Laptop, Monitor, Mouse, PackagePlus, PackageSearch, RefreshCw, ShieldAlert, Smartphone, UserCheck, Wrench } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { EmployeePicker, money, n, qs, SearchBox, Select, useDebounced, type EmpLite } from '../components/kit'
import { Avatar, Badge, Button, Card, cx, Empty, ErrorNote, Field, Kpi, Modal, PageHeader, Pager, Progress, Skeleton, Table, Tabs, toast, toneColor, type Tone } from '../components/ui'
import { api, ApiError } from '../lib/api'
import { fmtDate, fmtDateTime, inr, title, todayIST } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { axisStyle, gridStroke, tooltipStyle } from '../lib/theme'

type AssetType = 'LAPTOP' | 'MONITOR' | 'PERIPHERAL' | 'LICENSE' | 'PHONE'
type AssetStatus = 'AVAILABLE' | 'ASSIGNED' | 'IN_REPAIR' | 'RETIRED'
type Filter = 'ALL' | AssetStatus
type Stat = { asset_type: string; status: string; n: number }

const PAGE = 50
const TYPES: AssetType[] = ['LAPTOP', 'MONITOR', 'PERIPHERAL', 'LICENSE', 'PHONE']
const TYPE_META: Record<AssetType, { label: string; icon: ReactNode }> = {
  LAPTOP: { label: 'Laptop', icon: <Laptop /> },
  MONITOR: { label: 'Monitor', icon: <Monitor /> },
  PERIPHERAL: { label: 'Peripheral', icon: <Mouse /> },
  LICENSE: { label: 'License', icon: <KeyRound /> },
  PHONE: { label: 'Phone', icon: <Smartphone /> },
}
/** Stacking order bottom-to-top: in use, ready, in the shop, written off. */
const STATUSES: AssetStatus[] = ['ASSIGNED', 'AVAILABLE', 'IN_REPAIR', 'RETIRED']
const STATUS_META: Record<AssetStatus, { label: string; tone: Tone }> = {
  ASSIGNED: { label: 'Assigned', tone: 'info' },
  AVAILABLE: { label: 'Available', tone: 'success' },
  IN_REPAIR: { label: 'In repair', tone: 'warning' },
  RETIRED: { label: 'Retired', tone: 'neutral' },
}
const CONDITION_TONE: Record<string, Tone> = { GOOD: 'success', FAIR: 'warning', DAMAGED: 'danger' }

const typeLabel = (t?: string | null) => TYPE_META[t as AssetType]?.label ?? title(t)
const statusMeta = (s?: string | null): { label: string; tone: Tone } => STATUS_META[s as AssetStatus] ?? { label: title(s) || '—', tone: 'neutral' }

/** IST calendar date `days` from now, as YYYY-MM-DD (matches the API's current_date + 90). */
const istDay = (days: number) => new Date(Date.now() + days * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
function warranty(d?: string | null): 'none' | 'expired' | 'expiring' | 'ok' {
  if (!d) return 'none'
  const day = d.slice(0, 10)
  if (day < todayIST()) return 'expired'
  return day <= istDay(90) ? 'expiring' : 'ok'
}

// Tick text uses fill (a `stroke` inside `tick` would outline the glyphs in Recharts 3).
const tick = { fill: axisStyle.stroke, fontSize: axisStyle.fontSize }
const Dot = ({ tone }: { tone: Tone }) => <i aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: toneColor(tone) }} />

function AssetStatusBadge({ s }: { s?: string | null }) {
  const m = statusMeta(s)
  return (
    <Badge tone={m.tone}>
      <span aria-hidden className="size-1.5 rounded-full" style={{ background: toneColor(m.tone) }} />
      {m.label}
    </Badge>
  )
}

function TypeTile({ type, size = 'md' }: { type?: string | null; size?: 'sm' | 'md' }) {
  return (
    <span aria-hidden className={cx('grid shrink-0 place-items-center rounded-[8px] border border-border bg-panel text-muted-foreground', size === 'sm' ? 'size-6 [&>svg]:size-3.5' : 'size-8 [&>svg]:size-4')}>
      {TYPE_META[type as AssetType]?.icon ?? <PackageSearch />}
    </span>
  )
}

export default function Assets() {
  const [q, setQ] = useState('')
  const [type, setType] = useState('')
  const [status, setStatus] = useState<Filter>('ALL')
  const [page, setPage] = useState(1)
  const dq = useDebounced(q.trim(), 300)
  useEffect(() => setPage(1), [dq, type, status])
  const a = useApi<any>(`/api/v1/admin/assets${qs({ q: dq, asset_type: type, status: status === 'ALL' ? '' : status, page, size: PAGE })}`)
  const [hist, setHist] = useState<any>(null)
  const [assign, setAssign] = useState<any>(null)
  const [stat, setStat] = useState<any>(null)
  const [creating, setCreating] = useState(false)

  // Copilot actions broadcast this after a confirmed write; refresh the inventory.
  const { reload } = a
  useEffect(() => {
    const h = () => reload()
    window.addEventListener('cgs:data-changed', h)
    return () => window.removeEventListener('cgs:data-changed', h)
  }, [reload])

  // `stats` is fleet-wide (independent of the filters below), grouped by type x status.
  const stats: Stat[] = useMemo(() => (a.data?.stats ?? []).map((s: any) => ({ asset_type: s.asset_type, status: s.status, n: n(s.n) })), [a.data])
  const sum = (pred: (s: Stat) => boolean) => stats.filter(pred).reduce((t, s) => t + s.n, 0)
  const total = sum(() => true)
  const count = (st: AssetStatus) => sum((s) => s.status === st)
  const assigned = count('ASSIGNED')
  const retired = count('RETIRED')
  const inService = total - retired
  const expiring = n(a.data?.warranty_expiring_90d)

  const chart = useMemo(() => {
    const rows = TYPES.map((t) => {
      const row: Record<string, string | number> = { name: TYPE_META[t].label, total: 0 }
      STATUSES.forEach((s) => {
        const v = stats.filter((x) => x.asset_type === t && x.status === s).reduce((acc, x) => acc + x.n, 0)
        row[s] = v
        row.total = Number(row.total) + v
      })
      return row
    })
    return rows.filter((r) => Number(r.total) > 0)
  }, [stats])

  // Tab counts follow the type filter exactly (stats are per type x status); free-text search is not reflected, so hide them then.
  const tabCount = (st: Filter) => sum((s) => (st === 'ALL' || s.status === st) && (!type || s.asset_type === type))
  const tabs: { id: Filter; label: ReactNode }[] = (['ALL', 'AVAILABLE', 'ASSIGNED', 'IN_REPAIR', 'RETIRED'] as Filter[]).map((id) => ({
    id,
    label: (
      <>
        {id === 'ALL' ? 'All' : STATUS_META[id].label}
        {a.data && !dq && <span className="num text-[11px] text-soft">{tabCount(id).toLocaleString('en-IN')}</span>}
      </>
    ),
  }))

  const items: any[] = a.data?.items ?? []
  const matching = n(a.data?.total)
  const filtered = !!(dq || type || status !== 'ALL')
  const clear = () => {
    setQ('')
    setType('')
    setStatus('ALL')
  }

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Operations"
        title="IT Assets"
        description="Inventory, custody chain, repairs and warranty tracking for company hardware and licenses."
        actions={
          <>
            <Button variant="ghost" icon={<RefreshCw />} loading={a.loading && !!a.data} onClick={() => a.reload()}>Refresh</Button>
            <Button icon={<PackagePlus />} onClick={() => setCreating(true)}>Add asset</Button>
          </>
        }
      />
      <ErrorNote error={a.error} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Total assets" value={total} icon={<Laptop />} tone="primary" sub={<><span className="num">{inService.toLocaleString('en-IN')}</span> in service · <span className="num">{retired.toLocaleString('en-IN')}</span> retired</>} />
        <Kpi label="Assigned" value={assigned} icon={<UserCheck />} tone="info" sub={total ? <><span className="num">{Math.round((100 * assigned) / total)}%</span> utilisation</> : undefined} />
        <Kpi label="Available" value={count('AVAILABLE')} icon={<CircleCheck />} tone="success" sub={<><span className="num">{count('IN_REPAIR').toLocaleString('en-IN')}</span> in repair</>} />
        <Kpi label="Warranty expiring" value={expiring} icon={<ShieldAlert />} tone="warning" sub="Within the next 90 days" />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="Inventory by type" description="All assets, stacked by status">
          {a.loading && !a.data ? <Skeleton className="h-60" /> : chart.length === 0 ? (
            <Empty icon={<Laptop />} title="No assets registered yet" hint="Add the first laptop, monitor or license to start tracking custody." />
          ) : (
            <>
              <div className="h-60" role="img" aria-label={`Assets by type: ${chart.map((r) => `${r.name} ${r.total}`).join(', ')}`}>
                <ResponsiveContainer>
                  <BarChart data={chart} margin={{ left: -12, right: 4, top: 4 }}>
                    <CartesianGrid stroke={gridStroke} vertical={false} strokeDasharray="3 3" />
                    <XAxis dataKey="name" tick={tick} axisLine={false} tickLine={false} interval={0} />
                    <YAxis allowDecimals={false} tick={tick} axisLine={false} tickLine={false} />
                    <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--surface-hover)' }} itemStyle={{ color: 'var(--foreground)' }} labelStyle={{ color: 'var(--muted-foreground)' }} />
                    {STATUSES.map((s, i) => (
                      <Bar key={s} dataKey={s} name={STATUS_META[s].label} stackId="a" fill={toneColor(STATUS_META[s].tone)} maxBarSize={56} radius={i === STATUSES.length - 1 ? [4, 4, 0, 0] : undefined} />
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-muted-foreground" aria-label="Chart legend">
                {STATUSES.map((s) => <li key={s} className="flex items-center gap-1.5"><Dot tone={STATUS_META[s].tone} />{STATUS_META[s].label}</li>)}
              </ul>
            </>
          )}
        </Card>

        <Card title="Fleet by status" description="Share of all assets · select one to filter the inventory">
          {a.loading && !a.data ? <Skeleton className="h-60" /> : (
            <>
              <ul className="-mx-2 space-y-0.5">
                {STATUSES.map((s) => {
                  const c = count(s)
                  const pct = total ? (100 * c) / total : 0
                  const on = status === s
                  return (
                    <li key={s}>
                      <button
                        type="button" aria-pressed={on} onClick={() => setStatus(on ? 'ALL' : s)}
                        className={cx('w-full rounded-[10px] px-2 py-2 text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', on && 'bg-hover')}
                      >
                        <span className="mb-1.5 flex items-center justify-between gap-2 text-[13px]">
                          <span className="flex items-center gap-2 font-medium text-foreground"><Dot tone={STATUS_META[s].tone} />{STATUS_META[s].label}</span>
                          <span className="num text-[12px] text-muted-foreground"><span className="text-foreground">{c.toLocaleString('en-IN')}</span> · {Math.round(pct)}%</span>
                        </span>
                        <span aria-hidden className="block"><Progress value={pct} tone={STATUS_META[s].tone} /></span>
                      </button>
                    </li>
                  )
                })}
              </ul>
              <dl className="mt-3 grid grid-cols-2 gap-3 border-t border-border pt-3 text-xs">
                <div>
                  <dt className="text-muted-foreground">In-service utilisation</dt>
                  <dd className="num mt-0.5 text-[15px] font-semibold text-foreground">{inService ? `${Math.round((100 * assigned) / inService)}%` : '—'}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Warranty expiring · 90d</dt>
                  <dd className={cx('num mt-0.5 text-[15px] font-semibold', expiring ? 'text-warning' : 'text-foreground')}>{expiring.toLocaleString('en-IN')}</dd>
                </div>
              </dl>
            </>
          )}
        </Card>
      </div>

      <Card
        title="Inventory"
        description={a.data ? <><span className="num">{matching.toLocaleString('en-IN')}</span> {matching === 1 ? 'asset' : 'assets'}{filtered ? ' match the filters' : ' · sorted by tag'}</> : 'Loading inventory…'}
        action={filtered ? <Button size="sm" variant="subtle" onClick={clear}>Clear filters</Button> : undefined}
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <Tabs tabs={tabs} value={status} onChange={setStatus} />
          <div className="flex w-full flex-wrap gap-2 sm:w-auto">
            <SearchBox value={q} onChange={setQ} placeholder="Tag, serial or assignee" className="min-w-0 flex-1 sm:w-60 sm:flex-none" />
            <Select label="Asset type" value={type} onChange={setType} placeholder="All types" options={TYPES.map((t) => ({ value: t, label: TYPE_META[t].label }))} />
          </div>
        </div>

        {a.loading && !a.data ? <Skeleton className="h-80" /> : items.length === 0 ? (
          <div className="panel-inset">
            <Empty
              icon={<PackageSearch />}
              title={filtered ? 'No assets match these filters' : 'No assets yet'}
              hint={filtered ? 'Try another tag, serial number or assignee, or clear the filters.' : 'Use "Add asset" to register hardware and licenses.'}
            />
            {filtered && <div className="-mt-6 flex justify-center pb-6"><Button size="sm" variant="ghost" onClick={clear}>Clear filters</Button></div>}
          </div>
        ) : (
          <>
            <div aria-busy={a.loading} className={cx('transition-opacity', a.loading && 'opacity-60')}>
              <Table
                rows={items}
                columns={[
                  {
                    key: 'tag', label: 'Asset', render: (x) => (
                      <div className="flex items-center gap-2.5 py-1.5">
                        <TypeTile type={x.asset_type} />
                        <div className="min-w-0">
                          <div className="num text-[12.5px] font-semibold text-foreground">{x.asset_tag}</div>
                          <div className="truncate text-[12.5px] text-medium">{x.brand} {x.model}</div>
                          <div className="num text-[11px] text-soft">S/N {x.serial_number}</div>
                        </div>
                      </div>
                    ),
                  },
                  { key: 'type', label: 'Type', className: 'hidden md:table-cell', render: (x) => <span className="text-muted-foreground">{typeLabel(x.asset_type)}</span> },
                  {
                    key: 'status', label: 'Status', render: (x) => (
                      <div>
                        <AssetStatusBadge s={x.status} />
                        {x.repair_status && <div className="mt-0.5 max-w-[180px] truncate text-[11px] text-muted-foreground" title={x.repair_status}>{x.repair_status}</div>}
                      </div>
                    ),
                  },
                  {
                    key: 'who', label: 'Assigned to', render: (x) => (x.assigned_to ? (
                      <div className="flex items-center gap-2">
                        <Avatar name={x.assigned_to} size={26} />
                        <div className="min-w-0">
                          <div className="truncate text-[13px] text-foreground">{x.assigned_to}</div>
                          <div className="text-[11px] text-muted-foreground"><span className="num">{x.emp_code}</span> · since {fmtDate(x.assigned_at)}</div>
                        </div>
                      </div>
                    ) : <span className="text-soft">—</span>),
                  },
                  {
                    key: 'cost', label: 'Cost', className: 'text-right', render: (x) => (
                      <div>
                        <div className="num text-foreground">{inr(x.purchase_cost)}</div>
                        <div className="text-[11px] text-muted-foreground">Bought {fmtDate(x.purchase_date)}</div>
                      </div>
                    ),
                  },
                  {
                    key: 'warranty', label: 'Warranty', render: (x) => {
                      const w = warranty(x.warranty_until)
                      if (w === 'none') return <span className="text-soft">—</span>
                      return (
                        <div className="flex flex-col items-start gap-0.5">
                          <span className={cx('num text-[12.5px]', w === 'expired' ? 'text-soft' : w === 'expiring' ? 'text-warning' : 'text-foreground')}>{fmtDate(x.warranty_until)}</span>
                          {w === 'expiring' && <Badge tone="warning">Expiring</Badge>}
                          {w === 'expired' && <Badge tone="neutral">Expired</Badge>}
                        </div>
                      )
                    },
                  },
                  {
                    key: 'act', label: <span className="sr-only">Actions</span>, className: 'text-right', render: (x) => (
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="subtle" aria-label={`Custody history of ${x.asset_tag}`} title="Custody history" icon={<History />} onClick={() => setHist(x)} />
                        {x.status === 'AVAILABLE' && <Button size="sm" variant="ghost" aria-label={`Assign ${x.asset_tag}`} icon={<UserCheck />} onClick={() => setAssign(x)}>Assign</Button>}
                        {x.status !== 'RETIRED' && (
                          <Button size="sm" variant="ghost" aria-label={`${x.status === 'ASSIGNED' ? 'Return / repair' : 'Update status of'} ${x.asset_tag}`} icon={<Wrench />} onClick={() => setStat(x)}>
                            {x.status === 'ASSIGNED' ? 'Return / repair' : 'Status'}
                          </Button>
                        )}
                      </div>
                    ),
                  },
                ]}
              />
            </div>
            <Pager page={page} size={PAGE} total={matching} onPage={setPage} />
          </>
        )}
      </Card>

      <HistoryModal asset={hist} onClose={() => setHist(null)} />
      <AssignModal asset={assign} onClose={() => setAssign(null)} onDone={() => { setAssign(null); a.reload() }} />
      <StatusModal asset={stat} onClose={() => setStat(null)} onDone={() => { setStat(null); a.reload() }} />
      <CreateAsset open={creating} onClose={() => setCreating(false)} onDone={() => { setCreating(false); a.reload() }} />
    </div>
  )
}

/** Compact identity strip for an asset, used at the top of every dialog. */
function AssetSummary({ asset, extra }: { asset: any; extra?: ReactNode }) {
  return (
    <div className="panel-inset flex items-center gap-3 px-3 py-2.5">
      <TypeTile type={asset.asset_type} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium text-foreground">{asset.brand} {asset.model}</div>
        <div className="truncate text-[11.5px] text-muted-foreground">
          {typeLabel(asset.asset_type)} · <span className="num">S/N {asset.serial_number}</span> · <span className="num">{inr(asset.purchase_cost)}</span>
        </div>
      </div>
      {extra ?? <AssetStatusBadge s={asset.status} />}
    </div>
  )
}

function HistoryModal({ asset, onClose }: { asset: any; onClose: () => void }) {
  return (
    <Modal open={!!asset} onClose={onClose} title={asset ? `Custody history · ${asset.asset_tag}` : ''} wide>
      {/* Keyed per asset so a previous asset's history never flashes while the next one loads. */}
      {asset && <HistoryBody key={asset.id} asset={asset} />}
    </Modal>
  )
}

function HistoryBody({ asset }: { asset: any }) {
  const h = useApi<any[]>(`/api/v1/admin/assets/${asset.id}/history`)
  const days = (from: string, to?: string | null) => Math.max(0, Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 864e5))
  return (
    <div className="space-y-4">
      <AssetSummary asset={asset} />
      <ErrorNote error={h.error} />
      {h.loading || !h.data ? (h.error ? null : <Skeleton className="h-40" />) : h.data.length === 0 ? (
        <Empty icon={<History />} title="Never assigned" hint="This asset has no custody records yet." />
      ) : (
        <ol className="relative ml-2 space-y-4 border-l border-border pl-6" aria-label="Custody records, newest first">
          {h.data.map((s) => {
            const current = !s.returned_at
            const d = days(s.assigned_at, s.returned_at)
            return (
              <li key={s.id} className="relative">
                <span aria-hidden className={cx('absolute -left-[31px] top-1.5 size-2.5 rounded-full ring-4 ring-card', current ? 'bg-info' : 'bg-border-strong')} />
                <div className="flex flex-wrap items-center gap-2">
                  <Avatar name={s.full_name} size={22} />
                  <span className="text-[13px] font-medium text-foreground">{s.full_name}</span>
                  <span className="num text-[11.5px] text-muted-foreground">{s.emp_code}</span>
                  {current && <Badge tone="info">Current holder</Badge>}
                </div>
                <div className="mt-1 text-[12.5px] text-muted-foreground">
                  {fmtDateTime(s.assigned_at)} → {current ? 'present' : fmtDateTime(s.returned_at)}
                  <span className="num"> · {d.toLocaleString('en-IN')} {d === 1 ? 'day' : 'days'}</span>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px] text-muted-foreground">
                  <Badge tone={CONDITION_TONE[s.condition_out] ?? 'neutral'}>Out: {title(s.condition_out)}</Badge>
                  {s.condition_in && <Badge tone={CONDITION_TONE[s.condition_in] ?? 'neutral'}>In: {title(s.condition_in)}</Badge>}
                  {s.notes && <span className="min-w-0">{s.notes}</span>}
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}

function AssignModal({ asset, onClose, onDone }: { asset: any; onClose: () => void; onDone: () => void }) {
  const [emp, setEmp] = useState<EmpLite | null>(null)
  const save = useAction(async () => {
    await api(`/api/v1/admin/assets/${asset.id}/assign`, { body: { employee_id: emp!.id } })
    toast(`${asset.asset_tag} assigned to ${emp!.full_name}`)
    onDone()
  })
  const { setError } = save
  useEffect(() => {
    setEmp(null)
    setError(null)
  }, [asset, setError])
  return (
    <Modal open={!!asset} onClose={onClose} title={asset ? `Assign ${asset.asset_tag}` : ''}>
      {asset && (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.run() }}>
          <AssetSummary asset={asset} />
          <Field label="Employee" hint="They receive an in-app notification with the asset details.">
            <EmployeePicker value={emp} onPick={setEmp} />
          </Field>
          <ErrorNote error={save.error} />
          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" icon={<UserCheck />} loading={save.busy} disabled={!emp}>Assign</Button>
          </div>
        </form>
      )}
    </Modal>
  )
}

function StatusModal({ asset, onClose, onDone }: { asset: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ status: 'AVAILABLE', repair_status: '', condition_in: 'GOOD' })
  const save = useAction(async () => {
    if (f.status === 'RETIRED' && !window.confirm(`Retire ${asset.asset_tag}? It will leave the available pool.`)) return
    await api(`/api/v1/admin/assets/${asset.id}/status`, { body: { status: f.status, repair_status: f.repair_status || null, condition_in: asset.status === 'ASSIGNED' ? f.condition_in : null } })
    toast(`${asset.asset_tag} → ${title(f.status)}`)
    onDone()
  })
  const { setError } = save
  useEffect(() => {
    setF({ status: 'AVAILABLE', repair_status: asset?.repair_status ?? '', condition_in: 'GOOD' })
    setError(null)
  }, [asset, setError])
  const withEmployee = asset?.status === 'ASSIGNED'
  return (
    <Modal open={!!asset} onClose={onClose} title={asset ? `Update ${asset.asset_tag}` : ''}>
      {asset && (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.run() }}>
          <AssetSummary asset={asset} />
          {withEmployee && (
            <p className="flex items-start gap-2 rounded-[10px] border border-info/25 bg-info/8 px-3 py-2.5 text-[13px] text-info">
              <UserCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span>Currently with <b className="font-semibold">{asset.assigned_to}</b>. Saving records the return.</span>
            </p>
          )}
          <div className={cx('grid gap-3', withEmployee && 'sm:grid-cols-2')}>
            <Field label="New status">
              <select className="field" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
                {(['AVAILABLE', 'IN_REPAIR', 'RETIRED'] as AssetStatus[]).map((s) => <option key={s} value={s}>{STATUS_META[s].label}</option>)}
              </select>
            </Field>
            {withEmployee && (
              <Field label="Condition on return">
                <select className="field" value={f.condition_in} onChange={(e) => setF({ ...f, condition_in: e.target.value })}>
                  {['GOOD', 'FAIR', 'DAMAGED'].map((c) => <option key={c} value={c}>{title(c)}</option>)}
                </select>
              </Field>
            )}
          </div>
          <Field label="Repair / notes" hint="e.g. Battery replacement with Dell service, ETA 5 days">
            <input className="field" maxLength={200} value={f.repair_status} onChange={(e) => setF({ ...f, repair_status: e.target.value })} />
          </Field>
          {f.status === 'RETIRED' && (
            <p className="flex items-start gap-2 rounded-[10px] border border-danger/25 bg-danger/8 px-3 py-2.5 text-[13px] text-danger">
              <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span>Retiring removes {asset.asset_tag} from the available pool. You will be asked to confirm.</span>
            </p>
          )}
          <ErrorNote error={save.error} />
          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant={f.status === 'RETIRED' ? 'danger' : 'primary'} loading={save.busy}>{f.status === 'RETIRED' ? 'Retire asset' : 'Save'}</Button>
          </div>
        </form>
      )}
    </Modal>
  )
}

function CreateAsset({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const empty = { asset_type: 'LAPTOP', brand: '', model: '', serial_number: '', purchase_date: todayIST(), purchase_cost: '', warranty_until: '' }
  const [f, setF] = useState(empty)
  // 409 from the API = serial number already registered; pin the message to the serial field until it is edited.
  const [dup, setDup] = useState<{ serial: string; message: string } | null>(null)
  const serialRef = useRef<HTMLInputElement>(null)
  const dupId = useId()
  const save = useAction(async () => {
    let r: any
    try {
      r = await api('/api/v1/admin/assets', { body: { ...f, purchase_cost: Number(f.purchase_cost), warranty_until: f.warranty_until || null } })
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setDup({ serial: f.serial_number, message: e.message })
        requestAnimationFrame(() => serialRef.current?.focus())
        return
      }
      throw e
    }
    toast(`${r.asset_tag} added (${money(r.purchase_cost)})`)
    setF(empty)
    setDup(null)
    onDone()
  })
  const { setError } = save
  useEffect(() => {
    if (!open) return
    setDup(null)
    setError(null)
  }, [open, setError])
  const dupActive = !!dup && dup.serial === f.serial_number
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })

  return (
    <Modal open={open} onClose={onClose} title="Add asset">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.run() }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Type" hint={<>Tag is generated: <span className="num">CGS-{f.asset_type.slice(0, 3)}-xxxxx</span></>}>
            <select className="field" value={f.asset_type} onChange={set('asset_type')}>
              {TYPES.map((t) => <option key={t} value={t}>{TYPE_META[t].label}</option>)}
            </select>
          </Field>
          <Field label="Brand"><input className="field" required maxLength={40} value={f.brand} onChange={set('brand')} placeholder="Dell" /></Field>
          <Field label="Model"><input className="field" required maxLength={80} value={f.model} onChange={set('model')} placeholder="Latitude 7450" /></Field>
          <Field
            label="Serial number"
            hint={dupActive ? (
              <span id={dupId} role="alert" className="flex items-start gap-1 text-danger"><AlertTriangle aria-hidden className="mt-px size-3.5 shrink-0" />{dup?.message}</span>
            ) : 'As printed on the device or license certificate'}
          >
            <input
              ref={serialRef} className={cx('field num', dupActive && '!border-danger')} required minLength={4} maxLength={60}
              aria-invalid={dupActive || undefined} aria-describedby={dupActive ? dupId : undefined}
              value={f.serial_number} onChange={set('serial_number')}
            />
          </Field>
          <Field label="Purchase date"><input className="field" type="date" required value={f.purchase_date} onChange={set('purchase_date')} /></Field>
          <Field label="Cost (₹)" hint={f.purchase_cost ? inr(f.purchase_cost) : undefined}>
            <input className="field num" type="number" inputMode="decimal" min={1} step="0.01" required value={f.purchase_cost} onChange={set('purchase_cost')} />
          </Field>
          <Field label="Warranty until (optional)"><input className="field" type="date" min={f.purchase_date} value={f.warranty_until} onChange={set('warranty_until')} /></Field>
        </div>
        <ErrorNote error={save.error} />
        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" icon={<PackagePlus />} loading={save.busy}>Add asset</Button>
        </div>
      </form>
    </Modal>
  )
}
