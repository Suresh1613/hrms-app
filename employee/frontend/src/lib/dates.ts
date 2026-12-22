// Pure date-string helpers (YYYY-MM-DD, calendar dates — no timezone drift).
export const addDays = (iso: string, n: number) => {
  const d = new Date(iso.slice(0, 10) + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
/** 0 = Monday … 6 = Sunday */
export const weekday = (iso: string) => (new Date(iso.slice(0, 10) + 'T00:00:00Z').getUTCDay() + 6) % 7
export const mondayOf = (iso: string) => addDays(iso, -weekday(iso))
export const shortDate = (iso: string) =>
  new Date(iso.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' })
export const shortMonth = (iso: string) =>
  new Date(iso.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' })
