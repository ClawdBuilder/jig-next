// `jig usage import claude-code`: what Claude Code's transcripts hold, counted once after asking: what it shows first, what a
// no or no terminal changes, each message on the day it was sent, a second run, --since, sessions still going, a named profile.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { machine, NOW } from "./support.ts";
import type { Machine } from "./support.ts";

const usage = (m: Machine, ...argv: string[]) => m.run(["usage", ...argv]);

interface Message {
    id: string;
    at: string;
    model?: string;
    input?: number;
    output?: number;
    read?: number;
    write?: number;
    session?: string;
}

const assistant = (message: Message): string =>
    JSON.stringify({
        type: "assistant",
        timestamp: message.at,
        sessionId: message.session ?? "sess-1",
        requestId: `req_${message.id}`,
        message: {
            id: message.id,
            model: message.model ?? "claude-sonnet-5-5",
            usage: {
                input_tokens: message.input ?? 1_000_000,
                output_tokens: message.output ?? 0,
                cache_read_input_tokens: message.read ?? 0,
                cache_creation_input_tokens: message.write ?? 0,
            },
        },
    });

/** A Claude Code profile with two sessions in a project: December 2026 and the end of November. */
function profile(m: Machine, ageMs = 86_400_000): string {
    const folder = path.join(m.claudeDir, "projects", "-work-orders");
    mkdirSync(folder, { recursive: true });
    const write = (name: string, lines: string[]) => {
        const file = path.join(folder, name);
        writeFileSync(file, lines.map((line) => `${line}\n`).join(""));
        // The command's clock says March 2026, so a file is old when it is a day older than that.
        const then = new Date(NOW.getTime() - ageMs);
        utimesSync(file, then, then);
    };
    write("sess-1.jsonl", [
        assistant({ id: "m1", at: "2026-02-27T10:00:00.000Z", input: 1_000_000 }),
        assistant({
            id: "m2",
            at: "2026-03-01T10:00:00.000Z",
            input: 0,
            output: 1_000_000,
            read: 2_000_000,
            write: 1_000_000,
        }),
        assistant({
            id: "m2",
            at: "2026-03-01T10:00:01.000Z",
            input: 0,
            output: 1_000_000,
            read: 2_000_000,
            write: 1_000_000,
        }),
    ]);
    write("sess-2.jsonl", [
        assistant({
            id: "m3",
            at: "2026-03-02T10:00:00.000Z",
            model: "claude-opus-5-5",
            input: 500_000,
            session: "sess-2",
        }),
    ]);
    return m.claudeDir;
}

