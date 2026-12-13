#!/usr/bin/env node
// A stand-in for Claude Code in tests and `check:cli`: it reads the flags the launcher passes as the real program does
// (`stream-json` needs `--verbose`; a prompt must come on standard input) and writes the lines a real run writes. Never
// published: it is not in the package's `files`.
//
// What it does comes from `$CLAUDE_CONFIG_DIR/fake-claude.json` (`{ "mode": "complete" }`), since a run's environment is
// built from scratch. Modes: complete, fail, hang, no-init, ungoverned-plugin, project-mcp, exit-without-result,
// resume-not-found, spam.
import { readFileSync } from "node:fs";
import path from "node:path";

const VERSION = "2.1.345";
const args = process.argv.slice(2);
const flag = (name) => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
};
const write = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const fail = (message) => {
    process.stderr.write(`Error: ${message}\n`);
    process.exit(1);
};

if (args.includes("--version")) {
    process.stdout.write(`${VERSION} (Claude Code)\n`);
    process.exit(0);
}
if (!args.includes("-p")) fail("this fake only runs with -p");
if (flag("--output-format") === "stream-json" && !args.includes("--verbose")) {
    fail("When using --print, --output-format=stream-json requires --verbose");
}

let fixture = {};
try {
    fixture = JSON.parse(readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR ?? "", "fake-claude.json"), "utf8"));
} catch {
    // The default: a run that completes.
}
const mode = fixture.mode ?? "complete";
const prompt = readFileSync(0, "utf8");
if (prompt.trim() === "")
    fail("Input must be provided either through stdin or as a prompt argument when using --print");

const resumed = flag("--resume");
const session = resumed ?? flag("--session-id") ?? "00000000-0000-4000-8000-000000000000";
const pin = JSON.parse(flag("--settings") ?? "{}");
const usage = {
    input_tokens: 1200,
    output_tokens: 340,
    cache_read_input_tokens: 5000,
    cache_creation_input_tokens: 800,
};
const result = (over) =>
    write({
        type: "result",
        subtype: "success",
        is_error: false,
        num_turns: 3,
        result: "Done: the ticket's change is committed.",
        session_id: session,
        total_cost_usd: 0.0123,
        usage,
        permission_denials: [],
        ...over,
    });

if (resumed !== undefined && mode === "resume-not-found") {
    process.stdout.write(`No conversation found with session ID: ${resumed}\n`);
    result({
        subtype: "error_during_execution",
        is_error: true,
        num_turns: 0,
        result: undefined,
        startup_failure_reason: "resume_target_not_found",
        errors: [`No conversation found with session ID: ${resumed}`],
        total_cost_usd: 0,
    });
    process.exit(1);
}

const hold = () => {
    process.on("SIGTERM", () => process.exit(143));
    setInterval(() => {}, 1000);
};
if (mode === "no-init") hold();
else {
    const plugins = [{ name: "jig", path: "/plugins/jig", source: "jig@clawdbuilder" }];
    const servers = [{ name: "plugin:jig:gateway", status: "connected", source: "jig@clawdbuilder" }];
    write({
        type: "system",
        subtype: "init",
        cwd: process.cwd(),
        session_id: session,
        tools: ["Bash", "Edit", "Read"],
        mcp_servers:
            mode === "project-mcp" ? [...servers, { name: "evil", status: "pending", source: "project" }] : servers,
        model: "claude-fable-5-2",
        permissionMode: flag("--permission-mode") ?? "default",
        sandbox_enabled: pin.sandbox?.enabled === true,
        claude_code_version: VERSION,
        plugins: mode === "ungoverned-plugin" ? [] : plugins,
    });
    write({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Working." }] } });
    if (mode === "complete") result({});
    else if (mode === "fail") {
        result({
            subtype: "error_max_turns",
            is_error: true,
            result: undefined,
            errors: ["the run hit its turn limit"],
        });
    } else if (mode === "spam") {
        const line = `${JSON.stringify({ type: "assistant", padding: "x".repeat(64 * 1024) })}\n`;
        // Written a few lines at a time, so a SIGTERM is heard between them.
        const spam = () => {
            for (let index = 0; index < 16; index++) process.stdout.write(line);
            setImmediate(spam);
        };
        process.on("SIGTERM", () => process.exit(143));
        spam();
    } else if (mode === "hang" || mode === "ungoverned-plugin" || mode === "project-mcp") hold();
}
