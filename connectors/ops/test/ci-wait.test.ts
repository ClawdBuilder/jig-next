// `ci status` with `waitFor` (B3, Q1): the call reads the status until the run, pipeline or build has finished, or the time is
// up. It polls no oftener than every 15 seconds (longer when GitHub asks), tells how it is going, ends when the call is
// stopped or the connector closes, and answers a time-out with a result. The sleeps are the harness's, so no test waits.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { describe, test } from "node:test";
import { ciWorld } from "./support/ci-world.ts";
import type { CiWorld } from "./support/ci-world.ts";
import {
    build as ccBuild,
    concourseResponder,
    concourseWorld,
    TOKEN as CONCOURSE_TOKEN,
} from "./support/fake-concourse.ts";
import { gitlabResponder, gitlabWorld, job, pipeline, TOKEN as GITLAB_TOKEN } from "./support/fake-gitlab.ts";
import type { GitlabWorld } from "./support/fake-gitlab.ts";
import { build, jenkinsResponder, jenkinsWorld, TOKEN as JENKINS_TOKEN } from "./support/fake-jenkins.ts";
import { ok, setupHarness } from "./support/harness.ts";
import { ciSection, concourseCi, gitlabCi, jenkinsCi } from "./support/section.ts";

type Started = CiWorld & { world: GitlabWorld };

/** A GitLab whose pipeline 8 is running, and a way to let it finish. */
async function running(t: TestContext): Promise<Started> {
    const world = gitlabWorld({
        pipelines: [pipeline(8, "running")],
        jobs: { 8: [job(80, "build", "success"), job(81, "unit", "running")] },
    });
    const g = await ciWorld(t, {
        ci: gitlabCi(),
        responder: gitlabResponder(world),
        secrets: { "env:GITLAB_TOKEN": GITLAB_TOKEN },
    });
    return Object.assign(g, { world });
}

const finish = (world: GitlabWorld): void => {
    for (const each of world.pipelines) each.status = "success";
    for (const each of world.jobs[8] ?? []) each.status = "success";
};

const reads = (g: CiWorld) => g.requests.filter((request) => request.path.endsWith("/pipelines")).length;

