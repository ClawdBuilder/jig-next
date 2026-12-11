# packages/cli

## Overview

`@clawdbuilder/jig-cli`: Jig's command line for any agent. It needs no Pi, no Jig home (`~/.jig`) and no plugin. It reads
the settings and records, and sets agents up through their `AgentAdapter`. The command is installed as `jig-v2`; the root
package's `jig` is the legacy Pi launcher and is separate. Its help calls itself `jig`. Parent:
[root](../../EGM.md).

## Interface

`src/index.ts` names every export: `runCli(argv, options)` (gives the exit code, never exits the process or throws),
`CLI_NAME`, `CLI_VERSION`, the types `CliIo`, `CliContext`, `CliOptions`, `RegisteredAdapter`, `AdapterSetupOptions`,
`DefaultAdapterOptions`, `defaultAdapters`,
`readRecords`, `summarizeRecords`, `isBlocked` and `toOtlpLogs`. `main.ts` is the executable. `CliOptions.signal` ends a
long-running command (`ui`), which then exits 0.

Exit codes: 0 done; 1 something is wrong or failed (a doctor error, pin drift, a declined question); 2 the command was not
written correctly, no agent could be chosen, or setup had no terminal and no `--yes`.

| Command | What it does | File |
| --- | --- | --- |
| `doctor` | settings, sections, pins and each agent's `doctor` | `commands/doctor.ts` |
| `setup` | plan, ask, apply; `--remove` from the recorded manifest | `commands/setup.ts` |
| `status` | folders, backends, agents, upstreams, connectors, today's counts | `commands/status.ts` |
| `lens` | records as `table`, `json`, `jsonl` or `otel` | `commands/lens.ts`, `records-read.ts`, `otel.ts` |
| `skills sync` | `AgentAdapter.syncSkills` | `commands/skills.ts` |
| `pin` | list, `--check`, `--accept` upstream tool pins | `commands/pin.ts` |
| `ui` | the read-only browser workbench ([jig-ui](../ui/EGM.md)) until SIGINT, SIGTERM or `signal` | `commands/ui.ts`, `ui-source.ts`, `ui-connections.ts`, `ui-trace.ts`, `workflow-read.ts` |

