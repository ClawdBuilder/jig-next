# jig-next

## Overview

The Jig workspace includes a policy engine, an execution runtime and an MCP gateway that govern what coding agents do, plus
the connectors and agent adapters built on them. Every workspace is an npm package under the `@clawdbuilder` scope.
Only `@clawdbuilder/jig` is public. It installs the `jig` executable and the four agent integrations.
Node.js runs the TypeScript sources directly. The CLI and agent bundles build at pack time. The browser
pages have committed builds.

Nothing here needs Pi, OpenCode, a Jig home folder or a company's code. A company's settings come in as configuration
([docs/company-extensions.md](docs/company-extensions.md)).

## Map

| Folder | Package | What it is | Map |
| --- | --- | --- | --- |
| `packages/protocol` | `@clawdbuilder/jig-protocol` | Shared types and contracts: `Operation`, `EngineTool`, `ConnectorModule`, `AgentAdapter`, record lines. No dependencies, nearly no code | [EGM](packages/protocol/EGM.md) |
| `packages/policy` | `@clawdbuilder/jig-policy` | The stateless policy engine: `jig.json` and `extends`, environments, classification, decisions, the floor, protected paths, shipped shell rules, workflow holds, redaction, records | [EGM](packages/policy/EGM.md) |
| `packages/runtime` | `@clawdbuilder/jig-runtime` | The stateful engine: one call from judgement to record, secrets, relays and transports, HTTP, programs, masking and capping, the preview server | [EGM](packages/runtime/EGM.md) |
| `packages/gateway` | `@clawdbuilder/jig-gateway` | The MCP server: connectors, upstream MCP proxy with SHA-256 tool pins, native approval forms and the browser "Look" | [EGM](packages/gateway/EGM.md) |
| `packages/sandbox` | `@clawdbuilder/jig-sandbox` | The OS sandbox around an agent's shell and outer session: bubblewrap on Linux, Seatbelt on macOS, the workspace audit, the filtered-network proxy, the one-shot MCP socket/bridge and the outer session supervisor. No npm dependency | [EGM](packages/sandbox/EGM.md) · [README](packages/sandbox/README.md) |
| `packages/cli` | `@clawdbuilder/jig` | The public package and its `jig` command with `doctor`, `setup`, `status`, `lens`, `usage`, `skills sync`, `pin`, `ui`, `serve`, `daemon` | [EGM](packages/cli/EGM.md) |
| `packages/ui` | `@clawdbuilder/jig-ui` | The read-only browser workbench behind `jig ui`: a `127.0.0.1` server with fragment-token sessions, a confined ticket-file reader and a committed React page | [EGM](packages/ui/EGM.md) · [README](packages/ui/README.md) |
| `packages/daemon` | `@clawdbuilder/jig-daemon` | The daemon behind `jig serve` and `jig daemon`: one per state folder, it keeps the workbench up, answers a private control socket and tidies the state folder | [EGM](packages/daemon/EGM.md) · [design](docs/designs/daemon.md) |
| `connectors/git-forge` | `@clawdbuilder/jig-git-forge` | `pr` and `release` on GitHub and GitLab | [EGM](connectors/git-forge/EGM.md) · [README](connectors/git-forge/README.md) |
| `connectors/logs` | `@clawdbuilder/jig-logs` | Read-only `logs` over Elasticsearch, OpenSearch, console proxies and Loki | [EGM](connectors/logs/EGM.md) · [README](connectors/logs/README.md) |
| `connectors/jira` | `@clawdbuilder/jig-jira` | `jira` over Jira Data Center and Cloud | [EGM](connectors/jira/EGM.md) · [README](connectors/jira/README.md) |
| `connectors/workflow` | `@clawdbuilder/jig-workflow` | Staged work per ticket, and the holds the policy engine enforces | [EGM](connectors/workflow/EGM.md) · [README](connectors/workflow/README.md) |
| `connectors/review` | `@clawdbuilder/jig-review` | `review`: the change in a local browser page, line comments round by round, approval only by passkey | [EGM](connectors/review/EGM.md) · [README](connectors/review/README.md) |
| `adapters/claude-code` | `@clawdbuilder/jig-claude-code` | The Claude Code plugin (hook, gateway, skill) and its `AgentAdapter` | [EGM](adapters/claude-code/EGM.md) · [README](adapters/claude-code/README.md) |
| `adapters/pi` | `@clawdbuilder/jig-pi` | Jig for Pi: the Pi extension (`dist/jig-pi.mjs`) that judges every tool call, runs `bash` in the OS sandbox and runs Jig's tools, and Pi's `AgentAdapter`: detect, doctor, setup, skills | [EGM](adapters/pi/EGM.md) · [README](adapters/pi/README.md) |
| `adapters/opencode` | `@clawdbuilder/jig-opencode` | Jig for OpenCode: the plugin (`dist/jig-plugin.js`) that judges every tool call and hands every shell to `jig-sh` and the OS sandbox, the gateway it pins as the `jig` MCP server, and OpenCode's `AgentAdapter` | [EGM](adapters/opencode/EGM.md) · [README](adapters/opencode/README.md) |
| `adapters/codex` | `@clawdbuilder/jig-codex` | Jig's thin private Codex adapter: detect, doctor, marked-block TOML setup and removal, skills sync, protected paths, outer-session builder and headless launcher (`codex exec --json`); no hooks | [EGM](adapters/codex/EGM.md) |
| `scripts/` | | Build and repository checks (below) | |
| `docs/` | | Public documentation | [docs/README.md](docs/README.md) |

