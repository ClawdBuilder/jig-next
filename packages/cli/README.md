# @clawdbuilder/jig-cli

Jig's command line for any coding agent: it sets Jig up in Claude Code, Pi and OpenCode, checks the setup, and reads
what Jig recorded.

```sh
npm install -g @clawdbuilder/jig-cli
jig-v2 doctor
jig-v2 setup opencode      # or: setup pi, setup claude-code
```

The command is `jig-v2` so it can coexist with the `jig` command from Jig v1. It needs Node 22.19 or later.

For examples, run `jig-v2 help setup` or `jig-v2 runs --help`. Reports adapt to the terminal width. Narrow
terminals show labeled values when columns would overflow. Set `NO_COLOR=1` to turn off color. Redirected output
stays plain. For scripts, use `--json` where supported or `jig-v2 lens --format jsonl` for one record per line.

| Command | What it does |
| --- | --- |
| `jig-v2 doctor` | checks the settings, each section, the pinned upstream tools and each agent's setup |
| `jig-v2 setup <agent>` | shows what it will change, asks, then changes it; `--profile <dir>` picks the profile folder (else `agents.<agent>.configDir`, else the usual one); `--remove` takes it out again |
| `jig-v2 status` | folders, backends, agents, upstreams, connectors and today's counts |
| `jig-v2 lens` | the records, as a table, JSON, JSON Lines or OpenTelemetry logs |
| `jig-v2 usage` | what the agents cost in a month, per model, agent, session, day or ticket; `usage import claude-code` counts transcripts from before |
| `jig-v2 skills sync` | copies the skills in effect into each agent |
| `jig-v2 pin` | lists, checks and accepts the pinned tools of upstream MCP servers |
| `jig-v2 work <ticket> --repo <path>` | asks the Jig daemon to start a coding agent on a ticket in a checkout |
| `jig-v2 runs list\|show\|stop\|resume` | lists and shows runs from the daemon's files, and asks the daemon to stop or resume one |
| `jig-v2 ui` | the workbench in your browser, on localhost, until you stop it: views tickets and runs, starts and controls runs through the daemon, reviews connection changes, and sets up or removes detected agents with a profile choice |
| `jig-v2 daemon` | starts, stops, restarts and shows the background daemon; `install` and `uninstall` manage a login service (`systemd --user` on Linux, launchd on macOS) |

`jig-v2 --help` and `jig-v2 <command> --help` say more. `jig-v2 daemon install` shows the whole unit or property list
before asking, needs an installed package (not a checkout or npx cache), and never enables linger. On macOS the live
launchd bootstrap/bootout still awaits one manual check on a Mac.

## What is in the package

The package is one bundle with no dependencies to install. Beside it are:

- Jig for OpenCode (the plugin, the gateway and the sandbox's programs), which `jig-v2 setup opencode` points OpenCode at;
- the built-in connectors' skills;
- the review page and the workbench page;
- `THIRD-PARTY-NOTICES.txt`, which lists every package in these files with its license.

`jig-v2 setup pi` adds `@clawdbuilder/jig-pi` at this same version to Pi's packages when no Jig for Pi entry is listed;
an existing pin stays as it is and `jig-v2 doctor` warns while it differs. `jig-v2 setup claude-code` writes
Jig's settings for Claude Code; the plugin itself is installed from within Claude Code. `jig-v2 setup claude-code`, `pi`
and `opencode` can each target a separate profile with `--profile <dir>` or `agents.<agent>.configDir` in `jig.json`
(otherwise the agent's usual folder); the workbench's Plugins page offers the same choice, with `~/.claude-jig`,
`~/.pi/jig-next-agent` and `~/.config/opencode-jig` as the separate defaults. Codex is set up independently with
`jig-v2 setup codex` in `CODEX_HOME` (default `~/.codex`), and runs under `jig-v2 run codex`; it has no profile choice.

## License

MIT, in `LICENSE`.
