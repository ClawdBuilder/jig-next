# packages/protocol

## Overview

`@clawdbuilder/jig-protocol`: the types and contracts that Jig's packages, connectors and agent adapters share. It is the bottom
of the stack: it knows no agent and does no work. Every other workspace package depends on it. Parent: [root](../../EGM.md).

## Interface

One entry point, `src/index.ts`, which names every export:

- **`operation.ts`**: `Operation` (`file.read`, `file.write`, `file.search`, `shell.exec`, `tool.call`), `OperationKind`.
- **`policy.ts`**: environments, `Effect`, `Decision`, `DecisionSource`, `CallClass`, `Preview`, `ToolDeclaration`, rules, gates,
  `DecisionEvent`, `StageDoneEvent`, `ReviewApprovedEvent`, `JIG_EVENTS` (`decision`, `watchDone`, `stageDone`,
  `reviewApproved`). `WorkflowStateFile` (with `WorkflowTestResult`, `WorkflowReviewResult`, `WorkflowScenarioResult`,
  `WorkflowPullRequestReading`, `WorkflowTicketStatus`, `WorkflowMove`): the read contract of the workflow connector's
  `<stateDir>/workflows/<KEY>/workflow.json`, version 1, for readers such as `jig ui`. A pull request reading carries
  `mergedAt` for a merged one, and the file's `ticketStatus` (`at`, `name`, `category`, `error?`) is what the issue
  tracker last said about the ticket; both are optional, so a file written before them is still read. Test records
  carry optional `outputLines`, scenario results optional `source` and `heads`, and pull request checks optional
  `skipped`; all are optional for older files. Its optional
  `onStart` (`WorkflowOnStartRun`, `WorkflowOnStartResult`) is what the last run of a stage's calls came to. The connector's
  own `WorkflowState` is held to the contract by a type check in `connectors/workflow/test/parts.test.ts`. `CallOriginName`
  (`agent`, `workflow`, `person`: a connection test the workbench runs for someone) is the origin a rule may name.
- **`network.ts`**: sign-in, transport, tunnel, HTTP and `exec.run` shapes. **`sandbox.ts`**: `SandboxProvider` and
  `SandboxRunOptions` (`cwd`, `timeoutMs`, `signal`, `maxOutputBytes`, and `writableRoots`: more absolute folders a command
  may write, held by the provider to the same floor as its own roots).
