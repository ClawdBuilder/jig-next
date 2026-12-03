# packages/gateway

## Overview

`@clawdbuilder/jig-gateway`: Jig as a zero-trust MCP governance gateway. It puts connectors and vendors' MCP servers behind
[`packages/runtime`](../runtime/EGM.md) and speaks MCP with `@modelcontextprotocol/{server,client}`. It knows no agent.
Parent: [root](../../EGM.md).

## Interface

`src/index.ts` names every export. The command is `jig-gateway [--config-dir <dir>] [--cwd <dir>] [--agent <name>]`
(`main.ts`): MCP over stdio, notes on standard error. A blank `--config-dir`, or an unfilled `${...}` placeholder, means
not set, so `jig.json` is never read from the working folder by accident; `~` is the home folder.

- **Entry**: `runGatewayMain(argv?, { connectors?, lookApproval?, prepare? })` is the whole command, with connectors built
  in by the caller. `prepare({ cwd, configDir?, agentName? })` runs after the flags are read and before the gateway
  starts; it may add connectors, hand in a `sandbox`, an `onStop` and startup `notes` (the OpenCode gateway starts
  jig-sandbox there and adds `review` only beside an active one). It resolves once the gateway listens and rejects when
  it cannot start; the caller reports that. `main.ts` runs it only when
  Node was started with that file (also through a link), never from inside a bundle. The Claude Code plugin ships its own
  entry that calls it ([adapter](../../adapters/claude-code/EGM.md)). This package names no connector.

- **Gateway**: `createGateway(options)` (`gateway.ts`) gives `runtime`, `entries`, `instructions`, `notes`,
  `call(name, args, origin)` and `stop()`. `options.sandbox` goes to the runtime, `onStop` runs at `stop()` with the
  other closers, and `startupNotes` are among the `notes` `jig status` shows. `openBrowser` and `connectClient` are injectable; tests give both.
- **One call**: `calls.ts` returns a result or an `input_required` form; `approval-state.ts` is the signed state and the
  form, `look.ts` the browser page, `lane.ts` the order (a `sequential` tool runs alone).
- **MCP server**: `createMcpServerFactory(gateway, version)` (`server.ts`), for `serveStdio`.
- **Tool list**: `tool-list.ts` copies schemas, drops `notOffered` actions and adds `dir` for `usesFolder` tools.
- **Status**: `jig-tool.ts`, the read-only `jig` tool; its one action is `status`.
- **Upstreams**: `upstream-config.ts`, `upstream.ts`, `pins.ts`. **Connectors**: `connectors.ts`. `upstreamLaunch` and
  `pinnableTools` (how a server is started, and the tools a pin covers) are exported for [`jig pin`](../cli/EGM.md), so
  that a pin accepted by hand is the one the gateway expects.
- **Programs**: `browser.ts` and `safe-path.ts`.

## Settings (`jig.json`)

Both sections may come from a file `jig.json` extends, with your entries laid over it.

- `connectors`: `{ "<any name>": "<package or path>" }`, resolved from the folder of your `jig.json`. A module gives
  `connector`, a default export or `createConnector()`.
- `upstreams`: by name, `command` and `environment` (required), `args`, `cwd`, `env`, `secretEnv` (secret references only),
  `readTools`, `writeTools`, `prefix` and `pin` (`strict`, the default, or `tofu`). An unknown key is a problem.

## Approvals

A call that would ask is judged and previewed (`runtime.assess`), then answered with an MCP `inputRequired.elicit` form. The
choices are `allow` (the form's default), `allow-session` (left out where it cannot be remembered) and `look`; declining or
cancelling the form declines or dismisses the call. The retry runs through `executeCall` with `answered`. On 2025 protocol
revisions the SDK's shim does the round trip.

## Invariants

- **Imports**: its own files, the protocol, the policy engine, the runtime, the two MCP packages and `node:` modules
  (checked by `npm run check`). **Zero Pi**, no plugin, no connector. Zero `globalThis`.
- **No side route.** A question is answered only by the form or by the `look` page the waiting call opened. There is no
  relay, no "not run yet" reply and no command that answers.
- **`requestState` is attacker-controlled.** It is HMAC-SHA256 signed with a per-process secret, compared in constant time,
  single-use, time-limited (10 minutes) and bound to the tool, the arguments, the folder and the preview.
- **A yes holds for one question.** The runtime refuses it when the classification, folder or a gate's reason changed. A
  no never runs. The tool gets the preview the person saw as `call.seen`.
- **Fail closed**: no form capability refuses (`no-screen`); a broken `jig.json` lets only reads go on and writes no new pin;
  a browser that does not open refuses; anything but one offered choice refuses.
- **Capabilities come per era.** On 2026-07-28 over stdio they are in the request's envelope, and
  `getClientCapabilities()` is empty. On 2025 revisions the accessor has them.
- **Upstreams**: only tools in `readTools` or `writeTools` are exposed. The pin covers each exposed tool's name,
  description and schema; any drift, or a pin that cannot be read, hides the whole server. Changing the allowlist also
  needs a new pin (`savePin`, or delete the file). A pin never covers what a tool does.
- **Secrets** go only into the upstream's environment. Its standard error is dropped. It starts in the `jig.json` folder
  unless `cwd` says otherwise.
- **`PATH`**: the opener and upstreams get one without relative entries or the agent's folders (`safe-path.ts`). A command
  or `cwd` you set as an absolute path is used as written: keep it out of the agent's reach.
- **A broken connector or upstream** becomes a note; the rest starts. Loading a connector runs its code.
- **One record per call.** A question that expires, is dropped for room or is open at `stop()` is recorded when that
  happens. Unrecorded: arguments the SDK rejects against the schema, and a 2025 form the client fails to answer, until it
  expires or the gateway stops.

## Residual risk of "look"

The page's address is a capability, not proof of a person ([runtime](../runtime/EGM.md)). It stays out of results and
records, but the browser opener gets it as an argument. A program of the same user, such as an agent's unsandboxed shell
running beside the waiting call, could read it there, take the page's token and answer.

The gateway cannot see or confine the agent's shell, so a host that cannot rule this out should not rely on `look` as
proof of a person. [AGENTS.md](../../AGENTS.md) allows no such endpoint in the Pi plugins; no plugin uses this package.
`lookApproval: false` (`--no-look-approval`) is for such hosts: `look` then opens a page that only shows the preview
(released when the call settles, is refused, expires or the gateway stops) and asks again without `look`, with a note
saying whether the page opened. OpenCode's gateway runs this way.

## Side effects

Writes under `stateDir`: the runtime's records, spill files and mask key, and `connector-pins/<name>.json` (0600, in a 0700
folder). Starts upstream servers and the browser opener without a shell (`cmd /c start` on Windows). Listens on
`127.0.0.1` once a `look` page opens, until `stop()`.

## Verification

- Run: `npm test` (includes `packages/gateway/test/*.test.ts`)
- Run: `npm run check`
