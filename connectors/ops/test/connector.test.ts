// The connector as a runtime sees it: its name and version, its three tools and how each is declared, the `ops`
// section, the watch kinds it registers, one runtime per connector, close(), and the rules about what the package may
// import and keep.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createOpsConnector, OPS_VERSION } from "../src/index.ts";
import { installFakeJig } from "./support/fake-jig.ts";
import { list, pod, workload } from "./support/fixtures.ts";
import { setupHarness } from "./support/harness.ts";
import { ROOT, sources } from "./support/sources.ts";

const POD = { service: "orders-api", environment: "staging" };

test("is named ops, at the package's version, with the ci, deploy and runtime tools and the ops section", () => {
    const connector = createOpsConnector();
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "connectors", "ops", "package.json"), "utf8"));
    assert.equal(connector.name, "ops");
    assert.equal(connector.version, OPS_VERSION);
    assert.equal(pkg.version, OPS_VERSION);
    assert.deepEqual(
        connector.tools.map((tool) => tool.tool),
        ["ci", "deploy", "runtime"],
    );
    assert.deepEqual(
        connector.sections?.map((section) => section.name),
        ["ops"],
    );
    const replace = connector.sections?.[0]?.replace ?? [];
    for (const key of ["services.*.ci.auth", "services.*.ci.trigger", "services.*.environments.*.deploy"]) {
        assert.ok(replace.includes(key), key);
    }
    assert.ok(connector.skillsDir?.endsWith(`${path.sep}skills`));
});

test("each tool is the connector's, uses no folder, and has a plain JSON Schema that refuses unknown keys", () => {
    const connector = createOpsConnector();
    const sequential = Object.fromEntries(connector.tools.map((tool) => [tool.tool, tool.sequential]));
    // deploy changes a cluster, one call at a time; ci queues its writes itself, so a wait never holds up a call.
    assert.deepEqual(sequential, { ci: false, deploy: true, runtime: false });
    for (const tool of connector.tools) {
        assert.equal(tool.plugin, "ops", tool.tool);
        assert.equal(tool.usesFolder, false, tool.tool);
        assert.deepEqual(JSON.parse(JSON.stringify(tool.input)), tool.input, `${tool.tool}: plain JSON`);
        assert.equal(tool.input.type, "object", tool.tool);
        assert.equal(tool.input.additionalProperties, false, tool.tool);
        const actions = (tool.input.properties as Record<string, { enum?: string[] }>).action?.enum ?? [];
        assert.equal(actions.includes("watch"), tool.tool !== "deploy", `${tool.tool}: a watch only reads`);
    }
});

test("register adds the ops-ci and ops-rollout watch kinds, once, and a second runtime is refused", () => {
    const connector = createOpsConnector();
    const first = installFakeJig();
    connector.register?.(first.api);
    assert.deepEqual([...first.kinds.keys()].sort(), ["ops-ci", "ops-rollout"]);
    for (const kind of first.kinds.values()) assert.equal(kind.plugin, "ops");
    connector.register?.(first.api);
    assert.equal(first.kinds.size, 2, "registering again with the same runtime changes nothing");
    const second = installFakeJig();
    assert.throws(() => connector.register?.(second.api), /one connector for each runtime/);
    assert.equal(second.kinds.size, 0);
});

test("a call classified before the connector is registered is an error of the connector, not invalid input", () => {
    const connector = createOpsConnector();
    const runtime = connector.tools.find((tool) => tool.tool === "runtime");
    assert.throws(
        () => runtime?.classify({ action: "pods", ...POD }),
        (error: unknown) =>
            error instanceof Error && !(error instanceof TypeError) && /not registered/.test(error.message),
    );
});

test("two connectors share nothing: each has its own runtime", () => {
    const one = createOpsConnector();
    const two = createOpsConnector();
    const a = installFakeJig();
    const b = installFakeJig();
    one.register?.(a.api);
    two.register?.(b.api);
    assert.equal(a.kinds.size, 2);
    assert.equal(b.kinds.size, 2);
});

test("close() ends a wait in flight at once, and the call says it was stopped", async () => {
    const h = setupHarness();
    try {
        h.cluster.answer({
            pods: list(pod("orders-api-0", { tag: "1.4.2" })),
            workloads: list(workload("orders-api")),
        });
        h.clock.afterSleep = () => void h.connector.close?.();
        const result = await h.runtime.call({ action: "rollout", ...POD, waitFor: "9.9.9", timeoutSec: 300 });
        assert.match(result.error?.message ?? "", /stopped|aborted/);
        assert.equal(h.clock.sleeps.length, 1, "no poll after close");
    } finally {
        h.close();
    }
});

test("the package keeps no state at module level", () => {
    for (const { file, text } of sources()) {
        assert.doesNotMatch(text, /^(?:export )?(?:let|var) /m, `${file}: a module-level variable`);
        assert.doesNotMatch(
            text,
            /^(?:export )?const \w+(?:: [^=]+)? = new (?:Map|WeakMap|WeakSet|AbortController)\b/m,
            `${file}: a module-level collection`,
        );
    }
});

test("the package imports nothing but node and Jig's own protocol, policy and runtime", () => {
    const allowed = /^(?:\.{1,2}\/|node:|@clawdbuilder\/jig-(?:protocol|policy|runtime)$)/;
    for (const { file, text } of sources()) {
        for (const [, specifier] of text.matchAll(/^(?:import|export)[^;]*? from "([^"]+)";/gms)) {
            assert.match(specifier as string, allowed, `${file} imports ${specifier}`);
        }
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "connectors", "ops", "package.json"), "utf8"));
    assert.deepEqual(Object.keys(pkg.dependencies).sort(), [
        "@clawdbuilder/jig-policy",
        "@clawdbuilder/jig-protocol",
        "@clawdbuilder/jig-runtime",
    ]);
    assert.equal(pkg.devDependencies, undefined);
});
