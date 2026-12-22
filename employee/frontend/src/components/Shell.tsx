/* App shell — structure adapted from the 21st.dev "Dashboard Shell" by isaiahbjork
   (https://21st.dev/@isaiahbjork/components/app-dashboard-shell): collapsible sidebar that becomes a
   drawer on narrow screens, mono section labels, active item with accent bar, breadcrumb header. */
import { AnimatePresence, motion } from 'framer-motion'
import { Bell, ChevronsUpDown, LogOut, Menu, Mic, Moon, PanelLeftClose, PanelLeftOpen, Search, Sparkles, Sun, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { fmtDateTime } from '../lib/format'
import { useApi } from '../lib/hooks'
import { NAV } from '../lib/nav'
import { AI_BASE, NOTIFICATIONS_PATH, PORTAL_NAME } from '../lib/portal'
import { useTheme } from '../lib/theme'
import { useWs } from '../lib/ws'
import { useCopilot } from './Copilot'
import { Avatar, Badge, IconButton, cx, spring, toast } from './ui'

const ROLE_TONE = { SUPER_ADMIN: 'danger', HR_MANAGER: 'warning', TEAM_LEAD: 'info', EMPLOYEE: 'neutral' } as const

function BrandMark() {
  return (
    <div className="relative grid size-8 shrink-0 place-items-center rounded-[9px] bg-primary text-[12px] font-bold tracking-tight text-primary-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_1px_2px_rgba(0,0,0,0.2)]">
      CG
    </div>
  )
}

function Sidebar({ collapsed, onToggle, drawer, onClose }: { collapsed: boolean; onToggle?: () => void; drawer?: boolean; onClose?: () => void }) {
  const { user, logout } = useAuth()
  const ai = useApi<{ enabled: boolean }>(`${AI_BASE}/status`)
  const items = NAV.filter((n) => !n.roles || (user && n.roles.includes(user.role)))
  const sections = [...new Set(items.map((i) => i.section ?? ''))]
  return (
    <div className="flex h-full flex-col">
      <div className={cx('flex h-14 shrink-0 items-center gap-2 border-b border-border', collapsed ? 'justify-center px-2' : 'px-3')}>
        <BrandMark />
        {!collapsed && (
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13.5px] font-semibold leading-tight">Creative Genius</div>
            <div className="truncate text-[11.5px] text-muted-foreground">{PORTAL_NAME}</div>
          </div>
        )}
        {drawer && <IconButton label="Close navigation" onClick={onClose}><X /></IconButton>}
      </div>

      <nav aria-label="Main" className={cx('flex-1 overflow-y-auto py-3 scrollbar-thin', collapsed ? 'px-2' : 'px-2.5')}>
        {sections.map((s, gi) => (
          <div key={s || gi} className={cx(gi > 0 && 'mt-5')}>
            {s && (collapsed
              ? <div aria-hidden className="mx-auto mb-2 h-px w-6 bg-border" />
              : <h2 className="mb-1.5 px-2.5 font-mono text-[10.5px] uppercase tracking-[0.1em] text-soft">{s}</h2>)}
            <ul className="flex flex-col gap-0.5">
              {items.filter((i) => (i.section ?? '') === s).map((n) => (
                <li key={n.path}>
                  <NavLink to={n.path} end={n.path === '/'} title={collapsed ? n.label : undefined}
                    className={({ isActive }) => cx(
                      'group relative flex h-9 items-center gap-2.5 rounded-[9px] text-[13.5px] transition-colors duration-150',
                      collapsed ? 'justify-center px-0' : 'px-2.5',
                      isActive ? 'bg-card font-medium text-foreground shadow-[var(--shadow-soft),0_0_0_1px_var(--border)]' : 'text-medium hover:bg-hover hover:text-foreground',
                    )}>
                    {({ isActive }) => (
                      <>
                        {isActive && <motion.span layoutId="nav-bar" transition={spring} aria-hidden className="absolute -left-2.5 top-2 h-5 w-[3px] rounded-r-full bg-primary" />}
                        <n.icon aria-hidden className={cx('size-[17px] shrink-0', isActive ? 'text-primary-ink' : 'text-muted-foreground group-hover:text-medium')} />
                        {collapsed ? <span className="sr-only">{n.label}</span> : <span className="min-w-0 flex-1 truncate">{n.label}</span>}
                      </>
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className={cx('shrink-0 border-t border-border p-2.5', collapsed && 'px-2')}>
        {!collapsed && ai.data && (
          <div className="mb-2.5 rounded-[12px] border border-border bg-card p-3 shadow-[var(--shadow-soft)]">
            <div className="flex items-center justify-between text-[12px] font-medium">
              <span className="flex items-center gap-1.5"><Sparkles className="size-3.5 text-primary" /> AI engine</span>
              <span className="num text-[11px] text-muted-foreground">{ai.data.enabled ? 'Gemini' : 'Fallback'}</span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-primary" style={{ width: ai.data.enabled ? '100%' : '35%' }} />
            </div>
            <p className="mt-1.5 text-[11px] text-muted-foreground">{ai.data.enabled ? 'Live model, RAG with citations.' : 'Add GEMINI_API_KEY to enable Gemini.'}</p>
          </div>
        )}
        <div className={cx('flex items-center gap-2 rounded-[10px] p-1.5', collapsed && 'justify-center')}>
          <Avatar name={user?.full_name} size={30} />
          {!collapsed && (
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium">{user?.full_name}</div>
              <div className="truncate text-[11.5px] text-muted-foreground">{user?.emp_code} · {user?.designation}</div>
            </div>
          )}
          {!collapsed && <IconButton label="Sign out" onClick={() => void logout()}><LogOut /></IconButton>}
        </div>
        {onToggle && (
          <button type="button" onClick={onToggle} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className={cx('mt-1 flex h-8 w-full items-center gap-2 rounded-[9px] text-[12.5px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground', collapsed ? 'justify-center' : 'px-2.5')}>
            {collapsed ? <PanelLeftOpen className="size-4" /> : <><PanelLeftClose className="size-4" /> Collapse</>}
          </button>
        )}
      </div>
    </div>
  )
}

export function Shell() {
  const { user } = useAuth()
  const { theme, toggle } = useTheme()
  const copilot = useCopilot()
  const [drawer, setDrawer] = useState(false)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('cgs-sidebar') === 'collapsed')
  const loc = useLocation()
  useEffect(() => setDrawer(false), [loc.pathname])
  useEffect(() => localStorage.setItem('cgs-sidebar', collapsed ? 'collapsed' : 'open'), [collapsed])
  const current = NAV.filter((n) => (n.path === '/' ? loc.pathname === '/' : loc.pathname.startsWith(n.path))).sort((a, b) => b.path.length - a.path.length)[0]

  return (
    <div className="flex h-full min-h-0">
      <aside className={cx('hidden shrink-0 border-r border-border bg-panel transition-[width] duration-200 lg:block', collapsed ? 'w-[64px]' : 'w-[248px]')}>
        <Sidebar collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />
      </aside>
      <AnimatePresence>
        {drawer && (
          <motion.div className="fixed inset-0 z-50 bg-black/30 backdrop-blur-[2px] lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setDrawer(false)}>
            <motion.aside initial={{ x: -280 }} animate={{ x: 0 }} exit={{ x: -280 }} transition={{ type: 'spring', stiffness: 340, damping: 34 }} onClick={(e) => e.stopPropagation()}
              className="absolute inset-y-0 left-0 w-[264px] border-r border-border bg-panel shadow-[var(--shadow-menu)]">
              <Sidebar collapsed={false} drawer onClose={() => setDrawer(false)} />
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b border-border bg-background/85 px-3 backdrop-blur-md lg:px-5">
          <IconButton label="Open navigation" onClick={() => setDrawer(true)} className="lg:hidden"><Menu /></IconButton>
          <nav aria-label="Breadcrumb" className="min-w-0">
            <ol className="flex min-w-0 items-center gap-1.5 text-[13px]">
              <li className="hidden truncate text-muted-foreground md:block">{current?.section ?? PORTAL_NAME}</li>
              <li aria-hidden className="hidden text-faint md:block">/</li>
              <li aria-current="page" className="truncate font-medium text-foreground">{current?.label ?? 'Not found'}</li>
            </ol>
          </nav>
          <div className="ml-auto flex items-center gap-1">
            <button type="button" onClick={copilot.openPalette}
              className="group hidden h-8 w-[260px] items-center gap-2 rounded-[9px] border border-border bg-field px-2.5 text-left text-[13px] text-soft shadow-[var(--shadow-soft)] transition-colors hover:border-border-strong md:flex">
              <Search className="size-[15px]" aria-hidden />
              <span className="flex-1 truncate">Search or ask Copilot…</span>
              <kbd className="rounded-[5px] border border-border bg-background px-1.5 font-mono text-[10.5px] text-muted-foreground">Ctrl K</kbd>
            </button>
            <IconButton label="Search or ask Copilot" onClick={copilot.openPalette} className="md:hidden"><Search /></IconButton>
            <IconButton label="Voice command" onClick={copilot.startVoice}><Mic /></IconButton>
            <IconButton label="Open Copilot" onClick={copilot.openDock}><Sparkles /></IconButton>
            <NotificationBell />
            <IconButton label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} onClick={toggle}>{theme === 'dark' ? <Sun /> : <Moon />}</IconButton>
            {user && <Badge tone={ROLE_TONE[user.role]} className="ml-1 hidden sm:inline-flex">{user.role.replace('_', ' ')}</Badge>}
          </div>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-thin">
          <AiKeyBanner />
          <motion.div key={loc.pathname} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }}
            className="mx-auto w-full max-w-[1320px] px-3 pb-24 pt-5 lg:px-6 lg:pt-6">
            <Outlet />
          </motion.div>
        </main>
      </div>
    </div>
  )
}

function AiKeyBanner() {
  const { data } = useApi<{ enabled: boolean }>(`${AI_BASE}/status`)
  const [hidden, setHidden] = useState(sessionStorage.getItem('cgs-ai-banner') === '1')
  if (!data || data.enabled || hidden) return null
  return (
    <div className="mx-3 mt-4 flex items-center gap-3 rounded-[12px] border border-primary/25 bg-primary-soft px-3.5 py-2.5 text-[13px] text-foreground lg:mx-6">
      <Sparkles className="size-4 shrink-0 text-primary" />
      <span className="flex-1">
        <b className="font-semibold">AI is running in rule-based fallback mode.</b> Add <code className="rounded bg-card px-1 font-mono text-[12px]">GEMINI_API_KEY</code> to <code className="rounded bg-card px-1 font-mono text-[12px]">backend/.env</code> and restart the API to enable Gemini.
      </span>
      <IconButton label="Dismiss" onClick={() => { sessionStorage.setItem('cgs-ai-banner', '1'); setHidden(true) }}><X /></IconButton>
    </div>
  )
}

type Notif = { id?: number; title: string; body: string; created_at?: string; is_read?: boolean; link?: string | null }
function NotificationBell() {
  const ws = useWs()
  const { data, setData, reload } = useApi<{ items: Notif[]; unread: number }>(NOTIFICATIONS_PATH)
  const [open, setOpen] = useState(false)
  useEffect(
    () =>
      ws.subscribe((m) => {
        if (m.type === 'notification' && m.data) {
          setData((d) => ({ items: [{ ...m.data, is_read: false }, ...(d?.items ?? [])].slice(0, 30), unread: (d?.unread ?? 0) + 1 }))
          toast(m.data.title, 'info')
        }
      }),
    [ws, setData],
  )
  const toggle = async () => {
    setOpen((o) => !o)
    if (!open && data?.unread) {
      await api(`${NOTIFICATIONS_PATH}/read`, { method: 'POST' }).catch(() => undefined)
      reload()
    }
  }
  const unread = data?.unread ?? 0
  return (
    <div className="relative">
      <IconButton label={`Notifications${unread ? `, ${unread} unread` : ''}`} onClick={toggle}>
        <Bell />
        {unread > 0 && <span aria-hidden className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-primary ring-2 ring-background" />}
      </IconButton>
      <AnimatePresence>
        {open && (
          <motion.div initial={{ opacity: 0, y: -4, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -4 }} transition={spring}
            className="absolute right-0 top-10 z-50 w-[340px] overflow-hidden rounded-[14px] border border-border bg-popover shadow-[var(--shadow-menu)] backdrop-blur-xl">
            <div className="flex items-center justify-between border-b border-border px-3.5 py-2.5">
              <span className="text-[13px] font-semibold">Notifications</span>
              <span className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
                <span className={cx('size-1.5 rounded-full', ws.connected ? 'bg-success' : 'bg-soft')} />{ws.connected ? 'Live' : 'Offline'}
              </span>
            </div>
            <ul className="max-h-96 overflow-y-auto p-1.5 scrollbar-thin">
              {(data?.items ?? []).length === 0 && <li className="px-3 py-8 text-center text-[13px] text-muted-foreground">You're all caught up</li>}
              {(data?.items ?? []).map((n, i) => (
                <li key={n.id ?? i} className="flex gap-2.5 rounded-[10px] px-2.5 py-2 hover:bg-hover">
                  <span className={cx('mt-1.5 size-1.5 shrink-0 rounded-full', n.is_read ? 'bg-faint' : 'bg-primary')} />
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium">{n.title}</div>
                    <div className="text-[12px] text-muted-foreground">{n.body}</div>
                    {n.created_at && <div className="num mt-0.5 text-[10.5px] text-soft">{fmtDateTime(n.created_at)}</div>}
                  </div>
                </li>
              ))}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

export { ChevronsUpDown }
