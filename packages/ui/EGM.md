# packages/ui

## Overview

`@clawdbuilder/jig-ui`: Jig's local browser workbench. A plain `node:http` server on `127.0.0.1` serves the built page
(`web/dist`), a small JSON API and a live stream. It shows what a `UiSource` gives it and reads no file of Jig's itself
except a ticket's `.md` and `.txt` files, through the confined reader. Its page includes a read-only Operations view built
from the same loaded runs, tickets and approvals; that view adds no request, poll, route or control action. It changes nothing but one thing: given
`approvals`, it relays a person's answer to a question a gateway has asked (a passkey assertion for the gateway to
verify) by writing one file into a folder the gateway reads. It also passes on a person's request to test a saved
connection to the source, which reads one small thing from the outside system (it changes nothing there) and reports
what it found. It also passes on a person's request to start, stop or continue a run to the source's
`UiRunsController`, which asks the Jig daemon; the daemon owns the agents and the run files. The CLI's `jig ui` is
its one host today, and `jig serve` the other. Parent: [root](../../EGM.md).

## Interface

`src/index.ts` names every export:

- **`startUi(options): Promise<UiServer>`** (`server.ts`): listens on `127.0.0.1:<options.port>` (default 0, a port the
  system picks; a taken port rejects with `EADDRINUSE` before the approvals note is written, and never moves to another
  port), mints the first boot address, opens the browser when `open` is true (through `opener`, default
  `openBrowserUrl`). `UiServer`: `url`, `origin`, `port`, `opened`, `bootUrl()`, `listeners()`, `polling()`,
  `close()`. `UiOptions`: `source`, `open`, `opener`, `pollMs` (default 1500), `webRoot`, `port` (a whole number
  from 0 to 65535, else a `RangeError`), `now`, and `approvals?: { stateDir }` (without it the two approval routes
  answer 404 and nothing is written).
