import type {
  CodeGraph,
  CodeGraphClass,
  CodeGraphChangeKind,
  CodeGraphEntryKind,
  CodeGraphEntryPoint,
  CodeGraphImpactTarget,
  CodeGraphMethod,
  CodeGraphWhatIf,
  CodeLanguage
} from './types.ts'

export interface StructureFile {
  path: string
  language: CodeLanguage
  content: string
}

export interface StructureAnalysis {
  classes: CodeGraphClass[]
  methods: CodeGraphMethod[]
  entryPoints: CodeGraphEntryPoint[]
}

interface RawCall {
  name: string
  receiver?: string
  isNew?: boolean
}

interface RawRoute {
  http: string
  path: string
  handler?: string
}

interface RawMethod {
  id?: string
  name: string
  kind: 'method' | 'function' | 'constructor'
  line: number
  className: string | null
  isStatic: boolean
  isAsync: boolean
  visibility: 'public' | 'protected' | 'private' | null
  decorators: string[]
  bodyMasked: string
  bodySource: string
  calls: RawCall[]
  localTypes: Record<string, string>
}

interface RawClass {
  id?: string
  name: string
  kind: CodeGraphClass['kind']
  line: number
  isAbstract: boolean
  decorators: string[]
  extendsRaw: string[]
  implementsRaw: string[]
  fieldTypes: Record<string, string>
  methods: RawMethod[]
}

interface ParsedFile {
  path: string
  language: CodeLanguage
  classes: RawClass[]
  functions: RawMethod[]
  source?: string
}

interface ParamInfo {
  localTypes: Record<string, string>
  promoted: Record<string, string>
}

const MAX_RAW_CALLS = 80
const MAX_CALLS_PER_METHOD = 32

const JS_KEYWORDS = new Set(
  `if else for while do switch case default break continue return throw try catch finally
  new delete typeof instanceof in of await yield function class extends super this import
  export with debugger void async static get set constructor true false null undefined`
    .split(/\s+/)
    .filter(Boolean)
)

const PY_KEYWORDS = new Set(
  `if elif else for while def class return yield import from as pass break continue try except
  finally with lambda raise assert global nonlocal del in is not and or None True False async
  await self cls super match case`
    .split(/\s+/)
    .filter(Boolean)
)

const JAVA_KEYWORDS = new Set(
  `if else for while do switch case default break continue return throw throws try catch finally
  new class interface enum record extends implements import package public private protected static
  final abstract synchronized native volatile transient strictfp super this instanceof void true
  false null assert`
    .split(/\s+/)
    .filter(Boolean)
)

const IGNORED_RECEIVERS = new Set(
  `console window document JSON Math Object Array Promise process Date Number String Boolean Map Set
  WeakMap WeakSet Reflect globalThis System out err app router server api fastify koa routes http
  https express axios fetch logger log req res request response next`
    .split(/\s+/)
    .filter(Boolean)
)

const WRAPPER_TYPES = new Set(
  `String Integer Long Boolean Double Float Void Object List Map Set Array Promise Observable Optional
  Record Partial Readonly Date Number Error Response Request NextFunction Any Unknown Collection
  Iterable Iterator Function Class Math System`
    .split(/\s+/)
    .filter(Boolean)
)

function makeLineAt(source: string): (index: number) => number {
  const starts = [0]
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === '\n') starts.push(i + 1)
  }
  return (index: number): number => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const mid = Math.floor((low + high + 1) / 2)
      if (starts[mid] <= index) low = mid
      else high = mid - 1
    }
    return low + 1
  }
}

function maskSource(source: string, language: CodeLanguage | 'typescript', maskStrings: boolean): string {
  const out = source.split('')
  const len = source.length
  const blank = (from: number, to: number): void => {
    for (let i = from; i < to && i < len; i += 1) {
      if (out[i] !== '\n' && out[i] !== '\r') out[i] = ' '
    }
  }
  let i = 0
  while (i < len) {
    const ch = source[i]
    const next = source[i + 1]
    if (language === 'python' && ch === '#') {
      let j = i
      while (j < len && source[j] !== '\n') {
        out[j] = ' '
        j += 1
      }
      i = j
      continue
    }
    if (language !== 'python' && ch === '/' && next === '/') {
      let j = i
      while (j < len && source[j] !== '\n') {
        out[j] = ' '
        j += 1
      }
      i = j
      continue
    }
    if (language !== 'python' && ch === '/' && next === '*') {
      out[i] = ' '
      out[i + 1] = ' '
      let j = i + 2
      while (j < len && !(source[j] === '*' && source[j + 1] === '/')) {
        if (out[j] !== '\n' && out[j] !== '\r') out[j] = ' '
        j += 1
      }
      if (j < len) {
        out[j] = ' '
        if (j + 1 < len) out[j + 1] = ' '
        j += 2
      }
      i = j
      continue
    }
    if (language === 'python') {
      const triple = source.startsWith('"""', i) ? '"""' : source.startsWith("'''", i) ? "'''" : null
      if (triple) {
        if (maskStrings) blank(i, i + 3)
        let j = i + 3
        while (j < len && !source.startsWith(triple, j)) {
          if (maskStrings && out[j] !== '\n' && out[j] !== '\r') out[j] = ' '
          j += 1
        }
        if (j < len) {
          if (maskStrings) blank(j, j + 3)
          j += 3
        }
        i = j
        continue
      }
    }
    if (ch === '"' || ch === "'" || (language !== 'python' && ch === '`')) {
      const quote = ch
      if (maskStrings) out[i] = ' '
      let j = i + 1
      while (j < len) {
        const current = source[j]
        if (current === '\\') {
          if (maskStrings) blank(j, j + 2)
          j += 2
          continue
        }
        if (current === quote) {
          if (maskStrings) out[j] = ' '
          j += 1
          break
        }
        if (maskStrings && current !== '\n' && current !== '\r') out[j] = ' '
        j += 1
      }
      i = j
      continue
    }
    i += 1
  }
  return out.join('')
}

function maskAnnotations(source: string): string {
  const chars = source.split('')
  const len = source.length
  let i = 0
  while (i < len) {
    if (source[i] === '@' && /[A-Za-z_]/.test(source[i + 1] ?? '')) {
      if (source.startsWith('interface', i + 1)) {
        i += 1
        continue
      }
      let j = i + 1
      while (j < len && /[\w.]/.test(source[j])) j += 1
      let k = j
      while (k < len && (source[k] === ' ' || source[k] === '\t')) k += 1
      let end = j
      if (source[k] === '(') {
        let depth = 0
        let p = k
        while (p < len) {
          if (source[p] === '(') depth += 1
          else if (source[p] === ')') {
            depth -= 1
            if (depth === 0) {
              p += 1
              break
            }
          }
          p += 1
        }
        end = p
      }
      for (let q = i; q < end && q < len; q += 1) {
        if (chars[q] !== '\n' && chars[q] !== '\r') chars[q] = ' '
      }
      i = end
      continue
    }
    i += 1
  }
  return chars.join('')
}

function findMatching(masked: string, openIndex: number, open = '{', close = '}'): number {
  if (masked[openIndex] !== open) return -1
  let depth = 0
  for (let i = openIndex; i < masked.length; i += 1) {
    const ch = masked[i]
    if (ch === open) depth += 1
    else if (ch === close) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function parenBalance(text: string): number {
  let balance = 0
  for (const ch of text) {
    if (ch === '(') balance += 1
    else if (ch === ')') balance -= 1
  }
  return balance
}

function decoratorsFor(content: string, absIndex: number): string[] {
  const found: string[] = []
  const lineStart = content.lastIndexOf('\n', Math.max(0, absIndex - 1)) + 1
  const prefix = content.slice(lineStart, absIndex)
  for (const match of prefix.matchAll(/@[A-Za-z_$][\w$.]*(?:\s*\([^)]*\))?/g)) {
    found.push(match[0].trim())
  }
  const above: string[] = []
  let cursor = lineStart - 1
  while (cursor >= 0) {
    const prevStart = content.lastIndexOf('\n', cursor - 1) + 1
    const line = content.slice(prevStart, cursor + 1).replace(/\r/g, '')
    const trimmed = line.trim()
    if (!trimmed) break
    if (trimmed.startsWith('@')) {
      above.unshift(trimmed)
      cursor = prevStart - 1
      continue
    }
    const continuation =
      /^\)/.test(trimmed) ||
      /^["'`]/.test(trimmed) ||
      /^[A-Za-z_]\w*\s*=/.test(trimmed) ||
      /,$/.test(trimmed) ||
      /^[\]}],?$/.test(trimmed)
    if (continuation && !trimmed.startsWith('}')) {
      above.unshift(trimmed)
      cursor = prevStart - 1
      continue
    }
    break
  }
  found.push(...above)
  return [...new Set(found.map((item) => item.trim()).filter(Boolean))]
}

function splitTopLevel(text: string, sep = ','): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '<' || ch === '(' || ch === '[' || ch === '{') depth += 1
    else if (ch === '>' || ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1)
    else if (ch === sep && depth === 0) {
      parts.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(text.slice(start).trim())
  return parts.filter(Boolean)
}

function stripGenerics(text: string): string {
  let out = ''
  let depth = 0
  for (const ch of text) {
    if (ch === '<') depth += 1
    else if (ch === '>') depth = Math.max(0, depth - 1)
    else if (depth === 0) out += ch
  }
  return out
}

function simpleClassName(raw: string): string {
  const clean = stripGenerics(raw).replace(/\[[^\]]*\]/g, '').split('.').pop()?.trim() ?? ''
  const match = clean.match(/^[A-Za-z_$][\w$]*/)
  return match ? match[0] : ''
}

function parseRefList(text: string): string[] {
  const stripped = stripGenerics(text)
  return splitTopLevel(stripped)
    .map((part) => part.trim())
    .filter((part) => part && part !== 'object')
}

function primaryTypeName(typeText: string): string | null {
  const tokens = typeText
    .replace(/[<>\[\]?,()]/g, ' ')
    .split(/\s+/)
    .map((token) => token.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean)
  const candidates = tokens.filter(
    (token) => /^[A-Z][A-Za-z0-9_$]*$/.test(token) && !WRAPPER_TYPES.has(token)
  )
  return candidates.length ? candidates[candidates.length - 1] : null
}

