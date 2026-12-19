import { useEffect, useRef } from 'react'
import type { ReactElement } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { readTheme, subscribeTheme, type ThemeMode } from './theme'

function terminalTheme(mode: ThemeMode) {
  if (mode === 'light') {
    return {
      background: '#ffffff',
      foreground: '#1f2328',
      cursor: '#2563eb',
      selectionBackground: 'rgba(37, 99, 235, 0.22)',
      black: '#24292f',
      red: '#cf222e',
      green: '#116329',
      yellow: '#9a6700',
      blue: '#0550ae',
      magenta: '#8250df',
      cyan: '#1b7c83',
      white: '#6e7781',
      brightBlack: '#57606a',
      brightRed: '#a40e26',
      brightGreen: '#1a7f37',
      brightYellow: '#7d4e00',
      brightBlue: '#0969da',
      brightMagenta: '#6639ba',
      brightCyan: '#0e6f73',
      brightWhite: '#24292f',
      scrollbarSliderBackground: 'rgba(31, 35, 40, 0.24)',
      scrollbarSliderHoverBackground: 'rgba(31, 35, 40, 0.36)',
      scrollbarSliderActiveBackground: 'rgba(31, 35, 40, 0.46)'
    }
  }
  if (mode === 'blue') {
    return {
      background: '#0a1b36',
      foreground: '#deebff',
      cursor: '#579dff',
      selectionBackground: 'rgba(56, 139, 255, 0.35)',
      black: '#1b2a47',
      red: '#ff7b86',
      green: '#98c379',
      yellow: '#e5c07b',
      blue: '#61afef',
      magenta: '#c678dd',
      cyan: '#56b6c2',
      white: '#c7d5ee',
      brightBlack: '#5c7398',
      brightRed: '#ff9aa2',
      brightGreen: '#b6e3a0',
      brightYellow: '#ffd79a',
      brightBlue: '#8cc8ff',
      brightMagenta: '#e0a6f0',
      brightCyan: '#7fd6e0',
      brightWhite: '#ffffff',
      scrollbarSliderBackground: 'rgba(179, 212, 255, 0.25)',
      scrollbarSliderHoverBackground: 'rgba(179, 212, 255, 0.4)',
      scrollbarSliderActiveBackground: 'rgba(179, 212, 255, 0.55)'
    }
  }
  return {
    background: '#07090d',
    foreground: '#d6dbe7',
    cursor: '#8ea4ff',
    selectionBackground: 'rgba(95, 124, 247, 0.35)',
    black: '#1b1f27',
    red: '#e06c75',
    green: '#98c379',
    yellow: '#e5c07b',
    blue: '#61afef',
    magenta: '#c678dd',
    cyan: '#56b6c2',
    white: '#abb2bf',
    brightBlack: '#4a5263',
    brightRed: '#ff7b86',
    brightGreen: '#b6e3a0',
    brightYellow: '#ffd79a',
    brightBlue: '#8cc8ff',
    brightMagenta: '#e0a6f0',
    brightCyan: '#7fd6e0',
    brightWhite: '#ffffff',
    scrollbarSliderBackground: 'rgba(160, 174, 204, 0.25)',
    scrollbarSliderHoverBackground: 'rgba(160, 174, 204, 0.4)',
    scrollbarSliderActiveBackground: 'rgba(160, 174, 204, 0.55)'
  }
}

interface TerminalPaneProps {
  workspace: string | null
  active: boolean
  focusToken?: number
  command?: { text: string; nonce: number } | null
}

