#!/usr/bin/env node
// A stand-in for Codex in tests: it reads `--version` and `exec --json --cd <repo> [resume <id>]`, reads the prompt from
// standard input and writes the JSONL events a real run writes. Never published: the package is private and tests copy it.
// The mode comes from `$CODEX_HOME/fake-codex.json` (`{ "mode": "complete" }`).
import { readFileSync } from "node:fs";
import path from "node:path";

const VERSION = "0.25.0";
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
    process.stdout.write(`codex-cli ${VERSION}\n`);
    process.exit(0);
}
if (args[0] !== "exec") fail("this fake only runs `codex exec`");
if (!args.includes("--json")) fail("this fake expects --json");
if (flag("--cd") === undefined) fail("this fake expects --cd <repo>");

let fixture = {};
try {
    fixture = JSON.parse(readFileSync(path.join(process.env.CODEX_HOME ?? "", "fake-codex.json"), "utf8"));
} catch {
    // The default: a run that completes.
}
const mode = fixture.mode ?? "complete";
const prompt = readFileSync(0, "utf8");
if (prompt.trim() === "") fail("a prompt is required on standard input");

const resumeAt = args.indexOf("resume");
const resumed = resumeAt === -1 ? undefined : args[resumeAt + 1];
const session = resumed ?? "thread-0b6f2a8e";

const usage = {
    input_tokens: 1200,
    output_tokens: 340,
    cached_input_tokens: 5000,
};

if (resumed !== undefined && mode === "resume-not-found") {
    write({
        type: "turn.failed",
        thread_id: session,
        error: { message: `No conversation found with session ID: ${resumed}`, code: "resume_target_not_found" },
    });
    process.exit(1);
}

const hold = () => {
    process.on("SIGTERM", () => process.exit(143));
    setInterval(() => {}, 1000);
};

if (mode === "no-init") {
    hold();
} else {
    if (mode === "malformed") {
        process.stdout.write("not json\n");
        write({ type: "turn.completed", thread_id: session, usage });
        process.exit(0);
    }
    write({
        type: "thread.started",
        thread_id: session,
        cwd: process.cwd(),
        model: "gpt-5-codex",
    });
    write({ type: "item.completed", item: { id: "item_1", type: "agent_message", text: "Working." } });
    if (mode === "complete") {
        write({
            type: "turn.completed",
            thread_id: session,
            summary: "Done: the ticket's change is committed.",
            usage,
        });
    } else if (mode === "fail") {
        write({
            type: "turn.failed",
            thread_id: session,
            error: { message: "the run hit its turn limit", code: "turn_limit" },
        });
        process.exit(1);
    } else if (mode === "error") {
        write({ type: "error", thread_id: session, message: "the model refused" });
        process.exit(1);
    } else if (mode === "hang") {
        hold();
    }
}
