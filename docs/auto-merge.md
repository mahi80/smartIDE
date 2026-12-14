# Auto-merge: runs and plans back into your branch

Shipped in 0.1.23. A finished background run, or a completed plan, can now be folded back into your current branch with one **Merge to main** button — no manual cherry-picking, no leftover branches or worktrees.

This is ordinary local git. No model call, no API key, nothing leaves the machine.

---

## High-level design (HLD)

### The problem

Runs and plans already executed in isolation:

- A **standalone run** gets its own git worktree and branch `smartide/run-<id>`, created off a base commit. The agent edits files inside that worktree and leaves them **uncommitted**.
- A **plan** is a DAG of steps; each step is a run, and each step's work is **committed** to its branch at step completion (`gitCommitWorktree` inside `completeStep`).

Finishing a run or plan therefore used to leave you with throwaway branches to merge by hand. Auto-merge closes that loop.

### Components and where they live

| Layer | File | Responsibility |
|---|---|---|
| UI | `src/renderer/src/RunsPanel.tsx` | **Merge to main** buttons, busy state, confirm dialogs, merged chips |
| IPC contract | `src/shared/ipc.ts` (`runsMerge`, `plansMerge`), `src/shared/types.ts` | Channel names, `SmartIdeApi.runs.merge`, `.plans.merge`, `merged` fields |
| Preload | `src/preload/index.ts` | `ipcRenderer.invoke` wrappers |
| Main handlers | `src/main/index.ts` | Host-only + licence gating, delegation to managers |
| Run manager | `src/main/runs.ts` → `RunManager.merge()` | Single-run checkpoint → merge → cleanup |
| Plan manager | `src/main/plans.ts` → `PlanManager.merge()` | Ordered multi-branch merge with dedupe |
| Git primitives | `src/main/git.ts` | Branch/clean-tree/ancestor checks, conflict-safe merge helper |

### Flow: standalone run

```
Render "Merge to main" (run done, no planId, !merged)
  → runs.merge(id)
    → guards: finished? already merged? plan-owned? worktree exists? clean tracked tree?
    → target = gitCurrentBranch(root)                    // merge into whatever you're on
    → gitCommitWorktree(worktree, "smartide run <id>: <title>")
    → gitMergeBranchIntoHead(root, branch, --no-ff --no-edit -m ...)
    → remove worktree → delete branch → run.merged = true
```

### Flow: plan

```
Plan status done, !merged
  → plans.merge(id)
    → guards: done? merged? at least one done step with a branch? clean tree?
    → target = current branch
    → for each step in DAG order:
        if branch already an ancestor of HEAD → skip   // dependents already contain it
        merge branch (--no-ff)
    → for each step: remove worktree, delete branch, mark its run merged
    → plan.merged = true → persist checkpoint (file or Postgres)
```

The ancestor check is what makes a multi-step plan safe: step *s3* branched off *s1+s2*, so once *s1* and *s2* are in, *s3*'s branch is a fast-forward candidate and its own merge would replay nothing — but if a dependent branch is already contained, merging it again is a no-op at best and confusing at worst. Skipping it is explicit and cheap.

---

## Low-level design (LLD)

### Git primitives (`src/main/git.ts`)

```ts
gitCurrentBranch(root)          // git symbolic-ref --quiet --short HEAD
gitHasTrackedChanges(root)      // git status --porcelain --untracked-files=no
gitBranchIsMerged(root, branch) // git merge-base --is-ancestor <branch> HEAD
gitMergeBranchIntoHead(root, branch, message)
```

`gitMergeBranchIntoHead` runs:

```
git -c commit.gpgsign=false merge --no-ff --no-edit -m <message> <branch>
```

`--no-ff` guarantees a real merge commit even when a fast-forward would do, so history shows exactly when SmartIDE folded work in. `-c commit.gpgsign=false` keeps CI/automation environments without signing keys from failing the merge commit.

On failure it:

1. Collects conflicted paths with `git diff --name-only --diff-filter=U`.
2. Runs `git merge --abort` (best effort) so the branch is left exactly as it was.
3. Throws with the conflicted file list, or the raw git output if there wasn't a conflict.

Error text comes from both **stderr and stdout**, because `git merge` writes `CONFLICT (...)` lines to stdout — reading only stderr produced an unhelpful `git failed.` in early testing.

### Run merge guards (`src/main/runs.ts:235`)

In order, each rejecting with a specific message:

