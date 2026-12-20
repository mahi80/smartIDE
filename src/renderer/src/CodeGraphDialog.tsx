import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  AcceptanceStatus,
  CodeGraph,
  CodeGraphNode,
  RequirementKind
} from '../../shared/types'
import { blastRadius } from '../../shared/codeGraphCore'
import { cleanError } from './errors'

interface Props {
  projects: { root: string; name: string }[]
  initialRoot: string
  allowExport?: boolean
  onClose: () => void
}

type RequirementFilter = 'all' | 'functional' | 'non-functional' | 'pending'

const NODE_W = 178
const NODE_H = 38
const GAP_Y = 14
const COL_GAP = 88
const PAD = 22

interface NodePosition {
  x: number
  y: number
}

interface GraphLayout {
  positions: Map<string, NodePosition>
  width: number
  height: number
}

function statusLabel(status: AcceptanceStatus | 'none'): string {
  switch (status) {
    case 'verified':
      return 'verified'
    case 'tested':
      return 'tested'
    case 'walked':
      return 'walked'
    case 'implemented':
      return 'implemented'
    case 'in_progress':
      return 'in progress'
    case 'pending':
      return 'pending'
    case 'failed':
      return 'failed'
    case 'uncovered':
      return 'uncovered'
    default:
      return 'no requirement'
  }
}

function kindLabel(kind: RequirementKind): string {
  switch (kind) {
    case 'functional':
      return 'FR'
    case 'non-functional':
      return 'NFR'
    case 'security':
      return 'SEC'
    case 'evaluation':
      return 'EVAL'
    default:
      return 'REQ'
  }
}

function isPending(status: AcceptanceStatus): boolean {
  return (
    status !== 'verified' &&
    status !== 'tested' &&
    status !== 'walked' &&
    status !== 'implemented'
  )
}

function short(text: string, cap: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length <= cap ? clean : `${clean.slice(0, cap - 1)}…`
}

function layoutGraph(graph: CodeGraph): GraphLayout {
  const groups = new Map<string, CodeGraphNode[]>()
  for (const node of graph.nodes) {
    if (!groups.has(node.dir)) groups.set(node.dir, [])
    groups.get(node.dir)!.push(node)
  }
  const ordered = [...groups.entries()].sort((a, b) => {
    const delta = b[1].length - a[1].length
    return delta !== 0 ? delta : a[0].localeCompare(b[0])
  })
  const positions = new Map<string, NodePosition>()
  let maxRows = 0
  ordered.forEach(([, nodes], columnIndex) => {
    const sorted = [...nodes].sort((a, b) => {
      const delta = b.requirements.length - a.requirements.length
      return delta !== 0 ? delta : a.id.localeCompare(b.id)
    })
    maxRows = Math.max(maxRows, sorted.length)
    const x = PAD + columnIndex * (NODE_W + COL_GAP)
    sorted.forEach((node, rowIndex) => {
      positions.set(node.id, { x, y: PAD + rowIndex * (NODE_H + GAP_Y) })
    })
  })
  const columns = Math.max(1, ordered.length)
  return {
    positions,
    width: PAD * 2 + columns * NODE_W + (columns - 1) * COL_GAP,
    height: PAD * 2 + Math.max(1, maxRows) * NODE_H + Math.max(0, maxRows - 1) * GAP_Y
  }
}

function edgePath(from: NodePosition, to: NodePosition): string {
  const x1 = from.x + NODE_W
  const y1 = from.y + NODE_H / 2
  const x2 = to.x
  const y2 = to.y + NODE_H / 2
  const dx = Math.max(26, Math.abs(x2 - x1) * 0.45)
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
}

