import type { AutomationRecord } from './automationCore'
import type { PluginCatalogResult } from './pluginCore'
import type { RemoteCommandResult, RemoteDirEntry, RemoteHostRecord } from './remoteCore'
import type { PermissionPreset } from './sandboxCore'
import type { SubagentDef, WorkflowSaveInput, WorkflowsSnapshot } from './workflowCore'
import type { McpAppPayload } from './mcpAppCore'
import type {
  CloudAgentConnection,
  CloudAgentConnectionInput,
  CloudAgentJob,
  CloudAgentJobInput,
  CloudAgentSnapshot,
  CloudAgentTestResult
} from './cloudAgentCore'

export type { AutomationRecord } from './automationCore'
export type { PluginCatalogResult } from './pluginCore'
export type { RemoteCommandResult, RemoteDirEntry, RemoteHostRecord } from './remoteCore'
export type { PermissionPreset } from './sandboxCore'
export type { SubagentDef, WorkflowDef, WorkflowRunState, WorkflowRunStep, WorkflowSaveInput, WorkflowsSnapshot } from './workflowCore'
export type { McpAppPayload, McpUiCsp, McpUiPermissions, McpToolUiMeta } from './mcpAppCore'
export type {
  CloudAgentConnection,
  CloudAgentConnectionInput,
  CloudAgentEvent,
  CloudAgentEventKind,
  CloudAgentJob,
  CloudAgentJobInput,
  CloudAgentJobStatus,
  CloudAgentProvider,
  CloudAgentSnapshot,
  CloudAgentTestResult
} from './cloudAgentCore'

export type Mode = 'plan' | 'solve' | 'explain'

export type Provider =
  | 'local'
  | 'anthropic'
  | 'qoder'
  | 'claude-cli'
  | 'opencode'
  | 'gemini'
  | 'openai'
  | 'copilot'
  | 'bedrock'
  | 'vertex'

export type RuntimeKind = 'host' | 'wsl'

export interface WslStatus {
  supported: boolean
  available: boolean
  distros: string[]
  defaultDistro: string | null
  error?: string
}

export type SttProvider = 'local' | 'groq' | 'none'

export interface ModelOption {
  id: string
  displayName: string
}

export interface ModelListResult {
  ok: boolean
  provider: Provider
  models: ModelOption[]
  error?: string
}

export interface OpenRouterModelListResult {
  ok: boolean
  models: ModelOption[]
  error?: string
}

export type HookEvent = 'preToolUse' | 'postToolUse'

export interface HookDef {
  id: string
  event: HookEvent
  matcher: string
  command: string
  timeoutMs: number
  enabled: boolean
}

export interface HooksSaveResult {
  ok: boolean
  hooks: HookDef[]
  error?: string
}

export interface GuidePointer {
  /** Cursor offset from the overlay center, each axis clamped to -1..1. */
  x: number
  y: number
  inside: boolean
}

export interface SettingsStatus {
  hasKey: boolean
  keySource: 'env' | 'stored' | 'none'
  provider: Provider
  secondaryProvider: Provider | null
  model: string
  localModel: string
  localBaseUrl: string
  qoderModel: string
  claudeModel: string
  claudeCliAvailable: boolean
  openCodeKeySource: 'env' | 'stored' | 'none'
  openCodeModel: string
  geminiKeySource: 'env' | 'stored' | 'none'
  geminiModel: string
  openAiKeySource: 'env' | 'stored' | 'none'
  openAiModel: string
  copilotModel: string
  bedrockCredsSource: 'env' | 'stored' | 'none'
  bedrockRegion: string
  bedrockModel: string
  vertexCredsSource: 'env' | 'stored' | 'none'
  vertexProject: string
  vertexLocation: string
  vertexModel: string
  groqKeySource: 'env' | 'stored' | 'none'
  openRouterKeySource: 'env' | 'stored' | 'none'
  openRouterModel: string
  githubTokenSource: 'env' | 'stored' | 'none'
  gitlabTokenSource: 'env' | 'stored' | 'none'
  githubEnterpriseUrl: string
  githubEnterpriseTokenSource: 'env' | 'stored' | 'none'
  gitlabEnterpriseUrl: string
  gitlabEnterpriseTokenSource: 'env' | 'stored' | 'none'
  pgUrlSource: 'env' | 'stored' | 'none'
  mayaPgHistory: boolean
  runtime: RuntimeKind
  wslDistro: string
  overlayClickThrough: boolean
  teamLeadReview: boolean
  privacyShield: boolean
  urlAllowlist: string[]
  otelEndpoint: string
  permissionPreset: PermissionPreset
}

export interface LicenseStatus {
  state: 'trial' | 'licensed' | 'expired'
  daysLeft: number
  trialStartedAt: number
  expiresAt: number
  machineId: string
  licensedAt?: number
  buyUrl?: string
}

export interface LicenseActivation {
  ok: boolean
  status: LicenseStatus
  error?: string
}

export type UpdateState =
  | 'idle'
  | 'checking'
  | 'current'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'error'
  | 'unsupported'

export interface UpdateStatus {
  state: UpdateState
  currentVersion: string
  latestVersion?: string
  canAutoInstall: boolean
  percent?: number
  releaseUrl?: string
  error?: string
}

export interface PhoneStatus {
  enabled: boolean
  running: boolean
  port: number | null
  addresses: string[]
  paired: number
  clients: number
  qrActive: boolean
  error?: string
}

export interface PhonePairing {
  ok: boolean
  url?: string
  qrDataUrl?: string
  caUrl?: string
  caQrDataUrl?: string
  expiresAt?: number
  error?: string
}

export interface SttStatus {
  localModel: string
  localReady: boolean
  groqConfigured: boolean
}

export interface SttResult {
  ok: boolean
  text: string
  provider: SttProvider
  error?: string
}

export interface SttStateInfo {
  state: 'idle' | 'loading' | 'transcribing'
  provider: SttProvider
}

export type McpTransport = 'stdio' | 'http'

export interface McpServerConfig {
  name: string
  command: string
  args: string[]
  env?: Record<string, string>
  transport?: McpTransport
  url?: string
  headers?: Record<string, string>
  enabled: boolean
  keepEnv?: boolean
  keepHeaders?: boolean
}

export interface McpServerView {
  name: string
  command: string
  args: string[]
  envKeys: string[]
  transport: McpTransport
  url?: string
  headerKeys: string[]
  enabled: boolean
}

export interface McpSaveResult {
  ok: boolean
  servers: McpServerView[]
  error?: string
}

export interface SaveResult {
  ok: boolean
  status: SettingsStatus
  error?: string
}

export interface StartedInfo {
  kind: 'capture' | 'text' | 'call'
  mode: Mode
  text?: string
}

export interface PythonResult {
  ok: boolean
  stdout: string
  stderr: string
  images: string[]
}

export interface TerminalSessionInfo {
  id: string
  pid: number
}

export interface TerminalExit {
  code: number
  signal?: number
}

export interface OpenedFile {
  path: string
  name: string
  content: string
  binaryBase64?: string
  deferred?: boolean
}

export interface DataTablePageRequest {
  path: string
  offset?: number
  limit?: number
}

export interface DataTablePage {
  format: 'csv' | 'jsonl'
  columns: string[]
  header: string[]
  rows: string[][]
  offset: number
  totalRows: number
  hasMore: boolean
  skipped: number
}

export interface SavedFile {
  path: string
  name: string
}

export interface DockerStatus {
  installed: boolean
  running: boolean
  version: string
}

export interface IdeInjectInfo {
  code: string
  nonce: number
}

export interface EditorSelection {
  fromLine: number
  toLine: number
  text: string
}

export interface EditorSnapshot {
  name: string
  path: string | null
  cursorLine: number
  totalLines: number
  windowText: string
  windowStartLine: number
  selection: EditorSelection | null
  outline: string[]
  at: number
}

export interface EditorFileChanged {
  path: string
  content: string
  live?: boolean
}

export interface ProjectEntry {
  name: string
  path: string
  relative: string
  isDir: boolean
  depth: number
}

export interface ProjectTree {
  root: string
  name: string
  entries: ProjectEntry[]
}

export type CloudProvider = 'github' | 'github-enterprise' | 'gitlab' | 'gitlab-enterprise'

export interface CloudRepo {
  id: string
  name: string
  fullName: string
  url: string
  private: boolean
  description: string
  defaultBranch: string
}

export interface CloudCloneResult {
  ok: boolean
  path?: string
  name?: string
  error?: string
}

export interface CloudPublishResult {
  ok: boolean
  repo: CloudRepo
  message: string
}

export interface ProjectCreateRequest {
  parentDir: string
  name: string
  initGit: boolean
  publish?: {
    provider: CloudProvider
    repoName: string
    isPrivate: boolean
  }
}

