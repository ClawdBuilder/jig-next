# Contributing

Thanks for helping. This page covers setting up the workspace, running the checks, and adding a connector or an agent
adapter. The rules every change follows are in [AGENTS.md](AGENTS.md). The map of the code is [EGM.md](EGM.md).

## Set up

You need Node.js 22.19 or newer and npm. Node runs the TypeScript sources directly.

```bash
git clone https://github.com/ClawdBuilder/jig-next.git
cd jig-next
npm ci --ignore-scripts
```

The workspaces (`packages/*`, `connectors/*`, `adapters/*`) are linked by npm. Run the CLI from source with
`node packages/cli/src/main.ts <command>`.

## Check your change

```bash
npm run check          # exact pins, runtime imports, tsc, biome ci
npm test               # all tests, with node --test
npm run check:claude   # packs the Claude Code plugin and runs its hook and gateway with no node_modules
```

- One test file: `node --test connectors/jira/test/jira.test.ts`.
- Format: `npm run format`. Lint only: `npm run lint`.
- Build the Claude Code plugin's bundles for local use: `npm run build:claude`. They land in
  `adapters/claude-code/dist/`, which is never committed.

CI runs `npm run check`, `npm test` and the packed checks on Node 22.19.0, 24 and 26, then fails if they leave the
working tree dirty. Platform-specific jobs are listed below.

Before you test against a real agent, use an isolated profile so that your own settings stay untouched
([Getting started](docs/getting-started.md#try-it-in-an-isolated-profile)).

## Platforms and tests

Jig runs on Linux and macOS. On Windows, run Jig inside a WSL2 Linux distribution. Native Windows is unsupported.

| Environment | Prerequisites | Automated coverage |
| --- | --- | --- |
| Linux | Bubblewrap and permission to create user namespaces | CI runs the full suite and packed checks on Ubuntu. A second job requires a real sandbox for the suite and the Pi, OpenCode and CLI checks. |
| macOS | Seatbelt via `sandbox-exec` | CI checks the sandbox, service files, daemon recovery and the packed Pi extension. Live launchd startup and desktop notifications still need a Mac for manual testing. |
| WSL2 | Linux prerequisites, a kernel release marked `WSL2` and working Windows interop | Run `npm run check:wsl2` locally. There is no hosted WSL2 job. Desktop notifications are disabled on WSL. |

The WSL2 check runs a fixed echo command via `/mnt/c/Windows/System32/cmd.exe` outside the sandbox, then checks that
the sandbox probe reports Windows interop blocked. If the host command is unavailable, the check stops without
claiming isolation. It then runs the sandbox tests, daemon recovery tests and packed Pi check. A working sandbox
is required. Custom kernels without the WSL2 marker cannot use this check.

## Add a connector

A connector is a `ConnectorModule` (`packages/protocol/src/tool.ts`): data that any host of the runtime can register.

1. Create `connectors/<name>/` with a `package.json` named `@clawdbuilder/jig-<name>`. Its dependencies are exact
   versions of `@clawdbuilder/jig-protocol`, `-policy` and `-runtime`, and nothing else unless you need it.
2. Export a factory that returns the module:

   ```ts
   export function createExampleConnector(): ConnectorModule {
       return {
           name: "example",
           version: "0.1.0",
           tools: [exampleTool],      // EngineTool: tool, plugin, label, description, input, classify, execute, preview?
           sections: [{ name: "example", validate: validateExampleSection }],
           skillsDir: fileURLToPath(new URL("../skills", import.meta.url)),
       };
   }
   ```

3. Make each tool's `classify` return the environment and effect of a call (`read` or `write`). The policy decides
   from that, so classify honestly and fall back to the stricter answer.
4. Give every write a `preview` built from the same plan `execute` sends. Put a SHA-256 `fingerprint` of that plan
   in the preview, and have `execute` plan again and refuse when `call.seen.fingerprint` differs.
5. Read credentials only through `jig.http.request` and `jig.exec`, with secret references from the section. Never
   read a token yourself, and never put one in an error.
6. Keep no state between calls: no module-level mutable value, no `process.cwd()`. Read settings on every call.
7. Write tests in `connectors/<name>/test/` with a fake network or fake programs, plus a `skills/<name>/SKILL.md`,
   a `README.md` and an `EGM.md`.

To ship it with Claude Code, add it to `adapters/claude-code/src/gateway-main.ts` and to that adapter's dependencies,
and update the tool list `scripts/check-claude.mjs` expects. Otherwise, people load it from their configuration:

```json
{ "connectors": { "example": "@acme/jig-example" } }
```

## Add an agent adapter

An adapter is an `AgentAdapter` (`packages/protocol/src/adapter.ts`): `detect`, `doctor`, `planSetup`,
`applySetup`, `removeSetup` and `syncSkills`.

1. Create `adapters/<agent>/`, using `adapters/pi` as the model. It may import the protocol, the policy engine and
   `node:` modules, never the agent itself.
2. `planSetup` lists every change (`write`, `merge`) before anything is written. `applySetup` records each change
   in `<stateDir>/setup-list.json` under the agent's name, so that `removeSetup` takes out exactly what setup added
   and nothing the person changed since.
3. Preserve the person's settings file: indentation, byte-order mark, line endings, final newline and key order.
4. Add the adapter to `defaultAdapters()` in `packages/cli/src/adapters.ts`. No CLI command names an agent.
5. Test against fake programs and a temporary home folder. Say in the adapter's `EGM.md` what the tests do not cover:
   the real agent.

## Pull requests

- Keep each pull request to one change, and say why it is needed.
- Update the `EGM.md` of every package whose interface, invariants or side effects changed, and the docs a user
  would read.
- Add a line to the `Unreleased` section of [CHANGELOG.md](CHANGELOG.md).
- Commit with a public identity, with no company or personal details ([AGENTS.md](AGENTS.md)).

Security problems go through private reporting, not a pull request ([SECURITY.md](SECURITY.md)).
