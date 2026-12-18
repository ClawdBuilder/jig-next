# adapters/opencode

## Overview

`@clawdbuilder/jig-opencode` is three parts that never import each other. The adapter (`src/*.ts` but `plugin-main.ts`
and `gateway-main.ts`) is Jig's `AgentAdapter` for OpenCode: it detects OpenCode, checks and sets up its user settings,
and syncs skills, without loading OpenCode. The plugin (`src/plugin-main.ts`, `src/plugin/`), bundled to
`dist/jig-plugin.js`, is what OpenCode loads through the `plugins/jig.js` loader setup writes. The gateway
(`src/gateway-main.ts`), bundled to `dist/jig-gateway.mjs`, is the `jig` MCP server; with `--probe` the same bundle instead tests one
saved connection for the workbench (`runProbeMain`, with the same connectors, those of the `connectors` section too, but no `review`, no MCP and no sandbox) and ends, and with
`--watch` it polls the daemon's watches in the same way until the daemon ends it (`runWatchMain`). As a gateway it is handed
`daemonWatchBackend` (`@clawdbuilder/jig-daemon/watch-client`), so `ci watch` and `runtime watch` start watches there; the `--watch`
program is not. Two more bundles come from
[jig-sandbox](../../packages/sandbox/EGM.md): `dist/jig-sandbox-shim.mjs`, which `jig-sh` runs for every shell, and
`dist/jig-sandbox-proxy.mjs`, the filtered-network proxy the plugin starts as its own process. Parent:
[root](../../EGM.md).

## Interface

`src/index.ts` names every export of the adapter.

