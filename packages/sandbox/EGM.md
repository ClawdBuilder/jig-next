# packages/sandbox

## Overview

`@clawdbuilder/jig-sandbox`: the OS sandbox around an agent. It turns the `sandbox` key of `jig.json` and the protected
paths into bubblewrap arguments (Linux) or a Seatbelt profile (macOS), runs commands or a whole outer session in it,
audits the workspace after each one, and bridges the outer session to host-side Jig services through a one-shot Unix
socket. It sits on [`packages/policy`](../policy/EGM.md) and [`packages/protocol`](../protocol/EGM.md). Parent:
[root](../../EGM.md). What a person sees: [README.md](README.md).

## Interface

Nine entries (`package.json` `exports`), each naming its exports:

- **`.`** (`src/index.ts`): `createSandbox(options)` (`provider.ts`) gives a `ManagedSandbox`, which is the protocol's
  `SandboxProvider` plus `active`, `effectiveMode`, `note`, `whenReady()`, `exec(command, StreamRunOptions)` (streams
  output through `onData`; `writableRoots`, `extraEnv`, `shell`), `canWrite`, `sweep` and `stop()`, which kills every
  command still running and the proxy. Also `probeSandbox` (`probe.ts`), `computeSandboxRules` and the path helpers
  (`paths.ts`, among them `makeEarlyStateFolders`), `auditWorkspaceGuards` (`audit.ts`), `scrubSandboxEnv` (`env.ts`,
  including `HOST_SOCKET_VARS` and `isHostSocketVar`), `buildLinuxBwrapArgs`, `parseBwrapJsonStatus`,
  `bwrapSetupFailed` (`linux.ts`) and `buildMacosSeatbeltProfile`, `buildMacosSandboxArgs` (`macos.ts`), `findGitDirs`,
  `findExistingGitEntries`, `canonicalPath`, `isInsideOrEqual`, `IN_SANDBOX_MCP_SOCK`, `IN_SANDBOX_LLM_SOCK`,
  `IN_SANDBOX_HOOK_SOCK`. The Linux builder also accepts `llmSocket`, `llmEnvTemplate` and `hookSocket`; the macOS
  builder accepts `llmPort` and `hookSocket`.
- **`./pure`** (`src/pure.ts`): `probeSandbox`, `computeSandboxRules`, `canonicalPath`, `isInsideOrEqual`, `detectWsl`,
  `auditWorkspaceGuards`, `formatAuditReport`, `scrubSandboxEnv`, `HOST_SOCKET_VARS`, `effectiveNetworkMode`,
  `SHIM_SPEC_ENV` and their types. Nothing that builds a backend's arguments, runs a command in one, or listens.
- **`./proxy`** (`src/proxy.ts`): `startSandboxProxy({ allowedDomains, deniedDomains, listen? })`. `proxy-main.ts` runs it
  as its own process: it reads `JIG_SANDBOX_PROXY_CONFIG`, prints `{ socket }` or `{ port }`, and stops when its stdin
  closes.
- **`./shim`** (`src/shim-main.ts`): the program `jig-sh` runs for OpenCode as `jig-sh -c <command>`. It reads and removes
  `JIG_SANDBOX_SPEC`, refuses anything else, runs the command in the sandbox, audits, and exits with the command's code
  (`128 + n` for a signal, 126 when the sandbox cannot start).
- **`./mcp-bridge`** (`src/mcp-bridge-main.ts`): `jig-mcp-bridge --socket <path>` (or `JIG_MCP_SOCKET`), a tiny
  zero-dependency stdio ↔ Unix-socket bridge. Only bridged bytes reach stdout; errors go to stderr and exit non-zero.
- **`./mcp-socket`** (`src/mcp-socket.ts`): host-side per-session one-shot Unix socket. `startMcpSocket(options)` makes a
  `0700` directory under a short temp root holding a `0600` socket, closes the listener and unlinks the host path on the
  first accept, pipes the accepted connection to a host child program's stdio (or an injected handler), and removes the
  directory on `close()`. A running gateway gets SIGTERM and 500 ms to exit before SIGKILL. An early exit clears
  the timer so the supervisor can stop immediately. Also `makeSessionDir`, `removeSessionDir`, `sweepSessionDirs`, `SESSION_DIR_PREFIX` and
  `IN_SANDBOX_MCP_SOCK`.
