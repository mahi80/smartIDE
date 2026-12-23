import { readdir } from 'node:fs/promises'
import Anthropic from '@anthropic-ai/sdk'
import { net } from 'electron'
import {
  looksLikeTemplateDesignDoc,
  parsePlanText,
  planDependencyOrphans,
  repairPlanDependencies,
  trimDesignDoc,
  type PlanDraft
} from '../shared/plan'
import { parseDesignRequirements } from './acceptanceCore'
import { runTitle } from './runCore'
import { QUALITY_RULES } from './quality'
import {
  resolveApiKey,
  resolveBedrockModel,
  resolveModel,
  resolveOpenRouterKey,
  resolveOpenRouterModel,
  resolveProvider,
  resolveSecondaryProvider
} from './settings'
import {
  OPENROUTER_URL,
  compatHttpError,
  openRouterCompletionResult,
  openRouterHeaders,
  openRouterHttpError
} from './openRouterCore'
import { bedrockText, resolveBedrockConfig, type BedrockConfig } from './bedrock'
import {
  isCompatProvider,
  resolveCompatTarget,
  type CompatTarget
} from './providerCompat'
import type { Provider } from '../shared/types'

const PLANNER_MAX_TOKENS = 16000

const SKIP_ENTRIES = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'release',
  '.next',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.vscode'
])