### Dependencies between workspaces

```mermaid
flowchart BT
    protocol --> policy --> runtime --> gateway
    policy --> sandbox
    sandbox --> piext
    sandbox --> ocgw
    sandbox -. "/pure" .-> ocplugin["opencode plugin bundle"]
    sandbox -. "/pure" .-> pi
    sandbox -. "/pure" .-> oc
    policy --> ocplugin
    policy --> connectors["connectors/*"]
    runtime --> connectors
    policy --> hook["claude-code hook"]
    gateway --> bundle["claude-code gateway bundle"]
    connectors --> bundle
    policy --> pi["adapters/pi"]
    runtime --> piext["pi extension bundle"]
    gateway --> piext
    connectors --> piext
    policy --> cli
    hook --> cli
    pi --> cli
    policy --> oc["adapters/opencode"]
    gateway --> ocgw["opencode gateway bundle"]
    connectors --> ocgw
    oc --> cli
    policy --> codex["adapters/codex"]
    sandbox -. "/pure" .-> codex
    codex --> cli
    protocol --> ui
    ui -. "await import(), jig ui and jig serve only" .-> cli
    policy --> daemon
    daemon -. "await import(); /files at start" .-> cli
```

An arrow points from a package to one that depends on it. Each package imports only its own files, `node:` modules
and the dependencies its own `package.json` names. The CLI loads the gateway and the runtime only for
`jig pin --check` and `--accept`, the workbench (`packages/ui`, with `node:http`) only for `jig ui` and `jig serve`, and
the daemon's client and server only for `jig ui`, `jig serve` and `jig daemon`; the daemon's file reader is light and
loads at start, for `jig status` and `jig doctor`.

### Scripts

