// `ops.watch.auto`: off by default; after a successful deploy or CI write it starts an `ops-rollout` or `ops-ci` watch
// from the known version or the id in the reply, and is fail-soft when no daemon runs, a rule refuses, a kubeconfig is
// session-only, a passEnv value cannot be kept, or the CI reply does not name what to follow.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { ok, setupHarness } from "./support/harness.ts";
import type { Harness } from "./support/harness.ts";
import { ciWorld } from "./support/ci-world.ts";
import { gitlabResponder, gitlabWorld, job, pipeline, TOKEN as GITLAB_TOKEN } from "./support/fake-gitlab.ts";
import { jenkinsResponder, jenkinsWorld, build as jkBuild, TOKEN as JENKINS_TOKEN } from "./support/fake-jenkins.ts";
import {
    concourseResponder,
    concourseWorld,
    build as ccBuild,
    TOKEN as CONCOURSE_TOKEN,
} from "./support/fake-concourse.ts";
import { history, values } from "./support/fixtures.ts";
import { ciSection, concourseCi, gitlabCi, jenkinsCi, section, withCi, withoutEnvironment } from "./support/section.ts";
import type { Raw } from "./support/section.ts";
import { BILLING, billing, deployHarness, ORDERS, orders } from "./support/worlds.ts";
import { NOW } from "./support/clock.ts";
import { watchSpecForWrite } from "../src/ci/watch-call.ts";

const auto = (extra: Raw = {}): Raw => section({ watch: { auto: true }, ...extra });

let h: Harness;
beforeEach(() => {
    h = deployHarness();
});
afterEach(() => h.close());

