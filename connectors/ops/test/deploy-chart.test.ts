// Where the chart and the values file of a Helm deploy come from (B1), and that the version is text helm cannot read as
// anything else (M2). A chart is code that helm runs with the person's cluster credentials, so the catalog may name only a
// chart whose content the agent cannot change, and the plan holds a hash of the local files so that a byte changed after the
// preview refuses the run.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { validateOps } from "../src/catalog.ts";
import { chartKind } from "../src/deploy/chart.ts";
import { NEUTRAL_CWD } from "../src/values.ts";
import { history, values } from "./support/fixtures.ts";
import { ok } from "./support/harness.ts";
import type { Harness } from "./support/harness.ts";
import { withDeploy, withEnvironment } from "./support/section.ts";
import type { Raw } from "./support/section.ts";
import { chartWorld, deployHarness, ORDERS, orders } from "./support/worlds.ts";
import type { ChartWorld } from "./support/worlds.ts";

const AT = "ops.services.orders-api.environments.staging.deploy";

/** The errors of a catalog whose orders-api in staging deploys with this Helm deploy (the release is filled in). */
const errorsOf = (deploy: Raw): string[] =>
    validateOps(
        withEnvironment("orders-api", "staging", { deploy: { method: "helm", release: "orders-api", ...deploy } }),
    );

describe("(B1) where a chart comes from: the catalog", () => {
    let files: ChartWorld;
    beforeEach(() => void (files = chartWorld()));
    afterEach(() => files.remove());

    test("(B1) a chart is an address of an OCI registry, a chart of a repository with its exact version, or an absolute path", () => {
        assert.deepEqual(
            errorsOf({ chart: "oci://registry.example.com/charts/orders-api", chartVersion: "1.2.3" }),
            [],
        );
        assert.deepEqual(errorsOf({ chart: "acme/orders-api", chartVersion: "0.3.1" }), []);
        assert.deepEqual(errorsOf({ chart: "acme/orders-api", chartVersion: "v1.2.3-rc.1+build.5" }), []);
        assert.deepEqual(errorsOf({ chart: files.chart }), []);
        assert.deepEqual(errorsOf({ chart: files.archive }), []);
        assert.equal(chartKind("oci://registry.example.com/charts/orders-api"), "oci");
        assert.equal(chartKind("acme/orders-api"), "repository");
        assert.equal(chartKind(files.chart), "local");
    });

    test("(B1) a path that is not absolute is refused as a chart, because helm starts in the root of the filesystem and would read it from there", () => {
        for (const chart of [
            "deploy/chart/templates",
            "./chart",
            "../chart",
            "chart",
            "~/chart",
            "--repo/chart",
            "/srv/charts/../orders-api",
            "/srv/charts/./orders-api",
            "/srv//charts/orders-api",
            "file:///srv/charts/orders-api",
            "https://example.com/orders-api-0.3.1.tgz",
        ]) {
            const errors = errorsOf({ chart });
            assert.equal(errors.length > 0, true, chart);
            assert.match(errors.join("\n"), /deploy\.chart: must be the chart: an OCI address/, chart);
        }
        assert.equal(chartKind("./chart"), undefined);
    });

    test("(B1) a chart of a repository or an address needs the exact version of the chart, and a range is no version", () => {
        assert.deepEqual(errorsOf({ chart: "acme/orders-api" }), [
            `${AT}.chartVersion: required for a chart of a repository or an address, the exact version of the chart, such as 1.4.0 (a range would deploy whatever is newest when it runs)`,
        ]);
        assert.match(
            errorsOf({ chart: "oci://registry.example.com/charts/orders-api" }).join("\n"),
            /chartVersion: required for a chart of a repository or an address/,
        );
        for (const chartVersion of [
            "^1.2.0",
            "~1.2",
            "1.2",
            "latest",
            "*",
            ">=1.0.0",
            "1.2.x",
            "",
            "1.2.3 ",
            "1.2.3,1.2.4",
        ]) {
            assert.match(
                errorsOf({ chart: "acme/orders-api", chartVersion }).join("\n"),
                /chartVersion: must be the exact version of the chart/,
                JSON.stringify(chartVersion),
            );
        }
    });

    test("(B1) a local chart has its version in itself, so a chartVersion next to it is refused", () => {
        assert.deepEqual(errorsOf({ chart: files.chart, chartVersion: "0.3.1" }), [
            `${AT}.chartVersion: a local chart has its version in itself: leave chartVersion out`,
        ]);
    });

    test("(B1) a values file is an absolute path too", () => {
        assert.deepEqual(errorsOf({ chart: "acme/orders-api", chartVersion: "0.3.1", valuesFile: files.values }), []);
        for (const valuesFile of ["deploy/values.yaml", "./values.yaml", "values.yaml", "-f"]) {
            assert.match(
                errorsOf({ chart: "acme/orders-api", chartVersion: "0.3.1", valuesFile }).join("\n"),
                /deploy\.valuesFile: must be the absolute path of a values file/,
                valuesFile,
            );
        }
    });
});

