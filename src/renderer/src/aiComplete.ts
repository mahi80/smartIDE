import { Prec, StateEffect, StateField, type Extension } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  keymap,
  type DecorationSet,
  type ViewUpdate
} from '@codemirror/view'

interface Ghost {
  pos: number
  text: string
}

const setGhost = StateEffect.define<Ghost | null>()

const ghostField = StateField.define<Ghost | null>({
  create: () => null,
  update(value, tr) {
    let next: Ghost | null = tr.docChanged || tr.selection ? null : value
    for (const effect of tr.effects) {
      if (effect.is(setGhost)) next = effect.value
    }
    return next
  }
})

class GhostWidget extends WidgetType {
  constructor(private readonly text: string) {
    super()
  }

  eq(other: GhostWidget): boolean {
    return other.text === this.text
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'cm-ai-ghost'
    span.textContent = this.text
    span.setAttribute('aria-hidden', 'true')
    return span
  }

  ignoreEvent(): boolean {
    return true
  }
}

const ghostDecorations = EditorView.decorations.compute([ghostField], (state): DecorationSet => {
  const ghost = state.field(ghostField)
  if (!ghost) return Decoration.none
  const pos = Math.min(ghost.pos, state.doc.length)
  return Decoration.set([Decoration.widget({ widget: new GhostWidget(ghost.text), side: 1 }).range(pos)])
})

function dismiss(view: EditorView): void {
  if (!view.state.field(ghostField)) return
  view.dispatch({ effects: setGhost.of(null) })
}

function accept(view: EditorView): boolean {
  const ghost = view.state.field(ghostField)
  if (!ghost) return false
  if (view.dom.querySelector('.cm-tooltip-autocomplete')) return false
  view.dispatch({
    changes: { from: ghost.pos, insert: ghost.text },
    selection: { anchor: ghost.pos + ghost.text.length },
    effects: setGhost.of(null),
    userEvent: 'input.complete'
  })
  return true
}

function overlapLength(before: string, suggestion: string): number {
  const limit = Math.min(before.length, suggestion.length, 24)
  for (let length = limit; length > 1; length -= 1) {
    if (before.endsWith(suggestion.slice(0, length))) return length
  }
  return 0
}

const requestPlugin = ViewPlugin.fromClass(
  class {
    private timer: number | null = null
    private seq = 0

    constructor(private readonly view: EditorView) {}

    update(update: ViewUpdate): void {
      if (!update.docChanged) return
      if (this.timer != null) window.clearTimeout(this.timer)
      this.timer = window.setTimeout(() => {
        this.timer = null
        void this.request()
      }, 850)
    }

    destroy(): void {
      if (this.timer != null) window.clearTimeout(this.timer)
    }

    private async request(): Promise<void> {
      const view = this.view
      if (!view.hasFocus) return
      const state = view.state
      const selection = state.selection.main
      if (!selection.empty) return
      const pos = selection.head
      const line = state.doc.lineAt(pos)
      const beforeLine = state.doc.sliceString(line.from, pos)
      const trimmed = beforeLine.trimEnd()
      if (trimmed.length < 3) return
      if (trimmed.endsWith(':') || trimmed.endsWith('(') || trimmed.endsWith(',')) return

      const prefix = state.doc.sliceString(Math.max(0, pos - 5000), pos)
      const seq = ++this.seq
      let suggestion = ''
      try {
        suggestion = await window.smartide.aiComplete(prefix)
      } catch {
        return
      }
      if (seq !== this.seq || !suggestion) return

      const current = this.view.state
      if (!this.view.hasFocus) return
      if (!current.selection.main.empty || current.selection.main.head !== pos) return
      if (current.doc.length !== state.doc.length) return

      const overlap = overlapLength(trimmed, suggestion)
      const text = suggestion.slice(overlap).trimEnd()
      if (!text) return
      if (trimmed.endsWith(text)) return
      this.view.dispatch({ effects: setGhost.of({ pos, text }) })
    }
  }
)

const ghostKeymap = Prec.highest(
  keymap.of([
    { key: 'Tab', run: accept },
    {
      key: 'Escape',
      run: (view) => {
        if (view.dom.querySelector('.cm-tooltip-autocomplete')) return false
        if (!view.state.field(ghostField)) return false
        dismiss(view)
        return true
      }
    }
  ])
)

export function aiCompletion(): Extension {
  return [ghostField, ghostDecorations, requestPlugin, ghostKeymap]
}
