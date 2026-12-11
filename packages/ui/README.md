# @clawdbuilder/jig-ui

Jig's local browser workbench, started by `jig ui`. It shows, for whichever coding agent you use:

- **Tickets**: the active tickets, their workflow stage, the holds in force, the bound repositories (tests, review,
  pull request, checks) and scenarios, and the ticket folder's `.md` and `.txt` files rendered as text.
- **Trace**: Jig's records, live, with filters and counts (calls, decisions, blocked, errors, p50 and p95 durations).
- **Connections**: every section of `jig.json` that a connector reads, as rows of values with where each came from
  (the company's file, yours, or yours over the company's) and, for each secret reference, whether it is there. A
  reference is only looked at (`env:` in the server's environment, `pass:` and `file:` by whether the file exists,
  `cmd:` by whether it is declared) and never resolved, so no `gpg` PIN prompt, Keychain dialog or command runs.
- **Plugins & Agents**: connectors, upstream MCP servers and their pins, skills, agents and `jig doctor`'s lines.

A saved Jira, Mongo or log-store connection has a **Test connection** button on its page. It asks the connection one
small question that only reads (who is signed in, a ping and a list of collections, a count of the last minute's log
lines), through the same sign-in and route an agent's call would use, and shows what it found. Jig judges it as a read
and records it as a call by a person. The server only passes the request to its source (`POST /api/connections/test`,
one at a time); `jig ui` runs it in `jig-gateway --probe`, a short-lived program that ends with the answer.

The server itself starts nothing and runs no connector. The one thing it writes is your answer to an agent's approval
question ([Approvals](#approvals)). Any other change is shown as a CLI command (`jig pin <name> --accept`, `jig skills sync`,
`jig setup <agent>`) for the person to run in their own terminal.

## Use

```bash
jig ui              # starts the server and opens the browser
jig ui --no-open    # prints the address only
```

The command runs until Ctrl+C. The address it prints, `http://localhost:<port>/#t=<token>`, works once and for five
minutes.

## Approvals

While `jig ui` runs, it writes `<state>/approvals/workbench.json` to say where it is, and removes the file when it
stops (Ctrl+C, SIGTERM or SIGHUP). An agent's gateway that needs your yes then sends its question here instead of the
agent's form, if a passkey is registered:

- The question waits in the Inbox under "Approvals and reviews", and on its ticket under "Waiting for you", with the
  whole preview. The Inbox count and the tab's title count it.
- "Go ahead" and "Allow for this session" ask your device for your passkey (Windows Hello, Touch ID, a PIN). "Don't"
  needs none.
- The page sends the answer to `POST /api/approvals/answer`, and the server writes it to `<state>/approvals/answers/`.
  The gateway verifies the passkey itself, and the question leaves the Inbox once the gateway has its answer.
- With no passkey registered, the Inbox says so, and agents ask in their terminal. One is registered from a review page.

See [Approvals](../../docs/approvals.md#the-workbench).

## How the page is kept to you

Any local program, the agent's shell included, can reach a port on `127.0.0.1`. So:

- The server listens on `127.0.0.1` and a port the system picks, and answers only a `Host` of exactly
  `localhost:<port>`, which defeats DNS rebinding.
- **No cookie is set.** A cookie for `localhost` would be sent to every local port. The browser is opened with a
  one-time token in the address's fragment, which never leaves the browser. The page wipes it from the address at
  once and swaps it, with `POST /api/session` from its own origin, for a session token kept in that tab's
  `sessionStorage` and sent as `Authorization: Bearer`. The live stream is read with `fetch`, so it carries the
  header too.
- `POST /api/session` and `POST /api/approvals/answer` are the only routes that are not a `GET`. Both need the exact
  `Origin` of the page and a JSON body. The answer also needs the session, at most 64 KiB, a question that waits and a
  choice it offers, and it is written only if that question has no answer yet. Every other method is `405`, a
  cross-origin preflight included. No response carries a CORS header.
- Every response sends a strict Content-Security-Policy (`script-src 'self'`, `connect-src 'self'`,
  `frame-ancestors 'none'`, …), `nosniff`, `no-referrer` and `no-store`.
- Ticket files are written by the agent, so they are hostile input. A file is shown only when its name is plain, no
  folder on the way is a link, it opens with `O_NOFOLLOW`, it is a regular file with one link (`nlink === 1`, which
  refuses a hard link to a file elsewhere), it is at most 512 KiB of UTF-8, and its real path is inside the ticket's
  folder. Markdown is turned into React elements from `marked`'s tokens: raw HTML is shown as text, only
  `http:`, `https:` and `mailto:` links work, and no image is loaded.
- The page shows only what the agent can already read: Jig's records, the workflow state and the settings. An answer
  it writes approves nothing by itself: a yes carries a passkey signature over a challenge the gateway made, and the
  gateway checks it. The files in `<state>/approvals/` are private (0600), and Jig guards the folder from the agent's
  file tools. No header withholds `publickey-credentials-get`, which the passkey needs.

## For another host

`startUi({ source })` takes any `UiSource`: `overview`, `tickets`, `ticketFile`, `trace`, `status` and
`revision`. `approvals: { stateDir }` turns on approvals. `jig ui` gives a source built from the CLI's readers, and
its state folder. See [EGM.md](EGM.md).

## Development

```bash
npm --prefix packages/ui/web ci
npm --prefix packages/ui/web run check   # types
npm --prefix packages/ui/web test        # the Markdown renderer, the stream parser, formatting
npm --prefix packages/ui/web run build   # rewrites web/dist and web/build.json, both committed
node --test packages/ui/test/*.test.ts
```
