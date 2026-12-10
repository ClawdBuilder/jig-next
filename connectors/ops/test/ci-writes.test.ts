// What a write to a CI system is approved for (S3, M1) and how writes run (the queue): the fingerprint of a preview names the
// server the request goes to and who signs it in, so another server or another credential between the preview and the send is
// a changed preview. A kind that changes between the check and the send is refused (M1). Two writes at once run one after
// the other.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { describe, test } from "node:test";
import { digest } from "../src/values.ts";
import { ciWorld } from "./support/ci-world.ts";
import type { CiWorld } from "./support/ci-world.ts";
import {
    build as ccBuild,
    concourseResponder,
    concourseWorld,
    TOKEN as CONCOURSE_TOKEN,
} from "./support/fake-concourse.ts";
import { gitlabResponder, gitlabWorld, job, pipeline, TOKEN as GITLAB_TOKEN } from "./support/fake-gitlab.ts";
import { build as jkBuild, jenkinsResponder, jenkinsWorld, TOKEN as JENKINS_TOKEN } from "./support/fake-jenkins.ts";
import type { Answer, Responder } from "./support/fake-server.ts";
import { sleep } from "./support/fake-server.ts";
import { ok, setupHarness } from "./support/harness.ts";
import { ciSection, concourseCi, gitlabCi, jenkinsCi, withJobs } from "./support/section.ts";
import type { Raw } from "./support/section.ts";

const OTHER_URL = "https://ci2.example.test";
const SECRETS = {
    "env:GITLAB_TOKEN": GITLAB_TOKEN,
    "env:OTHER_TOKEN": GITLAB_TOKEN,
    "env:JENKINS_TOKEN": JENKINS_TOKEN,
    "env:CONCOURSE_TOKEN": CONCOURSE_TOKEN,
};

interface Variant {
    /** The `ci` entry. */
    ci: Raw;
    /** A transport to register, by the name the entry gives. */
    transport?: string;
    /** Sign-in services to register. */
    signIn?: string[];
}

/** The fingerprint of a preview of `input` against a fake server, with whatever address the entry names. */
async function fingerprintOf(t: TestContext, variant: Variant, responder: Responder, input: Raw): Promise<string> {
    let target = "";
    const g = await ciWorld(t, {
        ci: variant.ci,
        responder,
        secrets: SECRETS,
        ...(variant.transport === undefined ? {} : { transport: variant.transport }),
        // Any address the entry names reaches the one fake server.
        fetch: (url, init) => fetch(String(url).replace(/^https?:\/\/[^/]+/, target), init),
    });
    target = g.server.url;
    for (const name of variant.signIn ?? []) {
        g.h.jig.signInServices.set(name, { headers: async () => ({ authorization: "Bearer sso-1" }) });
    }
    const preview = await g.h.ci.declaration.preview?.(
        { service: "orders-api", ...input },
        new AbortController().signal,
    );
    assert.match(preview?.fingerprint ?? "", /^[0-9a-f]{32}$/);
    return preview?.fingerprint as string;
}

async function distinct(t: TestContext, variants: Record<string, Variant>, responder: () => Responder, input: Raw) {
    const found = new Map<string, string>();
    for (const [name, variant] of Object.entries(variants)) {
        found.set(name, await fingerprintOf(t, variant, responder(), input));
    }
    const repeated = await fingerprintOf(t, Object.values(variants)[0] as Variant, responder(), input);
    assert.equal(repeated, found.get(Object.keys(variants)[0] as string), "the same entry gives the same fingerprint");
    const names = [...found.keys()];
    for (const [i, a] of names.entries()) {
        for (const b of names.slice(i + 1)) {
            assert.notEqual(found.get(a), found.get(b), `${a} and ${b} are one approval`);
        }
    }
}

const gitlabPlain = () =>
    gitlabResponder(
        gitlabWorld({
            authorized: () => true,
            pipelines: [pipeline(8, "failed")],
            jobs: { 8: [job(81, "unit", "failed")] },
        }),
    );

describe("(S3) the fingerprint of a GitLab write names the server and the way it is signed in", () => {
    test("another address, another token, another sign-in service or another transport is another fingerprint", async (t) => {
        await distinct(
            t,
            {
                base: { ci: gitlabCi() },
                "another address": { ci: gitlabCi({ url: OTHER_URL }) },
                "another token": { ci: gitlabCi({ auth: { token: "env:OTHER_TOKEN" } }) },
                "a sign-in service": { ci: gitlabCi({ auth: { signIn: "corp-sso" } }), signIn: ["corp-sso"] },
                "another sign-in service": { ci: gitlabCi({ auth: { signIn: "corp-sso-2" } }), signIn: ["corp-sso-2"] },
                "a transport": {
                    ci: gitlabCi({ url: "http://gitlab.internal.example.test", auth: { transport: "corp" } }),
                    transport: "corp",
                },
                "another transport": {
                    ci: gitlabCi({ url: "http://gitlab.internal.example.test", auth: { transport: "corp-2" } }),
                    transport: "corp-2",
                },
                "the same transport at another address": {
                    ci: gitlabCi({ url: "http://gitlab2.internal.example.test", auth: { transport: "corp" } }),
                    transport: "corp",
                },
            },
            gitlabPlain,
            { action: "rerun", run_id: 8 },
        );
    });
});

