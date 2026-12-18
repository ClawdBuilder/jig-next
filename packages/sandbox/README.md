# How Jig confines a shell command

The `@clawdbuilder/jig-sandbox` package uses Bubblewrap on Linux and Seatbelt on macOS.
It runs Pi's Bash tool, OpenCode shells and sandboxed `workflow test` commands.

![In the default sandbox a command can edit an ordinary project file. Secret paths are hidden and network access is off.](../../docs/assets/sandbox.svg)

**Check the host first.** Run `jig-v2 doctor` and look at the sandbox result for your agent.
A blocked startup is different from a command rejected by policy. See [host checks](#checking-it)
before adjusting [settings](#settings).

The only package dependencies are Jig's policy engine and protocol.

## What a command can and cannot do

- **Write** only in the session's folder (and folders `sandbox.allowWrite` adds), and in a `/tmp` of its own that lasts
  for the session. Everything else is mounted read-only.
- **Not read** credential stores: the protected paths of `jig.json` marked secret, the agent's own logins, and the
  stores in `SANDBOX_HIDDEN_HOME` (keyrings, browser profiles, shell history, other agents' and CLIs' credentials, the
  macOS keychain files).
- **Not write** what runs later or decides what runs: `.git/config`, `.git/hooks`, Jig's configuration and state, the
  agent's settings and plugins. A guarded path that a command plants, a symlink at one, or a new nested `.git` is
  moved to `<state folder>/sandbox/removed/` once the command ends, and before the next one starts.
- **Not see** credential environment variables (`SECRET_ENV_VARS`, names that look like a credential, `env:`
  references of `jig.json`) nor the host's sockets: D-Bus, the SSH and GPG agents, and Windows programs under WSL.
- **Network** follows `sandbox.network.mode`: `off` (the default; `ask` works as `off` for now), `filtered` (only
  through Jig's proxy, to `allowedDomains` and never to a private, loopback or metadata address), or `open`.

When the sandbox cannot start (no `bwrap`, user namespaces blocked by AppArmor, WSL interop not blocked), the command is
refused with the reason and how to fix it. Nothing falls back to running without it unless `jig.json` says
`"sandbox": { "enabled": false }`, which only your own file may say, and which an extended file's `"required": true`
forbids.

## Settings

The `sandbox` key of `jig.json` ([Configuration](../../docs/configuration.md#sandbox)):

```json
{
    "sandbox": {
        "network": { "mode": "filtered", "allowedDomains": ["github.com", "*.npmjs.org"] },
        "allowWrite": ["~/.cache/my-build"],
        "env": { "keep": ["BUILD_TOKEN"] }
    }
}
```

## Checking it

`jig-v2 doctor` says whether the sandbox works for Pi and OpenCode, and why not. On Linux, install bubblewrap
(`sudo apt install bubblewrap`). On Ubuntu 24.04 and later, AppArmor lets only programs with a profile create user
namespaces; give `bwrap` one rather than turning the restriction off for every program.

## As a library

- `.`: `createSandbox(options)` gives a `ManagedSandbox` (`active`, `effectiveMode`, `note`, `whenReady`, `exec`, `run`,
  `canWrite`, `sweep`, `stop`), plus `probeSandbox`, `computeSandboxRules`, `auditWorkspaceGuards` and the argument
  builders for each backend.
- `./pure`: what a policy-only plugin may hold: probing, path rules, the audit, environment scrubbing and the network
  mode. No backend, no proxy.
- `./proxy`: `startSandboxProxy`, the filtered-network proxy (`node:http`, `node:net`, `node:dns`).
- `./shim`: the program `jig-sh` runs for OpenCode.

Internals: [EGM.md](EGM.md).

[Jig guides](../../docs/README.md) · [Project home](../../README.md)
