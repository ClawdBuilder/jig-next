// What Claude Code's transcripts say each message cost, and the hook events that record it: read once, from where the last
// read stopped, a message once however many lines it was written in, and never an answer to Claude Code.
import assert from "node:assert/strict";
import {
    appendFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { priceTable } from "@clawdbuilder/jig-policy";
import type { RecordLine, TurnRecord } from "@clawdbuilder/jig-protocol";
import {
    handleHook,
    parseMessages,
    projectTranscripts,
    readTranscript,
    subagentTranscripts,
    syncSession,
} from "../src/index.ts";

const folders: string[] = [];
after(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function temporary(): string {
    const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-claude-usage-")));
    folders.push(folder);
    return folder;
}

interface Line {
    id: string;
    model?: string;
    at?: string;
    input?: number;
    output?: number;
    read?: number;
    write?: number;
    hour?: number;
    sidechain?: boolean;
    agentId?: string;
    session?: string;
}

/** A line as Claude Code writes an assistant message's usage. */
function assistant(line: Line): string {
    const { input = 2, output = 232, read = 0, write = 0, hour = 0 } = line;
    return JSON.stringify({
        type: "assistant",
        timestamp: line.at ?? "2026-12-11T06:32:45.443Z",
        sessionId: line.session ?? "sess-1",
        isSidechain: line.sidechain ?? false,
        ...(line.agentId === undefined ? {} : { agentId: line.agentId }),
        requestId: `req_${line.id}`,
        message: {
            id: line.id,
            model: line.model ?? "claude-sonnet-5-5",
            usage: {
                input_tokens: input,
                cache_creation_input_tokens: write,
                cache_read_input_tokens: read,
                output_tokens: output,
                cache_creation: { ephemeral_1h_input_tokens: hour, ephemeral_5m_input_tokens: write - hour },
            },
        },
    });
}

const other = (type: string): string => JSON.stringify({ type, message: { content: "x" } });

/** A machine of its own: a state folder, and a folder of transcripts. */
function world() {
    const root = temporary();
    const state = path.join(root, "state");
    const projects = path.join(root, "claude", "projects", "-work-orders");
    mkdirSync(projects, { recursive: true });
    const transcript = (session = "sess-1") => path.join(projects, `${session}.jsonl`);
    const put = (file: string, lines: string[], end = "\n") => {
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, lines.map((line) => `${line}\n`).join("") + (end === "\n" ? "" : end));
    };
    const env: NodeJS.ProcessEnv = {};
    const options = (write = true, more: Partial<Parameters<typeof syncSession>[2]> = {}) => ({
        stateDir: state,
        table: priceTable(),
        env,
        now: () => new Date("2026-12-14T00:00:00.000Z"),
        write,
        ...more,
    });
    const records = (): TurnRecord[] => {
        const folder = path.join(state, "records");
        if (!existsSync(folder)) return [];
        return readdirSync(folder)
            .sort()
            .flatMap((name) => readFileSync(path.join(folder, name), "utf8").trim().split("\n"))
            .map((line) => JSON.parse(line) as RecordLine)
            .filter((record): record is TurnRecord => record.kind === "turn");
    };
    return { root, state, projects, transcript, put, options, records, env };
}

describe("reading a transcript", () => {
    test("a message written in several lines is one message, from its last line", () => {
        const messages = parseMessages(
            [
                assistant({ id: "m1", output: 5 }),
                other("user"),
                assistant({ id: "m1", output: 232 }),
                assistant({ id: "m2", output: 7 }),
                assistant({ id: "m1", output: 300 }),
            ].join("\n"),
        );
        assert.deepEqual(
            messages.map((message) => [message.id, message.output]),
            [
                ["m1", 300],
                ["m2", 7],
            ],
        );
    });

    test("takes tokens, the model, the time and the session from the line", () => {
        const [message] = parseMessages(
            assistant({
                id: "m1",
                input: 2,
                output: 232,
                read: 11,
                write: 19596,
                hour: 600,
                at: "2026-12-11T06:32:45.443Z",
            }),
        );
        assert.deepEqual(
            { ...message, time: message?.time?.toISOString() },
            {
                id: "m1",
                model: "claude-sonnet-5-5",
                time: "2026-12-11T06:32:45.443Z",
                session: "sess-1",
                input: 2,
                output: 232,
                cacheRead: 11,
                cacheWrite: 19596,
                cacheWrite1h: 600,
                sidechain: false,
                agentId: undefined,
            },
        );
    });

    test("leaves out Claude Code's own notes, lines with no usage and messages that used nothing", () => {
        const synthetic = JSON.parse(assistant({ id: "m1" }));
        synthetic.message.model = "<synthetic>";
        const bare = JSON.parse(assistant({ id: "m2" }));
        delete bare.message.usage;
        const zero = assistant({ id: "m3", input: 0, output: 0 });
        assert.deepEqual(
            parseMessages(
                [JSON.stringify(synthetic), JSON.stringify(bare), zero, other("user"), "not json {"].join("\n"),
            ),
            [],
        );
    });

    test("takes an id from the request, else the line, and counts a line of text that only looks like one as nothing", () => {
        const noId = JSON.parse(assistant({ id: "x" }));
        delete noId.message.id;
        assert.equal(parseMessages(JSON.stringify(noId))[0]?.id, "req_x");
        delete noId.requestId;
        noId.uuid = "uuid-1";
        assert.equal(parseMessages(JSON.stringify(noId))[0]?.id, "uuid-1");
        const quoted = JSON.stringify({
            type: "user",
            message: { content: '"assistant" "usage" {"type":"assistant"}' },
        });
        assert.deepEqual(parseMessages(quoted), []);
    });

    test("a cache write with no total counts both lifetimes, and the 1-hour part is never more than the write", () => {
        const line = JSON.parse(assistant({ id: "m1" }));
        line.message.usage = {
            input_tokens: 1,
            output_tokens: 1,
            cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 5 },
        };
        assert.deepEqual(
            parseMessages(JSON.stringify(line)).map((m) => [m.cacheWrite, m.cacheWrite1h]),
            [[15, 5]],
        );
        const wrong = JSON.parse(assistant({ id: "m2", write: 10 }));
        wrong.message.usage.cache_creation.ephemeral_1h_input_tokens = 99;
        assert.equal(parseMessages(JSON.stringify(wrong))[0]?.cacheWrite1h, 10);
    });

    test("a subagent's line says so", () => {
        const [message] = parseMessages(assistant({ id: "m1", sidechain: true, agentId: "a1b2" }));
        assert.equal(message?.sidechain, true);
        assert.equal(message?.agentId, "a1b2");
    });
});

