# Jig workbench

Open `jig-v2 ui` to review a ticket, read its files and see which changes need your approval.
The browser connects to a local server. Each view uses the information available from its host.

![A developer can inspect the ticket plan, current run, test evidence and pending pull request in one view.](../../docs/assets/workbench-approval.png)

## Find the next decision

On **ORDERS-12**, opening a pull request and merging it are separate decisions.
Read the planned change, inspect the pending request, then check the timeline for missing evidence.
Use [Review](../../connectors/review/README.md) to comment on a diff and sign off on a commit.

[![Operations groups approvals, missing checks, documents and the active run under the ticket.](../../docs/assets/workbench-operations.png)](../../docs/assets/workbench-operations.png)

**Operations** is a read-only summary. Follow the ticket, document or run link to work on it.
The view summarizes recorded state and can show stale data. It cannot see arbitrary terminal sessions.
The host must provide runs for this view to appear.

## Other views

- **Inbox** collects pending approvals and reviews. **Board** groups tickets by workflow stage.
- **Usage** shows recorded tokens and costs.

- **Tickets**: the active tickets, their workflow stage, the holds in force, the bound repositories (tests, review,
  pull request, checks) and scenarios, and the ticket folder's `.md` and `.txt` files rendered as text.
- **Runs**: the agents the daemon started, newest first, and each ticket's runs. A run's page shows its state, how it
  ended, profile, usage and refused calls, its last words and errors as text, Stop while it runs and Reply once it ended
  (with a warning when its conversation is out of the prompt cache). **Start a run** asks for the ticket, checkout (with
  folders used before as quick picks) and optional first message, then reviews the agent, checkout, profile and what will
  happen before **Start**; the review's single-use token is what starts it. With no daemon, the list and detail still read
  the files and the controls show the commands to copy (`jig-v2 daemon start`, `jig-v2 work`, `jig-v2 runs stop`, `jig-v2 runs resume`).
- **Activity**: Jig's records, live, with filters and counts (calls, decisions, blocked, errors, p50 and p95 durations).
- **Connections**: every section of `jig.json` that a connector reads, as rows of values with where each came from
  (the company's file, yours, or yours over the company's) and, for each secret reference, whether it is there. A
  reference is only looked at (`env:` in the server's environment, `pass:` and `file:` by whether the file exists,
  `cmd:` by whether it is declared) and never resolved, so no `gpg` PIN prompt, Keychain dialog or command runs.
- **Plugins & Agents**: connectors, upstream MCP servers and their pins, skills, agents and `jig-v2 doctor`'s lines. A
  detected Claude Code, Pi or OpenCode agent has **Set up** (or **Update setup** and **Remove setup** once set up)
  where the host offers setup (Codex keeps its `jig-v2 setup codex` command): it
  asks for a separate Jig profile (recommended, with an editable folder such as `~/.claude-jig`, `~/.pi/jig-next-agent`
  or `~/.config/opencode-jig`) or the agent's usual profile, shows the exact changes and the `jig.json` diff, then
  applies or removes them after review. After a separate setup it shows the one sign-in command and a short command to
  start that profile by hand.

A saved Jira, Mongo or log-store connection has a **Test connection** button on its page. It asks the connection one
small question that only reads (who is signed in, a ping and a list of collections, a count of the last minute's log
lines), through the same sign-in and route an agent's call would use, and shows what it found. Jig judges it as a read
and records it as a call by a person. The server only passes the request to its source (`POST /api/connections/test`,
one at a time); `jig-v2 ui` runs it in `jig-gateway --probe`, a short-lived program that ends with the answer.

A Jira site, a Mongo environment's connection or the log store can be **added, changed and removed** from the page:
"Add connection" on the overview, "Edit" on a connection's page (see [Changing connections](#changing-connections)).