export interface ProjectCreateResult {
  path: string
  tree: ProjectTree
  message: string
  warning?: string
}

export interface GitChange {
  path: string
  status: string
  staged: boolean
}

export interface GitStatusInfo {
  isRepo: boolean
  branch: string
  remote: string | null
  host: CloudProvider | null
  owner: string | null
  repo: string | null
  changes: GitChange[]
  ahead: number
  behind: number
  branches: string[]
}

export interface GitActionResult {
  ok: boolean
  message: string
}

export interface PullRequestResult {
  ok: boolean
  url?: string
  error?: string
}

export interface TranscriptEntry {
  id: number
  at: string
  text: string
  question: boolean
  answered: boolean
  speaker?: 'interviewer' | 'you'
}

export interface TranscriptAppendInput {
  text: string
  question: boolean
  speaker?: 'interviewer' | 'you'
}

export interface TranscriptState {
  entries: TranscriptEntry[]
  path: string
}

export interface InterviewerUiState {
  mode: Mode
  active: boolean
  listening: boolean
  level: number
  autoAnswer: boolean
  notice: string | null
  path: string | null
  open: boolean
}

export type InterviewerCommand =
  | { type: 'toggle-listening' }
  | { type: 'set-auto-answer'; value: boolean }
  | { type: 'answer'; item: TranscriptEntry }

export interface DesignDoc {
  path: string
  text: string
}

export interface DesignReviseRequest {
  instruction: string
  doc: string
  root?: string | null
  mode?: 'auto' | 'ask' | 'revise'
}

export interface DesignReviseResult {
  ok: boolean
  doc?: string
  summary?: string
  answer?: string
  mode?: 'revise' | 'answer'
  error?: string
  canceled?: boolean
}

export interface DesignSourceInfo {
  id: string
  name: string
  chars: number
  truncated: boolean
  ocr: boolean
}

export interface DesignSource extends DesignSourceInfo {
  text: string
}

export interface DesignSourcesResult {
  sources: DesignSourceInfo[]
  errors: string[]
}

export type DesignReviewVerdict = 'sound' | 'needs_changes' | 'major_gaps'
export type DesignReviewCheckStatus = 'pass' | 'concern' | 'fail'
export type DesignReviewSeverity = 'high' | 'medium' | 'low'
export type DesignReviewCategory =
  | 'brief-fidelity'
  | 'required-behaviors'
  | 'over-scope'
  | 'missing-decisions'
  | 'contradictions'
  | 'risks-unvalidated'

export interface DesignReviewCheck {
  id: DesignReviewCategory
  title: string
  status: DesignReviewCheckStatus
  note: string
  example?: string
}

export interface DesignReviewFinding {
  category: DesignReviewCategory
  severity: DesignReviewSeverity
  title: string
  evidence: string
  fix: string
}

export interface DesignReviewWebSource {
  id: string
  title: string
  url: string
  query?: string
}

export interface DesignReview {
  verdict: DesignReviewVerdict
  summary: string
  expertLens: string
  checks: DesignReviewCheck[]
  strengths: string[]
  findings: DesignReviewFinding[]
  webSources: DesignReviewWebSource[]
  webQueries: string[]
  reviewer: string
  createdAt: string
}

export interface DesignSecondOpinionRequest {
  doc: string
  prompt?: string
  root?: string | null
  webSearch?: boolean
}

export interface DesignSecondOpinionResult {
  ok: boolean
  review?: DesignReview
  error?: string
  canceled?: boolean
}

export interface LineRange {
  fromLine: number
  toLine: number
}

export interface TaskPoint extends LineRange {
  text: string
  behavior: boolean
  design: LineRange | null
}

export interface DesignAskItem {
  text: string
  source: string
  covered: boolean
  evidence: string
}

export interface DesignAskCoverage {
  sources: string[]
  keyRequirements: DesignAskItem[]
  requiredBehaviors: DesignAskItem[]
}

export interface DesignAskCoverageRequest {
  doc: string
  prompt?: string
  root?: string | null
}

export interface DesignChangedEvent {
  chars: number
  at: number
}

export type MayaMood = 'idle' | 'working' | 'happy' | 'alert' | 'angry'

export type MayaFindingSeverity = 'critical' | 'high' | 'medium' | 'low'

export interface MayaArchitectFinding {
  id: string
  checkKey: string
  severity: MayaFindingSeverity
  title: string
  detail: string
  recommendation: string
  status: 'open' | 'resolved'
  evidence: string[]
  mandatory?: boolean
  compliance?: boolean
  createdAt: number
  updatedAt: number
}

export type MayaArchitectVerdict = 'clear' | 'watch' | 'concern' | 'critical'

export interface MayaArchitectState {
  verdict: MayaArchitectVerdict
  summary: string
  findings: MayaArchitectFinding[]
  openCount: number
  lastCheckedAt: number | null
}

export type MayaEpisodeSeverity = 'info' | 'ok' | 'warn' | 'error' | 'critical'

export interface MayaEpisode {
  id: string
  sessionId: string
  root: string
  kind: string
  title: string
  detail: string
  severity: MayaEpisodeSeverity
  refId?: string | null
  createdAt: number
}

export interface MayaSemanticMemory {
  id: string
  root: string
  category: string
  key: string
  text: string
  confidence: number
  hits: number
  createdAt: number
  updatedAt: number
}

export interface MayaMemoryStats {
  episodes: number
  semantic: number
  openFindings: number
  checkpoints: number
  journey: number
  compliance: number
  lastEpisodeAt: number | null
  lastCheckpointAt: number | null
  lastCheckpointLabel: string | null
  lastJourneyAt: number | null
  lastComplianceAt: number | null
}

export interface MayaSurfaceAcceptanceRow {
  requirementId: string
  kind: RequirementKind
  status: AcceptanceStatus
  covered: boolean
  orphan: boolean
  text: string
}

export interface MayaSurfaceAcceptance {
  at: number
  baseValid: boolean
  total: number
  covered: number
  verified: number
  walked: number
  uncovered: number
  failed: number
  orphan: number
  rows: MayaSurfaceAcceptanceRow[]
}

export interface MayaSurfaceSnapshot {
  root?: string | null
  at?: number
  ready?: boolean
  designSavedChars?: number
  designDraft?: string
  designDirty?: boolean
  planPrompt?: string
  askCoverage?: DesignAskCoverage | null
  acceptance?: MayaSurfaceAcceptance | null
  activeView?: string | null
  busy?: boolean
}

export interface MayaSurfaceState {
  attachedAt: number | null
  updatedAt: number | null
  designSavedChars: number
  designDraftChars: number
  designDirty: boolean
  designRequirements: number
  designRequirementIds: string[]
  planPromptChars: number
  planPromptLines: number
  askCompletedAt: number | null
  askSources: string[]
  askKeyRequirements: number
  askRequiredBehaviors: number
  askCovered: number
  askTotal: number
  askMissing: number
  askMissingItems: string[]
  acceptanceAt: number | null
  acceptanceBaseValid: boolean
  acceptanceTotal: number
  acceptanceCovered: number
  acceptanceVerified: number
  acceptanceUncovered: number
  acceptanceFailed: number
  acceptanceOrphan: number
  activeView: string | null
}

export type MayaJourneyStage =
  | 'design'
  | 'plan'
  | 'acceptance'
  | 'ide'
  | 'run'
  | 'memory'
  | 'review'
  | 'compliance'
  | 'chat'

export interface MayaJourneyEvent {
  id: string
  root: string
  stage: MayaJourneyStage
  action: string
  title: string
  detail: string
  severity: MayaEpisodeSeverity
  refId?: string | null
  createdAt: number
}

export type MayaComplianceAction =
  | 'opened'
  | 'reopened'
  | 'updated'
  | 'resolved'
  | 'cleared'

export interface MayaComplianceEntry {
  id: string
  root: string
  checkKey: string
  action: MayaComplianceAction
  severity: MayaFindingSeverity
  title: string
  detail: string
  recommendation: string
  createdAt: number
}

export interface MayaSessionStatus {
  root: string
  selection: number
  sessionId: string | null
  history: { sessionId: string; savedAt: number }[]
  archive: 'local' | 'postgres' | 'offline'
}

export interface MayaLiveState {
  root: string | null
  sessionId: string
  architect: MayaArchitectState
  memory: MayaMemoryStats
  recent: MayaEpisode[]
  journey: MayaJourneyEvent[]
  compliance: MayaComplianceEntry[]
  surface: MayaSurfaceState
  updatedAt: number
}

