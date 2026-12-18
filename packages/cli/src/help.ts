// Help topics share a layout with the root menu. The examples are static, never built from local settings.
import { renderHelp } from "./help-render.ts";
import type { HelpBlock, HelpDoc } from "./help-render.ts";
import { ROOT_HELP } from "./help-root.ts";

function topic(syntax: string | string[], summary: string, ...blocks: HelpBlock[]): HelpDoc {
    const lines = (typeof syntax === "string" ? [syntax] : syntax).map(
        (line, i) => `${i ? "       " : "Usage: "}jig-v2 ${line}`,
    );
    return { blocks: [{ kind: "usage", lines }, { kind: "paragraph", text: summary }, ...blocks] };
}

function group(heading: string, fields: Record<string, string>): HelpBlock {
    const items = Object.entries(fields).map(([label, description]) => ({ label, description }));
    return { kind: "section", heading, blocks: [{ kind: "items", items }] };
}

function note(heading: string, ...paragraphs: string[]): HelpBlock {
    const blocks: HelpBlock[] = paragraphs.map((text) => ({ kind: "paragraph", text, indent: 2 }));
    return { kind: "section", heading, blocks };
}

function examples(...lines: string[]): HelpBlock {
    return {
        kind: "section",
        heading: lines.length === 1 ? "Example" : "Examples",
        blocks: [{ kind: "lines", lines }],
    };
}

