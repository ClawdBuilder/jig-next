// The hourly tidy-up: old spills, approval files no one will read, a gone workbench's presence note. Records stay
// unless their cleanup is turned on.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { DEFAULT_SPILL_DAYS } from "../src/config.ts";
import { runMaintenance } from "../src/maintenance.ts";
import { deadPid, sleeper, stateFolder } from "./support.ts";

const NOW = new Date("2026-12-11T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function put(file: string, value: unknown, ageMs = 0): string {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value), { mode: 0o600 });
    const when = new Date(NOW.getTime() - ageMs);
    utimesSync(file, when, when);
    return file;
}

const settings = (recordDays?: number) => ({
    maintenance: { spillDays: DEFAULT_SPILL_DAYS, ...(recordDays === undefined ? {} : { recordDays }) },
});

describe("the tidy-up", () => {
    test("spill files past their days go (the runtime's and Pi's), newer ones stay, and an emptied session folder goes", () => {
        const dir = stateFolder();
        const old = put(path.join(dir, "spill", "s1", "call_1.txt"), "x", 15 * DAY);
        const kept = put(path.join(dir, "spill", "s2", "call_2.txt"), "x", 13 * DAY);
        const piOld = put(path.join(dir, "spills", "s3", "bash-1.txt"), "x", 20 * DAY);
        const piKept = put(path.join(dir, "spills", "s3", "bash-2.txt"), "x", DAY);
        const report = runMaintenance({ stateDir: dir, settings: settings(), now: () => NOW });
        assert.equal(report.spills, 2);
        assert.equal(existsSync(piOld), false);
        assert.equal(existsSync(piKept), true);
        assert.equal(existsSync(old), false);
        assert.equal(existsSync(path.dirname(old)), false);
        assert.equal(existsSync(kept), true);
    });

    test("questions that expired a while ago or whose gateway is gone go; live ones stay", () => {
        const dir = stateFolder();
        const questions = path.join(dir, "approvals", "questions");
        const gateway = sleeper().pid;
        const question = (expiresIn: number, pid: number) => ({
            version: 1,
            gatewayPid: pid,
            expiresAt: new Date(NOW.getTime() + expiresIn).toISOString(),
        });
        const expired = put(path.join(questions, "a.json"), question(-11 * 60 * 1000, gateway));
        const waiting = put(path.join(questions, "b.json"), question(5 * 60 * 1000, gateway));
        const orphan = put(path.join(questions, "c.json"), question(5 * 60 * 1000, deadPid()), 2 * 60 * 1000);
        const justAsked = put(path.join(questions, "d.json"), question(5 * 60 * 1000, deadPid()), 5 * 1000);
        const report = runMaintenance({ stateDir: dir, settings: settings(), now: () => NOW });
        assert.equal(report.questions, 2);
        assert.equal(existsSync(expired), false);
        assert.equal(existsSync(orphan), false);
        assert.equal(existsSync(waiting), true);
        assert.equal(existsSync(justAsked), true);
    });

    test("an answer goes once its question is gone and it is not new; one still read stays", () => {
        const dir = stateFolder();
        const approvals = path.join(dir, "approvals");
        put(path.join(approvals, "questions", "kept.json"), { gatewayPid: process.pid, expiresAt: NOW.toISOString() });
        const unread = put(path.join(approvals, "answers", "kept.json"), {}, 20 * 60 * 1000);
        const left = put(path.join(approvals, "answers", "gone.json"), {}, 20 * 60 * 1000);
        const fresh = put(path.join(approvals, "answers", "fresh.json"), {}, 60 * 1000);
        const report = runMaintenance({ stateDir: dir, settings: settings(), now: () => NOW });
        assert.equal(report.answers, 1);
        assert.equal(existsSync(left), false);
        assert.equal(existsSync(unread), true);
        assert.equal(existsSync(fresh), true);
    });

    test("a presence note of a gone workbench goes; a live one's and the daemon's own stay", () => {
        const dir = stateFolder();
        const presence = path.join(dir, "approvals", "workbench.json");
        put(presence, { version: 1, pid: deadPid(), origin: "http://localhost:1", startedAt: "" });
        assert.equal(runMaintenance({ stateDir: dir, settings: settings(), now: () => NOW }).presence, 1);
        assert.equal(existsSync(presence), false);
        put(presence, { version: 1, pid: sleeper().pid, origin: "http://localhost:1", startedAt: "" });
        assert.equal(runMaintenance({ stateDir: dir, settings: settings(), now: () => NOW }).presence, 0);
        put(presence, { version: 1, pid: 999_999_999, origin: "http://localhost:1", startedAt: "" });
        const own = runMaintenance({ stateDir: dir, settings: settings(), now: () => NOW, ownPid: 999_999_999 });
        assert.equal(own.presence, 0);
        assert.equal(existsSync(presence), true);
    });

    test("records stay by default, however old; with recordDays the old days go", () => {
        const dir = stateFolder();
        const records = path.join(dir, "records");
        const ancient = put(path.join(records, "2024-01-01.jsonl"), "{}\n", 700 * DAY);
        const recent = put(path.join(records, "2026-12-10.jsonl"), "{}\n", DAY);
        const report = runMaintenance({ stateDir: dir, settings: settings(), now: () => NOW });
        assert.equal(report.records, undefined);
        assert.equal(existsSync(ancient), true);
        const opted = runMaintenance({ stateDir: dir, settings: settings(30), now: () => NOW });
        assert.equal(opted.records, 1);
        assert.equal(existsSync(ancient), false);
        assert.equal(existsSync(recent), true);
    });

    test("nothing to tidy is no problem", () => {
        const report = runMaintenance({ stateDir: stateFolder(), settings: settings(), now: () => NOW });
        assert.deepEqual(report, {
            at: NOW.toISOString(),
            spills: 0,
            questions: 0,
            answers: 0,
            presence: 0,
            streams: 0,
            watches: 0,
            problems: [],
        });
    });
});
