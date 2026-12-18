import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { MeetInputEvent, MeetMouseButton } from '../../shared/types'
import { sanitizeMeetInput } from '../../shared/meetingCore.ts'

export interface RemoteInputOptions {
  fake?: boolean
  platform?: NodeJS.Platform
  writeClipboard?: (text: string) => void
  reportError?: (message: string) => void
  screenSize?: () => { width: number; height: number }
}

const READY_TIMEOUT_MS = 25_000
const MAX_PENDING_EVENTS = 250
const FAKE_LOG_KEY = '__smartideRemoteInput'

const VK_KEYS: Record<string, number> = {
  Enter: 0x0d,
  Backspace: 0x08,
  Tab: 0x09,
  Escape: 0x1b,
  Delete: 0x2e,
  Insert: 0x2d,
  Home: 0x24,
  End: 0x23,
  PageUp: 0x21,
  PageDown: 0x22,
  ArrowLeft: 0x25,
  ArrowUp: 0x26,
  ArrowRight: 0x27,
  ArrowDown: 0x28,
  Shift: 0x10,
  Control: 0x11,
  Alt: 0x12,
  Meta: 0x5b,
  CapsLock: 0x14
}

const X11_KEYS: Record<string, string> = {
  Enter: 'Return',
  Backspace: 'BackSpace',
  Tab: 'Tab',
  Escape: 'Escape',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'Prior',
  PageDown: 'Next',
  ArrowLeft: 'Left',
  ArrowUp: 'Up',
  ArrowRight: 'Right',
  ArrowDown: 'Down',
  Shift: 'Shift_L',
  Control: 'Control_L',
  Alt: 'Alt_L',
  Meta: 'Control_L',
  CapsLock: 'Caps_Lock'
}

const X11_BUTTONS: Record<MeetMouseButton, string> = {
  left: '1',
  middle: '2',
  right: '3'
}

const MAC_MODIFIERS: Record<string, string> = {
  Shift: 'shift',
  Control: 'ctrl',
  Alt: 'alt',
  Meta: 'cmd'
}

const MAC_KEYS: Record<string, string> = {
  Enter: 'return',
  Backspace: 'delete',
  Tab: 'tab',
  Escape: 'esc',
  Delete: 'fwd-delete',
  Home: 'home',
  End: 'end',
  PageUp: 'page-up',
  PageDown: 'page-down',
  ArrowLeft: 'arrow-left',
  ArrowUp: 'arrow-up',
  ArrowRight: 'arrow-right',
  ArrowDown: 'arrow-down'
}

function functionKeyNumber(key: string): number | null {
  const match = /^F([1-9]|1[0-9]|2[0-4])$/.exec(key)
  return match ? Number(match[1]) : null
}

function virtualKey(key: string): number | null {
  if (VK_KEYS[key] !== undefined) return VK_KEYS[key]
  const fn = functionKeyNumber(key)
  if (fn !== null) return 0x70 + (fn - 1)
  if (key.length !== 1) return null
  const code = key.toUpperCase().charCodeAt(0)
  return code >= 0x20 && code <= 0x7e ? code : null
}

function x11Key(key: string): string | null {
  if (X11_KEYS[key]) return X11_KEYS[key]
  if (functionKeyNumber(key) !== null) return key
  if (key === ' ') return 'space'
  if (/^[A-Za-z0-9]$/.test(key)) return key
  return null
}

function macKey(key: string): string | null {
  if (MAC_KEYS[key]) return MAC_KEYS[key]
  const fn = functionKeyNumber(key)
  if (fn !== null && fn <= 16) return `f${fn}`
  if (key === ' ') return 'space'
  return null
}

function wheelNotches(deltaY: number): number {
  if (!deltaY) return 0
  return Math.max(1, Math.min(30, Math.round(Math.abs(deltaY) / 100)))
}

function unit(value: number): string {
  return Math.min(1, Math.max(0, value)).toFixed(5)
}