export interface MayaGap {
  severity: 'high' | 'medium' | 'low'
  area: 'plan' | 'design' | 'both'
  title: string
  detail: string
  fix: string
}

export interface MayaGapReport {
  summary: string
  gaps: MayaGap[]
}

export interface MayaGapRequest {
  planPrompt: string
  root?: string | null
}

export interface MayaGapResult {
  ok: boolean
  report?: MayaGapReport
  error?: string
  canceled?: boolean
}

export interface MayaAskRequest {
  question: string
  context?: string
  root?: string | null
  interview?: boolean
}

export interface MayaGuideRequest {
  trigger: string
  conversation: string
  context?: string
  root?: string | null
  interview?: boolean
}

export interface MayaAnswerResult {
  ok: boolean
  text?: string
  error?: string
  canceled?: boolean
}

export type MayaAnswerEntry =
  | { id: number; kind: 'user'; text: string }
  | {
      id: number
      kind: 'coach'
      trigger: string
      text: string
      streaming?: boolean
      error?: boolean
      placeholder?: string
    }
  | {
      id: number
      kind: 'maya'
      text: string
      streaming?: boolean
      error?: boolean
      placeholder?: string
    }

export interface MayaAnswerSignal {
  tone: 'ok' | 'warn' | 'info' | 'error'
  text: string
}

export interface MayaAnswersState {
  active: boolean
  entries: MayaAnswerEntry[]
  coachOn: boolean
  busy: boolean
  mood: MayaMood
  headline: string
  signals: MayaAnswerSignal[]
  transcriptCount: number
  questionCount: number
}

export type MayaAnswersCommand =
  | { type: 'ask'; text: string }
  | { type: 'suggest' }
  | { type: 'stop' }
  | { type: 'clear' }
  | { type: 'set-coach'; value: boolean }

export interface MayaAnswersExpandResult {
  expanded: boolean
  bounds: { x: number; y: number; width: number; height: number } | null
}

export interface ChatAttachment {
  name: string
  mediaType: string
  data?: string
  text?: string
  path?: string
  size?: number
  binary?: boolean
  pasted?: boolean
}

export interface ChatContext {
  roots: string[]
  activeRoot?: string | null
  activePath: string | null
  activeName: string | null
  dirty: boolean
  snapshot: EditorSnapshot | null
  mode?: Mode
  directive?: string
  memory?: string
  attachments?: ChatAttachment[]
  btw?: boolean
  goal?: boolean
  grill?: boolean
  browser?: boolean
  appContext?: string
}

export interface ConversationMeta {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  projectRoot: string | null
  entryCount: number
  preview: string
}

export interface ConversationRecord {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  projectRoot: string | null
  entries: import('./conversationCore').StoredConversationEntry[]
}

export interface BrowserTabState {
  id: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  muted: boolean
  zoom: number
  error?: string
}

export interface BrowserDownloadInfo {
  id: string
  filename: string
  url: string
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  receivedBytes: number
  totalBytes: number
  savePath: string
  startedAt: number
}

export interface BrowserHistoryItem {
  id: string
  url: string
  title: string
  visitedAt: number
}

export interface BrowserRecordingEvent {
  at: number
  kind: 'navigate' | 'title' | 'download' | 'blocked' | 'tab' | 'action' | 'screenshot'
  url?: string
  title?: string
  detail?: string
  artifact?: string
}

export interface BrowserRecordingSummary {
  id: string
  startedAt: number
  endedAt: number | null
  eventCount: number
  urlCount: number
  root?: string | null
  requirements?: string[]
  frameCount?: number
  walkthrough?: string | null
}

export interface BrowserRecordingDetail extends BrowserRecordingSummary {
  events: BrowserRecordingEvent[]
}

export interface BrowserDiagnostics {
  consoleErrors: number
  consoleWarnings: number
  networkRequests: number
  networkFailures: number
}

export interface BrowserSnapshot {
  tabs: BrowserTabState[]
  activeTabId: string | null
  downloads: BrowserDownloadInfo[]
  recording: { active: boolean; startedAt: number | null; eventCount: number }
  rules: { allow: string[]; deny: string[] }
  blocked: { url: string; reason: string; at: number } | null
  enterpriseAllowlist: string[]
  diagnostics?: BrowserDiagnostics
}

export interface BrowserFindResult {
  requestId: number
  activeMatchOrdinal: number
  matches: number
  finalUpdate: boolean
}

export interface BrowserCookieInfo {
  url: string
  host: string
  count: number
  names: string[]
}

export type BrowserEvent =
  | { type: 'state'; snapshot: BrowserSnapshot }
  | { type: 'find'; result: BrowserFindResult }
  | { type: 'notice'; message: string }

export type ArtifactKind = 'design' | 'plan' | 'walkthrough' | 'markdown' | 'html' | 'image'

export interface ArtifactDetail {
  id: string
  kind: ArtifactKind
  title: string
  source: string
  project: string
  updatedAt: number
  size: number
  text: string
  image?: string
}

export type ProjectMemoryKind = 'decision' | 'convention' | 'command' | 'gotcha'

export interface ProjectMemoryEntry {
  id: string
  kind: ProjectMemoryKind
  text: string
  createdAt: number
  source: 'agent' | 'user'
}

export interface CheckpointChange {
  root: string
  path: string
  status: 'modified' | 'added' | 'deleted'
}

export interface WorkspaceCheckpoint {
  id: string
  label: string
  prompt: string
  createdAt: number
  finalizedAt: number | null
  rolledBackAt?: number | null
  complete: boolean
  roots: string[]
  fileCount: number
  changes: CheckpointChange[]
}

export interface CheckpointRestoreResult {
  ok: boolean
  restored: number
  deleted: number
  error?: string
  message?: string
  paths?: string[]
  checkpointId?: string
  checkpointLabel?: string
}

export interface HighlightTarget {
  fromLine: number
  toLine: number
  path?: string | null
}

export type ChatToolStatus = 'running' | 'done' | 'error'

export interface ChatToolEvent {
  id: string
  name: string
  label: string
  status: ChatToolStatus
  detail?: string
  app?: McpAppPayload
}

export interface ChatUsageInfo {
  provider: string
  model: string
  inputTokens: number
  outputTokens: number
  estimated: boolean
  contextTokens: number
  contextWindow: number
  percent: number
  at: number
}

export interface ChatApprovalRequest {
  id: string
  command: string
  cwd: string
}

export interface ChatUndoResult {
  ok: boolean
  path?: string
  error?: string
}

export type VerifyStatus = 'running' | 'passed' | 'failed' | 'error' | 'skipped'

export interface VerifyCheck {
  name: string
  status: 'passed' | 'failed' | 'skipped'
  detail: string
}

export interface QaUiAuditMetrics {
  lang: string
  images: number
  imagesMissingAlt: number
  unlabeledInputs: number
  unnamedButtons: number
  unnamedLinks: number
  h1Count: number
  headingJumps: number
  landmarks: number
  focusable: number
  desktopOverflow: boolean
  mobileOverflow: boolean
  smallTapTargets: number
  tinyTextCount: number
}

export interface VerifyReport {
  id: string
  status: VerifyStatus
  url: string | null
  recipe: string | null
  startedAt: number
  finishedAt: number | null
  checks: VerifyCheck[]
  consoleErrors: string[]
  failedRequests: string[]
  screenshots: string[]
  summary: string
  error?: string | null
  audit?: QaUiAuditMetrics | null
}

export type QaStatus = 'queued' | 'running' | 'passed' | 'failed' | 'cancelled' | 'error'
export type QaCheckStatus = 'pending' | 'running' | 'passed' | 'failed' | 'skipped'
export type QaCheckKind =
  | 'test'
  | 'typecheck'
  | 'lint'
  | 'build'
  | 'ui'
  | 'accessibility'
  | 'responsive'
export type QaIsolation = 'git-worktree' | 'copy'

export interface QaCommand {
  id: string
  kind: 'test' | 'typecheck' | 'lint' | 'build'
  title: string
  command: string
}

export interface QaProfile {
  root: string
  name: string
  stacks: string[]
  packageManager: string | null
  commands: QaCommand[]
  appRecipe: DemoRecipe | null
  uiCapable: boolean
  notes: string[]
}

export interface QaCheck {
  id: string
  kind: QaCheckKind
  title: string
  command: string | null
  status: QaCheckStatus
  detail: string
  output: string
  durationMs: number | null
}

export interface QaRequirementResult {
  requirementId: string
  kind: RequirementKind
  text: string
  section: string
  status: 'passed' | 'failed' | 'partial' | 'not-tested'
  checks: string[]
  evidence: string[]
}

