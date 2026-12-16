# packages/gateway

## Overview

`@clawdbuilder/jig-gateway`: Jig as a zero-trust MCP governance gateway. It puts connectors and vendors' MCP servers behind
[`packages/runtime`](../runtime/EGM.md) and speaks MCP with `@modelcontextprotocol/{server,client}`. It knows no agent.
Parent: [root](../../EGM.md).

## Interface

`src/index.ts` names every export. The command is `jig-gateway [--config-dir <dir>] [--cwd <dir>] [--agent <name>] [--no-look-approval] [--no-workbench-approval]`
(`main.ts`): MCP over stdio, notes on standard error. A blank `--config-dir`, or an unfilled `${...}` placeholder, means
not set, so `jig.json` is never read from the working folder by accident; `~` is the home folder.

- **Entry**: `runGatewayMain(argv?, { connectors?, lookApproval?, workbenchApproval?, watches?, prepare? })` is the whole command, with connectors built
  in by the caller. `prepare({ cwd, configDir?, agentName? })` runs after the flags are read and before the gateway
  starts; it may add connectors, hand in a `sandbox`, an `onStop` and startup `notes` (the OpenCode gateway starts
  jig-sandbox there and adds `review` only beside an active one). It resolves once the gateway listens and rejects when
  it cannot start; the caller reports that. `main.ts` runs it only when
  Node was started with that file (also through a link), never from inside a bundle. The Claude Code plugin ships its own
  entry that calls it ([adapter](../../adapters/claude-code/EGM.md)). This package names no connector.
