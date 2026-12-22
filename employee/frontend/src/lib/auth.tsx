import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { api, onTokenChange, refreshSession, sessionUser, setToken } from './api'

export type Role = 'SUPER_ADMIN' | 'HR_MANAGER' | 'TEAM_LEAD' | 'EMPLOYEE'
export interface User {
  user_id: number
  employee_id: number
  email: string
  role: Role
  mfa_enabled: boolean
  emp_code: string
  full_name: string
  first_name: string
  designation: string
  grade: string
  department: string
  work_mode: string
  location: string
  manager_name: string | null
  direct_reports: number
  /** Set by HR for new accounts; the portal forces a password change first. */
  must_change_password?: boolean
  /** Org policy requires MFA and this user has not enrolled yet. */
  mfa_setup_required?: boolean
}

interface LoginResult { mfa_required?: boolean; mfa_token?: string; mfa_setup_required?: boolean }
interface AuthCtx {
  user: User | null
  ready: boolean
  mfaSetupRequired: boolean
  login: (email: string, password: string) => Promise<LoginResult>
  verifyMfa: (token: string, code: string) => Promise<void>
  logout: () => Promise<void>
  reload: () => Promise<void>
}

const Ctx = createContext<AuthCtx>(null as unknown as AuthCtx)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [ready, setReady] = useState(false)
  const [mfaSetupRequired, setMfaSetup] = useState(false)

  useEffect(() => {
    refreshSession().then((ok) => {
      if (ok) setUser(sessionUser as User)
      setReady(true)
    })
    const offToken = onTokenChange((t) => {
      if (!t) setUser(null)
    })
    const gate = () => {
      api<User>('/api/v1/auth/me').then(setUser).catch(() => undefined)
    }
    window.addEventListener('cgs:account-gate', gate)
    return () => {
      offToken()
      window.removeEventListener('cgs:account-gate', gate)
    }
  }, [])

  const finish = (data: any) => {
    setToken(data.access_token)
    setUser(data.user)
    setMfaSetup(!!(data.mfa_setup_required ?? data.user?.mfa_setup_required))
  }
  const login = useCallback(async (email: string, password: string) => {
    const data = await api<any>('/api/v1/auth/login', { body: { email, password } })
    if (data.mfa_required) return { mfa_required: true, mfa_token: data.mfa_token }
    finish(data)
    return { mfa_setup_required: data.mfa_setup_required }
  }, [])
  const verifyMfa = useCallback(async (mfa_token: string, code: string) => {
    finish(await api<any>('/api/v1/auth/mfa/verify', { body: { mfa_token, code } }))
  }, [])
  const logout = useCallback(async () => {
    await api('/api/v1/auth/logout', { method: 'POST' }).catch(() => undefined)
    setToken(null)
    setUser(null)
  }, [])
  const reload = useCallback(async () => {
    setUser(await api<User>('/api/v1/auth/me'))
  }, [])

  return <Ctx.Provider value={{ user, ready, mfaSetupRequired, login, verifyMfa, logout, reload }}>{children}</Ctx.Provider>
}

export const useAuth = () => useContext(Ctx)
export const isLead = (r?: Role) => r === 'TEAM_LEAD' || r === 'HR_MANAGER' || r === 'SUPER_ADMIN'