export interface QaRun {
  id: string
  title: string
  root: string
  status: QaStatus
  isolation: QaIsolation | null
  profile: QaProfile | null
  requirements: QaRequirementResult[]
  checks: QaCheck[]
  audit: QaUiAuditMetrics | null
  screenshots: string[]
  verifyId: string | null
  reportPath: string | null
  reportHtmlPath: string | null
  summary: string
  error: string | null
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
  fixRunId: string | null
}

export type QaEvent =
  | { type: 'status'; run: QaRun }
  | { type: 'removed'; runId: string }

export type RequirementKind =
  | 'functional'
  | 'non-functional'
  | 'security'
  | 'evaluation'
  | 'other'

export interface DesignRequirement {
  id: string
  kind: RequirementKind
  text: string
  section: string
  sectionTitle: string
}

export type AcceptanceStatus =
  | 'verified'
  | 'tested'
  | 'walked'
  | 'implemented'
  | 'in_progress'
  | 'pending'
  | 'failed'
  | 'uncovered'

export interface AcceptanceEvidence {
  planId: string
  planTitle: string
  stepId: string
  stepLabel: string
  stepTitle: string
  stepStatus: PlanStepStatus
  runId: string | null
  verifyId: string | null
  runStatus: RunStatus | null
  gateStatus: StepGateStatus | null
  checks: GateCheck[]
  files: string[]
  verificationStatus: VerifyStatus | null
  verificationSummary: string | null
  screenshots: string[]
}

export interface AcceptanceWalkthroughFrame {
  index: number
  name: string
  at: number
  kind: BrowserRecordingEvent['kind']
  url?: string
  title?: string
  detail?: string
  artifact: string
}

export interface AcceptanceWalkthrough {
  id: string
  title: string
  root: string
  startedAt: number
  endedAt: number
  eventCount: number
  urlCount: number
  requirements: string[]
  artifact: string
  frames: AcceptanceWalkthroughFrame[]
}

export type AcceptanceSourceKind = 'explicit' | 'bullet' | 'table'

export interface AcceptanceRow {
  requirementId: string
  kind: RequirementKind
  text: string
  section: string
  sectionTitle: string
  status: AcceptanceStatus
  steps: AcceptanceEvidence[]
  walkthroughs?: AcceptanceWalkthrough[]
  citation: string
  orphan?: boolean
  sourceLine?: number
  sourceKind?: AcceptanceSourceKind
  sourceCells?: string[]
}

export interface AcceptanceMatrix {
  generatedAt: number
  requirements: AcceptanceRow[]
  total: number
  covered: number
  verified: number
  walked?: number
  summary: string
}

export type EvalQuestionKind = 'design' | 'prep' | 'build'

export interface EvalQuestion {
  id: string
  kind: EvalQuestionKind
  question: string
  section: string
  expectedTerms: string[]
  source: string
}

export interface EvalCitation {
  text: string
  valid: boolean
}

export type EvalGradeLabel = 'grounded' | 'partial' | 'weak' | 'error'

export interface EvalGrade {
  grounding: number
  factRecall: number
  fromDesignState: boolean
  citations: EvalCitation[]
  inventedCitations: number
  label: EvalGradeLabel
}

export interface EvalQuestionResult {
  question: EvalQuestion
  answer: string
  error?: string
  firstTokenMs: number
  totalMs: number
  grade: EvalGrade
}

export interface EvalSummary {
  total: number
  answered: number
  fromDesignStateRate: number
  avgGrounding: number
  avgFactRecall: number
  firstTokenP50Ms: number
  firstTokenP90Ms: number
  totalP50Ms: number
  inventedCitations: number
  groundedCount: number
}

export interface EvalReport {
  createdAt: string
  provider: string
  model: string
  summary: EvalSummary
  results: EvalQuestionResult[]
  reportPath?: string
}

export interface EvalProgress {
  index: number
  total: number
  phase: 'start' | 'done'
  question: EvalQuestion
  answer?: string
  error?: string
  firstTokenMs?: number
  totalMs?: number
}

export type RunStatus = 'queued' | 'running' | 'waiting' | 'paused' | 'done' | 'failed' | 'cancelled'

export interface RunInfo {
  id: string
  title: string
  task: string
  root: string
  worktree: string | null
  branch: string | null
  status: RunStatus
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
  error: string | null
  changedFiles: GitChange[]
  summary: string | null
  baseSha: string | null
  planId: string | null
  stepId: string | null
  label: string | null
  lastSteer: string | null
  pendingApproval: ChatApprovalRequest | null
  merged: boolean
  leadReview: boolean
  reviewOf: string | null
  verify?: boolean
  verification?: VerifyReport | null
  repairAttempts?: number
}

export interface RunCreateRequest {
  guided?: boolean
  task: string
  root: string
  title?: string
  base?: string
  merge?: string[]
  planId?: string
  stepId?: string
  label?: string
  autoApprove?: boolean
  maxIterations?: number
  directive?: string
  worktree?: string
  branch?: string
  baseSha?: string
  leadReview?: boolean
  reviewOf?: string
  verify?: boolean
  provider?: Provider | null
  model?: string | null
  subagent?: string | null
}

export interface RunDiff {
  files: GitChange[]
  diff: string
  truncated: boolean
  error?: string
}

export type RunEvent =
  | { type: 'status'; run: RunInfo }
  | { type: 'delta'; runId: string; text: string }
  | { type: 'tool'; runId: string; event: ChatToolEvent }
  | { type: 'approval'; runId: string; request: ChatApprovalRequest }
  | { type: 'steer'; runId: string; text: string }
  | { type: 'note'; runId: string; text: string }
  | { type: 'error'; runId: string; message: string }
  | { type: 'done'; run: RunInfo }
  | { type: 'removed'; runId: string }

export type PlanStatus = 'draft' | 'running' | 'interrupted' | 'done' | 'failed' | 'cancelled'

export type PlanStepStatus =
  | 'pending'
  | 'running'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export type GateCheckStatus = 'passed' | 'failed' | 'skipped'

export interface GateCheck {
  name: string
  command?: string
  status: GateCheckStatus
  detail: string
  durationMs?: number
}

export type StepGateStatus = 'pending' | 'running' | 'passed' | 'failed'

export interface StepGateInfo {
  status: StepGateStatus
  checks: GateCheck[]
  attempts: number
  error: string | null
}

export interface PlanContract {
  path: string
  summary: string
  content: string
}

export interface MergeSummary {
  target: string
  mergedAt: number
  cleanFirstAttempt: boolean
  order: string[]
  rebased: string[]
  verified: string[]
}

export interface PlanStepInfo {
  id: string
  label: string
  title: string
  task: string
  designRef: string
  requirements?: string[]
  owns: string[]
  dependsOn: string[]
  status: PlanStepStatus
  runId: string | null
  worktree: string | null
  branch: string | null
  baseSha: string | null
  commitSha?: string
  gate?: StepGateInfo
  provider?: Provider | null
  model?: string | null
  subagent?: string | null
}

export interface PlanStepOptionsRequest {
  planId: string
  stepId: string
  provider?: Provider | null
  model?: string | null
  subagent?: string | null
}

export interface RemoteBrowseResult {
  path: string
  entries: RemoteDirEntry[]
  error?: string
}

export interface SubagentInputPayload {
  id?: string
  name: string
  description?: string
  instructions: string
  provider?: Provider | null
  model?: string | null
}

export interface AutomationSaveInput {
  id?: string
  name: string
  prompt: string
  root: string
  schedule: { kind: 'interval' | 'daily' | 'once'; everyMinutes?: number; time?: string; at?: number }
  enabled?: boolean
  subagent?: string | null
  model?: string | null
}

export interface RemoteHostSaveInput {
  id?: string
  name?: string
  host: string
  port?: number
  user: string
  identityPath?: string
  remoteRoot?: string
}

export interface PlanTaskEdit {
  id: string
  task: string
  requirements: string[]
}

export interface PlanVersion {
  id: string
  planId: string
  parentId: string | null
  version: string
  state: 'draft' | 'published'
  revision: number
  createdAt: number
  baseSha: string
  target: string
  hash: string
  design: string
  acceptance: AcceptanceMatrix
  plan: PlanInfo
  validation: PlanValidation
}

export interface PlanHistory {
  versions: PlanVersion[]
  builds: PlanInfo[]
}

export interface JiraTask {
  key: string
  summary: string
  description: string
  status: string
}

export interface AtlassianStatus {
  site: string
  email: string
  issue: string
  pageId: string
  requestUrl: string
}

export type TrackerCreate = { site: string; title: string; details: string } & (
  | { destination: 'Jira'; project: string; issueType: string }
  | { destination: 'Confluence'; space: string; parent: string }
)

