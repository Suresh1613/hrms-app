/* CGS HRMS primitives — "Halcyon" design system (structure/styling adapted from the 21st.dev
   Dashboard Shell: KPI cards with delta chip + sparkline, sliding segmented control, hairline tables). */
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion, useTransform } from 'framer-motion'
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Loader2, Sparkles, X } from 'lucide-react'
import { useEffect, useId, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { initials } from '../lib/format'

export const spring = { type: 'spring', stiffness: 520, damping: 34 } as const
export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

/* ---------- tones ---------- */
const TONES = {
  primary: { chip: 'bg-primary-soft text-primary-ink', solid: 'var(--primary)', tile: 'bg-primary-soft text-primary-ink' },
  info: { chip: 'bg-info/10 text-info', solid: 'var(--info)', tile: 'bg-info/10 text-info' },
  success: { chip: 'bg-success/10 text-success', solid: 'var(--success)', tile: 'bg-success/10 text-success' },
  warning: { chip: 'bg-warning/12 text-warning', solid: 'var(--warning)', tile: 'bg-warning/12 text-warning' },
  danger: { chip: 'bg-danger/10 text-danger', solid: 'var(--danger)', tile: 'bg-danger/10 text-danger' },
  violet: { chip: 'bg-violet/10 text-violet', solid: 'var(--violet)', tile: 'bg-violet/10 text-violet' },
  neutral: { chip: 'bg-muted text-muted-foreground', solid: 'var(--text-soft)', tile: 'bg-muted text-medium' },
} as const
/** Legacy names kept as aliases so older call sites keep compiling. */
const ALIAS = { cyan: 'info', indigo: 'primary', mint: 'success', amber: 'warning', coral: 'danger', muted: 'neutral' } as const
export type Tone = keyof typeof TONES | keyof typeof ALIAS
const tone = (t: Tone = 'primary') => TONES[(ALIAS as Record<string, keyof typeof TONES>)[t] ?? (t as keyof typeof TONES)]
export const toneColor = (t: Tone) => tone(t).solid

/* ---------- layout ---------- */
export function PageHeader({ title, description, actions, eyebrow }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {eyebrow && <div className="eyebrow mb-1">{eyebrow}</div>}
        <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-foreground">{title}</h1>
        {description && <p className="mt-0.5 text-[13px] text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

export function Card({ children, className, title, action, icon, description }: { children: ReactNode; className?: string; title?: ReactNode; action?: ReactNode; icon?: ReactNode; description?: ReactNode }) {
  return (
    <section className={cx('surface min-w-0 p-4', className)}>
      {(title || action) && (
        <header className="mb-3.5 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-[13.5px] font-semibold text-foreground">
              {icon && <span className="text-muted-foreground [&>svg]:size-4">{icon}</span>}
              {title}
            </h2>
            {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </header>
      )}
      {children}
    </section>
  )
}

/* ---------- buttons ---------- */
type BtnVariant = 'primary' | 'ghost' | 'danger' | 'success' | 'subtle' | 'outline'
const variants: Record<BtnVariant, string> = {
  primary: 'bg-primary text-primary-foreground hover:bg-primary-hover shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_1px_2px_rgba(0,0,0,0.12)]',
  success: 'bg-success text-white hover:brightness-105 shadow-[inset_0_1px_0_rgba(255,255,255,0.2),0_1px_2px_rgba(0,0,0,0.12)]',
  danger: 'bg-danger text-white hover:brightness-105 shadow-[inset_0_1px_0_rgba(255,255,255,0.2),0_1px_2px_rgba(0,0,0,0.12)]',
  ghost: 'border border-border bg-card text-foreground hover:bg-hover shadow-[var(--shadow-soft)]',
  outline: 'border border-border-strong bg-transparent text-foreground hover:bg-hover',
  subtle: 'text-muted-foreground hover:bg-hover hover:text-foreground',
}
type BtnProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onAnimationStart' | 'onDrag' | 'onDragEnd' | 'onDragStart' | 'style'> & {
  variant?: BtnVariant
  loading?: boolean
  icon?: ReactNode
  size?: 'sm' | 'md'
}
export function Button({ variant = 'primary', loading, icon, size = 'md', className, children, disabled, ...rest }: BtnProps) {
  return (
    <motion.button

      whileTap={{ scale: 0.97 }}
      transition={spring}
      disabled={disabled || loading}
      className={cx(
        'inline-flex shrink-0 select-none items-center justify-center gap-1.5 rounded-[9px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 [&>svg]:size-4',
        size === 'sm' ? 'h-7 px-2.5 text-xs' : 'h-9 px-3.5 text-[13px]',
        variants[variant],
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="animate-spin" /> : icon}
      {children}
    </motion.button>
  )
}

export function IconButton({ label, onClick, children, active, className }: { label: string; onClick?: () => void; children: ReactNode; active?: boolean; className?: string }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick}
      className={cx('relative grid size-8 place-items-center rounded-[9px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground [&>svg]:size-4', active && 'bg-muted text-foreground', className)}>
      {children}
    </button>
  )
}

/* ---------- badges ---------- */
export function Badge({ children, tone: t = 'primary', className }: { children: ReactNode; tone?: Tone; className?: string }) {
  return <span className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-[6px] px-1.5 py-[2px] text-[11px] font-medium [&>svg]:size-3', tone(t).chip, className)}>{children}</span>
}

export function statusTone(s?: string): Tone {
  if (!s) return 'neutral'
  if (/APPROVED|DONE|COMPLETED|PRESENT|RESOLVED|CLOSED|PUBLISHED|HIRED|ON_TRACK|ACTIVE|VERIFIED|REIMBURSED|EXECUTED|^Low$|Healthy/i.test(s)) return 'success'
  if (/REJECT|OFF_TRACK|ABSENT|FAILED|Critical|P1|EXITED|^High$/i.test(s)) return 'danger'
  if (/PENDING|AT_RISK|WAITING|LATE|Medium|P2|NOTICE|ON_HOLD|IN_REPAIR|Elevated|PROCESSED/i.test(s)) return 'warning'
  if (/WFH|IN_PROGRESS|SCREENING|TECHNICAL|OFFER|HR_ROUND|LOCKED/i.test(s)) return 'info'
  return 'neutral'
}
export function StatusBadge({ s }: { s?: string | null }) {
  const t = statusTone(s ?? undefined)
  return (
    <Badge tone={t}>
      <span className="size-1.5 rounded-full" style={{ background: toneColor(t) }} />
      {(s ?? '—').replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())}
    </Badge>
  )
}

/* ---------- segmented control (sliding thumb) ---------- */
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: ReactNode }[]; value: T; onChange: (v: T) => void }) {
  const id = useId()
  return (
    <div role="tablist" className="inline-flex max-w-full flex-wrap gap-0.5 rounded-[11px] border border-border bg-field-inset p-[3px] shadow-[var(--shadow-inset)]">
      {tabs.map((t) => {
        const on = value === t.id
        return (
          <button key={t.id} role="tab" aria-selected={on} type="button" onClick={() => onChange(t.id)}
            className={cx('relative h-7 rounded-[8px] px-3 text-[12.5px] font-medium transition-colors', on ? 'text-foreground' : 'text-muted-foreground hover:text-foreground')}>
            {on && <motion.span layoutId={`seg-${id}`} transition={spring} className="absolute inset-0 rounded-[8px] bg-card shadow-[var(--shadow-surface),0_0_0_1px_var(--border)]" />}
            <span className="relative z-10 flex items-center gap-1.5">{t.label}</span>
          </button>
        )
      })}
    </div>
  )
}
export const Segmented = Tabs

