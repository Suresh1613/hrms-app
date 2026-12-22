/* Account security building blocks shared by the gate screens and the Profile / Settings pages.
   API contract: POST /api/v1/auth/password {current_password, new_password};
   POST /api/v1/auth/mfa/setup -> {qr_png, secret, recovery_codes}; POST /api/v1/auth/mfa/enable {code}. */
import { Check, Copy, KeyRound, LogOut, ShieldCheck } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { api, refreshSession } from '../lib/api'
import { useAuth } from '../lib/auth'
import { Button, ErrorNote, Field, cx, toast } from './ui'

const RULES: [string, (p: string) => boolean][] = [
  ['12+ characters', (p) => p.length >= 12],
  ['Upper & lower case', (p) => /[a-z]/.test(p) && /[A-Z]/.test(p)],
  ['A number', (p) => /\d/.test(p)],
  ['A symbol', (p) => /[^A-Za-z0-9]/.test(p)],
]

export function PasswordChangeForm({ onDone }: { onDone?: () => void }) {
  const { reload } = useAuth()
  const [cur, setCur] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const ok = useMemo(() => RULES.every(([, f]) => f(next)) && next === confirm && next !== cur, [next, confirm, cur])
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api('/api/v1/auth/password', { body: { current_password: cur, new_password: next } })
      await refreshSession()
      await reload()
      toast('Password updated')
      setCur(''); setNext(''); setConfirm('')
      onDone?.()
    } catch (err) {
      setError(err)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} className="space-y-3.5">
      <Field label="Current password"><input className="field" type="password" autoComplete="current-password" required value={cur} onChange={(e) => setCur(e.target.value)} /></Field>
      <Field label="New password"><input className="field" type="password" autoComplete="new-password" required value={next} onChange={(e) => setNext(e.target.value)} /></Field>
      <ul className="grid grid-cols-2 gap-1.5 text-[12px]">
        {RULES.map(([label, f]) => (
          <li key={label} className={cx('flex items-center gap-1.5', f(next) ? 'text-success' : 'text-muted-foreground')}>
            <Check className={cx('size-3.5', !f(next) && 'opacity-30')} />{label}
          </li>
        ))}
      </ul>
      <Field label="Confirm new password" hint={confirm && confirm !== next ? 'Passwords do not match' : undefined}>
        <input className="field" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </Field>
      <ErrorNote error={error} />
      <Button type="submit" loading={busy} disabled={!ok} icon={<KeyRound />}>Update password</Button>
    </form>
  )
}

export function MfaEnrollPanel({ onDone }: { onDone?: () => void }) {
  const { reload } = useAuth()
  const [setup, setSetup] = useState<{ qr_png: string; secret: string; recovery_codes: string[] } | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const start = async () => {
    setBusy(true); setError(null)
    try { setSetup(await api('/api/v1/auth/mfa/setup', { method: 'POST' })) } catch (e) { setError(e) } finally { setBusy(false) }
  }
  const enable = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      await api('/api/v1/auth/mfa/enable', { body: { code } })
      await refreshSession()
      await reload()
      toast('Two-step verification is on')
      onDone?.()
    } catch (err) { setError(err) } finally { setBusy(false) }
  }
  if (!setup)
    return (
      <div className="space-y-3">
        <p className="text-[13px] text-muted-foreground">Use any authenticator app (Google Authenticator, Microsoft Authenticator, 1Password). You'll scan a QR code and confirm one code.</p>
        <ErrorNote error={error} />
        <Button onClick={start} loading={busy} icon={<ShieldCheck />}>Set up authenticator</Button>
      </div>
    )
  return (
    <form onSubmit={enable} className="space-y-4">
      <div className="flex flex-col gap-4 sm:flex-row">
        <img src={setup.qr_png} alt="QR code for your authenticator app" className="size-40 shrink-0 rounded-[12px] border border-border bg-white p-2" />
        <div className="min-w-0 space-y-2 text-[13px]">
          <p className="text-muted-foreground">Scan the code, or enter this key manually:</p>
          <button type="button" onClick={() => { void navigator.clipboard?.writeText(setup.secret); toast('Key copied') }}
            className="num flex max-w-full items-center gap-2 break-all rounded-[9px] border border-border bg-panel px-2.5 py-1.5 text-left text-[12px]">
            {setup.secret}<Copy className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
          <p className="text-muted-foreground">Save these one-time recovery codes somewhere safe:</p>
          <div className="num grid grid-cols-2 gap-1 rounded-[9px] border border-border bg-panel p-2 text-[12px]">
            {setup.recovery_codes.map((c) => <span key={c}>{c}</span>)}
          </div>
        </div>
      </div>
      <Field label="6-digit code from the app">
        <input className="field num max-w-[200px] tracking-[0.3em]" inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} />
      </Field>
      <ErrorNote error={error} />
      <Button type="submit" loading={busy} disabled={code.trim().length < 6} icon={<ShieldCheck />}>Turn on two-step verification</Button>
    </form>
  )
}

/** Full-screen gate shown before the app when the account must change password or enrol MFA. */
export function AccountGate({ kind }: { kind: 'password' | 'mfa' }) {
  const { user, logout } = useAuth()
  return (
    <div className="grid min-h-full place-items-center px-4 py-10">
      <div className="w-full max-w-[520px]">
        <div className="mb-5 flex items-center gap-2.5">
          <div className="grid size-8 place-items-center rounded-[9px] bg-primary text-[12px] font-bold text-primary-foreground">CG</div>
          <div className="text-[13.5px] font-semibold">Creative Genius Solutions</div>
          <Button variant="subtle" size="sm" className="ml-auto" icon={<LogOut />} onClick={() => void logout()}>Sign out</Button>
        </div>
        <div className="surface p-6">
          <h1 className="text-[19px] font-semibold tracking-[-0.01em]">{kind === 'password' ? 'Choose a new password' : 'Set up two-step verification'}</h1>
          <p className="mb-5 mt-1 text-[13px] text-muted-foreground">
            {kind === 'password'
              ? `Hi ${user?.first_name ?? ''}, your account was created with a temporary password. Choose your own before continuing.`
              : 'Your organisation requires an authenticator app for every account. It takes about a minute.'}
          </p>
          {kind === 'password' ? <PasswordChangeForm /> : <MfaEnrollPanel />}
        </div>
      </div>
    </div>
  )
}