const PLANNER_PROMPT = `You decompose a coding goal into an execution plan for up to 10 numbered autonomous background agents (#1 .. #10, also called #agent1 .. #agent10).
Each agent works alone in its own git worktree, edits files, and runs tests. It only sees its own step, the files it owns and its design-document section, so every task must be self-contained.

Return ONLY a JSON object, no prose:
{"title":"<=80 chars","contracts":[{"path":"api/openapi.yaml","summary":"<=120 chars","content":"full shared contract text"}],"steps":[{"id":"s1","label":"#1","title":"<=80 chars","task":"complete instruction","owns":["path/or/area"],"designRef":"design section heading","requirements":["FR-1","NFR-3"],"dependsOn":[],"model":"","subagent":""}]}

Rules:
- Keep the JSON compact enough to finish in one response: each task at most 1,200 characters and each contract content at most 2,000 characters. No markdown fences, comments or text outside the JSON.
- 2 to 10 steps; for a full end-to-end build from a template design document use 8 to 10 steps.
- contracts: 1 to 5 shared contracts that every agent must conform to — API schema/OpenAPI, shared TypeScript or Python types, database schema/migrations, module boundaries. Write each one as an object with path (relative/file.ext), summary (one line) and content (the complete contract text) fields. Keep them concise and deterministic (exact names, routes, fields, status codes); include no secrets. The app pins each contract under .smartide/contracts/<path> before any agent starts, so paths must be relative and unique. Return an empty array only when the work has no shared interfaces. Reference the contract paths in step tasks and never contradict them.
- label: "#1" through "#10", unique and in order. Keep labels when merging or splitting work.
- owns: the files or directories this agent may create or edit. Keep ownership disjoint between steps that can run in parallel so their branches merge cleanly; never list another agent's files. Quote the concrete paths in the task as well.
- designRef: the exact design-document section heading this step implements, or "" when there is no design document.
- requirements: IDs of the numbered design requirements this step satisfies (for example ["FR-1","NFR-3","INF-1","SEC-2"]). Use only IDs from the requirement catalog supplied with the design document. Every catalog requirement, including inferred INF-n lines, must appear in at least one step; a step with no matching requirement uses [].
- task: a self-contained instruction naming the files, expected behavior, interfaces and contracts from the design document, including the concurrency, locking, idempotency, caching, failure handling and observability decisions that belong to the step, and the acceptance checks (tests, lint, typecheck or build to run). Never ask questions.
- model: optional model override for this step as "provider:model" (provider is anthropic, opencode, gemini, openai, copilot, bedrock or vertex), or "" to inherit the default model. Use it only when a step clearly benefits (for example a fast model for scaffolding or a stronger one for review).
- subagent: optional specialist role for this step (code-reviewer, test-engineer, security-auditor, docs-writer, debugger or another configured subagent), or "" to use the default role.
- dependsOn: ids of earlier steps only. Steps that touch disjoint files should leave dependsOn empty so they run in parallel, except that when the plan has a foundation or scaffold step (the one owning shared contracts, root manifests, tooling or Docker/CI files), every other step must include that step's id in dependsOn; only the foundation step has an empty dependsOn.
- The final step must verify the integrated work (lint, tests, typecheck, build) and depend on the implementation steps.
- Keep the plan minimal; do not invent unrelated work.

When the saved design document follows the bundled template (RAG, LangGraph orchestration, guardrails, evaluation, observability, Azure Container Apps, CI/CD, performance testing, SonarQube/coverage/ruff/pylint, functional and non-functional requirements), default to this skeleton and keep its labels; merge or split only if the document clearly requires it. Apply the default architecture and RAG checks for any cloud and assign them to steps: RAG document ingest from knowledge/, hybrid vector + keyword/BM25 search with reranking and citations, MCP search_docs tool, security guardrails, MCP server requirement, agent tool-call authorization backed by Key Vault/managed identity, LangGraph supervisor/agent router, observability and tool-call audit, evaluation, SonarQube/coverage/SAST, private networking, IaC and CI/CD (map vendor names to the target cloud):
- #1: scaffold + tooling (.gitignore excluding .venv, venv, node_modules, caches and build outputs, .gitattributes, ruff, pylint, mypy, pytest, coverage and SonarQube config, security scanning, Dockerfile, dependency manifests). Owns .gitignore, .gitattributes, pyproject.toml, requirements*.txt, .ruff.toml, pytest.ini, Dockerfile, .dockerignore, sonar-project.properties.
- #2: RAG (document ingest from knowledge/ for PDF/DOCX/DOC/MD/TXT, chunking, embeddings, hybrid vector + keyword/BM25 retrieval, reranking, citations, index ACLs; exposes search_docs). Owns rag/ and knowledge/ document fixtures.
- #3: LangGraph graph, supervisor/agent router and model router (nodes, specialist agents, routing, shared state, checkpoints, budgets, failure handling). Owns the graph package.
- #4: MCP server and tools (tool registry, transport, per-tool scopes, schema validation, permission policy, Key Vault-backed tool-call authorization; registers the search_docs tool backed by the rag package). Owns the mcp package and tool config.
- #5: authentication, authorization and guardrails (input/output guardrails, PII, prompt-injection defenses, default-deny policy, secrets from Key Vault/managed identity). Owns the security package.
- #6: API and data model (endpoints, schemas, persistence, migrations). Owns the api and models/db packages.
- #7: frontend (chat/workspace UI, API client, streaming, citations and review views). Owns the frontend directory.
- #8: observability (structured logs, OpenTelemetry traces per run/node/tool call, per-tool-call audit, token cost metrics, dashboards and alerts). Owns the observability package and telemetry config.
- #9: evaluation suite (DeepEval metrics, custom evaluations, golden set, LLM-as-judge, red-team tests, CI gate). Owns evals/ and eval tests.
- #10: tests, performance testing, target-cloud deployment and CI/CD (integration tests, load tests, Docker Compose, infra/IaC, GitHub Actions, RUN.md, .env.example). Owns tests/, tests/perf/, infra/, .github/workflows/, docker-compose.yml, scripts/, scripts/dev.sh, RUN.md, .env.example and dependsOn all implementation steps. It must write docker-compose.yml, .env.example, scripts/dev.sh and a short RUN.md (clone, copy .env.example, docker compose up, or run locally/in WSL).`

async function projectSnapshot(root: string): Promise<string> {
  try {
    const entries = await readdir(root, { withFileTypes: true })
    return entries
      .filter((entry) => !SKIP_ENTRIES.has(entry.name))
      .slice(0, 40)
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
      .join(', ')
  } catch {
    return '(unavailable)'
  }
}

