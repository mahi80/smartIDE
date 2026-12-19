import Anthropic from '@anthropic-ai/sdk'
import { net } from 'electron'
import { unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IPC } from '../shared/ipc'
import type { EditorSnapshot, EvalProgress, EvalQuestion, Mode } from '../shared/types'
import { parseHighlightTag } from '../shared/highlightTag'
import {
  SYSTEM_PROMPT,
  buildAnswerPrompt,
  buildScreenContent,
  formatEditorContext,
  formatRunContext,
  formatScreenMemoryNote
} from './answerCore'
import { captureActiveDisplay } from './capture'
import type { ScreenRecorder } from './screenMemory'
import { SCREEN_HISTORY_FRAMES, type ScreenFrame } from './screenMemoryCore'
import { startClaudeCliRun, type ClaudeCliRun } from './claudeCli'
import type { EvalAnswerTiming } from './interviewEvalCore'
import { logError } from './log'
import { getDesignBrief, getPrepContext } from './prep'
import { startQoderRun, type QoderRun } from './qoder'
import {
  resolveApiKey,
  resolveBedrockModel,
  resolveClaudeCliModel,
  resolveClaudeMcpServers,
  resolveModel,
  resolveOpenRouterKey,
  resolveOpenRouterModel,
  resolveProvider,
  resolveQoderModel
} from './settings'
import { OPENROUTER_URL, compatHttpError } from './openRouterCore'
import { bedrockText, resolveBedrockConfig } from './bedrock'
import {
  isCompatProvider,
  resolveCompatTarget,
  type CompatProvider,
  type CompatTarget
} from './providerCompat'
import { getTranscriptContext } from './transcript'

type StreamRequest = Parameters<Anthropic['messages']['stream']>[0]
type MessageParam = Extract<StreamRequest['messages'][number], { role: 'user' | 'assistant' }>

const NO_KEY =
  'No Anthropic or OpenRouter API key. Add one in Settings, or set ANTHROPIC_API_KEY before launching SmartIDE.'
const OPENCODE_NO_KEY =
  'SmartIDE is set to the OpenCode backend, but no OpenCode API key is saved. Add one in Settings.'
const GEMINI_NO_KEY =
  'SmartIDE is set to Gemini, but no Gemini API key is saved. Add one in Settings.'
const BEDROCK_NO_KEY =
  'SmartIDE is set to Amazon Bedrock, but no AWS credentials are saved. Add access keys in Settings.'

interface OpenRouterChunk {
  error?: { message?: string }
  choices?: Array<{
    delta?: { content?: string | null }
    error?: { message?: string }
  }>
}

type OpenRouterContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

interface OpenRouterMessage {
  role: 'user' | 'assistant' | 'system'
  content: string | OpenRouterContentPart[]
}

const CAPTURE_PROMPTS: Record<Mode, string> = {
  plan: 'Analyze the attached screenshot. If it shows requirements or a task, produce an end-to-end plan: scope and assumptions, architecture and components, APIs and data model, non-functional coverage, milestones with acceptance criteria, risks, and tests. Short bold section labels and bullets; no full implementation.',
  solve:
    'Analyze the attached screenshot. If it shows a coding task (write, implement or solve something), give one bullet on the approach and complexity, then a complete correct implementation in one code block, then unit tests in a second code block covering empty input, case, duplicates and edge cases; do not change my files. Otherwise identify the code portion that answers the request, explain it in two to four one-line bullets (bugs and risks too), and end with one final line exactly like [HIGHLIGHT 12-34] using 1-based line numbers from my editor buffer.',
  explain:
    'Analyze the attached screenshot. Give two or three one-line bullets on what is shown and any bug or risk.'
}

export class AgentRunner {
  private history: MessageParam[] = []
  private busy = false
  private cancelRequested = false
  private activeStream: ReturnType<Anthropic['messages']['stream']> | null = null
  private activeAbort: AbortController | null = null
  private activeQoder: QoderRun | null = null
  private activeClaude: ClaudeCliRun | null = null
  private requestMode: Mode = 'explain'
  private evalCancelRequested = false
  private evalStream: ReturnType<Anthropic['messages']['stream']> | null = null
  private evalAbort: AbortController | null = null
  private evalQoder: QoderRun | null = null
  private evalClaude: ClaudeCliRun | null = null

