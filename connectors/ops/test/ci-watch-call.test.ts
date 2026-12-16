// `ci watch`: what each CI system can wait for, the spec the call makes of it, and what is refused before anything is sent. The
// specs are read back by the kind itself, so a call can never make one that its polls would refuse.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { afterEach, beforeEach, describe, test } from "node:test";
import { CI_KIND } from "../src/index.ts";
import { ciWorld } from "./support/ci-world.ts";
import { NOW } from "./support/clock.ts";
import {
    build as ccBuild,
    concourseResponder,
    concourseWorld,
    TOKEN as CONCOURSE_TOKEN,
} from "./support/fake-concourse.ts";
import { ok, setupHarness } from "./support/harness.ts";
import type { Harness } from "./support/harness.ts";
import { concourseCi, gitlabCi, jenkinsCi, section, withCi, withJobs } from "./support/section.ts";
import type { Raw } from "./support/section.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const WATCH = { service: "orders-api", action: "watch" };

let h: Harness;
beforeEach(() => {
    h = setupHarness();
});
afterEach(() => h.close());

type Input = Record<string, unknown>;

/** The spec the one watch of a call was started with, as the kind reads it back. */
function specOf(harness: Harness = h): unknown {
    const started = harness.jig.watches.at(-1);
    assert.equal(started?.kind, CI_KIND);
    const kind = harness.jig.kinds.get(CI_KIND) as unknown as { parseSpec(raw: unknown): unknown };
    const saved = JSON.parse(JSON.stringify(started?.spec)) as unknown;
    assert.deepEqual(kind.parseSpec(saved), saved, "the kind takes the spec as it is");
    return saved;
}

async function refused(input: Input, why: RegExp): Promise<void> {
    const result = await h.ci.call({ ...WATCH, ...input });
    assert.match(result.blocked ?? result.error?.message ?? "nothing was refused", why, JSON.stringify(input));
    assert.deepEqual(h.jig.watches, []);
}

describe("what a watch is made of", () => {
    const github = { system: "github-actions", service: "orders-api" };
    const gitlab = { system: "gitlab", service: "orders-api", since: NOW };
    const jenkins = { system: "jenkins", service: "orders-api", since: NOW };
    const cases: Array<[string, Raw | undefined, Input, unknown]> = [
        [
            "GitHub: the required checks of a pull request",
            undefined,
            { number: 12 },
            { ...github, pr: 12, finish: { kind: "required" } },
        ],
        [
            "GitHub: of a branch",
            undefined,
            { branch: "feature-x" },
            { ...github, branch: "feature-x", finish: { kind: "required" } },
        ],
        [
            "GitHub: of a commit of a pull request",
            undefined,
            { number: 12, sha: SHA },
            { ...github, pr: 12, sha: SHA, finish: { kind: "required" } },
        ],
        [
            "GitHub: a run",
            undefined,
            { run_id: 101, until: "finished" },
            { ...github, runId: 101, finish: { kind: "run" } },
        ],
        [
            "GitHub: one check",
            undefined,
            { sha: SHA, until: "check", check: "unit tests" },
            { ...github, sha: SHA, finish: { kind: "check", name: "unit tests" } },
        ],
        [
            "GitHub: merged",
            undefined,
            { number: 12, until: "merged" },
            { ...github, pr: 12, finish: { kind: "pr", state: "merged" } },
        ],
        [
            "GitHub: approved",
            undefined,
            { number: 12, until: "approved" },
            { ...github, pr: 12, finish: { kind: "pr", state: "approved" } },
        ],
        [
            "GitLab: the next pipeline of a branch",
            gitlabCi(),
            { branch: "main" },
            { ...gitlab, ref: "main", finish: { kind: "pipeline" } },
        ],
        [
            "GitLab: the pipeline of a commit",
            gitlabCi(),
            { sha: SHA },
            { ...gitlab, sha: SHA, finish: { kind: "pipeline" } },
        ],
        [
            "GitLab: one job",
            gitlabCi(),
            { run_id: 8, until: "check", check: "unit" },
            { ...gitlab, pipelineId: 8, finish: { kind: "jobs", names: ["unit"] } },
        ],
        ["Jenkins: the next build", jenkinsCi(), {}, { ...jenkins, finish: { kind: "build" } }],
        [
            "Jenkins: one stage of a build",
            jenkinsCi(),
            { run_id: 7, until: "check", check: "test" },
            { ...jenkins, build: 7, finish: { kind: "stages", names: ["test"] } },
        ],
        [
            "Concourse: a build",
            concourseCi(),
            { run_id: 20 },
            { system: "concourse", service: "orders-api", build: "20", finish: { kind: "build" } },
        ],
    ];
    for (const [title, ci, input, spec] of cases) {
        test(title, async () => {
            if (ci !== undefined) h.configure(withCi(ci));
            const result = await h.ci.call({ ...WATCH, ...input });
            const text = ok(result);
            assert.deepEqual(result.cls, { action: "watch", environment: "external", effect: "read" });
            assert.deepEqual(specOf(), spec);
            const id = h.jig.watches[0]?.id ?? "";
            assert.ok(text.startsWith(`Started watch ${id}: `), text);
            assert.match(text, /action `watches`/);
            assert.deepEqual(result.details, { watch: id, kind: CI_KIND });
            assert.deepEqual(h.gh.calls(), [], "a start asks the CI system nothing");
        });
    }

    test("Concourse: the next build is the first one after the newest there is now", async (t: TestContext) => {
        const world = concourseWorld({ builds: [ccBuild(119, "failed"), ccBuild(120, "succeeded")] });
        const g = await ciWorld(t, {
            ci: concourseCi(),
            responder: concourseResponder(world),
            secrets: { "env:CONCOURSE_TOKEN": CONCOURSE_TOKEN },
        });
        assert.match(ok(await g.call({ action: "watch" })), /first build started from now on/);
        const newest = Math.max(...world.builds.map((one) => one.id));
        assert.deepEqual(specOf(g.h), {
            system: "concourse",
            service: "orders-api",
            after: newest,
            finish: { kind: "build" },
        });
    });

    test("an environment's own job is watched there, and the read is judged there", async () => {
        h.configure(withJobs({ staging: jenkinsCi() }));
        const result = await h.ci.call({ ...WATCH, environment: "staging", run_id: 3 });
        ok(result);
        assert.deepEqual(result.cls, { action: "watch", environment: "staging", effect: "read" });
        assert.deepEqual(specOf(), { ...jenkins, environment: "staging", build: 3, finish: { kind: "build" } });
    });
});