export function TerminalPane({
  workspace,
  active,
  focusToken = 0,
  command = null
}: TerminalPaneProps): ReactElement {
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const idRef = useRef<string | null>(null)
  const handledFocus = useRef(focusToken)
  const handledCommand = useRef<number | null>(command?.nonce ?? null)
  const pendingCommand = useRef<string | null>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const term = new Terminal({
      fontFamily: "'Cascadia Code', 'Cascadia Mono', Consolas, 'Courier New', monospace",
      fontSize: 12,
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 6000,
      theme: terminalTheme(readTheme())
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    termRef.current = term
    fitRef.current = fit
    const offTheme = subscribeTheme((mode) => {
      term.options.theme = terminalTheme(mode)
    })

    let swallowEnter = false
    const copySelection = (clear: boolean): boolean => {
      if (!term.hasSelection()) return false
      const selection = term.getSelection()
      if (!selection) return false
      void window.smartide.copy(selection).catch(() => undefined)
      if (clear) term.clearSelection()
      return true
    }
    const pasteFromClipboard = (): void => {
      window.smartide
        .readClipboard()
        .then((text) => {
          if (typeof text === 'string' && text.length > 0) term.paste(text)
          term.focus()
        })
        .catch(() => term.focus())
    }
    term.attachCustomKeyEventHandler((event) => {
      if (swallowEnter && event.key === 'Enter') {
        event.preventDefault()
        if (event.type === 'keyup') swallowEnter = false
        return false
      }
      if (event.type !== 'keydown' || event.isComposing) return true
      const key = event.key.toLowerCase()
      const primary = event.ctrlKey || event.metaKey
      if (key === 'enter' && !primary && !event.altKey && !event.shiftKey && term.hasSelection()) {
        event.preventDefault()
        copySelection(true)
        swallowEnter = true
        return false
      }
      if (primary && (key === 'c' || key === 'insert') && term.hasSelection()) {
        event.preventDefault()
        copySelection(false)
        return false
      }
      if ((primary && key === 'v') || (!primary && event.shiftKey && key === 'insert')) {
        event.preventDefault()
        pasteFromClipboard()
        return false
      }
      return true
    })
    const onContextMenu = (event: MouseEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      pasteFromClipboard()
    }
    host.addEventListener('contextmenu', onContextMenu)

    const safeFit = (): void => {
      try {
        fit.fit()
        const id = idRef.current
        if (id) window.smartide.terminal.resize(id, term.cols, term.rows)
      } catch {
        /* pane hidden or not laid out yet */
      }
    }

    const typed = term.onData((data) => {
      const id = idRef.current
      if (id) window.smartide.terminal.write(id, data)
    })
    const offData = window.smartide.terminal.onData((id, data) => {
      if (id === idRef.current) term.write(data)
    })
    const offExit = window.smartide.terminal.onExit((id, exit) => {
      if (id !== idRef.current) return
      idRef.current = null
      term.write(
        `\r\n[process exited with code ${exit.code}] — use Restart to start a new session.\r\n`
      )
    })

    safeFit()
    let disposed = false
    window.smartide.terminal
      .start(workspace)
      .then((info) => {
        if (disposed) {
          void window.smartide.terminal.kill(info.id)
          return
        }
        idRef.current = info.id
        safeFit()
        const pending = pendingCommand.current
        if (pending) {
          pendingCommand.current = null
          window.smartide.terminal.write(info.id, `${pending}\r`)
          term.focus()
        }
      })
      .catch((error: unknown) => {
        term.write(
          `Failed to start terminal: ${error instanceof Error ? error.message : String(error)}\r\n`
        )
      })

    const observer = new ResizeObserver(() => safeFit())
    observer.observe(host)

    return () => {
      disposed = true
      observer.disconnect()
      host.removeEventListener('contextmenu', onContextMenu)
      typed.dispose()
      offData()
      offExit()
      offTheme()
      const id = idRef.current
      idRef.current = null
      if (id) void window.smartide.terminal.kill(id)
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!active || focusToken === handledFocus.current) return
    handledFocus.current = focusToken
    const frame = window.requestAnimationFrame(() => {
      const term = termRef.current
      if (!term) return
      try {
        fitRef.current?.fit()
        const id = idRef.current
        if (id) window.smartide.terminal.resize(id, term.cols, term.rows)
        term.focus()
      } catch {
        /* pane not laid out yet */
      }
    })
    return () => window.cancelAnimationFrame(frame)
  }, [active, focusToken])

  useEffect(() => {
    if (!command || handledCommand.current === command.nonce) return
    handledCommand.current = command.nonce
    const id = idRef.current
    if (id) {
      window.smartide.terminal.write(id, `${command.text}\r`)
      termRef.current?.focus()
      return
    }
    pendingCommand.current = command.text
  }, [command])

  return <div className="terminal-host" ref={hostRef} />
}
