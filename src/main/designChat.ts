import Anthropic from '@anthropic-ai/sdk'
import { net } from 'electron'
import { unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesignReviseResult, DesignSource, Provider } from '../shared/types'
import { normalizeDesignSources } from '../shared/designSources'
import { buildScreenContent, formatContactSheetNote } from './answerCore'
import { buildContactSheet } from './contactSheet'
import { claudeCliAvailable, startClaudeCliRun } from './claudeCli'
import {
  buildDesignCoveragePrompt,
  buildDesignRevisePrompt,
  DESIGN_COVERAGE_REVISE_SYSTEM,
  DESIGN_HLD_REVISE_SYSTEM,
  DESIGN_REVISE_SYSTEM,
  parseRevisedDesign
} from './designChatCore'
import {
  buildDesignHldPrompt,
  buildDesignPlanPrompt,
  DESIGN_HLD_SYSTEM,
  DESIGN_PLAN_SYSTEM,
  looksLikeHldDesignDoc,
  pickDesignTemplate
} from './designPlanCore'
import {
  buildCoverageReviseInstruction,
  buildDesignCoverageJudgePrompt,
  buildJudgeReviseInstruction,
  DESIGN_COVERAGE_JUDGE_SYSTEM,
  evaluateDesignCoverage,
  parseDesignCoverageJudge,
  type DesignJudgeResult
} from './designCoverageCore'
import { logError } from './log'
import { readDesignTemplate } from './prep'
import { qoderCliAvailable, startQoderRun } from './qoder'
import { OPENROUTER_URL, compatHttpError } from './openRouterCore'
import {
  CLI_FIRST_RESPONSE_TIMEOUT_MS,
  ProviderFallbackError,
  answerProviderOrder,
  firstResponseTimeoutMs,
  runWithFallback,
  type AttemptGuard,
  type FallbackAttempt
} from './providerFallback'
import { bedrockText, resolveBedrockConfig } from './bedrock'
import { compatProviderLabel, isCompatProvider, resolveCompatTarget } from './providerCompat'
import {
  resolveApiKey,
  resolveBedrockModel,
  resolveClaudeCliModel,
  resolveModel,
  resolveOpenRouterKey,
  resolveOpenRouterModel,
  resolveProvider,
  resolveQoderModel,
  resolveSecondaryProvider
} from './settings'

const MAX_TOKENS = 24000
const COVERAGE_JUDGE_MAX_TOKENS = 3000
const CLI_TIMEOUT_MS = 600_000
const NON_STREAM_TIMEOUT_MS = 45_000
const LOCAL_FIRST_RESPONSE_TIMEOUT_MS = 300_000
const DEFAULT_LIMIT_MESSAGE =
  'The design document hit the model output limit. Ask for a smaller change or shorten the document.'
const NO_KEY =
  'No Anthropic or OpenRouter API key. Add one in Settings, or set ANTHROPIC_API_KEY before launching SmartIDE.'

export interface ModelStreamState {
  canceled: boolean
  stop: () => void
}

export interface PromptScreen {
  at: number
  data: string
}

interface StreamOptions {
  maxTokens?: number
  limitMessage?: string
  /** Return the streamed text instead of failing when the output limit is reached. */
  allowTruncated?: boolean
  /** Recent screen snapshots oldest first; the last one is the current screen. */
  screens?: ReadonlyArray<PromptScreen>
}

function splitScreens(options: StreamOptions): {
  current: PromptScreen | null
  earlier: PromptScreen[]
} {
  const screens = options.screens ?? []
  if (!screens.length) return { current: null, earlier: [] }
  return { current: screens[screens.length - 1], earlier: screens.slice(0, -1) }
}

async function writeTempScreens(prefix: string, screens: ReadonlyArray<PromptScreen>): Promise<string[]> {
  const paths: string[] = []
  for (let index = 0; index < screens.length; index += 1) {
    const path = join(
      tmpdir(),
      `smartide-${prefix}-${Date.now()}-${index}-${Math.random().toString(36).slice(2)}.jpg`
    )
    await writeFile(path, Buffer.from(screens[index].data, 'base64'))
    paths.push(path)
  }
  return paths
}

