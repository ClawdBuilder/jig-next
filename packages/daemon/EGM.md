# packages/daemon

## Overview

`@clawdbuilder/jig-daemon`: the daemon behind `jig serve` and `jig daemon`. One process per state folder keeps the
workbench (`@clawdbuilder/jig-ui`) up on `127.0.0.1`, so `jig ui` opens it at once and approval questions always have
a page to wait in. It answers a private control socket, starts and watches coding agents on tickets (runs) through the
launchers its caller hands in, keeps the watches that gateways start (a pipeline, a pull request, a rollout) and has
them polled by a program of their own, and tidies the state folder. It is private and bundled into
`@clawdbuilder/jig`. The design and its reasons: [docs/designs/daemon.md](../../docs/designs/daemon.md). Parent:
[root](../../EGM.md).

## Interface

Eight entry points, so that what a light command loads stays light:

- **`./files`** (`src/files.ts`, with `src/config.ts`): the daemon's files without a socket, for `jig status`,
  `jig doctor` and the first look of `jig ui`. `daemonPaths(stateDir)`, `readDaemonState`, `readDaemonLock`,
  `readLockFile`, `daemonFileStatus` (`running`, `starting`, `stale`, `none`), `pidAlive`, `readPrivateText` (a
  plain file of this user's, 0600, not a link, size capped), `socketPathProblem` (`sun_path`: shorter than 108 bytes on
  Linux, 104 on macOS), `DAEMON_PROTOCOL` (3), `NONCE`; `parseDaemonSection`, `isPort`, `DEFAULT_SPILL_DAYS` (14),
  `runSettingsOf`, `DEFAULT_RUN_SETTINGS`, `watchSettingsOf`, `DEFAULT_WATCH_SETTINGS`,
  `notificationSettingsOf`, `DEFAULT_NOTIFICATION_SETTINGS`.
- **`./runs-files`** (`src/runs-files.ts`): the run records without a socket, for `jig status` and `jig runs`.
  `readRunRecord(stateDir, runId)`, `readRunRecords(stateDir)` (newest first), `readRunSummary(stateDir, runId)` (the
  agent's last words and errors, redacted, from the secret `run-streams/`), `parseRunRecord` (field by field; an
  unknown field is dropped, a wrong one refuses the record), `runRecordFile`, `runStreamFiles`, `isActiveRun`,
  `RUNS_DIR`, `RUN_STREAMS_DIR`. `node:fs` and `node:path` only: it starts no program.