  constructor(
    private readonly send: (channel: string, ...args: unknown[]) => void,
    private readonly getEditor: () => EditorSnapshot | null = () => null,
    private readonly getLastRun: () => { ok: boolean; stdout: string; stderr: string } | null = () =>
      null,
    private readonly sendIde: (channel: string, ...args: unknown[]) => void = () => undefined,
    private readonly getBuildSummary: () => Promise<string> | string = () => '',
    private readonly getAcceptanceSummary: () => Promise<string> | string = () => '',
    private readonly screenRecorder: ScreenRecorder | null = null
  ) {}

  private async answerContext(includePrep: boolean): Promise<string> {
    if (!includePrep) return ''
    const prep = await getPrepContext().catch(() => '')
    const design = await getDesignBrief().catch(() => '')
    const build = await Promise.resolve(this.getBuildSummary()).catch(() => '')
    const acceptance = await Promise.resolve(this.getAcceptanceSummary()).catch(() => '')
    const blocks = [prep, design].filter(Boolean)
    if (build.trim()) {
      blocks.push(
        `Live build status (current orchestrator plan and agent runs):\n${build.trim().slice(0, 3_000)}`
      )
    }
    if (acceptance.trim()) {
      blocks.push(
        `Acceptance traceability (saved design requirement -> plan step -> tests -> demo verification; cite these exact entries when relevant):\n${acceptance.trim().slice(0, 2_400)}`
      )
    }
    return blocks.join('\n\n')
  }

