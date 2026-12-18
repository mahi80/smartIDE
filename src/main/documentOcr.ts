import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'

type LiteParseModule = typeof import('@llamaindex/liteparse')

let modulePromise: Promise<LiteParseModule> | null = null
let modelPromise: Promise<void> | null = null

function modelsDir(): string {
  return join(app.getPath('userData'), 'liteparse-models')
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function loadLiteParse(): Promise<LiteParseModule> {
  if (!modulePromise) {
    modulePromise = import('@llamaindex/liteparse').catch((error) => {
      modulePromise = null
      throw error
    })
  }
  return modulePromise
}

async function prepareModel(liteparse: LiteParseModule): Promise<void> {
  if (!process.env.LITEPARSE_MODEL_DIR) process.env.LITEPARSE_MODEL_DIR = modelsDir()
  if (liteparse.models.list().some((model) => model.name === 'ocria-nano' && model.complete)) return
  await mkdir(process.env.LITEPARSE_MODEL_DIR, { recursive: true })
  await liteparse.models.pull('ocria-nano', { quiet: true })
}

function ensureModel(liteparse: LiteParseModule): Promise<void> {
  if (!modelPromise) {
    modelPromise = prepareModel(liteparse).catch((error) => {
      modelPromise = null
      throw error
    })
  }
  return modelPromise
}

export async function ocrWithOcriaNano(file: string): Promise<string> {
  let liteparse: LiteParseModule
  try {
    liteparse = await loadLiteParse()
  } catch (error) {
    throw new Error(`OCR is unavailable (${reasonOf(error)}).`)
  }
  try {
    await ensureModel(liteparse)
  } catch (error) {
    throw new Error(
      `OCR model OCRia-nano-1.5 could not be prepared (${reasonOf(error)}). It downloads once (about 100 MB); connect to the internet and try again.`
    )
  }
  const parser = new liteparse.LiteParse({
    ocrEnabled: true,
    ocrBackend: 'ocria-nano',
    outputFormat: 'markdown',
    imageMode: 'off',
    extractLinks: false,
    quiet: true
  })
  const result = await parser.parse(file)
  return typeof result.text === 'string' ? result.text : ''
}
