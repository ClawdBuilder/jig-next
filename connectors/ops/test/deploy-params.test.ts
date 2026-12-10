// The checks on a deploy call: its shape and its values, above all the version, the one text of a call that reaches a command
// line. Every refusal is a TypeError (invalid input) whose message says how to put the call right.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readOps } from "../src/catalog.ts";
import type { Catalog } from "../src/catalog.ts";
import { parameters, parseCall, usage, VERSION } from "../src/deploy/params.ts";
import { InputError } from "../src/values.ts";
import { pinDeploy, pinSection } from "./support/pin-world.ts";
import { section, withEnvironment } from "./support/section.ts";
import type { Raw } from "./support/section.ts";
import { versioned } from "./support/worlds.ts";

function load(raw: Raw = section()): Catalog {
    const { catalog, errors } = readOps(versioned(raw));
    assert.deepEqual(errors, []);
    assert.ok(catalog);
    return catalog;
}

const catalog = load();
const WHERE = { service: "orders-api", environment: "staging" };
/** A call of this action with everything it needs, and nothing it does not use. */
const base = (action: string, where: Record<string, unknown> = WHERE) => ({
    action,
    ...where,
    ...(["plan", "run"].includes(action) ? { version: "1.4.3" } : {}),
});

/** Asserts that a call is refused as invalid input, with a message that matches. */
function refused(input: Record<string, unknown>, message: RegExp | string, on: Catalog = catalog): void {
    assert.throws(
        () => parseCall(input, on),
        (error: unknown) => {
            assert.ok(error instanceof InputError, `${JSON.stringify(input)}: not an InputError`);
            assert.ok(
                error instanceof TypeError,
                "an InputError is a TypeError, which jig-core reads as invalid input",
            );
            if (typeof message === "string") assert.equal(error.message, message);
            else assert.match(error.message, message);
            return true;
        },
        JSON.stringify(input),
    );
}

