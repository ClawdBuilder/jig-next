# connectors/review

## Overview

`@clawdbuilder/jig-review`: the `review` tool, which shows the agent's change to the person in a page on a local server,
hands their line comments to the agent round by round, and records an approval only from the person's passkey (WebAuthn),
as a `ConnectorModule` that any host of [`packages/runtime`](../../packages/runtime/EGM.md) can register. It knows no
agent. See [README](README.md) for how a review goes and its security model. Parent: [root](../../EGM.md).

## Interface

`src/index.ts` names every export.

- `createReviewConnector(options?)`: the connector (`name` `review`, `version` `REVIEW_VERSION`, tool `review`, section
  `review` with `validateReviewSection`, `skillsDir` `skills/`). `options`: `opener` (a test's stand-in for the browser
  opener), `heartbeatMs` (default 15 s), `pageGoneMs` (default 60 s), `now`. `register(api)` makes that runtime's review
  session and guards `<stateDir>/review` with `config.addProtectedPaths({ guarded })`. A second runtime is refused.
- `REVIEW_VERSION`, `validateReviewSection`, `browserCommand`, `openBrowserUrl`, `ACTION_NAMES`, `TOOL_NAME`, and the
  record types the page shares (`ReviewRecord` and the rest, from `types.ts`).
- **Actions** (`usesFolder: true`, so the gateway adds `dir`; `sequential`): `status` (local read); `start`, `resolve`,
  `close` (local writes to this connector's files and page); `passkey` (local write, `always: "ask"`, preview shows the
  fingerprint, `execute` refuses unless `call.seen` is that exact change).
- **Section** `review`: `openBrowser` (default true).

## Layout

- The tool: `connector.ts`, `tool.ts` (classify, preview, execute), `schema.ts` (input, `checkParams`), `actions.ts`,
  `format.ts` (every text the agent reads), `config.ts`.
- The review: `session.ts` (the open review, rounds, the wait, approval bookkeeping and the event), `scope.ts` (which
  repositories, scope and path), `git.ts` (diffs through `jig.exec.git`), `store.ts` (private files), `types.ts`.
- The page: `server.ts` (routes, the request guard, SSE), `http.ts` (headers, JSON, cookie, static files),
  `opener.ts` (the browser), `approval.ts` (passkey approval and passkey changes). The passkey code (CBOR, challenges, the
  passkey store and WebAuthn on `node:crypto`) lives in [`packages/runtime`](../../packages/runtime/EGM.md) `passkey/`, and
  this connector imports it from `@clawdbuilder/jig-runtime`; the gateway's workbench questions use the same registry.
- `web/`: the page's own private package (React, Vite), built to `web/dist/`, which is committed. See
  [web/EGM.md](web/EGM.md).

## Invariants

- **Imports**: its own files, `@clawdbuilder/jig-{protocol,policy,runtime}` and `node:` modules. No Pi, no MCP, no other
  connector (`@clawdbuilder/jig-workflow` is a devDependency for the round-trip test only). No npm dependency of its own:
  HTTP is `node:http`, WebAuthn is `node:crypto`. The hook bundle never takes this package on.
- **Nothing the agent sends approves.** No action, parameter, cookie or route marks a review approved. Only
  `approveWithPasskey` does, after `verifyAssertion` checked a signature by a registered key over a fresh one-time
  challenge that was issued for this review and the diff hash the page showed, and the review still holds that hash.
  "Approve without a passkey" only sets `pageApprovedAt` and tells the agent to finish in the agent session
  (`workflow review`). A passkey is added or removed only through the `passkey` action, which always asks.
- **The address never leaves the opener.** The page's address, port, boot token and cookie are never in a tool result,
  a progress line, a record or a log. The boot token is one-time and good for five minutes; it is swapped for an
  `HttpOnly; SameSite=Strict` cookie named per port (`jig_review_<port>`).
- **The server guard**: 127.0.0.1 and an ephemeral port only; Host must be `localhost:<port>` or `127.0.0.1:<port>`;
  the cookie on every request (constant-time compare); an `Origin` of this server on every write (a write without one is
  refused); bodies over 1 MiB refused; the security headers (CSP `default-src 'self'`, `nosniff`, `no-referrer`,
  `no-store`) on every answer, refusals included; only files under the built page are served.
- **A branch approval vouches for a commit only when it can**: `covered` holds a repository's HEAD of the round only if,
  at approval, the diff collected again is still the one approved, HEAD has not moved, and no tracked change sits beside
  the commits. A `staged` or `unstaged` review vouches for none.
- **Private files**: `<stateDir>/review/` (`reviews/<id>.json`, `settings.json`, `passkeys.json`) is written 0600 in 0700
  folders through a rename, and guarded from the agent's file tools. A `passkeys.json` that is a link, writable by
  others, too big or malformed is not trusted and not written over.
- **No handle outlives a review**: the server and every timer are `unref`ed; `close` stops the server, ends the event
  streams and turns down a waiting passkey change; a cancelled `start` stops waiting at once and keeps the review.
- **Static assets** resolve from `../web/dist` beside the sources and from `./review-web` beside the bundled gateway.

## Side effects

When the agent answers a comment or starts a new round of the same review, the server sends a
`review-updated` event to open tabs. The page reads the saved review again without opening another tab.

Listens on 127.0.0.1 while a review is open; starts the platform's browser opener (`xdg-open`, `open`, `cmd /c start`, or
`cmd.exe /c start` on WSL) with no shell and a `PATH` that leaves out the call's folder; runs git through
`jig.exec.git`; reads `<stateDir>/workflows/<TICKET>/workflow.json` for a ticket's repositories; writes
`<stateDir>/review/`; emits `JIG_EVENTS.reviewApproved` on `jig.events` after a passkey approval; sets the session's
ticket (`setTicket`) when a call names one.

## Verification

- Run: `node --test connectors/review/test/*.test.ts` (real git, a real local server, the software authenticator in
  `packages/runtime/test/authenticator.ts`; no browser). The passkey code's own tests are in `packages/runtime/test`.
- Page: `npm --prefix connectors/review/web ci && npm --prefix connectors/review/web test`, and `run build` after a change
  under `web/src`
- Run: `npm run check`, `npm run check:claude`
- Not run by any test: a real browser and a real platform authenticator (Windows Hello, Touch ID, a security key).