describe("(S3) the same for Jenkins and Concourse", () => {
    test("Jenkins: the address, the user, the token and the way it signs in", async (t) => {
        const world = () =>
            jenkinsResponder(jenkinsWorld({ authorized: () => true, builds: [jkBuild(12, "SUCCESS")] }));
        await distinct(
            t,
            {
                base: { ci: jenkinsCi() },
                "another address": { ci: jenkinsCi({ url: OTHER_URL }) },
                "another user": { ci: jenkinsCi({ auth: { user: "ci-other", token: "env:JENKINS_TOKEN" } }) },
                "another token": { ci: jenkinsCi({ auth: { user: "ci-bot", token: "env:OTHER_TOKEN" } }) },
                "a sign-in service": { ci: jenkinsCi({ auth: { signIn: "corp-sso" } }), signIn: ["corp-sso"] },
                "a transport": {
                    ci: jenkinsCi({ url: "http://jenkins.internal.example.test", auth: { transport: "corp" } }),
                    transport: "corp",
                },
            },
            world,
            { action: "trigger" },
        );
    });

    test("Concourse: the address, the token and the way it signs in", async (t) => {
        const world = () =>
            concourseResponder(
                concourseWorld({ authorized: () => true, builds: [ccBuild(120, "succeeded", { created_by: "jdoe" })] }),
            );
        await distinct(
            t,
            {
                base: { ci: concourseCi() },
                "another address": { ci: concourseCi({ url: OTHER_URL }) },
                "another token": { ci: concourseCi({ auth: { token: "env:OTHER_TOKEN" } }) },
                "a sign-in service": { ci: concourseCi({ auth: { signIn: "corp-sso" } }), signIn: ["corp-sso"] },
                "a transport": {
                    ci: concourseCi({ url: "http://concourse.internal.example.test", auth: { transport: "corp" } }),
                    transport: "corp",
                },
            },
            world,
            { action: "trigger" },
        );
    });
});

describe("(S3) the fingerprint of a GitHub rerun names the host and the gh account", () => {
    const RUN = { name: "CI", status: "completed", attempt: 1, headBranch: "feature/one" };
    const TOKEN = ["ghs", "fixture", "ci"].join("_");

    test("it is made of the host, the account of the repository, the run and its attempt", async () => {
        const h = setupHarness();
        try {
            h.configure(ciSection());
            h.gh.on("run view", { json: RUN });
            const preview = await h.ci.declaration.preview?.(
                { service: "orders-api", action: "rerun", run_id: 101 },
                new AbortController().signal,
            );
            assert.equal(
                preview?.fingerprint,
                digest("ci rerun", "orders-api", "github.com", null, "acme/orders-api", 101, 1, true),
            );
        } finally {
            h.close();
        }
    });

    test("a gh account that git.accounts maps, or a different one, is another fingerprint", async () => {
        const h = setupHarness();
        try {
            h.configure(ciSection());
            h.gh.on("run view", { json: RUN });
            h.gh.on("auth token", { stdout: TOKEN });
            const fingerprint = async () =>
                (
                    await h.ci.declaration.preview?.(
                        { service: "orders-api", action: "rerun", run_id: 101 },
                        new AbortController().signal,
                    )
                )?.fingerprint;
            const none = await fingerprint();
            h.jig.setSection("git", { accounts: { "github.com:acme/*": "acme-work" } });
            const work = await fingerprint();
            h.jig.setSection("git", { accounts: { "github.com:acme/*": "acme-other" } });
            const other = await fingerprint();
            assert.equal(new Set([none, work, other]).size, 3);
            assert.equal(
                work,
                digest("ci rerun", "orders-api", "github.com", "acme-work", "acme/orders-api", 101, 1, true),
            );
        } finally {
            h.close();
        }
    });

    test("an account changed after the preview is a changed preview, and nothing is sent", async () => {
        const h = setupHarness();
        try {
            h.configure(ciSection());
            h.gh.on("run view", { json: RUN });
            h.gh.on("run rerun", { stdout: "" });
            h.gh.on("auth token", { stdout: TOKEN });
            const result = await h.ci.call(
                { service: "orders-api", action: "rerun", run_id: 101 },
                { between: () => h.jig.setSection("git", { accounts: { "github.com:acme/*": "acme-work" } }) },
            );
            assert.match(
                result.error?.message ?? "",
                /^ci rerun of orders-api: changed since the preview\. Nothing was changed; run it again to see the new preview\.$/,
            );
            assert.equal(h.gh.callsOf("run rerun").length, 0);
        } finally {
            h.close();
        }
    });
});