async function removeTempScreens(paths: ReadonlyArray<string>): Promise<void> {
  await Promise.all(paths.map((path) => unlink(path).catch(() => undefined)))
}

interface OpenRouterChunk {
  error?: { message?: string }
  choices?: Array<{
    delta?: { content?: string | null }
    finish_reason?: string | null
    error?: { message?: string }
  }>
}

let active: ModelStreamState | null = null

export function cancelDesignRevise(): void {
  if (!active) return
  active.canceled = true
  active.stop()
}

export async function reviseDesignDocument(
  request: { instruction: string; doc: string },
  onDelta: (delta: string) => void
): Promise<DesignReviseResult> {
  const instruction = String(request?.instruction ?? '').trim()
  const doc = String(request?.doc ?? '')
  if (!instruction) return { ok: false, error: 'Type the new requirement or change first.' }
  const system =
    doc.trim() && looksLikeHldDesignDoc(doc) ? DESIGN_HLD_REVISE_SYSTEM : DESIGN_REVISE_SYSTEM
  return runDesignGeneration(
    system,
    buildDesignRevisePrompt(instruction, doc),
    'Updated the design document.',
    'The model did not return a complete updated design document. Nothing was changed.',
    onDelta
  )
}

export async function generateDesignFromPlan(
  rawPrompt: string,
  onDelta: (delta: string) => void,
  sources: ReadonlyArray<DesignSource> = []
): Promise<DesignReviseResult> {
  const prompt = String(rawPrompt ?? '').replace(/\r\n/g, '\n').trim()
  const docs = normalizeDesignSources(sources)
  if (prompt.length < 8 && !docs.length) {
    return { ok: false, error: 'Describe your project in 3-4 lines first, or upload a BRD, notes or transcript.' }
  }
  if (prompt.length > 4000) return { ok: false, error: 'Keep the plan prompt under 4,000 characters.' }
  const planPrompt =
    prompt.length >= 8
      ? prompt
      : 'Build the project described in the attached source documents (BRD, emails, meeting notes or transcripts).'
  const variant = pickDesignTemplate(planPrompt, docs)
  let template: string
  try {
    template = await readDesignTemplate(variant)
  } catch (error) {
    return { ok: false, error: messageOf(error) }
  }
  const system = variant === 'hld' ? DESIGN_HLD_SYSTEM : DESIGN_PLAN_SYSTEM
  const fullPrompt =
    variant === 'hld'
      ? buildDesignHldPrompt(template, planPrompt, docs)
      : buildDesignPlanPrompt(template, planPrompt, docs)
  const initial = await runDesignGeneration(
    system,
    fullPrompt,
    'Generated the design document from the plan.',
    'The model did not return a complete design document. Nothing was changed.',
    onDelta
  )
  if (variant !== 'hld') return initial
  return finalizeHldDesign(planPrompt, initial, onDelta)
}

interface RawModelResult {
  ok: boolean
  text?: string
  canceled?: boolean
  error?: string
}

export interface DesignJudgeOutcome extends RawModelResult {
  result?: DesignJudgeResult
}

async function runRawDesignModel(
  system: string,
  prompt: string,
  emit: (delta: string) => void,
  options: StreamOptions = {}
): Promise<RawModelResult> {
  if (active) return { ok: false, error: 'The design document is already being updated.' }
  const state: ModelStreamState = { canceled: false, stop: () => undefined }
  active = state
  const safeEmit = (delta: string): void => {
    if (!delta) return
    try {
      emit(delta)
    } catch {
      // ignore renderer delivery failures
    }
  }
  try {
    const text = await streamModelText(system, prompt, safeEmit, state, options)
    if (state.canceled) return { ok: false, canceled: true, error: 'Stopped.' }
    return { ok: true, text }
  } catch (error) {
    if (state.canceled) return { ok: false, canceled: true, error: 'Stopped.' }
    logError('design', error)
    return { ok: false, error: friendlyError(error) }
  } finally {
    if (active === state) active = null
  }
}