const CSHARP_HELPER = `
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;

public static class SmartRemoteInput {
  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx;
    public int dy;
    public uint mouseData;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Explicit)]
  public struct INPUTUNION {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public INPUTUNION u;
  }

  [DllImport("user32.dll", SetLastError = true)]
  static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")]
  static extern uint MapVirtualKey(uint uCode, uint uMapType);
  [DllImport("user32.dll")]
  static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")]
  static extern bool SetCursorPos(int X, int Y);

  const uint INPUT_MOUSE = 0;
  const uint INPUT_KEYBOARD = 1;
  const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
  const uint KEYEVENTF_KEYUP = 0x0002;
  const uint KEYEVENTF_UNICODE = 0x0004;
  const uint MOUSEEVENTF_WHEEL = 0x0800;
  const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  const uint MOUSEEVENTF_LEFTUP = 0x0004;
  const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
  const uint MOUSEEVENTF_RIGHTUP = 0x0010;
  const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
  const uint MOUSEEVENTF_MIDDLEUP = 0x0040;

  static readonly HashSet<int> heldKeys = new HashSet<int>();
  static int heldButtons = 0;

  static void Send(INPUT input) {
    INPUT[] list = new INPUT[1];
    list[0] = input;
    SendInput(1, list, Marshal.SizeOf(typeof(INPUT)));
  }

  static bool Extended(int vk) {
    if (vk >= 0x21 && vk <= 0x28) return true;
    if (vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0x90) return true;
    if (vk == 0xA3 || vk == 0xA5) return true;
    return false;
  }

  public static void Move(double nx, double ny) {
    int width = GetSystemMetrics(0);
    int height = GetSystemMetrics(1);
    if (width < 2 || height < 2) return;
    int x = (int)Math.Round(nx * (width - 1));
    int y = (int)Math.Round(ny * (height - 1));
    SetCursorPos(x, y);
  }

  public static void Button(string button, bool down) {
    uint flag;
    int bit;
    if (button == "right") {
      flag = down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP;
      bit = 2;
    } else if (button == "middle") {
      flag = down ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP;
      bit = 4;
    } else {
      flag = down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP;
      bit = 1;
    }
    if (down) heldButtons = heldButtons | bit;
    else heldButtons = heldButtons & ~bit;
    INPUT input = new INPUT();
    input.type = INPUT_MOUSE;
    input.u.mi.dwFlags = flag;
    Send(input);
  }

  public static void Wheel(int delta) {
    INPUT input = new INPUT();
    input.type = INPUT_MOUSE;
    input.u.mi.dwFlags = MOUSEEVENTF_WHEEL;
    input.u.mi.mouseData = unchecked((uint)delta);
    Send(input);
  }

  public static void Key(int vk, bool down) {
    if (down) heldKeys.Add(vk);
    else heldKeys.Remove(vk);
    INPUT input = new INPUT();
    input.type = INPUT_KEYBOARD;
    input.u.ki.wVk = (ushort)vk;
    input.u.ki.wScan = (ushort)MapVirtualKey((uint)vk, 0);
    input.u.ki.dwFlags = (down ? 0u : KEYEVENTF_KEYUP) | (Extended(vk) ? KEYEVENTF_EXTENDEDKEY : 0u);
    Send(input);
  }

  public static void Text(string text) {
    for (int i = 0; i < text.Length; i++) {
      ushort ch = (ushort)text[i];
      INPUT down = new INPUT();
      down.type = INPUT_KEYBOARD;
      down.u.ki.wScan = ch;
      down.u.ki.dwFlags = KEYEVENTF_UNICODE;
      Send(down);
      INPUT up = new INPUT();
      up.type = INPUT_KEYBOARD;
      up.u.ki.wScan = ch;
      up.u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
      Send(up);
    }
  }

  public static void Paste() {
    Key(0x11, true);
    Key(0x56, true);
    Key(0x56, false);
    Key(0x11, false);
  }

  public static void ReleaseAll() {
    if ((heldButtons & 1) != 0) Button("left", false);
    if ((heldButtons & 2) != 0) Button("right", false);
    if ((heldButtons & 4) != 0) Button("middle", false);
    int[] keys = new int[heldKeys.Count];
    heldKeys.CopyTo(keys);
    for (int i = 0; i < keys.Length; i++) Key(keys[i], false);
    heldKeys.Clear();
  }
}
`

