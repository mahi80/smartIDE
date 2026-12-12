import { pythonLanguage } from '@codemirror/lang-python'
import { oneDarkHighlightStyle } from '@codemirror/theme-one-dark'
import { highlightTree } from '@lezer/highlight'
import { StyleModule } from 'style-mod'

if (typeof document !== 'undefined' && oneDarkHighlightStyle.module) {
  StyleModule.mount(document, oneDarkHighlightStyle.module)
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (char) =>
    char === '&' ? '&amp;' : char === '<' ? '&lt;' : '&gt;'
  )
}

export function highlightToHtml(code: string): string {
  if (!code) return ''
  const tree = pythonLanguage.parser.parse(code)
  let html = ''
  let pos = 0
  highlightTree(tree, oneDarkHighlightStyle, (from, to, classes) => {
    if (from > pos) html += escapeHtml(code.slice(pos, from))
    html += `<span class="${classes}">${escapeHtml(code.slice(from, to))}</span>`
    pos = to
  })
  return html + escapeHtml(code.slice(pos))
}
