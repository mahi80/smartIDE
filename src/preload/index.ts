import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '../shared/ipc'
import type {
  AcceptanceMatrix,
  ArtifactDetail,
  AutomationRecord,
  AutomationSaveInput,
  BrowserEvent,
  ChatApprovalRequest,
  ChatAttachment,
  ChatContext,
  ChatToolEvent,
  ChatUndoResult,
  ChatUsageInfo,
  CloudCloneResult,
  CodeGraph,
  CloudProvider,
  CloudPublishResult,
  CloudRepo,
  DemoEvent,
  DemoRecipe,
  DemoStartRequest,
  DemoStatus,
  DockerStatus,
  CollabActionResult,
  CollabState,
  CollabUpdate,
  CollabZipProgress,
  MeetCommand,
  MeetInputEvent,
  MeetServerEvent,
  MeetSignalPayload,
  MeetSource,
  MeetStateUpdate,
  MeetStatus,
  DesignDoc,
  DataTablePage,
  DataTablePageRequest,
  DesignAskCoverage,
  DesignAskCoverageRequest,
  DesignChangedEvent,
  DesignReviseRequest,
  DesignReviseResult,
  DesignSecondOpinionRequest,
  DesignSecondOpinionResult,
  DesignSourceInfo,
  DesignSourcesResult,
  EditorFileChanged,
  EditorSnapshot,
  EvalProgress,
  EvalReport,
  GitActionResult,
  GitStatusInfo,
  GuidePointer,
  HighlightTarget,
  HookDef,
  HooksSaveResult,
  IdeInjectInfo,
  InterviewerCommand,
  InterviewerUiState,
  LicenseActivation,
  LicenseStatus,
  McpSaveResult,
  McpServerConfig,
  McpServerView,
  MayaAnswerResult,
  MayaAnswersCommand,
  MayaAnswersExpandResult,
  MayaAnswersState,
  MayaAskRequest,
  MayaGapRequest,
  MayaGapResult,
  MayaGuideRequest,
  MayaLiveState,
  MayaSessionStatus,
  MayaSurfaceSnapshot,
  Mode,
  ModelListResult,
  OpenRouterModelListResult,
  OpenedFile,
  PhonePairing,
  PhoneStatus,
  PlanCreateRequest,
  PlanHistory,
  PlanTaskEdit,
  PlanVersion,
  PlanEvent,
  PlanInfo,
  PlanStepOptionsRequest,
  PlanStoreStatus,
  PlanValidation,
  ProjectMemoryEntry,
  ProjectMemoryKind,
  WorkspaceCheckpoint,
  CheckpointRestoreResult,
  PluginCatalogResult,
  ProjectCreateRequest,
  ProjectCreateResult,
  ProjectTree,
  Provider,
  PullRequestResult,
  PythonResult,
  QaEvent,
  QaRun,
  RemoteBrowseResult,
  RemoteCommandResult,
  RemoteHostRecord,
  RemoteHostSaveInput,
  CloudAgentConnection,
  CloudAgentConnectionInput,
  CloudAgentJob,
  CloudAgentJobInput,
  CloudAgentSnapshot,
  CloudAgentTestResult,
  RunCreateRequest,
  RunDiff,
  RunEvent,
  RunInfo,
  RuntimeKind,
  SaveResult,
  SavedFile,
  UpdateStatus,
  SettingsStatus,
  StartedInfo,
  SttResult,
  SubagentDef,
  SubagentInputPayload,
  SttStateInfo,
  SttStatus,
  TerminalExit,
  TerminalSessionInfo,
  TranscriptAppendInput,
  TranscriptEntry,
  TranscriptState,
  WorkflowSaveInput,
  WorkflowsSnapshot,
  WslStatus
} from '../shared/types'
import type { PermissionPreset } from '../shared/sandboxCore'
import type { HarnessSummary, HarnessTaskInput } from '../shared/harnessEvalCore'

