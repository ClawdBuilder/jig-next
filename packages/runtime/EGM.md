# packages/runtime

## Overview

`@clawdbuilder/jig-runtime`: the stateful, agent-agnostic half of Jig. It resolves secrets, masks and caps results, runs
programs, sends HTTP, serves preview pages and runs one tool call from judgement to record. It sits on
[`packages/protocol`](../protocol/EGM.md) and [`packages/policy`](../policy/EGM.md). Parent: [root](../../EGM.md).

`jig-core` does not use this package yet and still has its own copy of this logic (secrets, mask, HTTP and kit, relay and
transports, exec and its git guard, section defaults, preview, gates), so a fix there has to land in both places until
`jig-core` calls this package.

## Interface

One entry point, `src/index.ts`, which names every export.

- **The container**: `createRuntime(options)` (`runtime.ts`; shapes in `runtime-types.ts`). Options: `cwd` (required),
  `configDir`, `fallbackConfigDirs`, `stateDir`, `env`, `home`, `connectors`, `agentName`, `sessionId`, `now`, `hasUI`,
  `sandbox`, `watches`, `askApproval`, `closeGraceMs`. It gives `api`, `config`, `configFile`, `stateDir`, `sessionId`, `tools`,
  `redactor`, `masker`, `previews`, `registerConnector`, `assess`, `executeCall`, `watches`, `watchOwner`, `watchKinds`, `watchProblems`,
  `watchValidate`, `watchPoll` and `stop`. `stop()` runs once (a second
  call gives the same promise): it closes the preview pages and calls `close()` of every connector that registered whole,
  waiting for them at most `CLOSE_GRACE_MS` (5 s); a `close` that throws or never ends stops nothing else.
- **One call**: `executeCall` (`execute.ts`) is look up, judge (`judge.ts`: policy, then gates), ask (`approval.ts`), run,
  clean (`results.ts`: redact, mask, cap) and record (`call-record.ts`).