The server itself starts nothing and runs no connector. It writes three things: your answer to an agent's approval question
([Approvals](#approvals)), when its source can, a reviewed change to your own `jig.json` (a connection edit or an agent
setup/removal), and, through its source, the agent's own setup files after a reviewed choice. It also passes a person's
request to start, stop or reply to a run to its source (`runs`, `POST /api/runs/{preview,start,stop,reply}`), which asks
the Jig daemon; the daemon owns the agents and run files. Any other change is shown as a CLI command (`jig-v2 pin <name>
--accept`, `jig-v2 skills sync`) for the person to run in their own terminal.

## Use

```bash
jig-v2 ui              # starts the server and opens the browser
jig-v2 ui --no-open    # prints the address only
```

The command runs until Ctrl+C. The address it prints, `http://localhost:<port>/#t=<token>`, works once and for five
minutes.

## Approvals

While `jig-v2 ui` runs, it writes `<state>/approvals/workbench.json` to say where it is, and removes the file when it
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

## Changing connections

The page only asks; the source does the work, so `packages/ui` loads no connector. A source that has the optional methods
below gets the routes, and `/api/meta` says so (`connections: { edit, testDraft }`); one that lacks them gets a 404 and the
page shows no control.

- `GET /api/connections/form?id=<card>` or `?connector=<kind>`: the person's own values, the company's, what is locked, the
  environments and the secret backends that are on. A credential that holds a value is never in it: it is `{ "keep": true }`.
- `POST /api/connections/preview` with `{ draft }`: what the draft would change, as a diff of your own `jig.json` with every
  credential hidden, the warnings and the problems. Writes nothing. A single-use token comes back only when there is no problem.
- `POST /api/connections/save` with `{ token }`: writes what that preview showed, if the file is still what it was. Nothing
  but the token goes in, so nothing but what was shown is written. The old file is copied to `<state>/settings-history/` first.
- `POST /api/connections/test-draft` with `{ draft }`: tests a draft that is not saved, as `POST /api/connections/test` tests a
  saved connection. Nothing is written. One test runs at a time, a saved one or a draft.

## Setting up agents

Where the host has the controller (`/api/meta` says `agentSetup`), a detected agent on the Plugins page can be set up or
removed from the page:

- `POST /api/agents/preview` with `{ agent, profile: "separate" | "usual", dir?, action? }`: `profileDir`, the
  change list `jig-v2 setup <agent> --dry-run --json` gives, `jigConfigChange` (key `agents.<agent>.configDir`, its diff)
  and a single-use five-minute token bound to that plan. Writes nothing. `dir` is the separate profile's folder (absolute or
  `~/`, outside Jig's config and state folders, not a link or another user's); `action: "remove"` reviews taking out
  what setup recorded.
- `POST /api/agents/apply` with `{ token }`: runs the same setup or removal the CLI uses and saves the `jig.json` change
  through the settings save path (history copy in `<state>/settings-history`, a `settings` record, digest checks),
  refusing if anything changed since the review. A new separate folder is created 0700, and switching or removing never
  deletes an old profile folder.
- `/api/meta` has `agentSetup` as `true` when the host can do this. A host without the controller
  answers 404 and the row keeps the command to copy (`jig-v2 setup <agent>`).

A secret is never accepted as a value: a credential field takes a reference (`pass:`, `env:`, `keychain:`, `op://`, `cmd:`,
`file:`), and an address with a user or password is refused. What the company locks (`locks` in a file `jig.json` extends) has
no control. See [the design](../../docs/designs/connections-in-the-workbench.md), including what protects a save and what it
does not: anyone who holds the page's session can save.

## How the page is kept to you

Any local program, the agent's shell included, can reach a port on `127.0.0.1`. So:

- The server listens on `127.0.0.1` and a port the system picks, and answers only a `Host` of exactly
  `localhost:<port>`, which defeats DNS rebinding.
- **No cookie is set.** A cookie for `localhost` would be sent to every local port. The browser is opened with a
  one-time token in the address's fragment, which never leaves the browser. The page wipes it from the address at
  once and swaps it, with `POST /api/session` from its own origin, for a session token kept in that tab's
  `sessionStorage` and sent as `Authorization: Bearer`. The live stream is read with `fetch`, so it carries the
  header too.
- `POST /api/session`, `POST /api/approvals/answer`, `POST /api/connections/{test,preview,save,test-draft,explain-git}`,
  `POST /api/agents/{preview,apply}` and the runs routes are the only routes that are not a `GET`. All need the exact `Origin` of the page and a JSON body. The answer also needs the session, at
  most 64 KiB, a question that waits and a choice it offers, and it is written only if that question has no answer yet. A
  connection route needs the session too, checked after the `Origin` and before the source, the content type or the body: a
  test or a save takes at most 1 KiB, a draft 16 KiB. Every other method is `405`, a cross-origin preflight included. No
  response carries a CORS header.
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
`revision`, and optionally `runs`, `testConnection`, `connectionForm`, `previewConnection`, `saveConnection`,
`testConnectionDraft`, `explainGitRule` and `agentSetup` (setup preview and apply). `approvals: { stateDir }` turns on approvals. `jig-v2 ui` gives a source built
from the CLI's readers, and its state folder. See [EGM.md](EGM.md).

## Development

```bash
npm --prefix packages/ui/web ci
npm --prefix packages/ui/web run check   # types
npm --prefix packages/ui/web test        # the Markdown renderer, the stream parser, formatting
npm --prefix packages/ui/web run build   # rewrites web/dist and web/build.json, both committed
node --test packages/ui/test/*.test.ts
```

[Jig guides](../../docs/README.md) · [Project home](../../README.md)