describe("(B1) where a chart comes from: a call", () => {
    let h: Harness;
    let files: ChartWorld;
    const RUN = { action: "run", ...ORDERS, version: "1.4.3" };
    /** The Helm deploy of orders-api in staging, for a chart folder and a values file. */
    /** The Helm deploy of orders-api in staging for a local chart, which has its version in itself: the default
     *  section's chartVersion, for its repository chart, goes unless `more` gives one. */
    const localChart = (more: Raw): Raw => {
        const raw = withDeploy("orders-api", "staging", more);
        const services = raw.services as Record<string, { environments: Record<string, { deploy: Raw }> }>;
        const deploy = services["orders-api"]?.environments.staging?.deploy;
        if (deploy !== undefined && !("chartVersion" in more)) delete deploy.chartVersion;
        return raw;
    };
    const local = (more: Raw = {}): Raw => localChart({ chart: files.chart, valuesFile: files.values, ...more });
    const helmStarts = () => h.jig.started.filter((one) => one.file === "helm");
    const signal = () => new AbortController().signal;

    beforeEach(() => {
        h = deployHarness();
        files = chartWorld();
        h.cluster.answer(orders("1.4.2"));
    });
    afterEach(() => {
        h.close();
        files.remove();
    });

    test("(B1) a local chart and values file outside every folder the agent can write are deployed, by absolute path, from a folder that is not the agent's", async () => {
        h.configure(local());
        ok(await h.deploy.call(RUN));
        const [argv] = h.cluster.helmCalls().map((call) => call.argv);
        assert.deepEqual(argv?.slice(0, 4), ["upgrade", "--install", "orders-api", files.chart]);
        assert.equal(argv?.includes("--version"), false, "a local chart has no version to name");
        assert.equal(argv?.[argv.indexOf("--values") + 1], files.values);
        assert.deepEqual(
            helmStarts().map((one) => one.options.cwd),
            [NEUTRAL_CWD],
        );
    });

    test("(B1) a chart of a repository is deployed at the version of the catalog: --version is on the command line and in the preview", async () => {
        const result = await h.deploy.call(RUN);
        const argv = h.cluster.helmCalls()[0]?.argv ?? [];
        assert.equal(argv[argv.indexOf("--version") + 1], "0.3.1");
        assert.match(result.preview?.body ?? "", /--version 0\.3\.1 --set-string image\.tag=1\.4\.3/);
        assert.equal(argv.indexOf("--version") < argv.indexOf("--set-string"), true);
    });

    test("(B1) the version of the chart is part of the plan: another one after the preview refuses the run", async () => {
        const fingerprint = async () => (await h.deploy.declaration.preview?.(RUN, signal()))?.fingerprint;
        const before = await fingerprint();
        h.configure(withDeploy("orders-api", "staging", { chartVersion: "0.3.2" }));
        assert.notEqual(await fingerprint(), before);
        h.configure();
        const result = await h.deploy.call(RUN, {
            between: () => h.configure(withDeploy("orders-api", "staging", { chartVersion: "0.3.2" })),
        });
        assert.match(result.error?.message ?? "", /changed since the preview/);
        assert.deepEqual(h.cluster.helmCalls(), []);
    });

    for (const [name, where, why] of [
        [
            "the chart folder is in the working folder of the call",
            "chart",
            /the chart ".*orders-api" is inside .*, a folder the agent can write: helm runs what is in it/,
        ],
        [
            "the values file is in the working folder of the call",
            "values",
            /the values file ".*values-staging\.yaml" is inside .*, a folder the agent can write/,
        ],
    ] as const) {
        test(`(B1) ${name}: classify, preview and execute all refuse it, and helm is never started`, async () => {
            h.configure(
                where === "chart" ? local() : withDeploy("orders-api", "staging", { valuesFile: files.values }),
            );
            const tool = h.deploy.declaration;
            const refused = (error: unknown) => {
                assert.ok(error instanceof TypeError, "a refusal is invalid input");
                assert.match(error.message, /^deploy run is refused: /);
                assert.match(error.message, why);
                return true;
            };
            assert.throws(() => tool.classify(RUN, files.folder), refused);
            await assert.rejects(tool.preview?.(RUN, signal(), files.folder) as Promise<unknown>, refused);
            await assert.rejects(tool.execute(RUN, h.context({ cwd: files.folder })), refused);
            const blocked = await h.deploy.call(RUN, { cwd: files.folder });
            assert.match(blocked.blocked ?? "", why);
            assert.deepEqual(helmStarts(), []);
        });
    }

    test("(B1) a rollback is not asked about the chart: it goes back through helm's history and runs no chart", async () => {
        h.configure(local());
        h.cluster.answer(
            orders("1.4.3", {
                helmHistory: history({ revision: 4 }, { revision: 5, status: "deployed" }),
                helmGetValues: values("1.4.2"),
                helmRollback: { stdout: "ok\n" },
            }),
        );
        ok(await h.deploy.call({ action: "rollback", ...ORDERS }, { cwd: files.folder }));
        assert.deepEqual(
            h.cluster.helmCalls().map((call) => call.argv[0]),
            ["history", "get", "history", "get", "rollback"],
        );
    });

    test("(B1) a plan says that a run would be refused for a chart the agent could have written, and still plans", async () => {
        h.configure(local());
        const result = await h.deploy.call({ action: "plan", ...ORDERS, version: "1.4.3" }, { cwd: files.folder });
        assert.match(ok(result), /\nA deploy run would be refused: the chart ".*orders-api" is inside /);
        assert.deepEqual(helmStarts(), []);
    });

    test("(B1) a place the sandbox lets the agent write is refused as well, whatever the folders are", async () => {
        h.configure(local());
        h.jig.sandboxWritable.add(realpathSync(files.folder));
        const result = await h.deploy.call(RUN);
        assert.match(
            result.blocked ?? "",
            /^Blocked by jig-core: deploy cannot run with this input: deploy run is refused: the chart ".*" is in a place the sandbox lets the agent write/,
        );
        assert.deepEqual(helmStarts(), []);
    });

    test("(B1) a values file in the folder the process works in is refused, even when no call folder is given", async () => {
        h.configure(
            withDeploy("orders-api", "staging", { valuesFile: path.join(process.cwd(), "values-never-written.yaml") }),
        );
        const result = await h.deploy.call(RUN);
        assert.match(
            result.blocked ?? "",
            /deploy run is refused: the values file ".*values-never-written\.yaml" is inside .*, a folder the agent can write/,
        );
        assert.deepEqual(helmStarts(), []);
    });

    test("(B1) a chart of a repository whose name is also a folder under the root of the filesystem is refused, because helm would read the folder", async (t) => {
        const shadow = mkdtempSync(path.join(tmpdir(), "jig-ops-shadow-"));
        t.after(() => rmSync(shadow, { recursive: true, force: true }));
        const chart = path.relative(NEUTRAL_CWD, shadow);
        if (chartKind(chart) !== "repository")
            return t.skip("the temporary folder is not two names deep under the root");
        h.configure(withDeploy("orders-api", "staging", { chart, chartVersion: "0.3.1" }));
        const result = await h.deploy.call(RUN);
        assert.match(
            result.blocked ?? "",
            new RegExp(
                `the chart ${chart} is a chart of a repository, but ${shadow} exists, and helm would read that instead`,
            ),
        );
        assert.deepEqual(helmStarts(), []);
    });

    test("(B1) the plan holds a hash of the local chart and values file, so that a changed byte after the preview refuses the run", async () => {
        const changes: Array<[string, () => void]> = [
            ["a template of the chart", () => files.edit("templates/deployment.yaml", "kind: Job\n")],
            ["a file added to the chart", () => files.edit("templates/extra.yaml", "kind: Secret\n")],
            ["the values file", () => writeFileSync(files.values, "replicaCount: 3\n")],
        ];
        for (const [what, change] of changes) {
            h.configure(local());
            h.cluster.answer(orders("1.4.2"));
            const before = h.cluster.helmCalls().length;
            const result = await h.deploy.call(RUN, { between: change });
            assert.match(
                result.error?.message ?? "",
                /^deploy run of orders-api in staging: changed since the preview/,
                what,
            );
            assert.equal(h.cluster.helmCalls().length, before, `${what}: helm was not started`);
            files.remove();
            files = chartWorld();
        }
    });

    test("(B1) a chart archive is hashed as it is, and a changed archive refuses the run", async () => {
        h.configure(localChart({ chart: files.archive }));
        const result = await h.deploy.call(RUN, { between: () => writeFileSync(files.archive, "another tarball") });
        assert.match(result.error?.message ?? "", /changed since the preview/);
        assert.equal(h.cluster.helmCalls().length, 0);
    });

    test("(B1) the preview shows the hash of the local files, and it is another one for another chart", async () => {
        h.configure(local());
        const first = await h.deploy.call(RUN);
        const row = /\nLocal files: +sha256 ([0-9a-f]{16}) \(the chart and the values file, as they are now\)\n/.exec(
            first.preview?.body ?? "",
        );
        assert.ok(row, first.preview?.body ?? "no preview");
        files.edit("Chart.yaml", "apiVersion: v2\nname: orders-api\nversion: 0.3.2\n");
        h.cluster.answer(orders("1.4.2"));
        const second = await h.deploy.call(RUN);
        assert.notEqual(second.preview?.fingerprint, first.preview?.fingerprint);
        assert.doesNotMatch(second.preview?.body ?? "", new RegExp(row[1] as string));
    });

    test("(B1) a chart of a repository with no values file has no local files to hash, and the preview has no such row", async () => {
        const result = await h.deploy.call(RUN);
        assert.doesNotMatch(result.preview?.body ?? "", /Local files/);
    });

    test("(B1) a chart folder with a symbolic link in it is refused: it could lead out of the folder to a file the agent writes", async () => {
        symlinkSync(files.values, path.join(files.chart, "templates", "link.yaml"));
        h.configure(local());
        const result = await h.deploy.call(RUN);
        assert.match(
            result.blocked ?? "",
            /the chart cannot be used: the chart holds a symbolic link, "templates\/link\.yaml"/,
        );
        assert.deepEqual(helmStarts(), []);
    });

    test("(B1) a chart folder that is not there says which file and where to fix it, and a chart that is too large is refused", async () => {
        h.configure(localChart({ chart: path.join(files.folder, "gone") }));
        const missing = await h.deploy.call(RUN);
        assert.match(
            missing.blocked ?? "",
            /the chart could not be read \(ENOENT\): fix it in the ops catalog of jig\.json \(deploy\)/,
        );
        const big = path.join(files.folder, "big");
        mkdirSync(big);
        writeFileSync(path.join(big, "values.bin"), Buffer.alloc(33 * 1024 * 1024));
        h.configure(localChart({ chart: big }));
        const large = await h.deploy.call(RUN);
        assert.match(large.blocked ?? "", /the chart cannot be used: the chart holds more than 3000 files or 32 MiB/);
        assert.deepEqual(helmStarts(), []);
    });
});