  async capture(mode: Mode): Promise<void> {
    if (!this.begin()) return
    this.requestMode = mode
    try {
      const provider = resolveProvider()
      const apiKey = provider === 'anthropic' ? resolveApiKey() : null
      if (provider === 'anthropic' && !apiKey && !resolveOpenRouterKey()) throw new Error(NO_KEY)

      this.send(IPC.captureState, 'capturing')
      let data: string
      try {
        data = (await captureActiveDisplay()).data
      } finally {
        this.send(IPC.captureState, 'idle')
      }

      this.send(IPC.agentStarted, { kind: 'capture', mode })
      const prompt = `[MODE: ${mode}] ${CAPTURE_PROMPTS[mode]}`
      const content: MessageParam['content'] = [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } },
        { type: 'text', text: prompt }
      ]
      if (provider === 'qoder') {
        await this.qoderTurn(prompt, data, false)
      } else if (provider === 'claude-cli') {
        await this.claudeTurn(prompt, data, false)
      } else if (isCompatProvider(provider)) {
        await this.compatTurn(provider, content, false)
      } else if (provider === 'bedrock') {
        await this.bedrockTurn(content, false)
      } else {
        await this.streamTurn(apiKey, content, false)
      }
    } catch (error) {
      this.send(IPC.agentError, friendlyError(error))
      this.busy = false
    }
  }

  async prompt(text: string, mode: Mode, includeEditor = true): Promise<void> {
    if (!this.begin()) return
    this.requestMode = mode
    try {
      const trimmed = text.trim()
      const snapshot = includeEditor ? this.getEditor() : null
      const editorBlock = formatEditorContext(snapshot)
      const selected = snapshot?.selection?.text.trim()
      const hasSelection = Boolean(selected && selected.length >= 12)
      if (!trimmed && !hasSelection) {
        throw new Error('Type a request or select code in the editor.')
      }

      const provider = resolveProvider()
      const apiKey = provider === 'anthropic' ? resolveApiKey() : null
      if (provider === 'anthropic' && !apiKey && !resolveOpenRouterKey()) throw new Error(NO_KEY)

      const request = trimmed || 'Explain the highlighted selection.'
      this.send(IPC.agentStarted, { kind: 'text', mode, text: request })
      const focus = hasSelection
        ? 'The request refers to the highlighted selection; use it as the primary code.\n\n'
        : ''
      const prompt = `[MODE: ${mode}] ${editorBlock}${focus}${request}`
      if (provider === 'qoder') {
        await this.qoderTurn(prompt)
      } else if (provider === 'claude-cli') {
        await this.claudeTurn(prompt)
      } else if (isCompatProvider(provider)) {
        await this.compatTurn(provider, [{ type: 'text', text: prompt }])
      } else if (provider === 'bedrock') {
        await this.bedrockTurn([{ type: 'text', text: prompt }])
      } else {
        await this.streamTurn(apiKey!, [{ type: 'text', text: prompt }])
      }
    } catch (error) {
      this.send(IPC.agentError, friendlyError(error))
      this.busy = false
    }
  }

  async answerCall(text: string, mode: Mode): Promise<void> {
    if (!this.begin()) return
    this.requestMode = mode
    try {
      const trimmed = text.trim()
      if (!trimmed) throw new Error('No question to answer.')

      const provider = resolveProvider()
      const apiKey = provider === 'anthropic' ? resolveApiKey() : null
      if (provider === 'anthropic' && !apiKey && !resolveOpenRouterKey()) throw new Error(NO_KEY)

      this.send(IPC.captureState, 'capturing')
      let current: ScreenFrame | null = null
      try {
        const shot = await captureActiveDisplay()
        current = this.screenRecorder?.record(shot) ?? { ...shot, at: Date.now() }
      } catch {
        current = null
      } finally {
        this.send(IPC.captureState, 'idle')
      }

      this.send(IPC.agentStarted, { kind: 'call', mode, text: trimmed })
      const transcript = await getTranscriptContext(6000, trimmed)
      const baseParts = {
        mode,
        question: trimmed,
        transcript,
        editorBlock: formatEditorContext(this.getEditor()),
        runBlock: formatRunContext(trimmed, this.getLastRun())
      }
      const prompt = buildAnswerPrompt(baseParts)
      const data = current?.data ?? null
      if (provider === 'qoder') {
        await this.qoderTurn(prompt, data)
        return
      }
      if (provider === 'claude-cli') {
        await this.claudeTurn(prompt, data)
        return
      }
      if (provider === 'bedrock') {
        const content: MessageParam['content'] = data
          ? [
              { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } },
              { type: 'text', text: prompt }
            ]
          : [{ type: 'text', text: prompt }]
        await this.bedrockTurn(content)
        return
      }
      const earlier = current
        ? (this.screenRecorder?.memory.historyBefore(current, SCREEN_HISTORY_FRAMES) ?? [])
        : []
      const screenPrompt = earlier.length
        ? buildAnswerPrompt({ ...baseParts, screenBlock: formatScreenMemoryNote(earlier.length) })
        : prompt
      const content: MessageParam['content'] = buildScreenContent(
        screenPrompt,
        current ? { at: current.at, data: current.data } : null,
        earlier
      )
      if (isCompatProvider(provider)) {
        await this.compatTurn(provider, content)
        return
      }
      await this.streamTurn(apiKey, content)
    } catch (error) {
      this.send(IPC.agentError, friendlyError(error))
      this.busy = false
    }
  }

  cancel(): void {
    if (!this.busy) return
    this.cancelRequested = true
    this.activeQoder?.cancel()
    this.activeClaude?.cancel()
    this.activeStream?.abort()
    this.activeAbort?.abort()
  }

  cancelInterviewEval(): void {
    this.evalCancelRequested = true
    this.evalStream?.abort()
    this.evalAbort?.abort()
    this.evalQoder?.cancel()
    this.evalClaude?.cancel()
  }

  async evaluateInterview(
    questions: EvalQuestion[],
    onProgress: (progress: EvalProgress) => void
  ): Promise<EvalAnswerTiming[]> {
    this.evalCancelRequested = false
    const results: EvalAnswerTiming[] = []
    try {
      for (let index = 0; index < questions.length; index++) {
        if (this.evalCancelRequested) break
        const question = questions[index]
        onProgress({ index, total: questions.length, phase: 'start', question })
        try {
          const timing = await this.evaluateOne(question.question)
          if (this.evalCancelRequested) {
            results.push({ answer: '', error: 'Cancelled.', firstTokenMs: 0, totalMs: 0 })
            break
          }
          results.push(timing)
          onProgress({ index, total: questions.length, phase: 'done', question, ...timing })
        } catch (error) {
          if (this.evalCancelRequested) break
          const message = friendlyError(error)
          const timing: EvalAnswerTiming = { answer: '', error: message, firstTokenMs: 0, totalMs: 0 }
          results.push(timing)
          onProgress({ index, total: questions.length, phase: 'done', question, ...timing })
        }
      }
    } finally {
      this.evalStream = null
      this.evalAbort = null
      this.evalQoder = null
      this.evalClaude = null
      this.evalCancelRequested = false
    }
    return results
  }

  private async evaluateOne(question: string): Promise<EvalAnswerTiming> {
    const provider = resolveProvider()
    const apiKey = provider === 'anthropic' ? resolveApiKey() : null
    if (provider === 'anthropic' && !apiKey && !resolveOpenRouterKey()) throw new Error(NO_KEY)

    const prompt = buildAnswerPrompt({ mode: 'explain', question })
    const context = await this.answerContext(true)
    const started = performance.now()
    let firstTokenAt = 0
    let answer = ''
    const emit = (delta: string): void => {
      if (!delta) return
      if (!firstTokenAt) firstTokenAt = performance.now()
      answer += delta
    }

    if (provider === 'qoder') {
      const run = startQoderRun({
        prompt: context ? `${context}\n\n${prompt}` : prompt,
        model: resolveQoderModel(),
        attachmentPath: null,
        onText: emit
      })
      this.evalQoder = run
      const text = await run.done
      if (!text.trim() && !this.evalCancelRequested) throw new Error('Qoder returned an empty response.')
    } else if (provider === 'claude-cli') {
      const run = startClaudeCliRun({
        prompt: context ? `${context}\n\n${prompt}` : prompt,
        model: resolveClaudeCliModel(),
        imagePath: null,
        mcpServers: resolveClaudeMcpServers(),
        onText: emit
      })
      this.evalClaude = run
      const text = await run.done
      if (!text.trim() && !this.evalCancelRequested) {
        throw new Error('Claude Code returned an empty response.')
      }
    } else if (isCompatProvider(provider)) {
      const system = context ? `${SYSTEM_PROMPT}\n\n${context}` : SYSTEM_PROMPT
      const controller = new AbortController()
      this.evalAbort = controller
      try {
        const target = await resolveCompatTarget(provider)
        const messages: OpenRouterMessage[] = [
          { role: 'system', content: system },
          { role: 'user', content: prompt }
        ]
        const text = await readTargetStream(target, messages, controller.signal, emit)
        if (!text.trim() && !this.evalCancelRequested) {
          throw new Error(`${target.label} returned an empty response.`)
        }
      } finally {
        this.evalAbort = null
      }
    } else if (provider === 'bedrock') {
      const system = context ? `${SYSTEM_PROMPT}\n\n${context}` : SYSTEM_PROMPT
      const config = resolveBedrockConfig()
      if (!config) throw new Error(BEDROCK_NO_KEY)
      const controller = new AbortController()
      this.evalAbort = controller
      try {
        const result = await bedrockText({
          config,
          model: resolveBedrockModel(),
          system,
          prompt,
          maxTokens: 4096,
          signal: controller.signal
        })
        if (result.text) emit(result.text)
        if (!result.text.trim() && !this.evalCancelRequested) {
          throw new Error('Amazon Bedrock returned an empty response.')
        }
      } finally {
        this.evalAbort = null
      }
    } else {
      const system = context ? `${SYSTEM_PROMPT}\n\n${context}` : SYSTEM_PROMPT
      const messages: MessageParam[] = [{ role: 'user', content: [{ type: 'text', text: prompt }] }]
      let directError: unknown = null
      if (apiKey) {
        try {
          const client = new Anthropic({ apiKey })
          const stream = client.messages.stream({
            model: resolveModel(),
            max_tokens: 4096,
            system,
            messages
          })
          this.evalStream = stream
          stream.on('text', emit)
          const final = await stream.finalMessage()
          if (!answer) {
            const text = final.content
              .map((block) => (block.type === 'text' ? block.text : ''))
              .join('')
            if (text) emit(text)
          }
        } catch (error) {
          if (this.evalCancelRequested || isAbortError(error)) throw error
          directError = error
          answer = ''
          firstTokenAt = 0
        } finally {
          this.evalStream = null
        }
      }
      if (!apiKey || directError) {
        const fallbackKey = resolveOpenRouterKey()
        if (!fallbackKey) throw directError ?? new Error(NO_KEY)
        const controller = new AbortController()
        this.evalAbort = controller
        const openRouterMessages: OpenRouterMessage[] = [
          { role: 'system', content: system },
          { role: 'user', content: prompt }
        ]
        try {
          await readOpenRouterStream(fallbackKey, openRouterMessages, controller.signal, emit)
        } finally {
          this.evalAbort = null
        }
      }
      if (!answer.trim() && !this.evalCancelRequested) {
        throw new Error('The model returned an empty response.')
      }
    }

    const ended = performance.now()
    return {
      answer,
      firstTokenMs: firstTokenAt ? firstTokenAt - started : ended - started,
      totalMs: ended - started
    }
  }

  private async claudeTurn(
    prompt: string,
    imageData?: string | null,
    includePrep = true
  ): Promise<void> {
    let imagePath: string | null = null
    try {
      if (imageData) {
        imagePath = join(
          tmpdir(),
          `smartide-claude-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`
        )
        await writeFile(imagePath, Buffer.from(imageData, 'base64'))
      }

      const prep = await this.answerContext(includePrep)
      const fullPrompt = prep ? `${prep}\n\n${prompt}` : prompt
      const run = startClaudeCliRun({
        prompt: fullPrompt,
        model: resolveClaudeCliModel(),
        imagePath,
        mcpServers: resolveClaudeMcpServers(),
        onText: (text) => this.send(IPC.agentDelta, text)
      })
      this.activeClaude = run
      const text = await run.done
      if (!text.trim() && !this.cancelRequested) {
        throw new Error('Claude Code returned an empty response.')
      }
      this.maybeEmitHighlight(text)
      this.send(IPC.agentFinal, { aborted: this.cancelRequested })
    } finally {
      this.activeClaude = null
      if (imagePath) await unlink(imagePath).catch(() => undefined)
      this.busy = false
      this.cancelRequested = false
    }
  }

  private async qoderTurn(
    prompt: string,
    imageData?: string | null,
    includePrep = true
  ): Promise<void> {
    let attachmentPath: string | null = null
    try {
      if (imageData) {
        attachmentPath = join(
          tmpdir(),
          `smartide-qoder-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`
        )
        await writeFile(attachmentPath, Buffer.from(imageData, 'base64'))
      }

      const prep = await this.answerContext(includePrep)
      const fullPrompt = prep ? `${prep}\n\n${prompt}` : prompt
      const run = startQoderRun({
        prompt: fullPrompt,
        model: resolveQoderModel(),
        attachmentPath,
        onText: (text) => this.send(IPC.agentDelta, text)
      })
      this.activeQoder = run
      const text = await run.done
      if (!text.trim() && !this.cancelRequested) {
        throw new Error('Qoder returned an empty response.')
      }
      this.maybeEmitHighlight(text)
      this.send(IPC.agentFinal, { aborted: this.cancelRequested })
    } finally {
      this.activeQoder = null
      if (attachmentPath) await unlink(attachmentPath).catch(() => undefined)
      this.busy = false
      this.cancelRequested = false
    }
  }

  private begin(): boolean {
    if (this.busy) return false
    this.busy = true
    this.cancelRequested = false
    return true
  }

  private async streamTurn(
    apiKey: string | null,
    content: MessageParam['content'],
    includePrep = true
  ): Promise<void> {
    this.history = stripImages(this.history)
    this.history.push({ role: 'user', content })

    let text = ''
    try {
      let directError: unknown = null
      if (apiKey) {
        try {
          text = await this.anthropicTurn(apiKey, includePrep)
        } catch (error) {
          if (this.aborted(error)) throw error
          directError = error
        }
      }

      if (directError && text) throw directError
      if (!apiKey || directError) {
        const fallbackKey = resolveOpenRouterKey()
        if (!fallbackKey) {
          throw directError ?? new Error(NO_KEY)
        }
        try {
          text = await this.openRouterTurn(fallbackKey, includePrep)
          if (!text.trim() && !this.cancelRequested) {
            throw new Error('OpenRouter returned an empty response.')
          }
        } catch (error) {
          if (this.aborted(error)) throw error
          throw new FallbackError(directError, error)
        }
      }

      this.maybeEmitHighlight(text)
      this.history.push({ role: 'assistant', content: text || '(empty response)' })
      this.trimHistory()
      this.send(IPC.agentFinal, { aborted: this.cancelRequested })
    } catch (error) {
      if (this.history[this.history.length - 1]?.role === 'user') this.history.pop()
      if (this.aborted(error)) {
        this.send(IPC.agentFinal, { aborted: true })
      } else {
        this.send(IPC.agentError, friendlyError(error))
      }
    } finally {
      this.activeStream = null
      this.activeAbort = null
      this.busy = false
      this.cancelRequested = false
    }
  }

  private async anthropicTurn(apiKey: string, includePrep: boolean): Promise<string> {
    const client = new Anthropic({ apiKey })
    const prep = await this.answerContext(includePrep)
    const stream = client.messages.stream({
      model: resolveModel(),
      max_tokens: 4096,
      system: prep ? `${SYSTEM_PROMPT}\n\n${prep}` : SYSTEM_PROMPT,
      messages: this.history
    })
    this.activeStream = stream

    let text = ''
    stream.on('text', (delta) => {
      text += delta
      this.send(IPC.agentDelta, delta)
    })

    const final = await stream.finalMessage()
    if (!text) {
      text = final.content.map((block) => (block.type === 'text' ? block.text : '')).join('')
      if (text) this.send(IPC.agentDelta, text)
    }
    return text
  }

  private async openRouterTurn(key: string, includePrep: boolean): Promise<string> {
    const prep = await this.answerContext(includePrep)
    const controller = new AbortController()
    this.activeAbort = controller

    const messages: OpenRouterMessage[] = [
      { role: 'system', content: prep ? `${SYSTEM_PROMPT}\n\n${prep}` : SYSTEM_PROMPT },
      ...toOpenRouterMessages(this.history)
    ]
    return readOpenRouterStream(key, messages, controller.signal, (delta) => {
      this.send(IPC.agentDelta, delta)
    })
  }

  private async compatTurn(
    provider: CompatProvider,
    content: MessageParam['content'],
    includePrep = true
  ): Promise<void> {
    this.history = stripImages(this.history)
    this.history.push({ role: 'user', content })
    try {
      const target = await resolveCompatTarget(provider)
      const prep = await this.answerContext(includePrep)
      const controller = new AbortController()
      this.activeAbort = controller
      const messages: OpenRouterMessage[] = [
        { role: 'system', content: prep ? `${SYSTEM_PROMPT}\n\n${prep}` : SYSTEM_PROMPT },
        ...toOpenRouterMessages(this.history)
      ]
      const text = await readTargetStream(target, messages, controller.signal, (delta) => {
        this.send(IPC.agentDelta, delta)
      })
      if (!text.trim() && !this.cancelRequested) {
        throw new Error(`${target.label} returned an empty response.`)
      }
      this.maybeEmitHighlight(text)
      this.history.push({ role: 'assistant', content: text || '(empty response)' })
      this.trimHistory()
      this.send(IPC.agentFinal, { aborted: this.cancelRequested })
    } catch (error) {
      if (this.history[this.history.length - 1]?.role === 'user') this.history.pop()
      if (this.aborted(error)) {
        this.send(IPC.agentFinal, { aborted: true })
      } else {
        this.send(IPC.agentError, friendlyError(error))
      }
    } finally {
      this.activeAbort = null
      this.busy = false
      this.cancelRequested = false
    }
  }

  private async bedrockTurn(
    content: MessageParam['content'],
    includePrep = true
  ): Promise<void> {
    this.history = stripImages(this.history)
    this.history.push({ role: 'user', content })
    try {
      const config = resolveBedrockConfig()
      if (!config) throw new Error(BEDROCK_NO_KEY)
      const prep = await this.answerContext(includePrep)
      const controller = new AbortController()
      this.activeAbort = controller
      const transcript = this.history
        .map((message) => `${message.role === 'assistant' ? 'Assistant' : 'User'}: ${contentToText(message.content)}`)
        .join('\n\n')
      const result = await bedrockText({
        config,
        model: resolveBedrockModel(),
        system: prep ? `${SYSTEM_PROMPT}\n\n${prep}` : SYSTEM_PROMPT,
        prompt: transcript,
        maxTokens: 4096,
        signal: controller.signal
      })
      if (result.text) this.send(IPC.agentDelta, result.text)
      if (!result.text.trim() && !this.cancelRequested) {
        throw new Error('Amazon Bedrock returned an empty response.')
      }
      this.maybeEmitHighlight(result.text)
      this.history.push({ role: 'assistant', content: result.text || '(empty response)' })
      this.trimHistory()
      this.send(IPC.agentFinal, { aborted: this.cancelRequested })
    } catch (error) {
      if (this.history[this.history.length - 1]?.role === 'user') this.history.pop()
      if (this.aborted(error)) {
        this.send(IPC.agentFinal, { aborted: true })
      } else {
        this.send(IPC.agentError, friendlyError(error))
      }
    } finally {
      this.activeAbort = null
      this.busy = false
      this.cancelRequested = false
    }
  }

  private aborted(error: unknown): boolean {
    return (
      this.cancelRequested ||
      (error instanceof Error &&
        (error.name === 'APIUserAbortError' || error.name === 'AbortError'))
    )
  }

  private trimHistory(): void {
    while (this.history.length > 12) this.history.shift()
    while (this.history.length && this.history[0].role !== 'user') this.history.shift()
  }

  private maybeEmitHighlight(text: string): void {
    if (this.requestMode !== 'solve') return
    const target = parseHighlightTag(text)
    if (!target) return
    this.sendIde(IPC.ideHighlight, target)
  }
}

