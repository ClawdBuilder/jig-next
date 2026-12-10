// `sandbox.canWrite`: what a connector asks before it trusts a file a command could have written, such as a kubeconfig
// or a Helm chart. No sandbox, or one that is off, means no: the question is about the sandbox's own rules.
import assert from "node:assert/strict";
import { test } from "node:test";
import { world } from "./support.ts";

test("with no sandbox registered, nothing is writable by the sandbox", () => {
    const runtime = world().runtime();
    assert.equal(runtime.api.sandbox.canWrite?.("/srv/kube/config"), false);
});

test("an active sandbox answers for itself, and one that is off answers no", () => {
    const runtime = world().runtime();
    const provider = { active: true, canWrite: (real: string) => real.startsWith("/work/") };
    runtime.api.sandbox.register(provider);
    assert.equal(runtime.api.sandbox.canWrite?.("/work/chart"), true);
    assert.equal(runtime.api.sandbox.canWrite?.("/srv/chart"), false);
    provider.active = false;
    assert.equal(runtime.api.sandbox.canWrite?.("/work/chart"), false);
});

test("a sandbox that cannot answer counts as one that can write, so a careful caller refuses", () => {
    const runtime = world().runtime();
    runtime.api.sandbox.register({
        active: true,
        canWrite: () => {
            throw new Error("the rules could not be read");
        },
    });
    assert.equal(runtime.api.sandbox.canWrite?.("/srv/chart"), true);
});