describe("(B3) status with waitFor", () => {
    test("polls until the pipeline has finished, never sooner than 15 seconds after the last poll", async (t) => {
        const g = await running(t);
        g.h.clock.afterSleep = (count) => {
            if (count === 2) finish(g.world);
        };
        const updates: string[] = [];
        const result = await g.call({ action: "status", branch: "main", waitFor: "finished" }, { updates });
        assert.deepEqual(g.h.clock.sleeps, [15_000, 15_000]);
        assert.match(ok(result), /^ci status of orders-api: finished after waiting 30s\.\npipeline #8 /);
        assert.deepEqual(result.details, { pipeline: 8, finished: true, waitedSec: 30, polls: 3, timedOut: false });
        assert.deepEqual(g.h.jig.facts.get(result.id)?.[0]?.finished, true);
        assert.equal(updates.length, 2, "a note for each wait, and none for the last poll");
        assert.match(updates[0] ?? "", /^pipeline #8 .*\(waited 0s of 2m00s\)$/);
        assert.match(updates[1] ?? "", /\(waited 15s of 2m00s\)$/);
    });

    test("without waitFor the status is read once and nothing sleeps", async (t) => {
        const g = await running(t);
        const result = await g.call({ action: "status", branch: "main" });
        assert.doesNotMatch(ok(result), /waiting/);
        assert.deepEqual(g.h.clock.sleeps, []);
        assert.equal(reads(g), 1);
        assert.equal((result.details as Record<string, unknown>).polls, undefined);
    });

    test("a pipeline that has finished already is answered at once, whatever its outcome", async (t) => {
        const g = await running(t);
        g.world.pipelines[0]!.status = "failed";
        g.world.jobs[8]![1]!.status = "failed";
        const result = await g.call({ action: "status", branch: "main", waitFor: "finished" });
        assert.match(
            ok(result),
            /^pipeline #8 .*failed/,
            "a failure is a finished pipeline, and says nothing about waiting",
        );
        assert.deepEqual(g.h.clock.sleeps, []);
        assert.equal((result.details as Record<string, unknown>).finished, true);
    });

    test("a time-out is a result that says the run is still running and how long the wait lasted", async (t) => {
        const g = await running(t);
        const result = await g.call({ action: "status", branch: "main", waitFor: "finished", timeoutSec: 40 });
        assert.equal(result.error, undefined, "not an error");
        const text = ok(result);
        assert.match(
            text,
            /^ci status of orders-api: still running after waiting 30s \(timeoutSec 40\)\. The run itself goes on: call status with waitFor to keep waiting\.\nLast status:\npipeline #8 /,
        );
        assert.deepEqual(
            g.h.clock.sleeps,
            [15_000, 15_000],
            "the third poll would fall after the limit, so it is not made",
        );
        assert.deepEqual(result.details, { pipeline: 8, finished: false, waitedSec: 30, polls: 3, timedOut: true });
        assert.equal(reads(g), 3);
    });

    test("the default wait is 120 seconds, and every poll is at least 15 seconds after the one before", async (t) => {
        const g = await running(t);
        const result = await g.call({ action: "status", branch: "main", waitFor: "finished" });
        assert.match(ok(result), /still running after waiting 2m00s \(timeoutSec 120\)/);
        assert.deepEqual(
            g.h.clock.sleeps,
            Array.from({ length: 8 }, () => 15_000),
        );
        assert.equal(reads(g), 9);
    });

    test("a wait shorter than the pause reads the status once", async (t) => {
        const g = await running(t);
        const result = await g.call({ action: "status", branch: "main", waitFor: "finished", timeoutSec: 10 });
        assert.match(ok(result), /^ci status of orders-api: still running after waiting 0s \(timeoutSec 10\)/);
        assert.deepEqual(g.h.clock.sleeps, []);
        assert.equal(reads(g), 1);
    });

    test("is stopped with the call: the error says the wait was stopped, and the run is not touched", async (t) => {
        const g = await running(t);
        const controller = new AbortController();
        g.h.clock.afterSleep = (count) => {
            if (count === 1) controller.abort(new Error("the user pressed escape"));
        };
        const result = await g.call(
            { action: "status", branch: "main", waitFor: "finished" },
            { signal: controller.signal },
        );
        assert.match(
            result.error?.message ?? "",
            /^ci status of orders-api: the wait was stopped \(last seen: pipeline #8 /,
        );
        assert.match(
            result.error?.message ?? "",
            /The run itself is not affected: call status with waitFor to wait again$/,
        );
        assert.equal(g.requests.filter((request) => request.method !== "GET").length, 0, "a wait sends nothing");
    });

    test("is stopped when the connector closes", async (t) => {
        const g = await running(t);
        g.h.clock.afterSleep = (count) => {
            if (count === 1) void g.h.connector.close?.();
        };
        const result = await g.call({ action: "status", branch: "main", waitFor: "finished" });
        assert.match(result.error?.message ?? "", /the wait was stopped/);
        assert.deepEqual(g.h.clock.sleeps.length, 1, "no further poll after the close");
    });
});

describe("(B3) what finished means in each system", () => {
    test("GitHub: all checks reported and none pending; none reported yet is not finished; X-Poll-Interval is followed", async () => {
        const h = setupHarness();
        try {
            h.configure(ciSection());
            const check = (id: number, status: string, conclusion: string | null) => ({
                id,
                name: `job-${id}`,
                status,
                conclusion,
                html_url: "u",
            });
            const answer = (...runs: ReturnType<typeof check>[]) => ({
                json: { total_count: runs.length, check_runs: runs },
                headers: { "X-Poll-Interval": "90" },
            });
            h.gh.on("api", { json: { statuses: [] } }, ["/status"]);
            h.gh.on(
                "api",
                [
                    answer(),
                    answer(check(1, "in_progress", null)),
                    answer(check(1, "completed", "success"), check(2, "in_progress", null)),
                    answer(check(1, "completed", "success"), check(2, "completed", "success")),
                ],
                ["check-runs"],
            );
            const result = await h.ci.call({
                service: "orders-api",
                action: "status",
                branch: "feature/one",
                waitFor: "finished",
                timeoutSec: 300,
            });
            assert.match(
                ok(result),
                /^ci status of orders-api: finished after waiting 4m30s\.\nbranch feature\/one: 2 pass/,
            );
            assert.deepEqual(
                h.clock.sleeps,
                [90_000, 90_000, 90_000],
                "GitHub asked for 90 seconds, which is more than 15",
            );
            assert.deepEqual(result.details, { finished: true, waitedSec: 270, polls: 4, timedOut: false });
        } finally {
            h.close();
        }
    });

    test("Jenkins: a build is finished when it has a result", async (t) => {
        const world = jenkinsWorld({ builds: [build(12, null)] });
        const g = await ciWorld(t, {
            ci: jenkinsCi(),
            responder: jenkinsResponder(world),
            secrets: { "env:JENKINS_TOKEN": JENKINS_TOKEN },
        });
        g.h.clock.afterSleep = (count) => {
            if (count === 2) world.builds[0] = build(12, "SUCCESS");
        };
        const result = await g.call({ action: "status", waitFor: "finished" });
        assert.match(
            ok(result),
            /^ci status of orders-api: finished after waiting 30s\.\nbuild #12 of orders\/build: SUCCESS/,
        );
        assert.deepEqual(g.h.clock.sleeps, [15_000, 15_000]);
    });

    test("Concourse: a build is finished when it is neither pending nor started", async (t) => {
        const world = concourseWorld({ builds: [ccBuild(121, "started")] });
        const g = await ciWorld(t, {
            ci: concourseCi(),
            responder: concourseResponder(world),
            secrets: { "env:CONCOURSE_TOKEN": CONCOURSE_TOKEN },
        });
        g.h.clock.afterSleep = (count) => {
            if (count === 1) world.builds[0] = ccBuild(121, "succeeded");
        };
        const result = await g.call({ action: "status", waitFor: "finished" });
        assert.match(
            ok(result),
            /^ci status of orders-api: finished after waiting 15s\.\nbuild #21 of orders-api-staging: succeeded/,
        );
    });

    test("GitLab: a pipeline waiting on a manual job has finished, as the watch says", async (t) => {
        const g = await running(t);
        g.world.pipelines[0]!.status = "manual";
        const result = await g.call({ action: "status", branch: "main", waitFor: "finished" });
        assert.deepEqual(g.h.clock.sleeps, []);
        assert.equal((result.details as Record<string, unknown>).finished, true);
    });
});

describe("(B3) the parameters of a wait", () => {
    test("timeoutSec is a whole number from 1 to 300, and needs waitFor", async (t) => {
        const g = await running(t);
        const refused = async (input: Record<string, unknown>) =>
            (await g.call({ action: "status", ...input })).blocked ?? "";
        assert.match(
            await refused({ waitFor: "finished", timeoutSec: 0 }),
            /timeoutSec must be a whole number from 1 to 300 \(got 0\)/,
        );
        assert.match(
            await refused({ waitFor: "finished", timeoutSec: 301 }),
            /timeoutSec must be a whole number from 1 to 300/,
        );
        assert.match(await refused({ waitFor: "finished", timeoutSec: 1.5 }), /timeoutSec must be a whole number/);
        assert.match(await refused({ waitFor: "finished", timeoutSec: "60" }), /timeoutSec must be a whole number/);
        assert.match(await refused({ timeoutSec: 60 }), /timeoutSec is the longest wait, so it needs waitFor/);
        assert.match(await refused({ waitFor: "done" }), /waitFor must be "finished" \(got "done"\)/);
        assert.deepEqual(g.requests, [], "nothing was asked of the server");
    });

    test("only status takes them", async (t) => {
        const g = await running(t);
        for (const action of ["runs", "log", "rerun", "trigger"]) {
            const input = action === "rerun" ? { run_id: 8 } : action === "trigger" ? { ref: "main" } : {};
            const blocked = (await g.call({ action, waitFor: "finished", ...input })).blocked ?? "";
            assert.match(
                blocked,
                new RegExp(`ci ${action}: GitLab CI \\(orders-api\\) does not take waitFor\\.`),
                action,
            );
        }
    });

    test("the clock is the connector's: a wait on the real clock would take 15 seconds, and none was taken", async (t) => {
        const g = await running(t);
        const started = Date.now();
        await g.call({ action: "status", branch: "main", waitFor: "finished", timeoutSec: 60 });
        assert.ok(Date.now() - started < 5_000);
    });
});
