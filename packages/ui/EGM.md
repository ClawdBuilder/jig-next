# packages/ui

## Overview

`@clawdbuilder/jig-ui`: Jig's local, read-only browser workbench. A plain `node:http` server on `127.0.0.1` serves the
built page (`web/dist`), a small GET-only JSON API and a live stream. Everything it shows comes from a `UiSource` it is
given; it reads no file of Jig's itself except a ticket's `.md` and `.txt` files, through the confined reader. The CLI's
`jig ui` is its one host today. Parent: [root](../../EGM.md).

## Interface

`src/index.ts` names every export:

- **`startUi(options): Promise<UiServer>`** (`server.ts`): listens on `127.0.0.1:0`, mints the first boot address, opens
  the browser when `open` is true (through `opener`, default `openBrowserUrl`). `UiServer`: `url`, `origin`, `port`,
  `opened`, `bootUrl()`, `listeners()`, `polling()`, `close()`. `UiOptions`: `source`, `open`, `opener`, `pollMs`
  (default 1500), `webRoot`, `now`.
- **`UiSource`** (`types.ts`): `overview()`, `tickets()`, `ticketFile(key, name)`, `trace(query)`,
  `status({ refresh })`, `revision()`; each may return a promise. `revision()` gives a fingerprint per section
  (`tickets`, `trace`, `status`). The payload types (`UiOverview`, `UiTickets`, `UiTicket`, `UiTicketFile`,
  `UiTraceQuery`, `UiTrace`, `UiStatus`, `UiUpstream`, `UiPinState`, …) are plain JSON; the page imports them.
- **`readConfinedTextFile(ticketsDir, key, name)`**, **`listTicketFiles(ticketsDir, key)`**, `isTicketKey`,
  `isTicketFileName`, `UiFileError`, `MAX_TICKET_FILE_BYTES` (512 KiB), `MAX_LISTED_FILES` (100) (`files.ts`).
- **`openBrowserUrl(url, options)`**, `browserCommand`, `safeSearchPath` (`opener.ts`). `UI_VERSION` (`version.ts`).

Routes (`server.ts`): `GET /` and the page's files (unknown extension-less paths get `index.html`);
`POST /api/session`; and, with a session, `GET /api/events`, `/api/meta`, `/api/overview`, `/api/tickets`,
`/api/ticket-file?key=&name=`, `/api/trace?days=&limit=&kind=&agent=&session=&q=&blocked=1`, `/api/status?refresh=1`.

The rest: `auth.ts` (boot and session tokens), `events.ts` (the poll-driven stream), `http.ts` (headers, JSON, static
files). The page is in [web/](web/EGM.md).

## Invariants

- **Imports**: its own files, `node:` modules and `@clawdbuilder/jig-protocol` (types). `@clawdbuilder/jig-policy` is
  allowed and not used today. Never the gateway, the runtime, the CLI, a connector, MCP or Pi. **No runtime npm
  dependency**: React, Tailwind and `marked` are `web/`'s devDependencies, bundled into the committed `web/dist`.
- **Read-only.** No route writes, runs a program or loads a connector. `POST /api/session` is the only non-GET route;
  every other method is `405` with `Allow: GET`, a CORS preflight included. No response sets a cookie or an
  `Access-Control-*` header.
- **Exact Host** `localhost:<port>` on every request; **exact Origin** `http://localhost:<port>` and a JSON body on
  `POST /api/session`; **`Authorization: Bearer <session>`** on every `/api/*` GET, `/api/events` included.
- **Tokens**: 32 random bytes, base64url. A boot token works once and for five minutes (at most 8 live); it travels
  only in the address's fragment. Sessions (at most 32) live as long as the server and are stored as SHA-256 digests.
- **Security headers on every response**, refusals included: the CSP in `http.ts` (`script-src 'self'`,
  `connect-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'none'`), `nosniff`,
  `no-referrer`, `no-store`, `X-Frame-Options: DENY`.
- **The poll runs only while a page listens.** The first stream starts a `setInterval` (unref'd) that reads
  `revision()`; the last one to close stops it, and `close()` ends every stream. No `fs.watch`.
- **The confined reader** opens with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, `lstat`s each folder on the way, and needs
  `fstat`: a regular file, `nlink === 1`, at most 512 KiB, valid UTF-8; and `realpath` inside the real ticket folder
  with the same device and inode as the opened file. The server checks the key and name before the source sees them.
- **A source's own error never reaches the page**: it is a generic 500. A `UiFileError`'s message is shown.
- **Named exports only**, never `export *`.

## Side effects

- While `startUi` runs: a listening socket on `127.0.0.1` and a random port. `close()` ends it.
- With `open: true`: one detached process of the platform's opener (`open`, `xdg-open`, `cmd.exe /c start`), never a
  shell, with `PATH` cut to absolute folders outside the agent's working folders.
- Reads: `web/dist` and, through `readConfinedTextFile`, files in a ticket's folder. Writes nothing.

## Verification

- `node --test packages/ui/test/*.test.ts` (server security, the confined reader, the `web/dist` parity check)
- `npm --prefix packages/ui/web run check` and `npm --prefix packages/ui/web test`
- `node --test packages/cli/test/ui.test.ts` (`jig ui` end to end, and its module audit)