function stripImages(history: MessageParam[]): MessageParam[] {  return history.map((message) => {
    if (typeof message.content === 'string') return message
    return {
      ...message,
      content: message.content.map((block) =>
        block.type === 'image'
          ? { type: 'text' as const, text: '[earlier screenshot omitted]' }
          : block
      )
    } as MessageParam
  })
}

function toOpenRouterMessages(history: MessageParam[]): OpenRouterMessage[] {
  return history.map((message) => {
    if (typeof message.content === 'string') {
      return { role: message.role, content: message.content }
    }
    const parts: OpenRouterContentPart[] = []
    for (const block of message.content) {
      if (block.type === 'text') {
        parts.push({ type: 'text', text: block.text })
      } else if (block.type === 'image' && block.source.type === 'base64') {
        parts.push({
          type: 'image_url',
          image_url: { url: `data:${block.source.media_type};base64,${block.source.data}` }
        })
      }
    }
    return { role: message.role, content: parts }
  })
}

async function readOpenRouterStream(
  key: string,
  messages: OpenRouterMessage[],
  signal: AbortSignal,
  emit: (delta: string) => void
): Promise<string> {
  return readCompatStream(
    {
      url: OPENROUTER_URL,
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://github.com/mahi80/smartIDE',
        'X-Title': 'SmartIDE'
      },
      model: resolveOpenRouterModel(),
      label: 'OpenRouter',
      host: 'openrouter.ai'
    },
    messages,
    signal,
    emit
  )
}

