const vscode = require('vscode')
const { spawn, execFile } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const ARTIFACT_EXTENSIONS = new Set(['.md', '.markdown', '.html', '.htm', '.txt', '.json'])

function workspaceRoot() {
  const folders = vscode.workspace.workspaceFolders
  return folders && folders.length ? folders[0].uri.fsPath : null
}

function openProject(folderArg) {
  const config = vscode.workspace.getConfiguration('smartide')
  const configured = (config.get('executablePath') || '').trim()
  const folder = typeof folderArg === 'string' ? folderArg : workspaceRoot()
  if (!folder) {
    vscode.window.showWarningMessage('SmartIDE: open a folder first.')
    return
  }
  const executable = configured || (process.platform === 'win32' ? 'SmartIDE.exe' : 'smartide')
  try {
    if (process.platform === 'darwin' && executable.endsWith('.app')) {
      spawn('open', ['-a', executable, folder], { detached: true, stdio: 'ignore' }).unref()
    } else {
      spawn(executable, [folder], { detached: true, stdio: 'ignore', shell: process.platform === 'win32' }).unref()
    }
    vscode.window.showInformationMessage(`SmartIDE: opening ${path.basename(folder)}…`)
  } catch (error) {
    vscode.window.showErrorMessage(`SmartIDE could not start: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function collectArtifacts(dir, out, depth) {
  if (depth > 4) return
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) collectArtifacts(full, out, depth + 1)
    else if (ARTIFACT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) out.push(full)
  }
}

async function showArtifacts() {
  const root = workspaceRoot()
  if (!root) {
    vscode.window.showWarningMessage('SmartIDE: open a folder first.')
    return
  }
  const dir = path.join(root, '.smartide', 'artifacts')
  const files = []
  collectArtifacts(dir, files, 0)
  if (!files.length) {
    vscode.window.showInformationMessage('SmartIDE: no artifacts yet. Ask SmartIDE to write a design doc, plan or walkthrough.')
    return
  }
  const picked = await vscode.window.showQuickPick(
    files.map((file) => ({ label: path.basename(file), description: path.relative(dir, file), file })),
    { placeHolder: 'Select a SmartIDE artifact to open' }
  )
  if (!picked) return
  const uri = vscode.Uri.file(picked.file)
  const ext = path.extname(picked.file).toLowerCase()
  if (ext === '.html' || ext === '.htm') {
    const choice = await vscode.window.showQuickPick(['Open preview in browser', 'Open source'], {
      placeHolder: 'Open HTML artifact'
    })
    if (!choice) return
    if (choice === 'Open preview in browser') await vscode.env.openExternal(uri)
    else await vscode.window.showTextDocument(uri)
    return
  }
  await vscode.window.showTextDocument(uri)
}

function runCli(args, output) {
  const cli = path.resolve(__dirname, '..', '..', 'cli', 'smartide.mjs')
  const nodePath = (vscode.workspace.getConfiguration('smartide').get('nodePath') || 'node').trim() || 'node'
  return new Promise((resolve) => {
    if (!fs.existsSync(cli)) {
      vscode.window.showErrorMessage('SmartIDE CLI not found next to this extension (cli/smartide.mjs).')
      resolve(1)
      return
    }
    output.show(true)
    output.appendLine(`> node ${path.relative(process.cwd(), cli)} ${args.join(' ')}`)
    execFile(nodePath, [cli, ...args], { cwd: path.dirname(path.dirname(cli)), timeout: 30000 }, (error, stdout, stderr) => {
      if (stdout) output.appendLine(stdout.trimEnd())
      if (stderr) output.appendLine(stderr.trimEnd())
      if (error) {
        output.appendLine(`Exit: ${error.code ?? error.message}`)
        resolve(typeof error.code === 'number' ? error.code : 1)
      } else {
        resolve(0)
      }
    })
  })
}

async function validateDefinition() {
  const kinds = [
    { label: 'Plugin manifest', command: 'plugins', sub: 'validate' },
    { label: 'Plugin catalog', command: 'plugins', sub: 'catalog' },
    { label: 'Workflow', command: 'workflows', sub: 'validate' },
    { label: 'Subagent', command: 'subagents', sub: 'validate' },
    { label: 'Scheduled automation', command: 'automations', sub: 'next' },
    { label: 'Remote SSH host', command: 'remote', sub: 'validate' }
  ]
  const kind = await vscode.window.showQuickPick(kinds, { placeHolder: 'Which SmartIDE definition do you want to validate?' })
  if (!kind) return
  const active = vscode.window.activeTextEditor
  let file = active && active.document.uri.scheme === 'file' && active.document.fileName.endsWith('.json') ? active.document.fileName : null
  if (!file) {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      filters: { JSON: ['json'] },
      defaultUri: workspaceRoot() ? vscode.Uri.file(workspaceRoot()) : undefined
    })
    file = picked && picked.length ? picked[0].fsPath : null
  }
  if (!file) return
  const output = vscode.window.createOutputChannel('SmartIDE')
  let code
  if (kind.command === 'remote' && kind.sub === 'validate') {
    // The CLI exposes `ssh-args`; validation happens as part of building the argv.
    code = await runCli(['remote', 'ssh-args', file, 'true'], output)
  } else {
    code = await runCli([kind.command, kind.sub, file], output)
  }
  if (code === 0) vscode.window.showInformationMessage(`SmartIDE: ${kind.label} is valid.`)
  else vscode.window.showWarningMessage(`SmartIDE: ${kind.label} failed validation — see the SmartIDE output channel.`)
}

function activate(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand('smartide.openProject', (uri) => {
      openProject(uri && uri.fsPath ? uri.fsPath : undefined)
    }),
    vscode.commands.registerCommand('smartide.showArtifacts', () => showArtifacts()),
    vscode.commands.registerCommand('smartide.validateDefinition', () => validateDefinition())
  )
}

function deactivate() {}

module.exports = { activate, deactivate }
