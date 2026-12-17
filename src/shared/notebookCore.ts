export interface NotebookStreamOutput {
  type: 'stream'
  name: string
  text: string
}

export interface NotebookErrorOutput {
  type: 'error'
  ename: string
  evalue: string
  traceback: string[]
}

export interface NotebookDataOutput {
  type: 'data'
  result: boolean
  mime: string
  text: string
  html?: string
  image?: { mediaType: string; base64: string }
}

export type NotebookOutput = NotebookStreamOutput | NotebookErrorOutput | NotebookDataOutput

export interface NotebookCell {
  index: number
  cellType: 'code' | 'markdown' | 'raw'
  source: string
  executionCount: number | null
  outputs: NotebookOutput[]
}

export interface NotebookDoc {
  nbformat: number
  kernel: string
  language: string
  cells: NotebookCell[]
}

function joinSource(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) return raw.map((part) => (typeof part === 'string' ? part : '')).join('')
  return ''
}

function joinText(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) {
    return raw.map((part) => (typeof part === 'string' ? part : JSON.stringify(part))).join('')
  }
  return raw == null ? '' : JSON.stringify(raw)
}

function parseOutputs(raw: unknown, cellType: string): NotebookOutput[] {
  if (!Array.isArray(raw) || cellType !== 'code') return []
  const outputs: NotebookOutput[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const outputType = record.output_type
    if (outputType === 'stream') {
      outputs.push({
        type: 'stream',
        name: typeof record.name === 'string' ? record.name : 'stdout',
        text: joinText(record.text)
      })
      continue
    }
    if (outputType === 'error') {
      outputs.push({
        type: 'error',
        ename: typeof record.ename === 'string' ? record.ename : 'Error',
        evalue: typeof record.evalue === 'string' ? record.evalue : '',
        traceback: Array.isArray(record.traceback)
          ? record.traceback.filter((line): line is string => typeof line === 'string')
          : []
      })
      continue
    }
    const data =
      record.data && typeof record.data === 'object'
        ? (record.data as Record<string, unknown>)
        : null
    if (!data) continue
    const imagePng = data['image/png']
    const imageJpeg = data['image/jpeg']
    const imageSvg = data['image/svg+xml']
    if (typeof imagePng === 'string' || Array.isArray(imagePng)) {
      outputs.push({
        type: 'data',
        result: outputType === 'execute_result',
        mime: 'image/png',
        text: '',
        image: { mediaType: 'image/png', base64: joinText(imagePng).replace(/\s+/g, '') }
      })
      continue
    }
    if (typeof imageJpeg === 'string' || Array.isArray(imageJpeg)) {
      outputs.push({
        type: 'data',
        result: outputType === 'execute_result',
        mime: 'image/jpeg',
        text: '',
        image: { mediaType: 'image/jpeg', base64: joinText(imageJpeg).replace(/\s+/g, '') }
      })
      continue
    }
    const html = data['text/html']
    const plain = data['text/plain']
    const mime =
      html != null ? 'text/html' : plain != null ? 'text/plain' : imageSvg != null ? 'image/svg+xml' : ''
    if (!mime) continue
    outputs.push({
      type: 'data',
      result: outputType === 'execute_result',
      mime,
      text: mime === 'text/plain' ? joinText(plain) : mime === 'image/svg+xml' ? joinText(imageSvg) : joinText(plain ?? html),
      ...(html != null ? { html: joinText(html) } : {})
    })
  }
  return outputs
}

export function parseNotebook(text: string): NotebookDoc {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('This .ipynb file is not valid JSON.')
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('This .ipynb file has no notebook content.')
  const record = parsed as Record<string, unknown>
  const metadata =
    record.metadata && typeof record.metadata === 'object'
      ? (record.metadata as Record<string, unknown>)
      : {}
  const kernelspec =
    metadata.kernelspec && typeof metadata.kernelspec === 'object'
      ? (metadata.kernelspec as Record<string, unknown>)
      : {}
  const languageInfo =
    metadata.language_info && typeof metadata.language_info === 'object'
      ? (metadata.language_info as Record<string, unknown>)
      : {}
  const rawCells = Array.isArray(record.cells) ? record.cells : []
  const cells: NotebookCell[] = []
  rawCells.forEach((item) => {
    if (!item || typeof item !== 'object') return
    const cell = item as Record<string, unknown>
    const rawType = typeof cell.cell_type === 'string' ? cell.cell_type : 'code'
    const cellType: NotebookCell['cellType'] =
      rawType === 'markdown' || rawType === 'raw' ? rawType : 'code'
    cells.push({
      index: cells.length,
      cellType,
      source: joinSource(cell.source),
      executionCount:
        cellType === 'code' && typeof cell.execution_count === 'number' ? cell.execution_count : null,
      outputs: parseOutputs(cell.outputs, cellType)
    })
  })
  return {
    nbformat: typeof record.nbformat === 'number' ? record.nbformat : 4,
    kernel:
      (typeof kernelspec.display_name === 'string' && kernelspec.display_name.trim()) ||
      (typeof kernelspec.name === 'string' && kernelspec.name.trim()) ||
      'Python',
    language:
      (typeof languageInfo.name === 'string' && languageInfo.name.trim()) ||
      (typeof kernelspec.language === 'string' && kernelspec.language.trim()) ||
      'python',
    cells
  }
}

export function notebookToText(doc: NotebookDoc, maxOutputLines = 40): string {
  const lines: string[] = [`# Jupyter notebook (${doc.kernel}, ${doc.cells.length} cells)`]
  for (const cell of doc.cells) {
    const badge = cell.cellType === 'code' ? `[${cell.executionCount ?? ' '}]` : `[${cell.cellType}]`
    lines.push('', `## Cell ${cell.index + 1} ${badge}`)
    lines.push(cell.source.trim())
    for (const output of cell.outputs) {
      if (output.type === 'stream') {
        const text = output.text.length > 4000 ? `${output.text.slice(0, 4000)}…` : output.text
        lines.push(`--- ${output.name} ---`, text.trimEnd())
      } else if (output.type === 'error') {
        lines.push(`--- error: ${output.ename}: ${output.evalue} ---`)
        if (output.traceback.length) lines.push(output.traceback.slice(-6).join('\n'))
      } else if (output.type === 'data') {
        if (output.image) {
          lines.push(`--- output: ${output.image.mediaType} image (${Math.round(output.image.base64.length * 0.75)} bytes) ---`)
        } else if (output.text.trim()) {
          const text =
            output.text.length > 2000 ? `${output.text.slice(0, 2000)}…` : output.text
          lines.push(`--- output ---`, text.split('\n').slice(0, maxOutputLines).join('\n').trimEnd())
        }
      }
    }
  }
  return lines.join('\n')
}
