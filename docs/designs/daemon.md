# The Jig daemon (`jig serve`)

* **Author:** Jig maintainers
* **Date:** 2026-12-11
* **Status:** Phase 1 built (the daemon core); Phase 2 built (runs: the registry, the Claude Code launcher, `jig work`
  and `jig runs`), not yet checked with a paid Claude Code run; Phase 3 built (watches), not yet checked against real CI
  servers or a real cluster; Phase 4A built (login service: `jig daemon install | uninstall` and `serve --service`),
  with live launchd bootstrap/bootout awaiting one manual Mac check; Phase 4B built (desktop notifications, watch wake
  and `ops.watch.auto`), with live notifications, a real desktop wake and live CI/cluster servers unverified; later
  phases proposed

## Overview

`jig ui` starts a workbench, and it stops when its terminal closes. Approval questions wait in the workbench, so
when nothing is open they have nowhere to go. The daemon is one long-lived process per state folder. It keeps the
workbench up on `127.0.0.1`, so `jig ui` opens it at once, and it tidies the state folder. It also keeps the
runs of agents it starts and the watches of the ops connector. This page records what Phase 1 does and why, what
Phase 2's runs do, and what Phase 3's watches do.

## What Phase 1 is

- `jig serve` runs the daemon in the foreground. `jig daemon start | stop | restart | status` runs it in the
  background, in a session of its own (`setsid`), with its output in `<state>/daemon/daemon.log`.
- The daemon hosts the workbench through `startUi`: on a port the system picks, or the one asked for with `--port` or
  `daemon.port`. A port in use is an error, never a reason to pick another, so a bookmarked address never reaches some
  other program.
- `jig ui` asks a running daemon for a fresh one-time address over its control socket, has the daemon open the
  browser, and ends. With no daemon it starts its own workbench, exactly as before.
- `jig status` and `jig doctor` report the daemon from its files alone.
- Once at start and then every hour it removes: spill files past `daemon.maintenance.spillDays` (14), approval files
  no one will read again, and a gone workbench's presence note. Records are kept unless `daemon.maintenance.recordDays`
  is set: a ticket can take months to reach production, and its records may be all the history there is.

Not in Phase 1: the run registry and `jig work`, watches, `jig daemon install` (Phase 4A now), Windows. Jig will
not offer a shared HTTP MCP gateway, in this phase or any later one. A gateway's state belongs to its session: the
folder, the agent, the session's yeses and its masks. And a token for one session would be readable by that session's
agent, which could use it against another session.

## Phase 2: runs

A run is one coding agent the daemon starts on one ticket in one checkout. The daemon owns runs and knows no agent: its
caller hands it launchers (`AgentLauncher`, in the protocol), each of which says how to start its agent governed, how
to read its output, and whether the agent's first line shows it governed. `jig serve` hands it the Claude Code
launcher; `jig work` starts a run and `jig runs` lists, shows, stops and resumes them. The workbench's **Runs** view also
lists them and shows each on its ticket, with a run's last words and errors, Stop while it goes, Reply once it ended, and a
Start form that reviews what it will start before asking the daemon through the same start function as `jig work`. With
no daemon running, the list and detail still read the files and the controls show the commands to copy.

- **Requests are checked in the daemon.** `runs.start` takes exactly `agent`, `ticket`, `repo`, `prompt`, `profile`,
  `allowDirty` and `via`. The checkout must be the top of a git checkout of this user's, not `/` or home, and hold no
  Jig folder, profile or secret store.
- **Git configuration before git.** `git status` runs `core.fsmonitor` and `filter.*.clean` from the repository's
  own configuration, in the unsandboxed daemon that holds the control token. So `git config --list` comes first, and a
  setting that runs a program refuses the run, by the same list the runtime uses (now in the policy package).
- **One truth for who runs where.** The daemon lock makes the daemon the only writer of `runs/`, so exclusivity (one
  run per ticket, case folded; one per checkout; at most `daemon.runs.maxConcurrent`, default 1) is a check of the
  daemon's map under one lock, not lock files that could go stale. A worktree is its own checkout.
