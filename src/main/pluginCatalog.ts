import type { PluginManifest } from '../shared/pluginCore'

export const BUNDLED_CATALOG: PluginManifest[] = [
  {
    id: 'changelog-writer',
    name: 'Changelog Writer',
    version: '1.0.0',
    description: 'Keeps CHANGELOG.md current from Conventional Commits and user-facing changes.',
    author: 'SmartIDE',
    homepage: '',
    keywords: ['changelog', 'release', 'docs'],
    skills: [
      {
        name: 'changelog',
        description: 'Update the changelog after user-facing changes or release requests',
        body:
          'When the user asks for release notes or ships user-facing changes, group them into Added, Changed, Fixed and Removed. Use Conventional Commit prefixes when present, reference the affected area, and never include internal refactors that do not change behavior. Append to CHANGELOG.md under an Unreleased heading unless the user names a version.'
      }
    ]
  },
  {
    id: 'sql-migration-reviewer',
    name: 'SQL Migration Reviewer',
    version: '1.0.0',
    description: 'Reviews migrations for locks, data loss, indexes and rollback safety.',
    author: 'SmartIDE',
    homepage: '',
    keywords: ['sql', 'database', 'migration', 'review'],
    skills: [
      {
        name: 'sql-migration-review',
        description: 'Review SQL schema migrations before they run in production',
        body:
          'For any SQL migration, check for destructive statements (DROP, TRUNCATE, narrowing type changes), long-held locks on large tables, missing indexes for new foreign keys, backfill order and a working rollback or forward-fix. Summarize risks with severity and propose safer two-phase steps when needed.'
      }
    ]
  },
  {
    id: 'accessibility-audit',
    name: 'Accessibility Audit',
    version: '1.0.0',
    description: 'Checks UI changes for keyboard access, semantics, contrast and screen-reader labels.',
    author: 'SmartIDE',
    homepage: '',
    keywords: ['accessibility', 'a11y', 'ui', 'frontend'],
    skills: [
      {
        name: 'accessibility-audit',
        description: 'Audit UI components for WCAG AA accessibility',
        body:
          'When reviewing or building UI, verify keyboard reachability, visible focus, semantic elements instead of clickable divs, labels for inputs and icon buttons, color contrast and reduced-motion handling. Report each issue with the element, the WCAG criterion and a concrete fix.'
      }
    ]
  }
]
