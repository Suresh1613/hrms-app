import { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { fmtDate, title } from '../lib/format'
import { axisStyle, PALETTE } from '../lib/theme'
import { n, Select, tip } from './kit'
import { Markdown } from './Markdown'
import { AiBadge, Badge, Empty, Table } from './ui'

export type Finding = { type: string; severity: 'HIGH' | 'MEDIUM' | string; emp_code: string | null; employee: string | null; detail: string }
export type AnomalyReportData = {
  scanned_at?: string
  employees_scanned?: number
  summary: { total: number; high: number; by_type: Record<string, number> }
  findings: Finding[]
  narrative?: string
  ai_mode?: string
}

/** Payroll anomaly scan result: summary, by-type chart, AI narrative and filterable findings. */
export function AnomalyReport({ report }: { report: AnomalyReportData }) {
  const [type, setType] = useState('')
  const [sev, setSev] = useState('')
  const byType = useMemo(() => Object.entries(report.summary?.by_type ?? {}).map(([k, v]) => ({ type: title(k), n: n(v) })), [report])
  const rows = report.findings.filter((f) => (!type || f.type === type) && (!sev || f.severity === sev))
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={report.summary.total ? 'warning' : 'success'}>{report.summary.total} findings</Badge>
        <Badge tone={report.summary.high ? 'danger' : 'success'}>{report.summary.high} high severity</Badge>
        {report.employees_scanned != null && <span className="text-muted-foreground">{report.employees_scanned.toLocaleString('en-IN')} payslips scanned</span>}
        {report.scanned_at && <span className="text-muted-foreground">· {fmtDate(report.scanned_at)}</span>}
        <span className="ml-auto"><AiBadge mode={report.ai_mode} /></span>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="h-56">
          <ResponsiveContainer>
            <BarChart data={byType} layout="vertical" margin={{ left: 20, right: 16 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
              <XAxis type="number" allowDecimals={false} {...axisStyle} />
              <YAxis type="category" dataKey="type" width={140} {...axisStyle} />
              <Tooltip {...tip} />
              <Bar dataKey="n" name="Findings" radius={[0, 8, 8, 0]}>
                {byType.map((_, i) => <Cell key={i} fill={PALETTE[(i + 3) % PALETTE.length]} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="panel-inset max-h-56 overflow-y-auto p-4 scrollbar-thin">
          {report.narrative ? <Markdown text={report.narrative} /> : <span className="text-sm text-muted-foreground">No narrative</span>}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Select label="Finding type" value={type} onChange={setType} placeholder="All types" options={Object.keys(report.summary?.by_type ?? {})} />
        <Select label="Severity" value={sev} onChange={setSev} placeholder="All severities" options={['HIGH', 'MEDIUM']} />
      </div>
      {report.findings.length === 0 ? (
        <Empty title="Clean run" hint="No net-pay swings, duplicate receipts, unapproved absences or statutory mismatches found." />
      ) : (
        <Table
          rows={rows.slice(0, 300)}
          columns={[
            { key: 'severity', label: 'Severity', render: (f) => <Badge tone={f.severity === 'HIGH' ? 'danger' : 'warning'}>{f.severity}</Badge> },
            { key: 'type', label: 'Type', render: (f) => title(f.type) },
            { key: 'emp', label: 'Employee', render: (f) => <span>{f.employee ?? '—'} <span className="text-muted-foreground">{f.emp_code}</span></span> },
            { key: 'detail', label: 'Detail' },
          ]}
        />
      )}
    </div>
  )
}