function textOf(response: Anthropic.Message): string {
  return response.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function combinedFailure(direct: unknown, fallback: unknown): Error {
  return new Error(
    `Claude failed: ${errorText(direct)} OpenRouter fallback also failed: ${errorText(fallback)}`
  )
}

interface PlannerResponse {
  text: string
  truncated: boolean
}

async function requestAnthropicPlan(
  apiKey: string,
  system: string,
  userPrompt: string
): Promise<PlannerResponse> {
  const client = new Anthropic({ apiKey })
  const response = await client.messages.create(
    {
      model: resolveModel(),
      max_tokens: PLANNER_MAX_TOKENS,
      system,
      messages: [{ role: 'user', content: userPrompt }]
    },
    { timeout: 120_000 }
  )
  return { text: textOf(response), truncated: response.stop_reason === 'max_tokens' }
}

async function requestOpenRouterPlan(
  key: string,
  system: string,
  userPrompt: string
): Promise<PlannerResponse> {
  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    response = await net.fetch(OPENROUTER_URL, {
      method: 'POST',
      headers: openRouterHeaders(key),
      body: JSON.stringify({
        model: resolveOpenRouterModel(),
        max_tokens: PLANNER_MAX_TOKENS,
        stream: false,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: userPrompt }
        ]
      }),
      signal: AbortSignal.timeout(120_000)
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new Error('OpenRouter did not answer the planner request in time.')
    }
    throw new Error(`Could not reach openrouter.ai: ${errorText(error)}`)
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw openRouterHttpError(response.status, detail)
  }
  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new Error('OpenRouter returned a response that was not valid JSON.')
  }
  return openRouterCompletionResult(body)
}

async function requestCompatPlan(
  target: CompatTarget,
  system: string,
  userPrompt: string
): Promise<PlannerResponse> {
  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    response = await net.fetch(target.endpoint, {
      method: 'POST',
      headers: target.headers,
      body: JSON.stringify({
        model: target.model,
        [target.maxTokensField ?? 'max_tokens']: PLANNER_MAX_TOKENS,
        stream: false,
        ...(target.chatTemplateKwargs ? { chat_template_kwargs: target.chatTemplateKwargs } : {}),
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: userPrompt }
        ]
      }),
      signal: AbortSignal.timeout(120_000)
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new Error(`${target.label} did not answer the planner request in time.`)
    }
    throw new Error(`Could not reach ${target.host}: ${errorText(error)}`)
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw compatHttpError(target.label, response.status, detail)
  }
  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new Error(`${target.label} returned a response that was not valid JSON.`)
  }
  return openRouterCompletionResult(body)
}

async function requestBedrockPlan(
  config: BedrockConfig,
  system: string,
  userPrompt: string
): Promise<PlannerResponse> {
  const result = await bedrockText({
    config,
    model: resolveBedrockModel(),
    system,
    prompt: userPrompt,
    maxTokens: 8192,
    signal: AbortSignal.timeout(120_000)
  })
  return { text: result.text, truncated: result.truncated }
}

async function requestPlanForProvider(
  targetProvider: Provider,
  system: string,
  userPrompt: string
): Promise<PlannerResponse> {
  if (isCompatProvider(targetProvider)) {
    return requestCompatPlan(await resolveCompatTarget(targetProvider), system, userPrompt)
  }
  if (targetProvider === 'bedrock') {
    const config = resolveBedrockConfig()
    if (!config) {
      throw new Error(
        'The planner is set to Amazon Bedrock, but no AWS credentials are saved. Add access keys in the assistant Settings.'
      )
    }
    return requestBedrockPlan(config, system, userPrompt)
  }
  const apiKey = resolveApiKey()
  if (!apiKey) {
    throw new Error('No Anthropic API key is saved for this planner provider.')
  }
  return requestAnthropicPlan(apiKey, system, userPrompt)
}