- **`./session`** (`src/session.ts`): `runOuterSession(options)` runs one whole outer-sandboxed agent session. It probes
  fail-closed, computes rules (with subpath/extra-write floors and recursive git/worktree guards), splits host service env
  from a clean sandbox env, starts the filtered proxy, the optional host LLM auth proxy (`llmProxy`, with pre-started
  `llmSocket`/`llmPort`/`llmEnv` accepted too) and one-shot MCP socket + host gateway when asked, mounts or allows an
  optional `hookSocket`, spawns an arbitrary argv inside `bwrap`/`sandbox-exec`, writes an optional `0600` host
  attestation marker, audits the workspace at start and exit and periodically when `auditIntervalMs > 0`, forwards
  signals, and cleans up the session temp/socket dirs and host children. On Linux an LLM relay also requires the trusted
  node path bridge check. `./session-main` (`src/session-main.ts`) reads a JSON session plan on stdin, loads `jig.json`,
  and runs it as `jig-session`.
- **`./llm-proxy`** (`src/llm-proxy.ts`, `src/llm-proxy-http.ts`, plus `src/{llm-providers,aws-credentials,sigv4}.ts`):
  `startLlmProxy(options)` starts the host LLM auth-injecting reverse proxy on a private `0700` dir/`0600` Unix socket
  (Linux) or `127.0.0.1:0` (macOS), validates a per-session dummy credential in constant time, enforces provider path and
  optional model allow-lists, caps request bodies (16 MiB default), strips caller auth and hop-by-hop headers, injects real
  API-key/bearer auth or re-signs Bedrock SigV4 for the pinned upstream, and streams responses back with backpressure.
  The optional `modelGate(model | undefined)` is asked on every authenticated request with an allowed path after the body
  is read and the static `allowedModels` check passes, before anything goes upstream; it is asked for the model from the
  path (Bedrock, Gemini) or a JSON-object body (others) and again for each fallback in that body's `models` list, a `GET`
  of a `/models` list skips it, a reason answers HTTP 400 with the JSON error shape and a thrown error refuses with the
  check message. It
  exposes `socketPath`/`port`, `dummyCredential`, `env`/`envTemplate` and an idempotent `close()`. The supporting modules
  provide the provider registry and `llmSandboxEnvFor`, zero-dependency host AWS credential resolution
  (`resolveHostAwsCredentials`: env, shared INI files, opt-in `credential_process`) and the pure `node:crypto` SigV4
  signer (`signAwsV4`, `canonicalUriEncode`, `canonicalQueryString`, `sha256Hex`). `./llm-proxy-main`
  (`src/llm-proxy-main.ts`) reads a JSON config from `--config`/env/stdin, prints one JSON line and shuts down on signals
  or stdin EOF as `jig-llm-proxy`.

## Invariants

- **No third-party dependency**: only `@clawdbuilder/jig-policy`, `@clawdbuilder/jig-protocol` and `node:` modules.
  `"sideEffects": false`, so a bundler keeps only what an entry uses.
- **`./pure` holds no network code**: no `node:http`, `node:https`, `node:net`, `node:tls`, `node:dns`, `node:dgram`
  or `node:http2`, and no import of `linux.ts`, `macos.ts`, `provider.ts`, the proxy, `llm-proxy.ts`, `llm-proxy-http.ts`,
  `mcp-socket.ts`, `mcp-bridge-main.ts`, `session.ts` or `session-main.ts`. The OpenCode plugin bundles it, and
  `build-opencode.mjs` fails if anything else gets in.
