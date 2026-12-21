# Jig CLI

**Set up a coding agent, inspect its decisions and open the local workbench.**
One `@clawdbuilder/jig` install provides the `jig` command and all four agent integrations.
Use Node.js **22.19 or newer** on Linux, WSL2 or macOS.

## Quickstart

Install a published release globally. Preview a change before applying it.

```sh
npm install -g @clawdbuilder/jig
jig --version
jig setup opencode --dry-run
```

Look for the planned settings and plugin paths. When you are ready, run `jig setup opencode`
and review the prompt. Use `jig setup claude-code`, `jig setup pi` or `jig setup codex` for the other agents.
Keep Jig installed so each agent can find its files. If you have the previous Pi-only release, install
`@clawdbuilder/jig@latest` explicitly and use a separate Pi profile or remove the old Pi entry before setup.
[Other agents and checkout builds](https://github.com/ClawdBuilder/jig-next/blob/main/docs/getting-started.md) have their own setup steps.

```text
jig
  ├─ doctor  →  check an agent and see suggested fixes
  ├─ ui      →  review tickets and approvals in a browser
  ├─ runs    →  inspect, stop or resume a daemon run
  └─ lens    →  trace decisions or export them for a script
```

With an active workflow, `jig ui` opens the ticket, its recorded checks and the plan in one browser tab.

![The local workbench displays the plan and highlights a push awaiting review.](https://raw.githubusercontent.com/ClawdBuilder/jig-next/main/docs/assets/workbench-ticket.webp)

## Command reference

For examples, run `jig help setup` or `jig runs --help`. Reports adapt to the terminal width. Narrow
terminals show labeled values when columns would overflow. Set `NO_COLOR=1` to turn off color. Redirected output
stays plain. For scripts, use `--json` where supported or `jig lens --format jsonl` for one record per line.

| Command | What it does |
| --- | --- |
| `jig doctor` | Check configuration, upstream tool pins and agent setup. |
| `jig setup <agent>` | Review setup. Use `--profile <dir>` for an alternate profile where supported, or `--remove` to undo setup. |
| `jig status` | Show folders, active backends, agents, connectors and daily counts. |
| `jig ui` | Open the local workbench to read tickets, answer approvals, manage connections and control daemon runs. |
| `jig work <ticket> --repo <path>` | Ask the daemon to start a run in a checkout. |
| `jig runs list` | List runs. Use `show`, `stop` or `resume` with a run ID. |
| `jig run <agent>` | Launch a supported agent in the outer sandbox. |
| `jig watches` | Inspect background checks on pipelines, pull requests and rollouts. |
| `jig lens` | Read activity as a table, JSON, JSON Lines or OpenTelemetry logs. |
| `jig usage` | Inspect monthly cost by model, agent, session, day or ticket. |
| `jig skills sync` | Copy the active skills to agents. |
| `jig pin` | Inspect and accept changes to upstream MCP tools. |
| `jig daemon` | Start, stop or inspect the daemon. Manage its login service with `install` or `uninstall`. |
| `jig serve` | Run the daemon in the current terminal. |

`jig --help` and `jig <command> --help` say more. `jig daemon install` shows the whole unit or property list
before asking, needs an installed package (not a checkout or npx cache), and never enables linger. On macOS the live
launchd bootstrap/bootout still awaits one manual check on a Mac.

## What is in the package

The package bundles its dependencies and ships the following files.

- The Claude Code marketplace, hook, gateway and skill in `dist/claude-code`.
- A local Pi extension in `dist/pi`.
- The OpenCode plugin, gateway, sandbox programs and Codex integration.
- Built-in connector skills, the review page, Workbench and third-party notices.

## Agent profiles

| Agent | What setup changes |
| --- | --- |
| Claude Code | Registers the bundled marketplace and enables its plugin. Restart Claude Code to load it. |
| OpenCode | Writes a loader that points to the global CLI installation. |
| Pi | Adds the bundled extension folder to the profile. Doctor reports a different source. |
| Codex | Manages the MCP entry in `CODEX_HOME` (default `~/.codex`). Launch with `jig run codex`. |

For Claude Code, OpenCode and Pi, choose a profile with `--profile <dir>` or set
`agents.<agent>.configDir` in `jig.json`. Otherwise setup uses the agent's usual folder.
The workbench also offers separate profiles under **Plugins**. Codex uses its own home directory.

## License

MIT, in `LICENSE`.

[Jig guides](https://github.com/ClawdBuilder/jig-next/blob/main/docs/README.md) · [Project home](https://github.com/ClawdBuilder/jig-next/blob/main/README.md)