| Script | Run by | What it does |
| --- | --- | --- |
| `scripts/check-versions.mjs` | Before `npm ci` and in `npm run check` | Requires local workspace links for every Jig package and checks version consistency |
| `scripts/check-pinned-deps.mjs` | `npm run check` | Every dependency version in every `package.json` is exact |
| `scripts/check-runtime-deps.mjs` | `npm run check` | Every bare import in shipped code names a dependency of its own package |
| `scripts/build-logs-connector.mjs` | `node scripts/build-logs-connector.mjs <new-folder>` | Builds the private [logs package](connectors/logs/README.md#trying-the-separate-package) for a minimal gateway |
| `scripts/build-cli.mjs` | `npm run build:cli`, the CLI's `prepack` | Bundles the CLI, gateway, agent integrations, workbench and skills into a single installation |
| `scripts/check-cli.mjs` | `npm run check:cli` | Installs the public archive under a temporary prefix and exercises setup, removal and the installed workbench |
| `scripts/build-claude-plugin.mjs` | `npm run build:claude`, the adapter's `prepack` | Bundles `dist/jig-hook.mjs` and `dist/jig-gateway.mjs` with esbuild, and copies the review page to `dist/review-web/` |
| `scripts/check-claude.mjs` | `npm run check:claude` | Checks the marketplace in the public archive and runs the bundled hook and gateway without `node_modules` |
| `scripts/build-pi-extension.mjs` | `npm run build:pi`, the Pi adapter's `prepack` | Bundles `adapters/pi/dist/jig-pi.mjs` with esbuild: the runtime, policy, jig-sandbox, the built-in connectors, and the four plain gateway modules the extension uses (no MCP SDK); copies the review page to `dist/review-web/` |
| `scripts/check-pi.mjs` | `npm run check:pi` | Unpacks the public archive and runs a session of the Pi extension against a fake Pi API, with one `bash` command in the OS sandbox |
| `scripts/build-opencode.mjs` | `npm run build:opencode`, the OpenCode adapter's `prepack` | Bundles `adapters/opencode/dist/jig-plugin.js` (policy and jig-sandbox's pure part, checked from esbuild's metafile), `dist/jig-gateway.mjs` (the gateway, the built-in connectors and jig-sandbox), `dist/jig-sandbox-shim.mjs` and `dist/jig-sandbox-proxy.mjs`; copies the review page to `dist/review-web/` |
| `scripts/check-opencode.mjs` | `npm run check:opencode` | Unpacks the public archive, starts the proxy, speaks MCP to the gateway, drives the plugin against a fake OpenCode, and runs a shell through the packed `jig-sh` in the OS sandbox |
| `scripts/check-wsl2.mjs` | `npm run check:wsl2` | Local [WSL2 checks](CONTRIBUTING.md#platforms-and-tests) for interop, sandbox, daemon recovery and the packed Pi extension |
| `scripts/check-commit-emails.mjs` | `npm run check:emails` | Commit author and committer emails against a private scan list (`JIG_SCAN_WORDS`) |
| `scripts/imports.mjs` | the checks above | Reads the import specifiers of a source file |
| `scripts/file-sizes.mjs` | nothing yet | A size ratchet for source files over 500 lines; its baseline file is not in this repository yet |

## Invariants

- **Zero Pi.** No package imports Pi or needs it installed. The Pi adapter runs `pi --version` and edits Pi's
  settings; the Pi extension is loaded by Pi and talks to it only through the API object Pi hands it, typed
  structurally. `npm test` passes on a machine without Pi. The same holds for OpenCode.
- **Exact-pinned dependencies.** Every `dependencies`, `devDependencies` and `optionalDependencies` version is
  `x.y.z` (`check-pinned-deps.mjs`). `.npmrc` sets `save-exact` and `min-release-age=2`. Workspaces depend on
  each other at the exact same version.
- **Shells run in an OS sandbox or not at all.** Claude Code's own sandbox, set up by `jig setup`; jig-sandbox for Pi's
  `bash`, OpenCode's shells and `workflow test`. An enabled sandbox that cannot start refuses commands with the fix; only
  your own `jig.json` can switch it off. `review` is offered only beside an active sandbox whose network is not `open`.
- **A pure hook bundle.** `adapters/claude-code/dist/jig-hook.mjs` holds the policy engine and nothing else: no
  runtime, MCP, `node:http`, `marked` or connector. Claude Code starts it for every call
  (`adapters/claude-code/test/plugin.test.ts`, `check-claude.mjs`).
- **Fail closed.** A call that cannot be judged is denied. A configuration with a problem lets only reads go on. A
  result that cannot be redacted or masked is withheld. An unknown environment counts as production.
- **Only tighter.** Extended files, shipped rules, role policies and workflow holds never loosen a decision. Production
  writes are denied at the floor.
- **Stateless policy, stateful runtime.** `packages/policy` keeps nothing between calls. State shared across processes
  lives in files under the state folder, such as `workflow-holds.json`. The runtime and gateway use no `globalThis`.
- **Records hold no arguments or output.** Each record line is built from named fields.
- **Type-erasable TypeScript.** `erasableSyntaxOnly` is on: no enums, namespaces or parameter properties. Imports name
  their `.ts` file. Each package's `src/index.ts` lists its exports by name, never `export *`.
- **`dist/` is never committed.** It is gitignored and built by `prepack`. The browser pages' `web/dist` folders
  (`connectors/review/web`, `packages/ui/web`) are the exception: they are committed, with a `build.json` a test checks.
- **No company names, people or secrets** in code, tests, fixtures or docs ([AGENTS.md](AGENTS.md)).

## Side effects

The packages write only under the folders they are given:

- `jig.json` and what it extends: `--config-dir`, else `$JIG_CONFIG_DIR`, else `$JIG_HOME`, else
  `${XDG_CONFIG_HOME:-~/.config}/jig`.
- State: `$JIG_STATE_DIR`, else `${XDG_STATE_HOME:-~/.local/state}/jig`. It holds `records/`, `usage/` (where each agent's transcripts were read to), spill files, the mask key,
  `connector-pins/`, `setup-list.json`, `workflow-holds.json` and `review/` (reviews, page settings and passkeys).
- While a review is open, a server on `127.0.0.1` and a random port, and the person's browser opened at its page.
- While `jig ui` runs, a read-only server on `127.0.0.1` and a random port, and the browser opened at its page.
- While the daemon runs (`jig serve`, `jig daemon start`), the same server, a control socket and its files in
  `<state folder>/daemon/`, and an hourly tidy-up of old spill files and approval files in the state folder.
- An agent's own settings, only through `jig setup` after a yes, or a reviewed agent setup/removal from the workbench;
  a reviewed `jig.json` save copies the old file into `<state folder>/settings-history/` and records one `settings` line.
- For each sandboxed session, a private `/tmp` folder (mode 0700), `<state folder>/sandbox/removed/` for what the workspace
  audit takes out, and Pi's `spills/`; in `filtered` network mode, a proxy on a Unix socket or `127.0.0.1`.

## Verification

```bash
npm ci --ignore-scripts
npm run check          # pinned and runtime dependencies, tsc, biome ci
npm test               # every packages/*, connectors/* and adapters/* test
npm run check:claude   # the packed Claude Code plugin, run with no node_modules
npm run check:pi       # the packed Pi extension, run with no node_modules
npm run check:opencode # the packed OpenCode plugin and gateway, run with no node_modules
npm run check:cli      # the installed public package and its four setup paths
npm run check:wsl2     # local WSL2 verification
```

One test file: `node --test packages/policy/test/evaluate.test.ts`. CI runs these commands on Node 22.19.0, 24 and 26,
then fails if they left the working tree dirty. Tests that need a real OS sandbox skip without one; with
`JIG_REQUIRE_SANDBOX=1` they fail instead. CI's `sandbox-linux` job requires Bubblewrap for the suite and the packed Pi,
OpenCode and CLI checks. The `sandbox-macos` job checks service files and daemon recovery. It requires Seatbelt for
the sandbox tests and the packed Pi check.
