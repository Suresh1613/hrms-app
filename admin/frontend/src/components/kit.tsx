import { Lock, Search, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { useAuth } from '../lib/auth'
import { inr } from '../lib/format'
import { useApi } from '../lib/hooks'
import { tooltipStyle } from '../lib/theme'
import { Avatar } from './ui'

/** Shared page helpers for the admin pages (kept tiny on purpose). */

export const useIsSuper = () => useAuth().user?.role === 'SUPER_ADMIN'
export const n = (v: unknown) => Number(v ?? 0) || 0

/** Compact INR for big payroll totals: ₹12.4 Cr / ₹8.2 L / ₹4,500. */
export function money(v: unknown) {
  const x = n(v)
  if (Math.abs(x) >= 1e7) return `₹${(x / 1e7).toFixed(2)} Cr`
  if (Math.abs(x) >= 1e5) return `₹${(x / 1e5).toFixed(1)} L`
  return inr(x)
}

/** Build a query string, skipping empty values. */
export function qs(o: Record<string, unknown>) {
  const p = new URLSearchParams()
  Object.entries(o).forEach(([k, v]) => v !== undefined && v !== null && v !== '' && p.set(k, String(v)))
  const s = p.toString()
  return s ? `?${s}` : ''
}

export function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

/** Re-render every `ms` (live SLA countdowns). */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(t)
  }, [ms])
  return now
}

/** Recharts tooltip props in the surface theme. */
export const tip = { contentStyle: tooltipStyle, cursor: { fill: 'rgba(129,140,248,0.08)' }, itemStyle: { color: 'var(--foreground)' }, labelStyle: { color: 'var(--muted-foreground)' } }

export function PageHeader({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">{title}</h1>
        {sub && <p className="mt-0.5 text-sm text-muted-foreground">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

export function LockNote({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-2xl bg-warning/10 px-3 py-2 text-xs text-warning">
      <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{children}</span>
    </div>
  )
}

export function SearchBox({ value, onChange, placeholder = 'Search…', className }: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string }) {
  return (
    <div className={`relative ${className ?? 'w-full sm:w-72'}`}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <input type="search" aria-label={placeholder} className="field !pl-9" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </div>
  )
}

type Opt = string | { value: string | number; label: string }
export function Select({ value, onChange, options, label, className, placeholder }: { value: string | number; onChange: (v: string) => void; options: Opt[]; label: string; className?: string; placeholder?: string }) {
  return (
    <select aria-label={label} className={`field ${className ?? 'w-auto'}`} value={value} onChange={(e) => onChange(e.target.value)}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => {
        const v = typeof o === 'string' ? o : o.value
        const l = typeof o === 'string' ? o.replace(/_/g, ' ') : o.label
        return <option key={v} value={v}>{l}</option>
      })}
    </select>
  )
}

export type EmpLite = { id: number; emp_code: string; full_name: string; designation?: string; department?: string }

/** Typeahead over /admin/employees?q= — used by assign, exit, interviewer, manager pickers. */
export function EmployeePicker({ value, onPick, placeholder = 'Search employee by name or CGS code…' }: { value: EmpLite | null; onPick: (e: EmpLite | null) => void; placeholder?: string }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const dq = useDebounced(q.trim(), 250)
  const { data, loading } = useApi<{ items: EmpLite[] }>(open && dq.length >= 2 ? `/api/v1/admin/employees?size=8&q=${encodeURIComponent(dq)}` : null)
  const items = dq.length >= 2 ? data?.items ?? [] : []
  if (value)
    return (
      <div className="panel-inset flex items-center gap-2 px-3 py-2">
        <Avatar name={value.full_name} size={26} />
        <span className="min-w-0 flex-1 truncate text-sm">{value.full_name} {value.emp_code && <span className="text-muted-foreground">· {value.emp_code}</span>}</span>
        <button type="button" aria-label="Clear selection" onClick={() => onPick(null)} className="rounded-lg p-1 text-muted-foreground hover:text-danger"><X className="h-4 w-4" /></button>
      </div>
    )
  return (
    <div className="relative">
      <input
        className="field" role="combobox" aria-expanded={open && items.length > 0} aria-autocomplete="list" value={q} placeholder={placeholder}
        onChange={(e) => { setQ(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
      />
      {open && dq.length >= 2 && (
        <ul role="listbox" className="surface absolute z-30 mt-1 max-h-64 w-full overflow-y-auto p-1 scrollbar-thin">
          {loading && items.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">Searching…</li>}
          {!loading && items.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">No matches</li>}
          {items.map((e) => (
            <li key={e.id} role="option" aria-selected={false}>
              <button type="button" onMouseDown={(ev) => { ev.preventDefault(); onPick(e); setQ(''); setOpen(false) }} className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-sm hover:bg-primary/10">
                <Avatar name={e.full_name} size={26} />
                <span className="min-w-0 flex-1 truncate">{e.full_name} <span className="text-muted-foreground">· {e.emp_code}</span></span>
                <span className="hidden truncate text-xs text-muted-foreground sm:inline">{e.department}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function Json({ value }: { value: unknown }) {
  return <pre className="panel-inset max-h-80 overflow-auto whitespace-pre-wrap break-all p-3 font-mono text-xs scrollbar-thin">{JSON.stringify(value, null, 2)}</pre>
}

/** Small label/value row used in detail panels. */
export function Row({ k, children }: { k: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1 text-sm">
      <span className="shrink-0 text-muted-foreground">{k}</span>
      <span className="min-w-0 text-right">{children}</span>
    </div>
  )
}

/** Text chips list. */
export function Chips({ items, tone = 'primary' }: { items?: (string | null | undefined)[] | null; tone?: 'primary' | 'success' | 'danger' | 'warning' | 'info' }) {
  const list = (items ?? []).filter(Boolean) as string[]
  if (!list.length) return <span className="text-xs text-muted-foreground">—</span>
  const cls = { primary: 'bg-primary-soft text-primary-ink', success: 'bg-success/10 text-success', danger: 'bg-danger/10 text-danger', warning: 'bg-warning/12 text-warning', info: 'bg-info/10 text-info' }[tone]
  return (
    <div className="flex flex-wrap gap-1">
      {list.map((s, i) => <span key={i} className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${cls}`}>{s}</span>)}
    </div>
  )
}

/** Convert an <input type="datetime-local"> value (IST wall clock) to an ISO string with +05:30. */
export const istLocalToIso = (v: string) => (v ? `${v.length === 16 ? `${v}:00` : v}+05:30` : '')

/** 2026-04-01 -> "Apr 26" */
export const shortMonth = (v?: string | null) =>
  v ? new Date(v.slice(0, 10) + 'T00:00:00+05:30').toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'Asia/Kolkata' }) : '—'
/** 2026-04-01 -> "01 Apr" */
export const shortDay = (v?: string | null) =>
  v ? new Date(v.slice(0, 10) + 'T00:00:00+05:30').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' }) : '—'
