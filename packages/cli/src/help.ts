// The help text of `jig` and of each command.

const ROOT = `jig: set up, check and read Jig in your coding agent (installed as \`jig-v2\`)

Usage: jig <command> [flags]

Commands:
  doctor        Check the settings and each agent's setup, and say how to fix what is wrong
  setup         Set Jig up in an agent, or take it out again
  status        Show the settings, agents, upstreams, connectors and today's records
  lens          Read the records: a table, JSON, JSON lines or OpenTelemetry logs
  skills sync   Copy skills and their overlays into each agent
  pin           List, check or accept the pinned tools of upstream MCP servers
  ui            Open the read-only browser workbench: tickets, the trace, plugins and agents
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

Exits 1 when any line is an error. Warnings do not fail it.`,
    setup: `Usage: jig setup [agent] [--dry-run] [--yes] [--remove] [--allow-gateway-tools] [--allow-domain <host>]...
                 [--config-dir <dir>] [--json]

Shows what would change, asks, then applies it. The agent may be left out when one is detected; with --remove, when one
is set up. With no terminal to ask at, nothing changes without --yes.

  --dry-run               Show the changes and write nothing
  -y, --yes               Apply without asking
  --remove                Take out what setup applied; what you changed since stays
  --allow-gateway-tools   Also let the agent run Jig's gateway tools without its own question (Jig still asks)
  --allow-domain <host>   Also allow this outbound host in the sandbox (repeatable, e.g. github.com; Claude Code)
  --json                  { schema, agent, action, dryRun, applied, changes }`,
    status: `Usage: jig status [--config-dir <dir>] [--json]

Shows the configuration file and what it extends, the state folder, the secret backends that are on, the detected
agents, the upstreams and their pins, the connectors, and the counts of today's records (the day is UTC).`,
    lens: `Usage: jig lens [--days <n>] [--limit <n>] [--agent <name>] [--kind call|decision|turn] [--session <id>]
                [--only-blocked] [--format table|json|jsonl|otel] [--config-dir <dir>]

Reads the records under the state folder. They hold no tool arguments and no tool output.

  --days <n>       UTC days to read, today included: 1 (default) to 365
  --limit <n>      The newest <n> records. The table shows 25 by default; the other formats show all
  --agent <name>   Only records that name this agent
  --kind <kind>    Only calls, decisions or turns
  --session <id>   Only this session
  --only-blocked   Only blocked calls and deny decisions
  --format <f>     table (default); json; jsonl, one record per line; otel, an OTLP/JSON ExportLogsServiceRequest,
                   which leaves out error and reason text
  --json           The same as --format json

The counts above the table, and the summary in JSON, cover every matching record, whatever --limit says.`,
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
    ui: `Usage: jig ui [--no-open] [--config-dir <dir>] [--json]

Starts Jig's workbench on 127.0.0.1 and a port the system picks, and opens it in your browser: the active tickets with
their workflow stage, holds, repositories and notes; the records, live; and the connectors, upstreams and their pins,
skills, agents and what doctor says. It is read-only: a change is a command it shows for you to run here. It runs until
you press Ctrl+C.

The address it prints holds a token that works once, for five minutes; the page then keeps a session of its own.

  --no-open   Print the address and do not open a browser
  --json      { schema, url, port, opened } once it has started`,
    help: `Usage: jig help [command]`,
};

export function helpFor(command: string | undefined): string {
    return command !== undefined && Object.hasOwn(COMMANDS, command) ? (COMMANDS[command] as string) : ROOT;
}
