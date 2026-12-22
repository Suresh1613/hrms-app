import { Briefcase, CalendarDays, FileText, KeyRound, Lock, Plus, Save, ShieldCheck, ShieldOff, Sparkles, Users, Wallet, X } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { MfaEnrollPanel, PasswordChangeForm } from '../components/AccountSecurity'
import { Avatar, Badge, Button, Card, Empty, ErrorNote, Field, Kpi, PageHeader, PageSkeleton, StatusBadge, Table, toast } from '../components/ui'
import { api } from '../lib/api'
import { isLead, useAuth } from '../lib/auth'
import { fmtDate, inr, title } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { PALETTE } from '../lib/theme'

const PHONE_RE = /^\+?[0-9 ]{10,16}$/
const linkCls = 'text-xs font-medium text-info hover:underline'
const ghostLinkCls =
  'inline-flex h-9 items-center gap-1.5 rounded-[9px] border border-border bg-card px-3.5 text-[13px] font-medium text-foreground shadow-[var(--shadow-soft)] transition-colors hover:bg-hover [&>svg]:size-4'

export default function Profile() {
  const { user } = useAuth()
  const p = useApi<any>('/api/v1/profile')
  if (p.loading && !p.data) return <PageSkeleton />
  const d = p.data
  if (!d)
    return (
      <div className="space-y-4">
        <PageHeader title="Profile & security" description="Your employment record, compensation and sign-in protection." />
        <Card><ErrorNote error={p.error} /><Empty icon={<Users />} title="Profile unavailable" hint="Refresh the page or try again in a moment." /></Card>
      </div>
    )
  const s = d.salary
  const reports: any[] = d.reports ?? []
  const tenureYrs = d.date_of_joining ? Math.max(0, (Date.now() - new Date(d.date_of_joining + 'T00:00:00+05:30').getTime()) / (365.25 * 86_400_000)) : 0

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow={<span className="num">{d.emp_code}</span>}
        title="Profile & security"
        description="Your employment record, compensation and sign-in protection."
        actions={
          <>
            <Button variant="ghost" icon={<ShieldCheck />} onClick={() => document.getElementById('security')?.scrollIntoView({ block: 'start' })}>Account security</Button>
            <Link to="/payroll" className={ghostLinkCls}><FileText />Payslips</Link>
          </>
        }
      />
      <ErrorNote error={p.error} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Annual CTC" value={Number(s?.ctc_annual ?? 0)} format={s ? (n) => inr(n) : () => '—'} icon={<Wallet />} tone="primary" sub={s ? `Effective ${fmtDate(s.effective_from)}` : 'No salary structure on file'} />
        <Kpi label="Tenure" value={tenureYrs} format={(n) => `${n.toFixed(1)} yrs`} icon={<CalendarDays />} tone="info" sub={`Joined ${fmtDate(d.date_of_joining)}`} />
        <Kpi label="Direct reports" value={reports.length} icon={<Users />} tone="success" sub={reports.length ? 'Reporting to you' : 'Individual contributor'} />
        <Kpi label="Skills on profile" value={(d.skills ?? []).length} icon={<Sparkles />} tone="violet" sub="of 25 · used by search & career coach" />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="Employment details" icon={<Briefcase />} description="Maintained by HR. Raise a helpdesk ticket if anything is out of date.">
          <div className="mb-4 flex flex-wrap items-center gap-3.5">
            <Avatar name={d.full_name} size={52} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[16px] font-semibold text-foreground">{d.full_name}</div>
              <div className="truncate text-[13px] text-muted-foreground">{d.designation} · {d.department} · Grade {d.grade}</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <Badge tone="neutral">{title(d.role)}</Badge>
                <StatusBadge s={d.work_mode} />
                <StatusBadge s={d.status} />
              </div>
            </div>
          </div>
          <dl className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            <Item label="Work email" value={d.email} />
            <Item label="Location" value={d.location} />
            <Item label="Reports to" value={d.manager_name ?? '—'} />
            <Item label="Date of joining" value={fmtDate(d.date_of_joining)} />
            <Item label="Date of birth" value={fmtDate(d.date_of_birth)} />
            <Item label="Tax regime" value={d.tax_regime === 'OLD' ? 'Old regime' : 'New regime'} />
          </dl>
        </Card>
        <Card title="Sensitive identifiers" icon={<Lock />} description="Encrypted at rest (Fernet); only the last 4 digits are ever shown.">
          <dl className="space-y-2.5">
            <Item label="PAN" value={d.pan_masked ?? '—'} mono />
            <Item label="Aadhaar" value={d.aadhaar_masked ?? '—'} mono />
            <Item label="Bank account" value={`${d.bank_masked ?? '—'}${d.bank_ifsc ? ` · ${d.bank_ifsc}` : ''}`} mono />
            <Item label="UAN (EPF)" value={d.uan ?? '—'} mono />
          </dl>
          <p className="mt-3 text-xs text-muted-foreground">
            To change bank details, raise an HR_PAYROLL ticket in <Link to="/helpdesk" className="font-medium text-info hover:underline">Helpdesk</Link>.
          </p>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <EditContact phone={d.phone ?? ''} skills={d.skills ?? []} onSaved={p.reload} />
        <Compensation s={s} />
        <Card
          title="Direct reports"
          icon={<Users />}
          description={reports.length ? `${reports.length} ${reports.length === 1 ? 'person reports' : 'people report'} to you` : 'Nobody reports to you directly'}
          action={reports.length > 0 && isLead(user?.role) && <Link to="/team" className={linkCls}>My team →</Link>}
        >
          {reports.length === 0 ? (
            <Empty icon={<Users />} title="No direct reports" hint="People who report to you will appear here." />
          ) : (
            <div className="max-h-80 overflow-y-auto scrollbar-thin">
              <Table
                rows={reports}
                columns={[
                  {
                    key: 'full_name',
                    label: 'Employee',
                    render: (r) => (
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Avatar name={r.full_name} size={26} />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-foreground">{r.full_name}</div>
                          <div className="truncate text-[11.5px] text-muted-foreground">{r.designation}</div>
                        </div>
                      </div>
                    ),
                  },
                  { key: 'emp_code', label: 'Code', className: 'text-right', render: (r) => <span className="num text-muted-foreground">{r.emp_code}</span> },
                ]}
              />
            </div>
          )}
        </Card>
      </div>

      <section id="security" aria-label="Account security" className="grid scroll-mt-4 gap-4 lg:grid-cols-2">
        <Card title="Password" icon={<KeyRound />} description="Choose a strong password you don't use anywhere else.">
          <PasswordChangeForm />
        </Card>
        <MfaCard onChanged={p.reload} />
      </section>
    </div>
  )
}

