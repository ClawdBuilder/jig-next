# packages/daemon

## Overview

`@clawdbuilder/jig-daemon`: the daemon behind `jig serve` and `jig daemon`. One process per state folder keeps the
workbench (`@clawdbuilder/jig-ui`) up on `127.0.0.1`, so `jig ui` opens it at once and approval questions always have
a page to wait in. It answers a private control socket, starts and watches coding agents on tickets (runs) through the
launchers its caller hands in, and tidies the state folder. It is private and bundled into
`@clawdbuilder/jig-cli`. The design and its reasons: [docs/designs/daemon.md](../../docs/designs/daemon.md). Parent:
[root](../../EGM.md).

## Interface

Four entry points, so that what a light command loads stays light:

- **`./files`** (`src/files.ts`, with `src/config.ts`): the daemon's files without a socket, for `jig status`,
  `jig doctor` and the first look of `jig ui`. `daemonPaths(stateDir)`, `readDaemonState`, `readDaemonLock`,
  `readLockFile`, `daemonFileStatus` (`running`, `starting`, `stale`, `none`), `pidAlive`, `readPrivateText` (a
  plain file of this user's, 0600, not a link, size capped), `socketPathProblem` (`sun_path`: shorter than 108 bytes on
  Linux, 104 on macOS), `DAEMON_PROTOCOL` (2), `NONCE`; `parseDaemonSection`, `isPort`, `DEFAULT_SPILL_DAYS` (14),
  `runSettingsOf`, `DEFAULT_RUN_SETTINGS`.
- **`./runs-files`** (`src/runs-files.ts`): the run records without a socket, for `jig status` and `jig runs`.
  `readRunRecord(stateDir, runId)`, `readRunRecords(stateDir)` (newest first), `readRunSummary(stateDir, runId)` (the
  agent's last words and errors, redacted, from the secret `run-streams/`), `parseRunRecord` (field by field; an
  unknown field is dropped, a wrong one refuses the record), `runRecordFile`, `runStreamFiles`, `isActiveRun`,
  `RUNS_DIR`, `RUN_STREAMS_DIR`. `node:fs` and `node:path` only: it starts no program.
