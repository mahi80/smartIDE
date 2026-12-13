import { useEffect, useRef } from 'react'
import type { ReactElement } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'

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
      theme: {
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
        brightWhite: '#ffffff'
      }
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    termRef.current = term
    fitRef.current = fit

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
      typed.dispose()
      offData()
      offExit()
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