- **Fail closed.** A sandbox that is enabled and cannot start refuses every command or outer session with the reason
  and the fix; it never runs one outside. A configuration with a problem refuses. A bwrap that fails while it sets up is
  told apart from the command's own exit code by `--json-status-fd`: bwrap writes `child-pid` before it mounts anything
  and `exit-code` only after the command ran, so no `exit-code` (and no signal) is a setup failure. An outer session
  with `sandbox.enabled: false` is refused by the supervisor, never run unsandboxed.
- **No shell quoting.** A shell command goes to the inner shell as one `-c` argument; the outer session runs its argv
  directly (`-- program ...args`), and the filtered-mode TCP→Unix bridge forwards argv directly without a shell too. Paths
  reach Seatbelt as `-D` parameters, never written into the profile.
- **Writable roots have a floor**: never `/`, the home folder, or a folder that holds Jig's or the agent's configuration
  or state (`forbiddenRootContains`). `sandbox.allowWrite` and `extraWritableRoots` pass the same floor and run git
  discovery/guards; extra writable/read-only binds passed to the builders are refused when they would expose a secret or
  make a guarded path writable. A read-only role (`roleReadOnly`) gets no writable root but its `/tmp`.
- **Secrets last.** In the Seatbelt profile, where the last matching rule wins, guarded-write denials come after the
  writable roots and secret read-and-write denials after everything. After the network rules, the LLM localhost port,
  one-shot MCP socket allowance and hook socket allowance (when present) come before every secret folder's
  `connect()`/`bind()` denial on a Unix socket (`network-outbound`/`network-bind` with a `unix-socket` filter): Seatbelt
  judges those as network operations, which `open` mode allows and the file denials do not cover. On Linux, host sockets
  are `--ro-bind` mounts after secrets; the LLM socket is relayed to `127.0.0.1:<ephemeral>` by the in-sandbox bridge so
  it works even with `network.mode: "off"`, replacing `__JIG_LLM_BASE_URL__` only in the sandbox env.
- **Host LLM proxy keeps real model credentials off the sandbox.** The sandbox sees only a per-session dummy credential
  and localhost base URL(s). The proxy validates the dummy in constant time before path/model checks, accepts only
  origin-form `GET`/`POST` requests (no `CONNECT`, absolute URLs, traversal or encoded slashes/backslashes), strips all
  caller auth/hop-by-hop headers, forwards over HTTPS with certificate verification (loopback HTTP only when explicitly
  allowed for tests), caps bodies, enforces provider paths/models, applies the injected `modelGate` before forwarding
  (refusals are 400 JSON, never upstream), re-signs Bedrock SigV4 with host credentials including
  session tokens over the exact forwarded request, and never logs prompts, bodies, responses or secret headers. Host AWS
  credentials come from host env, shared INI profiles or an explicitly opted-in `credential_process`; secrets never appear
  in error messages.
- **Git discovery and audit are recursive and bounded.** Repositories, bare repos and worktrees are discovered up to
  depth six, skipping `node_modules` and non-git dot-directories while descending into `.git/worktrees` and
  `.worktrees`. A worktree session guards the main checkout's `<commonDir>/HEAD` and `<commonDir>/index` read-only while
  keeping the worktree's own HEAD and common objects/refs writable for commits. A newly created `.git` file is exempted
  only when its `gitdir:` resolves inside a known `<commonDir>/worktrees/`; any `hooks`, `config`, `config.worktree` or
  `info/attributes` inside worktree gitdirs is quarantined. `sandbox.allowWrite` roots get the same git guards. A `.git`
  writable root never gets project/repository `RUNS_LATER` expansions.
- **The one-shot MCP socket accepts once.** The listener closes and its host path is unlinked on the first accept, so a
  second `connect()` cannot get through (a `--ro-bind` mount keeps the socket inode visible in Linux, where a second
  connect fails `ECONNREFUSED`). Stale `jig-s-*` session directories are swept on start. The sandbox never gets a
  persistent/multiplexed gateway socket.
