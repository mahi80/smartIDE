import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  screen,
  session,
  shell,
  Tray,
  type WebContents
} from 'electron'
import Anthropic from '@anthropic-ai/sdk'
import { execFile, execFileSync } from 'node:child_process'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { unwatchFile, watchFile } from 'node:fs'
import { basename, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { IPC } from '../shared/ipc'
import { MAX_MEET_SOURCES } from '../shared/meetingCore'
import type {
  ChatContext,
  ChatUsageInfo,
  CloudCloneResult,
  CloudProvider,
  CloudPublishResult,
  CollabActionResult,
  CollabState,
  CollabUpdate,
  DockerStatus,
  EditorSnapshot,
  GitStatusInfo,
  GuidePointer,
  InterviewerCommand,
  InterviewerUiState,
  McpServerConfig,
  MayaAnswersCommand,
  MayaAnswersState,
  MayaAskRequest,
  MayaSurfaceSnapshot,
  PlanTaskEdit,
  PlanVersion,
  MayaGapRequest,
  MayaGuideRequest,
  MeetInputEvent,
  MeetServerEvent,
  MeetSignalPayload,
  MeetSource,
  MeetStateUpdate,
  MeetStatus,
  Mode,
  ModelListResult,
  OpenRouterModelListResult,
  OpenedFile,
  ProjectCreateRequest,
  ProjectCreateResult,
  ProjectTree,
  Provider,
  PullRequestResult,
  PythonResult,
  RunEvent,
  SaveResult,
  SavedFile,
  TranscriptEntry,
  WslStatus
} from '../shared/types'
import { AgentRunner } from './agent'
import { controlAgents } from './agentControl'
import { cloneCloudRepo, createCloudRepo, listCloudRepos, repositoryIssue, tokenFor } from './cloud'
import { CollabClient } from './collab/client'
import { CollabHost } from './collab/host'
import { RemoteInput } from './collab/remoteInput'
import { safeArchiveName } from './collab/zip'
import {
  answerDesignQuestion,
  suggestWorkText,
  cancelDesignRevise,
  generateDesignFromPlan,
  reviewDesignDocument,
  reviseDesignDocument
} from './designChat'
import { buildCodebaseContext } from './codebaseContext'
import { readDataTablePage, tableKind } from './dataTableCore'
import { classifyDesignChatMode } from '../shared/designChatIntent'
import {
  askMaya,
  cancelMaya,
  cancelMayaGuide,
  checkMayaGaps,
  guideMayaConversation
} from './maya'
import {
  attachDesignSources,
  clearDesignSources,
  designContextSources,
  listDesignSources,
  removeDesignSource
} from './designSources'
import { buildAcceptanceMatrix, formatAcceptanceSummary } from './acceptanceCore'
import { buildDesignAskCoverage, buildTaskPoints } from './designAskCore'
import { exportAcceptancePdf } from './acceptance'
import { pickChatAttachments } from './chatAttachments'
import { imageDataUrlForPath, listArtifacts } from './artifacts'
import { CheckpointManager } from './checkpoints'
import { MayaArchive } from './mayaArchive'
import { MayaSessions } from './mayaSessions'
import { summarizeBrowserSnapshot } from '../shared/mayaCore'
import { listProjectMemory, rememberProject, removeProjectMemory } from './projectKnowledge'
import { exportDiagnosticsBundle } from './diagnostics'
import { recordChatUsage } from './telemetry'
import { buildCodeGraphView, reviewDiff } from './codeGraph'
import { exportKnowledgeBundle } from './knowledgeBundle'
import { normalizeChatAttachments } from '../shared/chatAttachments'
import { normalizeAppOpenLink } from '../shared/mcpAppCore'
import { handleMcpAppRequest } from './mcpApps'
import { sameRoot, scopeDirName } from './projectScope'
import { trackerClient, trackerSite, issueKey, type TrackerAccount } from './atlassian'
import { readTracker, saveTracker } from './settings'
import type { AtlassianStatus, TrackerPost, WorkDraft } from '../shared/types'
import { checkExternalUrl } from '../shared/urlPolicy'
import { BrowserController } from './browser'
import { describeSchedule } from '../shared/automationCore'
import { parseRollbackRequest, parseScheduleArgs, parseSlashCommand, SLASH_COMMANDS } from '../shared/slashCore'
import { isCloudProvider } from '../shared/cloudHostCore'
import { compatComplete, isCompatProvider, resolveCompatTarget } from './providerCompat'
import { OPENROUTER_URL, openRouterHeaders } from './openRouterCore'
import { bedrockText, resolveBedrockConfig } from './bedrock'
import { loadHooks, saveHooksJson } from './hooks'
import { runHarnessEval } from './harnessEval'
import {
  deleteConversation,
  forkConversation,
  getActiveConversationId,
  getConversation,
  listConversations,
  saveConversation,
  setActiveConversation
} from './conversations'
import { LinuxSystemAudio } from './linuxAudio'
import { buildBuildSummary, buildRunMemory } from './designBriefCore'
import { DemoRunner } from './demoRun'
import { GateRunner } from './gate'
import { IdeChatAgent } from './ideChat'
import { activateLicense, isLicenseBlocked, licenseStatus } from './license'
import { PlanManager } from './plans'
import { QaManager } from './qa'
import { RunManager } from './runs'
import { AppVerifier } from './verifier'
import { checkForUpdates, getUpdateStatus, initUpdater, installUpdate } from './updater'
import {
  gitCheckout,
  gitCommit,
  gitCreateBranch,
  gitCreatePullRequest,
  gitCreateRepoFromFolder,
  gitMerge,
  gitPull,
  gitPush,
  gitRebase,
  issueOrigin,
  gitStatus
} from './git'
import { logError, logLine, logsDir } from './log'
import {
  listAnthropicModels,
  listBedrockModelOptions,
  listCopilotModels,
  listGeminiModels,
  listLocalModels,
  listOpenAiModels,
  listOpenCodeModels,
  listOpenRouterModels,
  listVertexModels
} from './models'
import { listClaudeCliModels } from './claudeCli'
import { PhoneBridge } from './phone/bridge'
import {
  activeDesignRoot,
  backupDesignDoc,
  ensurePrep,
  readDesignDoc,
  readPrepDoc,
  rememberDesignRoot,
  saveDesignDoc
} from './prep'
import { runInterviewEval } from './interviewEval'
import { scanProject } from './project'
import { createProjectOnDisk } from './projectCreate'
import { PythonKernel } from './python'
import { listQoderModels } from './qoder'
import {
  getSettingsStatus,
  isProvider,
  listMcpServers,
  resolveApiKey,
  resolveBedrockModel,
  resolveClaudeCliModel,
  resolveCopilotModel,
  resolveGeminiModel,
  resolveLocalModel,
  resolveModel,
  resolveOpenAiModel,
  resolveOpenCodeModel,
  resolveOpenRouterKey,
  resolveOpenRouterModel,
  resolveOverlayClickThrough,
  resolveOtelEndpoint,
  resolvePrivacyShield,
  resolveProvider,
  resolveQoderModel,
  resolveRuntime,
  resolveSessionMemoryEnabled,
  resolveInterviewAssistantEnabled,
  resolveTeamLeadReview,
  resolveUrlAllowlist,
  resolveVertexModel,
  saveApiKey,
  saveBedrockCreds,
  saveOpenAiKey,
  saveVertexCreds,
  saveGeminiKey,
  saveGithubToken,
  saveGitlabToken,
  saveGithubEnterpriseUrl,
  saveGithubEnterpriseToken,
  saveGitlabEnterpriseUrl,
  saveGitlabEnterpriseToken,
  saveGroqKey,
  saveMcpServers,
  saveModel,
  saveOpenCodeKey,
  saveOpenRouterKey,
  saveOpenRouterModel,
  saveOtelEndpoint,
  saveLocalBaseUrl,
  saveOverlayClickThrough,
  resolveMayaPgUrl,
  saveMayaPgHistory,
  savePgUrl,
  savePermissionPreset,
  savePrivacyShield,
  saveProvider,
  saveSecondaryProvider,
  saveRuntime,
  saveSessionMemoryEnabled,
  saveInterviewAssistantEnabled,
  saveTeamLeadReview,
  saveUrlAllowlist
} from './settings'
import { createSessionMemoryStore, type SessionMemoryStore } from './sessionMemory'
import { SESSION_MEMORY_TRANSCRIPT_CHARS } from './sessionMemoryCore'
import type { SubagentInput } from '../shared/workflowCore'
import type { AutomationSaveInput, RemoteHostSaveInput, WorkflowSaveInput } from '../shared/types'
import { AutomationManager } from './automations'
import { installPlugin, listMarketplace, refreshMarketplace, setPluginEnabled, uninstallPlugin } from './plugins'
import { browseRemoteHost, listRemoteHosts, removeRemoteHost, runRemoteHostCommand, saveRemoteHost, testRemoteHost } from './remote'
import {
  cancelCloudAgentJob,
  createCloudAgentJob,
  deleteCloudAgentJob,
  getCloudAgentConnection,
  getCloudAgentSnapshot,
  saveCloudAgentConnection,
  testCloudAgentConnection
} from './cloudAgents'
import type { CloudAgentConnectionInput, CloudAgentJobInput } from '../shared/cloudAgentCore'
import { listSubagents, removeSubagent, saveSubagent } from './subagents'
import { WorkflowManager } from './workflows'
import { SttService } from './stt'
import {
  disposeTerminals,
  killTerminal,
  resizeTerminal,
  startTerminal,
  writeTerminal
} from './terminal'
import {
  appendTranscript,
  getTranscriptContext,
  loadTranscript,
  markTranscriptAnswered
} from './transcript'
import { createScreenRecorder, type ScreenRecorder } from './screenMemory'
import { SCREEN_HISTORY_FRAMES, type ScreenFrame } from './screenMemoryCore'
import { captureActiveDisplay } from './capture'
import { TRAY_ICON_DATA_URL } from './trayIcon'
import { getWslStatus, wslExecArgs, WSL_EXE } from './wsl'

let mainWindow: BrowserWindow | null = null
let browserController: BrowserController | null = null
let checkpointManager: CheckpointManager | null = null
let mayaSessions: MayaSessions | null = null
let projectMemoryDir = ''
let overlayWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let screenRecorder: ScreenRecorder | null = null
let sessionMemoryEnabled = true
let interviewAssistantEnabled = true
let sessionStore: SessionMemoryStore | null = null
let runsWindow: BrowserWindow | null = null
let interviewerWindow: BrowserWindow | null = null
let interviewerUiState: InterviewerUiState | null = null
let mayaAnswersWindow: BrowserWindow | null = null
let mayaAnswersState: MayaAnswersState | null = null
let mayaAnswersExpanded = false
let mayaAnswersBoundsBeforeExpand: { x: number; y: number; width: number; height: number } | null =
  null
let runner: AgentRunner | null = null
let chat: IdeChatAgent | null = null
let runManager: RunManager | null = null
let qaManager: QaManager | null = null
let planManager: PlanManager | null = null
let demoManager: DemoRunner | null = null
let workflowManager: WorkflowManager | null = null
let automationManager: AutomationManager | null = null
let appVerifier: AppVerifier | null = null
let stt: SttService | null = null
let phone: PhoneBridge | null = null
let collabHost: CollabHost | null = null
let collabGuest: CollabClient | null = null
let meetStatusCache: MeetStatus = { joined: false, muted: false, micAvailable: false }
let overlayBoundsBeforeFull: {
  bounds: { x: number; y: number; width: number; height: number }
  maximized: boolean
} | null = null
let collabRootsCache: string[] = []
let remoteInput: RemoteInput | null = null
let mode: Mode = 'explain'
let ignoringMouse = false
let injectNonce = 0
let editorSnapshot: EditorSnapshot | null = null
let watchedEditorPath: string | null = null
let lastRun: { ok: boolean; stdout: string; stderr: string } | null = null


const pythonKernel = new PythonKernel()
const linuxAudio = new LinuxSystemAudio()

// Chromium excludes content-protected windows from capture inside remote sessions too,
// which leaves the overlay invisible to remote operators and steals their clicks.
// Remote users are the ones driving the machine, so the overlay must stay capturable.
app.commandLine.appendSwitch('disable-features', 'AllowWindowCaptureExclusionInRemoteSessions')

if (process.env.SMARTIDE_E2E_FAKE_MEDIA === '1') {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream')
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream')
}

process.on('uncaughtExceptionMonitor', (error) => logError('uncaught', error))

const gotLock = app.requestSingleInstanceLock()

if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => showIde())

  app.whenReady().then(async () => {
    logLine(
      'app',
      `starting v${app.getVersion()} (electron ${process.versions.electron}, ${process.platform}/${process.arch})`
    )
    app.setAppUserModelId('com.smartide.app')
    ensureLoginShellPath()
    configureMenu()
    registerDisplayMedia()
    await ensurePrep()
    ignoringMouse = resolveOverlayClickThrough()
    stt = new SttService(sendOverlay)
    createMainWindow()
    checkpointManager = new CheckpointManager(join(app.getPath('userData'), 'checkpoints'))
    projectMemoryDir = join(app.getPath('userData'), 'project-memory')
    sessionMemoryEnabled = resolveSessionMemoryEnabled()
    interviewAssistantEnabled = resolveInterviewAssistantEnabled()
    sessionStore = createSessionMemoryStore(join(app.getPath('userData'), 'session-memory'))
    createOverlayWindow()
    startGuidePointerTracking()
    screenRecorder = createScreenRecorder({
      onFrame: (frame) => {
        if (sessionMemoryEnabled) sessionStore?.persist(frame)
      }
    })
    if (sessionMemoryEnabled) {
      const stored = await sessionStore.load().catch(() => [])
      if (stored.length) screenRecorder.memory.seed(stored)
      screenRecorder.start()
    }
    createTray()
    phone = new PhoneBridge({
      certDir: join(app.getPath('userData'), 'phone'),
      version: app.getVersion()
    })
    runner = new AgentRunner(
      (channel, ...args) => {
        sendOverlay(channel, ...args)
        phone?.publish(channel, args)
      },
      () => editorSnapshot,
      () => lastRun,
      (channel, ...args) => {
        sendIde(channel, ...args)
        showIde()
      },
      async () => {
        const plans = planManager ? await planManager.list() : []
        const runs = runManager ? runManager.list() : []
        return buildBuildSummary(plans, runs)
      },
      async () => {
        const doc = await readDesignDoc().catch(() => ({ path: '', text: '' }))
        const plans = planManager ? await planManager.list() : []
        const runs = runManager ? runManager.list() : []
        return formatAcceptanceSummary(buildAcceptanceMatrix(doc.text, plans, runs), 2_200)
      },
      screenRecorder
    )
    chat = new IdeChatAgent(
      sendIde,
      async (goal, root) => {
        if (!planManager) throw new Error('Plans are not ready yet.')
        if (isLicenseBlocked()) {
          throw new Error('The trial has ended. Enter a licence key before planning new work.')
        }
        return planManager.create(goal, root)
      },
      async (request) => {
        if (!runManager || !planManager) {
          return { text: 'Agents are not ready yet.', isError: true }
        }
        if (isLicenseBlocked()) {
          return { text: 'The trial has ended. Enter a licence key to control agents.', isError: true }
        }
        return controlAgents(runManager, planManager, request)
      },
      {
        open: async (url) => {
          if (!browserController) throw new Error('The browser panel is not available yet.')
          return browserController.chatOpen(url)
        },
        read: async () => {
          if (!browserController) throw new Error('The browser panel is not available yet.')
          return browserController.chatRead()
        },
        snapshot: () =>
          browserController ? JSON.stringify(browserController.snapshot()) : '{"tabs":[]}',
        click: async (input) => {
          if (!browserController) throw new Error('The browser panel is not available yet.')
          return browserController.chatClick(input)
        },
        type: async (input) => {
          if (!browserController) throw new Error('The browser panel is not available yet.')
          return browserController.chatType(input)
        },
        press: async (input) => {
          if (!browserController) throw new Error('The browser panel is not available yet.')
          return browserController.chatPress(input)
        },
        scroll: async (input) => {
          if (!browserController) throw new Error('The browser panel is not available yet.')
          return browserController.chatScroll(input)
        },
        select: async (input) => {
          if (!browserController) throw new Error('The browser panel is not available yet.')
          return browserController.chatSelect(input)
        },
        downloads: (input) => {
          if (!browserController) throw new Error('The browser panel is not available yet.')
          return browserController.chatDownloads(input)
        },
        console: (input) => {
          if (!browserController) throw new Error('The browser panel is not available yet.')
          return browserController.chatConsole(input)
        },
        network: (input) => {
          if (!browserController) throw new Error('The browser panel is not available yet.')
          return browserController.chatNetwork(input)
        },
        screenshot: async (input) => {
          if (!browserController) throw new Error('The browser panel is not available yet.')
          return browserController.chatScreenshot(input.root, input)
        }
      },
      undefined,
      projectMemoryDir,
      async () => {
        if (!sessionMemoryEnabled) return null
        const frames = screenRecorder?.memory.all() ?? []
        const transcript = await getTranscriptContext(SESSION_MEMORY_TRANSCRIPT_CHARS).catch(
          () => ''
        )
        return { frames, transcript }
      },
      beginDesignActivity
    )
    appVerifier = new AppVerifier()
    const verifier = appVerifier
    runManager = new RunManager(
      (channel, ...args) => {
        sendIde(channel, ...args)
        sendRuns(channel, ...args)
        if (channel === IPC.runsEvent) {
          const event = args[0] as RunEvent | undefined
          if (
            event?.type === 'approval' ||
            (event?.type === 'status' && event.run.status === 'running')
          ) {
            showRunsMonitor(true)
          }
        }
      },
      verifier,
      () => resolveTeamLeadReview()
    )
    qaManager = new QaManager((channel, ...args) => sendIde(channel, ...args), verifier, runManager)
    const gates = new GateRunner((dir, key) => verifier.verify({ id: key, root: dir, dir }))
    planManager = new PlanManager(
      (channel, ...args) => {
        sendIde(channel, ...args)
        sendRuns(channel, ...args)
      },
      runManager,
      gates,
      () => resolveTeamLeadReview()
    )
    demoManager = new DemoRunner((channel, ...args) => {
      sendIde(channel, ...args)
      sendRuns(channel, ...args)
    })
    if (!workflowManager) {
      workflowManager = new WorkflowManager(runManager, (channel, ...args) => {
        sendIde(channel, ...args)
        sendRuns(channel, ...args)
      })
    }
    if (!automationManager) {
      automationManager = new AutomationManager((channel, ...args) => {
        sendIde(channel, ...args)
        sendRuns(channel, ...args)
      })
    }
    mayaSessions = new MayaSessions(join(app.getPath('userData'), 'maya-memory'), {
      archive: () => {
        const url = resolveMayaPgUrl()
        return url ? new MayaArchive(url) : null
      },
      warn: (message) => logError('maya', message),
      getDesign: async (root) => {
        const doc = await readDesignDoc(root).catch(() => ({ path: '', text: '' }))
        return doc.text
      },
      getPlans: async (root) => {
        const plans = planManager ? await planManager.list() : []
        return plans.filter((plan) => sameRoot(plan.root, root))
      },
      getRuns: (root) => {
        const runs = runManager ? runManager.list() : []
        return runs.filter((run) => sameRoot(run.root, root))
      },
      getWalkthroughs: (root) => (browserController ? browserController.listWalkthroughs(root) : []),
      getBrowser: () =>
        browserController ? summarizeBrowserSnapshot(browserController.snapshot()) : null,
      emit: (state) => sendIde(IPC.mayaLiveState, state)
    })
    registerIpc()
    registerShortcuts()
    initUpdater((next) => {
      sendIde(IPC.updateEvent, next)
      sendOverlay(IPC.updateEvent, next)
    })
    if (phone.enabled) void phone.start()
  })

  app.on('window-all-closed', () => app.quit())
  let flushed = false
  app.on('before-quit', (event) => {
    if (flushed || !mayaSessions) return
    event.preventDefault()
    if (isQuitting) return
    isQuitting = true
    const quit = (): void => {
      if (flushed) return
      flushed = true
      app.quit()
    }
    const deadline = setTimeout(quit, 5000)
    void mayaSessions.select(null, []).catch(() => null).finally(() => {
      clearTimeout(deadline)
      quit()
    })
  })
  app.on('activate', () => showIde())
  app.on('will-quit', () => {
    void sessionStore?.flush()
    screenRecorder?.stop()
    screenRecorder = null
    tray?.destroy()
    tray = null
    globalShortcut.unregisterAll()
    pythonKernel.dispose()
    disposeTerminals()
    chat?.cancel()
    mayaSessions = null
    qaManager?.dispose()
    qaManager = null
    runManager?.dispose()
    appVerifier?.dispose()
    demoManager?.dispose()
    workflowManager?.dispose()
    automationManager?.dispose()
    linuxAudio.dispose()
    void planManager?.dispose()
    phone?.stop()
    remoteInput?.stop()
    void collabHost?.stop()
    void collabGuest?.leave()
    if (watchedEditorPath) unwatchFile(watchedEditorPath)
  })
}

