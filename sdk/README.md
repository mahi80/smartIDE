# smartide-sdk

Programmatic access to the SmartIDE building blocks used by the Hub and Settings:

- `parsePluginManifest`, `parseCatalog`, `renderSkillMarkdown`, `searchPlugins` — plugin manifests and catalogs
- `validateSubagent`, `formatSubagentPrompt`, `validateWorkflowInput`, `readyWorkflowSteps` — subagents and multi-step workflows
- `normalizeSchedule`, `computeNextRun`, `describeSchedule`, `validateAutomationInput` — scheduled automations
- `parsePermissionPreset`, `describePermissionPreset`, `isReadOnlyCommand`, `decideAgentAccess`, `screenTerminalInput` — permission presets
- `parseModelSpec`, `normalizeModelOption`, `OVERRIDE_PROVIDERS` — per-step model overrides (`anthropic` / `opencode` / `gemini`)
- `validateRemoteHostInput`, `buildSshArgs`, `parseLsOutput`, `shellQuotePosix`, `describeRemoteHost` — SSH hosts
- `plainTextForSpeech`, `chunkForSpeech` — voice mode text helpers

The package re-exports the TypeScript sources in `../src/shared`, so it is meant to be
consumed from a checkout of this repository with Node 24+ or with a bundler that
understands `.ts` imports.

## Example

```js
import { parsePluginManifest, validateWorkflowInput } from './sdk/index.mjs'

const manifest = parsePluginManifest(JSON.parse(json))
const workflow = validateWorkflowInput({ name: 'Review', root: '/repo', steps: [{ task: 'Review the diff' }] })
```

## CLI

The matching command line tool lives in `cli/smartide.mjs` (`npm run cli -- help`).
