# @clawdbuilder/jig-ui

Jig's local browser workbench, started by `jig ui`. It shows, for whichever coding agent you use:

- **Tickets**: the active tickets, their workflow stage, the holds in force, the bound repositories (tests, review,
  pull request, checks) and scenarios, and the ticket folder's `.md` and `.txt` files rendered as text.
- **Trace**: Jig's records, live, with filters and counts (calls, decisions, blocked, errors, p50 and p95 durations).
- **Plugins & Agents**: connectors, upstream MCP servers and their pins, skills, agents and `jig doctor`'s lines.

It is **read-only**. It writes nothing, starts nothing and runs no connector. A change is shown as a CLI command
(`jig pin <name> --accept`, `jig skills sync`, `jig setup <agent>`) for the person to run in their own terminal.

## Use

```bash
jig ui              # starts the server and opens the browser
jig ui --no-open    # prints the address only
```

The command runs until Ctrl+C. The address it prints, `http://localhost:<port>/#t=<token>`, works once and for five
minutes.

## How the page is kept to you

Any local program, the agent's shell included, can reach a port on `127.0.0.1`. So:

- The server listens on `127.0.0.1` and a port the system picks, and answers only a `Host` of exactly
  `localhost:<port>`, which defeats DNS rebinding.
- **No cookie is set.** A cookie for `localhost` would be sent to every local port. The browser is opened with a
  one-time token in the address's fragment, which never leaves the browser. The page wipes it from the address at
  once and swaps it, with `POST /api/session` from its own origin, for a session token kept in that tab's
  `sessionStorage` and sent as `Authorization: Bearer`. The live stream is read with `fetch`, so it carries the
  header too.
- `POST /api/session` is the one route that is not a `GET`; it needs the exact `Origin` of the page and a JSON body.
  Every other method is `405`, a cross-origin preflight included. No response carries a CORS header.
- Every response sends a strict Content-Security-Policy (`script-src 'self'`, `connect-src 'self'`,
  `frame-ancestors 'none'`, …), `nosniff`, `no-referrer` and `no-store`.
- Ticket files are written by the agent, so they are hostile input. A file is shown only when its name is plain, no
  folder on the way is a link, it opens with `O_NOFOLLOW`, it is a regular file with one link (`nlink === 1`, which
  refuses a hard link to a file elsewhere), it is at most 512 KiB of UTF-8, and its real path is inside the ticket's
  folder. Markdown is turned into React elements from `marked`'s tokens: raw HTML is shown as text, only
  `http:`, `https:` and `mailto:` links work, and no image is loaded.
- The page shows only what the agent can already read: Jig's records, the workflow state and the settings. There is no
  route that changes anything.

## For another host

`startUi({ source })` takes any `UiSource`: `overview`, `tickets`, `ticketFile`, `trace`, `status` and
`revision`. `jig ui` gives one built from the CLI's readers. See [EGM.md](EGM.md).

## Development

```bash
npm --prefix packages/ui/web ci
npm --prefix packages/ui/web run check   # types
npm --prefix packages/ui/web test        # the Markdown renderer, the stream parser, formatting
npm --prefix packages/ui/web run build   # rewrites web/dist and web/build.json, both committed
node --test packages/ui/test/*.test.ts
```