async function runDesignGeneration(
  system: string,
  prompt: string,
  fallbackSummary: string,
  parseError: string,
  onDelta: (delta: string) => void
): Promise<DesignReviseResult> {
  const raw = await runRawDesignModel(system, prompt, onDelta)
  if (!raw.ok) {
    return raw.canceled
      ? { ok: false, canceled: true, error: 'Stopped.' }
      : { ok: false, error: raw.error ?? 'Could not update the design document.' }
  }
  const parsed = parseRevisedDesign(raw.text ?? '', fallbackSummary)
  if (!parsed) return { ok: false, error: parseError }
  return { ok: true, doc: parsed.doc, summary: parsed.summary }
}

export async function judgeDesignCoverage(
  planPrompt: string,
  doc: string
): Promise<DesignJudgeOutcome> {
  const raw = await runRawDesignModel(
    DESIGN_COVERAGE_JUDGE_SYSTEM,
    buildDesignCoverageJudgePrompt(planPrompt, doc),
    () => undefined,
    { maxTokens: COVERAGE_JUDGE_MAX_TOKENS }
  )
  if (!raw.ok) return raw
  const result = parseDesignCoverageJudge(raw.text ?? '')
  if (!result) {
    return { ok: false, error: 'The coverage judge did not return a valid JSON verdict.' }
  }
  return { ...raw, result }
}

async function applyHldCoverageRevise(
  doc: string,
  instruction: string,
  onDelta: (delta: string) => void
): Promise<DesignReviseResult> {
  const raw = await runRawDesignModel(
    DESIGN_COVERAGE_REVISE_SYSTEM,
    buildDesignCoveragePrompt(doc, instruction),
    onDelta
  )
  if (!raw.ok) {
    return raw.canceled
      ? { ok: false, canceled: true, error: 'Stopped.' }
      : { ok: false, error: raw.error ?? 'Could not update the design document.' }
  }
  const parsed = parseRevisedDesign(raw.text ?? '', 'Updated the design document.')
  if (!parsed) {
    return {
      ok: false,
      error: 'The model did not return a complete updated design document. Nothing was changed.'
    }
  }
  return { ok: true, doc: parsed.doc, summary: parsed.summary }
}

async function finalizeHldDesign(
  planPrompt: string,
  initial: DesignReviseResult,
  onDelta: (delta: string) => void
): Promise<DesignReviseResult> {
  if (!initial.ok || !initial.doc) return initial
  if (!looksLikeHldDesignDoc(initial.doc)) return initial
  const baseSummary = initial.summary ?? 'Generated the design document from the plan.'
  let current = initial
  const notes: string[] = []

  const report = evaluateDesignCoverage(current.doc ?? '')
  if (!report.covered) {
    const revised = await applyHldCoverageRevise(
      current.doc ?? '',
      buildCoverageReviseInstruction(report.gaps),
      onDelta
    )
    if (revised.canceled) return revised
    if (revised.ok && revised.doc) {
      current = revised
      notes.push(
        `Enterprise coverage pass filled ${report.gaps.length} missing area(s) (${report.gaps
          .map((gap) => gap.id)
          .join(', ')}).`
      )
    } else {
      logError('design', `Automatic coverage revision failed: ${revised.error ?? 'unknown error'}`)
    }
  }

  if (process.env.SMARTIDE_DESIGN_JUDGE !== '0') {
    const judge = await judgeDesignCoverage(planPrompt, current.doc ?? '')
    if (judge.canceled) return { ok: false, canceled: true, error: 'Stopped.' }
    if (judge.ok && judge.result) {
      notes.push(judge.result.summary)
      if (judge.result.verdict !== 'covered') {
        const revised = await applyHldCoverageRevise(
          current.doc ?? '',
          buildJudgeReviseInstruction(judge.result),
          onDelta
        )
        if (revised.canceled) return revised
        if (revised.ok && revised.doc) {
          current = revised
          notes.push('Judge-guided pass closed the reported gaps.')
        } else {
          logError('design', `Judge-guided revision failed: ${revised.error ?? 'unknown error'}`)
        }
      }
    } else {
      logError('design', `Coverage judge skipped: ${judge.error ?? 'unknown error'}`)
    }
  }

  const summary = [baseSummary, ...notes].join(' ').replace(/\s+/g, ' ').trim().slice(0, 480)
  return { ok: true, doc: current.doc, summary: summary || baseSummary }
}

