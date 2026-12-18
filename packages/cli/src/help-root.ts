import type { HelpBlock, HelpDoc } from "./help-render.ts";

function menu(heading: string, commands: Record<string, string>): HelpBlock {
    const items = Object.entries(commands).map(([label, description]) => ({ label, description }));
    return { kind: "section", heading, blocks: [{ kind: "items", items }] };
}

export const ROOT_HELP: HelpDoc = {
    blocks: [
        { kind: "paragraph", text: "Jig  •  Coding agent tools and controls" },
        { kind: "usage", lines: ["Usage: jig-v2 <command> [flags]"] },
        menu("Setup and checks", {
            setup: "Review, apply or remove agent setup",
            doctor: "Check settings and see suggested fixes",
            status: "Show agents, connections and today's activity",
            "skills sync": "Copy skills and overlays to agents",
            pin: "Inspect and verify upstream tools",
        }),
        menu("Workbench and runs", {
            ui: "Open the local workbench in your browser",
            work: "Start a ticket in a checkout through the daemon",
            runs: "Inspect, stop or resume an agent run",
            watches: "Track pipelines, pull requests and rollouts",
            run: "Launch an agent inside the OS sandbox",
            daemon: "Manage the background daemon or login service",
            serve: "Run the daemon in this terminal",
        }),
        menu("Reports and help", {
            lens: "Read activity records or export them",
            usage: "What the agents cost in a month",
            "help [cmd]": "Show command options and examples",
        }),
        {
            kind: "section",
            heading: "Examples with jig-v2",
            blocks: [{ kind: "lines", lines: ["jig-v2 setup claude-code --dry-run", "jig-v2 doctor", "jig-v2 ui"] }],
        },
        menu("Global flags", {
            "--config-dir <dir>":
                "Use this folder for jig.json. Defaults follow JIG_CONFIG_DIR, JIG_HOME, then the XDG config folder.",
            "--json": "Print JSON where supported",
            "-h, --help": "Show help",
            "-v, --version": "Print the version",
        }),
        {
            kind: "section",
            heading: "Exit codes",
            blocks: [
                { kind: "paragraph", indent: 2, text: "0 success   ·   1 command failed   ·   2 invalid arguments" },
            ],
        },
    ],
};
