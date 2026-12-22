# adapters/claude-code

## Overview

The private workspace `@clawdbuilder/jig-claude-code` ships inside `@clawdbuilder/jig`. The folder is both a Claude Code plugin (manifest, hooks, a skill and the
MCP server entry) and Jig's `AgentAdapter` for Claude Code. Parent: [root](../../EGM.md).

## Interface

`src/index.ts` names every export. Outer-sandbox helpers live only on the separate `./outer` entry (`src/outer.ts`) and
are never re-exported from `src/index.ts`, so the CLI's light startup closure never pulls in their `node:net` client.

- **Plugin**: `.claude-plugin/{plugin,marketplace}.json`, `hooks/hooks.json`, `skills/jig/SKILL.md`. The option
  `jig_config_dir` names the folder of `jig.json` (default `~/.config/jig`).
- **Gateway**: `gateway-main.ts`, bundled to `dist/jig-gateway.mjs`, is `runGatewayMain` of
  [`packages/gateway`](../../packages/gateway/EGM.md) with the [`git-forge`](../../connectors/git-forge/EGM.md),
  [`logs`](../../connectors/logs/EGM.md) and [`jira`](../../connectors/jira/EGM.md) connectors built in, so the plugin's
  `jig` server has the tools `jig`, `pr`, `release`, `logs` and `jira`. The connectors' own skills are not shipped in
  the plugin; `skills/jig/SKILL.md` says when to use the four tools. Watches are kept by the Jig daemon: both builds are
  handed `daemonWatchBackend` (`@clawdbuilder/jig-daemon/watch-client`).
- **Standalone gateway**. From the workspace root, run `npm run build:claude -- --minimal` and then
  `node dist/claude-gateway-minimal/jig-gateway.mjs --agent claude-code --config-dir <folder>`.
  Distribute that folder with its license and notices. The [minimal entry](../../scripts/gateway-minimal.mjs)
  exposes only `jig` with empty settings. Configure `upstreams` in `jig.json` to add pinned stdio MCP tools.
  Explicitly configured local connector modules still load. This build omits bundled connectors, skills, the hook
  and review assets. The plugin manifest and npm package continue to use the standard gateway.
- **Hook**: `handleHook(stdinText, { env?, home?, now? })` gives `{ stdout?, exitCode }`; `hook-main.ts` wraps it.
  `PreToolUse` prints a `deny` or an `ask`, and nothing for an allow, so Claude Code's own permissions still apply.
  In an agent the daemon started (`JIG_RUN_ID` is a UUID) nobody is at a screen, so it judges with `hasUI: false`: an
  ask becomes a `deny` (floor `no-screen`), and the record says so instead of claiming a question was asked.
  `PostToolUse` replaces `Bash` output and MCP results only when redaction changed them.
- **Usage** (`usage-hook.ts`, `usage-transcript.ts`, `usage-sync.ts`): the hook events `Stop`, `SubagentStop` and `SessionEnd` (`USAGE_EVENTS`)
  call `recordUsage`, which reads the session's transcript, the `<session>/subagents/*.jsonl` beside it and a subagent's `agent_transcript_path`
  from where the last read stopped, and appends one `turn` record for each message (`agent: "claude-code"`, `costFrom: "prices"`, the
  message's own time, `subagent` when a subagent wrote it). `parseMessages` and `readTranscript` read a transcript's lines (a message is written
  in several lines with one `message.id`: the last wins; `<synthetic>` and empty usage are left out; a half-written last line is not passed).
  `syncSession` keeps where each file was read to, and the ids seen, in `<stateDir>/usage/claude-code/<session>.json`, under a lock, so the hook
  and `jig usage import claude-code` (`projectTranscripts`) share one count. The plugin's `hooks.json` has the three events, so a person who ran
  `jig setup` gets them with the plugin and no step of their own.
- **Translation** (`translate.ts`): Claude Code's tools as `Operation`s, with `rawTool` always Claude Code's own name.
  `claudeDeclarations()` declares its session tools; every other tool call is unknown and asks.
- **Protected paths** (`protected.ts`): `claudeCodeProtectedPaths()`, added to the policy engine's defaults.
- **Adapter** (`createClaudeCodeAdapter(options)`): `detect`, `doctor`, `planSetup`, `applySetup`, `removeSetup`,
  `syncSkills`. `readSetupManifest(stateDir)` gives what `removeSetup` takes. `ctx.configDir` is the folder of
  `jig.json`; Claude Code's folder is `ctx.profileDir` (`--profile` or setup's target), else `agents.claude-code.configDir`, else `CLAUDE_CONFIG_DIR`, else `~/.claude`. Doctor and setup use the configured folder when set.