- **`UiSource`** (`types.ts`): `overview()`, `tickets()`, `ticketFile(key, name)`, `trace(query)`,
  `status({ refresh })`, `revision()`, the optional `runs?: UiRunsController` (the runs list and detail read the
  daemon's files; stop, reply, preview and start ask the daemon; its shapes are in `runs-types.ts`), the optional
  `testConnection?(id)` (tests one saved connection by the id of its
  card and gives a `UiConnectionTest`: `ok`, `summary`, `detail?`, `environment?`, `ms?`, `at`; it never rejects for what the
  connection does), and, to change connections, `connectionForm?(query)`, `previewConnection?(draft)`, `saveConnection?(token)`
  and `testConnectionDraft?(draft)` (the draft, form, review and save types are `UiConnection*` in `types.ts`: plain data, so
  the CLI imports them as types only); each may return a promise. `revision()` gives a fingerprint per section
  (`tickets`, `trace`, `status`, and optionally `runs` for a source with runs). The payload types (`UiOverview`, `UiTickets`, `UiTicket`, `UiTicketFile`,
  `UiTraceQuery`, `UiTrace`, `UiStatus`, `UiUpstream`, `UiPinState`, …) are plain JSON; the page imports them. The runs
  types live in `runs-types.ts` (re-exported by name from `types.ts` and `index.ts`): `UiRunState`, `UiRun`, `UiRunDetail`,
  `UiRuns`, `UiRunsControl`, `UiRunsController`, `UiRunRequest`, `UiRunPlan`, `UiRunPreview` and `UiRunResult`.
  `UiStatus.connections` (`UiConnections`:
  sections of rows of `UiSettingValue`, each with its origin and, for a secret reference, a `UiSecretState` found by
  looking, never by resolving, and `environments`, the defined `UiEnvironment`s with their kind and whether results are
  masked, which an older CLI does not send) is optional, so a CLI older than the page still works and the page says to update. A
  `UiTicket` carries `ticketStatus` when the workflow connector has stored one: the issue tracker's status `name` and
  `category` key, when they were read (`at`) and why the latest read failed (`error`). The server passes it on and decides
  nothing from it. A repository's test entry carries optional `outputLines`, and a scenario carries optional `source`,
  `heads`, `evidence` and `reason`, as the workflow connector recorded them.
- **`readConfinedTextFile(ticketsDir, key, name)`**, **`listTicketFiles(ticketsDir, key)`**, `isTicketKey`,
  `isTicketFileName`, `UiFileError`, `MAX_TICKET_FILE_BYTES` (512 KiB), `MAX_LISTED_FILES` (100) (`files.ts`).
- **`openBrowserUrl(url, options)`**, `browserCommand`, `safeSearchPath` (`opener.ts`). `UI_VERSION` (`version.ts`).

Routes (`server.ts`): `GET /` and the page's files (unknown extension-less paths get `index.html`);
`POST /api/session`; and, with a session, `GET /api/events`, `/api/meta`, `/api/overview`, `/api/tickets`,
`/api/ticket-file?key=&name=`, `/api/trace?days=&limit=&kind=&agent=&session=&q=&blocked=1`, `/api/usage?month=YYYY-MM` (the `UiUsage` report `jig usage --format json` prints, for the
month of the clock when none is named; 400 for a month that is not `YYYY-MM`, 404 when the source has no `usage`), `/api/status?refresh=1`,
`/api/approvals` (`{ questions, passkeys }`), `POST /api/approvals/answer` (202 `{ ok: true }`; 400, 401, 403, 404,
409, 413, 415), `POST /api/connections/test` (200 with the `UiConnectionTest`; 400, 401, 403, 404 when the source has
no `testConnection`, 409 while another test runs, 413, 415, 500), and, when the source has the methods,
`GET /api/connections/form?id=|connector=&environment=`, `POST /api/connections/preview`, `POST /api/connections/save` and
`POST /api/connections/test-draft` and `POST /api/connections/explain-git` (a git rule said in words while it is typed; the
source's `explainGitRule`; reads and writes nothing; 404 when the source has none) (`connections-api.ts`, one class,
`ConnectionsApi`, for all six connection routes; `git` is a kind the form routes accept, with no secrets and no test).
When the source has `runs`, `runs-api.ts` (`RunsApi`) adds `GET /api/runs`, `GET /api/runs/detail?id=`, and
`POST /api/agents/preview` (`{ agent, profile: "separate"|"usual", dir?, action? }`) and
`POST /api/agents/apply` (`{ token }`) are the setup routes (`setup-api.ts`, `SetupApi`): the agent name, profile choice
and optional folder (absolute or `~/`, only for a separate profile) or action are checked strictly, unknown fields
refused, and only the single-use token is sent to apply; preview answers a `UiSetupPreview` with `profileDir`, the
change list, `jigConfigChange` (with its `diff`) and a token when clean, and a controller refusal is its status with `{ error }`.
`GET /api/meta` reports `agentSetup` whether the source has a controller. When the source has
`runs`, `runs-api.ts` (`RunsApi`) adds `POST /api/runs/preview`, `/api/runs/start`, `/api/runs/stop` and `/api/runs/reply`:
the GETs read and change nothing;
preview checks a start and answers a `UiRunPreview` with a plan and a single-use token (it starts nothing), start takes
only `{ token }`, stop takes only `{ id }`, reply takes `{ id, message }`, and a refusal is `{ error }` with the status
the controller chose. The routes answer 404 when the source has no runs. Every POST goes through `guard.ts` in order:
the exact Origin, a bearer session, the source having the method, a JSON content type, then a body of the route's limit
(1 KiB for start or stop, 256 KiB for preview or reply). `GET /api/meta` also says which of them exist
(`connections: { edit, testDraft, explain }`, `runs: boolean`).

The rest: `auth.ts` (boot and session tokens), `guard.ts` (the shared order of exact Origin, bearer, available method,
JSON content type and limited body for POSTs), `events.ts` (the poll-driven stream, with an "approvals" section polled
about once a second and a `runs` section from the source's revision), `http.ts` (headers, JSON, static files),
**`approvals.ts`** (`Approvals`: `claim(origin)`, `release()`, `list()`, `revision()`, `answer(body)`; `checkAnswer`).
The page is in [web/](web/EGM.md).

### The approvals channel

A folder of files in `<stateDir>/approvals/`, mode 0700 (files 0600), shared with the gateways of that state folder:

- `workbench.json`: `{ version, pid, origin }`, written on listen by `claim` and removed by `release` on close.
  Gateways read it to know a workbench is open and which origin a passkey is for.
- `questions/<uuid>.json`: written by a gateway. `list()` shows a question only if it is well formed, its `gatewayPid`
  is alive, it has not expired, its passkey `origin` is this server's and `rpId` is `localhost`. At most 200 files
  are read and 50 questions shown. A `problem` in it is the gateway's last refusal.
- `answers/<uuid>.json`: written by `answer`, only for a question that is listed now and a choice it offers; a choice
  other than decline needs a passkey assertion with its fields in base64url and under fixed sizes. Written exclusively
  and atomically (temp file, then `linkSync`), so a second answer is a 409 and the first is kept.

Every file is read as hostile: `O_NOFOLLOW`, a regular file, `nlink === 1`, owned by this user, no group or other write,
size capped. The folders must be plain (not links) and private.

## Invariants

- **Imports**: its own files, `node:` modules, `@clawdbuilder/jig-protocol` (the `WORKBENCH_APPROVALS` names and the
  question types) and `@clawdbuilder/jig-policy` (`createPrivateFile`, `replacePrivateFile`, for the two files it
  writes). Never the gateway, the runtime, the CLI, a connector, MCP or Pi. **No runtime npm
  dependency**: React, Tailwind and `marked` are `web/`'s devDependencies, bundled into the committed `web/dist`.
- **Writes only an approval answer, what the source's `saveConnection` writes, what the source's setup controller applies,
  and what the source's `runs` controller asks the daemon to change.** No route runs a program, loads a connector or opens
  a file here: the test routes only call the source's `testConnection` and `testConnectionDraft`, the save route only gives
  the source a token, the setup routes only call the source's `agentSetup` controller (which reviews, then applies the CLI's
  setup and saves `jig.json`), and the runs routes only call the source's controller (which asks the daemon; the workbench
  itself writes no run file). The only non-GET routes are `POST /api/session`, `POST /api/approvals/answer`,
  `POST /api/connections/{test,preview,save,test-draft,explain-git}`, `POST /api/agents/{preview,apply}` and, when the
  source has runs, `POST /api/runs/{preview,start,stop,reply}`; any other method on a POST path is `405` with
  `Allow: POST`, and on every other path `405` with `Allow: GET`, a CORS preflight included. No response sets a cookie or an
  `Access-Control-*` header.
