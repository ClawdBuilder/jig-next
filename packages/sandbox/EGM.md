# packages/sandbox

## Overview

`@clawdbuilder/jig-sandbox`: the OS sandbox around an agent's shell. It turns the `sandbox` key of `jig.json` and the
protected paths into bubblewrap arguments (Linux) or a Seatbelt profile (macOS), runs commands in it, and audits the
workspace after each one. It sits on [`packages/policy`](../policy/EGM.md) and [`packages/protocol`](../protocol/EGM.md).
Parent: [root](../../EGM.md). What a person sees: [README.md](README.md).

## Interface

Four entries (`package.json` `exports`), each naming its exports:

- **`.`** (`src/index.ts`): `createSandbox(options)` (`provider.ts`) gives a `ManagedSandbox`, which is the protocol's
  `SandboxProvider` plus `active`, `effectiveMode`, `note`, `whenReady()`, `exec(command, StreamRunOptions)` (streams
  output through `onData`; `writableRoots`, `extraEnv`, `shell`), `canWrite`, `sweep` and `stop()`, which kills every
  command still running and the proxy. Also `probeSandbox` (`probe.ts`), `computeSandboxRules` and the path helpers
  (`paths.ts`, among them `makeEarlyStateFolders`), `auditWorkspaceGuards` (`audit.ts`), `scrubSandboxEnv` (`env.ts`), `buildLinuxBwrapArgs`,
  `parseBwrapJsonStatus`, `bwrapSetupFailed` (`linux.ts`) and `buildMacosSeatbeltProfile`, `buildMacosSandboxArgs`
  (`macos.ts`).
- **`./pure`** (`src/pure.ts`): `probeSandbox`, `computeSandboxRules`, `canonicalPath`, `isInsideOrEqual`, `detectWsl`,
  `auditWorkspaceGuards`, `formatAuditReport`, `scrubSandboxEnv`, `HOST_SOCKET_VARS`, `effectiveNetworkMode`,
  `SHIM_SPEC_ENV` and their types. Nothing that builds a backend's arguments, runs a command in one, or listens.
- **`./proxy`** (`src/proxy.ts`): `startSandboxProxy({ allowedDomains, deniedDomains, listen? })`. `proxy-main.ts` runs it
  as its own process: it reads `JIG_SANDBOX_PROXY_CONFIG`, prints `{ socket }` or `{ port }`, and stops when its stdin
  closes.
- **`./shim`** (`src/shim-main.ts`): the program `jig-sh` runs for OpenCode as `jig-sh -c <command>`. It reads and removes
  `JIG_SANDBOX_SPEC`, refuses anything else, runs the command in the sandbox, audits, and exits with the command's code
  (`128 + n` for a signal, 126 when the sandbox cannot start).

## Invariants

- **No third-party dependency**: only `@clawdbuilder/jig-policy`, `@clawdbuilder/jig-protocol` and `node:` modules.
  `"sideEffects": false`, so a bundler keeps only what an entry uses.
- **`./pure` holds no network code**: no `node:http`, `node:https`, `node:net`, `node:tls`, `node:dns`, `node:dgram`
  or `node:http2`, and no import of `linux.ts`, `macos.ts`, `provider.ts` or the proxy. The OpenCode plugin bundles it,
  and `build-opencode.mjs` fails if anything else gets in.
- **Fail closed.** A sandbox that is enabled and cannot start refuses every command with the reason and the fix; it never
  runs one outside. A configuration with a problem refuses. A bwrap that fails while it sets up is told apart from the
  command's own exit code by `--json-status-fd`: bwrap writes `child-pid` before it mounts anything and `exit-code` only
  after the command ran, so no `exit-code` (and no signal) is a setup failure.
- **No shell quoting.** The command goes to the inner shell as one `-c` argument; paths reach Seatbelt as `-D`
  parameters, never written into the profile.
- **Writable roots have a floor**: never `/`, the home folder, or a folder that holds Jig's or the agent's configuration
  or state (`forbiddenRootContains`). A read-only role (`roleReadOnly`) gets no writable root but its `/tmp`.
- **Secrets last.** In the Seatbelt profile, where the last matching rule wins, guarded-write denials come after the
  writable roots and secret read-and-write denials after everything. After the network rules, every secret folder also
  denies `connect()` and `bind()` on a Unix socket in it (`network-outbound`/`network-bind` with a `unix-socket`
  filter): Seatbelt judges those as network operations, which `open` mode allows and the file denials do not cover.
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
- `<state folder>/sandbox/removed/`: what the audit moves out of the workspace.
- `<state folder>/daemon/`, `<state folder>/watches/` and `<state folder>/run-streams/`, mode 0700, made by `computeSandboxRules` when absent (the state
  folder too, when it is absent). Nothing outside the state folder, and nothing already there is changed.
- Runs `bwrap` or `sandbox-exec`, and the person's shell inside it. In `filtered` mode, a proxy on a Unix socket (Linux)
  or `127.0.0.1` (macOS) that resolves names and connects to the allowed hosts.

## Verification

```bash
node --test "packages/sandbox/test/*.test.ts"                          # escape tests skip without a working sandbox
JIG_REQUIRE_SANDBOX=1 node --test "packages/sandbox/test/*.test.ts"    # and fail instead
```

`unit.test.ts` checks the rules, the arguments, the profile and the status parsing on every OS; `proxy.test.ts` the proxy
with a fake resolver; `escape.test.ts` real escapes on Linux and macOS. CI runs the last two with
`JIG_REQUIRE_SANDBOX=1` in `sandbox-linux` and `sandbox-macos`.
