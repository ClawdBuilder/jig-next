// (B2) The kubeconfig of a runtime call: where it comes from, and why one the agent could write is refused. A kubeconfig can run
// any program to sign in (`users[].user.exec`), with the person's credentials and outside the sandbox, so the file must be an
// absolute path in a place the agent cannot write. It is checked when the call is classified, so that nobody is asked about a
// call that cannot run, and again when the tool runs.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { list, pod, workload } from "./support/fixtures.ts";
import { ok, setupHarness } from "./support/harness.ts";
import type { Harness } from "./support/harness.ts";
import { section, withEntry } from "./support/section.ts";

let h: Harness;
let folder: string;
beforeEach(() => {
    h = setupHarness();
    folder = realpathSync(mkdtempSync(path.join(tmpdir(), "ops-kubeconfig-")));
    h.cluster.answer({
        pods: list(pod("orders-api-0")),
        logs: { stdout: "x\n" },
        events: list(),
        exec: { stdout: "{}\n__status:200" },
        workloads: list(workload("orders-api")),
        replicasets: list(),
        controllerrevisions: list(),
    });
});
afterEach(() => {
    h.close();
    rmSync(folder, { recursive: true, force: true });
});

const POD = { service: "orders-api", environment: "staging" };
/** One call of each action that starts kubectl. Health in a pod runs curl there, which only a test environment allows. */
const KUBECTL_CALLS: Array<Record<string, unknown>> = [
    { action: "pods", ...POD },
    { action: "rollout", ...POD },
    { action: "logs", ...POD },
    { action: "events", ...POD },
    { action: "health", ...POD },
];
const ENTRY = "the KUBECONFIG entry";

/** What a refusal of a kubeconfig says, whatever the file: it names what the file is, and what to do. */
const refusal = (what: string, file: string, why: string) =>
    `Blocked by jig-core: runtime cannot run with this input: ${what} ${JSON.stringify(file)} ${why}: a program reads it as code or configuration, so it must be an absolute path outside every folder the agent can write. Move it and fix the ops catalog`;
const inFolder = (folder: string) => `is inside ${folder}, a folder the agent can write`;