- **Starting an agent takes a review and its token.** `POST /api/runs/preview` checks the request's shape (ticket key,
  folder starting with `/` or `~/`, a non-blank message of at most 32 KiB, no unknown fields) and passes it to the
  controller, which checks the folder and profile and gives a plan plus a token bound to exactly that ticket, checkout,
  message and profile for five minutes, at most eight pending. `POST /api/runs/start` carries only `{ token }` and checks
  its shape (one non-empty string of at most 200 characters); the controller spends it on first use, rechecks the profile,
  and asks the daemon. A refusal is the controller's `{ ok: false, status, message }`, answered as that status with
  `{ error }`; a controller that throws is a generic 500 that says nothing from below.
- **Setting up or removing an agent takes a review and its token.** Preview checks the Origin, bearer, a source with
  setup, JSON content type and a body up to 16 KiB: exactly `{ agent, profile, dir?, action? }` (profile `separate` or
  `usual`, dir only for separate and at most 4096 plain characters, action `install` or `remove`). The controller checks
  the folder (absolute or `~/`, outside config and state, plain and this user's), edits `jig.json` text and plans the
  adapter setup; a refusal is a 200 with `problems`, and a clean plan with changes carries a single-use five-minute token.
  Apply checks the Origin, bearer, source, type and a 1 KiB body that is exactly `{ token }` (a non-empty string up to 200
  characters); a controller refusal is its status with `{ error }`, and a controller that throws is a generic 500 that
  says nothing from below.
- **The test route** needs, in this order: the exact page Origin (403), the bearer (401), a source with `testConnection`
  (404), a JSON content type (415), a body of at most 1 KiB (413), a body that is `{ id }` with an id of the shape a
  card has, `/^[a-z][a-z0-9-]{0,31}(:[A-Za-z0-9_.-]{1,64})?$/` (400), and no other test running (409). The source is
  never asked about another id. One test runs at a time, whatever the page. A source that throws is a generic 500.
- **The other connection routes** (preview, save, draft test; the form is a GET) take the same guards in the same order: the
  exact page Origin, the bearer, a source with the method (404), a JSON content type, a body of at most 16 KiB for a draft or
  1 KiB for a save, and a body of the right shape (a save is exactly `{ token }`, the token a string of at most 200
  characters). A draft is passed on as it came; the source checks it. The draft test and the saved test share the one
  "a test is running" lock (409). A preview or a save that the source answers with a refusal is a 200 with its
  problems, not an error: only a bad request is a 4xx, and a source that throws is a generic 500 with no text from below.
- **The answer route** needs, in this order: the exact page Origin (403), the bearer (401), approvals configured (404),
  a JSON content type (415), a body of at most 64 KiB (413), then a body that is exactly an `{ id, choice, assertion? }`
  (400) for a question listed now (404) that is not already answered (409). The workbench never judges an assertion:
  the gateway verifies it, and refuses a bad one by writing `problem` back into the question.
- **No header blocks the passkey.** No response sets a `Permissions-Policy` that withholds `publickey-credentials-get`.
- **Presence.** `claim` runs after the socket listens (a failure closes the server and throws); `close()` calls
  `release` first, and `jig ui` runs it on Ctrl+C, SIGTERM and SIGHUP.
- **Exact Host** `localhost:<port>` on every request; **exact Origin** `http://localhost:<port>` and a JSON body on
  `POST /api/session`; **`Authorization: Bearer <session>`** on every `/api/*` GET, `/api/events` included.
- **Tokens**: 32 random bytes, base64url. A boot token works once and for five minutes (at most 8 live); it travels
  only in the address's fragment. Sessions (at most 32) live as long as the server and are stored as SHA-256 digests.
- **Security headers on every response**, refusals included: the CSP in `http.ts` (`script-src 'self'`,
  `connect-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'none'`), `nosniff`,
  `no-referrer`, `no-store`, `X-Frame-Options: DENY`.
- **The poll runs only while a page listens.** The first stream starts a `setInterval` (unref'd) that reads
  `revision()`, and, with approvals, a second one (about a second) that reads `Approvals.revision()`; a change in a
  source's `runs` fingerprint (stamped from the run records, summaries, daemon state and socket) sends an `update` naming
  `runs`. The last stream to close stops both, and `close()` ends every stream. No `fs.watch`.
- **The confined reader** opens with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, `lstat`s each folder on the way, and needs
  `fstat`: a regular file, `nlink === 1`, at most 512 KiB, valid UTF-8; and `realpath` inside the real ticket folder
  with the same device and inode as the opened file. The server checks the key and name before the source sees them.
- **A source's own error never reaches the page**: it is a generic 500. A `UiFileError`'s message is shown.
- **Named exports only**, never `export *`.

## Side effects

- While `startUi` runs: a listening socket on `127.0.0.1` and the given port, else a random one. `close()` ends it.
- With `open: true`: one detached process of the platform's opener (`open`, `xdg-open`, `cmd.exe /c start`), never a
  shell, with `PATH` cut to absolute folders outside the agent's working folders.
- Reads: `web/dist`; files in a ticket's folder through `readConfinedTextFile`; and, with approvals, `approvals/` and
  `review/passkeys.json` (only to count the passkeys) in the state folder.
- Writes: nothing, except with approvals `approvals/workbench.json` (while it runs) and `approvals/answers/<uuid>.json`
  (one per answered question), created with the folders private (0700 and 0600).

## Verification

- `node --test packages/ui/test/*.test.ts` (server security, the approvals channel and its routes, the connection test
  and explain routes, the confined reader, the `web/dist` parity check)
- `npm --prefix packages/ui/web run check` and `npm --prefix packages/ui/web test`
- `node --test packages/cli/test/ui.test.ts` (`jig ui` end to end, and its module audit)