describe("reading from where the last read stopped", () => {
    test("a line still being written is not passed, and is read whole next time", () => {
        const { transcript, put } = world();
        const file = transcript();
        const whole = assistant({ id: "m1" });
        const half = assistant({ id: "m2" });
        put(file, [whole], half.slice(0, 40));
        const first = readTranscript(file, 0, 1 << 20);
        assert.deepEqual(
            first.messages.map((m) => m.id),
            ["m1"],
        );
        assert.equal(first.end, Buffer.byteLength(whole) + 1);
        appendFileSync(file, `${half.slice(40)}\n`);
        const second = readTranscript(file, first.end, 1 << 20);
        assert.deepEqual(
            second.messages.map((m) => m.id),
            ["m2"],
        );
        assert.equal(second.end, readFileSync(file).length);
        assert.deepEqual(readTranscript(file, second.end, 1 << 20), { messages: [], end: second.end });
    });

    test("a file that is shorter than the offset was written again, and is read from its start", () => {
        const { transcript, put } = world();
        put(transcript(), [assistant({ id: "m1" })]);
        assert.equal(readTranscript(transcript(), 99_999, 1 << 20).messages.length, 1);
    });

    test("reads at most the size it was given, and stops at a whole line", () => {
        const { transcript, put } = world();
        const lines = [assistant({ id: "m1" }), assistant({ id: "m2" }), assistant({ id: "m3" })];
        put(transcript(), lines);
        const size = Buffer.byteLength(lines[0] ?? "") + 1;
        const first = readTranscript(transcript(), 0, size * 2 - 5);
        assert.deepEqual(
            first.messages.map((m) => m.id),
            ["m1"],
        );
        assert.equal(first.end, size);
        assert.deepEqual(
            readTranscript(transcript(), first.end, 1 << 20).messages.map((m) => m.id),
            ["m2", "m3"],
        );
    });

    test("a line longer than a whole read is passed, not waited for for ever", () => {
        const { transcript, put } = world();
        put(transcript(), ["x".repeat(500)]);
        const read = readTranscript(transcript(), 0, 100);
        assert.deepEqual(read, { messages: [], end: 100 });
    });

    test("throws for a file that is not there", () => {
        assert.throws(() => readTranscript(path.join(temporary(), "none.jsonl"), 0, 100));
    });
});

