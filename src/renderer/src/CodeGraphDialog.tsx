import { useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactElement } from 'react'
import { forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3-force'
import type { Force, SimulationLinkDatum, SimulationNodeDatum } from 'd3-force'
import type {
  AcceptanceStatus,
  CodeGraph,
  CodeGraphClass,
  CodeGraphChangeKind,
  CodeGraphEntryPoint,
  CodeGraphImpactTargetKind,
  CodeGraphMethod,
  CodeGraphNode,
  CodeGraphWhatIf,
  RequirementKind
} from '../../shared/types'
import { blastRadius, simulateCodeGraphImpact } from '../../shared/codeGraphCore'
import { cleanError } from './errors'

interface Props {
  projects: { root: string; name: string }[]
  initialRoot: string
  allowExport?: boolean
  onClose: () => void
}

type RequirementFilter = 'all' | 'functional' | 'non-functional' | 'pending'

type SelectedSymbol =
  | { kind: 'class'; id: string }
  | { kind: 'method'; id: string }
  | { kind: 'entry'; id: string }

const NODE_W = 202
const NODE_H = 50
const PAD = 44
const NODE_GAP_X = 38
const NODE_GAP_Y = 28

interface NodePosition {
  x: number
  y: number
}

interface GraphLayout {
  positions: Map<string, NodePosition>
  width: number
  height: number
}

interface SimNode extends SimulationNodeDatum {
  id: string
  dir: string
}

interface SimLink extends SimulationLinkDatum<SimNode> {
  source: string | SimNode
  target: string | SimNode
}

function dirOf(path: string): string {
  const index = path.lastIndexOf('/')
  return index >= 0 ? path.slice(0, index) : '(root)'
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function rectCollideForce(gapX: number, gapY: number): Force<SimNode, SimLink> {
  let nodes: SimNode[] = []
  const force = (alpha: number): void => {
    const push = Math.min(1, Math.max(0.18, alpha * 2.4))
    for (let i = 0; i < nodes.length; i += 1) {
      const a = nodes[i]
      for (let j = i + 1; j < nodes.length; j += 1) {
        const b = nodes[j]
        let dx = (b.x ?? 0) - (a.x ?? 0)
        let dy = (b.y ?? 0) - (a.y ?? 0)
        if (dx === 0 && dy === 0) {
          dx = ((i + j) % 2 === 0 ? 1 : -1) * 0.01
          dy = ((i * 3 + j) % 2 === 0 ? 1 : -1) * 0.01
        }
        const overlapX = NODE_W + gapX - Math.abs(dx)
        const overlapY = NODE_H + gapY - Math.abs(dy)
        if (overlapX <= 0 || overlapY <= 0) continue
        if (overlapX < overlapY) {
          const shift = (overlapX / 2) * push * (dx >= 0 ? 1 : -1)
          a.x = (a.x ?? 0) - shift
          b.x = (b.x ?? 0) + shift
        } else {
          const shift = (overlapY / 2) * push * (dy >= 0 ? 1 : -1)
          a.y = (a.y ?? 0) - shift
          b.y = (b.y ?? 0) + shift
        }
      }
    }
  }
  force.initialize = (next: SimNode[]): void => {
    nodes = next
  }
  return force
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
  if (!graph.nodes.length) {
    return { positions: new Map(), width: 760, height: 480 }
  }
  const dirs = [...new Set(graph.nodes.map((node) => dirOf(node.id)))].sort()
  const gridColumns = Math.max(1, Math.ceil(Math.sqrt(dirs.length)))
  const anchors = new Map<string, NodePosition>()
  dirs.forEach((dir, index) => {
    const column = index % gridColumns
    const row = Math.floor(index / gridColumns)
    anchors.set(dir, {
      x: column * (NODE_W + 180),
      y: row * (NODE_H + 260)
    })
  })
  const counts = new Map<string, number>()
  const simNodes: SimNode[] = graph.nodes.map((node) => {
    const dir = dirOf(node.id)
    const anchor = anchors.get(dir) ?? { x: 0, y: 0 }
    const index = counts.get(dir) ?? 0
    counts.set(dir, index + 1)
    const angle = index * 2.399963229728653
    const radius = 96 + Math.min(160, index * 26)
    return {
      id: node.id,
      dir,
      x: anchor.x + Math.cos(angle) * radius,
      y: anchor.y + Math.sin(angle) * radius
    }
  })
  const nodeIds = new Set(graph.nodes.map((node) => node.id))
  const simLinks: SimLink[] = graph.edges
    .filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to))
    .map((edge) => ({ source: edge.from, target: edge.to }))
  const simulation = forceSimulation<SimNode, SimLink>(simNodes)
    .randomSource(seededRandom(0x5eed1234))
    .force(
      'link',
      forceLink<SimNode, SimLink>(simLinks)
        .id((node) => node.id)
        .distance(210)
        .strength(0.28)
    )
    .force('charge', forceManyBody<SimNode>().strength(-760).distanceMax(1100))
    .force('rect', rectCollideForce(NODE_GAP_X, NODE_GAP_Y))
    .force(
      'x',
      forceX<SimNode>((node) => anchors.get(node.dir)?.x ?? 0).strength(0.07)
    )
    .force(
      'y',
      forceY<SimNode>((node) => anchors.get(node.dir)?.y ?? 0).strength(0.075)
    )
    .stop()
  const ticks = graph.nodes.length > 140 ? 140 : graph.nodes.length > 70 ? 200 : 280
  simulation.tick(ticks)
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const node of simNodes) {
    minX = Math.min(minX, node.x ?? 0)
    minY = Math.min(minY, node.y ?? 0)
    maxX = Math.max(maxX, node.x ?? 0)
    maxY = Math.max(maxY, node.y ?? 0)
  }
  const offsetX = PAD - minX
  const offsetY = PAD - minY
  const positions = new Map<string, NodePosition>()
  for (const node of simNodes) {
    positions.set(node.id, {
      x: Math.round((node.x ?? 0) + offsetX),
      y: Math.round((node.y ?? 0) + offsetY)
    })
  }
  return {
    positions,
    width: Math.max(760, Math.ceil(maxX - minX + NODE_W + PAD * 2)),
    height: Math.max(480, Math.ceil(maxY - minY + NODE_H + PAD * 2))
  }
}

