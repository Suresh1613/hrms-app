import { BookText, Cpu, FilePlus2, MessageCircleQuestion, Pencil, RefreshCw, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useCopilot } from '../components/Copilot'
import { n, PageHeader, SearchBox, tip } from '../components/kit'
import { Markdown } from '../components/Markdown'
import { Badge, Button, Card, Empty, ErrorNote, Field, Modal, Skeleton, Tabs, toast } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate, fmtDateTime } from '../lib/format'
import { useAction, useApi } from '../lib/hooks'
import { axisStyle, PALETTE } from '../lib/theme'

type Pane = 'content' | 'chunks'

export default function Policies() {
  const list = useApi<any[]>('/api/v1/admin/policies')
  const [sel, setSel] = useState<number | null>(null)
  const [q, setQ] = useState('')
  const [editing, setEditing] = useState<any>(null)
  useEffect(() => {
    if (sel == null && list.data?.length) setSel(list.data[0].id)
  }, [list.data, sel])
  const all = useAction(async () => {
    const r = await api<any[]>('/api/v1/admin/policies-reembed-all', { method: 'POST' })
    toast(`Re-embedded ${r.length} policies · ${r.reduce((a, x) => a + n(x.chunks), 0)} chunks with ${r[0]?.embedding_model ?? 'local model'}`)
    list.reload()
  })
  const shown = (list.data ?? []).filter((p) => !q || `${p.code} ${p.title} ${p.category}`.toLowerCase().includes(q.toLowerCase()))
  const chart = (list.data ?? []).map((p) => ({ name: p.code, chunks: n(p.chunks) }))
  return (
    <div className="space-y-4">
      <PageHeader
        title="HR Policies (RAG)"
        sub="Source of truth for Copilot answers. Every save re-chunks and re-embeds the policy for retrieval."
        actions={
          <>
            <Button variant="ghost" icon={<RefreshCw className="h-4 w-4" />} loading={all.busy} onClick={() => all.run()}>Re-embed all</Button>
            <Button icon={<FilePlus2 className="h-4 w-4" />} onClick={() => setEditing({})}>New policy</Button>
          </>
        }
      />
      <ErrorNote error={list.error || all.error} />
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-4">
          <Card title="Policies" action={<Badge tone="neutral">{(list.data ?? []).length}</Badge>}>
            <SearchBox value={q} onChange={setQ} placeholder="Search policies" className="mb-3 w-full" />
            {list.loading && !list.data ? <Skeleton className="h-64" /> : shown.length === 0 ? <Empty title="No policies" /> : (
              <ul className="max-h-[28rem] space-y-1.5 overflow-y-auto pr-1 scrollbar-thin">
                {shown.map((p) => (
                  <li key={p.id}>
                    <button onClick={() => setSel(p.id)} aria-current={sel === p.id} className={`w-full rounded-2xl px-3 py-2.5 text-left transition ${sel === p.id ? 'surface-sm' : 'hover:bg-primary/5'}`}>
                      <div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-medium">{p.title}</span><Badge tone="primary">v{p.version}</Badge></div>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] text-muted-foreground"><span className="font-mono">{p.code}</span>· {p.category} · {n(p.chunks)} chunks</div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Chunks per policy" icon={<Cpu className="h-4 w-4 text-info" />}>
            <div style={{ height: Math.max(180, chart.length * 24) }}>
              <ResponsiveContainer>
                <BarChart data={chart} layout="vertical" margin={{ left: 10, right: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
                  <XAxis type="number" allowDecimals={false} {...axisStyle} />
                  <YAxis type="category" dataKey="name" width={110} {...axisStyle} fontSize={10} />
                  <Tooltip {...tip} />
                  <Bar dataKey="chunks" name="Chunks" radius={[0, 6, 6, 0]} onClick={(d: any) => setSel((list.data ?? []).find((p) => p.code === d?.name)?.id ?? sel)} cursor="pointer">
                    {chart.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </div>
        <div className="xl:col-span-2">{sel != null ? <Viewer id={sel} onEdit={setEditing} onChanged={list.reload} /> : <Card><Empty title="Select a policy" /></Card>}</div>
      </div>
      <Editor initial={editing} onClose={() => setEditing(null)} onSaved={(id) => { setEditing(null); list.reload(); setSel(id) }} />
    </div>
  )
}

function Viewer({ id, onEdit, onChanged }: { id: number; onEdit: (p: any) => void; onChanged: () => void }) {
  const p = useApi<any>(`/api/v1/admin/policies/${id}`)
  const [pane, setPane] = useState<Pane>('content')
  const [question, setQuestion] = useState('')
  const copilot = useCopilot()
  const reembed = useAction(async () => {
    const r = await api(`/api/v1/admin/policies/${id}/reembed`, { method: 'POST' })
    toast(`${r.chunks} chunks embedded with ${r.embedding_model}`)
    p.reload()
    onChanged()
  })
  const d = p.data
  if (p.loading && (!d || d.id !== id)) return <Skeleton className="h-[32rem]" />
  if (!d) return <ErrorNote error={p.error} />
  const ask = (text: string) => copilot.ask(text)
  return (
    <Card
      title={<span>{d.title} <span className="font-mono text-xs text-muted-foreground">{d.code}</span></span>}
      icon={<BookText className="h-4 w-4 text-primary" />}
      action={
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={reembed.busy} onClick={() => reembed.run()}>Re-embed</Button>
          <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => onEdit(d)}>Edit</Button>
        </div>
      }
    >
      <ErrorNote error={p.error || reembed.error} />
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge tone="primary">v{d.version}</Badge><Badge tone="neutral">{d.category}</Badge>
        <span>Effective {fmtDate(d.effective_from)} · updated {fmtDateTime(d.updated_at)}</span>
        {d.chunks?.[0] && <Badge tone="info"><Cpu className="h-3 w-3" />{d.chunks[0].embedding_model}</Badge>}
      </div>
      <div className="panel-inset mb-4 p-3">
        <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); if (question.trim()) ask(`${question.trim()} (answer from the ${d.title} policy)`) }}>
          <input className="field flex-1" aria-label="Ask Copilot about this policy" placeholder={`Ask Copilot about ${d.title}…`} value={question} onChange={(e) => setQuestion(e.target.value)} />
          <Button type="submit" disabled={!question.trim()} icon={<MessageCircleQuestion className="h-4 w-4" />}>Ask Copilot</Button>
        </form>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" onClick={() => ask(`Summarise the key rules of the ${d.title} policy in 5 bullets with section references.`)} className="surface-sm flex items-center gap-1 px-3 py-1 text-xs text-muted-foreground hover:text-foreground"><Sparkles className="h-3 w-3 text-info" />Summarise</button>
          <button type="button" onClick={() => ask(`What are common employee questions about the ${d.title} policy, and their answers?`)} className="surface-sm px-3 py-1 text-xs text-muted-foreground hover:text-foreground">Likely FAQs</button>
          <button type="button" onClick={() => ask(`Draft an all-hands announcement for version ${d.version} of the ${d.title} policy.`)} className="surface-sm px-3 py-1 text-xs text-muted-foreground hover:text-foreground">Draft announcement</button>
        </div>
      </div>
      <Tabs<Pane> tabs={[{ id: 'content', label: 'Policy text' }, { id: 'chunks', label: `Retrieval chunks (${(d.chunks ?? []).length})` }]} value={pane} onChange={setPane} />
      <div className="mt-3 max-h-[36rem] overflow-y-auto pr-1 scrollbar-thin">
        {pane === 'content' ? <Markdown text={d.content} /> : (d.chunks ?? []).length === 0 ? <Empty title="Not embedded" hint="Click Re-embed to chunk and index this policy." /> : (
          <ol className="space-y-2">
            {d.chunks.map((c: any) => (
              <li key={c.chunk_index} className="panel-inset p-3">
                <div className="mb-1 flex items-center justify-between text-xs"><span className="font-semibold">#{c.chunk_index} · {c.section}</span><span className="text-muted-foreground">{c.content.length} chars</span></div>
                <p className="whitespace-pre-wrap text-xs text-muted-foreground">{c.content}</p>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Card>
  )
}

function Editor({ initial, onClose, onSaved }: { initial: any; onClose: () => void; onSaved: (id: number) => void }) {
  const isEdit = !!initial?.code
  const [f, setF] = useState({ code: '', title: '', category: '', version: '1.0', content: '' })
  const [preview, setPreview] = useState(false)
  useEffect(() => {
    if (initial) {
      const bump = initial.version ? String(initial.version).replace(/(\d+)$/, (m: string) => String(Number(m) + 1)) : '1.0'
      setF({ code: initial.code ?? '', title: initial.title ?? '', category: initial.category ?? '', version: isEdit ? bump : '1.0', content: initial.content ?? '' })
      setPreview(false)
    }
  }, [initial, isEdit])
  const save = useAction(async () => {
    const r = await api('/api/v1/admin/policies', { body: { ...f, code: f.code.toUpperCase() } })
    toast(`${f.title} v${f.version} live · ${r.chunks} chunks embedded (${r.embedding_model})`)
    onSaved(r.policy_id)
  })
  return (
    <Modal open={!!initial} onClose={onClose} title={isEdit ? `Edit ${initial.code}` : 'New HR policy'} wide>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.run() }}>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Code" hint="A–Z and _ only"><input className="field font-mono uppercase" required pattern="^[A-Za-z_]{3,20}$" disabled={isEdit} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="WFH_POLICY" /></Field>
          <Field label="Title"><input className="field" required minLength={3} maxLength={120} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
          <Field label="Category"><input className="field" required maxLength={40} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} placeholder="Attendance" /></Field>
          <Field label="Version"><input className="field" required maxLength={20} value={f.version} onChange={(e) => setF({ ...f, version: e.target.value })} /></Field>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Content (markdown · “## Section” headings become retrieval sections)</span>
          <Button type="button" size="sm" variant="subtle" onClick={() => setPreview((x) => !x)}>{preview ? 'Edit' : 'Preview'}</Button>
        </div>
        {preview ? <div className="panel-inset max-h-[26rem] min-h-[18rem] overflow-y-auto p-4 scrollbar-thin"><Markdown text={f.content} /></div> : (
          <textarea className="field min-h-[18rem] font-mono text-xs" aria-label="Policy content" required minLength={50} maxLength={200000} value={f.content} onChange={(e) => setF({ ...f, content: e.target.value })} />
        )}
        <p className="text-xs text-muted-foreground">{f.content.length.toLocaleString('en-IN')} characters · publishing notifies all employees that the policy changed.</p>
        <ErrorNote error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" loading={save.busy} disabled={f.content.length < 50}>{isEdit ? 'Publish new version' : 'Publish policy'}</Button></div>
      </form>
    </Modal>
  )
}
