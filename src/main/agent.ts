import Anthropic from '@anthropic-ai/sdk'
import { net } from 'electron'
import { unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IPC } from '../shared/ipc'
import type { EditorSnapshot, EvalProgress, EvalQuestion, Mode, Provider } from '../shared/types'
import { parseHighlightTag } from '../shared/highlightTag'
import {
  SYSTEM_PROMPT,
  buildAnswerPrompt,
  buildScreenContent,
  formatContactSheetNote,
  formatEditorContext,
  formatRunContext,
  formatScreenMemoryNote
} from './answerCore'
import { captureActiveDisplay } from './capture'
import { buildContactSheet } from './contactSheet'
import type { ScreenRecorder } from './screenMemory'
import { SCREEN_HISTORY_FRAMES, type ScreenFrame } from './screenMemoryCore'
import { claudeCliAvailable, startClaudeCliRun, type ClaudeCliRun } from './claudeCli'
import type { EvalAnswerTiming } from './interviewEvalCore'
import { logError } from './log'
import { getDesignBrief, getPrepContext } from './prep'
import { qoderCliAvailable, startQoderRun, type QoderRun } from './qoder'
import {
  CLI_FIRST_RESPONSE_TIMEOUT_MS,
  ProviderFallbackError,
  answerProviderOrder,
  firstResponseTimeoutMs,
  interviewFirstResponseTimeoutMs,
  runWithFallback,
  type AttemptGuard,
  type FallbackAttempt
} from './providerFallback'
import {
  resolveApiKey,
  resolveBedrockModel,
  resolveClaudeCliModel,
  resolveClaudeMcpServers,
  resolveModel,
  resolveInterviewOpenRouterModel,
  resolveOpenRouterKey,
  resolveOpenRouterModel,
  resolveProvider,
  resolveQoderModel,
  resolveSecondaryProvider,
  resolveSessionMemoryEnabled
} from './settings'
import { OPENROUTER_URL, compatHttpError } from './openRouterCore'
import { bedrockText, resolveBedrockConfig } from './bedrock'
import {
  compatProviderLabel,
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
const NON_STREAM_TIMEOUT_MS = 45_000
const LOCAL_FIRST_RESPONSE_TIMEOUT_MS = 300_000

interface OpenRouterChunk {
  error?: { message?: string }
  choices?: Array<{
    delta?: {
      content?: string | null
      reasoning?: string | null
      reasoning_content?: string | null
    }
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
      if (provider === 'local') {
        throw new Error(
          'Local Qwen is text-only and cannot read screenshots. Use the text/overlay answer or switch the backend in Settings for capture.'
        )
      }
      const apiKey = provider === 'anthropic' ? resolveApiKey() : null
      if (provider === 'anthropic' && !apiKey && !resolveOpenRouterKey() && !resolveSecondaryProvider()) {
        throw new Error(NO_KEY)
      }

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
      await this.runTurn({
        provider,
        prompt,
        content,
        imageData: data,
        includePrep: false
      })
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
      if (provider === 'anthropic' && !apiKey && !resolveOpenRouterKey() && !resolveSecondaryProvider()) {
        throw new Error(NO_KEY)
      }

      const request = trimmed || 'Explain the highlighted selection.'
      this.send(IPC.agentStarted, { kind: 'text', mode, text: request })
      const focus = hasSelection
        ? 'The request refers to the highlighted selection; use it as the primary code.\n\n'
        : ''
      const prompt = `[MODE: ${mode}] ${editorBlock}${focus}${request}`
      await this.runTurn({
        provider,
        prompt,
        content: [{ type: 'text', text: prompt }],
        imageData: null,
        includePrep: true
      })
    } catch (error) {
      this.send(IPC.agentError, friendlyError(error))
      this.busy = false
    }
  }

  async answerCall(text: string, mode: Mode, interview = false): Promise<void> {
    if (!this.begin()) return
    this.requestMode = mode
    try {
      const trimmed = text.trim()
      if (!trimmed) throw new Error('No question to answer.')

      const provider = resolveProvider()
      const apiKey = provider === 'anthropic' ? resolveApiKey() : null
      if (provider === 'anthropic' && !apiKey && !resolveOpenRouterKey() && !resolveSecondaryProvider()) {
        throw new Error(NO_KEY)
      }

      const memoryEnabled = resolveSessionMemoryEnabled()
      const textOnly = provider === 'local'
      let current: ScreenFrame | null = null
      if (memoryEnabled && !textOnly) {
        this.send(IPC.captureState, 'capturing')
        try {
          const shot = await captureActiveDisplay()
          current = this.screenRecorder?.record(shot) ?? { ...shot, at: Date.now() }
        } catch {
          current = null
        } finally {
          this.send(IPC.captureState, 'idle')
        }
      }

      this.send(IPC.agentStarted, { kind: 'call', mode, text: trimmed })
      const transcript = memoryEnabled ? await getTranscriptContext(6000, trimmed) : ''
      const baseParts = {
        mode,
        question: trimmed,
        transcript,
        editorBlock: formatEditorContext(this.getEditor()),
        runBlock: formatRunContext(trimmed, this.getLastRun())
      }
      const prompt = buildAnswerPrompt(baseParts)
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
      await this.runTurn({
        provider,
        prompt: screenPrompt,
        content,
        imageData: current?.data ?? null,
        screens: current ? [...earlier, current].map((frame) => ({ data: frame.data })) : [],
        includePrep: true,
        interview
      })
    } catch (error) {
      this.send(IPC.agentError, friendlyError(error))
      this.busy = false
    }
  }

  cancel(): void {
    if (!this.busy) return
    this.cancelRequested = true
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
    if (provider === 'anthropic' && !apiKey && !resolveOpenRouterKey() && !resolveSecondaryProvider()) {
      throw new Error(NO_KEY)
    }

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

  private async runTurn(request: {
    provider: Provider
    prompt: string
    content: MessageParam['content']
    imageData: string | null
    screens?: ReadonlyArray<{ data: string }>
    includePrep: boolean
    interview?: boolean
  }): Promise<void> {
    if (this.cancelRequested) {
      this.send(IPC.agentFinal, { aborted: true })
      this.busy = false
      this.cancelRequested = false
      return
    }
    this.history = stripImages(this.history)
    this.history.push({ role: 'user', content: request.content })
    const outer = new AbortController()
    this.activeAbort = outer
    const emit = (delta: string): void => {
      if (delta) this.send(IPC.agentDelta, delta)
    }
    try {
      const prep = await this.answerContext(request.includePrep)
      const system = prep ? `${SYSTEM_PROMPT}\n\n${prep}` : SYSTEM_PROMPT
      const fullPrompt = prep ? `${prep}\n\n${request.prompt}` : request.prompt
      const attempts = this.turnAttempts({ ...request, system, fullPrompt, emit })
      if (!attempts.length) throw new Error(NO_KEY)
      const { value: text } = await runWithFallback(attempts, {
        timeoutMs: request.interview ? interviewFirstResponseTimeoutMs() : firstResponseTimeoutMs(),
        maxAttemptTimeoutMs: request.interview ? interviewFirstResponseTimeoutMs() : undefined,
        signal: outer.signal,
        isEmpty: (value) => !value.trim(),
        onFallback: (from, to, error) => {
          logError('agent', `${from} failed (${messageOf(error)}); falling back to ${to}.`)
        }
      })
      this.maybeEmitHighlight(text)
      this.history.push({ role: 'assistant', content: text || '(empty response)' })
      this.trimHistory()
      this.send(IPC.agentFinal, { aborted: this.cancelRequested })
    } catch (error) {
      if (this.history[this.history.length - 1]?.role === 'user') this.history.pop()
      if (this.aborted(error) || outer.signal.aborted) {
        this.send(IPC.agentFinal, { aborted: true })
      } else {
        this.send(IPC.agentError, friendlyError(error))
      }
    } finally {
      this.activeAbort = null
      this.activeStream = null
      this.busy = false
      this.cancelRequested = false
    }
  }

  private turnAttempts(params: {
    provider: Provider
    content: MessageParam['content']
    imageData: string | null
    screens?: ReadonlyArray<{ data: string }>
    system: string
    fullPrompt: string
    emit: (delta: string) => void
    interview?: boolean
  }): FallbackAttempt<string>[] {
    const { provider, imageData, system, fullPrompt, emit } = params
    const activityKeepsAlive = !params.interview
    const screens = params.screens ?? []
    const apiKey = resolveApiKey()
    const openRouterKey = resolveOpenRouterKey()
    const secondaryProvider = resolveSecondaryProvider()
    const attempts: FallbackAttempt<string>[] = []
    const added = new Set<string>()
    const add = (key: string, attempt: FallbackAttempt<string>): void => {
      if (added.has(key)) return
      added.add(key)
      attempts.push(attempt)
    }
    const relay = (guard: AttemptGuard, delta: string): void => {
      if (!delta) return
      guard.responded()
      emit(delta)
    }

    const qoderAttempt = (): FallbackAttempt<string> => ({
      label: 'Qoder',
      timeoutMs: CLI_FIRST_RESPONSE_TIMEOUT_MS,
      run: async (guard) => {
        let attachmentPath: string | null = null
        try {
          const list = screens.length > 0 ? screens : imageData ? [{ data: imageData }] : []
          const sheet = list.length > 1 ? buildContactSheet(list) : null
          const attachment = sheet ?? (list.length ? list[list.length - 1] : null)
          if (attachment) {
            attachmentPath = join(
              tmpdir(),
              `smartide-qoder-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`
            )
            await writeFile(attachmentPath, Buffer.from(attachment.data, 'base64'))
          }
          const qoderPrompt = sheet ? `${formatContactSheetNote(sheet.count)}${fullPrompt}` : fullPrompt
          const run = startQoderRun({
            prompt: qoderPrompt,
            model: resolveQoderModel(),
            attachmentPath,
            onText: (delta) => relay(guard, delta)
          })
          guard.onAbort(() => run.cancel())
          return await run.done
        } finally {
          if (attachmentPath) await unlink(attachmentPath).catch(() => undefined)
        }
      }
    })

    const claudeAttempt = (): FallbackAttempt<string> => ({
      label: 'Claude Code',
      timeoutMs: CLI_FIRST_RESPONSE_TIMEOUT_MS,
      run: async (guard) => {
        const imagePaths: string[] = []
        try {
          const list = screens.length > 0 ? screens : imageData ? [{ data: imageData }] : []
          for (let index = 0; index < list.length; index += 1) {
            const imagePath = join(
              tmpdir(),
              `smartide-claude-${Date.now()}-${index}-${Math.random().toString(36).slice(2)}.jpg`
            )
            await writeFile(imagePath, Buffer.from(list[index].data, 'base64'))
            imagePaths.push(imagePath)
          }
          const run = startClaudeCliRun({
            prompt: fullPrompt,
            model: resolveClaudeCliModel(),
            imagePath: imagePaths[0] ?? null,
            imagePaths,
            mcpServers: resolveClaudeMcpServers(),
            onText: (delta) => relay(guard, delta),
            onActivity: () => {
              if (activityKeepsAlive) guard.responded()
            }
          })
          guard.onAbort(() => run.cancel())
          return await run.done
        } finally {
          await Promise.all(imagePaths.map((path) => unlink(path).catch(() => undefined)))
        }
      }
    })

    const compatAttempt = (targetProvider: CompatProvider): FallbackAttempt<string> => ({
      label: compatProviderLabel(targetProvider),
      ...(targetProvider === 'local' ? { timeoutMs: LOCAL_FIRST_RESPONSE_TIMEOUT_MS } : {}),
      run: async (guard) => {
        const target = await resolveCompatTarget(targetProvider)
        const messages: OpenRouterMessage[] = [
          { role: 'system', content: system },
          ...toOpenRouterMessages(this.history)
        ]
        return readTargetStream(
          target,
          messages,
          guard.signal,
          (delta) => relay(guard, delta),
          () => {
            if (activityKeepsAlive) guard.responded()
          }
        )
      }
    })

    const bedrockAttempt = (): FallbackAttempt<string> => ({
      label: 'Amazon Bedrock',
      timeoutMs: NON_STREAM_TIMEOUT_MS,
      run: async (guard) => {
        const config = resolveBedrockConfig()
        if (!config) throw new Error(BEDROCK_NO_KEY)
        const transcript = this.history
          .map(
            (message) =>
              `${message.role === 'assistant' ? 'Assistant' : 'User'}: ${contentToText(message.content)}`
          )
          .join('\n\n')
        const result = await bedrockText({
          config,
          model: resolveBedrockModel(),
          system,
          prompt: transcript,
          maxTokens: 4096,
          signal: guard.signal
        })
        if (result.text) {
          guard.responded()
          emit(result.text)
        }
        return result.text
      }
    })

    const anthropicAttempt = (): FallbackAttempt<string> => ({
      label: 'Claude',
      run: async (guard) => {
        if (!apiKey) throw new Error(NO_KEY)
        const client = new Anthropic({ apiKey })
        const stream = client.messages.stream({
          model: resolveModel(),
          max_tokens: 4096,
          system,
          messages: this.history
        })
        this.activeStream = stream
        guard.onAbort(() => stream.abort())
        let text = ''
        stream.on('text', (delta) => {
          if (!delta) return
          text += delta
          guard.responded()
          emit(delta)
        })
        try {
          const final = await stream.finalMessage()
          if (!text) {
            text = final.content.map((block) => (block.type === 'text' ? block.text : '')).join('')
            if (text) {
              guard.responded()
              emit(text)
            }
          }
          return text
        } finally {
          if (this.activeStream === stream) this.activeStream = null
        }
      }
    })

    const interviewModel = params.interview && openRouterKey ? resolveInterviewOpenRouterModel() : undefined
    const openRouterAttempt = (): FallbackAttempt<string> => ({
      label: interviewModel ? `Interview: ${interviewModel}` : 'OpenRouter',
      run: async (guard) => {
        if (!openRouterKey) throw new Error(NO_KEY)
        const messages: OpenRouterMessage[] = [
          { role: 'system', content: system },
          ...toOpenRouterMessages(this.history)
        ]
        return readOpenRouterStream(
          openRouterKey,
          messages,
          guard.signal,
          (delta) => relay(guard, delta),
          activityKeepsAlive ? () => guard.responded() : undefined,
          interviewModel
        )
      }
    })
    if (interviewModel) add('openrouter', openRouterAttempt())

    const providerAttempt = (target: Provider): FallbackAttempt<string> => {
      if (isCompatProvider(target)) return compatAttempt(target)
      if (target === 'bedrock') return bedrockAttempt()
      if (target === 'anthropic') return anthropicAttempt()
      if (target === 'claude-cli') return claudeAttempt()
      return qoderAttempt()
    }

    const slots = answerProviderOrder({
      provider,
      hasAnthropicKey: Boolean(apiKey),
      hasClaudeCli: claudeCliAvailable(),
      hasQoderCli: qoderCliAvailable(),
      hasOpenRouterKey: Boolean(openRouterKey)
    })
    if (secondaryProvider) {
      const used = new Set<Provider>()
      const addProvider = (target: Provider): void => {
        if (used.has(target)) return
        used.add(target)
        add(target, providerAttempt(target))
      }
      addProvider(provider)
      addProvider(secondaryProvider)
      for (const slot of slots) {
        if (slot === 'configured') addProvider(provider)
        else if (slot === 'anthropic') addProvider('anthropic')
        else if (slot === 'claude-cli') addProvider('claude-cli')
        else if (slot === 'qoder') addProvider('qoder')
        else if (slot === 'openrouter') add('openrouter', openRouterAttempt())
      }
      return attempts
    }
    for (const slot of slots) {
      if (slot === 'configured') {
        if (isCompatProvider(provider)) add('compat', compatAttempt(provider))
        else if (provider === 'bedrock') add('bedrock', bedrockAttempt())
      } else if (slot === 'anthropic') {
        add('anthropic', anthropicAttempt())
      } else if (slot === 'claude-cli') {
        add('claude-cli', claudeAttempt())
      } else if (slot === 'qoder') {
        add('qoder', qoderAttempt())
      } else if (slot === 'openrouter') {
        add('openrouter', openRouterAttempt())
      }
    }
    return attempts
  }

  private begin(): boolean {
    if (this.busy) return false
    this.busy = true
    this.cancelRequested = false
    return true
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
  emit: (delta: string) => void,
  onActivity?: () => void,
  interviewModel?: string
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
      model: interviewModel ?? resolveOpenRouterModel(),
      reasoning: interviewModel ? { effort: 'none' } : undefined,
      label: 'OpenRouter',
      host: 'openrouter.ai'
    },
    messages,
    signal,
    emit,
    onActivity
  )
}

