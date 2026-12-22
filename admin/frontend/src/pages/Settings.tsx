import { Bot, Clock, Copy, KeyRound, Radio, Scale, ShieldCheck, ShieldOff, UserCog } from 'lucide-react'
import { useEffect, useState } from 'react'
import { LockNote, PageHeader, Row, useIsSuper } from '../components/kit'
import { AiBadge, Avatar, Badge, Button, Card, ErrorNote, Field, Skeleton, toast } from '../components/ui'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { inr, title } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { useWs } from '../lib/ws'

export default function Settings() {
  const isSuper = useIsSuper()
  const s = useApi<any>('/api/v1/admin/settings')
  const ai = useApi<any>('/api/v1/admin/ai/status')
  const [sec, setSec] = useState({ enforce_mfa: false, session_idle_minutes: 30 })
  useEffect(() => {
    if (s.data?.security) setSec({ enforce_mfa: !!s.data.security.enforce_mfa, session_idle_minutes: Number(s.data.security.session_idle_minutes ?? 30) })
  }, [s.data])
  const save = useAction(async () => {
    if (sec.enforce_mfa && !s.data?.security?.enforce_mfa && !window.confirm('Enforce MFA for every user? Users without MFA must enrol at their next sign-in.')) return
    const r = await api('/api/v1/admin/settings/security', { method: 'PUT', body: sec })
    toast(`Security policy saved · MFA ${r.enforce_mfa ? 'enforced' : 'optional'} · idle timeout ${r.session_idle_minutes} min`)
    s.reload()
  })
  const shift = s.data?.shift
  const stat = s.data?.statutory
  const dirty = s.data?.security && (sec.enforce_mfa !== !!s.data.security.enforce_mfa || sec.session_idle_minutes !== Number(s.data.security.session_idle_minutes))

  return (
    <div className="space-y-4">
      <PageHeader title="Security & Settings" sub="Organisation security policy, AI engine status, shift & statutory configuration, and your own MFA." />
      <ErrorNote error={s.error} />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Organisation security policy" icon={<ShieldCheck className="h-4 w-4 text-success" />}>
          {s.loading && !s.data ? <Skeleton className="h-40" /> : (
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.run() }}>
              <label className="flex items-center justify-between gap-4">
                <span><span className="block text-sm font-medium">Enforce MFA for all users</span><span className="text-xs text-muted-foreground">TOTP authenticator required at sign-in; users cannot disable it.</span></span>
                <input type="checkbox" role="switch" aria-checked={sec.enforce_mfa} className="h-5 w-5 accent-[#2f9e6b]" disabled={!isSuper} checked={sec.enforce_mfa} onChange={(e) => setSec({ ...sec, enforce_mfa: e.target.checked })} />
              </label>
              <Field label="Session idle timeout (minutes)" hint="5–240 minutes">
                <input className="field !w-40" type="number" min={5} max={240} required disabled={!isSuper} value={sec.session_idle_minutes} onChange={(e) => setSec({ ...sec, session_idle_minutes: Number(e.target.value) })} />
              </Field>
              {isSuper ? (
                <div className="flex items-center gap-3"><Button type="submit" loading={save.busy} disabled={!dirty}>Save policy</Button><span className="text-xs text-muted-foreground">Changes are audit-logged.</span></div>
              ) : <LockNote>Only a Super Admin can change organisation security settings. You can still manage your own MFA below.</LockNote>}
              <ErrorNote error={save.error} />
            </form>
          )}
        </Card>
        <Card title="AI engine" icon={<Bot className="h-4 w-4 text-info" />} action={ai.data && <AiBadge mode={ai.data.mode} />}>
          <ErrorNote error={ai.error} />
          {!ai.data ? <Skeleton className="h-40" /> : (
            <>
              <Row k="Status">{ai.data.enabled ? <Badge tone="success">Gemini connected</Badge> : <Badge tone="warning">Rule-based fallback</Badge>}</Row>
              <Row k="Flash model"><span className="font-mono text-xs">{ai.data.flash_model}</span></Row>
              <Row k="Pro model"><span className="font-mono text-xs">{ai.data.pro_model}</span></Row>
              <Row k="Embedding model"><span className="font-mono text-xs">{ai.data.embedding_model}</span></Row>
              {ai.data.notice && <p className="mt-3 rounded-xl bg-warning/10 px-3 py-2 text-xs text-warning">{ai.data.notice}</p>}
              {ai.data.last_error && <p className="mt-2 rounded-xl bg-danger/10 px-3 py-2 text-xs text-danger">Last AI error: {ai.data.last_error}</p>}
            </>
          )}
        </Card>
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        <MyMfa />
        <Card title="Shift" icon={<Clock className="h-4 w-4 text-primary" />}>
          {!shift ? <Skeleton className="h-28" /> : (
            <>
              <Row k="Hours">{shift.start} – {shift.end}</Row>
              <Row k="Grace">{shift.grace_minutes} min</Row>
              <Row k="Timezone">{shift.timezone}</Row>
            </>
          )}
          <p className="mt-2 text-xs text-muted-foreground">Read-only here; drives late marks, overtime and LOP.</p>
        </Card>
        <Card title="Statutory (payroll)" icon={<Scale className="h-4 w-4 text-warning" />}>
          {!stat ? <Skeleton className="h-28" /> : (
            <>
              <Row k="EPF rate">{(Number(stat.pf_rate) * 100).toFixed(0)}% of Basic</Row>
              <Row k="PF wage ceiling">{inr(stat.pf_wage_ceiling)}</Row>
              <Row k="ESI threshold">{inr(stat.esi_threshold)} gross/month</Row>
              <Row k="ESI (employee / employer)">{(Number(stat.esi_employee_rate) * 100).toFixed(2)}% / {(Number(stat.esi_employer_rate) * 100).toFixed(2)}%</Row>
              <Row k="Professional tax">{stat.pt_state}</Row>
            </>
          )}
        </Card>
      </div>
      <SessionCard />
    </div>
  )
}

