import { Fragment, type ReactNode } from 'react'

/** Minimal, XSS-safe markdown (bold, italic, code, links, bullets, numbered lists, headings). No HTML injection. */
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\((https?:\/\/[^)\s]+)\))/g
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const t = m[0]
    const k = `${key}-${i++}`
    if (t.startsWith('**')) out.push(<strong key={k}>{t.slice(2, -2)}</strong>)
    else if (t.startsWith('`')) out.push(<code key={k}>{t.slice(1, -1)}</code>)
    else if (t.startsWith('[')) {
      const label = t.slice(1, t.indexOf(']'))
      out.push(<a key={k} href={m[2]} target="_blank" rel="noreferrer" className="text-cyan underline">{label}</a>)
    } else out.push(<em key={k}>{t.slice(1, -1)}</em>)
    last = m.index + t.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks: ReactNode[] = []
  let list: { ordered: boolean; items: string[] } | null = null
  const flush = () => {
    if (!list) return
    const Tag = list.ordered ? 'ol' : 'ul'
    blocks.push(<Tag key={`l${blocks.length}`}>{list.items.map((it, i) => <li key={i}>{inline(it, `li${blocks.length}-${i}`)}</li>)}</Tag>)
    list = null
  }
  text.split('\n').forEach((raw, idx) => {
    const line = raw.trimEnd()
    const bullet = line.match(/^\s*[-*•]\s+(.*)/)
    const num = line.match(/^\s*\d+[.)]\s+(.*)/)
    if (bullet || num) {
      const ordered = !!num
      if (!list || list.ordered !== ordered) {
        flush()
        list = { ordered, items: [] }
      }
      list.items.push((bullet ?? num)![1])
      return
    }
    flush()
    const h = line.match(/^(#{1,4})\s+(.*)/)
    if (h) blocks.push(<h4 key={idx}>{inline(h[2], `h${idx}`)}</h4>)
    else if (line.trim()) blocks.push(<p key={idx}>{inline(line, `p${idx}`)}</p>)
  })
  flush()
  return <div className={`md text-sm leading-relaxed ${className ?? ''}`}>{blocks.map((b, i) => <Fragment key={i}>{b}</Fragment>)}</div>
}