function sendOverlay(channel: string, ...args: unknown[]): void {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send(channel, ...args)
  }
}

function sendIde(channel: string, ...args: unknown[]): void {
  if (channel === IPC.chatUsage && args[0]) {
    recordChatUsage(args[0] as ChatUsageInfo, typeof args[1] === 'number' ? args[1] : undefined)
  }
  try {
    mayaSessions?.monitor?.observeIdeEvent(channel, args)
  } catch {
    // Maya monitoring must never block IDE events
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, ...args)
  }
}

let designRequestsInFlight = 0

function sendDesignBusy(busy: boolean): void {
  sendOverlay(IPC.designBusy, busy)
  sendIde(IPC.designBusy, busy)
}

function beginDesignActivity(): () => void {
  designRequestsInFlight += 1
  if (designRequestsInFlight === 1) sendDesignBusy(true)
  let ended = false
  return () => {
    if (ended) return
    ended = true
    designRequestsInFlight = Math.max(0, designRequestsInFlight - 1)
    if (designRequestsInFlight === 0) sendDesignBusy(false)
  }
}

async function pushRestoredEditorFiles(paths: string[] | undefined): Promise<void> {
  for (const filePath of paths ?? []) {
    try {
      const info = await stat(filePath)
      if (!info.isFile() || info.size > 1_000_000) continue
      const content = await readFile(filePath, 'utf8')
      if (content.includes('\u0000')) continue
      sendIde(IPC.editorFileChanged, { path: filePath, content, live: true })
    } catch {
      /* deleted or binary file */
    }
  }
}

function sendRuns(channel: string, ...args: unknown[]): void {
  if (runsWindow && !runsWindow.isDestroyed()) {
    runsWindow.webContents.send(channel, ...args)
  }
}

function sendInterviewer(channel: string, ...args: unknown[]): void {
  if (interviewerWindow && !interviewerWindow.isDestroyed()) {
    interviewerWindow.webContents.send(channel, ...args)
  }
}

function sendMayaAnswers(channel: string, ...args: unknown[]): void {
  if (mayaAnswersWindow && !mayaAnswersWindow.isDestroyed()) {
    mayaAnswersWindow.webContents.send(channel, ...args)
  }
}

function sendTranscript(channel: string, ...args: unknown[]): void {
  sendOverlay(channel, ...args)
  sendInterviewer(channel, ...args)
}

function getRemoteInput(): RemoteInput {
  remoteInput ??= new RemoteInput({
    fake: process.env.SMARTIDE_E2E_FAKE_INPUT === '1',
    writeClipboard: (text) => clipboard.writeText(text),
    screenSize: () => {
      const display = screen.getPrimaryDisplay()
      return { width: display.size.width, height: display.size.height }
    },
    reportError: (message) => failRemoteControl(message)
  })
  return remoteInput
}

function failRemoteControl(message: string): void {
  remoteInput?.stop()
  if (collabHost?.active) collabHost.hostMeetControlStop()
  sendOverlay(IPC.meetEvent, { type: 'meet.error', message })
}

function meetHostSink(event: MeetServerEvent): void {
  if (event.type === 'meet.control') {
    if (event.state.controllerId) {
      void getRemoteInput()
        .start()
        .catch((error) => {
          failRemoteControl(errorText(error))
        })
    } else {
      remoteInput?.stop()
    }
  } else if (event.type === 'meet.reset') {
    remoteInput?.stop()
  }
  sendOverlay(IPC.meetEvent, event)
}

function isInterviewerCommand(value: unknown): value is InterviewerCommand {
  if (!value || typeof value !== 'object') return false
  const command = value as { type?: unknown; value?: unknown; item?: unknown }
  if (command.type === 'toggle-listening') return true
  if (command.type === 'set-auto-answer') return typeof command.value === 'boolean'
  if (command.type !== 'answer') return false
  const item = command.item as Partial<TranscriptEntry> | null
  return Boolean(
    item &&
      typeof item === 'object' &&
      typeof item.id === 'number' &&
      typeof item.at === 'string' &&
      typeof item.text === 'string' &&
      typeof item.question === 'boolean' &&
      typeof item.answered === 'boolean'
  )
}

function isMayaAnswersCommand(value: unknown): value is MayaAnswersCommand {
  if (!value || typeof value !== 'object') return false
  const command = value as { type?: unknown; text?: unknown; value?: unknown }
  if (command.type === 'ask') return typeof command.text === 'string' && command.text.trim().length > 0
  if (command.type === 'set-coach') return typeof command.value === 'boolean'
  return command.type === 'suggest' || command.type === 'stop' || command.type === 'clear'
}

function collabState(): CollabState {
  if (collabHost?.active) return collabHost.state
  if (collabGuest?.isActive) return collabGuest.state
  return { role: 'none' }
}

function pushCollab(update: CollabUpdate): void {
  sendIde(IPC.collabUpdate, update)
  sendOverlay(IPC.collabUpdate, update)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// Finder-launched apps get a minimal PATH; adopt the login shell's PATH so git,
// node, python and the Qoder CLI resolve the way they do in Terminal.
function ensureLoginShellPath(): void {
  if (process.platform !== 'darwin') return
  const shell = process.env.SHELL || '/bin/zsh'
  let loginPath = ''
  try {
    const output = execFileSync(shell, ['-ilc', 'printf %s "$PATH"'], {
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    const lastLine = output.split('\n').pop()?.trim() ?? ''
    if (lastLine.includes('/')) loginPath = lastLine
  } catch {
    /* fall back to the usual Homebrew locations */
  }
  const prefix = [loginPath, '/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin']
    .filter(Boolean)
    .join(':')
  process.env.PATH = `${prefix}:${process.env.PATH ?? ''}`
}

function configureMenu(): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null)
    return
  }
  // macOS needs real menu roles for standard shortcuts (Cmd+C/V/Q, window zoom).
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
  )
}

const MAX_EDITOR_FILE_BYTES = 25_000_000
const DEFERRED_DATA_FILE_BYTES = 2_000_000
const MAX_WATCH_BYTES = MAX_EDITOR_FILE_BYTES

function shouldDeferDataFile(path: string, size: number): boolean {
  return Boolean(tableKind(path)) && size > DEFERRED_DATA_FILE_BYTES
}

function watchEditorFile(path: string | null): void {
  if (path === watchedEditorPath) return
  if (watchedEditorPath) unwatchFile(watchedEditorPath)
  watchedEditorPath = path
  if (!path) return
  watchFile(path, { interval: 800, persistent: false }, (current) => {
    if (!current.mtimeMs) return
    void stat(path)
      .then(async (info) => {
        if (!info.isFile() || info.size > MAX_WATCH_BYTES) return
        if (shouldDeferDataFile(path, info.size)) return
        const content = await readFile(path, 'utf8')
        if (Buffer.byteLength(content, 'utf8') > MAX_WATCH_BYTES) return
        sendIde(IPC.editorFileChanged, { path, content })
      })
      .catch(() => {
        /* file may be mid-rename or gone */
      })
  })
}

function loadRenderer(
  target: BrowserWindow,
  page: 'ide' | 'overlay' | 'runs' | 'interviewer' | 'maya-answers'
): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void target.loadURL(`${devUrl}#${page}`)
  } else {
    void target.loadFile(join(__dirname, '../renderer/index.html'), { hash: page })
  }
}

function isTrustedRendererUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl) {
      const dev = new URL(devUrl)
      return url.origin === dev.origin && url.pathname.startsWith(dev.pathname)
    }
    if (url.protocol !== 'file:') return false
    const index = pathToFileURL(join(__dirname, '../renderer/index.html'))
    return url.pathname.toLowerCase() === index.pathname.toLowerCase()
  } catch {
    return false
  }
}

function lockNavigation(target: BrowserWindow, label: string): void {
  target.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const guard = (event: { preventDefault: () => void }, url: string): void => {
    if (!isTrustedRendererUrl(url)) event.preventDefault()
  }
  target.webContents.on('will-navigate', guard)
  target.webContents.on('will-redirect', guard)
  target.webContents.on('will-frame-navigate', (event) => guard(event, event.url))
  target.webContents.on('will-attach-webview', (event) => event.preventDefault())
  target.webContents.on('did-fail-load', (_event, code, description) => {
    logError(label, new Error(`failed to load (${code}): ${description}`))
  })
  target.webContents.on('render-process-gone', (_event, details) => {
    logError(label, new Error(`renderer gone: ${details.reason} (exit ${details.exitCode})`))
  })
}

function createMainWindow(): void {
  const display = screen.getPrimaryDisplay()
  const { width, height } = display.workArea

  mainWindow = new BrowserWindow({
    width: Math.min(1380, width - 80),
    height: Math.min(880, height - 80),
    minWidth: 960,
    minHeight: 620,
    show: false,
    backgroundColor: '#0b0e14',
    title: 'SmartIDE',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })

  browserController = new BrowserController(() => mainWindow)
  browserController.subscribe()
  if (resolvePrivacyShield()) mainWindow.setContentProtection(true)

  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('close', (event) => {
    if (isQuitting) return
    event.preventDefault()
    mainWindow?.hide()
  })
  mainWindow.on('closed', () => {
    browserController?.dispose()
    browserController = null
    mainWindow = null
  })

  lockNavigation(mainWindow, 'IDE')
  loadRenderer(mainWindow, 'ide')
}

// The IDE window closes to the tray so the avatar overlay and screen memory keep running.
function createTray(): void {
  if (tray) return
  try {
    const icon = nativeImage.createFromDataURL(TRAY_ICON_DATA_URL)
    tray = new Tray(icon)
    tray.setToolTip('SmartIDE')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open SmartIDE', click: () => showIde() },
        { label: 'Show / hide avatar', click: () => toggleOverlay() },
        { label: 'Show Maya avatar', click: () => sendIde(IPC.mayaShow) },
        { type: 'separator' },
        { label: 'Quit SmartIDE', click: () => app.quit() }
      ])
    )
    if (process.platform !== 'darwin') tray.on('click', () => showIde())
    tray.on('double-click', () => showIde())
  } catch (error) {
    tray = null
    logLine('tray', `could not create tray icon: ${errorText(error)}`)
  }
}

let guidePointerTimer: ReturnType<typeof setInterval> | null = null
let lastGuidePointer = ''

/** Poll the OS cursor while the overlay is visible so the guide avatar can follow it. */
function startGuidePointerTracking(): void {
  if (guidePointerTimer) return
  guidePointerTimer = setInterval(() => {
    if (!overlayWindow || overlayWindow.isDestroyed() || !overlayWindow.isVisible()) return
    const point = screen.getCursorScreenPoint()
    const bounds = overlayWindow.getContentBounds()
    if (!bounds.width || !bounds.height) return
    const clamp = (value: number): number => Math.max(-1, Math.min(1, value))
    const x = Math.round(clamp(((point.x - bounds.x) / bounds.width) * 2 - 1) * 100) / 100
    const y = Math.round(clamp(((point.y - bounds.y) / bounds.height) * 2 - 1) * 100) / 100
    const inside =
      point.x >= bounds.x &&
      point.x <= bounds.x + bounds.width &&
      point.y >= bounds.y &&
      point.y <= bounds.y + bounds.height
    const key = `${x}:${y}:${inside ? 1 : 0}`
    if (key === lastGuidePointer) return
    lastGuidePointer = key
    sendOverlay(IPC.guidePointer, { x, y, inside } satisfies GuidePointer)
  }, 80)
}

function applyChromeTheme(mode: 'light' | 'dark'): void {
  nativeTheme.themeSource = mode
  const panelColor = mode === 'light' ? '#f6f8fa' : '#0b0e14'
  for (const win of [mainWindow, runsWindow, mayaAnswersWindow]) {
    if (win && !win.isDestroyed()) win.setBackgroundColor(panelColor)
  }
  if (interviewerWindow && !interviewerWindow.isDestroyed()) {
    interviewerWindow.setBackgroundColor(mode === 'light' ? '#f6f8fa' : '#0e1116')
  }
}

function createOverlayWindow(): void {
  const display = screen.getPrimaryDisplay()
  const { x, y, width, height } = display.workArea
  const panelWidth = Math.min(470, width - 48)
  const panelHeight = Math.min(720, height - 96)

  overlayWindow = new BrowserWindow({
    x: x + width - panelWidth - 24,
    y: y + 40,
    width: panelWidth,
    height: panelHeight,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    resizable: true,
    minimizable: false,
    maximizable: true,
    fullscreenable: false,
    title: 'SmartIDE Assistant',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false
    }
  })

  overlayWindow.setAlwaysOnTop(true, 'screen-saver')
  overlayWindow.setContentProtection(true)
  overlayWindow.setIgnoreMouseEvents(ignoringMouse, { forward: true })
  if (process.platform === 'darwin' || process.platform === 'linux') {
    try {
      overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    } catch (error) {
      logLine('overlay', `could not pin overlay to all workspaces: ${errorText(error)}`)
    }
  }
  overlayWindow.once('ready-to-show', () => {
    overlayWindow?.showInactive()
    sendOverlay(IPC.windowIgnoreMouseChanged, ignoringMouse)
  })
  overlayWindow.on('maximize', () => sendOverlay(IPC.windowMaximized, true))
  overlayWindow.on('unmaximize', () => sendOverlay(IPC.windowMaximized, false))
  overlayWindow.on('closed', () => {
    overlayWindow = null
    overlayBoundsBeforeFull = null
  })

  lockNavigation(overlayWindow, 'Overlay')
  loadRenderer(overlayWindow, 'overlay')
}

function createRunsWindow(): void {
  if (runsWindow) return
  const display = screen.getPrimaryDisplay()
  const { x, y, width, height } = display.workArea
  const panelWidth = Math.min(440, width - 48)
  const panelHeight = Math.min(640, height - 96)

  runsWindow = new BrowserWindow({
    x: x + width - panelWidth - 24,
    y: y + 40,
    width: panelWidth,
    height: panelHeight,
    minWidth: 360,
    minHeight: 320,
    show: false,
    backgroundColor: '#0b0e14',
    title: 'SmartIDE Runs',
    alwaysOnTop: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })

  runsWindow.setAlwaysOnTop(true, 'screen-saver')
  if (resolvePrivacyShield()) runsWindow.setContentProtection(true)
  runsWindow.on('closed', () => {
    runsWindow = null
  })

  lockNavigation(runsWindow, 'Runs')
  loadRenderer(runsWindow, 'runs')
}

function showRunsMonitor(background = false): void {
  if (!runsWindow) createRunsWindow()
  const win = runsWindow
  if (!win) return
  const reveal = (): void => {
    if (win.isDestroyed()) return
    if (background) {
      win.showInactive()
      return
    }
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  if (win.webContents.isLoadingMainFrame()) win.once('ready-to-show', reveal)
  else reveal()
}

function toggleRunsMonitor(): void {
  if (!runsWindow) {
    showRunsMonitor()
    return
  }
  if (runsWindow.isVisible()) runsWindow.hide()
  else showRunsMonitor()
}

function createInterviewerWindow(): void {
  if (interviewerWindow) return
  const display = screen.getPrimaryDisplay()
  const { x, y, width, height } = display.workArea
  const panelWidth = Math.min(560, width - 48)
  const panelHeight = Math.min(760, height - 96)

  interviewerWindow = new BrowserWindow({
    x: x + Math.round((width - panelWidth) / 2),
    y: y + 40,
    width: panelWidth,
    height: panelHeight,
    minWidth: 360,
    minHeight: 360,
    show: false,
    backgroundColor: '#0e1116',
    title: 'SmartIDE Interviewer',
    alwaysOnTop: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })

  interviewerWindow.setAlwaysOnTop(true, 'screen-saver')
  interviewerWindow.setContentProtection(true)
  interviewerWindow.on('closed', () => {
    interviewerWindow = null
  })

  lockNavigation(interviewerWindow, 'Interviewer')
  loadRenderer(interviewerWindow, 'interviewer')
}

function showInterviewerWindow(): void {
  if (!interviewerWindow) createInterviewerWindow()
  const win = interviewerWindow
  if (!win) return
  const reveal = (): void => {
    if (win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  if (win.webContents.isLoadingMainFrame()) win.once('ready-to-show', reveal)
  else reveal()
}

function createMayaAnswersWindow(): void {
  if (mayaAnswersWindow) return
  const display = screen.getPrimaryDisplay()
  const { x, y, width, height } = display.workArea
  const panelWidth = Math.min(560, width - 48)
  const panelHeight = Math.min(680, height - 96)

  mayaAnswersWindow = new BrowserWindow({
    x: x + 48,
    y: y + 64,
    width: panelWidth,
    height: panelHeight,
    minWidth: 360,
    minHeight: 320,
    resizable: true,
    maximizable: true,
    show: false,
    backgroundColor: '#0b0e14',
    title: 'SmartIDE Maya Answers',
    alwaysOnTop: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })

  mayaAnswersWindow.setAlwaysOnTop(true, 'screen-saver')
  mayaAnswersWindow.setContentProtection(true)
  mayaAnswersWindow.on('closed', () => {
    mayaAnswersWindow = null
    mayaAnswersExpanded = false
    mayaAnswersBoundsBeforeExpand = null
  })

  lockNavigation(mayaAnswersWindow, 'MayaAnswers')
  loadRenderer(mayaAnswersWindow, 'maya-answers')
}

function showMayaAnswersWindow(): void {
  if (!mayaAnswersWindow) createMayaAnswersWindow()
  const win = mayaAnswersWindow
  if (!win) return
  const reveal = (): void => {
    if (win.isDestroyed()) return
    win.setContentProtection(true)
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    if (mayaAnswersState) sendMayaAnswers(IPC.mayaAnswersState, mayaAnswersState)
  }
  if (win.webContents.isLoadingMainFrame()) win.once('ready-to-show', reveal)
  else reveal()
}

async function applySessionMemory(enabled: boolean): Promise<boolean> {
  sessionMemoryEnabled = saveSessionMemoryEnabled(Boolean(enabled))
  sendOverlay(IPC.sessionMemoryChanged, sessionMemoryEnabled)
  sendIde(IPC.sessionMemoryChanged, sessionMemoryEnabled)
  if (!screenRecorder) return sessionMemoryEnabled
  if (sessionMemoryEnabled) {
    if (screenRecorder.memory.size === 0 && sessionStore) {
      const stored = await sessionStore.load().catch(() => [])
      if (stored.length) screenRecorder.memory.seed(stored)
    }
    screenRecorder.start()
  } else {
    screenRecorder.stop()
    screenRecorder.memory.clear()
    await sessionStore?.clear().catch(() => undefined)
  }
  return sessionMemoryEnabled
}

function applyInterviewAssistant(enabled: boolean): boolean {
  interviewAssistantEnabled = saveInterviewAssistantEnabled(Boolean(enabled))
  sendOverlay(IPC.interviewAssistantChanged, interviewAssistantEnabled)
  sendIde(IPC.interviewAssistantChanged, interviewAssistantEnabled)
  return interviewAssistantEnabled
}

function toggleMayaAnswersExpand(): {
  expanded: boolean
  bounds: { x: number; y: number; width: number; height: number } | null
} {
  const win = mayaAnswersWindow
  if (!win || win.isDestroyed()) return { expanded: false, bounds: null }
  const area = screen.getDisplayMatching(win.getBounds()).workArea
  if (!mayaAnswersExpanded) {
    const current = win.getBounds()
    mayaAnswersBoundsBeforeExpand = current
    const width = Math.min(
      area.width - 64,
      Math.max(current.width, 760, Math.round(area.width * 0.62))
    )
    const height = Math.min(
      area.height - 64,
      Math.max(current.height, 600, Math.round(area.height * 0.72))
    )
    win.setBounds({
      x: area.x + Math.round((area.width - width) / 2),
      y: area.y + Math.round((area.height - height) / 2),
      width,
      height
    })
    mayaAnswersExpanded = true
  } else {
    if (mayaAnswersBoundsBeforeExpand) win.setBounds(mayaAnswersBoundsBeforeExpand)
    mayaAnswersExpanded = false
    mayaAnswersBoundsBeforeExpand = null
  }
  return { expanded: mayaAnswersExpanded, bounds: win.getBounds() }
}

function showIde(): void {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function showOverlay(): void {
  if (!overlayWindow) createOverlayWindow()
  if (!overlayWindow) return
  overlayWindow.show()
  overlayWindow.focus()
  sendOverlay(IPC.windowShown)
}

function toggleOverlay(): void {
  if (!overlayWindow) {
    showOverlay()
    return
  }
  if (overlayWindow.isVisible()) overlayWindow.hide()
  else showOverlay()
}

function toggleClickThrough(): void {
  if (!overlayWindow) return
  ignoringMouse = !ignoringMouse
  overlayWindow.setIgnoreMouseEvents(ignoringMouse, { forward: true })
  saveOverlayClickThrough(ignoringMouse)
  sendOverlay(IPC.windowIgnoreMouseChanged, ignoringMouse)
}

function toggleOverlayMaximize(): boolean {
  if (!overlayWindow || overlayWindow.isDestroyed()) return false
  if (overlayWindow.isMaximized()) overlayWindow.unmaximize()
  else overlayWindow.maximize()
  return overlayWindow.isMaximized()
}

function defaultOverlayBounds(): { x: number; y: number; width: number; height: number } {
  const { x, y, width, height } = screen.getPrimaryDisplay().workArea
  const panelWidth = Math.min(470, width - 48)
  const panelHeight = Math.min(720, height - 96)
  return { x: x + width - panelWidth - 24, y: y + 40, width: panelWidth, height: panelHeight }
}

function resizeOverlayWindow(input: unknown): { x: number; y: number; width: number; height: number } | null {
  if (!overlayWindow || overlayWindow.isDestroyed()) return null
  if (input && typeof input === 'object' && (input as { reset?: unknown }).reset === true) {
    const bounds = defaultOverlayBounds()
    if (overlayWindow.isMaximized()) overlayWindow.unmaximize()
    overlayWindow.setBounds(bounds)
    return overlayWindow.getBounds()
  }
  if (overlayWindow.isMaximized()) return overlayWindow.getBounds()
  const request = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const current = overlayWindow.getBounds()
  const area = screen.getDisplayMatching(current).workArea
  const requestedWidth = Number(request.width)
  const requestedHeight = Number(request.height)
  const width = Math.round(
    Math.max(
      Math.min(380, area.width),
      Math.min(
        area.width,
        Number.isFinite(requestedWidth) && requestedWidth > 0 ? requestedWidth : current.width
      )
    )
  )
  const height = Math.round(
    Math.max(
      Math.min(320, area.height),
      Math.min(
        area.height,
        Number.isFinite(requestedHeight) && requestedHeight > 0 ? requestedHeight : current.height
      )
    )
  )
  const y = Math.round(Math.max(area.y, Math.min(current.y, area.y + area.height - height)))
  const right = current.x + current.width
  const x = Math.max(area.x, Math.min(area.x + area.width - width, right - width))
  overlayWindow.setBounds({ x, y, width, height })
  return overlayWindow.getBounds()
}

// System-audio loopback is available on Windows and on macOS 14.2+.
function loopbackSupported(): boolean {
  if (process.platform === 'win32') return true
  if (process.platform !== 'darwin') return false
  const [major = 0, minor = 0] = process.getSystemVersion().split('.').map(Number)
  return major > 14 || (major === 14 && minor >= 2)
}

function isTrustedMainFrame(frame: Electron.WebFrameMain | null | undefined): boolean {
  if (!frame) return false
  return BrowserWindow.getAllWindows().some(
    (win) => !win.isDestroyed() && win.webContents.mainFrame === frame
  )
}

function registerDisplayMedia(): void {
  const ses = session.defaultSession
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    if (!isTrustedMainFrame(request.frame)) {
      callback({})
      return
    }
    const primary = screen.getPrimaryDisplay()
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1, height: 1 }
    })
    const source = sources.find((candidate) => candidate.display_id === String(primary.id))
    if (!source) {
      callback({})
      return
    }
    callback(loopbackSupported() ? { video: source, audio: 'loopback' } : { video: source })
  })
  const permitted = (permission: string): boolean => permission === 'media' || permission === 'display-capture'
  ses.setPermissionCheckHandler((webContents, permission, _origin, details) => {
    if (!permitted(permission)) return false
    if (details?.isMainFrame === false) return false
    if (!webContents) return false
    return Boolean(BrowserWindow.fromWebContents(webContents))
  })
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const trusted =
      permitted(permission) &&
      details?.isMainFrame !== false &&
      Boolean(webContents) &&
      Boolean(BrowserWindow.fromWebContents(webContents))
    callback(trusted)
  })
}

