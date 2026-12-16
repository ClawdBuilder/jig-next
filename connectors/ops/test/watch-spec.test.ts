// The spec and the state of the two watch kinds, read back the way a runtime reads them: out of a file an attacker may have
// written, or off a socket. Whatever a `ci` or a `runtime` call could not say, a spec cannot say either, and the error never
// repeats what was in it.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { WatchKind } from "@clawdbuilder/jig-protocol";
import { jobLog } from "../src/ci/github-checks.ts";
import { NOW } from "./support/clock.ts";
import { setupHarness } from "./support/harness.ts";
import type { Harness } from "./support/harness.ts";
import { concourseCi, gitlabCi, jenkinsCi, withCi, withJobs } from "./support/section.ts";
import type { Raw } from "./support/section.ts";

const SHA = "a".repeat(40);
const CANARY = "canary-5d41402a";

let h: Harness;
beforeEach(() => {
    h = setupHarness();
});
afterEach(() => h.close());

const kindOf = (name: string): WatchKind<unknown, unknown> => {
    const kind = h.jig.kinds.get(name) as WatchKind<unknown, unknown> | undefined;
    assert.ok(kind, name);
    return kind;
};
const parse = (name: string, raw: unknown) => kindOf(name).parseSpec(raw, h.jig.api);
const environment = (name: string, raw: unknown) => kindOf(name).environment(parse(name, raw), h.jig.api);

/** Every wrong spec is refused as invalid input, and nothing of what it held is in the message. */
function refuses(name: string, base: Raw, wrong: readonly Raw[]): void {
    assert.deepEqual(parse(name, base), base, "the spec without the change is fine");
    for (const change of wrong) {
        const label = JSON.stringify(change);
        assert.throws(
            () => parse(name, { ...base, ...change }),
            (error: Error) => {
                assert.equal(error.name, "InputError", label);
                assert.ok(
                    error.message.startsWith(name === "ops-ci" ? "ops-ci watch: " : "ops-rollout watch: "),
                    label,
                );
                assert.ok(!error.message.includes(CANARY), label);
                assert.ok(!error.message.includes("/.."), label);
                return true;
            },
            label,
        );
    }
}

const github = (more: Raw = {}): Raw => ({
    system: "github-actions",
    service: "orders-api",
    branch: "feature/one",
    sha: SHA,
    finish: { kind: "required" },
    ...more,
});
const gitlab = (more: Raw = {}): Raw => ({
    system: "gitlab",
    service: "orders-api",
    ref: "main",
    sha: SHA,
    finish: { kind: "pipeline" },
    since: NOW,
    ...more,
});
const jenkins = (more: Raw = {}): Raw => ({
    system: "jenkins",
    service: "orders-api",
    finish: { kind: "build" },
    since: NOW,
    ...more,
});
const concourse = (more: Raw = {}): Raw => ({
    system: "concourse",
    service: "orders-api",
    finish: { kind: "build" },
    ...more,
});

const COMMON: readonly Raw[] = [
    { service: undefined },
    { service: "" },
    { service: `${CANARY}\n` },
    { service: "x".repeat(101) },
    { system: "circleci" },
    { system: "__proto__" },
    { finish: undefined },
    { finish: "required" },
    { finish: { kind: "other" } },
    { finish: { kind: "required", [CANARY]: 1 } },
    { [CANARY]: 1 },
    { url: "https://elsewhere.example.com" },
];

