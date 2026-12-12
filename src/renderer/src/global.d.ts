import type { SmartIdeApi } from '../../shared/types'

declare global {
  interface Window {
    smartide: SmartIdeApi
  }
}

export {}
