import { spawn, type ChildProcessByStdio } from 'node:child_process'
import type { Readable } from 'node:stream'
import type { WebContents } from 'electron'
import { IPC } from '../shared/ipc'
import {
  LINUX_AUDIO_FRAME_SAMPLES,
  LINUX_AUDIO_RATE,
  Pcm16FrameSplitter,
  frameLevel,
  linuxAudioHint
} from './linuxAudioCore.ts'

const PAREC_ARGS = [
  '--device=@DEFAULT_MONITOR@',
  '--format=s16le',
  `--rate=${LINUX_AUDIO_RATE}`,
  '--channels=1',
  '--latency-msec=100',
  '--raw'
]

// Streams the default PulseAudio/PipeWire output monitor into the renderer's VAD.
export class LinuxSystemAudio {
  private child: ChildProcessByStdio<null, Readable, Readable> | null = null
  private target: WebContents | null = null
  private splitter = new Pcm16FrameSplitter(LINUX_AUDIO_FRAME_SAMPLES)
  private stderr = ''

  async start(target: WebContents): Promise<void> {
    if (process.platform !== 'linux') {
      throw new Error('PulseAudio system audio capture is only available on Linux.')
    }
    this.stop()
    this.target = target
    this.stderr = ''
    this.splitter = new Pcm16FrameSplitter(LINUX_AUDIO_FRAME_SAMPLES)

    const child = spawn('parec', PAREC_ARGS, { stdio: ['ignore', 'pipe', 'pipe'] })
    this.child = child

    await new Promise<void>((resolve, reject) => {
      let settled = false
      child.once('spawn', () => {
        settled = true
        resolve()
      })
      child.once('error', (error: NodeJS.ErrnoException) => {
        if (settled) return
        settled = true
        if (this.child === child) this.child = null
        reject(new Error(linuxAudioHint(error.message)))
      })
    })

    child.stdout.on('data', (chunk: Buffer) => {
      if (this.child !== child) return
      for (const frame of this.splitter.push(chunk)) {
        if (!this.target || this.target.isDestroyed()) continue
        this.target.send(IPC.audioLinuxSegment, frame)
        this.target.send(IPC.audioLinuxLevel, frameLevel(frame))
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (this.child !== child) return
      const remaining = 600 - this.stderr.length
      if (remaining > 0) this.stderr += chunk.toString('utf8').slice(0, remaining)
    })
    child.on('close', (code, signal) => {
      if (this.child !== child) return
      this.child = null
      const target = this.target
      this.target = null
      if (!target || target.isDestroyed()) return
      if (code !== 0) {
        const detail = this.stderr.trim()
        target.send(
          IPC.audioLinuxError,
          linuxAudioHint(
            detail || `parec exited with ${signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`}`
          )
        )
      }
      target.send(IPC.audioLinuxEnded)
    })
  }

  stop(): void {
    const child = this.child
    this.child = null
    const target = this.target
    this.target = null
    if (child && !child.killed) child.kill()
    if (target && !target.isDestroyed()) target.send(IPC.audioLinuxEnded)
  }

  dispose(): void {
    this.stop()
  }
}