export async function streamModelText(
  system: string,
  prompt: string,
  emit: (delta: string) => void,
  state: ModelStreamState,
  options: StreamOptions = {}
): Promise<string> {
  const outer = new AbortController()
  state.stop = () => outer.abort()
  const attempts = streamAttempts(system, prompt, emit, options)
  if (!attempts.length) throw new Error(NO_KEY)
  const result = await runWithFallback(attempts, {
    timeoutMs: firstResponseTimeoutMs(),
    signal: outer.signal,
    isEmpty: (value) => !value.trim(),
    onFallback: (from, to, error) => {
      logError('design', `${from} failed (${messageOf(error)}); falling back to ${to}.`)
    }
  })
  return result.value
}

function streamAttempts(
  system: string,
  prompt: string,
  emit: (delta: string) => void,
  options: StreamOptions
): FallbackAttempt<string>[] {
  const provider = resolveProvider()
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
  const onText = (guard: AttemptGuard, delta: string): void => {
    if (!delta) return
    guard.responded()
    emit(delta)
  }

  const qoderAttempt = (): FallbackAttempt<string> => ({
    label: 'Qoder',
    timeoutMs: CLI_FIRST_RESPONSE_TIMEOUT_MS,
    run: async (guard) => {
      const screens = options.screens ?? []
      const sheet = screens.length > 1 ? buildContactSheet(screens) : null
      const attachment = sheet ?? (screens.length ? screens[screens.length - 1] : null)
      const tempPaths = attachment
        ? await writeTempScreens('qoder', [{ at: Date.now(), data: attachment.data }])
        : []
      const screenNote = sheet ? formatContactSheetNote(sheet.count) : ''
      try {
        const run = startQoderRun({
          prompt: `${system}\n\n${screenNote}${prompt}`,
          model: resolveQoderModel(),
          attachmentPath: tempPaths[0] ?? null,
          onText: (delta) => onText(guard, delta),
          timeoutMs: CLI_TIMEOUT_MS
        })
        guard.onAbort(() => run.cancel())
        return await run.done
      } finally {
        await removeTempScreens(tempPaths)
      }
    }
  })
  const claudeCliAttempt = (): FallbackAttempt<string> => ({
    label: 'Claude Code',
    timeoutMs: CLI_FIRST_RESPONSE_TIMEOUT_MS,
    run: async (guard) => {
      const screens = options.screens ?? []
      const tempPaths = screens.length ? await writeTempScreens('claude', screens) : []
      try {
        const run = startClaudeCliRun({
          prompt: `${system}\n\n${prompt}`,
          model: resolveClaudeCliModel(),
          imagePaths: tempPaths,
          onText: (delta) => onText(guard, delta),
          timeoutMs: CLI_TIMEOUT_MS
        })
        guard.onAbort(() => run.cancel())
        return await run.done
      } finally {
        await removeTempScreens(tempPaths)
      }
    }
  })
  const anthropicAttempt = (): FallbackAttempt<string> => ({
    label: 'Claude',
    run: (guard) => {
      if (!apiKey) throw new Error(NO_KEY)
      return anthropicRevise(apiKey, system, prompt, emit, guard, options)
    }
  })

  const compatAttempt = (targetProvider: 'local' | 'opencode' | 'gemini' | 'openai' | 'copilot' | 'vertex'): FallbackAttempt<string> => ({
    label: compatProviderLabel(targetProvider),
    ...(targetProvider === 'local' ? { timeoutMs: LOCAL_FIRST_RESPONSE_TIMEOUT_MS } : {}),
    run: async (guard) => {
      const target = await resolveCompatTarget(targetProvider)
      return compatRevise(
        {
          url: target.endpoint,
          headers: target.headers,
          model: target.model,
          label: target.label,
          host: target.host,
          maxTokensField: target.maxTokensField,
          includeUsage: target.includeUsage,
          chatTemplateKwargs: target.chatTemplateKwargs,
          textOnly: targetProvider === 'local'
        },
        system,
        prompt,
        emit,
        guard,
        options
      )
    }
  })
  const bedrockAttempt = (): FallbackAttempt<string> => ({
    label: 'Amazon Bedrock',
    timeoutMs: NON_STREAM_TIMEOUT_MS,
    run: async (guard) => {
      const config = resolveBedrockConfig()
      if (!config) {
        throw new Error(
          'SmartIDE is set to Amazon Bedrock, but no AWS credentials are saved. Add access keys in Settings.'
        )
      }
      const result = await bedrockText({
        config,
        model: resolveBedrockModel(),
        system,
        prompt,
        maxTokens: Math.min(options.maxTokens ?? MAX_TOKENS, 8192),
        signal: guard.signal
      })
      if (result.text) {
        guard.responded()
        emit(result.text)
      }
      return result.text
    }
  })
  const providerAttempt = (targetProvider: Provider): FallbackAttempt<string> => {
    if (isCompatProvider(targetProvider)) return compatAttempt(targetProvider)
    if (targetProvider === 'bedrock') return bedrockAttempt()
    if (targetProvider === 'anthropic') return anthropicAttempt()
    if (targetProvider === 'claude-cli') return claudeCliAttempt()
    return qoderAttempt()
  }
  const openRouterAttempt = (): FallbackAttempt<string> => ({
    label: 'OpenRouter',
    run: (guard) => {
      if (!openRouterKey) throw new Error(NO_KEY)
      return openRouterRevise(openRouterKey, system, prompt, emit, guard, options)
    }
  })

  const slots = answerProviderOrder({
    provider,
    hasAnthropicKey: Boolean(apiKey),
    hasClaudeCli: claudeCliAvailable(),
    hasQoderCli: qoderCliAvailable(),
    hasOpenRouterKey: Boolean(openRouterKey)
  })
  if (secondaryProvider) {
    const used = new Set<Provider>()
    const addProvider = (targetProvider: Provider): void => {
      if (used.has(targetProvider)) return
      used.add(targetProvider)
      add(targetProvider, providerAttempt(targetProvider))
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
      add('claude-cli', claudeCliAttempt())
    } else if (slot === 'qoder') {
      add('qoder', qoderAttempt())
    } else if (slot === 'openrouter') {
      add('openrouter', openRouterAttempt())
    }
  }
  return attempts
}

