export type Mode = 'plan' | 'solve' | 'explain'

export type Provider = 'anthropic' | 'qoder'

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

export interface SettingsStatus {
  hasKey: boolean
  keySource: 'env' | 'stored' | 'none'
  provider: Provider
  model: string
  qoderModel: string
  groqKeySource: 'env' | 'stored' | 'none'
  openRouterKeySource: 'env' | 'stored' | 'none'
  githubTokenSource: 'env' | 'stored' | 'none'
  gitlabTokenSource: 'env' | 'stored' | 'none'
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

export type CloudProvider = 'github' | 'gitlab'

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
}

export interface TranscriptAppendInput {
  text: string
  question: boolean
}

export interface TranscriptState {
  entries: TranscriptEntry[]
  path: string
}

export interface ChatContext {
  roots: string[]
  activePath: string | null
  activeName: string | null
  dirty: boolean
  snapshot: EditorSnapshot | null
}

export type ChatToolStatus = 'running' | 'done' | 'error'

export interface ChatToolEvent {
  id: string
  name: string
  label: string
  status: ChatToolStatus
  detail?: string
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

export interface SmartIdeApi {
  capture(mode: Mode): Promise<unknown>
  prompt(text: string, mode: Mode): Promise<unknown>
  answerCall(text: string, mode: Mode): Promise<unknown>
  cancel(): Promise<unknown>
  hide(): Promise<unknown>
  quit(): Promise<unknown>
  showIde(): Promise<unknown>
  showOverlay(): Promise<unknown>
  toggleMaximize(): Promise<boolean>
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
  openFolder(): Promise<ProjectTree | null>
  scanProject(path: string): Promise<ProjectTree | null>
  saveFile(
    path: string | null,
    content: string,
    suggestedName: string
  ): Promise<SavedFile | null>
  dockerStatus(): Promise<DockerStatus>
  transcribe(samples: Float32Array): Promise<SttResult>
  sttStatus(): Promise<SttStatus>
  cloud: {
    listRepos(provider: CloudProvider, search: string): Promise<CloudRepo[]>
    cloneRepo(provider: CloudProvider, repoUrl: string, parentDir: string): Promise<CloudCloneResult>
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
    saveModel(model: string, provider: Provider): Promise<SaveResult>
    saveGroqKey(key: string): Promise<SaveResult>
    saveOpenRouterKey(key: string): Promise<SaveResult>
    saveGithubToken(key: string): Promise<SaveResult>
    saveGitlabToken(key: string): Promise<SaveResult>
    listModels(provider: Provider, refresh?: boolean): Promise<ModelListResult>
  }
  transcript: {
    load(): Promise<TranscriptState>
    append(input: TranscriptAppendInput): Promise<TranscriptEntry>
    markAnswered(id: number): Promise<TranscriptEntry | null>
    openFile(): Promise<unknown>
  }
  chat: {
    send(text: string, context: ChatContext): Promise<unknown>
    cancel(): Promise<unknown>
    reset(): Promise<unknown>
    undo(): Promise<ChatUndoResult>
    approve(id: string, allow: boolean): Promise<unknown>
    onDelta(cb: (text: string) => void): () => void
    onTool(cb: (event: ChatToolEvent) => void): () => void
    onApproval(cb: (request: ChatApprovalRequest) => void): () => void
    onDone(cb: (info: { aborted: boolean }) => void): () => void
    onError(cb: (message: string) => void): () => void
  }
  collab: {
    status(): Promise<CollabState>
    projects(): Promise<ProjectTree[]>
    startShare(roots: string[]): Promise<CollabActionResult>
    syncRoots(roots: string[]): void
    stopShare(): Promise<CollabActionResult>
    join(invite: string, name: string): Promise<CollabActionResult>
    leave(): Promise<CollabActionResult>
    downloadZip(): Promise<SavedFile | null>
    onUpdate(cb: (update: CollabUpdate) => void): () => void
    onZipProgress(cb: (progress: CollabZipProgress) => void): () => void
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
  onEditorContext(cb: (snapshot: EditorSnapshot | null) => void): () => void
  onFileChanged(cb: (info: EditorFileChanged) => void): () => void
  editorLive(path: string, content: string): void
  onUiMode(cb: (mode: Mode) => void): () => void
}