describe("a spec of ops-ci", () => {
    test("must be an object", () => {
        for (const raw of [undefined, null, "x", 7, [], [github()]]) {
            assert.throws(() => parse("ops-ci", raw), /ops-ci watch: /);
        }
    });

    test("GitHub: every finish line, and nothing that is not a number where a number goes into a path", () => {
        const finish = [
            { kind: "required" },
            { kind: "check", name: "build-image" },
            { kind: "run" },
            { kind: "pr", state: "merged" },
            { kind: "comment", pattern: "image", bot: "ci-bot", since: "2026-10-30T10:00:00Z" },
            { kind: "tag", pattern: "v" },
            { kind: "release", pattern: "v2" },
        ];
        for (const line of finish) {
            const spec = github({ pr: 42, runId: 7, finish: line });
            assert.deepEqual(parse("ops-ci", spec), spec);
        }
        refuses("ops-ci", github({ pr: 42, runId: 7 }), [
            ...COMMON,
            { pr: "1/../.." },
            { pr: 0 },
            { pr: 1.5 },
            { runId: "1?x" },
            { runId: -1 },
            { branch: "a/../b" },
            { branch: `${CANARY} x` },
            { sha: "abcdef0" },
            { sha: `${SHA}/../x` },
            { environment: "staging" },
            { finish: { kind: "check" } },
            { finish: { kind: "check", name: "x".repeat(201) } },
            { finish: { kind: "pr", state: "closed" } },
            { finish: { kind: "comment", pattern: "image", since: "x&per_page=1" } },
            { finish: { kind: "tag", pattern: `${CANARY}\u202e` } },
        ]);
        assert.throws(() => parse("ops-ci", github({ finish: { kind: "run" } })), /runId is required/);
        assert.throws(() => parse("ops-ci", github({ finish: { kind: "pr", state: "merged" } })), /pr is required/);
        assert.throws(
            () => parse("ops-ci", { system: "github-actions", service: "orders-api", finish: { kind: "required" } }),
            /one of pr, branch and sha is required/,
        );
    });

    test("GitLab", () => {
        const jobs = gitlab({
            environment: "staging",
            pipelineId: 8,
            finish: { kind: "jobs", names: ["build", "unit"] },
        });
        assert.deepEqual(parse("ops-ci", jobs), jobs);
        refuses("ops-ci", gitlab(), [
            ...COMMON,
            { pipelineId: "1/../../" },
            { environment: "../production" },
            { ref: "-x y" },
            { sha: "abc" },
            { since: undefined },
            { since: Number.NaN },
            { since: Number.POSITIVE_INFINITY },
            { since: 0 },
            { since: NOW + 2 * 24 * 60 * 60_000 },
            { finish: { kind: "jobs" } },
            { finish: { kind: "jobs", names: [] } },
            { finish: { kind: "jobs", names: ["build", 7] } },
            { finish: { kind: "jobs", names: Array.from({ length: 51 }, () => "a") } },
        ]);
        const { ref, sha, ...unplaced } = gitlab();
        assert.throws(
            () => parse("ops-ci", unplaced),
            /one of ref, sha and pipelineId/,
            `${String(ref)} ${String(sha)}`,
        );
    });

    test("Jenkins", () => {
        const stages = jenkins({ environment: "qa", build: 13, sha: SHA, finish: { kind: "stages", names: ["Test"] } });
        assert.deepEqual(parse("ops-ci", stages), stages);
        refuses("ops-ci", jenkins(), [
            ...COMMON,
            { build: "lastBuild/../.." },
            { build: 0 },
            { since: "yesterday" },
            { finish: { kind: "stages", names: "Test" } },
        ]);
    });

    test("Concourse", () => {
        for (const build of ["20", "20.1"]) {
            const spec = concourse({ environment: "staging", build, after: 0, sha: SHA });
            assert.deepEqual(parse("ops-ci", spec), spec);
        }
        refuses("ops-ci", concourse(), [
            ...COMMON,
            { build: "lastBuild/../.." },
            { build: 20 },
            { build: "20/../21" },
            { after: "1" },
            { after: -1 },
            { finish: { kind: "stages", names: ["x"] } },
        ]);
    });
});

describe("the state of ops-ci", () => {
    const state = (raw: unknown) => kindOf("ops-ci").parseState?.(raw);

    test("is taken as it was saved", () => {
        for (const raw of [
            { polls: 1 },
            { polls: 2, found: 121 },
            { polls: 2, after: 120 },
            {
                polls: 3,
                answers: { "repos/a/b": { etag: 'W/"x"', value: { id: 1 } }, "repos/a/c": { value: null } },
                pollSeconds: 60,
                required: ["build"],
                known: [],
            },
        ]) {
            assert.deepEqual(state(raw), raw);
        }
    });

    test("is dropped whole when a part of it is not what this kind saves", () => {
        for (const raw of [
            undefined,
            null,
            [],
            {},
            { polls: "1" },
            { polls: -1 },
            { polls: 1, found: "121/../../x" },
            { polls: 1, found: 1.5 },
            { polls: 1, after: "x" },
            { polls: 1, answers: [] },
            { polls: 1, answers: { path: { etag: "x\r\nAuthorization: y", value: 1 } } },
            { polls: 1, answers: { path: { etag: "x" } } },
            { polls: 1, pollSeconds: Number.POSITIVE_INFINITY },
            { polls: 1, required: [7] },
            { polls: 1, more: true },
        ]) {
            assert.equal(state(raw), undefined, JSON.stringify(raw));
        }
    });

    test("a job id out of a saved answer is part of a path, so one that is not a number is not asked for", async () => {
        const options = { jig: h.jig.api, signal: undefined };
        for (const id of ["1/../../../user", 0, -1, 1.5]) {
            await assert.rejects(jobLog("acme/orders-api", id as number, options, {} as never), /no usable id/);
        }
        assert.deepEqual(h.gh.calls(), []);
    });
});

