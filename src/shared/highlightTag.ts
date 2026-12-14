const HIGHLIGHT_TAG = /\[HIGHLIGHT\s+(\d+)\s*(?:[-–]|to)\s*(\d+)\]/i

export function parseHighlightTag(text: string): { fromLine: number; toLine: number } | null {
  const match = HIGHLIGHT_TAG.exec(text)
  if (!match) return null
  const fromLine = Math.max(1, Math.trunc(Number(match[1])))
  const toLine = Math.max(fromLine, Math.trunc(Number(match[2])))
  if (!Number.isFinite(fromLine) || !Number.isFinite(toLine)) return null
  return { fromLine, toLine }
}

export function stripHighlightTag(text: string): string {
  return text
    .replace(HIGHLIGHT_TAG, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()
}
