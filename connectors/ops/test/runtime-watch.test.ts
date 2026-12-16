// `runtime watch`: the spec it makes of a call, and the two things only the session knows and the program that polls does not:
// which kubeconfig its kubectl reads, and the variables `ops.passEnv` names.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { ROLLOUT_KIND } from "../src/index.ts";
import { parseRolloutSpec } from "../src/watch.ts";
import { NOW } from "./support/clock.ts";
import { ok } from "./support/harness.ts";
import type { Harness } from "./support/harness.ts";
import { section, withEnvironment } from "./support/section.ts";
import { deployHarness, orders } from "./support/worlds.ts";

const WATCH = { action: "watch", service: "orders-api", environment: "staging", waitFor: "1.4.3" };
const MINUTE = 60_000;

let h: Harness;
beforeEach(() => {
    h = deployHarness();
});
afterEach(() => h.close());

interface Kind {
    parseSpec(raw: unknown): unknown;
    poll(spec: unknown, state: unknown, signal: AbortSignal): Promise<{ done?: { outcome: string } }>;
}
const kind = () => h.jig.kinds.get(ROLLOUT_KIND) as unknown as Kind;
const saved = (): unknown => JSON.parse(JSON.stringify(h.jig.watches.at(-1)?.spec)) as unknown;

/** The section with a kubeconfig in the catalog for staging, or `passEnv`. */
const withKubeconfig = (kubeconfig: string) =>
    withEnvironment("orders-api", "staging", {
        runtime: {
            kubernetes: {
                context: "test-cluster",
                namespace: "orders-staging",
                selector: "app=orders-api",
                kubeconfig,
            },
        },
    });

describe("the call", () => {
    test("is a read in its environment, starts no kubectl, and keeps names only", async () => {
        const result = await h.runtime.call({ ...WATCH, timeoutMinutes: 20 });
        const text = ok(result);
        assert.deepEqual(result.cls, { action: "watch", environment: "staging", effect: "read" });
        const [started] = h.jig.watches;
        assert.equal(started?.kind, ROLLOUT_KIND);
        assert.deepEqual([started?.timeoutMinutes, started?.stallMinutes], [20, 20]);
        assert.deepEqual(saved(), {
            service: "orders-api",
            environment: "staging",
            version: "1.4.3",
            startedAt: NOW,
            // The kind ends two polls before the watch is ended for it, so that it can say how far the rollout got.
            deadline: NOW + 20 * MINUTE - 20_000,
        });
        assert.deepEqual(kind().parseSpec(saved()), saved());
        assert.ok(text.startsWith(`Started watch ${started?.id}: rollout of orders-api to 1.4.3 in staging`), text);
        assert.match(text, /action `watches`/);
        assert.deepEqual(h.cluster.calls(), []);
    });

    test("takes the shortest and the longest time", async () => {
        for (const timeoutMinutes of [1, 1440]) {
            ok(await h.runtime.call({ ...WATCH, timeoutMinutes }));
            assert.doesNotThrow(() => kind().parseSpec(saved()));
        }
    });

    test("needs a version, and takes nothing of another action", async () => {
        const said = async (input: Record<string, unknown>) =>
            (await h.runtime.call({ ...WATCH, ...input })).blocked ?? "";
        assert.match(await said({ waitFor: undefined }), /runtime watch needs waitFor/);
        assert.match(await said({ waitFor: "a b" }), /waitFor/);
        assert.match(await said({ timeoutSec: 60 }), /runtime watch does not use timeoutSec/);
        assert.match(await said({ timeoutMinutes: 0 }), /timeoutMinutes must be a whole number from 1 to 1440/);
        assert.match(await said({ action: "rollout", timeoutMinutes: 5 }), /does not use timeoutMinutes/);
        assert.deepEqual(h.jig.watches, []);
    });

    test("works in production, where a rollout may be read", async () => {
        const result = await h.runtime.call({ ...WATCH, environment: "production" });
        ok(result);
        assert.deepEqual(result.cls, { action: "watch", environment: "production", effect: "read" });
    });
});

