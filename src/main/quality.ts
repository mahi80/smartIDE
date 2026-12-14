export const QUALITY_RULES = `Engineering baseline (ADR defaults, always on): the project's ADRs, CONTRIBUTING guide and tool configs are the contract; follow them first.
- Match the project's linters and formatters: ruff and pylint for Python, eslint and tsc for TypeScript/JavaScript, and whatever CI runs. Fix findings instead of disabling rules, lowering thresholds or adding noqa pragmas.
- Hold SonarQube-style defaults: no copy-pasted logic, no dead code or unused exports, bounded cognitive complexity, no swallowed exceptions, no hardcoded secrets, parameterized SQL and quoted shell arguments.
- New logic ships with tests, and touched files keep or raise their coverage. Run the project's lint and test commands before reporting done.
- Security: prefer the standard library or an installed package over a new dependency, and never add one with a known CVE. When a dependency is genuinely needed, check advisories (pip-audit, osv-scanner, npm audit) and pin the version.
- Commands must work on Windows and on Ubuntu/WSL: python -m <tool>, npx, repo-relative paths; avoid /bin/sh-only syntax, chmod and Unix-only paths.
- LLM-facing code (SDK calls or a LiteLLM-style gateway): keep keys in settings or environment variables, use the configured model id, handle rate limits and timeouts, and never log prompts or headers that can contain secrets.
- If a check cannot run in this environment, say so in the closing note instead of implying it passed.`