describe("the shape of a call", () => {
    test("a tool that is not set up says what to add", () => {
        assert.throws(
            () => parseCall({ action: "status", ...WHERE }, undefined),
            (error: unknown) =>
                error instanceof TypeError &&
                error.message ===
                    'ops is not set up: add an "ops" section with "services" to jig.json (/jig lists configuration problems)',
        );
    });

    test("an action is needed, and is one of four: there is no watch, and runtime rollout with waitFor takes its place", () => {
        refused(
            { ...WHERE },
            /^deploy needs action: plan, run, status, rollback\. Usage: deploy \{action, service, environment, \.\.\.\}/,
        );
        refused(
            { action: "delete", ...WHERE },
            /^deploy: action must be one of plan, run, status, rollback \(got "delete"\)\. Usage: /,
        );
        for (const action of ["undeploy", "scale", "restart", "apply", "watch", "Run", 5, ["run"], {}]) {
            refused(
                { action, ...WHERE, version: "1.4.3" },
                /^deploy: action must be one of plan, run, status, rollback/,
            );
        }
    });

    test("a call names its service and its environment, and the version where the action needs one", () => {
        refused(
            { action: "status", environment: "staging" },
            /^deploy status needs service\. Known services: orders-api \(staging, production\), billing \(staging\)\. Usage: deploy status \{service, environment\?\}$/,
        );
        refused(
            { action: "run", service: "billing" },
            "deploy run needs environment, version. Usage: deploy run {service, environment, version, ticket?, values?}",
        );
        refused(
            { action: "plan", ...WHERE },
            "deploy plan needs version. Usage: deploy plan {service, environment, version, ticket?, values?}",
        );
    });

    test("a parameter the action does not use is refused, with the usage line of that action", () => {
        refused(
            { action: "status", ...WHERE, version: "1.4.3" },
            "deploy status does not use version. Usage: deploy status {service, environment?}",
        );
        refused(
            { action: "rollback", ...WHERE, version: "1.4.3" },
            "deploy rollback does not use version. Usage: deploy rollback {service, environment}",
        );
        refused(
            { action: "run", ...WHERE, version: "1.4.3", timeoutMinutes: 5 },
            "deploy run does not use timeoutMinutes. Usage: deploy run {service, environment, version, ticket?, values?}",
        );
        refused({ action: "status", ...WHERE, ticket: "PROJ-1" }, /^deploy status does not use ticket\./);
    });

    test("no call can name a release, a chart, a values file, a value, an image, a context, a namespace, a flag or a verb", () => {
        const names = [
            "release",
            "chart",
            "valuesFile",
            "set",
            "image",
            "tag",
            "repository",
            "workload",
            "container",
            "method",
            "context",
            "namespace",
            "kubeContext",
            "kubeconfig",
            "revision",
            "wait",
            "timeout",
            "dryRun",
            "force",
            "verb",
            "args",
            "command",
            "flags",
            "argv",
            "namespaceOverride",
        ];
        for (const action of ["plan", "run", "status", "rollback"]) {
            for (const name of names) {
                refused({ ...base(action), [name]: "value" }, new RegExp(`^deploy ${action} does not use ${name}\\.`));
            }
        }
    });

    test("null counts as not given, as models often send null for a field they do not use", () => {
        const call = parseCall({ action: "status", ...WHERE, version: null, ticket: null, values: null }, catalog);
        assert.equal(call.action, "status");
        refused({ action: "status", ...WHERE, version: null, service: null }, /^deploy status needs service\./);
        refused({ action: "run", ...WHERE, version: null }, /^deploy run needs version\./);
    });

    test("an unknown service or environment lists the known ones, led by the tool", () => {
        refused(
            { action: "status", service: "nope", environment: "staging" },
            'deploy: no service named "nope". Known services: orders-api (staging, production), billing (staging)',
        );
        refused(
            { action: "status", service: "orders-api", environment: "qa" },
            'deploy: orders-api has no environment "qa". Known environments: staging, production',
        );
    });

    test("an environment with no Kubernetes runtime has no rollout to read, for any action", () => {
        const onlyAddress = load({
            services: { svc: { environments: { staging: { health: "https://svc.example.test/health" } } } },
        });
        for (const action of ["plan", "run", "status", "rollback"]) {
            refused(
                base(action, { service: "svc", environment: "staging" }),
                `deploy ${action}: svc in staging has no Kubernetes runtime in the catalog, so there is no rollout to read`,
                onlyAddress,
            );
        }
    });

    test("hands on the environment and the Kubernetes target the catalog names", () => {
        const call = parseCall(
            { action: "run", service: "billing", environment: "staging", version: "2.0.0" },
            catalog,
        );
        assert.ok(!("pin" in call), "billing deploys with a command and not by a pin");
        assert.equal(call.env.deploy?.method, "kubectl-image");
        assert.equal(call.target.namespace, "billing-staging");
        assert.equal(call.target.context, "test-cluster");
    });
});