function rectBorderDistance(dx: number, dy: number): number {
  const tx = Math.abs(dx) > 0.0001 ? NODE_W / 2 / Math.abs(dx) : Number.POSITIVE_INFINITY
  const ty = Math.abs(dy) > 0.0001 ? NODE_H / 2 / Math.abs(dy) : Number.POSITIVE_INFINITY
  return Math.min(tx, ty)
}

function edgePath(from: NodePosition, to: NodePosition, curve: number): string {
  const ax = from.x + NODE_W / 2
  const ay = from.y + NODE_H / 2
  const bx = to.x + NODE_W / 2
  const by = to.y + NODE_H / 2
  const dx = bx - ax
  const dy = by - ay
  const distance = Math.hypot(dx, dy)
  if (distance < 1) return ''
  const ux = dx / distance
  const uy = dy / distance
  const exit = rectBorderDistance(ux, uy) + 5
  const entry = rectBorderDistance(ux, uy) + 11
  const x1 = ax + ux * exit
  const y1 = ay + uy * exit
  const x2 = bx - ux * entry
  const y2 = by - uy * entry
  if (Math.abs(curve) < 0.5) return `M ${x1} ${y1} L ${x2} ${y2}`
  const mx = (x1 + x2) / 2 - uy * curve
  const my = (y1 + y2) / 2 + ux * curve
  return `M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`
}

function nodeChangeSignature(node: CodeGraphNode): string {
  if (!node.change) return ''
  return [
    node.change.status,
    node.change.staged ? '1' : '0',
    node.change.oldPath ?? '',
    node.change.added,
    node.change.deleted,
    node.change.lines.map((line) => `${line.kind}:${line.text}`).join('\n')
  ].join('|')
}

function graphRevision(graph: CodeGraph): string {
  const { generatedAt: _generatedAt, ...rest } = graph
  return JSON.stringify(rest)
}

function methodLabel(method: CodeGraphMethod): string {
  return method.className ? `${method.className}.${method.name}` : method.name
}

function refName(id: string): string {
  return id.includes('#') ? id.slice(id.indexOf('#') + 1) : id
}

