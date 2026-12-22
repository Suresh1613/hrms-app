import {
  ArrowUp, Building2, CalendarDays, ChevronDown, ChevronRight, ChevronsUp, Crosshair, Info, Laptop, Layers, LayoutGrid, List, Loader2,
  Mail, MapPin, Network, Phone, RotateCcw, Search, Users,
} from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Avatar, Badge, Button, Card, cx, Empty, ErrorNote, Field, IconButton, Kpi, Modal, PageHeader, Pager, Skeleton, StatusBadge, Table, Tabs } from '../components/ui'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { fmtDate, title } from '../lib/format'
import { useApi } from '../lib/hooks'
import { useDataChanged } from '../lib/useDataChanged'

const SIZE = 24
/** Same list GET /directory/filters returns (fixed server-side); used until the filters load. */
const MODES_FALLBACK = ['HYBRID', 'WFH', 'OFFICE']
const MODE_LABEL: Record<string, string> = { HYBRID: 'Hybrid', WFH: 'WFH', OFFICE: 'Office' }
const modeLabel = (m: string) => MODE_LABEL[m] ?? title(m)

type Filters = { department_id: string; location: string; role: string; work_mode: string }
const NO_FILTERS: Filters = { department_id: '', location: '', role: '', work_mode: '' }

export default function Directory() {
  const { user } = useAuth()
  const [params, setParams] = useSearchParams()
  const view = params.get('view') === 'org' ? 'org' : 'people'
  const root = params.get('root')
  const [person, setPerson] = useState<number | null>(null)

  const go = (v: 'people' | 'org', rootId?: number | null) => {
    const p = new URLSearchParams()
    if (v === 'org') {
      p.set('view', 'org')
      if (rootId) p.set('root', String(rootId))
    }
    setParams(p)
  }

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Company"
        title="Directory & org chart"
        description="Find colleagues by name, CGS code, designation or skill, and explore who reports to whom."
        actions={user && (
          <Button variant="ghost" icon={<Crosshair />} onClick={() => go('org', user.employee_id)}>My place in the org</Button>
        )}
      />
      <Tabs
        value={view}
        onChange={(v) => go(v, v === 'org' ? Number(root) || null : null)}
        tabs={[
          { id: 'people', label: <><Users aria-hidden className="size-3.5" />People</> },
          { id: 'org', label: <><Network aria-hidden className="size-3.5" />Org chart</> },
        ]}
      />
      {view === 'people' ? (
        <People onOpen={setPerson} />
      ) : (
        <OrgChart root={root} me={user?.employee_id} onRoot={(id) => go('org', id)} onTop={() => go('org', null)} onOpen={setPerson} />
      )}
      <PersonModal id={person} onClose={() => setPerson(null)} onOpen={setPerson} onOrg={(id) => { setPerson(null); go('org', id) }} />
    </div>
  )
}

/* ---------------- people ---------------- */

/** Head-count per work mode for the current search/filters (work-mode filter excluded), via size=1 directory queries. */
function useModeCounts(modes: string[], base: string) {
  const key = modes.join(',')
  const [counts, setCounts] = useState<Record<string, number> | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    Promise.all(key.split(',').map((m) => api<any>(`/api/v1/directory?${base}&work_mode=${encodeURIComponent(m)}`).then((r) => [m, Number(r.total)] as const)))
      .then((pairs) => live && setCounts(Object.fromEntries(pairs)))
      .catch(() => live && setCounts(null))
    return () => {
      live = false
    }
  }, [key, base, tick])
  return { counts, reload: () => setTick((t) => t + 1) }
}