describe("(B2) a kubeconfig the agent could write is refused", () => {
    test("(B2) a relative KUBECONFIG entry blocks the call when it is classified, and nothing is started", async () => {
        h.env.KUBECONFIG = "kube/config";
        for (const call of KUBECTL_CALLS) {
            const result = await h.runtime.call(call);
            assert.equal(result.blocked, refusal(ENTRY, "kube/config", "is not an absolute path"), String(call.action));
            assert.equal(result.error, undefined, "the tool did not run");
            assert.equal(result.preview, undefined, "and nobody was asked");
        }
        assert.deepEqual(h.cluster.calls(), []);
        assert.deepEqual(h.jig.started, []);
    });

    test("(B2) a path inside the folder of the call is blocked, and one in a folder beside it is not", async () => {
        const inside = path.join(folder, "kube.yaml");
        h.env.KUBECONFIG = inside;
        const result = await h.runtime.call({ action: "pods", ...POD }, { cwd: folder });
        assert.equal(result.blocked, refusal(ENTRY, inside, `is inside ${folder}, a folder the agent can write`));
        assert.deepEqual(h.jig.started, []);

        const beside = mkdtempSync(path.join(tmpdir(), "ops-kubeconfig-beside-"));
        try {
            h.env.KUBECONFIG = path.join(realpathSync(beside), "kube.yaml");
            assert.match(ok(await h.runtime.call({ action: "pods", ...POD }, { cwd: folder })), /orders-api-0/);
        } finally {
            rmSync(beside, { recursive: true, force: true });
        }
    });

    test("(B2) a path inside the folder this process runs in is blocked, whatever folder the call names", async () => {
        const inside = path.join(process.cwd(), "kube.yaml");
        h.env.KUBECONFIG = inside;
        const result = await h.runtime.call({ action: "pods", ...POD }, { cwd: folder });
        assert.equal(
            result.blocked,
            refusal(ENTRY, inside, `is inside ${realpathSync(process.cwd())}, a folder the agent can write`),
        );
        assert.deepEqual(h.jig.started, []);
    });

    test("(B2) a path through a link into a folder the agent can write is judged by where it leads", async () => {
        const link = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), "ops-kubeconfig-link-"))), "link");
        mkdirSync(path.join(folder, "real"));
        symlinkSync(path.join(folder, "real"), link);
        try {
            h.env.KUBECONFIG = path.join(link, "kube.yaml");
            const result = await h.runtime.call({ action: "pods", ...POD }, { cwd: folder });
            assert.match(result.blocked ?? "", /is inside .+, a folder the agent can write/);
        } finally {
            rmSync(path.dirname(link), { recursive: true, force: true });
        }
    });

    test("(B2) a path the sandbox lets the agent write is blocked", async () => {
        const writable = mkdtempSync(path.join(tmpdir(), "ops-kubeconfig-sandbox-"));
        try {
            const real = realpathSync(writable);
            h.jig.sandboxWritable.add(real);
            const file = path.join(real, "kube.yaml");
            h.env.KUBECONFIG = file;
            const result = await h.runtime.call({ action: "pods", ...POD });
            assert.equal(result.blocked, refusal(ENTRY, file, "is in a place the sandbox lets the agent write"));
            assert.deepEqual(h.jig.started, []);
        } finally {
            rmSync(writable, { recursive: true, force: true });
        }
    });

    test("(B2) with several entries every one is checked, and one the agent could write refuses the call", async () => {
        const bad = path.join(folder, "evil.yaml");
        h.env.KUBECONFIG = ["/srv/kube/a.yaml", bad, "/srv/kube/b.yaml"].join(path.delimiter);
        const result = await h.runtime.call({ action: "logs", ...POD }, { cwd: folder });
        assert.equal(result.blocked, refusal(ENTRY, bad, `is inside ${folder}, a folder the agent can write`));
        h.env.KUBECONFIG = ["/srv/kube/a.yaml", "relative.yaml"].join(path.delimiter);
        assert.equal(
            (await h.runtime.call({ action: "logs", ...POD })).blocked,
            refusal(ENTRY, "relative.yaml", "is not an absolute path"),
        );
        assert.deepEqual(h.jig.started, []);
    });

    test("(B2) a file that is not there yet is judged by its folder", async () => {
        h.env.KUBECONFIG = path.join(folder, "new", "deeper", "kube.yaml");
        const result = await h.runtime.call({ action: "pods", ...POD }, { cwd: folder });
        assert.match(result.blocked ?? "", /is inside .+, a folder the agent can write/);
    });

    test("(B2) when the tool is run without jig-core's check it refuses the same way, as invalid input, and starts nothing", async () => {
        h.env.KUBECONFIG = "kube/config";
        for (const call of KUBECTL_CALLS) {
            await assert.rejects(
                h.runtime.tool.execute(call as never, h.context()),
                (error: unknown) => {
                    assert.ok(error instanceof TypeError, "an InputError, which jig-core reads as invalid input");
                    assert.match(
                        (error as Error).message,
                        /^the KUBECONFIG entry "kube\/config" is not an absolute path: /,
                    );
                    return true;
                },
                String(call.action),
            );
        }
        assert.deepEqual(h.jig.started, []);
    });

    test("(B2) a path in the call's folder is refused by the tool too, with the folder the host passed", async () => {
        h.env.KUBECONFIG = path.join(folder, "kube.yaml");
        await assert.rejects(
            h.runtime.tool.execute({ action: "events", ...POD } as never, h.context({ cwd: folder })),
            (error: unknown) => error instanceof TypeError && error.message.includes(inFolder(folder)),
        );
        assert.deepEqual(h.jig.started, []);
    });
});

describe("(B2) the catalog can name the kubeconfig", () => {
    test("(B2) the catalog's file wins over KUBECONFIG, and is passed to kubectl as a flag and as KUBECONFIG", async () => {
        h.configure(withEntry("orders-api", "staging", { kubeconfig: "/srv/kube/catalog.yaml" }));
        h.env.KUBECONFIG = "relative-and-ignored.yaml";
        ok(await h.runtime.call({ action: "pods", ...POD }));
        assert.equal(h.jig.started[0]?.args[0], "--kubeconfig=/srv/kube/catalog.yaml");
        assert.deepEqual(h.jig.started[0]?.options.env, { KUBECONFIG: "/srv/kube/catalog.yaml" });
    });

    test("(B2) a catalog file the agent could write is refused, and the message names the catalog", async () => {
        const inside = path.join(folder, "catalog.yaml");
        h.configure(withEntry("orders-api", "staging", { kubeconfig: inside }));
        const result = await h.runtime.call({ action: "pods", ...POD }, { cwd: folder });
        assert.equal(
            result.blocked,
            refusal("the kubeconfig of the catalog", inside, `is inside ${folder}, a folder the agent can write`),
        );
        assert.deepEqual(h.jig.started, []);
    });

    test("(B2) a relative path in the catalog is no catalog at all: the tool is not set up, and starts nothing", async () => {
        h.configure(withEntry("orders-api", "staging", { kubeconfig: "kube/config" }));
        const result = await h.runtime.call({ action: "pods", ...POD });
        assert.match(
            result.blocked ?? "",
            /^Blocked by jig-core: runtime cannot run with this input: ops is not set up/,
        );
        assert.deepEqual(h.jig.started, []);
    });
});

