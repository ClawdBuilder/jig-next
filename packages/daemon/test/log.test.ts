// The daemon's log: private, capped with one older file, and never holding the token or a boot address's token.
import assert from "node:assert/strict";
import { lstatSync, readFileSync, statSync } from "node:fs";
import { describe, test } from "node:test";
import { daemonPaths } from "../src/files.ts";
import { ensureDaemonDir } from "../src/lock.ts";
import { createDaemonLog, plainLine } from "../src/log.ts";
import { stateFolder } from "./support.ts";

describe("the daemon's log", () => {
    test("the token and a boot address's token never reach it", () => {
        const dir = stateFolder();
        ensureDaemonDir(dir);
        const log = createDaemonLog(dir);
        const token = "T0ken_".repeat(7);
        log.secret(token);
        log.write(`asked with ${token}`);
        log.write("made http://localhost:4321/#t=abcdefABCDEF_-123");
        log.close();
        const text = readFileSync(daemonPaths(dir).log, "utf8");
        assert.doesNotMatch(text, /T0ken_/);
        assert.doesNotMatch(text, /abcdefABCDEF/);
        assert.match(text, /#t=\[REDACTED\]/);
        assert.equal(lstatSync(daemonPaths(dir).log).mode & 0o777, 0o600);
    });

    test("past its cap it moves to daemon.log.1 and starts again", () => {
        const dir = stateFolder();
        ensureDaemonDir(dir);
        const log = createDaemonLog(dir, () => new Date(0), 400);
        for (let line = 0; line < 20; line++) log.write(`line ${line} ${"x".repeat(40)}`);
        log.close();
        const { log: current, oldLog } = daemonPaths(dir);
        assert.ok(statSync(current).size <= 400);
        assert.ok(statSync(oldLog).size <= 400);
        assert.match(readFileSync(current, "utf8"), /line 19 /);
    });

    test("a line is one line, without control characters, and not too long", () => {
        assert.equal(plainLine("a\nb\x1b[31mc"), "a | b [31mc");
        assert.ok(plainLine("y".repeat(10_000)).length <= 4001);
    });
});