async function anthropicRevise(
  apiKey: string,
  system: string,
  prompt: string,
  emit: (delta: string) => void,
  guard: AttemptGuard,
  options: StreamOptions
): Promise<string> {
  const client = new Anthropic({ apiKey })
  const { current, earlier } = splitScreens(options)
  const stream = client.messages.stream({
    model: resolveModel(),
    max_tokens: options.maxTokens ?? MAX_TOKENS,
    system,
    messages: [
      {
        role: 'user',
        content: current
          ? (buildScreenContent(prompt, current, earlier) as Anthropic.MessageParam['content'])
          : prompt
      }
    ]
  })
  guard.onAbort(() => stream.abort())

  let text = ''
  stream.on('text', (delta) => {
    if (!delta) return
    text += delta
    guard.responded()
    emit(delta)
  })
  const final = await stream.finalMessage()
  if (!text) {
    text = final.content.map((block) => (block.type === 'text' ? block.text : '')).join('')
    if (text) {
      guard.responded()
      emit(text)
    }
  }
  if (final.stop_reason === 'max_tokens' && !options.allowTruncated) {
    throw new Error(options.limitMessage ?? DEFAULT_LIMIT_MESSAGE)
  }
  return text
}

async function openRouterRevise(
  key: string,
  system: string,
  prompt: string,
  emit: (delta: string) => void,
  guard: AttemptGuard,
  options: StreamOptions
): Promise<string> {
  return compatRevise(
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
    system,
    prompt,
    emit,
    guard,
    options
  )
}