- **Registration** (`plugin-install.ts`, `setup.ts`). The installed CLI sets `pluginDir` to its local
  `dist/claude-code` marketplace. Planning and applying both check its manifests and bundles, reject
  npx paths, and refuse a conflicting marketplace or an explicitly disabled plugin. Without `pluginDir`,
  `pluginInstallSteps` gives the commands for manual registration from a checkout.
- **Settings** (`settings.ts`, `plan.ts`): `mergeSettings`, `unmergeSettings`, `buildClaudePlan`.
- **Launcher** (`launcher.ts`, `launch-preflight.ts`, `launch-config.ts`): `createClaudeCodeLauncher({ configDir,
  stateDir, home?, runProgram?, managedDir?, uid?, readSettings? })` is the protocol's `AgentLauncher` for the daemon,
  handed in by `jig serve`.
  - `launchArgs(spec)`: the fixed launch, `-p --output-format stream-json --verbose --permission-mode acceptEdits
    --permission-prompts none --setting-sources user --settings <LAUNCH_PIN> --allowedTools mcp__plugin_jig_gateway__*
    --no-chrome` and `--session-id <runId>` or `--resume <agentSessionId>`. `LAUNCH_PIN` keeps hooks on, the plugin
    enabled and the sandbox on with no way out. The prompt goes on standard input.
  - `preflight`: reads `agents.claude-code` (`readClaudeLaunchSettings`) again, then refuses a profile
    (`spec.profile.claudeConfigDir`) that is not a folder of this user's or root's that others cannot write, outside
    the checkout, with a `settings.json` that is a JSON object; managed settings with `disableAllHooks` or
    `allowManagedHooksOnly` (`managedProblems`); a `claude` or `node` (>= `MINIMUM_NODE`, 22.19.0) that is missing,
    others can write or lies in the checkout; and every `doctor` error, and its warnings about Claude Code, the
    sandbox, the deny rules and the plugin.
  - `command`: what preflight prepared, with `CLAUDE_CONFIG_DIR` and `agents.claude-code.env` as the only additions.
  - `parseClaudeLine`: `system/init` (session, cwd, permission mode, sandbox, plugins, MCP servers, version, model)
    and `result` (usage, cost, turns, denials, `startup_failure_reason`; the text redacted).
  - `attestClaudeInit`: `session`, `cwd`, `permission-mode`, `sandbox`, `plugin`, `project-mcp`, `gateway`,
    `version`, or undefined.
  - `parseClaudeLaunchSection`: `configDir`, `command` (absolute) and `env` (names in `LAUNCH_ENV_NAMES` only, plain
    values); a problem names a key, never a value.
- **Outer session** (`src/outer.ts`, `./outer` subpath): `prepareClaudeOuterSession(options)` checks trusted absolute
  `claude`/`node`/hook/bridge programs and the `CLAUDE_CONFIG_DIR` profile, refuses managed settings that disable hooks
  or allow only managed hooks, writes a temporary read-only plugin overlay (`name: "jig"`, gateway MCP over
  `jig-mcp-bridge`, all seven hook events over `jig-hook-outer`, skills copy), and returns the CLI args
  (`buildClaudeOuterArgs`, `CLAUDE_OUTER_SETTINGS_PIN`: hooks on, inner sandbox off, marketplace plugin copy off,
  `--setting-sources user`), `extraWritableRoots` (profile runtime subdirs only; `settings.json`/`plugins/`/hooks/skills/
  agents/commands stay read-only), `extraProtectedPaths` (`outerClaudeProtectedPaths` with outer-mode ask paths as guarded
  and non-asking, approvals secret, `.credentials.json` hidden unless explicit `llmAuth`), `forbiddenRootContains`
  (`[profileDir]`), `neededReadPaths`, `sandboxEnv`, loud `llmAuth` warnings and idempotent `cleanup()`.