describe("recording a session", () => {
    test("writes one turn line for each message, on the day of the message, priced from the table", () => {
        const w = world();
        w.put(w.transcript(), [
            assistant({ id: "m1", at: "2026-11-30T23:59:59.000Z", input: 1_000_000, output: 0 }),
            assistant({ id: "m1", at: "2026-11-30T23:59:59.500Z", input: 1_000_000, output: 0 }),
            assistant({
                id: "m2",
                at: "2026-12-01T00:00:01.000Z",
                input: 0,
                output: 1_000_000,
                write: 1_000_000,
                hour: 1_000_000,
            }),
            assistant({
                id: "m3",
                at: "2026-12-01T00:00:02.000Z",
                model: "us.anthropic.claude-opus-5-5-v1:0",
                read: 1_000_000,
                input: 0,
                output: 0,
            }),
        ]);
        const written = syncSession("sess-1", [{ file: w.transcript() }], w.options());
        assert.equal(written?.length, 3);
        assert.deepEqual(readdirSync(path.join(w.state, "records")).sort(), ["2026-11-30.jsonl", "2026-12-01.jsonl"]);
        const turns = w.records();
        assert.deepEqual(
            turns.map((t) => [t.time, t.messageId, t.agent, t.session, t.costFrom, t.cost]),
            [
                // The message's last line gives its time.
                ["2026-11-30T23:59:59.500Z", "m1", "claude-code", "sess-1", "prices", 2],
                // 1,000,000 output at 10 and 1,000,000 written with the 1-hour lifetime at 4.
                ["2026-12-01T00:00:01.000Z", "m2", "claude-code", "sess-1", "prices", 14],
                ["2026-12-01T00:00:02.000Z", "m3", "claude-code", "sess-1", "prices", 0.2],
            ],
        );
        assert.equal(turns[1]?.cacheWrite, 1_000_000);
        assert.equal(turns[1]?.cacheWrite1h, 1_000_000);
        assert.equal("cacheWrite1h" in (turns[0] ?? {}), false);
        assert.equal(turns[2]?.model, "us.anthropic.claude-opus-5-5-v1:0");
    });

    test("reads the rest only: a second read of the same transcript adds nothing, new lines add theirs", () => {
        const w = world();
        w.put(w.transcript(), [assistant({ id: "m1" })]);
        assert.equal(syncSession("sess-1", [{ file: w.transcript() }], w.options())?.length, 1);
        assert.equal(syncSession("sess-1", [{ file: w.transcript() }], w.options())?.length, 0);
        appendFileSync(w.transcript(), `${assistant({ id: "m2" })}\n`);
        assert.equal(syncSession("sess-1", [{ file: w.transcript() }], w.options())?.length, 1);
        assert.deepEqual(
            w.records().map((t) => t.messageId),
            ["m1", "m2"],
        );
    });

    test("counts a message once even when the transcript is read from the start again", () => {
        const w = world();
        w.put(w.transcript(), [assistant({ id: "m1" }), assistant({ id: "m2" })]);
        syncSession("sess-1", [{ file: w.transcript() }], w.options());
        // The offsets are lost (a file that was written again), but the ids are kept.
        const stateFile = path.join(w.state, "usage", "claude-code", "sess-1.json");
        const state = JSON.parse(readFileSync(stateFile, "utf8"));
        state.files = {};
        writeFileSync(stateFile, JSON.stringify(state));
        assert.equal(syncSession("sess-1", [{ file: w.transcript() }], w.options())?.length, 0);
        assert.equal(w.records().length, 2);
    });

    test("a line half written is counted once it is whole, and not before", () => {
        const w = world();
        const half = assistant({ id: "m2" });
        w.put(w.transcript(), [assistant({ id: "m1" })], half.slice(0, 50));
        assert.equal(syncSession("sess-1", [{ file: w.transcript() }], w.options())?.length, 1);
        appendFileSync(w.transcript(), `${half.slice(50)}\n`);
        assert.equal(syncSession("sess-1", [{ file: w.transcript() }], w.options())?.length, 1);
        assert.deepEqual(
            w.records().map((t) => t.messageId),
            ["m1", "m2"],
        );
    });

    test("a dry run counts but writes no record and no state, so the real one still finds everything", () => {
        const w = world();
        w.put(w.transcript(), [assistant({ id: "m1" }), assistant({ id: "m2" })]);
        assert.equal(syncSession("sess-1", [{ file: w.transcript() }], w.options(false))?.length, 2);
        assert.equal(existsSync(w.state), false);
        assert.equal(syncSession("sess-1", [{ file: w.transcript() }], w.options(true))?.length, 2);
    });

    test("a model with no price is recorded as unpriced, with cost 0", () => {
        const w = world();
        w.put(w.transcript(), [assistant({ id: "m1", model: "acme-model-1" })]);
        syncSession("sess-1", [{ file: w.transcript() }], w.options());
        const [turn] = w.records();
        assert.equal(turn?.priced, false);
        assert.equal(turn?.cost, 0);
        assert.equal(turn?.costFrom, "prices");
    });

    test("a person's price in the table is used", () => {
        const w = world();
        w.put(w.transcript(), [assistant({ id: "m1", model: "acme-model-1", input: 1_000_000, output: 0 })]);
        const table = priceTable({ "acme-model-1": { input: 3, output: 6 } });
        syncSession("sess-1", [{ file: w.transcript() }], w.options(true, { table }));
        assert.equal(w.records()[0]?.cost, 3);
        assert.equal(w.records()[0]?.priced, undefined);
    });

    test("messages before the since time are passed over, and not counted later", () => {
        const w = world();
        w.put(w.transcript(), [
            assistant({ id: "old", at: "2026-11-30T23:59:59.000Z" }),
            assistant({ id: "new", at: "2026-12-01T00:00:00.000Z" }),
        ]);
        const since = new Date("2026-12-01T00:00:00.000Z");
        assert.deepEqual(
            syncSession("sess-1", [{ file: w.transcript() }], w.options(true, { since }))?.map((t) => t.messageId),
            ["new"],
        );
        assert.equal(syncSession("sess-1", [{ file: w.transcript() }], w.options())?.length, 0);
    });

    test("a subagent's messages carry its name: the line's, else the source's, else sidechain", () => {
        const w = world();
        const main = w.transcript();
        w.put(main, [assistant({ id: "m1" }), assistant({ id: "m2", sidechain: true })]);
        const sub = path.join(path.dirname(main), "sess-1", "subagents", "agent-a1.jsonl");
        w.put(sub, [assistant({ id: "m3", sidechain: true, agentId: "a1" }), assistant({ id: "m4", sidechain: true })]);
        const found = syncSession("sess-1", [{ file: main }, { file: sub, subagent: "Explore" }], w.options());
        assert.deepEqual(
            found?.map((t) => [t.messageId, t.subagent]),
            [
                ["m1", undefined],
                ["m2", "sidechain"],
                ["m3", "a1"],
                ["m4", "Explore"],
            ],
        );
    });

    test("finds the subagents' transcripts beside a session's own, and the sessions under a projects folder", () => {
        const w = world();
        const main = w.transcript();
        w.put(main, [assistant({ id: "m1" })]);
        const sub = path.join(path.dirname(main), "sess-1", "subagents", "agent-a1.jsonl");
        w.put(sub, [assistant({ id: "m2", sidechain: true })]);
        w.put(w.transcript("sess-2"), [assistant({ id: "m3", session: "sess-2" })]);
        assert.deepEqual(subagentTranscripts(main), [{ file: sub, subagent: "agent-a1" }]);
        const sessions = projectTranscripts(path.join(w.root, "claude", "projects"));
        assert.deepEqual(
            sessions.map((s) => [s.session, s.sources.map((source) => path.basename(source.file)).sort()]),
            [
                ["sess-1", ["agent-a1.jsonl", "sess-1.jsonl"]],
                ["sess-2", ["sess-2.jsonl"]],
            ],
        );
    });

    test("a state file that cannot be read stops the session's counting rather than counting it all again", () => {
        const w = world();
        w.put(w.transcript(), [assistant({ id: "m1" })]);
        syncSession("sess-1", [{ file: w.transcript() }], w.options());
        writeFileSync(path.join(w.state, "usage", "claude-code", "sess-1.json"), "{ not json");
        assert.equal(syncSession("sess-1", [{ file: w.transcript() }], w.options()), undefined);
        assert.equal(w.records().length, 1);
    });

    test("a session id that is not a safe file name stays inside the state folder", () => {
        const w = world();
        w.put(w.transcript(), [assistant({ id: "m1" })]);
        syncSession("../../escape", [{ file: w.transcript() }], w.options());
        assert.deepEqual(
            readdirSync(path.join(w.state, "usage", "claude-code")).filter((name) => name.endsWith(".json")),
            [".._.._escape.json".replace(/^\.+/, "_")],
        );
    });

    test("the state is small: it remembers a bounded number of ids", () => {
        const w = world();
        const many = Array.from({ length: 2100 }, (_, index) => assistant({ id: `m${index}` }));
        w.put(w.transcript(), many);
        syncSession("sess-1", [{ file: w.transcript() }], w.options());
        const state = JSON.parse(readFileSync(path.join(w.state, "usage", "claude-code", "sess-1.json"), "utf8"));
        assert.equal(state.ids.length, 2000);
        assert.equal(state.ids.at(-1), "m2099");
    });

    test("a run the daemon started keeps its run id and ticket on each line", () => {
        const w = world();
        w.put(w.transcript(), [assistant({ id: "m1" })]);
        const env = { JIG_RUN_ID: "0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e", JIG_TICKET: "orders-12" };
        syncSession("sess-1", [{ file: w.transcript() }], w.options(true, { env }));
        assert.deepEqual([w.records()[0]?.runId, w.records()[0]?.ticket], [env.JIG_RUN_ID, "ORDERS-12"]);
    });
});

