import { app, net } from 'electron'
import { join } from 'node:path'
import { IPC } from '../shared/ipc'
import type { SttProvider, SttResult, SttStateInfo, SttStatus } from '../shared/types'
import { resolveGroqKey } from './settings'

const LOCAL_FALLBACK_MODEL = 'Xenova/whisper-base.en'
const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions'
const GROQ_MODEL = 'whisper-large-v3-turbo'
const GROQ_TIMEOUT_MS = 12_000
const GROQ_PROMPT =
  'Technical interview about agentic AI. Terms: LangGraph, MCP, A2A, agent, tool call, rate limiter, token bucket, prompt injection, hallucination, guardrails, observability, authentication, authorization, semantic memory, episodic memory, checkpointing, Azure Front Door, APIM, Entra ID, PostgreSQL, Kubernetes, Redis, RBAC, policy engine, kill switch.'

type AsrOutput = { text?: string } | Array<{ text?: string }>
type Asr = (audio: Float32Array) => Promise<AsrOutput>

let fetchPatched = false

// Node's bundled CAs miss corporate/AV root certificates; Electron's net stack uses the OS store.
function installElectronFetch(): void {
  if (fetchPatched) return
  fetchPatched = true
  const originalFetch = globalThis.fetch
  globalThis.fetch = ((input: unknown, init?: unknown) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : (input as { url: string }).url
    let hostname = ''
    try {
      hostname = new URL(url).hostname
    } catch {
      return originalFetch(input as RequestInfo, init as RequestInit)
    }
    if (hostname.endsWith('huggingface.co') || hostname.endsWith('hf.co')) {
      return net.fetch(url, init as RequestInit)
    }
    return originalFetch(input as RequestInfo, init as RequestInit)
  }) as typeof fetch
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function normalizeText(text: string | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim()
}

export class SttService {
  private transcriber: Asr | null = null
  private loading: Promise<Asr> | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private readonly model = process.env.SMARTIDE_STT_MODEL?.trim() || LOCAL_FALLBACK_MODEL

  constructor(private readonly send: (channel: string, ...args: unknown[]) => void) {}

  status(): SttStatus {
    return {
      localModel: this.model,
      localReady: this.transcriber != null,
      groqConfigured: resolveGroqKey() != null
    }
  }

  transcribe(samples: Float32Array): Promise<SttResult> {
    const audio = samples instanceof Float32Array ? samples : new Float32Array(0)
    const task = this.queue.then(() => this.run(audio))
    this.queue = task.catch(() => undefined)
    return task
  }

  private emit(state: SttStateInfo['state'], provider: SttProvider): void {
    this.send(IPC.sttState, { state, provider })
  }

  private async run(audio: Float32Array): Promise<SttResult> {
    if (audio.length < 3200) return { ok: true, text: '', provider: 'none' }
    try {
      const groqKey = resolveGroqKey()
      let groqError = ''
      if (groqKey) {
        try {
          this.emit('transcribing', 'groq')
          const text = await this.groqTranscribe(groqKey, audio)
          if (text) return { ok: true, text, provider: 'groq' }
        } catch (error) {
          groqError = messageOf(error)
          console.error('Groq speech-to-text failed:', groqError)
        }
      }

      try {
        const text = await this.localTranscribe(audio)
        return { ok: true, text, provider: 'local' }
      } catch (error) {
        const localError = messageOf(error)
        console.error('Local speech-to-text failed:', localError)
        return {
          ok: false,
          text: '',
          provider: groqKey ? 'groq' : 'local',
          error: groqError
            ? `Groq failed (${groqError}); local model failed (${localError}).`
            : `${localError} Add a Groq API key in Settings for accurate transcription.`
        }
      }
    } finally {
      this.emit('idle', 'none')
    }
  }

  private async localTranscribe(audio: Float32Array): Promise<string> {
    if (process.platform === 'darwin' && process.arch === 'x64') {
      throw new Error(
        'Local Whisper is bundled for Apple Silicon only. Add a Groq API key in Settings to transcribe on an Intel Mac.'
      )
    }
    let transcriber = this.transcriber
    if (!transcriber) {
      this.emit('loading', 'local')
      transcriber = await this.loadLocal()
    }
    this.emit('transcribing', 'local')
    const output = await transcriber(audio)
    const first = Array.isArray(output) ? output[0] : output
    return normalizeText(first?.text)
  }

  private loadLocal(): Promise<Asr> {
    if (this.loading) return this.loading
    this.loading = (async () => {
      installElectronFetch()
      const { pipeline, env } = await import('@huggingface/transformers')
      env.cacheDir = join(app.getPath('userData'), 'models')
      env.allowRemoteModels = true
      const created = await pipeline('automatic-speech-recognition', this.model, {
        dtype: 'q8'
      })
      this.transcriber = created as unknown as Asr
      return this.transcriber
    })()
    this.loading.catch(() => {
      this.loading = null
    })
    return this.loading
  }

  private async groqTranscribe(key: string, audio: Float32Array): Promise<string> {
    const form = new FormData()
    form.append('file', new Blob([encodeWav(audio)], { type: 'audio/wav' }), 'segment.wav')
    form.append('model', GROQ_MODEL)
    form.append('language', 'en')
    form.append('prompt', GROQ_PROMPT)
    form.append('response_format', 'json')
    form.append('temperature', '0')

    const response = await net.fetch(GROQ_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.timeout(GROQ_TIMEOUT_MS)
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`Groq returned ${response.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`)
    }
    const payload = (await response.json()) as { text?: string }
    return normalizeText(payload.text)
  }
}

function encodeWav(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(buffer)
  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true)
  view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  let offset = 44
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, Math.round(clamped * 32767), true)
    offset += 2
  }
  return new Uint8Array(buffer)
}