describe("the environment a poll of ops-ci is judged in", () => {
    const JOBS = { staging: concourseCi(), production: gitlabCi(), qa: jenkinsCi() };

    /** What the `ci` tool says of a read of the same CI. */
    const asked = (input: Raw) =>
        h.ci.declaration.classify({ action: "status", service: "orders-api", ...input }, "/")?.environment;

    test("is the one the ci tool reads the same CI in", () => {
        h.configure(withJobs(JOBS, undefined, jenkinsCi()));
        const cases: Array<[Raw, Raw]> = [
            [concourse({ environment: "staging" }), { environment: "staging" }],
            [gitlab({ environment: "production" }), { environment: "production" }],
            [jenkins({ environment: "qa" }), { environment: "qa" }],
            [jenkins(), {}],
        ];
        for (const [spec, input] of cases)
            assert.equal(environment("ops-ci", spec), asked(input), JSON.stringify(input));
        assert.equal(environment("ops-ci", jenkins()), "external");
        assert.equal(environment("ops-ci", gitlab({ environment: "production" })), "production");
    });

    test("is the one a ci entry names, when it names one", () => {
        for (const ci of [
            { system: "github-actions", workflow: "build.yml", environment: "production" },
            gitlabCi({ environment: "production" }),
        ]) {
            h.configure(withCi(ci));
            const spec = ci.system === "gitlab" ? gitlab() : github();
            assert.equal(environment("ops-ci", spec), "production");
            assert.equal(asked({}), "production");
        }
        h.configure(withCi({ system: "github-actions", workflow: "build.yml" }));
        assert.equal(environment("ops-ci", github()), "external");
    });

    test("is not known for a service, a job or a system the catalog does not have, or with no catalog", () => {
        h.configure(withJobs(JOBS, undefined, jenkinsCi()));
        assert.throws(() => environment("ops-ci", jenkins({ service: "nope" })), /no service named/);
        assert.throws(() => environment("ops-ci", jenkins({ environment: "nope" })), /no environment/);
        assert.throws(() => environment("ops-ci", gitlab()), /now uses jenkins for CI/);
        h.configure({ nonsense: 1 });
        assert.throws(() => environment("ops-ci", jenkins()), /ops is not set up/);
    });
});

describe("a spec of ops-rollout", () => {
    const SPEC = {
        service: "orders-api",
        environment: "staging",
        version: "1.4.3",
        startedAt: NOW,
        deadline: NOW + 15 * 60_000,
    };

    test("names a service, an environment, a version and a wait of at most a day", () => {
        refuses("ops-rollout", SPEC, [
            { service: 7 },
            { environment: "--context" },
            { version: "-x" },
            { version: `${CANARY} x` },
            { startedAt: Number.NaN },
            { startedAt: "0" },
            { deadline: undefined },
            { deadline: Number.POSITIVE_INFINITY },
            { deadline: NOW },
            { deadline: NOW + 25 * 60 * 60_000 },
            { context: "prod-cluster" },
        ]);
    });

    test("is judged in the environment it reads, which the catalog must have", () => {
        assert.equal(environment("ops-rollout", SPEC), "staging");
        assert.equal(environment("ops-rollout", { ...SPEC, environment: "production" }), "production");
        assert.throws(() => environment("ops-rollout", { ...SPEC, environment: "qa" }), /no environment "qa"/);
        h.configure({ nonsense: 1 });
        assert.throws(() => environment("ops-rollout", SPEC), /ops is not set up/);
    });

    test("remembers how often it looked, or starts over", () => {
        const state = (raw: unknown) => kindOf("ops-rollout").parseState?.(raw);
        assert.deepEqual(state({ polls: 4, more: 1 }), { polls: 4 });
        for (const raw of [undefined, {}, { polls: "4" }, { polls: -1 }, [4]]) assert.equal(state(raw), undefined);
    });
});