- **Output to files, not pipes.** The agent's standard output and error are files the daemon opened for it in
  `run-streams/`, a secret folder that sandboxes hide (made before any sandbox, like `daemon/`). A daemon that stops
  or dies loses no line, and the agent never waits on the daemon. `runs/<runId>.json` holds numbers and identities
  only, since agents can read `runs/`: one ticket's agent must not read another's transcript.
- **Built from nothing.** The agent's environment passes identity, locale, the SSH agent and Jig's folders, a `PATH`
  with nothing inside the checkout, and a launcher's additions from a fixed list. A parent agent's labels and any
  session token stay out.
- **Governed before running.** A run is `starting` until its first line passes the launcher's check, and fails if it
  does not within 30 s. Output past `daemon.runs.streamCapMiB` (512) stops it.
- **Signals only to the agent.** A run keeps the agent's pid, start time and boot id; every signal is sent to its
  process group only after all three are checked again. A stop is SIGTERM, then SIGKILL after 10 s.
- **The daemon's stop never stops an agent.** A new daemon watches each going agent again before it is ready, by the
  same three, and reads its output from the start. `hello` lists the daemon's methods (`DAEMON_PROTOCOL` is 3 now), so a client
  tells a daemon without runs apart and says to restart it: running agents keep running.

**The Claude Code launch.** `claude -p --output-format stream-json --verbose --permission-mode acceptEdits
--permission-prompts none --setting-sources user --settings <pin> --allowedTools mcp__plugin_jig_gateway__* --no-chrome`,
with `--session-id <runId>` or `--resume <session>`, and the prompt on standard input.

- `--setting-sources user`: under `-p` a checkout's `.claude/settings.json` hooks and `.mcp.json` servers would run
  as the person with no trust question, and its `disableAllHooks` would turn Jig off. A trusted repository's team
  settings are dropped too; a list of trusted checkouts in `jig.json` could bring them back later.
- The pin (`{ disableAllHooks: false, enabledPlugins: { "jig@clawdbuilder": true }, sandbox: { enabled: true,
  allowUnsandboxedCommands: false } }`) beats user, project and local settings; managed settings beat it, so preflight
  reads them.
- `acceptEdits` with `--permission-prompts none`, not `dontAsk`: Jig's hook says nothing on an allow, so `dontAsk`
  would refuse every edit and shell command. Gateway tools are allowed by name because the gateway judges them itself.
- The profile (`CLAUDE_CONFIG_DIR`) is chosen by `jig work`, never inherited by the daemon: `--claude-config-dir`,
  `agents.claude-code.configDir`, the caller's `CLAUDE_CONFIG_DIR`, `~/.claude`. It is kept on the run, and a resume
  uses it again with the same checkout, where Claude Code keeps the session.
- The program is `agents.claude-code.command` (absolute; this user's or root's; others cannot write it; outside the
  checkout) or `claude` on the agent's `PATH`. Never an environment variable: `JIG_*` reaches the daemon from
  whoever started it.
- `agents.claude-code` is read again at every start, so a fixed setting applies without a restart.
- Preflight and attestation are in the adapter's EGM. The init line comes before the first model call, so the check
  almost always comes before the first tool call; it is a tripwire behind the flags and preflight, not the gate.

**To check with one paid run** before Phase 2 is called done: an edit in the checkout passes, a protected path is
denied with Jig's reason, a Jig ask is a `no-screen` deny, sandboxed Bash and `workflow status` pass; the plugin and
its gateway (`plugin:jig:gateway`) appear in init under `--setting-sources user`; the pin's `enabledPlugins` merges
with the user's; SIGTERM and SIGKILL to the group leave no sandbox or gateway processes; `--resume` keeps the session
id; and the `result` line's usage fields.

Not covered: an agent a person started by hand on the same ticket or checkout. A launched agent's hook judges with no
screen, so what would ask is denied. Records carry `runId` and `ticket` from the environment: attributed, not proven.

