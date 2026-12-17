import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import {
  BUILTIN_HARNESS_TASKS,
  buildHarnessSummary,
  estimateHarnessCostUsd,
  evaluateHarnessChecks,
  isSafeRelativePath,
  normalizeHarnessTasks,
  type HarnessSummary,
  type HarnessTask,
  type HarnessTaskResult
} from '../shared/harnessEvalCore'
import { IPC } from '../shared/ipc'
import type { Provider } from '../shared/types'
import { IdeChatAgent, type ChatSink } from './ideChat'
import {
  resolveBedrockModel,
  resolveClaudeCliModel,
  resolveCopilotModel,
  resolveGeminiModel,
  resolveModel,
  resolveOpenAiModel,
  resolveOpenCodeModel,
  resolveProvider,
  resolveQoderModel,
  resolveVertexModel
} from './settings'

const HARNESS_PROVIDERS: Provider[] = [
  'anthropic',
  'opencode',
  'gemini',
  'openai',
  'copilot',
  'bedrock',
  'vertex'
]

const TASK_TIMEOUT_MS = 120_000

export function defaultHarnessModel(provider: Provider): string {
  if (provider === 'opencode') return resolveOpenCodeModel()
  if (provider === 'gemini') return resolveGeminiModel()
  if (provider === 'openai') return resolveOpenAiModel()
  if (provider === 'copilot') return resolveCopilotModel()
  if (provider === 'bedrock') return resolveBedrockModel()
  if (provider === 'vertex') return resolveVertexModel()
  if (provider === 'qoder') return resolveQoderModel()
  if (provider === 'claude-cli') return resolveClaudeCliModel()
  return resolveModel()
}

function readTaskFile(root: string, rel: string): string | null {
  if (!isSafeRelativePath(rel)) return null
  const target = resolve(root, rel)
  if (!target.startsWith(root + sep)) return null
  try {
    return readFileSync(target, 'utf8')
  } catch {
    return null
  }
}

export async function runHarnessEval(options?: {
  provider?: Provider
  model?: string | null
  tasks?: unknown
}): Promise<HarnessSummary> {
  const provider = options?.provider ?? resolveProvider()
  if (!HARNESS_PROVIDERS.includes(provider)) {
    throw new Error(
      'Harness eval runs on API providers: anthropic, openai, copilot, bedrock, vertex, opencode or gemini. Switch the backend in Settings first.'
    )
  }
  const model = options?.model?.trim() || defaultHarnessModel(provider)
  const tasks: HarnessTask[] = normalizeHarnessTasks(
    Array.isArray(options?.tasks) && options.tasks.length ? options.tasks : BUILTIN_HARNESS_TASKS
  )
  if (!tasks.length) throw new Error('No valid harness tasks were provided.')

  const base = await mkdtemp(join(tmpdir(), 'smartide-harness-'))
  const results: HarnessTaskResult[] = []
  try {
    for (const task of tasks) {
      const root = join(base, task.id)
      await mkdir(root, { recursive: true })
      for (const [rel, content] of Object.entries(task.setup)) {
        if (!isSafeRelativePath(rel)) continue
        const target = resolve(root, rel)
        if (!target.startsWith(root + sep)) continue
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, content, 'utf8')
      }
      const started = Date.now()
      let toolCalls = 0
      let turns = 0
      let inputTokens = 0
      let outputTokens = 0
      let finalText = ''
      let error: string | undefined
      const sink: ChatSink = (channel, ...args) => {
        if (channel === IPC.chatTool) {
          const event = args[0] as { status?: string } | undefined
          if (event?.status && event.status !== 'running') toolCalls += 1
        } else if (channel === IPC.chatDelta) {
          finalText = (finalText + String(args[0] ?? '')).slice(-8_000)
        } else if (channel === IPC.chatUsage) {
          const usage = args[0] as { inputTokens?: number; outputTokens?: number } | undefined
          turns += 1
          inputTokens += Number(usage?.inputTokens) || 0
          outputTokens += Number(usage?.outputTokens) || 0
        } else if (channel === IPC.chatError) {
          error = String(args[0] ?? 'Chat error')
        }
      }
      const agent = new IdeChatAgent(() => undefined)
      let timer: NodeJS.Timeout | null = null
      const timeout = new Promise<void>((resolveTimeout) => {
        timer = setTimeout(() => {
          agent.cancel()
          error = error ?? `Timed out after ${Math.round(TASK_TIMEOUT_MS / 1000)}s`
          resolveTimeout()
        }, TASK_TIMEOUT_MS)
        timer.unref?.()
      })
      try {
        await Promise.race([
          agent.sendMessage(
            task.prompt,
            { roots: [root], activePath: null, activeName: null, dirty: false, snapshot: null },
            sink,
            {
              allowPlan: false,
              autoApprove: true,
              maxIterations: task.maxTurns,
              provider,
              model
            }
          ),
          timeout
        ])
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught)
      } finally {
        if (timer) clearTimeout(timer)
      }
      const checks = evaluateHarnessChecks(task.checks, (rel) => readTaskFile(root, rel))
      results.push({
        id: task.id,
        passed: !error && checks.every((check) => check.passed),
        checks,
        turns,
        toolCalls,
        inputTokens,
        outputTokens,
        estimatedCostUsd: estimateHarnessCostUsd(model, inputTokens, outputTokens),
        durationMs: Date.now() - started,
        finalText: finalText.slice(-4_000),
        ...(error ? { error } : {})
      })
    }
  } finally {
    await rm(base, { recursive: true, force: true }).catch(() => undefined)
  }
  return buildHarnessSummary({ provider, model, results })
}
