import { Headphones, Key, Laptop, LifeBuoy, Monitor, ShieldAlert, ShieldCheck, Smartphone, Wrench } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Markdown } from '../components/Markdown'
import { Badge, Button, Card, Empty, ErrorNote, Field, Kpi, Modal, PageHeader, PageSkeleton, StatusBadge, Table, Tabs, toast } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate, title, todayIST } from '../lib/format'
import { addDays } from '../lib/dates'
import { useAction, useApi } from '../lib/hooks'

const ICONS: Record<string, typeof Laptop> = { LAPTOP: Laptop, MONITOR: Monitor, PERIPHERAL: Headphones, LICENSE: Key, PHONE: Smartphone }

function warranty(until?: string | null) {
  if (!until) return { label: 'No warranty', tone: 'neutral' as const }
  const t = todayIST()
  if (until < t) return { label: `Expired ${fmtDate(until)}`, tone: 'danger' as const }
  if (until <= addDays(t, 90)) return { label: `Expires ${fmtDate(until)}`, tone: 'warning' as const }
  return { label: `Until ${fmtDate(until)}`, tone: 'success' as const }
}

export default function Assets() {
  const assets = useApi<any[]>('/api/v1/assets/my')
  const [issue, setIssue] = useState<any>(null)
  const [type, setType] = useState('ALL')
  const navigate = useNavigate()

  if (assets.loading && !assets.data) return <PageSkeleton />
  const list = assets.data ?? []
  const types = [...new Set(list.map((a) => String(a.asset_type)))]
  const rows = type === 'ALL' ? list : list.filter((a) => a.asset_type === type)
  const tones = list.map((a) => warranty(a.warranty_until).tone)
  const count = (t: string) => tones.filter((x) => x === t).length
  const inRepair = list.filter((a) => a.status === 'IN_REPAIR' || a.repair_status).length

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Self-service"
        title="My assets"
        description="Laptops, monitors, peripherals and licences issued to you by IT."
        actions={
          <>
            <Button variant="ghost" icon={<LifeBuoy />} onClick={() => navigate('/helpdesk')}>My tickets</Button>
            <Button icon={<Wrench />} disabled={list.length === 0} onClick={() => setIssue(list[0])}>Report issue</Button>
          </>
        }
      />
      <ErrorNote error={assets.error} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Assigned assets" value={list.length} icon={<Laptop />} tone="primary" sub={`${types.length} ${types.length === 1 ? 'type' : 'types'}`} />
        <Kpi label="Under warranty" value={count('success')} icon={<ShieldCheck />} tone="success" sub={`${count('danger')} expired · ${count('neutral')} none`} />
        <Kpi label="Warranty ends ≤ 90 days" value={count('warning')} icon={<ShieldAlert />} tone="warning" sub="Ask IT about a renewal" />
        <Kpi label="In repair" value={inRepair} icon={<Wrench />} tone="info" sub="Tracked by IT" />
      </div>

      <Card title="Assigned equipment" description="Current assignments, as recorded by IT" icon={<Laptop />}>
        {list.length === 0 ? (
          <Empty title="No IT assets assigned" hint="Laptops, monitors, peripherals and licences issued to you will appear here." icon={<Laptop />} />
        ) : (
          <div className="space-y-3">
            {types.length > 1 && (
              <Tabs
                value={type}
                onChange={setType}
                tabs={[{ id: 'ALL', label: <>All <span className="num text-soft">{list.length}</span></> }, ...types.map((t) => ({ id: t, label: <>{title(t)} <span className="num text-soft">{list.filter((a) => a.asset_type === t).length}</span></> }))]}
              />
            )}
            <Table
              rows={rows}
              columns={[
                {
                  key: 'asset', label: 'Asset', render: (a) => {
                    const Icon = ICONS[a.asset_type] ?? Laptop
                    return (
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-primary-soft text-primary-ink" aria-hidden><Icon className="size-4" /></span>
                        <div className="min-w-0">
                          <div className="truncate font-medium text-foreground">{a.brand} {a.model}</div>
                          <div className="text-xs text-muted-foreground">{title(a.asset_type)}</div>
                        </div>
                      </div>
                    )
                  },
                },
                { key: 'asset_tag', label: 'Tag', render: (a) => <span className="num text-xs">{a.asset_tag}</span> },
                { key: 'serial_number', label: 'Serial', className: 'hidden md:table-cell', render: (a) => <span className="num block max-w-[160px] truncate text-xs text-muted-foreground" title={a.serial_number}>{a.serial_number}</span> },
                { key: 'assigned_at', label: 'Assigned', className: 'hidden lg:table-cell', render: (a) => <span className="num whitespace-nowrap text-xs">{fmtDate(a.assigned_at)}</span> },
                { key: 'condition_out', label: 'Condition', className: 'hidden lg:table-cell', render: (a) => title(a.condition_out) },
                {
                  key: 'warranty', label: 'Warranty', render: (a) => {
                    const w = warranty(a.warranty_until)
                    return <Badge tone={w.tone}>{w.tone === 'success' ? <ShieldCheck /> : <ShieldAlert />}{w.label}</Badge>
                  },
                },
                {
                  key: 'status', label: 'Status', render: (a) => (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge s={a.status} />
                      {a.repair_status && <Badge tone="warning">Repair: {a.repair_status}</Badge>}
                    </div>
                  ),
                },
                {
                  key: 'action', label: <span className="sr-only">Actions</span>, className: 'text-right', render: (a) => (
                    <Button size="sm" variant="ghost" aria-label={`Report issue with ${a.asset_tag}`} onClick={() => setIssue(a)} icon={<Wrench />}>Report</Button>
                  ),
                },
              ]}
            />
          </div>
        )}
        <div className="panel-inset mt-3 flex items-start gap-2 px-3 py-2.5 text-[12.5px] text-muted-foreground">
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
          <span><span className="font-medium text-foreground">Lost or stolen device?</span> Report it immediately — it's treated as a P1 security incident.</span>
        </div>
      </Card>

      <IssueModal asset={issue} assets={list} onClose={() => setIssue(null)} />
    </div>
  )
}