- **Outer hook broker & client** (`src/outer-hook-broker.ts`, `src/hook-outer-main.ts`): `startClaudeHookBroker(options)`
  listens on a private `0700` dir/`0600` Unix socket, accepts multiple persistent connections, caps lines at 512 KiB,
  idle-times sockets, rate-limits requests, validates only the seven known events and known payload fields, restricts
  `transcript_path`/`agent_transcript_path` to real `.jsonl` files inside `<claudeConfigDir>/projects/`, rejects forged
  payloads fail-closed, evaluates `handleHook(..., { outerSandbox: true })` with host env/state (writing host records and
  usage), and exposes `{ socketDir, socketPath, stats(), close() }`. `hook-outer-main.ts` is the tiny standalone client
  (bundled by the CLI as `dist/jig-hook-outer.mjs`, not by the plugin build): it reads bounded stdin, sends one
  line-delimited `{ payload }` request over `--socket`/`JIG_HOOK_SOCKET` (default `/tmp/.jig-hook.sock`) with a 9 s
  timeout, prints the broker's `{ stdout, exitCode }` reply, and fails closed with a Claude Code `deny` on PreToolUse or
  unparseable input while staying silent on non-gating events. `HookOptions.outerSandbox` makes Claude's
  skills/agents/commands guarded instead of asking and keeps `<state>/approvals` secret.

## Invariants

- **Zero Pi.** `src/` imports its own files, the protocol, the policy engine and `node:` modules (verified by `npm run check` and `npm run check:claude`).
  The one exception is `gateway-main.ts`, which may also import `@clawdbuilder/jig-gateway`,
  `@clawdbuilder/jig-daemon/watch-client` and the connector packages. No file imports it, and `index.ts` does not export it. The hook bundle holds no
  connector, MCP or HTTP code (`plugin.test.ts`).
- **The usage events never answer Claude Code.** They print nothing, exit 0 and block nothing, whatever the transcript holds: missing, a
  folder, garbage, a state file that cannot be read (that session is then not counted, rather than counted again) or a full disk. They have
  a 10 second limit, read at most 32 MiB of one transcript a time (the rest next time) and keep at most 2000 message ids a session.