export type WorkDraft = TrackerCreate | { destination: 'Git'; origin: string; title: string; details: string }
export type TrackerCreated = { id: string; url: string }
export type RepositoryIssue = { number: number; title: string; details: string; url: string }

export interface TrackerPost {
  site: string
  issue: string
  pageId: string
  requestUrl: string
  details: string
  transition: string
  destination: 'Jira' | 'Confluence'
}

export interface MayaTeam {
  mode: import('./mayaTeam').TeamMode
  brief: import('./mayaTeam').DiscoveryBrief
  answers: string[]
}

export interface MayaDiscovery {
  id: string
  brief: import('./mayaTeam').DiscoveryBrief
}

export interface PlanDelivery {
  teamDecision?: { approved: boolean; at: number }
  versionId: string
  planId: string
  version: string
  buildNumber: number
  baseSha: string
  branch: string
  directory: string
  candidateSha?: string
  integrationSha?: string
  target: string
  leadReview: boolean
  leadSha?: string
  integrationChecks?: GateCheck[]
  hold?: boolean
  uxReviews?: { sha: string; approved: boolean; at: number; reviewer: 'Local host' }[]
}

export interface PlanInfo {
  team?: MayaTeam
  delivery?: PlanDelivery
  id: string
  title: string
  goal: string
  root: string
  status: PlanStatus
  steps: PlanStepInfo[]
  createdAt: number
  updatedAt: number
  revision: number
  checkpoint: 'postgres' | 'file'
  autoApprove: boolean
  error: string | null
  merged: boolean
  leadRunId?: string | null
  contracts?: PlanContract[]
  contractsSha?: string | null
  mergeSummary?: MergeSummary | null
}

export interface PlanValidationIssue {
  severity: 'warn' | 'error'
  stepId?: string
  message: string
}

export interface PlanValidation {
  catalog: string[]
  covered: string[]
  uncovered: string[]
  unknown: Array<{ stepId: string; label: string; id: string }>
  missingDesignRef: string[]
  unmatchedDesignRef: Array<{ stepId: string; label: string; ref: string }>
  orphanSteps: string[]
  ownershipConflicts: Array<{ steps: string[]; path: string }>
  issues: PlanValidationIssue[]
  ok: boolean
}

export type CodeLanguage = 'typescript' | 'javascript' | 'python' | 'java' | 'other'

export type CodeGraphFileChangeStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'untracked'
  | 'conflict'
  | 'changed'

export interface CodeGraphDiffLine {
  kind: 'add' | 'del' | 'ctx' | 'hunk'
  text: string
}

export interface CodeGraphFileChange {
  status: CodeGraphFileChangeStatus
  staged: boolean
  added: number
  deleted: number
  lines: CodeGraphDiffLine[]
  truncated: boolean
  oldPath?: string
}

export interface CodeGraphNode {
  id: string
  label: string
  language: CodeLanguage
  dir: string
  loc: number
  symbols: string[]
  imports: string[]
  importedBy: string[]
  requirements: string[]
  steps: string[]
  status: AcceptanceStatus | 'none'
  changed: boolean
  change?: CodeGraphFileChange
}

export interface CodeGraphEdge {
  from: string
  to: string
}

export interface CodeGraphRequirement {
  id: string
  kind: RequirementKind
  text: string
  status: AcceptanceStatus
  files: string[]
  steps: string[]
  matchedBy: 'run' | 'owns' | 'inferred' | 'none'
}

export interface CodeGraphStats {
  files: number
  edges: number
  mappedRequirements: number
  languages: Record<string, number>
  classes?: number
  methods?: number
  entryPoints?: number
  callEdges?: number
}

export type CodeGraphClassKind = 'class' | 'interface' | 'enum' | 'record'

export interface CodeGraphClass {
  id: string
  name: string
  kind: CodeGraphClassKind
  file: string
  line: number
  extends: string[]
  implements: string[]
  methods: string[]
  dependsOn: string[]
  usedBy: string[]
}

export interface CodeGraphMethod {
  id: string
  name: string
  file: string
  className: string | null
  classId: string | null
  kind: 'method' | 'function' | 'constructor'
  line: number
  isStatic: boolean
  isAsync: boolean
  visibility: 'public' | 'protected' | 'private' | null
  entryPoint: boolean
  entryKind: CodeGraphEntryKind | null
  entryDetail: string | null
  calls: string[]
  calledBy: string[]
  usesClasses: string[]
  reachedByEntryPoints: string[]
}

export type CodeGraphEntryKind = 'http' | 'cli' | 'main' | 'event' | 'test'

export interface CodeGraphEntryPoint {
  id: string
  kind: CodeGraphEntryKind
  detail: string
  methodId: string
  methodName: string
  className: string | null
  file: string
  line: number
  reaches: string[]
}

export type CodeGraphChangeKind = 'modify' | 'remove'
export type CodeGraphImpactTargetKind = 'file' | 'class' | 'method'

export interface CodeGraphImpactTarget {
  kind: CodeGraphImpactTargetKind
  id: string
}

export interface CodeGraphWhatIf {
  targetKind: CodeGraphImpactTargetKind
  targetId: string
  change: CodeGraphChangeKind
  directCallers: string[]
  transitiveCallers: string[]
  impactedMethods: string[]
  impactedClasses: string[]
  impactedFiles: string[]
  entryPoints: string[]
  requirements: string[]
  pendingRequirements: string[]
  summary: string
}

export interface CodeGraph {
  root: string
  name: string
  generatedAt: number
  nodes: CodeGraphNode[]
  edges: CodeGraphEdge[]
  requirements: CodeGraphRequirement[]
  stats: CodeGraphStats
  truncated: boolean
  notes: string[]
  classes?: CodeGraphClass[]
  methods?: CodeGraphMethod[]
  entryPoints?: CodeGraphEntryPoint[]
}

export interface BlastRadius {
  nodeId: string
  direct: string[]
  transitive: string[]
  requirements: string[]
  pendingRequirements: string[]
}

export interface PlanCreateRequest {
  goal: string
  root: string
  autoApprove?: boolean
}

export interface PlanStoreStatus {
  kind: 'postgres' | 'file'
  postgresConfigured: boolean
  error?: string
}

export type PlanEvent =
  | { type: 'plan'; plan: PlanInfo }
  | { type: 'removed'; planId: string }

export interface CollabGuest {
  id: string
  name: string
  connectedAt: number
}

export interface CollabHostInfo {
  url: string
  invite: string
  expiresAt: number
  guests: CollabGuest[]
}

export interface CollabGuestInfo {
  url: string
  name: string
  hostGuests: CollabGuest[]
  reconnecting?: boolean
}

export interface CollabState {
  role: 'none' | 'host' | 'guest'
  host?: CollabHostInfo
  guest?: CollabGuestInfo
}

export interface CollabActionResult {
  ok: boolean
  state: CollabState
  error?: string
}

export interface CollabUpdate {
  state: CollabState
  projects?: ProjectTree[]
  notice?: string
}

export interface CollabZipProgress {
  received: number
  total: number
}

export interface MeetParticipant {
  id: string
  name: string
  audio: boolean
  muted: boolean
  sharing: boolean
  speaker: boolean
}

export interface MeetStateUpdate {
  audio: boolean
  muted: boolean
  sharing: boolean
  speaker: boolean
}

export interface MeetStatus {
  joined: boolean
  muted: boolean
  micAvailable: boolean
}

export type MeetCommand = 'toggle-mic'

export interface MeetChatMessage {
  id: string
  from: string
  name: string
  text: string
  at: number
}

export interface MeetSignalDescription {
  type: 'offer' | 'answer' | 'pranswer' | 'rollback'
  sdp?: string
}

export interface MeetSignalCandidate {
  candidate: string
  sdpMid?: string | null
  sdpMLineIndex?: number | null
  usernameFragment?: string | null
}

export interface MeetSignalPayload {
  description?: MeetSignalDescription | null
  candidate?: MeetSignalCandidate | null
}

export interface MeetSource {
  id: string
  name: string
  kind: 'screen' | 'window'
  thumbnail: string
}

export interface MeetControlState {
  controllerId: string | null
  controllerName: string | null
}

export type MeetControlReason = 'denied' | 'released' | 'revoked' | 'ended'

export type MeetMouseButton = 'left' | 'right' | 'middle'

export type MeetInputEvent =
  | { type: 'mouseMove'; x: number; y: number }
  | { type: 'mouseButton'; button: MeetMouseButton; down: boolean; x: number; y: number }
  | { type: 'wheel'; x: number; y: number; deltaY: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: string; down: boolean }
  | { type: 'paste'; text: string }

