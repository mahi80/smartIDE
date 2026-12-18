import { pythonLanguage } from '@codemirror/lang-python'
import { javascriptLanguage, jsxLanguage, tsxLanguage, typescriptLanguage } from '@codemirror/lang-javascript'
import { jsonLanguage } from '@codemirror/lang-json'
import { htmlLanguage } from '@codemirror/lang-html'
import { cssLanguage } from '@codemirror/lang-css'
import { markdownLanguage } from '@codemirror/lang-markdown'
import { sql } from '@codemirror/lang-sql'
import { yamlLanguage } from '@codemirror/lang-yaml'
import { tagHighlighter, highlightTree, tags } from '@lezer/highlight'

const highlighter = tagHighlighter([
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.definitionKeyword, tags.moduleKeyword, tags.modifier, tags.self, tags.null, tags.atom, tags.bool], class: 'tok-keyword' },
  { tag: [tags.string, tags.docString, tags.character, tags.attributeValue, tags.regexp, tags.escape, tags.url], class: 'tok-string' },
  { tag: [tags.number, tags.integer, tags.float, tags.unit, tags.color], class: 'tok-number' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], class: 'tok-comment' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.labelName], class: 'tok-function' },
  { tag: [tags.typeName, tags.className, tags.namespace], class: 'tok-type' },
  { tag: [tags.propertyName, tags.variableName, tags.definition(tags.variableName), tags.local(tags.variableName)], class: 'tok-variable' },
  { tag: [tags.tagName], class: 'tok-tag' },
  { tag: [tags.attributeName, tags.meta, tags.annotation, tags.processingInstruction], class: 'tok-attribute' },
  { tag: [tags.operator, tags.punctuation, tags.separator, tags.bracket, tags.paren, tags.brace, tags.squareBracket], class: 'tok-operator' },
  { tag: [tags.heading, tags.heading1, tags.heading2, tags.heading3, tags.heading4, tags.heading5, tags.heading6], class: 'tok-heading' },
  { tag: [tags.link], class: 'tok-link' },
  { tag: [tags.emphasis], class: 'tok-emphasis' },
  { tag: [tags.strong], class: 'tok-strong' },
  { tag: [tags.invalid], class: 'tok-invalid' }
])

const parsers = {
  python: pythonLanguage.parser,
  json: jsonLanguage.parser,
  javascript: javascriptLanguage.parser,
  jsx: jsxLanguage.parser,
  typescript: typescriptLanguage.parser,
  tsx: tsxLanguage.parser,
  html: htmlLanguage.parser,
  css: cssLanguage.parser,
  markdown: markdownLanguage.parser,
  sql: sql().language.parser,
  yaml: yamlLanguage.parser
}

type HighlightLang = keyof typeof parsers

const LANG_ALIASES: Record<string, HighlightLang> = {
  py: 'python',
  python3: 'python',
  jsonc: 'json',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  htm: 'html',
  xml: 'html',
  svg: 'html',
  md: 'markdown',
  yml: 'yaml',
  scss: 'css'
}

function parserFor(lang: string): HighlightLang | null {
  const normalized = String(lang ?? '').trim().toLowerCase().replace(/^language-/, '')
  if (!normalized) return 'python'
  if (normalized in parsers) return normalized as HighlightLang
  return LANG_ALIASES[normalized] ?? null
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (char) =>
    char === '&' ? '&amp;' : char === '<' ? '&lt;' : '&gt;'
  )
}

export function highlightToHtml(code: string, lang = 'python'): string {
  if (!code) return ''
  const kind = parserFor(lang)
  if (!kind) return escapeHtml(code)
  const tree = parsers[kind].parse(code)
  let html = ''
  let pos = 0
  highlightTree(tree, highlighter, (from, to, classes) => {
    if (from > pos) html += escapeHtml(code.slice(pos, from))
    html += `<span class="${classes}">${escapeHtml(code.slice(from, to))}</span>`
    pos = to
  })
  return html + escapeHtml(code.slice(pos))
}
