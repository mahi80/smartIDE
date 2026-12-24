import type {
  AcceptanceRow,
  AcceptanceStatus,
  BlastRadius,
  CodeGraph,
  CodeGraphClass,
  CodeGraphEdge,
  CodeGraphEntryPoint,
  CodeGraphMethod,
  CodeGraphNode,
  CodeGraphRequirement,
  CodeLanguage,
  RequirementKind
} from './types.ts'
import { analyzeCodeStructure } from './codeGraphSymbols.ts'

export { simulateCodeGraphImpact } from './codeGraphSymbols.ts'

const JS_TS_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']
const MAX_SYMBOLS = 16

export function normalizePosixPath(value: string): string {
  const parts = value.replace(/\\/g, '/').split('/')
  const out: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      out.pop()
      continue
    }
    out.push(part)
  }
  return out.join('/')
}

function dirnamePosix(value: string): string {
  const index = value.lastIndexOf('/')
  return index >= 0 ? value.slice(0, index) : ''
}

function joinPosix(base: string, rel: string): string {
  return normalizePosixPath(base ? `${base}/${rel}` : rel)
}

export function codeLanguageOf(path: string): CodeLanguage | null {
  const clean = path.trim().toLowerCase()
  if (clean.endsWith('.d.ts')) return null
  if (clean.endsWith('.ts') || clean.endsWith('.tsx')) return 'typescript'
  if (
    clean.endsWith('.js') ||
    clean.endsWith('.jsx') ||
    clean.endsWith('.mjs') ||
    clean.endsWith('.cjs')
  ) {
    return 'javascript'
  }
  if (clean.endsWith('.py')) return 'python'
  if (clean.endsWith('.java')) return 'java'
  return null
}

function stripJsComments(content: string): string {
  return content
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
}

export interface RawImport {
  specifier: string
  names?: string[]
}

export function extractRawImports(language: CodeLanguage, content: string): RawImport[] {
  if (language === 'typescript' || language === 'javascript') {
    const source = stripJsComments(content)
    const specs = new Set<string>()
    const fromRe = /(?:^|[\n;])\s*(?:import|export)\b[^\n;]*?\bfrom\s*['"]([^'"]+)['"]/g
    let match: RegExpExecArray | null
    while ((match = fromRe.exec(source))) specs.add(match[1])
    const sideEffectRe = /(?:^|[\n;])\s*import\s*['"]([^'"]+)['"]/g
    while ((match = sideEffectRe.exec(source))) specs.add(match[1])
    const callRe = /\b(?:require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)/g
    while ((match = callRe.exec(source))) specs.add(match[1])
    return [...specs].map((specifier) => ({ specifier }))
  }
  if (language === 'python') {
    const imports: RawImport[] = []
    const lines = content.replace(/\r\n?/g, '\n').split('\n')
    for (const line of lines) {
      const fromMatch = line.match(
        /^\s*from\s+(\.*)([A-Za-z_][\w.]*)?\s+import\s+(.+?)\s*(?:#.*)?$/
      )
      if (fromMatch) {
        const dots = fromMatch[1] ?? ''
        const module = fromMatch[2] ?? ''
        const namesRaw = fromMatch[3].replace(/[()]/g, '')
        const names = namesRaw
          .split(',')
          .map((part) => part.trim().split(/\s+as\s+/)[0]?.trim() ?? '')
          .filter((part) => /^[A-Za-z_]\w*$/.test(part) && part !== '*')
        imports.push({ specifier: `${dots}${module}`, names })
        continue
      }
      const importMatch = line.match(/^\s*import\s+([A-Za-z_][\w.]*(?:\s+as\s+\w+)?(?:\s*,\s*[A-Za-z_][\w.]*(?:\s+as\s+\w+)?)*)/)
      if (importMatch) {
        for (const part of importMatch[1].split(',')) {
          const moduleName = part.trim().split(/\s+as\s+/)[0]?.trim() ?? ''
          if (moduleName) imports.push({ specifier: moduleName })
        }
      }
    }
    return imports
  }
  if (language === 'java') {
    const imports: RawImport[] = []
    const re = /^\s*import\s+(?:static\s+)?([\w.*]+)\s*;/gm
    let match: RegExpExecArray | null
    while ((match = re.exec(content))) {
      if (!match[1].endsWith('.*')) imports.push({ specifier: match[1] })
    }
    return imports
  }
  return []
}

export function extractSymbols(language: CodeLanguage, content: string): string[] {
  const symbols: string[] = []
  const push = (name: string | undefined): void => {
    if (!name || symbols.includes(name) || symbols.length >= MAX_SYMBOLS) return
    symbols.push(name)
  }
  if (language === 'typescript' || language === 'javascript') {
    const source = stripJsComments(content)
    const re =
      /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][\w$]*)/gm
    let match: RegExpExecArray | null
    while ((match = re.exec(source))) push(match[1])
    return symbols
  }
  if (language === 'python') {
    const re = /^(?:async\s+)?def\s+([A-Za-z_]\w*)|^class\s+([A-Za-z_]\w*)/gm
    let match: RegExpExecArray | null
    while ((match = re.exec(content))) push(match[1] ?? match[2])
    return symbols
  }
  if (language === 'java') {
    const re =
      /^\s*(?:(?:public|protected|private|abstract|final|static|sealed|non-sealed)\s+)*(?:class|interface|enum|record|@interface)\s+([A-Za-z_]\w*)/gm
    let match: RegExpExecArray | null
    while ((match = re.exec(content))) push(match[1])
    return symbols
  }
  return symbols
}