1. Run exists, finished, status `done`.
2. Not already merged (`run.merged`).
3. Not plan-owned (`run.planId` → "Merge the plan instead").
4. Has `branch` and `worktree`, and the worktree exists on disk.
5. **Clean tracked tree** in the project root — untracked files are allowed, modified/staged tracked files are not. Merging into a dirty tree risks losing edits on abort; refusing is the safe move.
6. Checkpoint the worktree: standalone runs never commit, so `gitCommitWorktree` commits the agent's edits on `smartide/run-<id>` before merging. Without this, the merge reports "Already up to date" and cleanup deletes the only copy of the work — this was a real bug caught by the live e2e test.

After a successful merge: remove worktree (`worktree remove --force`, prune), delete the branch, set `merged = true`, emit a `status` event, return the snapshot. Every cleanup step happens only *after* the merge succeeded.

`markMerged(id)` lets the plan manager flip the flags on runs it merged as part of a plan, without re-running any git.

### Plan merge guards (`src/main/plans.ts:178`)

1. Plan exists, status `done`, `merged !== true`.
2. At least one step is `done` with a branch.
3. Clean tracked tree in the plan root.

Steps are merged in plan order (the DAG is stored topologically). Each branch either merges or is skipped as already-contained. On a mid-plan conflict the error names the failed step **and** lists branches already merged, so you know exactly where you stand: earlier merges stay on the target branch, the conflicting one is aborted and the rest are not attempted.

`plan.merged` persists through both checkpoint backends (file and Postgres). Older checkpoints are normalized at load (`plan.merged = plan.merged === true`) so pre-0.1.23 plans don't break.

### IPC and gating (`src/main/index.ts:683`, `:741`)

Both handlers:

- Reject when sharing is active as a guest (runs/plans are host-only, consistent with run creation).
- Reject with the licence `blockedMessage()` when the trial/licence is not valid.
- Coerce the id argument and delegate to the manager.

### UI (`src/renderer/src/RunsPanel.tsx`)

- **Merge to main** appears on the plan header when `status === 'done' && !merged` (`:519`) and on a run's action row when `done && !planId && !merged` (`:619`).
- Both paths confirm first ("Merge the finished step branches into the current branch and remove their worktrees?"), set a per-id `mergeBusy` state so double clicks can't fire two merges, show "Merging…", then surface a success notice or the thrown error message.
- Merged plans and runs show a `merged` chip; the button disappears.

---

## Failure modes and guarantees

| Situation | Behaviour |
|---|---|
| Dirty tracked tree | Refused before any git write; project untouched |
| Merge conflict | Merge aborted, branch unchanged, error lists conflicted files |
| Plan conflict mid-way | Earlier merges stay, later steps not attempted, error names the failing step |
| Second merge click | Refused by `merged` flag (and by busy state in UI) |
| Merge of a plan-owned run | Refused: "Merge the plan instead" |
| Worktree missing on disk | Refused with a clear message |
| Plan step branch already contained | Skipped (ancestor check), not merged twice |
| Guest in a live session | Refused; host-only |
| Licence/trial invalid | Refused via `blockedMessage()` (same gate as run creation) |

**Invariants:** cleanup (worktree removal, branch deletion) happens only after a successful merge; a failed merge never leaves the target branch modified; nothing here talks to a network or a model.

---

## How it was verified

- `tsc` clean, 56/56 unit tests, production build.
- A 32-check Electron harness exercised the compiled git module: clean/dirty tree, conflict + abort + file list, `--no-ff` commit shape, ancestor detection, worktree/branch cleanup.
- Live end-to-end via CDP against a real packaged app with real agents:
  - one standalone run merged (file landed on `main`, worktree gone);
  - a 3-step plan where *s3* depended on *s1* and *s2* merged in order with dedupe;
  - a second merge attempt correctly refused.

## File map

| File | Role |
|---|---|
| `src/main/git.ts:285-330` | `gitCurrentBranch`, `gitHasTrackedChanges`, `gitBranchIsMerged`, `gitMergeBranchIntoHead` |
| `src/main/runs.ts:235` | `RunManager.merge`, `markMerged` |
| `src/main/plans.ts:178` | `PlanManager.merge` |
| `src/main/index.ts:683,741` | `runs:merge`, `plans:merge` handlers |
| `src/shared/ipc.ts:120,130` | Channel constants |
| `src/preload/index.ts:217,230` | Renderer bridge |
| `src/renderer/src/RunsPanel.tsx:356,519,619` | Merge UI |
| `src/shared/types.ts` | `RunInfo.merged`, `PlanInfo.merged`, API signatures |