describe("how long it waits", () => {
    const times = () => {
        const { timeoutMinutes, stallMinutes } = h.jig.watches.at(-1) ?? {};
        return { timeoutMinutes, stallMinutes };
    };

    test("60 and 30 minutes, or what ops.watch says, or what the call says", async () => {
        ok(await h.ci.call({ ...WATCH, number: 1 }));
        assert.deepEqual(times(), { timeoutMinutes: 60, stallMinutes: 30 });
        ok(await h.ci.call({ ...WATCH, number: 1, timeoutMinutes: 10 }));
        assert.deepEqual(times(), { timeoutMinutes: 10, stallMinutes: 10 }, "no notice after the end");
        h.configure(section({ watch: { timeoutMinutes: 90, stallMinutes: 20 } }));
        ok(await h.ci.call({ ...WATCH, number: 1 }));
        assert.deepEqual(times(), { timeoutMinutes: 90, stallMinutes: 20 });
        ok(await h.ci.call({ ...WATCH, number: 1, timeoutMinutes: 1440, stallMinutes: 1440 }));
        assert.deepEqual(times(), { timeoutMinutes: 1440, stallMinutes: 1440 });
    });

    test("a time out of bounds is refused", async () => {
        for (const timeoutMinutes of [0, 1441, 1.5, "60", -1]) {
            await refused({ number: 1, timeoutMinutes }, /timeoutMinutes must be a whole number from 1 to 1440/);
        }
        await refused({ number: 1, stallMinutes: 0 }, /stallMinutes must be a whole number from 1 to 1440/);
        await refused({ number: 1, timeoutMinutes: 5, stallMinutes: 6 }, /must not be more than timeoutMinutes \(5\)/);
    });
});

describe("what is refused, with what to do instead", () => {
    test("an until the system has nothing for", async () => {
        h.configure(withCi(concourseCi()));
        await refused({ until: "check", check: "unit" }, /Concourse has no stages.*supports until: finished$/);
        await refused({ until: "merged" }, /no pull requests.*supports until: finished$/);
        h.configure(withCi(gitlabCi()));
        await refused({ branch: "main", until: "approved" }, /GitLab CI has no pull requests.*until: finished, check$/);
        h.configure(withCi(jenkinsCi()));
        await refused({ until: "merged" }, /Jenkins has no pull requests.*until: finished, check$/);
        h.configure();
        await refused({ number: 1, until: "green" }, /until: finished, check, merged, approved$/);
        await refused({ number: 1, until: 5 }, /until: finished, check, merged, approved$/);
    });

    test("a check with no name, and a name with no check", async () => {
        await refused({ number: 1, until: "check" }, /until check needs check, the name of it/);
        await refused({ number: 1, check: "unit" }, /check goes with until: "check"/);
    });

    test("a short commit id, on every system that takes one", async () => {
        await refused({ sha: SHA.slice(0, 8) }, /sha must be the whole commit id/);
        h.configure(withCi(gitlabCi()));
        await refused({ sha: SHA.slice(0, 8) }, /40/);
    });

    test("no run named, or two", async () => {
        await refused({}, /give one of number, branch, sha and run_id/);
        await refused({ number: 1, branch: "main" }, /give one of number, branch, sha and run_id/);
        await refused({ run_id: 1, sha: SHA }, /give one of number, branch, sha and run_id/);
        await refused({ branch: "main", until: "merged" }, /until merged needs number/);
        await refused({ number: 1, sha: SHA, until: "approved" }, /until approved takes number, and no/);
        await refused({ run_id: 1, until: "check", check: "unit" }, /not run_id/);
        h.configure(withCi(gitlabCi()));
        await refused({}, /on GitLab CI: give one of branch, sha and run_id/);
        await refused({ branch: "main", run_id: 3 }, /give one of branch, sha and run_id/);
    });

    test("a parameter the system does not take, and one that belongs to another action", async () => {
        h.configure(withCi(jenkinsCi()));
        await refused({ branch: "main" }, /Jenkins \(orders-api\) does not take branch/);
        h.configure();
        await refused({ number: 1, waitFor: "finished" }, /does not take waitFor/);
        const other = await h.ci.call({ ...WATCH, action: "status", number: 1, until: "merged" });
        assert.match(other.blocked ?? "", /does not take until/);
    });

    test("a watch Jig would not keep is an error that says why, and no id is made up", async () => {
        h.jig.api.watches.start = () => Promise.reject(new Error("no Jig daemon runs, and it is what keeps watches"));
        const result = await h.ci.call({ ...WATCH, number: 1 });
        assert.equal(result.text, "");
        assert.match(result.error?.message ?? "", /no Jig daemon runs/);
    });
});