function resolveJsImport(fromPath: string, specifier: string, fileSet: Set<string>): string[] {
  if (!specifier.startsWith('.')) return []
  const clean = specifier.replace(/[?#].*$/, '')
  const base = joinPosix(dirnamePosix(fromPath), clean)
  const candidates: string[] = [base]
  for (const ext of JS_TS_EXTENSIONS) candidates.push(`${base}${ext}`)
  for (const ext of JS_TS_EXTENSIONS) candidates.push(`${base}/index${ext}`)
  const tsRewrite = base.replace(/\.(js|jsx|mjs|cjs)$/i, '')
  if (tsRewrite !== base) {
    for (const ext of JS_TS_EXTENSIONS) candidates.push(`${tsRewrite}${ext}`)
  }
  for (const candidate of candidates) {
    if (fileSet.has(candidate)) return [candidate]
  }
  return []
}

function resolvePythonImport(
  fromPath: string,
  raw: RawImport,
  fileSet: Set<string>
): string[] {
  const specifier = raw.specifier
  const dotsMatch = specifier.match(/^(\.*)(.*)$/)
  const level = dotsMatch?.[1].length ?? 0
  const moduleParts = (dotsMatch?.[2] ?? '').split('.').filter(Boolean)
  let baseDir = dirnamePosix(fromPath)
  if (level > 0) {
    for (let i = 1; i < level; i += 1) baseDir = dirnamePosix(baseDir)
  } else {
    baseDir = ''
  }
  const target = joinPosix(baseDir, moduleParts.join('/'))
  const found: string[] = []
  const addIfFile = (candidate: string): void => {
    if (candidate && fileSet.has(candidate) && !found.includes(candidate)) found.push(candidate)
  }
  if (target) {
    addIfFile(`${target}.py`)
    addIfFile(`${target}/__init__.py`)
  } else if (level === 0) {
    // `from import` is not valid; nothing to resolve
  }
  if (raw.names?.length) {
    for (const name of raw.names) {
      const sub = joinPosix(target, name)
      if (sub) {
        addIfFile(`${sub}.py`)
        addIfFile(`${sub}/__init__.py`)
      }
    }
  }
  return found
}

function resolveJavaImport(specifier: string, fileList: string[]): string[] {
  const suffix = `${specifier.replace(/\./g, '/')}.java`
  return fileList.filter((file) => file === suffix || file.endsWith(`/${suffix}`))
}

function resolveImport(
  language: CodeLanguage,
  fromPath: string,
  raw: RawImport,
  fileSet: Set<string>,
  fileList: string[]
): string[] {
  if (language === 'typescript' || language === 'javascript') {
    return resolveJsImport(fromPath, raw.specifier, fileSet)
  }
  if (language === 'python') return resolvePythonImport(fromPath, raw, fileSet)
  if (language === 'java') return resolveJavaImport(raw.specifier, fileList)
  return []
}

export interface CodeFileRecord {
  path: string
  language: CodeLanguage
  content: string
  loc: number
}

export interface PlanStepHint {
  id: string
  label: string
  requirements: string[]
  owns: string[]
  status?: string
}

export interface AssembleCodeGraphInput {
  files: CodeFileRecord[]
  requirements: AcceptanceRow[]
  planSteps: PlanStepHint[]
  changedFiles: string[]
  maxNodes?: number
}

export interface CodeGraphModel {
  nodes: CodeGraphNode[]
  edges: CodeGraphEdge[]
  requirements: CodeGraphRequirement[]
  classes: CodeGraphClass[]
  methods: CodeGraphMethod[]
  entryPoints: CodeGraphEntryPoint[]
  stats: CodeGraph['stats']
  truncated: boolean
  notes: string[]
}

const STATUS_SEVERITY: Record<AcceptanceStatus, number> = {
  failed: 8,
  uncovered: 7,
  pending: 6,
  in_progress: 5,
  implemented: 4,
  walked: 3,
  tested: 2,
  verified: 1
}

const STOPWORDS = new Set(
  `that this with from into have must when each only also than then they their will should shall
  user users system support using used over under data service services application applications
  feature features functionality page pages component components endpoint endpoints request response
  provide allows allow enable enables based through which where what your more most some such very
  need needs required require requires within without between across when where while being other
  other should could would about above after before below does done make made used uses via per`
    .split(/\s+/)
    .filter(Boolean)
)

function ownsPrefix(owns: string): string {
  let clean = normalizePosixPath(String(owns ?? '').trim())
  clean = clean.replace(/\/?\*\*?$/, '').replace(/\/$/, '')
  return clean
}

function ownsCovers(owns: string, nodeId: string): boolean {
  const prefix = ownsPrefix(owns)
  if (!prefix) return false
  if (prefix.includes('*')) {
    const head = prefix.split('*')[0].replace(/\/$/, '')
    return Boolean(head) && (nodeId === head || nodeId.startsWith(`${head}/`))
  }
  return nodeId === prefix || nodeId.startsWith(`${prefix}/`)
}

function keywordsOf(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4 && !/^\d+$/.test(token) && !STOPWORDS.has(token))
  return [...new Set(tokens)]
}

function inferFilesForRequirement(
  requirement: { text: string; sectionTitle?: string },
  nodes: CodeGraphNode[]
): string[] {
  const keywords = keywordsOf(`${requirement.text} ${requirement.sectionTitle ?? ''}`)
  if (!keywords.length) return []
  const scored: Array<{ id: string; score: number }> = []
  for (const node of nodes) {
    const pathText = node.id.toLowerCase()
    const symbolText = node.symbols.join(' ').toLowerCase()
    let score = 0
    for (const keyword of keywords) {
      if (pathText.includes(keyword)) score += 2
      else if (symbolText.includes(keyword)) score += 1
    }
    if (score >= 2) scored.push({ id: node.id, score })
  }
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
  return scored.slice(0, 10).map((item) => item.id)
}

export function assembleCodeGraph(input: AssembleCodeGraphInput): CodeGraphModel {
  const maxNodes = Math.max(1, input.maxNodes ?? 320)
  const sortedFiles = [...input.files].sort((a, b) => a.path.localeCompare(b.path))
  const truncated = sortedFiles.length > maxNodes
  const files = truncated ? sortedFiles.slice(0, maxNodes) : sortedFiles
  const notes: string[] = []
  if (truncated) {
    notes.push(`Graph shows ${files.length} of ${sortedFiles.length} source files.`)
  }

  const fileSet = new Set(files.map((file) => file.path))
  const fileList = files.map((file) => file.path)
  const changedSet = new Set(input.changedFiles.map((file) => normalizePosixPath(file)))

  const importsMap = new Map<string, string[]>()
  const importedByMap = new Map<string, string[]>()
  const symbolsMap = new Map<string, string[]>()
  const edges: CodeGraphEdge[] = []
  const seenEdges = new Set<string>()
  for (const file of files) {
    importedByMap.set(file.path, [])
  }
  for (const file of files) {
    const symbols = extractSymbols(file.language, file.content)
    symbolsMap.set(file.path, symbols)
    const targets: string[] = []
    for (const raw of extractRawImports(file.language, file.content)) {
      for (const target of resolveImport(file.language, file.path, raw, fileSet, fileList)) {
        if (target === file.path || targets.includes(target)) continue
        targets.push(target)
        const key = `${file.path}->${target}`
        if (!seenEdges.has(key)) {
          seenEdges.add(key)
          edges.push({ from: file.path, to: target })
        }
        const dependents = importedByMap.get(target)!
        if (!dependents.includes(file.path)) dependents.push(file.path)
      }
    }
    importsMap.set(file.path, targets)
  }

  const baseNodes: CodeGraphNode[] = files.map((file) => ({
    id: file.path,
    label: file.path.split('/').pop() ?? file.path,
    language: file.language,
    dir: file.path.includes('/') ? file.path.split('/')[0] : '(root)',
    loc: file.loc,
    symbols: symbolsMap.get(file.path) ?? [],
    imports: (importsMap.get(file.path) ?? []).slice().sort(),
    importedBy: (importedByMap.get(file.path) ?? []).slice().sort(),
    requirements: [],
    steps: [],
    status: 'none',
    changed: changedSet.has(file.path)
  }))

  const reqFiles = new Map<string, Set<string>>()
  const reqSteps = new Map<string, Set<string>>()
  const reqMatchedBy = new Map<string, CodeGraphRequirement['matchedBy']>()
  const stepById = new Map(input.planSteps.map((step) => [step.id, step]))
  const stepByLabel = new Map(input.planSteps.map((step) => [step.label, step]))

  const nodeSteps = new Map<string, Set<string>>()
  for (const step of input.planSteps) {
    if (!step.owns.length) continue
    for (const node of baseNodes) {
      if (!step.owns.some((own) => ownsCovers(own, node.id))) continue
      if (!nodeSteps.has(node.id)) nodeSteps.set(node.id, new Set())
      nodeSteps.get(node.id)!.add(step.label)
    }
  }

  const requirementRows: CodeGraphRequirement[] = []
  for (const row of input.requirements) {
    const id = row.requirementId
    const filesForReq = new Set<string>()
    const stepsForReq = new Set<string>()
    let matchedBy: CodeGraphRequirement['matchedBy'] = 'none'

    for (const evidence of row.steps) {
      if (evidence.stepLabel) stepsForReq.add(evidence.stepLabel)
      for (const file of evidence.files) {
        const normalized = normalizePosixPath(file)
        if (fileSet.has(normalized)) {
          filesForReq.add(normalized)
          matchedBy = 'run'
        }
      }
    }

    for (const step of input.planSteps) {
      if (!step.requirements.includes(id)) continue
      stepsForReq.add(step.label)
      if (step.owns.length) {
        for (const node of baseNodes) {
          if (step.owns.some((own) => ownsCovers(own, node.id))) {
            filesForReq.add(node.id)
            if (matchedBy === 'none') matchedBy = 'owns'
          }
        }
      }
    }
    // Steps referenced by evidence labels can contribute their owns even when the
    // step hint itself was filtered out (defensive for older checkpoints).
    for (const label of stepsForReq) {
      const hint = stepByLabel.get(label) ?? stepById.get(label)
      if (!hint?.owns.length) continue
      for (const node of baseNodes) {
        if (hint.owns.some((own) => ownsCovers(own, node.id))) {
          filesForReq.add(node.id)
          if (matchedBy === 'none' || matchedBy === 'run') {
            if (matchedBy === 'none') matchedBy = 'owns'
          }
        }
      }
    }

    if (!filesForReq.size) {
      const inferred = inferFilesForRequirement(
        { text: row.text, sectionTitle: row.sectionTitle },
        baseNodes
      )
      for (const nodeId of inferred) filesForReq.add(nodeId)
      if (filesForReq.size) matchedBy = 'inferred'
    }

    const filesList = [...filesForReq].sort()
    reqFiles.set(id, filesForReq)
    reqSteps.set(id, stepsForReq)
    reqMatchedBy.set(id, matchedBy)
    requirementRows.push({
      id,
      kind: row.kind as RequirementKind,
      text: row.text,
      status: row.status,
      files: filesList,
      steps: [...stepsForReq].sort(),
      matchedBy
    })
  }

  const nodeById = new Map(baseNodes.map((node) => [node.id, node]))
  const requirementById = new Map(requirementRows.map((req) => [req.id, req]))
  for (const req of requirementRows) {
    for (const nodeId of req.files) {
      const node = nodeById.get(nodeId)
      if (!node) continue
      if (!node.requirements.includes(req.id)) node.requirements.push(req.id)
      for (const label of req.steps) {
        if (!node.steps.includes(label)) node.steps.push(label)
      }
    }
  }
  for (const [nodeId, labels] of nodeSteps) {
    const node = nodeById.get(nodeId)
    if (!node) continue
    for (const label of labels) {
      if (!node.steps.includes(label)) node.steps.push(label)
    }
  }
  for (const node of baseNodes) {
    node.requirements.sort()
    node.steps.sort()
    let worst: AcceptanceStatus | null = null
    for (const reqId of node.requirements) {
      const req = requirementById.get(reqId)
      if (!req) continue
      if (!worst || STATUS_SEVERITY[req.status] > STATUS_SEVERITY[worst]) worst = req.status
    }
    node.status = worst ?? 'none'
  }

  const languages: Record<string, number> = {}
  for (const node of baseNodes) {
    languages[node.language] = (languages[node.language] ?? 0) + 1
  }
  const structure = analyzeCodeStructure(files, importsMap)
  const callEdges = new Set<string>()
  for (const method of structure.methods) {
    for (const target of method.calls) callEdges.add(`${method.id}->${target}`)
  }
  return {
    nodes: baseNodes,
    edges,
    requirements: requirementRows,
    classes: structure.classes,
    methods: structure.methods,
    entryPoints: structure.entryPoints,
    stats: {
      files: baseNodes.length,
      edges: edges.length,
      mappedRequirements: requirementRows.filter((req) => req.files.length > 0).length,
      languages,
      classes: structure.classes.length,
      methods: structure.methods.length,
      entryPoints: structure.entryPoints.length,
      callEdges: callEdges.size
    },
    truncated,
    notes
  }
}

export function blastRadius(graph: Pick<CodeGraph, 'nodes' | 'requirements'>, nodeId: string): BlastRadius {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const node = byId.get(nodeId)
  if (!node) {
    return {
      nodeId,
      direct: [],
      transitive: [],
      requirements: [],
      pendingRequirements: []
    }
  }
  const direct = [...node.importedBy].sort()
  const visited = new Set<string>()
  const queue = [...direct]
  while (queue.length) {
    const current = queue.shift()!
    if (visited.has(current)) continue
    visited.add(current)
    const target = byId.get(current)
    if (!target) continue
    for (const dependent of target.importedBy) {
      if (!visited.has(dependent)) queue.push(dependent)
    }
  }
  const transitive = [...visited].sort()
  const reqIds = new Set<string>()
  for (const id of node.requirements) reqIds.add(id)
  for (const id of transitive) {
    const other = byId.get(id)
    if (!other) continue
    for (const reqId of other.requirements) reqIds.add(reqId)
  }
  const requirements = [...reqIds].sort()
  const pendingRequirements = requirements.filter((reqId) => {
    const req = graph.requirements.find((item) => item.id === reqId)
    if (!req) return true
    return req.status !== 'verified' && req.status !== 'tested' && req.status !== 'implemented'
  })
  return {
    nodeId,
    direct,
    transitive,
    requirements,
    pendingRequirements
  }
}