describe("the version", () => {
    const run = (version: unknown) => parseCall({ action: "run", ...WHERE, version }, catalog);

    test("is an image tag: 1 to 128 letters, digits, underscores, dots and dashes, not starting with a dot or a dash", () => {
        const good = [
            "1.4.3",
            "v1.4.3",
            "0.0.0-pr-feature-abc-1f2e3d4",
            "sha-abcdef0",
            "1.4.3_rc1",
            "latest",
            "7",
            "_x",
            "a.b-c_d",
            "A",
            "a".repeat(128),
            "1-",
            "1.",
        ];
        for (const version of good) assert.equal(run(version).action === "run" && run(version).action, "run", version);
        for (const version of good) assert.equal(VERSION.test(version), true, version);
    });

    test("is never something helm or kubectl could read as a flag, a second argument, a digest or an address", () => {
        const bad = [
            "",
            "-1",
            "--set",
            "-f",
            "--force",
            ".hidden",
            "..",
            "1.4.3 ",
            " 1.4.3",
            "1 4",
            "a b",
            "x:y",
            "x/y",
            "x@sha256:abc",
            "a;b",
            "a&&b",
            "a|b",
            "$(id)",
            "`id`",
            "a\nb",
            "a\u0000b",
            "a,b",
            "a=b",
            "image.tag=x",
            "a\\b",
            "é",
            "a'b",
            'a"b',
            "a".repeat(129),
            5,
            true,
            ["1.4.3"],
            {},
            null,
        ];
        for (const version of bad) {
            if (version === null) continue;
            refused(
                { action: "run", ...WHERE, version },
                /^deploy run: version must be an image tag of 1 to 128 characters \(letters, digits, \. _ -, not starting with \. or -\) \(got /,
            );
        }
        refused({ action: "run", ...WHERE, version: null }, /^deploy run needs version\./);
    });

    test("is checked for plan too", () => {
        refused({ action: "plan", ...WHERE, version: "--set x=y" }, /^deploy plan: version must be an image tag/);
    });

    test("is a stricter thing than what runtime rollout waits for, which is only read", () => {
        assert.equal(VERSION.test("1.4.3+build.5"), false, "a plus sign is no part of an image tag");
    });
});

describe("environments that are not deployed to", () => {
    test("are still planned and read: the refusal is for run and rollback, and comes from the kind of the environment", () => {
        const noMethod = load(withEnvironment("orders-api", "staging", { deploy: undefined }));
        for (const action of ["plan", "status"]) {
            assert.equal(parseCall(base(action), noMethod).action, action);
        }
    });
});

describe("(B8) the limits of a call", () => {
    const pins = load(pinSection({ staging: { deploy: pinDeploy() } }));
    const QA = { service: "checkout", environment: "qa" };
    /** A plan of a pin with a ticket and a build number, as a model would make it. */
    const qa = (more: Record<string, unknown> = {}) => ({
        action: "plan",
        ...QA,
        version: "1.4.3",
        ticket: "PROJ-57",
        ...more,
    });
    /** The ends of a line that text from a model must not carry into a file or a command: each one ends the line it is in. */
    const BREAKS = [
        "\n",
        "\r",
        "\r\n",
        String.fromCharCode(0x2028),
        String.fromCharCode(0x2029),
        String.fromCharCode(0x85),
    ];

    test("(B8) a key the tool has no parameter of is refused for every action, whatever its value, null included", () => {
        for (const action of ["plan", "run", "status", "rollback"]) {
            for (const [key, value] of [
                ["release", "orders-api"],
                ["chart", null],
                ["valuesFile", "/etc/passwd"],
                ["set", { "image.tag": "x" }],
                ["--set", "x"],
                ["namespace", null],
                ["context", "prod-cluster"],
                ["force", false],
            ] as const) {
                refused(
                    { ...base(action), [key]: value },
                    new RegExp(`^deploy ${action} does not use ${key}\\. Usage: deploy ${action} `),
                );
            }
        }
    });

    test("(B8) a parameter the tool has but the action does not use is still tolerated when it is null, as models send null for a field they do not use", () => {
        assert.doesNotThrow(() => parseCall({ ...base("status"), version: null, ticket: null, values: null }, catalog));
        assert.doesNotThrow(() => parseCall({ ...base("rollback"), version: null }, catalog));
    });

    test("(B8) a service or an environment of more than 40 characters, and a ticket of more than 100, are refused before anything is looked up", () => {
        refused({ ...base("run"), service: "a".repeat(41) }, /^deploy run: service must be at most 40 characters$/);
        refused(
            { ...base("run"), environment: "a".repeat(41) },
            /^deploy run: environment must be at most 40 characters$/,
        );
        refused({ ...base("run"), ticket: "T".repeat(101) }, /^deploy run: ticket must be at most 100 characters$/);
        refused(
            { action: "status", service: "a".repeat(41) },
            /^deploy status: service must be at most 40 characters$/,
        );
        // At the limit the call goes on to the checks that say what is wrong with it.
        refused({ ...base("run"), service: "a".repeat(40) }, /^deploy: no service named/);
        refused({ ...base("run"), environment: "a".repeat(40) }, /has no environment/);
        refused(qa({ ticket: `PROJ-${"9".repeat(94)}!` }), /^deploy plan: ticket must match/, pins);
    });

    test("(B8) the schema says the same limits to the model", () => {
        const properties = (parameters as unknown as { properties: Record<string, { maxLength?: number }> }).properties;
        assert.equal(properties.service?.maxLength, 40);
        assert.equal(properties.environment?.maxLength, 40);
        assert.equal(properties.ticket?.maxLength, 100);
    });

    test("(B8) a line break of any kind in a service, an environment, a ticket, a version or a value is refused, whatever the patterns of the catalog accept", () => {
        for (const end of BREAKS) {
            refused({ ...base("run"), service: `orders-api${end}` }, /^deploy run: service must be on one line$/);
            refused({ ...base("run"), environment: `staging${end}` }, /^deploy run: environment must be on one line$/);
            refused({ ...base("run"), ticket: `PROJ-1${end}` }, /^deploy run: ticket must be on one line$/);
            refused(qa({ ticket: `PROJ-57${end}` }), /^deploy plan: ticket must be on one line$/, pins);
            refused(qa({ version: `1.4.3${end}more` }), /^deploy plan: version must be on one line$/, pins);
            refused(
                qa({ values: { build: `build-1${end}` } }),
                /^deploy plan: the value build must be on one line$/,
                pins,
            );
        }
    });

    test("(B8) a pattern that accepts a line break does not let one through: the value is checked for it first", () => {
        const raw = pinSection();
        (
            (
                (raw.services as Record<string, { environments: Record<string, { deploy?: Record<string, unknown> }> }>)
                    .checkout as {
                    environments: Record<string, { deploy?: Record<string, unknown> }>;
                }
            ).environments.qa?.deploy as { values: Record<string, string>; ticket: string }
        ).values = { build: "^[\\s\\S]+$" };
        const catalogOf = load(raw);
        refused(
            qa({ values: { build: "build-1\nchartVersion: 9.9.9" } }),
            /^deploy plan: the value build must be on one line$/,
            catalogOf,
        );
        assert.doesNotThrow(() => parseCall(qa({ values: { build: "build-1" } }), catalogOf));
    });

    test("(B8) the values of a pin call have a count and a length: at most 20 values, of at most 200 characters, names shown at 30", () => {
        const many = Object.fromEntries(Array.from({ length: 21 }, (_, at) => [`k${at}`, "x"]));
        refused(qa({ values: many }), /^deploy plan: values holds at most 20 entries$/, pins);
        refused(
            qa({ values: { build: `build-${"1".repeat(200)}` } }),
            /^deploy plan: the value build must be at most 200 characters$/,
            pins,
        );
        refused(
            qa({ values: { [`n${"x".repeat(80)}`]: "1" } }),
            /^deploy plan: "nx{20,29}… is not a value the pin of checkout in qa lets a call set; it takes build$/,
            pins,
        );
        assert.doesNotThrow(() => parseCall(qa({ values: { build: "build-12" } }), pins));
        assert.throws(
            () => parseCall(qa({ values: { [`n${"x".repeat(80)}`]: "1" } }), pins),
            (error: unknown) => error instanceof Error && !error.message.includes("x".repeat(31)),
            "a name from the model is cut to 30 characters in what is said back",
        );
    });
});

describe("the usage lines", () => {
    test("name every parameter an action takes", () => {
        assert.equal(usage("plan"), "Usage: deploy plan {service, environment, version, ticket?, values?}");
        assert.equal(usage("run"), "Usage: deploy run {service, environment, version, ticket?, values?}");
        assert.equal(usage("status"), "Usage: deploy status {service, environment?}");
        assert.equal(usage("rollback"), "Usage: deploy rollback {service, environment}");
    });
});