## Phase 3: watches

A watch waits for something outside: a pipeline, a pull request, a rollout. An agent starts one with `ci watch` or
`runtime watch` and goes on; the daemon polls it until it ends, also after the session.

- **The daemon loads no connector.** Polling needs the connectors and the person's credentials, and the daemon holds the
  control token. So it starts one program, the gateway bundle with `--watch`, and speaks JSON lines with it. That program
  ends after five minutes with nothing to watch and is started again after a failure, later each time.
- **Judged every time, with nobody to ask.** The program judges a watch at its start and at each poll as a read by an agent
  with no screen. A rule that asks refuses. A changed `jig.json` ends the program, and the next one reads the new file.
- **Three failed polls pause a watch**, and a locked secret store or a refusal does so at once. A paused watch is not
  polled until a person, or the agent whose watch it is, resumes it. The program's environment has no display and no
  D-Bus address, so no passphrase window opens from the background.
- **Files first.** `watches/<id>/` holds the record, what the polls remember and the events. It is a secret folder. Reading
  watches is reading those files, so `jig watches list` and the `jig` tool work with no daemon; the socket has
  `watches.start`, `watches.stop` and `watches.resume` only, and no method to read.
- **The agents' gateways are clients.** Each entry file hands its gateway or runtime `daemonWatchBackend`. It refuses a
  daemon that lacks the methods, speaks another `WATCH_PROTOCOL` or reads another `jig.json` folder, whose rules would not
  be the ones the call was judged by.
- **An agent has its own.** Labels (session, ticket, run) are set by the runtime, never by a call. The `jig` tool shows and
  changes the watches of the session and its ticket. `jig watches` shows all of them, for the person: in an agent's
  sandboxed shell the folder is empty, and outside one the shipped rule asks first.
- **What only the session knows.** The program has no `KUBECONFIG` and none of the variables `ops.passEnv` names. `runtime watch`
  is refused when the catalog names no kubeconfig and the session has one, and the `passEnv` values are kept with the watch. The
  daemon's own environment stays as narrow as it was.

Not in Phase 3: waking an agent when a watch ends, or telling it without being asked; starting a watch after a push
(`ops.watch.auto` is accepted and does nothing).

**Not covered by a test:** a real GitHub, GitLab, Jenkins or Concourse server, a real cluster, a cold `gpg-agent`, and macOS.

## Phase 4A: the daemon at login

`jig daemon install` is opt-in and explicit: on Linux it writes and enables a `systemd --user` unit at
`$XDG_CONFIG_HOME/systemd/user/jig-daemon.service` (default `~/.config/systemd/user/jig-daemon.service`), and on macOS a
launchd agent at `~/Library/LaunchAgents/io.github.clawdbuilder.jig-daemon.plist`. `jig daemon uninstall` disables or
boots it out, removes Jig's marked file and its wants link, and reloads. A file without the format-1 Jig marker is never
replaced or deleted. A systemd unit under a custom `XDG_CONFIG_HOME` is not yet covered by the policy engine's
`RUNS_LATER` agent-write protection, so install warns about it; the default unit folder and LaunchAgents already are.

- **The whole file is the plan.** Install shows the rendered unit/plist byte for byte, the manager commands, any manual
  daemon it will stop and any `PATH` entries it leaves out, asks like `jig setup`, exits 2 without a terminal and
  `--yes`, exits 1 on a decline, and never writes without a yes. `--dry-run` reads files only and spawns nothing.
  Uninstall has the same contract. Both refuse root, Windows/other platforms, foreign/symlink/masked files, drop-ins,
  an open standalone workbench, and a daemon that is starting or does not answer.
- **`serve --service` is the one command a manager runs.** It scrubs the environment with `scrubDaemonEnv`, forces
  `startCwd` and `runHost.startCwd` to `<state>/daemon` in code (never `$HOME`), ignores SIGHUP, writes no banner, and
  exits 78 on Linux (0 on macOS after logging) for permanent refusals (`config`, `socket-path`, `port`, `folder`,
  `port-in-use`, `workbench-open`, `running`, `not-answering`, `unsupported`), 1 for transient failures/crashes and 0
  for a clean stop.