describe("(M2) the version is text helm cannot read as another value", () => {
    let h: Harness;
    let files: ChartWorld;
    beforeEach(() => {
        h = deployHarness();
        files = chartWorld();
    });
    afterEach(() => {
        h.close();
        files.remove();
    });

    test("(M2) the version goes in with --set-string, after every --set of the catalog, which helm applies last", async () => {
        h.configure(
            withDeploy("orders-api", "staging", {
                set: { replicaCount: 2, debug: true, "ingress.host": "orders.example.com" },
            }),
        );
        h.cluster.answer(orders("1.4.2"));
        ok(await h.deploy.call({ action: "run", ...ORDERS, version: "1.4.3" }));
        const argv = h.cluster.helmCalls()[0]?.argv ?? [];
        assert.deepEqual(argv.slice(-3), ["--set-string", "image.tag=1.4.3", "--wait=false"]);
        const sets = argv.flatMap((arg, at) => (arg === "--set" ? [argv[at + 1]] : []));
        assert.deepEqual(sets, ["replicaCount=2", "debug=true", "ingress.host=orders.example.com"]);
        assert.equal(argv.filter((arg) => arg.startsWith("image.tag=")).length, 1, "the version is set once");
        assert.equal(argv.lastIndexOf("--set") < argv.indexOf("--set-string"), true);
    });

    test("(M2) null, true, false and ~ are no version, in any case: YAML and helm read them as values of their own", async () => {
        for (const version of ["null", "NULL", "Null", "true", "True", "TRUE", "false", "False", "~"]) {
            for (const action of ["plan", "run"]) {
                const result = await h.deploy.call({ action, ...ORDERS, version });
                assert.match(
                    result.blocked ?? "",
                    new RegExp(
                        `^Blocked by jig-core: deploy cannot run with this input: deploy ${action}: version must be an image tag, and null, true, false and ~ are none`,
                    ),
                    `${action} ${version}`,
                );
            }
        }
        assert.deepEqual(h.cluster.helmCalls(), []);
    });

    test("(M2) a tag that only starts or ends like one of those words is a tag", async () => {
        h.cluster.answer(orders("1.4.2"));
        for (const version of ["nullable", "true-1", "not-null", "false.1", "1.4.3"]) {
            const result = await h.deploy.call({ action: "plan", ...ORDERS, version });
            assert.equal(result.blocked, undefined, version);
        }
    });

    test("(M2) a --set value of the catalog that says null is refused, whatever its case, because helm would read it as no value", () => {
        for (const value of ["null", "NULL", "Null"]) {
            assert.match(
                errorsOf({ chart: "acme/orders-api", chartVersion: "0.3.1", set: { replicaCount: value } }).join("\n"),
                /deploy\.set\.replicaCount: "null" is not a value here: helm reads it as no value at all/,
                value,
            );
        }
        assert.deepEqual(
            errorsOf({
                chart: "acme/orders-api",
                chartVersion: "0.3.1",
                set: { replicaCount: "nullable", debug: false },
            }),
            [],
        );
    });
});