function IssueModal({ asset: initial, assets, onClose }: { asset: any; assets: any[]; onClose: () => void }) {
  const navigate = useNavigate()
  const [pick, setPick] = useState('')
  const [problem, setProblem] = useState('')
  const [details, setDetails] = useState('')
  const [priority, setPriority] = useState('')
  const [done, setDone] = useState<any>(null)
  const asset = assets.find((a) => String(a.id) === pick) ?? initial
  const close = () => {
    setPick('')
    setProblem('')
    setDetails('')
    setPriority('')
    setDone(null)
    onClose()
  }
  const submit = useAction(async () => {
    const res = await api('/api/v1/helpdesk/tickets', {
      body: {
        subject: `${asset.asset_tag} · ${asset.brand} ${asset.model}: ${problem.trim()}`.slice(0, 200),
        description: `${details.trim() || problem.trim()}\n\nAsset: ${asset.asset_tag} (${title(asset.asset_type)}), serial ${asset.serial_number}, warranty ${asset.warranty_until ?? 'n/a'}.`,
        category: 'IT_HARDWARE',
        ...(priority ? { priority } : {}),
      },
    })
    setDone(res)
    toast(`Ticket ${res.ticket_no} raised · ${res.priority}`)
  })

  return (
    <Modal open={!!initial} onClose={close} title={asset ? `Report issue · ${asset.asset_tag}` : 'Report issue'}>
      {done ? (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2"><Badge tone="success"><span className="num">{done.ticket_no}</span></Badge><StatusBadge s={done.priority} /><Badge tone="neutral">{done.team}</Badge></div>
          {done.suggested_resolution && (
            <div className="panel-inset p-3">
              <div className="eyebrow mb-1">Try this while IT picks it up</div>
              <Markdown text={String(done.suggested_resolution)} />
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => { close(); navigate('/helpdesk') }}>Open Helpdesk</Button>
            <Button onClick={close}>Done</Button>
          </div>
        </div>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            if (problem.trim().length >= 4) submit.run()
          }}
        >
          {assets.length > 1 && (
            <Field label="Asset">
              <select className="field" value={asset ? String(asset.id) : ''} onChange={(e) => setPick(e.target.value)}>
                {assets.map((a) => <option key={a.id} value={String(a.id)}>{a.asset_tag} · {a.brand} {a.model}</option>)}
              </select>
            </Field>
          )}
          <Field label="What's wrong?">
            <input className="field" required minLength={4} maxLength={120} value={problem} onChange={(e) => setProblem(e.target.value)} placeholder="e.g. Battery drains in 2 hours" />
          </Field>
          <Field label="Details (optional)">
            <textarea className="field min-h-24" maxLength={3500} value={details} onChange={(e) => setDetails(e.target.value)} placeholder="When did it start? Any error messages?" />
          </Field>
          <Field label="Priority" hint="Leave on auto and AI triage will set it (P1 security/outage → P4 request).">
            <select className="field" value={priority} onChange={(e) => setPriority(e.target.value)}>
              <option value="">Auto (AI triage)</option>
              <option value="P1">P1 · Blocked / lost device (4h SLA)</option>
              <option value="P2">P2 · Major impact (8h SLA)</option>
              <option value="P3">P3 · Normal (24h SLA)</option>
              <option value="P4">P4 · Request (72h SLA)</option>
            </select>
          </Field>
          <ErrorNote error={submit.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
            <Button type="submit" loading={submit.busy} disabled={problem.trim().length < 4}>Raise IT ticket</Button>
          </div>
        </form>
      )}
    </Modal>
  )
}