function parseJsParams(params: string): ParamInfo {
  const localTypes: Record<string, string> = {}
  const promoted: Record<string, string> = {}
  for (const segment of splitTopLevel(params)) {
    let clean = segment
      .replace(/^@[A-Za-z_$][\w$.]*(?:\([^)]*\))?\s*/g, '')
      .replace(/^(?:public|private|protected|readonly|override)\s+/g, '')
      .trim()
    if (!clean || clean.startsWith('...') || clean.startsWith('{') || clean.startsWith('[')) continue
    const isPromoted = /(?:^|\s)(?:public|private|protected|readonly)\s/.test(segment)
    const withoutDefault = clean.replace(/\s*=\s*[\s\S]*$/, '')
    const match = withoutDefault.match(/^([A-Za-z_$][\w$]*)\s*\??(?:\s*:\s*([\s\S]+))?$/)
    if (!match) continue
    const type = match[2] ? primaryTypeName(match[2]) : null
    if (!type) continue
    localTypes[match[1]] = type
    if (isPromoted) promoted[match[1]] = type
  }
  return { localTypes, promoted }
}

function parsePythonParams(params: string): ParamInfo {
  const localTypes: Record<string, string> = {}
  for (const segment of splitTopLevel(params)) {
    const clean = segment.replace(/^\*{0,2}\s*/, '')
    if (!clean || clean.startsWith('self') || clean.startsWith('cls')) continue
    const withoutDefault = clean.replace(/\s*=\s*[\s\S]*$/, '')
    const match = withoutDefault.match(/^([A-Za-z_]\w*)\s*(?::\s*([\s\S]+))?$/)
    if (!match || !match[2]) continue
    const type = primaryTypeName(match[2])
    if (type) localTypes[match[1]] = type
  }
  return { localTypes, promoted: {} }
}

function parseJavaParams(params: string): ParamInfo {
  const localTypes: Record<string, string> = {}
  for (const segment of splitTopLevel(params)) {
    const clean = segment
      .replace(/@[A-Za-z_][\w.]*(?:\([^)]*\))?\s*/g, '')
      .replace(/^final\s+/, '')
      .trim()
    if (!clean) continue
    const match = clean.match(/^([\s\S]+?)\s+([A-Za-z_]\w*)\s*$/)
    if (!match) continue
    const type = primaryTypeName(match[1].replace(/\.\.\./g, ''))
    if (type) localTypes[match[2]] = type
  }
  return { localTypes, promoted: {} }
}

