import { isAgentAction, parseAgentRef, resolveAgentRuns } from '../shared/agentRef.ts'
import type { AgentAction } from '../shared/agentRef.ts'
import type { PlanManager } from './plans'
import type { RunManager } from './runs'

export interface AgentControlRequest {
  action: AgentAction
  agent: string
  message: string
}

export interface AgentControlOutcome {
  text: string
  isError?: boolean
}

export type AgentControlHandler = (
  request: AgentControlRequest
) => Promise<AgentControlOutcome> | AgentControlOutcome

type RunsApi = Pick<RunManager, 'list' | 'info' | 'steer' | 'pause' | 'resume' | 'cancel'>
type PlansApi = Pick<PlanManager, 'list'>

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function controlAgents(
  runs: RunsApi,
  plans: PlansApi,
  request: AgentControlRequest
): Promise<AgentControlOutcome> {
  const action = request?.action
  if (!isAgentAction(action)) {
    return {
      text: `Unknown action "${String(action ?? '')}". Use steer, pause, resume, cancel or status.`,
      isError: true
    }
  }
  const agent = String(request.agent ?? '').trim()
  const ref = parseAgentRef(agent)
  if (!ref) {
    return {
      text: `Unrecognized agent reference "${agent}". Use a label like #3, a range like #2-4, or all.`,
      isError: true
    }
  }
  const message = String(request.message ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
  if (action === 'steer' && !message) {
    return { text: 'Steering needs a message with the new instruction for the agent.', isError: true }
  }

  const planList = await plans.list()
  const plan =
    planList.find((item) => item.status === 'running' || item.status === 'interrupted') ??
    planList.find((item) => item.steps.some((step) => step.runId))
  const resolved = resolveAgentRuns(ref, runs.list(), plan?.id ?? null)
  if (!resolved.targets.length && !resolved.missing.length) {
    return {
      text: 'No numbered agents have started yet. Start a plan from the Runs dock first.',
      isError: true
    }
  }

  const lines: string[] = []
  let ok = 0
  let failed = 0
  for (const label of resolved.missing) {
    failed += 1
    lines.push(
      `No run found for agent ${label}${plan ? ` in plan "${plan.title}"` : ''} — it may not have started yet.`
    )
  }
  for (const target of resolved.targets) {
    const label = target.label || target.id
    const name = `${label} (${target.title})`
    try {
      if (action === 'steer') {
        runs.steer(target.id, message)
        ok += 1
        lines.push(`Steered ${name}: the note reaches it at its next step.`)
        continue
      }
      const run = runs.info(target.id)
      if (!run) throw new Error('Run not found.')
      if (action === 'status') {
        const extras = [`status ${run.status}`]
        if (run.pendingApproval) extras.push(`waiting to run "${run.pendingApproval.command}"`)
        if (run.changedFiles.length) extras.push(`${run.changedFiles.length} file(s) changed`)
        if (run.error) extras.push(`error: ${run.error}`)
        if (run.lastSteer) extras.push(`last steer: ${run.lastSteer}`)
        lines.push(`${label} ${run.title} — ${extras.join(', ')}`)
        ok += 1
        continue
      }
      if (action === 'pause') {
        if (run.status !== 'running' && run.status !== 'waiting') {
          throw new Error(
            run.status === 'paused'
              ? `Agent ${label} is already paused.`
              : `Agent ${label} is ${run.status}; only running agents can be paused.`
          )
        }
        runs.pause(target.id)
        ok += 1
        lines.push(`Paused ${name}.`)
        continue
      }
      if (action === 'resume') {
        if (run.status !== 'paused') {
          throw new Error(`Agent ${label} is ${run.status}; it is not paused.`)
        }
        runs.resume(target.id)
        ok += 1
        lines.push(`Resumed ${name}.`)
        continue
      }
      if (action === 'cancel') {
        if (['done', 'failed', 'cancelled'].includes(run.status)) {
          throw new Error(`Agent ${label} has already finished (${run.status}).`)
        }
        runs.cancel(target.id)
        ok += 1
        lines.push(`Stopped ${name}.`)
      }
    } catch (error) {
      failed += 1
      lines.push(`${label}: ${errorText(error)}`)
    }
  }
  if (action === 'steer' && ok > 0) {
    lines.push('Steer notes never grant new command permissions; approval rules stay as they are.')
  }
  return failed > 0 && ok === 0
    ? { text: lines.join('\n'), isError: true }
    : { text: lines.join('\n') }
}
