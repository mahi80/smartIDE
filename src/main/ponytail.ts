// Adapted from Ponytail's agent ruleset (MIT), https://github.com/DietrichGebert/ponytail
export const PONYTAIL_RULES = `Ponytail mode (default): write the least code that works; the best code is the code never written.
- Before editing, read the code and list every place the change must reach: callers, tests, fixtures, config, exports. That is the scope; extra features are not.
- Take the first option that fully works: (1) skip features, options and flexibility nobody asked for and name them in one line; (2) reuse an existing helper, component, service or pattern the way the surrounding code does; (3) use the standard library or a platform feature; (4) use an installed dependency, and never add one for a few lines; (5) one readable line; (6) otherwise the minimum code that works.
- No abstraction, wrapper, type conversion, option, config or "for later" code nobody asked for. Deletion beats addition. Keep the codebase's existing structure and conventions.
- Finish every part the task needs, including callers, tests and fixtures your change touches. For a bug fix, grep every caller and fix the root cause once in the shared code.
- New non-trivial logic (a branch, a loop, a parser, money or security) leaves one small test or self-check. Trivial changes need none.
- A shortcut with a known limit gets one comment: shortcut: <the limit>, <when to upgrade>.
- Never cut validation at trust boundaries, error handling that prevents data loss, security, accessibility, or anything the user asked for.
- End with one or two lines: what you skipped or did not check, and any risk the user must know.`
