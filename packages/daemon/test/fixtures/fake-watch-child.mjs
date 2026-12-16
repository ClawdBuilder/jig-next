// A stand-in for `jig-gateway --watch`, which speaks the same lines and holds no connector. What it does comes from the
// watch it is asked about: `spec.steps` lists one step a poll, and the state it gives back counts them. How it greets comes
// from `fake-watch.json` in its working folder. It is a test's program, and is never packed (scripts/published.mjs).
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const setup = existsSync("fake-watch.json") ? JSON.parse(readFileSync("fake-watch.json", "utf8")) : {};
appendFileSync("fake-watch.log", `start ${process.pid}\n`);
appendFileSync("fake-watch-env.json", `${JSON.stringify(process.env)}\n`);
const say = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
const configDir = process.argv[process.argv.indexOf("--config-dir") + 1];
/** True the first time a name is asked for, over every process of this folder. */
const first = (name) => {
    if (existsSync(`once-${name}`)) return false;
    writeFileSync(`once-${name}`, "");
    return true;
};

if (setup.exit === true) process.exit(1);
if (setup.mute !== true) {
    say({
        op: "hello",
        watchProtocol: setup.watchProtocol ?? 1,
        version: "9.9.9",
        configDir: setup.configDir ?? configDir,
        kinds: [{ kind: "fake", plugin: "ops", tool: "ci", intervalMs: 1000 }],
        notes: setup.notes ?? [],
    });
}

const failure = (code, message = `the poll said ${code}`) => ({
    ok: false,
    code,
    message,
    pause: !["timeout", "failed", "cancelled"].includes(code),
});
const waiting = new Map();

function validate(id, { kind, spec }) {
    if (kind !== "fake") return say({ op: "result", id, reply: failure("unknown-kind") });
    if (spec.refuse !== undefined) return say({ op: "result", id, reply: failure(spec.refuse) });
    if (spec.slow === true) return undefined;
    return say({
        op: "result",
        id,
        reply: {
            ok: true,
            kind,
            plugin: "ops",
            tool: "ci",
            environment: "test",
            title: spec.title ?? "a fake watch",
            spec,
            intervalMs: spec.intervalMs ?? 1,
        },
    });
}

function poll(id, watchId, { spec, state }) {
    const at = state?.at ?? 0;
    const step = spec.steps[Math.min(at, spec.steps.length - 1)];
    appendFileSync("fake-watch.log", `poll ${watchId} ${at} ${step}\n`);
    const polled = (more = {}) =>
        say({
            op: "result",
            id,
            reply: { ok: true, environment: "test", title: "a fake watch", state: { at: at + 1 }, ...more },
        });
    switch (step) {
        case "pending":
            return polled();
        case "slowly":
            return polled({ nextPollMs: 60_000 });
        case "update":
            return polled({ update: { summary: `news ${at}`, details: "line one\nline two" } });
        case "done":
            return polled({ done: { outcome: "passed", summary: "all passed", details: "d", facts: { checks: 2 } } });
        case "big":
            return polled({ state: { at: at + 1, blob: "x".repeat(1024 * 1024) } });
        case "large":
            return polled({ state: { at: at + 1, blob: "é".repeat(400_000) } });
        case "crash":
            return process.exit(3);
        case "crash-once":
            return first(watchId) ? process.exit(3) : polled();
        case "restart-once":
            if (!first("restart")) return polled();
            say({ op: "restart", id, reason: "config" });
            return process.exit(0);
        case "garbage":
            return process.stdout.write("not a line of ours\n");
        case "hang":
            return undefined;
        case "wait":
            waiting.set(id, polled);
            return undefined;
        default:
            return say({ op: "result", id, reply: failure(step) });
    }
}

createInterface({ input: process.stdin })
    .on("line", (text) => {
        const line = JSON.parse(text);
        if (line.op === "shutdown") {
            if (setup.deaf === true) return;
            process.exit(0);
        }
        if (line.op === "cancel") {
            appendFileSync("fake-watch.log", "cancel\n");
            // It answers late, as a kind that finished anyway does.
            waiting.get(line.id)?.({ done: { outcome: "passed", summary: "too late" } });
        } else if (line.op === "validate") validate(line.id, line.request);
        else poll(line.id, line.watchId, line.request);
    })
    .on("close", () => setup.deaf !== true && process.exit(0));
if (setup.deaf === true) setInterval(() => {}, 1000);