function registerShortcuts(): void {
  const bindings: Array<[string, () => void]> = [
    ['CommandOrControl+Alt+Shift+Space', toggleOverlay],
    [
      'CommandOrControl+Alt+Enter',
      () => {
        showOverlay()
        void runner?.capture(mode)
      }
    ],
    ['CommandOrControl+Alt+M', toggleClickThrough],
    ['CommandOrControl+Alt+R', toggleRunsMonitor],
    ['CommandOrControl+Alt+I', showIde],
    ['CommandOrControl+Alt+Shift+Q', () => app.quit()]
  ]

  for (const [accelerator, handler] of bindings) {
    if (!globalShortcut.register(accelerator, handler)) {
      console.warn(`Shortcut unavailable (already in use): ${accelerator}`)
    }
  }
}

function registerIpc(): void {
  const blockedMessage = (): string | null =>
    isLicenseBlocked()
      ? 'Your 3-month SmartIDE trial has ended. Open Settings → Licence, or the activation screen, and enter your licence key to continue.'
      : null

  ipcMain.handle(IPC.agentCapture, (_event, requestedMode: Mode) => {
    if (collabGuest?.isActive) throw new Error('The overlay assistant is host-only in a shared session.')
    const blocked = blockedMessage()
    if (blocked) {
      sendOverlay(IPC.agentError, blocked)
      return
    }
    void runner?.capture(isMode(requestedMode) ? requestedMode : mode)
  })

  ipcMain.handle(IPC.agentPrompt, (_event, text: string, requestedMode: Mode) => {
    if (collabGuest?.isActive) throw new Error('The overlay assistant is host-only in a shared session.')
    const blocked = blockedMessage()
    if (blocked) {
      sendOverlay(IPC.agentError, blocked)
      return
    }
    void runner?.prompt(String(text ?? ''), isMode(requestedMode) ? requestedMode : mode)
  })

  ipcMain.handle(IPC.agentCall, (_event, text: string, requestedMode: Mode, interview: unknown) => {
    if (collabGuest?.isActive) throw new Error('The overlay assistant is host-only in a shared session.')
    const blocked = blockedMessage()
    if (blocked) {
      sendOverlay(IPC.agentError, blocked)
      return
    }
    void runner?.answerCall(
      String(text ?? ''),
      isMode(requestedMode) ? requestedMode : mode,
      interview === true
    )
  })

  ipcMain.handle(IPC.agentCancel, () => {
    if (collabGuest?.isActive) return
    runner?.cancel()
  })

  // Stop can arrive while loading run memory or capturing a checkpoint, before the agent is busy.
  let chatCancellation = 0
  ipcMain.handle(IPC.chatSend, async (_event, text: unknown, context: unknown) => {
    const generation = chatCancellation
    const cancelled = () => {
      if (generation === chatCancellation) return false
      sendIde(IPC.chatDone, { aborted: true })
      return true
    }
    const blocked = blockedMessage()
    if (blocked) {
      sendIde(IPC.chatError, blocked)
      return
    }
    const normalized = normalizeChatContext(context)
    if (!normalized) {
      sendIde(IPC.chatError, 'Could not read the editor context.')
      return
    }
    if (collabGuest?.isActive) {
      collabGuest.sendChat(String(text ?? ''), normalized)
      return
    }
    let textValue = String(text ?? '')
    let effectiveContext = normalized
    if (!normalized.btw && !normalized.grill && parseRollbackRequest(textValue)) {
      const activeChat = chat
      if (activeChat?.isBusy) {
        sendIde(IPC.chatError, 'Stop the current run before rolling back an assistant change.')
        return
      }
      if (!checkpointManager) {
        sendIde(IPC.chatError, 'Checkpoints are not ready yet.')
        return
      }
      try {
        const outcome = await checkpointManager.rollbackLatest(normalized.roots)
        if (outcome.ok) {
          activeChat?.resetBackups()
          await pushRestoredEditorFiles(outcome.paths)
          sendIde(IPC.checkpointsChanged)
          sendIde(IPC.chatDelta, outcome.message ?? 'Rolled back one assistant change.')
        } else {
          sendIde(IPC.chatDelta, `Could not roll back: ${outcome.error ?? outcome.message ?? 'Nothing to roll back.'}`)
        }
      } catch (error) {
        sendIde(
          IPC.chatDelta,
          `Could not roll back: ${error instanceof Error ? error.message : String(error)}`
        )
      }
      sendIde(IPC.chatDone, { aborted: false })
      return
    }
    const slash = parseSlashCommand(textValue)
    if (slash) {
      if (slash.name === 'schedule') {
        const parsed = parseScheduleArgs(slash.args)
        if (!parsed.ok || !parsed.schedule || !parsed.prompt) {
          sendIde(IPC.chatError, parsed.error ?? 'Could not schedule that task.')
          return
        }
        const root = normalized.roots[0]
        if (!root) {
          sendIde(IPC.chatError, 'Open a project folder before scheduling a task.')
          return
        }
        if (!automationManager) {
          sendIde(IPC.chatError, 'Automations are not ready yet.')
          return
        }
        try {
          await automationManager.save({
            name: parsed.title ?? 'Scheduled task',
            prompt: parsed.prompt,
            root,
            schedule: parsed.schedule,
            enabled: true
          })
          sendIde(
            IPC.chatDelta,
            `Scheduled "${parsed.title}" ${describeSchedule(
              parsed.schedule as Parameters<typeof describeSchedule>[0]
            )}. Manage it in Hub > Automations.`
          )
          sendIde(IPC.chatDone, { aborted: false })
        } catch (error) {
          sendIde(IPC.chatError, error instanceof Error ? error.message : String(error))
        }
        return
      }
      if (!slash.args.trim()) {
        const info = SLASH_COMMANDS.find((command) => command.name === slash.name)
        sendIde(IPC.chatError, `Usage: ${info?.usage ?? `/${slash.name} <task>`}`)
        return
      }
      textValue = slash.args
      if (slash.name === 'goal') effectiveContext = { ...normalized, goal: true }
      else if (slash.name === 'grill-me') effectiveContext = { ...normalized, grill: true }
      else if (slash.name === 'browser') effectiveContext = { ...normalized, browser: true }
      else if (slash.name === 'btw') effectiveContext = { ...normalized, btw: true }
    }
    const chatRoot = effectiveContext.activeRoot ?? effectiveContext.roots[0] ?? null
    if (chatRoot) {
      void mayaSessions?.monitor?.recordRequest(
        textValue.replace(/^\/\w+\s*/, ''),
        chatRoot,
        'Chat request',
        'chat'
      )
    }
    const { plans, runs } = await scopedPlansAndRuns(chatRoot)
    if (cancelled()) return
    const memory = buildRunMemory(plans, runs)
    const activeChat = chat
    if (!activeChat) return
    const payloadContext = memory ? { ...effectiveContext, memory } : effectiveContext
    const skipCheckpoint = effectiveContext.btw === true || effectiveContext.grill === true
    if (!skipCheckpoint && !activeChat.isBusy && checkpointManager) {
      void (async () => {
        let checkpointId: string | null = null
        try {
          const created = await checkpointManager!.capture(
            normalized.roots,
            textValue.replace(/^\/\w+\s*/, '').slice(0, 90) || 'Agent turn',
            textValue
          )
          checkpointId = created.id
          sendIde(IPC.checkpointsChanged)
        } catch (error) {
          logLine('checkpoints', `capture failed: ${error instanceof Error ? error.message : String(error)}`)
        }
        try {
          if (!cancelled()) await activeChat.sendMessage(textValue, payloadContext)
        } catch (error) {
          logError('chat', error)
        } finally {
          if (checkpointId) {
            await checkpointManager!.finalize(checkpointId).catch(() => null)
            sendIde(IPC.checkpointsChanged)
          }
        }
      })()
      return
    }
    void activeChat.sendMessage(textValue, payloadContext)
  })

  ipcMain.handle(IPC.chatRestore, (_event, messages: unknown) => {
    const list = Array.isArray(messages) ? messages : []
    chat?.restoreHistory(
      list.filter(
        (item): item is { role: 'user' | 'assistant'; content: string } =>
          Boolean(item) &&
          typeof item === 'object' &&
          ((item as { role?: unknown }).role === 'user' ||
            (item as { role?: unknown }).role === 'assistant') &&
          typeof (item as { content?: unknown }).content === 'string'
      )
    )
  })

  ipcMain.handle(IPC.convList, (_event, root: unknown) =>
    listConversations(typeof root === 'string' ? root : null)
  )
  ipcMain.handle(IPC.convGet, (_event, id: unknown) => getConversation(id))
  ipcMain.handle(IPC.convSave, (_event, input: unknown) => {
    const record = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
    return saveConversation({
      id: record.id,
      title: record.title,
      entries: record.entries,
      projectRoot: record.projectRoot
    })
  })
  ipcMain.handle(IPC.convFork, (_event, id: unknown, entries: unknown, root: unknown) =>
    forkConversation(id, entries, typeof root === 'string' ? root : null)
  )
  ipcMain.handle(IPC.convDelete, (_event, id: unknown) => deleteConversation(id))
  ipcMain.handle(IPC.convActive, (_event, root: unknown) =>
    getActiveConversationId(typeof root === 'string' ? root : null)
  )
  ipcMain.handle(IPC.convSetActive, (_event, id: unknown, root: unknown) =>
    setActiveConversation(
      typeof id === 'string' ? id : null,
      typeof root === 'string' ? root : null
    )
  )


  const browser = (): BrowserController => {
    if (collabGuest?.isActive) throw new Error('The browser side panel is host-only in a shared session.')
    if (!browserController) throw new Error('The browser side panel is not available right now.')
    return browserController
  }
  ipcMain.handle(IPC.browserSnapshot, () => browser().snapshot())
  ipcMain.handle(IPC.browserTabNew, (_event, url: unknown) => browser().newTab(url))
  ipcMain.handle(IPC.browserTabClose, (_event, id: unknown) => browser().closeTab(String(id ?? '')))
  ipcMain.handle(IPC.browserTabActivate, (_event, id: unknown) => browser().activateTab(String(id ?? '')))
  ipcMain.handle(IPC.browserNavigate, (_event, url: unknown, tabId: unknown) =>
    browser().navigate(url, tabId)
  )
  ipcMain.handle(IPC.browserBack, () => browser().back())
  ipcMain.handle(IPC.browserForward, () => browser().forward())
  ipcMain.handle(IPC.browserReload, (_event, hard: unknown) => browser().reload(hard))
  ipcMain.handle(IPC.browserStop, () => browser().stop())
  ipcMain.handle(IPC.browserSetBounds, (_event, bounds: unknown) => browser().setBounds(bounds))
  ipcMain.handle(IPC.browserFind, (_event, text: unknown, options: unknown, findNext: unknown) => {
    const opts =
      options && typeof options === 'object'
        ? (options as { forward?: unknown; findNext?: unknown })
        : { forward: options, findNext }
    browser().find(text, opts)
  })
  ipcMain.handle(IPC.browserFindStop, () => browser().stopFind())
  ipcMain.handle(IPC.browserSetMuted, (_event, muted: unknown) => browser().setMuted(muted))
  ipcMain.handle(IPC.browserSetZoom, (_event, factor: unknown) => browser().setZoom(factor))
  ipcMain.handle(IPC.browserHistory, () => browser().getHistory())
  ipcMain.handle(IPC.browserHistoryClear, () => browser().clearHistory())
  ipcMain.handle(IPC.browserDownloads, () => browser().getDownloads())
  ipcMain.handle(IPC.browserDownloadsClear, () => browser().clearDownloads())
  ipcMain.handle(IPC.browserDownloadReveal, (_event, id: unknown) => browser().revealDownload(id))
  ipcMain.handle(IPC.browserCookies, (_event, url: unknown) => browser().cookies(url))
  ipcMain.handle(IPC.browserClearCookies, (_event, url: unknown) => browser().clearCookies(url))
  ipcMain.handle(IPC.browserClearCache, () => browser().clearCache())
  ipcMain.handle(IPC.browserRulesSave, (_event, rules: unknown) => browser().saveRules(rules))
  ipcMain.handle(IPC.browserRecordingStart, (_event, root: unknown) => browser().startRecording(root))
  ipcMain.handle(IPC.browserRecordingStop, () => browser().stopRecording())
  ipcMain.handle(IPC.browserRecordings, () => browser().listRecordings())
  ipcMain.handle(IPC.browserRecordingGet, (_event, id: unknown) => browser().getRecording(id))
  ipcMain.handle(IPC.browserRecordingSetRequirements, (_event, id: unknown, requirements: unknown) =>
    browser().setRecordingRequirements(id, requirements)
  )
  ipcMain.handle(IPC.browserRecordingReveal, (_event, id: unknown) => browser().revealRecording(id))
  ipcMain.handle(IPC.browserRecordingDelete, (_event, id: unknown) => browser().deleteRecording(id))

  ipcMain.handle(IPC.chatPickAttachment, async (_event, root: unknown) => {
    const blocked = blockedMessage()
    if (blocked) throw new Error(blocked)
    if (collabGuest?.isActive) throw new Error('Guest sessions cannot attach local diagrams.')
    return pickChatAttachments(dialogParent(), root)
  })

  ipcMain.handle(IPC.chatCancel, () => {
    if (collabGuest?.isActive) {
      collabGuest.sendChatCancel()
      return
    }
    chatCancellation++
    chat?.cancel()
  })

  ipcMain.handle(IPC.chatReset, () => {
    if (collabGuest?.isActive) throw new Error('Only the host can reset the shared conversation.')
    chatCancellation++
    chat?.reset()
  })

  ipcMain.handle(IPC.chatUndo, () => {
    if (collabGuest?.isActive) return { ok: false, error: 'Only the host can undo file edits.' }
    return chat?.undo() ?? { ok: false, error: 'The chat agent is not ready.' }
  })

  ipcMain.handle(IPC.chatApprove, (_event, id: unknown, allow: unknown) => {
    if (collabGuest?.isActive) throw new Error('Only the host can approve commands and edits.')
    chat?.approve(String(id ?? ''), Boolean(allow))
  })

  ipcMain.handle(IPC.runsCreate, async (_event, request: unknown) => {
    if (!runManager) throw new Error('Runs are not ready.')
    if (collabGuest?.isActive) throw new Error('Background runs are host-only.')
    const blocked = blockedMessage()
    if (blocked) throw new Error(blocked)
    const record = (request ?? {}) as Record<string, unknown>
    return runManager.create({
      task: String(record.task ?? ''),
      root: String(record.root ?? ''),
      autoApprove: record.autoApprove === true,
      verify: record.verify === true
    })
  })

  ipcMain.handle(IPC.runsList, () => {
    if (collabGuest?.isActive) return []
    return runManager?.list() ?? []
  })

  ipcMain.handle(IPC.runsCancel, (_event, id: unknown) => {
    if (collabGuest?.isActive) return
    runManager?.cancel(String(id ?? ''))
  })

  ipcMain.handle(IPC.runsPause, (_event, id: unknown) => {
    if (collabGuest?.isActive) return
    runManager?.pause(String(id ?? ''))
  })

  ipcMain.handle(IPC.runsResume, (_event, id: unknown) => {
    if (collabGuest?.isActive) return
    runManager?.resume(String(id ?? ''))
  })

  ipcMain.handle(IPC.runsSteer, (_event, id: unknown, text: unknown) => {
    if (!runManager) throw new Error('Runs are not ready.')
    if (collabGuest?.isActive) throw new Error('Background runs are host-only.')
    return runManager.steer(String(id ?? ''), String(text ?? ''))
  })

  ipcMain.handle(IPC.runsApprove, (_event, id: unknown, approvalId: unknown, allow: unknown) => {
    if (collabGuest?.isActive) return
    runManager?.approve(String(id ?? ''), String(approvalId ?? ''), Boolean(allow))
  })

  ipcMain.handle(IPC.runsDiff, (_event, id: unknown) => {
    if (collabGuest?.isActive) return { files: [], diff: '', truncated: false, error: 'Background runs are host-only.' }
    if (!runManager) {
      return { files: [], diff: '', truncated: false, error: 'Runs are not ready.' }
    }
    return runManager.diff(String(id ?? ''))
  })

  ipcMain.handle(IPC.runsMerge, async (_event, id: unknown) => {
    if (!runManager) throw new Error('Runs are not ready.')
    if (collabGuest?.isActive) throw new Error('Background runs are host-only.')
    const blocked = blockedMessage()
    if (blocked) throw new Error(blocked)
    return runManager.merge(String(id ?? ''))
  })

  ipcMain.handle(IPC.runsDiscard, (_event, id: unknown) => {
    if (collabGuest?.isActive) throw new Error('Background runs are host-only.')
    return runManager?.discard(String(id ?? ''))
  })

  ipcMain.handle(IPC.runsRemove, (_event, id: unknown) => {
    if (collabGuest?.isActive) throw new Error('Background runs are host-only.')
    runManager?.remove(String(id ?? ''))
  })

  ipcMain.handle(IPC.runsVerify, async (_event, id: unknown) => {
    if (!runManager) throw new Error('Runs are not ready.')
    if (collabGuest?.isActive) throw new Error('Background runs are host-only.')
    const blocked = blockedMessage()
    if (blocked) throw new Error(blocked)
    return runManager.verify(String(id ?? ''))
  })

  ipcMain.handle(IPC.runsVerifyImage, (_event, id: unknown, name: unknown) => {
    if (!runManager || collabGuest?.isActive) return null
    return runManager.verifyImage(String(id ?? ''), String(name ?? ''))
  })

  ipcMain.handle(IPC.qaStart, async (_event, root: unknown) => {
    if (!qaManager) throw new Error('QA is not ready.')
    if (collabGuest?.isActive) throw new Error('QA runs are host-only.')
    const blocked = blockedMessage()
    if (blocked) throw new Error(blocked)
    return qaManager.start(String(root ?? ''))
  })

  ipcMain.handle(IPC.qaList, () => {
    if (!qaManager || collabGuest?.isActive) return []
    return qaManager.list()
  })

  ipcMain.handle(IPC.qaCancel, (_event, id: unknown) => {
    if (!qaManager || collabGuest?.isActive) return null
    return qaManager.cancel(String(id ?? ''))
  })

  ipcMain.handle(IPC.qaFix, async (_event, id: unknown) => {
    if (!qaManager) throw new Error('QA is not ready.')
    if (collabGuest?.isActive) throw new Error('Fix handoff is host-only.')
    const blocked = blockedMessage()
    if (blocked) throw new Error(blocked)
    return qaManager.fixHandoff(String(id ?? ''))
  })

  ipcMain.handle(IPC.qaImage, (_event, id: unknown, name: unknown) => {
    if (!qaManager || collabGuest?.isActive) return null
    return qaManager.image(String(id ?? ''), String(name ?? ''))
  })

  ipcMain.handle(IPC.plansStatus, () => {
    if (collabGuest?.isActive) {
      return { kind: 'file', postgresConfigured: false, error: 'Planning is host-only in a shared session.' }
    }
    if (!planManager) {
      return { kind: 'file', postgresConfigured: false, error: 'Plans are not ready.' }
    }
    return planManager.status()
  })

  ipcMain.handle(IPC.plansList, () => {
    if (collabGuest?.isActive) return []
    return planManager?.list() ?? []
  })
  ipcMain.handle(IPC.artifactsList, async (_event, roots: unknown) => {
    if (collabGuest?.isActive) return []
    const safeRoots = Array.isArray(roots)
      ? roots.filter((root): root is string => typeof root === 'string' && root.length > 0).slice(0, 20)
      : []
    const allPlans = planManager ? await planManager.list().catch(() => []) : []
    const plans = allPlans.filter((plan) =>
      safeRoots.some((root) => sameRoot(plan.root, root))
    )
    const designs: Array<{ root: string; path: string; text: string }> = []
    for (const root of safeRoots) {
      const design = await readDesignDoc(root).catch(() => ({ path: '', text: '' }))
      if (design.text.trim()) designs.push({ root, ...design })
    }
    if (!designs.length && !safeRoots.length) {
      const design = await readDesignDoc().catch(() => ({ path: '', text: '' }))
      if (design.text.trim()) designs.push({ root: '', ...design })
    }
    return listArtifacts(safeRoots, plans, designs)
  })

  ipcMain.handle(IPC.artifactsImage, async (_event, path: unknown) => {
    if (collabGuest?.isActive) return null
    const raw = typeof path === 'string' ? path.trim() : ''
    if (!raw) return null
    const resolved = resolve(raw)
    if (!resolved.includes(`${sep}.smartide${sep}artifacts${sep}`)) return null
    return imageDataUrlForPath(resolved)
  })

  ipcMain.handle(IPC.memoryList, async (_event, root: unknown) => {
    if (!projectMemoryDir || collabGuest?.isActive) return []
    const rootPath = typeof root === 'string' ? root.trim() : ''
    if (!rootPath) return []
    return listProjectMemory(projectMemoryDir, rootPath)
  })

  ipcMain.handle(IPC.memoryAdd, async (_event, root: unknown, input: unknown) => {
    if (collabGuest?.isActive) return { ok: false, error: 'Project memory is host-only.' }
    const blocked = blockedMessage()
    if (blocked) return { ok: false, error: blocked }
    const rootPath = typeof root === 'string' ? root.trim() : ''
    if (!rootPath) return { ok: false, error: 'Open a project folder first.' }
    const record = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
    try {
      const entry = await rememberProject(projectMemoryDir, rootPath, {
        kind: record.kind,
        text: record.text,
        source: 'user'
      })
      return { ok: true, entry }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle(IPC.memoryRemove, async (_event, root: unknown, id: unknown) => {
    if (collabGuest?.isActive) throw new Error('Project memory is host-only.')
    const blocked = blockedMessage()
    if (blocked) throw new Error(blocked)
    const rootPath = typeof root === 'string' ? root.trim() : ''
    if (!rootPath || !projectMemoryDir) return false
    return removeProjectMemory(projectMemoryDir, rootPath, String(id ?? ''))
  })

  ipcMain.handle(IPC.checkpointsList, async (_event, roots: unknown) => {
    if (!checkpointManager || collabGuest?.isActive) return []
    const safeRoots = Array.isArray(roots)
      ? roots.filter((root): root is string => typeof root === 'string' && root.length > 0).slice(0, 20)
      : []
    return checkpointManager.list(safeRoots)
  })

  ipcMain.handle(IPC.checkpointsRestore, async (_event, id: unknown, roots: unknown) => {
    if (!checkpointManager) {
      return { ok: false, restored: 0, deleted: 0, error: 'Checkpoints are not ready yet.' }
    }
    if (collabGuest?.isActive) throw new Error('Checkpoints are host-only.')
    const blocked = blockedMessage()
    if (blocked) return { ok: false, restored: 0, deleted: 0, error: blocked }
    if (chat?.isBusy) {
      return { ok: false, restored: 0, deleted: 0, error: 'Stop the current run before restoring a checkpoint.' }
    }
    const safeRoots = Array.isArray(roots)
      ? roots.filter((root): root is string => typeof root === 'string' && root.length > 0).slice(0, 20)
      : []
    const result = await checkpointManager.restore(String(id ?? ''), safeRoots)
    if (result.ok) {
      chat?.resetBackups()
      await pushRestoredEditorFiles(result.paths)
      sendIde(IPC.checkpointsChanged)
    }
    return result
  })

  const deliveryManager = (event: Electron.IpcMainInvokeEvent, root: string, write = true): PlanManager => {
    if (!planManager) throw new Error('Plans are not ready.')
    if (collabGuest?.isActive || event.sender !== mainWindow?.webContents) throw new Error('Planning is host-only.')
    if (!sameRoot(root, activeDesignRoot())) throw new Error('Reopen the active project before managing its plans.')
    const blocked = write && blockedMessage()
    if (blocked) throw new Error(blocked)
    return planManager
  }
  const recentRequests = new Map<string, string>()
  const posting = new Set<string>()
  const trackerStatus = (scope: string): AtlassianStatus => {
    const account = readTracker(scope)
    return { site: account?.site ?? '', email: account?.email ?? '', issue: account?.issue ?? '',
      pageId: account?.pageId ?? '', requestUrl: recentRequests.get(scope) ?? '' }
  }
  const trackerAccount = (event: Electron.IpcMainInvokeEvent, root: string) => {
    deliveryManager(event, root)
    const account = readTracker(scopeDirName(root))
    if (!account) throw new Error('Connect this workspace to Atlassian Cloud first.')
    return account
  }
  ipcMain.handle(IPC.trackerStatus, (event, root: string) => {
    deliveryManager(event, root, false)
    return trackerStatus(scopeDirName(root))
  })
  ipcMain.handle(IPC.trackerConnect, async (event, root: string, login: Pick<TrackerAccount, 'site' | 'email' | 'token'> | null) => {
    deliveryManager(event, root)
    const scope = scopeDirName(root)
    if (login === null) saveTracker(scope, null)
    else {
      const account = { site: trackerSite(login.site), email: login.email.trim(), token: login.token.trim(), issue: '', pageId: '' }
      await trackerClient(account, resolveUrlAllowlist()).verify()
      deliveryManager(event, root)
      saveTracker(scope, account)
    }
    return trackerStatus(scope)
  })
  ipcMain.handle(IPC.trackerTasks, (event, root: string, cursor?: string, issue?: string) =>
    trackerClient(trackerAccount(event, root), resolveUrlAllowlist()).tasks(cursor, issue))
  ipcMain.handle(IPC.trackerTransitions, (event, root: string, key: string) =>
    trackerClient(trackerAccount(event, root), resolveUrlAllowlist()).transitions(key))
  ipcMain.handle(IPC.trackerLink, async (event, root: string, site: string, issue: string, page: string) => {
    const account = trackerAccount(event, root)
    if (site !== account.site) throw new Error('Reconnect to the correct site.')
    const key = issue ? issueKey(issue) : ''
    const pageId = await trackerClient(account, resolveUrlAllowlist()).resolvePage(page)
    const current = trackerAccount(event, root)
    if (current.site !== site || current.email !== account.email || current.token !== account.token ||
        current.issue !== account.issue || current.pageId !== account.pageId) throw new Error('Workspace links changed. Reopen the tracker.')
    account.issue = key
    account.pageId = pageId
    const scope = scopeDirName(root)
    saveTracker(scope, account)
    return trackerStatus(scope)
  })
  const workScope = (event: Electron.IpcMainInvokeEvent, root: string, write = false) => {
    deliveryManager(event, root, write)
    if (event.senderFrame !== event.sender.mainFrame) throw new Error('Open this action in the main workspace.')
  }
  ipcMain.handle(IPC.trackerOrigin, async (event, root: string) => {
    workScope(event, root)
    return (await issueOrigin(root))?.origin ?? null
  })
  const checkedOrigin = async (event: Electron.IpcMainInvokeEvent, root: string, expected: string) => {
    workScope(event, root)
    const remote = await issueOrigin(root)
    workScope(event, root)
    if (!remote || remote.origin !== expected) throw new Error('Repository changed. Reopen the tracker.')
    return remote
  }
  ipcMain.handle(IPC.trackerIssue, async (event, root: string, origin: string, number: number) => {
    if (typeof number !== 'number') throw new Error('Enter an issue number.')
    const remote = await checkedOrigin(event, root, origin)
    return repositoryIssue(remote, number, resolveUrlAllowlist())
  })
  ipcMain.handle(IPC.trackerSuggest, async (event, root: string, page: boolean, title: string, details: string) => {
    workScope(event, root, true)
    if (typeof title !== 'string' || title.length > 255 || typeof details !== 'string' || details.length > 20_000 ||
        !(title.trim() || details.trim())) throw new Error('Describe the request in up to 20,000 characters.')
    const monitor = mayaSessions?.monitor
    const suggestion = await suggestWorkText(page === true, title, details)
    workScope(event, root)
    if (monitor !== mayaSessions?.monitor) throw new Error('Maya session changed.')
    return suggestion
  })
  ipcMain.handle(IPC.trackerCreate, async (event, root: string, draft: WorkDraft) => {
    workScope(event, root, true)
    const scope = scopeDirName(root)
    if (posting.has(scope)) throw new Error('An update is already pending.')
    posting.add(scope)
    try {
      const confirm = async (message: string, detail: string, action: string) => {
        workScope(event, root, true)
        if (!mainWindow) return false
        const result = await dialog.showMessageBox(mainWindow, { type: 'question', defaultId: 0, cancelId: 0,
          buttons: ['Cancel', action], message, detail })
        return result.response === 1
      }
      if (draft.destination === 'Git') {
        const { title, details, origin } = draft
        if (typeof title !== 'string' || !title.trim() || title.length > 255 || /[\x00-\x1f\x7f]/.test(title) ||
            typeof details !== 'string' || !details.trim() || details.length > 4000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(details)) {
          throw new Error('Enter a title (up to 255 characters) and details (up to 4,000 characters).')
        }
        const remote = await checkedOrigin(event, root, origin)
        const token = tokenFor(remote.host)
        if (!token) throw new Error('Add a GitHub or GitLab token in Settings first.')
        if (!await confirm(`Create an issue in ${origin}?`, `${origin}\n\n${title}\n\n${details}`, 'Create issue')) return null
        const current = await checkedOrigin(event, root, origin)
        workScope(event, root, true)
        if (current.host !== remote.host || tokenFor(current.host) !== token) throw new Error('Git account changed. Reopen the tracker.')
        const issue = await repositoryIssue(current, { title, details }, resolveUrlAllowlist())
        return { id: `#${issue.number}`, url: issue.url }
      }
      const account = trackerAccount(event, root)
      return await trackerClient(account, resolveUrlAllowlist()).create(draft, async (target, message) => {
        const action = draft.destination === 'Jira' ? 'Create issue' : 'Publish page'
        if (!await confirm(`${action} as ${account.email}?`, `${target}\n\n${message}`, action)) return false
        workScope(event, root, true)
        const current = trackerAccount(event, root)
        if (current.site !== account.site || current.email !== account.email || current.token !== account.token ||
            current.issue !== account.issue || current.pageId !== account.pageId) throw new Error('Workspace links changed. Reopen the tracker.')
        const policy = checkExternalUrl(account.site, resolveUrlAllowlist())
        if (!policy.allowed) throw new Error(policy.reason)
        return true
      })
    } finally {
      posting.delete(scope)
    }
  })
  ipcMain.handle(IPC.trackerPost, async (event, root: string, update: TrackerPost) => {
    const account = trackerAccount(event, root)
    const scope = scopeDirName(root)
    if (posting.has(scope)) throw new Error('An update is already pending.')
    posting.add(scope)
    try {
      const posted = await trackerClient(account, resolveUrlAllowlist()).post(update, async (target, message) => {
        if (!mainWindow) return false
        const result = await dialog.showMessageBox(mainWindow, { type: 'question', defaultId: 0, cancelId: 0,
          buttons: ['Cancel', `Send to ${update.destination}`], message: `Post as ${account.email}?`, detail: `${target}\n\n${message}` })
        if (result.response !== 1) return false
        const current = trackerAccount(event, root)
        return current.site === account.site && current.email === account.email && current.token === account.token &&
          current.issue === account.issue && current.pageId === account.pageId
      })
      if (posted) void mayaSessions?.monitor?.recordEpisode({ root, kind: 'review', severity: 'ok', title: `${update.destination} updated`,
        detail: `${update.destination === 'Jira' ? account.issue : `Page ${account.pageId}`} · ${update.destination === 'Jira' && update.transition ? 'Workflow transition and comment' : 'Comment'}` }, 'tracker-post')
      return posted
    } finally {
      posting.delete(scope)
    }
  })
  const rememberVersion = (version: PlanVersion): PlanVersion => {
    const { plan, state, revision, baseSha, validation } = version
    const title = `${state === 'published' ? 'Approved' : 'Drafted'} ${version.version} · revision ${revision}`
    void mayaSessions?.monitor?.recordRequest(`${plan.title} · ${plan.steps.length} steps · ${baseSha.slice(0, 10)} · ${validation.uncovered.length} uncovered`, plan.root, title, 'plan')
    return version
  }
  ipcMain.handle(IPC.plansHistory, (event, root: string) => deliveryManager(event, root, false).history(root))
  ipcMain.handle(IPC.plansDiscover, (event, root: string, goal: string, mode: import('../shared/mayaTeam').TeamMode) =>
    deliveryManager(event, root).discover(root, goal, mode))
  ipcMain.handle(IPC.plansPrepareTeam, (event, root: string, id: string, answers: string[], parentId?: string) =>
    deliveryManager(event, root).prepareTeam(root, id, answers, parentId).then(rememberVersion))
  ipcMain.handle(IPC.plansDecideTeam, (event, root: string, id: string, approved: boolean) =>
    deliveryManager(event, root).decideTeam(root, id, approved))
  ipcMain.handle(IPC.plansPrepare, (event, root: string, goal: string, parentId?: string) =>
    deliveryManager(event, root).prepare(root, goal, parentId).then(rememberVersion))
  ipcMain.handle(IPC.plansRevise, (event, root: string, id: string, changes: PlanTaskEdit[]) =>
    deliveryManager(event, root).revise(root, id, changes).then(rememberVersion))
  ipcMain.handle(IPC.plansPublish, (event, root: string, id: string) =>
    deliveryManager(event, root).publish(root, id).then(rememberVersion))
  ipcMain.handle(IPC.plansBuild, (event, root: string, id: string) => deliveryManager(event, root).build(root, id))
  ipcMain.handle(IPC.plansIntegrate, (event, root: string, id: string) => deliveryManager(event, root).integrate(root, id))
  ipcMain.handle(IPC.plansHold, (event, root: string, id: string, hold: boolean) => deliveryManager(event, root).hold(root, id, hold))
  ipcMain.handle(IPC.plansReviewUx, (event, root: string, id: string, sha: string, approved: boolean) =>
    deliveryManager(event, root).reviewUx(root, id, sha, approved))

  ipcMain.handle(IPC.plansCreate, async (_event, request: unknown) => {
    if (!planManager) throw new Error('Plans are not ready.')
    if (collabGuest?.isActive) throw new Error('Planning is host-only.')
    const blocked = blockedMessage()
    if (blocked) throw new Error(blocked)
    const record = (request ?? {}) as Record<string, unknown>
    return planManager.create(
      String(record.goal ?? ''),
      String(record.root ?? ''),
      record.autoApprove === true
    )
  })

  ipcMain.handle(IPC.plansApprove, (_event, id: unknown) => {
    if (!planManager) throw new Error('Plans are not ready.')
    if (collabGuest?.isActive) throw new Error('Planning is host-only.')
    const blocked = blockedMessage()
    if (blocked) throw new Error(blocked)
    return planManager.approve(String(id ?? ''))
  })

  ipcMain.handle(IPC.plansResume, (_event, id: unknown) => {
    if (!planManager) throw new Error('Plans are not ready.')
    if (collabGuest?.isActive) throw new Error('Planning is host-only.')
    const blocked = blockedMessage()
    if (blocked) throw new Error(blocked)
    return planManager.resume(String(id ?? ''))
  })

  ipcMain.handle(IPC.plansCancel, (_event, id: unknown) => {
    if (!planManager) throw new Error('Plans are not ready.')
    if (collabGuest?.isActive) throw new Error('Planning is host-only.')
    return planManager.cancel(String(id ?? ''))
  })

  ipcMain.handle(IPC.plansMerge, (_event, id: unknown) => {
    if (!planManager) throw new Error('Plans are not ready.')
    if (collabGuest?.isActive) throw new Error('Planning is host-only.')
    const blocked = blockedMessage()
    if (blocked) throw new Error(blocked)
    return planManager.merge(String(id ?? ''))
  })

  ipcMain.handle(IPC.plansValidate, (_event, id: unknown) => {
    if (collabGuest?.isActive) throw new Error('Planning is host-only in a shared session.')
    if (!planManager) throw new Error('Plans are not ready.')
    return planManager.validate(String(id ?? ''))
  })

  ipcMain.handle(IPC.plansRemove, (_event, id: unknown) => {
    if (collabGuest?.isActive) throw new Error('Planning is host-only.')
    return planManager?.remove(String(id ?? ''))
  })

  ipcMain.handle(IPC.plansSetStepOptions, (_event, request: unknown) => {
    if (collabGuest?.isActive) throw new Error('Planning is host-only.')
    if (!planManager) throw new Error('Plans are not ready.')
    const payload = (request ?? {}) as {
      planId?: unknown
      stepId?: unknown
      provider?: unknown
      model?: unknown
      subagent?: unknown
    }
    return planManager.setStepOptions(String(payload.planId ?? ''), String(payload.stepId ?? ''), {
      provider: payload.provider,
      model: payload.model,
      subagent: payload.subagent
    })
  })

  ipcMain.handle(IPC.subagentsList, () => {
    if (collabGuest?.isActive) return []
    return listSubagents()
  })

  ipcMain.handle(IPC.subagentsSave, (_event, input: unknown) => {
    if (collabGuest?.isActive) throw new Error('Subagents are host-only.')
    return saveSubagent((input ?? {}) as SubagentInput)
  })

  ipcMain.handle(IPC.subagentsRemove, (_event, id: unknown) => {
    if (collabGuest?.isActive) throw new Error('Subagents are host-only.')
    return removeSubagent(String(id ?? ''))
  })

  ipcMain.handle(IPC.workflowsList, () => {
    if (collabGuest?.isActive) return { workflows: [], runs: [] }
    return workflowManager?.snapshot() ?? { workflows: [], runs: [] }
  })

  ipcMain.handle(IPC.workflowsSave, (_event, input: unknown) => {
    if (collabGuest?.isActive) throw new Error('Workflows are host-only.')
    if (!workflowManager) throw new Error('Workflows are not ready.')
    return workflowManager.save((input ?? {}) as WorkflowSaveInput)
  })

  ipcMain.handle(IPC.workflowsRemove, (_event, id: unknown) => {
    if (collabGuest?.isActive) throw new Error('Workflows are host-only.')
    if (!workflowManager) throw new Error('Workflows are not ready.')
    return workflowManager.remove(id)
  })

  ipcMain.handle(IPC.workflowsRun, (_event, id: unknown) => {
    if (collabGuest?.isActive) throw new Error('Workflows are host-only.')
    if (!workflowManager) throw new Error('Workflows are not ready.')
    if (isLicenseBlocked()) throw new Error('The trial has ended. Enter a licence key before running workflows.')
    return workflowManager.run(id)
  })

  ipcMain.handle(IPC.workflowsCancelRun, (_event, id: unknown) => {
    if (collabGuest?.isActive) throw new Error('Workflows are host-only in a shared session.')
    if (!workflowManager) throw new Error('Workflows are not ready.')
    return workflowManager.cancelRun(id)
  })

  ipcMain.handle(IPC.automationsList, () => {
    if (collabGuest?.isActive) return []
    return automationManager?.list() ?? []
  })

  ipcMain.handle(IPC.automationsSave, (_event, input: unknown) => {
    if (collabGuest?.isActive) throw new Error('Automations are host-only.')
    if (!automationManager) throw new Error('Automations are not ready.')
    return automationManager.save((input ?? {}) as AutomationSaveInput)
  })

  ipcMain.handle(IPC.automationsRemove, (_event, id: unknown) => {
    if (collabGuest?.isActive) throw new Error('Automations are host-only.')
    if (!automationManager) throw new Error('Automations are not ready.')
    return automationManager.remove(id)
  })

  ipcMain.handle(IPC.automationsSetEnabled, (_event, id: unknown, enabled: unknown) => {
    if (collabGuest?.isActive) throw new Error('Automations are host-only.')
    if (!automationManager) throw new Error('Automations are not ready.')
    return automationManager.setEnabled(id, enabled)
  })

  ipcMain.handle(IPC.automationsRunNow, (_event, id: unknown) => {
    if (collabGuest?.isActive) throw new Error('Automations are host-only.')
    if (!automationManager) throw new Error('Automations are not ready.')
    return automationManager.runNow(id)
  })

  ipcMain.handle(IPC.pluginsCatalog, () => {
    if (collabGuest?.isActive) throw new Error('Plugins are host-only in a shared session.')
    return listMarketplace()
  })

  ipcMain.handle(IPC.pluginsRefresh, (_event, url: unknown) => {
    if (collabGuest?.isActive) throw new Error('Plugins are host-only in a shared session.')
    return refreshMarketplace(url)
  })

  ipcMain.handle(IPC.pluginsInstall, (_event, manifest: unknown) => {
    if (collabGuest?.isActive) throw new Error('Plugins are host-only.')
    return installPlugin(manifest)
  })

  ipcMain.handle(IPC.pluginsUninstall, (_event, id: unknown) => {
    if (collabGuest?.isActive) throw new Error('Plugins are host-only.')
    return uninstallPlugin(id)
  })

  ipcMain.handle(IPC.pluginsSetEnabled, (_event, id: unknown, enabled: unknown) => {
    if (collabGuest?.isActive) throw new Error('Plugins are host-only.')
    return setPluginEnabled(id, enabled)
  })

  ipcMain.handle(IPC.remoteList, () => {
    if (collabGuest?.isActive) return []
    return listRemoteHosts()
  })

  ipcMain.handle(IPC.remoteSave, (_event, input: unknown) => {
    if (collabGuest?.isActive) throw new Error('Remote hosts are host-only.')
    return saveRemoteHost((input ?? {}) as RemoteHostSaveInput)
  })

  ipcMain.handle(IPC.remoteRemove, (_event, id: unknown) => {
    if (collabGuest?.isActive) throw new Error('Remote hosts are host-only.')
    return removeRemoteHost(id)
  })

  ipcMain.handle(IPC.remoteTest, (_event, id: unknown) => {
    if (collabGuest?.isActive) throw new Error('Remote hosts are host-only.')
    return testRemoteHost(id)
  })

  ipcMain.handle(IPC.remoteBrowse, (_event, id: unknown, path: unknown) => {
    if (collabGuest?.isActive) throw new Error('Remote hosts are host-only.')
    return browseRemoteHost(id, path)
  })

  ipcMain.handle(IPC.remoteRun, (_event, id: unknown, command: unknown) => {
    if (collabGuest?.isActive) throw new Error('Remote hosts are host-only.')
    return runRemoteHostCommand(id, command)
  })

  ipcMain.handle(IPC.cloudAgentsStatus, () => {
    if (collabGuest?.isActive) throw new Error('Cloud agents are host-only in a shared session.')
    return getCloudAgentConnection()
  })

  ipcMain.handle(IPC.cloudAgentsSave, (_event, input: unknown) => {
    if (collabGuest?.isActive) throw new Error('Cloud agents are host-only.')
    return saveCloudAgentConnection((input ?? {}) as CloudAgentConnectionInput)
  })

  ipcMain.handle(IPC.cloudAgentsTest, (_event, input: unknown) => {
    if (collabGuest?.isActive) throw new Error('Cloud agents are host-only.')
    return testCloudAgentConnection((input ?? {}) as CloudAgentConnectionInput)
  })

  ipcMain.handle(IPC.cloudAgentsSnapshot, () => {
    if (collabGuest?.isActive) throw new Error('Cloud agents are host-only in a shared session.')
    return getCloudAgentSnapshot()
  })

  ipcMain.handle(IPC.cloudAgentsCreate, (_event, input: unknown) => {
    if (collabGuest?.isActive) throw new Error('Cloud agents are host-only.')
    return createCloudAgentJob((input ?? {}) as CloudAgentJobInput)
  })

  ipcMain.handle(IPC.cloudAgentsCancel, (_event, id: unknown) => {
    if (collabGuest?.isActive) throw new Error('Cloud agents are host-only.')
    return cancelCloudAgentJob(id)
  })

  ipcMain.handle(IPC.cloudAgentsRemove, (_event, id: unknown) => {
    if (collabGuest?.isActive) throw new Error('Cloud agents are host-only.')
    return deleteCloudAgentJob(id)
  })

  ipcMain.handle(IPC.demoDetect, async (_event, root: unknown) => {
    if (collabGuest?.isActive) throw new Error('The demo runner is host-only in a shared session.')
    if (!demoManager) return null
    return demoManager.detect(String(root ?? ''))
  })

  ipcMain.handle(IPC.demoStatus, () => {
    if (collabGuest?.isActive) throw new Error('The demo runner is host-only in a shared session.')
    return (
      demoManager?.status() ?? {
        state: 'idle',
        target: 'local',
        kind: null,
        root: '',
        command: null,
        label: null,
        port: null,
        url: null,
        error: null,
        pid: null,
        lines: []
      }
    )
  })

  ipcMain.handle(IPC.demoStart, async (_event, request: unknown) => {
    if (!demoManager) throw new Error('The demo runner is not ready.')
    if (collabGuest?.isActive) throw new Error('The demo runner is host-only.')
    const record = (request ?? {}) as Record<string, unknown>
    const target = record.target === 'wsl' ? 'wsl' : 'local'
    const planId = String(record.planId ?? '').trim() || null
    let root = String(record.root ?? '').trim()
    if (planId) {
      const plan = (await planManager?.list())?.find((candidate) => candidate.id === planId)
      if (!plan) throw new Error('Plan not found.')
      if (plan.status !== 'done' || !plan.merged) {
        throw new Error('Merge the plan into the main branch before running the demo.')
      }
      root = plan.root
    }
    if (!root) throw new Error('Choose a project folder first.')
    return demoManager.start({ root, target, planId })
  })

  ipcMain.handle(IPC.demoStop, () => {
    if (collabGuest?.isActive) return
    return demoManager?.stop() ?? null
  })

  ipcMain.handle(IPC.demoExport, async (_event, root: unknown) => {
    if (!demoManager) throw new Error('The demo runner is not ready.')
    if (collabGuest?.isActive) throw new Error('Saving a demo bundle is host-only.')
    return demoManager.exportBundle(String(root ?? ''))
  })

  ipcMain.handle(IPC.demoOpen, async (_event, url: unknown) => {
    if (collabGuest?.isActive) throw new Error('The demo runner is host-only in a shared session.')
    const value = String(url ?? '')
    if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(value)) {
      throw new Error('Only local demo links can be opened.')
    }
    await shell.openExternal(value)
  })

  ipcMain.handle(IPC.phoneStatus, () => {
    if (collabGuest?.isActive) {
      return { enabled: false, running: false, port: null, addresses: [], paired: 0, clients: 0, qrActive: false }
    }
    return (
      phone?.status() ?? {
        enabled: false,
        running: false,
        port: null,
        addresses: [],
        paired: 0,
        clients: 0,
        qrActive: false
      }
    )
  })

  ipcMain.handle(IPC.phonePairing, () => {
    if (collabGuest?.isActive) return { ok: false, error: 'The phone bridge is host-only in a shared session.' }
    return phone?.pairing() ?? { ok: false, error: 'Phone bridge is off.' }
  })

  ipcMain.handle(IPC.collabStatus, () => collabState())

  ipcMain.handle(IPC.collabProjects, () => (collabGuest?.isActive ? collabGuest.projectTrees : []))

  ipcMain.on(IPC.collabRoots, (_event, roots: unknown) => {
    if (collabGuest?.isActive) return
    const list = Array.isArray(roots)
      ? roots.filter((root): root is string => typeof root === 'string' && root.trim().length > 0)
      : []
    collabRootsCache = list
    if (!collabHost?.active) return
    void collabHost.updateRoots(list)
  })

  ipcMain.handle(IPC.collabKnownRoots, () => (collabGuest?.isActive ? [] : collabRootsCache))

  ipcMain.handle(
    IPC.collabStart,
    async (_event, roots: unknown): Promise<CollabActionResult> => {
      try {
        if (collabGuest?.isActive) throw new Error('Leave the joined session before hosting.')
        const list = Array.isArray(roots)
          ? roots.filter((root): root is string => typeof root === 'string' && root.trim().length > 0)
          : []
        collabRootsCache = list
        collabHost ??= new CollabHost(
          (update) => pushCollab(update),
          (filePath, content) => sendIde(IPC.editorFileChanged, { path: filePath, content, live: true }),
          {
            send: (text, context, sink) => {
              void chat?.sendMessage(
                text,
                context,
                (channel, ...args) => {
                  sink(channel, ...args)
                  sendIde(channel, ...args)
                },
                { allowPlan: false }
              )
            },
            cancel: () => chat?.cancel()
          },
          meetHostSink,
          (event) => getRemoteInput().send(event)
        )
        const state = await collabHost.start(list)
        pushCollab({ state })
        return { ok: true, state }
      } catch (error) {
        if (collabHost) {
          await collabHost.stop().catch(() => undefined)
          collabHost = null
        }
        return { ok: false, state: { role: 'none' }, error: errorText(error) }
      }
    }
  )

  ipcMain.handle(IPC.collabStop, async (): Promise<CollabActionResult> => {
    try {
      remoteInput?.stop()
      if (!collabHost) return { ok: true, state: { role: 'none' } }
      const state = await collabHost.stop()
      collabHost = null
      return { ok: true, state }
    } catch (error) {
      collabHost = null
      return { ok: false, state: { role: 'none' }, error: errorText(error) }
    }
  })

  ipcMain.handle(
    IPC.collabJoin,
    async (_event, invite: unknown, name: unknown): Promise<CollabActionResult> => {
      try {
        if (collabHost?.active) throw new Error('Stop sharing before joining another session.')
        collabGuest ??= new CollabClient(sendIde, (update) => pushCollab(update), sendOverlay)
        const state = await collabGuest.join(String(invite ?? ''), String(name ?? ''))
        rememberDesignRoot(null)
        void mayaSessions?.select(null, [])
        return { ok: true, state }
      } catch (error) {
        if (collabGuest) {
          await collabGuest.leave().catch(() => undefined)
          collabGuest = null
        }
        return { ok: false, state: { role: 'none' }, error: errorText(error) }
      }
    }
  )

  ipcMain.handle(IPC.collabLeave, async (): Promise<CollabActionResult> => {
    try {
      remoteInput?.stop()
      if (!collabGuest) return { ok: true, state: { role: 'none' } }
      const state = await collabGuest.leave()
      collabGuest = null
      return { ok: true, state }
    } catch (error) {
      collabGuest = null
      return { ok: false, state: { role: 'none' }, error: errorText(error) }
    }
  })

  ipcMain.handle(IPC.meetJoin, (_event, raw: unknown) => {
    const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
    const audio = source.audio === true
    const muted = audio && source.muted === true
    const speaker = source.speaker === true
    if (collabHost?.active) {
      collabHost.hostJoinMeet(audio, muted, speaker)
      return
    }
    if (collabGuest?.isActive) {
      collabGuest.sendMeetJoin(audio, muted, speaker)
      return
    }
    throw new Error('Start or join a live session before opening the meeting room.')
  })

  ipcMain.handle(IPC.meetFakeMedia, () => process.env.SMARTIDE_E2E_FAKE_MEDIA === '1')

  ipcMain.handle(IPC.meetFullscreen, (_event, raw: unknown) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return false
    const enabled = raw === true
    // Transparent windows cannot enter OS fullscreen on Windows, so cover the display with bounds instead.
    if (enabled) {
      if (!overlayBoundsBeforeFull) {
        overlayBoundsBeforeFull = {
          bounds: overlayWindow.getBounds(),
          maximized: overlayWindow.isMaximized()
        }
      }
      const bounds = screen.getDisplayMatching(overlayWindow.getBounds()).bounds
      overlayWindow.setBounds(bounds)
      overlayWindow.setAlwaysOnTop(true, 'screen-saver')
      return true
    }
    const previous = overlayBoundsBeforeFull
    overlayBoundsBeforeFull = null
    if (previous) {
      if (previous.maximized) overlayWindow.maximize()
      else overlayWindow.setBounds(previous.bounds)
    }
    return false
  })

  ipcMain.handle(IPC.meetStatusGet, () => meetStatusCache)
  ipcMain.on(IPC.meetStatusSet, (_event, raw: unknown) => {
    const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
    meetStatusCache = {
      joined: source.joined === true,
      muted: source.muted === true,
      micAvailable: source.micAvailable === true
    }
    sendIde(IPC.meetStatus, meetStatusCache)
  })
  ipcMain.on(IPC.meetMicToggle, () => sendOverlay(IPC.meetCommand, 'toggle-mic'))

  ipcMain.handle(IPC.meetLeave, () => {
    if (collabHost?.active) collabHost.hostLeaveMeet()
    else if (collabGuest?.isActive) collabGuest.sendMeetLeave()
  })

  ipcMain.on(IPC.meetState, (_event, raw: unknown) => {
    if (collabHost?.active) collabHost.hostMeetState(raw)
    else if (collabGuest?.isActive) collabGuest.sendMeetState(raw as MeetStateUpdate)
  })

  ipcMain.on(IPC.meetSignal, (_event, to: unknown, data: unknown) => {
    if (typeof to !== 'string' || !to) return
    if (collabHost?.active) collabHost.hostMeetSignal(to, data)
    else if (collabGuest?.isActive) collabGuest.sendMeetSignal(to, data as MeetSignalPayload)
  })

  ipcMain.on(IPC.meetChat, (_event, text: unknown) => {
    if (typeof text !== 'string') return
    if (collabHost?.active) collabHost.hostMeetChat(text)
    else if (collabGuest?.isActive) collabGuest.sendMeetChat(text)
  })

  ipcMain.on(IPC.meetControlRequest, () => {
    if (collabGuest?.isActive) collabGuest.sendMeetControl('request')
  })

  ipcMain.on(IPC.meetControlRelease, () => {
    if (collabHost?.active) collabHost.hostMeetControlStop()
    else if (collabGuest?.isActive) collabGuest.sendMeetControl('release')
  })

  ipcMain.on(IPC.meetControlAllow, (_event, guestId: unknown) => {
    if (typeof guestId !== 'string' || !guestId) return
    if (collabHost?.active) collabHost.hostMeetControlAllow(guestId)
  })

  ipcMain.on(IPC.meetControlDeny, (_event, guestId: unknown) => {
    if (typeof guestId !== 'string' || !guestId) return
    if (collabHost?.active) collabHost.hostMeetControlDeny(guestId)
  })

  ipcMain.on(IPC.meetInput, (_event, raw: unknown) => {
    if (!collabGuest?.isActive || !raw || typeof raw !== 'object') return
    collabGuest.sendMeetInput(raw as MeetInputEvent)
  })

  ipcMain.handle(IPC.meetSources, async (): Promise<MeetSource[]> => {
    if (process.env.SMARTIDE_E2E_FAKE_MEDIA === '1') {
      return [
        { id: 'fake:screen', name: 'Test screen', kind: 'screen', thumbnail: '' },
        { id: 'fake:window', name: 'Test window', kind: 'window', thumbnail: '' }
      ]
    }
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 160, height: 90 },
      fetchWindowIcons: false
    })
    const primary = String(screen.getPrimaryDisplay().id)
    const ordered = [...sources].sort((left, right) => {
      const leftPrimary = left.id.startsWith('screen:') && left.display_id === primary ? 0 : 1
      const rightPrimary = right.id.startsWith('screen:') && right.display_id === primary ? 0 : 1
      return leftPrimary - rightPrimary
    })
    return ordered.slice(0, MAX_MEET_SOURCES).map((source) => ({
      id: source.id,
      name: source.name.slice(0, 120),
      kind: source.id.startsWith('window:') ? 'window' : 'screen',
      thumbnail: source.thumbnail.isEmpty() ? '' : source.thumbnail.toDataURL()
    }))
  })

  ipcMain.handle(IPC.collabDownloadZip, async (): Promise<SavedFile | null> => {
    if (!collabGuest?.isActive) throw new Error('Join a shared session first.')
    const zip = await collabGuest.downloadProject((received, total) =>
      sendOverlay(IPC.collabZipProgress, { received, total })
    )
    const safeName = safeArchiveName(zip.name)
    const override = process.env.SMARTIDE_ZIP_DIR?.trim()
    let target: string
    if (override) {
      await mkdir(override, { recursive: true })
      target = join(override, safeName)
    } else {
      const parent = dialogParent()
      if (!parent) return null
      const picked = await dialog.showSaveDialog(parent, {
        title: 'Save project archive',
        defaultPath: join(app.getPath('downloads'), safeName),
        filters: [{ name: 'Zip archive', extensions: ['zip'] }]
      })
      if (picked.canceled || !picked.filePath) return null
      target = picked.filePath
    }
    await writeFile(target, zip.data)
    return { path: target, name: basename(target) }
  })

  ipcMain.on(IPC.editorLive, (_event, rawPath: unknown, rawContent: unknown) => {
    if (typeof rawPath !== 'string' || !rawPath || typeof rawContent !== 'string') return
    if (collabHost?.active) collabHost.broadcastDraft(rawPath, rawContent)
    else if (collabGuest?.isActive) collabGuest.sendDraft(rawPath, rawContent)
  })

  ipcMain.on(IPC.themeChanged, (_event, mode: unknown) => {
    applyChromeTheme(mode === 'light' ? 'light' : 'dark')
  })

  ipcMain.handle(IPC.windowHide, () => {
    overlayWindow?.hide()
  })

  ipcMain.handle(IPC.windowQuit, () => app.quit())

  ipcMain.handle(IPC.windowShowIde, () => {
    showIde()
  })

  ipcMain.handle(IPC.windowShowOverlay, () => {
    showOverlay()
  })

  ipcMain.handle(IPC.windowShowRuns, () => {
    showRunsMonitor()
  })

  ipcMain.handle(IPC.windowShowInterviewer, () => {
    showInterviewerWindow()
  })

  ipcMain.handle(IPC.windowShowMayaAnswers, () => {
    showMayaAnswersWindow()
  })

  ipcMain.handle(IPC.mayaAnswersStateGet, () => mayaAnswersState)

  ipcMain.on(IPC.mayaAnswersPublish, (_event, state: unknown) => {
    if (!state || typeof state !== 'object') return
    mayaAnswersState = state as MayaAnswersState
    sendMayaAnswers(IPC.mayaAnswersState, mayaAnswersState)
  })

  ipcMain.on(IPC.mayaAnswersCommand, (_event, command: unknown) => {
    if (isMayaAnswersCommand(command)) sendOverlay(IPC.mayaAnswersCommand, command)
  })

  ipcMain.handle(IPC.mayaAnswersToggleExpand, () => toggleMayaAnswersExpand())

  ipcMain.handle(IPC.interviewerStateGet, () => interviewerUiState)

  ipcMain.on(IPC.interviewerState, (_event, state: unknown) => {
    if (!state || typeof state !== 'object') return
    interviewerUiState = state as InterviewerUiState
    sendInterviewer(IPC.interviewerState, interviewerUiState)
  })

  ipcMain.on(IPC.interviewerCommand, (_event, command: unknown) => {
    if (isInterviewerCommand(command)) sendOverlay(IPC.interviewerCommand, command)
  })

  ipcMain.handle(IPC.appVersion, () => app.getVersion())

  ipcMain.handle(IPC.licenseStatus, () => licenseStatus())

  ipcMain.handle(IPC.licenseActivate, (_event, key: unknown) => activateLicense(String(key ?? '')))

  ipcMain.handle(IPC.updateStatus, () => getUpdateStatus())
  ipcMain.handle(IPC.updateCheck, () => checkForUpdates())
  ipcMain.handle(IPC.updateInstall, () => installUpdate())

  ipcMain.handle(IPC.ideOpen, (_event, code: unknown) => {
    if (collabGuest?.isActive) throw new Error('The overlay assistant is host-only in a shared session.')
    const text = String(code ?? '')
    if (!text.trim()) return
    injectNonce += 1
    sendIde(IPC.ideInject, { code: text, nonce: injectNonce })
    showIde()
  })

  ipcMain.handle(
    IPC.ideQuery,
    async (_event, code: unknown, requestedMode: Mode, selected: unknown) => {
      if (collabGuest?.isActive) throw new Error('The overlay assistant is host-only in a shared session.')
      const blocked = blockedMessage()
      if (blocked) {
        sendOverlay(IPC.agentError, blocked)
        showOverlay()
        return
      }
      const text = String(code ?? '')
      if (!text.trim()) return
      const chosen = isMode(requestedMode) ? requestedMode : mode
      mode = chosen
      sendOverlay(IPC.uiMode, chosen)
      showOverlay()

      let prompt: string
      if (chosen === 'explain') {
        const transcript = await getTranscriptContext(6000).catch(() => '')
        const spoken = transcript
          ? `What the interviewer has said so far, oldest first:\n${transcript}\n\n`
          : ''
        prompt = selected === true
          ? `[MODE: explain] ${spoken}The user highlighted this portion of the code in their editor. Explain in two or three one-line bullets what this highlighted code does, and any bug or risk in it. Bullets only, not a paragraph. Quote the real identifiers and values; don't restate the whole file.\n\n${text}`
          : `[MODE: explain] ${spoken}Explain this editor content in two or three one-line bullets: what the code does and any bug or risk. Bullets only, not a paragraph. Tie it to the interviewer's points above only when relevant.\n\n${text}`
      } else if (chosen === 'solve') {
        const anchor = selected
          ? `The content below is my selection starting at line ${editorSnapshot?.selection?.fromLine ?? 1}.`
          : 'The content below starts at line 1 of my editor buffer.'
        prompt = `[MODE: solve] ${anchor} If the request asks me to write, implement or solve a coding exercise, give one bullet on the approach and complexity, then a complete correct implementation in one code block, then unit tests in a second code block covering empty input, case, duplicates and edge cases; do not edit my files. Otherwise pick the portion that best answers the request (or the core logic near my selection when there is no separate request), explain what that portion does in two to four short one-line bullets (any bug or risk too), and end with one final line exactly [HIGHLIGHT start-end] using 1-based line numbers of that portion in my editor buffer.\n\n${text}`
      } else {
        prompt = `[MODE: plan] This is what I have in my editor. Treat it as functional and non-functional requirements and produce an end-to-end plan: scope and assumptions, architecture and component responsibilities, data flow, APIs and data model, how each non-functional requirement is met (scale, latency, availability, security, observability, cost), phased milestones with acceptance criteria, key risks with mitigations, and a test strategy. Use short bold section labels and bullets; don't write the full implementation.\n\n${text}`
      }
      void runner?.prompt(prompt, chosen, false)
    }
  )

  ipcMain.handle(IPC.editorSync, (_event, snapshot: EditorSnapshot | null) => {
    if (snapshot && typeof snapshot === 'object') {
      editorSnapshot = snapshot
      sendOverlay(IPC.editorContext, snapshot)
      watchEditorFile(
        collabGuest?.isActive ? null : typeof snapshot.path === 'string' ? snapshot.path : null
      )
    }
  })

  ipcMain.handle(IPC.editorGet, () => editorSnapshot)

  ipcMain.handle(IPC.ideReplace, (_event, code: unknown) => {
    if (collabGuest?.isActive) return { ok: false, reason: 'The overlay assistant is host-only in a shared session.' }
    const text = String(code ?? '').trim()
    if (!text) return { ok: false, reason: 'Nothing to replace.' }
    const selection = editorSnapshot?.selection
    if (!selection?.text.trim()) {
      return { ok: false, reason: 'Select the code in the IDE first, then ask again.' }
    }
    sendIde(IPC.ideReplaceRequest, { find: selection.text, replaceWith: text })
    showIde()
    return { ok: true }
  })

  ipcMain.handle(IPC.windowToggleIgnoreMouse, () => {
    toggleClickThrough()
    return ignoringMouse
  })

  ipcMain.handle(IPC.uiMode, (_event, requestedMode: Mode) => {
    if (isMode(requestedMode)) mode = requestedMode
  })

  ipcMain.handle(IPC.windowToggleMaximize, () => toggleOverlayMaximize())
  ipcMain.handle(IPC.windowResizeOverlay, (_event, input: unknown) => resizeOverlayWindow(input))

  ipcMain.handle(IPC.clipboardWrite, (_event, text: string) => {
    clipboard.writeText(String(text ?? ''))
  })

  ipcMain.handle(IPC.clipboardRead, () => clipboard.readText())

  ipcMain.handle(IPC.settingsStatus, () => getSettingsStatus())

  ipcMain.handle(IPC.wslStatus, (): Promise<WslStatus> => getWslStatus())

  ipcMain.handle(
    IPC.settingsSaveRuntime,
    (_event, requestedRuntime: unknown, distro: unknown): SaveResult => {
      if (collabGuest?.isActive) {
        return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
      }
      if (requestedRuntime !== 'host' && requestedRuntime !== 'wsl') {
        return { ok: false, status: getSettingsStatus(), error: 'Unknown runtime.' }
      }
      try {
        const status = saveRuntime(requestedRuntime, String(distro ?? ''))
        pythonKernel.restart()
        return { ok: true, status }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(IPC.settingsSaveTeamLead, (_event, enabled: unknown): SaveResult => {
    if (collabGuest?.isActive) {
      return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
    }
    try {
      return { ok: true, status: saveTeamLeadReview(enabled === true) }
    } catch (error) {
      return {
        ok: false,
        status: getSettingsStatus(),
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })


  ipcMain.handle(IPC.settingsSavePrivacyShield, (_event, enabled: unknown): SaveResult => {
    if (collabGuest?.isActive) {
      return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
    }
    try {
      const status = savePrivacyShield(enabled === true)
      for (const win of [mainWindow, runsWindow]) {
        if (!win || win.isDestroyed()) continue
        try {
          win.setContentProtection(status.privacyShield)
        } catch (error) {
          logLine('settings', `could not update screen-share protection: ${errorText(error)}`)
        }
      }
      return { ok: true, status }
    } catch (error) {
      return { ok: false, status: getSettingsStatus(), error: errorText(error) }
    }
  })

  ipcMain.handle(IPC.settingsSaveUrlAllowlist, (_event, entries: unknown): SaveResult => {
    if (collabGuest?.isActive) {
      return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
    }
    try {
      const list = Array.isArray(entries)
        ? entries.map((entry) => String(entry ?? ''))
        : String(entries ?? '').split(/[\n,]/)
      return { ok: true, status: saveUrlAllowlist(list) }
    } catch (error) {
      return { ok: false, status: getSettingsStatus(), error: errorText(error) }
    }
  })

  ipcMain.handle(IPC.settingsSaveOtelEndpoint, (_event, endpoint: unknown): SaveResult => {
    if (collabGuest?.isActive) {
      return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
    }
    try {
      return { ok: true, status: saveOtelEndpoint(String(endpoint ?? '')) }
    } catch (error) {
      return { ok: false, status: getSettingsStatus(), error: errorText(error) }
    }
  })

  ipcMain.handle(IPC.settingsSaveLocalBaseUrl, (_event, url: unknown): SaveResult => {
    if (collabGuest?.isActive) {
      return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
    }
    try {
      return { ok: true, status: saveLocalBaseUrl(String(url ?? '')) }
    } catch (error) {
      return { ok: false, status: getSettingsStatus(), error: errorText(error) }
    }
  })

  ipcMain.handle(IPC.settingsSavePermissionPreset, (_event, preset: unknown): SaveResult => {
    if (collabGuest?.isActive) {
      return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
    }
    try {
      return { ok: true, status: savePermissionPreset(preset) }
    } catch (error) {
      return { ok: false, status: getSettingsStatus(), error: errorText(error) }
    }
  })

  ipcMain.handle(IPC.diagnosticsExport, async (_event, includeLogs: unknown) => {
    if (collabGuest?.isActive) throw new Error('Diagnostics are host-only in a shared session.')
    const bundle = await exportDiagnosticsBundle(includeLogs !== false, dialogParent())
    if (bundle.path) logLine('diagnostics', `exported diagnostics bundle (${bundle.bytes} bytes)`)
    return bundle
  })

  ipcMain.handle(IPC.logsOpen, async () => {
    if (collabGuest?.isActive) throw new Error('Logs are host-only in a shared session.')
    logLine('app', 'opening logs folder')
    return shell.openPath(logsDir())
  })

  ipcMain.handle(IPC.terminalStart, (_event, cwd: unknown) => {
    if (collabGuest?.isActive) {
      throw new Error('The terminal runs on the host only in a shared session.')
    }
    return startTerminal(
      cwd,
      (id, data) => sendIde(IPC.terminalData, id, data),
      (id, exit) => sendIde(IPC.terminalExit, id, exit)
    )
  })

  ipcMain.on(IPC.terminalWrite, (_event, id: unknown, data: unknown) => {
    if (collabGuest?.isActive) return
    writeTerminal(id, data)
  })

  ipcMain.on(IPC.terminalResize, (_event, id: unknown, cols: unknown, rows: unknown) => {
    if (collabGuest?.isActive) return
    resizeTerminal(id, cols, rows)
  })

  ipcMain.handle(IPC.terminalKill, (_event, id: unknown) => {
    if (collabGuest?.isActive) return
    killTerminal(id)
  })

  ipcMain.handle(IPC.pythonRun, async (_event, code: string): Promise<PythonResult> => {
    if (collabGuest?.isActive) {
      return { ok: false, stdout: '', stderr: 'Python is host-only in a shared session.', images: [] }
    }
    try {
      const result = await pythonKernel.execute(String(code ?? ''))
      lastRun = {
        ok: result.ok,
        stdout: result.stdout.slice(0, 3000),
        stderr: result.stderr.slice(0, 3000)
      }
      return result
    } catch (error) {
      logError('python', error)
      const result: PythonResult = {
        ok: false,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
        images: []
      }
      lastRun = { ok: false, stdout: '', stderr: result.stderr.slice(0, 3000) }
      return result
    }
  })

  ipcMain.handle(IPC.pythonRestart, () => {
    if (collabGuest?.isActive) return
    pythonKernel.restart()
  })

  ipcMain.handle(IPC.pythonComplete, (_event, expr: unknown) =>
    collabGuest?.isActive ? [] : pythonKernel.complete(String(expr ?? ''))
  )

  ipcMain.handle(IPC.aiComplete, async (_event, prefix: unknown): Promise<string> => {
    if (collabGuest?.isActive) return ''
    const provider = resolveProvider()
    const code = String(prefix ?? '').slice(-6000)
    if (!code.trim()) return ''
    const openRouterFallback = async (): Promise<string> => {
      const fallbackKey = resolveOpenRouterKey()
      if (!fallbackKey) return ''
      try {
        const result = await compatComplete(
          {
            provider: 'openrouter',
            endpoint: OPENROUTER_URL,
            headers: openRouterHeaders(fallbackKey),
            model: resolveOpenRouterModel(),
            label: 'OpenRouter',
            host: 'openrouter.ai',
            includeUsage: true
          },
          {
            system: AI_COMPLETE_PROMPT,
            prompt: `Code before the cursor:\n\n${code}`,
            maxTokens: 90,
            signal: AbortSignal.timeout(20_000)
          }
        )
        return cleanCompletion(result.text)
      } catch {
        return ''
      }
    }
    let completion = ''
    try {
      if (isCompatProvider(provider)) {
        const target = await resolveCompatTarget(provider)
        const result = await compatComplete(target, {
          system: AI_COMPLETE_PROMPT,
          prompt: `Code before the cursor:\n\n${code}`,
          maxTokens: 90,
          signal: AbortSignal.timeout(provider === 'local' ? 90_000 : 20_000)
        })
        completion = cleanCompletion(result.text)
      } else if (provider === 'bedrock') {
        const config = resolveBedrockConfig()
        if (config) {
          const result = await bedrockText({
            config,
            system: AI_COMPLETE_PROMPT,
            prompt: `Code before the cursor:\n\n${code}`,
            maxTokens: 90,
            signal: AbortSignal.timeout(20_000)
          })
          completion = cleanCompletion(result.text)
        }
      } else if (provider === 'anthropic') {
        const apiKey = resolveApiKey()
        if (apiKey) {
          const client = new Anthropic({ apiKey })
          const response = await client.messages.create({
            model: resolveModel(),
            max_tokens: 90,
            system: AI_COMPLETE_PROMPT,
            messages: [{ role: 'user', content: `Code before the cursor:\n\n${code}` }]
          })
          const raw = response.content
            .map((block) => (block.type === 'text' ? block.text : ''))
            .join('')
          completion = cleanCompletion(raw)
        }
      }
    } catch {
      completion = ''
    }
    return completion || (await openRouterFallback())
  })

  const scopeArg = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() ? value.trim() : undefined

  ipcMain.handle(IPC.designRead, (_event, root: unknown) =>
    collabGuest?.isActive ? { path: '', text: '' } : readDesignDoc(scopeArg(root))
  )

  ipcMain.handle(IPC.designSave, async (_event, text: unknown, root: unknown) => {
    if (collabGuest?.isActive) throw new Error('The design workspace is host-only in a shared session.')
    const saved = await saveDesignDoc(String(text ?? ''), scopeArg(root))
    sendIde(IPC.designChanged, { chars: saved.text.length, at: Date.now() })
    return saved
  })

  const sendDesignDelta = (delta: string): void => {
    sendOverlay(IPC.designReviseDelta, delta)
    sendIde(IPC.designReviseDelta, delta)
  }

  ipcMain.handle(IPC.designRevise, async (_event, request: unknown) => {
    if (collabGuest?.isActive) throw new Error('The design workspace is host-only in a shared session.')
    const input = (request ?? {}) as {
      instruction?: unknown
      doc?: unknown
      root?: unknown
      mode?: unknown
    }
    const instruction = String(input.instruction ?? '')
    const doc = String(input.doc ?? '')
    const requested =
      input.mode === 'ask' || input.mode === 'revise' || input.mode === 'auto'
        ? input.mode
        : 'auto'
    const mode = classifyDesignChatMode(instruction, requested)
    const scope = scopeArg(input.root) ?? activeDesignRoot()
    if (scope) {
      void mayaSessions?.monitor?.recordRequest(
        instruction,
        scope,
        mode === 'answer' ? 'Design question' : 'Design revision request',
        'design'
      )
    }
    const endDesignActivity = beginDesignActivity()
    try {
      if (mode === 'answer') {
        const codebase = await buildCodebaseContext(scope, instruction)
        return await answerDesignQuestion(instruction, codebase.prompt, doc, sendDesignDelta)
      }
      return await reviseDesignDocument(
        { instruction, doc },
        sendDesignDelta,
        await designContextSources(scope, instruction)
      )
    } finally {
      endDesignActivity()
    }
  })

  ipcMain.handle(IPC.designPlan, async (_event, prompt: unknown, root: unknown) => {
    if (collabGuest?.isActive) throw new Error('The design workspace is host-only in a shared session.')
    const scope = scopeArg(root)
    if (scope) {
      void mayaSessions?.monitor?.recordRequest(
        String(prompt ?? ''),
        scope,
        'Design generation request',
        'design'
      )
    }
    const endDesignActivity = beginDesignActivity()
    try {
      const result = await generateDesignFromPlan(
        String(prompt ?? ''),
        sendDesignDelta,
        await designContextSources(scope, String(prompt ?? ''))
      )
      if (result.ok) await backupDesignDoc(scope)
      return result
    } finally {
      endDesignActivity()
    }
  })

  ipcMain.handle(IPC.designSecondOpinion, async (_event, request: unknown) => {
    if (collabGuest?.isActive) throw new Error('The design workspace is host-only in a shared session.')
    const input = (request ?? {}) as { doc?: unknown; prompt?: unknown; root?: unknown; webSearch?: unknown }
    const doc = String(input.doc ?? '')
    const prompt = String(input.prompt ?? '')
    const webSearch = input.webSearch !== false
    const scope = scopeArg(input.root) ?? activeDesignRoot()
    if (scope) {
      void mayaSessions?.monitor?.recordRequest(
        prompt || 'Review the design document',
        scope,
        'Second opinion request',
        'design'
      )
    }
    const endDesignActivity = beginDesignActivity()
    try {
      return await reviewDesignDocument(
        { doc, prompt, webSearch },
        await designContextSources(scope, prompt)
      )
    } finally {
      endDesignActivity()
    }
  })

  ipcMain.handle(IPC.taskPoints, (_event, brief: unknown, doc: unknown) => {
    if (collabGuest?.isActive) return []
    if (typeof brief !== 'string' || typeof doc !== 'string' || brief.length > 100_000 || doc.length > 500_000) {
      throw new Error('Open a shorter brief or design for guided review.')
    }
    return buildTaskPoints(brief, doc)
  })

  ipcMain.handle(IPC.designAskCoverage, async (_event, request: unknown) => {
    if (collabGuest?.isActive) {
      return { sources: [], keyRequirements: [], requiredBehaviors: [] }
    }
    const input = (request ?? {}) as { doc?: unknown; prompt?: unknown; root?: unknown }
    const doc = String(input.doc ?? '')
    const prompt = String(input.prompt ?? '')
    const scope = scopeArg(input.root) ?? activeDesignRoot()
    return buildDesignAskCoverage(doc, prompt, await designContextSources(scope, prompt))
  })

  ipcMain.handle(IPC.designSourcesList, (_event, root: unknown) =>
    collabGuest?.isActive ? [] : listDesignSources(scopeArg(root))
  )

  ipcMain.handle(IPC.designSourcesAttach, (_event, root: unknown) => {
    if (collabGuest?.isActive) throw new Error('The design workspace is host-only in a shared session.')
    return attachDesignSources(dialogParent(), scopeArg(root))
  })

  ipcMain.handle(IPC.designSourcesRemove, (_event, id: unknown, root: unknown) => {
    if (collabGuest?.isActive) throw new Error('The design workspace is host-only in a shared session.')
    return removeDesignSource(String(id ?? ''), scopeArg(root))
  })

  ipcMain.handle(IPC.designSourcesClear, (_event, root: unknown) => {
    if (collabGuest?.isActive) throw new Error('The design workspace is host-only in a shared session.')
    return clearDesignSources(scopeArg(root))
  })

  ipcMain.handle(IPC.designReviseCancel, () => {
    if (collabGuest?.isActive) return
    cancelDesignRevise()
  })

  const deltaTo = (sender: WebContents): ((delta: string) => void) => {
    return (delta: string): void => {
      if (!sender.isDestroyed()) sender.send(IPC.mayaDelta, delta)
    }
  }

  const editorExcerpt = (): string => {
    if (!editorSnapshot) return ''
    const selection = editorSnapshot.selection?.text ?? ''
    const body = (selection || editorSnapshot.windowText || '').trim()
    if (!body) return ''
    return `${editorSnapshot.name}${selection ? ' (highlighted selection)' : ''}:\n${body}`
  }

  const withBrowserObservation = async (context: unknown): Promise<string> => {
    let browserContext = ''
    try {
      browserContext = browserController ? await browserController.mayaObservation() : ''
    } catch {
      browserContext = ''
    }
    return [String(context ?? ''), browserContext]
      .map((part) => part.trim())
      .filter(Boolean)
      .join('\n')
  }

  const captureMayaScreens = async (): Promise<ScreenFrame[]> => {
    if (!sessionMemoryEnabled) return []
    if (resolveProvider() === 'local') return []
    try {
      const shot = await captureActiveDisplay()
      const current: ScreenFrame = screenRecorder
        ? screenRecorder.record(shot)
        : { ...shot, at: Date.now() }
      const earlier = screenRecorder
        ? screenRecorder.memory.historyBefore(current, SCREEN_HISTORY_FRAMES)
        : []
      return [...earlier, current]
    } catch {
      return []
    }
  }

  ipcMain.handle(IPC.sessionMemoryGet, () => (collabGuest?.isActive ? false : sessionMemoryEnabled))

  ipcMain.handle(IPC.sessionMemorySet, (_event, enabled: unknown) =>
    collabGuest?.isActive ? false : applySessionMemory(enabled === true)
  )

  ipcMain.handle(IPC.interviewAssistantGet, () =>
    collabGuest?.isActive ? false : interviewAssistantEnabled
  )

  ipcMain.handle(IPC.interviewAssistantSet, (_event, enabled: unknown) =>
    collabGuest?.isActive ? false : applyInterviewAssistant(enabled === true)
  )

  ipcMain.handle(IPC.mayaAsk, async (event, request: unknown) => {
    if (collabGuest?.isActive) throw new Error('Maya is host-only in a shared session.')
    const input = (request ?? {}) as MayaAskRequest
    const scope = input.root === undefined ? activeDesignRoot() : input.root
    const monitor = mayaSessions?.monitor
    const [context, screens, memoryContext] = await Promise.all([
      withBrowserObservation(input.context),
      captureMayaScreens(),
      monitor?.context(scope, 3_200) ?? ''
    ])
    if (monitor !== mayaSessions?.monitor) return { ok: false, canceled: true }
    void monitor?.recordRequest(input.question, scope, 'Maya question', 'question')
    const result = await askMaya({ ...input, context }, deltaTo(event.sender), screens, memoryContext)
    if (!result.ok && !result.canceled) {
      void monitor?.recordEpisode({
        root: scope,
        kind: 'maya',
        title: 'Maya could not answer',
        detail: result.error || 'Unknown error',
        severity: 'error'
      })
    }
    return result
  })

  ipcMain.handle(IPC.mayaCheckGaps, async (event, request: unknown) => {
    if (collabGuest?.isActive) throw new Error('Maya is host-only in a shared session.')
    const input = (request ?? {}) as MayaGapRequest
    const scope = input.root === undefined ? activeDesignRoot() : input.root
    const monitor = mayaSessions?.monitor
    if (scope) {
      void monitor?.recordRequest(
        input.planPrompt ? 'Check plan and design for gaps' : 'Check design for gaps',
        scope,
        'Gap check request',
        'design'
      )
    }
    const result = await checkMayaGaps(input, deltaTo(event.sender))
    if (result.ok && result.report) {
      const gaps = result.report.gaps
      void monitor?.recordEpisode({
        root: scope,
        kind: 'gaps',
        title: gaps.length ? `Gap check found ${gaps.length} gap(s)` : 'Gap check found no gaps',
        detail: result.report.summary,
        severity: gaps.some((gap) => gap.severity === 'high')
          ? 'warn'
          : gaps.length
            ? 'info'
            : 'ok'
      })
    }
    return result
  })

  ipcMain.handle(IPC.mayaCancel, () => {
    if (collabGuest?.isActive) return
    cancelMaya()
  })

  ipcMain.handle(IPC.mayaGuide, async (event, request: unknown) => {
    if (collabGuest?.isActive) throw new Error('Maya is host-only in a shared session.')
    const input = (request ?? {}) as MayaGuideRequest
    const [context, screens] = await Promise.all([
      withBrowserObservation(input.context),
      captureMayaScreens()
    ])
    return guideMayaConversation({ ...input, context }, deltaTo(event.sender), editorExcerpt(), screens)
  })

  ipcMain.handle(IPC.mayaGuideCancel, () => {
    if (collabGuest?.isActive) return
    cancelMayaGuide()
  })

  ipcMain.handle(IPC.mayaSelectProject, (event, root: unknown, roots: unknown) => {
    if (collabGuest?.isActive || isQuitting || event.sender !== mainWindow?.webContents) return null
    if (!Array.isArray(roots) || !roots.every((item) => typeof item === 'string')) return null
    const scope = scopeArg(root) ?? null
    if (root !== null && !roots.some((item) => sameRoot(scope, item))) return null
    if ((scope || activeDesignRoot()) && !sameRoot(scope, activeDesignRoot())) {
      cancelMaya()
      chat?.reset()
    }
    rememberDesignRoot(scope)
    return mayaSessions?.select(activeDesignRoot(), roots) ?? null
  })

  ipcMain.handle(IPC.mayaChooseSession, (event, selection: number, sessionId: string) => {
    if (collabGuest?.isActive || isQuitting || event.sender !== mainWindow?.webContents) return null
    return mayaSessions?.choose(selection, sessionId) ?? null
  })

  const currentMonitor = (root: unknown) =>
    !collabGuest?.isActive && sameRoot(scopeArg(root), activeDesignRoot()) ? mayaSessions?.monitor : null

  ipcMain.handle(IPC.mayaEvidence, async (event, root: string, focus: string, changes: boolean) => {
    workScope(event, root)
    const monitor = currentMonitor(root)
    if (!monitor || typeof focus !== 'string' || focus.length > 20_000) throw new Error('Check the session and request length.')
    if (changes) return reviewDiff(root)
    const context = await buildCodebaseContext(root, focus, { maxChars: 24_000 })
    if (monitor !== currentMonitor(root)) throw new Error('Maya session changed.')
    if (!context.prompt) throw new Error(context.summary)
    return context.prompt.replace(`Root: ${root}\n`, '')
  })
  ipcMain.handle(IPC.mayaInspect, async (event, root: string, question: string, evidence: string) => {
    workScope(event, root)
    const monitor = currentMonitor(root)
    if (!monitor || typeof question !== 'string' || !question.trim() || question.length > 25_000 ||
        typeof evidence !== 'string' || !evidence.trim() || evidence.length > 32_000) throw new Error('Check the session and preview length.')
    const result = await answerDesignQuestion(question, evidence, '', () => {})
    if (monitor !== currentMonitor(root)) throw new Error('Maya session changed.')
    if (result.ok) void monitor.recordEpisode({ root, kind: 'review', severity: 'info', title: 'Read-only repository advice',
      detail: 'Reviewed the selected snapshot. No tests or changes performed.' }, 'repository-advice')
    return result
  })
  ipcMain.handle(IPC.mayaLiveStateGet, (_event, root: unknown) =>
    currentMonitor(root)?.refresh('panel') ?? null
  )
  ipcMain.handle(IPC.mayaArchitectRefresh, (_event, root: unknown) =>
    currentMonitor(root)?.refresh('manual-audit') ?? null
  )
  ipcMain.on(IPC.mayaSurface, (event, snapshot: MayaSurfaceSnapshot) => {
    if (collabGuest?.isActive || event.sender !== mainWindow?.webContents || !snapshot?.ready) return
    mayaSessions?.observeSurface(snapshot)
  })
  ipcMain.handle(IPC.mayaMemoryCheckpoint, (_event, root: unknown) =>
    currentMonitor(root)?.checkpoint('manual') ?? null
  )

  const scopedPlansAndRuns = async (root?: string) => {
    const plans = planManager ? await planManager.list() : []
    const runs = runManager ? runManager.list() : []
    if (!root) return { plans: [], runs: [] }
    return {
      plans: plans.filter((plan) => sameRoot(plan.root, root)),
      runs: runs.filter((run) => sameRoot(run.root, root))
    }
  }

  const acceptanceMatrix = async (root?: string) => {
    const scope = scopeArg(root)
    const doc = await readDesignDoc(scope).catch(() => ({ path: '', text: '' }))
    const { plans, runs } = await scopedPlansAndRuns(scope)
    const walkthroughs = browserController ? browserController.listWalkthroughs(scope) : []
    return buildAcceptanceMatrix(doc.text, plans, runs, Date.now(), walkthroughs)
  }

  ipcMain.handle(IPC.acceptanceMatrix, (_event, root: unknown) => {
    if (collabGuest?.isActive) throw new Error('Acceptance tracking is host-only in a shared session.')
    return acceptanceMatrix(scopeArg(root))
  })

  ipcMain.handle(IPC.codeGraphBuild, async (_event, root: unknown) => {
    if (collabGuest?.isActive) throw new Error('The code graph is host-only in a shared session.')
    const projectRoot = typeof root === 'string' && root.trim() ? root.trim() : undefined
    const doc = await readDesignDoc(projectRoot).catch(() => ({ path: '', text: '' }))
    const { plans, runs } = await scopedPlansAndRuns(projectRoot)
    const walkthroughs = browserController ? browserController.listWalkthroughs(projectRoot) : []
    const matrix = buildAcceptanceMatrix(doc.text, plans, runs, Date.now(), walkthroughs)
    return buildCodeGraphView(root, matrix, plans, runs)
  })

  ipcMain.handle(IPC.knowledgeBundleExport, async (_event, root: unknown) => {
    if (collabGuest?.isActive) throw new Error('Knowledge bundle export is host-only.')
    const blocked = blockedMessage()
    if (blocked) throw new Error(blocked)
    const rawRoot = typeof root === 'string' ? root.trim() : ''
    if (!rawRoot) throw new Error('Open a project folder before exporting a knowledge bundle.')
    const projectRoot = resolve(rawRoot)
    const doc = await readDesignDoc(projectRoot).catch(() => ({ path: '', text: '' }))
    const { plans, runs } = await scopedPlansAndRuns(projectRoot)
    const walkthroughs = browserController ? browserController.listWalkthroughs(projectRoot) : []
    const matrix = buildAcceptanceMatrix(doc.text, plans, runs, Date.now(), walkthroughs)
    const graph = await buildCodeGraphView(projectRoot, matrix, plans, runs)
    const qaRuns = qaManager
      ? (await qaManager.list().catch(() => [])).filter((run) => sameRoot(run.root, projectRoot))
      : []
    const memory = projectMemoryDir
      ? await listProjectMemory(projectMemoryDir, projectRoot).catch(() => [])
      : []
    let designPath: string | null = null
    if (doc.path) {
      const rel = relative(projectRoot, doc.path)
      if (rel && !rel.startsWith('..') && !rel.startsWith('/') && !rel.startsWith('\\')) {
        designPath = rel.replace(/\\/g, '/')
      }
    }
    return exportKnowledgeBundle(
      {
        root: projectRoot,
        projectName: basename(projectRoot),
        graph,
        matrix,
        qaRuns,
        memory,
        designPath
      },
      dialogParent()
    )
  })

  ipcMain.handle(IPC.audioLinuxStart, (event) => {
    if (collabGuest?.isActive) throw new Error('System audio capture is host-only in a shared session.')
    linuxAudio.start(event.sender)
  })
  ipcMain.handle(IPC.audioLinuxStop, () => {
    if (collabGuest?.isActive) return
    linuxAudio.stop()
  })
  ipcMain.handle(IPC.acceptanceExportPdf, async (_event, root: unknown) => {
    if (collabGuest?.isActive) throw new Error('Acceptance export is host-only in a shared session.')
    const matrix = await acceptanceMatrix(scopeArg(root))
    return exportAcceptancePdf(matrix, dialogParent())
  })

  let evalActive = false
  ipcMain.handle(IPC.evalInterviewRun, async (_event, maxQuestions: unknown, root: unknown) => {
    if (collabGuest?.isActive) throw new Error('Interview evaluation is host-only in a shared session.')
    if (!runner) throw new Error('The assistant is not ready yet.')
    if (evalActive) throw new Error('An interview evaluation is already running.')
    const scope = scopeArg(root)
    const requested = Number(maxQuestions)
    const limit =
      Number.isFinite(requested) && requested > 0 ? Math.min(30, Math.floor(requested)) : undefined
    const provider = resolveProvider()
    const model =
      provider === 'local'
        ? resolveLocalModel()
        : provider === 'anthropic'
        ? !resolveApiKey() && resolveOpenRouterKey()
          ? resolveOpenRouterModel()
          : resolveModel()
        : provider === 'qoder'
          ? resolveQoderModel()
          : provider === 'opencode'
            ? resolveOpenCodeModel()
            : provider === 'gemini'
              ? resolveGeminiModel()
              : provider === 'openai'
                ? resolveOpenAiModel()
                : provider === 'copilot'
                  ? resolveCopilotModel()
                  : provider === 'bedrock'
                    ? resolveBedrockModel()
                    : provider === 'vertex'
                      ? resolveVertexModel()
                      : resolveClaudeCliModel()
    const prep = await readPrepDoc().catch(() => ({ path: '', text: '' }))
    const design = await readDesignDoc(scope).catch(() => ({ path: '', text: '' }))
    const { plans, runs } = await scopedPlansAndRuns(scope)
    const build = buildBuildSummary(plans, runs)
    const matrix = await acceptanceMatrix(scope)
    const acceptance = formatAcceptanceSummary(matrix, 8_000)
    const target = runner
    evalActive = true
    try {
      return await runInterviewEval({
        evidence: { prep: prep.text, design: design.text, build, acceptance },
        provider,
        model,
        maxQuestions: limit,
        generate: (questions, onProgress) => target.evaluateInterview(questions, onProgress),
        onProgress: (progress) => {
          sendOverlay(IPC.evalInterviewProgress, progress)
          sendIde(IPC.evalInterviewProgress, progress)
        }
      })
    } finally {
      evalActive = false
    }
  })
  ipcMain.handle(IPC.evalInterviewCancel, () => {
    if (collabGuest?.isActive) return
    runner?.cancelInterviewEval()
  })

  ipcMain.handle(IPC.transcriptLoad, () =>
    collabGuest?.isActive ? { entries: [], path: '' } : loadTranscript()
  )

  ipcMain.handle(IPC.transcriptAppend, async (_event, input: unknown) => {
    if (collabGuest?.isActive) throw new Error('The transcript is host-only in a shared session.')
    if (!input || typeof input !== 'object') throw new Error('Invalid transcript entry.')
    const { text, question, speaker } = input as {
      text?: unknown
      question?: unknown
      speaker?: unknown
    }
    const entry = await appendTranscript({
      text: String(text ?? ''),
      question: Boolean(question),
      speaker: speaker === 'you' ? 'you' : 'interviewer'
    })
    sendTranscript(IPC.transcriptEntry, entry)
    return entry
  })

  ipcMain.handle(IPC.transcriptMarkAnswered, async (_event, id: unknown) => {
    if (collabGuest?.isActive) return null
    const numeric = Number(id)
    if (!Number.isFinite(numeric)) return null
    const entry = await markTranscriptAnswered(numeric)
    if (entry) sendTranscript(IPC.transcriptUpdated, entry)
    return entry
  })

  ipcMain.handle(IPC.transcriptOpen, async () => {
    if (collabGuest?.isActive) throw new Error('The transcript is host-only in a shared session.')
    const state = await loadTranscript()
    return shell.openPath(state.path)
  })

  ipcMain.handle(IPC.sttTranscribe, (_event, samples: Float32Array) => {
    if (collabGuest?.isActive) {
      return { ok: false, text: '', provider: 'none', error: 'Speech-to-text is host-only in a shared session.' }
    }
    if (!stt) {
      return { ok: false, text: '', provider: 'none', error: 'Speech engine is not ready.' }
    }
    return stt.transcribe(samples)
  })

  ipcMain.handle(IPC.sttStatus, () => {
    if (collabGuest?.isActive) return { localModel: '', localReady: false, groqConfigured: false }
    return stt?.status() ?? { localModel: '', localReady: false, groqConfigured: false }
  })

  ipcMain.handle(IPC.fileOpen, async (): Promise<OpenedFile | null> => {
    if (collabGuest?.isActive) {
      throw new Error('Open files from the shared project tree during a session.')
    }
    const parent = dialogParent()
    if (!parent) return null
    const picked = await dialog.showOpenDialog(parent, {
      title: 'Open a file',
      properties: ['openFile'],
      filters: [
        {
          name: 'Code',
          extensions: [
            'py', 'js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'json', 'jsonl', 'ndjson', 'md', 'markdown', 'mdx', 'txt',
            'css', 'scss', 'html', 'htm', 'csv', 'tsv', 'tab', 'yml', 'yaml', 'sql', 'toml', 'ini',
            'sh', 'ps1', 'bat', 'java', 'kt', 'go', 'rs', 'c', 'h', 'cpp', 'hpp', 'rb', 'php',
            'xml', 'gradle'
          ]
        },
        { name: 'PDF and notebooks', extensions: ['pdf', 'ipynb'] },
        { name: 'All files', extensions: ['*'] }
      ]
    })
    const path = picked.filePaths[0]
    if (picked.canceled || !path) return null
    if (/\.pdf$/i.test(path)) {
      const buffer = await readFile(path)
      if (buffer.length > 40 * 1024 * 1024) throw new Error('PDF is larger than 40 MB.')
      return { path, name: basename(path), content: '', binaryBase64: buffer.toString('base64') }
    }
    const info = await stat(path).catch(() => null)
    if (info?.isFile() && shouldDeferDataFile(path, info.size)) {
      return { path, name: basename(path), content: '', deferred: true }
    }
    if (tableKind(path) && info?.isFile()) {
      return { path, name: basename(path), content: await readFile(path, 'utf8') }
    }
    if (info?.isFile() && info.size > MAX_EDITOR_FILE_BYTES) {
      throw new Error(`File is larger than ${Math.round(MAX_EDITOR_FILE_BYTES / 1_000_000)} MB.`)
    }
    return { path, name: basename(path), content: await readFile(path, 'utf8') }
  })

  ipcMain.handle(
    IPC.fileReadBase64,
    async (
      _event,
      filePath: unknown
    ): Promise<{ path: string; name: string; base64: string; size: number } | null> => {
      if (collabGuest?.isActive) throw new Error('Raw file reads are host-only in a shared session.')
      if (typeof filePath !== 'string' || !filePath) return null
      const buffer = await readFile(filePath)
      if (buffer.length > 40 * 1024 * 1024) throw new Error('File is larger than 40 MB.')
      return {
        path: filePath,
        name: basename(filePath),
        base64: buffer.toString('base64'),
        size: buffer.length
      }
    }
  )

  ipcMain.handle(IPC.fileRead, async (_event, filePath: unknown): Promise<OpenedFile | null> => {
    if (typeof filePath !== 'string' || !filePath) return null
    if (collabGuest?.isActive) return collabGuest.readFile(filePath)
    const info = await stat(filePath).catch(() => null)
    if (!info?.isFile()) throw new Error('The file was not found.')
    if (shouldDeferDataFile(filePath, info.size)) {
      return { path: filePath, name: basename(filePath), content: '', deferred: true }
    }
    if (info.size > MAX_EDITOR_FILE_BYTES) {
      throw new Error(`File is larger than ${Math.round(MAX_EDITOR_FILE_BYTES / 1_000_000)} MB.`)
    }
    const buffer = await readFile(filePath)
    if (buffer.includes(0)) throw new Error('Binary files cannot be opened in the editor.')
    return { path: filePath, name: basename(filePath), content: buffer.toString('utf8') }
  })

  ipcMain.handle(IPC.dataTablePage, async (_event, request: unknown) => {
    if (collabGuest?.isActive) {
      throw new Error('Paged data tables are host-only in a shared session.')
    }
    const input = (request ?? {}) as { path?: unknown; offset?: unknown; limit?: unknown }
    if (typeof input.path !== 'string' || !input.path) {
      throw new Error('A data file path is required.')
    }
    const info = await stat(input.path).catch(() => null)
    if (!info?.isFile()) throw new Error('The data file was not found.')
    if (!tableKind(input.path)) {
      throw new Error('Paged table view supports CSV, TSV, JSONL and NDJSON files.')
    }
    return readDataTablePage(input.path, {
      indexDir: join(app.getPath('userData'), 'table-index'),
      offset: typeof input.offset === 'number' ? input.offset : undefined,
      limit: typeof input.limit === 'number' ? input.limit : undefined
    })
  })

  ipcMain.handle(IPC.projectOpen, async (): Promise<ProjectTree | null> => {
    if (collabGuest?.isActive) {
      throw new Error('Folder pickers are host-only in a shared session.')
    }
    const parent = dialogParent()
    if (!parent) return null
    const picked = await dialog.showOpenDialog(parent, {
      title: 'Open a project folder',
      properties: ['openDirectory']
    })
    const root = picked.filePaths[0]
    if (picked.canceled || !root) return null
    return scanProject(root)
  })

  ipcMain.handle(IPC.projectScan, async (_event, root: unknown): Promise<ProjectTree | null> => {
    if (typeof root !== 'string' || !root) return null
    if (collabGuest?.isActive) return collabGuest.projectTree(root)
    try {
      const info = await stat(root)
      if (!info.isDirectory()) return null
    } catch {
      return null
    }
    // The explorer also scans background run worktrees. Scanning is not project selection.
    return scanProject(root)
  })

  ipcMain.handle(
    IPC.projectCreate,
    async (_event, request: unknown): Promise<ProjectCreateResult> => {
      if (collabGuest?.isActive) {
        throw new Error('Creating projects is host-only in a shared session.')
      }
      return createProjectOnDisk((request ?? {}) as ProjectCreateRequest)
    }
  )

  ipcMain.handle(IPC.projectDefaultDir, () =>
    collabGuest?.isActive ? '' : app.getPath('desktop')
  )

  ipcMain.handle(
    IPC.fileSave,
    async (_event, currentPath: unknown, content: unknown, suggestedName: unknown): Promise<SavedFile | null> => {
      if (collabGuest?.isActive) {
        if (typeof currentPath !== 'string' || !currentPath) {
          throw new Error('Pick a file in the shared project before saving.')
        }
        await collabGuest.saveFile(currentPath, String(content ?? ''))
        return { path: currentPath, name: basename(currentPath) }
      }
      const parent = dialogParent()
      if (!parent) return null
      let path = typeof currentPath === 'string' && currentPath ? currentPath : null
      if (!path) {
        const name =
          typeof suggestedName === 'string' && suggestedName.trim()
            ? suggestedName.trim()
            : 'untitled.py'
        const picked = await dialog.showSaveDialog(parent, {
          title: 'Save file',
          defaultPath: join(app.getPath('documents'), name),
          filters: [
            { name: 'Python', extensions: ['py'] },
            { name: 'Markdown', extensions: ['md', 'markdown', 'mdx'] },
            { name: 'CSV', extensions: ['csv', 'tsv', 'tab'] },
            { name: 'JSON', extensions: ['json'] },
            { name: 'JSON Lines', extensions: ['jsonl', 'ndjson'] },
            { name: 'Text', extensions: ['txt'] },
            { name: 'All files', extensions: ['*'] }
          ]
        })
        if (picked.canceled || !picked.filePath) return null
        path = picked.filePath
      }
      await writeFile(path, String(content ?? ''), 'utf8')
      return { path, name: basename(path) }
    }
  )

  ipcMain.handle(IPC.dockerStatus, async (): Promise<DockerStatus> => {
    if (collabGuest?.isActive) return { installed: false, running: false, version: '' }
    const probe = (binary: string, args: string[]): Promise<string> =>
      new Promise((resolve, reject) => {
        execFile(
          binary,
          args,
          { timeout: 4000, windowsHide: true, maxBuffer: 64 * 1024 },
          (error, stdout) => {
            if (error) reject(error)
            else resolve(stdout.trim())
          }
        )
      })

    let probeDocker: (args: string[]) => Promise<string>
    if (process.platform === 'win32' && resolveRuntime() === 'wsl') {
      const wsl = await getWslStatus()
      const distro = wsl.defaultDistro
      if (!distro) return { installed: false, running: false, version: '' }
      probeDocker = (args) => probe(WSL_EXE, wslExecArgs(distro, ['docker', ...args]))
    } else {
      const binaries = ['docker']
      if (process.platform === 'win32') {
        const programFiles = process.env.ProgramFiles
        const programFilesX86 = process.env['ProgramFiles(x86)']
        const localAppData = process.env.LOCALAPPDATA
        if (programFiles) {
          binaries.push(join(programFiles, 'Docker', 'Docker', 'resources', 'bin', 'docker.exe'))
        }
        if (programFilesX86) {
          binaries.push(
            join(programFilesX86, 'Docker', 'Docker', 'resources', 'bin', 'docker.exe')
          )
        }
        if (localAppData) {
          binaries.push(join(localAppData, 'Docker', 'Docker', 'resources', 'bin', 'docker.exe'))
        }
      }
      probeDocker = async (args) => {
        let lastError: unknown = null
        for (const binary of binaries) {
          try {
            return await probe(binary, args)
          } catch (error) {
            lastError = error
          }
        }
        throw lastError ?? new Error('docker was not found')
      }
    }

    try {
      const version = await probeDocker(['--version'])
      let running = false
      try {
        await probeDocker(['info', '--format', '{{.ServerVersion}}'])
        running = true
      } catch {
        running = false
      }
      return { installed: true, running, version }
    } catch {
      return { installed: false, running: false, version: '' }
    }
  })

  ipcMain.handle(
    IPC.settingsSaveKey,
    (_event, key: string): SaveResult => {
      if (collabGuest?.isActive) {
        return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
      }
      try {
        return { ok: true, status: saveApiKey(String(key ?? '')) }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  const saveCloudToken = (
    key: unknown,
    save: (value: string) => ReturnType<typeof getSettingsStatus>
  ): SaveResult => {
    if (collabGuest?.isActive) {
      return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
    }
    try {
      return { ok: true, status: save(String(key ?? '')) }
    } catch (error) {
      return {
        ok: false,
        status: getSettingsStatus(),
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  ipcMain.handle(IPC.settingsSaveGithubToken, (_event, key: unknown) =>
    saveCloudToken(key, saveGithubToken)
  )

  ipcMain.handle(IPC.settingsSaveGitlabToken, (_event, key: unknown) =>
    saveCloudToken(key, saveGitlabToken)
  )

  ipcMain.handle(IPC.settingsSaveGithubEnterpriseUrl, (_event, url: unknown) =>
    saveCloudToken(url, saveGithubEnterpriseUrl)
  )

  ipcMain.handle(IPC.settingsSaveGithubEnterpriseToken, (_event, key: unknown) =>
    saveCloudToken(key, saveGithubEnterpriseToken)
  )

  ipcMain.handle(IPC.settingsSaveGitlabEnterpriseUrl, (_event, url: unknown) =>
    saveCloudToken(url, saveGitlabEnterpriseUrl)
  )

  ipcMain.handle(IPC.settingsSaveGitlabEnterpriseToken, (_event, key: unknown) =>
    saveCloudToken(key, saveGitlabEnterpriseToken)
  )

  ipcMain.handle(IPC.settingsSavePgUrl, (_event, url: unknown) => {
    const result = saveCloudToken(url, savePgUrl)
    if (result.ok) sendIde(IPC.mayaArchiveChanged, result.status.mayaPgHistory)
    return result
  })
  ipcMain.handle(IPC.settingsMayaPgHistory, (_event, enabled: unknown) => {
    const result = saveCloudToken('', () => saveMayaPgHistory(enabled === true))
    if (result.ok) sendIde(IPC.mayaArchiveChanged, result.status.mayaPgHistory)
    return result
  })

  ipcMain.handle(IPC.cloudRepos, (_event, provider: unknown, search: unknown) => {
    if (collabGuest?.isActive) throw new Error('Cloud repositories are host-only in a shared session.')
    if (!isCloudProvider(provider)) {
      throw new Error('Unknown repository host.')
    }
    return listCloudRepos(provider, String(search ?? ''))
  })

  ipcMain.handle(
    IPC.cloudClone,
    (_event, provider: unknown, repoUrl: unknown, parentDir: unknown): Promise<CloudCloneResult> => {
      if (collabGuest?.isActive) throw new Error('Cloning repositories is host-only in a shared session.')
      if (!isCloudProvider(provider)) {
        throw new Error('Unknown repository host.')
      }
      return cloneCloudRepo(provider, String(repoUrl ?? ''), String(parentDir ?? ''))
    }
  )

  ipcMain.handle(
    IPC.cloudCreateRepo,
    (_event, provider: unknown, name: unknown, isPrivate: unknown) => {
      if (collabGuest?.isActive) throw new Error('Creating repositories is host-only in a shared session.')
      if (!isCloudProvider(provider)) {
        throw new Error('Unknown repository host.')
      }
      return createCloudRepo(provider, String(name ?? ''), Boolean(isPrivate))
    }
  )

  ipcMain.handle(
    IPC.cloudCreateRepoFromFolder,
    (
      _event,
      root: unknown,
      provider: unknown,
      name: unknown,
      isPrivate: unknown
    ): Promise<CloudPublishResult> => {
      if (collabGuest?.isActive) throw new Error('Publishing repositories is host-only in a shared session.')
      if (!isCloudProvider(provider)) {
        throw new Error('Unknown repository host.')
      }
      return gitCreateRepoFromFolder(
        String(root ?? ''),
        provider,
        String(name ?? ''),
        Boolean(isPrivate)
      )
    }
  )

  ipcMain.handle(IPC.cloudPickDir, async (): Promise<string | null> => {
    if (collabGuest?.isActive) return null
    const parent = dialogParent()
    if (!parent) return null
    const picked = await dialog.showOpenDialog(parent, {
      title: 'Choose a folder',
      properties: ['openDirectory', 'createDirectory']
    })
    if (picked.canceled) return null
    return picked.filePaths[0] ?? null
  })

  ipcMain.handle(IPC.cloudDefaultDir, () => (collabGuest?.isActive ? '' : app.getPath('documents')))

  ipcMain.handle(IPC.cloudOpenUrl, async (_event, url: unknown) => {
    if (collabGuest?.isActive) throw new Error('Opening repository links is host-only in a shared session.')
    const value = String(url ?? '')
    if (!/^https:\/\//i.test(value)) throw new Error('Only https links can be opened.')
    const decision = checkExternalUrl(value, resolveUrlAllowlist())
    if (!decision.allowed) throw new Error(decision.reason ?? 'That link is blocked by policy.')
    await shell.openExternal(value)
  })

  ipcMain.handle(IPC.gitStatus, (_event, root: unknown): Promise<GitStatusInfo> => {
    if (collabGuest?.isActive) throw new Error('Git is host-only in a shared session.')
    return gitStatus(String(root ?? ''))
  })

  ipcMain.handle(IPC.gitCommit, (_event, root: unknown, message: unknown) => {
    if (collabGuest?.isActive) throw new Error('Git is host-only in a shared session.')
    return gitCommit(String(root ?? ''), String(message ?? ''))
  })

  ipcMain.handle(IPC.gitPush, (_event, root: unknown) => {
    if (collabGuest?.isActive) throw new Error('Git is host-only in a shared session.')
    return gitPush(String(root ?? ''))
  })

  ipcMain.handle(IPC.gitPull, (_event, root: unknown) => {
    if (collabGuest?.isActive) throw new Error('Git is host-only in a shared session.')
    return gitPull(String(root ?? ''))
  })

  ipcMain.handle(IPC.gitCreateBranch, (_event, root: unknown, name: unknown) => {
    if (collabGuest?.isActive) throw new Error('Git is host-only in a shared session.')
    return gitCreateBranch(String(root ?? ''), String(name ?? ''))
  })

  ipcMain.handle(IPC.gitCheckout, (_event, root: unknown, name: unknown) => {
    if (collabGuest?.isActive) throw new Error('Git is host-only in a shared session.')
    return gitCheckout(String(root ?? ''), String(name ?? ''))
  })

  ipcMain.handle(IPC.gitMerge, (_event, root: unknown, branch: unknown) => {
    if (collabGuest?.isActive) throw new Error('Git is host-only in a shared session.')
    return gitMerge(String(root ?? ''), String(branch ?? ''))
  })

  ipcMain.handle(IPC.gitRebase, (_event, root: unknown, branch: unknown) => {
    if (collabGuest?.isActive) throw new Error('Git is host-only in a shared session.')
    return gitRebase(String(root ?? ''), String(branch ?? ''))
  })

  ipcMain.handle(
    IPC.gitCreatePr,
    (_event, root: unknown, title: unknown, base: unknown): Promise<PullRequestResult> => {
      if (collabGuest?.isActive) throw new Error('Git is host-only in a shared session.')
      const project = String(root ?? '')
      return gitCreatePullRequest(project, String(title ?? ''), String(base ?? '')).then((result) => {
        if (result.ok && result.url) recentRequests.set(scopeDirName(project), result.url)
        return result
      })
    }
  )

  ipcMain.handle(
    IPC.settingsSaveProvider,
    (_event, requestedProvider: unknown): SaveResult => {
      if (collabGuest?.isActive) {
        return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
      }
      if (!isProvider(requestedProvider)) {
        return { ok: false, status: getSettingsStatus(), error: 'Unknown provider.' }
      }
      try {
        return { ok: true, status: saveProvider(requestedProvider) }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC.settingsSaveSecondaryProvider,
    (_event, requestedProvider: unknown): SaveResult => {
      if (collabGuest?.isActive) {
        return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
      }
      if (requestedProvider != null && !isProvider(requestedProvider)) {
        return { ok: false, status: getSettingsStatus(), error: 'Unknown provider.' }
      }
      try {
        return { ok: true, status: saveSecondaryProvider(requestedProvider ?? null) }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC.settingsSaveModel,
    (_event, modelName: string, requestedProvider: unknown): SaveResult => {
      if (collabGuest?.isActive) {
        return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
      }
      const provider: Provider = isProvider(requestedProvider) ? requestedProvider : 'anthropic'
      try {
        return { ok: true, status: saveModel(String(modelName ?? ''), provider) }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC.settingsListModels,
    async (_event, requestedProvider: unknown, refresh: unknown): Promise<ModelListResult> => {
      const provider: Provider = isProvider(requestedProvider) ? requestedProvider : 'anthropic'
      if (collabGuest?.isActive) {
        return {
          ok: false,
          provider,
          models: [],
          error: 'Model settings are host-only in a shared session.'
        }
      }
      const status = getSettingsStatus()
      const current =
        provider === 'local'
          ? status.localModel
          : provider === 'qoder'
          ? status.qoderModel
          : provider === 'claude-cli'
            ? status.claudeModel
            : provider === 'opencode'
              ? status.openCodeModel
              : provider === 'gemini'
                ? status.geminiModel
                : provider === 'openai'
                  ? status.openAiModel
                  : provider === 'copilot'
                    ? status.copilotModel
                    : provider === 'bedrock'
                      ? status.bedrockModel
                      : provider === 'vertex'
                        ? status.vertexModel
                        : status.model
      try {
        const models =
          provider === 'local'
            ? await listLocalModels()
            : provider === 'qoder'
            ? await listQoderModels(Boolean(refresh))
            : provider === 'claude-cli'
              ? listClaudeCliModels()
              : provider === 'opencode'
                ? await listOpenCodeModels()
                : provider === 'gemini'
                  ? await listGeminiModels()
                  : provider === 'openai'
                    ? await listOpenAiModels()
                    : provider === 'copilot'
                      ? await listCopilotModels()
                      : provider === 'bedrock'
                        ? await listBedrockModelOptions()
                        : provider === 'vertex'
                          ? await listVertexModels()
                          : await listAnthropicModels()
        const options = models.some((model) => model.id === current)
          ? models
          : [{ id: current, displayName: `${current} (current)` }, ...models]
        return { ok: true, provider, models: options }
      } catch (error) {
        return {
          ok: false,
          provider,
          models: [{ id: current, displayName: `${current} (current)` }],
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC.settingsSaveOpenRouterKey,
    (_event, key: string): SaveResult => {
      if (collabGuest?.isActive) {
        return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
      }
      try {
        return { ok: true, status: saveOpenRouterKey(String(key ?? '')) }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC.settingsSaveOpenRouterModel,
    (_event, modelName: unknown): SaveResult => {
      if (collabGuest?.isActive) {
        return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
      }
      try {
        return { ok: true, status: saveOpenRouterModel(String(modelName ?? '')) }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC.settingsListOpenRouterModels,
    async (): Promise<OpenRouterModelListResult> => {
      if (collabGuest?.isActive) {
        return {
          ok: false,
          models: [],
          error: 'Model settings are host-only in a shared session.'
        }
      }
      const current = getSettingsStatus().openRouterModel
      const currentOption = { id: current, displayName: `${current} (current)` }
      try {
        const models = await listOpenRouterModels()
        return {
          ok: true,
          models: models.some((model) => model.id === current) ? models : [currentOption, ...models]
        }
      } catch (error) {
        return {
          ok: false,
          models: [currentOption],
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC.settingsSaveOpenCodeKey,
    (_event, key: string): SaveResult => {
      if (collabGuest?.isActive) {
        return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
      }
      try {
        return { ok: true, status: saveOpenCodeKey(String(key ?? '')) }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC.settingsSaveGeminiKey,
    (_event, key: string): SaveResult => {
      if (collabGuest?.isActive) {
        return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
      }
      try {
        return { ok: true, status: saveGeminiKey(String(key ?? '')) }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(IPC.settingsMcpList, () => {
    if (collabGuest?.isActive) return []
    return listMcpServers()
  })

  ipcMain.handle(
    IPC.mcpAppRequest,
    async (_event, appId: unknown, method: unknown, params: unknown) => {
      if (collabGuest?.isActive) throw new Error('MCP apps are host-only.')
      const id = typeof appId === 'string' ? appId.trim() : ''
      const call = typeof method === 'string' ? method : ''
      if (!id || !call) throw new Error('Invalid MCP app request.')
      if (call === 'ui/open-link') {
        const record =
          params && typeof params === 'object' ? (params as Record<string, unknown>) : {}
        const url = normalizeAppOpenLink(record.url)
        if (!url) throw new Error('Only http and https links can be opened from MCP apps.')
        const decision = checkExternalUrl(url, resolveUrlAllowlist())
        if (!decision.allowed) throw new Error(decision.reason ?? 'That link is blocked by policy.')
        await shell.openExternal(url)
        return {}
      }
      if (call === 'tools/call' || call === 'resources/read') {
        return handleMcpAppRequest(id, call, params)
      }
      throw new Error(`Unsupported MCP app request "${call}".`)
    }
  )

  ipcMain.handle(IPC.settingsMcpSave, (_event, rawServers: unknown) => {
    if (collabGuest?.isActive) {
      return { ok: false, servers: listMcpServers(), error: 'MCP servers are host-only in a shared session.' }
    }
    try {
      const servers = Array.isArray(rawServers) ? (rawServers as McpServerConfig[]) : []
      return { ok: true, servers: saveMcpServers(servers) }
    } catch (error) {
      return {
        ok: false,
        servers: listMcpServers(),
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })

  ipcMain.handle(
    IPC.settingsSaveGroqKey,
    (_event, key: string): SaveResult => {
      if (collabGuest?.isActive) {
        return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
      }
      try {
        return { ok: true, status: saveGroqKey(String(key ?? '')) }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC.settingsSaveOpenAiKey,
    (_event, key: unknown): SaveResult => {
      if (collabGuest?.isActive) {
        return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
      }
      try {
        return { ok: true, status: saveOpenAiKey(String(key ?? '')) }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC.settingsSaveVertexCreds,
    (_event, json: unknown, project: unknown, location: unknown): SaveResult => {
      if (collabGuest?.isActive) {
        return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
      }
      try {
        return {
          ok: true,
          status: saveVertexCreds(String(json ?? ''), String(project ?? ''), String(location ?? ''))
        }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC.settingsSaveBedrockCreds,
    (
      _event,
      accessKeyId: unknown,
      secretAccessKey: unknown,
      sessionToken: unknown,
      region: unknown
    ): SaveResult => {
      if (collabGuest?.isActive) {
        return { ok: false, status: getSettingsStatus(), error: 'Settings are host-only in a shared session.' }
      }
      try {
        return {
          ok: true,
          status: saveBedrockCreds(
            String(accessKeyId ?? ''),
            String(secretAccessKey ?? ''),
            String(sessionToken ?? ''),
            String(region ?? '')
          )
        }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(IPC.hooksLoad, () => (collabGuest?.isActive ? [] : loadHooks()))

  ipcMain.handle(IPC.hooksSave, (_event, raw: unknown) => {
    if (collabGuest?.isActive) {
      return { ok: false, hooks: [], error: 'Hooks are host-only in a shared session.' }
    }
    return saveHooksJson(String(raw ?? ''))
  })

  ipcMain.handle(IPC.harnessRun, (_event, options: unknown) => {
    if (collabGuest?.isActive) throw new Error('Harness evaluation is host-only in a shared session.')
    return runHarnessEval((options ?? {}) as Parameters<typeof runHarnessEval>[0])
  })
}

function dialogParent(): BrowserWindow | null {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow
  if (overlayWindow && !overlayWindow.isDestroyed()) return overlayWindow
  return null
}

function isMode(value: unknown): value is Mode {
  return value === 'plan' || value === 'solve' || value === 'explain'
}

function normalizeChatContext(value: unknown): ChatContext | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const roots = Array.isArray(raw.roots)
    ? raw.roots.filter((root): root is string => typeof root === 'string' && root.trim().length > 0)
    : []
  const snapshot =
    raw.snapshot && typeof raw.snapshot === 'object'
      ? (raw.snapshot as EditorSnapshot)
      : null
  return {
    roots,
    activeRoot:
      typeof raw.activeRoot === 'string' && raw.activeRoot.trim().length > 0
        ? raw.activeRoot.trim()
        : null,
    activePath: typeof raw.activePath === 'string' ? raw.activePath : null,
    activeName: typeof raw.activeName === 'string' ? raw.activeName : null,
    dirty: raw.dirty === true,
    snapshot,
    mode: isMode(raw.mode) ? raw.mode : undefined,
    attachments: normalizeChatAttachments(raw.attachments),
    btw: raw.btw === true ? true : undefined,
    goal: raw.goal === true ? true : undefined,
    grill: raw.grill === true ? true : undefined,
    browser: raw.browser === true ? true : undefined,
    appContext:
      typeof raw.appContext === 'string' && raw.appContext.trim()
        ? raw.appContext.slice(0, 20_000)
        : undefined
  }
}

const AI_COMPLETE_PROMPT = `You are an inline autocomplete engine for Python inside a code editor.
Continue the user's code exactly at the cursor. Return only the raw completion text: no markdown fences, no quotes, no explanation, and never repeat text that is already before the cursor. Keep it short — the rest of the current line, or one short following line when clearly useful. If there is no obviously useful continuation, return an empty string.`

function cleanCompletion(raw: string): string {
  let text = raw.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '')
  text = text.split('\n')[0].trimEnd()
  if (!text || /^\s*$/.test(text)) return ''
  if (text.length > 160) return ''
  return text
}