/* ---------- numbers & KPI ---------- */
export function Counter({ value, format }: { value: number; format?: (n: number) => string }) {
  const reduce = useReducedMotion()
  const mv = useMotionValue(reduce ? value : 0)
  const txt = useTransform(mv, (v) => (format ? format(v) : Math.round(v).toLocaleString('en-IN')))
  useEffect(() => {
    if (reduce) {
      mv.set(value)
      return
    }
    const c = animate(mv, value, { duration: 0.7, ease: [0.23, 1, 0.32, 1] })
    return () => c.stop()
  }, [value, mv, reduce])
  return <motion.span>{txt}</motion.span>
}

export function Sparkline({ data, tone: t = 'primary', height = 28, className }: { data: number[]; tone?: Tone; height?: number; className?: string }) {
  const id = useId()
  if (!data || data.length < 2) return null
  const w = 100
  const min = Math.min(...data), max = Math.max(...data)
  const span = max - min || 1
  const pts = data.map((v, i) => [(i / (data.length - 1)) * w, height - 2 - ((v - min) / span) * (height - 4)] as const)
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`).join(' ')
  const color = toneColor(t)
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className={cx('w-full', className)} style={{ height }} aria-hidden>
      <defs>
        <linearGradient id={`sg${id}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.22" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line} L${w},${height} L0,${height} Z`} fill={`url(#sg${id})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}

export function Kpi({ label, value, icon, tone: t = 'primary', sub, format, delta, inverse, spark }: {
  label: string; value: number; icon?: ReactNode; tone?: Tone; sub?: ReactNode; format?: (n: number) => string
  /** Percentage change vs the previous period; positive is good (green) unless `inverse`. */ delta?: number
  /** Set when a rise is bad (late marks, overtime, attrition). */ inverse?: boolean
  spark?: number[]
}) {
  const good = delta !== undefined && (inverse ? delta <= 0 : delta >= 0)
  return (
    <article className="surface relative flex min-w-0 flex-col p-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[12.5px] font-medium text-muted-foreground">{label}</span>
        {icon && <span className={cx('grid size-7 shrink-0 place-items-center rounded-[8px] [&>svg]:size-3.5', tone(t).tile)}>{icon}</span>}
      </div>
      <div className="mt-2 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="num text-[24px] font-semibold leading-none text-foreground"><Counter value={value} format={format} /></div>
          <div className="mt-2 flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
            {delta !== undefined && (
              <span className={cx('num inline-flex items-center gap-0.5 rounded-[6px] px-1.5 py-[2px] text-[11px] font-medium', good ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger')}>
                {delta >= 0 ? <ArrowUpRight className="size-3" /> : <ArrowDownRight className="size-3" />}
                {Math.abs(delta).toFixed(1)}%
              </span>
            )}
            {sub && <span className="truncate">{sub}</span>}
          </div>
        </div>
        {spark && spark.length > 1 && <Sparkline data={spark} tone={t} className="max-w-[96px]" />}
      </div>
    </article>
  )
}

/* ---------- feedback ---------- */
export const Skeleton = ({ className }: { className?: string }) => <div className={cx('skeleton', className ?? 'h-24')} />
export function PageSkeleton() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-10 w-72" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[104px]" />)}</div>
      <div className="grid gap-3 xl:grid-cols-3"><Skeleton className="h-72 xl:col-span-2" /><Skeleton className="h-72" /></div>
    </div>
  )
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="mb-1.5 block text-[12.5px] font-medium text-medium">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted-foreground">{hint}</span>}
    </label>
  )
}