export function CodeGraphDialog({ projects, initialRoot, allowExport = true, onClose }: Props): ReactElement {
  const firstRoot = initialRoot || projects[0]?.root || ''
  const [root, setRoot] = useState(firstRoot)
  const [graph, setGraph] = useState<CodeGraph | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const [selectedNode, setSelectedNode] = useState<string | null>(null)
  const [selectedReq, setSelectedReq] = useState<string | null>(null)
  const [filter, setFilter] = useState<RequirementFilter>('all')
  const [exporting, setExporting] = useState(false)
  const [exportNotice, setExportNotice] = useState<string | null>(null)
  const [exportFailed, setExportFailed] = useState(false)

  useEffect(() => {
    if (!root) {
      setError('Open a project folder to build the code graph.')
      setLoading(false)
      return
    }
    let alive = true
    setLoading(true)
    setError(null)
    setSelectedNode(null)
    setSelectedReq(null)
    setExportNotice(null)
    setExportFailed(false)
    void window.smartide.codeGraph
      .build(root)
      .then((next) => {
        if (alive) setGraph(next)
      })
      .catch((loadError) => {
        if (alive) {
          setGraph(null)
          setError(cleanError(loadError))
        }
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [root, refreshNonce])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const layout = useMemo(() => (graph ? layoutGraph(graph) : null), [graph])
  const blast = useMemo(
    () => (graph && selectedNode ? blastRadius(graph, selectedNode) : null),
    [graph, selectedNode]
  )
  const focusNode = useMemo(
    () => (graph && selectedNode ? graph.nodes.find((node) => node.id === selectedNode) ?? null : null),
    [graph, selectedNode]
  )
  const focusReq = useMemo(
    () =>
      graph && selectedReq
        ? graph.requirements.find((req) => req.id === selectedReq) ?? null
        : null,
    [graph, selectedReq]
  )

  const directSet = useMemo(() => new Set(blast?.direct ?? []), [blast])
  const transitiveSet = useMemo(() => new Set(blast?.transitive ?? []), [blast])
  const reqFilesSet = useMemo(() => new Set(focusReq?.files ?? []), [focusReq])

  const requirements = useMemo(() => {
    if (!graph) return []
    return graph.requirements.filter((req) => {
      if (filter === 'functional') return req.kind === 'functional'
      if (filter === 'non-functional') return req.kind === 'non-functional'
      if (filter === 'pending') return isPending(req.status) || req.files.length === 0
      return true
    })
  }, [graph, filter])

  const pendingCount = useMemo(
    () =>
      graph
        ? graph.requirements.filter((req) => isPending(req.status) || req.files.length === 0)
            .length
        : 0,
    [graph]
  )

  const selectNode = (id: string): void => {
    setSelectedReq(null)
    setSelectedNode((current) => (current === id ? null : id))
  }

  const selectRequirement = (id: string): void => {
    setSelectedNode(null)
    setSelectedReq((current) => (current === id ? null : id))
  }

  const exportBundle = async (): Promise<void> => {
    if (!root || exporting) return
    setExporting(true)
    setExportNotice(null)
    setExportFailed(false)
    try {
      const saved = await window.smartide.knowledgeBundle.export(root)
      setExportFailed(false)
      setExportNotice(saved ? `Saved ${saved.name}` : 'Export canceled.')
    } catch (exportError) {
      setExportFailed(true)
      setExportNotice(cleanError(exportError))
    } finally {
      setExporting(false)
    }
  }

  const nodeIsDim = (node: CodeGraphNode): boolean => {
    if (selectedNode) {
      return (
        node.id !== selectedNode &&
        !directSet.has(node.id) &&
        !transitiveSet.has(node.id)
      )
    }
    if (focusReq) return focusReq.files.length > 0 && !reqFilesSet.has(node.id)
    return false
  }

  const edgeIsActive = (from: string, to: string): boolean => {
    if (selectedNode) {
      const fromIn =
        from === selectedNode || directSet.has(from) || transitiveSet.has(from)
      const toIn = to === selectedNode || directSet.has(to) || transitiveSet.has(to)
      return fromIn && toIn
    }
    if (focusReq) return reqFilesSet.has(from) && reqFilesSet.has(to)
    return false
  }

  return (
    <div className="scrim" onMouseDown={onClose}>
      <div
        className="sheet ide-sheet codegraph-sheet"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="sheet-head">
          <div className="codegraph-title">
            <h2>Code graph</h2>
            <span className="hint">
              Dependencies, blast radius and FR/NFR requirement coverage
            </span>
          </div>
          <div className="codegraph-head-actions">
            {projects.length > 1 && (
              <select
                value={root}
                onChange={(event) => setRoot(event.target.value)}
                aria-label="Project for code graph"
              >
                {projects.map((project) => (
                  <option key={project.root} value={project.root}>
                    {project.name}
                  </option>
                ))}
              </select>
            )}
            {allowExport && (
              <button
                className="ide-mini"
                onClick={() => void exportBundle()}
                disabled={loading || exporting || !graph}
                title="Save an Open Knowledge Format (OKF) Markdown bundle as a zip"
              >
                {exporting ? 'Exporting…' : 'Export knowledge bundle'}
              </button>
            )}
            <button
              className="ide-mini"
              onClick={() => setRefreshNonce((value) => value + 1)}
              disabled={loading}
              title="Re-scan files, plans and requirements"
            >
              Refresh
            </button>
            <button className="ide-mini" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        {loading ? (
          <div className="codegraph-empty">Building code graph from the project files…</div>
        ) : error ? (
          <div className="codegraph-empty error">{error}</div>
        ) : !graph ? (
          <div className="codegraph-empty">No graph available.</div>
        ) : (
          <>
            <div className="codegraph-stats">
              <span>{graph.stats.files} files</span>
              <span>{graph.stats.edges} import edges</span>
              <span>
                {graph.stats.mappedRequirements}/{graph.requirements.length} requirements mapped
              </span>
              <span>{pendingCount} pending</span>
              {Object.entries(graph.stats.languages).map(([language, count]) => (
                <span key={language} className="codegraph-lang">
                  {language} {count}
                </span>
              ))}
              {graph.truncated && <span className="warn">partial graph</span>}
              {graph.notes.map((note) => (
                <span key={note} className="hint codegraph-note">
                  {note}
                </span>
              ))}
              {exportNotice && (
                <span
                  className={`${exportFailed ? 'warn' : 'hint'} codegraph-export-note`}
                  role="status"
                >
                  {exportNotice}
                </span>
              )}
            </div>

            <div className="codegraph-body">
              <div className="codegraph-canvas">
                {graph.nodes.length === 0 ? (
                  <div className="codegraph-empty">
                    No supported source files (JS, TS, Python, Java) were found in this project.
                  </div>
                ) : (
                  <svg
                    className="codegraph-svg"
                    width={layout?.width ?? 400}
                    height={layout?.height ?? 200}
                    viewBox={`0 0 ${layout?.width ?? 400} ${layout?.height ?? 200}`}
                    role="img"
                    aria-label="Code dependency graph"
                  >
                    <defs>
                      <marker
                        id="cg-arrow"
                        viewBox="0 0 10 10"
                        refX="9"
                        refY="5"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 0 L 10 5 L 0 10 z" className="codegraph-arrow" />
                      </marker>
                    </defs>
                    <g className="codegraph-edges">
                      {graph.edges.map((edge) => {
                        const from = layout?.positions.get(edge.from)
                        const to = layout?.positions.get(edge.to)
                        if (!from || !to) return null
                        const active = edgeIsActive(edge.from, edge.to)
                        return (
                          <path
                            key={`${edge.from}->${edge.to}`}
                            d={edgePath(from, to)}
                            className={`codegraph-edge ${active ? 'active' : ''}`}
                            markerEnd="url(#cg-arrow)"
                          />
                        )
                      })}
                    </g>
                    <g className="codegraph-nodes">
                      {graph.nodes.map((node) => {
                        const pos = layout?.positions.get(node.id)
                        if (!pos) return null
                        const classes = [
                          'codegraph-node',
                          `status-${node.status}`,
                          node.id === selectedNode ? 'selected' : '',
                          directSet.has(node.id) ? 'blast-direct' : '',
                          transitiveSet.has(node.id) && !directSet.has(node.id)
                            ? 'blast-transitive'
                            : '',
                          focusReq && reqFilesSet.has(node.id) ? 'req-hit' : '',
                          node.changed ? 'changed' : '',
                          nodeIsDim(node) ? 'dim' : ''
                        ]
                          .filter(Boolean)
                          .join(' ')
                        const reqKinds = [
                          ...new Set(
                            node.requirements
                              .map((id) => graph.requirements.find((req) => req.id === id)?.kind)
                              .filter((kind): kind is RequirementKind => Boolean(kind))
                          )
                        ]
                        return (
                          <g
                            key={node.id}
                            className={classes}
                            transform={`translate(${pos.x}, ${pos.y})`}
                            onClick={() => selectNode(node.id)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault()
                                selectNode(node.id)
                              }
                            }}
                          >
                            <title>
                              {`${node.id}\n${node.language} · ${node.loc} lines · ${statusLabel(
                                node.status
                              )}${
                                node.requirements.length
                                  ? `\nRequirements: ${node.requirements.join(', ')}`
                                  : ''
                              }${node.changed ? '\nChanged by runner' : ''}`}
                            </title>
                            <rect width={NODE_W} height={NODE_H} rx={7} />
                            <rect className="codegraph-node-bar" width={4} height={NODE_H - 10} x={3} y={5} rx={2} />
                            <text className="codegraph-node-label" x={13} y={16}>
                              {short(node.label, 25)}
                            </text>
                            <text className="codegraph-node-meta" x={13} y={29}>
                              {node.language}
                              {node.requirements.length ? ` · ${node.requirements.length} req` : ''}
                              {node.changed ? ' · changed' : ''}
                            </text>
                            {reqKinds.length > 0 && (
                              <text className="codegraph-node-kinds" x={NODE_W - 8} y={16} textAnchor="end">
                                {reqKinds.map(kindLabel).join(' ')}
                              </text>
                            )}
                          </g>
                        )
                      })}
                    </g>
                  </svg>
                )}
              </div>

              <aside className="codegraph-side">
                {focusNode ? (
                  <section className="codegraph-card">
                    <div className="codegraph-card-title">
                      <span title={focusNode.id}>{short(focusNode.id, 42)}</span>
                      <button className="ide-mini" onClick={() => setSelectedNode(null)}>
                        ×
                      </button>
                    </div>
                    <div className="codegraph-meta-row">
                      <span className={`codegraph-status ${focusNode.status}`}>
                        {statusLabel(focusNode.status)}
                      </span>
                      <span>{focusNode.language}</span>
                      <span>{focusNode.loc} lines</span>
                      {focusNode.changed && <span className="codegraph-changed">changed</span>}
                    </div>
                    {focusNode.symbols.length > 0 && (
                      <div className="codegraph-symbols">
                        {focusNode.symbols.slice(0, 8).map((symbol) => (
                          <span key={symbol} className="codegraph-chip">
                            {symbol}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="codegraph-block">
                      <div className="codegraph-block-title">
                        Blast radius
                        <span className="hint">
                          {blast?.direct.length ?? 0} direct · {blast?.transitive.length ?? 0}{' '}
                          total dependents
                        </span>
                      </div>
                      {blast && blast.transitive.length > 0 ? (
                        <div className="codegraph-filelist">
                          {blast.transitive.map((id) => (
                            <button
                              key={id}
                              type="button"
                              className={`codegraph-file ${directSet.has(id) ? 'direct' : ''}`}
                              onClick={() => selectNode(id)}
                              title={directSet.has(id) ? 'Direct dependent' : 'Transitive dependent'}
                            >
                              {id}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div className="hint">Nothing imports this file, so changes stop here.</div>
                      )}
                      {blast && blast.requirements.length > 0 && (
                        <div className="codegraph-impact">
                          <span className="hint">Requirements in blast radius:</span>
                          <div className="codegraph-req-inline">
                            {blast.requirements.map((id) => {
                              const req = graph.requirements.find((item) => item.id === id)
                              return (
                                <button
                                  key={id}
                                  type="button"
                                  className={`req-pill kind-${req?.kind ?? 'other'} status-${req?.status ?? 'uncovered'}`}
                                  onClick={() => selectRequirement(id)}
                                  title={req ? `${id}: ${req.text}` : id}
                                >
                                  {id}
                                </button>
                              )
                            })}
                          </div>
                          {blast.pendingRequirements.length > 0 && (
                            <div className="codegraph-warn">
                              Pending in blast radius: {blast.pendingRequirements.join(', ')}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="codegraph-block">
                      <div className="codegraph-block-title">
                        Imports <span className="hint">{focusNode.imports.length}</span>
                      </div>
                      {focusNode.imports.length ? (
                        <div className="codegraph-filelist compact">
                          {focusNode.imports.map((id) => (
                            <button
                              key={id}
                              type="button"
                              className="codegraph-file"
                              onClick={() => selectNode(id)}
                            >
                              {id}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div className="hint">No internal imports.</div>
                      )}
                    </div>
                    <div className="codegraph-block">
                      <div className="codegraph-block-title">
                        Imported by <span className="hint">{focusNode.importedBy.length}</span>
                      </div>
                      {focusNode.importedBy.length ? (
                        <div className="codegraph-filelist compact">
                          {focusNode.importedBy.map((id) => (
                            <button
                              key={id}
                              type="button"
                              className="codegraph-file"
                              onClick={() => selectNode(id)}
                            >
                              {id}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div className="hint">No dependents.</div>
                      )}
                    </div>
                    {focusNode.steps.length > 0 && (
                      <div className="codegraph-block">
                        <div className="codegraph-block-title">Plan steps</div>
                        <div className="codegraph-symbols">
                          {focusNode.steps.map((step) => (
                            <span key={step} className="codegraph-chip">
                              {step}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </section>
                ) : (
                  <section className="codegraph-card codegraph-legend">
                    <div className="codegraph-card-title">How to read this</div>
                    <p className="hint">
                      Arrows point from an importing file to the file it imports. Click any file to
                      highlight its transitive blast radius (dependents) and the requirements
                      attached to them. Click a requirement to highlight the files that implement
                      it.
                    </p>
                    <div className="codegraph-legend-row">
                      <span className="codegraph-swatch status-verified" /> verified
                      <span className="codegraph-swatch status-implemented" /> implemented
                      <span className="codegraph-swatch status-pending" /> pending
                      <span className="codegraph-swatch status-failed" /> failed/uncovered
                    </div>
                  </section>
                )}

                <section className="codegraph-card codegraph-reqs">
                  <div className="codegraph-card-title">
                    Requirements
                    <span className="hint">
                      {graph.stats.mappedRequirements}/{graph.requirements.length} mapped ·{' '}
                      {pendingCount} pending
                    </span>
                  </div>
                  <div className="codegraph-filters" role="group" aria-label="Requirement filter">
                    {(
                      [
                        ['all', 'All'],
                        ['functional', 'FR'],
                        ['non-functional', 'NFR'],
                        ['pending', 'Pending']
                      ] as Array<[RequirementFilter, string]>
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        className={filter === value ? 'on' : ''}
                        onClick={() => setFilter(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {graph.requirements.length === 0 ? (
                    <p className="hint">
                      No requirements found. Save a design document with FR-*, NFR-* or SEC-* IDs to
                      see functional and non-functional coverage on the graph.
                    </p>
                  ) : requirements.length === 0 ? (
                    <p className="hint">No requirements match this filter.</p>
                  ) : (
                    <div className="codegraph-req-list">
                      {requirements.map((req) => {
                        const active = selectedReq === req.id
                        return (
                          <div
                            key={req.id}
                            className={`codegraph-req ${active ? 'active' : ''} ${
                              isPending(req.status) || req.files.length === 0 ? 'pending' : ''
                            }`}
                          >
                            <button
                              type="button"
                              className="codegraph-req-main"
                              onClick={() => selectRequirement(req.id)}
                              title={req.text}
                            >
                              <span className={`req-kind kind-${req.kind}`}>
                                {kindLabel(req.kind)}
                              </span>
                              <span className="codegraph-req-id">{req.id}</span>
                              <span className={`codegraph-status ${req.status}`}>
                                {statusLabel(req.status)}
                              </span>
                              <span className="codegraph-req-text">{short(req.text, 130)}</span>
                              <span className="codegraph-req-meta">
                                {req.files.length
                                  ? `${req.files.length} file${
                                      req.files.length === 1 ? '' : 's'
                                    } · ${req.matchedBy}`
                                  : 'pending — no file mapped'}
                              </span>
                            </button>
                            {active && (
                              <div className="codegraph-req-files">
                                {req.steps.length > 0 && (
                                  <div className="hint">Steps: {req.steps.join(', ')}</div>
                                )}
                                {req.files.length ? (
                                  req.files.map((file) => (
                                    <button
                                      key={file}
                                      type="button"
                                      className="codegraph-file"
                                      onClick={() => selectNode(file)}
                                    >
                                      {file}
                                    </button>
                                  ))
                                ) : (
                                  <div className="hint">
                                    No existing file is mapped yet; implement it or check the plan's
                                    ownership and requirement IDs.
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </section>
              </aside>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
