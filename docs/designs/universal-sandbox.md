# Universal outer sandbox (`jig run` and unified `jig work`)

* **Author:** Jig maintainers
* **Date:** 2026-12-16
* **Status:** Phases 5A and 5B built (5A: worktree/multi-repo/allowWrite git discovery and audit fixes, one-shot MCP
  socket and `jig-mcp-bridge`, outer session supervisor `@clawdbuilder/jig-sandbox/session`; 5B: host LLM auth proxy
  with AWS SigV4 `@clawdbuilder/jig-sandbox/llm-proxy`, Linux/macOS LLM & hook relay sockets, periodic workspace audit,
  `sandbox.llmAuth` policy floor, Claude Code outer hook broker + `jig-hook-outer` + read-only plugin overlay preserving
  `plugin:jig:gateway`, thin `@clawdbuilder/jig-codex` adapter and launcher, interactive `jig run`, Linux PTY/TIOCSTI
  tests and packed `check:cli` outer-sandbox verification). Phase 5C is planned, not built. Linux bubblewrap and macOS
  Seatbelt CI verified Phase 5A; real paid agent runs and real Bedrock calls remain unverified (see
  [Open points](#open-points-and-unverified-items)).

## Overview and motivation

Today Jig has two sandboxing stories. Pi and OpenCode run their shells in `@clawdbuilder/jig-sandbox`; Claude Code
relies on its own sandbox, set up by `jig setup`, because a `PreToolUse` hook cannot change how `Bash` executes. That
split has two costs:

- **Per-agent workarounds.** Claude Code's sandbox locks `.git` more coarsely than Jig's. Real workflows such as
  `git worktree add` fail with `Read-only file system` on `.git/worktrees`, and every other agent brings its own inner
  sandbox and approval model.
- **No shared answer for new agents.** Adding Codex CLI, or any later agent, under the per-agent approach would add
  another sandbox stack with its own gaps and `.git` rules.

The core change: wrap **any** coding agent process from the **outside** in one Jig OS sandbox (`bwrap` on Linux,
`sandbox-exec` on macOS), while keeping every privileged Jig service on the host outside the sandbox:

- the session's own `jig-gateway` (connectors, upstreams, secrets, approvals, masks, records);
- the filtered network proxy;
- the LLM auth proxy (API key, bearer and Bedrock SigV4);
- the hook/record broker and the host-side workspace audit.

They reach the sandbox per session over private Unix sockets (Linux) or Unix/loopback sockets with per-session
capabilities (macOS).

What this fixes:

- **Claude Code worktrees.** Jig's sandbox locks `.git/config`, `.git/hooks`, `.git/info/attributes` and worktree
  pointers individually while keeping `.git/worktrees` writable and making a worktree's external git directory
  writable for `git commit`. The audit fixes below make `git worktree add` work as well.
- **Codex and future CLIs.** They need no Jig hook system and no in-process runtime. The outer sandbox confines the
  process; the host gateway serves Jig tools; the host LLM proxy hides provider credentials. A new agent is an adapter
  for detection, setup, profile paths and launcher arguments, not a new security stack.
- **One policy, one audit.** `jig.json`, protected paths, secret stores, connectors, approvals and records stay in one
  place on the host, read by the same policy engine and gateway for every agent.

Invariants this design keeps:

- **Never one shared MCP gateway across sessions** (`docs/designs/daemon.md`). Every session keeps its own host-side
  gateway with its own `cwd`, ticket, session approvals, masks and records. A token for one session would be readable
  by that session's agent and is not a cross-session credential.
- **Fail closed.** If the outer sandbox is enabled and cannot start, no outer agent runs. An extended file's
  `required: true` floor stays in force. Only the person's own `jig.json` may set `sandbox.enabled: false`, and an
  outer run with it off is loud and unsandboxed, never silent.
- **No regression** to bare `claude`, `pi`, `opencode`, existing `jig work` or `jig setup` while Phases 5A–5C land.
- **No `packages/ui/**` work in Phase 5.** The workbench sees the same approvals, records and status; any future UI
  touchpoints are interfaces only.
- **Zero npm dependencies in the sandbox.** SigV4 and the host auth proxy use `node:crypto`/`node:http`/`node:https`;
  `./pure` stays free of network modules.

## Architecture and package DAG

### Who supervises a session

- **`jig run <agent>` is supervised by the foreground CLI process on the host.** The supervisor owns the terminal,
  signals, resize, exit status and cleanup. It works with no daemon running, and it survives `jig daemon restart`
  because the daemon is not in its lifecycle. It uses the daemon opportunistically: the host gateway keeps watches
  through `daemonWatchBackend`, and approvals use the same file handshake as today (`<state>/approvals/workbench.json`
  plus questions/answers) whether the workbench is hosted by the daemon or a standalone `jig ui`.
- **The daemon never starts interactive agents.** It has no terminal, its lifetime is independent of the terminal, it
  runs under systemd/launchd with a scrubbed environment, and its control protocol carries no PTY. Adding interactive
  ownership there would mix background service lifecycles with foreground terminal lifecycles.
- **Headless `jig work` keeps the daemon as owner of the run, and uses the same supervisor.** The launcher the CLI
  hands to the daemon returns a `LaunchCommand` that starts the shared supervisor program with the inner agent's
  command, args, env, workspace, profile and host program paths. The daemon still opens the prompt stdin and
  `run-streams/` stdout/stderr files itself (`run-spawn.ts`); the supervisor inherits those descriptors and gives them
  to `bwrap`/`sandbox-exec`. Supervisor diagnostics go to stderr; stdout carries only the agent's stream. The daemon
  keeps its pid/process-group checks, `SIGTERM` then `SIGKILL`, output tailing and `reattach()` logic. `jig work` runs
  can outlive the daemon, as today.

### Package DAG

- **`packages/sandbox` gains `./session`** (`src/session.ts`, `src/session-main.ts`). It imports only protocol, policy
  and `node:` modules (`child_process`, `fs`, `path`, `os`, `net`, `crypto`, `tty`). It imports no gateway, runtime,
  connector or MCP. The gateway, LLM proxy, MCP bridge, optional hook broker and agent binary are **program entry
  paths** handed in and spawned as children, the same pattern as the daemon's handed-in `watchEntry`.
- **`packages/sandbox` gains `./llm-proxy`** next to `./proxy` (`src/llm-proxy.ts`, `src/llm-proxy-main.ts`): host-side
  HTTP reverse proxy with `node:http`, `node:https`, `node:crypto`. Never in `./pure` and never in the main index.
- **`./pure` is unchanged**: no `node:http`, `https`, `net`, `tls`, `dns`, `dgram` or `http2`.
- **`packages/cli`** loads `@clawdbuilder/jig-sandbox/session` with `await import()` inside the `run` command only, so
  `jig status`, `jig doctor`, `jig help`, `jig lens`, `jig usage`, `jig work` (client side) and the rest stay light.
  `scripts/build-cli.mjs`'s `NOT_AT_START` stays intact; `packages/cli/test/module-audit.ts` gains checks that normal
  commands neither load session nor `node:net`. Published CLI builds separate artifacts beside `jig.mjs`:
  `dist/jig-session.mjs`, `dist/jig-mcp-bridge.mjs`, `dist/jig-llm-proxy.mjs`, and the outer hook bundle.
- **`packages/daemon`** keeps its stated invariant: protocol, policy, `node:` modules, ui types; no gateway, runtime,
  connector, MCP or adapter. Add `@clawdbuilder/jig-sandbox/session` (or the package's `/session` entry) to the allowed
  daemon imports in `AGENTS.md`; it brings no gateway/runtime/connector/MCP code. It is used only on the server/run
  path, never by `files.ts`, `config.ts`, `runs-files.ts`, `watches-files.ts` or `service-files.ts`. If the owner
  rejects even that edge, the fallback is the same standalone supervisor program spawned by a CLI launcher wrapper;
  the daemon source then stays unaware of sandbox packages.
- **`adapters/claude-code`** keeps `dist/jig-hook.mjs` pure and gains outer-mode launcher/preflight/attestation and an
  outer hook bundle. **`adapters/codex`** is a small adapter. **Pi and OpenCode** keep their current paths through 5B;
  their outer mode is opt-in Phase 5C.
- **No shared gateway.** Each outer session has one host gateway child, with its own `--agent`, `--config-dir` and
  `--cwd`, using the gateway bundle built into the CLI (built-in connectors, watch backend, review offered only when
  the outer sandbox's network is not `open`). The gateway's records, approvals and masks belong to that session.

### Outer-sandbox attestation

A Claude init line with `sandbox_enabled: false` is expected in outer mode, so the existing Claude `attest` check
(`adapters/claude-code/src/launcher.ts`) cannot prove governance. The host supervisor writes a private 0600 readiness
record (or holds a per-session socket) showing that the probe passed, `bwrap`/`sandbox-exec` started, the MCP socket is
bound and the agent was launched inside it. The launcher/preflight checks that marker and fails closed when it is
missing, stale or the supervisor exited. A launcher's word alone is not attestation.

## Host–sandbox IPC

### One-shot MCP Unix socket and `jig-mcp-bridge`

- The host supervisor creates a per-session directory (`0700`) with a short path under `/tmp` (Linux/macOS `sun_path`
  limits are 108 and 104 bytes), listens on `mcp.sock` (`0600`) with backlog 1, and starts the host gateway child with
  its stdin/stdout pipes attached.
- On the **first accept**, the supervisor closes the listening socket and unlinks the host path. A closed listener
  makes later `connect()` calls fail (`ECONNREFUSED`) even though the sandbox bind mount still shows the inode. The one
  accepted connection is piped to the gateway's stdio.
- Inside the sandbox, the agent's MCP configuration invokes `jig-mcp-bridge`: a tiny zero-dependency Node program
  (~50 lines) that connects stdin/stdout to `/tmp/.jig-mcp.sock` and exits nonzero on error. Both the bridge script and
  the Node binary must be trusted absolute paths outside every writable root; otherwise a repository can shadow
  `node` or rewrite the bridge.
- Linux mounts the host socket read-only: `bwrap ... --ro-bind <host mcp.sock> /tmp/.jig-mcp.sock`. This was verified
  on Linux: an `--ro-bind` Unix socket accepts `connect()` and exchanges data, while unlink inside fails `EBUSY` and
  overwriting fails `EACCES`. It is the same pattern `packages/sandbox/src/linux.ts` already uses for the filtered
  proxy socket.
- macOS uses a Seatbelt allowance for that one Unix socket path,
  `(allow network-outbound (remote unix-socket (literal (param "MCP_SOCK"))))`, with `-D MCP_SOCK=<canonical path>`,
  keeping `(deny network*)` for everything else and keeping secret-folder Unix socket denials last. The exact
  `literal (param ...)` acceptance must be verified in the macOS sandbox CI job. If it does not work, the fallback is
  `127.0.0.1:<port>` with a per-session dummy credential/handshake; loopback is reachable by Bash either way, so this
  is an exposure detail, not a stronger boundary.
- **Single connection only.** There is no multiplexing, no re-arming the same path, and no respawning the gateway on
  reconnect. If the bridge dies or the agent tries to restart its MCP server, Jig tools stop (`ECONNREFUSED`). That is
  fail-closed: the session is restarted (`jig run` again, or a new `jig work` run) with a fresh socket path. Pending
  workbench questions are settled by `gateway.stop()` when the gateway is stopped.

### Honest Bash-race threat model

A bind-mounted socket is reachable by **any** process inside the shared sandbox, not just the agent's MCP client:

- Paths are not secret: `/tmp/.jig-mcp.sock` and the host mount source are visible in `/proc/self/mountinfo`.
- A bearer token or path in agent environment/config is readable by Bash children (`/proc/self/environ`, profile
  files, cmdline). Permissions `0700`/`0600` stop other host users, not same-uid sandbox processes.
- `SO_PEERCRED` across bubblewrap gives the host PID, and host `/proc/<pid>/cmdline` is readable, but a Bash child
  can `exec` the same bridge binary; PID/ancestry/cmdline checks are spoofable. Use them as audit telemetry only, never
  as a security boundary.

If a persistent or multiplexed listener were left open, a prompt-injected `npm test`, a dependency `postinstall`
script or any model-run command could speak MCP directly:

- call every **read** tool without a human prompt (Jira, logs, Mongo, API GET, PR diffs, ops reads, review reads) and
  exfiltrate the result through workspace files or the LLM proxy;
- call writes the policy auto-allows or the session already allowed with “Allow for this session”; interactive or
  headless writes that need an answer still go to the workbench/form or fail with `no-screen`, so production writes
  and asks stay gated;
- spam schema-valid false gateway call records under the agent's name and interact with session state.

One-shot accept is therefore mandatory, not optional. It still leaves a **startup race**: a script that runs before
the agent opens MCP could connect first. In practice Claude Code, Codex and OpenCode initialize MCP servers during
session startup before the first tool call; tests assert the normal order and the design document states the residual
risk. No bearer-token story closes this race inside one uid/namespace; only a second boundary between agent and shell
children would, and that contradicts the single outer sandbox design.

The same reasoning applies to every persistent socket exposed to the sandbox: the hook broker (multi-connection by
nature) and the LLM proxy (HTTP client reaches a localhost URL). They are treated as untrusted endpoint consumers and
never as proof of caller identity.

### Host gateway lifecycle

The host gateway runs with the host filesystem, secrets, `<state>`, daemon socket and connectors. Its cwd is the
session workspace (`--cwd` or process cwd set by the supervisor). Its stdio is connected only to the accepted MCP
connection; its diagnostics go to stderr, never protocol stdout. When the agent exits, the supervisor closes the
gateway's input so `serveStdio` shuts down and `gateway.stop()` dismisses open questions and closes upstreams. If the
supervisor is killed with `SIGKILL`, stdin EOF still ends gateway/proxy children; a dead Unix socket left in `/tmp` is
removed by a stale-session sweep (daemon maintenance or next `jig run`), and holds no secret (the directory is 0700).

## Hooks, records, approvals and workflow holds

Today `jig-hook` runs inside Claude Code's process tree and writes `<state>/records/` and
`<state>/usage/claude-code/` directly, and reads `<state>/workflow-holds.json`. Under an outer sandbox, `<state>` is
read-only (root read-only bind / Seatbelt write denials), so direct writes fail, and making `<state>` writable would
let a rogue Bash command forge records, erase audit lines, tamper with `workflow-holds.json` or answer files, or alter
what Jig trusts. **State, approvals, holds, gateway and records stay host-only.**

### Separate outer hook RPC bundle

- `dist/jig-hook.mjs` stays exactly what it is: the policy engine and pure helpers, with no runtime, MCP,
  `node:http`, `node:net`, `node:child_process`, `marked` or connector code. `check:claude` and `plugin.test.ts`
  keep checking that. Do not add a socket client to the pure hook, and do not hide `node:net` behind
  `process.getBuiltinModule`.
- A **separate outer hook bundle** (`dist/jig-hook-outer.mjs`, or a generated per-session overlay that points Claude's
  plugin hook at it) runs only in outer sessions. It sends the hook JSON over a persistent per-session Unix socket to a
  host hook broker and returns the broker's JSON answer.
- The host broker evaluates policy with the host's `jig.json`, workflow holds, protected paths and git rules, appends
  `decision`/`turn` records on the host, syncs Claude transcripts from the profile's `projects/` folder, and returns
  the same `deny`/`ask`/allow-empty/PostToolUse replacement answers.
- PreToolUse decisions travel on the hook's own private connection; a Bash child cannot read or rewrite another
  process's socket response without ptrace (`ptrace_scope=1` on common Linux hosts; not guaranteed everywhere, note in
  threat model). Bash **can** connect and send fake hook payloads: the broker must accept only known event names,
  ignore any client-supplied decision/answer/approval/settings/hold mutation, validate `cwd`, `tool_name`, `tool_input`,
  `session_id`, bound request size and rate, and restrict `transcript_path` to the session profile's `projects` folder.
  Bash can therefore pollute/spam schema-valid records and burn usage CPU, but cannot erase existing records, change
  the agent's own hook answers, answer approvals or loosen a rule. Accept and document that record-forgery limit;
  do not use a writable file-spool RPC for decisions (Bash can rewrite a request before the host reads it or plant a
  response file if the directory is writable).
- Keep the fallback explicit: if the host broker is unavailable, PreToolUse denies (fail closed); if the supervisor is
  gone, the sandbox should already be gone because `bwrap --die-with-parent` owns the agent's lifetime.

### Approvals and workflow holds

- Gateway-hosted approvals are unchanged: questions/answers live under `<state>/approvals/`, the gateway verifies the
  passkey assertion on the host (`verifyYes`), and the workbench (daemon or standalone) is a relay. The sandbox cannot
  write answers. Outer sessions add `<state>/approvals` (at least `questions`) as a secret path via
  `extraProtectedPaths` so previews in question files are not readable from the sandbox; the default policy tests that
  assert read access for file tools stay untouched unless defaults are deliberately changed.
- `<state>/workflow-holds.json` is written only by the host workflow connector/gateway. The sandbox reads it read-only
  (or the host broker reads it directly); atomic host replaces are visible through the root read-only bind. An agent
  cannot lift its own hold.
- File-tool `ask` paths in `claudeCodeProtectedPaths` (skills, agents, commands) cannot be “ask then write” through an
  OS mount. For outer sessions they become read-only for shell and file tools; the person edits them outside the
  session. Ordinary guarded paths (existing and absent) keep today's read-only/audit treatment.

### Per-agent security matrix

| Capability | Outer OS sandbox (all agents) | Host MCP gateway (all agents) | Claude Code hooks (outer RPC) | Codex / future (no hooks) |
| --- | --- | --- | --- | --- |
| Secret files and agent logins hidden | Yes | n/a | Yes | Yes |
| `<state>` write/erase/forge | Yes (read-only) | Host writes records | Host broker writes on host | Yes (read-only); no decision records |
| Workspace guarded paths and `.git` metadata | Yes (with audit fixes below) | n/a | Yes | Yes |
| Configured `protectedPaths` inside workspace | Yes (read-only/audit) | n/a | Yes | Yes |
| `ask` policies on file writes / unknown tools | No (read-only or allowed) | Only for MCP tool calls | Yes (PreToolUse) | No |
| Git commit/branch/protected rules on shell | No | Only gateway `git`/`pr` calls | Yes | No |
| Shipped `gh`/`glab` deny | No | Yes (`pr`/`release` tools) | Yes | No |
| Workflow holds on gateway tools | n/a | Yes | Yes | Yes |
| Workflow holds on shell `git push`/writes | No | No (gateway only) | Yes | No |
| Network `off`/`filtered`/`open` | Yes | n/a | n/a | Yes |
| Docker socket hidden | Yes | n/a | Yes | Yes |
| Per-call decision records | No | Gateway call records | Yes | Gateway calls only |
| PostToolUse redaction of Bash/MCP | No | Gateway results | Yes | Gateway results only |
| Token usage per turn | No | No (unless LLM proxy) | Yes (Stop/transcripts) | Whole-run result / proxy |

How git push governance works without hooks:

- By default the sandbox hides `~/.ssh` (secret) and strips `SSH_AUTH_SOCK`, `GPG_AGENT_INFO` and host socket
  variables; forge tokens (`~/.config/gh`, `~/.config/glab-cli`, `.netrc`, `.git-credentials`) are hidden and
  credential-like env vars are scrubbed. Network defaults to `off` and `filtered` allows only configured domains.
  A no-hook agent's shell `git push` over SSH fails at the credential/transport layer; Jig's `pr`/`git`/workflow MCP
  tools on the host enforce workflow holds, git rules and previews for pushes made through the governed tools.
- If the person explicitly exposes an SSH agent socket or SSH credentials for an outer session, shell pushes become
  possible and **no-hook agents cannot enforce shell push holds or protected-branch rules**; server-side branch
  protection is then the backstop. State this in configuration help and do not turn it on by default.
- Codex and future agents therefore get real confinement, secret hiding, state protection, host gateway policy and
  LLM credential hiding, but not Claude Code hook parity. The RFC and docs must not claim Claude-equivalent hooks for
  them.

## LLM and Bedrock auth

### Tier 1 (default): host-side auth-injecting proxy

`llmAuth: "proxy"` is the default. A per-session host proxy process (built from `@clawdbuilder/jig-sandbox/llm-proxy`)
sits in front of the pinned upstream HTTPS endpoint and holds all real credentials on the host:

- The agent receives a **dummy per-session credential** (Anthropic/OpenAI API key, bearer token, or dummy AWS keys)
  and a localhost base URL (`ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, `ANTHROPIC_BEDROCK_BASE_URL`, etc.) pointing at an
  in-sandbox relay (Linux TCP→Unix bridge pattern) or a Seatbelt-allowed localhost port on macOS. The proxy validates
  the dummy credential exactly (constant-time) so other local host users cannot spend the person's key/inference;
  Bash inside the sandbox can still read the dummy credential and call the proxy — this is a shared sandbox egress
  channel and is documented, including that `network.mode: "off"` still permits the LLM proxy path.
- The proxy strips caller authentication and hop-by-hop/host headers, pins the upstream hostname with TLS
  verification, rejects absolute URLs and `CONNECT`, restricts method/path/model allow-lists per provider, caps request
  body size, enforces timeouts and relays streaming responses with backpressure. It never logs or persists prompts,
  bodies, responses or secret headers.
- API-key/bearer providers include Anthropic, OpenAI/Codex, OpenCode Go, DeepSeek, OpenRouter and Gemini, each with
  its own allow-listed paths and model patterns. If an agent insists on an `https://` base URL, use local TLS with a
  per-session CA passed via the agent's documented CA variable (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, etc.) and test
  per agent.
- **AWS Bedrock:** the sandbox gets `CLAUDE_CODE_USE_BEDROCK=1`, `AWS_REGION`, dummy AWS keys and
  `ANTHROPIC_BEDROCK_BASE_URL=http://127.0.0.1:<port>`. The host proxy re-signs SigV4 over the exact forwarded request:
  strips incoming `Authorization`, `X-Amz-Date`, `X-Amz-Security-Token`, `X-Amz-Content-Sha256` and `Host`; buffers the
  body under a cap and hashes it; computes the canonical request/string-to-sign/signature with `node:crypto` for the
  pinned `bedrock-runtime.<region>.amazonaws.com` host, including `x-amz-security-token` for temporary credentials and
  all signed content headers actually forwarded. Credentials are loaded on the host: environment (only if the person
  started the host process with it), shared credentials/config honoring `AWS_PROFILE`/`AWS_CONFIG_FILE`/
  `AWS_SHARED_CREDENTIALS_FILE`, SSO cache/role credentials and, only if explicitly allowed, `credential_process` (runs
  host code from the person's AWS config; never triggered by sandbox input). Paths are allow-listed to
  `/model/<model>/invoke`, `/model/<model>/invoke-with-response-stream` (and `/converse`, `/converse-stream` if a
  supported adapter uses them) with a model-id allow-list; arbitrary Bedrock operations and path tricks are rejected.
  Bedrock event-stream responses pass through byte-for-byte; usage parsing is optional (below).
- Implemented as a zero-dependency `@clawdbuilder/jig-sandbox/llm-proxy` subpath (or small host package) using
  `node:http`/`https`/`crypto`; never in `./pure`. Tests use AWS SigV4 known vectors, a fake HTTPS upstream and
  allow-list/secret-leak assertions. Vertex (`CLAUDE_CODE_USE_VERTEX` etc.) can use the same shape with host ADC OAuth
  injection; defer to Phase 5C unless required at launch.

### Tier 2: OAuth / subscription logins (explicit trade-off)

Claude Max (`.credentials.json`), Codex ChatGPT OAuth (`auth.json`), Copilot and similar flows are owned by the CLI,
which refreshes tokens inside the process. There are three honest options:

1. **Host OAuth-aware proxy (preferred if verified per agent).** The host reads/refreshes the real token outside the
   sandbox, injects the real bearer upstream, and answers the CLI's own token-refresh calls with synthetic responses.
   The sandbox profile holds only dummy logged-in credentials. This preserves credential hiding and host refresh, but
   must be built and verified per agent/provider because OAuth endpoints and protocol shapes differ (Claude Max vs
   Codex ChatGPT vs Copilot) and CLIs change. Do not assume it works for all.
2. **`llmAuth: "scoped-credential"` (explicit opt-in).** Mount only the one credential file read-write (so the CLI can
   refresh) and keep the rest of the profile read-only. Because the sandbox is one uid, **any Bash child can read,
   copy or refresh that token**; this is not credential hiding. Print a warning in `jig run`/`jig doctor`, keep the
   default off, and do not use it for unattended `jig work` unless explicitly configured.
3. **`llmAuth: "direct"` (explicit opt-in).** Real credential in env/profile and network opened for the provider; the
   weakest mode. Never a silent fallback.

If the profile is OAuth-only and no verified host OAuth proxy exists, `jig run`/`jig work` refuses with the choice
above rather than silently exposing credentials or running unsandboxed.

### Bonus: token usage from the LLM proxy

The host proxy can count exact tokens per request for any agent, including Codex and future CLIs without Stop hooks. It
is **not** a Phase 5B blocker; do it in Phase 5C. Parsers are provider-specific (Anthropic/OpenAI JSON and SSE usage
chunks, Bedrock event-stream frames), must never buffer whole streams, never alter/fail the response on parse errors,
and dedupe against hook `turn` records and daemon `runTotal` (for example a distinct `costFrom: "proxy"` precedence:
hook turns, then proxy turns, then run total). No UI changes in Phase 5; existing `jig usage`/`jig lens` read the
records.

## Interactive terminal and TIOCSTI gate

What was verified on Linux (bubblewrap 0.9, kernel 6.18, WSL2/Ubuntu):

- `bwrap --new-session` calls `setsid`; inside it, opening `/dev/tty` fails with `ENXIO` (`No such device or address`).
  Without `--new-session`, `/dev/tty` opens normally. Existing `packages/sandbox/src/linux.ts` passes `--new-session`
  for every command today.
- Under a host PTY, `^C` kills `bwrap` with `SIGINT` and the inner Node/shell process receives neither `SIGINT` nor
  the signal handler's trap; `TIOCSWINSZ`'s `SIGWINCH` was also not delivered to the inner process in the test
  harness. Wrapping `bwrap` with `SIGINT` ignored (a tiny `sh -c 'trap "" INT; exec "$@"'` argv wrapper, or an
  equivalent helper) lets the inner Node process receive and handle `SIGINT` and exit cleanly.
- `bwrap --json-status-fd` reports `child-pid` as the **host PID** of the inner command (inside its PID namespace the
  command sees PID 2). The supervisor can forward signals to that host PID directly.
- `/proc/sys/dev/tty/legacy_tiocsti` is `0` on this kernel (default since Linux 6.2; bubblewrap drops all capabilities,
  so `CAP_SYS_ADMIN` is absent and TIOCSTI is blocked). It is not guaranteed on older kernels or if the sysctl is `1`.

Design rules:

- **Keep `--new-session` for non-interactive shell sandboxes** (Pi/OpenCode shells, `workflow test`, existing
  per-command sandbox). Those commands should not get `/dev/tty`, and existing escape tests rely on it.
- **Interactive `jig run` on Linux omits `--new-session` only after the TIOCSTI gate.** Read
  `/proc/sys/dev/tty/legacy_tiocsti` at preflight: proceed only when it is exactly `0`. If it is `1`, missing or
  unreadable, refuse interactive TUI mode (fail closed) and explain that headless `jig work` still works; never
  silently weaken the kernel restriction. Without `--new-session`, a TIOCSTI-enabled kernel could let sandbox input
  inject keystrokes into the person's terminal; the gate prevents that. Document that interactive sessions share the
  controlling terminal (agent TUIs already write escape sequences and change termios).
- **Host signal handling.** Spawn `bwrap` through the signal-ignoring wrapper so terminal `SIGINT`/`SIGQUIT`/`SIGTSTP`
  do not kill bwrap before the agent sees them; the supervisor ignores `SIGINT` while the agent handles it. On
  `SIGTERM`/`SIGHUP` to the supervisor, forward `SIGTERM` to the inner host PID from `--json-status-fd`, wait, then
  clean up; never signal bwrap alone. Forward `SIGWINCH` to the inner host PID as well as relying on the terminal.
  Propagate the agent's exit code; distinguish bwrap setup failure from agent exit via `--json-status-fd` as today.
  If the agent crashes while leaving the terminal raw, the supervisor can run a trusted absolute `stty sane` on exit
  when stdin is a TTY. Do not promise shell `Ctrl-Z` suspend; document it as unsupported initially.
- **No native PTY proxy in 5B.** Node has no `openpty` in its standard library; Python `pty` is not guaranteed on
  macOS, and `script` differs across platforms and still needs the bwrap signal fix. If the TIOCSTI sysctl cannot be
  depended on, a small native/helper PTY proxy is the future alternative; Phase 5B ships the sysctl gate instead.
- **macOS Seatbelt:** `packages/sandbox/src/macos.ts` already allows `pseudo-tty`, `/dev/ptmx`, `/dev/ttys[0-9]+` and
  `file-ioctl (literal "/dev/tty")`. `sandbox-exec` shares the host PID namespace, so signal delivery may differ from
  bwrap; verify `SIGINT`/`SIGWINCH`/`SIGTERM`, `/dev/tty` and TIOCSTI behavior in the macOS sandbox CI job and a
  manual Mac run. Add the new MCP/LLM Unix socket or localhost port allowances before remove/mutation denials, keeping
  secret-folder Unix socket denials last (last matching rule wins).

## Filesystem, worktree, multi-repo rules and audit fixes

### Agent environment and binaries

In an outer sandbox, Bash children inherit the agent's environment; the per-command `scrubSandboxEnv` of Pi/OpenCode
does not run for each child. Therefore the supervisor builds a **clean agent environment up front**:

- allow-list identity/locale/terminal vars, a sanitized absolute `PATH` with no relative entries and nothing inside
  writable roots/session tmp, `HOME` (read-only root), profile dir, dummy LLM credentials/base URLs, and session labels
  (`JIG_RUN_ID`, `JIG_TICKET` for headless);
- remove credential-shaped variables, `env:` reference variables, URLs with passwords, all `HOST_SOCKET_VARS`
  (`DBUS_*`, `SSH_AUTH_SOCK`, `GPG_AGENT_INFO`, `XDG_RUNTIME_DIR`, `DISPLAY`, `WAYLAND_DISPLAY`, `WSL_INTEROP`,
  `OPENCODE_*`, `ALL_PROXY`), plus `DOCKER_HOST`, `CONTAINER_HOST` and `TESTCONTAINERS_*`;
- resolve the agent binary, Node and helper entry paths to trusted absolute files owned by user/root, not
  group/world-writable, outside every writable root and the checkout; hooks and MCP config must not resolve `node`
  from a workspace `node_modules/.bin`.
- Separate host-service environment for gateway/proxy children (host secrets/state/daemon) from the sandbox env;
  headless supervisor inherits the daemon-built run env, so verify gateway `pass:`/`file:`/`env:` refs in that context.

### Worktrees and git

- **Session in a sibling worktree** (`.../worktrees/ABC-123/orders-api`, `.git` file pointing at the main repo's
  `.git/worktrees/orders-api`): verified `computeSandboxRules` adds both the worktree folder and the external main
  `.git`/common dir as writable roots, guards common `.git/config`, `.git/hooks`, worktree `commondir`, `gitdir` and
  the `.git` pointer file, and adds ancestor binds. `git commit` works (existing escape test covers it).
- **Guard the main checkout's `HEAD` and `index` when the session is in a worktree.** Git in a worktree uses
  `worktrees/<name>/HEAD` and the common refs/objects; the main checkout's working files are already outside the
  writable roots, and its `index`/`HEAD` should stay read-only so an agent in a worktree cannot corrupt or alter the
  main checkout's staging state. Verify git does not touch them from a worktree (tests).
- **`git worktree add` target rule:** `.git/worktrees` metadata is writable, but creating a worktree needs its target
  directory inside a writable root. Outside any writable root it fails with read-only filesystem, like every write
  outside the workspace. Supported patterns: run the session at a parent workspace folder (which makes all sibling
  repositories writable — warn in docs), create the worktree inside the repository or under an explicit
  `sandbox.allowWrite` worktrees parent, or create it before starting the session. Do not silently make the
  repository's parent writable.
- **`sandbox.allowWrite` must run the same git discovery/guards as `extraWritableRoots`.** Today `collectWritableRoots`
  adds `allowWrite` directories without `addGitWorktreeRoots`, leaving an allow-listed repository's `.git/hooks` and
  `.git/config` writable and external worktree gitdirs unwritable. Fix both.

### Audit fixes

The current audit (`packages/sandbox/src/audit.ts`, `packages/sandbox/src/paths.ts`) walks only to depth 2 and skips
dot-directories. Verified locally against real temporary git repositories:

- Creating a worktree at depth 2 under a workspace root (`acme/worktrees/orders-api/.git`) made
  `auditWorkspaceGuards` quarantine the new `.git` file as a “newly created nested git repository”, breaking
  `git worktree add`.
- A worktree at depth 3 (`acme/worktrees/ABC-123/orders-api/.git`) was missed entirely (not baselined, not audited).
- A new worktree's gitdir under `<commonDir>/worktrees/<name>/` is not in `absentGuarded` (computed from existing git
  dirs), so hooks/config/config.worktree/info.attributes planted there are not guarded or quarantined.

Required rules:

- **Recursive bounded discovery.** Walk writable roots recursively with a depth cap and ignore `node_modules`, but
  descend into `.git/worktrees` and dot directories where worktrees live. Baseline every `.git` file/directory,
  bare-repo shape and worktree gitdir before the session/command.
- **Worktree pointer exemption.** A newly created `.git` **file** is legitimate only when its `gitdir:` target
  resolves inside a known repository's `commonDir/worktrees/` (or known submodule gitdir) and the pointer is valid.
  Keep it; quarantine any other new `.git`. For every existing and new worktree gitdir, guard `hooks`, `config`,
  `config.worktree` and `info/attributes` read-only if present and quarantine them if newly created. Do not quarantine
  a legitimate worktree pointer merely for being a `.git` file.
- **Clean the guard noise.** `collectGuardedInsideRoots` currently applies project/repository `RUNS_LATER` patterns to
  `.git` writable roots (producing absent guards such as `.git/.mvn/...`); exclude git directories from those
  expansions.
- **Main worktree guards** as above (`HEAD`/`index` read-only in worktree sessions).
- **Multi-repo parent folders.** Opening `~/dev/acme` makes the whole parent writable, including all 20 repositories if
  they live there. Discover repositories recursively (bounded, same as audit) instead of only `findGitDirs(sessionRoot)`
  plus shallow `repositoriesIn`; guard each repository's `.git/config`, `.git/hooks`, `.git/info/attributes`,
  `.git/config.worktree`, submodule gitdirs and every worktree gitdir. Document that opening a parent folder makes
  every child repository writable; a single repository or worktree is the safer default.
- **Periodic audit in long sessions.** Per-command audit runs before and after each `exec`; an interactive `jig run`
  is one long-lived process. Run the workspace audit periodically (for example every 2–5 seconds while active, and on
  exit; also on headless supervisor exit and periodically) so an absent guarded file, planted hook or nested repo
  cannot persist for hours while the person's own terminal works in the same workspace. Quarantine still moves items
  to `<state>/sandbox/removed/` with `lstat`/rename and no symlink following.

### Docker and sockets

**Docker is denied absolutely.** Giving the sandbox `/var/run/docker.sock` (or a rootless podman/docker socket) is
equivalent to giving it root on the host through a privileged container mount. Never add an `allowDockerSocket` switch
without a new threat model. Current layers to keep and test:

- Linux: `--tmpfs /run` hides `/run` (including `/var/run` symlink targets and `/run/user/<uid>/*.sock`); WSL `/mnt/wsl`
  and `/mnt/wslg` are tmpfs; `SANDBOX_HIDDEN_HOME` includes `.docker`, hiding Docker config and Docker Desktop/rootless
  sockets under it; `DOCKER_HOST`/`CONTAINER_HOST`/Testcontainers env vars are scrubbed.
- macOS: `~/.docker` is a secret path denying reads/writes and Unix socket connect (kept after network rules); verify
  `/var/run/docker.sock` symlinks cannot bypass Seatbelt path filtering in the macOS CI job.
- Spring/Testcontainers integration tests do not run inside the sandbox; document that they need the host, CI or a
  remote Docker environment. Add escape tests asserting every Docker socket path is unreachable in `off`, `filtered`
  and `open` modes on both platforms.

## Per-agent profile matrix

All outer profiles pass agent-specific `extraProtectedPaths` and `forbiddenRootContains` to the supervisor so a session
root cannot cover a profile and profile config/code/login paths are read-only or secret.

| Agent | Writable profile parts | Read-only / guarded / secret | Inner sandbox | Notes |
| --- | --- | --- | --- | --- |
| **Claude Code** | `CLAUDE_CONFIG_DIR` (`~/.claude`): transcripts `projects/`, `todos/`, `shell-snapshots/`, `session-env/`, caches/telemetry as required; verify `~/.claude.json` writes (guarded today; may need a guarded per-session copy) | RO: `settings.json`, `settings.local.json`, `plugins/`, hooks/plugin code, `.claude.json`, managed settings, project `.claude/settings*.json`, `.mcp.json`; secret: `.credentials.json` unless `llmAuth: "scoped-credential"`; ask paths `skills`/`agents`/`commands` become RO in outer mode | Disabled for the session only via per-session settings pin (`sandbox.enabled: false`, hooks/plugin on); bare Claude keeps its own sandbox + Jig hook | Preflight/doctor/attest use outer probe + host supervisor marker, not `sandbox_enabled`; keep plugin MCP identity `plugin:jig:gateway` via dispatcher or generated per-session plugin overlay; outer hook bundle keeps `dist/jig-hook.mjs` pure |
| **Codex** | `CODEX_HOME` (`~/.codex`): `sessions/`, logs/caches during session | RO: `config.toml`, `prompts/`, `skills/`, `rules/`; secret: `auth.json` unless explicit OAuth mode | Disabled only in outer via generated config/CLI overlay; bare `codex` keeps user config/sandbox | Small adapter: detect/doctor/setup/remove/syncSkills + launcher args/parse/attest; MCP `jig` entry via bridge; no hooks, per matrix; TOML setup uses a marked block/safe edit and manifest removal |
| **Pi** (Phase 5C opt-in) | `~/.pi` sessions/state as verified (settings/extensions RO) | RO settings/extensions/skills/own files; secrets hidden as global | Current bare path unchanged; outer mode sets `JIG_OUTER_SANDBOX` so extension stops wrapping shells/workflow tests in inner `jig-sandbox` | In-process runtime loses host secrets/state/daemon; outer mode needs host gateway/bridge or runtime RPC + host record sink; keep current per-agent path default until 5C |
| **OpenCode** (Phase 5C opt-in) | OpenCode config/data/state dirs: sessions/cache writable as verified; `opencode.json`, `jig-plugin.js`, `jig-sh`, proxy files RO | `opencodeProtectedPaths` incl. `OPENCODE_DB` secret; config/plugins RO | Plugin detects outer mode and skips `jig-sh` shell wrapping; bare OpenCode keeps `jig-sandbox` | Gateway runs host-side only; sandbox MCP entry points to bridge; plugin policy guard can remain local; usage/record host sink or LLM proxy usage; keep default path until 5C |
| **Generic CLI** | Workspace only; optional profile dir with config RO | Config and credentials RO/secret; binary RO trusted | None to disable | Works if it accepts base URL env + MCP bridge config; otherwise OS confinement + LLM proxy only; zero-hook matrix applies |

## Phased rollout plan

### Phase 5A — Foundations, no behavior change for existing users

**Changes:** worktree/audit/multi-repo/allowWrite fixes in `packages/sandbox/src/{paths,audit}.ts` with tests; new
`packages/sandbox/src/{session,session-main}.ts` (`./session`) and `mcp-bridge-main.ts`; new `./llm-proxy` entry
skeleton or later in 5B; EGM/AGENTS/build-entries updates; no new `jig` command.

**Acceptance gates:**

- `JIG_REQUIRE_SANDBOX=1 node --test "packages/sandbox/test/*.test.ts"` on Linux and macOS CI: existing escape tests
  plus real `git worktree add` at depths 1/2/3 and commit, external gitdir config/hooks RO, legitimate worktree pointer
  not quarantined, hook planted in new worktree gitdir quarantined, multi-repo parent deep repos, allowWrite repo,
  main `HEAD`/`index` guard.
- Real bwrap test: one-shot MCP socket accepts one connection and a second connect gets `ECONNREFUSED`; `--ro-bind`
  socket connect works; secrets/state/Docker sockets unreachable in all modes; missing/broken bwrap refuses and runs
  nothing; bridge stdio↔Unix round trip; fail-closed setup failure.
- macOS CI: Seatbelt profile unit tests plus Unix socket allow for the MCP socket, secret socket denials remain last;
  no live TTY requirement yet.
- `npm run check`, `npm test`, `npm run check:claude`, `npm run check:pi`, `npm run check:opencode`,
  `npm run check:cli` all green with no working-tree dirt; existing Pi/OpenCode/Claude/bare paths unchanged.

### Phase 5B — Interactive `jig run` (Claude Code first) + Codex adapter + host LLM proxy

**Changes:** CLI `run` command and args/help (dynamic import of session; module audit light-startup checks); clean
sandbox env and trusted binary resolution; host LLM proxy with SigV4/API-key injection, tests and built bundle;
Claude outer-mode launcher/preflight/attestation, generated per-session settings/plugin overlay or dispatcher
preserving `plugin:jig:gateway`, separate outer hook bundle + host hook broker (keeping `dist/jig-hook.mjs` pure);
Linux interactive TTY mode with TIOCSTI gate and signal forwarding; `adapters/codex` (detect/doctor/setup/plan/apply/
remove/syncSkills, launcher for headless `jig work`, fake-codex fixture); CLI build outputs and notices.

**Acceptance gates:**

- Packed CLI (`check:cli` extension) runs `jig run` with a fake agent inside real bwrap on `sandbox-linux`: MCP
  one-shot bridge works, Bash children cannot read state/secrets or connect after first accept, fail-closed when bwrap
  unavailable; interactive PTY test verifies `/dev/tty` works, Ctrl-C reaches the agent handler, `SIGWINCH` forwarding
  and `SIGTERM` cleanup, and a simulated nonzero `legacy_tiocsti` refuses interactive mode.
- macOS CI/manual: Seatbelt profile for socket/port allowances and interactive PTY/signals (see open points if live
  Mac run must be manual).
- LLM proxy unit tests: AWS SigV4 vectors, API-key header stripping/injection, per-session dummy validation,
  path/model allow-list rejection, body cap, streaming pass-through, no secret/body logging, fake HTTPS upstream.
- Hook tests: `check:claude` proves `dist/jig-hook.mjs` remains pure and small; outer hook bundle/broker tests prove
  policy/records/usage host-side, state untouched, malformed/forged payloads rejected without side effects beyond
  bounded record append; approvals/questions secret to sandbox; ask paths read-only.
- `npm run check`, `npm test` across Node 22.19/24/26, all packed checks green; no regression to bare `claude`/`pi`/
  `opencode`/existing `jig work`.

### Phase 5C — Unified `jig work`, Pi/OpenCode outer mode, OAuth/usage hardening

**Changes:** wire the shared supervisor into `jig work` for Claude Code and Codex (daemon import edge or standalone
supervisor launcher wrapper), host attestation marker, run/resume/reattach/stop tests; Pi/OpenCode outer-mode plugin
detection (`JIG_OUTER_SANDBOX`), skipping inner shell sandbox, host gateway/bridge routing, host record/usage sink;
OAuth Tier 2 (host OAuth-aware proxy where verified, or explicit `scoped-credential`/`direct` opt-in with warnings);
LLM proxy usage parsing (Anthropic/OpenAI first, Bedrock event-stream when needed) with dedupe precedence; periodic
audit for interactive/headless sessions, approvals secret, stale `/tmp/jig-s-*` cleanup, Docker env scrubbing.

**Acceptance gates:**

- Daemon `jig work` with fake Claude and fake Codex inside real bwrap: output streams, attestation, stop
  (`SIGTERM`→`SIGKILL` process group), daemon restart `reattach`, resume, fail-closed setup failure; packed CLI + daemon
  tests with `JIG_REQUIRE_SANDBOX=1` on `sandbox-linux`.
- Packed `check:pi`/`check:opencode` cover both bare mode and explicit outer mode; no nested bwrap; gateway/tools work
  via bridge; state writes through host sink.
- OAuth mode tests (fake credentials/refresh endpoints), usage parser/dedupe tests (one count per message/run),
  periodic audit tests, stale cleanup, all checks and working tree clean.

## Decisions (locked)

1. **Interactive supervisor owner:** `jig run` foreground CLI host supervisor; daemon only owns headless `jig work`
   and optional workbench/watches. No interactive agents in the daemon; works with no daemon and survives daemon
   restarts.
2. **Shared supervisor placement:** `@clawdbuilder/jig-sandbox/session` with zero gateway/runtime/connector imports,
   gateway/proxy/bridge handed in as entry paths; CLI loads it with `await import()` only in `run`; daemon may import
   it on the server path only. Fallback if the daemon edge is refused: standalone `jig-session.mjs` spawned by a CLI
   launcher wrapper. `./pure` stays network-free.
3. **MCP socket security:** one-shot accept + close listener + no multiplex/re-arm; bridge/gateway loss fails closed;
   restarting MCP requires a new session. Reject token/path secrecy claims; document the startup race; `SO_PEERCRED`
   checks are audit only.
4. **Hooks/records:** host-side evaluation over a private Unix socket via a separate outer hook bundle, keeping
   `dist/jig-hook.mjs` pure; host writes records/usage; approvals/holds/gateway stay host-only; `<state>` read-only in
   sandbox; no writable file-spool decisions; broker validates/rate-limits and never accepts approvals/settings/hold
   writes or arbitrary paths; Bash record-spam limitation documented.
5. **Zero-hook parity:** document the per-agent matrix; Codex/no-hook agents get OS confinement + host gateway + LLM
   proxy, not file/shell asks, git rules, shipped `gh`/`glab` shell denies or shell workflow holds; no
   Claude-equivalent claims.
6. **LLM auth default/OAuth:** default `llmAuth: "proxy"` for API-key and Bedrock (Vertex if needed) with dummy
   per-session credentials and strict path/model allow-lists; OAuth-only profiles refuse unless the person explicitly
   selects `scoped-credential` or `direct`; no silent credential mount or unsandboxed fallback.
7. **Bedrock/Vertex implementation:** zero-dependency SigV4 in `@clawdbuilder/jig-sandbox/llm-proxy` with known
   vectors, fake upstream tests and a manual/paid Claude-on-Bedrock smoke check; Vertex deferred to 5C unless required;
   `credential_process` opt-in only.
8. **TTY/TIOCSTI:** keep `--new-session` for non-interactive shell sandboxes; interactive Linux outer sessions omit it
   only when `/proc/sys/dev/tty/legacy_tiocsti == 0`; wrap bwrap to ignore terminal signals so the agent receives
   them; forward `SIGTERM`/`SIGHUP`/`SIGWINCH` to bwrap's `child-pid`; no `Ctrl-Z` initially; refuse interactive when
   TIOCSTI is enabled/unknown; no native PTY proxy in 5B; verify macOS Seatbelt TTY/signals/TIOCSTI in CI/manual.
9. **Workspace/worktree policy:** recursive bounded git discovery and audit; legitimate worktree pointer exemption;
   guard/quarantine hooks/config in existing and new worktree gitdirs; guard main checkout `HEAD`/`index` in worktree
   sessions; apply git discovery/guards to `sandbox.allowWrite`; periodic audit for long sessions; document/decide
   worktree-add target outside session root (workspace parent warning, explicit allowWrite worktrees parent, or
   pre-created worktree; never silently widen to parent).
10. **Pi/OpenCode scope:** do not outer-wrap Pi/OpenCode in 5B; keep their current per-agent paths default; outer mode
    is opt-in Phase 5C after plugin detection, bridge/runtime routing and host sink work. Claude Code and Codex are the
    5B outer targets.
11. **SSH agent and shell push:** hide `SSH_AUTH_SOCK` and `~/.ssh` by default (consistent with current secret hiding);
    exposing a read-only SSH agent socket for `git fetch/push` is explicit config, documented as bypassing shell-side
    holds/rules for no-hook agents; server-side branch protection is the backstop. Jig `pr`/`git`/workflow MCP tools
    remain governed by gateway holds.
12. **Environment/state hardening defaults:** clean allow-listed sandbox env for all agents including scrubbing
    `DOCKER_HOST`/Testcontainers vars; trusted absolute Node/agent binaries outside writable roots; no writable PATH
    shadowing for hooks/bridge; outer sessions make `<state>/approvals` (questions) secret and ask paths read-only;
    `sandbox.enabled: false` only from the person's own file with a loud warning/owner choice; LLM-proxy usage
    recording/dedupe in Phase 5C with a distinct `costFrom` precedence.

## Phase 5A implemented

Phase 5A ships the foundations with no new `jig` command and no change to bare Claude Code, Pi, OpenCode or `jig work`:

- **Git discovery and audit** (`packages/sandbox/src/git-discovery.ts`, `paths.ts`, `audit.ts`): recursive bounded
  repository/worktree discovery (including multi-repo parent folders), worktree pointer exemption for legitimate
  `git worktree add`, quarantine of hooks/config/config.worktree/info.attributes in worktree gitdirs, main checkout
  `HEAD`/`index` read-only in worktree sessions, `sandbox.allowWrite` git guards, and cleaning `.git` roots from
  `RUNS_LATER` expansions. `DOCKER_HOST`, `CONTAINER_HOST` and `TESTCONTAINERS_*` join the scrubbed host-socket vars.
- **One-shot MCP socket** (`mcp-socket.ts`) and **`jig-mcp-bridge`** (`mcp-bridge-main.ts`): host private `0700` dir,
  `0600` socket, accept once then close listener and unlink host path; bridge pipes stdio over `--socket` or
  `JIG_MCP_SOCKET` and writes errors only to stderr.
- **Outer session supervisor** (`session.ts`, `session-main.ts`, `session-env.ts`, `session-marker.ts`,
  `extra-binds.ts`): fail-closed probe, clean sandbox env vs host service env, trusted program checks, optional host
  filtered proxy and one-shot gateway child, arbitrary argv inside bwrap/Seatbelt (including filtered bridge argv), Linux
  interactive TIOCSTI gate with signal forwarding, `0600` host attestation marker outside writable roots, start/exit
  workspace audit, stale `jig-s-*` sweep and cleanup. Linux/macOS profile helpers accept `mcpSocket`, `argv`,
  `newSession` (default true) and validated extra writable/read-only binds.
- **Published CLI build**: `dist/jig-session.mjs` and `dist/jig-mcp-bridge.mjs` beside `jig.mjs`, without entering the
  CLI's light startup closure. Tests cover unit rules/profiles, host bridge/socket, real bwrap escape/socket/session
  behavior and the packed checks.

Not in 5A: `jig run` command, outer agent profiles/launchers, LLM proxy, outer hook broker, Codex adapter and Pi/OpenCode
outer mode.

## Phase 5B implemented

Phase 5B wires the outer sandbox into `jig run` for Claude Code, Codex and generic commands without changing bare
`claude`, `pi`, `opencode` or existing `jig work`:

- **Host LLM auth proxy and policy floor** (`packages/sandbox/src/{sigv4,aws-credentials,llm-providers,llm-proxy,llm-proxy-http,llm-proxy-main}.ts`, `packages/policy/src/sandbox-config.ts`):
  zero-dependency SigV4 signer (passing AWS known vectors and Bedrock `:0` double-encoding), host AWS credential loader
  (env, shared INI files, opt-in `credential_process`), provider path/model allow-lists (`anthropic`, `openai`, `bedrock`,
  `deepseek`, `openrouter`, `opencode-go`, `gemini`), constant-time per-session dummy credential check, header stripping,
  16 MiB body cap, streaming relay, Linux in-sandbox TCP→Unix LLM relay working even under `network.mode: "off"`, macOS
  Seatbelt LLM port & hook socket allowances, periodic workspace guard audit, and strictest-wins `sandbox.llmAuth` floor.
- **Claude Code outer hook broker and profile** (`adapters/claude-code/src/{hook-outer-main,outer-hook-broker,outer-session,outer-profile,outer}.ts`):
  keeps `dist/jig-hook.mjs` pure and within its 192 KiB budget, ships standalone `dist/jig-hook-outer.mjs` (fail-closed on
  `PreToolUse`), runs host-side policy/records/usage evaluation over a private `0600` Unix socket with event/field
  validation, rate limits, line cap and `projects/` transcript confinement, generates a read-only plugin overlay keeping
  `plugin:jig:gateway` identity while pinning `sandbox.enabled: false` inside the outer sandbox, and hides
  `<state>/approvals` and `.credentials.json`.
- **Thin Codex adapter** (`adapters/codex`, private workspace `@clawdbuilder/jig-codex`):
  `detect`, `doctor` (with honest zero-hook matrix), reversible marked-block `config.toml` setup/remove, `.jig-managed`
  skills sync, protected paths, outer session builder (disabling Codex's inner sandbox only under Jig and overriding
  `mcp_servers.jig` to the bridge) and headless `codex exec` launcher, registered in `defaultAdapters`.
- **Interactive `jig run` and tests** (`packages/cli/src/{commands/run,run-outer,run-llm}.ts`, `packages/sandbox/test/pty.test.ts`,
  `packages/cli/test/run.test.ts`, `scripts/check-cli.mjs`):
  foreground host supervisor loaded lazily via `import()` (light startup closure preserved), `--` passthrough, OAuth
  refusal unless explicitly opted into `scoped-credential`/`direct`, loud confirmation gate for `sandbox.enabled: false`,
  Linux interactive PTY test (`/dev/tty`, Ctrl-C `SIGINT`, `SIGWINCH`, `SIGTERM`, `legacy_tiocsti` refusal), and packed
  CLI `jig-v2 run generic` outer-sandbox check.

Not in 5B: unified daemon `jig work` outer wrapping, Pi/OpenCode outer mode, host OAuth refresh proxy, and LLM-proxy
token usage accounting (Phase 5C), plus live manual smoke runs against real paid Claude/Codex/Bedrock endpoints.

## Open points and unverified items

- **macOS Seatbelt live run.** The exact `network-outbound (remote unix-socket (literal (param ...)))` acceptance,
  interactive TTY signal/SIGWINCH/TIOCSTI behavior under `sandbox-exec`, and Seatbelt path filtering of `/var/run`
  symlinks need macOS CI and one manual Mac check. Also confirm `/dev/tty` ioctl allowances do not weaken other
  denials.
- **Real paid agent smoke tests.** No test runs real Claude Code, Codex, Pi or OpenCode against a paid provider.
  Before calling 5B/5C done, manually check: Claude Code outer TUI (Ctrl-C, resize, `/dev/tty`, terminal restore,
  hooks, plugin `plugin:jig:gateway` identity), Codex outer TUI/headless, Pi/OpenCode outer mode, and a real
  API-key/OpenAI-compatible provider through the LLM proxy.
- **Real Bedrock/Vertex.** Whether Claude Code honors `ANTHROPIC_BEDROCK_BASE_URL=http://127.0.0.1:<port>` with dummy
  AWS keys and host re-signed SigV4, exact Bedrock paths/models, event-stream responses, AWS SSO/assume-role refresh and
  `credential_process` behavior are unverified. Vertex host ADC injection is deferred and unverified. Record these as
  unverified in the status/EGM until exercised.
- **OAuth host proxy feasibility.** Claude Max `.credentials.json`, Codex ChatGPT `auth.json` and Copilot protocols
  differ; host-side refresh/injection must be verified per agent/provider and against CLI version changes. Until then
  the explicit `scoped-credential`/`direct` trade-off is the documented fallback.
- **Worktree-add target UX and audit performance.** Implement and test the chosen explicit path for worktrees outside
  the session root (parent workspace warning vs `allowWrite` worktrees parent); measure recursive git discovery and
  periodic audit overhead on a large multi-repo workspace. Verify main-checkout `HEAD`/`index` guard across git
  versions (`config.worktree`, submodules).
- **Headless gateway environment.** Headless `jig work` supervisor inherits the daemon-built run env; confirm gateway
  `pass:`/`file:`/`env:` secret resolution and workbench/passkey approval behavior under that env, including no daemon
  running and `jig ui` standalone.
- **Hook broker ptrace caveat and record integrity.** On hosts with `ptrace_scope=0` a same-uid sandbox process could
  attach to another hook/bridge process; Jig does not promise record integrity against a fully hostile same-uid process.
  Confirm the accepted record-forgery/spam policy and whether `<state>/approvals` secret defaults change existing policy
  tests or need outer-only extra paths.
- **Pi/OpenCode outer-mode runtime RPC.** The exact host-side runtime/connector/gateway split for Pi's in-process tools
  and OpenCode's plugin/gateway is Phase 5C design work; do not ship a half-outer mode that leaves connectors or state
  unusable.
- **Not in scope:** Windows native (still unsupported as today), `packages/ui` changes, any shared cross-session gateway,
  and any Docker socket passthrough.