function People({ onOpen }: { onOpen: (id: number) => void }) {
  const filters = useApi<any>('/api/v1/directory/filters')
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const [f, setF] = useState<Filters>(NO_FILTERS)
  const [page, setPage] = useState(1)
  const [layout, setLayout] = useState<'table' | 'cards'>('table')
  useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 300)
    return () => clearTimeout(t)
  }, [q])
  useEffect(() => setPage(1), [dq, f])

  const qs = new URLSearchParams({ q: dq, page: String(page), size: String(SIZE) })
  Object.entries(f).forEach(([k, v]) => v && qs.set(k, v))
  const dir = useApi<any>(`/api/v1/directory?${qs}`)
  const fd = filters.data

  const modes: string[] = fd?.work_modes ?? MODES_FALLBACK
  const base = new URLSearchParams({ q: dq, page: '1', size: '1' })
  ;(['department_id', 'location', 'role'] as const).forEach((k) => f[k] && base.set(k, f[k]))
  const mix = useModeCounts(modes, base.toString())
  useDataChanged(() => {
    dir.reload()
    mix.reload()
  })

  const counts = mix.counts
  const total = Number(dir.data?.total ?? 0)
  const items: any[] = dir.data?.items ?? []
  const hasFilters = !!(q.trim() || Object.values(f).some(Boolean))
  const mixTotal = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : 0
  const hybridPct = counts && mixTotal ? (100 * (counts.HYBRID ?? 0)) / mixTotal : 0
  const locs: string[] = fd?.locations ?? []
  const reset = () => {
    setQ('')
    setDq('')
    setF(NO_FILTERS)
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label={hasFilters ? 'Matching colleagues' : 'Colleagues'} value={total} icon={<Users />} tone="primary" sub={hasFilters ? 'For your search and filters' : 'Excludes exited employees'} />
        <Kpi label="Departments" value={fd?.departments?.length ?? 0} icon={<Building2 />} tone="info" sub="Filter by any of them below" />
        <Kpi
          label="Locations"
          value={locs.length}
          icon={<MapPin />}
          tone="success"
          sub={locs.length ? `${locs.slice(0, 2).join(', ')}${locs.length > 2 ? ` +${locs.length - 2}` : ''}` : undefined}
        />
        <Kpi
          label="Hybrid share"
          value={hybridPct}
          format={(n) => `${Math.round(n)}%`}
          icon={<Laptop />}
          tone="violet"
          sub={counts ? <><span className="num">{counts.WFH ?? 0}</span> WFH · <span className="num">{counts.OFFICE ?? 0}</span> office</> : 'Counting work modes…'}
        />
      </div>

      <Card>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))]">
          <Field label="Search">
            <span className="relative block">
              <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-soft" />
              <input type="search" className="field !pl-9" placeholder="Name, CGS code, designation or skill…" value={q} onChange={(e) => setQ(e.target.value)} />
            </span>
          </Field>
          <Field label="Department">
            <select className="field" value={f.department_id} onChange={(e) => setF({ ...f, department_id: e.target.value })}>
              <option value="">All departments</option>
              {(fd?.departments ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </Field>
          <Field label="Location">
            <select className="field" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })}>
              <option value="">All locations</option>
              {locs.map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
          </Field>
          <Field label="Role">
            <select className="field" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
              <option value="">All roles</option>
              {(fd?.roles ?? []).map((r: string) => <option key={r} value={r}>{title(r)}</option>)}
            </select>
          </Field>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="eyebrow">Work mode</span>
            <Tabs
              value={f.work_mode || 'ALL'}
              onChange={(v) => setF({ ...f, work_mode: v === 'ALL' ? '' : v })}
              tabs={[
                { id: 'ALL', label: 'All' },
                ...modes.map((m) => ({
                  id: m,
                  label: <>{modeLabel(m)}{counts && <span className="num text-[11px] text-soft">{(counts[m] ?? 0).toLocaleString('en-IN')}</span>}</>,
                })),
              ]}
            />
          </div>
          {hasFilters && <Button size="sm" variant="subtle" icon={<RotateCcw />} onClick={reset}>Reset filters</Button>}
        </div>
      </Card>

      <ErrorNote error={dir.error || filters.error} />

      <Card
        title="People"
        icon={<Users />}
        description={dir.data ? `${total.toLocaleString('en-IN')} ${total === 1 ? 'colleague' : 'colleagues'} · sorted by CGS code · select anyone for their profile` : 'Loading the directory…'}
        action={
          <Tabs
            value={layout}
            onChange={setLayout}
            tabs={[
              { id: 'table', label: <><List aria-hidden className="size-3.5" />Table</> },
              { id: 'cards', label: <><LayoutGrid aria-hidden className="size-3.5" />Cards</> },
            ]}
          />
        }
      >
        {!dir.data ? (
          dir.error ? null : <div className="space-y-1.5">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-11" />)}</div>
        ) : items.length === 0 ? (
          <Empty icon={<Users />} title="No one matches" hint="Try a different name, CGS code or skill, or reset the filters." />
        ) : (
          <div aria-busy={dir.loading} className={cx('transition-opacity', dir.loading && 'opacity-60')}>
            {layout === 'table' ? (
              <Table
                rows={items}
                onRowClick={(r) => onOpen(r.id)}
                columns={[
                  {
                    key: 'full_name',
                    label: 'Name',
                    render: (p) => (
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Avatar name={p.full_name} size={28} />
                        <div className="min-w-0">
                          <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(p.id) }} className="block max-w-[240px] truncate rounded-[4px] text-left font-medium text-foreground hover:underline">
                            {p.full_name}
                          </button>
                          <div className="max-w-[240px] truncate text-xs text-muted-foreground">{p.designation}</div>
                        </div>
                      </div>
                    ),
                  },
                  { key: 'emp_code', label: 'CGS code', render: (p) => <span className="num whitespace-nowrap text-xs text-muted-foreground">{p.emp_code}</span> },
                  { key: 'department', label: 'Department', className: 'hidden md:table-cell', render: (p) => <span className="whitespace-nowrap">{p.department}</span> },
                  {
                    key: 'location',
                    label: 'Location',
                    className: 'hidden lg:table-cell',
                    render: (p) => <span className="inline-flex items-center gap-1 whitespace-nowrap text-muted-foreground"><MapPin aria-hidden className="size-3.5 text-soft" />{p.location}</span>,
                  },
                  {
                    key: 'work_mode',
                    label: 'Work mode',
                    render: (p) => (
                      <span className="flex flex-wrap gap-1">
                        <StatusBadge s={p.work_mode} />
                        {p.status !== 'ACTIVE' && <StatusBadge s={p.status} />}
                      </span>
                    ),
                  },
                  { key: 'skills', label: 'Skills', className: 'hidden xl:table-cell', render: (p) => <Skills list={p.skills} max={2} /> },
                ]}
              />
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {items.map((p) => (
                  <li key={p.id} className="relative flex flex-col rounded-[12px] border border-border bg-card p-3.5 shadow-[var(--shadow-soft)] transition-colors hover:border-border-strong hover:bg-hover">
                    <div className="flex items-center gap-3">
                      <Avatar name={p.full_name} size={40} />
                      <div className="min-w-0">
                        <button type="button" onClick={() => onOpen(p.id)} className="block max-w-full truncate rounded-[4px] text-left font-medium text-foreground after:absolute after:inset-0 after:rounded-[12px]">
                          {p.full_name}
                        </button>
                        <div className="truncate text-xs text-muted-foreground">{p.designation}</div>
                      </div>
                    </div>
                    <div className="mt-3 space-y-1 text-xs text-muted-foreground">
                      <div className="truncate">{p.department} · <span className="num">{p.emp_code}</span></div>
                      <div className="flex items-center gap-1"><MapPin aria-hidden className="size-3 text-soft" />{p.location}</div>
                    </div>
                    <div className="mt-2.5 flex flex-wrap gap-1">
                      <StatusBadge s={p.work_mode} />
                      {p.status !== 'ACTIVE' && <StatusBadge s={p.status} />}
                      <Skills list={p.skills} max={2} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <Pager page={page} size={SIZE} total={total} onPage={setPage} />
          </div>
        )}
      </Card>
    </div>
  )
}

function Skills({ list, max }: { list?: string[] | null; max: number }) {
  const s = list ?? []
  if (s.length === 0) return <span className="text-xs text-soft">—</span>
  return (
    <span className="flex flex-wrap gap-1">
      {s.slice(0, max).map((x) => <Badge key={x} tone="neutral">{x}</Badge>)}
      {s.length > max && <span className="num self-center text-[11px] text-soft" title={s.slice(max).join(', ')}>+{s.length - max}</span>}
    </span>
  )
}

/* ---------------- org chart ---------------- */
function OrgChart({ root, me, onRoot, onTop, onOpen }: {
  root: string | null; me?: number; onRoot: (id: number) => void; onTop: () => void; onOpen: (id: number) => void
}) {
  const org = useApi<any>(`/api/v1/directory/org-chart?depth=2${root ? `&root=${root}` : ''}`)
  const [open, setOpen] = useState<Set<number>>(new Set())
  const [lazy, setLazy] = useState<Record<number, any[]>>({})
  const [loadingId, setLoadingId] = useState<number | null>(null)
  const [err, setErr] = useState<unknown>(null)

  useEffect(() => {
    const r = org.data?.root
    if (r) setOpen(new Set([r.id, ...r.children.map((c: any) => c.id)]))
    setLazy({})
  }, [org.data])

  const toggle = async (n: any) => {
    const isOpen = open.has(n.id)
    if (!isOpen && n.children.length === 0 && Number(n.reports) > 0 && !lazy[n.id]) {
      setLoadingId(n.id)
      setErr(null)
      try {
        const res = await api(`/api/v1/directory/org-chart?root=${n.id}&depth=1`)
        setLazy((l) => ({ ...l, [n.id]: res.root.children }))
      } catch (e) {
        setErr(e)
        setLoadingId(null)
        return
      }
      setLoadingId(null)
    }
    setOpen((s) => {
      const x = new Set(s)
      if (isOpen) x.delete(n.id)
      else x.add(n.id)
      return x
    })
  }

  const r = org.data?.root
  const crumbs: { id: number; full_name: string }[] = org.data?.breadcrumb ?? []
  const level = Math.max(0, crumbs.length - 1)
  // Facts about the loaded subtree (root + two levels), straight from the org-chart response.
  const stats = useMemo(() => {
    if (!r) return null
    const depts = new Set<string>()
    let people = 0
    let managers = 0
    const walk = (n: any, d: number) => {
      people += 1
      depts.add(n.department)
      if (d > 0 && Number(n.reports) > 0) managers += 1
      n.children.forEach((c: any) => walk(c, d + 1))
    }
    walk(r, 0)
    return { people, managers, depts: depts.size }
  }, [r])

  const renderNode = (n: any, depth: number): ReactNode => {
    const kids: any[] = n.children.length ? n.children : lazy[n.id] ?? []
    const has = Number(n.reports) > 0
    const isOpen = open.has(n.id)
    const isRoot = depth === 0
    return (
      <li key={n.id} className="relative">
        {!isRoot && <span aria-hidden className="absolute -left-4 top-6 h-px w-3 bg-border-strong" />}
        <div className={cx('flex items-center gap-2.5 rounded-[11px] border px-2 py-2 transition-colors', isRoot ? 'border-border-strong bg-panel' : 'border-border bg-card hover:bg-hover')}>
          {has ? (
            <button
              type="button"
              aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${n.full_name}'s team`}
              aria-expanded={isOpen}
              onClick={() => toggle(n)}
              className="grid size-7 shrink-0 place-items-center rounded-[8px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {loadingId === n.id ? <Loader2 className="size-4 animate-spin" /> : isOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
            </button>
          ) : (
            <span aria-hidden className="grid size-7 shrink-0 place-items-center"><span className="size-1.5 rounded-full bg-border-strong" /></span>
          )}
          <Avatar name={n.full_name} size={isRoot ? 36 : 30} />
          <button type="button" onClick={() => onRoot(n.id)} title={`Re-root the chart at ${n.full_name}`} className="min-w-0 flex-1 rounded-[6px] text-left">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={cx('truncate font-medium text-foreground hover:underline', isRoot ? 'text-sm' : 'text-[13px]')}>{n.full_name}</span>
              {n.id === me && <Badge tone="info">You</Badge>}
            </span>
            <span className="block truncate text-xs text-muted-foreground">{n.designation} · {n.department}</span>
            <span className="sr-only">. Show this person's team as the chart root.</span>
          </button>
          <div className="hidden shrink-0 items-center gap-1.5 sm:flex">
            <StatusBadge s={n.work_mode} />
            {has && (
              <Badge tone="neutral">
                <Users aria-hidden />
                <span className="num">{n.reports}</span> {Number(n.reports) === 1 ? 'report' : 'reports'}
              </Badge>
            )}
          </div>
          <IconButton label={`View ${n.full_name}'s profile`} onClick={() => onOpen(n.id)}><Info /></IconButton>
        </div>
        {isOpen && kids.length > 0 && (
          <ul className="ml-[22px] mt-1.5 space-y-1.5 border-l border-border-strong pl-4">
            {kids.map((k) => renderNode(k, depth + 1))}
          </ul>
        )}
      </li>
    )
  }

  const firstName = r?.full_name?.split(' ')[0] ?? ''
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Direct reports" value={Number(r?.reports ?? 0)} icon={<Users />} tone="primary" sub={r ? `Report to ${firstName}` : undefined} />
        <Kpi label="People in view" value={stats?.people ?? 0} icon={<Network />} tone="info" sub="Root plus two levels below" />
        <Kpi label="Departments in view" value={stats?.depts ?? 0} icon={<Building2 />} tone="success" sub={stats ? `${stats.managers} people ${stats.managers === 1 ? 'manager' : 'managers'} below the root` : undefined} />
        <Kpi label="Reporting depth" value={level} icon={<Layers />} tone="neutral" sub={!r ? undefined : level === 0 ? 'Top of the organisation' : `Levels below ${crumbs[0]?.full_name ?? 'the top'}`} />
      </div>

      <ErrorNote error={org.error || err} />

      <Card
        title="Organisation chart"
        icon={<Network />}
        description="Select a name to re-root the chart, the chevron to expand a team, or the info button for a profile."
        action={
          <div className="flex items-center gap-1.5">
            {(crumbs.length > 1 || (root && !!org.error)) && <Button size="sm" variant="subtle" icon={<ChevronsUp />} onClick={onTop}>Top</Button>}
            {r?.manager_id && <Button size="sm" variant="ghost" icon={<ArrowUp />} onClick={() => onRoot(r.manager_id)}>Up one level</Button>}
          </div>
        }
      >
        {crumbs.length > 0 && (
          <nav aria-label="Reporting line" className="mb-3 border-b border-border pb-3">
            <ol className="flex flex-wrap items-center gap-0.5 text-[12.5px]">
              {crumbs.map((b, i) => {
                const last = i === crumbs.length - 1
                return (
                  <li key={b.id} className="flex items-center gap-0.5">
                    {i > 0 && <ChevronRight aria-hidden className="size-3.5 text-soft" />}
                    <button
                      type="button"
                      onClick={() => onRoot(b.id)}
                      aria-current={last ? 'page' : undefined}
                      className={cx('rounded-[6px] px-1.5 py-0.5 transition-colors', last ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:bg-hover hover:text-foreground')}
                    >
                      {b.full_name}
                    </button>
                  </li>
                )
              })}
            </ol>
          </nav>
        )}
        {!r ? (
          org.error ? (
            <Empty icon={<Network />} title="Couldn't load this part of the chart" hint="Go back to the top of the organisation and try again." />
          ) : (
            <Skeleton className="h-72" />
          )
        ) : (
          <ul aria-busy={org.loading} aria-label={`${r.full_name}'s organisation`} className={cx('transition-opacity', org.loading && 'opacity-60')}>
            {renderNode(r, 0)}
          </ul>
        )}
      </Card>
    </div>
  )
}

/* ---------------- person ---------------- */
function Detail({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="panel-inset min-w-0 px-3 py-2">
      <dt className="flex items-center gap-1.5 text-[11px] font-medium text-soft [&>svg]:size-3.5">{icon}{label}</dt>
      <dd className="mt-0.5 truncate text-foreground">{children}</dd>
    </div>
  )
}

function PersonModal({ id, onClose, onOpen, onOrg }: { id: number | null; onClose: () => void; onOpen: (id: number) => void; onOrg: (id: number) => void }) {
  const p = useApi<any>(id ? `/api/v1/directory/${id}` : null)
  const d = id && p.data?.id === id ? p.data : null
  return (
    <Modal open={id !== null} onClose={onClose} title={d?.full_name ?? 'Profile'}>
      <ErrorNote error={p.error} />
      {!d ? (
        p.error && !p.loading ? null : <Skeleton className="h-64" />
      ) : (
        <div className="space-y-4 text-[13px]">
          <div className="flex items-center gap-3.5">
            <Avatar name={d.full_name} size={56} />
            <div className="min-w-0">
              <div className="truncate text-[15px] font-semibold text-foreground">{d.designation}</div>
              <div className="text-muted-foreground">{d.department}{d.grade && <> · Grade <span className="num">{d.grade}</span></>}</div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <StatusBadge s={d.work_mode} />
                {d.status && d.status !== 'ACTIVE' && <StatusBadge s={d.status} />}
                {d.role && <Badge tone="neutral">{title(d.role)}</Badge>}
                <span className="num text-xs text-muted-foreground">{d.emp_code}</span>
              </div>
            </div>
          </div>

          <dl className="grid gap-2 sm:grid-cols-2">
            <Detail icon={<Mail aria-hidden />} label="Email">
              <a href={`mailto:${d.email}`} className="text-info hover:underline">{d.email}</a>
            </Detail>
            <Detail icon={<Phone aria-hidden />} label="Phone">
              {d.phone ? <a href={`tel:${d.phone.replace(/\s/g, '')}`} className="num text-info hover:underline">{d.phone}</a> : <span className="text-soft">Not shared</span>}
            </Detail>
            <Detail icon={<MapPin aria-hidden />} label="Location">{d.location}</Detail>
            <Detail icon={<CalendarDays aria-hidden />} label="Joined"><span className="num">{fmtDate(d.date_of_joining)}</span></Detail>
          </dl>

          {d.manager_id && (
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground">Reports to</span>
              <Avatar name={d.manager_name} size={22} />
              <button type="button" className="rounded-[4px] font-medium text-info hover:underline" onClick={() => onOpen(d.manager_id)}>{d.manager_name}</button>
            </div>
          )}

          {(d.skills ?? []).length > 0 && (
            <section>
              <h4 className="eyebrow mb-1.5">Skills</h4>
              <div className="flex flex-wrap gap-1.5">{d.skills.map((s: string, i: number) => <Badge key={`${s}-${i}`} tone="neutral">{s}</Badge>)}</div>
            </section>
          )}

          {d.reports.length > 0 && (
            <section>
              <h4 className="eyebrow mb-1.5">Direct reports · <span className="num">{d.reports.length}</span></h4>
              <ul className="grid max-h-48 gap-0.5 overflow-y-auto pr-1 scrollbar-thin sm:grid-cols-2">
                {d.reports.map((r: any) => (
                  <li key={r.id} className="relative flex items-center gap-2 rounded-[9px] px-2 py-1.5 transition-colors hover:bg-hover">
                    <Avatar name={r.full_name} size={26} />
                    <button type="button" onClick={() => onOpen(r.id)} className="min-w-0 text-left after:absolute after:inset-0 after:rounded-[9px]">
                      <span className="block truncate text-foreground">{r.full_name}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">{r.designation}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="flex justify-end border-t border-border pt-4">
            <Button variant="ghost" onClick={() => onOrg(d.id)} icon={<Network />}>View in org chart</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