export type MeetServerEvent =
  | {
      type: 'meet.joined'
      self: MeetParticipant
      peers: MeetParticipant[]
      history: MeetChatMessage[]
      control: MeetControlState
    }
  | { type: 'meet.peerJoined'; peer: MeetParticipant }
  | { type: 'meet.peerLeft'; id: string }
  | { type: 'meet.peerState'; id: string; state: MeetStateUpdate }
  | { type: 'meet.signal'; from: string; data: MeetSignalPayload }
  | { type: 'meet.chat'; message: MeetChatMessage }
  | { type: 'meet.control'; state: MeetControlState; reason?: MeetControlReason }
  | { type: 'meet.controlRequest'; from: string; name: string }
  | { type: 'meet.error'; message: string }
  | { type: 'meet.reset' }

export type DemoKind = 'compose' | 'docker' | 'node' | 'python'

export interface DemoRecipe {
  kind: DemoKind
  command: string
  label: string
  port: number | null
  url: string | null
}

export type DemoTarget = 'local' | 'wsl'

export type DemoState = 'idle' | 'starting' | 'running' | 'stopped' | 'error'

export interface DemoStatus {
  state: DemoState
  target: DemoTarget
  kind: DemoKind | null
  root: string
  command: string | null
  label: string | null
  port: number | null
  url: string | null
  error: string | null
  pid: number | null
  lines: string[]
}

export interface DemoStartRequest {
  root: string
  target: DemoTarget
  planId?: string | null
}

export type DemoEvent =
  | { type: 'status'; status: DemoStatus }
  | { type: 'output'; line: string }

export interface OverlayBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface OverlayResizeRequest {
  width?: number
  height?: number
  reset?: boolean
}

