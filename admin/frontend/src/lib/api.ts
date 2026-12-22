import { API_URL } from './portal'

// Access token lives only in memory; the rotating refresh token is an HttpOnly cookie.
let accessToken: string | null = null
let refreshing: Promise<boolean> | null = null
const listeners = new Set<(t: string | null) => void>()

export const getToken = () => accessToken
export function setToken(t: string | null) {
  accessToken = t
  listeners.forEach((l) => l(t))
}
export function onTokenChange(fn: (t: string | null) => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public detail?: unknown) {
    super(message)
  }
}

export async function refreshSession(): Promise<boolean> {
  if (!refreshing) {
    refreshing = fetch(`${API_URL}/api/v1/auth/refresh`, { method: 'POST', credentials: 'include' })
      .then(async (r) => {
        if (!r.ok) return false
        const data = await r.json()
        if (!data.access_token) return false
        setToken(data.access_token)
        sessionUser = data.user
        return true
      })
      .catch(() => false)
      .finally(() => {
        setTimeout(() => (refreshing = null), 0)
      })
  }
  return refreshing
}

export let sessionUser: unknown = null

/** Auth routes that must never trigger a refresh-and-retry (they are the refresh flow itself). */
const PUBLIC_AUTH = ['/api/v1/auth/login', '/api/v1/auth/refresh', '/api/v1/auth/mfa/verify', '/api/v1/auth/logout']

type Opts = { method?: string; body?: unknown; form?: FormData; raw?: boolean; retry?: boolean }

export async function api<T = any>(path: string, opts: Opts = {}): Promise<T> {
  const headers: Record<string, string> = {}
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  let body: BodyInit | undefined
  if (opts.form) body = opts.form
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(opts.body)
  }
  const res = await fetch(`${API_URL}${path}`, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body, credentials: 'include' })
  if (res.status === 401 && opts.retry !== false && !PUBLIC_AUTH.some((p) => path.startsWith(p))) {
    if (await refreshSession()) return api<T>(path, { ...opts, retry: false })
    setToken(null)
  }
  if (!res.ok) {
    let detail: any = null
    try {
      detail = await res.json()
    } catch {
      /* not json */
    }
    const msg = typeof detail?.detail === 'string' ? detail.detail : Array.isArray(detail?.detail) ? detail.detail.map((d: any) => d.msg).join('; ') : res.statusText
    // Server-side account gates (forced password change / mandatory MFA): let the auth layer re-check /me.
    if (res.status === 403 && /^(PASSWORD_CHANGE_REQUIRED|MFA_SETUP_REQUIRED)/.test(msg)) window.dispatchEvent(new CustomEvent('cgs:account-gate'))
    throw new ApiError(res.status, msg || `HTTP ${res.status}`, detail)
  }
  if (opts.raw) return res as unknown as T
  if (res.status === 204) return undefined as T
  return res.json()
}

export async function download(path: string, filename: string, body?: unknown) {
  const res = await api<Response>(path, { raw: true, method: body ? 'POST' : 'GET', body })
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
