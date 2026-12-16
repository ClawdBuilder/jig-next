# Working in jig-next

Rules for anyone changing this repository, person or agent. [EGM.md](EGM.md) is the map. Each package's `EGM.md` holds
its interface and invariants.

## Before you start

- Read the `EGM.md` of every package you will touch. Its invariants are the contract.
- Keep a change inside the packages it needs. A connector does not reach into the gateway, and an adapter does not
  reach into a connector.

## Boundaries

| Package | May import |
| --- | --- |
| `packages/protocol` | its own files only, type imports included |
| `packages/policy` | protocol; `node:crypto`, `node:fs`, `node:os`, `node:path`, `node:url`. No network, no child process |
| `packages/runtime` | protocol, policy, `marked`, `node:` modules. No MCP |
| `packages/gateway` | protocol, policy, runtime, `@modelcontextprotocol/{server,client}`, `node:` modules. No connector |
| `packages/sandbox` | protocol, policy, `node:` modules. No npm package. `src/pure.ts` and what it imports: no `node:http`, `https`, `net`, `tls`, `dns`, `dgram` or `http2`, and none of `linux.ts`, `macos.ts`, `provider.ts`, the proxy, `mcp-socket.ts`, `mcp-bridge-main.ts`, `session.ts` or `session-main.ts`. `./session`, `./session-main` and `./mcp-socket` may use `node:http`, `net` or child processes through their own entries; they import no gateway, runtime, connector or MCP |
| `connectors/*` | protocol, policy, runtime, `node:` modules. No MCP, no other connector |
| `adapters/claude-code` hook files | policy and protocol, `node:fs`, `node:os`, `node:path` |
| `adapters/claude-code` adapter and launcher files (`src/*.ts` but the hook files and `gateway-main.ts`) | policy and protocol, `node:` modules other than HTTP. Never the daemon: the launcher is handed to it. `hook-main.ts` never reaches `launcher.ts` |
| `adapters/claude-code/src/gateway-main.ts` | also the gateway, the built-in connectors and `@clawdbuilder/jig-daemon/watch-client` (no other part of the daemon). Nothing imports this file |
| `adapters/pi` adapter files (`src/*.ts` but `extension-main.ts`) | protocol, policy, `@clawdbuilder/jig-sandbox/pure`, `node:` modules other than HTTP |
| `adapters/opencode` adapter files (`src/*.ts` but `plugin-main.ts` and `gateway-main.ts`) | protocol, policy, `@clawdbuilder/jig-sandbox/pure`, `node:` modules other than HTTP |
| `adapters/opencode/src/plugin-main.ts`, `src/plugin/` | policy, `@clawdbuilder/jig-sandbox/pure`, and `node:child_process`, `crypto`, `fs`, `os`, `path`, `url`: no network module, and the proxy only as a separate process. Never OpenCode, `effect`, Pi or TypeBox: OpenCode's types are written out structurally. `src/index.ts` never reaches them |
| `adapters/opencode/src/gateway-main.ts` | also the gateway, the built-in connectors (`review` only beside an active sandbox), `@clawdbuilder/jig-daemon/watch-client` (no other part of the daemon), `@clawdbuilder/jig-sandbox` and its `/proxy`. Nothing imports this file |
| `adapters/pi/src/extension-main.ts`, `src/extension/` | also the gateway, the runtime, the built-in connectors (`review` only beside an active sandbox), `@clawdbuilder/jig-daemon/watch-client` (no other part of the daemon), `@clawdbuilder/jig-sandbox` and its `/proxy`. Never Pi or TypeBox: Pi's types are written out structurally. Nothing but the bundle imports `extension-main.ts`, and `src/index.ts` never reaches `src/extension/` |
| `packages/ui` | protocol, policy, `node:` modules. No gateway, runtime, CLI, connector or MCP; no runtime npm dependency |
| `packages/daemon` | protocol, policy, `node:` modules; `packages/ui` only as `import type` (its caller hands the module in). No gateway, runtime, CLI, connector or MCP: connector code runs in a child process of the bundled gateway (`--watch`), whose file is handed in. `src/client.ts`, `src/wire.ts` and `src/watch-client.ts`: no `node:http`, `https`, `http2`, `tls`, `dns` or `dgram`. `src/files.ts`, `src/config.ts`, `src/runs-files.ts`, `src/watches-files.ts` and `src/service-files.ts`: `node:fs` and `node:path` only, so no network module and no child process. It imports no adapter: launchers are handed in |
| `packages/cli` | protocol, policy, the adapters. The gateway and the runtime only as `import type` or `await import()`; `packages/ui` only as `import type` or `await import()` in `commands/ui.ts` and `commands/serve.ts`; `packages/daemon` only as `import type` or `await import()` (`commands/serve.ts`, `commands/daemon.ts`, `commands/daemon-service.ts`, `commands/daemon-start.ts`, `daemon-service-plan.ts`, `ui-attach.ts`, `runs-client.ts`, `commands/watches.ts`), but `@clawdbuilder/jig-daemon/files`, `@clawdbuilder/jig-daemon/runs-files`, `@clawdbuilder/jig-daemon/watches-files` and `@clawdbuilder/jig-daemon/service-files`, which any command may import statically |

