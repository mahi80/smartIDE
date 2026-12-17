# SmartIDE for VS Code

Thin companion extension that connects VS Code to the SmartIDE desktop app.

## Commands

- **SmartIDE: Open Workspace in SmartIDE** — launches the SmartIDE executable with the
  current folder (also available from the Explorer context menu). Configure
  `smartide.executablePath` when SmartIDE is not on `PATH`.
- **SmartIDE: Browse Artifacts** — lists files under `.smartide/artifacts` (design docs,
  plans, walkthroughs, HTML/Markdown) and opens them in the editor or browser.
- **SmartIDE: Validate Hub Definition** — runs `cli/smartide.mjs` (Node 24+, `smartide.nodePath`)
  against a plugin manifest, catalog, workflow, subagent, automation or remote host JSON file.

This extension is a source scaffold (`extensions/vscode`); package it with `vsce` from this
folder once the SmartIDE executable path is configured.