describe("ops.watch.auto after deploy writes", () => {
    test("off by default: a successful deploy starts no watch", async () => {
        h.configure(section());
        h.cluster.answer(orders("1.4.2"));
        const result = await h.deploy.call({ action: "run", ...ORDERS, version: "1.4.3" });
        assert.match(ok(result), /^Started the deploy of 1\.4\.3 to orders-api in staging with helm/);
        assert.deepEqual(h.jig.watches, []);
    });

    test("after a deploy run it starts an ops-rollout watch with the version, env, passEnv and watch times", async () => {
        h.configure(auto({ passEnv: ["AWS_PROFILE"] }));
        h.env.AWS_PROFILE = "staging-reader";
        h.cluster.answer(orders("1.4.2"));
        const result = await h.deploy.call({ action: "run", ...ORDERS, version: "1.4.3" });
        const text = ok(result);
        assert.match(text, /Started watch watch-1: rollout of orders-api to 1\.4\.3 in staging/);
        assert.match(text, /check it with the `jig` tool, action `watch_show`/);
        const started = h.jig.watches[0];
        assert.equal(started?.kind, "ops-rollout");
        assert.deepEqual(started?.spec, {
            service: "orders-api",
            environment: "staging",
            version: "1.4.3",
            startedAt: NOW,
            deadline: NOW + 60 * 60_000 - 20_000,
            env: { AWS_PROFILE: "staging-reader" },
        });
        assert.equal(started?.timeoutMinutes, 60);
        assert.equal(started?.stallMinutes, 30);
        assert.deepEqual(h.jig.facts.get(result.id), [
            {
                service: "orders-api",
                environment: "staging",
                method: "helm",
                outcome: "started",
                version: "1.4.3",
                revision: 5,
            },
        ]);
        assert.equal((result.details as Record<string, unknown> | undefined)?.watch, undefined);
    });

    test("after a rollback with a known version it watches that version; without one it says why", async () => {
        const helmWorld = (more = {}) =>
            orders("1.4.3", {
                helmHistory: history({ revision: 4 }, { revision: 5, status: "deployed" }),
                helmGetValues: values("1.4.2"),
                helmRollback: { stdout: "ok\n" },
                ...more,
            });
        h.configure(auto());
        h.cluster.answer(helmWorld());
        ok(await h.deploy.call({ action: "rollback", ...ORDERS }));
        assert.equal(h.jig.watches.length, 1);
        assert.equal((h.jig.watches[0]?.spec as { version?: string } | undefined)?.version, "1.4.2");
        h.jig.watches.length = 0;
        h.cluster.answer(helmWorld({ helmGetValues: values() }));
        const result = await h.deploy.call({ action: "rollback", ...ORDERS });
        assert.match(ok(result), /No watch was started: the previous version could not be read/);
        assert.deepEqual(h.jig.watches, []);
    });

    test("after a kubectl-image deploy it watches too", async () => {
        h.configure(auto());
        h.cluster.answer(billing("2.0.0"));
        ok(await h.deploy.call({ action: "run", ...BILLING, version: "2.1.0" }));
        assert.equal((h.jig.watches[0]?.spec as { version?: string } | undefined)?.version, "2.1.0");
    });

    test("a failed or unknown deploy starts no watch", async () => {
        h.configure(auto());
        h.cluster.answer({ ...orders("1.4.2"), helmUpgrade: { code: 1, stderr: "upgrade failed" } });
        const failed = await h.deploy.call({ action: "run", ...ORDERS, version: "1.4.3" });
        assert.ok(failed.error !== undefined);
        assert.deepEqual(h.jig.watches, []);
    });

    test("no daemon, a denied watch, a capacity refusal or a session-only kubeconfig leaves the deploy successful", async () => {
        h.configure(auto());
        h.cluster.answer(orders("1.4.2"));
        const failure = async (message: string) => {
            const original = h.jig.api.watches.start;
            h.jig.api.watches.start = () => Promise.reject(new Error(message));
            try {
                const result = await h.deploy.call({ action: "run", ...ORDERS, version: "1.4.3" });
                const text = ok(result);
                assert.match(text, /^Started the deploy of 1\.4\.3/);
                assert.match(
                    text,
                    new RegExp(`No watch was started: ${message.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
                );
                assert.deepEqual(h.jig.watches, []);
            } finally {
                h.jig.api.watches.start = original;
            }
        };
        await failure("no Jig daemon runs, and it is what keeps watches");
        await failure("Jig's rules do not allow this watch: denied");
        await failure("6 of 6 watches are kept (daemon.watches.maxActive)");

        h.env.KUBECONFIG = "/srv/kube/config";
        const result = await h.deploy.call({ action: "run", ...ORDERS, version: "1.4.3" });
        const text = ok(result);
        assert.match(
            text,
            /No watch was started: runtime watch is refused for orders-api in staging: KUBECONFIG is set/,
        );
        assert.deepEqual(h.jig.watches, []);
    });

    test("a passEnv value that cannot be kept leaves the deploy successful with a note", async () => {
        h.configure(auto({ passEnv: ["AWS_PROFILE"] }));
        h.env.AWS_PROFILE = "two\nlines";
        h.cluster.answer(orders("1.4.2"));
        const result = await h.deploy.call({ action: "run", ...ORDERS, version: "1.4.3" });
        const text = ok(result);
        assert.match(text, /^Started the deploy of 1\.4\.3/);
        assert.match(
            text,
            /No watch was started: auto watch: the value of AWS_PROFILE \(ops\.passEnv\) cannot be kept/,
        );
        assert.deepEqual(h.jig.watches, []);
    });
});

describe("ops.watch.auto after CI writes", () => {
    const run = { name: "CI", status: "completed", attempt: 1, headBranch: "feature/one" };

    test("GitHub rerun starts an ops-ci watch for the run; off by default it starts none", async () => {
        const off = setupHarness();
        try {
            off.configure(ciSection());
            off.gh.on("run view", { json: run });
            off.gh.on("run rerun", { stdout: "" });
            ok(await off.ci.call({ service: "orders-api", action: "rerun", run_id: 101 }));
            assert.deepEqual(off.jig.watches, []);
        } finally {
            off.close();
        }
        const h = setupHarness();
        try {
            h.configure(ciSection({ watch: { auto: true } }));
            h.gh.on("run view", { json: run });
            h.gh.on("run rerun", { stdout: "" });
            const result = await h.ci.call({ service: "orders-api", action: "rerun", run_id: 101 });
            assert.match(ok(result), /^Started a rerun of the failed jobs of run #101/);
            assert.match(ok(result), /Started watch watch-1: /);
            const started = h.jig.watches[0];
            assert.equal(started?.kind, "ops-ci");
            assert.deepEqual(started?.spec, {
                system: "github-actions",
                service: "orders-api",
                runId: 101,
                finish: { kind: "run" },
            });
            assert.deepEqual(h.jig.facts.get(result.id)?.[0], { outcome: "started" });
        } finally {
            h.close();
        }
    });

    test("GitLab rerun and trigger start watches for the pipeline in the reply", async (t) => {
        const world = gitlabWorld({
            pipelines: [pipeline(8, "failed")],
            jobs: { 8: [job(81, "unit", "failed")] },
        });
        const raw = withoutEnvironment(withCi(gitlabCi(), { watch: { auto: true } }), "orders-api", "production");
        const g = await ciWorld(t, {
            section: raw,
            responder: gitlabResponder(world),
            secrets: { "env:GITLAB_TOKEN": GITLAB_TOKEN },
        });
        ok(await g.call({ action: "rerun", run_id: 8 }));
        assert.equal(g.h.jig.watches.length, 1);
        assert.deepEqual(g.h.jig.watches[0]?.spec, {
            system: "gitlab",
            service: "orders-api",
            pipelineId: 8,
            finish: { kind: "pipeline" },
            since: NOW,
        });
        g.h.jig.watches.length = 0;
        ok(await g.call({ action: "trigger", ref: "main" }));
        assert.equal(g.h.jig.watches.length, 1);
        assert.deepEqual(g.h.jig.watches[0]?.spec, {
            system: "gitlab",
            service: "orders-api",
            pipelineId: 9,
            finish: { kind: "pipeline" },
            since: NOW,
        });
    });

    test("Concourse trigger watches a build only when the reply names it; Jenkins trigger says why none started", async (t) => {
        const world = concourseWorld({ builds: [ccBuild(120, "succeeded")] });
        const raw = withoutEnvironment(withCi(concourseCi(), { watch: { auto: true } }), "orders-api", "production");
        const c = await ciWorld(t, {
            section: raw,
            responder: concourseResponder(world),
            secrets: { "env:CONCOURSE_TOKEN": CONCOURSE_TOKEN },
        });
        ok(await c.call({ action: "trigger" }));
        assert.equal(c.h.jig.watches.length, 1);
        assert.deepEqual(c.h.jig.watches[0]?.spec, {
            system: "concourse",
            service: "orders-api",
            build: "21",
            finish: { kind: "build" },
        });

        const jworld = jenkinsWorld({ builds: [jkBuild(12, "SUCCESS")] });
        const jraw = withoutEnvironment(withCi(jenkinsCi(), { watch: { auto: true } }), "orders-api", "production");
        const j = await ciWorld(t, {
            section: jraw,
            responder: jenkinsResponder(jworld),
            secrets: { "env:JENKINS_TOKEN": JENKINS_TOKEN },
        });
        const result = await j.call({ action: "trigger" });
        assert.match(
            ok(result),
            /No watch was started: the CI reply did not name the run, pipeline or build to follow/,
        );
        assert.deepEqual(j.h.jig.watches, []);
    });

    test("a CI write that fails, or a watch refusal, keeps the write's result and starts nothing", async () => {
        const h = setupHarness();
        try {
            h.configure(ciSection({ watch: { auto: true } }));
            h.gh.on("run view", { json: run });
            h.gh.on("run rerun", { stdout: "" });
            h.jig.api.watches.start = () => Promise.reject(new Error("Jig's rules do not allow this watch: denied"));
            const result = await h.ci.call({ service: "orders-api", action: "rerun", run_id: 101 });
            assert.match(ok(result), /^Started a rerun/);
            assert.match(ok(result), /No watch was started: Jig's rules do not allow this watch: denied/);
            assert.deepEqual(h.jig.facts.get(result.id)?.[0], { outcome: "started" });
            assert.deepEqual(h.jig.watches, []);

            h.gh.on("run view", { json: { ...run, status: "in_progress" } });
            const refused = await h.ci.call({ service: "orders-api", action: "rerun", run_id: 101 });
            assert.ok(refused.error !== undefined);
            assert.deepEqual(h.jig.watches, []);
        } finally {
            h.close();
        }
    });

    test("watchSpecForWrite only takes the run, pipeline or build the reply named", () => {
        const service = (ci: Raw) => ({ name: "orders-api", ci }) as never;
        assert.deepEqual(watchSpecForWrite({ service: service({ system: "github-actions" }) }, { run: 101 }, NOW), {
            system: "github-actions",
            service: "orders-api",
            runId: 101,
            finish: { kind: "run" },
        });
        assert.equal(
            watchSpecForWrite({ service: service({ system: "github-actions" }) }, { lost: true }, NOW),
            undefined,
        );
        assert.deepEqual(watchSpecForWrite({ service: service({ system: "gitlab" }) }, { pipeline: 9 }, NOW), {
            system: "gitlab",
            service: "orders-api",
            pipelineId: 9,
            finish: { kind: "pipeline" },
            since: NOW,
        });
        assert.equal(watchSpecForWrite({ service: service({ system: "gitlab" }) }, { pipeline: 0 }, NOW), undefined);
        assert.equal(
            watchSpecForWrite({ service: service({ system: "concourse" }) }, { build: "20.1" }, NOW)?.system,
            "concourse",
        );
        assert.equal(watchSpecForWrite({ service: service({ system: "concourse" }) }, {}, NOW), undefined);
        assert.equal(watchSpecForWrite({ service: service({ system: "jenkins" }) }, { status: 201 }, NOW), undefined);
    });
});
