import { ScrollText, ShieldAlert } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Json, n, PageHeader, qs, SearchBox, Select, tip, useDebounced, useIsSuper } from '../components/kit'
import { Badge, Card, Empty, ErrorNote, Modal, Pager, Skeleton, Table, type Tone } from '../components/ui'
import { fmtDateTime, title } from '../lib/format'
import { useApi } from '../lib/hooks'
import { axisStyle } from '../lib/theme'

const actionTone = (a: string): Tone =>
  /PII|ROLE|SECURITY|MFA_DISABLED|BLOCKED|UNLOCK/.test(a) ? 'danger' : /PAYROLL|EXIT|POLICY/.test(a) ? 'warning' : /CREATED|ENABLED|PUBLISHED|APPROVE/.test(a) ? 'success' : 'primary'

export default function Audit() {
  const isSuper = useIsSuper()
  const [action, setAction] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<any>(null)
  const dq = useDebounced(q.trim(), 300)
  useEffect(() => setPage(1), [action, dq])
  const logs = useApi<any>(isSuper ? `/api/v1/admin/audit-logs${qs({ action, q: dq, page, size: 50 })}` : null)
  const perAction = useMemo(() => {
    const m: Record<string, number> = {}
    ;(logs.data?.items ?? []).forEach((r: any) => { m[r.action] = (m[r.action] ?? 0) + 1 })
    return Object.entries(m).map(([k, v]) => ({ name: k, n: v })).sort((a, b) => b.n - a.n).slice(0, 10)
  }, [logs.data])

  if (!isSuper) return <Empty title="Super Admin only" hint="Audit logs are restricted to Super Admins." icon={<ShieldAlert className="h-8 w-8" />} />
  return (
    <div className="space-y-4">
      <PageHeader title="Audit Logs" sub="Append-only trail (UPDATE/DELETE/TRUNCATE blocked by trigger) of security, payroll, PII, AI and data changes." />
      <ErrorNote error={logs.error} />
      <Card title="Most frequent actions on this page" icon={<ScrollText className="h-4 w-4 text-primary" />}>
        {perAction.length === 0 ? <Empty title="No entries" /> : (
          <div className="h-48">
            <ResponsiveContainer>
              <BarChart data={perAction} layout="vertical" margin={{ left: 10, right: 16 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
                <XAxis type="number" allowDecimals={false} {...axisStyle} />
                <YAxis type="category" dataKey="name" width={190} {...axisStyle} fontSize={10} />
                <Tooltip {...tip} />
                <Bar dataKey="n" name="Events" fill="#ec7d43" radius={[0, 6, 6, 0]} onClick={(d: any) => d?.name && setAction(d.name)} cursor="pointer" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>
      <Card title="Events" action={
        <div className="flex flex-wrap gap-2">
          <SearchBox value={q} onChange={setQ} placeholder="Actor email or entity" className="w-full sm:w-60" />
          <Select label="Action" value={action} onChange={setAction} placeholder="All actions" options={(logs.data?.actions ?? []).map((a: string) => ({ value: a, label: a }))} />
        </div>
      }>
        {logs.loading && !logs.data ? <Skeleton className="h-96" /> : (
          <>
            <Table
              rows={logs.data?.items ?? []}
              onRowClick={setOpen}
              empty="No audit events match"
              columns={[
                { key: 'occurred_at', label: 'When (IST)', render: (r) => <span className="whitespace-nowrap text-xs">{fmtDateTime(r.occurred_at)}</span> },
                { key: 'actor_email', label: 'Actor', render: (r) => <span className="text-xs">{r.actor_email ?? 'system'}</span> },
                { key: 'action', label: 'Action', render: (r) => <Badge tone={actionTone(r.action)}>{r.action}</Badge> },
                { key: 'entity', label: 'Entity', render: (r) => <span className="text-xs">{r.entity ?? '—'}{r.entity_id ? <span className="font-mono text-muted-foreground"> #{r.entity_id}</span> : ''}</span> },
                { key: 'portal', label: 'Portal', render: (r) => (r.portal ? title(r.portal) : '—') },
                { key: 'ip', label: 'IP', render: (r) => <span className="font-mono text-xs">{r.ip ?? '—'}</span> },
                { key: 'details', label: 'Details', render: (r) => { const s = JSON.stringify(r.details ?? {}); return <span className="block max-w-[260px] truncate font-mono text-[11px] text-muted-foreground">{s === '{}' ? '—' : s}</span> } },
              ]}
            />
            <Pager page={page} size={50} total={n(logs.data?.total)} onPage={setPage} />
          </>
        )}
      </Card>
      <Modal open={!!open} onClose={() => setOpen(null)} title={open ? `${open.action} · #${open.id}` : ''}>
        {open && (
          <div className="space-y-2 text-sm">
            <div><span className="text-muted-foreground">When:</span> {fmtDateTime(open.occurred_at)}</div>
            <div><span className="text-muted-foreground">Actor:</span> {open.actor_email ?? 'system'} {open.actor_user_id && <span className="text-muted-foreground">(user #{open.actor_user_id})</span>}</div>
            <div><span className="text-muted-foreground">Entity:</span> {open.entity ?? '—'} {open.entity_id && `#${open.entity_id}`}</div>
            <div><span className="text-muted-foreground">IP / portal:</span> {open.ip ?? '—'} · {open.portal ?? '—'}</div>
            <Json value={open.details} />
          </div>
        )}
      </Modal>
    </div>
  )
}