async function readTargetStream(
  target: CompatTarget,
  messages: OpenRouterMessage[],
  signal: AbortSignal,
  emit: (delta: string) => void
): Promise<string> {
  return readCompatStream(
    {
      url: target.endpoint,
      headers: target.headers,
      model: target.model,
      label: target.label,
      host: target.host,
      maxTokensField: target.maxTokensField,
      includeUsage: target.includeUsage
    },
    messages,
    signal,
    emit
  )
}

function contentToText(content: MessageParam['content']): string {
  if (typeof content === 'string') return content
  return content
    .map((block) => {
      if (block.type === 'text') return block.text
      if (block.type === 'image') return '[screenshot omitted]'
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

async function readCompatStream(
  target: {
    url: string
    headers: Record<string, string>
    model: string
    label: string
    host: string
    maxTokensField?: 'max_tokens' | 'max_completion_tokens'
    includeUsage?: boolean
  },
  messages: OpenRouterMessage[],
  signal: AbortSignal,
  emit: (delta: string) => void
): Promise<string> {
  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    response = await net.fetch(target.url, {
      method: 'POST',
      headers: target.headers,
      body: JSON.stringify({
        model: target.model,
        [target.maxTokensField ?? 'max_tokens']: 4096,
        stream: true,
        ...(target.includeUsage ? { stream_options: { include_usage: true } } : {}),
        messages
      }),
      signal
    })
  } catch (error) {
    if (isAbortError(error) || signal.aborted) throw error
    throw new Error(`Could not reach ${target.host}: ${messageOf(error)}`)
  }

  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => '')
    throw compatHttpError(target.label, response.status, detail)
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let text = ''

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (!payload || payload === '[DONE]') continue
      let chunk: OpenRouterChunk
      try {
        chunk = JSON.parse(payload) as OpenRouterChunk
      } catch {
        continue
      }
      const chunkError = chunk.error ?? chunk.choices?.find((choice) => choice.error)?.error
      if (chunkError) {
        throw new Error(chunkError.message ?? `${target.label} returned an error.`)
      }
      const delta = chunk.choices?.[0]?.delta?.content
      if (delta) {
        text += delta
        emit(delta)
      }
    }
  }
  return text
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'APIUserAbortError' || error.name === 'AbortError')
}

