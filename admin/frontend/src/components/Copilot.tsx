import { AnimatePresence, motion } from 'framer-motion'
import { ArrowUp, Bot, CheckCircle2, Loader2, LogOut, Mic, MicOff, Moon, Sparkles, Trash2, Volume2, VolumeX, X, XCircle } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { NAV } from '../lib/nav'
import { AI_BASE, COPILOT_SUGGESTIONS } from '../lib/portal'
import { useWs, type WsMessage } from '../lib/ws'
import { Markdown } from './Markdown'
import { useTheme } from '../lib/theme'
import { CommandPalette, type CommandItem } from './CommandPalette'
import { AiBadge, Badge, Button, IconButton, spring, toast } from './ui'

type Action = { action_id: number; tool: string; title: string; summary: string; args: Record<string, unknown>; state?: 'pending' | 'running' | 'done' | 'failed' | 'cancelled'; result?: string }
type Msg = { id: string; role: 'user' | 'assistant'; text: string; actions: Action[]; streaming?: boolean; mode?: string; citations?: { policy: string; section: string }[] }

interface CopilotCtx {
  openDock: () => void
  ask: (text: string, opts?: { voice?: boolean }) => void
  openPalette: () => void
  startVoice: () => void
}
const Ctx = createContext<CopilotCtx>(null as unknown as CopilotCtx)
export const useCopilot = () => useContext(Ctx)

/* ---------------- voice (Web Speech API) ---------------- */
type SR = { lang: string; interimResults: boolean; continuous: boolean; start: () => void; stop: () => void; onresult: (e: any) => void; onend: () => void; onerror: (e: any) => void }
const SpeechRec: (new () => SR) | undefined = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition

function speak(text: string) {
  if (!('speechSynthesis' in window)) return
  window.speechSynthesis.cancel()
  const u = new SpeechSynthesisUtterance(text.replace(/[*_`#>[\]()]/g, '').slice(0, 600))
  u.lang = 'en-IN'
  u.rate = 1.02
  window.speechSynthesis.speak(u)
}

export function CopilotProvider({ children }: { children: ReactNode }) {
  const [dock, setDock] = useState(false)
  const [palette, setPalette] = useState(false)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [busy, setBusy] = useState(false)
  const [listening, setListening] = useState(false)
  const [speakOn, setSpeakOn] = useState(false)
  const [interim, setInterim] = useState('')
  const recRef = useRef<SR | null>(null)
  const ws = useWs()
  const navigate = useNavigate()
  const pending = useRef<{ id: string; voice: boolean; ws?: boolean } | null>(null)

  const patch = useCallback((id: string, fn: (m: Msg) => Msg) => setMsgs((ms) => ms.map((m) => (m.id === id ? fn(m) : m))), [])

  const handleEvent = useCallback(
    (id: string, ev: WsMessage) => {
      if (ev.type === 'meta') patch(id, (m) => ({ ...m, mode: ev.ai_mode, citations: ev.citations }))
      else if (ev.type === 'token') patch(id, (m) => ({ ...m, text: m.text + ev.text }))
      else if (ev.type === 'confirmation')
        patch(id, (m) => ({ ...m, actions: [...m.actions, { action_id: ev.action_id, tool: ev.tool, title: ev.title, summary: ev.summary, args: ev.args, state: 'pending' }] }))
      else if (ev.type === 'navigate') {
        navigate(ev.path)
        patch(id, (m) => ({ ...m, text: m.text || `Opening **${ev.label ?? ev.path}**…` }))
      }
    },
    [navigate, patch],
  )

  const finish = useCallback(
    (id: string, voice: boolean) => {
      setBusy(false)
      pending.current = null
      setMsgs((ms) => {
        const m = ms.find((x) => x.id === id)
        if (m && (voice || speakOn)) speak(m.text || (m.actions.length ? 'Please review and confirm the action.' : ''))
        return ms.map((x) => (x.id === id ? { ...x, streaming: false } : x))
      })
    },
    [speakOn],
  )

  useEffect(
    () =>
      ws.subscribe((ev) => {
        const p = pending.current
        if (!p || ev.request_id !== p.id) return
        if (ev.type === 'done') finish(p.id, p.voice)
        else handleEvent(p.id, ev)
      }),
    [ws, handleEvent, finish],
  )

  // If the socket drops while a streamed answer is in flight, end that request instead of spinning forever.
  useEffect(() => {
    const p = pending.current
    if (!ws.connected && p?.ws) {
      handleEvent(p.id, { type: 'token', text: '\n\n_Connection lost - please try again._' })
      finish(p.id, p.voice)
    }
  }, [ws.connected, handleEvent, finish])

  const ask = useCallback(
    async (text: string, opts?: { voice?: boolean }) => {
      const q = text.trim()
      if (!q || busy) return
      setDock(true)
      setPalette(false)
      const id = `a${Date.now()}`
      const history = msgs.slice(-10).map((m) => ({ role: m.role, content: m.text }))
      setMsgs((ms) => [...ms, { id: `u${Date.now()}`, role: 'user', text: q, actions: [] }, { id, role: 'assistant', text: '', actions: [], streaming: true }])
      setBusy(true)
      pending.current = { id, voice: !!opts?.voice }
      if (ws.send({ type: 'chat', message: q, history, request_id: id })) {
        pending.current = { id, voice: !!opts?.voice, ws: true }
        return
      }
      try {
        const r = await api<any>(`${AI_BASE}/chat`, { body: { message: q, history } })
        handleEvent(id, { type: 'meta', ai_mode: r.ai_mode, citations: r.citations })
        if (r.text) handleEvent(id, { type: 'token', text: r.text })
        r.actions.forEach((a: any) => handleEvent(id, { type: 'confirmation', ...a }))
        if (r.navigate) handleEvent(id, r.navigate)
      } catch (e) {
        handleEvent(id, { type: 'token', text: `⚠️ ${(e as Error).message}` })
      }
      finish(id, !!opts?.voice)
    },
    [busy, msgs, ws, handleEvent, finish],
  )

  const act = useCallback(
    async (msgId: string, a: Action, confirm: boolean) => {
      const set = (s: Partial<Action>) => patch(msgId, (m) => ({ ...m, actions: m.actions.map((x) => (x.action_id === a.action_id ? { ...x, ...s } : x)) }))
      set({ state: 'running' })
      try {
        const r = await api<any>(`${AI_BASE}/actions/${a.action_id}/${confirm ? 'confirm' : 'cancel'}`, { method: 'POST' })
        if (!confirm) return set({ state: 'cancelled' })
        if (r.status === 'EXECUTED') {
          set({ state: 'done', result: describeResult(r.result) })
          toast(`Done: ${a.title}`)
          window.dispatchEvent(new CustomEvent('cgs:data-changed', { detail: a.tool }))
        } else set({ state: 'failed', result: r.error })
      } catch (e) {
        set({ state: 'failed', result: (e as Error).message })
      }
    },
    [patch],
  )

  const startVoice = useCallback(() => {
    if (!SpeechRec) {
      toast('Voice input is not supported in this browser (try Chrome or Edge)', 'warning')
      return
    }
    if (listening) {
      recRef.current?.stop()
      return
    }
    setDock(true)
    const rec = new SpeechRec()
    rec.lang = 'en-IN'
    rec.interimResults = true
    rec.continuous = false
    let finalText = ''
    rec.onresult = (e: any) => {
      let txt = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        txt += e.results[i][0].transcript
        if (e.results[i].isFinal) finalText = txt
      }
      setInterim(txt)
    }
    rec.onerror = () => setListening(false)
    rec.onend = () => {
      setListening(false)
      setInterim('')
      if (finalText) ask(finalText, { voice: true })
    }
    recRef.current = rec
    setListening(true)
    rec.start()
  }, [listening, ask])

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette((p) => !p)
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])

  const value = useMemo(() => ({ openDock: () => setDock(true), ask, openPalette: () => setPalette(true), startVoice }), [ask, startVoice])

  return (
    <Ctx.Provider value={value}>
      {children}
      <Palette open={palette} onOpenChange={setPalette} onAsk={(t) => ask(t)} />
      <Dock
        open={dock}
        onClose={() => setDock(false)}
        msgs={msgs}
        busy={busy}
        onAsk={ask}
        onAct={act}
        listening={listening}
        interim={interim}
        onVoice={startVoice}
        speakOn={speakOn}
        onToggleSpeak={() => setSpeakOn((s) => !s)}
        onClear={() => setMsgs([])}
      />
      {!dock && (
        <motion.button
          aria-label="Open AI Copilot"
          onClick={() => setDock(true)}
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          whileTap={{ scale: 0.96 }}
          transition={spring}
          className="fixed bottom-5 right-5 z-40 flex h-11 items-center gap-2 rounded-full bg-foreground pl-3.5 pr-4 text-[13px] font-medium text-background shadow-[0_18px_40px_-16px_rgba(0,0,0,0.5)] hover:opacity-95"
        >
          <span className="grid size-6 place-items-center rounded-full bg-primary text-primary-foreground"><Sparkles className="size-3.5" /></span>
          Ask Copilot
          <kbd className="ml-1 rounded-md border border-background/20 px-1.5 text-[10px] text-background/70">Ctrl K</kbd>
        </motion.button>
      )}
    </Ctx.Provider>
  )
}

function describeResult(r: any): string {
  if (!r) return 'Completed'
  if (r.markdown) return r.markdown
  if (r.ticket_no) return `Ticket **${r.ticket_no}** raised (${r.priority}, SLA ${new Date(r.sla_due_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}).`
  if (r.status && r.days) return `Leave request #${r.id} submitted for ${r.days} day(s) — status **${String(r.status).replace(/_/g, ' ')}**.`
  if (r.regularization_status) return `Regularization for ${r.work_date} sent for approval.`
  if (r.office_days !== undefined) return `Roster updated — ${r.office_days} office day(s) planned.${r.warning ? ` ⚠️ ${r.warning}` : ''}`
  if (r.policy_flags) return `Expense #${r.id} submitted (${String(r.status).replace(/_/g, ' ')})${r.policy_flags.length ? ` · flags: ${r.policy_flags.join(', ')}` : ''}.`
  if (r.title && r.department_id) return `Requisition **${r.title}** created (#${r.id}).`
  if (r.meeting_link) return `Interview scheduled · ${r.meeting_link}`
  return 'Completed'
}

/* ---------------- Ctrl+K palette (21st Command Palette) ---------------- */
function Palette({ open, onOpenChange, onAsk }: { open: boolean; onOpenChange: (o: boolean) => void; onAsk: (t: string) => void }) {
  const navigate = useNavigate()
  const { user, logout } = useAuth()
  const { theme, toggle } = useTheme()
  const items = useMemo<CommandItem[]>(() => {
    const nav = NAV.filter((n) => !n.roles || (user && n.roles.includes(user.role))).map((n) => ({
      id: `nav-${n.path}`, group: 'Go to', title: n.label, subtitle: n.section, icon: <n.icon />, keywords: n.path,
      preview: { description: `Open ${n.label}.`, details: [['Section', n.section ?? 'General'], ['Route', n.path]] as [string, string][] },
      onSelect: () => navigate(n.path),
    }))
    const ask = COPILOT_SUGGESTIONS.map((s, i) => ({
      id: `sug-${i}`, group: 'Ask Copilot', title: s, icon: <Sparkles />, keywords: 'ai copilot ask',
      preview: { description: 'Copilot answers from HR policy and your data. Anything that changes data shows a Confirm & Execute card first.' },
      onSelect: () => onAsk(s),
    }))
    const acts: CommandItem[] = [
      { id: 'theme', group: 'Preferences', title: theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode', icon: <Moon />, keywords: 'theme appearance', onSelect: toggle,
        preview: { description: 'Changes the look of the whole portal. You can switch back at any time.' } },
      { id: 'logout', group: 'Preferences', title: 'Sign out', icon: <LogOut />, keywords: 'logout exit', onSelect: () => { void logout() },
        preview: { description: 'Ends this session and revokes its refresh token.' } },
    ]
    return [...nav, ...ask, ...acts]
  }, [user, navigate, onAsk, theme, toggle, logout])
  const extra = useCallback((q: string): CommandItem[] => (q.trim()
    ? [{ id: 'ask-free', group: 'Copilot', title: `Ask: “${q.trim()}”`, icon: <Bot />, onSelect: () => onAsk(q),
        preview: { description: 'Send this to the HR Copilot. Policy answers cite their source; actions need your confirmation.', details: [['Voice', 'Mic button in the Copilot panel'], ['Shortcut', 'Ctrl + K']] } }]
    : []), [onAsk])
  return <CommandPalette open={open} onOpenChange={onOpenChange} items={items} extra={extra} placeholder="Search pages or ask Copilot… e.g. “apply leave next Friday”" />
}

/* ---------------- slide-over dock ---------------- */
function Dock(props: {
  open: boolean; onClose: () => void; msgs: Msg[]; busy: boolean; onAsk: (t: string) => void; onAct: (id: string, a: Action, confirm: boolean) => void
  listening: boolean; interim: string; onVoice: () => void; speakOn: boolean; onToggleSpeak: () => void; onClear: () => void
}) {
  const { open, onClose, msgs, busy, onAsk, onAct, listening, interim, onVoice, speakOn, onToggleSpeak, onClear } = props
  const [input, setInput] = useState('')
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => end.current?.scrollIntoView({ behavior: 'smooth' }), [msgs, open])
  const submit = () => {
    onAsk(input)
    setInput('')
  }
  return (
    <AnimatePresence>
      {open && (
        <motion.aside
          role="complementary"
          aria-label="AI Copilot"
          initial={{ x: '105%' }}
          animate={{ x: 0 }}
          exit={{ x: '105%' }}
          transition={{ type: 'spring', stiffness: 300, damping: 34 }}
          className="fixed bottom-2 right-2 top-2 z-50 flex w-[min(440px,calc(100vw-1rem))] flex-col overflow-hidden rounded-[18px] border border-border bg-card shadow-[var(--shadow-menu)]"
        >
          <header className="flex items-center gap-2.5 border-b border-border px-3.5 py-3">
            <div className="grid size-8 place-items-center rounded-[9px] bg-primary text-primary-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]">
              <Sparkles className="size-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[13.5px] font-semibold">HR Copilot</div>
              <div className="truncate text-[11.5px] text-muted-foreground">Policies · your data · actions with confirmation</div>
            </div>
            <IconButton label={speakOn ? 'Mute spoken replies' : 'Speak replies aloud'} onClick={onToggleSpeak} active={speakOn}>{speakOn ? <Volume2 /> : <VolumeX />}</IconButton>
            <IconButton label="Clear conversation" onClick={onClear}><Trash2 /></IconButton>
            <IconButton label="Close Copilot" onClick={onClose}><X /></IconButton>
          </header>
          <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 scrollbar-thin">
            {msgs.length === 0 && (
              <div className="pt-6">
                <div className="mx-auto mb-3 grid size-11 place-items-center rounded-[12px] bg-primary-soft text-primary-ink"><Bot className="size-5" /></div>
                <p className="mb-4 text-center text-[13px] text-muted-foreground">Ask a policy question, look up your data, or tell me what to do.<br />Every change shows a confirmation card first.</p>
                <div className="space-y-1.5">
                  {COPILOT_SUGGESTIONS.map((s) => (
                    <button key={s} onClick={() => onAsk(s)} className="flex w-full items-center gap-2 rounded-[10px] border border-border bg-background px-3 py-2 text-left text-[13px] text-medium transition-colors hover:border-border-strong hover:text-foreground">
                      <Sparkles className="size-3.5 shrink-0 text-primary" />{s}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {msgs.map((m) => (
              <div key={m.id} className={m.role === 'user' ? 'flex justify-end' : ''}>
                {m.role === 'user' ? (
                  <div className="max-w-[85%] rounded-[14px] rounded-br-[4px] bg-foreground px-3.5 py-2 text-[13.5px] text-background">{m.text}</div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex gap-2.5">
                      <div className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-primary-soft text-primary-ink"><Sparkles className="size-3" /></div>
                      <div className="min-w-0 flex-1">
                        {m.text ? <Markdown text={m.text} /> : m.streaming && <Loader2 className="size-4 animate-spin text-primary" />}
                        {!m.streaming && (m.mode || m.citations?.length) ? (
                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            <AiBadge mode={m.mode} />
                            {m.citations?.slice(0, 3).map((c) => <Badge key={c.policy + c.section} tone="neutral">{c.policy} § {c.section}</Badge>)}
                          </div>
                        ) : null}
                      </div>
                    </div>
                    {m.actions.map((a) => <ConfirmCard key={a.action_id} a={a} onAct={(ok) => onAct(m.id, a, ok)} />)}
                  </div>
                )}
              </div>
            ))}
            <div ref={end} />
          </div>
          <footer className="p-3">
            {listening && (
              <div className="mb-2 flex items-center gap-2 px-1 text-xs text-primary-ink">
                <span className="relative flex size-2"><span className="absolute inline-flex size-full animate-ping rounded-full bg-danger opacity-75" /><span className="relative inline-flex size-2 rounded-full bg-danger" /></span>
                Listening… <span className="truncate text-muted-foreground">{interim}</span>
              </div>
            )}
            <div className="rounded-[14px] border border-border bg-field p-2 shadow-[var(--shadow-soft)] focus-within:border-primary focus-within:shadow-[0_0_0_3px_var(--primary-soft)]">
              <textarea
                rows={2}
                aria-label="Message Copilot"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    submit()
                  }
                }}
                placeholder="Ask Copilot, or describe what to do…"
                className="max-h-32 w-full resize-none bg-transparent px-1.5 py-1 text-[13.5px] outline-none placeholder:text-soft"
              />
              <div className="flex items-center justify-between">
                <button type="button" aria-label={listening ? 'Stop voice input' : 'Voice input'} onClick={onVoice}
                  className={`grid size-8 place-items-center rounded-full transition-colors ${listening ? 'bg-danger/10 text-danger' : 'text-muted-foreground hover:bg-hover hover:text-foreground'}`}>
                  {listening ? <MicOff className="size-4" /> : <Mic className="size-4" />}
                </button>
                <span className="text-[11px] text-soft">Enter to send · Shift+Enter new line</span>
                <button type="button" aria-label="Send" onClick={submit} disabled={!input.trim() || busy}
                  className="grid size-8 place-items-center rounded-full bg-primary text-primary-foreground transition-opacity disabled:opacity-40">
                  {busy ? <Loader2 className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
                </button>
              </div>
            </div>
          </footer>
        </motion.aside>
      )}
    </AnimatePresence>
  )
}

function ConfirmCard({ a, onAct }: { a: Action; onAct: (ok: boolean) => void }) {
  const entries = Object.entries(a.args).filter(([, v]) => v !== null && v !== undefined && v !== '')
  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={spring} className="ml-8 overflow-hidden rounded-[12px] border border-border bg-background">
      <div className="flex items-center gap-2 border-b border-border bg-panel px-3 py-2 text-[12.5px] font-semibold">
        <Sparkles className="size-3.5 text-primary" /> {a.title}
        <span className="ml-auto">
          {a.state === 'done' && <Badge tone="success">Executed</Badge>}
          {a.state === 'failed' && <Badge tone="danger">Failed</Badge>}
          {a.state === 'cancelled' && <Badge tone="neutral">Cancelled</Badge>}
          {(a.state === 'pending' || a.state === 'running') && <Badge tone="warning">Needs confirmation</Badge>}
        </span>
      </div>
      <div className="space-y-2.5 p-3">
        <p className="text-[13px] text-foreground">{a.summary}</p>
        <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 rounded-[9px] bg-panel px-2.5 py-2 text-xs">
          {entries.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="capitalize text-muted-foreground">{k.replace(/_/g, ' ')}</dt>
              <dd className="truncate font-medium">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd>
            </div>
          ))}
        </dl>
        {(a.state === 'pending' || a.state === 'running') && (
          <div className="flex gap-2">
            <Button size="sm" loading={a.state === 'running'} onClick={() => onAct(true)} icon={<CheckCircle2 />}>Confirm &amp; Execute</Button>
            <Button size="sm" variant="ghost" disabled={a.state === 'running'} onClick={() => onAct(false)} icon={<XCircle />}>Cancel</Button>
          </div>
        )}
        {a.result && <Markdown text={a.result} className={a.state === 'failed' ? 'text-danger' : 'text-success'} />}
      </div>
    </motion.div>
  )
}
