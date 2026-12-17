export function plainTextForSpeech(markdown: string): string {
  let text = String(markdown ?? '')
  text = text.replace(/```[\s\S]*?```/g, ' Code block omitted. ')
  text = text.replace(/`([^`]+)`/g, '$1')
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '')
  text = text.replace(/^\s{0,3}>\s?/gm, '')
  text = text.replace(/^\s*[-*+]\s+/gm, '')
  text = text.replace(/^\s*\d+[.)]\s+/gm, '')
  text = text.replace(/[*_~]{1,3}/g, '')
  text = text.replace(/\|/g, ' ')
  text = text.replace(/^\s*[-: ]+\s*$/gm, ' ')
  text = text.replace(/\s+/g, ' ').trim()
  return text
}

export function chunkForSpeech(text: string, maxChars = 220): string[] {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) return []
  const limit = Math.max(40, Math.floor(maxChars))
  const chunks: string[] = []
  let current = ''
  for (const sentence of clean.match(/[^.!?]+[.!?]*/g) ?? [clean]) {
    const piece = sentence.trim()
    if (!piece) continue
    if (!current) {
      current = piece.slice(0, limit)
    } else if (current.length + 1 + piece.length <= limit) {
      current = `${current} ${piece}`
    } else {
      chunks.push(current)
      current = piece.slice(0, limit)
    }
  }
  if (current) chunks.push(current)
  return chunks
}
