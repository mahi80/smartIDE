import type { CollabGuest, ProjectTree } from '../../shared/types'

export const INVITE_TTL_MS = 15 * 60_000
export const MAX_GUESTS = 8
export const MAX_FILE_BYTES = 2_000_000
export const MAX_WRITE_CHARS = 1_500_000
export const MAX_DRAFT_CHARS = 300_000
export const AUTH_TIMEOUT_MS = 10_000

export interface CollabHello {
  type: 'hello'
  session: string
  token: string
  name: string
}

export type CollabClientMessage =
  | CollabHello
  | { type: 'ping' }
  | { type: 'file.read'; id: string; path: string }
  | { type: 'file.write'; id: string; path: string; content: string }
  | { type: 'file.draft'; path: string; content: string }
  | { type: 'tree.list'; id: string }

export type CollabServerMessage =
  | { type: 'welcome'; projects: ProjectTree[] }
  | { type: 'guests'; guests: CollabGuest[] }
  | { type: 'file'; id: string; path: string; name: string; content: string }
  | { type: 'tree'; id: string; projects: ProjectTree[] }
  | { type: 'ok'; id: string }
  | { type: 'error'; id?: string; message: string; fatal?: boolean }
  | { type: 'file.changed'; path: string; content: string }
  | { type: 'file.draft'; path: string; content: string }
  | { type: 'tree.changed' }
  | { type: 'pong' }
  | { type: 'bye'; reason?: string }