- **Adapter** (`createOpenCodeAdapter(options)`): `detect`, `doctor`, `planSetup`, `applySetup`, `removeSetup`,
  `syncSkills`. `OpenCodeAdapterOptions`: `runProgram`, `home`, `env`, `skillsDir`, `allowGatewayTools`, `nodePath`
  (default `process.execPath`), `bundleDir` (default this package's `dist/`), `now`, `probeSandbox` (the doctor's sandbox
  probe). `readOpenCodeSetupManifest(stateDir)`
  gives what `removeSetup` takes; setup and doctor use `ctx.profileDir`, else `agents.opencode.configDir`, else
  `OPENCODE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/opencode` (the workbench's separate default is `$XDG_CONFIG_HOME/opencode-jig`, usually `~/.config/opencode-jig`).
- **Folders** (`paths.ts`): `opencodeConfigDir`, `opencodeDataDir`, `opencodeStateDir`, and
  `opencodeProtectedPaths({ configDir, dataDir, stateDir, cwd, home, database?, ownFiles? })`: the database, `auth.json`
  and `service.json` are secret; settings, plugins, themes, prompt history, project `opencode.json(c)` and `.opencode/`
  up to the home folder, and Jig's own bundles are guarded; a write to skills, commands or agents asks.
- **Settings** (`settings.ts`, `mcp-entry.ts`, `jsonc.ts`): `jigServerEntry`, `mergeOpenCodeConfig(text, { entry,
  allowGatewayTools })`, `unmergeOpenCodeConfig(text, applied)`, `jigServerOf`, `denyRulesForJig`, `gatewayToolRules`,
  `parseJsonc`, `OpenCodeSettingsError`.
- **Loader** (`loader.ts`): `loaderText` (now also `shimPath` and `proxyPath`), `isJigLoader`, `loaderBundle`,
  `PLUGIN_FILE_NAME` (`jig.js`: OpenCode 2.0.27 loads `.js` and `.ts` from `plugins/`, not `.mjs`), and the sandbox
  shell: `shimText({ nodePath, shimBundlePath })`, `isJigShim`, `SHIM_FILE_NAME` (`jig-sh`), `SHIM_BUNDLE`,
  `PROXY_BUNDLE`.
- **Plugin** (`plugin-main.ts`): `createOpenCodePlugin(options)` and its default export `{ id: "jig", setup(ctx) }`;
  `setup` gives back a cleanup that stops the proxy and removes the session's `/tmp`. `shimPath` defaults to
  `$JIG_OPENCODE_SHIM`, else `jig-sh` in OpenCode's config folder. `plugin/sandbox.ts` (`createShellSandbox`) is what
  `create.before` and the role gate use. `plugin/opencode-types.ts` writes out the parts of OpenCode's API it uses
  (`create.before` gets `{ command, cwd, timeout, shell, env }`).

## Invariants

- **Zero OpenCode.** Nothing imports `@opencode/*`, `effect`, `@earendil-works/*` or `typebox`.
- **No network in the plugin.** The plugin bundle holds the policy engine, `@clawdbuilder/jig-sandbox/pure` and the
  `node:` modules `child_process`, `crypto`, `fs`, `os`, `path` and `url`, nothing else: no HTTP, socket, TLS or DNS
  module, no proxy (`build-opencode.mjs` checks the bundle's inputs, `check-opencode.mjs` and `test/bundle.test.ts` its
  text and imports);
  `src/index.ts` reaches none of `src/plugin/`, `plugin-main.ts` or `gateway-main.ts` (the CLI's module audit).
- **Fail closed.** A call that cannot be translated or judged is blocked; an `ask` is a block (`hasUI: false`); a
  result that cannot be checked is withheld whole; a permission that cannot be checked is denied.
- **Jig's tools are trusted only by provenance.** A tool is skipped only when `ctx.tool.list()` gives it the `jig`
  namespace and the `mcp.transform` pin has run. A failed list clears what was known.
- **The command OpenCode judges is the command that runs.** `create.before` never changes `shell.command`; it changes
  only `shell.shell` (to `jig-sh`) and adds `JIG_SANDBOX_SPEC` to the shell's environment, which the shim removes before
  the command starts. A shell is refused when the sandbox is enabled and cannot start, `jig-sh` is missing, the shell is
  not a known POSIX one, or the environment has neither `PATH` nor `HOME` (a remote workspace).
- **A shell is sandboxed for the role gate only** when the sandbox is enabled, the probe works and `jig-sh` is there;
  the probe is cached while it works and run again after a failure.
- **`review` only beside an active sandbox.** The gateway's `prepare` starts jig-sandbox for the session's folder before
  it serves, and builds in `review` only while that sandbox is active with a network that is not `open`; otherwise a
  startup note says why.
- **Usage is counted from OpenCode's own event stream.** `plugin/usage.ts` subscribes to `ctx.event` (v2 events; a version without it is not
  counted, and nothing fails) and writes a `turn` record when a step ends or fails (`session.step.started` names the model; `output` includes
  reasoning), and for `session.usage.recorded` (a title or a compaction, model `unknown`). `costFrom` is `agent` when OpenCode gave a cost above 0,
  else Jig's price table (`usage.prices` in `jig.json` read then), else `priced: false`. A step is counted once by its message id. The types are
  written out in `plugin/opencode-types.ts`; no event ever disturbs a session.
- **The pinned server is Jig's.** `mcp.transform` replaces any `jig` entry with the gateway next to the bundle,
  `codemode: false`, so codemode cannot wrap Jig's tools in `execute`.
- **No Look approval in OpenCode.** The gateway runs with `--no-look-approval`: `Look in browser` opens a view-only page
  and asks again without `look`; the answer comes only from OpenCode's form. A plugin's agent shell runs as the same
  user, so a browser page must not be able to approve ([gateway](../../packages/gateway/EGM.md#residual-risk-of-look)).
- **Setup takes only what it added.** The same rules as Pi: formatting kept, a changed entry left, a foreign
  `plugins/jig.js` or `jig-sh` refused, `opencode.jsonc` never written. `files.ts` and `skills.ts` repeat Pi's: change both.

## Side effects

The adapter writes `opencode.json`, `plugins/jig.js`, `jig-sh` (0755) and skills in OpenCode's config folder,
`jig.json`, and `setup-list.json`; it runs `opencode --version`, and its doctor the sandbox probe. The plugin writes
decision records and, for each model step, a `turn` record, and reads `jig.json` and the workflow holds on every call; for shells it runs the sandbox probe, makes
a private `/tmp` (`jig-oc-<uid>-<random>`), runs the workspace audit, and in `filtered` mode starts the proxy as a child
Node process. OpenCode starts the gateway, which starts its own jig-sandbox.

## Verification

`npm test` (`adapters/opencode/test/`: translation, patches, settings, setup and doctor, the plugin against a fake
OpenCode with a fake probe, and the bundles) and `npm run check:opencode`, which runs a shell through the packed
`jig-sh` in the real sandbox where there is one (`JIG_REQUIRE_SANDBOX=1` insists) and asks the packed gateway for `--probe` and `--watch`. A real OpenCode is not run by either.