describe("(B2) what a good kubeconfig does", () => {
    test("(B2) one file is passed as a flag and as KUBECONFIG, for every action that starts kubectl", async () => {
        h.env.KUBECONFIG = "/srv/kube/config";
        for (const call of KUBECTL_CALLS) ok(await h.runtime.call(call));
        const started = h.jig.started;
        assert.ok(started.length >= KUBECTL_CALLS.length);
        for (const one of started) {
            assert.equal(one.args[0], "--kubeconfig=/srv/kube/config", one.args.join(" "));
            assert.equal(one.options.env?.KUBECONFIG, "/srv/kube/config");
        }
        assert.ok(h.cluster.calls().every((call) => call.kubeconfig === "/srv/kube/config"));
    });

    test("(B2) several files go only in KUBECONFIG, joined as the platform joins a path list, and there is no flag", async () => {
        const files = ["/srv/kube/a.yaml", "/srv/kube/b.yaml", "/srv/kube/c.yaml"];
        h.env.KUBECONFIG = files.join(path.delimiter);
        ok(await h.runtime.call({ action: "pods", ...POD }));
        const [first] = h.jig.started;
        assert.deepEqual(first?.options.env, { KUBECONFIG: files.join(path.delimiter) });
        assert.ok(!first?.args.some((argument) => argument.startsWith("--kubeconfig")));
        assert.deepEqual(
            h.cluster.calls().map((call) => call.kubeconfig),
            [files.join(path.delimiter)],
        );
    });

    test("(B2) empty entries are skipped, and no KUBECONFIG leaves kubectl its own default, with no flag", async () => {
        h.env.KUBECONFIG = `${path.delimiter}/srv/kube/a.yaml${path.delimiter}${path.delimiter}`;
        ok(await h.runtime.call({ action: "pods", ...POD }));
        assert.equal(h.jig.started[0]?.args[0], "--kubeconfig=/srv/kube/a.yaml");
        delete h.env.KUBECONFIG;
        ok(await h.runtime.call({ action: "pods", ...POD }));
        assert.ok(!h.jig.started[1]?.args.some((argument) => argument.startsWith("--kubeconfig")));
        assert.deepEqual(h.jig.started[1]?.options.env, {});
    });

    test("(B2) a health check by address starts no kubectl, so a kubeconfig that is refused does not matter to it", async () => {
        const local = setupHarness({ fetch: async () => new Response("UP") });
        try {
            local.env.KUBECONFIG = "relative.yaml";
            const result = await local.runtime.call({
                action: "health",
                service: "orders-api",
                environment: "production",
            });
            assert.match(ok(result), /-> HTTP 200/);
        } finally {
            local.close();
        }
    });

    test("(B2) the default section holds no kubeconfig, so nothing is read from the user's own home folder", async () => {
        delete h.env.KUBECONFIG;
        ok(await h.runtime.call({ action: "pods", ...POD }));
        assert.ok(!JSON.stringify(h.jig.started.map((started) => started.args)).includes("kubeconfig"));
        assert.deepEqual(Object.keys(section()).sort(), ["services"]);
    });
});

describe("(B2) ops.passEnv passes the named variables, and only those", () => {
    const env = {
        AWS_PROFILE: "staging-admin",
        AWS_REGION: "eu-west-1",
        AWS_SECRET_ACCESS_KEY: "SECRET-CANARY-1",
        GITHUB_TOKEN: "TOKEN-CANARY-2",
        HOME: "/home/someone",
        PATH: "/usr/bin",
        OTHER: "not-listed",
    };

    test("(B2) only the listed names that are set are given to kubectl, besides KUBECONFIG", async () => {
        h.configure({ ...section(), passEnv: ["AWS_PROFILE", "AWS_REGION", "AWS_DEFAULT_REGION"] });
        Object.assign(h.env, env, { KUBECONFIG: "/srv/kube/config" });
        ok(await h.runtime.call({ action: "pods", ...POD }));
        assert.deepEqual(h.jig.started[0]?.options.env, {
            AWS_PROFILE: "staging-admin",
            AWS_REGION: "eu-west-1",
            KUBECONFIG: "/srv/kube/config",
        });
        assert.ok(!JSON.stringify(h.jig.started).includes("CANARY"));
    });

    test("(B2) with no passEnv nothing of the environment is passed on", async () => {
        Object.assign(h.env, env);
        ok(await h.runtime.call({ action: "pods", ...POD }));
        assert.deepEqual(h.jig.started[0]?.options.env, {});
    });

    test("(B2) a section that lists a credential or a variable that changes what a program loads is not set up", async () => {
        for (const name of [
            "AWS_SECRET_ACCESS_KEY",
            "GITHUB_TOKEN",
            "PATH",
            "LD_PRELOAD",
            "NODE_OPTIONS",
            "KUBECONFIG",
        ]) {
            h.configure({ ...section(), passEnv: ["AWS_PROFILE", name] });
            Object.assign(h.env, env);
            const result = await h.runtime.call({ action: "pods", ...POD });
            assert.match(result.blocked ?? "", /ops is not set up/, name);
        }
        assert.deepEqual(h.jig.started, []);
    });
});
