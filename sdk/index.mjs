// SmartIDE SDK — programmatic access to the validators and helpers that power
// SmartIDE plugins, subagents, workflows, automations, permission presets,
// model overrides and remote hosts. Re-exports the shared TypeScript cores;
// requires Node 24+ (native type stripping) or a TypeScript-aware bundler.

export * from '../src/shared/modelSpec.ts'
export * from '../src/shared/sandboxCore.ts'
export * from '../src/shared/automationCore.ts'
export * from '../src/shared/pluginCore.ts'
export * from '../src/shared/workflowCore.ts'
export * from '../src/shared/remoteCore.ts'
export * from '../src/shared/voiceCore.ts'
