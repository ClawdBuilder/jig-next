// The help text of `jig` and of each command.

const ROOT = `jig: set up, check and read Jig in your coding agent (installed as \`jig-v2\`)

Usage: jig <command> [flags]

Commands:
  doctor        Check the settings and each agent's setup, and say how to fix what is wrong
  setup         Set Jig up in an agent, or take it out again
  status        Show the settings, agents, upstreams, connectors and today's records
  lens          Read the records: a table, JSON, JSON lines or OpenTelemetry logs
  usage         What the agents cost in a month: per model, agent and session, cached tokens kept apart
  skills sync   Copy skills and their overlays into each agent
  pin           List, check or accept the pinned tools of upstream MCP servers
  ui            Open the read-only browser workbench: tickets, the trace, plugins and agents
  serve         Run the Jig daemon in this terminal: the workbench stays up, and \`jig ui\` opens it at once
  daemon        Start, stop, restart or show the Jig daemon, or install it as a login service
  work          Have the daemon start a coding agent on a ticket, governed, in a checkout
  runs          List, show, stop or resume the agents the daemon started
  watches       List, show, stop or resume what the daemon waits for: pipelines, pull requests, rollouts
  run           Start an agent inside Jig's universal outer OS sandbox with host MCP gateway and LLM proxy
  help [cmd]    Show help for a command

Flags of every command:
  --config-dir <dir>   The folder of jig.json (default: $JIG_CONFIG_DIR, else ~/.config/jig)
  -h, --help           Show help
  -v, --version        Show the version (with --json, as JSON)

Exit codes: 0 done, 1 something is wrong or failed, 2 the command was not written correctly.`;