- **Probe**: `runProbeMain(argv?, { connectors? })` (`probe-main.ts`) is `jig-gateway --probe`, how the workbench's "Test
  connection" reaches a connector without the CLI loading one. It reads one JSON object from standard input (at most
  `MAX_PROBE_REQUEST_BYTES`, 20 KiB: `{ connector, environment?, cluster?, section?: { name, value } }`; the `section` is a draft
  that is used in place of the one in the file for this one test and is never written; a policy key such as `rules`, or a
  section that is not a connection, is refused as "not a connection", and so are `connectors` and `upstreams`, which name
  programs to run), makes a runtime as the gateway does (the same
  settings and state folder, `--config-dir`, the agent name `PROBE_AGENT`, "jig-ui"), registers the connectors it is given and those of the
  `connectors` section (`startConnectors`, so a company's transport, sign-in, gate or mask field holds for a test too), has
  `runtime.probe` test the one named, stops the runtime, and prints exactly one JSON line, `{ ok, summary, detail?, environment?,
  ms }`. It starts no MCP server, upstream or sandbox, and the caller ends the process with status 0. Bad input or any fault is an
  answer with `ok: false` and no message from below, never a crash or a second line.

- **Watch child**: `runWatchMain(argv?, { connectors? })` (`watch-main.ts`) is `jig-gateway --watch`, the program the daemon
  starts to poll its watches, since the daemon may load no connector. It speaks the protocol package's `watch-child.ts` over
  standard input and output: a `hello` line with `watchProtocol`, the version, the settings folder, the kinds and the notes,
  then one reply for each `validate` and `poll`; `cancel` gives one up, `shutdown` or the end of the input ends it. Its runtime
  has the gateway's settings, records and connectors (`startConnectors`, the `connectors` section included), the agent name
  `WATCH_AGENT` ("jig-watch") and the working folder `<stateDir>/daemon`; it starts no MCP server, upstream or sandbox. It keeps
  no watch. It resolves with the status the caller ends the process with: 0, or 1 when it could not start.
- **Gateway**: `createGateway(options)` (`gateway.ts`) gives `runtime`, `entries`, `instructions`, `notes`,
  `call(name, args, origin)` and `stop()`. `options.workbenchApproval` (default true; `--no-workbench-approval`) turns off asking in
  the workbench. `options.sandbox` and `options.watches` (where watches are kept: the caller hands in the daemon's client) go to the runtime, `onStop` runs at `stop()` with the
  other closers, and `startupNotes` are among the `notes` `jig status` shows. `openBrowser` and `connectClient` are injectable; tests give both.
- **One call**: `calls.ts` returns a result or an `input_required` form; `approval-state.ts` is the signed state and the
  form, `look.ts` the browser page, `lane.ts` the order (a `sequential` tool runs alone).
- **The workbench** (`jig ui`) as a place to ask: `workbench.ts` is the channel over the files in `<stateDir>/approvals/`
  (`WORKBENCH_APPROVALS` in the protocol): `available()`, `publish()`, `wait()`, `settle()`, `settleAll()`.
  `workbench-answer.ts` parses an answer strictly and verifies the passkey behind a yes; `workbench-files.ts` reads a file
  only when it is a plain file of this user's.
- **MCP server**: `createMcpServerFactory(gateway, version)` (`server.ts`), for `serveStdio`.
- **Tool list**: `tool-list.ts` copies schemas, drops `notOffered` actions and adds `dir` for `usesFolder` tools.
- **Status and watches**: `jig-tool.ts`, the `jig` tool. `status` is always there and reads. With `options.watches` it also has
  the actions of `watch-actions.ts`: `watches` (with `status`) and `watch_show` (including the wake of an ended watch), local reads, and `watch_stop` and
  `watch_resume`, local writes, each with `watch_id` (the id, or its first 8 characters or more); and `status` counts the
  session's watches when there are any. Jig for Pi uses the same tool.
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

**In the workbench.** When `workbench.available()` is true on the first request (a `workbench.json` that parses, a live
process, and a trusted passkey in `<stateDir>/review/passkeys.json`), the call is judged as if a screen existed
(`hasUI` is true), and a question that asks is written to `questions/<id>.json` instead of being sent to the client's form,
so a client that cannot show a form can ask there too. The first request is held until the question ends, with the progress
line "Waiting for your answer in the Jig workbench." every 15 seconds. It ends in one of five ways: a verified answer runs
or refuses the call through `executeCall` with `answered` (the record says `approval: "workbench"`); the call is aborted or
the gateway stops (`dismissed`); the time runs out, 10 minutes by default (`expired`); the workbench closes, moves to another
address or loses its last passkey (checked every 2 seconds), when a client with a form is asked there instead and one
without is refused (`no-screen`); or the question could not be written, when the form is used as before. At most 20
questions are out at once. The question's header, summary, body and format are the ones the form shows (already redacted and
masked), a body too long for the file is cut with a line that says so, and `preview.html` is left out.

## Invariants

- **Imports**: its own files, the protocol, the policy engine, the runtime, the two MCP packages and `node:` modules
  (checked by `npm run check`). **Zero Pi**, no plugin, no connector, no daemon. Zero `globalThis`.
- **A request never names code to load.** `--probe` and `--watch` load connectors only from the `connectors` section of the files,
  resolved from the folder of `jig.json`, never from the folder they run in or from what they are asked.
- **`--probe` answers once.** One line on standard output, nothing else, status 0 whatever happened. It reads nothing but standard
  input, the runtime's own files and the connectors the settings name, and a test it runs is judged as a read and recorded (origin `person`, agent "jig-ui").
- **`--watch` never judges by old settings.** A runtime reads `jig.json` once, so before each `validate` and `poll` the child
  compares the files it was made with (`config-version.ts`: the settings, what they extend, and what is missing). After a change
  it answers every open request with `restart` and ends; the daemon starts a new one. The runtime is never rebuilt in place. The
  code of a connector that changed on disk is not looked at: it holds until the next start, as in the gateway.
- **`--watch` prints only its protocol.** `own-stdout.ts` takes standard output, here and for
  `--probe`, so a connector's `console.log` is dropped. A
  line is at most `MAX_WATCH_LINE_BYTES`; a longer one is passed over. One watch is polled by one request at a time, and at most
  `MAX_OPEN_REQUESTS` are open. What it says of a watch was cleaned by the runtime; the `state` was not, and is private.
- **An agent has its own watches only.** The `jig` tool lists, shows, stops and resumes those of its session and of the ticket
  it works on (`runtime.watchOwner()`, read at each call). For any other id it says that the watch belongs to another ticket or
  session and nothing more. Nothing tells an agent that a watch ended: the instructions say to look.
- **No side route.** A question is answered only by the form, by the `look` page the waiting call opened, or by a passkey
  assertion this gateway verified itself (the workbench). There is no "not run yet" reply and no command that answers.
- **The workbench is a relay and approves nothing.** A yes from `answers/<id>.json` runs a call only after `verifyAssertion`
  accepted an assertion over the challenge this gateway made for that question and that yes (32 random bytes each), made at
  the origin the question was published for, with relying party id `localhost`, user present and verified, by a key in the
  registry that the question named, with a signature counter that went up (`recordUse` stores it). Checks run one at a time,
  on the question as it was published, not as the file now reads; a question file that was changed is put back and the
  answer refused. "Don't" needs no passkey and runs nothing. Anything malformed, with an unknown key, or that does not
  verify is refused: the file is deleted, a one-line reason goes into the question's `problem`, and the question waits on.
  An answer file is read only as a plain file of this user's, at most 64 KiB, opened without following a link. A file with
  two names (`jig ui` links its temporary file to the final name before it removes the first) is not read yet and is looked
  at again, not refused. The `problem` is one short sentence ending "Nothing was approved."
- **A workbench question file is never trusted back**, and neither is `workbench.json`: both are parsed strictly (an origin
  other than `http://localhost:<port>` makes the workbench unavailable). A question is removed when it settles, when the
  gateway stops, and (best effort) when the gateway that wrote it is gone.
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
- **A broken connector or upstream** becomes a note; the rest starts. So does a kind of watch that cannot be run
  (`runtime.watchProblems()`). Loading a connector runs its code.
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

Writes under `stateDir`: the runtime's records, spill files and mask key, `connector-pins/<name>.json` and, while a
question waits in the workbench, `approvals/questions/<id>.json` (all 0600, in 0700 folders; the answer file is deleted as
it is read). A verified yes also updates the used key's counter in `review/passkeys.json`. Reads `approvals/workbench.json`,
`approvals/answers/<id>.json` and the passkey registry. Starts upstream servers and the browser opener without a shell (`cmd /c start` on Windows). Listens on
`127.0.0.1` once a `look` page opens, until `stop()`.

## Verification

- Run: `npm test` (includes `packages/gateway/test/*.test.ts`)
- Run: `npm run check`
