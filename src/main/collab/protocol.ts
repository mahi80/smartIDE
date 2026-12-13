import type {
  ChatApprovalRequest,
  ChatContext,
  ChatToolEvent,
  ChatUndoResult,
  CollabGuest,
  ProjectTree
} from '../../shared/types'

export const INVITE_TTL_MS = 15 * 60_000
export const MAX_GUESTS = 8
export const MAX_FILE_BYTES = 2_000_000
export const MAX_WRITE_CHARS = 1_500_000
export const MAX_DRAFT_CHARS = 300_000
export const MAX_CHAT_CHARS = 30_000
export const MAX_CHAT_SNAPSHOT_CHARS = 24_000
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
  | { type: 'chat.send'; text: string; context: ChatContext }
  | { type: 'chat.cancel' }
  | { type: 'chat.reset' }
  | { type: 'chat.undo'; id: string }
  | { type: 'chat.approve'; approvalId: string; allow: boolean }
  | { type: 'project.zip'; id: string }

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
  | { type: 'chat.delta'; text: string }
  | { type: 'chat.tool'; event: ChatToolEvent }
  | { type: 'chat.approval'; request: ChatApprovalRequest }
  | { type: 'chat.done'; aborted: boolean }
  | { type: 'chat.error'; message: string }
  | { type: 'chat.undoResult'; id: string; result: ChatUndoResult }
  | { type: 'project.zip.begin'; id: string; name: string; total: number }
  | { type: 'project.zip.chunk'; id: string; data: string }
  | { type: 'project.zip.done'; id: string; name: string }
  | { type: 'pong' }
  | { type: 'bye'; reason?: string }
