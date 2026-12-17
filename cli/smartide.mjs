#!/usr/bin/env node
// SmartIDE CLI — validates and previews SmartIDE plugin, workflow, automation,
// subagent, permission and remote-host definitions from a terminal.
// Requires Node 24+ (imports the shared TypeScript cores directly).

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

function shared(name) {
  return import(pathToFileURL(join(root, 'src', 'shared', `${name}.ts`)).href)
}

const USAGE = `smartide — SmartIDE command line

Usage:
  smartide version
  smartide permissions <read-only|workspace|unrestricted> [--command "git status"]
  smartide model parse <provider:model>
  smartide plugins validate <manifest.json | ->
  smartide plugins catalog <catalog.json | ->
  smartide plugins search <catalog.json> <query>
  smartide subagents validate <subagent.json | ->
  smartide workflows validate <workflow.json | ->
  smartide automations next <automation.json | ->
  smartide remote ssh-args <host.json | -> <command>

In SmartIDE itself use the Hub (subagents, workflows, automations, plugins, remote
hosts), Settings -> permission preset, and Settings -> Voice/STT.`

function readJson(source) {
  const text = source === '-' ? readFileSync(0, 'utf8') : readFileSync(source, 'utf8')
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`${source}: invalid JSON (${error.message})`)
  }
}

function print(value) {
  if (typeof value === 'string') process.stdout.write(`${value}\n`)
  else process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
}

async function main(argv) {
  const [command, ...rest] = argv
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    print(USAGE)
    return
  }
  if (command === 'version' || command === '--version' || command === '-v') {
    const pkg = readJson(join(root, 'package.json'))
    print(`smartide ${pkg.version}`)
    return
  }

  if (command === 'permissions') {
    const preset = rest[0]
    const { describePermissionPreset, decideAgentAccess, parsePermissionPreset } = await shared('sandboxCore')
    if (!preset) throw new Error('Usage: smartide permissions <read-only|workspace|unrestricted> [--command "..."]')
    if (preset !== 'read-only' && preset !== 'workspace' && preset !== 'unrestricted') {
      throw new Error(`Unknown preset "${preset}". Use read-only, workspace or unrestricted.`)
    }
    const flag = rest.indexOf('--command')
    if (flag >= 0) {
      const line = rest[flag + 1] ?? ''
      print(decideAgentAccess(parsePermissionPreset(preset), 'command', line))
      return
    }
    print(describePermissionPreset(preset))
    return
  }

  if (command === 'model') {
    const [sub, spec] = rest
    const { parseModelSpec } = await shared('modelSpec')
    if (sub !== 'parse' || spec === undefined) throw new Error('Usage: smartide model parse <provider:model>')
    print(parseModelSpec(spec))
    return
  }

  if (command === 'plugins') {
    const { parsePluginManifest, parseCatalog, searchPlugins, renderSkillMarkdown } = await shared('pluginCore')
    const [sub, source, extra] = rest
    if (sub === 'validate') {
      if (!source) throw new Error('Usage: smartide plugins validate <manifest.json | ->')
      const manifest = parsePluginManifest(readJson(source))
      print({
        ok: true,
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        skills: manifest.skills.map((skill) => skill.name)
      })
      const preview = manifest.skills[0] ? renderSkillMarkdown(manifest.skills[0]) : ''
      if (preview) process.stdout.write(`\n--- first skill preview ---\n${preview.slice(0, 600)}\n`)
      return
    }
    if (sub === 'catalog') {
      if (!source) throw new Error('Usage: smartide plugins catalog <catalog.json | ->')
      const result = parseCatalog(readJson(source))
      print({ plugins: result.plugins.map((plugin) => `${plugin.id}@${plugin.version}`), skipped: result.skipped })
      return
    }
    if (sub === 'search') {
      if (!source || extra === undefined) throw new Error('Usage: smartide plugins search <catalog.json> <query>')
      const result = parseCatalog(readJson(source))
      print(searchPlugins(result.plugins, extra).map((plugin) => `${plugin.id}@${plugin.version} — ${plugin.description}`))
      return
    }
    throw new Error('Usage: smartide plugins <validate|catalog|search> ...')
  }

  if (command === 'subagents') {
    const [sub, source] = rest
    const { validateSubagent } = await shared('workflowCore')
    if (sub !== 'validate' || !source) throw new Error('Usage: smartide subagents validate <subagent.json | ->')
    print(validateSubagent(readJson(source)))
    return
  }

  if (command === 'workflows') {
    const [sub, source] = rest
    const { validateWorkflowInput } = await shared('workflowCore')
    if (sub !== 'validate' || !source) throw new Error('Usage: smartide workflows validate <workflow.json | ->')
    const workflow = validateWorkflowInput(readJson(source))
    print({
      ok: true,
      name: workflow.name,
      steps: workflow.steps.map((step) => ({
        id: step.id,
        title: step.title,
        subagent: step.subagent,
        model: step.model ? `${step.provider ?? 'default'}:${step.model}` : null,
        dependsOn: step.dependsOn
      }))
    })
    return
  }

  if (command === 'automations') {
    const [sub, source] = rest
    const { normalizeSchedule, computeNextRun, describeSchedule } = await shared('automationCore')
    if (sub !== 'next' || !source) throw new Error('Usage: smartide automations next <automation.json | ->')
    const input = readJson(source)
    const schedule = normalizeSchedule(input.schedule ?? input)
    const now = Number.isFinite(input.now) ? input.now : Date.now()
    const lastRunAt = Number.isFinite(input.lastRunAt) ? input.lastRunAt : null
    const next = computeNextRun(schedule, now, lastRunAt)
    print({
      schedule: describeSchedule(schedule),
      nextRunAt: next,
      nextRun: next === null ? null : new Date(next).toISOString()
    })
    return
  }

  if (command === 'remote') {
    const [sub, source, ...commandParts] = rest
    const { validateRemoteHostInput, buildSshArgs } = await shared('remoteCore')
    if (sub !== 'ssh-args' || !source) throw new Error('Usage: smartide remote ssh-args <host.json | -> <command>')
    const host = validateRemoteHostInput(readJson(source))
    const remoteCommand = commandParts.join(' ')
    if (!remoteCommand) throw new Error('Provide a remote command after the host file.')
    print(['ssh', ...buildSshArgs(host, remoteCommand)])
    return
  }

  throw new Error(`Unknown command "${command}". Run "smartide help".`)
}

main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`smartide: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