- **The hook depends only on `policy`** (and the protocol's types). `translate.ts`, `protected.ts`, `usage-*.ts`, `hook-runtime.ts` and
  `hook-main.ts` import each other, those two packages and `node:fs`, `node:os` and `node:path`: no network, no child process.
  `hook-outer-main.ts`, `outer-hook-broker.ts`, `outer-session.ts`, `outer-profile.ts` and `outer.ts` are outside that
  closure: the plugin build never imports them and `dist/jig-hook.mjs` stays pure. The outer broker validates every
  client field and never accepts approvals, settings or workflow-hold writes (Bash record-spam remains an accepted
  limit).
- **Zero `bin/`**, anywhere in this folder: Claude Code puts a plugin's `bin` on its shell's `PATH`.
- **`dist/` is never committed.** It is gitignored and built by `prepack`, with no `node_modules` needed to run it. A source
  checkout has no hook until it is built.
- **Fail closed.** Unreadable input and any error while judging print a `deny`. `PreToolUse` has `onFailure: "block"`, which
  Claude Code reads from 2.1.295 on; `doctor` reports an older version as an error.
- **Out of scope**: `REPL` (its inner calls fire the hook) and the tools of this plugin's gateway, recognised by
  `mcp_server.source` `plugin` and the name `plugin:jig:gateway`, never by the tool's name.
- **A blank or unfilled `jig_config_dir` is unset.** An empty path would read `jig.json` from the working folder.
- **Settings are the person's.** A merge adds, never overwrites a value that differs unless `overwrite` lists it, and removal
  takes out only what the list records and the person has not changed. A layout survives: indent, byte-order mark, line
  endings, final newline and key order. JSON is written again, so a list written on one line is expanded.
- **`~/.ssh`, `gh` and `glab` folders get an `Edit` deny only.** A `Read` deny would close them to the sandbox too, and
  `git push` would stop working. A shell command can therefore read them; the file tools are still refused by the hook.
- **A path whose write asks** (skills, agents, commands, toolchains) gets no deny rule.
- **The gateway's allow rule and sandbox network domains are opt-in** (`allowGatewayTools`, `allowedDomains`).
- **Skills**: a folder without the `.jig-skill` mark that holds another text is never replaced.
- **The launcher is never reached from `hook-main.ts`** (`check:claude` holds the hook bundle free of
  `node:child_process`). Nothing a socket client sends reaches the launch's arguments but the run's UUID, and the
  program is never named by an environment variable.
- **The launch never passes** `--bare`, `--dangerously-skip-permissions`, `--mcp-config`, `--plugin-dir`,
  `--add-dir` or `--strict-mcp-config` (`launcher.test.ts`). Whether a plugin's MCP server keeps the name
  `plugin:jig:gateway` under `--setting-sources user` has to be confirmed on a real run.

## Side effects

- **Hook**: reads `jig.json` and what it extends; appends one `decision` record under the state folder for each judged call
  (`enforcedBy: "hook"`, `agent: "claude-code"`, never arguments or output). A record that cannot be written changes nothing.
  On `Stop`, `SubagentStop` and `SessionEnd` it reads transcripts (only the ones Claude Code names, and the subagents' folder beside the
  session's), appends `turn` records, and writes `<stateDir>/usage/claude-code/<session>.json` and its `.lock`. A transcript's text is
  never copied: a turn record holds counts, the model, ids and times.
- **`applySetup`**: writes `jig.json` when there is none, merges Claude Code's user `settings.json` in the target profile
  folder, and records both in `<stateDir>/setup-list.json`. With `pluginDir`, this includes
  `extraKnownMarketplaces.clawdbuilder` and `enabledPlugins["jig@clawdbuilder"]`. Removal uses the settings
  record. Claude Code owns its plugin cache and installed marketplace records.
- **`detect` and `doctor`**: run `claude --version`, with relative `PATH` entries left out. They write nothing.
- **Launcher `preflight`**: reads `jig.json`, the profile's `settings.json` and the managed settings, and runs
  `claude --version` and `node --version` with the run's environment. It writes nothing.
- **Outer session prepare**: creates a private `0700` temp dir under `/tmp` (removed by `cleanup()`) holding the
  read-only plugin overlay, may create missing runtime subdirs inside an owned Claude profile, and reads the profile and
  managed settings. The outer hook broker creates a `0700` dir and `0600` Unix socket under `/tmp`, writes host
  `<state>/records/` and `<state>/usage/claude-code/` for validated events, and removes its socket dir on `close()`.

## Verification

- Run: `npm test` (includes `adapters/claude-code/test/*.test.ts`, including `outer-hook-broker.test.ts` and
  `outer-session.test.ts`; the plugin tests build the bundles in a temporary folder;
  `lock-tables.test.ts` holds the lock tables in `packages/policy/src/locks.ts` to the combine rules of the sections of the
  built-in connectors, so a connector that changes how its section is laid over a company's must change the table)
- Run: `npm run build:claude` and `npm run check:claude`
- Run: `npm run check`
- The launcher runs `test/fixtures/fake-claude.mjs` (never packed) in `launcher.test.ts`, the CLI's `runs.test.ts`
  and `check:cli`.
- Not run by any test: Claude Code itself. Check a change to a manifest with `claude plugin validate adapters/claude-code`.