async function compatRevise(
  target: {
    url: string
    headers: Record<string, string>
    model: string
    label: string
    host: string
    maxTokensField?: 'max_tokens' | 'max_completion_tokens'
    includeUsage?: boolean
    chatTemplateKwargs?: Record<string, unknown>
    textOnly?: boolean
  },
  system: string,
  prompt: string,
  emit: (delta: string) => void,
  guard: AttemptGuard,
  options: StreamOptions
): Promise<string> {
  const signal = guard.signal
  const screens = target.textOnly ? [] : (options.screens ?? [])
  const omittedScreens = target.textOnly ? (options.screens?.length ?? 0) : 0
  const promptText = omittedScreens
    ? `${prompt}

(${omittedScreens} screenshot(s) omitted: the local model is text-only.)`
    : prompt
  const userContent =
    screens.length > 0
      ? [
          { type: 'text', text: promptText },
          ...screens.map((screen) => ({
            type: 'image_url',
            image_url: { url: `data:image/jpeg;base64,${screen.data}` }
          }))
        ]
      : promptText

  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    response = await net.fetch(target.url, {
      method: 'POST',
      headers: target.headers,
      body: JSON.stringify({
        model: target.model,
        [target.maxTokensField ?? 'max_tokens']: options.maxTokens ?? MAX_TOKENS,
        stream: true,
        ...(target.includeUsage ? { stream_options: { include_usage: true } } : {}),
        ...(target.chatTemplateKwargs ? { chat_template_kwargs: target.chatTemplateKwargs } : {}),
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: userContent }
        ]
      }),
      signal
    })
  } catch (error) {
    if (signal.aborted) throw error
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
  let truncated = false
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
      if (chunkError) throw new Error(chunkError.message ?? `${target.label} returned an error.`)
      const choice = chunk.choices?.[0]
      if (choice?.finish_reason === 'length') truncated = true
      const piece = choice?.delta?.content
      if (piece) {
        text += piece
        guard.responded()
        emit(piece)
      }
    }
  }
  if (truncated && !options.allowTruncated) {
    throw new Error(options.limitMessage ?? DEFAULT_LIMIT_MESSAGE)
  }
  return text
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function friendlyError(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  if (error instanceof ProviderFallbackError) {
    return error.attempts
      .map((attempt) => `${attempt.label} failed: ${friendlyError(attempt.error)}`)
      .join(' ')
  }
  if (/Qoder CLI not found|Claude Code CLI not found|not signed in/i.test(error.message)) {
    return error.message
  }
  if (/Could not reach (127\.0\.0\.1|localhost|\[::1\])/i.test(error.message)) {
    return 'Could not reach the local Qwen server. Start llama-server on http://127.0.0.1:8080 (or set the local server URL in Settings), then try again.'
  }
  const status = (error as { status?: number }).status
  if (/API key not valid|API_KEY_INVALID/i.test(error.message)) {
    return 'The Gemini API key was rejected. Update it in Settings.'
  }
  if (/FreeUsageLimit|Free usage limit/i.test(error.message)) {
    return 'OpenCode free models only run inside OpenCode. Save an OpenCode Console key in Settings or pick another model.'
  }
  if (status === 401) return 'The API key was rejected (401). Update it in Settings.'
  if (status === 403) return 'This key is not allowed to use the selected model (403).'
  if (status === 429) return 'Rate limited or out of credit (429). Try again shortly.'
  if (error.name === 'APIConnectionError') {
    return 'Could not reach api.anthropic.com. Check your network or proxy.'
  }
  return error.message
}
