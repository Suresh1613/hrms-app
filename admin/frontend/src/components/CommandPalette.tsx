/* Command palette — adapted from 21st.dev "Command Palette" by vovalopuh13
   (https://21st.dev/@vovalopuh13/components/command-palette): fuzzy subsequence search, grouped
   results with matched letters underlined, tilting preview pane, combobox/listbox semantics.
   Changes: controlled open state, project tokens, dynamic "Ask Copilot" items for free text. */
import { AnimatePresence, motion, useMotionTemplate, useMotionValue, useReducedMotion, useSpring, useTransform } from 'framer-motion'
import { ArrowDown, ArrowUp, CornerDownLeft, Search } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { cx } from './ui'

export interface CommandItem {
  id: string
  group: string
  title: string
  subtitle?: string
  icon?: ReactNode
  keywords?: string
  shortcut?: string
  preview?: { description: string; details?: [string, string][] }
  onSelect?: () => void
}

const GRADIENT = 'linear-gradient(120deg, var(--primary), var(--primary-hover))'

/** Subsequence match: matched indexes + score (lower is better), or null. */
function fuzzy(text: string, q: string): { idx: number[]; score: number } | null {
  if (!q) return { idx: [], score: 0 }
  const t = text.toLowerCase(), s = q.toLowerCase()
  const at = t.indexOf(s)
  if (at >= 0) return { idx: Array.from({ length: s.length }, (_, i) => at + i), score: at * 0.5 }
  const idx: number[] = []
  let j = 0
  for (let i = 0; i < t.length && j < s.length; i++) if (t[i] === s[j]) { idx.push(i); j++ }
  if (j < s.length) return null
  return { idx, score: 20 + idx[idx.length - 1] - idx[0] }
}

function Lit({ text, idx }: { text: string; idx: number[] }) {
  if (!idx.length) return <>{text}</>
  const set = new Set(idx)
  return <>{Array.from(text).map((c, i) => (set.has(i) ? <span key={i} className="font-semibold text-foreground underline decoration-primary decoration-2 underline-offset-[3px]">{c}</span> : c))}</>
}

function KeyCap({ children, down, label }: { children: ReactNode; down: boolean; label?: string }) {
  return (
    <motion.kbd aria-label={label} animate={{ y: down ? 2 : 0, boxShadow: down ? '0 0 0 rgba(0,0,0,0)' : '0 2px 0 var(--border)' }} transition={{ duration: 0.08 }}
      className="grid h-6 min-w-6 place-items-center rounded-md border border-border bg-background px-1.5 text-[11px] font-medium text-muted-foreground">{children}</motion.kbd>
  )
}