class FallbackError extends Error {
  constructor(readonly direct: unknown, readonly fallback: unknown) {
    super('Claude and the OpenRouter fallback both failed.')
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function friendlyError(error: unknown): string {
  logError('agent', error)
  if (!(error instanceof Error)) return String(error)
  if (error.message === NO_KEY) return NO_KEY
  if (
    error.message === OPENCODE_NO_KEY ||
    error.message === GEMINI_NO_KEY ||
    error.message === BEDROCK_NO_KEY
  ) {
    return error.message
  }
  if (/API key not valid|API_KEY_INVALID/i.test(error.message)) {
    return 'The Gemini API key was rejected. Update it in Settings.'
  }
  if (error instanceof FallbackError) {
    const direct = error.direct ? friendlyError(error.direct) : NO_KEY
    return `Claude failed: ${direct} OpenRouter fallback also failed: ${friendlyError(error.fallback)}`
  }
  if (error.message.includes('Qoder CLI not found')) return error.message
  if (error.message.includes('Claude Code CLI not found')) return error.message
  if (/Claude Code CLI is not signed in/.test(error.message)) return error.message
  if (/\b(log ?in|sign ?in|unauthenticated|not authenticated)\b/i.test(error.message)) {
    return 'Qoder CLI is not signed in. Run "qodercli login" in a terminal, then retry.'
  }

  const status = (error as { status?: number }).status
  if (/FreeUsageLimit|Free usage limit/i.test(error.message)) {
    return 'OpenCode free models only run inside OpenCode. Save an OpenCode Console key in Settings or pick another model.'
  }
  if (status === 401) return 'The API key was rejected (401). Update it in Settings.'
  if (status === 403) return 'This key is not allowed to use the selected model (403).'
  if (status === 413) return 'The screenshot is too large for the API (413).'
  if (status === 429) return 'Rate limited or out of credit (429). Try again shortly.'
  if (error.name === 'APIConnectionError') {
    return 'Could not reach api.anthropic.com. Check your network or proxy.'
  }
  return error.message
}