- **`watch.ts`**: `WatchKind`, how a connector polls one kind of watch: `tool`, `parseSpec(raw, api)` and `environment(spec, api)`
  are required, since a spec and a state (`parseState?`) are read back from a file or a socket, and a poll is judged as a read of
  that environment by that tool. A kind cannot name an action or an effect: the runtime fixes `watch` and `read`. `StartWatch` is
  what a plugin asks for; `WatchStartRequest` adds the `WatchLabels` (session, ticket, run, agent) the runtime sets, and has no
  origin. `WatchInfo` is what is told about a watch, `WatchRecord` (version 1) the file it is kept in, `WatchEvent` one line of
  what happened to it, and `WatchWake`/`WatchWakeStatus` the optional wake attempt of an ended watch (written with `done`,
  before `resume`, never retried once `waking` survived a crash), also shown in `WatchInfo`; the run it wakes records
  `RunRecord.wake { watchId, depth }` (optional, additive). `WatchBackend` is where watches live, which a host hands to its runtime; its optional `problem()`
  says why nothing is polled now. `JigApi.watches` answers with
  promises for that reason; `JigApi.version` stays 1, because `start` always threw before. Also `WatchDoneEvent`, `isWatchId`
  (a lower-case UUID) and `WATCH_LIMITS` (4 KiB for a spec, 1 MiB for a kind's state).
- **`watch-poll.ts`** (types only): one check or poll of a watch and its answer, as plain JSON, so that what polls (the gateway,
  which loads connectors) and what keeps the watches (the daemon, which may not) share no code: `WatchCheckRequest`,
  `WatchPollRequest`, `WatchChecked`, `WatchPolled`, `WatchFailure` with its `WatchFailureCode` and `pause`.
- **`watch-child.ts`**: the lines between the daemon and `jig-gateway --watch`: `WatchChildHello`, `WatchChildRequest`,
  `WatchChildReply`, `WATCH_PROTOCOL` (1; raise it when the other side would misread a line) and `MAX_WATCH_LINE_BYTES`
  (2 MiB).
- **`onboarding.ts`**: setup and sign-in method types, `DETECTS`, `DetectName`.
- **`api.ts`**: `JigApi`, `ProfileRegistration`, `ProfileSelection`, `NestedCall` and `NestedCallResult`. `JigApi.calls` is
  optional: a tool is handed one with `run` only by a runtime, for a call it is running, and the request has no origin.
- **`tool.ts`**: `EngineTool`, `CallContext`, `ToolResult`, `JsonSchema`, `isRefusal`, `ConnectorModule` (with an optional
  `close()` the runtime calls once from `stop()`, and an optional `probe`), `ConnectorSectionSpec`. A `ConnectorProbe` is how
  a connector tests a saved connection with one read: `tool` (the tool whose rules judge it), `environment(target, api)` (the
  Jig environment it runs in; throws a plain `Error` when the target is not testable) and `run(target, api, signal)`, which
  gives a `ConnectorProbeResult` (`ok`, `summary`, `detail?`) for a `ConnectorProbeTarget` (`environment?`, `cluster?`).
- **`records.ts`**: record line shapes (`CallRecord` with its optional `origin`, `DecisionRecord`, `TurnRecord` with its optional `agent` (every writer sets it: `pi`, `claude-code`, `opencode`, and the daemon's runs) and its optional usage fields (`cacheWrite1h`, the part of `cacheWrite` with the 1-hour lifetime; `costFrom`, `agent` when the agent counted the cost and `prices` when Jig did; `priced: false`, a cost of 0 that means not known; `messageId`, so a message is counted once; `subagent`; `runTotal`, the daemon's one line for a whole run), and `SettingsRecord`, kind `settings`:
  that the workbench changed the person's `jig.json`: `file`, the top-level `sections` that changed, `action` (`add`, `edit`, `remove`),
  the `connection` by its card id, `proof` (`session` today, `passkey` later), SHA-256 digests `before` (none on a new file) and `after`, and `agent`;
  never a value or any text of the file). `jig-core`'s `records.ts` builds and writes
  Pi's lines; its `callRecord` does not write `opKind`, `enforcedBy` or `agent`. [`packages/policy`](../policy/EGM.md) writes them
  when given and builds `DecisionRecord` lines; nothing in a plugin writes one.
- **`usage.ts`**: `UsageReport`, what `jig usage --format json` prints and `GET /api/usage` serves: a month's `total`, `byModel`, `byAgent`, `byTicket`, `byDay`, `bySession` (`UsageSession`), `unpricedModels` and what was skipped; each row is `UsageTotals`, whose `input` is only what was not cached (`input`, `cacheWrite`, `cacheRead` and `output` do not overlap), `UsageBy`.
- **`adapter.ts`**: `AgentAdapter` and what it is given and returns; `AgentSetupContext.profileDir` names the profile folder a setup targets (`--profile`, the configured folder, or the usual one).
- **`runs.ts`**: `TicketRef`, `ActorRef`, `RunRecord` (version 1: the daemon's `<stateDir>/runs/<runId>.json`, identities,
  times and numbers only; optional `wake { watchId, depth }` attributes a run started by a watch wake), `RunStatus`, `RunUsage`, `RunProcess`, `RunWake`; and four pure guards: `isTicketKey` (the workbench's
  ticket key shape, never with `..`), `canonicalTicketKey` (a tracker-shaped key in upper case), `ticketLockId` (the
  identity two runs may not share: case folded, tracker kept apart) and `isRunId` (a lower-case UUID). Every record line
  may carry `runId`.
- **`launcher.ts`**: `AgentLauncher`, `LaunchSpec`, `LaunchCommand`, `RunEvent`: the seam between the daemon, which
  owns runs and knows no agent, and one agent's launcher, which its caller hands in.

`ConnectorModule` and `AgentAdapter` are contracts only: nothing loads either.

## Invariants

- **No dependency of any kind** in `package.json`.
- **`src/` imports only its own files**, type imports included: no package, no Node module, nothing of Pi, MCP or `node:http`.
  Ambient types (`AbortSignal`, `NodeJS.ProcessEnv`) are allowed.
- **Types, plus minimal constants and guards.** At run time it exports `JIG_EVENTS`, `DETECTS`, `WORKBENCH_APPROVALS`,
  `WATCH_LIMITS`, `WATCH_PROTOCOL`, `MAX_WATCH_LINE_BYTES`, `isRefusal`, `isTicketKey`, `canonicalTicketKey`, `ticketLockId`, `isRunId` and `isWatchId`.
- **Type-erasable TypeScript** (no enums, namespaces or parameter properties): Node runs the source as it is.
- **The barrel is explicit**, never `export *`. A name added here does not join `jig-core`'s contract: that takes a line in
  `contract.ts` and in the pin in `surface.test.ts` so breaking changes stay explicit.
- **Shipped inside the root package.** The root `package.json` lists it in `workspaces` (as `packages/*`), in `dependencies` at this
  package's exact version, and in `bundledDependencies`. Change this version and that pin together, then update the lockfile.

## Side Effects

None.

## Verification

- Run: `npm run check` (the type contracts, among them each `@ts-expect-error` in the test).
- Run: `npm test` (includes `packages/protocol/test/protocol.test.ts`).
- Packaging: `node --import ./test/support/host.mjs --test test/package.test.ts`.
