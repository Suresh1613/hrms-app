import { useSyncExternalStore } from 'react'

type Theme = 'light' | 'dark'
const KEY = 'cgs-theme-v2'
let current: Theme = (localStorage.getItem(KEY) as Theme) || 'light'
document.documentElement.dataset.theme = current
const subs = new Set<() => void>()

function setTheme(t: Theme) {
  current = t
  document.documentElement.dataset.theme = t
  localStorage.setItem(KEY, t)
  subs.forEach((s) => s())
}

/** Global 1-click theme: warm-neutral light (default) or true-neutral dark. */
export function useTheme() {
  const theme = useSyncExternalStore(
    (cb) => {
      subs.add(cb)
      return () => {
        subs.delete(cb)
      }
    },
    () => current,
  )
  return { theme, toggle: () => setTheme(current === 'dark' ? 'light' : 'dark') }
}

/** Chart palette (Recharts + ECharts): accent orange, then calm data hues that read on both themes. */
export const PALETTE = ['#ec7d43', '#3b7fc4', '#2f9e6b', '#c98a1b', '#8b6fd6', '#d4553a', '#5b9aa0', '#a07856']
export const RISK_COLORS: Record<string, string> = { Low: '#2f9e6b', Medium: '#c98a1b', High: '#e07b39', Critical: '#d4553a' }
export const axisStyle = { stroke: 'var(--text-soft)', fontSize: 11 }
export const gridStroke = 'var(--border)'
export const tooltipStyle = {
  background: 'var(--popover)', border: '1px solid var(--border)', borderRadius: 12, color: 'var(--foreground)',
  boxShadow: 'var(--shadow-menu)', fontSize: 12,
}
