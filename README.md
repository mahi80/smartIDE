# SmartIDE

SmartIDE is a compact desktop coding workspace: a small IDE with a project tree, editor, terminal and git panel, a floating assistant overlay summoned with one shortcut, repository chat that reads your code and asks for approval before every edit, parallel plan runs in isolated worktrees, and a live session another machine can join from one link. API keys stay encrypted on the machine that saved them.

## Demo

https://github.com/user-attachments/assets/0a0a1d85-05fd-458e-b6af-f6ebecdbf8cd

86-second feature tour — overlay assistant, embedded terminal, review-first edits, skills, and parallel agents. The same cut is in the [downloads README](https://github.com/mahi80/smartide-downloads#demo) and the [latest release](https://github.com/mahi80/smartide-downloads/releases/latest/download/smartide-demo.mp4).

## What's new in 0.1.27

- **Up to ten background agents at once.** The Runs dock starts up to ten runs in parallel, each in its own git worktree; extra runs wait in the queue.
- **No arbitrary limits on runs or plans.** Finished runs are no longer capped at 30 stored records, and multi-step plans are no longer cut off at 8 steps.
- **Updates download reliably** (from 0.1.25): a second update check during an active download no longer starts a rival download into the same folder, which could make the finished file fail to install.
- **Skills with Windows line endings** (from 0.1.25): a `SKILL.md` saved with CRLF endings now parses its frontmatter correctly, so its description and metadata are picked up instead of falling back to the body text.

## How SmartIDE differs

|  | **SmartIDE** | **Heavyweight agentic IDE** (e.g. Antigravity) | **Editor + AI plugin** (e.g. VS Code + Copilot) |
| --- | --- | --- | --- |
| Everyday shape | Floating overlay on one shortcut, plus a compact IDE | Full IDE built around long autonomous sessions | Your existing editor with a chat sidebar |
| Who checks the work | You, as it happens: commands wait for approval, edits are undoable | The agent runs to completion, then verifies in a browser | You accept suggestions one at a time |
| Parallel agents | Up to ten runs at once in isolated git worktrees; per-run diff, merge or discard | Agent manager for long missions (varies by vendor) | No built-in worktree isolation |
| Second pair of eyes | One link: a guest joins in a browser, edits land on your disk | Account-based collaboration | Extension-dependent |
| Credentials | Keys encrypted on-device, or a Claude subscription seat via Claude Code CLI | Vendor account | Vendor account |
| Model choice | Anthropic, OpenRouter fallback, Qoder CLI, Claude CLI | Vendor-selected | Vendor-selected |
| Price | 3-month trial, then $20 once per machine | Plan-dependent | Subscription per seat |

**Why that is better for hands-on work:** you review every step instead of auditing an unattended run — approvals before commands, Undo on edits, and a diff/merge/discard decision per background run. **Why it wins for enterprise seats:** the Claude CLI provider runs on a subscription seat with no API key, and your keys never leave the machine. **Why the price is different:** one $20 licence per machine instead of a per-seat subscription.

### Why this instead of Antigravity?

They are different tools.

- **Antigravity** is a heavyweight agentic IDE. It plans and executes long autonomous coding sessions and verifies its work in a browser. That is the right shape for shipping a feature while you do something else.
- **SmartIDE** is deliberately smaller. One shortcut opens a floating assistant beside your editor, the repo chat reads your code and asks for approval before every edit (with Undo), a one-link live session brings in a second pair of eyes, and your API keys never leave your machine.

Use Antigravity for long unattended runs; keep SmartIDE for the changes you want to review as they happen.

## Install (one click)

[![Download SmartIDE for Windows](https://img.shields.io/badge/Download-Windows%20installer-5f7cf7?logo=windows&logoColor=white)](https://github.com/mahi80/smartide-downloads/releases/latest/download/SmartIDE-Setup.exe)

1. Click the button above, then double-click `SmartIDE-Setup.exe`.
2. The app installs only for your Windows user. If Git, Python, Docker Desktop or Cloudflare Tunnel (`cloudflared`) is missing, setup asks whether to install it: Git and Docker show the normal Windows administrator (UAC) prompt, Python installs for your user without admin rights, and cloudflared is a small per-user install. Decline any of them to install it yourself later.
3. Launch **SmartIDE** from the Start menu.

> Release installers are code-signed when the `WIN_CSC_LINK` signing secret is configured, so SmartScreen shows the verified publisher instead of a warning. Local builds without signing secrets are unsigned: if SmartScreen shows "Windows protected your PC", choose **More info → Run anyway**.

## Install on macOS (DMG)

Download the DMG from the [latest release](https://github.com/mahi80/smartide-downloads/releases/latest): `SmartIDE-<version>-arm64.dmg` for Apple Silicon or `SmartIDE-<version>-x64.dmg` for Intel Macs.

1. Open the DMG and drag **SmartIDE** into Applications.
2. Release DMGs are Developer ID signed and notarized when the macOS signing and notarization secrets are configured. Local builds without those secrets are ad-hoc signed and not notarized; if macOS blocks the first launch, either Control-click the app and choose **Open**, or clear the quarantine flag once:

   ```bash
   xattr -cr /Applications/SmartIDE.app
   ```

3. Allow **Screen Recording** (and **System Audio Recording** on macOS 14.2 or later) for SmartIDE under **System Settings → Privacy & Security** the first time you capture or start listening.
4. Shortcuts use Cmd instead of Ctrl: `Cmd+Option+Shift+Space` summon, `Cmd+Option+Enter` capture, `Cmd+Option+M` click-through, `Cmd+Option+I` focus the IDE.

macOS notes:

- The terminal uses your login shell (`$SHELL`, zsh by default) and inherits the PATH from your shell profile, so Homebrew, nvm and the Qoder CLI resolve as they do in Terminal.
- Keys and tokens are stored in the macOS Keychain. Signed builds keep Keychain access across updates; ad-hoc builds may ask again after an update.
- Local Whisper speech-to-text is bundled for Apple Silicon. On Intel Macs, add a Groq key in Settings for transcription.
- Logs are in `~/Library/Application Support/smartide/logs`, and the cached interview answers are in `~/Library/Application Support/smartide/prep.md`.

## Install on Ubuntu (AppImage or deb)

Download from the [latest release](https://github.com/mahi80/smartide-downloads/releases/latest) (x64):

- **AppImage**: `SmartIDE-<version>-x64.AppImage` — `chmod +x` it and run. Ubuntu 22.04+ needs the `libfuse2` (24.04: `libfuse2t64`) package; without it, run `./SmartIDE-<version>-x64.AppImage --appimage-extract-and-run`.
- **deb**: `SmartIDE-<version>-x64.deb` — install with `sudo apt install ./SmartIDE-<version>-x64.deb`.

Ubuntu notes:

- Install **git** and **python3** with pip (`sudo apt install git python3 python3-pip`) for Clone/Push and the Python console; the editor and assistant run without them. Install `docker.io` or Docker Desktop if you want the Docker Build/Compose buttons.
- Settings, API keys and cached data live in `~/.config/smartide`.
- The screen-aware overlay works on Linux through Electron desktop capture. X11 sessions capture directly; Wayland sessions use the xdg-desktop-portal (PipeWire) picker, so install `xdg-desktop-portal` plus a backend such as `xdg-desktop-portal-gnome`, `xdg-desktop-portal-kde` or `xdg-desktop-portal-wlr`, or log in with X11/XWayland. The overlay requests always-on-top and all-workspaces pinning, which X11 window managers and most Wayland compositors honour; some tiling compositors ignore always-on-top.
- System-audio listening on Linux captures the default output monitor through PulseAudio/PipeWire (`parec`). Install `pulseaudio-utils` (`pipewire-pulse` too on PipeWire sessions) and make sure a default output device is set. If `parec` is missing or no monitor is found, the Listen notice says which package or setting to fix.

## On a new Windows PC

- Windows 10/11 (x64).
- Keep the installer open when it offers Git, Python, Docker Desktop and cloudflared — accepting them gives a working Clone/Push, Python console, container build and Share/Live session without extra steps. Git and Docker are the parts that ask for administrator approval.
- **Git for Windows** on `PATH` — needed for Clone, Push and Pull. Editing, the assistant and the Python console run without it.
- **Python 3 with pip** — the IDE looks for `SMARTIDE_PYTHON`, a Microsoft Store Python, the `py` launcher, then `python` on `PATH`. Running cells and `!pip install` need it.
- **Docker Desktop** (optional) — enables **Docker Build** when a `Dockerfile` is open and **Compose Up** for `docker-compose.yml`/`compose.yml`; both run in the integrated terminal. Docker Desktop needs WSL2.
- **WSL runtime** (optional) — in **Settings → Runtime**, switch from **Local Windows** to **WSL (Linux)** and pick a distro. The terminal, Python cells, `!pip install` and the Docker Build/Compose checks then run inside that distro. The first cell creates a venv at `~/.smartide/venv` in the distro; project files stay on your Windows drive at `/mnt/<drive>/...`. Install WSL with `wsl --install -d Ubuntu` in an administrator PowerShell and reboot if the distro list is empty.
- **Cloudflare Tunnel** (optional) — used by Share/Live sessions; SmartIDE can also download it on demand.
- Keys stay on the machine where you saved them: Anthropic/Groq keys and GitHub/GitLab tokens are encrypted per Windows user (DPAPI). Add them in **Settings** on each PC, or set `ANTHROPIC_API_KEY`, `GROQ_API_KEY`, `GITHUB_TOKEN` / `GITLAB_TOKEN` as environment variables before launch.

### First test on the laptop

1. Install, accept the Git and Python prompts, and confirm the UAC prompt appears only for Git.
2. Open **Settings** and save an Anthropic key; the warning banner in the overlay disappears.
3. Press `Ctrl+Alt+Enter` on any window and check that the answer streams back.
4. Click **Clone**, pick a public repository, and confirm it opens in the sidebar.
5. Run a cell in the console (`print("ok")`), then try `!pip install requests`.
6. Open **Git**, make a change, commit, and push a scratch branch; create a pull/merge request if you added a token.

### If you declined the installer prompts

Open PowerShell (Win+X → Terminal) and run:

```powershell
git --version
python --version
python -m pip --version
where.exe git
where.exe python
```

Expected: `git version 2.xx.x.windows.1`, `Python 3.12.x` (3.10+ works), and a pip path under `...\site-packages\pip`. If `python` opens the Microsoft Store, only the store alias exists — go to Settings → Apps → Advanced app settings → App execution aliases, turn off `python.exe` and `python3.exe`, then install Python below.

### Install from PowerShell

```powershell
winget install --id Git.Git -e --source winget
winget install --id Python.Python.3.13 -e --source winget
python -m ensurepip --upgrade
```

If `winget` is unavailable, install [Git for Windows](https://git-scm.com/download/win) (keep the default "Git from the command line and also from 3rd-party software" PATH option) and [Python for Windows](https://www.python.org/downloads/windows/) (tick "Add python.exe to PATH" and the py launcher).

Close and reopen PowerShell, then verify again:

```powershell
git --version; python --version; python -m pip --version
```

Restart SmartIDE after installing Git or Python so it picks up `PATH`.

## Using it

| Shortcut | Action |
| --- | --- |
| `Ctrl+Alt+Shift+Space` | Show / hide the assistant overlay |
| `Ctrl+Alt+Enter` | Capture the screen and answer |
| `Ctrl+Alt+M` | Toggle click-through |
| `Ctrl+Alt+I` | Focus the IDE window |
| `Ctrl+Alt+R` | Toggle the floating runs monitor |
| `Ctrl+Alt+Shift+Q` | Quit |

- Open **Settings** in the overlay, paste an Anthropic API key (stored encrypted for your Windows user). An optional Groq key speeds up speech-to-text.
- If a Claude answer fails (rejected key, rate limit, or outage), an OpenRouter key saved in Settings retries the same request through OpenRouter, default model `openrouter/auto`; override it with `SMARTIDE_OPENROUTER_MODEL`. OpenRouter can also answer on its own when no Anthropic key is set.
- Highlight code in the editor or the overlay's mirror pane: with the composer empty, `Enter` explains that selection. Typed requests carry the editor buffer and selection as context.
- Edit the cached interview answers in your app-data folder (`%APPDATA%\smartide\prep.md` on Windows, `~/Library/Application Support/smartide/prep.md` on macOS); it is seeded from `resources/prep.md` on first run.
- Install Python packages from a console cell with `!pip install <pkg>`; they land in the interpreter the kernel runs. The editor autocompletes imports and module members, and shows AI suggestions you accept with `Tab`.
- **Terminal** (the Terminal button, or `Ctrl`/`Cmd` plus the backtick key) opens a real shell — `cmd.exe` on Windows, your login shell on macOS — in the output panel, started in the current project folder. Run `claude` there and it edits the same workspace you have open; the session keeps running when you switch tabs or hide the panel. **Restart** starts a fresh shell in the current folder. When a tool in the terminal changes the open file on disk, the editor reloads it automatically; if you have unsaved edits, you get a warning instead so your save cannot silently overwrite the change.
- The overlay starts listening on launch; the mic button pauses/resumes. Every transcript line has **×** to hide it and **R** restores hidden lines.
- **Max** in the overlay titlebar maximizes or restores the window. Drag the horizontal grip under the transcript or above the code mirror to resize either pane and free up room for answers.
- Drag the dividers between the project list, the editor and the Assistant to resize them, and the divider above the bottom dock to grow or shrink it. Output and Terminal share the dock side by side, with a divider between them. Sizes are remembered per Windows/macOS user.
- Files open in **tabs**: clicking another file in the tree adds a tab instead of replacing the current buffer, clicking an already-open file focuses its tab, and `Ctrl+W` closes a tab (middle-click works too). Each tab keeps its own undo history and unsaved state; switching is `Ctrl+Tab` / `Ctrl+Shift+Tab`.
- Syntax highlighting covers Python, JavaScript/TypeScript (including JSX/TSX), JSON, HTML, CSS, Markdown, SQL and YAML. Markdown tabs have a **Preview** toggle, and `.csv`/`.tsv` files open in a scrollable table with a **Raw** toggle for editing the text.
- If the open file is a `Dockerfile` or a compose file, the toolbar shows **Docker Build** or **Compose Up**, which checks that Docker Desktop is running and sends the command to the integrated terminal.

## Repository chat

The **Chat** panel (right side of the IDE) talks to Claude about the folders you have open, using the same Anthropic key as the overlay.

- Tools: the model can list files, search contents, read files, replace or write files, and run commands in the project folder. Every command asks for approval first; write tools keep a backup so **Undo** restores the last edit.
- **Code intelligence (Python and Java)**: when an open folder contains Python or Java files, the assistant also gets three static-analysis tools powered by the bundled [CodeRepoAnalyzer](https://github.com/mahi80/CodeRepoAnalyzer): `repo_map` (entry points, external systems, data models, hubs, test coverage), `repo_explain` (callers, callees, data touched and tests for one symbol) and `repo_impact` (blast radius and the tests to run before changing or deleting code). The analysis is read-only, uses the same Python interpreter as the cells, and keeps its index in SmartIDE's app data — nothing is added to your repository. Projects in other languages keep the file tools above.
- The dropdown in the chat header picks the Anthropic model for repository chat (and for Anthropic-backed overlay answers). Switching mid-session keeps the conversation; **New chat** clears it. Long tool runs can be stopped while streaming.
- Secrets are not readable through the chat tools: `.env`-style files, keys and credentials are skipped the same way the tree scan skips them, and edits are limited to the open folders.
- During a live sharing session the same assistant is available to guests. Their messages run on the host's agent with the host's API key; command approvals show up in the guest's chat and the conversation is mirrored into the host's panel.

## Plans and parallel runs

For a larger change, ask the chat to plan it. The planner returns 2–6 steps with dependencies (independent steps can run in parallel, the last one verifies), and the **Runs** dock shows the plan.

- **Run plan** turns each step into an autonomous agent session in its own git worktree, branched from the current HEAD. Later steps merge their prerequisites' branches before starting, and up to ten steps run at the same time.
- Every agent still asks before it runs a command, edits only inside its worktree, and commits its step when it finishes; **Diff** shows what it changed and **Discard** removes the worktree and branch.
- A **floating runs monitor** opens by itself while agents work (`Ctrl+Alt+R` toggles it). It shows what every step is doing, pending commands with **Allow**/**Deny**, and lets you **Pause** a step, **Resume** it, **Stop** one step or **Stop plan**. Pause takes effect at the next safe point (before the next model step or tool call); paused steps free their concurrency slot, and pending approvals are kept, so a monitor reopened later still offers them.
- Agents follow the bundled [ponytail](https://ponytail.dev) rules: the least code that works, no unasked abstractions, and a closing note on anything skipped or risky — while keeping validation, error handling, security and accessibility intact.
- Every agent, in chat and in runs, also follows a default engineering baseline on Windows and Ubuntu/WSL: the project's ADRs and tool configs come first; then Sonar-style defaults (no duplicated or dead code, bounded complexity, no swallowed exceptions or hardcoded secrets), clean under ruff/pylint for Python and eslint/tsc for TypeScript/JavaScript, new logic with tests and coverage on touched files, and no dependency with a known CVE (checked with pip-audit, osv-scanner or npm audit). Commands are written to run on both platforms, and if a check cannot run the agent says so instead of implying it passed.
- Plan progress is checkpointed to PostgreSQL when `SMARTIDE_PG_URL` or the encrypted setting is set (a file fallback otherwise), so an interrupted plan survives a restart and can resume its interrupted steps.
- **Spec-to-proof acceptance matrix**: the design sheet numbers requirements from the saved design (`FR-n`, `NFR-n`, `SEC-n`, `EVAL-n`, plus bullets or table rows under requirement/security/evaluation headings). When drafting a plan, every step declares which requirement IDs it satisfies. Open the design sheet's **Acceptance** tab to see each requirement mapped to its plan step, files, gate tests, demo-verification screenshots and a citation such as `Design §11 FR-1, implemented in step #2, test passing, demo verified`. **Export PDF** saves that matrix as a shareable report, and overlay E answers cite the same entries instead of paraphrasing.
- **Interview answer quality, measured**: the design sheet's **Eval** tab builds golden interviewer questions from your prep notes and saved design (numbered design sections, ready one-liners, and live build/acceptance state), answers each through the same E-mode pipeline, and grades the answers for grounding, expected-fact recall, `Design §X` citation validity and latency. **Run eval** uses your configured model and saves each report to the app-data folder as `evals/interview-eval-*.json` and `.md`, showing first-token p50/p90, the share of answers grounded in design/build state, and any invented citations. When a new interviewer question arrives while an answer is still streaming, the stale answer is interrupted and the new question is answered next.

## Live workspace sharing

Share an open workspace over the internet so another developer can browse, edit and save the same files in their own SmartIDE — their app talks to your PC, nothing is cloned.

1. The host needs `cloudflared`, but you don't have to install it: on first **Start sharing** SmartIDE downloads a pinned, checksum-verified Cloudflare Tunnel binary (~20–55 MB) into its app data folder. An installed copy on `PATH`, the usual package locations (`winget`, Homebrew, Scoop, Chocolatey) or `SMARTIDE_CLOUDFLARED` takes precedence, and without internet you can install it manually (`winget install --id Cloudflare.cloudflared` on Windows, `brew install cloudflared` on macOS).
2. Host: click **Share** in the IDE header, then **Start sharing**. Copy the invite link (`https://….trycloudflare.com/#<session>.<token>`); it is reusable until it expires after 15 minutes, with up to 8 guests. Connected guests appear as chips in the dialog. The same start/stop, invite copy and join/leave controls also live in the assistant overlay under **Settings → Live sharing**.
3. Guest: open SmartIDE → **Share** → **Join a session**, paste the invite and a display name. The host's project trees load in the sidebar; opening a file reads it from the host, and saving writes it to the host's disk. Typing mirrors live to the host's editor (~250 ms) while the same file is open on both sides, and is only written to disk when someone saves.
4. **Download project as zip** (guest): saves a zip of all shared folders to the guest's laptop — build folders (`node_modules`, `.git`, `dist`, `venv`, …) and secret-bearing files are left out, and the archive is capped at 100 MB. The host sees a notice when a guest downloads it. A single shared folder produces `<folder>.zip`; several folders produce `workspace.zip` with one top-level folder each.

How it works and what is limited:

- Files are relayed through a main-process WebSocket on the host; the invite token is compared timing-safe and never leaves the two apps. Paths outside the shared folders, secret-bearing files, binaries and files over 2 MB are rejected.
- If the connection drops (network blip, tunnel hiccup, laptop sleep), the guest reconnects automatically with backoff for about a minute, reusing the same session and token; the header shows **Reconnecting** meanwhile. Edits made while disconnected are refused rather than queued, so nothing is silently lost. If the host stopped sharing, the guest is returned to normal mode instead of retrying forever.
- The host watches its folders: when a file changes on disk (or a guest saves), every connected editor reloads it. Live drafts are mirrored both ways while the file is open on both sides but stay in memory until a save. There is no character-level merge — if both sides type at once, the latest keystroke stream wins, and the last save wins on disk. Opening or closing a project on the host while sharing updates every guest's sidebar live, and the shared-folder guards follow the new list.
- Guests cannot create, delete or rename files; the zip download is a read-only copy of the shared folders that includes binary files but leaves out build folders and secret-bearing files. The **Chat** panel works for guests: requests run on the host's chat agent with the host's API key, commands wait for approval in the guest's panel, and edits apply to the host's files (Undo works on the shared agent). The terminal and git panel stay host-only and their controls are hidden.
- Quick tunnels are ephemeral and reachable by anyone holding the link — treat the invite like a password, keep the host awake, and use **Stop sharing** to kill the tunnel immediately.

## Phone answer mirror (prototype)

A feature-flagged LAN bridge that mirrors streamed answers to a phone browser. It is intentionally narrow: pairing plus answer mirror only — no audio, no screen capture, no questions from the phone, no relay.

1. Launch SmartIDE with the flag: `SMARTIDE_PHONE=1` (`$env:SMARTIDE_PHONE="1"` in PowerShell before `npm run dev`).
2. Open **Settings → Show pairing code** and scan the QR with the phone camera. The computer and phone must be on the same Wi-Fi. Windows may ask to allow SmartIDE on private networks — allow it, or the phone cannot connect.
3. First time only: open the certificate URL shown under the QR on the phone (plain HTTP on port `18080`), install **SmartIDE Local CA**, then show a fresh pairing code. Each code is single-use and expires after two minutes.

How it is built:

- HTTPS on the `18443` port ladder, bound to explicit LAN addresses (never `0.0.0.0`), with a local CA and an IP-SAN leaf certificate regenerated when the address set changes.
- Pairing token travels in the URL fragment (never sent to a server or logged), is exchanged for an `HttpOnly; Secure; SameSite=Strict` session cookie, and failed redemptions are rate-limited.
- Socket upgrade requires both a valid session cookie and a same-origin `Origin` header.
- `AgentRunner` events are mirrored onto the existing overlay stream: `agentStarted` / `agentDelta` / `agentFinal` / `agentError` become `answer.start` / `answer.delta` / `answer.end` / `answer.error`. A phone joining mid-answer receives a snapshot.
- Sessions are in memory, so restarting SmartIDE requires a fresh scan.

## Git, GitHub and GitLab

- **Clone**: click **Clone** in the IDE header, choose GitHub or GitLab, pick from your repositories (or paste `owner/repo` or an https URL), choose a folder, and Clone. Public repositories clone without a token.
- **Git panel**: click **Git** for the change list, commit (stages everything), push/pull, switch or create branches, merge or rebase, and open a pull request (GitHub) or merge request (GitLab).
- **Tokens**: add a GitHub PAT (contents read/write plus pull requests read/write) or a GitLab PAT in **Settings**. Tokens are encrypted with Windows DPAPI and passed to git through a temporary config header — never stored in remotes or URLs.
- Token-based API actions cover `github.com` and `gitlab.com` remotes.

## Licence

SmartIDE is free to try for **3 months** from first launch. After the trial ends the IDE asks for a licence key.

- **Machine ID** — Settings → Licence (or the activation screen) shows it as 8 groups of 4 characters. It is a hash of an OS identifier (Windows MachineGuid, macOS IOPlatformUUID, Linux machine-id), not your name or hardware serials.
- **Price** — $20, perpetual for that machine. The first 3 months are free; after that the app asks for a licence key.
- **Getting a key** — send the Machine ID shown in Settings → Licence (with your order reference). Keys are issued from a separate private signer repository (`mahi80/smartIDELicence`, not public): the issuer runs its **Issue SmartIDE licence** workflow with your Machine ID and sends back the resulting key. Paste it into the activation screen.
- Activation is **offline**: the app verifies an Ed25519 signature against a public key embedded in the build, so no account or server round-trip is needed and keys keep working without internet.
- Moving to a new laptop means a new Machine ID and a new key. Deleting the app data folder starts a fresh trial; the licence itself is tied to the machine.
- The signer holds the Ed25519 private key in its Actions secret; only the public verification key ships in the app, so the app can check a key without being able to create one.

To read the Machine ID without opening the app, run this in Windows PowerShell 5.1 (same algorithm as the app — SHA-256 of `smartide:` plus the Windows MachineGuid, first 16 bytes):

```powershell
$guid = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Cryptography').MachineGuid
$sha = [System.Security.Cryptography.SHA256]::Create()
$hash = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes("smartide:$guid"))
$hex = -join ($hash[0..15] | ForEach-Object { $_.ToString('x2') })
$hex.ToUpper() -replace '(.{4})(?=.)', '$1-'
```

## Updates

The installed app checks for a new release at launch and every six hours.

- **Windows** downloads the update in the background and installs it when you restart (Settings → Updates, or the **Restart vX** button in the IDE header). Signed releases verify the publisher signature before installing; unsigned local builds skip that check and may show SmartScreen once when the update runs.
- **macOS and Linux** builds do not self-install from the in-app updater, so the app shows **Update vX** and opens the release download page. Quit SmartIDE, run the new signed/notarized package, and reopen.
- The feed is the public [smartide-downloads](https://github.com/mahi80/smartide-downloads) repository; only the licence signer stays in a separate private repository.
- Updates never change your settings, keys, licence or cached data.

## Logs

**Open logs** in Settings opens `%APPDATA%\smartide\logs`:

- `main.log` — app startup, assistant errors, git and clone failures. Rotates to `main.log.1` past 1 MB.
- `setup.log` — installer Git/Python/Docker/cloudflared detection, your Yes/No choices, and winget/Python exit codes and output. If that folder cannot be written during setup, check `%TEMP%\smartide-setup.log`.
- Keys and tokens are never written to these files; anything matching a key pattern is redacted.

## Build from source

```bash
npm install
npm run dev        # development app
npm test           # pairing, plan, run, WSL, updater and pause-gate unit tests
npm run build      # bundle main/preload/renderer into out/
npm run dist:win   # NSIS one-click installer in release/ (Windows)
npm run dist:mac   # DMG in release/ (run on a Mac)
npm run dist:linux # AppImage and deb in release/ (Linux)
```

### Signing and notarization

Packaging reads signing settings from environment variables so certificates never live in the repository:

- **Windows**: set `WIN_CSC_LINK` (base64-encoded `.pfx`, a file path, or an HTTPS URL) and `WIN_CSC_KEY_PASSWORD`. Optionally set `WIN_CSC_PUBLISHER_NAME` to the certificate's exact subject CN. electron-builder signs the app executable and installer with SHA-256 and an RFC 3161 timestamp, and update signature verification turns on. Without `WIN_CSC_LINK`, `dist:win` falls back to the unsigned installer (no certificate is embedded, SmartScreen warns).
- **macOS**: set `CSC_LINK` (base64-encoded `.p12`, a file path, or an HTTPS URL) and `CSC_KEY_PASSWORD`, plus notarization credentials — either `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`, or `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`, or `APPLE_KEYCHAIN` and `APPLE_KEYCHAIN_PROFILE`. electron-builder enables hardened runtime, applies `build/entitlements.mac.plist` / `build/entitlements.mac.inherit.plist`, and submits the app for notarization. Without `CSC_LINK`/`CSC_NAME`, `dist:mac` falls back to the ad-hoc signed, unnotarized DMG.
- **CI**: `.github/workflows/windows.yml` reads `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` and optional `WIN_CSC_PUBLISHER_NAME`; `.github/workflows/mac.yml` reads `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD` and the Apple notarization secrets. Keep these in repository secrets; never commit certificates or passwords.

## Testing

```bash
npm run typecheck   # tsc --noEmit
npm test            # unit tests (node:test, test/**/*.test.ts)
npm run test:e2e    # build, then drive the real Electron app with Playwright (e2e/**/*.spec.ts)
npm run test:all    # all three
```

On Linux without a display, run the end-to-end suite under Xvfb: `xvfb-run -a npm run test:e2e`. The `Tests` workflow runs all three on every push to `main` and on pull requests.

The end-to-end tests launch the built app once per test with an isolated `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA` and `XDG_CONFIG_HOME`, and pin the app's data folder with `--user-data-dir`, so they never touch your settings, keys or licence. Inherited `GIT_CONFIG_*`/`GIT_ASKPASS` variables and `ANTHROPIC_*`, `GITHUB_TOKEN`/`GITLAB_TOKEN` and other provider keys are dropped. They need `git`, `python3` and `sh`/`bash` on `PATH`, and no network or API key.

Supported platforms for the end-to-end suite:

| OS | Status |
| --- | --- |
| Linux | Supported, run in CI (`ubuntu-latest`, under Xvfb). One test is skipped there: maximising the overlay needs a window manager, which Xvfb does not provide. |
| macOS | Expected to work (shortcuts use `ControlOrMeta`, so Cmd on macOS), but not run in CI. |
| Windows | Skipped with a message: the terminal, Python, Git and live-session tests drive bash, POSIX tools (`pwd`, `touch`, `sh`) and a bash stand-in for `cloudflared`. The unit tests (`npm test`) have no such dependency, but CI runs them on Linux only. |

How the suite stays offline:

- `e2e/support/fakeAnthropic.ts` is a local, scripted stand-in for the Anthropic Messages API (streaming, tool use, errors). The app reaches it through `ANTHROPIC_BASE_URL`, so the repository chat, the overlay assistant, background runs and plans are tested against scripted replies.
- Native file dialogs are stubbed in the main process (`smart.pickOpen` / `smart.pickSave`).
- Clone uses a git `insteadOf` rule that points `https://github.com/e2e/` at a local bare repository.
- Push and pull run against a local bare repository, and against an scp-style origin (`e2e-host:team/demo.git`) through a stand-in `core.sshCommand`. A recording `git` on `PATH` checks that no `Authorization` header is sent to hosts other than github.com and gitlab.com.
- The live-session test runs two app instances (host and guest) and replaces `cloudflared` with a script that prints a quick-tunnel URL, so the guest connects over loopback.

| Spec | Covers |
| --- | --- |
| `launch.spec.ts` | Both windows open, version and trial badge, empty workspace, panel toggles, model list |
| `projects.spec.ts` | Add/close projects, tree collapse, duplicate folders, open files, restore after restart |
| `editor.spec.ts` | Edit/dirty/save, Save As, Open, tabs, close confirmation, reload on disk change, CSV table, Markdown preview (CRLF, continued bullets, ordered start, fenced `#` lines), Docker actions |
| `python-terminal.spec.ts` | Run buffer or selection, tracebacks, kernel state and restart, output dock, terminal shell and restart |
| `git.spec.ts` | Status, commit, branches, merge (with confirmation), push/pull to a local and an scp-style remote (no token sent), PR form, Clone dialog |
| `chat.spec.ts` | Streaming answers, history, list/read/write/replace tools, Undo, path sandbox, command approval/denial, API errors, Stop, New, model switch, no-key banner |
| `overlay.spec.ts` | Overlay show/hide, ask, modes, editor P/S/E hand-off, editor mirror, Settings (API key, model, click-through, backend) |
| `license.spec.ts` | Licence dialog, invalid key, expired-trial wall |
| `collab.spec.ts` | Share dialog checks, invite validation, host and guest session end to end |
| `runs.spec.ts` | Worktree runs, diff, merge, discard, stop, command approval, plans as a dependency graph, acceptance matrix and PDF export |

## Platforms

Windows 10/11 (x64), macOS (Apple Silicon and Intel) and Ubuntu (x64 AppImage + deb) are supported. The Windows installer is built by the `windows.yml` workflow (code-signed when `WIN_CSC_LINK` is set), macOS DMGs by `mac.yml` (Developer ID signed and notarized when the signing secrets are set, otherwise ad-hoc signed) and Linux packages by `linux.yml`, then attached to the release. The AppImage needs `libfuse2`/`libfuse2t64` (or `--appimage-extract-and-run`). Screen capture and the overlay work on all three platforms (Screen Recording permission on macOS; X11 or xdg-desktop-portal/PipeWire on Linux), and system-audio loopback needs Windows, macOS 14.2+ with System Audio Recording allowed, or a PulseAudio/PipeWire monitor (`parec`) on Linux.