- **A call a tool makes** (`nested.ts`): `withCalls(api, state, parent, run)` gives the API a running tool is handed a
  `calls.run({ tool, input }, signal)`, which takes the call through `executeCall` as a call of its own (a new id, the
  parent's `parentToolCallId`, the same folder) and answers with a `NestedCallResult` and never throws for a refusal. Its
  `origin` is derived from the parent tool's name (`ORIGIN_OF_TOOL`), carried by an internal link that `ExecuteRequest`
  cannot hold; the tool's input is never read for it. The same tool as one up the chain, or a chain over 3 deep, is
  refused. The runtime's own `api` has no `calls`.
- **A person's test of a saved connection** (`probe.ts`): `runtime.probe(connector, target)` runs the registered connector's
  `probe` as a read of its tool (action `probe`, the environment the probe names, origin `person`), judged like any call
  but with no screen, so a question becomes a refusal. It runs with a signal that ends after `probeTimeoutMs` (default
  `PROBE_TIMEOUT_MS`, 20 s) and a probe that ignores it is cut anyway; what it says is cleaned (redacted, masked for a masking
  or unknown environment) and capped at 500 characters; one record line is written. It never rejects: a connector with no
  probe, a refusal, a timeout and a probe that throws each give `{ ok: false, summary, ms }`.
- **Watches** (`watches.ts`): `RuntimeOptions.watches` is the host's `WatchBackend`, or a `WatchBackendFor` that makes it from
  this runtime's `{ stateDir, configDir }`, so that it judges by the same `jig.json`; `runtime.watches` is what came of it, and
  `runtime.watchOwner()` the labels a watch started now would get. `jig.watches.start` reads `kind`, `spec`,
  `timeoutMinutes` and `stallMinutes` and nothing else of what a plugin gives, checks their shape, and adds the labels itself: the
  session, the ticket (`setTicket`, else `JIG_TICKET`), the run (`JIG_RUN_ID`) and the agent. With no backend `start` rejects and
  the rest find nothing. `runtime.watchKinds()` lists the kinds that can be run; `runtime.watchProblems()` has a line for each
  that cannot (no `tool`, `parseSpec` or `environment`, or a name that is taken: the first one keeps it). A connector that does
  not register whole leaves no kind.
- **One poll of a watch** (`watch-poll.ts`, `watch-clean.ts`), for the program that outlives the session. `watchValidate` checks
  a watch before it is kept, and `watchPoll` checks the same again and polls once; both answer in the shapes of the protocol's
  `watch-poll.ts` and never reject. The kind's `parseSpec` reads the spec, its `environment` names where the poll reads, and the
  rules and gates judge a read there by the kind's tool (action `watch`, origin `agent`, no screen): a rule that asks refuses.
  A poll has `watchPollTimeoutMs` (default 60 s) and is cut when it ignores its signal. `pause: true` (`unknown-kind`, `invalid`,
  `denied`, `locked`) says a person must act first; `locked` is a `SecretError` with that code anywhere in the causes of what
  the poll threw, so a connector that wraps an error keeps its `cause`.
- **A host that asks between two calls** (the gateway): `assess` judges and, for `ask`, builds the question and its
  digest; it runs and records nothing. `executeCall` then takes `hasUI`, `answered` (the digest, the preview shown, the
  decision) or `refusal` (the host's own reason, recorded like any other).
- **`askApproval(request, signal)`** answers `allow`, `allow-session`, `decline`, `dismissed` or `expired`, as the word or as
  `{ decision }`. Only the two `allow` words run the call.
- **Configuration**: `policy-store.ts` (files plus what connectors add, and the relays; a company's `locks` that a
  person's file breaks come back as problems there too), `sections.ts` and
  `section-defaults.ts` (a connector's section of `jig.json`; `sandbox` is a policy key, never a section).
  `RuntimeOptions.sectionOverrides` puts a section in place of the one the files give, for one runtime that is never
  saved (the draft test of the workbench, through `jig-gateway --probe`); a name that is a policy key (`isPolicyKey`) is refused. `jig-api.ts`
  builds the runtime's own `JigApi`: `api.sandbox.run` checks its options (a timeout of 1 ms to 2 hours, `writableRoots`
  only absolute paths without NUL) before the provider sees them, and `api.sandbox.register` lets a host hand in its
  provider after the runtime is made.
- **Secrets**: `createSecrets` (`secrets.ts`, `secret-refs.ts`, `secret-backends.ts`).
- **Masking and capping**: `createMasker` (`mask/`), `capResult`, `cleanupSpills` (`cap.ts`). JSON inside text is masked by
  its field rules; JSON that cannot be read is withheld, and the string that holds it becomes `[removed:unparseable]`.
  Text is read as JSON as it is, or else once more with the space characters JSON does not allow between tokens (a
  no-break space, a byte order mark, an ideographic space) turned into ASCII spaces; characters inside a string are never
  touched. `readsAsJson(text)` answers whether the masker reads a piece of text that way, so a connector that cuts text
  judges it as the masker will (the logs connector's `clip.ts`).
- **Passkeys** (`passkey/`): WebAuthn on `node:crypto` and nothing else. `verifyAssertion` and `verifyRegistration`
  (`webauthn.ts`), a strict CBOR reader (`cbor.ts`), `PasskeyStore` over `<stateDir>/review/passkeys.json` and
  `passkeysFile(stateDir)`, the one place that path is named (`store.ts`), and `ChallengeBook` (`challenges.ts`). The review
  connector and the gateway's workbench questions both trust that registry and no other; the runtime itself never calls it.
- **Programs**: `execRun`, `execGit` (`exec.ts`), `resolveProgram` (`exec-resolve.ts`), `git-config-guard.ts` (the list of dangerous settings and `refusalFromList` are the policy package's, re-exported).
- **Network**: `createHttp` (`http.ts`, `http-auth.ts`, `http-wire.ts`, `oauth.ts`), `createSignIn`, `createTransports`,
  `createTunnels`, the relay (`relay.ts`, `transports-section.ts`).
- **Preview pages**: `createPreviewServer` (`preview-server.ts`, `preview-html.ts`). `open()` gives
  `{ url, waitForAnswer(signal?), cancel(), close() }`.

## Invariants

- **Imports**: its own files, the protocol, the policy engine, `marked` and `node:` modules (`boundaries.test.ts`). **Zero
  Pi, zero MCP**, no plugin.
- **Zero `globalThis`.** Nothing is published; two runtimes in one process share no state.
- **Explicit folders and environment.** A runtime writes records, spill files and the mask key to its `stateDir` and hands
  its `env` to policy, secrets and programs. `mask/` and `cap.ts` never read the environment. `process.env` is only the
  default when a caller gives none.
- **Cold import stays lean.** `node:http` is imported when the first preview page opens, `marked` when Markdown is first
  rendered (`preview-server.test.ts` checks both).
- **Fail closed.** A call that cannot be judged or asked about does not run. A result that cannot be redacted or masked is
  withheld. A record holds no arguments or output; its error line is redacted and always masked.
- **The origin cannot be forged.** Only `nested.ts` (from the tool that is running) and `probe.ts` (`person`, for a test a host
  asks for by connector name) set one; the request type, a tool's input and a nested request's extra fields cannot. A session allow and the question's digest are kept apart by origin.
  A nested call that would ask goes to `askApproval` as the workflow's, and with no screen is refused `no-screen`.
- **The tool runs on what was judged**: the input is cloned before judging, and the asker gets copies.
- **An `answered` yes runs only the same question** (tool, input, folder, classification, gate reason); anything but a
  yes never runs, even when the call would no longer ask. `refusal` never runs. Neither lifts a deny.
- **A page takes one answer**, only with this server's `Origin` and the page's own CSRF token, within its time to live
  (5 minutes by default), on `127.0.0.1` with a matching `Host`.
- **A page with buttons sends `Referrer-Policy: same-origin`**; a view-only page sends `no-referrer`. Under `no-referrer` a
  browser posts a form with `Origin: null`, so no click would pass.
- **The page address is a capability, not proof of a person.** A local program that has it can read the token and forge the
  `Origin`. A host must keep it out of tool results, records and logs, and may offer the buttons only where the agent's
  shell can neither reach the host's loopback nor learn the address. The runtime cannot check that.
  [AGENTS.md](../../AGENTS.md) and [Approvals](../../docs/approvals.md) do not allow such an endpoint in the Pi plugins.
- **Nothing a poll says leaves uncleaned**: its summary, details, links, title, error and string facts are redacted, masked
  where the environment masks (also while that is not known), and cut. A text that cannot be cleaned is withheld; the watch
  goes on. A link is kept only when it is https, holds no login and needed no cleaning. A cut never leaves a frame open
  (`cutFramed`). The `state` is the exception: it is the kind's own, for the next poll, and a host keeps it private.
- **A poll is recorded when it ends the watch or is refused**, not each time, with the watch's session, ticket and run and
  this runtime's agent name.
- **A plugin cannot say who a watch belongs to**, nor with what origin it is judged: neither is read from what it gives.
- **Not here**: where watches are kept and when they are polled (the host's backend), company profiles, onboarding and status lines.
- **A relay does not leak its address.** A relay failure or health answer names the transport and what to do next; it never repeats the relay's address or token.

## Side effects

Writes under `stateDir` (`records/`, `spill/`, `mask/`), private to the user. `PasskeyStore` writes `review/passkeys.json` (0600, in
a folder of 0700, through a rename) only when a caller adds a key, removes one or records a use. Starts the programs the secret backends,
connectors and git need, without a shell. Sends HTTP only when asked. Listens on `127.0.0.1` once a preview page is opened,
until `stop()`.

## Verification

- Run: `npm run test:engine` (with no Pi loaded; includes `packages/*/test/*.test.ts`)
- Run: `node --import ./test/support/host.mjs --test plugins/jig-core/test/boundaries.test.ts`
- Run: `npm run check`