const topics: Readonly<Record<string, HelpDoc>> = {
    doctor: topic(
        "doctor [--agent <name>] [--config-dir <dir>] [--json]",
        "Check Jig settings and each detected agent. Review the suggested fixes before making changes.",
        examples("jig-v2 doctor --agent claude-code"),
        group("Options", {
            "--agent <name>": "Check one agent even if detection missed it.",
            "--json": "Return the checks, agent list, configuration files and overall result.",
        }),
        note(
            "What gets checked",
            "Jig reads jig.json, inherited settings, connectors, upstream pins and agent profiles. It starts no upstream servers and loads no connectors.",
            "For a login service it checks the service file, Node and Jig paths, drop-ins, enabled state and daemon status without running a service manager command.",
            "Errors return exit code 1. Warnings alone return 0.",
        ),
    ),
    setup: topic(
        "setup [agent] [--profile <dir>] [--dry-run] [--yes] [--remove] [--allow-gateway-tools] [--allow-domain <host>]... [--config-dir <dir>] [--json]",
        "Preview setup for Claude Code, Pi, OpenCode or Codex. Jig asks before applying changes. Omit the agent if only one is detected or only one is set up for removal.",
        examples("jig-v2 setup claude-code --dry-run", "jig-v2 setup pi --profile ~/.pi/jig"),
        group("Options", {
            "--profile <dir>":
                "Choose an absolute path or a path starting with ~/. Defaults to agents.<agent>.configDir in jig.json, then the usual agent folder. Codex uses CODEX_HOME instead.",
            "--dry-run": "Show the plan without writing files.",
            "-y, --yes": "Apply without asking. Required for changes without an interactive terminal.",
            "--remove": "Undo the recorded setup and keep your later edits.",
            "--allow-gateway-tools":
                "Skip the agent's extra question for Jig tools. Jig still checks each call and asks when needed.",
            "--allow-domain <host>": "Allow an outbound host for Claude Code. Repeat for each host.",
            "--json": "Include the target profileDir, changes, whether they were applied and any next steps.",
        }),
    ),
    status: topic(
        "status [--config-dir <dir>] [--json]",
        "Show configuration files, state folder, secret backends, daemon and login service, watches, agent detection, upstream pins, connectors and today's activity in UTC.",
        examples("jig-v2 status", "jig-v2 status --json"),
        note("Next step", "Run `jig-v2 doctor` for checks and suggested fixes."),
    ),
    lens: topic(
        "lens [--days <n>] [--limit <n>] [--agent <name>] [--kind <kind>] [--session <id>] [--run <id>] [--only-blocked] [--format <format>] [--config-dir <dir>] [--json]",
        "Read activity records from the state folder. Records omit tool arguments and tool output.",
        examples("jig-v2 lens --days 7 --only-blocked", "jig-v2 lens --kind turn --format jsonl"),
        group("Filters", {
            "--days <n>": "Read 1 to 365 UTC days including today. Defaults to 1.",
            "--limit <n>":
                "Show the newest matches. Tables default to 25 rows. Other formats default to all records. Totals include every match.",
            "--agent <name>": "Filter by agent.",
            "--kind <kind>": "Choose call, decision, turn or settings.",
            "--session <id>": "Filter by session.",
            "--run <id>":
                "Filter by daemon run. This attribution comes from the agent's environment and is unverified.",
            "--only-blocked": "Show blocked calls and denied decisions.",
        }),
        group("Output", {
            "--format <format>":
                "Use table (default), json, jsonl (one record per line) or otel (OTLP/JSON logs without error or reason text).",
            "--json": "Same as --format json.",
        }),
    ),
    usage: topic(
        [
            "usage [--month <YYYY-MM>] [--by <view>] [--agent <name>] [--session <id>] [--format table|json] [--config-dir <dir>] [--json]",
            "usage import claude-code [--claude-config-dir <dir>] [--since <YYYY-MM-DD>] [--yes] [--json]",
        ],
        "Review token counts and costs for a UTC month. The default report groups by model and agent and shows the ten most expensive sessions.",
        examples("jig-v2 usage --by ticket", "jig-v2 usage --month 2026-03 --by day"),
        group("Report options", {
            "--month <YYYY-MM>": "Default to the current UTC month.",
            "--by <view>": "Group by model, agent, session, day or ticket.",
            "--agent <name>": "Count turns for one agent.",
            "--session <id>": "Count turns for one session.",
            "--format <format>": "Use table (default) or json for the workbench report at /api/usage.",
            "--json": "Return JSON.",
        }),
        note(
            "Reading the totals",
            "Input excludes cached tokens. Cache hit is the share of prompt tokens read from cache. Prompt tokens include input, cache writes and cache reads.",
            "Jig uses costs reported by the agent or looks up usage.prices in jig.json. Set input, output, cacheRead and cacheWrite in dollars per million tokens for each model. An asterisk marks missing prices. Those turns count towards tokens only.",
        ),
        note(
            "Import Claude Code history",
            "Import reads messages under <profile>/projects. It previews missing messages, asks before saving and avoids duplicates. Sessions changed in the last two minutes stay with the hook.",
        ),
        group("Import options", {
            "--claude-config-dir <dir>":
                "Read this Claude Code profile. Defaults to CLAUDE_CONFIG_DIR or ~/.claude. Use --config-dir for Jig's own folder.",
            "--since <YYYY-MM-DD>": "Start on this UTC date.",
            "-y, --yes": "Add without asking.",
        }),
    ),
    skills: topic(
        "skills sync [--agent <name>] [--source <name=dir>]... [--overlay <skill:displayName=file>]... [--config-dir <dir>] [--json]",
        "Copy skills and overlays into one agent or every detected agent.",
        examples("jig-v2 skills sync --agent pi"),
        group("Options", {
            "--agent <name>": "Sync only this agent.",
            "--source <name=dir>": "Add a skill folder. Repeat for more sources.",
            "--overlay <skill:displayName=file>": "Append a named overlay from a file. Repeat for more overlays.",
            "--json": "Report the files and results for each agent.",
        }),
        note(
            "Selection and paths",
            "Jig starts with built-in skills, then reads skills.sources and skills.overlays from the settings and applies flags last. A later source with the same name wins.",
            "Use skills.builtIns to turn individual skills off or false to turn all off. A source can select a builtIn by name. Existing user skills keep their names unless you explicitly select a replacement.",
            "Paths in a settings file start at its folder. Flag paths start at the current folder. ~/ means your home folder.",
        ),
    ),
    pin: topic(
        "pin [upstream] [--check | --accept] [--config-dir <dir>] [--json]",
        "List upstream servers and their tool pins without starting them. Name one upstream to inspect just that server.",
        examples("jig-v2 pin", "jig-v2 pin example --check"),
        group("Options", {
            "--check": "Start the server and compare tools with the pin. A difference returns exit code 1.",
            "--accept": "Start the server and pin its current tools. Review the differences first.",
            "--json": "Return structured pin details.",
        }),
        note(
            "What a pin covers",
            "Both actions run the configured command with the upstream's secrets. The gateway checks names, descriptions and input schemas for readTools and writeTools. Tool behavior can still change.",
        ),
    ),
    ui: topic(
        "ui [--no-open] [--print] [--standalone] [--config-dir <dir>] [--json]",
        "Open the local workbench. Inspect tickets, runs, files and activity. Review agent setup and connection changes before applying them.",
        examples("jig-v2 ui", "jig-v2 ui --no-open --print"),
        group("Options", {
            "--no-open": "Skip opening the browser. Add --print to get a one-time link when using the daemon.",
            "--print": "Include the one-time address when the daemon serves the workbench.",
            "--standalone": "Start a separate workbench on 127.0.0.1 until Ctrl+C.",
            "--json": "Return the URL, port, browser result and daemon PID when attached.",
        }),
        note(
            "Access",
            "The full address works once for five minutes. Keep it private. The browser then has its own session.",
            "With a running daemon, this command opens a fresh link and exits. If the daemon uses a different version or configuration folder, restart it or use --standalone.",
        ),
    ),
    serve: topic(
        "serve [--port <n>] [--config-dir <dir>] [--json]",
        "Run one foreground daemon per state folder until Ctrl+C, SIGTERM or terminal close. The workbench listens on 127.0.0.1. Control uses a private socket in <state>/daemon.",
        examples("jig-v2 serve --port 4800"),
        group("Options", {
            "--port <n>": "Use this port, daemon.port or a free system port. An occupied requested port fails.",
            "--json": "Report PID, origin, port and state folder once ready.",
            "--daemon-child": "Internal background mode with IPC readiness and SIGHUP ignored.",
            "--service":
                "Internal service mode with a restricted environment in <state>/daemon. Ignores SIGHUP. Permanent refusal exits 78 on Linux or 0 on macOS.",
        }),
        note(
            "Maintenance",
            "At startup and hourly, Jig cleans stale approvals and presence files and removes spill files after daemon.maintenance.spillDays (14 by default). Record deletion requires an explicit recordDays.",
            "Agents started with `jig-v2 work` outlive a daemon restart. The daemon reattaches to runs and polls open watches through the gateway.",
        ),
        note(
            "Optional features",
            "Desktop notifications require daemon.notifications.enabled. Linux needs a desktop session with notify-send and display or bus variables. WSL and Linux login services omit notifications. macOS uses osascript.",
            "daemon.watches.wake.enabled allows a finished watch to wake a completed run using its runtime labels, subject to maxDepth. Stopped, failed and active runs cannot wake. Interrupted wakes are never retried.",
        ),
    ),
    daemon: topic(
        [
            "daemon start [--port <n>] [--json]",
            "daemon stop [--force] [--json]",
            "daemon restart [--port <n>] [--json]",
            "daemon status [--json]",
            "daemon install [--port <n>] [--no-start] [--dry-run] [--yes] [--json]",
            "daemon uninstall [--dry-run] [--yes] [--json]",
        ],
        "Manage the background daemon and the optional login service for this state folder.",
        examples("jig-v2 daemon status", "jig-v2 daemon install --dry-run"),
        group("Actions", {
            start: "Start the installed CLI and wait up to 10 seconds for readiness. Leaves an existing daemon running.",
            stop: "Request a clean stop and wait up to 10 seconds.",
            restart: "Stop and start again, for example after an upgrade.",
            status: "Show daemon and login service status. A daemon that fails to answer returns exit code 1.",
            install:
                "Review the full service file and manager commands, then confirm installation. Jig stops a manual daemon over its socket first.",
            uninstall:
                "Stop the service over its socket, remove Jig's marked file and disable the service. A manual daemon keeps running.",
        }),
        group("Options", {
            "--force": "With stop, send SIGTERM only to an unresponsive process verified as a Jig server.",
            "--port <n>": "Set the port on start, restart or install. Reinstall a managed service to change its port.",
            "--no-start": "Enable on next login. On macOS, only write the file.",
            "--dry-run": "Preview installation or removal without starting processes or writing files.",
            "-y, --yes": "Apply installation or removal without asking.",
        }),
        note(
            "Service requirements",
            "Install @clawdbuilder/jig-cli as a package. Checkouts, npm link and temporary package caches cannot supply a login service. Matching services handle start and restart. A different CLI entry or port requires reinstalling.",
            "Linux uses systemd --user without enabling linger. Logging out can stop it. A unit in a custom XDG_CONFIG_HOME is outside agent write protection. On macOS, verify the launchd service in ~/Library/LaunchAgents with a manual install, stop and uninstall.",
        ),
        note(
            "Process and logs",
            "Jig starts in <state>/daemon with a limited environment. It omits NODE_OPTIONS, LD_*, DYLD_*, BROWSER and PATH entries under your current folder. Read <state>/daemon/daemon.log for details.",
        ),
    ),
    work: topic(
        "work <TICKET> --repo <path> [--agent claude-code] [--claude-config-dir <dir>] [--prompt <text>] [--allow-dirty] [--config-dir <dir>] [--json]",
        "Ask the running daemon to start an agent on a ticket. Jig waits up to 30 seconds for proof that the agent is running under its rules. The run continues independently.",
        examples("jig-v2 work APP-42 --repo ."),
        group("Options", {
            "--repo <path>": "Point at the top of a Git checkout you own.",
            "--agent <name>": "Choose the agent. The default is claude-code.",
            "--claude-config-dir <dir>":
                "Use this Claude Code profile. The default comes from agents.claude-code.configDir, CLAUDE_CONFIG_DIR or ~/.claude, in that order. Jig prints it and reuses it on resume.",
            "--prompt <text>": "Supply up to 32 KiB. By default the agent follows the ticket workflow.",
            "--allow-dirty": "Permit uncommitted changes.",
            "--json": "Return run and profile details.",
        }),
        note(
            "Start checks",
            "The daemon rejects unsafe Git settings, a busy ticket or checkout, and runs above daemon.runs.maxConcurrent (default 1). It cannot detect agents you start by hand.",
            "Claude Code runs headless with user settings only. The checkout's .claude/settings.json and .mcp.json stay out. Jig requires the plugin, hooks and sandbox. Run `jig-v2 doctor` to check the profile. Managed settings that disable hooks prevent startup.",
            "The agent may edit and call gateway tools. Jig still checks calls. Other questions receive a negative answer. Exit code 0 means the governed run started or already completed.",
        ),
        note(
            "Profile settings",
            "Each start reads command and env from the agent settings. Supported plain values include CLAUDE_CODE_USE_BEDROCK, AWS_REGION, AWS_PROFILE, CLAUDE_CODE_USE_VERTEX, CLOUD_ML_REGION, ANTHROPIC_VERTEX_PROJECT_ID, ANTHROPIC_MODEL, HTTPS_PROXY, NO_PROXY and NODE_EXTRA_CA_CERTS.",
        ),
    ),
    runs: topic(
        [
            "runs [list] [--json]",
            "runs show <run> [--json]",
            "runs stop <run> [--json]",
            "runs resume <run> [--prompt <text>] [--allow-dirty] [--json]",
        ],
        "Inspect or control daemon runs. Use the full run ID or its first eight characters.",
        examples("jig-v2 runs list", "jig-v2 runs show 1234abcd"),
        group("Actions", {
            list: "Read the newest runs first without a daemon.",
            show: "Read the run record and any redacted summary and errors.",
            stop: "Ask the daemon to signal the agent processes with SIGTERM, then SIGKILL after 10 seconds if needed.",
            resume: "Start a new run using the previous session, checkout and profile. After an hour the prompt cache may expire and the conversation will be sent again.",
        }),
        group("Resume options", {
            "--prompt <text>": "Give the agent a new instruction. The default continues the ticket.",
            "--allow-dirty": "Permit uncommitted changes. Resume already accepts changes on the original branch.",
        }),
    ),
    watches: topic(
        [
            "watches [list] [--open] [--ticket <KEY>] [--json]",
            "watches show <watch> [--json]",
            "watches stop <watch> [--json]",
            "watches resume <watch> [--json]",
        ],
        "Follow a pipeline, pull request or rollout. Use the full watch ID or at least the first eight characters.",
        examples("jig-v2 watches --open", "jig-v2 watches --ticket APP-42"),
        group("Actions", {
            list: "Read local records with unfinished watches first. No daemon required.",
            show: "See progress, recent events, outcome and whether a run woke.",
            stop: "Ask the daemon to stop polling.",
            resume: "Continue a paused watch. Paused time extends the deadline.",
        }),
        group("List options", {
            "--open": "Include only unfinished watches, including paused ones.",
            "--ticket <KEY>": "Show one ticket's watches.",
        }),
        note(
            "Polling",
            "An agent starts a watch through ci or runtime. The daemon can poll after the agent leaves. Each read must pass policy without prompting. A denial, locked secret store or three consecutive failures pause polling.",
            "Sandboxed shells cannot list watches. Agents use the Jig tool for their own watches.",
        ),
    ),
    run: topic(
        "run <claude-code|codex|generic> [flags] [-- <agent-args...>]",
        "Run an agent inside the OS sandbox with a host MCP gateway and model proxy. Linux uses Bubblewrap and macOS uses Seatbelt.",
        examples("jig-v2 run claude-code", "jig-v2 run codex --cwd ."),
        group("Session options", {
            "--cwd <dir>": "Choose the workspace. Defaults to the current folder.",
            "--claude-config-dir <dir>": "Choose the Claude Code profile. Defaults to CLAUDE_CONFIG_DIR or ~/.claude.",
            "--codex-home <dir>": "Choose the Codex folder. Defaults to CODEX_HOME or ~/.codex.",
            "--allow-write <dir>": "Add a writable folder. Each path must pass the policy checks.",
            "--allow-gateway-tools":
                "Let Claude Code call gateway tools without an extra agent prompt. Enabled by default.",
            "--headless":
                "Use a non-interactive session. Linux retains --new-session and skips the interactive terminal check.",
            "-y, --yes": "Confirm a run when sandbox.enabled is false in your own jig.json.",
            "-- <args...>": "Forward the remaining arguments unchanged. Generic mode requires -- <program> [args...].",
        }),
        group("Model access", {
            "--llm-auth <mode>": "Choose proxy (default), scoped-credential or direct. Inherited policy still applies.",
            "--provider <name>": "Choose anthropic, openai, bedrock, deepseek, openrouter, opencode-go or gemini.",
            "--llm-upstream <url>": "Set a custom HTTPS origin for the host model proxy.",
        }),
        note(
            "Isolation",
            "The host manages the one-shot gateway, optional filtered network proxy and model credentials. Claude Code also uses the host hook broker to record actions and enforce workflow holds. Codex and generic sessions have no Claude-style shell hooks.",
            "Interactive Linux sessions require /proc/sys/dev/tty/legacy_tiocsti to be 0. Otherwise use --headless or `jig-v2 work`.",
        ),
    ),
    help: topic(
        "help [command]",
        "Show all commands or the options for one command.",
        examples("jig-v2 help setup", "jig-v2 runs --help"),
    ),
};

export function helpFor(command: string | undefined, width = 88): string {
    const doc = command && Object.hasOwn(topics, command) ? topics[command] : ROOT_HELP;
    return renderHelp(doc ?? ROOT_HELP, Math.max(20, Math.min(104, width)));
}
