export const PLAN_PROMPT_KEY = 'smartide.design.planPrompt.v1'

const WINDOWS =
  typeof navigator !== 'undefined' && /win/i.test(navigator.platform || navigator.userAgent || '')

export function normalizeRootKey(root: string | null | undefined): string | null {
  if (typeof root !== 'string') return null
  const trimmed = root.trim()
  if (!trimmed) return null
  const unified = trimmed.replace(/\\/g, '/').replace(/\/+$/, '')
  const normalized = WINDOWS ? unified.toLowerCase() : unified
  return normalized || null
}

export function sameProjectRoot(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  const left = normalizeRootKey(a)
  const right = normalizeRootKey(b)
  return Boolean(left && right && left === right)
}

function planPromptStorageKey(root: string | null | undefined): string {
  const key = normalizeRootKey(root)
  return key ? `${PLAN_PROMPT_KEY}:${encodeURIComponent(key)}` : PLAN_PROMPT_KEY
}

export function readPlanPrompt(root: string | null | undefined): string {
  try {
    const key = planPromptStorageKey(root)
    let raw = window.localStorage.getItem(key)
    if (raw === null && key !== PLAN_PROMPT_KEY) {
      const legacy = window.localStorage.getItem(PLAN_PROMPT_KEY)
      if (legacy !== null) {
        window.localStorage.setItem(key, legacy)
        window.localStorage.removeItem(PLAN_PROMPT_KEY)
        raw = legacy
      }
    }
    return raw ?? ''
  } catch {
    return ''
  }
}

export function writePlanPrompt(text: string, root: string | null | undefined): void {
  try {
    const key = planPromptStorageKey(root)
    if (text) window.localStorage.setItem(key, text)
    else window.localStorage.removeItem(key)
  } catch {
    /* storage unavailable */
  }
}