The rest: `args.ts` (the parser; each command's flags are declared there), `help.ts`, `run.ts`, `context.ts` (everything a
command is given, all injectable through `CliOptions`), `adapters.ts`, `settings.ts` and `pin-files.ts` (light readers),
`output.ts`. `workflow-read.ts` reads the workflow connector's `workflow.json` (the protocol's `WorkflowStateFile`) and the
stage ids of a workflow definition, without loading the connector. A `ticketStatus` that is not whole (a name or a
category that is not one short line) is dropped, and a file without one is read as before. `ui-source.ts` builds the
`UiSource` from these readers (a ticket's `ticketStatus` is passed on as stored: the page does the judging),
`collectDoctor` (`commands/doctor.ts`), `skillsInEffect` (`commands/skills.ts`) and `connectionsOf` (`ui-connections.ts`: the
connector sections of `jig.json` as rows of values, each with its origin, company, yours or yours over company, and a state
for each secret reference found by looking only: an environment lookup or a `stat`, never a program or a read, so no
`gpg`, Keychain or `cmd:` command runs; a text at a credential-looking key that is not a reference, and the user info of an
address, never reach the page). `built-ins.ts` is the table of the
built-in connectors (`BUILT_INS`: name, package, description, when its skill is on) and finds each one's skill folder
through the package's `./skills/*` export (`builtInSkillDir`), resolving and never loading it. `CliOptions.resolvePackageFile`
replaces Node's resolver there, for a test.

**Agents.** `defaultAdapters(options)` gives [Claude Code](../../adapters/claude-code/EGM.md) (`claude-code`) and
[Pi](../../adapters/pi/EGM.md) (`pi`), in that order, sharing `env`, `home`, `now` and `runProgram` (which is told which
program to run). `skillsDir`, `allowGatewayTools` and `allowedDomains` reach Claude Code alone. With both detected, `setup` needs a name,
and so does `setup --remove` once both are set up; `doctor`, `status` and `skills sync` take every detected one. Both
read the one `jig.json` and record setup in the one `setup-list.json`.

**The published package** is a bundle (`scripts/build-cli.mjs`, run by `prepack` and `npm run build:cli`): `dist/jig.mjs`
and its chunks, split so that only `ui` and `pin` load the UI, the gateway, the runtime and MCP; Jig for OpenCode beside
it, which `defaultAdapters` points `setup opencode` at when `jig-plugin.js` is there (`bundledOpenCodeDir`); the
workbench page in `dist/ui-web` (`defaultWebRoot` of jig-ui looks there too); the eight skills in `dist/skills`, which
`builtInSkillDir` takes before the connectors' packages; and the notices. It has no `dependencies`: the Jig packages it
imports are devDependencies it is built from. `setup pi` adds `npm:@clawdbuilder/jig-pi@<this version>`
(`PI_PACKAGE_SPEC`).

**A new agent** is one more entry in `defaultAdapters()`. `RegisteredAdapter` adds what the `AgentAdapter` contract does not
have: `readManifest` (for `setup --remove`) and `createWithOptions` (for `--allow-gateway-tools` and `--allow-domain`). No command names an agent.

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

## Invariants

- **Imports** : its own files, `node:` modules, the protocol, the policy engine and the Claude Code
  and Pi adapters. The gateway and the runtime only as `import type` or `await import()`; no Pi, `typebox` or plugin.
  `@clawdbuilder/jig-ui` only as `import type`, and as `await import()` inside `commands/ui.ts`.
- **Only `pin --check` and `pin --accept` load the gateway and the runtime.** No other command loads
  `@modelcontextprotocol/*`, `node:http` or `marked`, and none loads Pi (`cli.test.ts` and `multi-agent.test.ts` audit
  the modules a new process loads, with `module-audit.ts`).
- **`settings.ts` and `pin-files.ts` repeat a little of the gateway**: the `upstreams` shape check and the pin file's name.
  `pin.test.ts` holds them to the gateway's. Change both together.
- **A pin is the gateway's.** `pin` takes the launch (`upstreamLaunch`), the tools a pin covers (`pinnableTools`: the
  allowlisted ones, redacted), `checkPin` and `savePin` from the gateway, so a pin accepted here is the one it expects.
- **Only `ui` loads `@clawdbuilder/jig-ui` and `node:http`**, and `ui` loads no `@modelcontextprotocol/*`, gateway,
  runtime, connector, Pi or `marked` (`ui.test.ts` audits both sides).
- **`ui` is read-only.** Its source reads the settings, records, pins, workflow holds and states and ticket folders, and
  runs each adapter's `detect` and `doctor` (cached until a Refresh). A change is a command it shows. Built-in
  connectors are listed from `BUILT_IN_CONNECTORS` (made from `BUILT_INS`), which `ui.test.ts` holds to
  `adapters/claude-code/src/gateway-main.ts`; `skills.test.ts` holds `BUILT_INS` to each connector's `skillsDir` and
  package.json.
  Pin drift is found only by running the upstream, so the page offers `jig pin <name> --check` rather than starting it.
- **`doctor`, `status` and the pin listing start no server and import no connector.**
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
- `setup`: what the adapter's `applySetup` and `removeSetup` write.
- `skills sync`: what the adapter's `syncSkills` writes.
- `pin --accept`: `<stateDir>/connector-pins/<name>.json`. Both `--accept` and `--check` start the upstream's command with
  its secrets, as the gateway does, with the working folder left off `PATH`.
- `lens`: reads `<stateDir>/records/YYYY-MM-DD.jsonl` for 1 to 365 UTC days; a file over 200 MB is skipped with a warning.
- `ui`: a server on `127.0.0.1` and a random port while it runs; prints the one-time boot address to standard output;
  opens the browser unless `--no-open`. Writes nothing. Its status also `stat`s each `pass:` entry's file and each `file:`
  path that `jig.json` names (never reads them), and watches those files for its revision.

## Verification

- Run: `npm run test:engine` (no Pi loaded; includes `packages/cli/test/*.test.ts`, one of which starts a real MCP server
  over stdio)
- Run: `node --import ./test/support/host.mjs --test plugins/jig-core/test/boundaries.test.ts`
- Run: `npm run check`
- Run: `npm run check:cli` (the packed CLI installed globally from its tarball, then run with an empty home)
