# Changelog

Every change that matters to someone using Jig is written here. Versions follow [Semantic Versioning](https://semver.org/).

## Unreleased

### Workbench 0.1.0

- Install `@clawdbuilder/jig` once for Claude Code, Codex, OpenCode and Pi. The executable is `jig`.
  Preview an agent's setup with `jig setup <agent> --dry-run`. The workbench and CLI use the same command names.
- Pi loads the bundled extension from disk. Claude Code loads the local marketplace after a restart.
  Keep Jig installed while these profiles use it. See [setup and removal](docs/getting-started.md).
- The Workbench version starts at `0.1.0`. The earlier Pi-only npm package reached `0.5.11`.
  After publication, use `npm install -g @clawdbuilder/jig@latest` to switch. Use a separate Pi profile
  or remove the legacy Pi entry before setting up the new extension.

The entries below describe earlier development builds and retain their original command names.

## Development build 0.3.0 — 2026-12-18

### Review and guides

- Keep the review tab open after asking about a changed line. When the agent starts the next round,
  the page now shows the new diff and review status without a manual refresh.
- Follow a [missing receipt investigation](docs/privacy.md#try-it-offline) with masked email addresses,
  [ask a question on the diff](connectors/review/README.md#ask-about-a-changed-line) and
  [share approved tools across a team](docs/company-extensions.md#one-policy-across-laptops).
  The illustrated guides and workbench use the new Jig logo.

### Command line

- Help groups related commands and gives examples using the installed `jig-v2` command for each topic.
  Status and diagnostics group related checks.
  Tables keep numbers aligned and switch to labeled records on narrow terminals. Redirected output stays plain.
  Use `NO_COLOR=1` for an unstyled terminal. JSON, JSON Lines and OpenTelemetry keep their existing formats.

### Operations

- Open **Operations** in the workbench to see which tickets have active runs, need a decision or have recorded
  checks. Select a ticket, document or run to inspect it. Back restores your filters. The existing ticket reader,
  Git diff and approval controls remain available.

### Workbench: set up agents from the page

- The Plugins page sets up detected Claude Code, Pi and OpenCode agents from the workbench when the host offers it
  (`/api/meta` says `agentSetup`). Each detected agent gets **Set up**, or **Update setup** and **Remove setup** once a setup
  is recorded; hosts without the controller, undetected agents and Codex keep the command to copy. A row's control opens an
  in-place panel asking once which profile Jig sets up: **A separate Jig profile (recommended)**, with an editable
  folder (Claude Code `~/.claude-jig`, Pi `~/.pi/jig-next-agent`, OpenCode `~/.config/opencode-jig`), or **My usual
  profile** (the folder the agent uses today). **Review** shows the exact changes and the `jig.json` diff, then **Set
  up** or **Remove** applies it. After setting up a separate profile the page shows the sign-in step once with the exact
  command to copy (such as `CLAUDE_CONFIG_DIR=~/.claude-jig claude` then `/login`, or the Pi/OpenCode equivalent) and a
  short command to start that profile by hand; it never edits shell rc files.
- The choice is saved as `agents.<agent>.configDir` in `jig.json`, now read and validated for all three profile agents.
  The new routes `POST /api/agents/preview` (`{ agent, profile: "separate"|"usual", dir?, action? }`) and
  `POST /api/agents/apply` (`{ token }`) follow the workbench's write rules (exact Origin, bearer session, strict
  size-capped JSON, POST only). Preview writes nothing and returns `profileDir`, the change list
  `jig setup --dry-run --json` gives, `jigConfigChange` with the `jig.json` diff and a single-use five-minute token bound
  to that plan. Apply runs the same setup or removal function the CLI uses first, then saves `jig.json` through the
  settings save path (history copy in `<state>/settings-history`, a `settings` record, digest checks); it refuses if
  `jig.json` or a target file changed since the review, or if the token expired or was used. A failed adapter leaves
  `jig.json` unchanged; a failed `jig.json` save after the adapter ran says what was applied in the folder and how to
  finish. Profile folders must be absolute or `~/`, outside the config and state folders, plain and owned by the person;
  a new separate folder is created 0700.
- `jig setup <agent>` gains `--profile <dir>` (absolute or `~/`) targeting a profile folder; with no flag it uses
  `agents.<agent>.configDir` when set, else the agent's usual folder. `--dry-run --json` reports the target folder as
  `profileDir`. `jig doctor`, the workbench status and the adapters' setup and doctor use the configured folder when set,
  and the Plugins row shows which profile the folder is in plain words. A person can switch profiles later; switching
  never deletes the old profile. Codex keeps its own route: `jig setup codex` writes the marked `[mcp_servers.jig]` block
  in `CODEX_HOME/config.toml`, and `jig run codex` or `--codex-home` selects its home; it has no `--profile` choice.
- `jig setup pi` does not rewrite a Pi package pin you already set (for example an older version of
  `npm:@clawdbuilder/jig-pi`); `jig doctor` warns while the listed version differs, and you edit or remove that
  `packages` entry yourself.

### Workflow and workbench

- A slow status refresh preserves stage changes, recorded evidence and holds written while it was waiting.
- A stage may list `models`: 1 to 20 patterns such as `claude-sonnet-*`, refused when empty, invalid, duplicated or on
  the last stage. Under `jig run`'s host model proxy a request for a model or a fallback outside the current stage's list
  gets HTTP 400 before anything reaches the upstream, and the stage is read again on every request. Without the proxy
  `jig run` warns that the limits are not enforced.
- The workbench keeps each test result's `outputLines`, each scenario's `source`, recorded `heads`, `evidence` and
  `reason`, and a pull request check's `skipped` count, so skipped checks show apart from passes and agent-reported
  scenarios keep their provenance. Older workflow state files still read.
- Tickets show the active run and who acts next. Stop a run or resume a saved conversation directly from the ticket.
  The Inbox badge counts questions you can answer. Holds and prior blocks remain visible.

### Optional connectors

- Build a separate gateway with `node scripts/build-claude-plugin.mjs --minimal`. It starts with only the Jig tool
  and loads configured providers. See [company extensions](docs/company-extensions.md) for local MCP examples.

- Build the read-only logs connector as a private, standalone [package](connectors/logs/README.md#trying-the-separate-package)
  for the minimal gateway. The full distributions still include it.

### Platform checks

- Run `npm run check:wsl2` in a WSL2 distribution to check Windows interop isolation, the sandbox, daemon recovery
  and the packed Pi extension. See [Platforms and tests](CONTRIBUTING.md#platforms-and-tests) for prerequisites.
- macOS CI now checks daemon recovery and the packed Pi extension alongside the sandbox and service files.

### Universal outer sandbox Phase 5A: foundations

- **Git discovery and audit fixes** (`@clawdbuilder/jig-sandbox`): recursive bounded repository, bare-repo and worktree
  discovery (up to depth six, skipping `node_modules` and non-git dot-directories while entering `.git/worktrees` and
  `.worktrees`), so multi-repo parent folders such as `~/dev/acme` with `worktrees/ABC-123/orders-api` are discovered and
  guarded. Legitimate new worktree `.git` pointer files (`gitdir:` under a known `<commonDir>/worktrees/`) are no longer
  quarantined by `git worktree add`; hooks, `config`, `config.worktree` and `info/attributes` planted in worktree gitdirs
  are quarantined. Worktree sessions guard the main checkout's `<commonDir>/HEAD` and `<commonDir>/index` read-only while
  keeping commits in the worktree working. `sandbox.allowWrite` roots now get the same git guards and floor checks.
  `.git` roots no longer pick up `RUNS_LATER` absent-guard noise. `DOCKER_HOST`, `CONTAINER_HOST` and `TESTCONTAINERS_*`
  are scrubbed from sandbox environments.
- **One-shot host MCP socket and bridge:** `startMcpSocket` creates a private `0700` per-session dir with a `0600` Unix
  socket, closes the listener and unlinks the host path on the first accept, and pipes the accepted connection to a host
  child program or test handler. `jig-mcp-bridge` (`--socket` or `JIG_MCP_SOCKET`) bridges stdio to it without writing
  anything but bridged bytes to stdout. Stale `jig-s-*` session dirs are swept on start.
- **Outer session supervisor:** `@clawdbuilder/jig-sandbox/session` (`runOuterSession`) probes fail-closed, computes
  rules, splits host service env from a clean sandbox env, starts the filtered proxy and one-shot MCP gateway when asked,
  runs an arbitrary argv inside bwrap/Seatbelt, gates interactive Linux sessions on `legacy_tiocsti == 0` (dropping
  `--new-session` only then and forwarding signals to bwrap's `child-pid`), writes and removes an optional `0600` host
  attestation marker outside writable roots, audits at start and exit, and cleans up session dirs/children. The Linux and
  Seatbelt builders accept `argv`, `mcpSocket`, `newSession` and validated extra writable/read-only binds; the Seatbelt
  profile allows the MCP Unix socket before secret-socket denials.
- **CLI build:** `dist/jig-session.mjs` and `dist/jig-mcp-bridge.mjs` are bundled beside `jig.mjs` as standalone entry
  points; the CLI's light startup closure and existing commands are unchanged. Tests cover the git/audit rules, the
  one-shot socket/bridge, real bwrap escape/socket/session behavior, Seatbelt profile syntax and the packed checks.

### Daemon Phase 4B: desktop notifications, watch wake and `ops.watch.auto`

- **Desktop notifications** (`daemon.notifications.enabled`, off by default): watch endings (`passed`, `failed`,
  `timed-out`, `error`; never `stopped`), pauses (`locked`, `denied`, `errors`, `invalid`, `unknown-kind`, `child`), a
  single stalled notice, and run endings (`completed`/`failed`; never `stopped`). Linux uses `notify-send` only outside
  WSL and with a desktop (`DISPLAY`, `WAYLAND_DISPLAY` or `DBUS_SESSION_BUS_ADDRESS`), macOS uses `/usr/bin/osascript`
  with argv (never interpolation); both use a minimal environment and a safe `PATH`, coalesce bursts and cap the rate.
  Text is title + outcome/code only, sanitized and capped (never summary/details/links/prompt/secrets); WSL and Windows
  do nothing. A Linux login service omits display/bus variables, so notifications need a daemon started in the desktop
  session; `jig doctor` warns when enabled without a usable desktop.
- **Watch wake** (`daemon.watches.wake`, off by default): when a watch ends with an allowed outcome (`passed`, `failed`,
  `timed-out` by default), the daemon may resume the completed run that started it if it has an agent session, matching
  attributed ticket/agent labels and `maxDepth` 3; active/failed/stopped runs and busy tickets/refused preflights are
  skipped/refused, never queued or retried. Wake state (`pending`, `waking`, `woken`, `skipped`, `refused`, `failed`) is
  persisted on `watch.json` and events; a daemon restart marks leftover `waking` as `skipped (interrupted)` and never
  double-wakes. The wake prompt frames the watch result as untrusted data with a fresh random tag and instructions to
  verify via `jig` `watch_show`; `jig watches show`, the `jig` tool and `jig runs show` display it. The control protocol
  remains version 3.
- **`ops.watch.auto`** now works and defaults **false** (`connectors/ops`): after a successful `deploy run`/`rollback`
  with a known version or a `ci rerun`/`trigger` whose reply names the run, pipeline or build, it starts a watch. It is
  fail-soft (no daemon, policy refusal, capacity, session-only `KUBECONFIG` or unkeepable `ops.passEnv` leaves the write
  successful and appends a note), follows `jig.watches.start` so policy judges every watch, and does not follow `git
  push`.
- **Docs and skill:** `jig doctor` reports invalid `daemon.notifications`/`daemon.watches.wake`, pending/interrupted
  wakes and notification desktop caveats; help, protocol/daemon/ops EGMs and the ops skill are updated; the Claude Code
  `jig` skill now documents all three git-forge tools (`git` fetch/push outside the sandbox, `pr`, `release`).

### The daemon at login: `jig daemon install` and `uninstall`

- `jig daemon install [--port <n>] [--no-start] [--dry-run] [--yes] [--json]` installs and enables an opt-in login
  service: a `systemd --user` unit at `~/.config/systemd/user/jig-daemon.service` on Linux (honouring an absolute
  `XDG_CONFIG_HOME`) or a launchd agent at `~/Library/LaunchAgents/io.github.clawdbuilder.jig-daemon.plist` on macOS.
  `jig daemon uninstall` stops/disables or boots it out and removes Jig's marked file and wants link. Both show the whole
  rendered file and manager commands first, confirm like `jig setup` (exit 2 without a terminal, `--yes` skips), write
  nothing without a yes, and `--dry-run` reads files only and spawns nothing. Root, Windows/unsupported systems, foreign
  files, symlinks/masked units, drop-ins, an open standalone `jig ui`, and a starting or non-answering daemon are refused.
- Install stops a running manual daemon cleanly over its socket before writing (unless `--no-start`), creates
  `<state>/daemon`, verifies `FragmentPath`/`DropInPaths`, enables, restarts, waits ready and rolls the file back with
  `daemon-reload` if a step fails. `--no-start` enables only. `loginctl enable-linger` is never enabled: logout stops the
  user manager and the daemon. A custom `XDG_CONFIG_HOME` unit is not yet covered by agent-write protection; install
  warns.
- The unit declares `KillMode=process`, `OOMPolicy=continue`, `StartLimitIntervalSec=300`, `StartLimitBurst=5`,
  `Restart=on-failure`, `RestartSec=5`, `RestartPreventExitStatus=78`, `UMask=0077`; stopping the service does not kill
  detached `jig work` agent runs. The plist sets `RunAtLoad`, `KeepAlive.SuccessfulExit=false`, `AbandonProcessGroup`,
  `Umask=63`, empty loader variables and a separate 0600 `<state>/daemon/service.log` truncated at install.
- `jig serve --service` is the manager's command: scrubbed environment, `<state>/daemon` as `startCwd`, SIGHUP ignored,
  no banner, and exit 78 on Linux (0 on macOS after logging) for permanent refusals (`config`, `socket-path`, `port`,
  `folder`, `port-in-use`, `workbench-open`, `running`, `not-answering`, `unsupported`), 1 for transient failures/crashes
  and 0 for a clean stop.
- The service environment is a durable allow-list (`JIG_CONFIG_DIR`, `JIG_STATE_DIR`, filtered `PATH`,
  `PASSWORD_STORE_DIR`, `GNUPGHOME`, absolute `XDG_*`, `LANG`/`LC_*` on macOS only); session screen/bus/WSL values,
  `JIG_TICKET`, tokens and arbitrary variables are never written. Install requires an installed
  `@clawdbuilder/jig-cli` package (not a checkout, `npm link`, npx, dlx or bunx cache). Values are escaped by three
  systemd escapers or XML and control characters are refused.
- Once a matching Jig-marked service is installed for this config/state, `jig daemon start` and `restart` delegate to
  systemd/launchd (`reset-failed` + start/restart; `kickstart [-k]`, bootstrapping if unloaded). A `--port` flag, a
  different unit entry or an unreachable manager is refused (reinstall with `jig daemon install --port`); another
  config/state folder falls back to a manual start with a note. `jig daemon stop` stays on the socket (exit 0 prevents a
  restart).
- `jig status` and `jig daemon status` always carry `autostart: null | { manager, file, enabled, matchesThisConfig }` and
  one text line when installed. `jig doctor` checks the service file from files only: missing node/entry, changed
  node/entry, re-rendered bytes differing, drop-ins, missing `<state>/daemon`, another config/state folder, disabled
  state and not-running info; version mismatch on a daemon whose unit runs another entry now says `jig daemon install`.
- CI's macOS job runs the service-file tests (including `plutil -lint`). Live launchd bootstrap/bootout still awaits one
  manual install/stop/uninstall check on a Mac; treat macOS as unverified until then.

### Watches: the daemon waits so that your agent does not

- The daemon keeps watches and polls each one until it ends, is stopped or gives up: at most 16 that have not ended
  (`daemon.watches.maxActive`), 8 for one ticket (`maxPerTicket`), 4 polled at once (`maxConcurrentPolls`). One that ended is
  kept 14 days (`retentionDays`). They go on after a restart of the daemon.
- The connectors that poll run in a program of their own, `jig-gateway --watch`, never in the daemon. Every poll is judged by
  your rules as a read of an agent with no one to ask, and what it finds is redacted and masked before it is kept.
- A watch whose polls fail three times in a row is paused, and at once when a rule refuses the poll or the secret store is
  locked. No passphrase window ever opens from the background.
- `jig watches` lists them (`--open`, `--ticket <KEY>`), `jig watches show <id>` tells how one goes or ended, and `stop` and
  `resume` ask the daemon. `list` and `show` read files and need no daemon. `jig status` counts the watches, and `jig doctor`
  names each paused one with its reason and what to run.
- `ci watch` starts one from the agent: `until` a run has finished, one `check`, job or stage passed, or a pull request is
  `merged` or `approved`. `runtime watch` waits until a version runs. Both give an id at once, take `timeoutMinutes` and
  `stallMinutes`, and need a running daemon that reads the same `jig.json`. They work in Claude Code, OpenCode and Pi.
- The `jig` tool has `watches`, `watch_show`, `watch_stop` and `watch_resume`, for the watches of the agent's own session and
  ticket. Nothing wakes an agent when a watch ends; the tools and the `ops` skill tell it to look.
- `runtime watch` is refused when the cluster is named only by the session's `KUBECONFIG`: add `kubeconfig` to the catalog. The
  values of `ops.passEnv` are kept with the watch for its polls.
- An agent's shell that runs `jig watches` asks a person first, since that command shows and changes every session's watches.
- The control protocol is version 3: run `jig daemon restart` after the update.

### Usage: what your agents cost

- `jig usage` adds up a UTC month (this one by default) per model, agent, session, day or ticket (`--month YYYY-MM`,
  `--by model|agent|session|day|ticket`, `--agent`, `--session`, `--format table|json`). Input that was not cached, cache write,
  cache read and output are separate columns, with the total, the cache hit share (cache read over the whole prompt) and the cost.
  The default view is the month's total, by model, by agent and the ten dearest sessions. A model with no price adds its tokens
  and no cost, is marked `*` and is named. Only the month's day files are read.
- Every agent records its model messages as `turn` records as it works, set up by the usual `jig setup`:
  - **Claude Code**: the plugin's new `Stop`, `SubagentStop` and `SessionEnd` hooks read the session's transcript and its
    subagents' from where the last read stopped, once for each message, with the cost from Jig's price table. They print nothing,
    never block and exit 0 whatever they find. Where each transcript was read to is kept in `<state folder>/usage/claude-code/`.
  - **OpenCode**: the plugin counts each model step from OpenCode's own event stream, with OpenCode's cost (else the price table).
    A version of OpenCode without that stream is not counted.
  - **Pi**: each turn names `agent: "pi"`, with Pi's cost, else the price table.
- `jig usage import claude-code [--claude-config-dir <dir>] [--since YYYY-MM-DD] [--yes]` counts the transcripts under a Claude
  Code profile that the hook has not seen (default: `CLAUDE_CONFIG_DIR`, else `~/.claude`). It shows what it would add per month
  and asks first, unless `--yes`. It shares the hook's state, so nothing is counted twice, and it leaves a session that is still
  going to its hook. (`--config-dir` is the folder of `jig.json`, so the profile flag is `--claude-config-dir`, as in `jig work`.)
- `usage.prices` in `jig.json` adds a model's price or replaces a default, in dollars per million tokens (`input`, `output`,
  `cacheRead`, `cacheWrite`, `cacheWrite1h`). Jig's table covers the Claude models, with the long-prompt tier of Haiku. Entries are
  validated and a wrong one is left out; `jig doctor` names it ([Configuration](docs/configuration.md#usage-prices)).
- The workbench has a **Usage** page and `GET /api/usage?month=YYYY-MM`, behind the same session as every other read. The page has
  a month picker, the totals, and tables by model, agent, ticket and session with the cached and not cached columns and the cost.
  The route returns exactly what `jig usage --format json` prints.
- Records: `turn` lines name their agent (`pi`, `claude-code`, `opencode`) and may carry `cacheWrite1h`, `costFrom` (`agent` or
  `prices`), `priced: false` (the cost 0 means not known), `messageId`, `subagent` and `runTotal`. The daemon's one line for a whole
  run is marked `runTotal` and left out of `jig usage` once the run's session has a line for each message.
- A transcript holds a little less than what Claude Code's own cost total adds up (a few calls, such as a session's title, are not
  written to it), so the figure is a close count and not an invoice. Budgets are not part of this.

### Workbench: runs in the page

- The workbench has a **Runs** view (in the sidebar, with a count of the runs going now) and each ticket shows its own runs
  with **Start a run**. The list is newest first with the ticket, state, checkout, agent, start and end times and cost; a
  run's page shows its facts (state, how it ended and the daemon's code, profile, usage, refused calls, what it continues,
  and its last words and errors as plain text). Stop is offered while it runs; Reply once it has ended, with a warning when
  its conversation is older than the agent's prompt cache and a note when it cannot be continued at all.
- Starting asks for the ticket, the checkout (with folders used before as quick picks) and an optional first message, then
  shows a **Review**: the agent, ticket, real checkout, the Claude Code profile and where it came from, and what will happen
  (it runs headless in the background, may edit the checkout, and every question is answered no by Jig's rules). Only its
  **Start** button starts: the review gives a single-use five-minute token bound to exactly what was shown, the server
  spends it on first use, and a changed profile or a daemon refusal ends the review and returns to the form with the reason.
  `jig work` and the workbench ask the daemon through the same start function. The workbench never reads the shell's
  `CLAUDE_CONFIG_DIR`.
- The list and a run's page still read the daemon's files with no daemon running; the controls then show why they cannot be
  used and the commands to copy (`jig daemon start`, `jig work <TICKET> --repo <path>`, `jig runs stop`, `jig runs resume`)
  instead. Starting, stopping and replying need a daemon that reads the same `jig.json` and speaks this protocol.
- New routes behind the page's session: `GET /api/runs`, `GET /api/runs/detail?id=`, `POST /api/runs/preview`,
  `/api/runs/start`, `/api/runs/stop` and `/api/runs/reply`, guarded like the connection writes (exact Origin, bearer
  session, JSON body of limited size, strict shapes; the start token alone starts anything). `/api/meta` says whether the
  host has runs, and the live stream reloads the `runs` section when a run record, summary or the daemon's state or socket
  changes.
- The status bar now says agents work under Jig's rules: the page starts agents too, so they no longer only run in your
  terminal.

### Fixed

- The MCP socket supervisor clears its 500 ms shutdown grace timer when the gateway exits early, so closing a quick
  gateway does not wait out the timer; a stalled gateway is still sent SIGKILL after the grace period.
- Relay, Jira and log store failures now name the failing layer and one next step: a missing or refused relay token, a
  relay that is down, a timeout or lost connection, Jira 401/403/404/5xx or an unreachable read, and a timed-out log
  store probe. Messages never repeat a token or relay address, and a write whose outcome is unknown is still sent once.
- `jig daemon stop` no longer waits for a client that has its reply and does not close its side of the connection.
- "Test connection" in `jig ui` (`jig-gateway --probe`) loads the connectors your `connectors` section names, as the gateway does.
  Before, a connection that goes through a company's transport or sign-in service always failed its test, and a company's gates
  and mask fields did not apply to it. A test request cannot name a connector to load: only the settings files can.
- Masking withheld a whole text as `[removed:unparseable]` when it held a JSON body whose indentation was made of
  no-break spaces, as copied from a web page (a Jira description with example requests, say). The masker now reads
  JSON with no-break spaces and the other space characters JSON does not allow (U+00A0, U+2000 to U+200A, U+202F,
  U+3000, U+FEFF and a few more) between its tokens as if they were ordinary spaces, and masks it by its field rules. A
  space inside a string is data and is left as it is, and JSON that is wrong in any other way (a missing comma or quote,
  a cut-off body) is still withheld. Cutting a log message for a hit line applies the same reading.

## Development build 0.2.0-beta.2 — 2026-12-14

### The daemon

- `jig serve` runs the Jig daemon for a state folder, and `jig daemon start | stop | restart | status` runs it in the
  background. It keeps the workbench up, so `jig ui` opens it at once and approval questions always have a page to wait
  in. It is controlled over a socket in the state folder that only you can open, never over the network. Its workbench
  port is one the system picks unless you set `--port` or `daemon.port`, and a port in use is an error.
- The daemon removes spill files older than `daemon.maintenance.spillDays` (14), approval files no one will read and
  a gone workbench's note, once at start and then hourly. Records are deleted only when `daemon.maintenance.recordDays`
  is set.
- `jig ui` attaches to a running daemon of the same settings and version and ends, printing the full address only with
  `--print` or `--json`; `--standalone` starts a workbench of its own. `jig status` and `jig doctor` report the
  daemon, and `doctor` warns when it runs another version.
- An agent's shell that runs `jig` or `jig-v2` with `serve`, `daemon` or `ui` now asks a person first, and so does
  `work`, `runs stop` and `runs resume`.

### Runs: agents the daemon starts

- `jig work <TICKET> --repo <path>` has the daemon start Claude Code on a ticket, headless, in a checkout, and waits
  until it shows it runs governed. The agent keeps going after the command and after the daemon; a new daemon watches
  it again. One run per ticket and per checkout, and at most `daemon.runs.maxConcurrent` (1) at a time.
- Claude Code runs with only your user settings (never the checkout's `.claude/settings.json` hooks or `.mcp.json`
  servers), Jig's plugin, hooks and sandbox pinned on, edits allowed, and every question answered no: Jig's asks are
  refused with `no-screen`. The daemon refuses to start it when the profile does not have Jig set up as `jig doctor`
  wants it or managed settings turn hooks off, and stops it when its first line does not show it governed.
- Which Claude Code profile a run uses: `--claude-config-dir`, else `agents.claude-code.configDir` in `jig.json`, else
  `CLAUDE_CONFIG_DIR`, else `~/.claude`; `jig work` prints it. `agents.claude-code.command` names the `claude` program,
  and `agents.claude-code.env` a few provider and proxy variables, as plain values.
- `jig runs` lists the runs; `jig runs show` shows one with the agent's last words and errors (redacted); `jig runs
  stop` stops one; `jig runs resume` continues its session as a new run, and says when the conversation is no longer
  cached. Settings: `daemon.runs.maxConcurrent`, `streamCapMiB` (512) and `streamDays` (14).
- Every record a launched agent writes carries `runId` and `ticket`, and `jig lens --run <id>` shows one run's. A run
  that finishes writes a `turn` record with its model, tokens and cost, so a ticket's Claude Code cost adds up.
- The daemon's protocol is now 2: `jig daemon restart` after upgrading; running agents keep running.

### Workbench

- The Connections page is now an overview with one card for each connection, and a page for each that a card opens,
  instead of a row for every key of `jig.json`. A card is one button for the Jira site, each Mongo database, the log
  store, git, the workflow, each relay, or any other section a connector reads. It shows the connection's title, its
  address, up to three facts (how it signs in, the route, counts), the environment it is in with what that kind lets a
  call do (an environment nobody defined counts as production), and where it came from said once ("Set by company",
  "Yours", "Company · 2 yours"). A secret that is not there, a backend that is off or a value held back is a chip on the
  card. The page tells how it connects, a log store's environments in a table, a Mongo connection's read limits and
  services, and the settings not already shown under a plain label, with a small "yours" tag on the values that are yours. Secrets are
  still only looked at, never resolved or shown, and nothing on the page writes. `jig ui` now also sends the defined
  environments with their kind and whether results are masked.
- A saved Jira, Mongo or log-store connection now has a **Test connection** button on its page. It asks the connection one
  small question that only reads (who is signed in, a ping and a list of collections, a count of the last minute's log
  lines), through the same sign-in and route an agent's call would use, and shows what it found, how long it took and
  when. Jig judges it as a read in the connection's environment and records it as a call by `person` (a rule may name
  that origin); a refusal by Jig's rules or a connector with no test is said in plain words. It runs
  in `jig-gateway --probe`, which `jig ui` and `jig serve` start for the test, one at a time and for at most 30 seconds.
- The Connections page can now **add, change and remove** a Jira site, a Mongo environment's connection and the log store.
  **Add connection** on the overview and **Edit** on a connection's page open a form in place. A credential field takes
  a secret reference and nothing else (what the file holds that is not a reference is never sent to the page, and stays as
  it is unless you replace it), and an address with a user or password is refused as you type. **Test this draft** asks
  the connection one small question with what is in the form, before anything is saved. **Review changes** shows the
  change as a diff of your own `jig.json` with every credential hidden, and **Save** works only for that review: if the
  file changed meanwhile, nothing is written. A save keeps the file's own indentation, key order and line endings, copies
  the old file to `settings-history/` in the state folder first, writes only your `jig.json` (never a company file), and
  leaves one `settings` record line that holds no value. Anyone who holds the page's session can save; a passkey can be
  required later. A connection your company gives opens on what is in effect and writes only what you change, so the rest
  keeps following the company's file; a sign-in of yours replaces the company's whole. Keys a form does not cover, such as Jira's `projects`, Mongo's `via` and `services` or a log
  environment's `filter`, stay as they are and are changed by hand.
- A company file can now **lock** parts of the settings with a top-level `locks` list (sections or dotted paths). A value
  of yours under a locked path is a problem, at the hook and the gateway as well as on the page, which shows it with a lock
  and no control to change it. See [configuration](docs/configuration.md#locks).
- `jig lens` and `jig otel` read the new `settings` record line, and `jig-gateway --probe` accepts the section a draft holds in
  its request.

### Git rules

- Branch name, commit message and pull request title rules in the `git` section are now written as **templates** that Jig
  compiles to regular expressions, and read in words. A branch rule is a list of formats such as
  `feature/{ticket}[-{word}]` (`{ticket}`, `{number}`, `{word}`, `{words}`; `[ ]` optional; `...` after an optional part
  lets it repeat); a commit message or title rule is `{ "startsWith": "ticket" }`, and a commit message may also
  `forbid` text anywhere in it, in any case. The new `git.ticketKeys` names the ticket keys (`["ABC", "XYZ"]`). A plain
  string is still a regular expression and is shown as a **custom pattern**. A rule that cannot be read is a problem
  that `jig doctor` names, not a silent pass. See [Git rules](docs/configuration.md#git-rules).
- **Jig now enforces** `git.branchName`, `git.commitMessage` and `git.protected` on an agent's shell commands (before,
  only `prTitle` and `base` did anything). It follows `cd`, `git -C`, `sh -c` and worktrees and refuses, in a plain
  sentence with the rule and an example: a commit whose message breaks the rule (`-m`, `-F`, a here-document; one
  that would open an editor is refused too), a new branch name that breaks it (`checkout -b`, `switch -c`, `branch`,
  `worktree add -b`, a push to a new name), and, on a protected branch, a commit, a push, a force push, a merge or rebase,
  a rename, a delete and `push --delete`. Reading and checking out a protected branch is fine. It holds the agent and
  never your own terminal, and applies only to a rule the section sets.
- The pull request tool checks the title against the compiled rule and refuses in words.
- The **Git** connection page shows each rule as a sentence with names that fit and names that do not, the ticket keys as
  chips, the protected branches as a list and the accounts as a table; a custom pattern shows its expression folded away,
  and a box tries a name against any rule. Git can now be **edited** in the workbench like the other connections (the same
  review, save, locks and records): the base branch, protected branches, ticket keys, format lists with the examples as
  you type (the server says them, so the page never holds the policy code), a commit message's toggle and forbidden
  lines, a custom pattern, and the accounts. It has no **Test**. The Git card and page now use Git's own logo.
- `jig-ui` has a new `POST /api/connections/explain-git` (named in `/api/meta` as `connections.explain`) that reads
  and writes nothing.

### Fixed

- A git refusal named `jig.json` as the place of a rule even when the rule came from the company file it extends; it now
  says Jig's settings.
- The workbench's status bar said every change runs in your terminal. Settings are now saved from the page, so it says
  that agents' changes run in your terminal.

## Development build 0.2.0-beta.1 — 2026-12-11

The first beta prepared for npm.

### Packaging

- Three packages are published, at one version and under the `beta` dist-tag: `@clawdbuilder/jig-cli` (the
  `jig-v2` command, with Jig for OpenCode inside it), `@clawdbuilder/jig-pi` and `@clawdbuilder/jig-claude-code`.
  Each is a bundle with no dependencies to install, the root `LICENSE`, and a `THIRD-PARTY-NOTICES.txt` made from
  what the bundle holds. Every other package of the repository is private.
- The CLI is split so that a command loads only its own code: `jig status` starts in about 50 ms and never loads the
  UI, the gateway, the runtime or MCP. It finds the workbench page, the skills and the OpenCode bundles beside itself.
- `jig setup pi` pins Jig for Pi to the CLI's version, and `jig doctor` warns when Pi lists another version or
  none. `jig setup claude-code` ends with the commands that install the plugin from npm, which `jig doctor` also gives
  while it is missing. `jig setup opencode` refuses to run from `npx`'s cache.
- Releases come from a `v*` tag (`.github/workflows/release.yml`, [RELEASING.md](RELEASING.md)). Each package is
  packed once, its tarball is installed and run in an empty home (`npm run check:cli` and the other `check:*`
  scripts with `--tarball`), and those very files are published with npm provenance.
- `scripts/set-version.mjs` changes the version everywhere at once, and `npm run check` fails when any place disagrees.
- [Company extensions](docs/company-extensions.md#the-connector-contract-in-the-beta) states what a connector outside
  this repository may rely on in the beta.

### Workflow

- A stage may list `onStart`: up to 10 ordinary Jig tool calls that run when a ticket enters the stage (`start`,
  `advance`, `back`), after the move is written. Each goes through the usual judge, ask, run, clean and record path, as
  `JigApi.calls.run` (implemented by the runtime), so a refused, declined or failed call never undoes the move. Inputs
  may hold `{ticket}` and `{values.NAME}` (the new `workflow.values` of `jig.json`), checked when the file is read; a
  value that is not set skips that call. The reply lists each call's outcome, and `workflow.json` keeps the last run in
  `onStart` (older files still read). `tool: "workflow"` and a call to the tool that is running the call are refused.
- `workflow list` names a stage's calls, and the question before `advance` says what moving on will make.

### Policy and records

- A rule may name an `origin`: `agent` (default for every call) or `workflow`. A rule with an origin matches only
  that origin, so `{ "tool": "jira", "action": "transition", "origin": "workflow", "decision": "allow" }` lets a workflow's
  call run unasked while the agent's same call still asks. The origin comes from the runtime, never from a call's
  arguments. The floor is unchanged for every origin.
- A session allow is kept apart by origin. Records carry `origin` and, for a call a tool made, `parentToolCallId`.
- Protocol: `NestedCall`, `NestedCallResult`, `CallOriginName`, `JigApi.calls` (absent from a base API), and
  `WorkflowOnStartRun` in `WorkflowStateFile`.

### Logs

- A backend that answers nothing no longer burns the 80-second budget on ever smaller windows. When the first request
  of a call gets no reply (a timeout or a lost connection, or a relay's lost read), one count of the last minute of
  the window is sent; if that gets no reply either, the search stops with status `failed` and every window a gap with
  the new reason `not_answering`. Its `Next:` line says that narrowing will not help, and to check that the logs
  service is reachable and signed in. A backend that answers the count, or any request before, is halved as before.
- A search with status `failed` is now an error result for the agent, and its facts keep a relay's code and request
  id when there was one.

### Jira

- `transition` takes `to` (a status name) instead of `transition`, with `via` (statuses it may pass through): nothing
  when the issue is already there, the transition to `to` when it is available, else the first available `via` status
  and again, never a status that is not `to` or in `via` and never one the issue has been in.
- `update` takes `update`: add or remove one value of a list field (`{"labels": [{"add": "a"}]}`) and keep the others.

### CI, deploys and runtime

- `@clawdbuilder/jig-ops`: the `ci`, `deploy` and `runtime` tools, built into the Claude Code, OpenCode and Pi gateways, over
  a service catalog in the `ops` section of `jig.json`. A call names a service and an environment; the catalog gives the
  cluster, the project, the release and the address. `ci` reads GitHub Actions, GitLab CI, Jenkins and Concourse (`services`,
  `status`, `runs`, `run`, `log`) and asks before a `rerun` or a `trigger`. `deploy` plans, deploys with Helm or
  `kubectl set image`, reads version pins in a control repository, and rolls back, in test environments only, after a preview
  with the exact command. `runtime` reads pods, rollouts, logs, events and health.
- Nothing is deployed to production. A deploy, rollback, rerun or trigger in production is refused before anyone is asked
  and again when it runs, and so is a deploy whose context and namespace, or Helm release, a production environment also
  uses. A rerun or trigger of a service whose CI names no `ci.environment` is judged in the most restricted environment of
  the service, so a pipeline that may deploy production meets the floor instead of an "ask".
- `ci status` takes `waitFor: "finished"` and `timeoutSec` (at most 300) to wait for a run to end, and `runtime rollout`
  takes `waitFor`. There is no `watch` action and no background watch yet; the `ops-ci` and `ops-rollout` watch kinds are
  registered for the day Jig runs them. `ops.watch` and `ops.artifacts` are checked and not used.
- A Helm chart is `oci://` or `repo/name` with a `chartVersion`, or an absolute path outside every folder the agent can
  write; so is a values file. Its bytes are part of the preview. A kubeconfig is `runtime.kubernetes.kubeconfig` or an
  absolute `KUBECONFIG` that the agent cannot write, and `ops.passEnv` names the variables a cloud sign-in needs.
- `ci.trigger.parameters` is an allowlist of parameter names, each with an anchored pattern; nothing is allowed by
  default, and names that change how a pipeline runs are refused even when listed. A preview shows each parameter in full.
- `gh`, `kubectl` and `helm` run in the filesystem root with Jig's short environment, not in the agent's folder.
- CI logs, check and job names, pod logs, events, health answers and the output of helm and kubectl come between marker
  lines tagged with a random word, with a warning that they are data, and are cut to a budget. A health check in a pod
  asks first and runs only in local and test environments.
- The `ops` skill (with references for `ci`, `deploy`, `runtime` and the catalog) is synced while `jig.json` has an `ops`
  section.

### Saved API requests

- `@clawdbuilder/jig-api`: the `api` tool, built into the Claude Code, OpenCode and Pi gateways. It runs the saved requests
  of Postman (an exported file or a copy fetched from the Postman API), Bruno, OpenAPI and `.http` collections by name
  (`run`, `run_folder`), makes ad-hoc calls where the section allows them (`call`), and describes collections (`list`,
  `show`, `postman_environments`). A write asks with the exact request as its preview, and is not sent if anything
  that would be sent changed after the person saw it; production is read-only.
- Every environment pins the hosts its requests may reach in `api.environments.<name>.hosts`; a collection's own
  variables never choose where a request or its credential goes. A host name is looked up before sending, and one that
  points at a cloud metadata service, a link-local address or this machine is refused.
- `allowPlainLocal` lists the ports of this machine that may be called (one to five); `true` is not accepted.
- `api.reads` names each read that uses a writing method as `"<METHOD> <collection>:<path>"`.
- `api refresh` fetches the Postman cloud copies again, after a preview that names the collection, the host and the key's
  reference. Copies are kept in Jig's state folder.
- Answers, collection text and refresh reports come between marker lines tagged with a random word, with a warning that
  they are data. A result keeps to 40,000 characters; the whole answer is in its structured data.
- The `api` skill is synced while `jig.json` has an `api` section.

### MongoDB

- `@clawdbuilder/jig-mongo`: the `mongo` tool, built into the Claude Code, OpenCode and Pi gateways. It reads databases,
  collections, schemas, statistics, indexes, plans and documents (`count`, `find`, `distinct`, `sample`, `aggregate`)
  through allow or deny lists, and writes (`insert`, `update`, `replace`, `delete`, `bulk`, index changes,
  `$out` and `$merge`) only to test environments, after a preview with a count read again before the write. Production
  writes are refused, production needs an allow list and runs no server-side JavaScript, and a production read whose plan
  scans a whole collection is refused, with the index fields to filter on.
- `mongo access` lists what the agent may read in an environment and whether the index check is on, without connecting.
- Documents, values and field paths from the database come between marker lines with a warning that they are data.
- `explain` names a scan, a sort in memory and the documents examined for each returned, and suggests an index in
  equality, sort, range order from the caller's own filter and sort.
- A direct connection to a production host that is not on this machine must use TLS. The `tls` and `ssl` options of a
  connection string are refused (TLS is set by the connection's `tls`), and so are sign-in mechanisms and compressors
  the bundled driver cannot load (`GSSAPI`, `MONGODB-AWS`, `MONGODB-OIDC`, `snappy`, `zstd`).
- The driver is loaded only when a connection is opened. The `mongo` skill is synced while `jig.json` has a `mongo`
  section.

### Runtime

- `ConnectorModule.close()`: the runtime's `stop()` calls each connector's close, with a grace period, and a second
  `stop()` does nothing more.

### Skills

- `jig skills sync` copies the built-in connectors' skills with no `skills.sources` line: `git-forge`, `workflow` and
  `review` always, `jira`, `logs` and `mongo` while `jig.json` (or a file it extends) has their section. They are found in
  Jig's install, so a company config no longer needs paths into a clone of Jig. An overlay for one needs no source.
- `skills.sources` takes `{ "name", "builtIn" }`, a built-in skill under another name, in place of the built-in one.
  `skills.builtIns` turns each built-in skill on or off (`false` turns them all off).
- A built-in skill nobody named never fails the sync: where an agent's folder holds a skill of the person's by that name,
  it is left out with a warning (`skipped` in `--json`). `--json` gives each source's `origin`.
- A path source that copies a built-in skill under another name is warned of, since both would be synced.
- `jig ui` lists the built-in skills too (`origin` on `status.skills.sources`, optional for older readers).
- Claude Code: a sync no longer writes into an unmarked folder that holds files but no `SKILL.md`; it is the person's,
  as Pi and OpenCode already held.

### OS sandbox

- `@clawdbuilder/jig-sandbox`: Jig's own OS sandbox for agents' shells, with no npm dependency. Bubblewrap on Linux
  (namespaces, a private `/tmp`, read-only `.git/config` and hooks, no host sockets, Windows interop blocked on WSL) and
  Seatbelt on macOS. Commands write only in the session's folder, read no credential store and see no credential
  variable; guarded paths a command plants are moved out after it ends. A sandbox that cannot start refuses commands
  with the fix, and a bubblewrap setup failure is never taken for the command's own exit code.
- `jig.json` `sandbox` key: `enabled`, `required`, `allowWrite`, `denyRead`, `denyWrite`, `network` (`off`, `ask`,
  `filtered` through a domain-allowlist proxy, `open`), `env.keep` and `programs`. Extended files only tighten it.
- The gateway's `runGatewayMain` takes `prepare` (a sandbox, more connectors, startup notes), and `workflow test` runs
  in the sandbox with the repository writable.
- CI: `sandbox-linux` and `sandbox-macos` jobs run the escape tests against the real sandbox (`JIG_REQUIRE_SANDBOX=1`).

### OpenCode

- Every shell runs in Jig's OS sandbox: `jig setup opencode` writes `jig-sh`, and the plugin hands each shell to it,
  leaving the command as OpenCode's permission rules saw it. The plugin still holds no network code; `filtered` mode
  starts the proxy as a separate process. `review` is offered while the gateway's sandbox is active.
- `jig doctor`: whether the OS sandbox works (an error with the fix when it does not), and `jig-sh`.

- Jig for OpenCode: `@clawdbuilder/jig-opencode` (OpenCode 2.0.27 or newer). Its plugin, `dist/jig-plugin.js`, loaded
  through `plugins/jig.js`, judges every tool call with the policy engine before it runs (`patch` by every file of its
  V4A patch, codemode's `execute` and other MCP tools by name), blocks what would need a person, tightens
  `permission.evaluate`, strips credentials from shells, redacts results (failing closed), records decisions with
  `agent: "opencode"`, and pins the `jig` MCP server to Jig's gateway with `codemode: false`.
- `jig setup opencode` (with `--allow-gateway-tools`), `jig doctor` and `jig skills sync` for OpenCode.
- `npm run build:opencode` and `npm run check:opencode`.

### Gateway

- A question goes to the workbench while `jig ui` is open and a passkey is registered: the call waits there instead of
  in the form, and a yes needs the passkey, which the gateway verifies itself. If the workbench closes, the question
  moves to the form. A client that cannot show forms can ask through the workbench instead of being refused.
  `--no-workbench-approval` (`workbenchApproval: false`) keeps every question in the form.
- `--no-look-approval` (`lookApproval: false`): `Look in browser` opens a view-only page and asks again without it,
  for hosts whose agent shell runs beside the gateway.

### Policy

- `review/` and `approvals/` in the state folder are guarded by default. Until now the review connector guarded
  `review/` only inside its own process, so Claude Code's hook let a file tool write `review/passkeys.json`.
- `SECRET_ENV_VARS` and `isSecretEnvVar`: the credential variables an agent's shell should not inherit.

### Pi

- Jig's `bash` replaces Pi's and runs every command in the OS sandbox, with Pi's output shape, streaming, and the full
  output saved when it is cut. It refuses every command when the sandbox cannot start. `review` is offered while the
  sandbox is active. `jig doctor` says whether the sandbox works.
- Jig for Pi: `@clawdbuilder/jig-pi` is now a Pi package (`npm:@clawdbuilder/jig-pi`, Pi 1.7.0 or newer). Its extension,
  bundled to `dist/jig-pi.mjs`, reads the canonical `jig.json` and judges every call of Pi's file tools, shell and other
  extensions' tools with the policy engine before it runs (blocking, or asking in Pi's terminal), freezes the arguments
  it judged, redacts secrets in tool results (failing closed), records decisions and turns with `enforcedBy: "pi"`,
  and registers `jig`, `pr`, `release`, `logs`, `jira` and `workflow`. "Look in browser" only shows a preview; the
  answer is given in Pi.
- `jig setup pi` lists `npm:@clawdbuilder/jig-pi` instead of `npm:@clawdbuilder/jig`.
- `jig doctor` for Pi: an error when both the v1 and v2 packages are listed, warnings for the v1 package alone, for
  `jig-pi` not being last among the packages, and for `$JIG_HOME`. A `jig.json` in
  Pi's agent folder is named as an unused v1 file once `jig-pi` is listed.
- `npm run build:pi` and `npm run check:pi`.

### Workflow

- `pull-request-merged`: a condition that is met when, in every bound repository, the pull request of the ticket's branch
  is merged. A new commit does not undo it, and a merge read earlier stands when the repository is back on `main`.
  `gh`'s `mergedAt` is kept on the pull request reading.
- `ticket-closed`: a condition that is met when Jira says the ticket is done, by the status category and not the name, so
  Closed, Done and Resolved all count. The workflow connector reads the `jira` section of `jig.json` and sends one read
  through Jig's HTTP, which reads the credential: the connector imports no other connector and never holds a credential.
  With no `jira` section it is not met and says so.
- The ticket's state keeps the last status read, `ticketStatus` (`at`, `name`, `category`, `error`): refreshed by
  `workflow status` and when `ticket-closed` is decided, bounded to 10 seconds, never asking the person. A failed read
  keeps the earlier name and category and records the error. Files written before it are read as before.
- `WorkflowStateFile` in `@clawdbuilder/jig-protocol` gains `ticketStatus` and the pull request's `mergedAt`, both optional.

### Workbench

- The workbench has a Connections page. It lists every section of `jig.json` that a connector reads (Mongo, Jira, logs,
  git and the rest) as rows of values, each marked as the company's, yours, or yours over the company's, and says
  whether each secret reference is there. It only looks: `env:` is a lookup in the server's environment, `pass:` and
  `file:` a `stat`, `cmd:` a check against `secrets.commands`, and nothing is resolved, so no `gpg` prompt, Keychain
  dialog or command runs. A text at a key that holds a credential and is not a reference, and the user and password of an
  address, are never shown. The page changes nothing, and an older `jig ui` sends no connections, so the page says to
  update.
- The board's cards show the ticket's status in the issue tracker beside the key (its age in the tooltip), and a warning
  "!" where the ticket and the work disagree: a pull request is merged or the workflow is at its last stage while the
  ticket is not closed, or the ticket is closed and the workflow is not at its last stage. Show only, with no action.
- Each ticket links to its Jira issue when `jig.json` (or a file it extends) has a `jira.site`: a small Jira mark in the
  corner of its board card and beside its key on the ticket page opens `<site>/browse/<key>` in a new tab.
  `/api/tickets` gives the site as `jiraSite`.
- OpenCode's tile on Plugins and in Activity shows its own logo instead of the letters "OP".
- Board cards show the ticket key in lime (olive on the light theme), on one line: a long Jira status beside it is cut
  short instead of breaking the key in two. The Jira link turns lime on hover.
- The workbench no longer goes blank when an answer from its server cannot be read (cut short, say): the view shows the
  error instead of reading an empty object as data.
- Approvals in the workbench: an agent's question waits in the Inbox under "Approvals and reviews", with its whole
  preview. "Go ahead" and "Allow for this session" need your passkey; "Don't" needs none. `jig ui` passes the answer to
  the gateway through private files in `<state>/approvals/` and has one write route, `POST /api/approvals/answer`,
  which relays the answer and approves nothing by itself.
- `@clawdbuilder/jig-runtime` exports the WebAuthn checks and the passkey store (`verifyAssertion`, `PasskeyStore`,
  `passkeysFile`, …), moved from the review connector so the gateway can verify a workbench answer.
- `jig ui` (`@clawdbuilder/jig-ui`): a browser workbench for any agent. Tickets with their workflow stage, holds,
  repositories, scenarios and notes; the records, live; and the connectors, upstream pins, skills, agents and doctor
  lines, with each change shown as a command to run. It listens on `127.0.0.1` only, sets no cookie (a one-time
  fragment token is swapped for a bearer session), allows only `GET` besides that swap and an approval's answer, and
  reads ticket files with `O_NOFOLLOW` and a one-link check.
- `WorkflowStateFile` in `@clawdbuilder/jig-protocol`: the read contract of a ticket's `workflow.json`.
- `CliOptions.signal` stops a long-running command.

## Development build 0.1.0

The first standalone release of Jig v2. It needs no Pi, no Jig home folder and no company code.

### Policy

- One stateless policy engine for every agent: environments (`local`, `external`, `production`, plus your own
  `test` and `production` names), classification, first-match rules and a floor no setting lowers.
- Declarative `extends`: a company's policy as files. Production stays production, masks stay on, protected paths and
  mask fields add up.
- Protected paths by default: credential stores are secret, Jig's configuration and state are guarded, and paths moved by
  environment variables are followed.
- Shipped shell rules point `gh` and `glab` writes at Jig's `pr` and `release` tools.
- Workflow holds read across processes from `workflow-holds.json`, so a hold stops a shell `git push` as surely as a
  tool call.
- Records without arguments or output.

### Runtime

- One call from judgement through question, run, redaction, masking and capping to record.
- Secret backends: `pass`, `env`, `keychain`, `op`, `cmd` and `file`.
- Relays and transports configured in `jig.json` (relay protocol 1).
- Masking of personal data in production results, with stable daily tokens.
- A loopback preview server for "Look in browser", with a CSP, a single-use CSRF token and a time limit.

### Gateway

- An MCP server with native approval forms (`allow`, `allow-session`, `look`, `decline`).
- Connectors built in or loaded from the `connectors` section.
- Upstream MCP proxy: allowlisted tools, secrets in the environment only, SHA-256 tool pins (`strict` or `tofu`).

### Connectors

- `git-forge`: `pr` and `release` on GitHub (`gh`) and GitLab (`glab`), with `git.accounts`, `git.forges`,
  previews, fingerprints and merges pinned to the head commit.
- `logs`: read-only search over Elasticsearch, OpenSearch, a Dashboards or Kibana console proxy, and Loki.
- `jira`: Jira Data Center and Cloud, with rendered wiki-markup previews and `updateFields`.
- `workflow`: staged work per ticket, with holds the policy engine enforces.

### Agents

- Claude Code plugin: a pure policy hook (`PreToolUse` blocks on failure), the bundled gateway
  (`mcp__plugin_jig_gateway__*`) and a `jig` skill. Setup writes the OS sandbox and deny rules.
- Pi adapter: detect, doctor, setup of Pi's packages, skill sync.
- `jig` CLI: `doctor`, `setup` (with `--dry-run` and `--remove`), `status`, `lens` (table, JSON, JSON lines,
  OpenTelemetry), `skills sync` with overlays, and `pin`.
