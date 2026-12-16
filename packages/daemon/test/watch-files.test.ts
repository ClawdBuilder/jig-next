// The watches on disk: what the light reader takes and what it passes over, the order a change is written in, the caps of the
// events, the tidy-up, and what each entry point loads.
import assert from "node:assert/strict";
import {
    appendFileSync,
    chmodSync,
    existsSync,
    mkdirSync,
    readFileSync,
    renameSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import type { WatchRecord } from "@clawdbuilder/jig-protocol";
import { importsOf } from "../../../scripts/imports.mjs";
import { cleanupWatches } from "../src/maintenance.ts";
import { MAX_EVENTS, WatchStore } from "../src/watch-store.ts";
import {
    parseWatchRecord,
    readWatchEvents,
    readWatchRecord,
    readWatchRecords,
    readWatchState,
    watchFiles,
    watchInfo,
} from "../src/watches-files.ts";
import { LineReader } from "../src/wire.ts";
import { stateFolder } from "./support.ts";

const ID = "0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e";
const other = (n: number): string => `${n}${ID.slice(1)}`;
const at = "2026-12-11T12:00:00.000Z";
const record: WatchRecord = {
    version: 1,
    id: ID,
    kind: "ops-ci",
    plugin: "ops",
    tool: "ci",
    environment: "dev",
    title: "orders-api #12",
    status: "open",
    startedAt: at,
    updatedAt: at,
    timeoutAt: "2026-12-11T13:00:00.000Z",
    polls: 0,
    errors: 0,
    intervalMs: 30_000,
    spec: { service: "orders-api" },
    ticket: "ABC-1",
};
const ended = (id: string, endedAt: string): WatchRecord => ({
    ...record,
    id,
    status: "done",
    endedAt,
    result: { outcome: "passed", summary: "passed" },
});

describe("the reader", () => {
    test("takes a record field by field: unknown fields go, a wrong one refuses it", () => {
        assert.deepEqual(parseWatchRecord({ ...record, extra: 1 }), record);
        for (const wrong of [
            { version: 2 },
            { id: "../x" },
            { status: "waiting" },
            { status: "paused" },
            { status: "done" },
            { ticket: "../x" },
            { runId: "1" },
            { timeoutAt: "soon" },
            { title: "two\nlines" },
            { polls: -1 },
            { spec: undefined },
            { paused: { at, code: "tired", reason: "x" } },
            { result: { outcome: "fine", summary: "x" } },
            { result: { outcome: "passed", summary: "x", links: ["a\nb"] } },
        ]) {
            assert.equal(parseWatchRecord({ ...record, ...wrong }), undefined, JSON.stringify(wrong));
        }
        const woken = {
            ...record,
            status: "done",
            endedAt: at,
            result: { outcome: "passed", summary: "x" },
            wake: { at, status: "woken", runId: ID },
        };
        assert.deepEqual(parseWatchRecord(woken)?.wake, { at, status: "woken", runId: ID });
        for (const wrongWake of [
            { at, status: "tired" },
            { at, status: "skipped", reason: "Bad Code" },
            { at, status: "woken", runId: "1" },
            { at, status: "skipped", extra: true },
        ]) {
            assert.equal(parseWatchRecord({ ...record, wake: wrongWake }), undefined, JSON.stringify(wrongWake));
        }
        const info = watchInfo({ ...record, stallAt: at, stalled: false });
        for (const own of ["spec", "version", "intervalMs", "stallAt", "stalled"])
            assert.equal(own in info, false, own);
        assert.deepEqual(watchInfo(parseWatchRecord(woken) as WatchRecord).wake, { at, status: "woken", runId: ID });
    });

    test("passes over links, files of others, and names that are no watch", () => {
        const dir = stateFolder();
        const store = new WatchStore(dir);
        store.create(record, { at, type: "started" });
        assert.deepEqual(readWatchRecord(dir, ID), record);
        assert.equal(readWatchRecords(dir).length, 1);
        const watches = path.join(dir, "watches");
        writeFileSync(path.join(watches, "notes.txt"), "x");
        mkdirSync(path.join(watches, "not-a-watch"));
        symlinkSync(path.join(watches, ID), path.join(watches, other(1)));
        assert.equal(readWatchRecords(dir).length, 1);
        // A record that says it is another watch's, one others may read, and one that is a link.
        mkdirSync(path.join(watches, other(2)), { mode: 0o700 });
        writeFileSync(path.join(watches, other(2), "watch.json"), JSON.stringify(record), { mode: 0o600 });
        assert.equal(readWatchRecords(dir).length, 1);
        const { record: file } = watchFiles(dir, ID);
        chmodSync(file, 0o644);
        assert.equal(readWatchRecord(dir, ID), undefined);
        chmodSync(file, 0o600);
        renameSync(file, `${file}.real`);
        symlinkSync(`${file}.real`, file);
        assert.equal(readWatchRecord(dir, ID), undefined);
    });
});

describe("the store", () => {
    test("writes the events, then the state, then the record: a crash in between loses no update", () => {
        const dir = stateFolder();
        const store = new WatchStore(dir);
        store.create(record, { at, type: "started" });
        const files = watchFiles(dir, ID);
        // A folder where the state should go: the write of the state fails after the events were added.
        mkdirSync(files.state);
        const update = { at, type: "update", update: { summary: "news" } } as const;
        assert.throws(() => store.save({ ...record, polls: 1 }, { events: [update], state: '{"at":1}' }));
        assert.deepEqual(
            readWatchEvents(dir, ID).map((event) => event.type),
            ["started", "update"],
        );
        assert.equal(readWatchRecord(dir, ID)?.polls, 0);
        assert.equal(readWatchState(dir, ID), undefined);
    });

    test("keeps the first event and the newest ones past the cap, and a line a crash cut spoils no other", () => {
        const dir = stateFolder();
        const store = new WatchStore(dir);
        store.create(record, { at, type: "started" });
        const files = watchFiles(dir, ID);
        appendFileSync(files.events, '{"at":"2026-');
        const later = new WatchStore(dir);
        const error = (errors: number) => ({ at, type: "error", message: "no", errors }) as const;
        for (let n = 0; n < MAX_EVENTS + 50; n++) later.save(record, { events: [error(n)] });
        const events = readWatchEvents(dir, ID);
        assert.ok(events.length <= MAX_EVENTS && events.length > MAX_EVENTS / 2, String(events.length));
        assert.equal(events[0]?.type, "started");
        assert.equal((events.at(-1) as { errors: number }).errors, MAX_EVENTS + 49);
        assert.ok(readFileSync(files.events, "utf8").split("\n").length - 1 <= MAX_EVENTS);
    });
});

describe("the tidy-up of watches", () => {
    test("deletes those that ended past their days, never an open or a paused one, nor what it cannot read", () => {
        const dir = stateFolder();
        const store = new WatchStore(dir);
        const now = Date.parse(at);
        const days = (n: number): string => new Date(now - n * 86_400_000).toISOString();
        const put = (one: WatchRecord) => store.create(one, { at, type: "started" });
        put(ended(other(1), days(15)));
        put(ended(other(2), days(13)));
        put({ ...record, id: other(3), startedAt: days(90) });
        put({ ...record, id: other(4), status: "paused", paused: { at: days(90), code: "locked", reason: "x" } });
        const folder = (n: number): string => watchFiles(dir, other(n)).dir;
        // One whose daemon went away before its record was written, one of a later version, and a link.
        for (const n of [5, 6]) mkdirSync(folder(n), { mode: 0o700 });
        writeFileSync(path.join(folder(6), "watch.json"), '{"version":9}', { mode: 0o600 });
        const old = now / 1000 - 90 * 86_400;
        for (const n of [5, 6]) utimesSync(folder(n), old, old);
        symlinkSync(folder(2), path.join(dir, "watches", other(7)));
        assert.equal(cleanupWatches(dir, 14, now, new Set()), 2);
        assert.deepEqual(
            [1, 2, 3, 4, 5, 6, 7].filter((n) => existsSync(folder(n))),
            [2, 3, 4, 6, 7],
        );
        assert.equal(cleanupWatches(dir, 1, now, new Set([other(2)])), 0, "one its keeper still holds stays");
    });
});

describe("lines", () => {
    test("a character that two chunks share stays whole, and a line over the cap is refused however it comes", () => {
        const bytes = Buffer.from("é1\né2\nrest");
        const reader = new LineReader(8);
        const lines = [...bytes].flatMap((byte) => reader.push(Buffer.from([byte])));
        assert.deepEqual(lines, ["é1", "é2"]);
        assert.throws(() => new LineReader(4).push("12345\n"), RangeError);
        assert.throws(() => new LineReader(4).push("12345"), RangeError);
    });
});

const SRC = path.join(import.meta.dirname, "..", "src");

/** What a source file loads at run time: files of its own package, followed, and everything else by name. */
function closure(entry: string): { files: string[]; others: string[] } {
    const files = new Set<string>();
    const others = new Set<string>();
    const visit = (file: string): void => {
        if (files.has(file)) return;
        files.add(file);
        const text = readFileSync(path.join(SRC, file), "utf8");
        for (const { specifier, typeOnly } of importsOf(text) as { specifier: string; typeOnly: boolean }[]) {
            if (typeOnly) continue;
            if (specifier.startsWith("./")) visit(specifier.slice(2));
            else others.add(specifier);
        }
    };
    visit(entry);
    return { files: [...files].sort(), others: [...others].sort() };
}

describe("what the light entry points load", () => {
    test("the reader of watches: files and the protocol, so no program and no socket", () => {
        assert.deepEqual(closure("watches-files.ts"), {
            files: ["config.ts", "files.ts", "runs-files.ts", "watches-files.ts"],
            others: ["@clawdbuilder/jig-protocol", "node:fs", "node:path"],
        });
    });

    test("what a gateway loads to reach the daemon: its client and readers, with no HTTP, no page and no server", () => {
        assert.deepEqual(closure("watch-client.ts"), {
            files: [
                "client.ts",
                "config.ts",
                "files.ts",
                "runs-files.ts",
                "watch-client.ts",
                "watches-files.ts",
                "wire.ts",
            ],
            others: ["@clawdbuilder/jig-protocol", "node:fs", "node:net", "node:path"],
        });
    });
});