async function readTargetStream(
  target: CompatTarget,
  messages: OpenRouterMessage[],
  signal: AbortSignal,
  emit: (delta: string) => void,
  onActivity?: () => void
): Promise<string> {
  return readCompatStream(
    {
      url: target.endpoint,
      headers: target.headers,
      model: target.model,
      label: target.label,
      host: target.host,
      maxTokensField: target.maxTokensField,
      includeUsage: target.includeUsage,
      chatTemplateKwargs: target.chatTemplateKwargs
    },
    messages,
    signal,
    emit,
    onActivity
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
    reasoning?: { effort: 'none' }
    chatTemplateKwargs?: Record<string, unknown>
  },
  messages: OpenRouterMessage[],
  signal: AbortSignal,
  emit: (delta: string) => void,
  onActivity?: () => void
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
        reasoning: target.reasoning,
        ...(target.chatTemplateKwargs ? { chat_template_kwargs: target.chatTemplateKwargs } : {}),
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
      const choice = chunk.choices?.[0]
      const delta = choice?.delta?.content
      if (delta) {
        text += delta
        onActivity?.()
        emit(delta)
      } else if (choice?.delta?.reasoning || choice?.delta?.reasoning_content) {
        onActivity?.()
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
  if (error instanceof ProviderFallbackError) {
    return error.attempts
      .map((attempt) => `${attempt.label} failed: ${friendlyError(attempt.error)}`)
      .join(' ')
  }
  if (error instanceof FallbackError) {
    const direct = error.direct ? friendlyError(error.direct) : NO_KEY
    return `Claude failed: ${direct} OpenRouter fallback also failed: ${friendlyError(error.fallback)}`
  }
  if (/Could not reach (127\.0\.0\.1|localhost|\[::1\])/i.test(error.message)) {
    return 'Could not reach the local Qwen server. Start llama-server on http://127.0.0.1:8080 (or set the local server URL in Settings), then try again.'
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