function requirementCatalog(fullDesignDoc: string): string {
  const requirements = parseDesignRequirements(fullDesignDoc)
  if (!requirements.length) return ''
  const lines = requirements.map((requirement) => {
    const text = requirement.text.length > 180 ? `${requirement.text.slice(0, 179)}…` : requirement.text
    const meta = [requirement.kind, requirement.section].filter(Boolean).join(', ')
    return `- ${requirement.id}${meta ? ` (${meta})` : ''}: ${text}`
  })
  return `\n\nNumbered requirements in the saved design document (declare which IDs each step satisfies in "requirements"; cover every one with at least one step):\n${lines.join('\n')}`
}

export async function requestPlan(
  goal: string,
  root: string,
  savedDesignDoc = '',
  fullDesignDoc = savedDesignDoc
): Promise<PlanDraft> {
  const provider = resolveProvider()
  const secondaryProvider = resolveSecondaryProvider()
  const compatOnly = isCompatProvider(provider) || provider === 'bedrock'
  const apiKey = compatOnly ? null : resolveApiKey()
  const fallbackKey = compatOnly ? null : resolveOpenRouterKey()
  if (!compatOnly && !apiKey && !fallbackKey && !secondaryProvider) {
    throw new Error(
      'No Anthropic or OpenRouter API key. Add one in the assistant Settings to use the planner.'
    )
  }
  const design = savedDesignDoc ? trimDesignDoc(savedDesignDoc, 20_000) : ''
  const template = design ? looksLikeTemplateDesignDoc(design) : false
  const designBlock = design
    ? `\n\nSaved overlay design document (source of truth for requirements, interfaces, contracts, deployment and quality gates):\n${design}${
        template
          ? '\n\nThis design document follows the bundled template: use the 10-agent skeleton above unless the document clearly calls for merging or splitting, keeping labels #1..#10 and disjoint file ownership.'
          : ''
      }`
    : '\n\nNo saved design document yet: derive ownership and interfaces from the goal and the project entries.'
  const catalogBlock = requirementCatalog(fullDesignDoc)
  const system = `${PLANNER_PROMPT}\n\n${QUALITY_RULES}`
  const context = `Goal:\n${goal}\n\nProject root: ${root}\nTop-level entries: ${await projectSnapshot(root)}${designBlock}${catalogBlock}`
  const providerChain: Provider[] = secondaryProvider ? [provider, secondaryProvider] : [provider]
  let previousError = ''
  let repairedFallback: PlanDraft | null = null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const userPrompt = attempt
      ? `${context}\n\nYour previous answer was rejected: ${previousError}\nReturn corrected JSON only. Keep it compact so it fits in one response: at most 8 steps, each task under 600 characters, and at most 3 contracts with content under 1,200 characters each. No prose or markdown fences.`
      : context
    let result: PlannerResponse | null = null
    const failures: unknown[] = []
    for (const targetProvider of providerChain) {
      try {
        result = await requestPlanForProvider(targetProvider, system, userPrompt)
        break
      } catch (error) {
        failures.push(error)
      }
    }
    if (!result) {
      if (fallbackKey) {
        try {
          result = await requestOpenRouterPlan(fallbackKey, system, userPrompt)
        } catch (fallbackError) {
          if (!failures.length) throw fallbackError
          throw combinedFailure(failures[0], fallbackError)
        }
      } else if (failures.length === 1) {
        throw failures[0]
      } else if (failures.length > 1) {
        throw new Error(failures.map(errorText).join(' | '))
      } else {
        throw new Error('No planner provider is available.')
      }
    }
    try {
      if (result.truncated) {
        throw new Error('The planner response hit the model output limit.')
      }
      const draft = parsePlanText(result.text, runTitle(goal, 60))
      const orphans = planDependencyOrphans(draft.steps)
      if (orphans.length) {
        repairedFallback = repairPlanDependencies(draft)
        if (attempt === 0) {
          throw new Error(
            `Steps ${orphans.map((step) => step.label).join(', ')} have no dependencies; every step other than the foundation step must depend on the foundation step.`
          )
        }
        return repairedFallback
      }
      return draft
    } catch (error) {
      previousError = errorText(error)
    }
  }
  if (repairedFallback) return repairedFallback
  throw new Error(`The planner could not produce a valid plan: ${previousError}`)
}