const COMMANDS: Readonly<Record<string, string>> = {
    doctor: `Usage: jig doctor [--agent <name>] [--config-dir <dir>] [--json]

Checks jig.json, the files it extends, the upstreams and connectors sections, the pins of upstream tools and the setup
of each detected agent. It changes nothing, starts no upstream server and loads no connector.

  --agent <name>   Check this agent, whether or not it is detected
  --json           { schema, ok, configFile, extendsFiles, agents, lines }

When a login service is installed (\`jig daemon install\`), doctor also checks its file, its node and jig entry, its
drop-ins, its enabled state and whether a daemon is running, from files only (no manager command is run).

Exits 1 when any line is an error. Warnings do not fail it.`,
    setup: `Usage: jig setup [agent] [--profile <dir>] [--dry-run] [--yes] [--remove] [--allow-gateway-tools]
                 [--allow-domain <host>]... [--config-dir <dir>] [--json]

Shows what would change, asks, then applies it. The agent may be left out when one is detected; with --remove, when one
is set up. With no terminal to ask at, nothing changes without --yes.

  --profile <dir>         Set Claude Code, Pi or OpenCode up in that profile folder: an absolute path or one starting
                          with ~/. Default: agents.<agent>.configDir in jig.json, else the agent's usual folder. Codex
                          uses CODEX_HOME instead and takes no --profile
  --dry-run               Show the changes and write nothing (JSON reports the target folder as profileDir)
  -y, --yes               Apply without asking
  --remove                Take out what setup applied; what you changed since stays
  --allow-gateway-tools   Also let the agent run Jig's gateway tools without its own question (Jig still asks)
  --allow-domain <host>   Also allow this outbound host in the sandbox (repeatable, e.g. github.com; Claude Code)
  --json                  { schema, agent, action, dryRun, applied, profileDir, changes, nextSteps? }`,
    status: `Usage: jig status [--config-dir <dir>] [--json]

Shows the configuration file and what it extends, the state folder, the secret backends that are on, the detected
agents, the upstreams and their pins, the connectors, an installed login service when there is one, and the counts of
today's records (the day is UTC).`,
    lens: `Usage: jig lens [--days <n>] [--limit <n>] [--agent <name>] [--kind call|decision|turn] [--session <id>]
                [--run <id>] [--only-blocked] [--format table|json|jsonl|otel] [--config-dir <dir>]

Reads the records under the state folder. They hold no tool arguments and no tool output.

  --days <n>       UTC days to read, today included: 1 (default) to 365
  --limit <n>      The newest <n> records. The table shows 25 by default; the other formats show all
  --agent <name>   Only records that name this agent
  --kind <kind>    Only calls, decisions or turns
  --session <id>   Only this session
  --run <id>       Only what the daemon's run did (\`jig runs\`); attributed by the agent's environment, not proven
  --only-blocked   Only blocked calls and deny decisions
  --format <f>     table (default); json; jsonl, one record per line; otel, an OTLP/JSON ExportLogsServiceRequest,
                   which leaves out error and reason text
  --json           The same as --format json

The counts above the table, and the summary in JSON, cover every matching record, whatever --limit says.`,
    usage: `Usage: jig usage [--month <YYYY-MM>] [--by model|agent|session|day|ticket] [--agent <name>] [--session <id>]
                 [--format table|json] [--config-dir <dir>]
       jig usage import claude-code [--claude-config-dir <dir>] [--since <YYYY-MM-DD>] [--yes]

Adds up the turn records of one UTC month (the current one by default) and prices them. Every agent records its turns
as it works once \`jig setup\` has run for it: Claude Code on Stop, SubagentStop and SessionEnd, OpenCode from its event
stream, Pi on each turn. The token columns do not overlap: "input" is only what was not cached, "cache write" and
"cache read" are what the cache took and gave, and "cache hit" is cache read over input + cache write + cache read.

  --month <m>      The month, UTC: 2026-12. Default: this month
  --by <view>      Only this cut under the total: model, agent, session, day or ticket. Default: model, agent and the
                   ten dearest sessions
  --agent <name>   Only this agent's turns
  --session <id>   Only this session's turns
  --format <f>     table (default) or json: the report the workbench shows at /api/usage. --json is the same

Costs come from the agent when it counts them itself (Pi, OpenCode), else from Jig's price table, in dollars per million
tokens. A model with no price adds its tokens and no cost; it is marked * and named. Add or change a price in jig.json:
  "usage": { "prices": { "<model>": { "input": 3, "output": 15, "cacheRead": 0.3, "cacheWrite": 3.75 } } }

jig usage import claude-code reads the transcripts under <profile>/projects (default: CLAUDE_CONFIG_DIR, else ~/.claude)
and records what the hook has not counted: messages from before it was set up. It shows what it would add and asks, unless
--yes. Nothing is counted twice, whether it runs again or the hook ran first. Sessions changed in the last two minutes are
left to the hook.

  --claude-config-dir <dir>  The Claude Code profile to read (--config-dir is Jig's own folder)
  --since <day>              Leave out messages before this day (UTC)
  -y, --yes                  Add without asking`,
    skills: `Usage: jig skills sync [--agent <name>] [--source <name=dir>]... [--overlay <skill:displayName=file>]...
                       [--config-dir <dir>] [--json]

Copies skills into the named agent, else into every detected one. First come the skills of Jig's built-in connectors:
git-forge, workflow and review, and jira and logs while jig.json has their section. Then the sources and overlays of
the "skills" section of jig.json and the files it extends, then the flags; a later source of the same name wins.

  "skills": { "sources": [{ "name": "deploy", "path": "skills/deploy" },
                          { "name": "acme-review", "builtIn": "review" }],
              "overlays": [{ "skill": "git-forge", "displayName": "Orders", "path": "overlays/orders.md" }],
              "builtIns": { "workflow": false } }

A source with a built-in's name, or with "builtIn", takes that built-in's place. "builtIns" turns each built-in skill
on or off; false turns them all off. A built-in skill nobody named is left out of an agent whose folder already holds
a skill of yours by that name, with a warning.

A path in jig.json is relative to the folder of jig.json; a path in a flag, to the folder you run the command in.
"~/" is your home folder.`,
    pin: `Usage: jig pin [upstream] [--check | --accept] [--config-dir <dir>] [--json]

The gateway exposes an upstream's tools only while they are the pinned ones.

  jig pin                     List every upstream and the state of its pin; starts nothing
  jig pin <upstream>          The same for one upstream
  jig pin <upstream> --check  Start the server and compare its tools with the pin: exits 1 when they differ
  jig pin <upstream> --accept Start the server and pin its tools as they are now. Review a change before you accept it

--check and --accept run the upstream's command with its secrets, as the gateway does. A pin covers the tools named in
readTools and writeTools: their names, descriptions and input schemas. It does not cover what a tool does.`,
    ui: `Usage: jig ui [--no-open] [--print] [--standalone] [--config-dir <dir>] [--json]

Starts Jig's workbench on 127.0.0.1 and a port the system picks, and opens it in your browser: the active tickets with
their workflow stage, holds, repositories and notes; the records, live; and the connectors, upstreams and their pins,
skills, agents and what doctor says. Reviewed changes (connections, agent setup and runs) can be applied from the page;
other changes are commands to copy. It runs until you press Ctrl+C.

The address it prints holds a token that works once, for five minutes; the page then keeps a session of its own.

When the Jig daemon runs (\`jig serve\`, \`jig daemon start\`), \`jig ui\` has it open a fresh address and ends at once. It
prints only the workbench's origin then: the full address opens the workbench, so it is printed only with --print or
--json. It refuses (exit 1) a daemon that shows another jig.json folder, or runs another version: run
\`jig daemon restart\`, or \`jig ui --standalone\`.

  --no-open      Print the address and do not open a browser
  --print        With the daemon: print the one-time address too
  --standalone   Start a workbench of its own even when the daemon runs
  --json         { schema, url, port, opened } once it has started; with the daemon, also { daemon: { pid } }`,
    serve: `Usage: jig serve [--port <n>] [--config-dir <dir>] [--json]

Runs the Jig daemon for this state folder in this terminal until Ctrl+C, SIGTERM or the terminal closes. The daemon
keeps the workbench up on 127.0.0.1, so \`jig ui\` opens it at once and approval questions always have a page to wait
in; it tidies the state folder once at start and then hourly: spill files older than daemon.maintenance.spillDays
(14), approval questions and answers no one will read, and the presence note of a workbench that is gone. Records are
deleted only when daemon.maintenance.recordDays is set. Only one daemon runs per state folder.

It is controlled over a socket in <state>/daemon that only you can open, and never over the network.

  --port <n>   The workbench's port (default: daemon.port in jig.json, else one the system picks). A port in use is
               an error, never a reason to pick another
  --json       { schema, pid, origin, port, stateDir } once it has started
  --daemon-child  How \`jig daemon start\` runs it: says it is ready over IPC, and ignores SIGHUP
  --service    How a service manager runs it: scrubbed environment, <state>/daemon as its folder, ignores SIGHUP, and
               exits 78 on Linux (0 on macOS) for a permanent refusal, else 1

  "daemon": { "port": 4800, "maintenance": { "spillDays": 14, "recordDays": 180 },
              "runs": { "maxConcurrent": 1, "streamCapMiB": 512, "streamDays": 14 },
              "watches": { "maxActive": 16, "maxPerTicket": 8, "maxConcurrentPolls": 4, "retentionDays": 14,
                           "wake": { "enabled": false, "on": ["passed", "failed", "timed-out"], "maxDepth": 3 } },
              "notifications": { "enabled": false } }

The daemon also starts the agents of \`jig work\`, and they keep running when it stops; a new daemon watches them again. It
polls the watches that agents start (\`jig watches\`) through Jig's gateway program, which runs only while one is open.

Desktop notifications are off unless \`daemon.notifications.enabled\` is true: Linux uses \`notify-send\` when
\`DISPLAY\`, \`WAYLAND_DISPLAY\` or \`DBUS_SESSION_BUS_ADDRESS\` is set (never in WSL), and macOS uses
\`/usr/bin/osascript\`. A Linux login service omits the display and bus variables, so notifications need a daemon started
from the desktop session.

A watch that ends can wake the completed run that started it when \`daemon.watches.wake.enabled\` is true. Wake is
attributed by the runtime's labels, bounded by \`maxDepth\`, never wakes stopped, failed or still active runs, and
never retries a wake interrupted by a daemon restart.`,
    daemon: `Usage: jig daemon start [--port <n>] [--json]
       jig daemon stop [--force] [--json]
       jig daemon restart [--port <n>] [--json]
       jig daemon status [--json]
       jig daemon install [--port <n>] [--no-start] [--dry-run] [--yes] [--json]
       jig daemon uninstall [--dry-run] [--yes] [--json]

Runs \`jig serve\` in the background, in a session of its own that outlives this terminal. It starts the installed jig,
never one in npx's cache, with a short list of environment variables (no NODE_OPTIONS, LD_*, DYLD_* or BROWSER, and no
PATH folder inside the folder you run it in), in <state>/daemon, and writes its output to <state>/daemon/daemon.log.

  start      Start it and wait up to 10 s until it is ready; nothing happens when it runs already
  stop       Ask it to stop and wait up to 10 s
  --force    With stop: send SIGTERM when it does not answer, only to a process whose command line is jig ... serve
  restart    Stop it, then start it: after an upgrade of jig
  status     Show whether it runs and any installed login service, from files; exits 1 when it runs but does not answer
  install    Install and enable a login service for this config and state folder: systemd --user on Linux,
             launchd ~/Library/LaunchAgents on macOS. Shows the whole unit/plist and the manager commands, asks like
             setup, and stops a running manual daemon over its socket first. It needs an installed @clawdbuilder/jig-cli
             package, never a checkout, npm link, npx, dlx or bunx cache. Once installed, start and restart delegate to
             the service manager when its config and state folders match; --port and a different entry are refused
             there (reinstall with --port). Linux: linger is never enabled, so logging out stops the user manager; a
             custom XDG_CONFIG_HOME unit is not yet protected from agent writes. macOS: launchd is not checked on a Mac
             by CI; run one manual install/stop/uninstall pass before relying on it
  uninstall  Stop (through the socket, which exits 0 so neither manager restarts it), remove Jig's marked file and
             disable/forget the unit; it never stops a manual daemon
  --dry-run  With install or uninstall: read files, show the plan and write or spawn nothing
  --yes, -y  With install or uninstall: apply without asking
  --no-start With install: enable only; the unit starts at the next login (on macOS write only)
  --port <n> With start, restart or install: as \`jig serve --port\``,
    work: `Usage: jig work <TICKET> --repo <path> [--agent claude-code] [--claude-config-dir <dir>] [--prompt <text>]
                [--allow-dirty] [--config-dir <dir>] [--json]

Asks the Jig daemon (\`jig daemon start\`) to start a coding agent on the ticket, in the checkout, and waits up to 30 s
until the agent shows it runs governed. The agent goes on without this command, and without the daemon.

The daemon refuses a checkout that is not the top folder of a git checkout of yours, one whose git settings would run a
program, one with uncommitted changes (unless --allow-dirty), and a ticket or checkout another run is on. At most
daemon.runs.maxConcurrent runs (1) go at a time. A run you start by hand is not seen.

Claude Code runs headless with only your user settings (never the checkout's own .claude/settings.json or .mcp.json),
Jig's plugin, hooks and sandbox pinned on, edits allowed, Jig's gateway tools allowed (the gateway asks for itself),
and every other question answered no. The daemon refuses to start it when the profile does not have Jig set up as
\`jig doctor\` wants it, or when managed settings turn hooks off.

  --repo <path>              The top folder of the checkout
  --agent <name>             The agent (default: claude-code)
  --claude-config-dir <dir>  Claude Code's profile folder. Default: agents.claude-code.configDir in jig.json, else
                             $CLAUDE_CONFIG_DIR, else ~/.claude. It is printed, and a resume uses it again
  --prompt <text>            What to tell the agent (default: work on the ticket by its Jig workflow), at most 32 KiB
  --allow-dirty              Start in a checkout with uncommitted changes
  --json                     { schema, run, profile }

Exits 0 when the agent runs governed (or has already completed), else 1.

  "agents": { "claude-code": { "configDir": "~/.claude-jig", "command": "/usr/local/bin/claude",
                               "env": { "CLAUDE_CODE_USE_BEDROCK": "1", "AWS_REGION": "eu-west-1" } } }

command and env are read at every start. env takes only CLAUDE_CODE_USE_BEDROCK, AWS_REGION, AWS_PROFILE,
CLAUDE_CODE_USE_VERTEX, CLOUD_ML_REGION, ANTHROPIC_VERTEX_PROJECT_ID, ANTHROPIC_MODEL, HTTPS_PROXY, NO_PROXY and
NODE_EXTRA_CA_CERTS, as plain values.`,
    runs: `Usage: jig runs [list] [--json]
       jig runs show <run> [--json]
       jig runs stop <run> [--json]
       jig runs resume <run> [--prompt <text>] [--allow-dirty] [--json]

The agents the Jig daemon started. <run> is a run's id, or its first 8 characters.

  list     The runs, newest first, from the state folder: no daemon needed
  show     One run: its record, and the agent's last words and errors (redacted) when there are any
  stop     Ask the daemon to stop it: SIGTERM to the agent's processes, SIGKILL 10 s later
  resume   Continue an ended run's agent session, in the same checkout with the same profile, as a new run. Uncommitted
           changes are allowed while the checkout is still on the run's branch. After an hour the conversation is no
           longer cached, so resuming sends all of it again: it is said, not refused
  --prompt <text>  With resume: what to tell the agent (default: carry on with the ticket)`,
    watches: `Usage: jig watches [list] [--open] [--ticket <KEY>] [--json]
       jig watches show <watch> [--json]
       jig watches stop <watch> [--json]
       jig watches resume <watch> [--json]

What the Jig daemon waits for: a pipeline, a pull request or a rollout. An agent starts a watch with Jig's ci or runtime
tool, and the daemon polls it until it ends, also after the agent is gone. Each poll is judged by your rules as a read of
an agent with no one to ask. <watch> is a watch's id, or the first 8 characters or more of it.

  list     The watches, those that have not ended first, from the state folder: no daemon needed
  show     One watch: how it goes or how it ended, whether its run was woken, and the last things that happened to it
  stop     Ask the daemon to stop it
  resume   Ask the daemon to go on with a paused one. A watch pauses after three failed polls in a row, when a rule refuses
           the poll, and when the secret store is locked. The time it was paused is added to when it gives up
  --open           With list: only those that have not ended, the paused ones included
  --ticket <KEY>   With list: only those of this ticket

An agent's sandboxed shell sees no watches here; the agent asks Jig's jig tool for its own.`,
    run: `Usage: jig run <claude-code|codex|generic> [flags] [-- <agent-args...>]

Starts an agent inside Jig's universal outer OS sandbox (bubblewrap on Linux, Seatbelt on macOS) with every privileged
service on the host: a one-shot per-session MCP gateway, optional filtered network proxy, host LLM auth proxy (API key,
bearer or AWS Bedrock SigV4), and for Claude Code a host hook broker that writes records and enforces workflow holds.

  --cwd <dir>               Workspace folder to confine the session to (default: current directory)
  --claude-config-dir <dir> Claude Code profile folder (claude-code only; default: $CLAUDE_CONFIG_DIR or ~/.claude)
  --codex-home <dir>        Codex home folder (codex only; default: $CODEX_HOME or ~/.codex)
  --llm-auth <mode>         proxy (default), scoped-credential or direct (cannot loosen an extended jig.json floor)
  --provider <name>         Host LLM proxy provider (anthropic, openai, bedrock, deepseek, openrouter, opencode-go, gemini)
  --llm-upstream <url>      Custom HTTPS origin for the host LLM proxy
  --allow-write <dir>       Extra writable folder for this session (repeatable, floor-checked)
  --allow-gateway-tools     Let Claude Code call Jig gateway tools without an extra prompt (default on)
  --headless                Run non-interactively (keeps Linux --new-session; does not require legacy_tiocsti=0)
  -y, --yes                 Confirm without prompting when sandbox.enabled is false in your own jig.json
  -- <args...>              Arguments passed verbatim to the agent (for generic, -- <program> [args...] is required)

Interactive Linux sessions check /proc/sys/dev/tty/legacy_tiocsti == 0 and refuse otherwise (use --headless or jig work).
Codex and generic sessions get OS confinement, secret/state hiding, host MCP gateway and host LLM proxy, without
Claude-style PreToolUse shell hooks.`,
    help: `Usage: jig help [command]`,
};

export function helpFor(command: string | undefined): string {
    return command !== undefined && Object.hasOwn(COMMANDS, command) ? (COMMANDS[command] as string) : ROOT;
}
