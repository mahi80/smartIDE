import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import type { ArtifactDetail, PlanInfo } from '../shared/types'

const MAX_ARTIFACT_BYTES = 512 * 1024
const MAX_IMAGE_BYTES = 6 * 1024 * 1024
const MAX_ARTIFACT_FILES = 200
const MAX_ARTIFACT_DEPTH = 3

function artifactKind(name: string): ArtifactDetail['kind'] | null {
  const ext = extname(name).toLowerCase()
  if (ext === '.md' || ext === '.markdown') {
    return /walkthrough/i.test(name) ? 'walkthrough' : 'markdown'
  }
  if (ext === '.html' || ext === '.htm') return 'html'
  if (ext === '.png') return 'image'
  return null
}

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
}

export function imageDataUrlForPath(path: string): Promise<string | null> {
  const ext = extname(path).toLowerCase()
  const mime = IMAGE_MIME[ext]
  if (!mime) return Promise.resolve(null)
  return stat(path)
    .then(async (info) => {
      if (!info.isFile() || info.size > MAX_IMAGE_BYTES) return null
      const data = await readFile(path)
      return `data:${mime};base64,${data.toString('base64')}`
    })
    .catch(() => null)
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
      if (kind === 'image') {
        if (info.size > MAX_IMAGE_BYTES) continue
        const ext = extname(entry.name)
        const stem = entry.name.slice(0, -ext.length)
        const meta = await readFile(join(dir, `${stem}.json`), 'utf8')
          .then((raw) => JSON.parse(raw) as Record<string, unknown>)
          .catch((): Record<string, unknown> => ({}))
        const data = await readFile(full)
        const caption = typeof meta.caption === 'string' ? meta.caption.trim() : ''
        const title = caption || (typeof meta.title === 'string' && meta.title.trim()) || basename(entry.name)
        const text = [caption, meta.title, meta.url, basename(entry.name)]
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .join('\n')
        const mime = IMAGE_MIME[ext.toLowerCase()] ?? 'image/png'
        out.push({
          id: `file:${full}`,
          kind: 'image',
          title,
          source: full,
          project: root,
          updatedAt: info.mtimeMs,
          size: info.size,
          text,
          image: `data:${mime};base64,${data.toString('base64')}`
        })
        continue
      }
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
  designs: Array<{ root: string; path: string; text: string }>
): Promise<ArtifactDetail[]> {
  const out: ArtifactDetail[] = []
  for (const design of designs) {
    if (!design.text.trim()) continue
    let updatedAt = Date.now()
    try {
      updatedAt = (await stat(design.path)).mtimeMs
    } catch {
      /* design doc path may be virtual in tests */
    }
    out.push({
      id: design.root ? `design:${design.root}` : 'design',
      kind: 'design',
      title: titleFromText(design.text, 'Design document'),
      source: design.path,
      project: design.root,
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