export function CommandPalette({ open, onOpenChange, items, extra, placeholder = 'Type a command or search' }: {
  open: boolean
  onOpenChange: (o: boolean) => void
  items: CommandItem[]
  /** Items computed from the live query (e.g. "Ask Copilot: …"), shown first. */
  extra?: (q: string) => CommandItem[]
  placeholder?: string
}) {
  const reduce = !!useReducedMotion()
  const uid = useId()
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const [pressed, setPressed] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)

  const results = useMemo(() => {
    const scored = items.map((it) => {
      const a = fuzzy(it.title, q), b = q ? fuzzy(`${it.subtitle ?? ''} ${it.keywords ?? ''} ${it.group}`, q) : null
      if (!a && !b) return null
      return { it, idx: a?.idx ?? [], score: a ? a.score : 60 + (b?.score ?? 0) }
    }).filter(Boolean) as { it: CommandItem; idx: number[]; score: number }[]
    if (q) scored.sort((x, y) => x.score - y.score)
    const pre = (extra?.(q) ?? []).map((it) => ({ it, idx: [] as number[], score: -1 }))
    const groups: { name: string; rows: typeof scored }[] = []
    for (const r of [...pre, ...scored]) {
      let g = groups.find((x) => x.name === r.it.group)
      if (!g) { g = { name: r.it.group, rows: [] }; groups.push(g) }
      g.rows.push(r)
    }
    return groups
  }, [items, extra, q])
  const flat = results.flatMap((g) => g.rows)
  const cur = flat[Math.min(active, flat.length - 1)]

  const close = useCallback(() => { onOpenChange(false); setQ(''); setActive(0) }, [onOpenChange])
  useEffect(() => { if (open) setTimeout(() => input.current?.focus(), 30) }, [open])
  useEffect(() => { setActive(0) }, [q])
  useEffect(() => { listRef.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' }) }, [active])

  const run = (it?: CommandItem) => { if (!it) return; close(); it.onSelect?.() }
  const onKey = (e: KeyboardEvent) => {
    const n = flat.length
    const flash = (k: string) => { setPressed(k); setTimeout(() => setPressed(null), 140) }
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % Math.max(1, n)); flash('down') }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + n) % Math.max(1, n)); flash('up') }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0) } else if (e.key === 'End') { e.preventDefault(); setActive(Math.max(0, n - 1)) }
    else if (e.key === 'Enter') { e.preventDefault(); flash('enter'); run(cur?.it) }
    else if (e.key === 'Escape') { e.preventDefault(); close() }
    else if (e.key === 'Tab') { e.preventDefault(); input.current?.focus() }
  }

  // light that follows the cursor and a slight tilt on the preview
  const px = useMotionValue(-300), py = useMotionValue(-300)
  const glow = useMotionTemplate`radial-gradient(280px circle at ${px}px ${py}px, color-mix(in oklab, var(--primary) 10%, transparent), transparent 70%)`
  const tx = useMotionValue(0.5), ty = useMotionValue(0.5)
  const rX = useSpring(useTransform(ty, [0, 1], [8, -8]), { stiffness: 140, damping: 16 })
  const rY = useSpring(useTransform(tx, [0, 1], [-10, 10]), { stiffness: 140, damping: 16 })
  let counter = -1

  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[60] grid place-items-start justify-items-center px-4 pt-[10vh]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }}>
          <motion.div aria-hidden onClick={close} className="absolute inset-0 bg-background/70 backdrop-blur-md" />
          <motion.div role="dialog" aria-modal="true" aria-label="Command palette" onKeyDown={onKey}
            onPointerMove={(e) => { const b = e.currentTarget.getBoundingClientRect(); px.set(e.clientX - b.left); py.set(e.clientY - b.top) }}
            initial={{ opacity: 0, scale: reduce ? 1 : 0.94, y: reduce ? 0 : -18 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: reduce ? 1 : 0.97, y: reduce ? 0 : -8 }}
            transition={reduce ? { duration: 0.1 } : { type: 'spring', stiffness: 380, damping: 28 }}
            className="relative w-full max-w-2xl overflow-hidden rounded-[18px] border border-border bg-card text-foreground shadow-[0_50px_100px_-30px_rgba(0,0,0,0.45),0_0_0_1px_color-mix(in_oklab,var(--primary)_10%,transparent)]">
            {!reduce && <motion.div aria-hidden className="pointer-events-none absolute inset-0" style={{ background: glow }} />}
            <div className="relative flex items-center gap-3 border-b border-border px-4">
              <Search className="size-[18px] text-primary" aria-hidden />
              <input ref={input} role="combobox" aria-expanded="true" aria-controls={`${uid}-l`} aria-activedescendant={cur ? `${uid}-o-${cur.it.id}` : undefined} aria-label="Search commands"
                value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} autoComplete="off" spellCheck={false}
                className="h-14 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-soft" />
              <kbd className="rounded-md border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">Esc</kbd>
              <motion.span aria-hidden className="absolute bottom-0 left-0 h-0.5" style={{ background: GRADIENT }} animate={{ width: q ? ['0%', '100%'] : '0%', opacity: q ? 1 : 0 }} transition={{ duration: 0.6 }} key={q.length} />
            </div>

            <div className="relative grid sm:grid-cols-[1.15fr_1fr]">
              <ul ref={listRef} role="listbox" id={`${uid}-l`} aria-label="Results" className="max-h-[24rem] overflow-y-auto p-2 scrollbar-thin">
                {flat.length === 0 && <li className="grid h-40 place-items-center px-6 text-center text-sm text-muted-foreground">Nothing matches “{q}”.</li>}
                {results.map((g) => (
                  <li key={g.name} role="presentation">
                    <p className="sticky top-0 z-10 bg-card/90 px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-soft backdrop-blur">{g.name}</p>
                    <ul role="group" aria-label={g.name}>
                      {g.rows.map(({ it, idx }) => {
                        counter++
                        const i = counter, on = i === active
                        return (
                          <motion.li key={it.id} id={`${uid}-o-${it.id}`} data-i={i} role="option" aria-selected={on} onMouseMove={() => setActive(i)} onClick={() => run(it)}
                            initial={{ opacity: 0, x: reduce ? 0 : -10 }} animate={{ opacity: 1, x: 0 }} transition={{ type: 'spring', stiffness: 400, damping: 28, delay: reduce ? 0 : Math.min(i, 8) * 0.015 }}
                            className="relative flex min-h-11 cursor-pointer items-center gap-3 rounded-[11px] px-3 text-[13.5px]">
                            {on && <motion.span layoutId={`${uid}-pill`} transition={{ type: 'spring', stiffness: 500, damping: 36 }} className="absolute inset-0 rounded-[11px] bg-muted ring-1 ring-primary/25" />}
                            {on && <motion.span layoutId={`${uid}-bar`} transition={{ type: 'spring', stiffness: 500, damping: 36 }} className="absolute inset-y-2 left-0 w-1 rounded-full" style={{ background: GRADIENT }} />}
                            <span className={cx('relative grid size-8 shrink-0 place-items-center rounded-[9px] border border-border bg-background transition-colors [&>svg]:size-4', on && 'border-transparent text-primary-foreground')} style={on ? { background: GRADIENT } : undefined}>{it.icon}</span>
                            <span className="relative min-w-0 flex-1">
                              <span className="block truncate"><Lit text={it.title} idx={idx} /></span>
                              {it.subtitle && <span className="block truncate text-xs text-muted-foreground">{it.subtitle}</span>}
                            </span>
                            {it.shortcut && <kbd className="relative rounded-md border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">{it.shortcut}</kbd>}
                          </motion.li>
                        )
                      })}
                    </ul>
                  </li>
                ))}
              </ul>

              <div className="relative hidden border-l border-border p-4 sm:block" style={{ perspective: 800 }}
                onPointerMove={(e) => { const b = e.currentTarget.getBoundingClientRect(); tx.set((e.clientX - b.left) / b.width); ty.set((e.clientY - b.top) / b.height) }}
                onPointerLeave={() => { tx.set(0.5); ty.set(0.5) }}>
                <AnimatePresence mode="wait" initial={false}>
                  {cur && (
                    <motion.div key={cur.it.id} initial={{ opacity: 0, y: reduce ? 0 : 12, filter: reduce ? 'none' : 'blur(6px)' }} animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }} exit={{ opacity: 0, y: reduce ? 0 : -8 }} transition={{ duration: 0.18 }}>
                      <motion.div style={{ rotateX: reduce ? 0 : rX, rotateY: reduce ? 0 : rY, transformStyle: 'preserve-3d', background: GRADIENT }}
                        className="relative grid h-28 place-items-center overflow-hidden rounded-[16px] text-primary-foreground shadow-[0_20px_40px_-18px_color-mix(in_oklab,var(--primary)_70%,transparent)]">
                        <span aria-hidden className="absolute -left-6 -top-8 size-28 rounded-full bg-white/30 blur-2xl" />
                        <span className="relative [&>svg]:size-8">{cur.it.icon}</span>
                      </motion.div>
                      <h3 className="mt-3 text-[15px] font-semibold">{cur.it.title}</h3>
                      <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{cur.it.preview?.description ?? cur.it.subtitle ?? 'Press Enter to run.'}</p>
                      {cur.it.preview?.details && (
                        <dl className="mt-3 space-y-1.5 text-xs">
                          {cur.it.preview.details.map(([k, v], i) => (
                            <motion.div key={k} initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.06 + i * 0.04 }} className="flex justify-between gap-3 border-b border-border pb-1.5">
                              <dt className="text-muted-foreground">{k}</dt><dd className="font-medium">{v}</dd>
                            </motion.div>
                          ))}
                        </dl>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>

            <div className="relative flex items-center justify-between border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
              <span aria-live="polite">{flat.length} {flat.length === 1 ? 'result' : 'results'}</span>
              <span className="flex items-center gap-3" aria-hidden>
                <span className="flex items-center gap-1"><KeyCap down={pressed === 'up'}><ArrowUp className="size-3" /></KeyCap><KeyCap down={pressed === 'down'}><ArrowDown className="size-3" /></KeyCap>move</span>
                <span className="flex items-center gap-1"><KeyCap down={pressed === 'enter'}><CornerDownLeft className="size-3" /></KeyCap>open</span>
              </span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
