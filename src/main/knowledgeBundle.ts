import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { app, BrowserWindow, dialog } from 'electron'
import type {
  AcceptanceMatrix,
  CodeGraph,
  ProjectMemoryEntry,
  QaRun,
  SavedFile
} from '../shared/types'
import {
  generateKnowledgeBundle,
  type KnowledgeBundleResult
} from '../shared/knowledgeBundleCore'
import { createZip } from './zip'
import { logLine } from './log'

export interface KnowledgeBundleExportInput {
  root: string
  projectName: string
  graph: CodeGraph
  matrix: AcceptanceMatrix | null
  qaRuns: QaRun[]
  memory: ProjectMemoryEntry[]
  designPath?: string | null
}

export function buildKnowledgeBundleArchive(
  input: KnowledgeBundleExportInput,
  now: Date = new Date()
): { archive: Buffer; bundle: KnowledgeBundleResult } {
  const bundle = generateKnowledgeBundle({
    graph: input.graph,
    matrix: input.matrix,
    qaRuns: input.qaRuns,
    memory: input.memory,
    projectName: input.projectName,
    designPath: input.designPath,
    appVersion: app.getVersion(),
    generatedAt: now.getTime()
  })
  const archive = createZip(
    bundle.files.map((file) => ({ name: file.path, data: file.content })),
    now
  )
  return { archive, bundle }
}

export async function exportKnowledgeBundle(
  input: KnowledgeBundleExportInput,
  parent: BrowserWindow | null = null
): Promise<SavedFile | null> {
  const now = new Date()
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const defaultName = `SmartIDE-Knowledge-Bundle-${stamp}.zip`
  const override = process.env.SMARTIDE_KNOWLEDGE_DIR?.trim()
  let target: string
  if (override) {
    await mkdir(override, { recursive: true })
    target = join(override, defaultName)
  } else {
    const options = {
      title: 'Export OKF knowledge bundle',
      defaultPath: join(app.getPath('downloads'), defaultName),
      filters: [{ name: 'Zip archive', extensions: ['zip'] }]
    }
    const picked = parent
      ? await dialog.showSaveDialog(parent, options)
      : await dialog.showSaveDialog(options)
    if (picked.canceled || !picked.filePath) return null
    target = picked.filePath
  }

  const { archive, bundle } = buildKnowledgeBundleArchive(input, now)
  await writeFile(target, archive)
  logLine(
    'knowledge',
    `bundle saved files=${bundle.files.length} modules=${bundle.stats.modules} requirements=${bundle.stats.requirements} qa=${bundle.stats.qaRuns} memory=${bundle.stats.memory}`
  )
  return { path: target, name: basename(target) }
}
