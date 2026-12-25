import type { AcceptanceSourceKind } from './types.ts'

export interface AcceptanceTextTarget {
  requirementId: string
  text?: string
  sourceLine?: number
  sourceKind?: AcceptanceSourceKind
  sourceCells?: string[]
}

const EXPLICIT_LINE =
  /^(\s*(?:[-*+]\s+|\d+[.)]\s+|\|\s*)?(?:[*_`]{0,2})\s*((?:FR|NFR|SEC|EVAL|REQ|INF)-\d+(?:\.\d+)*)\b)(.*)$/i

function cleanText(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function tableCellsRaw(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

function rewriteExplicitLine(line: string, id: string, text: string): string | null {
  const match = line.match(EXPLICIT_LINE)
  if (!match || match[2].toUpperCase() !== id) return null
  const head = match[1]
  const tail = match[3]
  if (/^\s*\|/.test(line) || /\|\s*$/.test(line)) {
    const indent = line.match(/^\s*/)?.[0] ?? ''
    const columns = Math.max(2, tableCellsRaw(line).length)
    const cells = [id, text, ...Array.from({ length: columns - 2 }, () => '')]
    return `${indent}| ${cells.join(' | ')} |`
  }
  const style = tail.match(/^[*_`]*/)?.[0] ?? ''
  const afterStyle = tail.slice(style.length)
  const sep =
    afterStyle.match(/^\s*[:.\-–—|)]\s*/)?.[0] ??
    afterStyle.match(/^\s+/)?.[0] ??
    ': '
  return `${head}${style}${sep}${text}`
}

function rewriteBulletLine(line: string, text: string): string | null {
  const match = line.match(/^(\s*[-*+]\s+(?:\[[ xX]\]\s+)?)(.*)$/)
  if (!match) return null
  return `${match[1]}${text}`
}

function rewriteTableLine(line: string, text: string, cells: string[]): string | null {
  const indent = line.match(/^\s*/)?.[0] ?? ''
  const parts = text
    .split(/\s+[—–-]\s+/)
    .map((part) => part.trim())
    .filter(Boolean)
  if (cells.length >= 2 && parts.length === cells.length) {
    return `${indent}| ${parts.join(' | ')} |`
  }
  if (cells.length >= 2) {
    const prefix = `${cells[0]} — `
    const rest = text.startsWith(prefix) ? text.slice(prefix.length) : text
    const row = [cells[0], rest, ...cells.slice(2).map(() => '')]
    return `${indent}| ${row.join(' | ')} |`
  }
  return `${indent}| ${text} |`
}

export function applyAcceptanceTextEdit(
  doc: string,
  target: AcceptanceTextTarget,
  newText: string
): string | null {
  if (typeof target.sourceLine !== 'number' || target.sourceLine < 0) return null
  const text = cleanText(newText)
  if (!text) return null
  const source = String(doc ?? '')
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const lines = source.split(/\r?\n/)
  const line = lines[target.sourceLine]
  if (line === undefined) return null
  let rewritten: string | null = null
  if (target.sourceKind === 'explicit') {
    rewritten = rewriteExplicitLine(line, target.requirementId, text)
  } else if (target.sourceKind === 'bullet') {
    rewritten = rewriteBulletLine(line, text)
  } else if (target.sourceKind === 'table') {
    rewritten = rewriteTableLine(line, text, target.sourceCells ?? [])
  }
  if (rewritten === null) return null
  lines[target.sourceLine] = rewritten
  return lines.join(eol)
}