function subscribe<T extends unknown[]>(
  channel: string,
  callback: (...args: T) => void
): () => void {
  const listener = (_event: unknown, ...args: any[]): void => {
    callback(...(args as T))
  }
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

contextBridge.exposeInMainWorld('smartide', {
  capture: (mode: Mode) => ipcRenderer.invoke(IPC.agentCapture, mode),
  prompt: (text: string, mode: Mode) => ipcRenderer.invoke(IPC.agentPrompt, text, mode),
  answerCall: (text: string, mode: Mode, interview?: boolean) =>
    ipcRenderer.invoke(IPC.agentCall, text, mode, interview === true),
  cancel: () => ipcRenderer.invoke(IPC.agentCancel),
  hide: () => ipcRenderer.invoke(IPC.windowHide),
  quit: () => ipcRenderer.invoke(IPC.windowQuit),
  showIde: () => ipcRenderer.invoke(IPC.windowShowIde),
  showOverlay: () => ipcRenderer.invoke(IPC.windowShowOverlay),
  showRunsMonitor: () => ipcRenderer.invoke(IPC.windowShowRuns),
  showInterviewer: () => ipcRenderer.invoke(IPC.windowShowInterviewer),
  showMayaAnswers: () => ipcRenderer.invoke(IPC.windowShowMayaAnswers),
  theme: (mode: 'dark' | 'light' | 'blue') => ipcRenderer.send(IPC.themeChanged, mode),
  guide: {
    onPointer: (callback: (pointer: GuidePointer) => void) =>
      subscribe(IPC.guidePointer, callback)
  },
  interviewer: {
    state: () => ipcRenderer.invoke(IPC.interviewerStateGet) as Promise<InterviewerUiState | null>,
    publish: (state: InterviewerUiState) => ipcRenderer.send(IPC.interviewerState, state),
    onState: (callback: (state: InterviewerUiState) => void) =>
      subscribe(IPC.interviewerState, callback),
    command: (command: InterviewerCommand) => ipcRenderer.send(IPC.interviewerCommand, command),
    onCommand: (callback: (command: InterviewerCommand) => void) =>
      subscribe(IPC.interviewerCommand, callback)
  },
  designDoc: (root?: string | null) =>
    ipcRenderer.invoke(IPC.designRead, root ?? null) as Promise<DesignDoc>,
  designSave: (text: string, root?: string | null) =>
    ipcRenderer.invoke(IPC.designSave, text, root ?? null) as Promise<DesignDoc>,
  artifacts: {
    list: (roots: string[]) =>
      ipcRenderer.invoke(IPC.artifactsList, roots) as Promise<ArtifactDetail[]>,
    image: (path: string) => ipcRenderer.invoke(IPC.artifactsImage, path) as Promise<string | null>
  },
  projectMemory: {
    list: (root: string) =>
      ipcRenderer.invoke(IPC.memoryList, root) as Promise<ProjectMemoryEntry[]>,
    add: (root: string, input: { kind: ProjectMemoryKind; text: string }) =>
      ipcRenderer.invoke(IPC.memoryAdd, root, input) as Promise<{ ok: boolean; entry?: ProjectMemoryEntry; error?: string }>,
    remove: (root: string, id: string) => ipcRenderer.invoke(IPC.memoryRemove, root, id) as Promise<boolean>
  },
  checkpoints: {
    list: (roots: string[]) =>
      ipcRenderer.invoke(IPC.checkpointsList, roots) as Promise<WorkspaceCheckpoint[]>,
    restore: (id: string, roots: string[]) =>
      ipcRenderer.invoke(IPC.checkpointsRestore, id, roots) as Promise<CheckpointRestoreResult>,
    onChanged: (callback: () => void) => subscribe(IPC.checkpointsChanged, callback)
  },
  designRevise: (request: DesignReviseRequest) =>
    ipcRenderer.invoke(IPC.designRevise, request) as Promise<DesignReviseResult>,
  designPlan: (prompt: string, root?: string | null) =>
    ipcRenderer.invoke(IPC.designPlan, prompt, root ?? null) as Promise<DesignReviseResult>,
  designSecondOpinion: (request: DesignSecondOpinionRequest) =>
    ipcRenderer.invoke(IPC.designSecondOpinion, request) as Promise<DesignSecondOpinionResult>,
  taskPoints: (brief: string, doc: string) => ipcRenderer.invoke(IPC.taskPoints, brief, doc),
  designAskCoverage: (request: DesignAskCoverageRequest) =>
    ipcRenderer.invoke(IPC.designAskCoverage, request) as Promise<DesignAskCoverage>,
  designSources: (root?: string | null) =>
    ipcRenderer.invoke(IPC.designSourcesList, root ?? null) as Promise<DesignSourceInfo[]>,
  designAttachSources: (root?: string | null) =>
    ipcRenderer.invoke(IPC.designSourcesAttach, root ?? null) as Promise<DesignSourcesResult>,
  designRemoveSource: (id: string, root?: string | null) =>
    ipcRenderer.invoke(IPC.designSourcesRemove, id, root ?? null) as Promise<DesignSourceInfo[]>,
  designClearSources: (root?: string | null) =>
    ipcRenderer.invoke(IPC.designSourcesClear, root ?? null) as Promise<DesignSourceInfo[]>,
  designReviseCancel: () => ipcRenderer.invoke(IPC.designReviseCancel),
  onDesignReviseDelta: (callback: (delta: string) => void) =>
    subscribe(IPC.designReviseDelta, callback),
  onDesignBusy: (callback: (busy: boolean) => void) => subscribe(IPC.designBusy, callback),
  onDesignChanged: (callback: (event: DesignChangedEvent) => void) =>
    subscribe(IPC.designChanged, callback),
  maya: {
    evidence: (root: string, focus: string, changes: boolean) => ipcRenderer.invoke(IPC.mayaEvidence, root, focus, changes),
    inspect: (root: string, question: string, evidence: string) => ipcRenderer.invoke(IPC.mayaInspect, root, question, evidence),
    ask: (request: MayaAskRequest) =>
      ipcRenderer.invoke(IPC.mayaAsk, request) as Promise<MayaAnswerResult>,
    checkGaps: (request: MayaGapRequest) =>
      ipcRenderer.invoke(IPC.mayaCheckGaps, request) as Promise<MayaGapResult>,
    cancel: () => ipcRenderer.invoke(IPC.mayaCancel),
    guide: (request: MayaGuideRequest) =>
      ipcRenderer.invoke(IPC.mayaGuide, request) as Promise<MayaAnswerResult>,
    cancelGuide: () => ipcRenderer.invoke(IPC.mayaGuideCancel),
    onDelta: (callback: (delta: string) => void) => subscribe(IPC.mayaDelta, callback),
    onShow: (callback: () => void) => subscribe(IPC.mayaShow, callback),
    selectProject: (root: string | null, roots: string[]) =>
      ipcRenderer.invoke(IPC.mayaSelectProject, root, roots) as Promise<MayaSessionStatus | null>,
    chooseSession: (selection: number, sessionId: string) =>
      ipcRenderer.invoke(IPC.mayaChooseSession, selection, sessionId) as Promise<MayaSessionStatus | null>,
    liveState: (root?: string | null) =>
      ipcRenderer.invoke(IPC.mayaLiveStateGet, root ?? null) as Promise<MayaLiveState | null>,
    onLiveState: (callback: (state: MayaLiveState) => void) =>
      subscribe(IPC.mayaLiveState, callback),
    onArchiveChanged: (callback: (enabled: boolean) => void) =>
      subscribe(IPC.mayaArchiveChanged, callback),
    refreshArchitect: (root?: string | null) =>
      ipcRenderer.invoke(IPC.mayaArchitectRefresh, root ?? null) as Promise<MayaLiveState | null>,
    memoryCheckpoint: (root?: string | null) =>
      ipcRenderer.invoke(IPC.mayaMemoryCheckpoint, root ?? null) as Promise<MayaLiveState | null>,
    publishSurface: (snapshot: MayaSurfaceSnapshot) => ipcRenderer.send(IPC.mayaSurface, snapshot)
  },
  mayaAnswers: {
    state: () => ipcRenderer.invoke(IPC.mayaAnswersStateGet) as Promise<MayaAnswersState | null>,
    publish: (state: MayaAnswersState) => ipcRenderer.send(IPC.mayaAnswersPublish, state),
    onState: (callback: (state: MayaAnswersState) => void) =>
      subscribe(IPC.mayaAnswersState, callback),
    command: (command: MayaAnswersCommand) => ipcRenderer.send(IPC.mayaAnswersCommand, command),
    onCommand: (callback: (command: MayaAnswersCommand) => void) =>
      subscribe(IPC.mayaAnswersCommand, callback),
    toggleExpand: () =>
      ipcRenderer.invoke(IPC.mayaAnswersToggleExpand) as Promise<MayaAnswersExpandResult | null>
  },
  sessionMemory: {
    get: () => ipcRenderer.invoke(IPC.sessionMemoryGet) as Promise<boolean>,
    set: (enabled: boolean) => ipcRenderer.invoke(IPC.sessionMemorySet, enabled) as Promise<boolean>,
    onChanged: (callback: (enabled: boolean) => void) =>
      subscribe(IPC.sessionMemoryChanged, callback)
  },
  interviewAssistant: {
    get: () => ipcRenderer.invoke(IPC.interviewAssistantGet) as Promise<boolean>,
    set: (enabled: boolean) =>
      ipcRenderer.invoke(IPC.interviewAssistantSet, enabled) as Promise<boolean>,
    onChanged: (callback: (enabled: boolean) => void) =>
      subscribe(IPC.interviewAssistantChanged, callback)
  },
  toggleMaximize: () => ipcRenderer.invoke(IPC.windowToggleMaximize) as Promise<boolean>,
  resizeOverlay: (size: { width?: number; height?: number; reset?: boolean }) =>
    ipcRenderer.invoke(IPC.windowResizeOverlay, size) as Promise<{
      x: number
      y: number
      width: number
      height: number
    } | null>,
  onMaximized: (callback: (maximized: boolean) => void) =>
    subscribe(IPC.windowMaximized, callback),
  appVersion: () => ipcRenderer.invoke(IPC.appVersion) as Promise<string>,
  licenseStatus: () => ipcRenderer.invoke(IPC.licenseStatus) as Promise<LicenseStatus>,
  activateLicense: (key: string) =>
    ipcRenderer.invoke(IPC.licenseActivate, key) as Promise<LicenseActivation>,
  updateStatus: () => ipcRenderer.invoke(IPC.updateStatus) as Promise<UpdateStatus>,
  checkForUpdates: () => ipcRenderer.invoke(IPC.updateCheck) as Promise<UpdateStatus>,
  installUpdate: () => ipcRenderer.invoke(IPC.updateInstall) as Promise<UpdateStatus>,
  onUpdateStatus: (callback: (status: UpdateStatus) => void) =>
    subscribe(IPC.updateEvent, callback),
  openInIde: (code: string) => ipcRenderer.invoke(IPC.ideOpen, code),
  ideQuery: (code: string, mode: Mode, selected: boolean) =>
    ipcRenderer.invoke(IPC.ideQuery, code, mode, selected),
  editorSync: (snapshot: EditorSnapshot) => ipcRenderer.invoke(IPC.editorSync, snapshot),
  editorContext: () => ipcRenderer.invoke(IPC.editorGet) as Promise<EditorSnapshot | null>,
  replaceSelection: (code: string) =>
    ipcRenderer.invoke(IPC.ideReplace, code) as Promise<{ ok: boolean; reason?: string }>,
  setMode: (mode: Mode) => ipcRenderer.invoke(IPC.uiMode, mode),
  toggleClickThrough: () => ipcRenderer.invoke(IPC.windowToggleIgnoreMouse) as Promise<boolean>,
  copy: (text: string) => ipcRenderer.invoke(IPC.clipboardWrite, text),
  readClipboard: () => ipcRenderer.invoke(IPC.clipboardRead) as Promise<string>,
  runPython: (code: string) => ipcRenderer.invoke(IPC.pythonRun, code) as Promise<PythonResult>,
  restartPython: () => ipcRenderer.invoke(IPC.pythonRestart),
  openLogs: () => ipcRenderer.invoke(IPC.logsOpen) as Promise<string>,
  completePython: (expr: string) =>
    ipcRenderer.invoke(IPC.pythonComplete, expr) as Promise<string[]>,
  aiComplete: (prefix: string) => ipcRenderer.invoke(IPC.aiComplete, prefix) as Promise<string>,
  terminal: {
    start: (cwd: string | null) =>
      ipcRenderer.invoke(IPC.terminalStart, cwd) as Promise<TerminalSessionInfo>,
    write: (id: string, data: string) => {
      ipcRenderer.send(IPC.terminalWrite, id, data)
    },
    resize: (id: string, cols: number, rows: number) => {
      ipcRenderer.send(IPC.terminalResize, id, cols, rows)
    },
    kill: (id: string) => ipcRenderer.invoke(IPC.terminalKill, id),
    onData: (callback: (id: string, data: string) => void) =>
      subscribe(IPC.terminalData, callback),
    onExit: (callback: (id: string, exit: TerminalExit) => void) =>
      subscribe(IPC.terminalExit, callback)
  },
  openFile: () => ipcRenderer.invoke(IPC.fileOpen) as Promise<OpenedFile | null>,
  readFile: (path: string) => ipcRenderer.invoke(IPC.fileRead, path) as Promise<OpenedFile | null>,
  dataTablePage: (request: DataTablePageRequest) =>
    ipcRenderer.invoke(IPC.dataTablePage, request) as Promise<DataTablePage>,
  readFileBase64: (path: string) =>
    ipcRenderer.invoke(IPC.fileReadBase64, path) as Promise<{ path: string; name: string; base64: string; size: number } | null>,
  openFolder: () => ipcRenderer.invoke(IPC.projectOpen) as Promise<ProjectTree | null>,
  scanProject: (path: string) =>
    ipcRenderer.invoke(IPC.projectScan, path) as Promise<ProjectTree | null>,
  createProject: (request: ProjectCreateRequest) =>
    ipcRenderer.invoke(IPC.projectCreate, request) as Promise<ProjectCreateResult>,
  projectDefaultDir: () => ipcRenderer.invoke(IPC.projectDefaultDir) as Promise<string>,
  saveFile: (path: string | null, content: string, suggestedName: string) =>
    ipcRenderer.invoke(IPC.fileSave, path, content, suggestedName) as Promise<SavedFile | null>,
  dockerStatus: () => ipcRenderer.invoke(IPC.dockerStatus) as Promise<DockerStatus>,
  wslStatus: () => ipcRenderer.invoke(IPC.wslStatus) as Promise<WslStatus>,
  transcribe: (samples: Float32Array) =>
    ipcRenderer.invoke(IPC.sttTranscribe, samples) as Promise<SttResult>,
  sttStatus: () => ipcRenderer.invoke(IPC.sttStatus) as Promise<SttStatus>,
  cloud: {
    listRepos: (provider: CloudProvider, search: string) =>
      ipcRenderer.invoke(IPC.cloudRepos, provider, search) as Promise<CloudRepo[]>,
    cloneRepo: (provider: CloudProvider, repoUrl: string, parentDir: string) =>
      ipcRenderer.invoke(IPC.cloudClone, provider, repoUrl, parentDir) as Promise<CloudCloneResult>,
    createRepo: (provider: CloudProvider, name: string, isPrivate: boolean) =>
      ipcRenderer.invoke(IPC.cloudCreateRepo, provider, name, isPrivate) as Promise<CloudRepo>,
    createRepoFromFolder: (
      root: string,
      provider: CloudProvider,
      name: string,
      isPrivate: boolean
    ) =>
      ipcRenderer.invoke(
        IPC.cloudCreateRepoFromFolder,
        root,
        provider,
        name,
        isPrivate
      ) as Promise<CloudPublishResult>,
    pickDirectory: () => ipcRenderer.invoke(IPC.cloudPickDir) as Promise<string | null>,
    defaultDirectory: () => ipcRenderer.invoke(IPC.cloudDefaultDir) as Promise<string>,
    openUrl: (url: string) => ipcRenderer.invoke(IPC.cloudOpenUrl, url)
  },
  git: {
    status: (root: string) => ipcRenderer.invoke(IPC.gitStatus, root) as Promise<GitStatusInfo>,
    commit: (root: string, message: string) =>
      ipcRenderer.invoke(IPC.gitCommit, root, message) as Promise<GitActionResult>,
    push: (root: string) => ipcRenderer.invoke(IPC.gitPush, root) as Promise<GitActionResult>,
    pull: (root: string) => ipcRenderer.invoke(IPC.gitPull, root) as Promise<GitActionResult>,
    createBranch: (root: string, name: string) =>
      ipcRenderer.invoke(IPC.gitCreateBranch, root, name) as Promise<GitActionResult>,
    checkout: (root: string, name: string) =>
      ipcRenderer.invoke(IPC.gitCheckout, root, name) as Promise<GitActionResult>,
    merge: (root: string, branch: string) =>
      ipcRenderer.invoke(IPC.gitMerge, root, branch) as Promise<GitActionResult>,
    rebase: (root: string, branch: string) =>
      ipcRenderer.invoke(IPC.gitRebase, root, branch) as Promise<GitActionResult>,
    createPullRequest: (root: string, title: string, base: string) =>
      ipcRenderer.invoke(IPC.gitCreatePr, root, title, base) as Promise<PullRequestResult>
  },
  phone: {
    status: () => ipcRenderer.invoke(IPC.phoneStatus) as Promise<PhoneStatus>,
    pairing: () => ipcRenderer.invoke(IPC.phonePairing) as Promise<PhonePairing>
  },
  settings: {
    status: () => ipcRenderer.invoke(IPC.settingsStatus) as Promise<SettingsStatus>,
    saveKey: (key: string) => ipcRenderer.invoke(IPC.settingsSaveKey, key) as Promise<SaveResult>,
    saveProvider: (provider: Provider) =>
      ipcRenderer.invoke(IPC.settingsSaveProvider, provider) as Promise<SaveResult>,
    saveSecondaryProvider: (provider: Provider | null) =>
      ipcRenderer.invoke(IPC.settingsSaveSecondaryProvider, provider) as Promise<SaveResult>,
    saveModel: (model: string, provider: Provider) =>
      ipcRenderer.invoke(IPC.settingsSaveModel, model, provider) as Promise<SaveResult>,
    saveGroqKey: (key: string) =>
      ipcRenderer.invoke(IPC.settingsSaveGroqKey, key) as Promise<SaveResult>,
    saveOpenRouterKey: (key: string) =>
      ipcRenderer.invoke(IPC.settingsSaveOpenRouterKey, key) as Promise<SaveResult>,
    saveOpenRouterModel: (model: string) =>
      ipcRenderer.invoke(IPC.settingsSaveOpenRouterModel, model) as Promise<SaveResult>,
    listOpenRouterModels: () =>
      ipcRenderer.invoke(IPC.settingsListOpenRouterModels) as Promise<OpenRouterModelListResult>,
    saveOpenCodeKey: (key: string) =>
      ipcRenderer.invoke(IPC.settingsSaveOpenCodeKey, key) as Promise<SaveResult>,
    saveGeminiKey: (key: string) =>
      ipcRenderer.invoke(IPC.settingsSaveGeminiKey, key) as Promise<SaveResult>,
    saveOpenAiKey: (key: string) =>
      ipcRenderer.invoke(IPC.settingsSaveOpenAiKey, key) as Promise<SaveResult>,
    saveVertexCreds: (json: string, project: string, location: string) =>
      ipcRenderer.invoke(IPC.settingsSaveVertexCreds, json, project, location) as Promise<SaveResult>,
    saveBedrockCreds: (accessKeyId: string, secretAccessKey: string, sessionToken: string, region: string) =>
      ipcRenderer.invoke(
        IPC.settingsSaveBedrockCreds,
        accessKeyId,
        secretAccessKey,
        sessionToken,
        region
      ) as Promise<SaveResult>,
    loadHooks: () => ipcRenderer.invoke(IPC.hooksLoad) as Promise<HookDef[]>,
    saveHooks: (json: string) =>
      ipcRenderer.invoke(IPC.hooksSave, json) as Promise<HooksSaveResult>,
    savePrivacyShield: (enabled: boolean) =>
      ipcRenderer.invoke(IPC.settingsSavePrivacyShield, enabled) as Promise<SaveResult>,
    saveUrlAllowlist: (entries: string[]) =>
      ipcRenderer.invoke(IPC.settingsSaveUrlAllowlist, entries) as Promise<SaveResult>,
    saveOtelEndpoint: (endpoint: string) =>
      ipcRenderer.invoke(IPC.settingsSaveOtelEndpoint, endpoint) as Promise<SaveResult>,
    saveLocalBaseUrl: (url: string) =>
      ipcRenderer.invoke(IPC.settingsSaveLocalBaseUrl, url) as Promise<SaveResult>,
    savePermissionPreset: (preset: PermissionPreset) =>
      ipcRenderer.invoke(IPC.settingsSavePermissionPreset, preset) as Promise<SaveResult>,
    exportDiagnostics: (includeLogs = true) =>
      ipcRenderer.invoke(IPC.diagnosticsExport, includeLogs) as Promise<{ path: string | null; bytes: number; canceled?: boolean }>,
    listMcpServers: () => ipcRenderer.invoke(IPC.settingsMcpList) as Promise<McpServerView[]>,
    saveMcpServers: (servers: McpServerConfig[]) =>
      ipcRenderer.invoke(IPC.settingsMcpSave, servers) as Promise<McpSaveResult>,
    saveGithubToken: (key: string) =>
      ipcRenderer.invoke(IPC.settingsSaveGithubToken, key) as Promise<SaveResult>,
    saveGitlabToken: (key: string) =>
      ipcRenderer.invoke(IPC.settingsSaveGitlabToken, key) as Promise<SaveResult>,
    saveGithubEnterpriseUrl: (url: string) =>
      ipcRenderer.invoke(IPC.settingsSaveGithubEnterpriseUrl, url) as Promise<SaveResult>,
    saveGithubEnterpriseToken: (key: string) =>
      ipcRenderer.invoke(IPC.settingsSaveGithubEnterpriseToken, key) as Promise<SaveResult>,
    saveGitlabEnterpriseUrl: (url: string) =>
      ipcRenderer.invoke(IPC.settingsSaveGitlabEnterpriseUrl, url) as Promise<SaveResult>,
    saveGitlabEnterpriseToken: (key: string) =>
      ipcRenderer.invoke(IPC.settingsSaveGitlabEnterpriseToken, key) as Promise<SaveResult>,
    saveMayaPgHistory: (enabled: boolean) =>
      ipcRenderer.invoke(IPC.settingsMayaPgHistory, enabled) as Promise<SaveResult>,
    savePgUrl: (url: string) =>
      ipcRenderer.invoke(IPC.settingsSavePgUrl, url) as Promise<SaveResult>,
    saveRuntime: (runtime: RuntimeKind, distro: string) =>
      ipcRenderer.invoke(IPC.settingsSaveRuntime, runtime, distro) as Promise<SaveResult>,
    saveTeamLead: (enabled: boolean) =>
      ipcRenderer.invoke(IPC.settingsSaveTeamLead, enabled) as Promise<SaveResult>,
    listModels: (provider: Provider, refresh = false) =>
      ipcRenderer.invoke(IPC.settingsListModels, provider, refresh) as Promise<ModelListResult>
  },
  harness: {
    run: (options?: { provider?: Provider; model?: string | null; tasks?: HarnessTaskInput[] }) =>
      ipcRenderer.invoke(IPC.harnessRun, options) as Promise<HarnessSummary>
  },
  transcript: {
    load: () => ipcRenderer.invoke(IPC.transcriptLoad) as Promise<TranscriptState>,
    append: (input: TranscriptAppendInput) =>
      ipcRenderer.invoke(IPC.transcriptAppend, input) as Promise<TranscriptEntry>,
    markAnswered: (id: number) =>
      ipcRenderer.invoke(IPC.transcriptMarkAnswered, id) as Promise<TranscriptEntry | null>,
    openFile: () => ipcRenderer.invoke(IPC.transcriptOpen),
    onEntry: (callback: (entry: TranscriptEntry) => void) =>
      subscribe(IPC.transcriptEntry, callback),
    onUpdated: (callback: (entry: TranscriptEntry) => void) =>
      subscribe(IPC.transcriptUpdated, callback)
  },
  mcpApp: {
    request: (appId: string, method: string, params?: unknown) =>
      ipcRenderer.invoke(IPC.mcpAppRequest, appId, method, params)
  },
  chat: {
    send: (text: string, context: ChatContext) => ipcRenderer.invoke(IPC.chatSend, text, context),
    pickAttachment: (root: string | null) =>
      ipcRenderer.invoke(IPC.chatPickAttachment, root) as Promise<ChatAttachment[]>,
    cancel: () => ipcRenderer.invoke(IPC.chatCancel),
    reset: () => ipcRenderer.invoke(IPC.chatReset),
    undo: () => ipcRenderer.invoke(IPC.chatUndo) as Promise<ChatUndoResult>,
    approve: (id: string, allow: boolean) => ipcRenderer.invoke(IPC.chatApprove, id, allow),
    restore: (messages: Array<{ role: 'user' | 'assistant'; content: string }>) =>
      ipcRenderer.invoke(IPC.chatRestore, messages),
    onDelta: (callback: (text: string) => void) => subscribe(IPC.chatDelta, callback),
    onTool: (callback: (event: ChatToolEvent) => void) => subscribe(IPC.chatTool, callback),
    onApproval: (callback: (request: ChatApprovalRequest) => void) =>
      subscribe(IPC.chatApproval, callback),
    onDone: (callback: (info: { aborted: boolean }) => void) => subscribe(IPC.chatDone, callback),
    onError: (callback: (message: string) => void) => subscribe(IPC.chatError, callback),
    onUsage: (callback: (usage: ChatUsageInfo) => void) => subscribe(IPC.chatUsage, callback)
  },
  browser: {
    snapshot: () => ipcRenderer.invoke(IPC.browserSnapshot),
    tabNew: (url?: string) => ipcRenderer.invoke(IPC.browserTabNew, url),
    tabClose: (id: string) => ipcRenderer.invoke(IPC.browserTabClose, id),
    tabActivate: (id: string) => ipcRenderer.invoke(IPC.browserTabActivate, id),
    navigate: (url: string) => ipcRenderer.invoke(IPC.browserNavigate, url),
    back: () => ipcRenderer.invoke(IPC.browserBack),
    forward: () => ipcRenderer.invoke(IPC.browserForward),
    reload: (hard?: boolean) => ipcRenderer.invoke(IPC.browserReload, hard === true),
    stop: () => ipcRenderer.invoke(IPC.browserStop),
    setBounds: (bounds: { x: number; y: number; width: number; height: number; visible: boolean }) =>
      ipcRenderer.invoke(IPC.browserSetBounds, bounds),
    find: (text: string, forward?: boolean, findNext?: boolean) =>
      ipcRenderer.invoke(IPC.browserFind, text, { forward, findNext }),
    stopFind: () => ipcRenderer.invoke(IPC.browserFindStop),
    setMuted: (muted: boolean) => ipcRenderer.invoke(IPC.browserSetMuted, muted),
    setZoom: (factor: number) => ipcRenderer.invoke(IPC.browserSetZoom, factor),
    history: () => ipcRenderer.invoke(IPC.browserHistory),
    clearHistory: () => ipcRenderer.invoke(IPC.browserHistoryClear),
    downloads: () => ipcRenderer.invoke(IPC.browserDownloads),
    clearDownloads: () => ipcRenderer.invoke(IPC.browserDownloadsClear),
    revealDownload: (id: string) => ipcRenderer.invoke(IPC.browserDownloadReveal, id),
    cookies: (url: string) => ipcRenderer.invoke(IPC.browserCookies, url),
    clearCookies: (url?: string) => ipcRenderer.invoke(IPC.browserClearCookies, url),
    clearCache: () => ipcRenderer.invoke(IPC.browserClearCache),
    saveRules: (rules: { allow: string[]; deny: string[] }) =>
      ipcRenderer.invoke(IPC.browserRulesSave, rules),
    recordingStart: (root?: string | null) => ipcRenderer.invoke(IPC.browserRecordingStart, root ?? null),
    recordingStop: () => ipcRenderer.invoke(IPC.browserRecordingStop),
    recordings: () => ipcRenderer.invoke(IPC.browserRecordings),
    recordingGet: (id: string) => ipcRenderer.invoke(IPC.browserRecordingGet, id),
    recordingSetRequirements: (id: string, requirements: string[]) =>
      ipcRenderer.invoke(IPC.browserRecordingSetRequirements, id, requirements),
    recordingReveal: (id: string) => ipcRenderer.invoke(IPC.browserRecordingReveal, id),
    recordingDelete: (id: string) => ipcRenderer.invoke(IPC.browserRecordingDelete, id),
    onEvent: (callback: (event: BrowserEvent) => void) => subscribe(IPC.browserEvent, callback)
  },
  conversations: {
    list: (root?: string | null) => ipcRenderer.invoke(IPC.convList, root ?? null),
    get: (id: string) => ipcRenderer.invoke(IPC.convGet, id),
    save: (input: {
      id?: string | null
      title?: string
      entries: unknown[]
      projectRoot?: string | null
    }) => ipcRenderer.invoke(IPC.convSave, input),
    fork: (id: string | null, entries?: unknown[], projectRoot?: string | null) =>
      ipcRenderer.invoke(IPC.convFork, id, entries, projectRoot ?? null),
    delete: (id: string) => ipcRenderer.invoke(IPC.convDelete, id),
    active: (root?: string | null) => ipcRenderer.invoke(IPC.convActive, root ?? null),
    setActive: (id: string | null, root?: string | null) =>
      ipcRenderer.invoke(IPC.convSetActive, id, root ?? null)
  },
  runs: {
    create: (request: RunCreateRequest) =>
      ipcRenderer.invoke(IPC.runsCreate, request) as Promise<RunInfo>,
    list: () => ipcRenderer.invoke(IPC.runsList) as Promise<RunInfo[]>,
    cancel: (id: string) => ipcRenderer.invoke(IPC.runsCancel, id),
    pause: (id: string) => ipcRenderer.invoke(IPC.runsPause, id),
    resume: (id: string) => ipcRenderer.invoke(IPC.runsResume, id),
    steer: (id: string, text: string) =>
      ipcRenderer.invoke(IPC.runsSteer, id, text) as Promise<RunInfo>,
    approve: (id: string, approvalId: string, allow: boolean) =>
      ipcRenderer.invoke(IPC.runsApprove, id, approvalId, allow),
    diff: (id: string) => ipcRenderer.invoke(IPC.runsDiff, id) as Promise<RunDiff>,
    merge: (id: string) => ipcRenderer.invoke(IPC.runsMerge, id) as Promise<RunInfo>,
    discard: (id: string) => ipcRenderer.invoke(IPC.runsDiscard, id),
    remove: (id: string) => ipcRenderer.invoke(IPC.runsRemove, id),
    verify: (id: string) => ipcRenderer.invoke(IPC.runsVerify, id) as Promise<RunInfo>,
    verifyImage: (id: string, name: string) =>
      ipcRenderer.invoke(IPC.runsVerifyImage, id, name) as Promise<string | null>,
    onEvent: (callback: (event: RunEvent) => void) => subscribe(IPC.runsEvent, callback)
  },
  qa: {
    start: (root: string) => ipcRenderer.invoke(IPC.qaStart, root) as Promise<QaRun>,
    list: () => ipcRenderer.invoke(IPC.qaList) as Promise<QaRun[]>,
    cancel: (id: string) => ipcRenderer.invoke(IPC.qaCancel, id) as Promise<QaRun | null>,
    fixHandoff: (id: string) => ipcRenderer.invoke(IPC.qaFix, id) as Promise<QaRun>,
    image: (id: string, name: string) =>
      ipcRenderer.invoke(IPC.qaImage, id, name) as Promise<string | null>,
    onEvent: (callback: (event: QaEvent) => void) => subscribe(IPC.qaEvent, callback)
  },
  acceptance: {
    matrix: (root?: string | null) =>
      ipcRenderer.invoke(IPC.acceptanceMatrix, root ?? null) as Promise<AcceptanceMatrix>,
    exportPdf: (root?: string | null) =>
      ipcRenderer.invoke(IPC.acceptanceExportPdf, root ?? null) as Promise<SavedFile | null>
  },
  codeGraph: {
    build: (root: string) => ipcRenderer.invoke(IPC.codeGraphBuild, root) as Promise<CodeGraph>
  },
  knowledgeBundle: {
    export: (root: string) =>
      ipcRenderer.invoke(IPC.knowledgeBundleExport, root) as Promise<SavedFile | null>
  },
  eval: {
    runInterview: (maxQuestions?: number, root?: string | null) =>
      ipcRenderer.invoke(
        IPC.evalInterviewRun,
        maxQuestions,
        root ?? null
      ) as Promise<EvalReport>,
    cancelInterview: () => ipcRenderer.invoke(IPC.evalInterviewCancel) as Promise<void>,
    onInterviewProgress: (callback: (progress: EvalProgress) => void) =>
      subscribe(IPC.evalInterviewProgress, callback)
  },
  audio: {
    linuxStart: () => ipcRenderer.invoke(IPC.audioLinuxStart) as Promise<void>,
    linuxStop: () => ipcRenderer.invoke(IPC.audioLinuxStop) as Promise<void>,
    onLinuxLevel: (callback: (level: number) => void) =>
      subscribe(IPC.audioLinuxLevel, callback),
    onLinuxSegment: (callback: (samples: Float32Array) => void) =>
      subscribe(IPC.audioLinuxSegment, callback),
    onLinuxError: (callback: (message: string) => void) =>
      subscribe(IPC.audioLinuxError, callback),
    onLinuxEnded: (callback: () => void) => subscribe(IPC.audioLinuxEnded, callback)
  },
  tracker: {
    origin: (root: string) => ipcRenderer.invoke(IPC.trackerOrigin, root),
    issue: (root: string, origin: string, number: number) => ipcRenderer.invoke(IPC.trackerIssue, root, origin, number),
    suggest: (root: string, page: boolean, title: string, details: string) => ipcRenderer.invoke(IPC.trackerSuggest, root, page, title, details),
    create: (root: string, draft: import('../shared/types').WorkDraft) => ipcRenderer.invoke(IPC.trackerCreate, root, draft),
    status: (root: string) => ipcRenderer.invoke(IPC.trackerStatus, root),
    connect: (root: string, login: { site: string; email: string; token: string } | null) => ipcRenderer.invoke(IPC.trackerConnect, root, login),
    tasks: (root: string, cursor?: string, issue?: string) => ipcRenderer.invoke(IPC.trackerTasks, root, cursor, issue),
    link: (root: string, site: string, issue: string, pageId: string) => ipcRenderer.invoke(IPC.trackerLink, root, site, issue, pageId),
    transitions: (root: string, key: string) => ipcRenderer.invoke(IPC.trackerTransitions, root, key),
    post: (root: string, update: import('../shared/types').TrackerPost) => ipcRenderer.invoke(IPC.trackerPost, root, update)
  },
  plans: {
    history: (root: string) => ipcRenderer.invoke(IPC.plansHistory, root) as Promise<PlanHistory>,
    discover: (root: string, goal: string, mode: import('../shared/mayaTeam').TeamMode) =>
      ipcRenderer.invoke(IPC.plansDiscover, root, goal, mode),
    prepareTeam: (root: string, id: string, answers: string[], parentId?: string) =>
      ipcRenderer.invoke(IPC.plansPrepareTeam, root, id, answers, parentId),
    decideTeam: (root: string, id: string, approved: boolean) =>
      ipcRenderer.invoke(IPC.plansDecideTeam, root, id, approved),
    prepare: (root: string, goal: string, parentId?: string) =>
      ipcRenderer.invoke(IPC.plansPrepare, root, goal, parentId) as Promise<PlanVersion>,
    revise: (root: string, id: string, changes: PlanTaskEdit[]) =>
      ipcRenderer.invoke(IPC.plansRevise, root, id, changes) as Promise<PlanVersion>,
    publish: (root: string, id: string) => ipcRenderer.invoke(IPC.plansPublish, root, id) as Promise<PlanVersion>,
    build: (root: string, id: string) => ipcRenderer.invoke(IPC.plansBuild, root, id) as Promise<PlanInfo>,
    integrate: (root: string, id: string) => ipcRenderer.invoke(IPC.plansIntegrate, root, id) as Promise<PlanInfo>,
    hold: (root: string, id: string, hold: boolean) => ipcRenderer.invoke(IPC.plansHold, root, id, hold) as Promise<PlanInfo>,
    reviewUx: (root: string, id: string, sha: string, approved: boolean) =>
      ipcRenderer.invoke(IPC.plansReviewUx, root, id, sha, approved) as Promise<PlanInfo>,
    status: () => ipcRenderer.invoke(IPC.plansStatus) as Promise<PlanStoreStatus>,
    list: () => ipcRenderer.invoke(IPC.plansList) as Promise<PlanInfo[]>,
    create: (request: PlanCreateRequest) =>
      ipcRenderer.invoke(IPC.plansCreate, request) as Promise<PlanInfo>,
    approve: (id: string) => ipcRenderer.invoke(IPC.plansApprove, id) as Promise<PlanInfo>,
    resume: (id: string) => ipcRenderer.invoke(IPC.plansResume, id) as Promise<PlanInfo>,
    cancel: (id: string) => ipcRenderer.invoke(IPC.plansCancel, id) as Promise<PlanInfo>,
    merge: (id: string) => ipcRenderer.invoke(IPC.plansMerge, id) as Promise<PlanInfo>,
    validate: (id: string) => ipcRenderer.invoke(IPC.plansValidate, id) as Promise<PlanValidation>,
    remove: (id: string) => ipcRenderer.invoke(IPC.plansRemove, id),
    setStepOptions: (request: PlanStepOptionsRequest) =>
      ipcRenderer.invoke(IPC.plansSetStepOptions, request) as Promise<PlanInfo>,
    onEvent: (callback: (event: PlanEvent) => void) => subscribe(IPC.plansEvent, callback)
  },
  subagents: {
    list: () => ipcRenderer.invoke(IPC.subagentsList) as Promise<SubagentDef[]>,
    save: (input: SubagentInputPayload) =>
      ipcRenderer.invoke(IPC.subagentsSave, input) as Promise<SubagentDef[]>,
    remove: (id: string) => ipcRenderer.invoke(IPC.subagentsRemove, id) as Promise<SubagentDef[]>
  },
  workflows: {
    snapshot: () => ipcRenderer.invoke(IPC.workflowsList) as Promise<WorkflowsSnapshot>,
    save: (input: WorkflowSaveInput) =>
      ipcRenderer.invoke(IPC.workflowsSave, input) as Promise<WorkflowsSnapshot>,
    remove: (id: string) => ipcRenderer.invoke(IPC.workflowsRemove, id) as Promise<WorkflowsSnapshot>,
    run: (id: string) => ipcRenderer.invoke(IPC.workflowsRun, id) as Promise<WorkflowsSnapshot>,
    cancelRun: (id: string) =>
      ipcRenderer.invoke(IPC.workflowsCancelRun, id) as Promise<WorkflowsSnapshot>,
    onEvent: (callback: (snapshot: WorkflowsSnapshot) => void) =>
      subscribe(IPC.workflowsEvent, callback)
  },
  automations: {
    list: () => ipcRenderer.invoke(IPC.automationsList) as Promise<AutomationRecord[]>,
    save: (input: AutomationSaveInput) =>
      ipcRenderer.invoke(IPC.automationsSave, input) as Promise<AutomationRecord[]>,
    remove: (id: string) => ipcRenderer.invoke(IPC.automationsRemove, id) as Promise<AutomationRecord[]>,
    setEnabled: (id: string, enabled: boolean) =>
      ipcRenderer.invoke(IPC.automationsSetEnabled, id, enabled) as Promise<AutomationRecord[]>,
    runNow: (id: string) => ipcRenderer.invoke(IPC.automationsRunNow, id) as Promise<AutomationRecord[]>,
    onEvent: (callback: (list: AutomationRecord[]) => void) =>
      subscribe(IPC.automationsEvent, callback)
  },
  plugins: {
    catalog: () => ipcRenderer.invoke(IPC.pluginsCatalog) as Promise<PluginCatalogResult>,
    refresh: (url: string) => ipcRenderer.invoke(IPC.pluginsRefresh, url) as Promise<PluginCatalogResult>,
    install: (manifest: unknown) =>
      ipcRenderer.invoke(IPC.pluginsInstall, manifest) as Promise<PluginCatalogResult['installed']>,
    uninstall: (id: string) =>
      ipcRenderer.invoke(IPC.pluginsUninstall, id) as Promise<PluginCatalogResult['installed']>,
    setEnabled: (id: string, enabled: boolean) =>
      ipcRenderer.invoke(IPC.pluginsSetEnabled, id, enabled) as Promise<PluginCatalogResult['installed']>
  },
  remote: {
    list: () => ipcRenderer.invoke(IPC.remoteList) as Promise<RemoteHostRecord[]>,
    save: (input: RemoteHostSaveInput) =>
      ipcRenderer.invoke(IPC.remoteSave, input) as Promise<RemoteHostRecord[]>,
    remove: (id: string) => ipcRenderer.invoke(IPC.remoteRemove, id) as Promise<RemoteHostRecord[]>,
    test: (id: string) => ipcRenderer.invoke(IPC.remoteTest, id) as Promise<RemoteCommandResult>,
    browse: (id: string, path?: string) =>
      ipcRenderer.invoke(IPC.remoteBrowse, id, path) as Promise<RemoteBrowseResult>,
    run: (id: string, command: string) =>
      ipcRenderer.invoke(IPC.remoteRun, id, command) as Promise<RemoteCommandResult>
  },
  cloudAgents: {
    status: () => ipcRenderer.invoke(IPC.cloudAgentsStatus) as Promise<CloudAgentConnection>,
    save: (input: CloudAgentConnectionInput) =>
      ipcRenderer.invoke(IPC.cloudAgentsSave, input) as Promise<CloudAgentConnection>,
    test: (input?: CloudAgentConnectionInput) =>
      ipcRenderer.invoke(IPC.cloudAgentsTest, input) as Promise<CloudAgentTestResult>,
    snapshot: () => ipcRenderer.invoke(IPC.cloudAgentsSnapshot) as Promise<CloudAgentSnapshot>,
    create: (input: CloudAgentJobInput) =>
      ipcRenderer.invoke(IPC.cloudAgentsCreate, input) as Promise<CloudAgentJob>,
    cancel: (id: string) => ipcRenderer.invoke(IPC.cloudAgentsCancel, id) as Promise<CloudAgentJob>,
    remove: (id: string) => ipcRenderer.invoke(IPC.cloudAgentsRemove, id) as Promise<void>
  },
  demo: {
    detect: (root: string) => ipcRenderer.invoke(IPC.demoDetect, root) as Promise<DemoRecipe | null>,
    start: (request: DemoStartRequest) =>
      ipcRenderer.invoke(IPC.demoStart, request) as Promise<DemoStatus>,
    stop: () => ipcRenderer.invoke(IPC.demoStop) as Promise<DemoStatus>,
    status: () => ipcRenderer.invoke(IPC.demoStatus) as Promise<DemoStatus>,
    exportBundle: (root: string) =>
      ipcRenderer.invoke(IPC.demoExport, root) as Promise<SavedFile | null>,
    openUrl: (url: string) => ipcRenderer.invoke(IPC.demoOpen, url),
    onEvent: (callback: (event: DemoEvent) => void) => subscribe(IPC.demoEvent, callback)
  },
  collab: {
    status: () => ipcRenderer.invoke(IPC.collabStatus) as Promise<CollabState>,
    projects: () => ipcRenderer.invoke(IPC.collabProjects) as Promise<ProjectTree[]>,
    roots: () => ipcRenderer.invoke(IPC.collabKnownRoots) as Promise<string[]>,
    startShare: (roots: string[]) =>
      ipcRenderer.invoke(IPC.collabStart, roots) as Promise<CollabActionResult>,
    syncRoots: (roots: string[]) => ipcRenderer.send(IPC.collabRoots, roots),
    stopShare: () => ipcRenderer.invoke(IPC.collabStop) as Promise<CollabActionResult>,
    join: (invite: string, name: string) =>
      ipcRenderer.invoke(IPC.collabJoin, invite, name) as Promise<CollabActionResult>,
    leave: () => ipcRenderer.invoke(IPC.collabLeave) as Promise<CollabActionResult>,
    downloadZip: () => ipcRenderer.invoke(IPC.collabDownloadZip) as Promise<SavedFile | null>,
    onUpdate: (callback: (update: CollabUpdate) => void) => subscribe(IPC.collabUpdate, callback),
    onZipProgress: (callback: (progress: CollabZipProgress) => void) =>
      subscribe(IPC.collabZipProgress, callback)
  },
  meet: {
    join: (audio: boolean, muted: boolean, speaker?: boolean) =>
      ipcRenderer.invoke(IPC.meetJoin, { audio, muted, speaker: speaker === true }) as Promise<void>,
    leave: () => ipcRenderer.invoke(IPC.meetLeave) as Promise<void>,
    updateState: (state: MeetStateUpdate) => ipcRenderer.send(IPC.meetState, state),
    signal: (to: string, data: MeetSignalPayload) => ipcRenderer.send(IPC.meetSignal, to, data),
    chat: (text: string) => ipcRenderer.send(IPC.meetChat, text),
    controlRequest: () => ipcRenderer.send(IPC.meetControlRequest),
    controlRelease: () => ipcRenderer.send(IPC.meetControlRelease),
    controlAllow: (guestId: string) => ipcRenderer.send(IPC.meetControlAllow, guestId),
    controlDeny: (guestId: string) => ipcRenderer.send(IPC.meetControlDeny, guestId),
    input: (event: MeetInputEvent) => ipcRenderer.send(IPC.meetInput, event),
    sources: () => ipcRenderer.invoke(IPC.meetSources) as Promise<MeetSource[]>,
    fakeMedia: () => ipcRenderer.invoke(IPC.meetFakeMedia) as Promise<boolean>,
    setFullscreen: (enabled: boolean) =>
      ipcRenderer.invoke(IPC.meetFullscreen, enabled === true) as Promise<boolean>,
    status: () => ipcRenderer.invoke(IPC.meetStatusGet) as Promise<MeetStatus>,
    publishStatus: (status: MeetStatus) => ipcRenderer.send(IPC.meetStatusSet, status),
    toggleMic: () => ipcRenderer.send(IPC.meetMicToggle),
    onCommand: (callback: (command: MeetCommand) => void) => subscribe(IPC.meetCommand, callback),
    onStatus: (callback: (status: MeetStatus) => void) => subscribe(IPC.meetStatus, callback),
    onEvent: (callback: (event: MeetServerEvent) => void) => subscribe(IPC.meetEvent, callback)
  },
  onStarted: (callback: (info: StartedInfo) => void) =>
    subscribe(IPC.agentStarted, callback),
  onDelta: (callback: (text: string) => void) => subscribe(IPC.agentDelta, callback),
  onFinal: (callback: (info: { aborted: boolean }) => void) =>
    subscribe(IPC.agentFinal, callback),
  onError: (callback: (message: string) => void) => subscribe(IPC.agentError, callback),
  onCaptureState: (callback: (state: 'capturing' | 'idle') => void) =>
    subscribe(IPC.captureState, callback),
  onIgnoreMouse: (callback: (ignored: boolean) => void) =>
    subscribe(IPC.windowIgnoreMouseChanged, callback),
  onShown: (callback: () => void) => subscribe(IPC.windowShown, callback),
  onSttState: (callback: (info: SttStateInfo) => void) =>
    subscribe(IPC.sttState, callback),
  onIdeInject: (callback: (info: IdeInjectInfo) => void) =>
    subscribe(IPC.ideInject, callback),
  onIdeReplace: (callback: (info: { find: string; replaceWith: string }) => void) =>
    subscribe(IPC.ideReplaceRequest, callback),
  onIdeHighlight: (callback: (target: HighlightTarget) => void) =>
    subscribe(IPC.ideHighlight, callback),
  onEditorContext: (callback: (snapshot: EditorSnapshot | null) => void) =>
    subscribe(IPC.editorContext, callback),
  onFileChanged: (callback: (info: EditorFileChanged) => void) =>
    subscribe(IPC.editorFileChanged, callback),
  editorLive: (path: string, content: string) => ipcRenderer.send(IPC.editorLive, path, content),
  onUiMode: (callback: (mode: Mode) => void) => subscribe(IPC.uiMode, callback)
})