function inferLocalTypes(
  bodyMasked: string,
  language: CodeLanguage,
  existing: Record<string, string>
): Record<string, string> {
  const locals: Record<string, string> = { ...existing }
  if (language === 'typescript' || language === 'javascript') {
    const declRe =
      /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*([A-Z][\w$]*))?\s*=\s*(?:new\s+)?([A-Z][\w$]*)\s*\(/g
    let match: RegExpExecArray | null
    while ((match = declRe.exec(bodyMasked))) {
      const type = match[2] ?? match[3]
      if (type && !WRAPPER_TYPES.has(type)) locals[match[1]] = type
    }
  } else if (language === 'python') {
    const assignRe =
      /(?:^|\n)[ \t]*([A-Za-z_]\w*)\s*(?::\s*([A-Z]\w*))?\s*=\s*([A-Z]\w*)\s*\(/g
    let match: RegExpExecArray | null
    while ((match = assignRe.exec(bodyMasked))) {
      const type = match[2] ?? match[3]
      if (type && !WRAPPER_TYPES.has(type)) locals[match[1]] = type
    }
  } else if (language === 'java') {
    const declRe = /(?:^|[;{}\n])[ \t]*(?:final\s+)?([A-Z]\w*)\s+([A-Za-z_]\w*)\s*=/g
    let match: RegExpExecArray | null
    while ((match = declRe.exec(bodyMasked))) {
      if (!WRAPPER_TYPES.has(match[1])) locals[match[2]] = match[1]
    }
  }
  return locals
}

function extractRawCalls(bodyMasked: string, language: CodeLanguage): RawCall[] {
  if (!bodyMasked.trim()) return []
  const jsLike = language === 'typescript' || language === 'javascript'
  const id = jsLike ? '[A-Za-z_$][\\w$]*' : '[A-Za-z_]\\w*'
  const keywords = jsLike ? JS_KEYWORDS : language === 'python' ? PY_KEYWORDS : JAVA_KEYWORDS
  const calls: RawCall[] = []
  const seen = new Set<string>()
  const push = (call: RawCall): void => {
    if (!call.name || keywords.has(call.name)) return
    if (calls.length >= MAX_RAW_CALLS) return
    const key = `${call.receiver ?? ''}.${call.name}:${call.isNew ? 'new' : 'call'}`
    if (seen.has(key)) return
    seen.add(key)
    calls.push(call)
  }

  const newRe = new RegExp(`(?:^|[^A-Za-z0-9_$])new\\s+(${id})\\s*\\(`, 'g')
  let match: RegExpExecArray | null
  while ((match = newRe.exec(bodyMasked))) {
    push({ name: match[1], isNew: true })
  }

  const dotRe = new RegExp(
    `(?:^|[^A-Za-z0-9_$])(${id})\\s*\\.\\s*(${id})\\s*\\(`,
    'g'
  )
  while ((match = dotRe.exec(bodyMasked))) {
    const receiver = match[1]
    const name = match[2]
    if (IGNORED_RECEIVERS.has(receiver) && !jsLike) continue
    if (jsLike && IGNORED_RECEIVERS.has(receiver) && receiver !== 'self' && receiver !== 'this') {
      continue
    }
    push({ receiver, name })
  }

  const bareRe = new RegExp(`(?:^|[^A-Za-z0-9_$.])(${id})\\s*\\(`, 'g')
  while ((match = bareRe.exec(bodyMasked))) {
    const name = match[1]
    const nameIndex = match.index + match[0].indexOf(name)
    const before = bodyMasked.slice(Math.max(0, nameIndex - 10), nameIndex)
    if (/\b(?:new|function|def|class)\s+$/.test(before)) continue
    push({ name })
  }
  return calls
}

function makeRawMethod(args: {
  name: string
  kind: RawMethod['kind']
  line: number
  className: string | null
  isStatic: boolean
  isAsync: boolean
  visibility: RawMethod['visibility']
  decorators: string[]
  bodyMasked: string
  bodySource: string
  localTypes: Record<string, string>
  language: CodeLanguage
}): RawMethod {
  const localTypes = inferLocalTypes(args.bodyMasked, args.language, args.localTypes)
  return {
    name: args.name,
    kind: args.kind,
    line: args.line,
    className: args.className,
    isStatic: args.isStatic,
    isAsync: args.isAsync,
    visibility: args.visibility,
    decorators: args.decorators,
    bodyMasked: args.bodyMasked,
    bodySource: args.bodySource,
    calls: extractRawCalls(args.bodyMasked, args.language),
    localTypes
  }
}

function visibilityFromMods(mods: string): RawMethod['visibility'] {
  if (/\bprivate\b/.test(mods)) return 'private'
  if (/\bprotected\b/.test(mods)) return 'protected'
  if (/\bpublic\b/.test(mods)) return 'public'
  return null
}

function parseHeritageJs(text: string, kind: RawClass['kind']): { extendsRaw: string[]; implementsRaw: string[] } {
  if (kind === 'interface') {
    const ext = text.match(/\bextends\b([\s\S]*)$/)
    return { extendsRaw: ext ? parseRefList(ext[1]) : [], implementsRaw: [] }
  }
  const ext = text.match(/\bextends\b([\s\S]*?)(?=\bimplements\b|$)/)
  const imp = text.match(/\bimplements\b([\s\S]*)$/)
  return {
    extendsRaw: ext ? parseRefList(ext[1]) : [],
    implementsRaw: imp ? parseRefList(imp[1]) : []
  }
}

function extractJsClassMethods(
  content: string,
  masked: string,
  commentMasked: string,
  start: number,
  end: number,
  className: string,
  kind: RawClass['kind'],
  lineAt: (index: number) => number,
  fieldTypes: Record<string, string>
): RawMethod[] {
  const bodyMasked = masked.slice(start, end)
  const methods: RawMethod[] = []
  const ranges: Array<[number, number]> = []

  const isConsumed = (abs: number): boolean => ranges.some(([from, to]) => abs > from && abs < to)

  const blockRe =
    /(^|\n|;|\})\s*((?:(?:public|private|protected|static|async|abstract|readonly|override|declare|get|set)\s+)*)(?:\*\s*)?([A-Za-z_$][\w$]*)\s*(?:<[^>\n]*>)?\s*\(([^)\n]*)\)\s*(?::\s*[^={\n;]+?)?\s*\{/g
  let match: RegExpExecArray | null
  while ((match = blockRe.exec(bodyMasked))) {
    const name = match[3]
    if (JS_KEYWORDS.has(name) && name !== 'constructor') continue
    const afterBoundary = match[0].slice(match[1]?.length ?? 0)
    const lead = afterBoundary.length - afterBoundary.trimStart().length
    const declAbs = start + match.index + (match[1]?.length ?? 0) + lead
    if (isConsumed(declAbs)) continue
    const openAbs = start + match.index + match[0].length - 1
    const closeAbs = findMatching(masked, openAbs)
    if (closeAbs < 0) continue
    if (isConsumed(openAbs)) continue
    ranges.push([declAbs, closeAbs])
    const mods = match[2] ?? ''
    const params = match[4] ?? ''
    const paramInfo = parseJsParams(params)
    const raw = makeRawMethod({
      name,
      kind: name === 'constructor' ? 'constructor' : 'method',
      line: lineAt(declAbs),
      className,
      isStatic: /\bstatic\b/.test(mods),
      isAsync: /\basync\b/.test(mods),
      visibility: visibilityFromMods(mods),
      decorators: decoratorsFor(content, declAbs),
      bodyMasked: masked.slice(openAbs + 1, closeAbs),
      bodySource: commentMasked.slice(openAbs + 1, closeAbs),
      localTypes: paramInfo.localTypes,
      language: 'typescript'
    })
    if (name === 'constructor') {
      Object.assign(fieldTypes, paramInfo.promoted)
    }
    for (const assign of raw.bodyMasked.matchAll(/\bthis\.([A-Za-z_$][\w$]*)\s*=\s*new\s+([A-Z][\w$]*)/g)) {
      fieldTypes[assign[1]] = assign[2]
    }
    for (const assign of raw.bodyMasked.matchAll(/\bthis\.([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\b/g)) {
      const type = raw.localTypes[assign[2]]
      if (type && !fieldTypes[assign[1]]) fieldTypes[assign[1]] = type
    }
    methods.push(raw)
  }

  const arrowRe =
    /(^|\n)\s*((?:(?:public|private|protected|static|async|readonly|override)\s+)*)([A-Za-z_$][\w$]*)\s*(?::\s*[^=\n]+)?=\s*(async\s+)?(?:\(([^)\n]*)\)|([A-Za-z_$][\w$]*))\s*(?::\s*[^=\n]+)?=>\s*/g
  while ((match = arrowRe.exec(bodyMasked))) {
    const name = match[3]
    if (JS_KEYWORDS.has(name)) continue
    const afterBoundary = match[0].slice(match[1]?.length ?? 0)
    const lead = afterBoundary.length - afterBoundary.trimStart().length
    const declAbs = start + match.index + (match[1]?.length ?? 0) + lead
    if (isConsumed(declAbs)) continue
    const arrowEnd = start + match.index + match[0].length
    let bodyMaskedText = ''
    let bodySourceText = ''
    let closeAbs = arrowEnd
    if (masked[arrowEnd] === '{') {
      closeAbs = findMatching(masked, arrowEnd)
      if (closeAbs < 0) continue
      bodyMaskedText = masked.slice(arrowEnd + 1, closeAbs)
      bodySourceText = commentMasked.slice(arrowEnd + 1, closeAbs)
    } else {
      let p = arrowEnd
      let depth = 0
      while (p < masked.length) {
        const ch = masked[p]
        if (ch === '(' || ch === '[' || ch === '{') depth += 1
        else if (ch === ')' || ch === ']' || ch === '}') {
          if (depth === 0) break
          depth -= 1
        } else if ((ch === '\n' || ch === ';') && depth === 0) {
          break
        }
        p += 1
      }
      closeAbs = p
      bodyMaskedText = masked.slice(arrowEnd, p)
      bodySourceText = commentMasked.slice(arrowEnd, p)
    }
    ranges.push([declAbs, closeAbs])
    const mods = match[2] ?? ''
    const params = match[5] ?? match[6] ?? ''
    const paramInfo = parseJsParams(params)
    const raw = makeRawMethod({
      name,
      kind: 'method',
      line: lineAt(declAbs),
      className,
      isStatic: /\bstatic\b/.test(mods),
      isAsync: /\basync\b/.test(mods) || Boolean(match[4]),
      visibility: visibilityFromMods(mods),
      decorators: decoratorsFor(content, declAbs),
      bodyMasked: bodyMaskedText,
      bodySource: bodySourceText,
      localTypes: paramInfo.localTypes,
      language: 'typescript'
    })
    for (const assign of raw.bodyMasked.matchAll(/\bthis\.([A-Za-z_$][\w$]*)\s*=\s*new\s+([A-Z][\w$]*)/g)) {
      fieldTypes[assign[1]] = assign[2]
    }
    methods.push(raw)
  }

  if (kind === 'interface') {
    const sigRe =
      /(^|\n)\s*((?:(?:readonly|static)\s+)*)([A-Za-z_$][\w$]*)\s*(?:<[^>\n]*>)?\s*\(([^)\n]*)\)\s*(?::\s*[^;\n{}=]+)?\s*;?/g
    while ((match = sigRe.exec(bodyMasked))) {
      const name = match[3]
      if (JS_KEYWORDS.has(name)) continue
      const afterBoundary = match[0].slice(match[1]?.length ?? 0)
      const lead = afterBoundary.length - afterBoundary.trimStart().length
      const declAbs = start + match.index + (match[1]?.length ?? 0) + lead
      if (isConsumed(declAbs)) continue
      ranges.push([declAbs, declAbs + 1])
      const paramInfo = parseJsParams(match[4] ?? '')
      methods.push(
        makeRawMethod({
          name,
          kind: 'method',
          line: lineAt(declAbs),
          className,
          isStatic: /\bstatic\b/.test(match[2] ?? ''),
          isAsync: false,
          visibility: null,
          decorators: decoratorsFor(content, declAbs),
          bodyMasked: '',
          bodySource: '',
          localTypes: paramInfo.localTypes,
          language: 'typescript'
        })
      )
    }
  }
  methods.sort((a, b) => a.line - b.line)
  return methods
}

function parseJsFile(file: StructureFile): ParsedFile {
  const content = file.content
  const masked = maskSource(content, file.language, true)
  const commentMasked = maskSource(content, file.language, false)
  const lineAt = makeLineAt(content)
  const classes: RawClass[] = []
  const functions: RawMethod[] = []
  const classRanges: Array<[number, number]> = []

  const classRe =
    /(?:^|\n)[ \t]*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(class|interface|enum)\s+([A-Za-z_$][\w$]*)/g
  let match: RegExpExecArray | null
  while ((match = classRe.exec(masked))) {
    const keyword = match[1]
    const declIndex = match.index + match[0].indexOf(keyword)
    if (classRanges.some(([from, to]) => declIndex > from && declIndex < to)) continue
    const open = masked.indexOf('{', match.index + match[0].length)
    if (open < 0) continue
    const close = findMatching(masked, open)
    if (close < 0) continue
    classRanges.push([open, close])
    const kind: RawClass['kind'] =
      keyword === 'interface' ? 'interface' : keyword === 'enum' ? 'enum' : 'class'
    const heritage = masked.slice(match.index + match[0].length, open)
    const { extendsRaw, implementsRaw } = parseHeritageJs(heritage, kind)
    const name = match[2]
    const fieldTypes: Record<string, string> = {}
    const rawClass: RawClass = {
      name,
      kind,
      line: lineAt(declIndex),
      isAbstract: /abstract\s+class/.test(match[0]),
      decorators: decoratorsFor(content, declIndex),
      extendsRaw,
      implementsRaw,
      fieldTypes,
      methods: []
    }
    if (kind !== 'enum') {
      rawClass.methods = extractJsClassMethods(
        content,
        masked,
        commentMasked,
        open + 1,
        close,
        name,
        kind,
        lineAt,
        fieldTypes
      )
    }
    const bodyMasked = masked.slice(open + 1, close)
    const fieldRe =
      /(?:^|\n)\s*(?:(?:public|private|protected|readonly|static|declare|override)\s+)*([A-Za-z_$][\w$]*)\s*[!?]?\s*:\s*([^;\n=]+?)\s*(?:=|;|\n|$)/g
    let fieldMatch: RegExpExecArray | null
    while ((fieldMatch = fieldRe.exec(bodyMasked))) {
      const fieldName = fieldMatch[1]
      if (JS_KEYWORDS.has(fieldName)) continue
      const type = primaryTypeName(fieldMatch[2])
      if (type) fieldTypes[fieldName] = type
    }
    classes.push(rawClass)
  }

  const fileLocals: Record<string, string> = {}
  const topDeclRe =
    /(?:^|\n)(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*([A-Z][\w$]*))?\s*=\s*(?:new\s+)?([A-Z][\w$]*)\s*\(/g
  while ((match = topDeclRe.exec(masked))) {
    if (classRanges.some(([from, to]) => match!.index > from && match!.index < to)) continue
    const type = match[2] ?? match[3]
    if (type && !WRAPPER_TYPES.has(type)) fileLocals[match[1]] = type
  }

  const functionRanges: Array<[number, number]> = []
  const functionRe =
    /(?:^|\n)[ \t]*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>\n]*>)?\s*\(([^)\n]*)\)\s*(?::\s*[^={\n;]+?)?\s*\{/g
  while ((match = functionRe.exec(masked))) {
    const declIndex = match.index + match[0].indexOf('function')
    if (classRanges.some(([from, to]) => declIndex > from && declIndex < to)) continue
    const openAbs = match.index + match[0].length - 1
    if (functionRanges.some(([from, to]) => declIndex > from && declIndex < to)) continue
    const closeAbs = findMatching(masked, openAbs)
    if (closeAbs < 0) continue
    functionRanges.push([declIndex, closeAbs])
    const paramInfo = parseJsParams(match[2] ?? '')
    functions.push(
      makeRawMethod({
        name: match[1],
        kind: 'function',
        line: lineAt(declIndex),
        className: null,
        isStatic: false,
        isAsync: /\basync\s+function/.test(match[0]),
        visibility: null,
        decorators: decoratorsFor(content, declIndex),
        bodyMasked: masked.slice(openAbs + 1, closeAbs),
        bodySource: commentMasked.slice(openAbs + 1, closeAbs),
        localTypes: { ...fileLocals, ...paramInfo.localTypes },
        language: file.language
      })
    )
  }

  const arrowRe =
    /(?:^|\n)[ \t]*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*[^=\n]+)?=\s*(async\s+)?(?:\(([^)\n]*)\)|([A-Za-z_$][\w$]*))\s*(?::\s*[^=\n]+)?=>\s*/g
  while ((match = arrowRe.exec(masked))) {
    const declIndex = match.index + match[0].search(/\S/)
    if (classRanges.some(([from, to]) => declIndex > from && declIndex < to)) continue
    if (functionRanges.some(([from, to]) => declIndex > from && declIndex < to)) continue
    const arrowEnd = match.index + match[0].length
    let bodyMaskedText = ''
    let bodySourceText = ''
    let closeAbs = arrowEnd
    if (masked[arrowEnd] === '{') {
      closeAbs = findMatching(masked, arrowEnd)
      if (closeAbs < 0) continue
      bodyMaskedText = masked.slice(arrowEnd + 1, closeAbs)
      bodySourceText = commentMasked.slice(arrowEnd + 1, closeAbs)
    } else {
      let p = arrowEnd
      let depth = 0
      while (p < masked.length) {
        const ch = masked[p]
        if (ch === '(' || ch === '[' || ch === '{') depth += 1
        else if (ch === ')' || ch === ']' || ch === '}') {
          if (depth === 0) break
          depth -= 1
        } else if ((ch === '\n' || ch === ';') && depth === 0) {
          break
        }
        p += 1
      }
      closeAbs = p
      bodyMaskedText = masked.slice(arrowEnd, p)
      bodySourceText = commentMasked.slice(arrowEnd, p)
    }
    functionRanges.push([declIndex, closeAbs])
    const paramInfo = parseJsParams(match[3] ?? match[4] ?? '')
    functions.push(
      makeRawMethod({
        name: match[1],
        kind: 'function',
        line: lineAt(declIndex),
        className: null,
        isStatic: false,
        isAsync: Boolean(match[2]),
        visibility: null,
        decorators: decoratorsFor(content, declIndex),
        bodyMasked: bodyMaskedText,
        bodySource: bodySourceText,
        localTypes: { ...fileLocals, ...paramInfo.localTypes },
        language: file.language
      })
    )
  }

  return { path: file.path, language: file.language, classes, functions }
}

