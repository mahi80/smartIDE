import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import type { ArtifactDetail, PlanInfo } from '../shared/types'

const MAX_ARTIFACT_BYTES = 512 * 1024
const MAX_ARTIFACT_FILES = 200
const MAX_ARTIFACT_DEPTH = 3

function artifactKind(name: string): ArtifactDetail['kind'] | null {
  const ext = extname(name).toLowerCase()
  if (ext === '.md' || ext === '.markdown') {
    return /walkthrough/i.test(name) ? 'walkthrough' : 'markdown'
  }
  if (ext === '.html' || ext === '.htm') return 'html'
  return null
}

function titleFromText(text: string, fallback: string): string {
  const heading = text.match(/^\s*#\s+(.+)$/m)
  if (heading) return heading[1].trim().slice(0, 120)
  return fallback
}

async function collectFromDir(
  root: string,
  dir: string,
  depth: number,
  out: ArtifactDetail[]
): Promise<void> {
  if (depth > MAX_ARTIFACT_DEPTH || out.length >= MAX_ARTIFACT_FILES) return
  let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (out.length >= MAX_ARTIFACT_FILES) return
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      await collectFromDir(root, full, depth + 1, out)
      continue
    }
    if (!entry.isFile()) continue
    const kind = artifactKind(entry.name)
    if (!kind) continue
    try {
      const info = await stat(full)
      if (info.size > MAX_ARTIFACT_BYTES) continue
      const text = await readFile(full, 'utf8')
      out.push({
        id: `file:${full}`,
        kind,
        title: kind === 'html' ? basename(entry.name) : titleFromText(text, basename(entry.name)),
        source: full,
        project: root,
        updatedAt: info.mtimeMs,
        size: info.size,
        text
      })
    } catch {
      /* unreadable artifact */
    }
  }
}

function planToMarkdown(plan: PlanInfo): string {
  const lines: string[] = [`# ${plan.title || 'Implementation plan'}`, '']
  if (plan.goal) lines.push(plan.goal, '')
  lines.push(`Status: **${plan.status}** · revision ${plan.revision} · ${plan.steps.length} steps`, '')
  for (const step of plan.steps) {
    lines.push(`## ${step.id}. ${step.title}`, '')
    if (step.task) lines.push(step.task, '')
    const meta: string[] = []
    if (step.designRef) meta.push(`Design: ${step.designRef}`)
    if (step.owns?.length) meta.push(`Owns: ${step.owns.join(', ')}`)
    if (step.dependsOn?.length) meta.push(`Depends on: ${step.dependsOn.join(', ')}`)
    if (step.requirements?.length) meta.push(`Requirements: ${step.requirements.join(', ')}`)
    if (meta.length) lines.push(meta.join(' · '), '')
    lines.push(`State: ${step.status}`, '')
  }
  for (const contract of plan.contracts ?? []) {
    lines.push(`## Contract: ${contract.path}`, '', contract.summary || '', '', '```', contract.content, '```', '')
  }
  return lines.join('\n')
}

export async function listArtifacts(
  roots: string[],
  plans: PlanInfo[],
  design: { path: string; text: string }
): Promise<ArtifactDetail[]> {
  const out: ArtifactDetail[] = []
  if (design.text.trim()) {
    let updatedAt = Date.now()
    try {
      updatedAt = (await stat(design.path)).mtimeMs
    } catch {
      /* design doc path may be virtual in tests */
    }
    out.push({
      id: 'design',
      kind: 'design',
      title: titleFromText(design.text, 'Design document'),
      source: design.path,
      project: '',
      updatedAt,
      size: design.text.length,
      text: design.text
    })
  }
  for (const plan of plans) {
    out.push({
      id: `plan:${plan.id}`,
      kind: 'plan',
      title: plan.title || plan.goal || 'Implementation plan',
      source: plan.id,
      project: plan.root,
      updatedAt: plan.updatedAt,
      size: plan.steps.length,
      text: planToMarkdown(plan)
    })
  }
  for (const root of roots) {
    const base = resolve(root)
    const dir = join(base, '.smartide', 'artifacts')
    if (!dir.startsWith(base + sep)) continue
    await collectFromDir(base, dir, 0, out)
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt)
}

export function artifactDisplayPath(project: string, source: string): string {
  if (!project) return source
  const rel = relative(project, source)
  return rel && !rel.startsWith('..') ? rel : source
}
