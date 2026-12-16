// The `daemon` section of jig.json: its three settings, their defaults, and every other key refused.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
    DEFAULT_NOTIFICATION_SETTINGS,
    DEFAULT_RUN_SETTINGS,
    DEFAULT_SPILL_DAYS,
    DEFAULT_WATCH_SETTINGS,
    notificationSettingsOf,
    parseDaemonSection,
    runSettingsOf,
    watchSettingsOf,
} from "../src/config.ts";

describe("the daemon section", () => {
    test("left out, the port is the system's pick, spills keep 14 days and records are never deleted", () => {
        for (const raw of [undefined, null, {}]) {
            const { settings, problems } = parseDaemonSection(raw);
            assert.deepEqual(problems, []);
            assert.deepEqual(settings, { maintenance: { spillDays: DEFAULT_SPILL_DAYS } });
            assert.equal(DEFAULT_SPILL_DAYS, 14);
        }
    });

    test("each setting is taken", () => {
        const { settings, problems } = parseDaemonSection({
            port: 4800,
            maintenance: { spillDays: 3, recordDays: 180 },
        });
        assert.deepEqual(problems, []);
        assert.deepEqual(settings, { port: 4800, maintenance: { spillDays: 3, recordDays: 180 } });
        assert.equal(parseDaemonSection({ port: 0 }).settings.port, undefined);
    });

    test("wrong values and unknown keys are problems, which never quote a value", () => {
        const { problems } = parseDaemonSection({
            port: 70_000,
            host: "0.0.0.0",
            maintenance: { spillDays: 0, recordDays: 1.5, keepSecrets: "hunter2" },
        });
        assert.deepEqual(problems, [
            'daemon: "host" is not a setting of the daemon (port, maintenance, runs, watches, notifications)',
            "daemon.port must be a whole number from 0 to 65535",
            'daemon.maintenance: "keepSecrets" is not a setting of the daemon (spillDays, recordDays)',
            "daemon.maintenance.spillDays must be a whole number of days from 1 to 3650",
            "daemon.maintenance.recordDays must be a whole number of days from 1 to 3650",
        ]);
        assert.ok(problems.every((problem) => !problem.includes("hunter2") && !problem.includes("0.0.0.0")));
        assert.deepEqual(parseDaemonSection("on").problems, ["daemon must be an object"]);
        assert.deepEqual(parseDaemonSection({ maintenance: [] }).problems, ["daemon.maintenance must be an object"]);
    });

    test("runs: one at a time, 512 MiB of output and 14 days of it unless set, within their bounds", () => {
        assert.deepEqual(runSettingsOf(parseDaemonSection({}).settings), {
            maxConcurrent: 1,
            streamCapMiB: 512,
            streamDays: 14,
        });
        assert.deepEqual(DEFAULT_RUN_SETTINGS, { maxConcurrent: 1, streamCapMiB: 512, streamDays: 14 });
        const set = parseDaemonSection({ runs: { maxConcurrent: 2, streamCapMiB: 64, streamDays: 3 } });
        assert.deepEqual(set.problems, []);
        assert.deepEqual(set.settings.runs, { maxConcurrent: 2, streamCapMiB: 64, streamDays: 3 });
        const wrong = parseDaemonSection({
            runs: { maxConcurrent: 9, streamCapMiB: 0, streamDays: 1.5, parallel: true },
        });
        assert.deepEqual(wrong.problems, [
            'daemon.runs: "parallel" is not a setting of the daemon (maxConcurrent, streamCapMiB, streamDays)',
            "daemon.runs.maxConcurrent must be a whole number from 1 to 8",
            "daemon.runs.streamCapMiB must be a whole number of MiB from 1 to 4096",
            "daemon.runs.streamDays must be a whole number of days from 1 to 3650",
        ]);
        assert.deepEqual(wrong.settings.runs, DEFAULT_RUN_SETTINGS);
        assert.deepEqual(parseDaemonSection({ runs: 2 }).problems, ["daemon.runs must be an object"]);
    });

    test("watches: 16 kept, 8 for a ticket, 4 polled at once and 14 days unless set, within their bounds", () => {
        assert.deepEqual(watchSettingsOf(parseDaemonSection({}).settings), {
            maxActive: 16,
            maxPerTicket: 8,
            maxConcurrentPolls: 4,
            retentionDays: 14,
            wake: { enabled: false, on: ["passed", "failed", "timed-out"], maxDepth: 3 },
        });
        const set = parseDaemonSection({ watches: { maxActive: 2, retentionDays: 3 } });
        assert.deepEqual(set.problems, []);
        assert.deepEqual(set.settings.watches, { ...DEFAULT_WATCH_SETTINGS, maxActive: 2, retentionDays: 3 });
        const wrong = parseDaemonSection({
            watches: { maxActive: 65, maxPerTicket: 0, maxConcurrentPolls: 9, retentionDays: 0, auto: true },
        });
        assert.deepEqual(wrong.problems, [
            'daemon.watches: "auto" is not a setting of the daemon (maxActive, maxPerTicket, maxConcurrentPolls, retentionDays, wake)',
            "daemon.watches.maxActive must be a whole number from 1 to 64",
            "daemon.watches.maxPerTicket must be a whole number from 1 to 64",
            "daemon.watches.maxConcurrentPolls must be a whole number from 1 to 8",
            "daemon.watches.retentionDays must be a whole number of days from 1 to 3650",
        ]);
        assert.deepEqual(wrong.settings.watches, DEFAULT_WATCH_SETTINGS);
        assert.deepEqual(parseDaemonSection({ watches: [] }).problems, ["daemon.watches must be an object"]);
    });

    test("watches.wake: off by default, strict outcomes and depth bounds", () => {
        const set = parseDaemonSection({
            watches: { wake: { enabled: true, on: ["failed", "timed-out"], maxDepth: 5 } },
        });
        assert.deepEqual(set.problems, []);
        assert.deepEqual(set.settings.watches?.wake, { enabled: true, on: ["failed", "timed-out"], maxDepth: 5 });
        const wrong = parseDaemonSection({
            watches: { wake: { enabled: "yes", on: ["passed", "passed", "stopped"], maxDepth: 0, extra: 1 } },
        });
        assert.deepEqual(wrong.problems, [
            'daemon.watches.wake: "extra" is not a setting of the daemon (enabled, on, maxDepth)',
            "daemon.watches.wake.enabled must be true or false",
            "daemon.watches.wake.on must be a list of unique outcomes from passed, failed and timed-out",
            "daemon.watches.wake.maxDepth must be a whole number from 1 to 10",
        ]);
        assert.deepEqual(wrong.settings.watches?.wake, {
            enabled: false,
            on: ["passed", "failed", "timed-out"],
            maxDepth: 3,
        });
        assert.deepEqual(parseDaemonSection({ watches: { wake: [] } }).problems, [
            "daemon.watches.wake must be an object",
        ]);
    });

    test("notifications: off unless explicitly enabled, and every other key refused", () => {
        assert.deepEqual(notificationSettingsOf(parseDaemonSection({}).settings), { enabled: false });
        assert.deepEqual(DEFAULT_NOTIFICATION_SETTINGS, { enabled: false });
        const on = parseDaemonSection({ notifications: { enabled: true } });
        assert.deepEqual(on.problems, []);
        assert.deepEqual(on.settings.notifications, { enabled: true });
        const off = parseDaemonSection({ notifications: { enabled: false } });
        assert.deepEqual(off.settings.notifications, { enabled: false });
        const wrong = parseDaemonSection({ notifications: { enabled: "yes", extra: true } });
        assert.deepEqual(wrong.problems, [
            'daemon.notifications: "extra" is not a setting of the daemon (enabled)',
            "daemon.notifications.enabled must be true or false",
        ]);
        assert.deepEqual(wrong.settings.notifications, DEFAULT_NOTIFICATION_SETTINGS);
        assert.deepEqual(parseDaemonSection({ notifications: [] }).problems, [
            "daemon.notifications must be an object",
        ]);
    });
});