- **`./watches-files`** (`src/watches-files.ts`): the watches without a socket, the same way. `readWatchRecord(stateDir, id)`,
  `readWatchRecords(stateDir)` (`watchOrder`: those that have not ended first, then the newest), `readWatchEvents(stateDir, id)`,
  `watchInfo(record)` (what may be told: the record without the kind's spec), `parseWatchRecord`, `WATCHES_DIR`. This is the
  only way to read watches: the socket has no method for it.
- **`./service-files`** (`src/service-files.ts`): the service files without a socket or child process, for
  `jig daemon install`, `jig status` and `jig doctor`. `serviceLayout`, `renderSystemdUnit`, `renderLaunchdPlist`,
  `parseServiceMetadata`, `inspectServiceFile`, `serviceEnvironment`, `filterServicePath`, `systemdExecArgument`,
  `systemdEnvironmentEntry`, `systemdWorkingDirectory`, `xmlEscape`, `existingDropInDirs` and `existingDropInFiles`.
  `node:fs` and `node:path` only.
- **`./service`** (`src/service.ts`): the service manager lifecycle behind `jig daemon install | uninstall` and the
  delegation of `start | restart`. `probeServiceManager`, `installService`, `uninstallService`, `delegateService`,
  `waitForServiceReady`, `defaultServiceRunner`, `systemctlProgram`, `ServiceError` and their option/result types. Fixed
  absolute `/usr/bin/systemctl` (else `/bin/systemctl`) and `/bin/launchctl`, argv arrays, bounded waits, injected runner.
  Never loaded by a light command; `daemon install` imports it with `await import()`.
- **`./watch-client`** (`src/watch-client.ts`): `daemonWatchBackend({ stateDir, configDir, timeoutMs? })`, the protocol's
  `WatchBackend` over this daemon, which the agents' entry files hand to their gateway or runtime. `list` and `get` read the
  files; `start`, `stop` and `resume` go over the socket, to a daemon that has the methods, speaks the same `WATCH_PROTOCOL`
  (`watchesProblem(hello, configDir)`; its version may be another one) and reads the same `jig.json` folder; `problem()` says
  that no daemon runs.
- **`./client`** (`src/client.ts`, `src/wire.ts`): `connectDaemon(stateDir, { timeoutMs })` checks the folder (this
  user's, 0700, not a link), the socket (a socket of this user's) and the token file (0600) before it connects, sends
  `hello`, and checks its nonce and pid against `state.json`. It gives a `DaemonClient` with `state`, `hello`,
  `status()`, `stop()`, `mintBootUrl({ open })`, `runs` (`start`, `list`, `get`, `stop`, `resume`) and `watches`
  (`start`, `stop`, `resume`); a start or a resume waits up to 30 s. `runsProblem(hello)` says, in words a person acts on, when the daemon is too old to run
  agents (`jig daemon restart`: running agents keep running). Errors are a `DaemonClientError` with a `code`:
  `no-daemon`, `starting`, `unsafe`, `not-answering`, `wrong-daemon`, `refused` (with `reason`, a run's or a watch's refusal code),
  `outdated`. `waitForExit(pid, ms)`.
- **`.`** (`src/index.ts`): the server. `startDaemon(options)` (`serve.ts`) gives a `RunningDaemon` (`state`,
  `stopped`, `stop(reason)`) or throws a `DaemonStartError` with a `code`: `unsupported` (Windows), `socket-path`,
  `port`, `folder`, `running`, `starting`, `not-answering`, `workbench-open`, `port-in-use`, `lock-lost`. Also
  `acquireLock` and `ensureDaemonDir` (`lock.ts`), `listenControl` is internal (`control.ts`), `runMaintenance` and its
  steps (`maintenance.ts`), `scrubDaemonEnv` and `daemonSearchPath` (`env.ts`), `openLogFd` and `rotateLogIfFull`
  (`log.ts`), `DesktopNotifier`, `desktopCommand`, `runNotification`, `watchNotification` and their types (`notify.ts`),
  `WatchWakeCoordinator` and `wakePrompt` (`watch-wake.ts`), and everything of `./files`.

`StartDaemonOptions`: `stateDir`, `configDir`, `cliVersion`, `settings` (from `parseDaemonSection`), `port` (wins
over `settings.port`; default 0, a port the system picks), `loadUi` (how the workbench is loaded: at start, once),
`source(ui)` (its `UiSource`), `openUrl(ui, url)` (default: the UI's opener), `launchers` (each an `AgentLauncher` of
the protocol, by name; none: `runs.start` says there is no launcher), `runHost` (how runs are watched, for tests),
`watchEntry` (the gateway bundle that polls watches; none: `watches.start` is refused as `no-program`), `watches` (its timings, for tests),
`notify` (`NotificationSink`; tests inject one; default: `DesktopNotifier` only when `daemon.notifications.enabled`),
`now`, `platform`, `alive`.

### The control protocol (`wire.ts`)

The socket closes at the daemon's stop without waiting for a client to end its own side (a reply on its way gets 1 s).
One JSON object per line over `<stateDir>/daemon/control.sock`, one request and one reply per connection, lines capped
at 64 KiB. A request is `{ id, token, method, params? }`; a reply `{ id, ok: true, result }` or
`{ id, ok: false, error: { code, message } }`. Methods: `hello` (pid, nonce, protocol, cliVersion, stateDir, configDir,
origin, port, startedAt, methods, watchProtocol), `status` (also uptime, listeners, the last tidy-up, how many runs are going,
how many watches are open and paused, and how the program that polls them does),
`stop` (answers, then stops), `mint-boot-url` (`{ open }` gives `{ origin, url, opened }`: a new one-time address,
opened by the daemon's opener), and the runs:

- `runs.start` (`{ agent, ticket, repo, prompt?, profile?, allowDirty?, via? }`) answers the `RunRecord` once the
  agent's process is started (`starting`); `runs.get` says when it is `running`.
- `runs.resume` (`{ runId, prompt?, allowDirty?, via? }`): a new run that continues an ended run's agent session, in
  the same checkout with the same profile.
- `runs.get` and `runs.stop` (`{ runId }`); `runs.list` (`{ limit? }`): at most 100 runs, newest first, as few
  fields as a list needs, cut to fit one line, with `more` when it left runs out.

When the caller omits the prompt, start and resume ask the agent to refresh ticket evidence, finish independent
work within scope and surface any remaining decisions. These instructions interpolate only the checked ticket key.
An explicit prompt replaces the default. Neither path grants permission or changes the approval mechanism.

A refused run is `{ code: "run-refused", message, reason }`, where `reason` is `bad-request`, `no-launcher`,
`not-found`, `ended`, `not-ended`, `repo`, `git-config`, `dirty`, `ticket-busy`, `repo-busy`, `at-capacity`,
`preflight` or `stopping`. A start or a resume may take up to a minute before the socket closes the connection.

The watches:

- `watches.start` (`{ kind, spec, timeoutMinutes?, stallMinutes?, labels? }`, 1 to 1440 minutes, by default 60 and 30; labels
  `sessionId`, `ticket`, `runId`, `agent`) answers the `WatchInfo` once the kind has checked the spec and Jig's rules allow the
  read with no one to ask. There is no parameter for an origin or an id.
- `watches.stop` and `watches.resume` (`{ id }`) answer `{ changed, watch? }`: not changed when no watch that has not ended has
  that id, or when it is not paused.

A refused watch is `{ code: "watch-refused", message, reason }`, where `reason` is `bad-request`, `at-capacity`, `no-program`,
`child` (the program that polls fails or is busy), `stopping`, or what the check said: `unknown-kind`, `invalid`, `denied`,
`locked`, `timeout`, `failed`, `cancelled`.

### Files (`<stateDir>/daemon/`, 0700, a secret folder of the policy engine)

| File | Mode | What |
| --- | --- | --- |
| `lock` | 0600 | `{ version, pid, nonce, startedAt }`, made with O_CREAT\|O_EXCL |
| `lock.takeover` | 0600 | `{ pid }`, for the moment a dead holder's lock is removed |
| `control.sock` | 0600 | the control socket, made under umask 077 |
| `token` | 0600 | 32 random bytes, base64url, new at every start |
| `state.json` | 0600 | `DaemonState`, written whole once the daemon is ready |
| `daemon.log`, `daemon.log.1` | 0600 | the log, redacted, 1 MiB each at most |

### Runs (`<stateDir>/runs/`, guarded: agents read it, never write it; `<stateDir>/run-streams/`, 0700, secret)

| File | Mode | What |
| --- | --- | --- |
| `runs/<runId>.json` | 0600 | `RunRecord` (protocol), replaced whole at every change: ids, ticket, checkout, profile, status, times, the process's pid, start time and boot id, exit, the agent's session id, usage numbers. Never what the agent said |
| `run-streams/<runId>.prompt` | 0600 | the prompt, given to the agent on standard input (never in its arguments) |
| `run-streams/<runId>.jsonl` | 0600 | the agent's standard output, written by the agent itself |
| `run-streams/<runId>.stderr` | 0600 | its standard error |
| `run-streams/<runId>.summary.json` | 0600 | its last words and errors, redacted, one line each |

### Watches (`<stateDir>/watches/<id>/`, 0700, secret: the OS sandbox hides it from every agent's shell)

| File | Mode | What |
| --- | --- | --- |
| `watch.json` | 0600 | `WatchRecord` (protocol), replaced whole at every change. Its texts were cleaned by the program that polls. Optional `wake { at, status, reason?, runId? }` records a wake attempt; `pending` is saved with `done`, `waking` before `resume` |
| `state.json` | 0600 | `{ version, state }`: what the kind gave at its last poll, at most 1 MiB. Not cleaned, shown to no one, deleted when the watch ends |
| `events.jsonl` | 0600 | `WatchEvent`, one a line: the first one and the newest, at most 500 and 2 MiB. A `wake` event records each wake status change |

### Settings (`daemon` in `jig.json`)

`port` (0 to 65535), `maintenance.spillDays` (1 to 3650, default 14), `maintenance.recordDays` (1 to 3650, no
default: records are never deleted unless it is set), `runs.maxConcurrent` (1 to 8, default 1: two runs could race on
a workflow's holds file until its writes take a lock), `runs.streamCapMiB` (1 to 4096, default 512) and
`runs.streamDays` (1 to 3650, default 14), and for the watches `watches.maxActive` (1 to 64, default 16, the paused ones
included), `watches.maxPerTicket` (1 to 64, default 8; a session with no ticket has the same share),
`watches.maxConcurrentPolls` (1 to 8, default 4) and `watches.retentionDays` (1 to 3650, default 14); `watches.wake`
(`enabled` default false, `on` a unique subset of `passed`, `failed` and `timed-out` default all three, `maxDepth` 1 to 10
default 3); and `notifications.enabled` (default false). Any other key is a problem, and `jig serve` does not start.
Settings are read at start: a change needs `jig daemon restart`.

## Invariants

- **One daemon per state folder.** The lock is made with O_EXCL. A dead holder's lock is removed only under
  `lock.takeover` (O_EXCL too), renamed aside and checked to be the lock that was judged; then every starter goes back
  to O_EXCL. The daemon checks that the lock is still its own before it writes `state.json`. A live holder is never
  signalled, whatever it is (`lock.test.ts` races eight starters, with and without a stale lock).
- **Nothing over the socket is stronger than the user.** No method answers an approval, loosens a rule, writes a setting
  or returns a secret. Every request needs the token (compared as SHA-256 digests with `timingSafeEqual`), and the
  folder is a secret one, which the OS sandbox hides from an agent's shell.
- **The client checks the server**: folder, socket and token as only the daemon makes them, and `hello`'s nonce equal
  to `state.json`'s.
- **Never `/tmp`.** A socket path too long for `sun_path` is an error that names `JIG_STATE_DIR`.
- **The port is the one asked for, or one the system picks**, never another one after a refusal.
- **No second workbench.** A start is refused while `approvals/workbench.json` names another live process.
- **A clean stop removes everything it made**: the workbench closes (its presence note goes), the control server
  closes, then `state.json`, the socket and the token go, and the lock last. A start that fails removes them too.
- **Everything is loaded at start.** The UI is loaded before the daemon is ready, and the server's modules are static
  imports, so an `npm i -g` under a running daemon cannot leave it with a chunk to load that is gone.
- **Records stay** unless `maintenance.recordDays` is set.
- **The daemon checks every run request itself** (`run-params.ts`): exactly the known keys, a ticket key of its shape,
  a prompt of at most 32 KiB with no NUL. The checkout (`run-git.ts`) is an absolute real folder of this user's that
  others cannot write, the top of its git checkout, not `/` or the home folder, and neither inside nor holding the
  state folder, the `jig.json` folder, a profile folder or a secret store. Its own git configuration is read with
  `git config --list` **before any other git command**, and a setting that runs a program refuses it (the policy
  package's `refusalFromList`): `git status` could otherwise run that program in the daemon. Every git call turns
  the monitor and the hooks off and runs with a fixed environment.
- **One run per ticket and per checkout, and at most `maxConcurrent`**, checked under one lock from the check to the
  start. A worktree is a checkout of its own. Runs a person started by hand are not seen.
- **An agent's environment is built from nothing** (`run-env.ts`): identity, locale, SSH agent, a checked `TMPDIR` and
  `SHELL`, a `PATH` with nothing inside the checkout or the daemon's start folder, Jig's folders, `JIG_RUN_ID` and
  `JIG_TICKET`, and a launcher's additions from a fixed list (`AGENT_ENV_ADDITIONS`). Never `NODE_OPTIONS`, `LD_*`,
  `DYLD_*`, `CLAUDECODE`, `CLAUDE_CODE_*` other than the listed ones, `ANTHROPIC_API_KEY`, a parent agent's
  `JIG_PARENT_SESSION`, `JIG_AGENT_ROLE` or `JIG_CONDITION`, `DISPLAY` or `BROWSER`.
- **An agent writes its output to files, never a pipe**, opened new (O_EXCL) and never through a link (O_NOFOLLOW), and
  holds no descriptor of the daemon's. It runs detached, in a process group of its own, so it outlives the daemon.
- **A run is `running` only once its first line passes the launcher's `attest`**. A mismatch, no first line in 30 s,
  or output past `streamCapMiB` stops it as `failed`.
- **A process is signalled only if it is still the agent**: pid, start time (Linux `/proc/<pid>/stat` field 22; macOS
  `ps -o lstart=` in the C locale and UTC) and boot id, rechecked before each signal. A stop is SIGTERM to the group,
  then SIGKILL after 10 s. Node has no `pidfd`, so a moment between the check and the signal remains.
- **The daemon's stop never stops an agent.** A new daemon reads `runs/`, watches each going agent again by the same
  three before it writes `state.json`, and reads its output again from the start. One whose process is gone or is
  another ends from what its output says, else `stopped` with `daemon-lost`; one that never got a pid is `failed` with
  `daemon-lost-before-spawn`. An ended record never changes again.
- **The daemon loads no connector.** A watch is checked and polled by one program, `jig-gateway --watch` (`watch-child.ts`,
  `watch-process.ts`), started when there is something to ask: Node with no flags, the bundle its caller named, the daemon's own
  folder as its working folder, its error output dropped. Its first line must name this daemon's `WATCH_PROTOCOL` and
  `jig.json` folder. What it says is checked field by field (`watch-reply.ts`), a line at most 2 MiB.
- **Its environment is built from nothing** (`buildWatchEnv`): identity, locale, `XDG_*`, the secret store's and the SSH agent's
  places, a `PATH` without the daemon's start folder, and Jig's folders. `DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY` and
  `DBUS_SESSION_BUS_ADDRESS` stay out, so a locked store fails at once and never asks for a passphrase in a window from the
  background. A `cmd:` secret helper that needs the desktop's keyring may not work in a watch.
- **A failure of that program is one error for each watch it was polling**, and it is started again after 1 s, then twice as long
  each time up to 2 minutes; five failures in ten minutes pause every open watch (`child`) until a person resumes one. A poll is
  given up after 60 s, and a program that says nothing for 15 s more is killed. A `restart` line (the settings changed) is no
  error: what it left open is asked of a new one. It ends after five minutes with nothing to watch, and is replaced after six
  hours.
- **A watch is judged as an agent's read, by the program, at the start and at every poll.** No method takes an origin, and a spec
  or a state from the file is checked again before every use.
- **Every watch is in its files before anything is said of it**, in this order: the events, the state, `watch.json`. A crash in
  between repeats an update and loses none. What could not be written did not happen, and is tried again.
- **Polls are 5 s to 60 minutes apart, whatever a kind asks.** Three failed polls in a row pause a watch; `locked`, `denied`,
  `invalid` and `unknown-kind` pause it at once. A paused watch is never polled and does not give up: the time it waited is added
  when it is resumed. It stays paused over a restart. The notice of a long wait is given once.
- **A watch gives up at `timeoutAt`**, unless a poll is under way, which has a minute more to say how it went. One whose time passed
  while no daemon ran ends `timed-out` at the next start.
- **A stop wins over a poll under way**: the poll is cancelled, and what it says later is dropped.
- **The caps are checked before a start is**, with a place for each start being checked, so starts at the same moment cannot pass
  them together. A start that takes over 25 s keeps nothing: its client gives up at 30 s.
- **The daemon's stop ends no watch**, and ends the program that polls, by SIGKILL if it must.
- **The log holds ids, kinds, counts and the reasons the program failed**, never a spec, a state or what a watch found.
- **A service file is replaced or deleted only when it carries Jig's format-1 marker** (and drop-ins are refused before
  writing). Its values are checked and escaped for systemd (three distinct escapers) or XML; control characters are
  refused. It writes only the durable environment allow-list, never session screen/bus/WSL/token values or arbitrary
  `JIG_*`; `PATH` drops temporary, world-writable, missing and project-folder entries (never home or its ancestors).
- **Stopping the service never stops agent runs**: Linux `KillMode=process` and `OOMPolicy=continue`, macOS
  `AbandonProcessGroup`; restart loops are bounded (`StartLimitIntervalSec=300`, `StartLimitBurst=5`,
  `RestartPreventExitStatus=78`; launchd `KeepAlive.SuccessfulExit=false`, with `serve --service` exiting 78 on Linux and
  0 on macOS for permanent refusals). The daemon's own `daemon.log` stays its only redacted rotating log; macOS crash
  output goes to a separate `<state>/daemon/service.log` (0600, truncated at install).
- **A service install is atomic and rolls back**: `replacePrivateFile` with plain `mkdir` for missing parents (never
  chmodding `~/Library/LaunchAgents`), FragmentPath/DropInPaths verification on Linux, readiness wait through
  `daemonFileStatus`, and restore/remove plus `daemon-reload` on a failed step. A manual daemon is stopped cleanly over
  its socket before the unit is written (unless `--no-start`).
- **Imports**: protocol, policy, `node:` modules, and `@clawdbuilder/jig-ui` as `import type` only (the caller hands the
  module in). No adapter: an agent's launcher is handed in. `files.ts`, `config.ts`, `runs-files.ts` and
  `watches-files.ts` load `node:fs` and `node:path` only (`run-parts.test.ts`, `watch-files.test.ts`); `client.ts` and `wire.ts` no
  `node:http`. `watch-client.ts` reaches those files and nothing else (`watch-files.test.ts`). `notify.ts` and
  `watch-wake.ts` are reached only from the server path (`serve.ts`), never by a light command.
- **Notifications are off unless configured, and never show secrets.** A `NotificationSink` is used only when
  `daemon.notifications.enabled` is true (and tests inject one): a watch ending `passed`/`failed`/`timed-out`/`error`,
  paused (`locked`, `denied`, `errors`, `invalid`, `unknown-kind`, `child`) or stalling once, and a run ending
  `completed`/`failed`; never `stopped`. Text is title + outcome/pause code only, with no summary, details, links, prompt
  or secret; control/ANSI/bidi characters are stripped and text capped. Bursts coalesce, a rate cap drops excess with a
  count in the log only, and pending timers are dropped on stop. Linux `notify-send` (`--`, no shell, minimal environment,
  `PATH` without agent-writable folders) runs only outside WSL with `DISPLAY`, `WAYLAND_DISPLAY` or
  `DBUS_SESSION_BUS_ADDRESS`; macOS `/usr/bin/osascript` passes arguments to `on run argv` and never interpolates; WSL
  and Windows do nothing. The daemon log never holds a notification body.
- **A watch wake is at most once and bounded.** `daemon.watches.wake` is off by default; only an ended watch whose
  outcome is in `on` gets a wake field. Only a `completed` run in this state folder with `agentSessionId` whose
  canonical ticket and agent match the watch's attributed labels is eligible; an active run is skipped (`run-active`),
  failed/stopped runs are skipped, and busy/capacity/dirty/preflight refusals are recorded `refused` without retry. Wake
  calls `RunHost.resume` with `via: "socket"` and never `allowDirty`; `RunRecord.wake { watchId, depth }` pins the chain
  to `maxDepth`. `pending` is written in the same save as `done`; `waking` is written before `resume`; on startup a
  `pending` wake is attempted once and a leftover `waking` is marked `skipped (interrupted)` and never retried. The wake
  prompt frames the watch summary/details with a fresh random tag, an explicit data-not-instructions header and bounded
  size, and holds no spec, state or secret.

## Side effects

- `startDaemon`: the files above; a server on `127.0.0.1` (the workbench, with its presence note in
  `<stateDir>/approvals/`); the control socket. Hourly, and once at start: deletes spill files older than `spillDays` in
  `<stateDir>/spill/*/` and `<stateDir>/spills/*/` (and the session folders they empty), approval questions that
  expired over 10 minutes ago or whose gateway is gone, answers whose question is gone, the presence note of a
  workbench that is gone, with `recordDays` the old record files, and the files in `run-streams/` of runs that have
  ended, past `runs.streamDays`, and the folders of watches that ended, past `watches.retentionDays` or the newest 1000. It
  makes `runs/`, `run-streams/` and `watches/` (0700), watches the runs left going and goes on with the watches left open.
- A watch that is open: starts the program above, which runs connectors with the person's credentials, and asks it at each poll.
  The calls it makes are recorded by it, as `jig-watch`. When a watch ends and wake is enabled, it may resume the
  completed run that started it through `RunHost.resume`, recording `RunRecord.wake` and `WatchRecord.wake`; when
  notifications are enabled, it spawns the platform notifier with plain arguments and a minimal environment.
- `runs.start` and `runs.resume`: run git in the checkout (with fixed flags), the launcher's preflight, then the agent,
  detached, with the files above. A run that ends with the agent's result appends one `turn` record (`run-turn.ts`):
  the model from its first line, tokens and cost from its result, with `runId`, `ticket` and `agent`, so
  `jig lens --run` and a ticket's cost count it. It is marked `costFrom: "agent"` and `runTotal: true`: `jig usage` leaves it out when the
  run's session has a `turn` line for each message (the Claude Code hook writes those), so a run is counted once. `runs.stop`: signals the agent's process group.
- `mint-boot-url` with `open`: starts the person's browser through the UI's opener.
- `connectDaemon`: reads the files, connects to the socket.
- `daemon install`: writes the unit/plist through `replacePrivateFile` (plain `mkdir` for missing parents), reloads,
  verifies `FragmentPath`/`DropInPaths` (Linux), enables and restarts (unless `--no-start`), waits ready, and rolls back
  the file plus `daemon-reload` if a step fails; macOS also pre-creates/truncates `<state>/daemon/service.log` 0600.
  `daemon uninstall`: disables/boots out, removes the marked file/wants link, reloads/resets failed. `daemon start` and
  `restart` delegate to the manager when a Jig-marked unit matches this config and state folder, its entry is this CLI
  and no `--port` is given. `serve --service` scrubs its environment, uses `<state>/daemon` as `startCwd`, ignores
  SIGHUP and exits 78 on Linux / 0 on macOS for permanent refusals.

## Verification

- `node --test "packages/daemon/test/*.test.ts"` (includes `notify.test.ts`, `watch-wake.test.ts` and the wake parser
  and lifecycle notice tests)
- Never run by a test: live `notify-send` on a real desktop, live `/usr/bin/osascript` on a real Mac, and a paid agent
  woken by a real watch; tests inject the notifier and use fake launchers/children.
- `node --test packages/daemon/test/service-files.test.ts` (golden unit and plist, escapers and refusals,
  `systemd-analyze --user verify`, `plutil -lint` on macOS, durable environment and PATH, service exit mapping, watch
  child stdin EOF; also in the macOS CI job)
- `node --test packages/daemon/test/runs-reattach.test.ts` (daemon recovery in macOS CI and `npm run check:wsl2`)
- `node --test packages/cli/test/daemon-service.test.ts packages/cli/test/daemon-autostart.test.ts
  packages/cli/test/daemon.test.ts` (real `jig serve` processes and signals, install/uninstall with a fake manager
  runner and rollback at each step, delegation, autostart in status/doctor, light module audit with a unit fixture)
- `npm run check:cli` (the packed CLI: `daemon start`, `ui --json` attach, the live API, `daemon stop`, and
  `daemon install --dry-run --json` from the installed tarball writing nothing)