describe("(M1) a kind that changed between the check and the send is refused", () => {
    const gitlabStaging = (t: TestContext): Promise<CiWorld> =>
        ciWorld(t, {
            section: withJobs({ staging: gitlabCi() }),
            responder: gitlabResponder(
                gitlabWorld({ pipelines: [pipeline(8, "failed")], jobs: { 8: [job(81, "unit", "failed")] } }),
            ),
            secrets: SECRETS,
        });

    test("a write is not sent: the environment was test when it was checked and is external now", async (t) => {
        const g = await gitlabStaging(t);
        g.h.jig.setKinds({ staging: "test" });
        const result = await g.call(
            { action: "rerun", environment: "staging", run_id: 8 },
            { allowed: true, between: () => g.h.jig.setKinds({ staging: "external" }) },
        );
        assert.equal(
            result.error?.message,
            "ci in staging: the environment was test when the call was checked and is external now. Nothing was run; run it again.",
        );
        assert.deepEqual(
            g.requests.filter((request) => request.method === "POST"),
            [],
        );
    });

    test("a read is refused too, since what Jig allowed was a read in that kind", async (t) => {
        const g = await gitlabStaging(t);
        g.h.jig.setKinds({ staging: "test" });
        const result = await g.call(
            { action: "runs", environment: "staging" },
            { between: () => g.h.jig.setKinds({ staging: "production" }) },
        );
        assert.match(
            result.error?.message ?? "",
            /the environment was test when the call was checked and is production now/,
        );
        assert.deepEqual(g.requests, [], "nothing was asked of the server");
    });

    test("a kind that did not change lets the call go, and a call nothing classified is not refused", async (t) => {
        const g = await gitlabStaging(t);
        g.h.jig.setKinds({ staging: "test" });
        ok(await g.call({ action: "rerun", environment: "staging", run_id: 8 }, { allowed: true }));
        const direct = await g.h.ci.tool.execute(
            { service: "orders-api", action: "runs", environment: "staging" },
            g.h.context(),
        );
        assert.match(direct.text, /^acme\/orders-api: 1 pipeline/);
    });
});

describe("(M1) writes run one after the other", () => {
    test("the ci tool does not hold the queue of Jig for a wait: it is not sequential", async (t) => {
        const g = await ciWorld(t, { ci: gitlabCi(), responder: gitlabPlain(), secrets: SECRETS });
        assert.equal(g.h.ci.tool.sequential, false);
    });

    test("a second write is not read or sent until the first has been sent and answered", async (t) => {
        const world = gitlabWorld({
            pipelines: [pipeline(8, "failed"), pipeline(9, "failed")],
            jobs: { 8: [job(81, "unit", "failed")], 9: [job(91, "unit", "failed")] },
        });
        const inner = gitlabResponder(world);
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const g = await ciWorld(t, {
            ci: gitlabCi(),
            secrets: SECRETS,
            responder: async (request, n): Promise<Answer> => {
                if (request.method === "POST" && request.path.endsWith("/pipelines/8/retry")) await gate;
                return inner(request, n) as Answer;
            },
        });
        const first = g.call({ action: "rerun", run_id: 8 }, { allowed: true });
        const second = g.call({ action: "rerun", run_id: 9 }, { allowed: true });
        for (let waited = 0; !g.requests.some((request) => request.method === "POST") && waited < 100; waited++) {
            await sleep(20);
        }
        await sleep(150);
        assert.ok(
            g.requests.some((request) => request.path.endsWith("/pipelines/8/retry")),
            "the first reached its send",
        );
        assert.deepEqual(
            g.requests.filter((request) => request.path.includes("/pipelines/9")),
            [],
            "the second has not asked the server anything yet",
        );
        release();
        ok(await first);
        ok(await second);
        const posts = g.requests.filter((request) => request.method === "POST").map((request) => request.path);
        assert.equal(posts.length, 2);
        assert.ok(
            posts[0]?.endsWith("/pipelines/8/retry") && posts[1]?.endsWith("/pipelines/9/retry"),
            posts.join(", "),
        );
        const firstOfSecond = g.requests.findIndex((request) => request.path.includes("/pipelines/9"));
        const sendOfFirst = g.requests.findIndex((request) => request.path.endsWith("/pipelines/8/retry"));
        assert.ok(sendOfFirst < firstOfSecond, "the first was sent before the second was planned");
        assert.deepEqual(world.retried, [8, 9]);
    });

    test("a write that fails does not stop the one behind it", async (t) => {
        const world = gitlabWorld({
            pipelines: [pipeline(8, "failed"), pipeline(9, "failed")],
            jobs: { 8: [job(81, "unit", "failed")], 9: [job(91, "unit", "failed")] },
        });
        const inner = gitlabResponder(world);
        const g = await ciWorld(t, {
            ci: gitlabCi(),
            secrets: SECRETS,
            responder: (request, n): Answer =>
                request.path.endsWith("/pipelines/8/retry")
                    ? { status: 500, json: { message: "boom" } }
                    : (inner(request, n) as Answer),
        });
        const [first, second] = await Promise.all([
            g.call({ action: "rerun", run_id: 8 }, { allowed: true }),
            g.call({ action: "rerun", run_id: 9 }, { allowed: true }),
        ]);
        assert.match(first.error?.message ?? "", /HTTP 500/);
        ok(second);
        assert.deepEqual(world.retried, [9]);
    });
});
