// Line-level Markdown structure for MarkdownLite: headings and lists.
// Inline markup (bold, inline code) is left in the text for the renderer.

export type ProseBlock =
  | { kind: 'text'; text: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t#]*$/
const BULLET = /^[ \t]*[-*+][ \t]+(.*)$/
const NUMBERED = /^[ \t]*\d{1,9}[.)][ \t]+(.*)$/

export function parseProseBlocks(text: string): ProseBlock[] {
  const blocks: ProseBlock[] = []
  let pending = ''

  const flushText = (): void => {
    if (pending) blocks.push({ kind: 'text', text: pending })
    pending = ''
  }

  const lines = text.split('\n')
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
    const item = bullet ?? numbered
    if (item) {
      flushText()
      const ordered = Boolean(numbered)
      const last = blocks[blocks.length - 1]
      if (last?.kind === 'list' && last.ordered === ordered) last.items.push(item[1])
      else blocks.push({ kind: 'list', ordered, items: [item[1]] })
      return
    }
    pending += isLast ? line : `${line}\n`
  })
  flushText()
  return blocks
}