Nothing imports Pi or OpenCode. Every bare import must be a dependency in the importing package's own `package.json`
(`scripts/check-runtime-deps.mjs`).

## Hook purity

The Claude Code hook runs once for every tool call, in a new process. Keep `dist/jig-hook.mjs` small and pure. It
loads the policy engine only: no runtime, MCP, `node:http`, `marked`, child process or connector. If a change makes
`plugin.test.ts` or `npm run check:claude` report a forbidden module in the hook, move the code out of the hook path.
Do not loosen the check.

## Policy changes

- **Fail closed.** If a call cannot be judged, deny it. If a value cannot be redacted, withhold it.
- **Only tighter.** Nothing an extended file, a connector or a shipped rule adds may loosen a decision. Nothing may allow
  a production write.
- **Never weaken a test to make it pass.** A failing floor test means the change is wrong.

## No company names, people or secrets

This is a public repository. Code, tests, fixtures, docs, commit messages and branch names must not hold:

- company, team or product names (use `acme`, `example.com`, `orders-api`);
- people's names, email addresses, user names or account ids;
- internal host names, cloud account numbers, ticket keys from a real tracker;
- tokens, passwords or keys, even expired ones. Use secret references such as `pass:work/jira-token`.

Before you commit, check your diff for these. Commit with a public identity. `npm run check:emails` checks author
and committer emails against a private scan list.

When you read a credential file, read only what the task needs, and never print a value. Name keys, not values.

## Code style

- TypeScript that Node can strip: no enums, namespaces or parameter properties (`erasableSyntaxOnly`). Imports name the
  `.ts` file. Use `import type` for types (`verbatimModuleSyntax`).
- Each `src/index.ts` names its exports. Never `export *`.
- Biome formats and lints: 4 spaces, 120 columns, double quotes, trailing commas. Run `npm run format`.
- Keep a source file under 500 lines. Split by responsibility.
- Comments say why, in plain words.

## Dependencies

- Exact versions only (`"4.13.14"`, never `"^4.13.14"`). `.npmrc` makes `npm install` write exact versions.
- Add a dependency to the package that imports it, not to the root.
- Use the latest stable release, and fix what breaks rather than downgrading.

## Done means checked

Run these before you call a change done, and report what failed:

```bash
npm run check          # exact pins, runtime imports, tsc, biome ci
npm test
npm run check:claude   # when you touched policy, gateway, a connector or adapters/claude-code
npm run check:pi       # when you touched policy, runtime, gateway, a connector, packages/sandbox or adapters/pi
npm run check:opencode # when you touched policy, gateway, a connector, packages/sandbox or adapters/opencode
JIG_REQUIRE_SANDBOX=1 node --test "packages/sandbox/test/*.test.ts"  # when you touched packages/sandbox
npm run check:cli      # when you touched packages/cli, packages/ui or packages/daemon
```

- Never commit `adapters/claude-code/dist/`, `adapters/pi/dist/`, `adapters/opencode/dist/` or `node_modules/`.
- When a package's interface, invariants or side effects change, update its `EGM.md` in the same change.
- A check that needs a real system (Claude Code, Pi, OpenCode, GitHub, Jira, a log store) is not run by the tests. Say so when it
  matters.
