# Claude Code adapter

`@clawdbuilder/jig-claude-code` is two things in one folder:

- **a Claude Code plugin**: a hook that judges every tool call, Jig's MCP gateway with the built-in connectors, and a
  `jig` skill;
- **Jig's `AgentAdapter` for Claude Code**, which `jig setup`, `jig doctor` and `jig skills sync` use.

Install and check it with [Getting started](../../docs/getting-started.md#claude-code).

## Plugin structure

```text
adapters/claude-code/
├── .claude-plugin/
│   ├── plugin.json        # name "jig", option jig_config_dir, MCP server "gateway"
│   └── marketplace.json   # marketplace "clawdbuilder", so the plugin installs as jig@clawdbuilder
├── hooks/hooks.json       # SessionStart, PreToolUse, PostToolUse, PostToolUseFailure
├── skills/jig/SKILL.md    # how the agent should treat Jig's answers and tools
├── src/                   # the adapter, the hook and the gateway entry
└── dist/                  # built by npm run build:claude; never committed
    ├── jig-hook.mjs
    └── jig-gateway.mjs
```

Both bundles run with no `node_modules`. The plugin's one option, `jig_config_dir`, names the folder of `jig.json`.
Left empty, or as an unfilled `${…}` placeholder, it is unset, and the default applies: `$JIG_CONFIG_DIR`, else
`~/.config/jig`. An empty path never means the working folder.

## Hooks

Every event runs `node dist/jig-hook.mjs`, a new process that loads only the policy engine.

| Event | What the hook does |
| --- | --- |
| `PreToolUse` (every tool, 10 s, `onFailure: "block"`) | Translates the call to an `Operation`, judges it, and prints `deny` or `ask` with the reason. Says nothing for an allow, so Claude Code's own permissions still apply. Writes one `decision` record |
| `PostToolUse` | Replaces `Bash` output and MCP results only when redaction changed them |
| `SessionStart`, `PostToolUseFailure` | Nothing yet |
| `Stop`, `SubagentStop`, `SessionEnd` (no matcher, 10 s) | Counts what the session cost: reads the transcript (and the subagents' ones) from where the last read stopped and writes one `turn` record for each message, with the tokens, cached and not cached, and the cost from Jig's price table. Prints nothing, never blocks, and exits 0 whatever it finds |

Unreadable input, or any error while judging, prints a deny. Claude Code reads `onFailure: "block"` from 2.1.295 on,
so `jig doctor` reports an older Claude Code as an error.

The usage events are part of the plugin, so `jig setup claude-code` needs nothing more for them. Where each transcript was read to is
kept in `<state folder>/usage/claude-code/<session>.json`, which `jig usage import claude-code` shares, so sessions from before can be counted
once, and nothing twice. `jig usage` shows the result ([Getting started](../../docs/getting-started.md#see-what-your-agents-cost)).

Not judged by the hook: `REPL`, whose inner calls fire the hook themselves, and the tools of this plugin's own
gateway, which judges them. Those are recognized by the server's source (`plugin`) and name (`plugin:jig:gateway`),
never by the tool's name alone. Every other tool the hook does not know asks.

## Gateway tools

The plugin's MCP server is named `gateway`. It is `packages/gateway` with `git-forge`, `logs` and `jira` built in,
started with `--agent claude-code`. Claude Code names its tools:

| Tool | From |
| --- | --- |
| `mcp__plugin_jig_gateway__jig` | Jig itself: `action: "status"` |
| `mcp__plugin_jig_gateway__pr`, `…__release` | [git-forge](../../connectors/git-forge/README.md) |
| `mcp__plugin_jig_gateway__logs` | [logs](../../connectors/logs/README.md) |
| `mcp__plugin_jig_gateway__jira` | [jira](../../connectors/jira/README.md) |

Connectors listed in `jig.json`'s `connectors` section and upstream MCP servers join them. The rule
`mcp__plugin_jig_gateway__*`, added by `jig setup claude-code --allow-gateway-tools`, skips Claude Code's own
question for these tools. The gateway still asks for every write, with a preview.

## OS sandbox setup

The hook sees a shell command's text, not what a script or alias does. Claude Code's sandbox confines the command
itself. `jig setup claude-code` merges these into Claude Code's user `settings.json` (`--profile <dir>`, else
`agents.claude-code.configDir` in `jig.json`, else `$CLAUDE_CONFIG_DIR`, else `~/.claude`):

| Setting | Value |
| --- | --- |
| `sandbox.enabled` | `true` |
| `sandbox.allowUnsandboxedCommands` | `false` |
| `sandbox.filesystem.denyRead` | Every secret path: Jig's defaults, `protectedPaths.secret`, the password store and `file:` secret files |
| `sandbox.credentials.files` | The same paths, `deny` |
| `sandbox.credentials.envVars` | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, and every `env:` secret reference, `deny` |
| `permissions.deny` | `Read(…)` and `Edit(…)` for secret paths, `Edit(…)` for guarded ones, including `jig.json` and every file it extends |

- `~/.ssh` gets an `Edit` deny only: a `Read` deny would close it to the sandbox too, and `git push` over SSH would
  stop working. The hook still refuses the file tools there.
- Outbound network stays closed by default in the OS sandbox. On first use (such as `git push`), Claude Code can ask in
  the terminal via `allowed_domains`, or you can pre-allow specific hosts with `jig setup claude-code --allow-domain <host>`
  (repeatable), which adds them to `sandbox.network.allowedDomains` and records them for `--remove`.
- `gh` and `glab` logins stay closed to the sandbox. `pr` and `release` run in the gateway, outside it, so the
  sandboxed shell never reads a forge token.
- A path whose write only asks (skills, agents, commands) gets no deny rule, which would refuse what Jig lets a person
  allow.

Setup only adds entries. It never overwrites a value you set, and keeps the file's indentation, line endings and key
order. `jig setup claude-code --remove` takes out only what setup recorded and you have not changed since.

## `jig doctor` checks

- Claude Code is installed, at 2.1.295 or newer.
- `sandbox.enabled` is `true` (an error if not) and `allowUnsandboxedCommands` is `false`.
- Every protection entry setup would write is there.
- `jig@clawdbuilder` is installed and enabled, and its `jig_config_dir` points at the `jig.json` being checked.

## As a library

`src/index.ts` exports `createClaudeCodeAdapter(options)` (the `AgentAdapter`), `handleHook(stdinText, options)`,
`buildClaudePlan`, `mergeSettings` / `unmergeSettings`, `claudeCodeProtectedPaths()` and `readSetupManifest`.

## Build and check

```bash
npm run build:claude                       # dist/jig-hook.mjs and dist/jig-gateway.mjs
npm run check:claude                       # pack, unpack with no node_modules, run both bundles
claude plugin validate adapters/claude-code
```

`check:claude` asserts that the hook bundle holds no runtime, MCP, `node:http`, `marked` or connector code. It
checks that the hook denies a secret read and a `gh pr merge`, and that the gateway lists `jig`, `jira`, `logs`,
`pr` and `release`. Internals: [EGM.md](EGM.md).