export interface SmartIdeApi {
  capture(mode: Mode): Promise<unknown>
  prompt(text: string, mode: Mode): Promise<unknown>
  answerCall(text: string, mode: Mode, interview?: boolean): Promise<unknown>
  cancel(): Promise<unknown>
  hide(): Promise<unknown>
  quit(): Promise<unknown>
  showIde(): Promise<unknown>
  showOverlay(): Promise<unknown>
  showRunsMonitor(): Promise<unknown>
  showInterviewer(): Promise<unknown>
  showMayaAnswers(): Promise<unknown>
  theme(mode: 'dark' | 'light' | 'blue'): void
  guide: {
    onPointer(cb: (pointer: GuidePointer) => void): () => void
  }
  interviewer: {
    state(): Promise<InterviewerUiState | null>
    publish(state: InterviewerUiState): void
    onState(cb: (state: InterviewerUiState) => void): () => void
    command(command: InterviewerCommand): void
    onCommand(cb: (command: InterviewerCommand) => void): () => void
  }
  designDoc(root?: string | null): Promise<DesignDoc>
  designSave(text: string, root?: string | null): Promise<DesignDoc>
  designRevise(request: DesignReviseRequest): Promise<DesignReviseResult>
  designPlan(prompt: string, root?: string | null): Promise<DesignReviseResult>
  designSecondOpinion(request: DesignSecondOpinionRequest): Promise<DesignSecondOpinionResult>
  taskPoints(brief: string, doc: string): Promise<TaskPoint[]>
  designAskCoverage(request: DesignAskCoverageRequest): Promise<DesignAskCoverage>
  designSources(root?: string | null): Promise<DesignSourceInfo[]>
  designAttachSources(root?: string | null): Promise<DesignSourcesResult>
  designRemoveSource(id: string, root?: string | null): Promise<DesignSourceInfo[]>
  designClearSources(root?: string | null): Promise<DesignSourceInfo[]>
  designReviseCancel(): Promise<unknown>
  onDesignReviseDelta(callback: (delta: string) => void): () => void
  onDesignBusy(callback: (busy: boolean) => void): () => void
  onDesignChanged(callback: (event: DesignChangedEvent) => void): () => void
  maya: {
    evidence(root: string, focus: string, changes: boolean): Promise<string>
    inspect(root: string, question: string, evidence: string): Promise<DesignReviseResult>
    ask(request: MayaAskRequest): Promise<MayaAnswerResult>
    checkGaps(request: MayaGapRequest): Promise<MayaGapResult>
    cancel(): Promise<unknown>
    guide(request: MayaGuideRequest): Promise<MayaAnswerResult>
    cancelGuide(): Promise<unknown>
    onDelta(callback: (delta: string) => void): () => void
    onShow(callback: () => void): () => void
    selectProject(root: string | null, roots: string[]): Promise<MayaSessionStatus | null>
    chooseSession(selection: number, sessionId: string): Promise<MayaSessionStatus | null>
    liveState(root?: string | null): Promise<MayaLiveState | null>
    onLiveState(callback: (state: MayaLiveState) => void): () => void
    onArchiveChanged(callback: (enabled: boolean) => void): () => void
    refreshArchitect(root?: string | null): Promise<MayaLiveState | null>
    memoryCheckpoint(root?: string | null): Promise<MayaLiveState | null>
    publishSurface(snapshot: MayaSurfaceSnapshot): void
  }
  mayaAnswers: {
    state(): Promise<MayaAnswersState | null>
    publish(state: MayaAnswersState): void
    onState(cb: (state: MayaAnswersState) => void): () => void
    command(command: MayaAnswersCommand): void
    onCommand(cb: (command: MayaAnswersCommand) => void): () => void
    toggleExpand(): Promise<MayaAnswersExpandResult | null>
  }
  sessionMemory: {
    get(): Promise<boolean>
    set(enabled: boolean): Promise<boolean>
    onChanged(cb: (enabled: boolean) => void): () => void
  }
  interviewAssistant: {
    get(): Promise<boolean>
    set(enabled: boolean): Promise<boolean>
    onChanged(cb: (enabled: boolean) => void): () => void
  }
  toggleMaximize(): Promise<boolean>
  resizeOverlay(size: OverlayResizeRequest): Promise<OverlayBounds | null>
  onMaximized(cb: (maximized: boolean) => void): () => void
  appVersion(): Promise<string>
  licenseStatus(): Promise<LicenseStatus>
  activateLicense(key: string): Promise<LicenseActivation>
  updateStatus(): Promise<UpdateStatus>
  checkForUpdates(): Promise<UpdateStatus>
  installUpdate(): Promise<UpdateStatus>
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void
  openInIde(code: string): Promise<unknown>
  ideQuery(code: string, mode: Mode, selected: boolean): Promise<unknown>
  editorSync(snapshot: EditorSnapshot): Promise<unknown>
  editorContext(): Promise<EditorSnapshot | null>
  replaceSelection(code: string): Promise<{ ok: boolean; reason?: string }>
  setMode(mode: Mode): Promise<unknown>
  toggleClickThrough(): Promise<boolean>
  copy(text: string): Promise<unknown>
  readClipboard(): Promise<string>
  terminal: {
    start(cwd: string | null): Promise<TerminalSessionInfo>
    write(id: string, data: string): void
    resize(id: string, cols: number, rows: number): void
    kill(id: string): Promise<unknown>
    onData(cb: (id: string, data: string) => void): () => void
    onExit(cb: (id: string, exit: TerminalExit) => void): () => void
  }
  runPython(code: string): Promise<PythonResult>
  restartPython(): Promise<unknown>
  openLogs(): Promise<string>
  completePython(expr: string): Promise<string[]>
  aiComplete(prefix: string): Promise<string>
  openFile(): Promise<OpenedFile | null>
  readFile(path: string): Promise<OpenedFile | null>
  dataTablePage(request: DataTablePageRequest): Promise<DataTablePage>
  readFileBase64(path: string): Promise<{ path: string; name: string; base64: string; size: number } | null>
  openFolder(): Promise<ProjectTree | null>
  scanProject(path: string): Promise<ProjectTree | null>
  createProject(request: ProjectCreateRequest): Promise<ProjectCreateResult>
  projectDefaultDir(): Promise<string>
  saveFile(
    path: string | null,
    content: string,
    suggestedName: string
  ): Promise<SavedFile | null>
  dockerStatus(): Promise<DockerStatus>
  wslStatus(): Promise<WslStatus>
  transcribe(samples: Float32Array): Promise<SttResult>
  sttStatus(): Promise<SttStatus>
  cloud: {
    listRepos(provider: CloudProvider, search: string): Promise<CloudRepo[]>
    cloneRepo(provider: CloudProvider, repoUrl: string, parentDir: string): Promise<CloudCloneResult>
    createRepo(provider: CloudProvider, name: string, isPrivate: boolean): Promise<CloudRepo>
    createRepoFromFolder(
      root: string,
      provider: CloudProvider,
      name: string,
      isPrivate: boolean
    ): Promise<CloudPublishResult>
    pickDirectory(): Promise<string | null>
    defaultDirectory(): Promise<string>
    openUrl(url: string): Promise<unknown>
  }
  git: {
    status(root: string): Promise<GitStatusInfo>
    commit(root: string, message: string): Promise<GitActionResult>
    push(root: string): Promise<GitActionResult>
    pull(root: string): Promise<GitActionResult>
    createBranch(root: string, name: string): Promise<GitActionResult>
    checkout(root: string, name: string): Promise<GitActionResult>
    merge(root: string, branch: string): Promise<GitActionResult>
    rebase(root: string, branch: string): Promise<GitActionResult>
    createPullRequest(
      root: string,
      title: string,
      base: string
    ): Promise<PullRequestResult>
  }
  phone: {
    status(): Promise<PhoneStatus>
    pairing(): Promise<PhonePairing>
  }
  settings: {
    status(): Promise<SettingsStatus>
    saveKey(key: string): Promise<SaveResult>
    saveProvider(provider: Provider): Promise<SaveResult>
    saveSecondaryProvider(provider: Provider | null): Promise<SaveResult>
    saveModel(model: string, provider: Provider): Promise<SaveResult>
    saveLocalBaseUrl(url: string): Promise<SaveResult>
    saveGroqKey(key: string): Promise<SaveResult>
    saveOpenRouterKey(key: string): Promise<SaveResult>
    saveOpenRouterModel(model: string): Promise<SaveResult>
    listOpenRouterModels(): Promise<OpenRouterModelListResult>
    saveOpenCodeKey(key: string): Promise<SaveResult>
    saveGeminiKey(key: string): Promise<SaveResult>
    savePrivacyShield(enabled: boolean): Promise<SaveResult>
    saveUrlAllowlist(entries: string[]): Promise<SaveResult>
    saveOtelEndpoint(endpoint: string): Promise<SaveResult>
    savePermissionPreset(preset: PermissionPreset): Promise<SaveResult>
    exportDiagnostics(includeLogs?: boolean): Promise<{ path: string | null; bytes: number; canceled?: boolean }>
    listMcpServers(): Promise<McpServerView[]>
    saveMcpServers(servers: McpServerConfig[]): Promise<McpSaveResult>
    saveGithubToken(key: string): Promise<SaveResult>
    saveGitlabToken(key: string): Promise<SaveResult>
    saveGithubEnterpriseUrl(url: string): Promise<SaveResult>
    saveGithubEnterpriseToken(key: string): Promise<SaveResult>
    saveGitlabEnterpriseUrl(url: string): Promise<SaveResult>
    saveGitlabEnterpriseToken(key: string): Promise<SaveResult>
    savePgUrl(url: string): Promise<SaveResult>
    saveMayaPgHistory(enabled: boolean): Promise<SaveResult>
    saveRuntime(runtime: RuntimeKind, distro: string): Promise<SaveResult>
    saveTeamLead(enabled: boolean): Promise<SaveResult>
    listModels(provider: Provider, refresh?: boolean): Promise<ModelListResult>
    saveOpenAiKey(key: string): Promise<SaveResult>
    saveVertexCreds(serviceAccountJson: string, project: string, location: string): Promise<SaveResult>
    saveBedrockCreds(
      accessKeyId: string,
      secretAccessKey: string,
      sessionToken: string,
      region: string
    ): Promise<SaveResult>
    loadHooks(): Promise<HookDef[]>
    saveHooks(json: string): Promise<HooksSaveResult>
  }
  harness: {
    run(options?: {
      provider?: Provider
      model?: string | null
      tasks?: import('./harnessEvalCore').HarnessTaskInput[]
    }): Promise<import('./harnessEvalCore').HarnessSummary>
  }
  transcript: {
    load(): Promise<TranscriptState>
    append(input: TranscriptAppendInput): Promise<TranscriptEntry>
    markAnswered(id: number): Promise<TranscriptEntry | null>
    openFile(): Promise<unknown>
    onEntry(cb: (entry: TranscriptEntry) => void): () => void
    onUpdated(cb: (entry: TranscriptEntry) => void): () => void
  }
  mcpApp: {
    request(appId: string, method: string, params?: unknown): Promise<unknown>
  }
  chat: {
    send(text: string, context: ChatContext): Promise<unknown>
    pickAttachment(root: string | null): Promise<ChatAttachment[]>
    cancel(): Promise<unknown>
    reset(): Promise<unknown>
    undo(): Promise<ChatUndoResult>
    approve(id: string, allow: boolean): Promise<unknown>
    restore(messages: Array<{ role: 'user' | 'assistant'; content: string }>): Promise<unknown>
    onDelta(cb: (text: string) => void): () => void
    onTool(cb: (event: ChatToolEvent) => void): () => void
    onApproval(cb: (request: ChatApprovalRequest) => void): () => void
    onDone(cb: (info: { aborted: boolean }) => void): () => void
    onError(cb: (message: string) => void): () => void
    onUsage(cb: (usage: ChatUsageInfo) => void): () => void
  }
  artifacts: {
    list(roots: string[]): Promise<ArtifactDetail[]>
    image(path: string): Promise<string | null>
  }
  projectMemory: {
    list(root: string): Promise<ProjectMemoryEntry[]>
    add(root: string, input: { kind: ProjectMemoryKind; text: string }): Promise<{ ok: boolean; entry?: ProjectMemoryEntry; error?: string }>
    remove(root: string, id: string): Promise<boolean>
  }
  checkpoints: {
    list(roots: string[]): Promise<WorkspaceCheckpoint[]>
    restore(id: string, roots: string[]): Promise<CheckpointRestoreResult>
    onChanged(cb: () => void): () => void
  }
  browser: {
    snapshot(): Promise<BrowserSnapshot>
    tabNew(url?: string): Promise<BrowserSnapshot>
    tabClose(id: string): Promise<unknown>
    tabActivate(id: string): Promise<unknown>
    navigate(url: string): Promise<boolean>
    back(): Promise<unknown>
    forward(): Promise<unknown>
    reload(hard?: boolean): Promise<unknown>
    stop(): Promise<unknown>
    setBounds(bounds: { x: number; y: number; width: number; height: number; visible: boolean }): Promise<unknown>
    find(text: string, forward?: boolean, findNext?: boolean): Promise<unknown>
    stopFind(): Promise<unknown>
    setMuted(muted: boolean): Promise<unknown>
    setZoom(factor: number): Promise<unknown>
    history(): Promise<BrowserHistoryItem[]>
    clearHistory(): Promise<unknown>
    downloads(): Promise<BrowserDownloadInfo[]>
    clearDownloads(): Promise<unknown>
    revealDownload(id: string): Promise<boolean>
    cookies(url: string): Promise<BrowserCookieInfo>
    clearCookies(url?: string): Promise<unknown>
    clearCache(): Promise<unknown>
    saveRules(rules: { allow: string[]; deny: string[] }): Promise<{ allow: string[]; deny: string[] }>
    recordingStart(root?: string | null): Promise<unknown>
    recordingStop(): Promise<BrowserRecordingDetail | null>
    recordings(): Promise<BrowserRecordingSummary[]>
    recordingGet(id: string): Promise<BrowserRecordingDetail | null>
    recordingSetRequirements(id: string, requirements: string[]): Promise<BrowserRecordingDetail | null>
    recordingReveal(id: string): Promise<boolean>
    recordingDelete(id: string): Promise<unknown>
    onEvent(cb: (event: BrowserEvent) => void): () => void
  }
  conversations: {
    list(root?: string | null): Promise<ConversationMeta[]>
    get(id: string): Promise<ConversationRecord | null>
    save(input: {
      id?: string | null
      title?: string
      entries: unknown[]
      projectRoot?: string | null
    }): Promise<ConversationRecord>
    fork(
      id: string | null,
      entries?: unknown[],
      projectRoot?: string | null
    ): Promise<ConversationRecord | null>
    delete(id: string): Promise<boolean>
    active(root?: string | null): Promise<string | null>
    setActive(id: string | null, root?: string | null): Promise<unknown>
  }
  runs: {
    create(request: RunCreateRequest): Promise<RunInfo>
    list(): Promise<RunInfo[]>
    cancel(id: string): Promise<unknown>
    pause(id: string): Promise<unknown>
    resume(id: string): Promise<unknown>
    steer(id: string, text: string): Promise<RunInfo>
    approve(id: string, approvalId: string, allow: boolean): Promise<unknown>
    diff(id: string): Promise<RunDiff>
    merge(id: string): Promise<RunInfo>
    discard(id: string): Promise<unknown>
    remove(id: string): Promise<unknown>
    verify(id: string): Promise<RunInfo>
    verifyImage(id: string, name: string): Promise<string | null>
    onEvent(cb: (event: RunEvent) => void): () => void
  }
  acceptance: {
    matrix(root?: string | null): Promise<AcceptanceMatrix>
    exportPdf(root?: string | null): Promise<SavedFile | null>
  }
  qa: {
    start(root: string): Promise<QaRun>
    list(): Promise<QaRun[]>
    cancel(id: string): Promise<QaRun | null>
    fixHandoff(id: string): Promise<QaRun>
    image(id: string, name: string): Promise<string | null>
    onEvent(cb: (event: QaEvent) => void): () => void
  }
  codeGraph: {
    build(root: string): Promise<CodeGraph>
  }
  knowledgeBundle: {
    export(root: string): Promise<SavedFile | null>
  }
  eval: {
    runInterview(maxQuestions?: number, root?: string | null): Promise<EvalReport>
    cancelInterview(): Promise<void>
    onInterviewProgress(cb: (progress: EvalProgress) => void): () => void
  }
  audio: {
    linuxStart(): Promise<void>
    linuxStop(): Promise<void>
    onLinuxLevel(cb: (level: number) => void): () => void
    onLinuxSegment(cb: (samples: Float32Array) => void): () => void
    onLinuxError(cb: (message: string) => void): () => void
    onLinuxEnded(cb: () => void): () => void
  }
  tracker: {
    status(root: string): Promise<AtlassianStatus>
    connect(root: string, login: { site: string; email: string; token: string } | null): Promise<AtlassianStatus>
    tasks(root: string, cursor?: string, issue?: string): Promise<{ issues: JiraTask[]; cursor?: string }>
    link(root: string, site: string, issue: string, pageId: string): Promise<AtlassianStatus>
    transitions(root: string, key: string): Promise<{ id: string; name: string }[]>
    origin(root: string): Promise<string | null>
    issue(root: string, origin: string, number: number): Promise<RepositoryIssue>
    suggest(root: string, page: boolean, title: string, details: string): Promise<string>
    create(root: string, draft: WorkDraft): Promise<TrackerCreated | null>
    post(root: string, update: TrackerPost): Promise<boolean>
  }
  plans: {
    history(root: string): Promise<PlanHistory>
    discover(root: string, goal: string, mode: MayaTeam['mode']): Promise<MayaDiscovery>
    prepareTeam(root: string, id: string, answers: string[], parentId?: string): Promise<PlanVersion>
    decideTeam(root: string, id: string, approved: boolean): Promise<PlanInfo>
    prepare(root: string, goal: string, parentId?: string): Promise<PlanVersion>
    revise(root: string, id: string, changes: PlanTaskEdit[]): Promise<PlanVersion>
    publish(root: string, id: string): Promise<PlanVersion>
    build(root: string, id: string): Promise<PlanInfo>
    integrate(root: string, id: string): Promise<PlanInfo>
    hold(root: string, id: string, hold: boolean): Promise<PlanInfo>
    reviewUx(root: string, id: string, sha: string, approved: boolean): Promise<PlanInfo>
    status(): Promise<PlanStoreStatus>
    list(): Promise<PlanInfo[]>
    create(request: PlanCreateRequest): Promise<PlanInfo>
    approve(id: string): Promise<PlanInfo>
    resume(id: string): Promise<PlanInfo>
    cancel(id: string): Promise<PlanInfo>
    merge(id: string): Promise<PlanInfo>
    validate(id: string): Promise<PlanValidation>
    remove(id: string): Promise<unknown>
    setStepOptions(request: PlanStepOptionsRequest): Promise<PlanInfo>
    onEvent(cb: (event: PlanEvent) => void): () => void
  }
  subagents: {
    list(): Promise<SubagentDef[]>
    save(input: SubagentInputPayload): Promise<SubagentDef[]>
    remove(id: string): Promise<SubagentDef[]>
  }
  workflows: {
    snapshot(): Promise<WorkflowsSnapshot>
    save(input: WorkflowSaveInput): Promise<WorkflowsSnapshot>
    remove(id: string): Promise<WorkflowsSnapshot>
    run(id: string): Promise<WorkflowsSnapshot>
    cancelRun(id: string): Promise<WorkflowsSnapshot>
    onEvent(cb: (snapshot: WorkflowsSnapshot) => void): () => void
  }
  automations: {
    list(): Promise<AutomationRecord[]>
    save(input: AutomationSaveInput): Promise<AutomationRecord[]>
    remove(id: string): Promise<AutomationRecord[]>
    setEnabled(id: string, enabled: boolean): Promise<AutomationRecord[]>
    runNow(id: string): Promise<AutomationRecord[]>
    onEvent(cb: (list: AutomationRecord[]) => void): () => void
  }
  plugins: {
    catalog(): Promise<PluginCatalogResult>
    refresh(url: string): Promise<PluginCatalogResult>
    install(manifest: unknown): Promise<PluginCatalogResult['installed']>
    uninstall(id: string): Promise<PluginCatalogResult['installed']>
    setEnabled(id: string, enabled: boolean): Promise<PluginCatalogResult['installed']>
  }
  remote: {
    list(): Promise<RemoteHostRecord[]>
    save(input: RemoteHostSaveInput): Promise<RemoteHostRecord[]>
    remove(id: string): Promise<RemoteHostRecord[]>
    test(id: string): Promise<RemoteCommandResult>
    browse(id: string, path?: string): Promise<RemoteBrowseResult>
    run(id: string, command: string): Promise<RemoteCommandResult>
  }
  cloudAgents: {
    status(): Promise<CloudAgentConnection>
    save(input: CloudAgentConnectionInput): Promise<CloudAgentConnection>
    test(input?: CloudAgentConnectionInput): Promise<CloudAgentTestResult>
    snapshot(): Promise<CloudAgentSnapshot>
    create(input: CloudAgentJobInput): Promise<CloudAgentJob>
    cancel(id: string): Promise<CloudAgentJob>
    remove(id: string): Promise<void>
  }
  demo: {
    detect(root: string): Promise<DemoRecipe | null>
    start(request: DemoStartRequest): Promise<DemoStatus>
    stop(): Promise<DemoStatus>
    status(): Promise<DemoStatus>
    exportBundle(root: string): Promise<SavedFile | null>
    openUrl(url: string): Promise<unknown>
    onEvent(cb: (event: DemoEvent) => void): () => void
  }
  collab: {
    status(): Promise<CollabState>
    projects(): Promise<ProjectTree[]>
    roots(): Promise<string[]>
    startShare(roots: string[]): Promise<CollabActionResult>
    syncRoots(roots: string[]): void
    stopShare(): Promise<CollabActionResult>
    join(invite: string, name: string): Promise<CollabActionResult>
    leave(): Promise<CollabActionResult>
    downloadZip(): Promise<SavedFile | null>
    onUpdate(cb: (update: CollabUpdate) => void): () => void
    onZipProgress(cb: (progress: CollabZipProgress) => void): () => void
  }
  meet: {
    join(audio: boolean, muted: boolean, speaker?: boolean): Promise<void>
    leave(): Promise<void>
    updateState(state: MeetStateUpdate): void
    signal(to: string, data: MeetSignalPayload): void
    chat(text: string): void
    controlRequest(): void
    controlRelease(): void
    controlAllow(guestId: string): void
    controlDeny(guestId: string): void
    input(event: MeetInputEvent): void
    sources(): Promise<MeetSource[]>
    fakeMedia(): Promise<boolean>
    setFullscreen(enabled: boolean): Promise<boolean>
    status(): Promise<MeetStatus>
    publishStatus(status: MeetStatus): void
    toggleMic(): void
    onCommand(cb: (command: MeetCommand) => void): () => void
    onStatus(cb: (status: MeetStatus) => void): () => void
    onEvent(cb: (event: MeetServerEvent) => void): () => void
  }
  onStarted(cb: (info: StartedInfo) => void): () => void
  onDelta(cb: (text: string) => void): () => void
  onFinal(cb: (info: { aborted: boolean }) => void): () => void
  onError(cb: (message: string) => void): () => void
  onCaptureState(cb: (state: 'capturing' | 'idle') => void): () => void
  onIgnoreMouse(cb: (ignored: boolean) => void): () => void
  onShown(cb: () => void): () => void
  onSttState(cb: (info: SttStateInfo) => void): () => void
  onIdeInject(cb: (info: IdeInjectInfo) => void): () => void
  onIdeReplace(cb: (info: { find: string; replaceWith: string }) => void): () => void
  onIdeHighlight(cb: (target: HighlightTarget) => void): () => void
  onEditorContext(cb: (snapshot: EditorSnapshot | null) => void): () => void
  onFileChanged(cb: (info: EditorFileChanged) => void): () => void
  editorLive(path: string, content: string): void
  onUiMode(cb: (mode: Mode) => void): () => void
}
