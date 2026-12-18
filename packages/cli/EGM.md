# packages/cli

## Overview

`@clawdbuilder/jig-cli`: Jig's command line for any agent. It needs no Pi, no Jig home (`~/.jig`) and no plugin. It reads
the settings and records, and sets agents up through their `AgentAdapter`. The command is installed as `jig-v2`; the root
package's `jig` is the legacy Pi launcher and is separate. Help and examples use `jig-v2`. The version line still starts with `jig`. Parent:
[root](../../EGM.md).

## Interface

`src/index.ts` names every export: `runCli(argv, options)` (gives the exit code, never exits the process or throws),
`CLI_NAME`, `CLI_VERSION`, the types `CliIo`, `CliContext`, `CliOptions`, `RegisteredAdapter`, `AdapterSetupOptions`,
`DefaultAdapterOptions`, `defaultAdapters`,
`readRecords`, `summarizeRecords`, `isBlocked` and `toOtlpLogs`. `main.ts` is the executable. `CliOptions.signal` ends a
long-running command (`ui`, `serve`), which then exits 0. `CliOptions.cliEntry` is the file `daemon start` runs as the
daemon (default `process.argv[1]`, links resolved; one in npx's cache is refused), and `CliOptions.sendToParent` where
`serve --daemon-child` says `{ ready, origin, port, pid }` or `{ error }` (default: the IPC channel, then disconnect).

Exit codes: 0 done; 1 something is wrong or failed (a doctor error, pin drift, a declined question); 2 the command was not
written correctly, no agent could be chosen, or setup had no terminal and no `--yes`.

| Command | What it does | File |
| --- | --- | --- |
| `doctor` | settings, sections, pins and each agent's `doctor` | `commands/doctor.ts` |
| `setup` | plan, ask, apply; `--profile <dir>` (absolute or `~/`) targets one profile for Claude Code, Pi or OpenCode, else `agents.<agent>.configDir` when set, else the agent's usual folder (Codex uses `CODEX_HOME` and takes no `--profile`); `--dry-run --json` reports `profileDir`; `--remove` from the recorded manifest | `commands/setup.ts`, `agent-profiles.ts` |
| `status` | folders, backends, agents, upstreams, connectors, an installed login service (`autostart` JSON: `null` or `{ manager, file, enabled, matchesThisConfig }`), open and paused watches, today's counts | `commands/status.ts`, `daemon-report.ts` |
| `lens` | records as `table`, `json`, `jsonl` or `otel`; `--run <id>` for one run's | `commands/lens.ts`, `records-read.ts`, `otel.ts` |
| `usage` | a UTC month of `turn` records added up per model, agent, session, day and ticket, cached and not cached apart, as a `table` or the `UsageReport` JSON; `usage import claude-code` counts a profile's transcripts once (`--claude-config-dir`, `--since`, asks unless `--yes`, skips sessions changed in the last two minutes, which their hook counts) | `commands/usage.ts`, `records-read.ts` (`readMonth`) |
| `skills sync` | `AgentAdapter.syncSkills` | `commands/skills.ts` |
| `pin` | list, `--check`, `--accept` upstream tool pins | `commands/pin.ts` |
| `ui` | the local browser workbench ([jig-ui](../ui/EGM.md)) until SIGINT, SIGTERM or `signal`; it reads, writes only the person's own `jig.json` for a change they reviewed, and asks the daemon to start, stop and continue runs; with a daemon running, a fresh address from it, and the command ends (`--standalone` starts its own) | `commands/ui.ts`, `ui-attach.ts`, `ui-source.ts`, `ui-connection-test.ts`, `ui-connections.ts`, `ui-connection-form.ts`, `ui-connection-draft.ts`, `ui-connection-save.ts`, `ui-connection-shape.ts`, `ui-connection-git.ts`, `ui-connection-diff.ts`, `json-text.ts`, `ui-trace.ts`, `ui-runs.ts`, `ui-runs-read.ts`, `ui-setup.ts`, `ui-setup-files.ts`, `agent-profiles.ts`, `work-start.ts`, `shell-word.ts`, `workflow-read.ts` |
| `serve` | the [daemon](../daemon/EGM.md) in the foreground until SIGINT, SIGTERM, SIGHUP or `signal`; with `--daemon-child`, as `daemon start`'s child: ready or failed over IPC, SIGHUP ignored; with `--service`, scrubbed environment, `<state>/daemon` as `startCwd`, SIGHUP ignored, exit 78 on Linux (0 on macOS after logging) for a permanent refusal, else 1. It finds the gateway program (`gatewayEntry()`) at its start and hands it to the daemon, which polls watches with it | `commands/serve.ts` |
| `daemon` | `start`, `stop [--force]`, `restart`, `status` of the daemon in the background; `install [--port] [--no-start] [--dry-run] [--yes] [--json]` and `uninstall [--dry-run] [--yes] [--json]` manage the login service: preflight, full-file preview plan, setup-style confirmation, manual-daemon stop over its socket, manager commands and rollback. Once a matching Jig-marked service is installed, `start` and `restart` delegate to systemd/launchd; `stop` stays on the socket | `commands/daemon.ts`, `commands/daemon-start.ts`, `commands/daemon-service.ts`, `daemon-service-plan.ts`, `daemon-report.ts` |
| `work` | asks the daemon to start an agent on a ticket in a checkout (`runs.start`), with Claude Code's profile from `--claude-config-dir`, else `agents.claude-code.configDir`, else `CLAUDE_CONFIG_DIR`, else `~/.claude` (printed); waits up to 30 s for it to run governed | `commands/work.ts`, `work-start.ts`, `runs-client.ts` |
| `runs` | `list` and `show` from the files (`@clawdbuilder/jig-daemon/runs-files`, the summary from `run-streams/`, and `show` reports a wake); `stop` and `resume` through the daemon; `resume` says when the conversation is past the hour of the prompt cache | `commands/runs.ts`, `work-start.ts`, `runs-client.ts` |
| `watches` | `list [--open] [--ticket]` and `show` from the files (`@clawdbuilder/jig-daemon/watches-files`, `show` reports a wake); `stop` and `resume` through the daemon (`/watch-client`, loaded only then). A watch is named by its id or at least 8 characters of it; more than one match is refused, with the matches. The spec of a watch is never printed | `commands/watches.ts`, `watch-report.ts` |

The rest: `args.ts` (the parser; each command's flags are declared there), `help.ts`, `run.ts`, `context.ts` (everything a
command is given, all injectable through `CliOptions`), `adapters.ts`, `settings.ts` and `pin-files.ts` (light readers),
`output.ts`, `stop-signals.ts` (`waitForStop`, shared by `ui` and `serve`). `daemon-report.ts` reads the daemon's files
through `@clawdbuilder/jig-daemon/files` and the service file through `@clawdbuilder/jig-daemon/service-files` (both
`node:fs` and `node:path` only, no manager spawn), for the `daemon` and `autostart` lines of `status` (and both in its
JSON) and `daemon status`; `daemonDoctorLines` adds the login-service findings: marker missing/symlink info, missing node
or jig entry, node/entry differing from this process, re-rendered bytes differing, drop-in folders, missing
`<state>/daemon`, another config/state info, not enabled info and not-running info (with the manager status command); a
problem in the `daemon` section is an error, a daemon of another version a warning whose fix is `jig daemon install` when
the unit runs another entry else `jig daemon restart`, and a daemon that is not running with no service installed is not
mentioned. `daemon-service-plan.ts` preflights (`win32`/unsupported/root, strict installed-package entry not a checkout,
link, npx, dlx or bunx cache, socket path, daemon section, existing marker/foreign/symlink/masked, drop-ins, open
standalone `jig ui`, manual daemon answering/starting, manager probe), computes the durable service environment and PATH
allow-list, renders the file and builds the full preview plan; `--dry-run` reads files and spawns nothing. `watch-report.ts` counts the watches for `status` (`watches` in its JSON: `{ open,
paused }`) and gives `doctor` its `Watches` lines: a warning for each paused one, for open ones with no daemon to poll
them, for an install with no gateway program, and (when no daemon runs) for pending or interrupted wakes. `daemon-report.ts`
also warns when `daemon.notifications.enabled` is true without a usable desktop (headless Linux, WSL, Windows) or under
a Linux login service, and `daemonDoctorLines` validates `daemon.notifications` and `daemon.watches.wake` through
`parseDaemonSection`. `workflow-read.ts` reads the workflow connector's `workflow.json` (the protocol's `WorkflowStateFile`) and the
stage ids of a workflow definition, without loading the connector. A `ticketStatus` that is not whole (a name or a
category that is not one short line) is dropped, and a file without one is read as before. Optional test `outputLines`,
scenario `source`/`heads`/`evidence`/`reason` and pull request check `skipped` are kept when whole and dropped when not,
and `ui-source.ts` passes them to the workbench's ticket data. `ui-source.ts` builds the `UiSource` from these readers:
an agent's `configDir` is the configured `agents.<agent>.configDir` when set, else the detected usual one, and
`agentSetup` is the setup controller; a ticket's `ticketStatus` is passed on as stored (the page does the judging).
`shell-word.ts` (`shellWord`) quotes a word for a copied command or `--config-dir` when jig.json is not in the usual
place.
**Runs in the workbench.** `ui-runs-read.ts` turns the daemon's run records and redacted summaries into the page's runs:
`runOf` maps a record's status and exit reason, `listOf` gives the newest 200, whether older ones were left out, and up to 12
checkouts used before, and `detailOf` gives one run's profile, usage, denials, last words and errors without a daemon.
`ui-runs.ts` builds the source's `UiRunsController`: `list` and `detail` read those files and the control says whether a
daemon of this state folder, settings and protocol answers; `stop`, `reply`, `preview` and `start` ask that daemon through
`runs-client.ts` and `work-start.ts`, so `jig work` and the page start the same way. `work-start.ts` holds the one
`claudeProfile` choice (flag, then `agents.claude-code.configDir`, then `CLAUDE_CONFIG_DIR` only for `jig work`, else
`~/.claude`; the workbench never reads the daemon's environment) and the daemon's `startWork`/`resumeWork` requests.
`preview` checks the ticket's checkout and profile, starts nothing, and keeps at most eight single-use five-minute tokens,
each bound to the exact ticket, real checkout, message and profile shown; `start` spends its token, rechecks the profile,
asks the daemon and waits briefly for the agent to show it runs governed. Refusals come back in the person's words with
the daemon's status; a dirty checkout names the `--allow-dirty` way round. `ui-source.ts` gives the workbench that
controller (with `--config-dir` quoted by `shell-word.ts` when explicit) and its `revision()` stamps every run record,
every run summary and the daemon's state and socket, so the page's `runs` section reloads when any changes.
**Agent profiles and setup.** `agent-profiles.ts` holds the three agents' separate profile folders (`~/.claude-jig`,
`~/.pi/jig-next-agent`, `~/.config/opencode-jig`, following an absolute `XDG_CONFIG_HOME` for OpenCode) and their usual
folders from the environment or defaults (`CLAUDE_CONFIG_DIR`/`~/.claude`, `PI_CODING_AGENT_DIR`/`~/.pi/agent`,
`OPENCODE_CONFIG_DIR`/`$XDG_CONFIG_HOME/opencode`), the folder rules (absolute or `~/`, outside config and state, not a
link or another user's folder; new folders 0700), the saved `agents.<agent>.configDir` and its lock, and the exact
sign-in and hand-launch commands for a separate profile. `ui-setup.ts` builds the workbench's `UiSetupController`:
`preview` resolves the profile folder, edits the person's own `jig.json` text to set or remove
`agents.<agent>.configDir`, runs the adapter's `planSetup` (with `profileDir`; a removal uses `readManifest`), and gives
a single-use five-minute token bound to the profile, `jig.json` text and digests of every target file. `apply` spends
it, refuses a changed `jig.json` or target file (409) or an expired/used token (410), runs the adapter's `applySetup` or
`removeSetup` first, then copies the old `jig.json` to `<stateDir>/settings-history/`, writes the new text atomically,
and appends one `settings` record line with `sections: ["agents"]`, `proof: "session"`, `agent: "jig-ui"` and digests but
no value. A failed adapter leaves `jig.json` unchanged; if saving `jig.json` fails after the adapter ran, the refusal
says the setup was applied (or removed) in the folder but `jig.json` was not changed, with the `jig setup <agent>
--profile <dir>` command to finish or the key to remove by hand. `ui-setup-files.ts` holds the hostile `jig.json` reader, text editing/removal
(`json-text.ts`), hidden-value diff and history copy. The CLI's `setup --profile` uses the same folder rules, passes
`profileDir` to the adapter and reports the target in JSON; `doctor` and the adapters' doctor/plan read the configured
folder when set. `collectDoctor` (`commands/doctor.ts`), `skillsInEffect` (`commands/skills.ts`) and `connectionsOf` (`ui-connections.ts`: the
connector sections of `jig.json` as rows of values, each with its origin, company, yours or yours over company, and a state
for each secret reference found by looking only: an environment lookup or a `stat`, never a program or a read, so no
`gpg`, Keychain or `cmd:` command runs; a text at a credential-looking key that is not a reference, and the user info of an
address, never reach the page; it also lists the defined environments with their kind and whether results are masked, so
that the page can say what a connection's environment lets a call do; a value a company locks carries `locked`).
**Changing a connection** (`createConnectionEditor`, `ui-connection-save.ts`, behind the four optional `UiSource` methods
`connectionForm`, `previewConnection`, `saveConnection` and `testConnectionDraft`) is made of small parts. `ui-connection-shape.ts`
is what a form knows of the three connectors' settings, written again here because the CLI may not import a connector (which
keys a form covers, where each sits in the person's file, which are credentials, `forPage`, which turns a credential that is
not a reference into `{ keep: true }` and takes the user info out of an address, and `lockedValues`). `ui-connection-form.ts`
builds the form from `loadPolicyConfig`'s own and company sections. `ui-connection-draft.ts` checks what the page sent
(`parseDraft`: a plain object of known keys, size and depth limits, no secret value, no user info, no policy key) and applies
it to the person's file (`applyDraft`: the changes are the difference between the section before and after, the locks are
asked, and a result that would not load is refused). `json-text.ts` edits the text of the file in place, one key at a time
(`setAt`, `removeAt`), keeping its indentation, key order, line endings, byte-order mark and final newline, `holds` proves the result says what
was meant, and `rewrite` (with the detected `styleOf`) is the fallback, with a warning; `hideValues` takes every credential that is not a
reference out of a text before it is diffed (`ui-connection-diff.ts`: `unifiedDiff`). `ui-connection-save.ts` keeps the single-use
tokens and writes (below). `settings.ts`'s `layer` lays the person's section over the company's as the runtime does (a sign-in of the person's
stands alone, one of a log store's `auth` or `transport` leaves out the company's other), from the policy package's tables
through `rulesOf`; `mergedSection` uses it for the page's values and for what a form finds in effect. `built-ins.ts` is the table of the
built-in connectors (`BUILT_INS`: name, package, description, when its skill is on) and finds each one's skill folder
through the package's `./skills/*` export (`builtInSkillDir`), resolving and never loading it. `CliOptions.resolvePackageFile`
replaces Node's resolver there, for a test.
**The git rules** have a part of their own, `ui-connection-git.ts`: `gitViewOf` says the section in words for the Git page (each
rule's sentence and examples, the lists, the accounts in the order they are tried, with their origin and lock), `explainRequest`
answers the form while a rule is typed (the value and a name are checked and size-limited; the words are the policy package's),
and `newGitProblem` is the one check a save adds for git: only a problem the change *brings* stops it, through the policy
package's `gitSectionProblems`. `doctor` reports the rules it cannot read (`gitRuleLines`).

**Agents.** `defaultAdapters(options)` gives [Claude Code](../../adapters/claude-code/EGM.md) (`claude-code`),
[Pi](../../adapters/pi/EGM.md) (`pi`), [OpenCode](../../adapters/opencode/EGM.md) (`opencode`) and
[Codex](../../adapters/codex/EGM.md) (`codex`), in that order, sharing `env`, `home`, `now` and `runProgram` (which is
told which program to run). `skillsDir`, `allowGatewayTools` and `allowedDomains` reach Claude Code alone. With more
than one detected, `setup` needs a name, and so does `setup --remove` once more than one is set up; `doctor`, `status`
and `skills sync` take every detected one. They read the one `jig.json` and record setup in the one `setup-list.json`.

**The published package** is a bundle (`scripts/build-cli.mjs`, run by `prepack` and `npm run build:cli`): `dist/jig.mjs`
and its chunks, split so that only `ui` and `pin` load the UI, the gateway, the runtime and MCP; Jig for OpenCode beside
it, which `defaultAdapters` points `setup opencode` at when `jig-plugin.js` is there (`bundledOpenCodeDir`); the
standalone outer-sandbox entry points `dist/jig-session.mjs` and `dist/jig-mcp-bridge.mjs` beside it (no command of
the CLI loads them at startup yet: Phase 5A ships the foundations only); the workbench page in `dist/ui-web`
(`defaultWebRoot` of jig-ui looks there too); the eight skills in `dist/skills`, which `builtInSkillDir` takes before
the connectors' packages; and the notices. It has no `dependencies`: the Jig packages it imports are devDependencies it
is built from. `setup pi` adds `npm:@clawdbuilder/jig-pi@<this version>` (`PI_PACKAGE_SPEC`) unless Pi already lists a
Jig for Pi package; an existing pin is left unchanged.

**A new agent** is one more entry in `defaultAdapters()`. `RegisteredAdapter` adds what the `AgentAdapter` contract does not
have: `readManifest` (for `setup --remove`), `createWithOptions` (for `--allow-gateway-tools` and `--allow-domain`) and
`syncSkillsAllAtOnce` (for an adapter such as Codex's that prunes stale managed skills and needs the whole set at once).
No command names an agent.

## Settings

- The folder of `jig.json`: `--config-dir`, else what the policy engine finds (`$JIG_CONFIG_DIR`, else `$JIG_HOME` when it is
  set, else the XDG folder). `~/.jig` is never a default.
- `skills`: `{ "sources": [{ "name", "path" } or { "name", "builtIn" }], "overlays": [{ "skill", "displayName", "path" }],
  "builtIns": false or { "<built-in>": true or false } }`. The built-in connectors' skills come first: `git-forge`,
  `workflow` and `review` always, `jira` and `logs` while their section is there (your `null` for it counts as not
  there); `builtIns` overrides each, yours over the extended files'. The extended files' lists and yours add up; a later
  source of a name, or overlay of a skill and display name, wins (extended, yours, flags). A source with a built-in's name,
  or naming it with `builtIn`, takes the built-in's place. Among extended files the policy engine's rule holds: a later
  file's list replaces an earlier one's. A path in settings is relative to the folder of `jig.json`, a path in a flag to
  the working folder; `~/` is the home folder.
- `upstreams` and `connectors` are the [gateway's](../gateway/EGM.md).
- `jig run`'s host LLM proxy (`run-llm.ts`, `run-outer.ts`) gets a `modelGate` that on every request, for the model
  and each fallback in a body's `models` list, calls
  `stageModelLimits({ stateDir, root: sessionRoot, ticket: ticketOf(env) })` and `stageModelProblem` with no caching, so a
  stage change counts at once. When no proxy is used and limits apply at the start, `jig run` warns that the stage names
  its models and they are not enforced; a holds file that cannot be read there is a warning too.

## Invariants

- **Terminal output.** `context.ts` detects the width and color support of stdout and stderr independently.
  Redirected streams stay plain. `NO_COLOR` and `TERM=dumb` disable styling. `output.ts` strips untrusted controls
  before adding its own styles. `terminal.ts` measures display cells and wraps prose. Tables that exceed the terminal
  width switch to labeled records. Literal commands, service previews and one-time URLs stay copyable. Help topics
  and the root menu use `help-render.ts`. JSON, JSON Lines, OpenTelemetry and delegated agent streams bypass the
  human renderer. Prompt eligibility still depends on stdin and stderr. See `test/terminal.test.ts`.

- **Imports** : its own files, `node:` modules, the protocol, the policy engine and the Claude Code
  and Pi adapters. The gateway and the runtime only as `import type` or `await import()`; no Pi, `typebox` or plugin.
  `@clawdbuilder/jig-ui` only as `import type`, and as `await import()` inside `commands/ui.ts` and `commands/serve.ts`.
  `@clawdbuilder/jig-daemon`, its `/client`, `/service` and `/watch-client` only as `import type` or `await import()`; its `/files`,
  `/runs-files`, `/watches-files` and `/service-files` anywhere static. `commands/serve.ts` imports the Claude Code launcher statically, so the daemon has it from
  its start and an upgrade under it cannot take it away.
- **Only `pin --check` and `pin --accept` load the gateway and the runtime.** No other command loads
  `@modelcontextprotocol/*`, `node:http` or `marked`, and none loads Pi (`cli.test.ts` and `multi-agent.test.ts` audit
  the modules a new process loads, with `module-audit.ts`). The standalone `dist/jig-session.mjs` and
  `dist/jig-mcp-bridge.mjs` bundles are separate entry points and are never in the CLI's startup closure.
- **`settings.ts` and `pin-files.ts` repeat a little of the gateway**: the `upstreams` shape check and the pin file's name.
  `pin.test.ts` holds them to the gateway's. Change both together.
- **A pin is the gateway's.** `pin` takes the launch (`upstreamLaunch`), the tools a pin covers (`pinnableTools`: the
  allowlisted ones, redacted), `checkPin` and `savePin` from the gateway, so a pin accepted here is the one it expects.
- **Only `ui` and `serve` load `@clawdbuilder/jig-ui` and `node:http`**, and neither loads `@modelcontextprotocol/*`,
  gateway, runtime, connector, Pi or `marked` (`ui.test.ts` audits both sides). `ui` attached to a daemon loads neither:
  only the daemon's client and `node:net`.
- **Only `ui`, `serve`, `daemon`, `work`, and the `stop` and `resume` of `runs` and `watches` load the daemon's client and
  server.** `runs`, `watches`, their `list` and `show`, and `lens --run` read files and load no socket module (`runs.test.ts`,
  `watches.test.ts`, `check-cli.mjs`). `status`, `doctor` and `daemon status` with no
  daemon running read its files with `@clawdbuilder/jig-daemon/files` and load no socket module (`daemon.test.ts`,
  `check-cli.mjs`).
- **`ui` attaches only to the daemon of the same state folder, `jig.json` folder, protocol and version**, and exits 1
  otherwise, as it does for a daemon that is starting or does not answer: it never starts a second workbench then. It
  prints the one-time address only with `--print` or `--json`.
- **`daemon start` starts the daemon as from nowhere**: `process.execPath` with no Node flags, a scrubbed environment
  (`scrubDaemonEnv`), `<state>/daemon` as its folder, its output to `daemon.log`. **`daemon stop --force` sends SIGTERM
  only to a process whose command line is `jig ... serve`**, and never SIGKILL.
- **`daemon install` writes only after a yes** (a TTY's answer or `--yes`; non-TTY without it exits 2, `--dry-run` wins
  and spawns nothing). It refuses root, unsupported platforms, foreign or symlink/masked service files, drop-ins, an open
  standalone workbench, a starting daemon or one that does not answer, and stops a live manual daemon cleanly over its
  socket first. The durable file allows only the service environment allow-list (no DISPLAY, WAYLAND, bus, SSH agent,
  WSL, XDG_RUNTIME_DIR, XDG_SESSION_*, JIG_TICKET/tokens; filtered PATH; LANG/LC_* only on macOS), escapes with the
  three systemd escapers or XML, and sets KillMode=process, OOMPolicy=continue, StartLimit and restart limits on Linux
  and AbandonProcessGroup/RunAtLoad/KeepAlive SuccessfulExit=false/Umask 63 plus a separate 0600 service.log on macOS.
  Every failure after writing rolls the file back and reloads. `daemon start`/`restart` delegate to the manager only for
  this config and state folder, when the unit runs this CLI entry and no `--port` is given; an unreachable manager is
  an error, never a silent manual fork.
- **`ui` reads, and writes one file, on a reviewed request.** Its source reads the settings, records, pins, workflow holds
  and states and ticket folders, and runs each adapter's `detect` and `doctor` (cached until a Refresh). A change to a
  plugin, a pin or a skill is a command it shows. What it writes is the person's own `jig.json`, for a Jira, Mongo or log-store
  connection, as set out next. The one thing it starts is the gateway's `--probe`, on the person's request, which only reads
  (see above).
- **A save writes what a preview showed, and nothing else.** `previewConnection` applies a draft to the file's text and
  returns the redacted diff, and a token only when there is no problem. The token is single use, lasts
  `TOKEN_LIFETIME_MS` (five minutes), at most eight are held, and it is bound to the file's path, the digest of the file before,
  the digest of the text to be written and the draft's digest. `saveConnection(token)` takes nothing else. It `lstat`s the file
  (a link, a file that is not plain, not the user's own or over 1 MiB is refused), reads it again and refuses if the digest is not the
  one reviewed (409), loads the result with `loadPolicyConfig({ file, text })` and refuses on any problem, copies the old file to
  `<stateDir>/settings-history/<UTC time>-jig.json` (0600, in a folder of 0700 made through `privateDirIn`), writes with
  `replacePrivateFile` (a fresh machine: `createPrivateFile` in a folder made 0700), and appends one `settings` record line with
  `proof: "session"`, `agent: "jig-ui"` and the digests, and no value. It answers with data and throws no `ui` class, so the
  CLI keeps importing the UI only as a type.
- **A credential never reaches the page, and a pasted one never reaches the file.** A credential that is not a reference is
  `{ keep: true }` in the form and in the diff, a draft that carries one is refused whole and its text is not repeated, and a
  `keep` is resolved against the person's own value, with nothing to keep as a refusal.
- **A draft is tested without a file.** `testConnectionDraft` applies the draft as `previewConnection` does (a draft that changes
  nothing may still be tested) and sends the resulting section to the probe child on its standard input as `section: { name,
  value }`, with the request limit of 20 KiB; a removal and a draft too large for it are plain failures. Built-in
  connectors are listed from `BUILT_IN_CONNECTORS` (made from `BUILT_INS`), which `ui.test.ts` holds to
  `adapters/claude-code/src/gateway-main.ts`; `skills.test.ts` holds `BUILT_INS` to each connector's `skillsDir` and
  package.json.
  Pin drift is found only by running the upstream, so the page offers `jig pin <name> --check` rather than starting it.
- **Agent setup saves only what was reviewed.** The workbench setup controller previews the `jig.json` edit and adapter
  changes without writing; apply takes only the token, checks `jig.json` and every target file are unchanged, validates
  the new settings (locks included), runs the adapter's setup or removal first (a failure leaves `jig.json` unchanged),
  then copies the old file to `settings-history`, writes atomically and records one `settings` line. A save that fails
  after the adapter ran says what was applied in the folder and how to finish. Profile folders are absolute or `~/`, outside the config and state
  folders, plain and this user's; a new separate folder is 0700; switching or removal never deletes an old profile.
- **`doctor`, `status` and the pin listing start no server and import no connector.**
- **A connection test is a child process, never an import.** `UiSource.testConnection(id)` (`ui-connection-test.ts`) maps the
  id of a card (`jira`, `logs`, `mongo:<environment>`; anything else is "cannot be tested yet") to `{ connector, environment? }`,
  starts `process.execPath <gateway bundle> --probe --config-dir <the folder of jig.json>` in the folder `ui` runs in with the
  person's environment, writes that request to its standard input and reads the last line of its standard output as the
  answer (checked, each text cut at 500 characters). The bundle is `jig-gateway.mjs` beside the bundled CLI, else
  `adapters/opencode/dist/` in a checkout (`CliOptions.gatewayEntry` overrides it for tests). A start that fails, a
  line that is not an answer, output over 16 KiB or no answer in 30 s is `ok: false` with one plain line; the program's own
  error output is never shown, since nothing cleaned it. `jig serve` has the same source, so both hosts test. `probeWith` is the
  one place that starts the child, for a saved connection and a draft alike.
- **While the settings have a problem**, `pin --check` and `--accept` start nothing and `skills sync` copies nothing.
- **A built-in skill nobody named never fails `skills sync`.** The named sources go to an agent all or nothing, as one
  `syncSkills` call; then each built-in one goes alone, and one the agent's folder refuses (a skill of the person's) is
  left out with a warning and `skipped` in `--json`. With only built-in skills and no agent detected, it exits 0.
- **`skills sync` and `ui` load no connector.** They find the built-in skills with `require.resolve` on the CLI's own
  dependencies (the eight connectors are listed there, for a strict install); `ui.test.ts` audits both.
  `module-audit.ts` counts what is loaded (a `load` hook), not what is resolved, and fails when it saw nothing load.
- **Setup writes nothing without a yes**: a terminal's answer or `--yes`. `--dry-run` wins over `--yes`.
- **Printed lines hold no control characters** (`say`, `warn`): records and vendors' tool names are not trusted.
- **An OTLP export is built from a list of fields** (`otel.ts`). It leaves out `error`, `reason`, `facts` and `spill`.
  `jsonl` and `json` give record lines as they are stored.
- **Output for programs** carries `schema: 1` (not `jsonl` or `otel`). With `--json`, warnings and questions go to standard
  error. A command that fails before it has a result prints to standard error only.

## Side effects

- `doctor`, `status`: run what `AgentAdapter.detect` and `doctor` run (`claude --version`, `pi --version`). They write
  nothing.
- `setup`: what the adapter's `applySetup` and `removeSetup` write; `--profile` or `agents.<agent>.configDir` chooses
  the profile folder (a new folder is made private) and `--dry-run --json` only reports it.
- `skills sync`: what the adapter's `syncSkills` writes.
- `pin --accept`: `<stateDir>/connector-pins/<name>.json`. Both `--accept` and `--check` start the upstream's command with
  its secrets, as the gateway does, with the working folder left off `PATH`.
- `lens`: reads `<stateDir>/records/YYYY-MM-DD.jsonl` for 1 to 365 UTC days; a file over 200 MB is skipped with a warning.
- `usage`: reads only the month's day files (`readMonth`), and the `usage` section of `jig.json` for prices. `usage import claude-code` reads
  the transcripts under `<profile>/projects` and, after a yes, appends `turn` records and writes `<stateDir>/usage/claude-code/<session>.json`,
  the same state the Claude Code hook keeps, so nothing is counted twice. It writes nothing for a no, or with no terminal and no `--yes`.
- `ui`: a server on `127.0.0.1` and a random port while it runs; prints the one-time boot address to standard output;
  opens the browser unless `--no-open`. Writes nothing on its own, except a reviewed agent setup/removal (the adapter's
  setup files, `jig.json`, its copy under `<stateDir>/settings-history/` and one `settings` record) and a reviewed
  connection save; a connection test starts one short-lived `jig-gateway --probe`
  process, which reads the connection's system (a saved one's, or a draft's, with the draft on its standard input) and writes one
  record line. A save the person reviewed writes their `jig.json`, a copy of the old one under `<stateDir>/settings-history/`
  and one `settings` record line. Its status also `stat`s each `pass:` entry's file and each `file:`
  path that `jig.json` names (never reads them), and watches those files for its revision. With a daemon running: asks
  it over its socket for an address, which the daemon opens in the browser unless `--no-open`; prints the origin, and the
  address only with `--print` or `--json`.
- `serve`: the daemon's files in `<stateDir>/daemon/`, its workbench and control socket, and its tidy-up
  ([daemon](../daemon/EGM.md#side-effects)), until it stops; then none of its files but the log.
- `work`, `runs stop`, `runs resume`: ask the daemon over its socket, which starts or signals the agent
  ([daemon](../daemon/EGM.md#side-effects)). `runs list` and `runs show` read `<stateDir>/runs/` and
  `<stateDir>/run-streams/<runId>.summary.json`.
- `watches stop`, `watches resume`: ask the daemon over its socket. `watches list` and `watches show` read `<stateDir>/watches/`.
- `daemon start`: makes `<stateDir>/daemon/` and appends to `daemon.log`; starts a detached `serve --daemon-child`
  (or delegates to `systemctl --user start` / `launchctl kickstart` when the installed service matches).
- `daemon stop`: asks the daemon to stop; with `--force`, reads the process's command line and may send it SIGTERM.
  It keeps stopping over the socket when a service is installed: exit 0 prevents systemd/launchd restarting it.
- `daemon install`: stops a live manual daemon over its socket; writes the unit or plist through `replacePrivateFile`
  and on macOS creates/truncates `<state>/daemon/service.log` (0600); reloads, verifies FragmentPath/DropInPaths
  (Linux), enables, restarts (unless `--no-start`), waits ready, rolls back file plus daemon-reload on failure, and may
  run systemctl --user/launchctl. `daemon uninstall`: disables --now/bootout, removes the Jig-marked file and wants link,
  reloads/resets failed; never stops a manual daemon. `daemon start|restart`: delegates to the manager when installed
  for this config/state, unit entry is this CLI and no `--port` is given; refuses otherwise or when the manager is
  unreachable.

## Verification

- Run: `npm run test:engine` (no Pi loaded; includes `packages/cli/test/*.test.ts`, one of which starts a real MCP server
  over stdio)
- Run: `node --import ./test/support/host.mjs --test plugins/jig-core/test/boundaries.test.ts`
- Run: `npm run check`
- Run: `npm run check:cli` (the packed CLI installed globally from its tarball, then run with an empty home; its `ui` step
  also tests a connection through the bundled gateway)
- Run: `node --test packages/cli/test/ui-connection-test.test.ts` (the id mapping, the child process and its failures, with a
  stand-in program)
- Run: `node --test packages/cli/test/ui-connection-git.test.ts` (the page's words for the git section, the explain request, a draft and a save of the
  git rules with the locks)
- Run: `node --test packages/cli/test/ui-connection-draft.test.ts packages/cli/test/ui-connection-save.test.ts packages/cli/test/json-text.test.ts packages/cli/test/ui-connection-diff.test.ts packages/cli/test/settings-records.test.ts`
  (what a draft may hold and do, the edit of a file's text, the review, the single-use token, the history copy, the record, and a draft test with a stand-in program)
- Run: `node --test packages/cli/test/ui-runs.test.ts packages/cli/test/runs.test.ts packages/ui/test/runs-routes.test.ts`
  (the workbench's runs controller and its token-bound review, the daemon's run start/stop/reply end to end, the runs
  revision fingerprint, and the runs routes as a hostile local program and as the page see them)
