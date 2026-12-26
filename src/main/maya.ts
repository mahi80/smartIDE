import type {
  MayaAnswerResult,
  MayaAskRequest,
  MayaGapRequest,
  MayaGapResult,
  MayaGuideRequest
} from '../shared/types'
import {
  buildGapCheckPrompt,
  buildMayaChatPrompt,
  buildMayaCoachPrompt,
  ensureMayaBullets,
  MAYA_CHAT_SYSTEM,
  MAYA_COACH_SYSTEM,
  MAYA_GAP_SYSTEM,
  parseGapReport
} from '../shared/mayaCore'
import { formatScreenMemoryNote } from './answerCore'
import { buildDesignBrief } from './designBriefCore'
import { friendlyError, streamModelText, type ModelStreamState } from './designChat'
import { designContextSources } from './designSources'
import { logError } from './log'
import { readDesignDoc } from './prep'
import {
  designFirstResponseTimeoutMs,
  firstResponseTimeoutMs,
  interviewFirstResponseTimeoutMs
} from './providerFallback'
import type { ScreenFrame } from './screenMemoryCore'
import { SESSION_MEMORY_TRANSCRIPT_CHARS } from './sessionMemoryCore'
import { resolveSessionMemoryEnabled } from './settings'
import { getTranscriptContext } from './transcript'

const MAX_CONTEXT_CHARS = 4500
const DESIGN_BRIEF_CHARS = 6000

let active: ModelStreamState | null = null
let guideActive: ModelStreamState | null = null

export function cancelMaya(): { ok: true } {
  if (active) {
    active.canceled = true
    active.stop()
  }
  return { ok: true }
}

export function cancelMayaGuide(): { ok: true } {
  if (guideActive) {
    guideActive.canceled = true
    guideActive.stop()
  }
  return { ok: true }
}

function makeEmit(onDelta: (delta: string) => void): (delta: string) => void {
  return (delta: string): void => {
    if (!delta) return
    try {
      onDelta(delta)
    } catch {
      // ignore renderer delivery failures
    }
  }
}

export async function askMaya(
  request: MayaAskRequest,
  onDelta: (delta: string) => void,
  screens: ReadonlyArray<ScreenFrame> = [],
  memoryContext = ''
): Promise<MayaAnswerResult> {
  const question = String(request?.question ?? '').trim()
  if (!question) return { ok: false, error: 'Type a question for Maya first.' }
  if (active) return { ok: false, error: 'Maya is already answering. Wait for it to finish or press Stop.' }

  const state: ModelStreamState = { canceled: false, stop: () => undefined }
  active = state
  try {
    const doc = await readDesignDoc(request?.root ?? undefined)
    const brief = doc.text.trim() ? buildDesignBrief(doc.text, DESIGN_BRIEF_CHARS) : ''
    const context = String(request?.context ?? '').slice(0, MAX_CONTEXT_CHARS)
    const transcript = resolveSessionMemoryEnabled()
      ? await getTranscriptContext(SESSION_MEMORY_TRANSCRIPT_CHARS).catch(() => '')
      : ''
    const screenMemoryNote = formatScreenMemoryNote(Math.max(0, screens.length - 1))
    const interview = request?.interview === true
    const raw = await streamModelText(
      MAYA_CHAT_SYSTEM,
      buildMayaChatPrompt({
        question,
        context,
        designBrief: brief,
        transcript,
        screenMemoryNote,
        memoryContext
      }),
      makeEmit(onDelta),
      state,
      {
        maxTokens: 1500,
        limitMessage: 'Maya reached the answer length limit. Ask a shorter question.',
        screens,
        firstResponseTimeoutMs: interview
          ? interviewFirstResponseTimeoutMs()
          : firstResponseTimeoutMs(),
        interview,
        strictFirstResponseTimeout: interview
      }
    )
    if (state.canceled) return { ok: false, canceled: true, error: 'Stopped.' }
    const text = ensureMayaBullets(raw.trim())
    if (!text) return { ok: false, error: 'The model returned an empty answer.' }
    return { ok: true, text }
  } catch (error) {
    if (state.canceled) return { ok: false, canceled: true, error: 'Stopped.' }
    logError('maya', error)
    return { ok: false, error: friendlyError(error) }
  } finally {
    if (active === state) active = null
  }
}