const Item = ({ label, value, mono }: { label: string; value: string; mono?: boolean }) => (
  <div className="panel-inset min-w-0 px-3 py-2">
    <dt className="text-[11px] font-medium uppercase tracking-[0.06em] text-soft">{label}</dt>
    <dd className={`mt-0.5 truncate text-[13px] font-medium text-foreground ${mono ? 'num' : ''}`} title={value}>{value}</dd>
  </div>
)

function Compensation({ s }: { s: any }) {
  const parts = s
    ? [
        { label: 'Basic', v: Number(s.basic_monthly ?? 0) },
        { label: 'HRA', v: Number(s.hra_monthly ?? 0) },
        { label: 'Special allowance', v: Number(s.special_monthly ?? 0) },
        { label: 'Employer PF', v: Number(s.employer_pf_monthly ?? 0) },
      ]
    : []
  const total = parts.reduce((a, x) => a + x.v, 0)
  return (
    <Card
      title="Compensation"
      icon={<Wallet />}
      description={s ? `Monthly components · effective ${fmtDate(s.effective_from)}` : undefined}
      action={<Link to="/payroll" className={linkCls}>Payslips →</Link>}
    >
      {!s ? (
        <Empty icon={<Wallet />} title="No salary structure on file" hint="HR publishes it after your offer is processed." />
      ) : (
        <>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[12.5px] text-muted-foreground">Annual CTC</span>
            <span className="num text-[22px] font-semibold leading-none text-foreground">{inr(s.ctc_annual)}</span>
          </div>
          {total > 0 && (
            <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
              {parts.map((x, i) => <div key={x.label} style={{ width: `${(100 * x.v) / total}%`, background: PALETTE[i] }} />)}
            </div>
          )}
          <dl className="mt-3 text-[13px]">
            {parts.map((x, i) => (
              <div key={x.label} className="flex items-center justify-between gap-2 border-b border-border py-1.5">
                <dt className="flex items-center gap-2 text-muted-foreground"><span className="size-2 rounded-full" style={{ background: PALETTE[i] }} aria-hidden />{x.label} / month</dt>
                <dd className="num text-foreground">{inr(x.v)}</dd>
              </div>
            ))}
            <div className="flex items-center justify-between gap-2 py-1.5">
              <dt className="text-muted-foreground">Performance bonus / year</dt>
              <dd className="num text-foreground">{inr(s.performance_bonus_annual)}</dd>
            </div>
          </dl>
        </>
      )}
    </Card>
  )
}