function windowsHelperScript(): string {
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    "$code = @'",
    ...CSHARP_HELPER.split('\n'),
    "'@",
    'Add-Type -TypeDefinition $code -Language CSharp',
    "[Console]::Out.WriteLine('ready')",
    '[Console]::Out.Flush()',
    'try {',
    '  while ($true) {',
    '    $line = [Console]::In.ReadLine()',
    '    if ($null -eq $line) { break }',
    "    if ($line -eq 'q') { break }",
    "    $parts = $line.Split(' ')",
    '    switch ($parts[0]) {',
    "      'm' { [SmartRemoteInput]::Move([double]$parts[1], [double]$parts[2]) }",
    "      'b' { [SmartRemoteInput]::Button($parts[1], $parts[2] -eq 'down') }",
    "      'w' { [SmartRemoteInput]::Wheel([int]$parts[1]) }",
    "      'k' { [SmartRemoteInput]::Key([int]$parts[1], $parts[2] -eq 'down') }",
    "      't' { [SmartRemoteInput]::Text([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[1]))) }",
    "      'v' { [SmartRemoteInput]::Paste() }",
    '    }',
    '  }',
    '} finally {',
    '  [SmartRemoteInput]::ReleaseAll()',
    '}'
  ]
  return lines.join('\r\n') + '\r\n'
}

export class RemoteInput {
  private readonly fake: boolean
  private readonly platform: NodeJS.Platform
  private readonly writeClipboard: (text: string) => void
  private readonly reportError: (message: string) => void
  private readonly screenSize: (() => { width: number; height: number }) | null
  private active = false
  private helperReady = false
  private starting: Promise<void> | null = null
  private pending: MeetInputEvent[] = []
  private helper: ChildProcessWithoutNullStreams | null = null
  private failed = false
  private linuxSize = { width: 0, height: 0 }
  private macSize = { width: 0, height: 0 }
  private macHeldLeft: { x: number; y: number } | null = null
  private readonly heldKeys = new Map<string, string>()
  private readonly heldButtons = new Set<MeetMouseButton>()

  constructor(options: RemoteInputOptions = {}) {
    this.fake = options.fake === true
    this.platform = options.platform ?? process.platform
    this.writeClipboard = options.writeClipboard ?? (() => undefined)
    this.reportError = options.reportError ?? (() => undefined)
    this.screenSize = options.screenSize ?? null
    if (this.fake) {
      const holder = globalThis as unknown as Record<string, unknown>
      holder[FAKE_LOG_KEY] = []
    }
  }

  get isActive(): boolean {
    return this.active
  }

  start(): Promise<void> {
    if (this.active) return this.starting ?? Promise.resolve()
    this.active = true
    this.failed = false
    this.helperReady = false
    this.pending = []
    this.heldKeys.clear()
    this.heldButtons.clear()
    this.macHeldLeft = null

    if (this.fake) {
      this.helperReady = true
      this.starting = Promise.resolve()
      return this.starting
    }

    let run: Promise<void>
    if (this.platform === 'win32') run = this.startWindows()
    else if (this.platform === 'linux') run = this.startLinux()
    else if (this.platform === 'darwin') run = this.startMac()
    else {
      this.active = false
      return Promise.reject(new Error('Remote control is not supported on this computer.'))
    }

    const ready = run.then(
      () => {
        if (!this.active) return
        if (this.platform === 'win32' && !this.helper) return
        this.helperReady = true
        this.flushPending()
      },
      (error: unknown) => {
        this.starting = null
        this.active = false
        this.helperReady = false
        throw error
      }
    )
    this.starting = ready
    return ready
  }