export async function checkMayaGaps(
  request: MayaGapRequest,
  onDelta: (delta: string) => void
): Promise<MayaGapResult> {
  if (active) return { ok: false, error: 'Maya is already answering. Wait for it to finish or press Stop.' }

  const planPrompt = String(request?.planPrompt ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
  const doc = await readDesignDoc(request?.root ?? undefined)
  const designDoc = doc.text.trim()
  const sources = await designContextSources(request?.root ?? undefined, planPrompt)
  if (!planPrompt && !designDoc && !sources.length) {
    return {
      ok: false,
      error:
        'Add a plan prompt or upload a BRD in Design > Plan (or generate the design document) first, then ask me to check for gaps.'
    }
  }

  const state: ModelStreamState = { canceled: false, stop: () => undefined }
  active = state
  try {
    const raw = await streamModelText(
      MAYA_GAP_SYSTEM,
      buildGapCheckPrompt({
        planPrompt,
        designDoc,
        sources: sources.map((source) => ({ name: source.name, text: source.text }))
      }),
      makeEmit(onDelta),
      state,
      {
        maxTokens: 3500,
        limitMessage: 'Maya reached the answer length limit while checking. Try again.',
        firstResponseTimeoutMs: designFirstResponseTimeoutMs()
      }
    )
    if (state.canceled) return { ok: false, canceled: true, error: 'Stopped.' }
    return { ok: true, report: parseGapReport(raw) }
  } catch (error) {
    if (state.canceled) return { ok: false, canceled: true, error: 'Stopped.' }
    logError('maya', error)
    return { ok: false, error: friendlyError(error) }
  } finally {
    if (active === state) active = null
  }
}

export async function guideMayaConversation(
  request: MayaGuideRequest,
  onDelta: (delta: string) => void,
  editorExcerpt = '',
  screens: ReadonlyArray<ScreenFrame> = []
): Promise<MayaAnswerResult> {
  const trigger = String(request?.trigger ?? '').trim()
  const conversation = String(request?.conversation ?? '').trim()
  if (!trigger && !conversation) {
    return { ok: false, error: 'No interviewer speech to respond to yet.' }
  }
  if (guideActive) {
    guideActive.canceled = true
    guideActive.stop()
  }
  const state: ModelStreamState = { canceled: false, stop: () => undefined }
  guideActive = state
  try {
    const doc = await readDesignDoc(request?.root ?? undefined).catch(() => ({ path: '', text: '' }))
    const brief = doc.text.trim() ? buildDesignBrief(doc.text, DESIGN_BRIEF_CHARS) : ''
    const context = String(request?.context ?? '').slice(0, MAX_CONTEXT_CHARS)
    const storedTranscript = resolveSessionMemoryEnabled()
      ? await getTranscriptContext(SESSION_MEMORY_TRANSCRIPT_CHARS).catch(() => '')
      : ''
    const fullConversation =
      storedTranscript.length > conversation.length ? storedTranscript : conversation
    const screenMemoryNote = formatScreenMemoryNote(Math.max(0, screens.length - 1))
    const interview = request?.interview === true
    const raw = await streamModelText(
      MAYA_COACH_SYSTEM,
      buildMayaCoachPrompt({
        trigger,
        conversation: fullConversation,
        designBrief: brief,
        context,
        editorExcerpt,
        screenMemoryNote
      }),
      makeEmit(onDelta),
      state,
      {
        maxTokens: 1600,
        allowTruncated: true,
        screens,
        firstResponseTimeoutMs: interview
          ? interviewFirstResponseTimeoutMs()
          : firstResponseTimeoutMs(),
        interview,
        strictFirstResponseTimeout: interview
      }
    )
    if (state.canceled) return { ok: false, canceled: true, error: 'Stopped.' }
    const text = raw.trim()
    if (!text) return { ok: false, error: 'The model returned empty guidance.' }
    return { ok: true, text }
  } catch (error) {
    if (state.canceled) return { ok: false, canceled: true, error: 'Stopped.' }
    logError('maya', error)
    return { ok: false, error: friendlyError(error) }
  } finally {
    if (guideActive === state) guideActive = null
  }
}