export function Progress({ value, tone: t = 'primary', className }: { value: number; tone?: Tone; className?: string }) {
  return (
    <div className={cx('h-1.5 overflow-hidden rounded-full bg-muted', className)} role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}>
      <motion.div initial={{ width: 0 }} animate={{ width: `${Math.max(0, Math.min(100, value))}%` }} transition={{ duration: 0.6, ease: [0.23, 1, 0.32, 1] }}
        className="h-full rounded-full" style={{ background: toneColor(t) }} />
    </div>
  )
}

export function Avatar({ name, size = 32 }: { name?: string; size?: number }) {
  const hue = [...(name ?? '')].reduce((a, c) => a + c.charCodeAt(0), 0) % 360
  return (
    <div className="grid shrink-0 place-items-center rounded-full font-semibold" aria-hidden
      style={{ width: size, height: size, fontSize: size * 0.36, background: `hsl(${hue} 55% 92%)`, color: `hsl(${hue} 45% 32%)`, boxShadow: `inset 0 0 0 1px hsl(${hue} 40% 84%)` }}>
      {initials(name)}
    </div>
  )
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    if (open) window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [open, onClose])
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-50 grid place-items-center bg-black/30 p-4 backdrop-blur-[2px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={onClose}>
          <motion.div role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} onMouseDown={(e) => e.stopPropagation()}
            initial={{ scale: 0.97, y: 8, opacity: 0 }} animate={{ scale: 1, y: 0, opacity: 1 }} exit={{ scale: 0.98, y: 4, opacity: 0 }} transition={spring}
            className={cx('max-h-[90vh] w-full overflow-y-auto rounded-[16px] border border-border bg-card p-5 shadow-[var(--shadow-menu)] scrollbar-thin', wide ? 'max-w-4xl' : 'max-w-lg')}>
            <div className="mb-4 flex items-center justify-between gap-3">
              <h3 className="text-[15px] font-semibold">{title}</h3>
              <IconButton label="Close" onClick={onClose}><X /></IconButton>
            </div>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

