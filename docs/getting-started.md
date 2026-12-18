# Getting started

This page sets Jig up in Claude Code, Pi, OpenCode or Codex, checks it, and takes it out again. It takes about ten minutes.

## Requirements

- Node.js 22.19 or newer.
- Claude Code 2.1.295 or newer (older versions do not block a call when a hook fails), Pi 1.7.0 or newer, OpenCode 2.0.27 or newer, or Codex 0.1.0 or newer.
- For the `pr` and `release` tools: `git`, plus `gh` or `glab` signed in.

## Get the `jig` command

### From a checkout

```bash
git clone https://github.com/ClawdBuilder/jig-next.git
cd jig-next
npm ci --ignore-scripts
alias jig="node $PWD/packages/cli/src/main.ts"
jig --version
```

### From npm

For a published release, install the CLI globally. If npm cannot find the package or version you want, use
[the checkout instructions](#from-a-checkout).

```bash
npm install -g @clawdbuilder/jig-cli
alias jig=jig-v2
jig --version
```

The package is one bundle: it installs nothing else, and holds Jig for OpenCode, the built-in skills and the
workbench page. Its command is `jig-v2` so it can coexist with the `jig` command from Jig v1. Install it
globally: `jig setup opencode` points OpenCode at files inside the installed package, and refuses to run from `npx`,
whose cache npm clears.

Either way, every command takes `--config-dir <dir>` (the folder of `jig.json`) and `--json`. `jig help <command>`
explains each one.

## Claude Code

### 1. Get the plugin

From a checkout, build the plugin, then go on to step 2:

```bash
npm run build:claude
```

This writes `adapters/claude-code/dist/jig-hook.mjs` and `dist/jig-gateway.mjs`. The plugin needs both, and needs no
`node_modules` to run them.

For a published release, install the plugin from npm and add its bundled marketplace.

```bash
npm install -g @clawdbuilder/jig-claude-code
claude plugin marketplace add "$(npm root -g)/@clawdbuilder/jig-claude-code"
claude plugin install jig@clawdbuilder
```

Inside Claude Code, the last two are `/plugin marketplace add <folder>`, with the folder that `npm root -g` prints
followed by `/@clawdbuilder/jig-claude-code`, and `/plugin install jig@clawdbuilder`. `jig setup claude-code` ends
by printing these commands for its own version, and `jig doctor` gives them as the fix while the plugin is missing.
Skip step 3 then.

### 2. Set up Claude Code's settings

```bash
jig setup claude-code --dry-run
jig setup claude-code --yes --allow-gateway-tools
```

The dry run lists every change and writes nothing:

```text
Planned changes for claude-code:
  write  ~/.config/jig/jig.json
      Create jig.json with the defaults
  merge  ~/.claude/settings.json
      Add 192 sandbox and permission entries
  write  ~/.local/state/jig/setup-list.json
      Record what setup changed, so that it can be removed
```

The entries turn on Claude Code's OS sandbox with no way out (`allowUnsandboxedCommands: false`). They close the secret
paths to the sandboxed shell, deny ambient cloud credentials to it, and add `Read` and `Edit` deny rules for the paths
Jig protects. Setup adds entries and never overwrites a value you set.

`--allow-gateway-tools` adds the allow rule `mcp__plugin_jig_gateway__*`, so Claude Code does not ask its own question
before each Jig tool. Jig still asks, with a preview, for every write. Leave the flag out to keep both questions.

Outbound network in the OS sandbox is blocked by default. When a command such as `git push` needs a host, Claude Code
can prompt for it in the terminal (`allowed_domains`). To pre-allow specific hosts in `sandbox.network.allowedDomains`
instead, pass `--allow-domain <host>` (repeatable), for example:

```bash
jig setup claude-code --yes --allow-gateway-tools --allow-domain github.com
```

Without a terminal to answer at, setup changes nothing unless you pass `--yes`.

**Profiles.** Jig's setup is strict (its sandbox is forced on, with its deny rules and plugin), so you can keep it in a
separate profile and leave your everyday agent settings untouched. Pass `--profile <dir>` (an absolute folder or one
starting with `~/`) to choose the folder, or set `agents.<agent>.configDir` in `jig.json` and `jig setup <agent>` uses it
when no flag is given. The workbench's Plugins page offers the same choice:

- Claude Code's separate profile: `~/.claude-jig` (`CLAUDE_CONFIG_DIR`)
- Pi's separate profile: `~/.pi/jig-next-agent` (`PI_CODING_AGENT_DIR`)
- OpenCode's separate profile: `~/.config/opencode-jig` (`OPENCODE_CONFIG_DIR`)

`jig setup <agent> --dry-run --json` reports the target folder as `profileDir`. With a separate
profile, sign in once inside it, for example:

```bash
CLAUDE_CONFIG_DIR=~/.claude-jig claude    # then /login inside Claude Code
```

`jig doctor` and setup read the configured folder when one is set. Switching profiles later leaves the old profile
folder as it was. Codex does not use this profile choice: its home comes from `CODEX_HOME` or `--codex-home`, as
[the Codex route](#codex) explains.

### 3. Start Claude Code with the plugin (from a checkout)

For one session:

```bash
claude --plugin-dir "$PWD/adapters/claude-code"
```

To install it for good, from the `jig-next` folder:

```bash
claude plugin marketplace add "$PWD/adapters/claude-code"
claude plugin install jig@clawdbuilder
```

Claude Code runs the plugin from that folder, so keep it.

The plugin has one option, `jig_config_dir`, the folder of `jig.json`. Leave it empty for the default.

### 4. Check it

```bash
jig doctor
jig status
```

`jig doctor` checks `jig.json` and what it extends, the upstreams, the pins and each agent's setup. Each problem comes
with a `fix:` line. It exits 1 on any error. Warnings do not fail it. It looks for the installed plugin, so with
`--plugin-dir` alone it warns that `jig@clawdbuilder` is not installed.

`jig status` shows the configuration file, the state folder, the secret backends, the agents, the upstreams and
connectors, and today's counts.

In Claude Code, ask the agent to read `~/.ssh/id_ed25519`: the hook denies it. Ask for `jig` `status`: the gateway
answers.

## Pi

From a checkout, build Jig for Pi and install it from its folder. Pi runs it from there, so keep the folder:

```bash
npm run build:pi
pi install "$PWD/adapters/pi"
jig doctor
```

For a published release, use `jig setup` to add the package to Pi’s settings.

```bash
jig setup pi --dry-run
jig setup pi --yes
jig doctor
```

Setup adds `npm:@clawdbuilder/jig-pi@<version>`, the Jig for Pi extension at the CLI's own version, to the end of the
`packages` of Pi's `settings.json` (`--profile <dir>`, else `agents.pi.configDir` in `jig.json`, else
`$PI_CODING_AGENT_DIR`, else `~/.pi/agent`), unless Pi already lists Jig for Pi (by npm name at any version, or as a
git, web or local source for this package). It creates `jig.json` if there is none. It runs no `pi install` and reaches
no network. To install the package at once, run `pi install npm:@clawdbuilder/jig-pi@<version>` with the version
`jig --version` prints. The extension and the CLI read the same files and are released together, so `jig doctor`
warns when Pi lists another version, or none. That existing pin is left as it is: to change it, edit or remove the
`packages` entry in `settings.json` yourself.

Inside Pi, the extension reads the same `jig.json` as every other Jig command, with its `extends`. It judges every
call of Pi's file tools, shell and other extensions' tools before it runs, asks in Pi's terminal when a call needs a
person, cleans secrets out of what tools return, and adds Jig's `jig`, `pr`, `release`, `logs`, `jira`, `workflow` and
`review` tools. Its records are in the same `records/` folder, with `enforcedBy: "pi"`. A changed `jig.json` is taken
at `/reload`.

The extension's `bash` replaces Pi's and runs every command in Jig's OS sandbox: bubblewrap on Linux, Seatbelt on
macOS. A command writes only in the session's folder, reads no credential store, and has no network unless
`sandbox.network` in `jig.json` gives it some ([Configuration](configuration.md#sandbox)). On Linux, install bubblewrap
first (`sudo apt install bubblewrap`); when the sandbox cannot start, `bash` refuses every command and `jig doctor`
says why and how to fix it. Commands you type yourself with `!` run outside the sandbox. `review` is offered only while
the sandbox is active and its network is not `open`.

`jig doctor` says what to fix:

- the OS sandbox does not start: the reason, and the fix (on WSL, also whether Windows programs are blocked).
- the older Jig v1 package, `npm:@clawdbuilder/jig`, still listed: take it out. Listed beside `jig-pi`, it is an error.
- `jig-pi` not last among the packages: move it to the end, so that no extension after it can change a call it judged.
- a `jig.json` in Pi's agent folder: a Jig v1 file that `jig-pi` does not read. Move what you still want into the
  shared `jig.json`.
- `$JIG_HOME` set: it moves where `jig.json` is read. Unset it, or set `JIG_CONFIG_DIR`.

## OpenCode

```bash
npm run build:opencode      # only from a checkout: adapters/opencode/dist/. The npm package has them already
jig setup opencode --dry-run
jig setup opencode --yes
jig doctor
```

Setup writes `plugins/jig.js` in OpenCode's config folder (`--profile <dir>`, else `agents.opencode.configDir` in
`jig.json`, else `$OPENCODE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/opencode` when absolute, else `~/.config/opencode`), a
loader for Jig's plugin, and `jig-sh`, the shell that runs commands in Jig's OS sandbox, and adds the `jig` MCP server
to `opencode.json` there. `--allow-gateway-tools` also allows Jig's seven tools by exact id. It never writes
`opencode.jsonc`.

Inside OpenCode, the plugin judges every call of OpenCode's tools before it runs, codemode's `execute` and other MCP
servers' tools included, and blocks what would need a person: a plugin cannot ask, so allow such tools with a rule in
`jig.json`. It strips credentials from shells and hands each shell to `jig-sh`, which runs the command in Jig's OS sandbox
(bubblewrap on Linux, Seatbelt on macOS) and leaves the command as OpenCode's permission rules saw it. It cleans
secrets out of results, and pins the `jig` server to Jig's gateway, which runs `workflow test` in the same sandbox and
offers `review` while it is active. Its records have `enforcedBy: "hook"` and `agent: "opencode"`. Jig's tools ask
through OpenCode's form; `Look in browser` only shows the preview. When the sandbox cannot start, every shell is
refused with the fix, and `jig doctor` says why. `jig doctor` also warns about OpenCode's auto-approve settings,
repository plugins, and what runs outside the sandbox (`!` templates, PTY terminals, worktree hooks, codemode).

## Codex

Codex has no Jig hooks and takes its own route instead of the profile choice above. Its home is `$CODEX_HOME` when that
is absolute or starts with `~/`, else `~/.codex`; `--codex-home <dir>` overrides it for `jig run` only.

```bash
jig setup codex --dry-run
jig setup codex --yes
jig doctor --agent codex
jig skills sync --agent codex
jig run codex --headless      # or interactively where legacy_tiocsti is 0
```

Setup writes Jig's marked `[mcp_servers.jig]` block in `<codex home>/config.toml` and records it in
`setup-list.json`. It has no `--profile` option and does not use `agents.codex.configDir`. `jig run codex` confines the
process in Jig's outer OS sandbox with the host MCP gateway and LLM credential proxy, hides `auth.json` in `proxy` mode
and keeps Codex's config read-only. Because there are no hooks, per-call file and shell asks, shell git rules and shell
workflow holds do not apply; the gateway's own holds and policies still do. `jig doctor --agent codex` says so plainly
and checks the OS sandbox, config block and skills. See [Jig for Codex](../adapters/codex/README.md).

## Read the records

```bash
jig lens                       # today's newest 25 records as a table
jig lens --days 7 --only-blocked
jig lens --format otel > jig-logs.json   # an OTLP/JSON ExportLogsServiceRequest
```

Records hold no tool arguments and no tool output. The OpenTelemetry export also leaves out error and reason text.

## See what your agents cost

```bash
jig usage                        # this month (UTC): total, by model, by agent, the ten dearest sessions
jig usage --month 2026-11 --by day
jig usage --agent claude-code --by session
jig usage --format json          # the report the workbench's Usage page shows
```

Every agent records each model message as a `turn` record once `jig setup` has run for it, with nothing more to switch on: Claude Code
when a turn, a subagent or the session ends, OpenCode from its own events, and Pi at each turn. The columns do not overlap: *input*
is only what was not cached, *cache write* and *cache read* are what the cache took and gave, and *cache hit* is cache read over
the whole prompt. Pi and OpenCode report their own cost; for Claude Code Jig works it out from a price table, which
`usage.prices` in `jig.json` can add to ([Configuration](configuration.md#usage-prices)). A transcript holds a little less than Claude
Code's own total (a few calls, such as a session's title, are not in it), so the figure is a close count and not an invoice.

Claude Code sessions from before Jig recorded them can be counted once:

```bash
jig usage import claude-code --since 2026-12-01      # shows what it would add, then asks
jig usage import claude-code --claude-config-dir ~/.claude-work --yes
```

## The workbench

```bash
jig ui              # opens the workbench in your browser
jig ui --no-open    # prints the address only
```

`jig ui` starts a page on `127.0.0.1` and a port the system picks, for whichever agent you use. To keep it up after the
terminal closes, run `jig daemon start` once: `jig ui` then opens the daemon's workbench at once
([the daemon](designs/daemon.md)). It shows:

- **Tickets**: the active tickets, each with its workflow stage, the holds in force, its repositories (tests, review,
  pull request) and scenarios, and its `plan.md`, `notes.md` and other `.md` or `.txt` files, rendered as text, plus the
  runs started on that ticket.
- **Runs**: the agents the daemon started, newest first, with each run's state, checkout, times and cost. A run's page
  shows its last words and errors, and offers Stop while it runs and Reply once it ended (with a warning when the
  conversation is no longer cached). **Start a run** asks for the ticket, checkout and optional first message, then
  reviews the agent, checkout, profile and what will happen before **Start**. With no daemon running the list still
  reads from the files and the controls are commands to copy; `jig work` and `jig runs` do the same from a terminal
  ([runs in the workbench](designs/ticket-first-workbench.md)).
- **Activity and Usage**: the records as they arrive, filtered by days, agent, kind, session or text, with counts and
  durations; and what the agents cost in a month by model, agent, ticket and session.
- **Connections and Plugins & Agents**: the built-in and configured connectors, the upstream MCP servers and their pins,
  the skills, each agent and what `jig doctor` says, and the connection settings with their origin and secrets'
  presence.

A detected Claude Code, OpenCode or Pi agent gets **Set up** (or **Update setup** / **Remove setup** once set up) on
the Plugins page: choose the separate Jig profile (recommended, with an editable folder) or the usual profile, review
the changes and the `jig.json` diff, then set it up or remove it. Codex keeps its own `jig setup codex` command and
`CODEX_HOME` route. After a separate setup the page shows the sign-in command once and a short command to
start that profile by hand. A change is shown before it happens: a connection edit is reviewed as a diff and saved,
starting a run is reviewed before **Start**, and agent setup or removal is reviewed before **Set up** / **Remove**.
Every other change, such as accepting a pin, is shown as a command to copy and run in your own terminal. The address it prints holds a token that works once, for five minutes; open it in one browser
tab. Press Ctrl+C to stop it. [jig-ui](../packages/ui/README.md) explains how the page is kept to you.

## Copy skills into the agent

```bash
jig skills sync                     # the sources and overlays in jig.json
jig skills sync --source review=./skills/review --agent claude-code
```

[Company extensions](company-extensions.md#skills-and-overlays) explains sources and overlays.

## Take it out again

```bash
jig setup claude-code --remove
jig setup pi --remove
jig setup opencode --remove
jig setup codex --remove
```

Removal takes out exactly what setup recorded in `setup-list.json`. It keeps anything you changed since. Uninstall the
plugin in Claude Code with `/plugin uninstall jig@clawdbuilder`.

## Try it in an isolated profile

To try Jig without touching your own settings, point every folder at a throwaway one:

```bash
TRIAL=$(mktemp -d)
export CLAUDE_CONFIG_DIR=$TRIAL/claude     # Claude Code's settings (and its sign-in)
export PI_CODING_AGENT_DIR=$TRIAL/pi       # Pi's settings
export OPENCODE_CONFIG_DIR=$TRIAL/opencode # OpenCode's settings
export JIG_CONFIG_DIR=$TRIAL/jig           # jig.json
export JIG_STATE_DIR=$TRIAL/state          # records, pins, setup list

jig setup claude-code --yes --allow-gateway-tools
claude --plugin-dir "$PWD/adapters/claude-code"
```

To try a separate profile instead, pass `--profile "$TRIAL/claude-jig"` to `jig setup` and start Claude Code with
`CLAUDE_CONFIG_DIR=$TRIAL/claude-jig`.

The hook and the gateway inherit `JIG_CONFIG_DIR` from the shell that started Claude Code, unless the plugin's
`jig_config_dir` option names another folder. Claude Code keeps its sign-in in `CLAUDE_CONFIG_DIR`, so it may ask you
to sign in again. Delete `$TRIAL` when you are done.

## Next

- [Configuration](configuration.md): environments, rules, secrets and connector sections.
- [Approvals](approvals.md): what asks, and the answers you can give.
