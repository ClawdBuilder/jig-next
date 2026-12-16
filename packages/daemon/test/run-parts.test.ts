// The parts of a run that need no agent: reading a process's identity, building an agent's environment, reading output
// line by line, checking a record, and tidying what ended runs wrote.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { cleanupRunStreams } from "../src/maintenance.ts";
import { readProcessIdentity, sameProcess, statFields } from "../src/process-identity.ts";
import { buildRunEnv } from "../src/run-env.ts";
import type { RunEnvInput } from "../src/run-env.ts";
import { reasonCode } from "../src/run-outcome.ts";
import { StreamTail } from "../src/run-stream.ts";
import { parseRunRecord } from "../src/runs-files.ts";
import { importsOf } from "../../../scripts/imports.mjs";
import { stateFolder } from "./support.ts";

const RUN = "0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e";

describe("a process's identity", () => {
    test("the start time is field 22, counted after the last parenthesis of the command name", () => {
        const fields = Array.from({ length: 50 }, (_, n) => String(n + 3));
        fields[0] = "S";
        assert.deepEqual(statFields(`42 (a) b (c)) ${fields.join(" ")}`), { state: "S", startTime: "22" });
        assert.equal(statFields("42 no parenthesis"), undefined);
    });

    test("this process is itself, and a recorded identity that could not be read matches nothing", {
        skip: process.platform !== "linux" && process.platform !== "darwin",
    }, () => {
        const me = readProcessIdentity(process.pid);
        assert.ok(me !== undefined);
        assert.equal(sameProcess(me, readProcessIdentity(process.pid)), true);
        assert.equal(sameProcess({ ...me, startTime: "1" }, me), false);
        assert.equal(sameProcess({ ...me, startTime: "" }, { ...me, startTime: "" }), false);
        assert.equal(readProcessIdentity(0), undefined);
    });
});

describe("an agent's environment", () => {
    const base: RunEnvInput = {
        env: {
            HOME: "/home/dev",
            PATH: "/usr/bin:/repo/bin:relative:/start/x",
            TMPDIR: "/repo/tmp",
            SHELL: "/bin/zsh",
        },
        startCwd: "/start",
        repo: "/repo",
        stateDir: "/state",
        configDir: "/config",
        runId: RUN,
        ticket: "ABC-1",
        shells: ["/bin/sh"],
    };

    test("keeps nothing inside the repository or the start folder, and an unlisted shell", () => {
        const env = buildRunEnv(base);
        assert.equal(env.PATH, "/usr/bin");
        assert.equal(env.TMPDIR, undefined);
        assert.equal(env.SHELL, undefined);
        assert.equal(buildRunEnv({ ...base, shells: ["/bin/zsh"] }).SHELL, "/bin/zsh");
    });

    test("refuses an addition outside the list, one on two lines, and a relative profile folder", () => {
        assert.throws(() => buildRunEnv({ ...base, additions: { LD_PRELOAD: "/x.so" } }), /may not set LD_PRELOAD/);
        assert.throws(() => buildRunEnv({ ...base, additions: { AWS_REGION: "a\nb" } }), /not one line/);
        assert.throws(() => buildRunEnv({ ...base, additions: { CLAUDE_CONFIG_DIR: "profile" } }), /absolute/);
        assert.equal(buildRunEnv({ ...base, additions: { CLAUDE_CONFIG_DIR: "/p" } }).CLAUDE_CONFIG_DIR, "/p");
    });
});

describe("reading output", () => {
    test("hands on whole lines only, and passes over one past the cap", () => {
        const dir = stateFolder();
        mkdirSync(dir, { recursive: true });
        const file = path.join(dir, "out.jsonl");
        writeFileSync(file, "");
        const tail = new StreamTail(file, 10);
        const seen: string[] = [];
        appendFileSync(file, "one\ntw");
        tail.read((line) => seen.push(line));
        assert.deepEqual(seen, ["one"]);
        appendFileSync(file, "o\n0123456789abc");
        tail.read((line) => seen.push(line));
        appendFileSync(file, "def\nthree\n");
        tail.read((line) => seen.push(line));
        assert.deepEqual(seen, ["one", "two", "three"]);
        assert.equal(tail.skipped, 1);
        tail.close();
        const missing = new StreamTail(path.join(dir, "none"));
        missing.read(() => assert.fail("nothing to read"));
        assert.equal(missing.fileSize(), 0);
    });
});

describe("a run's record and its output", () => {
    const at = "2026-01-02T03:04:05.000Z";
    const good = {
        version: 1,
        runId: RUN,
        agent: "fake",
        ticket: { key: "ABC-1" },
        ticketLock: ":ABC-1",
        repo: "/work/orders-api",
        profile: { configDir: "/home/dev/.claude" },
        status: "running",
        createdAt: at,
        updatedAt: at,
        startedBy: { via: "cli" },
        process: { pid: 42, startTime: "1", bootId: "b" },
        prompt: "never kept",
    };

    test("is read field by field: unknown fields go, a wrong one refuses the record", () => {
        const record = parseRunRecord({ ...good, wake: { watchId: RUN, depth: 1 } });
        assert.equal(record?.runId, RUN);
        assert.deepEqual(record?.wake, { watchId: RUN, depth: 1 });
        assert.equal("prompt" in (record ?? {}), false);
        for (const wrong of [
            { status: "paused" },
            { ticket: { key: "../x" } },
            { repo: "relative" },
            { exitReason: "Not A Code" },
            { profile: { "bad key": "x" } },
            { process: { pid: -1, startTime: "", bootId: "" } },
            { startedBy: { via: "person" } },
            { wake: { watchId: "1", depth: 1 } },
            { wake: { watchId: RUN, depth: 0 } },
            { wake: { watchId: RUN, depth: 1.5 } },
            { wake: { watchId: RUN, depth: 1, extra: true } },
        ]) {
            assert.equal(parseRunRecord({ ...good, ...wrong }), undefined, JSON.stringify(wrong));
        }
        assert.equal(reasonCode("Not Governed: Plugin!"), "not-governed:-plugin-");
    });

    test("what ended runs wrote goes after its days; a going run's never, nor other files", () => {
        const state = stateFolder();
        const dir = path.join(state, "run-streams");
        mkdirSync(dir, { recursive: true });
        const other = "1c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e";
        const old = (Date.now() - 20 * 86_400_000) / 1000;
        for (const name of [`${RUN}.jsonl`, `${RUN}.prompt`, `${other}.jsonl`, "notes.txt"]) {
            writeFileSync(path.join(dir, name), "x");
            utimesSync(path.join(dir, name), old, old);
        }
        writeFileSync(path.join(dir, `${RUN}.summary.json`), "{}");
        assert.equal(cleanupRunStreams(state, 14, Date.now(), new Set([other])), 2);
        assert.deepEqual(readdirSync(dir).sort(), [`${other}.jsonl`, `${RUN}.summary.json`, "notes.txt"].sort());
    });
});

describe("the light reader of runs", () => {
    test("loads only files, paths and the protocol: no program is started and no socket opened by `jig status`", () => {
        const allowed = new Set(["node:fs", "node:path", "@clawdbuilder/jig-protocol", "./files.ts", "./config.ts"]);
        for (const name of ["runs-files.ts", "files.ts", "config.ts"]) {
            const text = readFileSync(path.join(import.meta.dirname, "..", "src", name), "utf8");
            for (const { specifier, typeOnly } of importsOf(text) as { specifier: string; typeOnly: boolean }[]) {
                if (!typeOnly) assert.ok(allowed.has(specifier), `${name} imports ${specifier}`);
            }
        }
    });
});
