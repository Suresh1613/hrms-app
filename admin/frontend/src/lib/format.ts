const inrFmt = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })
const numFmt = new Intl.NumberFormat('en-IN')

export const inr = (v: number | string | null | undefined) => (v == null || v === '' ? '—' : inrFmt.format(Number(v)))
export const num = (v: number | string | null | undefined) => (v == null ? '—' : numFmt.format(Number(v)))
export const lakhs = (v: number | string) => `₹${(Number(v) / 100000).toFixed(1)}L`

const IST = 'Asia/Kolkata'
export const fmtDate = (v?: string | null) =>
  v ? new Date(v.length === 10 ? v + 'T00:00:00+05:30' : v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: IST }) : '—'
export const fmtTime = (v?: string | null) =>
  v ? new Date(v).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: IST }) : '—'
export const fmtDateTime = (v?: string | null) => (v ? `${fmtDate(v)}, ${fmtTime(v)}` : '—')
export const fmtMonth = (v?: string | null) =>
  v ? new Date(v.slice(0, 10) + 'T00:00:00+05:30').toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: IST }) : '—'
export const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: IST })
export const title = (s?: string | null) => (s ? s.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : '')
export const initials = (name?: string) => (name ?? '?').split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase()

export function timeLeft(iso: string) {
  const ms = new Date(iso).getTime() - Date.now()
  const abs = Math.abs(ms)
  const h = Math.floor(abs / 3_600_000)
  const m = Math.floor((abs % 3_600_000) / 60_000)
  const txt = h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${m}m`
  return { overdue: ms < 0, text: ms < 0 ? `${txt} overdue` : `${txt} left` }
}