- **`./client`** (`src/client.ts`, `src/wire.ts`): `connectDaemon(stateDir, { timeoutMs })` checks the folder (this
  user's, 0700, not a link), the socket (a socket of this user's) and the token file (0600) before it connects, sends
  `hello`, and checks its nonce and pid against `state.json`. It gives a `DaemonClient` with `state`, `hello`,
  `status()`, `stop()`, `mintBootUrl({ open })` and `runs` (`start`, `list`, `get`, `stop`, `resume`; a start or a
  resume waits up to 30 s). `runsProblem(hello)` says, in words a person acts on, when the daemon is too old to run
  agents (`jig daemon restart`: running agents keep running). Errors are a `DaemonClientError` with a `code`:
  `no-daemon`, `starting`, `unsafe`, `not-answering`, `wrong-daemon`, `refused` (with `reason`, a run's refusal code),
  `outdated`. `waitForExit(pid, ms)`.
- **`.`** (`src/index.ts`): the server. `startDaemon(options)` (`serve.ts`) gives a `RunningDaemon` (`state`,
  `stopped`, `stop(reason)`) or throws a `DaemonStartError` with a `code`: `unsupported` (Windows), `socket-path`,
  `port`, `folder`, `running`, `starting`, `not-answering`, `workbench-open`, `port-in-use`, `lock-lost`. Also
  `acquireLock` and `ensureDaemonDir` (`lock.ts`), `listenControl` is internal (`control.ts`), `runMaintenance` and its
  steps (`maintenance.ts`), `scrubDaemonEnv` and `daemonSearchPath` (`env.ts`), `openLogFd` and `rotateLogIfFull`
  (`log.ts`), and everything of `./files`.

`StartDaemonOptions`: `stateDir`, `configDir`, `cliVersion`, `settings` (from `parseDaemonSection`), `port` (wins
over `settings.port`; default 0, a port the system picks), `loadUi` (how the workbench is loaded: at start, once),
`source(ui)` (its `UiSource`), `openUrl(ui, url)` (default: the UI's opener), `launchers` (each an `AgentLauncher` of
the protocol, by name; none: `runs.start` says there is no launcher), `runHost` (how runs are watched, for tests),
`now`, `platform`, `alive`.

### The control protocol (`wire.ts`)

One JSON object per line over `<stateDir>/daemon/control.sock`, one request and one reply per connection, lines capped
at 64 KiB. A request is `{ id, token, method, params? }`; a reply `{ id, ok: true, result }` or
`{ id, ok: false, error: { code, message } }`. Methods: `hello` (pid, nonce, protocol, cliVersion, stateDir, configDir,
origin, port, startedAt, methods), `status` (also uptime, listeners, the last tidy-up and how many runs are going),
`stop` (answers, then stops), `mint-boot-url` (`{ open }` gives `{ origin, url, opened }`: a new one-time address,
opened by the daemon's opener), and the runs:

- `runs.start` (`{ agent, ticket, repo, prompt?, profile?, allowDirty?, via? }`) answers the `RunRecord` once the
  agent's process is started (`starting`); `runs.get` says when it is `running`.
- `runs.resume` (`{ runId, prompt?, allowDirty?, via? }`): a new run that continues an ended run's agent session, in
  the same checkout with the same profile.
- `runs.get` and `runs.stop` (`{ runId }`); `runs.list` (`{ limit? }`): at most 100 runs, newest first, as few
  fields as a list needs, cut to fit one line, with `more` when it left runs out.

A refused run is `{ code: "run-refused", message, reason }`, where `reason` is `bad-request`, `no-launcher`,
`not-found`, `ended`, `not-ended`, `repo`, `git-config`, `dirty`, `ticket-busy`, `repo-busy`, `at-capacity`,
`preflight` or `stopping`. A start or a resume may take up to a minute before the socket closes the connection.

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

### Settings (`daemon` in `jig.json`)

`port` (0 to 65535), `maintenance.spillDays` (1 to 3650, default 14), `maintenance.recordDays` (1 to 3650, no
default: records are never deleted unless it is set), `runs.maxConcurrent` (1 to 8, default 1: two runs could race on
a workflow's holds file until its writes take a lock), `runs.streamCapMiB` (1 to 4096, default 512) and
`runs.streamDays` (1 to 3650, default 14). Any other key is a problem, and `jig serve` does not start. Settings are
read at start: a change needs `jig daemon restart`.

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
- **Imports**: protocol, policy, `node:` modules, and `@clawdbuilder/jig-ui` as `import type` only (the caller hands the
  module in). No adapter: an agent's launcher is handed in. `files.ts`, `config.ts` and `runs-files.ts` load
  `node:fs` and `node:path` only (`run-parts.test.ts`); `client.ts` and `wire.ts` no `node:http`.

## Side effects

- `startDaemon`: the files above; a server on `127.0.0.1` (the workbench, with its presence note in
  `<stateDir>/approvals/`); the control socket. Hourly, and once at start: deletes spill files older than `spillDays` in
  `<stateDir>/spill/*/` and `<stateDir>/spills/*/` (and the session folders they empty), approval questions that
  expired over 10 minutes ago or whose gateway is gone, answers whose question is gone, the presence note of a
  workbench that is gone, with `recordDays` the old record files, and the files in `run-streams/` of runs that have
  ended, past `runs.streamDays`. It makes `runs/` and `run-streams/` (0700) and watches the runs left going.
- `runs.start` and `runs.resume`: run git in the checkout (with fixed flags), the launcher's preflight, then the agent,
  detached, with the files above. A run that ends with the agent's result appends one `turn` record (`run-turn.ts`):
  the model from its first line, tokens and cost from its result, with `runId`, `ticket` and `agent`, so
  `jig lens --run` and a ticket's cost count it. It is marked `costFrom: "agent"` and `runTotal: true`: `jig usage` leaves it out when the
  run's session has a `turn` line for each message (the Claude Code hook writes those), so a run is counted once. `runs.stop`: signals the agent's process group.
- `mint-boot-url` with `open`: starts the person's browser through the UI's opener.
- `connectDaemon`: reads the files, connects to the socket.

## Verification

- `node --test "packages/daemon/test/*.test.ts"`
- `node --test packages/cli/test/daemon.test.ts` (real `jig serve` processes and signals, `jig daemon` start to stop)
- `npm run check:cli` (the packed CLI: `daemon start`, `ui --json` attach, the live API, `daemon stop`)
