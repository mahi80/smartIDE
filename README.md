# SmartIDE

Screen-aware AI interview copilot and mini IDE for Windows. A normal editing window plus an invisible, always-on-top assistant that hears the interviewer, keeps a live transcript and answers in short bullets — grounded in your prep notes and the code in your editor.

## Install (one click)

[![Download SmartIDE for Windows](https://img.shields.io/badge/Download-Windows%20installer-5f7cf7?logo=windows&logoColor=white)](https://github.com/mahi80/smartIDE/releases/latest/download/SmartIDE-Setup.exe)

1. Click the button above, then double-click `SmartIDE-Setup.exe`.
2. It installs only for your Windows user — no admin rights, no UAC prompt.
3. Launch **SmartIDE** from the Start menu.

> The build is not code-signed, so SmartScreen may show "Windows protected your PC" the first time. Choose **More info → Run anyway**.

## What it does

- **Interview copilot** — captures system audio (the interviewer's voice), transcribes it, and auto-answers detected questions as 2–4 one-line bullets.
- **Grounded answers** — every answer can use your cached architecture notes in `%APPDATA%\smartide\prep.md` and the code currently in the editor. Debug questions also include the last run's stderr.
- **Editor mirror** — the overlay shows the active file and the code around the cursor; expand it to read the snippet while you talk.
- **Patch back** — highlight code in the IDE and ask for a change. The answer gets a **Replace sel** button that rewrites the highlighted code in place (falls back to loading it as a snippet if the text no longer matches).
- **Multi-project sidebar** — add any number of folders, collapse or close each project, and they are restored on the next launch.
- **Mini IDE** — CodeMirror editor, file tree, local Python kernel with plot output, and Plan / Solve / Explain modes.

## Using it

| Shortcut | Action |
| --- | --- |
| `Ctrl+Alt+Shift+Space` | Show / hide the assistant overlay |
| `Ctrl+Alt+Enter` | Capture the screen and answer |
| `Ctrl+Alt+M` | Toggle click-through |
| `Ctrl+Alt+I` | Focus the IDE window |
| `Ctrl+Alt+Shift+Q` | Quit |

- Open **Settings** in the overlay, paste an Anthropic API key (stored encrypted for your Windows user). An optional Groq key speeds up speech-to-text.
- Edit `%APPDATA%\smartide\prep.md` to change the cached interview answers; it is seeded from `resources/prep.md` on first run.
- The overlay starts listening on launch; the mic button pauses/resumes. Every transcript line has **×** to hide it and **R** restores hidden lines.

## Build from source

```bash
npm install
npm run dev        # development app
npm run build      # bundle main/preload/renderer into out/
npm run dist:win   # NSIS one-click installer in dist/
```

## Platforms

The Windows one-click installer is published above. macOS and Linux builds need their own runners (CI): an unsigned macOS app requires right-click → Open on first launch, and the Linux AppImage needs `chmod +x`. System-audio loopback also needs per-platform permissions (Screen Recording / audio capture on macOS, a PulseAudio/PipeWire monitor on Linux).