describe("the kubeconfig", () => {
    test("is refused when only this session's KUBECONFIG names it, before anyone is asked and in the call itself", async () => {
        h.env.KUBECONFIG = "/srv/kube/config";
        const result = await h.runtime.call(WATCH);
        assert.match(
            result.blocked ?? "",
            /KUBECONFIG is set in this session.*Add "kubeconfig" to its runtime\.kubernetes/,
        );
        await assert.rejects(
            async () => h.runtime.tool.execute(WATCH, h.context()),
            /runtime watch is refused for orders-api in staging: KUBECONFIG is set/,
        );
        assert.deepEqual(h.jig.watches, []);
        h.cluster.answer(orders("1.4.2"));
        ok(await h.runtime.call({ action: "pods", service: "orders-api", environment: "staging" }));
    });

    test("is the catalog's when it names one, whatever the session has", async () => {
        h.configure(withKubeconfig("/srv/kube/staging"));
        h.env.KUBECONFIG = "/srv/kube/config";
        ok(await h.runtime.call(WATCH));
        assert.equal(JSON.stringify(saved()).includes("/srv/kube"), false, "the path stays in the catalog");
    });

    test("an empty KUBECONFIG is none", async () => {
        h.env.KUBECONFIG = "";
        ok(await h.runtime.call(WATCH));
    });
});

describe("the variables of ops.passEnv", () => {
    const poll = async () => kind().poll(kind().parseSpec(saved()), undefined, new AbortController().signal);
    const started = (): Array<string | undefined> => h.jig.started.map((one) => one.options.env?.AWS_PROFILE);

    test("are kept as the session has them, and a poll gives them to kubectl though its own program has none", async () => {
        h.configure(section({ passEnv: ["AWS_PROFILE", "AWS_REGION"] }));
        h.env.AWS_PROFILE = "staging-reader";
        h.env.HOME_PLANET = "not listed";
        ok(await h.runtime.call(WATCH));
        assert.deepEqual((saved() as { env?: unknown }).env, { AWS_PROFILE: "staging-reader" });
        delete h.env.AWS_PROFILE;
        h.cluster.answer(orders("1.4.3"));
        assert.equal((await poll()).done?.outcome, "passed");
        assert.ok(started().length > 0);
        assert.ok(started().every((value) => value === "staging-reader"));
    });

    test("one the catalog no longer names is not passed on", async () => {
        h.configure(section({ passEnv: ["AWS_PROFILE"] }));
        h.env.AWS_PROFILE = "staging-reader";
        ok(await h.runtime.call(WATCH));
        h.configure(section({ passEnv: [] }));
        h.cluster.answer(orders("1.4.3"));
        await poll();
        assert.ok(started().length > 0);
        assert.ok(started().every((value) => value === undefined));
    });

    test("a value that cannot be kept is refused by name, and never repeated", async () => {
        h.configure(section({ passEnv: ["AWS_PROFILE"] }));
        for (const value of ["two\nlines", "x".repeat(1025)]) {
            h.env.AWS_PROFILE = value;
            const result = await h.runtime.call(WATCH);
            const said = result.blocked ?? result.error?.message ?? "";
            assert.match(said, /the value of AWS_PROFILE \(ops\.passEnv\) cannot be kept/);
            assert.equal(said.includes(value), false);
        }
        assert.deepEqual(h.jig.watches, []);
    });

    test("a saved watch cannot name a variable the catalog would refuse", () => {
        const spec = {
            service: "orders-api",
            environment: "staging",
            version: "1.4.3",
            startedAt: NOW,
            deadline: NOW + 5 * MINUTE,
        };
        assert.deepEqual(parseRolloutSpec({ ...spec, env: { AWS_PROFILE: "x" } }, NOW), {
            ...spec,
            env: { AWS_PROFILE: "x" },
        });
        for (const env of [
            { KUBECONFIG: "/tmp/mine" },
            { PATH: "/tmp" },
            { LD_PRELOAD: "/tmp/mine.so" },
            { GITHUB_TOKEN: "x" },
            { "A B": "x" },
            { AWS_PROFILE: 5 },
            { AWS_PROFILE: "two\nlines" },
            ["AWS_PROFILE"],
            "AWS_PROFILE",
            Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`NAME_${index}`, "x"])),
        ]) {
            assert.throws(() => parseRolloutSpec({ ...spec, env }, NOW), /env/, JSON.stringify(env).slice(0, 60));
        }
    });
});
