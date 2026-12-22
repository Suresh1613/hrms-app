/* Sign-in — split layout modelled on 21st.dev "Split Sign In Form" (diarmuradi/sign-in-3),
   restyled with the Halcyon tokens. Two steps: credentials -> TOTP (when MFA is enabled). */
import { motion } from 'framer-motion'
import { ArrowRight, Eye, EyeOff, KeyRound, ShieldCheck, Sparkles } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Button, ErrorNote, Field } from '../components/ui'
import { useAuth } from '../lib/auth'
import { DEMO_ACCOUNTS, PORTAL_NAME } from '../lib/portal'

const HIGHLIGHTS = [
  ['AI Copilot', 'Ask policy questions or act — every change waits for your confirmation.'],
  ['Hybrid 10–7 IST', 'Check in from office or home, plan your week, regularize in seconds.'],
  ['Indian payroll', 'EPF, ESI, PT and TDS explained line by line, Old vs New regime compared.'],
] as const

export default function Login() {
  const { login, verifyMfa } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [mfaToken, setMfaToken] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      if (mfaToken) await verifyMfa(mfaToken, code)
      else {
        const r = await login(email, password)
        if (r.mfa_required) setMfaToken(r.mfa_token!)
      }
    } catch (err) {
      setError(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid min-h-full lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <div className="flex flex-col px-6 py-8 sm:px-12">
        <div className="flex items-center gap-2.5">
          <div className="grid size-8 place-items-center rounded-[9px] bg-primary text-[12px] font-bold text-primary-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]">CG</div>
          <div className="leading-tight">
            <div className="text-[13.5px] font-semibold">Creative Genius Solutions</div>
            <div className="text-[11.5px] text-muted-foreground">{PORTAL_NAME}</div>
          </div>
        </div>

        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }} className="mx-auto my-auto w-full max-w-[380px] py-10">
          <div className="mb-6 grid size-11 place-items-center rounded-full border border-border bg-card shadow-[var(--shadow-soft)]">
            {mfaToken ? <ShieldCheck className="size-5 text-primary" /> : <KeyRound className="size-5 text-medium" />}
          </div>
          <h1 className="text-[22px] font-semibold tracking-[-0.02em]">{mfaToken ? 'Two-step verification' : 'Sign in to your account'}</h1>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {mfaToken ? 'Enter the 6-digit code from your authenticator app, or a recovery code.' : 'Use your work email and password.'}
          </p>

          <form onSubmit={submit} className="mt-6 space-y-4">
            {!mfaToken ? (
              <>
                <Field label="Work email">
                  <input className="field" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@creativegeniussolutions.in" />
                </Field>
                <Field label="Password">
                  <div className="relative">
                    <input className="field pr-10" type={show ? 'text' : 'password'} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
                    <button type="button" aria-label={show ? 'Hide password' : 'Show password'} onClick={() => setShow((s) => !s)}
                      className="absolute right-1.5 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-[7px] text-muted-foreground hover:bg-hover hover:text-foreground">
                      {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                    </button>
                  </div>
                </Field>
              </>
            ) : (
              <Field label="Authentication code">
                <input className="field num h-11 text-center text-lg tracking-[0.45em]" autoFocus inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} />
              </Field>
            )}
            <ErrorNote error={error} />
            <Button type="submit" loading={busy} className="h-10 w-full" icon={mfaToken ? <ShieldCheck /> : undefined}>
              {mfaToken ? 'Verify and sign in' : <>Sign in <ArrowRight className="size-4" /></>}
            </Button>
            {mfaToken && <Button variant="subtle" className="w-full" onClick={() => { setMfaToken(null); setCode('') }}>Use a different account</Button>}
          </form>

          {!mfaToken && (
            <div className="mt-8">
              <div className="mb-2 flex items-center gap-3 text-[11px] font-medium uppercase tracking-[0.08em] text-soft">
                <span className="h-px flex-1 bg-border" />Demo accounts<span className="h-px flex-1 bg-border" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                {DEMO_ACCOUNTS.map((d) => (
                  <button key={d.email} type="button" onClick={() => setEmail(d.email)}
                    className={`rounded-[10px] border px-3 py-2 text-left transition-colors ${email === d.email ? 'border-primary bg-primary-soft' : 'border-border bg-card hover:border-border-strong'}`}>
                    <div className="text-[12px] font-semibold">{d.role.replace('_', ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())}</div>
                    <div className="truncate text-[11.5px] text-muted-foreground">{d.email.split('@')[0]}@…</div>
                  </button>
                ))}
              </div>
              <p className="mt-3 text-[12px] text-muted-foreground">The demo password is printed by <code className="font-mono">setup-db.ps1</code> and listed in README.md.</p>
            </div>
          )}
        </motion.div>
        <p className="text-[11.5px] text-soft">Protected by Argon2id, rotating sessions and optional TOTP two-step verification.</p>
      </div>

      <div className="relative hidden overflow-hidden p-3 lg:block">
        <div className="relative flex h-full flex-col justify-between overflow-hidden rounded-[20px] border border-border bg-panel p-10 shadow-[var(--shadow-panel)]">
          <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 size-[420px] rounded-full opacity-60 blur-3xl" style={{ background: 'radial-gradient(circle, var(--primary-muted), transparent 65%)' }} />
          <div className="relative">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-[11.5px] font-medium text-medium shadow-[var(--shadow-soft)]">
              <Sparkles className="size-3.5 text-primary" /> AI-native HRMS
            </span>
            <h2 className="mt-5 max-w-md text-[30px] font-semibold leading-[1.15] tracking-[-0.025em]">Everything your 1,000-person team needs, in one calm place.</h2>
          </div>
          <ul className="relative space-y-3">
            {HIGHLIGHTS.map(([t, d]) => (
              <li key={t} className="rounded-[14px] border border-border bg-card p-4 shadow-[var(--shadow-soft)]">
                <div className="text-[13.5px] font-semibold">{t}</div>
                <div className="mt-0.5 text-[13px] text-muted-foreground">{d}</div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}