- **Restarts are bounded and agents survive a service stop.** The systemd unit sets `Type=exec`, `KillMode=process`,
  `OOMPolicy=continue`, `StartLimitIntervalSec=300`, `StartLimitBurst=5`, `Restart=on-failure`, `RestartSec=5`,
  `RestartPreventExitStatus=78` and `UMask=0077`; there is no `StandardOutput=append:` (the daemon keeps its own
  redacted rotating `daemon.log`; crash output goes to journald). The launchd plist sets `RunAtLoad`,
  `KeepAlive={ SuccessfulExit: false }`, `AbandonProcessGroup`, `Umask=63`, empty `NODE_OPTIONS`/`NODE_PATH`/`DYLD_*`,
  and `StandardOutPath`/`StandardErrorPath` to a separate `<state>/daemon/service.log` (0600, pre-created and truncated
  at install). Detached `jig work` runs and their process groups are not killed by stopping the service.
- **Static values are escaped on their own terms.** Systemd has three distinct escapers (`ExecStart=` doubles `%` and
  `$`, `Environment=` doubles `%` but leaves `$` for the environment, `WorkingDirectory=` doubles `%` unquoted with
  literal `\`/`$`), and the plist uses XML 1.0 escaping. NUL, CR, LF and all control characters are refused everywhere;
  `ExecStart` executables may not start with `@ - + ! :`. The format-1 metadata line is machine-read; in an XML comment
  every hyphen is written `\u002d` so `--` cannot appear.
- **Durable environment only.** Unlike an ephemeral `jig daemon start`, a unit persists across reboots, so install writes
  only `JIG_CONFIG_DIR`, `JIG_STATE_DIR`, filtered `PATH`, `PASSWORD_STORE_DIR`, `GNUPGHOME`, absolute
  `XDG_{CONFIG,DATA,STATE,CACHE}_HOME`, and `LANG`/`LC_*` on macOS (plus `UnsetEnvironment`/empty loader variables). It
  never writes session-ephemeral `DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY`, `DBUS_SESSION_BUS_ADDRESS`, `SSH_AUTH_SOCK`,
  `WSL_*`, `XDG_RUNTIME_DIR`, `XDG_SESSION_*`, arbitrary `JIG_*` or tokens. `PATH` drops relative, missing,
  world-writable, temporary (`/tmp`, `/var/tmp`, `/run`, `TMPDIR`) and project-folder entries, but never home or an
  ancestor of home.
- **Reinstall and lifecycle.** Linux probes `systemctl --user show -p UnitPath` (not `is-system-running`), writes through
  `replacePrivateFile` after plain `mkdir` of missing parents, runs `daemon-reload`, verifies `FragmentPath` is our file
  and `DropInPaths` is empty, `enable`, `reset-failed` (ignored), `restart` (even when already running, unless
  `--no-start`), and waits up to 10 s for `daemonFileStatus` to say running. Any failure after writing restores the old
  file or removes the new one and reloads. macOS boots out, enables, bootstraps with three tries, waits ready, and rolls
  back similarly. A live manual daemon is stopped cleanly over its socket before writing, listed in the plan; default
  `--no-start` leaves it alone. `install` never enables `loginctl enable-linger`: without linger, logout stops the user
  manager and the daemon (and on WSL the VM can stop when idle).
- **The manager owns a matching service afterwards.** `jig daemon stop` stays on the socket (its clean exit 0 stops
  systemd/launchd restarting it). `jig daemon start` and `restart` delegate to `systemctl --user reset-failed` + `start`/`restart`
  or `launchctl kickstart [-k]` (bootstrapping first if unloaded) when a Jig-marked file matches this config and state,
  runs this CLI entry and was not given `--port`. A port flag, a different unit entry, a different config/state folder
  (manual fallback with a note), or an unreachable manager (error) are never a silent second kind of daemon.
- **`status` and `doctor` stay file-only and light.** `status` and `daemon status` always carry
  `autostart: null | { manager, file, enabled, matchesThisConfig }` and print one line only when installed. `doctor`
  reports marker/symlink info, missing node/entry, changed node/entry, re-rendered bytes differing (edited or old
  format), drop-ins, a missing `<state>/daemon`, another config/state folder as info naming both, disabled state
  (Linux) and not-running info with the manager status command; its version-mismatch fix is `jig daemon install` when
  the unit runs another entry, else `jig daemon restart`. It never spawns systemctl/launchctl.
- **Not checked yet:** live launchd bootstrap/bootout on a real Mac (CI runs the service-file tests with `plutil -lint`,
  and unit tests drive launchd with a fake runner; do one manual install/stop/uninstall pass before relying on it).
  macOS privacy controls can also deny a background agent access to Desktop, Documents and Downloads. A systemd user
  manager under a desktop that does not import `DISPLAY`/`WAYLAND_DISPLAY` cannot open a browser from `jig ui`; it
  already falls back to `--print`.

## Phase 4B: notifications, watch wake and `ops.watch.auto`

- **Desktop notifications are off by default** (`daemon.notifications.enabled`). When enabled, a watch that ends
  (`passed`, `failed`, `timed-out`, `error`; never `stopped`), pauses (`locked`, `denied`, `errors`, `invalid`,
  `unknown-kind`, `child`) or stalls, and a run that ends `completed` or `failed` (never `stopped`), are shown with a
  fixed title and a short outcome/code line; no summary, details, links, prompt or secret is shown, control/ANSI/bidi
  characters are stripped, text is capped, bursts are coalesced, the rate is capped and pending timers are dropped on
  stop. Linux runs `notify-send` (`--` before the arguments, no shell) only when not WSL and `DISPLAY`, `WAYLAND_DISPLAY`
  or `DBUS_SESSION_BUS_ADDRESS` is set, with a minimal environment and a `PATH` without agent-writable folders; macOS
  runs `/usr/bin/osascript` with `on run argv`, never string interpolation. WSL shows no toast in this phase. Headless
  environments, WSL and Windows do nothing. Tests inject a `NotificationSink`; a real notifier is never started unless
  notifications are enabled and no sink is injected.
- **The login service cannot show notifications on Linux.** A systemd `--user` unit installed by `jig daemon install`
  does not carry `DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY` or `DBUS_SESSION_BUS_ADDRESS` (Phase 4A's durable
  allow-list), so notifications are skipped under the login service; a daemon started from a desktop session can show
  them. `jig doctor` says so when notifications are enabled. A manual macOS launchd agent runs in the user's GUI session.
- **A watch can wake the run that started it** (`daemon.watches.wake`, off by default; `on` defaults to `passed`,
  `failed` and `timed-out`; `maxDepth` 3). A run is eligible only if it is `completed`, has an `agentSessionId`, is in
  this state folder's run registry, and its ticket and agent labels match the watch's attributed labels. A run still
  active is skipped (`run-active`), never queued; a failed or stopped run is skipped; a busy ticket/checkout or
  capacity refusal is recorded (`refused`) and never retried. Wake resumes through the normal `RunHost.resume` rules
  (same checkout, branch and profile; never `allowDirty`), so the resumed agent is governed as before. The watch
  record keeps `wake { at, status, reason?, runId? }`; `pending` is written with `done`, `waking` before `resume`, and
  a daemon restart marks a leftover `waking` `skipped (interrupted)` and never retries it, so a watch is woken at most
  once. The resumed run records `wake { watchId, depth }`, and a chain past `maxDepth` stops. The wake prompt frames the
  watch summary/details as untrusted data with a fresh random tag, a fixed data-not-instructions header and bounded
  bytes; it never contains the spec, state or secrets. Wake requires a daemon and a real launcher; `jig watches show`
  and the `jig` tool `watch_show` show the wake.
- **`ops.watch.auto` is off by default and scoped to ops's own writes.** After a successful `deploy run`/`rollback`
  (with a known version) it starts an `ops-rollout` watch; after a successful `ci rerun`/`trigger` whose reply names
  the run, pipeline or build it starts an `ops-ci` watch. Jenkins trigger and lost/replies without an id skip with a
  note; a `git push` does not start a watch. Every attempt is fail-soft: a missing daemon, a rule refusal, a capacity
  cap, a session-only `KUBECONFIG` or an unkeepable `ops.passEnv` value leaves the write successful and appends one
  short note. Starting goes through `jig.watches.start`, so the daemon judges the watch read with no screen and never
  bypasses policy.

## Security model

Who can reach the daemon, and with what:

| Who | Control socket | Workbench |
| --- | --- | --- |
| An agent's shell in the OS sandbox | No: `<state>/daemon` is a secret folder (a tmpfs on Linux; file reads and Unix sockets denied on macOS) | Only with an address, which it cannot mint |
| An agent's file tools with Jig's hook | No: the folder is a secret folder of the policy engine | Same |
| An unsandboxed shell of the same user | Yes: that is the user | Same |
| Another user | No: the folder is 0700, the socket and token 0600, and the client checks them | No session without an address |
| A web page | No: a browser cannot reach a Unix socket | Host and Origin checks, a token in the fragment |

So the socket carries nothing stronger than the user's account: `hello`, `status`, `stop`, `mint-boot-url`, and the
methods of runs and watches. It cannot answer an approval, loosen a rule, write a setting or return a secret. Minting an address is the strongest of
these, because a workbench session can answer approval questions (passkeys are off for now). That is why:

- every request needs the token from `<state>/daemon/token` (0600, new at every start, compared in constant time).
  The OS sandbox already keeps agents out, and the token is a second lock behind it;
- `jig ui` prints the full address only with `--print` or `--json`, so it does not land in a terminal transcript;
- a shipped policy rule asks a person before an agent's shell runs `jig` or `jig-v2` with `serve`, `daemon`, `ui`, `work`,
  `runs stop`, `runs resume` or `watches`.

The client checks the server in turn. The folder must be this user's and 0700, the socket a socket of this user's,
and the token file 0600. The nonce `hello` gives must be the one in `state.json`. So a stale socket, or another
program listening there, is never mistaken for the daemon.

A detached daemon outlives whatever started it, maybe an agent's shell, and it holds the person's secrets. So
`jig daemon start` runs it as if it came from nowhere:

- Node itself (`process.execPath`) with no Node flags, running the installed `jig` with links resolved. It refuses a
  `jig` in npx's cache, which npm deletes under running programs.
- Its working folder is `<state>/daemon`.
- Its environment is an allow-list: `HOME`, `USER`, `LOGNAME`, `LANG`, `LC_*`, `TZ`, `XDG_*`, `JIG_*`,
  `PASSWORD_STORE_DIR`, `GNUPGHOME`, `SSH_AUTH_SOCK`, and what the browser opener needs (`DISPLAY`,
  `WAYLAND_DISPLAY`, `XAUTHORITY`, `DBUS_SESSION_BUS_ADDRESS`, `WSL_DISTRO_NAME`, `WSL_INTEROP`). `NODE_*`, `LD_*`,
  `DYLD_*`, `BROWSER` and `GPG_TTY` never pass.
- Its `PATH` keeps only absolute folders outside the folder the start was run from.

One consequence: the workbench under the daemon sees that environment, so a connection whose secret is an `env:`
reference set only in a shell shows as missing there.

A login service (`jig daemon install`) raises the stakes: a static unit/plist persists across reboots and logins, so it
writes only the durable allow-list above (no session tokens, display/bus addresses, arbitrary `JIG_*` or inherited
`NODE_OPTIONS`/`LD_*`/`DYLD_*`/`BROWSER`), filters `PATH` against temporary/world-writable/project folders, refuses
control characters and escapes every directive. The service file itself is a startup program; Jig never replaces or
deletes a file without its format-1 marker, and refuses drop-ins that could override it. The default
`~/.config/systemd/user` and `~/Library/LaunchAgents` folders are already in the policy engine's `RUNS_LATER` agent
write protection; a unit under a custom `XDG_CONFIG_HOME` is not yet protected and install warns about it.

## Lifecycle

**One per state folder.** Node has no `flock`, so the lock is a file made with O_CREAT|O_EXCL. A lock whose process is
gone is taken over under a second O_EXCL file, `lock.takeover`, so takers go one at a time. The taker reads the lock
again, renames it aside, checks that it renamed the dead lock it judged (anything else goes back), and removes it.
Then every starter tries O_EXCL again. Renaming alone was the first design, and a test of eight parallel starters
showed two winners. A slow taker could rename a lock that a faster one had just made, and a third starter could slip
in before it was put back. The daemon also checks that the lock is still its own before it writes `state.json`. A
live holder is never signalled: pids are reused.

**Start.** The steps, in order:

1. The signal handlers come first.
2. Then come the platform check (none on Windows), the socket path length check (never a `/tmp` fallback), the
   folder and the lock.
3. The UI is loaded. A start is refused if `approvals/workbench.json` names another live process, so a daemon never
   takes over the questions of an open `jig ui`.
4. The token is written and the workbench started.
5. The control socket is made under umask 077 and then chmod 0600.
6. `state.json` is written, and the readiness is reported. A detached child reports it over IPC (`{ ready, origin, port,
   pid }` or `{ error }`) and disconnects. The parent waits up to 10 s, then stops a child that is not ready and shows
   the end of its log.

**Stop.** `jig daemon stop` asks over the socket and waits up to 10 s for the process to end. `--force` sends SIGTERM,
never SIGKILL. It sends it only to a process whose command line (`/proc/<pid>/cmdline`, or `ps -o command=` on
macOS) names jig and `serve`. A clean stop closes the workbench, which removes its presence note, and the control
server. Then it removes `state.json`, the socket and the token, and the lock last.

**Signals.** `jig serve` in the foreground stops on SIGINT, SIGTERM and SIGHUP, like `jig ui`: a process that ignored
its terminal closing would be an orphan nobody chose. The detached child stops on SIGINT and SIGTERM and ignores SIGHUP.

**Upgrades.** The CLI is split into chunks whose names change with every build, and `npm i -g` replaces them under a
running daemon. So the daemon loads everything it will need at start: the UI, and its own modules as static imports.
`hello` carries `cliVersion` and `protocol`. `jig ui` refuses a daemon of another version, and `jig doctor` warns;
both say to run `jig daemon restart`.

## Attaching

`jig ui`, in this order:

1. With no daemon (no `state.json`, or its process is gone), the standalone workbench starts, as before.
2. A daemon still starting: exit 1, try again.
3. `hello` within 1 s. A process that lives but does not answer: exit 1, with `jig daemon stop --force`. No second
   workbench is started.
4. The same state folder, `jig.json` folder, protocol and version, or exit 1. A daemon that shows another `jig.json`
   would show the wrong world. `--standalone` starts a workbench of its own all the same.
5. `mint-boot-url`: the daemon opens the browser unless `--no-open`, and `jig ui` prints the origin and ends.

## Open points

- The workbench's page files are read from disk for each request. After an upgrade under a running daemon the page can
  be newer than its server until `jig daemon restart`. Reading `ui-web/` into memory at start would close this. It
  needs a change in `packages/ui`.
- The macOS Seatbelt rules for Unix sockets in secret folders are checked by CI's macOS sandbox job. They have not been
  run on a Mac by hand.
- `lock.takeover` left by a taker that died is removed once its process is gone and it is 30 s old. Two starters that
  find such a file at the same moment could in theory both remove it. The daemon's `stillMine` check before
  `state.json` stops the one that lost its lock.