describe("jig usage import claude-code", () => {
    test("shows what it would add and, with no terminal to ask at and no --yes, changes nothing", async () => {
        const m = machine();
        profile(m);
        const result = await usage(m, "import", "claude-code");
        assert.equal(result.code, 2);
        assert.match(result.stdout, /3 messages not counted yet/);
        assert.match(result.stdout, /2026-02: 1 message, \$2\.00/);
        assert.match(result.stdout, /2026-03: 2 messages, \$14\.70/);
        assert.match(result.stderr, /no terminal to ask at, so nothing was changed/);
        assert.equal(existsSync(path.join(m.stateDir, "records")), false);
        assert.equal(existsSync(path.join(m.stateDir, "usage")), false);
    });

    test("asks, and a no changes nothing", async () => {
        const m = machine();
        profile(m);
        const no = await m.run(["usage", "import", "claude-code"], { answer: false });
        assert.equal(no.code, 1);
        assert.deepEqual(no.asked, ["Add 3 messages to the records?"]);
        assert.match(no.stdout, /Nothing was changed/);
        assert.equal(existsSync(path.join(m.stateDir, "records")), false);
        const yes = await m.run(["usage", "import", "claude-code"], { answer: true });
        assert.equal(yes.code, 0);
        assert.match(yes.stdout, /Added 3 messages to /);
        assert.equal((await usage(m, "--month", "2026-03", "--json")).json().total.cost, 14.7);
    });

    test("with --yes adds each message once, on the day it was sent, with no run and no ticket", async () => {
        const m = machine();
        profile(m);
        const { code, stdout } = await usage(m, "import", "claude-code", "--yes");
        assert.equal(code, 0);
        assert.match(stdout, /Added 3 messages to /);
        assert.deepEqual(readdirSync(path.join(m.stateDir, "records")), [
            "2026-02-27.jsonl",
            "2026-03-01.jsonl",
            "2026-03-02.jsonl",
        ]);
        const lines = readFileSync(path.join(m.stateDir, "records", "2026-03-01.jsonl"), "utf8")
            .trim()
            .split("\n")
            .map((text) => JSON.parse(text));
        assert.equal(lines.length, 1);
        assert.deepEqual(
            [
                lines[0].agent,
                lines[0].session,
                lines[0].messageId,
                lines[0].costFrom,
                lines[0].cacheRead,
                lines[0].cacheWrite,
                lines[0].time,
            ],
            ["claude-code", "sess-1", "m2", "prices", 2_000_000, 1_000_000, "2026-03-01T10:00:01.000Z"],
        );
        assert.equal("runId" in lines[0] || "ticket" in lines[0], false);
        // 1M output at 10, 2M read at 0.1 and 1M written at 2.5.
        assert.equal(lines[0].cost, 12.7);
        const report = (await usage(m, "--month", "2026-03", "--json")).json();
        assert.deepEqual(
            report.byModel.map((row: any) => [row.key, row.cost]),
            [
                ["claude-sonnet-5-5", 12.7],
                ["claude-opus-5-5", 2.0],
            ],
        );
    });

    test("a second import adds nothing, whoever counted first", async () => {
        const m = machine();
        profile(m);
        await usage(m, "import", "claude-code", "--yes");
        const again = await usage(m, "import", "claude-code", "--yes");
        assert.equal(again.code, 0);
        assert.match(again.stdout, /0 messages not counted yet/);
        assert.match(again.stdout, /Nothing to add\./);
        const total = (await usage(m, "--month", "2026-03", "--json")).json().total;
        assert.equal(total.turns, 2);
        // A message that comes later is the only one added.
        writeFileSync(
            path.join(m.claudeDir, "projects", "-work-orders", "sess-2.jsonl"),
            assistant({
                id: "m3",
                at: "2026-03-02T10:00:00.000Z",
                model: "claude-opus-5-5",
                input: 500_000,
                session: "sess-2",
            }) +
                "\n" +
                assistant({ id: "m4", at: "2026-03-03T10:00:00.000Z", session: "sess-2", input: 100_000 }) +
                "\n",
        );
        const old = new Date(NOW.getTime() - 86_400_000);
        utimesSync(path.join(m.claudeDir, "projects", "-work-orders", "sess-2.jsonl"), old, old);
        assert.match((await usage(m, "import", "claude-code", "--yes")).stdout, /Added 1 message to /);
    });

    test("--since leaves out the messages before it, for good", async () => {
        const m = machine();
        profile(m);
        const { stdout } = await usage(m, "import", "claude-code", "--yes", "--since", "2026-03-01");
        assert.match(stdout, /from 2026-03-01/);
        assert.match(stdout, /Added 2 messages/);
        assert.equal(existsSync(path.join(m.stateDir, "records", "2026-02-27.jsonl")), false);
        assert.match((await usage(m, "import", "claude-code", "--yes")).stdout, /Nothing to add/);
    });

    test("a session still going is left to the hook", async () => {
        const m = machine();
        profile(m);
        const live = path.join(m.claudeDir, "projects", "-work-orders", "sess-2.jsonl");
        const just = new Date(NOW.getTime() - 5000);
        utimesSync(live, just, just);
        const { stdout } = await usage(m, "import", "claude-code", "--yes");
        assert.match(stdout, /1 session read; 2 messages not counted yet/);
        assert.match(stdout, /1 session still going were left to the hook/);
        assert.equal(existsSync(path.join(m.stateDir, "records", "2026-03-02.jsonl")), false);
    });

    test("--claude-config-dir names the profile, CLAUDE_CONFIG_DIR is the default, and a profile with no transcripts is said", async () => {
        const m = machine();
        const other = path.join(m.root, "other-profile");
        profile(m);
        // The default is this shell's CLAUDE_CONFIG_DIR.
        assert.match(
            (await usage(m, "import", "claude-code", "--yes", "--since", "2026-03-02")).stdout,
            /Added 1 message/,
        );
        const none = await usage(m, "import", "claude-code", "--claude-config-dir", other);
        assert.equal(none.code, 1);
        assert.match(
            none.stderr,
            new RegExp(`there are no Claude Code transcripts: ${path.join(other, "projects")} is not a folder`),
        );
        mkdirSync(path.join(other, "projects", "-p"), { recursive: true });
        writeFileSync(
            path.join(other, "projects", "-p", "sess-9.jsonl"),
            `${assistant({ id: "x1", at: "2026-03-02T10:00:00.000Z", session: "sess-9" })}\n`,
        );
        const old = new Date(NOW.getTime() - 86_400_000);
        utimesSync(path.join(other, "projects", "-p", "sess-9.jsonl"), old, old);
        const named = await usage(m, "import", "claude-code", "--claude-config-dir", other, "--yes");
        assert.match(named.stdout, /Claude Code transcripts in .*other-profile/);
        assert.match(named.stdout, /Added 1 message/);
    });

    test("--json says what it did, and asks on standard error", async () => {
        const m = machine();
        profile(m);
        const asked = await m.run(["usage", "import", "claude-code", "--json"], { answer: true });
        assert.equal(asked.code, 0);
        assert.match(asked.stderr, /3 messages not counted yet/);
        const result = asked.json();
        assert.deepEqual(
            [result.schema, result.agent, result.applied, result.messages, result.written],
            [1, "claude-code", true, 3, 3],
        );
        assert.deepEqual(
            result.months.map((report: any) => [report.month, report.total.turns]),
            [
                ["2026-02", 1],
                ["2026-03", 2],
            ],
        );
        const again = (await usage(m, "import", "claude-code", "--json", "--yes")).json();
        assert.deepEqual([again.applied, again.messages, again.written, again.months], [false, 0, 0, []]);
    });

    test("a session whose state cannot be read is passed over, and said", async () => {
        const m = machine();
        profile(m);
        await usage(m, "import", "claude-code", "--yes");
        writeFileSync(path.join(m.stateDir, "usage", "claude-code", "sess-1.json"), "{ not json");
        const { stdout } = await usage(m, "import", "claude-code", "--yes");
        assert.match(stdout, /1 session skipped: their state cannot be read/);
    });
});
