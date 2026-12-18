# Jig CLI

**Set up a coding agent, inspect its decisions and open the local workbench.**
The `@clawdbuilder/jig-cli` package installs the `jig-v2` command alongside any existing Jig v1 installation.
Use Node.js **22.19 or newer** on Linux, WSL2 or macOS.

## Quickstart

Install a published release globally. Preview a change before applying it.

```sh
npm install -g @clawdbuilder/jig-cli
jig-v2 --version
jig-v2 setup opencode --dry-run
```

Look for the planned settings and plugin paths. When you are ready, run `jig-v2 setup opencode`
and review the prompt. Keep the global package installed so OpenCode can load the plugin.
[Other agents and checkout builds](https://github.com/ClawdBuilder/jig-next/blob/main/docs/getting-started.md) have their own setup steps.

```text
jig-v2
  ├─ doctor  →  check an agent and see suggested fixes
  ├─ ui      →  review tickets and approvals in a browser
  ├─ runs    →  inspect, stop or resume a daemon run
  └─ lens    →  trace decisions or export them for a script
```

With an active workflow, `jig-v2 ui` opens the ticket, its recorded checks and the plan in one browser tab.

![The local workbench displays the plan and highlights a push awaiting review.](https://raw.githubusercontent.com/ClawdBuilder/jig-next/main/docs/assets/workbench-ticket.webp)

## Command reference

For examples, run `jig-v2 help setup` or `jig-v2 runs --help`. Reports adapt to the terminal width. Narrow
terminals show labeled values when columns would overflow. Set `NO_COLOR=1` to turn off color. Redirected output
stays plain. For scripts, use `--json` where supported or `jig-v2 lens --format jsonl` for one record per line.

| Command | What it does |
| --- | --- |
| `jig-v2 doctor` | Check configuration, upstream tool pins and agent setup. |
| `jig-v2 setup <agent>` | Review setup. Use `--profile <dir>` for an alternate profile where supported, or `--remove` to undo setup. |
| `jig-v2 status` | Show folders, active backends, agents, connectors and daily counts. |
| `jig-v2 ui` | Open the local workbench to read tickets, answer approvals, manage connections and control daemon runs. |
| `jig-v2 work <ticket> --repo <path>` | Ask the daemon to start a run in a checkout. |
| `jig-v2 runs list` | List runs. Use `show`, `stop` or `resume` with a run ID. |
| `jig-v2 run <agent>` | Launch a supported agent in the outer sandbox. |
| `jig-v2 watches` | Inspect background checks on pipelines, pull requests and rollouts. |
| `jig-v2 lens` | Read activity as a table, JSON, JSON Lines or OpenTelemetry logs. |
| `jig-v2 usage` | Inspect monthly cost by model, agent, session, day or ticket. |
| `jig-v2 skills sync` | Copy the active skills to agents. |
| `jig-v2 pin` | Inspect and accept changes to upstream MCP tools. |
| `jig-v2 daemon` | Start, stop or inspect the daemon. Manage its login service with `install` or `uninstall`. |
| `jig-v2 serve` | Run the daemon in the current terminal. |

`jig-v2 --help` and `jig-v2 <command> --help` say more. `jig-v2 daemon install` shows the whole unit or property list
before asking, needs an installed package (not a checkout or npx cache), and never enables linger. On macOS the live
launchd bootstrap/bootout still awaits one manual check on a Mac.

## What is in the package

The package bundles its dependencies and ships the following files.

- Jig for OpenCode (the plugin, the gateway and the sandbox's programs), which `jig-v2 setup opencode` points OpenCode at;
- the built-in connectors' skills;
- the review page and the workbench page;
- `THIRD-PARTY-NOTICES.txt`, which lists every package in these files with its license.

## Agent profiles

| Agent | What setup changes |
| --- | --- |
| Claude Code | Writes settings. [Install the separate plugin](https://github.com/ClawdBuilder/jig-next/blob/main/docs/getting-started.md#claude-code) as well. |
| OpenCode | Writes a loader that points to the global CLI installation. |
| Pi | Adds the matching extension version when missing. Existing pins stay in place. Doctor reports a mismatch. |
| Codex | Manages the MCP entry in `CODEX_HOME` (default `~/.codex`). Launch with `jig-v2 run codex`. |

For Claude Code, OpenCode and Pi, choose a profile with `--profile <dir>` or set
`agents.<agent>.configDir` in `jig.json`. Otherwise setup uses the agent's usual folder.
The workbench also offers separate profiles under **Plugins**. Codex uses its own home directory.

## License

MIT, in `LICENSE`.

[Jig guides](https://github.com/ClawdBuilder/jig-next/blob/main/docs/README.md) · [Project home](https://github.com/ClawdBuilder/jig-next/blob/main/README.md)
