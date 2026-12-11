// The `daemon` section of jig.json: its three settings, their defaults, and every other key refused.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { DEFAULT_SPILL_DAYS, parseDaemonSection } from "../src/config.ts";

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
            'daemon: "host" is not a setting of the daemon (port, maintenance)',
            "daemon.port must be a whole number from 0 to 65535",
            'daemon.maintenance: "keepSecrets" is not a setting of the daemon (spillDays, recordDays)',
            "daemon.maintenance.spillDays must be a whole number of days from 1 to 3650",
            "daemon.maintenance.recordDays must be a whole number of days from 1 to 3650",
        ]);
        assert.ok(problems.every((problem) => !problem.includes("hunter2") && !problem.includes("0.0.0.0")));
        assert.deepEqual(parseDaemonSection("on").problems, ["daemon must be an object"]);
        assert.deepEqual(parseDaemonSection({ maintenance: [] }).problems, ["daemon.maintenance must be an object"]);
    });
});
