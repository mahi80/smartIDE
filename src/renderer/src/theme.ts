import { useEffect, useState } from 'react'

export type ThemeMode = 'dark' | 'light' | 'blue'

const THEME_KEY = 'smartide.theme'
const THEME_EVENT = 'smartide:theme-changed'

function normalizeTheme(value: unknown): ThemeMode {
  return value === 'light' || value === 'blue' ? value : 'dark'
}

export function readTheme(): ThemeMode {
  try {
    return normalizeTheme(window.localStorage.getItem(THEME_KEY))
  } catch {
    return 'dark'
  }
}

export function applyTheme(mode: ThemeMode): void {
  document.documentElement.dataset.theme = mode
  document.documentElement.style.colorScheme = mode === 'light' ? 'light' : 'dark'
  try {
    window.smartide?.theme?.(mode)
  } catch {
    /* main window unavailable */
  }
}

export function setTheme(mode: ThemeMode): void {
  const next = normalizeTheme(mode)
  try {
    window.localStorage.setItem(THEME_KEY, next)
  } catch {
    /* storage unavailable */
  }
  applyTheme(next)
  window.dispatchEvent(new CustomEvent<ThemeMode>(THEME_EVENT, { detail: next }))
}

export function subscribeTheme(listener: (mode: ThemeMode) => void): () => void {
  const onChange = (): void => listener(readTheme())
  window.addEventListener(THEME_EVENT, onChange)
  window.addEventListener('storage', onChange)
  return () => {
    window.removeEventListener(THEME_EVENT, onChange)
    window.removeEventListener('storage', onChange)
  }
}

export function initTheme(): void {
  applyTheme(readTheme())
  window.addEventListener('storage', (event) => {
    if (event.key !== null && event.key !== THEME_KEY) return
    const mode = readTheme()
    applyTheme(mode)
    window.dispatchEvent(new CustomEvent<ThemeMode>(THEME_EVENT, { detail: mode }))
  })
}

export function useTheme(): [ThemeMode, (mode: ThemeMode) => void] {
  const [mode, setMode] = useState<ThemeMode>(readTheme)
  useEffect(() => subscribeTheme(setMode), [])
  return [mode, setTheme]
}