export function CodeGraphDialog({ projects, initialRoot, allowExport = true, onClose }: Props): ReactElement {
  const firstRoot = initialRoot || projects[0]?.root || ''
  const [root, setRoot] = useState(firstRoot)
  const [graph, setGraph] = useState<CodeGraph | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const [selectedNode, setSelectedNode] = useState<string | null>(null)
  const [selectedSymbol, setSelectedSymbol] = useState<SelectedSymbol | null>(null)
  const [selectedReq, setSelectedReq] = useState<string | null>(null)
  const [simulation, setSimulation] = useState<CodeGraphWhatIf | null>(null)
  const [filter, setFilter] = useState<RequirementFilter>('all')
  const [exporting, setExporting] = useState(false)
  const [exportNotice, setExportNotice] = useState<string | null>(null)
  const [exportFailed, setExportFailed] = useState(false)
  const [positionOverrides, setPositionOverrides] = useState<Record<string, NodePosition>>({})
  const [draggingNode, setDraggingNode] = useState<string | null>(null)
  const [freshChanges, setFreshChanges] = useState<Set<string>>(() => new Set())
  const svgRef = useRef<SVGSVGElement | null>(null)
  const graphRef = useRef<CodeGraph | null>(null)
  const changeSignaturesRef = useRef<Map<string, string>>(new Map())
  const freshTimerRef = useRef<number | null>(null)

  const recordChanges = (next: CodeGraph, initial = false): void => {
    const previous = changeSignaturesRef.current
    const nextSignatures = new Map<string, string>()
    const fresh: string[] = []
    for (const node of next.nodes) {
      if (!node.change) continue
      const signature = nodeChangeSignature(node)
      nextSignatures.set(node.id, signature)
      if (initial || previous.get(node.id) !== signature) fresh.push(node.id)
    }
    changeSignaturesRef.current = nextSignatures
    if (freshTimerRef.current !== null) {
      window.clearTimeout(freshTimerRef.current)
      freshTimerRef.current = null
    }
    if (fresh.length) {
      setFreshChanges(new Set(fresh))
      freshTimerRef.current = window.setTimeout(() => {
        setFreshChanges(new Set())
        freshTimerRef.current = null
      }, 7000)
    } else {
      setFreshChanges(new Set())
    }
  }

  useEffect(() => {
    return () => {
      if (freshTimerRef.current !== null) window.clearTimeout(freshTimerRef.current)
    }
  }, [])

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
    setSelectedSymbol(null)
    setSelectedReq(null)
    setSimulation(null)
    setPositionOverrides({})
    setExportNotice(null)
    setExportFailed(false)
    changeSignaturesRef.current = new Map()
    void window.smartide.codeGraph
      .build(root)
      .then((next) => {
        if (!alive) return
        graphRef.current = next
        recordChanges(next, true)
        setGraph(next)
      })
      .catch((loadError) => {
        if (alive) {
          graphRef.current = null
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
    if (!root) return
    let alive = true
    let busy = false
    const poll = async (): Promise<void> => {
      if (!alive || busy || document.hidden) return
      busy = true
      try {
        const next = await window.smartide.codeGraph.build(root)
        if (!alive) return
        const current = graphRef.current
        if (current && graphRevision(current) === graphRevision(next)) return
        graphRef.current = next
        recordChanges(next)
        setGraph(next)
      } catch {
        // Keep the last good graph if a background refresh races a file save.
      } finally {
        busy = false
      }
    }
    const interval = window.setInterval(() => void poll(), 3000)
    const onFocus = (): void => void poll()
    window.addEventListener('focus', onFocus)
    return () => {
      alive = false
      window.clearInterval(interval)
      window.removeEventListener('focus', onFocus)
    }
  }, [root])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const layout = useMemo(() => (graph ? layoutGraph(graph) : null), [graph])
  const classes = useMemo<CodeGraphClass[]>(() => graph?.classes ?? [], [graph])
  const methods = useMemo<CodeGraphMethod[]>(() => graph?.methods ?? [], [graph])
  const entryPoints = useMemo<CodeGraphEntryPoint[]>(() => graph?.entryPoints ?? [], [graph])
  const classById = useMemo(() => new Map(classes.map((item) => [item.id, item])), [classes])
  const methodById = useMemo(() => new Map(methods.map((item) => [item.id, item])), [methods])
  const entryById = useMemo(() => new Map(entryPoints.map((item) => [item.id, item])), [entryPoints])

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
  const focusClasses = useMemo(
    () => (focusNode ? classes.filter((item) => item.file === focusNode.id) : []),
    [classes, focusNode]
  )
  const focusMethods = useMemo(
    () => (focusNode ? methods.filter((item) => item.file === focusNode.id) : []),
    [methods, focusNode]
  )
  const focusEntryPoints = useMemo(() => {
    if (!focusNode) return []
    const nodeMethodIds = new Set(focusMethods.map((item) => item.id))
    return entryPoints.filter(
      (entry) => entry.file === focusNode.id || entry.reaches.some((id) => nodeMethodIds.has(id))
    )
  }, [entryPoints, focusMethods, focusNode])

  const selectedClass = useMemo(
    () => (selectedSymbol?.kind === 'class' ? classById.get(selectedSymbol.id) ?? null : null),
    [selectedSymbol, classById]
  )
  const selectedEntry = useMemo(
    () => (selectedSymbol?.kind === 'entry' ? entryById.get(selectedSymbol.id) ?? null : null),
    [selectedSymbol, entryById]
  )
  const selectedMethod = useMemo(() => {
    if (!selectedSymbol) return null
    if (selectedSymbol.kind === 'method') return methodById.get(selectedSymbol.id) ?? null
    if (selectedSymbol.kind === 'entry') {
      const entry = entryById.get(selectedSymbol.id)
      return entry ? methodById.get(entry.methodId) ?? null : null
    }
    return null
  }, [selectedSymbol, methodById, entryById])

  const directSet = useMemo(() => new Set(blast?.direct ?? []), [blast])
  const transitiveSet = useMemo(() => new Set(blast?.transitive ?? []), [blast])
  const reqFilesSet = useMemo(() => new Set(focusReq?.files ?? []), [focusReq])
  const simFilesSet = useMemo(() => new Set(simulation?.impactedFiles ?? []), [simulation])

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

  const changedCount = useMemo(
    () => (graph ? graph.nodes.filter((node) => Boolean(node.change)).length : 0),
    [graph]
  )

  const nodePositions = useMemo(() => {
    const positions = new Map<string, NodePosition>()
    if (!layout) return positions
    for (const [id, position] of layout.positions) {
      positions.set(id, positionOverrides[id] ?? position)
    }
    return positions
  }, [layout, positionOverrides])

  const canvasSize = useMemo(() => {
    let width = layout?.width ?? 760
    let height = layout?.height ?? 480
    if (graph) {
      for (const node of graph.nodes) {
        const position = nodePositions.get(node.id)
        if (!position) continue
        width = Math.max(width, position.x + NODE_W + PAD)
        height = Math.max(height, position.y + NODE_H + PAD)
      }
    }
    return { width: Math.max(760, width), height: Math.max(480, height) }
  }, [graph, layout, nodePositions])

  const closePopup = (): void => {
    setSelectedNode(null)
    setSelectedSymbol(null)
    setSimulation(null)
  }

  const selectNode = (id: string): void => {
    setSelectedReq(null)
    setSelectedSymbol(null)
    setSimulation(null)
    setSelectedNode((current) => (current === id ? null : id))
  }

  const selectSymbol = (symbol: SelectedSymbol, file: string): void => {
    setSelectedReq(null)
    setSelectedSymbol(symbol)
    setSelectedNode(file)
    setSimulation(null)
  }

  const selectRequirement = (id: string): void => {
    setSelectedNode(null)
    setSelectedSymbol(null)
    setSimulation(null)
    setSelectedReq((current) => (current === id ? null : id))
  }

  const runSimulation = (
    targetKind: CodeGraphImpactTargetKind,
    targetId: string,
    change: CodeGraphChangeKind
  ): void => {
    if (!graph) return
    setSimulation(simulateCodeGraphImpact(graph, { kind: targetKind, id: targetId }, change))
  }

  const beginDrag = (
    event: ReactPointerEvent<SVGGElement>,
    nodeId: string,
    origin: NodePosition
  ): void => {
    if (event.button !== 0) return
    event.stopPropagation()
    const svg = svgRef.current
    const rect = svg?.getBoundingClientRect()
    const scaleX = rect && rect.width > 0 ? canvasSize.width / rect.width : 1
    const scaleY = rect && rect.height > 0 ? canvasSize.height / rect.height : 1
    const startX = event.clientX
    const startY = event.clientY
    let moved = false
    setDraggingNode(nodeId)
    const onMove = (moveEvent: PointerEvent): void => {
      const dx = (moveEvent.clientX - startX) * scaleX
      const dy = (moveEvent.clientY - startY) * scaleY
      if (!moved && Math.hypot(dx, dy) > 3) moved = true
      if (!moved) return
      setPositionOverrides((previous) => ({
        ...previous,
        [nodeId]: {
          x: Math.max(0, Math.round(origin.x + dx)),
          y: Math.max(0, Math.round(origin.y + dy))
        }
      }))
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      setDraggingNode(null)
      if (!moved) selectNode(nodeId)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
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
    if (simulation) return !simFilesSet.has(node.id)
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
    if (simulation) return simFilesSet.has(from) && simFilesSet.has(to)
    if (selectedNode) {
      const fromIn =
        from === selectedNode || directSet.has(from) || transitiveSet.has(from)
      const toIn = to === selectedNode || directSet.has(to) || transitiveSet.has(to)
      return fromIn && toIn
    }
    if (focusReq) return reqFilesSet.has(from) && reqFilesSet.has(to)
    return false
  }

  const renderMethodRef = (id: string): ReactElement => {
    const target = methodById.get(id)
    if (!target) {
      return (
        <span key={id} className="codegraph-chip" title={id}>
          {short(id, 34)}
        </span>
      )
    }
    return (
      <button
        key={id}
        type="button"
        className="codegraph-ref"
        title={id}
        onClick={() => selectSymbol({ kind: 'method', id }, target.file)}
      >
        {methodLabel(target)}
      </button>
    )
  }

  const renderClassRef = (id: string): ReactElement => {
    const target = classById.get(id)
    if (!target) {
      return (
        <span key={id} className="codegraph-chip" title={id}>
          {refName(id)}
        </span>
      )
    }
    return (
      <button
        key={id}
        type="button"
        className="codegraph-ref"
        title={id}
        onClick={() => selectSymbol({ kind: 'class', id }, target.file)}
      >
        {target.name}
      </button>
    )
  }

  const renderEntryRef = (methodId: string): ReactElement => {
    const entry = entryById.get(methodId)
    const target = methodById.get(methodId)
    if (!entry) return renderMethodRef(methodId)
    return (
      <button
        key={methodId}
        type="button"
        className="codegraph-ref codegraph-ref-entry"
        title={methodId}
        onClick={() => selectSymbol({ kind: 'entry', id: entry.id }, entry.file)}
      >
        {entry.detail} → {entry.className ? `${entry.className}.` : ''}
        {entry.methodName}
      </button>
    )
  }

  const renderChangeDiff = (node: CodeGraphNode): ReactElement | null => {
    const change = node.change
    if (!change) return null
    const scope = change.staged ? 'staged + unstaged' : 'working tree'
    return (
      <section className="codegraph-diff-card" aria-label="File changes">
        <div className="codegraph-block-title">
          <span>Changes in this file</span>
          <span className="hint">{scope}</span>
        </div>
        <div className="codegraph-change-summary">
          <span className={`codegraph-change-status status-${change.status}`}>
            {change.status}
          </span>
          {change.oldPath && <span className="hint">from {change.oldPath}</span>}
          <span className="codegraph-change-added">+{change.added} added</span>
          <span className="codegraph-change-deleted">−{change.deleted} deleted</span>
        </div>
        {change.lines.length ? (
          <div className="codegraph-diff" role="log" aria-label="Diff lines">
            {change.lines.map((line, index) => (
              <div key={`${index}-${line.kind}`} className={`codegraph-diff-line ${line.kind}`}>
                <span className="codegraph-diff-sign">
                  {line.kind === 'add'
                    ? '+'
                    : line.kind === 'del'
                      ? '−'
                      : line.kind === 'hunk'
                        ? '@@'
                        : ' '}
                </span>
                <span className="codegraph-diff-text">{line.text || ' '}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="hint">No line changes captured for this file.</div>
        )}
        {change.truncated && (
          <div className="hint">
            Diff truncated; showing the first {change.lines.length} lines.
          </div>
        )}
      </section>
    )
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
              Live dependency map with repo diffs, OOP connections, blast radius and what-if
              impact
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
              onClick={() => setPositionOverrides({})}
              disabled={loading || Object.keys(positionOverrides).length === 0}
              title="Reset dragged node positions to the automatic layout"
            >
              Reset layout
            </button>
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
              <span>{graph.stats.classes ?? 0} classes</span>
              <span>{graph.stats.methods ?? 0} methods</span>
              <span>{graph.stats.entryPoints ?? 0} entry points</span>
              <span>
                {graph.stats.mappedRequirements}/{graph.requirements.length} requirements mapped
              </span>
              <span>{pendingCount} pending</span>
              {changedCount > 0 && (
                <span className="codegraph-change-count" title="Files with uncommitted changes in Git">
                  {changedCount} changed
                </span>
              )}
              <span className="codegraph-watching" title="Refreshes while this graph is open">
                watching repo
              </span>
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
              <div className="codegraph-stage">
                <div className="codegraph-canvas">
                  {graph.nodes.length === 0 ? (
                    <div className="codegraph-empty">
                      No supported source files (JS, TS, Python, Java) were found in this project.
                    </div>
                  ) : (
                    <svg
                      ref={svgRef}
                      className="codegraph-svg"
                      width={canvasSize.width}
                      height={canvasSize.height}
                      viewBox={`0 0 ${canvasSize.width} ${canvasSize.height}`}
                      role="img"
                      aria-label="Code dependency graph"
                    >
                      <defs>
                        <marker
                          id="cg-arrow"
                          viewBox="0 0 10 10"
                          refX="9"
                          refY="5"
                          markerWidth="7.2"
                          markerHeight="7.2"
                          orient="auto-start-reverse"
                        >
                          <path d="M 0 0 L 10 5 L 0 10 L 2.4 5 z" className="codegraph-arrow" />
                        </marker>
                        <marker
                          id="cg-arrow-active"
                          viewBox="0 0 10 10"
                          refX="9"
                          refY="5"
                          markerWidth="7.2"
                          markerHeight="7.2"
                          orient="auto-start-reverse"
                        >
                          <path d="M 0 0 L 10 5 L 0 10 L 2.4 5 z" className="codegraph-arrow-active" />
                        </marker>
                        <pattern id="cg-grid" width="22" height="22" patternUnits="userSpaceOnUse">
                          <circle className="codegraph-grid-dot" cx="1" cy="1" r="1" />
                        </pattern>
                      </defs>
                      <rect
                        className="codegraph-grid"
                        width={canvasSize.width}
                        height={canvasSize.height}
                        fill="url(#cg-grid)"
                        pointerEvents="none"
                      />
                      <g className="codegraph-edges">
                        {graph.edges.map((edge, edgeIndex) => {
                          const from = nodePositions.get(edge.from)
                          const to = nodePositions.get(edge.to)
                          if (!from || !to) return null
                          const active = edgeIsActive(edge.from, edge.to)
                          const distance = Math.hypot(to.x - from.x, to.y - from.y)
                          const curve =
                            (edgeIndex % 2 === 0 ? 1 : -1) *
                            Math.min(15, Math.max(4, distance * 0.045))
                          const d = edgePath(from, to, curve)
                          if (!d) return null
                          return (
                            <path
                              key={`${edge.from}->${edge.to}`}
                              d={d}
                              className={`codegraph-edge ${active ? 'active' : ''}`}
                              markerEnd={active ? 'url(#cg-arrow-active)' : 'url(#cg-arrow)'}
                              data-from={edge.from}
                              data-to={edge.to}
                            >
                              <title>{`${edge.from} imports ${edge.to}`}</title>
                            </path>
                          )
                        })}
                      </g>
                      <g className="codegraph-nodes">
                        {graph.nodes.map((node) => {
                          const pos = nodePositions.get(node.id)
                          if (!pos) return null
                          const nodeClasses = [
                            'codegraph-node',
                            `status-${node.status}`,
                            node.id === selectedNode ? 'selected' : '',
                            directSet.has(node.id) ? 'blast-direct' : '',
                            transitiveSet.has(node.id) && !directSet.has(node.id)
                              ? 'blast-transitive'
                              : '',
                            simFilesSet.has(node.id) ? 'sim-impacted' : '',
                            draggingNode === node.id ? 'dragging' : '',
                            focusReq && reqFilesSet.has(node.id) ? 'req-hit' : '',
                            node.changed ? 'changed' : '',
                            node.change ? 'live-change' : '',
                            freshChanges.has(node.id) ? 'fresh-change' : '',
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
                              className={nodeClasses}
                              data-node-id={node.id}
                              data-change={node.change?.status}
                              transform={`translate(${pos.x}, ${pos.y})`}
                              onPointerDown={(event) => beginDrag(event, node.id, pos)}
                              role="button"
                              aria-label={`File ${node.label}`}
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
                                }${
                                  node.change
                                    ? `\nRepo change: ${node.change.status} · +${node.change.added} −${node.change.deleted}`
                                    : node.changed
                                      ? '\nChanged by runner'
                                      : ''
                                }\nDrag to move, click for details`}
                              </title>
                              <rect width={NODE_W} height={NODE_H} rx={11} />
                              <rect
                                className="codegraph-node-bar"
                                width={4}
                                height={NODE_H - 14}
                                x={5}
                                y={7}
                                rx={2}
                              />
                              <circle
                                className={`codegraph-node-dot lang-${node.language}`}
                                cx={15}
                                cy={17}
                                r={3.4}
                              />
                              <text className="codegraph-node-label" x={23} y={19}>
                                {short(node.label, 22)}
                              </text>
                              <text className="codegraph-node-meta" x={23} y={36}>
                                {node.language}
                                {node.requirements.length ? ` · ${node.requirements.length} req` : ''}
                              </text>
                              {reqKinds.length > 0 && (
                                <text
                                  className="codegraph-node-kinds"
                                  x={NODE_W - 9}
                                  y={18}
                                  textAnchor="end"
                                >
                                  {reqKinds.map(kindLabel).join(' ')}
                                </text>
                              )}
                              {node.change && (
                                <text
                                  className="codegraph-node-diff"
                                  x={NODE_W - 9}
                                  y={36}
                                  textAnchor="end"
                                >
                                  {node.change.added > 0 && (
                                    <tspan className="diff-add">+{node.change.added}</tspan>
                                  )}
                                  {node.change.added > 0 && node.change.deleted > 0 ? ' ' : ''}
                                  {node.change.deleted > 0 && (
                                    <tspan className="diff-del">−{node.change.deleted}</tspan>
                                  )}
                                  {node.change.added === 0 && node.change.deleted === 0 && (
                                    <tspan className="diff-meta">{node.change.status}</tspan>
                                  )}
                                </text>
                              )}
                            </g>
                          )
                        })}
                      </g>
                    </svg>
                  )}
                </div>

                {focusNode && (
                  <div className="codegraph-popup" role="dialog" aria-label="Code graph details">
                    <div className="codegraph-popup-head">
                      <div className="codegraph-popup-heading">
                        <div className="codegraph-meta-row">
                          <span className={`codegraph-status ${focusNode.status}`}>
                            {statusLabel(focusNode.status)}
                          </span>
                          <span>{focusNode.language}</span>
                          <span>{focusNode.loc} lines</span>
                          {focusNode.change ? (
                            <>
                              <span className={`codegraph-change-status status-${focusNode.change.status}`}>
                                {focusNode.change.status}
                              </span>
                              <span className="codegraph-change-added">
                                +{focusNode.change.added}
                              </span>
                              <span className="codegraph-change-deleted">
                                −{focusNode.change.deleted}
                              </span>
                            </>
                          ) : (
                            focusNode.changed && <span className="codegraph-changed">changed</span>
                          )}
                        </div>
                        <div className="codegraph-popup-title" title={focusNode.id}>
                          {focusNode.label}
                        </div>
                        <div className="codegraph-popup-sub" title={focusNode.id}>
                          {focusNode.id}
                        </div>
                      </div>
                      <button
                        className="ide-mini codegraph-popup-close"
                        aria-label="Close code graph details"
                        onClick={closePopup}
                      >
                        ×
                      </button>
                    </div>

                    <div className="codegraph-popup-body">
                      {focusNode.change && renderChangeDiff(focusNode)}
                      {selectedEntry && (
                        <section className="codegraph-detail-card" aria-label="Selected entry point">
                          <div className="codegraph-detail-title">
                            <span className={`codegraph-kind kind-entry-${selectedEntry.kind}`}>
                              {selectedEntry.kind}
                            </span>
                            <span>{selectedEntry.detail}</span>
                            <span className="hint">
                              line {selectedEntry.line}
                            </span>
                          </div>
                          <div className="codegraph-oop-line">
                            <span className="codegraph-oop-label">handler</span>
                            {renderMethodRef(selectedEntry.methodId)}
                          </div>
                          <div className="codegraph-oop-line">
                            <span className="codegraph-oop-label">entry point reaches</span>
                            <div className="codegraph-refs">
                              {selectedEntry.reaches.length ? (
                                selectedEntry.reaches.map((id) => renderMethodRef(id))
                              ) : (
                                <span className="hint">No downstream methods detected.</span>
                              )}
                            </div>
                          </div>
                          <div className="codegraph-whatif-actions">
                            <button
                              type="button"
                              className="ide-mini"
                              onClick={() => runSimulation('method', selectedEntry.methodId, 'modify')}
                            >
                              What if this entry changes
                            </button>
                            <button
                              type="button"
                              className="ide-mini"
                              onClick={() => runSimulation('method', selectedEntry.methodId, 'remove')}
                            >
                              What if this entry is removed
                            </button>
                          </div>
                        </section>
                      )}

                      {selectedClass && (
                        <section className="codegraph-detail-card" aria-label="Selected class">
                          <div className="codegraph-detail-title">
                            <span className={`codegraph-kind kind-${selectedClass.kind}`}>
                              {selectedClass.kind}
                            </span>
                            <span>{selectedClass.name}</span>
                            <span className="hint">line {selectedClass.line}</span>
                          </div>
                          {selectedClass.extends.length > 0 && (
                            <div className="codegraph-oop-line">
                              <span className="codegraph-oop-label">extends</span>
                              <div className="codegraph-refs">
                                {selectedClass.extends.map((id) => renderClassRef(id))}
                              </div>
                            </div>
                          )}
                          {selectedClass.implements.length > 0 && (
                            <div className="codegraph-oop-line">
                              <span className="codegraph-oop-label">implements</span>
                              <div className="codegraph-refs">
                                {selectedClass.implements.map((id) => renderClassRef(id))}
                              </div>
                            </div>
                          )}
                          {selectedClass.dependsOn.length > 0 && (
                            <div className="codegraph-oop-line">
                              <span className="codegraph-oop-label">depends on</span>
                              <div className="codegraph-refs">
                                {selectedClass.dependsOn.map((id) => renderClassRef(id))}
                              </div>
                            </div>
                          )}
                          {selectedClass.usedBy.length > 0 && (
                            <div className="codegraph-oop-line">
                              <span className="codegraph-oop-label">used by</span>
                              <div className="codegraph-refs">
                                {selectedClass.usedBy.map((id) => renderClassRef(id))}
                              </div>
                            </div>
                          )}
                          {selectedClass.methods.length > 0 && (
                            <div className="codegraph-oop-line">
                              <span className="codegraph-oop-label">methods</span>
                              <div className="codegraph-refs">
                                {selectedClass.methods.map((id) => renderMethodRef(id))}
                              </div>
                            </div>
                          )}
                          {selectedClass.extends.length === 0 &&
                            selectedClass.implements.length === 0 &&
                            selectedClass.dependsOn.length === 0 &&
                            selectedClass.usedBy.length === 0 && (
                              <div className="hint">No OOP relationships detected for this class.</div>
                            )}
                          <div className="codegraph-whatif-actions">
                            <button
                              type="button"
                              className="ide-mini"
                              onClick={() => runSimulation('class', selectedClass.id, 'modify')}
                            >
                              What if this class changes
                            </button>
                            <button
                              type="button"
                              className="ide-mini"
                              onClick={() => runSimulation('class', selectedClass.id, 'remove')}
                            >
                              What if this class is removed
                            </button>
                          </div>
                        </section>
                      )}

                      {selectedMethod && !selectedEntry && (
                        <section className="codegraph-detail-card" aria-label="Selected method">
                          <div className="codegraph-detail-title">
                            <span className="codegraph-kind">
                              {selectedMethod.kind === 'constructor'
                                ? 'ctor'
                                : selectedMethod.kind}
                            </span>
                            <span>{methodLabel(selectedMethod)}</span>
                            <span className="hint">line {selectedMethod.line}</span>
                          </div>
                          <div className="codegraph-meta-row">
                            {selectedMethod.visibility && <span>{selectedMethod.visibility}</span>}
                            {selectedMethod.isStatic && <span>static</span>}
                            {selectedMethod.isAsync && <span>async</span>}
                            {selectedMethod.entryPoint && (
                              <span className="codegraph-entry-badge">
                                entry: {selectedMethod.entryDetail}
                              </span>
                            )}
                          </div>
                          <div className="codegraph-oop-line">
                            <span className="codegraph-oop-label">reached by entry points</span>
                            <div className="codegraph-refs">
                              {selectedMethod.reachedByEntryPoints.length ? (
                                selectedMethod.reachedByEntryPoints.map((id) => renderEntryRef(id))
                              ) : (
                                <span className="hint">Not reachable from a detected entry point.</span>
                              )}
                            </div>
                          </div>
                          <div className="codegraph-oop-line">
                            <span className="codegraph-oop-label">calls</span>
                            <div className="codegraph-refs">
                              {selectedMethod.calls.length ? (
                                selectedMethod.calls.map((id) => renderMethodRef(id))
                              ) : (
                                <span className="hint">No internal calls.</span>
                              )}
                            </div>
                          </div>
                          <div className="codegraph-oop-line">
                            <span className="codegraph-oop-label">called by</span>
                            <div className="codegraph-refs">
                              {selectedMethod.calledBy.length ? (
                                selectedMethod.calledBy.map((id) => renderMethodRef(id))
                              ) : (
                                <span className="hint">No internal callers.</span>
                              )}
                            </div>
                          </div>
                          {selectedMethod.usesClasses.length > 0 && (
                            <div className="codegraph-oop-line">
                              <span className="codegraph-oop-label">uses classes</span>
                              <div className="codegraph-refs">
                                {selectedMethod.usesClasses.map((id) => renderClassRef(id))}
                              </div>
                            </div>
                          )}
                          <div className="codegraph-whatif-actions">
                            <button
                              type="button"
                              className="ide-mini"
                              onClick={() => runSimulation('method', selectedMethod.id, 'modify')}
                            >
                              What if this method changes
                            </button>
                            <button
                              type="button"
                              className="ide-mini"
                              onClick={() => runSimulation('method', selectedMethod.id, 'remove')}
                            >
                              What if this method is removed
                            </button>
                          </div>
                        </section>
                      )}

                      <section className="codegraph-popup-section">
                        <div className="codegraph-block-title">
                          Entry points
                          <span className="hint">{focusEntryPoints.length}</span>
                        </div>
                        {focusEntryPoints.length ? (
                          <div className="codegraph-entry-list">
                            {focusEntryPoints.map((entry) => (
                              <div key={entry.id} className="codegraph-entry-row">
                                <button
                                  type="button"
                                  className={`codegraph-entry ${
                                    selectedEntry?.id === entry.id ? 'active' : ''
                                  }`}
                                  onClick={() =>
                                    selectSymbol({ kind: 'entry', id: entry.id }, entry.file)
                                  }
                                  title={entry.id}
                                >
                                  <span className={`codegraph-kind kind-entry-${entry.kind}`}>
                                    {entry.kind}
                                  </span>
                                  <span className="codegraph-entry-detail">{entry.detail}</span>
                                  <span className="codegraph-entry-target">
                                    {entry.className ? `${entry.className}.` : ''}
                                    {entry.methodName}
                                  </span>
                                </button>
                                {entry.reaches.length > 0 && (
                                  <div className="hint codegraph-entry-reaches">
                                    reaches{' '}
                                    {entry.reaches
                                      .slice(0, 6)
                                      .map((id) => {
                                        const target = methodById.get(id)
                                        return target ? methodLabel(target) : refName(id)
                                      })
                                      .join(' → ')}
                                    {entry.reaches.length > 6 ? ' …' : ''}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="hint">
                            No HTTP, CLI, event or main entry points connected to this file.
                          </div>
                        )}
                      </section>

                      <section className="codegraph-popup-section">
                        <div className="codegraph-block-title">
                          Classes & OOP
                          <span className="hint">{focusClasses.length}</span>
                        </div>
                        {focusClasses.length ? (
                          <div className="codegraph-class-list">
                            {focusClasses.map((cls) => {
                              const active = selectedClass?.id === cls.id
                              const hasOop =
                                cls.extends.length > 0 ||
                                cls.implements.length > 0 ||
                                cls.dependsOn.length > 0 ||
                                cls.usedBy.length > 0
                              return (
                                <div
                                  key={cls.id}
                                  className={`codegraph-class ${active ? 'active' : ''}`}
                                >
                                  <button
                                    type="button"
                                    className="codegraph-symbol-btn"
                                    onClick={() =>
                                      selectSymbol({ kind: 'class', id: cls.id }, cls.file)
                                    }
                                    title={cls.id}
                                  >
                                    <span className={`codegraph-kind kind-${cls.kind}`}>
                                      {cls.kind}
                                    </span>
                                    <span>{cls.name}</span>
                                  </button>
                                  {hasOop && (
                                    <div className="codegraph-oop-blocks">
                                      {cls.extends.length > 0 && (
                                        <div className="codegraph-oop-line">
                                          <span className="codegraph-oop-label">extends</span>
                                          <div className="codegraph-refs">
                                            {cls.extends.map((id) => renderClassRef(id))}
                                          </div>
                                        </div>
                                      )}
                                      {cls.implements.length > 0 && (
                                        <div className="codegraph-oop-line">
                                          <span className="codegraph-oop-label">implements</span>
                                          <div className="codegraph-refs">
                                            {cls.implements.map((id) => renderClassRef(id))}
                                          </div>
                                        </div>
                                      )}
                                      {cls.dependsOn.length > 0 && (
                                        <div className="codegraph-oop-line">
                                          <span className="codegraph-oop-label">uses</span>
                                          <div className="codegraph-refs">
                                            {cls.dependsOn.map((id) => renderClassRef(id))}
                                          </div>
                                        </div>
                                      )}
                                      {cls.usedBy.length > 0 && (
                                        <div className="codegraph-oop-line">
                                          <span className="codegraph-oop-label">used by</span>
                                          <div className="codegraph-refs">
                                            {cls.usedBy.map((id) => renderClassRef(id))}
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              )
                            })}
                          </div>
                        ) : (
                          <div className="hint">No classes, interfaces, enums or records in this file.</div>
                        )}
                      </section>

                      <section className="codegraph-popup-section">
                        <div className="codegraph-block-title">
                          Methods & calls
                          <span className="hint">{focusMethods.length}</span>
                        </div>
                        {focusMethods.length ? (
                          <div className="codegraph-method-list">
                            {focusMethods.map((method) => {
                              const active = selectedMethod?.id === method.id
                              return (
                                <div
                                  key={method.id}
                                  className={`codegraph-method ${active ? 'active' : ''}`}
                                >
                                  <button
                                    type="button"
                                    className="codegraph-symbol-btn"
                                    onClick={() =>
                                      selectSymbol({ kind: 'method', id: method.id }, method.file)
                                    }
                                    title={method.id}
                                  >
                                    {method.entryPoint && (
                                      <span
                                        className="codegraph-entry-dot"
                                        title={`Entry point: ${method.entryDetail ?? ''}`}
                                      />
                                    )}
                                    <span>{methodLabel(method)}</span>
                                    <span className="hint">L{method.line}</span>
                                    {method.isStatic && <span className="codegraph-flag">static</span>}
                                    {method.isAsync && <span className="codegraph-flag">async</span>}
                                    {method.entryPoint && (
                                      <span className="codegraph-flag codegraph-flag-entry">
                                        entry
                                      </span>
                                    )}
                                  </button>
                                  {method.entryDetail && (
                                    <div className="hint codegraph-method-entry">
                                      {method.entryDetail}
                                    </div>
                                  )}
                                  <div className="codegraph-method-links">
                                    {method.calls.length > 0 && (
                                      <div className="codegraph-oop-line">
                                        <span className="codegraph-oop-label">calls</span>
                                        <div className="codegraph-refs">
                                          {method.calls.slice(0, 8).map((id) => renderMethodRef(id))}
                                          {method.calls.length > 8 && (
                                            <span className="hint">+{method.calls.length - 8}</span>
                                          )}
                                        </div>
                                      </div>
                                    )}
                                    {method.calledBy.length > 0 && (
                                      <div className="codegraph-oop-line">
                                        <span className="codegraph-oop-label">called by</span>
                                        <div className="codegraph-refs">
                                          {method.calledBy
                                            .slice(0, 8)
                                            .map((id) => renderMethodRef(id))}
                                          {method.calledBy.length > 8 && (
                                            <span className="hint">+{method.calledBy.length - 8}</span>
                                          )}
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        ) : (
                          <div className="hint">No methods or functions detected in this file.</div>
                        )}
                      </section>

                      <section className="codegraph-popup-section codegraph-whatif-card">
                        <div className="codegraph-block-title">
                          What-if simulation
                          <span className="hint">{focusNode.label}</span>
                        </div>
                        <div className="codegraph-whatif-actions">
                          <button
                            type="button"
                            className="ide-mini"
                            onClick={() => runSimulation('file', focusNode.id, 'modify')}
                          >
                            What if this file changes
                          </button>
                          <button
                            type="button"
                            className="ide-mini"
                            onClick={() => runSimulation('file', focusNode.id, 'remove')}
                          >
                            What if this file is removed
                          </button>
                        </div>
                      </section>

                      {simulation && (
                        <section className="codegraph-sim" role="status" aria-label="What-if result">
                          <div className="codegraph-block-title">
                            Simulation result
                            <button
                              type="button"
                              className="ide-mini"
                              onClick={() => setSimulation(null)}
                            >
                              Clear
                            </button>
                          </div>
                          <div className="codegraph-sim-summary">{simulation.summary}</div>
                          <div className="codegraph-sim-grid">
                            <div className="codegraph-sim-block">
                              <span className="codegraph-oop-label">entry points</span>
                              <div className="codegraph-refs">
                                {simulation.entryPoints.length ? (
                                  simulation.entryPoints.map((id) => renderEntryRef(id))
                                ) : (
                                  <span className="hint">none</span>
                                )}
                              </div>
                            </div>
                            <div className="codegraph-sim-block">
                              <span className="codegraph-oop-label">classes</span>
                              <div className="codegraph-refs">
                                {simulation.impactedClasses.length ? (
                                  simulation.impactedClasses.map((id) => renderClassRef(id))
                                ) : (
                                  <span className="hint">none</span>
                                )}
                              </div>
                            </div>
                            <div className="codegraph-sim-block">
                              <span className="codegraph-oop-label">methods</span>
                              <div className="codegraph-refs">
                                {simulation.impactedMethods.length ? (
                                  simulation.impactedMethods.map((id) => renderMethodRef(id))
                                ) : (
                                  <span className="hint">none</span>
                                )}
                              </div>
                            </div>
                            <div className="codegraph-sim-block">
                              <span className="codegraph-oop-label">files</span>
                              <div className="codegraph-refs">
                                {simulation.impactedFiles.length ? (
                                  simulation.impactedFiles.map((id) => (
                                    <span key={id} className="codegraph-chip" title={id}>
                                      {short(id, 42)}
                                    </span>
                                  ))
                                ) : (
                                  <span className="hint">none</span>
                                )}
                              </div>
                            </div>
                            <div className="codegraph-sim-block">
                              <span className="codegraph-oop-label">requirements</span>
                              <div className="codegraph-refs">
                                {simulation.requirements.length ? (
                                  simulation.requirements.map((id) => {
                                    const req = graph.requirements.find((item) => item.id === id)
                                    return (
                                      <span
                                        key={id}
                                        className={`req-pill kind-${req?.kind ?? 'other'} status-${
                                          req?.status ?? 'uncovered'
                                        }`}
                                        title={req ? `${id}: ${req.text}` : id}
                                      >
                                        {id}
                                      </span>
                                    )
                                  })
                                ) : (
                                  <span className="hint">none</span>
                                )}
                              </div>
                            </div>
                          </div>
                          {simulation.pendingRequirements.length > 0 && (
                            <div className="codegraph-warn">
                              Pending requirements in impact: {simulation.pendingRequirements.join(', ')}
                            </div>
                          )}
                        </section>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <aside className="codegraph-side">
                {focusNode ? (
                  <section className="codegraph-card">
                    <div className="codegraph-card-title">
                      <span title={focusNode.id}>{short(focusNode.id, 42)}</span>
                      <button className="ide-mini" onClick={closePopup}>
                        ×
                      </button>
                    </div>
                    <div className="codegraph-meta-row">
                      <span className={`codegraph-status ${focusNode.status}`}>
                        {statusLabel(focusNode.status)}
                      </span>
                      <span>{focusNode.language}</span>
                      <span>{focusNode.loc} lines</span>
                      {focusNode.change ? (
                        <>
                          <span className={`codegraph-change-status status-${focusNode.change.status}`}>
                            {focusNode.change.status}
                          </span>
                          <span className="codegraph-change-added">
                            +{focusNode.change.added}
                          </span>
                          <span className="codegraph-change-deleted">
                            −{focusNode.change.deleted}
                          </span>
                        </>
                      ) : (
                        focusNode.changed && <span className="codegraph-changed">changed</span>
                      )}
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
                      Arrows point from an importing file to the file it imports. Drag any file node
                      to rearrange the canvas. Click a file to open its detail popup with entry
                      points, classes/OOP relationships, methods and calls. Use the what-if buttons
                      to simulate a modify or remove and highlight the impacted files. Click a
                      requirement to highlight the files that implement it.
                    </p>
                    <div className="codegraph-legend-row">
                      <span className="codegraph-swatch status-verified" /> verified
                      <span className="codegraph-swatch status-implemented" /> implemented
                      <span className="codegraph-swatch status-pending" /> pending
                      <span className="codegraph-swatch status-failed" /> failed/uncovered
                      <span className="codegraph-swatch sim-impacted" /> simulated impact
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
