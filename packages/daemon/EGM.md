# packages/daemon

## Overview

`@clawdbuilder/jig-daemon`: the daemon behind `jig serve` and `jig daemon`. One process per state folder keeps the
workbench (`@clawdbuilder/jig-ui`) up on `127.0.0.1`, so `jig ui` opens it at once and approval questions always have
a page to wait in. It answers a private control socket and tidies the state folder. It is private and bundled into
`@clawdbuilder/jig-cli`. The design and its reasons: [docs/designs/daemon.md](../../docs/designs/daemon.md). Parent:
[root](../../EGM.md).

## Interface

Three entry points, so that what a light command loads stays light:

- **`./files`** (`src/files.ts`, with `src/config.ts`): the daemon's files without a socket, for `jig status`,
  `jig doctor` and the first look of `jig ui`. `daemonPaths(stateDir)`, `readDaemonState`, `readDaemonLock`,
  `readLockFile`, `daemonFileStatus` (`running`, `starting`, `stale`, `none`), `pidAlive`, `readPrivateText` (a
  plain file of this user's, 0600, not a link, size capped), `socketPathProblem` (`sun_path`: shorter than 108 bytes on
  Linux, 104 on macOS), `DAEMON_PROTOCOL`, `NONCE`; `parseDaemonSection`, `isPort`, `DEFAULT_SPILL_DAYS` (14).
- **`./client`** (`src/client.ts`, `src/wire.ts`): `connectDaemon(stateDir, { timeoutMs })` checks the folder (this
  user's, 0700, not a link), the socket (a socket of this user's) and the token file (0600) before it connects, sends
  `hello`, and checks its nonce and pid against `state.json`. It gives a `DaemonClient` with `state`, `hello`,
  `status()`, `stop()` and `mintBootUrl({ open })`. Errors are a `DaemonClientError` with a `code`: `no-daemon`,
  `starting`, `unsafe`, `not-answering`, `wrong-daemon`, `refused`. `waitForExit(pid, ms)`.
- **`.`** (`src/index.ts`): the server. `startDaemon(options)` (`serve.ts`) gives a `RunningDaemon` (`state`,
  `stopped`, `stop(reason)`) or throws a `DaemonStartError` with a `code`: `unsupported` (Windows), `socket-path`,
  `port`, `folder`, `running`, `starting`, `not-answering`, `workbench-open`, `port-in-use`, `lock-lost`. Also
  `acquireLock` and `ensureDaemonDir` (`lock.ts`), `listenControl` is internal (`control.ts`), `runMaintenance` and its
  steps (`maintenance.ts`), `scrubDaemonEnv` and `daemonSearchPath` (`env.ts`), `openLogFd` and `rotateLogIfFull`
  (`log.ts`), and everything of `./files`.

`StartDaemonOptions`: `stateDir`, `configDir`, `cliVersion`, `settings` (from `parseDaemonSection`), `port` (wins
over `settings.port`; default 0, a port the system picks), `loadUi` (how the workbench is loaded: at start, once),
`source(ui)` (its `UiSource`), `openUrl(ui, url)` (default: the UI's opener), `now`, `platform`, `alive`.

### The control protocol (`wire.ts`)

One JSON object per line over `<stateDir>/daemon/control.sock`, one request and one reply per connection, lines capped
at 64 KiB. A request is `{ id, token, method, params? }`; a reply `{ id, ok: true, result }` or
`{ id, ok: false, error: { code, message } }`. Methods: `hello` (pid, nonce, protocol, cliVersion, stateDir, configDir,
origin, port, startedAt), `status` (also uptime, listeners and the last tidy-up), `stop` (answers, then stops), and
`mint-boot-url` (`{ open }` gives `{ origin, url, opened }`: a new one-time address, opened by the daemon's opener).

### Files (`<stateDir>/daemon/`, 0700, a secret folder of the policy engine)

| File | Mode | What |
| --- | --- | --- |
| `lock` | 0600 | `{ version, pid, nonce, startedAt }`, made with O_CREAT\|O_EXCL |
| `lock.takeover` | 0600 | `{ pid }`, for the moment a dead holder's lock is removed |
| `control.sock` | 0600 | the control socket, made under umask 077 |
| `token` | 0600 | 32 random bytes, base64url, new at every start |
| `state.json` | 0600 | `DaemonState`, written whole once the daemon is ready |
| `daemon.log`, `daemon.log.1` | 0600 | the log, redacted, 1 MiB each at most |

### Settings (`daemon` in `jig.json`)

`port` (0 to 65535), `maintenance.spillDays` (1 to 3650, default 14) and `maintenance.recordDays` (1 to 3650, no
default: records are never deleted unless it is set). Any other key is a problem, and `jig serve` does not start.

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
- **Imports**: protocol, policy, `node:` modules, and `@clawdbuilder/jig-ui` as `import type` only (the caller hands the
  module in). `files.ts` and `config.ts` load no network module; `client.ts` and `wire.ts` no `node:http`.

## Side effects

- `startDaemon`: the files above; a server on `127.0.0.1` (the workbench, with its presence note in
  `<stateDir>/approvals/`); the control socket. Hourly, and once at start: deletes spill files older than `spillDays` in
  `<stateDir>/spill/*/` and `<stateDir>/spills/*/` (and the session folders they empty), approval questions that
  expired over 10 minutes ago or whose gateway is gone, answers whose question is gone, the presence note of a
  workbench that is gone, and with `recordDays` the old record files.
- `mint-boot-url` with `open`: starts the person's browser through the UI's opener.
- `connectDaemon`: reads the files, connects to the socket.

## Verification

- `node --test "packages/daemon/test/*.test.ts"`
- `node --test packages/cli/test/daemon.test.ts` (real `jig serve` processes and signals, `jig daemon` start to stop)
- `npm run check:cli` (the packed CLI: `daemon start`, `ui --json` attach, the live API, `daemon stop`)