function indentOf(text: string): number {
  const match = text.match(/^[ \t]*/)
  return match ? match[0].length : 0
}

function pythonBodyEnd(lines: string[], startLine: number, ownerIndent: number): number {
  let end = startLine + 1
  while (end < lines.length) {
    const text = lines[end]
    if (!text.trim()) {
      end += 1
      continue
    }
    if (indentOf(text) <= ownerIndent) break
    end += 1
  }
  return end
}

function parsePythonFunction(args: {
  content: string
  maskedLines: string[]
  commentLines: string[]
  lineStarts: number[]
  rawLine: string
  lineIndex: number
  ownerIndent: number
  className: string | null
  endLine: number
  kind: RawMethod['kind']
  lineAt: (index: number) => number
}): RawMethod | null {
  const match = args.rawLine.match(/^(\s*)(async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/)
  if (!match) return null
  const name = match[3]
  if (PY_KEYWORDS.has(name) && name !== '__init__') return null
  const indent = args.ownerIndent
  let bodyEnd = args.lineIndex + 1
  while (bodyEnd < args.endLine) {
    const text = args.maskedLines[bodyEnd]
    if (!text.trim()) {
      bodyEnd += 1
      continue
    }
    if (indentOf(text) <= indent) break
    bodyEnd += 1
  }
  const bodyMasked = args.maskedLines.slice(args.lineIndex + 1, bodyEnd).join('\n')
  const bodySource = args.commentLines.slice(args.lineIndex + 1, bodyEnd).join('\n')
  const defIndex = args.lineStarts[args.lineIndex] + args.rawLine.indexOf('def')
  const decorators = decoratorsFor(args.content, defIndex)
  const paramInfo = parsePythonParams(match[4] ?? '')
  const isStatic = decorators.some((item) => /@staticmethod\b/.test(item))
  const visibility: RawMethod['visibility'] =
    name.startsWith('__') && name !== '__init__'
      ? 'private'
      : name.startsWith('_') && name !== '__init__'
        ? 'protected'
        : null
  return makeRawMethod({
    name,
    kind: name === '__init__' && args.className ? 'constructor' : args.kind,
    line: args.lineAt(defIndex),
    className: args.className,
    isStatic,
    isAsync: Boolean(match[2]),
    visibility,
    decorators,
    bodyMasked,
    bodySource,
    localTypes: paramInfo.localTypes,
    language: 'python'
  })
}

function parsePythonFile(file: StructureFile): ParsedFile {
  const content = file.content
  const masked = maskSource(content, 'python', true)
  const commentMasked = maskSource(content, 'python', false)
  const maskedLines = masked.split(/\r?\n/)
  const commentLines = commentMasked.split(/\r?\n/)
  const rawLines = content.split(/\r?\n/)
  const lineStarts: number[] = []
  {
    let offset = 0
    for (const line of rawLines) {
      lineStarts.push(offset)
      offset += line.length + 1
    }
  }
  const lineAt = makeLineAt(content)
  const classes: RawClass[] = []
  const functions: RawMethod[] = []
  const classLineRanges: Array<[number, number]> = []

  for (let i = 0; i < rawLines.length; i += 1) {
    const maskedLine = maskedLines[i] ?? ''
    const classMatch = maskedLine.match(/^(\s*)class\s+([A-Za-z_]\w*)\s*(?:\(([^)]*)\))?\s*:/)
    if (!classMatch) continue
    if (classLineRanges.some(([from, to]) => i >= from && i < to)) continue
    const classIndent = indentOf(maskedLine)
    const endLine = pythonBodyEnd(maskedLines, i, classIndent)
    classLineRanges.push([i, endLine])
    const basesRaw = classMatch[3] ?? ''
    const extendsRaw = splitTopLevel(basesRaw)
      .map((part) => part.trim())
      .filter((part) => part && !part.includes('=') && part !== 'object')
    const rawClass: RawClass = {
      name: classMatch[2],
      kind: 'class',
      line: i + 1,
      isAbstract: false,
      decorators: decoratorsFor(content, lineStarts[i] + rawLines[i].indexOf('class')),
      extendsRaw,
      implementsRaw: [],
      fieldTypes: {},
      methods: []
    }
    let bodyBaseIndent = Infinity
    for (let k = i + 1; k < endLine; k += 1) {
      const text = maskedLines[k] ?? ''
      if (!text.trim()) continue
      const ind = indentOf(text)
      if (ind > classIndent) bodyBaseIndent = Math.min(bodyBaseIndent, ind)
    }
    if (!Number.isFinite(bodyBaseIndent)) bodyBaseIndent = classIndent + 4
    let k = i + 1
    while (k < endLine) {
      const text = maskedLines[k] ?? ''
      if (!text.trim()) {
        k += 1
        continue
      }
      const ind = indentOf(text)
      if (ind < bodyBaseIndent) break
      const defMatch = text.match(/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/)
      if (ind === bodyBaseIndent && defMatch) {
        const method = parsePythonFunction({
          content,
          maskedLines,
          commentLines,
          lineStarts,
          rawLine: rawLines[k] ?? '',
          lineIndex: k,
          ownerIndent: ind,
          className: rawClass.name,
          endLine,
          kind: 'method',
          lineAt
        })
        if (method) {
          if (method.name === '__init__') {
            for (const assign of method.bodyMasked.matchAll(/self\.([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)/g)) {
              const type = method.localTypes[assign[2]]
              if (type) rawClass.fieldTypes[assign[1]] = type
            }
          }
          for (const assign of method.bodyMasked.matchAll(
            /self\.([A-Za-z_]\w*)\s*(?::\s*([A-Z]\w*))?\s*=\s*(?::\s*)?([A-Z]\w*)\s*\(/g
          )) {
            const type = assign[2] ?? assign[3]
            if (type && !WRAPPER_TYPES.has(type)) rawClass.fieldTypes[assign[1]] = type
          }
          for (const assign of method.bodyMasked.matchAll(
            /self\.([A-Za-z_]\w*)\s*:\s*([A-Z]\w*)/g
          )) {
            if (!WRAPPER_TYPES.has(assign[2])) rawClass.fieldTypes[assign[1]] = assign[2]
          }
          rawClass.methods.push(method)
        }
        k = pythonBodyEnd(maskedLines, k, ind)
        continue
      }
      k += 1
    }
    for (let k = i + 1; k < endLine; k += 1) {
      const text = maskedLines[k] ?? ''
      const fieldMatch = text.match(/^\s*([A-Za-z_]\w*)\s*:\s*([A-Z]\w*)/)
      if (!fieldMatch) continue
      const ind = indentOf(text)
      if (ind !== bodyBaseIndent) continue
      if (!WRAPPER_TYPES.has(fieldMatch[2])) rawClass.fieldTypes[fieldMatch[1]] = fieldMatch[2]
    }
    classes.push(rawClass)
  }

  for (let i = 0; i < rawLines.length; i += 1) {
    const maskedLine = maskedLines[i] ?? ''
    if (indentOf(maskedLine) !== 0) continue
    if (!/^\s*(?:async\s+)?def\s+[A-Za-z_]\w*\s*\(/.test(maskedLine)) continue
    if (classLineRanges.some(([from, to]) => i >= from && i < to)) continue
    const endLine = pythonBodyEnd(maskedLines, i, 0)
    const fn = parsePythonFunction({
      content,
      maskedLines,
      commentLines,
      lineStarts,
      rawLine: rawLines[i] ?? '',
      lineIndex: i,
      ownerIndent: 0,
      className: null,
      endLine,
      kind: 'function',
      lineAt
    })
    if (fn) functions.push(fn)
  }

  return { path: file.path, language: 'python', classes, functions }
}

function extractJavaMethods(args: {
  content: string
  masked: string
  javaCode: string
  commentMasked: string
  start: number
  end: number
  className: string
  kind: RawClass['kind']
  isAbstract: boolean
  lineAt: (index: number) => number
  fieldTypes: Record<string, string>
}): RawMethod[] {
  const { content, masked, javaCode, commentMasked, start, end, className, lineAt, fieldTypes } = args
  const bodyJava = javaCode.slice(start, end)
  const methods: RawMethod[] = []
  const ranges: Array<[number, number]> = []
  const isConsumed = (abs: number): boolean => ranges.some(([from, to]) => abs > from && abs < to)

  interface Candidate {
    sortAt: number
    openAt: number
    mods: string
    name: string
    params: string
    isCtor: boolean
    returnType: string
  }
  const candidates: Candidate[] = []
  const methodRe =
    /(^|\n)[ \t]*((?:(?:public|protected|private|static|final|abstract|synchronized|native|default|strictfp)\s+)*)(?:<[^>\n]+>\s*)?([A-Za-z_][\w$<>\[\], .?]*?)\s+([A-Za-z_][\w$]*)\s*\(([^()\n]*)\)\s*(?:throws\s+[\w.,\s]+)?\s*\{/g
  let match: RegExpExecArray | null
  while ((match = methodRe.exec(bodyJava))) {
    const returnType = match[3].trim()
    const name = match[4]
    if (JAVA_KEYWORDS.has(returnType) || JAVA_KEYWORDS.has(name)) continue
    if (returnType === 'new' || returnType === 'return' || returnType === 'throw') continue
    candidates.push({
      sortAt: start + match.index,
      openAt: start + match.index + match[0].length - 1,
      mods: match[2] ?? '',
      name,
      params: match[5] ?? '',
      isCtor: false,
      returnType
    })
  }
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const ctorRe = new RegExp(
    `(^|\\n)[ \\t]*((?:(?:public|protected|private)\\s+)*)${escaped}\\s*\\(([^()\\n]*)\\)\\s*(?:throws\\s+[\\w.,\\s]+)?\\s*\\{`,
    'g'
  )
  while ((match = ctorRe.exec(bodyJava))) {
    candidates.push({
      sortAt: start + match.index,
      openAt: start + match.index + match[0].length - 1,
      mods: match[2] ?? '',
      name: className,
      params: match[3] ?? '',
      isCtor: true,
      returnType: ''
    })
  }
  candidates.sort((a, b) => a.sortAt - b.sortAt || a.openAt - b.openAt)
  for (const candidate of candidates) {
    if (isConsumed(candidate.openAt)) continue
    const closeAbs = findMatching(masked, candidate.openAt)
    if (closeAbs < 0) continue
    const lineStart =
      content.lastIndexOf('\n', Math.max(0, candidate.openAt - 1)) + 1
    const linePrefix = content.slice(lineStart, candidate.openAt)
    const declIndex = lineStart + (linePrefix.search(/\S/) >= 0 ? linePrefix.search(/\S/) : 0)
    if (isConsumed(declIndex)) continue
    ranges.push([declIndex, closeAbs])
    const paramInfo = parseJavaParams(candidate.params)
    const raw = makeRawMethod({
      name: candidate.name,
      kind: candidate.isCtor ? 'constructor' : 'method',
      line: lineAt(declIndex),
      className,
      isStatic: /\bstatic\b/.test(candidate.mods),
      isAsync: false,
      visibility: visibilityFromMods(candidate.mods),
      decorators: decoratorsFor(content, declIndex),
      bodyMasked: masked.slice(candidate.openAt + 1, closeAbs),
      bodySource: commentMasked.slice(candidate.openAt + 1, closeAbs),
      localTypes: paramInfo.localTypes,
      language: 'java'
    })
    for (const assign of raw.bodyMasked.matchAll(/\bthis\.([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\b/g)) {
      const type = raw.localTypes[assign[2]]
      if (type && !fieldTypes[assign[1]]) fieldTypes[assign[1]] = type
    }
    methods.push(raw)
  }

  if (args.kind === 'interface' || args.isAbstract) {
    const sigRe =
      /(^|\n)[ \t]*((?:(?:public|protected|private|static|final|abstract|default|synchronized)\s+)*)(?:<[^>\n]+>\s*)?([A-Za-z_][\w$<>\[\], .?]*?)\s+([A-Za-z_][\w$]*)\s*\(([^()\n]*)\)\s*(?:throws\s+[\w.,\s]+)?\s*;/g
    while ((match = sigRe.exec(bodyJava))) {
      const returnType = match[3].trim()
      const name = match[4]
      if (JAVA_KEYWORDS.has(returnType) || JAVA_KEYWORDS.has(name)) continue
      if (returnType === 'new' || returnType === 'return' || returnType === 'throw') continue
      const afterBoundary = match[0].slice(match[1]?.length ?? 0)
      const lead = afterBoundary.length - afterBoundary.trimStart().length
      const declIndex = start + match.index + (match[1]?.length ?? 0) + lead
      if (isConsumed(declIndex)) continue
      ranges.push([declIndex, declIndex + 1])
      const paramInfo = parseJavaParams(match[5] ?? '')
      methods.push(
        makeRawMethod({
          name,
          kind: 'method',
          line: lineAt(declIndex),
          className,
          isStatic: /\bstatic\b/.test(match[2] ?? ''),
          isAsync: false,
          visibility: visibilityFromMods(match[2] ?? ''),
          decorators: decoratorsFor(content, declIndex),
          bodyMasked: '',
          bodySource: '',
          localTypes: paramInfo.localTypes,
          language: 'java'
        })
      )
    }
  }

  const fieldRe =
    /(?:^|\n)\s*(?:(?:public|protected|private|static|final|transient|volatile)\s+)+([A-Za-z_][\w$<>\[\], .?]*?)\s+([A-Za-z_]\w*)\s*(?:=|;)/g
  const bodyMasked = javaCode.slice(start, end)
  while ((match = fieldRe.exec(bodyMasked))) {
    const type = primaryTypeName(match[1])
    if (type && !JAVA_KEYWORDS.has(type)) fieldTypes[match[2]] = type
  }

  methods.sort((a, b) => a.line - b.line)
  return methods
}

function parseJavaFile(file: StructureFile): ParsedFile {
  const content = file.content
  const masked = maskSource(content, 'java', true)
  const commentMasked = maskSource(content, 'java', false)
  const javaCode = maskAnnotations(masked)
  const lineAt = makeLineAt(content)
  const classes: RawClass[] = []
  const classRanges: Array<[number, number]> = []

  const classRe =
    /(?:^|\n)[ \t]*(?:(?:public|protected|private|abstract|final|static|sealed|non-sealed|strictfp|open)\s+)*(class|interface|enum|record)\s+([A-Za-z_]\w*)/g
  let match: RegExpExecArray | null
  while ((match = classRe.exec(javaCode))) {
    const keyword = match[1]
    const declIndex = match.index + match[0].indexOf(keyword)
    if (classRanges.some(([from, to]) => declIndex > from && declIndex < to)) continue
    const open = javaCode.indexOf('{', match.index + match[0].length)
    if (open < 0) continue
    const close = findMatching(masked, open)
    if (close < 0) continue
    classRanges.push([open, close])
    const kind: RawClass['kind'] =
      keyword === 'interface' ? 'interface' : keyword === 'enum' ? 'enum' : keyword === 'record' ? 'record' : 'class'
    let heritage = javaCode.slice(match.index + match[0].length, open)
    if (kind === 'record') {
      heritage = heritage.replace(/^\s*\([^)]*\)/, '')
    }
    let extendsRaw: string[] = []
    let implementsRaw: string[] = []
    if (kind === 'interface') {
      const ext = heritage.match(/\bextends\b([\s\S]*)$/)
      extendsRaw = ext ? parseRefList(ext[1]) : []
    } else {
      const ext = heritage.match(/\bextends\b([\s\S]*?)(?=\bimplements\b|$)/)
      const imp = heritage.match(/\bimplements\b([\s\S]*)$/)
      extendsRaw = ext ? parseRefList(ext[1]) : []
      implementsRaw = imp ? parseRefList(imp[1]) : []
    }
    const fieldTypes: Record<string, string> = {}
    const rawClass: RawClass = {
      name: match[2],
      kind,
      line: lineAt(declIndex),
      isAbstract: /\babstract\b/.test(match[0]),
      decorators: decoratorsFor(content, declIndex),
      extendsRaw,
      implementsRaw,
      fieldTypes,
      methods: []
    }
    if (kind !== 'enum') {
      rawClass.methods = extractJavaMethods({
        content,
        masked,
        javaCode,
        commentMasked,
        start: open + 1,
        end: close,
        className: rawClass.name,
        kind,
        isAbstract: rawClass.isAbstract,
        lineAt,
        fieldTypes
      })
    }
    classes.push(rawClass)
  }

  return { path: file.path, language: 'java', classes, functions: [] }
}

function parseStructureFile(file: StructureFile): ParsedFile {
  const parsed =
    file.language === 'python'
      ? parsePythonFile(file)
      : file.language === 'java'
        ? parseJavaFile(file)
        : parseJsFile(file)
  return { ...parsed, source: file.content }
}

function resolveRoutePrefix(decorators: string[], language: CodeLanguage): string {
  if (language === 'python') return ''
  for (const decorator of decorators) {
    if (language === 'java' && /@RequestMapping\b/.test(decorator)) {
      return annotationFirstString(decorator) ?? ''
    }
    if ((language === 'typescript' || language === 'javascript') && /@Controller\b/.test(decorator)) {
      return annotationFirstString(decorator) ?? ''
    }
  }
  return ''
}

function annotationFirstString(text: string): string | null {
  const match = text.match(/["']([^"']*)["']/)
  return match ? match[1] : null
}

function joinRoutePath(prefix: string, path: string): string {
  const cleanPrefix = prefix.trim().replace(/^\/+|\/+$/g, '')
  const cleanPath = path.trim().replace(/^\/+|\/+$/g, '')
  if (cleanPrefix && cleanPath) return `/${cleanPrefix}/${cleanPath}`
  if (cleanPrefix) return `/${cleanPrefix}`
  if (cleanPath) return `/${cleanPath}`
  return '/'
}

function parseEntryDecorators(
  decorators: string[],
  language: CodeLanguage,
  routePrefix: string
): Array<{ kind: CodeGraphEntryKind; detail: string }> {
  const entries: Array<{ kind: CodeGraphEntryKind; detail: string }> = []
  for (const decorator of decorators) {
    if (language === 'python') {
      const route = decorator.match(/@[\w.]+\.(route|get|post|put|patch|delete)\s*\((.*)\)/s)
      if (route) {
        const verb = route[1]
        const args = route[2]
        let http = verb === 'route' ? 'GET' : verb.toUpperCase()
        if (verb === 'route') {
          const methods = args.match(/methods\s*=\s*\[([^\]]+)\]/)
          if (methods) {
            const verbs = [...methods[1].matchAll(/["'](\w+)["']/g)].map((item) => item[1].toUpperCase())
            if (verbs.length) http = verbs.join('|')
          }
        }
        const path = annotationFirstString(args) ?? ''
        entries.push({ kind: 'http', detail: `${http} ${joinRoutePath('', path)}` })
        continue
      }
      const event = decorator.match(/@[\w.]*(?:socket|event|listener|subscribe|task)\w*\s*\(/i)
      if (event) {
        entries.push({ kind: 'event', detail: decorator.replace(/\s+/g, ' ').slice(0, 80) })
      }
      continue
    }
    if (language === 'java') {
      const mapping = decorator.match(/@(Get|Post|Put|Patch|Delete)Mapping\b/)
      if (mapping) {
        const path = annotationFirstString(decorator) ?? ''
        entries.push({
          kind: 'http',
          detail: `${mapping[1].toUpperCase()} ${joinRoutePath(routePrefix, path)}`
        })
        continue
      }
      if (/@RequestMapping\b/.test(decorator)) {
        const method = decorator.match(/RequestMethod\.(\w+)/) ?? decorator.match(/method\s*=\s*(\w+)/)
        const path = annotationFirstString(decorator) ?? ''
        entries.push({
          kind: 'http',
          detail: `${(method?.[1] ?? 'REQUEST').toUpperCase()} ${joinRoutePath(routePrefix, path)}`
        })
        continue
      }
      if (/@Test\b/.test(decorator)) {
        entries.push({ kind: 'test', detail: 'JUnit test' })
        continue
      }
      if (/@(?:EventListener|KafkaListener|RabbitListener|Scheduled|MessageMapping)\b/.test(decorator)) {
        const name = decorator.match(/@(\w+)/)?.[1] ?? 'event'
        entries.push({ kind: 'event', detail: `@${name}` })
      }
      continue
    }
    const nest = decorator.match(/@(Get|Post|Put|Patch|Delete|Head|Options|Request)\(/)
    if (nest) {
      const path = annotationFirstString(decorator) ?? ''
      const http = nest[1].toUpperCase()
      entries.push({
        kind: 'http',
        detail: `${http} ${joinRoutePath(routePrefix, path)}`
      })
    }
  }
  return entries
}

function parseJsRoutes(bodySource: string, language: CodeLanguage): RawRoute[] {
  if (language !== 'typescript' && language !== 'javascript') return []
  const routes: RawRoute[] = []
  const seen = new Set<string>()
  const routeRe =
    /\b([A-Za-z_$][\w$]*)\s*\.\s*(get|post|put|patch|delete|all|use)\s*\(\s*(['"`])([^'"`]+)\3\s*(?:,\s*([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)?))?/g
  let match: RegExpExecArray | null
  while ((match = routeRe.exec(bodySource))) {
    const receiver = match[1]
    if (!/^(app|router|server|api|fastify|koa|routes|http|https|gateway)$/i.test(receiver)) continue
    const path = match[4]
    if (!path.startsWith('/')) continue
    const http = match[2].toUpperCase()
    const handler = match[5]?.replace(/\s+/g, '') || undefined
    const key = `${http} ${path} ${handler ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    routes.push({ http, path, handler })
  }
  return routes
}

const ENTRY_PRIORITY: Record<CodeGraphEntryKind, number> = {
  http: 5,
  main: 4,
  cli: 3,
  event: 2,
  test: 1
}

export function analyzeCodeStructure(
  files: StructureFile[],
  importsMap: Map<string, string[]>
): StructureAnalysis {
  const parsedFiles = files.map((file) => parseStructureFile(file))
  const classes: CodeGraphClass[] = []
  const methods: CodeGraphMethod[] = []
  const classById = new Map<string, CodeGraphClass>()
  const methodById = new Map<string, CodeGraphMethod>()
  const classMeta = new Map<string, { raw: RawClass; file: ParsedFile }>()
  const methodMeta = new Map<
    string,
    { raw: RawMethod; file: ParsedFile; rawClass: RawClass | null; classId: string | null }
  >()
  const usedIds = new Set<string>()
  const uniqueId = (base: string): string => {
    if (!usedIds.has(base)) {
      usedIds.add(base)
      return base
    }
    let index = 2
    while (usedIds.has(`${base}:${index}`)) index += 1
    const id = `${base}:${index}`
    usedIds.add(id)
    return id
  }

  for (const file of parsedFiles) {
    for (const rawClass of file.classes) {
      const baseId = `${file.path}#${rawClass.name}`
      const id = uniqueId(baseId)
      rawClass.id = id
      const record: CodeGraphClass = {
        id,
        name: rawClass.name,
        kind: rawClass.kind,
        file: file.path,
        line: rawClass.line,
        extends: [],
        implements: [],
        methods: [],
        dependsOn: [],
        usedBy: []
      }
      classes.push(record)
      classById.set(id, record)
      classMeta.set(id, { raw: rawClass, file })
      for (const rawMethod of rawClass.methods) {
        const methodId = uniqueId(`${id}.${rawMethod.name}`)
        rawMethod.id = methodId
        const method: CodeGraphMethod = {
          id: methodId,
          name: rawMethod.name,
          file: file.path,
          className: rawClass.name,
          classId: id,
          kind: rawMethod.kind,
          line: rawMethod.line,
          isStatic: rawMethod.isStatic,
          isAsync: rawMethod.isAsync,
          visibility: rawMethod.visibility,
          entryPoint: false,
          entryKind: null,
          entryDetail: null,
          calls: [],
          calledBy: [],
          usesClasses: [],
          reachedByEntryPoints: []
        }
        record.methods.push(methodId)
        methods.push(method)
        methodById.set(methodId, method)
        methodMeta.set(methodId, { raw: rawMethod, file, rawClass, classId: id })
      }
    }
    for (const rawFunction of file.functions) {
      const id = uniqueId(`${file.path}#${rawFunction.name}`)
      rawFunction.id = id
      const method: CodeGraphMethod = {
        id,
        name: rawFunction.name,
        file: file.path,
        className: null,
        classId: null,
        kind: rawFunction.kind,
        line: rawFunction.line,
        isStatic: rawFunction.isStatic,
        isAsync: rawFunction.isAsync,
        visibility: rawFunction.visibility,
        entryPoint: false,
        entryKind: null,
        entryDetail: null,
        calls: [],
        calledBy: [],
        usesClasses: [],
        reachedByEntryPoints: []
      }
      methods.push(method)
      methodById.set(id, method)
      methodMeta.set(id, { raw: rawFunction, file, rawClass: null, classId: null })
    }
  }

  const classesBySimple = new Map<string, string[]>()
  for (const cls of classes) {
    if (!classesBySimple.has(cls.name)) classesBySimple.set(cls.name, [])
    classesBySimple.get(cls.name)!.push(cls.id)
  }
  const resolveClass = (rawName: string | undefined | null, fromFile: string): string | null => {
    if (!rawName) return null
    const simple = simpleClassName(rawName)
    if (!simple) return null
    const candidates = classesBySimple.get(simple) ?? []
    if (!candidates.length) return null
    if (candidates.length === 1) return candidates[0]
    const sameFile = candidates.find((id) => classById.get(id)!.file === fromFile)
    if (sameFile) return sameFile
    const imported = new Set(importsMap.get(fromFile) ?? [])
    const importedHit = candidates.find((id) => imported.has(classById.get(id)!.file))
    return importedHit ?? candidates.slice().sort()[0]
  }

  for (const cls of classes) {
    const meta = classMeta.get(cls.id)!
    cls.extends = [
      ...new Set(meta.raw.extendsRaw.map((name) => resolveClass(name, cls.file) ?? simpleClassName(name) ?? name))
    ].filter(Boolean)
    cls.implements = [
      ...new Set(meta.raw.implementsRaw.map((name) => resolveClass(name, cls.file) ?? simpleClassName(name) ?? name))
    ].filter(Boolean)
  }

  const methodsByClassAndName = new Map<string, string[]>()
  const methodsByFileAndName = new Map<string, string[]>()
  const methodsByName = new Map<string, string[]>()
  const addMap = (map: Map<string, string[]>, key: string, id: string): void => {
    if (!map.has(key)) map.set(key, [])
    map.get(key)!.push(id)
  }
  for (const method of methods) {
    if (method.classId) addMap(methodsByClassAndName, `${method.classId}|${method.name}`, method.id)
    addMap(methodsByFileAndName, `${method.file}|${method.name}`, method.id)
    addMap(methodsByName, method.name, method.id)
  }
  const classMethods = (classId: string): CodeGraphMethod[] =>
    (classById.get(classId)?.methods ?? [])
      .map((id) => methodById.get(id))
      .filter((item): item is CodeGraphMethod => Boolean(item))

  const classParents = (cls: CodeGraphClass): string[] => {
    const parents: string[] = []
    for (const ref of [...cls.extends, ...cls.implements]) {
      const resolved = classById.has(ref) ? ref : resolveClass(ref, cls.file)
      if (resolved && classById.has(resolved) && !parents.includes(resolved)) parents.push(resolved)
    }
    return parents
  }

  const classIsDescendant = (
    ancestorId: string,
    cls: CodeGraphClass,
    seen = new Set<string>()
  ): boolean => {
    if (cls.id === ancestorId) return true
    if (seen.has(cls.id)) return false
    seen.add(cls.id)
    for (const parentId of classParents(cls)) {
      const parent = classById.get(parentId)
      if (parent && classIsDescendant(ancestorId, parent, seen)) return true
    }
    return false
  }

  const resolveClassMethod = (classId: string, name: string): string[] => {
    const matched: string[] = [...(methodsByClassAndName.get(`${classId}|${name}`) ?? [])]
    if (!matched.length) {
      const start = classById.get(classId)
      if (start) {
        const seen = new Set<string>([classId])
        const queue = classParents(start)
        while (queue.length) {
          const current = queue.shift()!
          if (seen.has(current)) continue
          seen.add(current)
          const currentMatches = methodsByClassAndName.get(`${current}|${name}`) ?? []
          if (currentMatches.length) {
            matched.push(...currentMatches)
            break
          }
          const cls = classById.get(current)
          if (cls) queue.push(...classParents(cls))
        }
      }
    }
    for (const cls of classes) {
      if (cls.id === classId || !classIsDescendant(classId, cls)) continue
      for (const id of methodsByClassAndName.get(`${cls.id}|${name}`) ?? []) {
        if (!matched.includes(id)) matched.push(id)
      }
    }
    return matched
  }

  const resolveByName = (
    name: string,
    fromFile: string,
    options: { sameClassId?: string | null; includeOwnClass?: boolean } = {}
  ): string[] => {
    const all = methodsByName.get(name) ?? []
    if (!all.length) return []
    if (options.includeOwnClass && options.sameClassId) {
      const own = resolveClassMethod(options.sameClassId, name)
      if (own.length) return own
    }
    const imported = new Set(importsMap.get(fromFile) ?? [])
    const importedMatches = all.filter((id) => imported.has(methodById.get(id)!.file))
    if (importedMatches.length) return importedMatches.slice(0, 4)
    const sameFile = all.filter((id) => methodById.get(id)!.file === fromFile)
    if (sameFile.length) return sameFile.slice(0, 4)
    if (all.length === 1) return all
    const owners = new Set(all.map((id) => methodById.get(id)!.classId ?? `file:${methodById.get(id)!.file}`))
    if (owners.size === 1) return all
    return []
  }

  const addUses = (method: CodeGraphMethod, ref: string | null | undefined): void => {
    if (!ref) return
    if (ref === method.classId) return
    if (!method.usesClasses.includes(ref)) method.usesClasses.push(ref)
  }

  for (const method of methods) {
    const meta = methodMeta.get(method.id)!
    const raw = meta.raw
    const fromFile = meta.file.path
    const targets = new Set<string>()
    for (const call of raw.calls) {
      if (targets.size >= MAX_CALLS_PER_METHOD) break
      const callsFromClass = meta.rawClass
      if (call.isNew) {
        const classId = resolveClass(call.name, fromFile)
        if (!classId) continue
        addUses(method, classId)
        const constructors = classMethods(classId).filter(
          (item) => item.kind === 'constructor' || item.name === simpleClassName(call.name)
        )
        for (const ctor of constructors) {
          if (ctor.id !== method.id && targets.size < MAX_CALLS_PER_METHOD) targets.add(ctor.id)
        }
        continue
      }
      const isBarePythonCtor =
        !call.receiver &&
        (meta.file.language === 'python' || meta.file.language === 'typescript' || meta.file.language === 'javascript') &&
        /^[A-Z]/.test(call.name) &&
        Boolean(resolveClass(call.name, fromFile))
      if (isBarePythonCtor) {
        const classId = resolveClass(call.name, fromFile)!
        addUses(method, classId)
        const constructors = classMethods(classId).filter((item) => item.kind === 'constructor')
        for (const ctor of constructors) {
          if (ctor.id !== method.id && targets.size < MAX_CALLS_PER_METHOD) targets.add(ctor.id)
        }
        if (!constructors.length && method.classId !== classId) {
          // Class use is still recorded even when no explicit constructor is declared.
        }
        continue
      }

      if (call.receiver) {
        let targetClassId: string | null = null
        if (call.receiver === 'this' || call.receiver === 'self') {
          targetClassId = meta.classId
        } else if (call.receiver === 'super') {
          const parentRef = meta.rawClass?.extendsRaw[0]
          targetClassId = resolveClass(parentRef, fromFile)
        } else if (raw.localTypes[call.receiver]) {
          targetClassId = resolveClass(raw.localTypes[call.receiver], fromFile)
        } else if (callsFromClass?.fieldTypes[call.receiver]) {
          targetClassId = resolveClass(callsFromClass.fieldTypes[call.receiver], fromFile)
        } else if (/^[A-Z]/.test(call.receiver)) {
          targetClassId = resolveClass(call.receiver, fromFile)
        }
        if (targetClassId) {
          addUses(method, targetClassId)
          const classMatches = resolveClassMethod(targetClassId, call.name)
          for (const id of classMatches) {
            if (id !== method.id && targets.size < MAX_CALLS_PER_METHOD) targets.add(id)
          }
        } else {
          const fallback = resolveByName(call.name, fromFile, { includeOwnClass: false })
          for (const id of fallback) {
            if (id !== method.id && targets.size < MAX_CALLS_PER_METHOD) targets.add(id)
          }
        }
      } else {
        const fallback = resolveByName(call.name, fromFile, {
          sameClassId: meta.classId,
          includeOwnClass: true
        })
        for (const id of fallback) {
          if (id !== method.id && targets.size < MAX_CALLS_PER_METHOD) targets.add(id)
        }
      }
    }
    const targetList = [...targets]
    method.calls = targetList
    for (const targetId of targetList) {
      const target = methodById.get(targetId)
      if (!target) continue
      if (!target.calledBy.includes(method.id)) target.calledBy.push(method.id)
      if (target.classId) addUses(method, target.classId)
    }
    method.calls.sort()
    method.usesClasses.sort()
    method.calledBy.sort()
  }

  const classDepends = new Map<string, Set<string>>()
  for (const cls of classes) classDepends.set(cls.id, new Set())
  for (const cls of classes) {
    const deps = classDepends.get(cls.id)!
    const meta = classMeta.get(cls.id)!
    for (const typeName of Object.values(meta.raw.fieldTypes)) {
      const target = resolveClass(typeName, cls.file)
      if (target && target !== cls.id) deps.add(target)
    }
    for (const methodId of cls.methods) {
      const method = methodById.get(methodId)
      if (!method) continue
      for (const ref of method.usesClasses) {
        if (classById.has(ref) && ref !== cls.id) deps.add(ref)
      }
    }
    cls.dependsOn = [...deps].sort()
  }
  for (const cls of classes) {
    for (const dep of cls.dependsOn) {
      const target = classById.get(dep)
      if (target && !target.usedBy.includes(cls.id)) target.usedBy.push(cls.id)
    }
  }
  for (const cls of classes) cls.usedBy.sort()

  const entryMap = new Map<string, { kind: CodeGraphEntryKind; details: Set<string> }>()
  const markEntry = (methodId: string, kind: CodeGraphEntryKind, detail: string): void => {
    if (!methodById.has(methodId)) return
    const existing = entryMap.get(methodId)
    if (!existing) {
      entryMap.set(methodId, { kind, details: new Set([detail]) })
      return
    }
    const nextKind = ENTRY_PRIORITY[kind] > ENTRY_PRIORITY[existing.kind] ? kind : existing.kind
    existing.kind = nextKind
    existing.details.add(detail)
  }
  const resolveHandlerRef = (
    handler: string | undefined,
    method: CodeGraphMethod | null,
    meta: { rawClass: RawClass | null },
    filePath?: string
  ): string[] => {
    if (!handler) return []
    const fromFile = filePath ?? method?.file ?? ''
    const parts = handler.split('.').filter(Boolean)
    const name = parts[parts.length - 1] ?? ''
    if (!name) return []
    const receiver = parts.length > 1 ? parts[parts.length - 2] : ''
    if (!receiver) {
      const topLevel = (methodsByName.get(name) ?? []).filter((id) => !methodById.get(id)!.classId)
      if (topLevel.length) {
        const imported = new Set(importsMap.get(fromFile) ?? [])
        const scoped = topLevel.filter((id) => {
          const target = methodById.get(id)!
          return target.file === fromFile || imported.has(target.file)
        })
        if (scoped.length) return scoped.slice(0, 4)
        if (topLevel.length === 1) return topLevel
      }
    }
    let classId: string | null = null
    if (receiver === 'this') classId = method?.classId ?? null
    else if (receiver === 'super') classId = resolveClass(meta.rawClass?.extendsRaw[0], fromFile)
    else if (receiver && /^[A-Z]/.test(receiver)) classId = resolveClass(receiver, fromFile)
    else if (receiver && method && methodMeta.get(method.id)?.raw.localTypes[receiver]) {
      classId = resolveClass(methodMeta.get(method.id)!.raw.localTypes[receiver], fromFile)
    } else if (receiver && meta.rawClass?.fieldTypes[receiver]) {
      classId = resolveClass(meta.rawClass.fieldTypes[receiver], fromFile)
    } else if (receiver && method?.classId) {
      classId = method.classId
    }
    if (classId) {
      const matches = resolveClassMethod(classId, name)
      if (matches.length) return matches
    }
    return resolveByName(name, fromFile, {
      sameClassId: method?.classId ?? null,
      includeOwnClass: Boolean(method?.classId)
    })
  }

  for (const method of methods) {
    const meta = methodMeta.get(method.id)!
    const raw = meta.raw
    const language = meta.file.language
    const routePrefix = meta.rawClass ? resolveRoutePrefix(meta.rawClass.decorators, language) : ''

    const decoratorEntries = parseEntryDecorators(raw.decorators, language, routePrefix)
    for (const entry of decoratorEntries) {
      markEntry(method.id, entry.kind, entry.detail)
    }

    if (language === 'typescript' || language === 'javascript') {
      for (const route of parseJsRoutes(raw.bodySource, language)) {
        const handlers = route.handler ? resolveHandlerRef(route.handler, method, meta) : []
        if (handlers.length) {
          for (const handlerId of handlers) {
            markEntry(handlerId, 'http', `${route.http} ${joinRoutePath('', route.path)}`)
          }
        } else {
          markEntry(method.id, 'http', `${route.http} ${joinRoutePath('', route.path)}`)
        }
      }
      const listen = raw.bodySource.match(/\.listen\s*\(/)
      if (listen) markEntry(method.id, 'main', 'listens for HTTP')
      if (/require\.main\s*===\s*module|import\.meta\.url/.test(raw.bodySource)) {
        markEntry(method.id, 'main', 'module main')
      }
      const event = raw.bodySource.match(/\.addEventListener\s*\(\s*['"]([^'"]+)['"]/)
      if (event) markEntry(method.id, 'event', `event ${event[1]}`)
      if (/process\.argv/.test(raw.bodySource)) markEntry(method.id, 'cli', 'process.argv CLI')
    }

    if (language === 'python') {
      if (raw.bodyMasked.includes('argparse') || raw.bodyMasked.includes('ArgumentParser')) {
        markEntry(method.id, 'cli', 'argparse CLI')
      }
      if (!raw.className && raw.name === 'main') {
        markEntry(method.id, 'main', 'python main')
      }
    }

    if (language === 'java') {
      if (raw.name === 'main' && raw.isStatic && meta.rawClass) {
        markEntry(method.id, 'main', 'main(String[] args)')
      }
    }
  }

  for (const file of parsedFiles) {
    if (file.language !== 'typescript' && file.language !== 'javascript') continue
    if (!file.source) continue
    const topSource = maskSource(file.source, 'typescript', false)
    for (const route of parseJsRoutes(topSource, file.language)) {
      if (!route.handler || /^(this|super)\./.test(route.handler)) continue
      const handlers = resolveHandlerRef(route.handler, null, { rawClass: null }, file.path)
      for (const handlerId of handlers) {
        markEntry(handlerId, 'http', `${route.http} ${joinRoutePath('', route.path)}`)
      }
    }
    if (/\.listen\s*\(/.test(topSource)) {
      const candidate = methods.find(
        (item) => item.file === file.path && /^(main|start|startServer|bootstrap)$/i.test(item.name)
      )
      if (candidate) markEntry(candidate.id, 'main', 'listens for HTTP')
    }
  }

  const entryRecords: CodeGraphEntryPoint[] = []
  for (const [methodId, entry] of entryMap) {
    const method = methodById.get(methodId)
    if (!method) continue
    method.entryPoint = true
    method.entryKind = entry.kind
    method.entryDetail = [...entry.details].sort().join(' · ')

    const reachable = new Set<string>()
    const queue = [...method.calls]
    while (queue.length) {
      const current = queue.shift()!
      if (reachable.has(current)) continue
      reachable.add(current)
      const target = methodById.get(current)
      if (!target) continue
      for (const next of target.calls) {
        if (!reachable.has(next)) queue.push(next)
      }
    }
    const reaches = [...reachable].sort()
    entryRecords.push({
      id: method.id,
      kind: entry.kind,
      detail: method.entryDetail,
      methodId: method.id,
      methodName: method.name,
      className: method.className,
      file: method.file,
      line: method.line,
      reaches
    })
    const selfEntryPoints = method.reachedByEntryPoints
    if (!selfEntryPoints.includes(method.id)) selfEntryPoints.push(method.id)
    for (const reachId of reaches) {
      const target = methodById.get(reachId)
      if (target && !target.reachedByEntryPoints.includes(method.id)) {
        target.reachedByEntryPoints.push(method.id)
      }
    }
  }
  for (const method of methods) method.reachedByEntryPoints.sort()
  entryRecords.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.id.localeCompare(b.id))
  classes.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.id.localeCompare(b.id))
  methods.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.id.localeCompare(b.id))

  return { classes, methods, entryPoints: entryRecords }
}

function refMatchesClass(ref: string, cls: CodeGraphClass): boolean {
  if (ref === cls.id) return true
  if (!ref.includes('#')) return simpleClassName(ref) === cls.name
  return false
}

function descendantsOf(
  classes: CodeGraphClass[],
  root: CodeGraphClass
): CodeGraphClass[] {
  const found: CodeGraphClass[] = []
  const visited = new Set<string>([root.id])
  const queue = [root]
  while (queue.length) {
    const current = queue.shift()!
    for (const cls of classes) {
      if (visited.has(cls.id)) continue
      const parents = [...cls.extends, ...cls.implements]
      if (parents.some((parent) => refMatchesClass(parent, current))) {
        visited.add(cls.id)
        found.push(cls)
        queue.push(cls)
      }
    }
  }
  return found
}

function fileDependents(graph: Pick<CodeGraph, 'nodes'>, nodeId: string): string[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const node = byId.get(nodeId)
  if (!node) return []
  const visited = new Set<string>()
  const queue = [...node.importedBy]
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
  return [...visited].sort()
}

export function simulateCodeGraphImpact(
  graph: Pick<CodeGraph, 'nodes' | 'requirements'> &
    Partial<Pick<CodeGraph, 'classes' | 'methods' | 'entryPoints'>>,
  target: CodeGraphImpactTarget,
  change: CodeGraphChangeKind
): CodeGraphWhatIf {
  const classes = graph.classes ?? []
  const methods = graph.methods ?? []
  const entryPoints = graph.entryPoints ?? []
  const methodById = new Map(methods.map((item) => [item.id, item]))
  const classById = new Map(classes.map((item) => [item.id, item]))

  const seedMethods = new Set<string>()
  const initialImpacts = new Set<string>()
  const impactedClasses = new Set<string>()
  const impactedFiles = new Set<string>()
  let targetLabel = target.id
  let foundTarget = false

  if (target.kind === 'method') {
    const method = methodById.get(target.id)
    if (method) {
      foundTarget = true
      targetLabel = method.className ? `${method.className}.${method.name}` : method.name
      seedMethods.add(method.id)
      impactedFiles.add(method.file)
      if (method.classId) {
        impactedClasses.add(method.classId)
        const owner = classById.get(method.classId)
        if (owner) {
          const descendants = descendantsOf(classes, owner)
          for (const descendant of descendants) {
            impactedClasses.add(descendant.id)
            impactedFiles.add(descendant.file)
            const implementing = methods.filter(
              (item) =>
                item.classId === descendant.id &&
                (method.kind === 'constructor' ? item.kind === 'constructor' : item.name === method.name)
            )
            for (const impl of implementing) {
              seedMethods.add(impl.id)
              impactedFiles.add(impl.file)
            }
          }
          // Classes depending on the changed type also need review even if calls are dynamic.
          for (const userId of owner.usedBy) {
            const user = classById.get(userId)
            if (user) {
              impactedClasses.add(user.id)
              impactedFiles.add(user.file)
            }
          }
        }
      }
    }
  } else if (target.kind === 'class') {
    const cls = classById.get(target.id)
    if (cls) {
      foundTarget = true
      targetLabel = cls.name
      impactedClasses.add(cls.id)
      impactedFiles.add(cls.file)
      for (const methodId of cls.methods) {
        if (methodById.has(methodId)) seedMethods.add(methodId)
      }
      const descendants = descendantsOf(classes, cls)
      for (const descendant of descendants) {
        impactedClasses.add(descendant.id)
        impactedFiles.add(descendant.file)
        for (const methodId of descendant.methods) {
          if (methodById.has(methodId)) seedMethods.add(methodId)
        }
      }
      for (const userId of cls.usedBy) {
        const user = classById.get(userId)
        if (user) {
          impactedClasses.add(user.id)
          impactedFiles.add(user.file)
        }
      }
    }
  } else {
    const hasFileNode = graph.nodes.some((node) => node.id === target.id)
    const hasFileMethod = methods.some((method) => method.file === target.id)
    const hasFileClass = classes.some((cls) => cls.file === target.id)
    if (hasFileNode || hasFileMethod || hasFileClass) {
      foundTarget = true
      targetLabel = target.id
      impactedFiles.add(target.id)
      for (const method of methods) {
        if (method.file === target.id) seedMethods.add(method.id)
      }
      for (const cls of classes) {
        if (cls.file === target.id) impactedClasses.add(cls.id)
      }
      const dependents = fileDependents(graph, target.id)
      for (const dependent of dependents) {
        impactedFiles.add(dependent)
        for (const method of methods) {
          if (method.file === dependent) initialImpacts.add(method.id)
        }
        for (const cls of classes) {
          if (cls.file === dependent) impactedClasses.add(cls.id)
        }
      }
    }
  }

  for (const id of seedMethods) {
    initialImpacts.add(id)
    const method = methodById.get(id)
    if (method) impactedFiles.add(method.file)
  }

  const directCallers = new Set<string>()
  for (const id of seedMethods) {
    const method = methodById.get(id)
    if (!method) continue
    for (const callerId of method.calledBy) {
      if (!seedMethods.has(callerId) && methodById.has(callerId)) directCallers.add(callerId)
    }
  }

  const callerReach = new Set<string>()
  const queue = [...seedMethods]
  while (queue.length) {
    const current = queue.shift()!
    const method = methodById.get(current)
    if (!method) continue
    for (const callerId of method.calledBy) {
      if (seedMethods.has(callerId) || callerReach.has(callerId)) continue
      if (!methodById.has(callerId)) continue
      callerReach.add(callerId)
      queue.push(callerId)
    }
  }
  for (const id of callerReach) initialImpacts.add(id)

  const impactedMethods = [...initialImpacts].filter((id) => methodById.has(id)).sort()
  for (const id of impactedMethods) {
    const method = methodById.get(id)!
    impactedFiles.add(method.file)
    if (method.classId) impactedClasses.add(method.classId)
  }

  const impactedEntryPoints = entryPoints
    .filter((entry) => initialImpacts.has(entry.methodId))
    .map((entry) => entry.id)
    .sort()

  const impactedFilesList = [...impactedFiles].sort()
  const impactedFileSet = new Set(impactedFilesList)
  const requirements: string[] = []
  const pendingRequirements: string[] = []
  for (const req of graph.requirements) {
    if (!req.files.some((file) => impactedFileSet.has(file))) continue
    requirements.push(req.id)
    const status = req.status
    if (status !== 'verified' && status !== 'tested' && status !== 'implemented') {
      pendingRequirements.push(req.id)
    }
  }
  requirements.sort()
  pendingRequirements.sort()

  const summary = foundTarget
    ? `${change === 'modify' ? 'Modifying' : 'Removing'} ${targetLabel} affects ${impactedFilesList.length} file${
        impactedFilesList.length === 1 ? '' : 's'
      }, ${impactedMethods.length} method${impactedMethods.length === 1 ? '' : 's'}, ${
        impactedClasses.size
      } class${impactedClasses.size === 1 ? '' : 'es'} and ${impactedEntryPoints.length} entry point${
        impactedEntryPoints.length === 1 ? '' : 's'
      }.`
    : `Target ${target.id} was not found in the code graph.`

  return {
    targetKind: target.kind,
    targetId: target.id,
    change,
    directCallers: [...directCallers].sort(),
    transitiveCallers: [...callerReach].sort(),
    impactedMethods,
    impactedClasses: [...impactedClasses].sort(),
    impactedFiles: impactedFilesList,
    entryPoints: impactedEntryPoints,
    requirements,
    pendingRequirements,
    summary
  }
}