- **Host env and sandbox env are separate.** The gateway child runs with the host/service env and secrets; the sandbox
  gets a clean allow-listed env with no real credentials, host socket variables (including `DOCKER_HOST`,
  `CONTAINER_HOST` and `TESTCONTAINERS_*`), Docker vars, or `PATH` entries inside writable roots/temp/secrets. The
  program and filtered node path must be trusted absolute files outside writable roots, temp and secrets.
- **Interactive Linux sessions gate on TIOCSTI.** `runOuterSession` drops `--new-session` only when `interactive` is
  true, the platform is Linux, and `/proc/sys/dev/tty/legacy_tiocsti` is exactly `0`; otherwise it refuses interactive
  mode. It wraps `bwrap` to ignore terminal signals so the inner agent receives them, ignores host `SIGINT`, and forwards
  `SIGTERM`/`SIGHUP`/`SIGWINCH` to bwrap's host `child-pid`. Non-interactive sessions always use `--new-session`.
- **Attestation markers stay outside writable roots.** A session marker is written `0600` (atomic rename) only after
  bwrap reports `child-pid` (or Seatbelt spawns), never inside writable roots/temp/secrets, and is removed on exit.
- **Secret folders that appear later are hidden from the start.** bwrap hides a secret folder only if it exists when
  the sandbox is built, so `computeSandboxRules` first makes the state folder's `daemon`, `watches` and `run-streams`
  (`earlyStateSecretFolders` in policy) when they are absent. A command that started before the daemon did never sees
  its socket, nor a launched agent's transcript.
- **The probe finds the programs** in system folders only (`/usr/bin`, `/bin`, `/usr/local/bin`, `/opt/homebrew/bin`),
  or where `sandbox.programs` of your own file says, and runs a smoke command with the full flag set. On WSL it checks
  that a Windows program cannot start inside.

## Side Effects

- A private `/tmp` per sandbox (`jig-sb-<uid>-<random>` under `/tmp` on Linux, the system temp folder on macOS), mode
  0700, removed by `stop()`.
- For outer sessions, per-session private `jig-s-*` directories (mode 0700) under `/tmp` (or the system temp folder) for
  the session temp folder, one-shot MCP socket and LLM auth proxy socket; removed on exit, stale ones swept on start. The
  host gateway child, filtered proxy and LLM auth proxy are stopped on exit; a configured `credential_process` runs on the
  host only when opted in, and `auditIntervalMs` uses an unref'd periodic workspace audit.
- An optional host attestation marker file (`0600`) outside writable roots while a session runs, removed on exit.
- `<state folder>/sandbox/removed/`: what the audit moves out of the workspace.
- `<state folder>/daemon/`, `<state folder>/watches/` and `<state folder>/run-streams/`, mode 0700, made by `computeSandboxRules` when absent (the state
  folder too, when it is absent). Nothing outside the state folder, and nothing already there is changed.
- Runs `bwrap` or `sandbox-exec`, and the person's shell or the outer session's argv inside it. In `filtered` mode, a
  proxy on a Unix socket (Linux) or `127.0.0.1` (macOS) that resolves names and connects to the allowed hosts.

## Verification

```bash
node --test "packages/sandbox/test/*.test.ts"                          # escape tests skip without a working sandbox
JIG_REQUIRE_SANDBOX=1 node --test "packages/sandbox/test/*.test.ts"    # and fail instead
```

`unit.test.ts` checks the rules, git discovery/audit, the arguments, the profiles and the status parsing on every OS;
`proxy.test.ts` the proxy with a fake resolver; `llm-proxy.test.ts` SigV4 vectors, host AWS credential loading, live
proxy auth/SigV4 injection, allow-lists, body cap, streaming and secret-leak checks; `mcp-socket.test.ts` the one-shot
socket, bridge and stale sweep; `escape.test.ts` and `session.test.ts` real escapes, an outer session with the LLM
proxy relay and periodic audit on Linux and macOS. CI runs the real tests with `JIG_REQUIRE_SANDBOX=1` in
`sandbox-linux` and `sandbox-macos`. For the local WSL2 check, see [Platforms and tests](../../CONTRIBUTING.md#platforms-and-tests).