  send(raw: MeetInputEvent): void {
    const event = sanitizeMeetInput(raw)
    if (!event || !this.active) return
    if (this.fake) {
      const holder = globalThis as unknown as Record<string, unknown>
      const log = holder[FAKE_LOG_KEY]
      if (Array.isArray(log)) (log as MeetInputEvent[]).push(event)
      return
    }
    if (!this.helperReady) {
      if (this.pending.length < MAX_PENDING_EVENTS) this.pending.push(event)
      return
    }
    this.dispatch(event)
  }

  stop(): void {
    this.active = false
    this.helperReady = false
    this.starting = null
    this.pending = []
    this.failed = false
    if (this.fake) {
      this.heldKeys.clear()
      this.heldButtons.clear()
      this.macHeldLeft = null
      return
    }
    if (this.platform === 'win32') {
      const child = this.helper
      this.helper = null
      if (child) {
        try {
          child.stdin.end('q\n')
        } catch {
          /* helper already gone */
        }
        const timer = setTimeout(() => {
          try {
            child.kill()
          } catch {
            /* already exited */
          }
        }, 1200)
        timer.unref()
      }
    } else {
      this.releaseHeldNative()
    }
    this.heldKeys.clear()
    this.heldButtons.clear()
    this.macHeldLeft = null
  }

  private flushPending(): void {
    const queued = this.pending.splice(0)
    for (const event of queued) this.dispatch(event)
  }

  private dispatch(event: MeetInputEvent): void {
    if (this.platform === 'win32') this.dispatchWindows(event)
    else if (this.platform === 'linux') this.dispatchLinux(event)
    else if (this.platform === 'darwin') this.dispatchMac(event)
  }

  private writeWindows(line: string): void {
    const helper = this.helper
    if (!helper || helper.killed || !helper.stdin.writable) return
    try {
      helper.stdin.write(`${line}\n`)
    } catch {
      /* the exit handler reports a closed helper */
    }
  }

  private dispatchWindows(event: MeetInputEvent): void {
    if (event.type === 'mouseMove') {
      this.writeWindows(`m ${unit(event.x)} ${unit(event.y)}`)
      return
    }
    if (event.type === 'mouseButton') {
      this.writeWindows(`m ${unit(event.x)} ${unit(event.y)}`)
      this.writeWindows(`b ${event.button} ${event.down ? 'down' : 'up'}`)
      return
    }
    if (event.type === 'wheel') {
      const notches = wheelNotches(event.deltaY)
      if (!notches) return
      const delta = (event.deltaY > 0 ? -1 : 1) * notches * 120
      this.writeWindows(`m ${unit(event.x)} ${unit(event.y)}`)
      this.writeWindows(`w ${delta}`)
      return
    }
    if (event.type === 'text') {
      this.writeWindows(`t ${Buffer.from(event.text, 'utf8').toString('base64')}`)
      return
    }
    if (event.type === 'key') {
      const vk = virtualKey(event.key)
      if (vk === null) return
      this.writeWindows(`k ${vk} ${event.down ? 'down' : 'up'}`)
      return
    }
    if (event.type === 'paste') {
      if (!this.writeClipboardSafely(event.text)) return
      this.writeWindows('v')
    }
  }

  private startWindows(): Promise<void> {
    const script = windowsHelperScript()
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const child = spawn(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        encoded
      ],
      { windowsHide: true, stdio: 'pipe' }
    )
    this.helper = child
    child.stdin.on('error', () => undefined)
    child.stdout.on('error', () => undefined)
    child.stderr.on('error', () => undefined)

