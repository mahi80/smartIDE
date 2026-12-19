import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { app, BrowserWindow, dialog } from 'electron'
import type { AcceptanceMatrix, SavedFile } from '../shared/types'
import { renderAcceptanceHtml } from './acceptanceCore'
import { walkthroughFrameImageKey } from '../shared/walkthroughCore'
import { logLine } from './log'
import { verifyArtifactsDir } from './verifier'

const SCREENSHOT_NAME = /^[a-z0-9][a-z0-9._-]*\.png$/i

async function screenshotImages(matrix: AcceptanceMatrix): Promise<Record<string, string>> {
  const images: Record<string, string> = {}
  for (const row of matrix.requirements) {
    for (const evidence of row.steps) {
      const id = evidence.verifyId ?? evidence.runId
      if (!id) continue
      for (const name of evidence.screenshots) {
        if (!SCREENSHOT_NAME.test(name)) continue
        const key = `${id}/${name}`
        if (images[key]) continue
        try {
          const data = await readFile(join(verifyArtifactsDir(id), name))
          images[key] = `data:image/png;base64,${data.toString('base64')}`
        } catch {
          // screenshot not on disk; the PDF still lists its filename
        }
      }
    }
    for (const walkthrough of row.walkthroughs ?? []) {
      for (const frame of walkthrough.frames) {
        if (!/\.png$/i.test(frame.artifact)) continue
        const key = walkthroughFrameImageKey(walkthrough.id, frame.name)
        if (images[key]) continue
        const resolved = resolve(frame.artifact)
        if (!resolved.includes(`${sep}.smartide${sep}artifacts${sep}walkthroughs${sep}`)) continue
        try {
          const data = await readFile(resolved)
          images[key] = `data:image/png;base64,${data.toString('base64')}`
        } catch {
          // frame not on disk; the PDF still lists its filename
        }
      }
    }
  }
  return images
}

export async function exportAcceptancePdf(
  matrix: AcceptanceMatrix,
  parent: BrowserWindow | null = null
): Promise<SavedFile | null> {
  const stamp = new Date(matrix.generatedAt).toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const defaultName = `SmartIDE-Acceptance-Matrix-${stamp}.pdf`
  const override = process.env.SMARTIDE_ACCEPTANCE_DIR?.trim()
  let target: string
  if (override) {
    await mkdir(override, { recursive: true })
    target = join(override, defaultName)
  } else {
    const options = {
      title: 'Export acceptance matrix PDF',
      defaultPath: join(app.getPath('downloads'), defaultName),
      filters: [{ name: 'PDF document', extensions: ['pdf'] }]
    }
    const picked = parent
      ? await dialog.showSaveDialog(parent, options)
      : await dialog.showSaveDialog(options)
    if (picked.canceled || !picked.filePath) return null
    target = picked.filePath
  }

  const htmlPath = join(tmpdir(), `smartide-acceptance-${process.pid}-${Date.now()}.html`)
  const images = await screenshotImages(matrix)
  await writeFile(htmlPath, renderAcceptanceHtml(matrix, 'Acceptance Matrix', images), 'utf8')
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      javascript: false,
      devTools: false
    }
  })
  try {
    await win.loadFile(htmlPath)
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      landscape: true,
      pageSize: 'A4',
      margins: { top: 0.35, bottom: 0.35, left: 0.35, right: 0.35 }
    })
    await writeFile(target, pdf)
    logLine(
      'acceptance',
      `pdf saved requirements=${matrix.total} covered=${matrix.covered} verified=${matrix.verified}`
    )
    return { path: target, name: basename(target) }
  } finally {
    if (!win.isDestroyed()) win.destroy()
    await unlink(htmlPath).catch(() => undefined)
  }
}
