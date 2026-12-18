import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type { ArtifactDetail, ArtifactKind, ProjectTree } from '../../shared/types'
import { MarkdownLite } from './MarkdownLite'
import { highlightToHtml } from './highlight'
import { cleanError } from './errors'

interface ArtifactsDialogProps {
  projects: ProjectTree[]
  onClose: () => void
  onOpenFile: (path: string) => void
}

type KindFilter = 'all' | ArtifactKind

const KIND_LABEL: Record<ArtifactKind, string> = {
  design: 'Design',
  plan: 'Plan',
  walkthrough: 'Walkthrough',
  markdown: 'Markdown',
  html: 'HTML',
  image: 'Screenshot'
}

const KIND_FILTERS: Array<{ id: KindFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'design', label: 'Design' },
  { id: 'plan', label: 'Plans' },
  { id: 'walkthrough', label: 'Walkthroughs' },
  { id: 'markdown', label: 'Markdown' },
  { id: 'html', label: 'HTML' },
  { id: 'image', label: 'Screenshots' }
]

function formatWhen(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  const diff = Date.now() - at
  if (diff < 60_000) return 'just now'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

function projectName(projects: ProjectTree[], root: string): string {
  if (!root) return 'Workspace'
  const match = projects.find((tree) => tree.root === root)
  return match ? match.name : root
}

function shortSource(artifact: ArtifactDetail): string {
  if (artifact.kind === 'plan') return `Plan ${artifact.source}`
  if (artifact.kind === 'image') return `Screenshot ${artifact.title}`
  if (artifact.kind === 'design') return artifact.source
  return artifact.source
}

function excerptAround(text: string, query: string): string {
  const lower = text.toLowerCase()
  const index = lower.indexOf(query)
  if (index < 0) return ''
  const start = Math.max(0, index - 40)
  const end = Math.min(text.length, index + query.length + 80)
  const slice = text.slice(start, end).replace(/\s+/g, ' ').trim()
  return `${start > 0 ? '…' : ''}${slice}${end < text.length ? '…' : ''}`
}

function countMatches(text: string, query: string): number {
  if (!query) return 0
  let count = 0
  let from = 0
  const lower = text.toLowerCase()
  while (count < 999) {
    const index = lower.indexOf(query, from)
    if (index < 0) break
    count += 1
    from = index + query.length
  }
  return count
}

export function ArtifactsDialog({
  projects,
  onClose,
  onOpenFile
}: ArtifactsDialogProps): ReactElement {
  const [artifacts, setArtifacts] = useState<ArtifactDetail[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [kindFilter, setKindFilter] = useState<KindFilter>('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [htmlSource, setHtmlSource] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    window.smartide
      .artifacts.list(projects.map((tree) => tree.root))
      .then((list) => {
        if (cancelled) return
        setArtifacts(list)
        setSelectedId((current) =>
          current && list.some((item) => item.id === current) ? current : (list[0]?.id ?? null)
        )
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(cleanError(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [projects])

  useEffect(() => {
    setHtmlSource(false)
  }, [selectedId])

  const normalizedQuery = query.trim().toLowerCase()

  const filtered = useMemo(() => {
    return artifacts.filter((artifact) => {
      if (kindFilter !== 'all' && artifact.kind !== kindFilter) return false
      if (!normalizedQuery) return true
      return (
        artifact.title.toLowerCase().includes(normalizedQuery) ||
        artifact.source.toLowerCase().includes(normalizedQuery) ||
        artifact.text.toLowerCase().includes(normalizedQuery)
      )
    })
  }, [artifacts, kindFilter, normalizedQuery])

  const selected =
    filtered.find((artifact) => artifact.id === selectedId) ??
    filtered[0] ??
    null

  const htmlHighlight = useMemo(
    () => (selected?.kind === 'html' ? highlightToHtml(selected.text, 'html') : ''),
    [selected]
  )

  const counts = useMemo(() => {
    const map = new Map<KindFilter, number>()
    map.set('all', artifacts.length)
    for (const artifact of artifacts) {
      map.set(artifact.kind, (map.get(artifact.kind) ?? 0) + 1)
    }
    return map
  }, [artifacts])

  const totalMatches = useMemo(() => {
    if (!normalizedQuery) return 0
    return filtered.reduce((sum, artifact) => sum + countMatches(artifact.text, normalizedQuery), 0)
  }, [filtered, normalizedQuery])

  return (
    <div className="scrim" onMouseDown={onClose}>
      <div
        className="sheet ide-sheet artifacts-sheet"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="sheet-head">
          <div className="artifacts-title">
            <h2>Artifacts</h2>
            <span className="hint">
              Design doc, implementation plans, walkthroughs, browser screenshots and
              HTML/markdown artifacts from <code>.smartide/artifacts</code>
            </span>
          </div>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="artifacts-body">
          <div className="artifacts-side">
            <div className="artifacts-search">
              <input
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search artifacts and their contents"
                spellCheck={false}
                aria-label="Search artifacts"
              />
              {normalizedQuery && (
                <span className="artifacts-search-count">
                  {filtered.length} file{filtered.length === 1 ? '' : 's'} · {totalMatches} match
                  {totalMatches === 1 ? '' : 'es'}
                </span>
              )}
            </div>
            <div className="artifacts-filters">
              {KIND_FILTERS.map((filter) => (
                <button
                  key={filter.id}
                  type="button"
                  className={`artifacts-filter ${kindFilter === filter.id ? 'on' : ''}`}
                  onClick={() => setKindFilter(filter.id)}
                >
                  {filter.label}
                  <span className="artifacts-filter-count">{counts.get(filter.id) ?? 0}</span>
                </button>
              ))}
            </div>
            <div className="artifacts-list">
              {loading && <div className="artifacts-empty">Loading artifacts…</div>}
              {!loading && error && <div className="artifacts-empty error">{error}</div>}
              {!loading && !error && filtered.length === 0 && (
                <div className="artifacts-empty">
                  {artifacts.length === 0
                    ? 'No artifacts yet. Generate a design doc or plan, capture a browser screenshot, or drop markdown/HTML files in .smartide/artifacts.'
                    : 'No artifacts match your search.'}
                </div>
              )}
              {filtered.map((artifact) => {
                const excerpt = normalizedQuery ? excerptAround(artifact.text, normalizedQuery) : ''
                return (
                  <button
                    key={artifact.id}
                    type="button"
                    className={`artifacts-item ${selected?.id === artifact.id ? 'on' : ''}`}
                    onClick={() => setSelectedId(artifact.id)}
                  >
                    <span className="artifacts-item-top">
                      {artifact.kind === 'image' && artifact.image ? (
                        <img
                          className="artifacts-item-thumb"
                          src={artifact.image}
                          alt=""
                        />
                      ) : null}
                      <span className={`artifacts-badge ${artifact.kind}`}>
                        {KIND_LABEL[artifact.kind]}
                      </span>
                      <span className="artifacts-item-title">{artifact.title}</span>
                    </span>
                    {excerpt ? (
                      <span className="artifacts-item-excerpt">{excerpt}</span>
                    ) : (
                      <span className="artifacts-item-meta">
                        {artifact.kind === 'plan'
                          ? projectName(projects, artifact.project)
                          : shortSource(artifact)}
                        {artifact.updatedAt ? ` · ${formatWhen(artifact.updatedAt)}` : ''}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="artifacts-main">
            {selected ? (
              <>
                <div className="artifacts-viewer-head">
                  <div className="artifacts-viewer-title">
                    <strong>{selected.title}</strong>
                    <span className="artifacts-item-meta">
                      {selected.kind === 'plan'
                        ? `${projectName(projects, selected.project)} · ${selected.text.split('\n').length} lines`
                        : selected.source}
                    </span>
                  </div>
                  {selected.kind === 'html' && (
                    <button
                      type="button"
                      className={htmlSource ? 'on' : undefined}
                      onClick={() => setHtmlSource((value) => !value)}
                    >
                      {htmlSource ? 'Preview' : 'Source'}
                    </button>
                  )}
                  {selected.kind !== 'plan' && selected.kind !== 'image' && selected.source && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenFile(selected.source)
                        onClose()
                      }}
                    >
                      Open in editor
                    </button>
                  )}
                </div>
                <div className="artifacts-viewer">
                  {selected.kind === 'image' && selected.image ? (
                    <div className="artifacts-image-view">
                      <img
                        className="artifacts-image"
                        src={selected.image}
                        alt={selected.title}
                      />
                      {selected.text && (
                        <div className="artifacts-image-caption">
                          <MarkdownLite text={selected.text} />
                        </div>
                      )}
                    </div>
                  ) : selected.kind === 'html' && !htmlSource ? (
                    <iframe
                      className="artifacts-html"
                      title={selected.title}
                      sandbox="allow-scripts allow-forms"
                      srcDoc={selected.text}
                    />
                  ) : selected.kind === 'html' ? (
                    <pre className="artifacts-source">
                      <code dangerouslySetInnerHTML={{ __html: htmlHighlight }} />
                    </pre>
                  ) : (
                    <div className="artifacts-markdown">
                      <MarkdownLite text={selected.text} />
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="artifacts-empty">Select an artifact to view it.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