export function Empty({ title, hint, icon }: { title: string; hint?: string; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-10 text-center">
      {icon && <div className="mb-1 grid size-10 place-items-center rounded-[10px] bg-muted text-muted-foreground [&>svg]:size-5">{icon}</div>}
      <div className="text-[13.5px] font-medium text-foreground">{title}</div>
      {hint && <div className="max-w-sm text-[12.5px] text-muted-foreground">{hint}</div>}
    </div>
  )
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null
  return (
    <div role="alert" className="flex items-start gap-2 rounded-[10px] border border-danger/25 bg-danger/8 px-3 py-2.5 text-[13px] text-danger">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
      <span>{error instanceof Error ? error.message : String(error)}</span>
    </div>
  )
}

export function AiBadge({ mode }: { mode?: string }) {
  return mode === 'gemini' ? (
    <Badge tone="primary"><Sparkles /> Gemini</Badge>
  ) : (
    <Badge tone="neutral">Rule-based fallback</Badge>
  )
}

/* ---------- table ---------- */
export function Table({ columns, rows, empty = 'No records', onRowClick }: {
  columns: { key: string; label: ReactNode; render?: (row: any) => ReactNode; className?: string }[]
  rows: any[]
  empty?: string
  onRowClick?: (row: any) => void
}) {
  return (
    <div className="overflow-x-auto rounded-[12px] border border-border scrollbar-thin">
      <table className="w-full border-collapse text-left text-[13px]">
        <thead className="bg-panel">
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={cx('h-9 whitespace-nowrap border-b border-border px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-soft', c.className)}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr><td colSpan={columns.length} className="px-3 py-10 text-center text-muted-foreground">{empty}</td></tr>
          )}
          {rows.map((r, i) => (
            <tr key={r.id ?? i} onClick={onRowClick ? () => onRowClick(r) : undefined}
              className={cx('border-b border-border transition-colors last:border-b-0 hover:bg-hover', onRowClick && 'cursor-pointer')}>
              {columns.map((c) => (
                <td key={c.key} className={cx('h-11 px-3 align-middle', c.className)}>{c.render ? c.render(r) : r[c.key] ?? '—'}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function Pager({ page, size, total, onPage }: { page: number; size: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / size))
  return (
    <div className="mt-3 flex items-center justify-between text-[12.5px] text-muted-foreground">
      <span className="num">{total.toLocaleString('en-IN')} records · page {page} / {pages}</span>
      <div className="flex gap-1.5">
        <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
        <Button size="sm" variant="ghost" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
      </div>
    </div>
  )
}

/* ---------- toasts ---------- */
type Toast = { id: number; text: string; tone: Tone }
let pushToast: (t: Omit<Toast, 'id'>) => void = () => undefined
export const toast = (text: string, t: Tone = 'success') => pushToast({ text, tone: t })
export function Toaster() {
  const [items, setItems] = useState<Toast[]>([])
  useEffect(() => {
    pushToast = (t) => {
      const id = Date.now() + Math.random()
      setItems((x) => [...x, { ...t, id }])
      setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), 4500)
    }
  }, [])
  return (
    <div className="pointer-events-none fixed bottom-5 left-1/2 z-[70] flex -translate-x-1/2 flex-col items-center gap-2" aria-live="polite">
      <AnimatePresence>
        {items.map((t) => (
          <motion.div key={t.id} initial={{ opacity: 0, y: 12, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 6 }} transition={spring}
            className="pointer-events-auto flex items-center gap-2 rounded-full border border-border bg-foreground px-3.5 py-2 text-[13px] font-medium text-background shadow-[var(--shadow-menu)]">
            <span className="size-1.5 rounded-full" style={{ background: toneColor(t.tone) }} />
            {t.text}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}