describe("the hook events that record usage", () => {
    function hookWorld() {
        const w = world();
        const home = path.join(w.root, "home");
        mkdirSync(home, { recursive: true });
        const env: NodeJS.ProcessEnv = {
            PATH: process.env.PATH,
            HOME: home,
            XDG_CONFIG_HOME: path.join(home, ".config"),
            JIG_STATE_DIR: w.state,
        };
        const send = (payload: Record<string, unknown>) =>
            handleHook(JSON.stringify({ session_id: "sess-1", cwd: w.root, ...payload }), {
                env,
                home,
                now: () => new Date("2026-12-14T00:00:00.000Z"),
            });
        return { ...w, home, send };
    }

    test("Stop, SubagentStop and SessionEnd record the messages and answer with nothing at all", () => {
        const w = hookWorld();
        const main = w.transcript();
        w.put(main, [assistant({ id: "m1" })]);
        const sub = path.join(path.dirname(main), "sess-1", "subagents", "agent-a1.jsonl");
        w.put(sub, [assistant({ id: "m2", sidechain: true, agentId: "a1" })]);
        for (const event of ["Stop", "SessionEnd"]) {
            assert.deepEqual(w.send({ hook_event_name: event, transcript_path: main }), { exitCode: 0 }, event);
        }
        assert.deepEqual(
            w.records().map((t) => [t.messageId, t.subagent]),
            [
                ["m1", undefined],
                ["m2", "a1"],
            ],
        );
        // A subagent that ends reads its own transcript, and what was read already is not read again.
        w.put(sub, [assistant({ id: "m2", sidechain: true, agentId: "a1" }), assistant({ id: "m3", sidechain: true })]);
        const result = w.send({
            hook_event_name: "SubagentStop",
            transcript_path: main,
            agent_transcript_path: sub,
            agent_type: "Explore",
        });
        assert.deepEqual(result, { exitCode: 0 });
        assert.deepEqual(
            w.records().map((t) => [t.messageId, t.subagent]),
            [
                ["m1", undefined],
                ["m2", "a1"],
                ["m3", "Explore"],
            ],
        );
    });

    test("a SubagentStop with no transcript of its own reads the subagents folder", () => {
        const w = hookWorld();
        const main = w.transcript();
        w.put(main, [assistant({ id: "m1" })]);
        w.put(path.join(path.dirname(main), "sess-1", "subagents", "agent-a1.jsonl"), [
            assistant({ id: "m2", sidechain: true }),
        ]);
        assert.deepEqual(w.send({ hook_event_name: "SubagentStop", transcript_path: main }), { exitCode: 0 });
        assert.deepEqual(
            w.records().map((t) => t.messageId),
            ["m2"],
        );
    });

    test("never answers, whatever the input: no transcript, a missing file, a folder, garbage, a relative path", () => {
        const w = hookWorld();
        const garbage = w.transcript("garbage");
        w.put(garbage, ["{{{{", "\u0000\u0001", assistant({ id: "m1" }).slice(0, 30)]);
        const folder = path.join(w.projects, "a-folder.jsonl");
        mkdirSync(folder);
        const inputs: Array<Record<string, unknown>> = [
            {},
            { transcript_path: 42 },
            { transcript_path: path.join(w.projects, "missing.jsonl") },
            { transcript_path: folder },
            { transcript_path: garbage },
            { transcript_path: "relative/path.jsonl" },
            { transcript_path: "/etc/passwd" },
            { transcript_path: garbage, session_id: "" },
            { transcript_path: garbage, session_id: 7 },
            { transcript_path: garbage, agent_transcript_path: folder },
        ];
        for (const event of ["Stop", "SubagentStop", "SessionEnd"]) {
            for (const input of inputs) {
                assert.deepEqual(
                    w.send({ hook_event_name: event, ...input }),
                    { exitCode: 0 },
                    `${event} ${JSON.stringify(input)}`,
                );
            }
        }
        assert.deepEqual(w.records(), []);
    });

    test("never answers when the state folder cannot be written", () => {
        const w = hookWorld();
        w.put(w.transcript(), [assistant({ id: "m1" })]);
        // The state folder is a file, so nothing can be created in it.
        writeFileSync(w.state, "in the way");
        assert.deepEqual(w.send({ hook_event_name: "Stop", transcript_path: w.transcript() }), { exitCode: 0 });
    });

    test("prices from the person's jig.json, and keeps the defaults when it cannot be read", () => {
        const w = hookWorld();
        const config = path.join(w.home, ".config", "jig", "jig.json");
        mkdirSync(path.dirname(config), { recursive: true });
        writeFileSync(config, JSON.stringify({ usage: { prices: { "acme-model-1": { input: 4, output: 8 } } } }));
        w.put(w.transcript(), [assistant({ id: "m1", model: "acme-model-1", input: 1_000_000, output: 0 })]);
        w.send({ hook_event_name: "Stop", transcript_path: w.transcript() });
        assert.equal(w.records()[0]?.cost, 4);
        writeFileSync(config, "{ nope");
        w.put(w.transcript("sess-2"), [assistant({ id: "m2", session: "sess-2", input: 1_000_000, output: 0 })]);
        w.send({ hook_event_name: "Stop", session_id: "sess-2", transcript_path: w.transcript("sess-2") });
        assert.equal(w.records()[1]?.cost, 2);
    });

    test("is not the PreToolUse hook: a tool call is still judged, and unreadable input still blocks", () => {
        const w = hookWorld();
        const blocked = w.send({
            hook_event_name: "PreToolUse",
            tool_name: "Bash",
            tool_input: { command: "gh pr merge 5" },
        });
        assert.match(blocked.stdout ?? "", /"permissionDecision":"deny"/);
        const garbage = handleHook("not json", { env: {}, home: w.home });
        assert.match(garbage.stdout ?? "", /"permissionDecision":"deny"/);
    });
});
