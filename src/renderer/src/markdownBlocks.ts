// Markdown structure for MarkdownLite: fenced code, headings and lists.
// Inline markup (bold, inline code) is left in the text for the renderer.

export type ProseBlock =
  | { kind: 'text'; text: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'list'; ordered: false; items: string[] }
  | { kind: 'list'; ordered: true; start: number; items: string[] }

export type MarkdownSegment =
  | { kind: 'prose'; blocks: ProseBlock[] }
  | { kind: 'code'; lang: string; code: string }

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t#]*$/
const BULLET = /^[ \t]*[-*+][ \t]+(.*)$/
const NUMBERED = /^[ \t]*(\d{1,9})[.)][ \t]+(.*)$/
// A non-blank line indented by two or more spaces (or a tab) continues a list item.
const CONTINUATION = /^(?: {2,}|\t)[ \t]*(\S.*)$/

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

export function parseProseBlocks(text: string): ProseBlock[] {
  const blocks: ProseBlock[] = []
  let pending = ''

  const flushText = (): void => {
    if (pending) blocks.push({ kind: 'text', text: pending })
    pending = ''
  }

  const lines = normalizeNewlines(text).split('\n')
  lines.forEach((line, index) => {
    const isLast = index === lines.length - 1
    const heading = HEADING.exec(line)
    if (heading) {
      flushText()
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2] })
      return
    }
    const bullet = BULLET.exec(line)
    const numbered = bullet ? null : NUMBERED.exec(line)
    const last = blocks[blocks.length - 1]
    if (bullet) {
      flushText()
      if (last?.kind === 'list' && !last.ordered) last.items.push(bullet[1])
      else blocks.push({ kind: 'list', ordered: false, items: [bullet[1]] })
      return
    }
    if (numbered) {
      flushText()
      if (last?.kind === 'list' && last.ordered) last.items.push(numbered[2])
      else blocks.push({ kind: 'list', ordered: true, start: Number(numbered[1]), items: [numbered[2]] })
      return
    }
    const continuation = CONTINUATION.exec(line)
    if (continuation && !pending && last?.kind === 'list') {
      last.items[last.items.length - 1] += `\n${continuation[1]}`
      return
    }
    pending += isLast ? line : `${line}\n`
  })
  flushText()
  return blocks
}

// Split on ``` fences. An unterminated fence (a streaming answer) is code to the end.
export function parseMarkdown(text: string): MarkdownSegment[] {
  const segments: MarkdownSegment[] = []
  normalizeNewlines(text)
    .split('```')
    .forEach((chunk, index) => {
      if (index % 2 === 1) {
        const newline = chunk.indexOf('\n')
        const lang = newline >= 0 ? chunk.slice(0, newline).trim() : ''
        const code = newline >= 0 ? chunk.slice(newline + 1) : chunk
        segments.push({ kind: 'code', lang, code: code.replace(/\n$/, '') })
        return
      }
      // The newline that ends a closing fence line belongs to the fence.
      const prose = index > 0 ? chunk.replace(/^\n/, '') : chunk
      const blocks = parseProseBlocks(prose)
      if (blocks.length) segments.push({ kind: 'prose', blocks })
    })
  return segments
}
