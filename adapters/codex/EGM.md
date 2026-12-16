# adapters/codex

## Overview

`@clawdbuilder/jig-codex` is Jig's thin adapter for Codex. It never loads Codex, the gateway or the runtime: it runs
`codex --version`, reads and writes files, and builds outer-session and headless-launch arguments. It depends only on
`@clawdbuilder/jig-policy`, `@clawdbuilder/jig-protocol`, `@clawdbuilder/jig-sandbox` (`/pure` at run time for the
sandbox probe) and Node built-ins (`fs`, `os`, `path`, `child_process`). The package is `"private": true`. Parent:
[root](../../EGM.md).

## Interface

`src/index.ts` names every export of the adapter; there is no `export *`.

- **Adapter** (`createCodexAdapter(options)`): `detect`, `doctor`, `planSetup`, `applySetup`, `removeSetup`,
  `syncSkills`. Options: `runProgram`, `home`, `env`, `skillsDir`, `command`, `nodePath`, `bundleDir`, `now`,
  `probeSandbox`. `readCodexSetupManifest(stateDir)` reads the shared `<stateDir>/setup-list.json` entry.
- **Detection and folders**: `CODEX_AGENT_NAME` (`codex`), `MINIMUM_CODEX` (`0.1.0`), `codexHomeDir(env, home?)`
  (`$CODEX_HOME` when absolute or `~/...`, else `~/.codex`), `findCodex`, `detectCodex`, `compareVersions`,
  `meetsMinimum`, `runProgram`, `homeOf`.
- **TOML** (`toml.ts`): `mergeCodexConfig(text, entry)`, `unmergeCodexConfig(text)`, `codexMcpBlock`, `codexMcpEntry`,
  `inspectCodexConfig`, `validateCodexToml`, `tomlString`, `tomlArray`, `CodexSettingsError`,
  `CODEX_MANAGED_BEGIN`/`CODEX_MANAGED_END`.
- **Setup** (`setup.ts`): `ADAPTER_VERSION`, `planSetup`, `applySetup`, `removeSetup`, `CODEX_CONFIG_FILE`,
  `GATEWAY_BUNDLE`. Setup writes the managed `[mcp_servers.jig]` block in `CODEX_HOME/config.toml`, writes `jig.json`
  when absent, and records exactly what it changed in `setup-list.json`.
- **Skills** (`skills.ts`): `CODEX_SKILL_MARKER` (`.jig-managed`), `SKILL_MARKER`, `syncSkillsInto`.
- **Protected paths and outer session**: `codexProtectedPaths({ configDir, cwd, home, stateDir?, llmAuth?, platform? })`,
  `prepareCodexOuterSession(options)`, `buildCodexOuterArgs(input, extraUserArgs?)`.
- **Headless launcher**: `CODEX_LAUNCHER_AGENT` (`codex`), `LAUNCHER_AGENT`, `createCodexLauncher(options)`,
  `launchCodexArgs`, `parseCodexLine`, `attestCodexInit`.
- **Doctor**: `doctor(ctx, options)`, `CODEX_NO_HOOKS_INFO`, `SandboxProber`.

## Honest zero-hook matrix

Codex has **no** Jig PreToolUse/PostToolUse hooks. The adapter and its doctor say so plainly and never claim
Claude-equivalent parity:

- Inside `jig run codex`, the outer OS sandbox confines the process, hides secret files (`auth.json` in `proxy` mode,
  pending `<state>/approvals`), and keeps Codex's `config.toml`, `prompts/`, `skills/`, `rules/` and workspace `.codex/`
  config read-only. Network mode, secret scrubbing and Docker socket hiding are the outer sandbox's.
- The host MCP gateway (`[mcp_servers.jig]`, over the one-session bridge in outer sessions) enforces its own tool
  policies, previews, workflow holds and records for gateway tool calls only.
- There is **no** per-call file or shell ask approval, **no** shell git branch/commit/protected rules, **no** shipped
  `gh`/`glab` shell deny and **no** shell `git push` workflow hold. Server-side branch protection is the backstop.
- Codex's inner sandbox is disabled only inside the outer OS sandbox via `-c sandbox_mode="danger-full-access"`;
  bare `codex` keeps the user's own config and sandbox.

## Invariants

- **Light and standalone.** No network module (`node:http`, `https`, `net`, `tls`, `dns`, `dgram`, `http2`), gateway,
  runtime or connector is imported by `src/index.ts`. The CLI's light startup closure stays clean.
- **TOML edits preserve the user's file.** The managed block is between `# BEGIN JIG MANAGED` and
  `# END JIG MANAGED`; every other comment, blank line and table stays byte for byte. Merging is idempotent; partial or
  duplicate markers and a user-owned `[mcp_servers.jig]` outside the block are refused with `CodexSettingsError`.
- **Setup takes only what it added.** `unmergeCodexConfig` removes only the marked block and returns `undefined` when
  nothing is left so setup can delete a file it created. Removal never overwrites content the person changed.
- **Skills.** `syncSkillsInto` copies skills and overlays into `CODEX_HOME/skills/<name>/`, marks folders Jig writes
  with `.jig-managed`, removes stale marked folders, and never replaces or deletes a user-owned folder without the mark.
- **Protected paths.** `codexProtectedPaths` guards Codex config, prompts, skills, rules, instruction files and
  workspace `.codex/` config; `auth.json` is secret unless `llmAuth` is `scoped-credential` or `direct`; `<state>/approvals`
  is secret. Nothing is `ask` (no hooks).
- **Outer session safety.** The builder requires a trusted absolute `codex` binary and private `CODEX_HOME` outside the
  session, makes only runtime subdirs (`sessions`, `log`, `logs`, `cache`, `tmp`) writable for owned homes, never
  `config.toml`/`prompts`/`skills`/`rules`; warns loudly for `scoped-credential`/`direct`, and gives an honest note when
  `auth.json` exists in `proxy` mode with no API key.
- **Launcher fail-closed and pure parsing.** Preflight checks the trusted binary, `CODEX_HOME` ownership/not inside the
  repo, parseable `config.toml` and a working OS sandbox. `parseCodexLine` never throws, redacts summaries/errors, and
  maps `thread.started` to `init`, `turn.completed`/`turn.failed`/`error` to `result`, other JSON to `other`.

## Side effects

Writes `jig.json`, `CODEX_HOME/config.toml`, `<CODEX_HOME>/skills/<name>/` and `<state>/setup-list.json` through
`jig setup codex` / `jig skills sync`. Runs `codex --version` for detection and the sandbox probe for doctor/preflight.
`prepareCodexOuterSession` writes no temporary files; `cleanup()` is idempotent. No network or child gateway is started
by this package.

## Verification

`npm test` (`adapters/codex/test/codex.test.ts` and `launcher.test.ts` with `fixtures/fake-codex.mjs`). A real Codex is
not run by the tests; paid-provider smoke tests are manual.