function EditContact({ phone, skills, onSaved }: { phone: string; skills: string[]; onSaved: () => void }) {
  const skillId = useId()
  const [ph, setPh] = useState(phone)
  const [sk, setSk] = useState<string[]>(skills)
  const [draft, setDraft] = useState('')
  useEffect(() => {
    setPh(phone)
    setSk(skills)
  }, [phone, skills])

  const add = () => {
    const v = draft.trim().slice(0, 40)
    if (v && !sk.some((x) => x.toLowerCase() === v.toLowerCase()) && sk.length < 25) setSk([...sk, v])
    setDraft('')
  }
  const phoneOk = ph.trim() === '' || PHONE_RE.test(ph.trim())
  const dirty = ph.trim() !== phone || sk.join('|') !== skills.join('|')
  const save = useAction(async () => {
    // Empty string clears the number server-side; null would mean "leave unchanged".
    await api('/api/v1/profile', { method: 'PATCH', body: { phone: ph.trim(), skills: sk } })
    toast('Profile updated')
    onSaved()
  })

  return (
    <Card title="Contact & skills" description="Visible to colleagues in the directory.">
      <form
        className="space-y-3.5"
        onSubmit={(e) => {
          e.preventDefault()
          if (phoneOk && dirty) save.run()
        }}
      >
        <Field label="Mobile" hint={phoneOk ? '10–16 digits, optional +country code. Leave blank to remove.' : <span className="text-danger">Enter 10–16 digits, e.g. +91 98450 12345</span>}>
          <input type="tel" className="field num" value={ph} onChange={(e) => setPh(e.target.value)} placeholder="+91 98450 12345" autoComplete="tel" aria-invalid={!phoneOk} />
        </Field>
        {/* Not wrapped in <Field>/<label>: a label around the chip buttons would "click" the first remove button. */}
        <div>
          <label htmlFor={skillId} className="mb-1.5 block text-[12.5px] font-medium text-medium">
            Skills <span className="num text-soft">({sk.length}/25)</span>
          </label>
          <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-[9px] border border-border bg-field px-2 py-1.5 shadow-[var(--shadow-soft)] transition-[border-color,box-shadow] focus-within:border-primary focus-within:shadow-[0_0_0_3px_var(--primary-soft)]">
            {sk.map((x) => (
              <span key={x} className="inline-flex items-center gap-0.5 rounded-[6px] border border-border bg-card py-0.5 pl-2 pr-0.5 text-xs text-foreground">
                {x}
                <button type="button" aria-label={`Remove ${x}`} onClick={() => setSk(sk.filter((y) => y !== x))} className="grid size-4 place-items-center rounded-[4px] text-muted-foreground hover:bg-hover hover:text-foreground">
                  <X className="size-3" />
                </button>
              </span>
            ))}
            <input
              id={skillId}
              className="min-w-24 flex-1 bg-transparent px-1 text-[13px] outline-none placeholder:text-soft"
              placeholder={sk.length >= 25 ? 'Limit reached' : 'Type and press Enter'}
              disabled={sk.length >= 25}
              maxLength={40}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault()
                  add()
                }
              }}
            />
            {draft.trim() && (
              <button type="button" aria-label={`Add skill ${draft.trim()}`} onClick={add} className="grid size-6 place-items-center rounded-[6px] text-muted-foreground hover:bg-hover hover:text-foreground">
                <Plus className="size-4" />
              </button>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">Used by the directory search and the AI career coach.</p>
        </div>
        <ErrorNote error={save.error} />
        <div className="flex gap-2">
          <Button type="submit" loading={save.busy} disabled={!dirty || !phoneOk} icon={<Save />}>Save changes</Button>
          {dirty && <Button type="button" variant="subtle" onClick={() => { setPh(phone); setSk(skills); setDraft('') }}>Discard</Button>}
        </div>
      </form>
    </Card>
  )
}

function MfaCard({ onChanged }: { onChanged: () => void }) {
  const { user, reload } = useAuth()
  const [code, setCode] = useState('')
  const enabled = !!user?.mfa_enabled

  const disable = useAction(async () => {
    await api('/api/v1/auth/mfa/disable', { body: { code: code.trim() } })
    await reload()
    setCode('')
    toast('Two-factor authentication disabled', 'warning')
    onChanged()
  })
  const codeOk = /^[0-9A-Za-z-]{6,12}$/.test(code.trim())

  return (
    <Card
      title="Two-step verification"
      icon={<ShieldCheck />}
      description="Authenticator-app codes (TOTP) protect payslips, PAN/Aadhaar and approvals."
      action={enabled ? <Badge tone="success"><ShieldCheck />Enabled</Badge> : <Badge tone="warning">Not enabled</Badge>}
    >
      {enabled ? (
        <form
          className="space-y-3.5"
          onSubmit={(e) => {
            e.preventDefault()
            if (codeOk) disable.run()
          }}
        >
          <p className="text-[13px] text-muted-foreground">
            Sign-ins require a 6-digit code from your authenticator app. To turn it off, confirm with a current code. If your organisation requires two-step verification, it can't be disabled.
          </p>
          <Field label="Current code">
            <input className="field num max-w-[200px]" style={{ letterSpacing: '0.3em' }} inputMode="numeric" autoComplete="one-time-code" maxLength={12} value={code} onChange={(e) => setCode(e.target.value)} placeholder="123456" />
          </Field>
          <ErrorNote error={disable.error} />
          <Button type="submit" variant="danger" loading={disable.busy} disabled={!codeOk} icon={<ShieldOff />}>Disable two-step verification</Button>
        </form>
      ) : (
        <MfaEnrollPanel onDone={onChanged} />
      )}
    </Card>
  )
}