function MyMfa() {
  const { user, reload } = useAuth()
  const [setup, setSetup] = useState<any>(null)
  const [code, setCode] = useState('')
  const start = useAction(async () => setSetup(await api('/api/v1/auth/mfa/setup', { method: 'POST' })))
  const enable = useAction(async () => {
    await api('/api/v1/auth/mfa/enable', { body: { code: code.trim() } })
    await reload()
    setSetup(null)
    setCode('')
    toast('MFA enabled — keep your recovery codes safe')
  })
  const disable = useAction(async () => {
    await api('/api/v1/auth/mfa/disable', { body: { code: code.trim() } })
    await reload()
    setCode('')
    toast('MFA disabled', 'warning')
  })
  const codeOk = code.trim().length >= 6 && code.trim().length <= 12
  return (
    <Card title="Your two-factor authentication" icon={<KeyRound className="h-4 w-4 text-info" />} action={user?.mfa_enabled ? <Badge tone="success">Enabled</Badge> : <Badge tone="warning">Off</Badge>}>
      {user?.mfa_enabled ? (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); disable.run() }}>
          <p className="text-sm text-muted-foreground">Your account is protected by an authenticator app. To turn it off, confirm with a current code.</p>
          <Field label="Authenticator code"><input className="field font-mono tracking-widest" inputMode="numeric" autoComplete="one-time-code" maxLength={12} value={code} onChange={(e) => setCode(e.target.value)} /></Field>
          <Button type="submit" variant="danger" loading={disable.busy} disabled={!codeOk} icon={<ShieldOff className="h-4 w-4" />}>Disable MFA</Button>
          <ErrorNote error={disable.error} />
        </form>
      ) : !setup ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">Admins handle payroll and PII — enable TOTP with Google Authenticator, Microsoft Authenticator or 1Password.</p>
          <Button loading={start.busy} icon={<ShieldCheck className="h-4 w-4" />} onClick={() => start.run()}>Set up MFA</Button>
          <ErrorNote error={start.error} />
        </div>
      ) : (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); enable.run() }}>
          <div className="flex flex-wrap items-start gap-4">
            <img src={setup.qr_png} alt="Scan this QR code with your authenticator app" className="h-40 w-40 rounded-2xl bg-white p-2" />
            <div className="min-w-0 flex-1 text-xs">
              <div className="text-muted-foreground">Can't scan? Enter this key:</div>
              <code className="mt-1 block break-all rounded-lg bg-field-inset px-2 py-1 font-mono">{setup.secret}</code>
            </div>
          </div>
          <div className="panel-inset p-3">
            <div className="mb-1 flex items-center justify-between text-xs"><span className="font-semibold uppercase tracking-wider text-warning">Recovery codes — shown once</span>
              <button type="button" className="flex items-center gap-1 text-info" onClick={() => navigator.clipboard.writeText(setup.recovery_codes.join('\n')).then(() => toast('Recovery codes copied'))}><Copy className="h-3 w-3" />Copy</button>
            </div>
            <div className="grid grid-cols-2 gap-1 font-mono text-xs">{setup.recovery_codes.map((c: string) => <span key={c}>{c}</span>)}</div>
          </div>
          <Field label="Enter the 6-digit code to confirm"><input className="field font-mono tracking-widest" inputMode="numeric" autoComplete="one-time-code" maxLength={12} value={code} onChange={(e) => setCode(e.target.value)} /></Field>
          <div className="flex gap-2"><Button type="submit" loading={enable.busy} disabled={!codeOk}>Enable MFA</Button><Button type="button" variant="ghost" onClick={() => { setSetup(null); setCode('') }}>Cancel</Button></div>
          <ErrorNote error={enable.error} />
        </form>
      )}
    </Card>
  )
}

function SessionCard() {
  const { user } = useAuth()
  const ws = useWs()
  if (!user) return null
  return (
    <Card title="Your session" icon={<UserCog className="h-4 w-4 text-primary" />}>
      <div className="flex flex-wrap items-center gap-4">
        <Avatar name={user.full_name} size={48} />
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{user.full_name} <span className="text-sm font-normal text-muted-foreground">· {user.emp_code}</span></div>
          <div className="text-sm text-muted-foreground">{user.email} · {user.designation} · {user.department}</div>
        </div>
        <Badge tone={user.role === 'SUPER_ADMIN' ? 'danger' : 'warning'}>{title(user.role)}</Badge>
        <Badge tone={ws.connected ? 'success' : 'neutral'}><Radio className="h-3 w-3" />Realtime {ws.connected ? 'connected' : 'offline'}</Badge>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">Access token is held in memory only; the rotating refresh token is an HttpOnly cookie. Role changes revoke all sessions.</p>
    </Card>
  )
}