    return new Promise<void>((resolve, reject) => {
      let settled = false
      let timer: NodeJS.Timeout | null = null
      let stderr = ''
      let buffer = ''

      const failStart = (message: string): void => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        if (this.helper === child) this.helper = null
        this.helperReady = false
        try {
          child.kill()
        } catch {
          /* already exited */
        }
        if (!this.active) {
          resolve()
          return
        }
        this.active = false
        reject(new Error(message))
      }

      timer = setTimeout(() => {
        failStart('Remote control helper did not start in time.')
      }, READY_TIMEOUT_MS)
      timer.unref()

      child.stdout.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8')
        if (!settled && buffer.includes('ready')) {
          settled = true
          if (timer) clearTimeout(timer)
          if (this.helper !== child || !this.active) {
            try {
              child.kill()
            } catch {
              /* already exited */
            }
            resolve()
            return
          }
          resolve()
        }
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = `${stderr}${chunk.toString('utf8')}`.slice(-2000)
      })
      child.on('error', (error) => {
        failStart(`Remote control helper failed: ${error.message}`)
      })
      child.on('exit', () => {
        if (!settled) {
          const detail = stderr.trim()
          failStart(
            detail
              ? `Remote control could not start: ${detail}`
              : 'Remote control helper stopped before it was ready.'
          )
          return
        }
        if (this.helper !== child) return
        this.helper = null
        this.helperReady = false
        this.failRuntime('Remote control stopped because the input helper closed unexpectedly.')
      })
    })
  }

  private startLinux(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      execFile('xdotool', ['getdisplaygeometry'], { timeout: 5000 }, (error, stdout) => {
        if (!this.active) {
          resolve()
          return
        }
        if (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code === 'ENOENT') {
            reject(
              new Error(
                'Remote control on Linux needs xdotool. Install it with: sudo apt install xdotool'
              )
            )
          } else {
            reject(new Error('Remote control on Linux needs an X11 session with xdotool.'))
          }
          return
        }
        const match = /^\s*(\d+)\s+(\d+)/m.exec(String(stdout))
        const width = match ? Number(match[1]) : 0
        const height = match ? Number(match[2]) : 0
        if (!width || !height) {
          reject(new Error('Could not read the screen size for remote control.'))
          return
        }
        this.linuxSize = { width, height }
        resolve()
      })
    })
  }

  private linuxPoint(x: number, y: number): { x: number; y: number } {
    return {
      x: Math.round(Math.min(1, Math.max(0, x)) * (this.linuxSize.width - 1)),
      y: Math.round(Math.min(1, Math.max(0, y)) * (this.linuxSize.height - 1))
    }
  }

  private dispatchLinux(event: MeetInputEvent): void {
    if (event.type === 'mouseMove') {
      const point = this.linuxPoint(event.x, event.y)
      this.runNative('xdotool', ['mousemove', String(point.x), String(point.y)])
      return
    }
    if (event.type === 'mouseButton') {
      const point = this.linuxPoint(event.x, event.y)
      if (event.down) this.heldButtons.add(event.button)
      else this.heldButtons.delete(event.button)
      this.runNative('xdotool', [
        'mousemove',
        String(point.x),
        String(point.y),
        event.down ? 'mousedown' : 'mouseup',
        X11_BUTTONS[event.button]
      ])
      return
    }
    if (event.type === 'wheel') {
      const notches = wheelNotches(event.deltaY)
      if (!notches) return
      const point = this.linuxPoint(event.x, event.y)
      this.runNative('xdotool', [
        'mousemove',
        String(point.x),
        String(point.y),
        'click',
        '--repeat',
        String(notches),
        event.deltaY > 0 ? '5' : '4'
      ])
      return
    }
    if (event.type === 'text') {
      this.runNative('xdotool', ['type', '--clearmodifiers', '--delay', '0', '--', event.text])
      return
    }
    if (event.type === 'key') {
      const keysym = x11Key(event.key)
      if (!keysym) return
      if (event.down) this.heldKeys.set(event.key, keysym)
      else this.heldKeys.delete(event.key)
      this.runNative('xdotool', [event.down ? 'keydown' : 'keyup', keysym])
      return
    }
    if (event.type === 'paste') {
      if (!this.writeClipboardSafely(event.text)) return
      this.runNative('xdotool', ['key', 'ctrl+v'])
    }
  }

  private startMac(): Promise<void> {
    const size = this.screenSize?.() ?? null
    if (!size || size.width < 2 || size.height < 2) {
      this.active = false
      return Promise.reject(new Error('Could not read the screen size for remote control.'))
    }
    this.macSize = { width: size.width, height: size.height }
    return new Promise<void>((resolve, reject) => {
      execFile('cliclick', ['p'], { timeout: 5000 }, (error) => {
        if (!this.active) {
          resolve()
          return
        }
        if (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code === 'ENOENT') {
            reject(
              new Error(
                'Remote control on macOS needs cliclick. Install it with: brew install cliclick'
              )
            )
          } else {
            reject(
              new Error(
                'Could not start cliclick for remote control. Allow Accessibility access for SmartIDE.'
              )
            )
          }
          return
        }
        resolve()
      })
    })
  }

  private macPoint(x: number, y: number): { x: number; y: number } {
    return {
      x: Math.round(Math.min(1, Math.max(0, x)) * (this.macSize.width - 1)),
      y: Math.round(Math.min(1, Math.max(0, y)) * (this.macSize.height - 1))
    }
  }

  private dispatchMac(event: MeetInputEvent): void {
    if (event.type === 'mouseMove') {
      const point = this.macPoint(event.x, event.y)
      this.runNative('cliclick', [`m:${point.x},${point.y}`])
      return
    }
    if (event.type === 'mouseButton') {
      const point = this.macPoint(event.x, event.y)
      if (event.button === 'left') {
        if (event.down) {
          this.heldButtons.add('left')
          this.macHeldLeft = point
          this.runNative('cliclick', [`dd:${point.x},${point.y}`])
        } else {
          this.heldButtons.delete('left')
          this.macHeldLeft = null
          this.runNative('cliclick', [`du:${point.x},${point.y}`])
        }
      } else if (event.button === 'right' && event.down) {
        this.runNative('cliclick', [`rc:${point.x},${point.y}`])
      }
      return
    }
    if (event.type === 'text') {
      this.runNative('cliclick', [`t:${event.text}`])
      return
    }
    if (event.type === 'key') {
      const modifier = MAC_MODIFIERS[event.key]
      if (modifier) {
        if (event.down) {
          this.heldKeys.set(event.key, modifier)
          this.runNative('cliclick', [`kd:${modifier}`])
        } else {
          this.heldKeys.delete(event.key)
          this.runNative('cliclick', [`ku:${modifier}`])
        }
        return
      }
      if (!event.down) return
      const named = macKey(event.key)
      if (named) {
        this.runNative('cliclick', [`kp:${named}`])
        return
      }
      if (event.key.length === 1) this.runNative('cliclick', [`t:${event.key}`])
      return
    }
    if (event.type === 'paste') {
      if (!this.writeClipboardSafely(event.text)) return
      this.runNative(
        'osascript',
        ['-e', 'tell application "System Events" to keystroke "v" using command down'],
        'Could not paste on this Mac. Allow Accessibility access for System Events.'
      )
    }
  }

  private releaseHeldNative(): void {
    if (this.platform === 'linux') {
      for (const keysym of new Set(this.heldKeys.values())) {
        this.runNative('xdotool', ['keyup', keysym])
      }
      for (const button of this.heldButtons) {
        this.runNative('xdotool', ['mouseup', X11_BUTTONS[button]])
      }
      return
    }
    if (this.platform === 'darwin') {
      for (const modifier of new Set(this.heldKeys.values())) {
        this.runNative('cliclick', [`ku:${modifier}`])
      }
      if (this.macHeldLeft) {
        this.runNative('cliclick', [`du:${this.macHeldLeft.x},${this.macHeldLeft.y}`])
      }
    }
  }

  private runNative(command: string, args: string[], detail?: string): void {
    execFile(command, args, { timeout: 5000 }, (error) => {
      if (!error || !this.active) return
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        this.failRuntime(`Remote control needs ${command}, which is not installed.`)
      } else {
        this.failRuntime(detail ?? `Remote control command failed: ${error.message}`)
      }
    })
  }

  private writeClipboardSafely(text: string): boolean {
    try {
      this.writeClipboard(text)
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.failRuntime(`Could not copy to the clipboard: ${message}`)
      return false
    }
  }

  private failRuntime(message: string): void {
    if (this.failed) return
    this.failed = true
    this.active = false
    this.helperReady = false
    this.pending = []
    this.reportError(message)
  }
}
