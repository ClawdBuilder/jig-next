// How jig-core is told what each ci call does: its environment and whether it reads or writes. What may not run throws a
// TypeError, which jig-core takes to mean "invalid input" and blocks without asking anyone. Reads are external reads, and
// rerun and trigger are writes that ask. The CI host is `external` unless the catalog names the jig-core environment it
// is in. A write of a service that has production is classified in its most restricted environment (B6), and the tool
// itself refuses a write in production, in classify and in execute.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { setupHarness } from "./support/harness.ts";
import type { Harness } from "./support/harness.ts";
import { concourseCi, gitlabCi, jenkinsCi, section, withCi, withoutEnvironment } from "./support/section.ts";
import type { Raw } from "./support/section.ts";

let h: Harness;
beforeEach(() => {
    h = setupHarness();
});
afterEach(() => h.close());

type Input = Record<string, unknown>;
type Said = { action?: string; environment: string; effect: string };

/** What the tool says about a call: its class, or the message of the TypeError that blocks it. */
function said(input: Input): Said | string {
    try {
        return h.ci.declaration.classify({ service: "orders-api", ...input }) as Said;
    } catch (error) {
        assert.ok(
            error instanceof TypeError,
            `${JSON.stringify(input)}: a refusal must be a TypeError, and was ${String(error)}`,
        );
        return error.message;
    }
}

/** The default section without the production of orders-api, so an untagged write is not refused for being in it. */
const noProduction = (raw: Raw = section()): Raw => withoutEnvironment(raw, "orders-api", "production");

const SYSTEMS: Array<[string, () => void]> = [
    ["GitHub Actions", () => h.configure()],
    ["GitLab CI", () => h.configure(withCi(gitlabCi()))],
    ["Jenkins", () => h.configure(withCi(jenkinsCi()))],
    ["Concourse", () => h.configure(withCi(concourseCi()))],
];

describe("reads are external reads", () => {
    for (const [label, use] of SYSTEMS) {
        test(`status, runs, run and log of ${label}`, () => {
            use();
            for (const action of ["status", "runs", "run", "log"]) {
                const extra = action === "run" ? { run_id: 1 } : {};
                assert.deepEqual(
                    said({ action, ...extra }),
                    { action, environment: "external", effect: "read" },
                    action,
                );
            }
        });
    }

    test("whatever the kind jig-core gives `external`", () => {
        for (const kind of ["external", "test", "production"] as const) {
            h.jig.setKinds({ external: kind });
            assert.deepEqual(
                said({ action: "status" }),
                { action: "status", environment: "external", effect: "read" },
                kind,
            );
        }
    });
});

describe("rerun and trigger are external writes, and so they ask", () => {
    test("rerun on GitHub Actions and GitLab, trigger on GitLab, Jenkins and Concourse", () => {
        const external = (action: string) => ({ action, environment: "external", effect: "write" });
        h.configure(noProduction());
        assert.deepEqual(said({ action: "rerun", run_id: 1 }), external("rerun"));
        h.configure(noProduction(withCi(gitlabCi())));
        assert.deepEqual(said({ action: "rerun", run_id: 1 }), external("rerun"));
        assert.deepEqual(said({ action: "trigger", ref: "main" }), external("trigger"));
        h.configure(noProduction(withCi(jenkinsCi())));
        assert.deepEqual(said({ action: "trigger" }), external("trigger"));
        h.configure(noProduction(withCi(concourseCi())));
        assert.deepEqual(said({ action: "trigger" }), external("trigger"));
    });

    test("a write that names production is refused by the tool, so nobody is asked and nothing is sent", async () => {
        h.configure(withCi({ system: "github-actions", environment: "production" }));
        const result = await h.ci.call({ service: "orders-api", action: "rerun", run_id: 1 });
        assert.match(
            result.blocked ?? "",
            /^Blocked by jig-core: ci cannot run with this input: ci rerun is refused: the CI of orders-api acts in production/,
        );
        assert.equal(result.preview, undefined);
        assert.deepEqual(h.gh.calls(), []);
    });
});

describe("(B6) an untagged write is classified in the most restricted environment of the service", () => {
    const refusal =
        /^ci (rerun|trigger) is refused: the CI of orders-api acts in production, which Jig counts as production/;

    for (const [label, use, input] of [
        ["GitHub Actions", () => h.configure(), { action: "rerun", run_id: 1 }],
        ["GitLab CI", () => h.configure(withCi(gitlabCi())), { action: "trigger", ref: "main" }],
        ["Jenkins", () => h.configure(withCi(jenkinsCi())), { action: "trigger" }],
        ["Concourse", () => h.configure(withCi(concourseCi())), { action: "trigger" }],
    ] as const) {
        test(`a ${input.action} on ${label} of a service that has production is refused, not asked`, async () => {
            use();
            assert.match(String(said(input)), refusal);
            const result = await h.ci.call({ service: "orders-api", ...input });
            assert.match(
                result.blocked ?? "",
                /^Blocked by jig-core: ci cannot run with this input: ci (rerun|trigger) is refused/,
            );
            assert.equal(result.preview, undefined, "nobody was shown a preview");
            assert.deepEqual(h.gh.calls(), [], "nothing was sent");
        });
    }

    test("a service without production has its writes in external, and they ask", async () => {
        h.configure(noProduction());
        const result = await h.ci.call({ service: "orders-api", action: "rerun", run_id: 1 }, { allowed: true });
        assert.deepEqual([result.cls?.environment, result.cls?.effect], ["external", "write"]);
        h.configure(noProduction(withCi(gitlabCi())));
        assert.deepEqual(said({ action: "trigger", ref: "main" }), {
            action: "trigger",
            environment: "external",
            effect: "write",
        });
    });

    test("a service whose only environments are tests has its writes in external, the kind of the CI host", () => {
        h.configure(noProduction(withCi(gitlabCi())));
        assert.equal((said({ action: "trigger", ref: "main" }) as Said).environment, "external");
    });

    test("an environment the host does not know counts as production, so a service that has one is refused", () => {
        const raw = noProduction(withCi(gitlabCi()));
        const environments = (raw.services as Record<string, { environments: Record<string, Raw> }>)["orders-api"]
            ?.environments;
        if (environments === undefined) throw new Error("no environments");
        environments.canary = structuredClone(environments.staging ?? {});
        h.configure(raw);
        assert.match(
            said({ action: "trigger", ref: "main" }) as string,
            /acts in canary, which Jig counts as production/,
        );
    });

    test("an environment that is a test is not made production by being listed with a production one", () => {
        h.configure(withCi(gitlabCi({ environment: "staging" })));
        assert.deepEqual(said({ action: "trigger", ref: "main" }), {
            action: "trigger",
            environment: "staging",
            effect: "write",
        });
    });

    test("reads stay external, whatever environments the service has", () => {
        for (const [, use] of SYSTEMS) {
            use();
            for (const action of ["status", "runs", "log"]) {
                assert.deepEqual(said({ action }), { action, environment: "external", effect: "read" }, action);
            }
        }
    });

    test("the tool refuses in execute too, when it is run without jig-core's classification", async () => {
        h.configure(withCi(gitlabCi()));
        const run = (input: Input) => h.ci.tool.execute({ service: "orders-api", ...input }, h.context());
        const refused = /ci (rerun|trigger) is refused: the CI of orders-api acts in production/;
        await assert.rejects(run({ action: "trigger", ref: "main" }), refused);
        await assert.rejects(run({ action: "rerun", run_id: 1 }), refused);
        h.configure(withCi({ system: "github-actions", environment: "production" }));
        await assert.rejects(run({ action: "rerun", run_id: 1 }), refused);
        assert.deepEqual(h.gh.calls(), [], "nothing was started");
    });
});

describe("the CI host is external unless the catalog names an environment", () => {
    test("a named test environment: reads and writes are in it", () => {
        h.configure(withCi(gitlabCi({ environment: "staging" })));
        assert.deepEqual(said({ action: "status" }), { action: "status", environment: "staging", effect: "read" });
        assert.deepEqual(said({ action: "rerun", run_id: 1 }), {
            action: "rerun",
            environment: "staging",
            effect: "write",
        });
    });

    test("a name jig-core does not know counts as production, and writes there are refused", async () => {
        h.configure(withCi({ system: "github-actions", environment: "ci-farm" }));
        assert.deepEqual(said({ action: "status" }), { action: "status", environment: "ci-farm", effect: "read" });
        const result = await h.ci.call({ service: "orders-api", action: "rerun", run_id: 1 });
        assert.match(
            result.blocked ?? "",
            /ci rerun is refused: the CI of orders-api acts in ci-farm, which Jig counts as production/,
        );
    });
});

describe("there is no watch action: a watch is the ops-ci kind, started by deploy and its pin line", () => {
    test("watch is refused as an action, and its old parameters as unknown", () => {
        h.configure();
        assert.match(
            said({ action: "watch", branch: "main" }) as string,
            /^ci: action must be one of services, status, runs, run, log, rerun, trigger \(got "watch"\)/,
        );
        for (const key of ["finish", "check", "pattern", "bot", "timeoutMinutes"]) {
            assert.match(
                said({ action: "status", [key]: "x" }) as string,
                new RegExp(`^ci status: "${key}" is not a parameter of ci\\.`),
                key,
            );
        }
    });
});

describe("an action an adapter does not have is invalid input, and the message names the adapter", () => {
    test("GitHub Actions has no trigger", () => {
        h.configure();
        assert.equal(
            said({ action: "trigger", ref: "main" }),
            "ci trigger: GitHub Actions (orders-api) does not support trigger. It supports: status, runs, run, log, rerun",
        );
    });

    test("Jenkins has no rerun", () => {
        h.configure(withCi(jenkinsCi()));
        assert.equal(
            said({ action: "rerun", run_id: 1 }),
            "ci rerun: Jenkins (orders-api) does not support rerun. It supports: status, runs, run, log, trigger",
        );
    });

    test("Concourse has no rerun either", () => {
        h.configure(withCi(concourseCi()));
        assert.equal(
            said({ action: "rerun", run_id: 1 }),
            "ci rerun: Concourse (orders-api) does not support rerun. It supports: status, runs, run, log, trigger",
        );
    });

    test("GitLab CI has every action, but not every variant: no rerun of everything", async () => {
        h.configure(noProduction(withCi(gitlabCi())));
        assert.equal(said({ action: "status" }) instanceof Object, true);
        const all = await h.ci.call({ service: "orders-api", action: "rerun", run_id: 1, failed_only: false });
        assert.match(all.blocked ?? all.error?.message ?? "", /GitLab CI retries the failed jobs of a pipeline only/);
    });

    test("a refused call runs nothing and asks nobody", async () => {
        h.configure();
        const result = await h.ci.call({ service: "orders-api", action: "trigger", ref: "main" });
        assert.match(
            result.blocked ?? "",
            /^Blocked by jig-core: ci cannot run with this input: ci trigger: GitHub Actions/,
        );
        assert.equal(result.preview, undefined);
        assert.deepEqual(h.gh.calls(), []);
    });
});

describe("a call with the wrong shape is refused with the usage line", () => {
    test("an unknown service, or one without a ci entry, names the ones there are", () => {
        assert.equal(
            said({ action: "status", service: "nope" }),
            'ci: no service named "nope". Services with a ci entry: orders-api (github-actions)',
        );
        assert.match(
            said({ action: "status", service: "billing" }) as string,
            /^ci: billing has no ci entry in the catalog\. Services with a ci entry: orders-api/,
        );
        assert.match(
            said({ action: "status", service: undefined }) as string,
            /^ci status needs service\. Services with a ci entry: orders-api \(github-actions\)$/,
        );
    });

    test("a missing or unknown action", () => {
        assert.match(
            said({}) as string,
            /^ci needs action: services, status, runs, run, log, rerun, trigger\. Usage: ci \{action, service\?, \.\.\.\}/,
        );
        assert.match(
            said({ action: "delete" }) as string,
            /^ci: action must be one of services, status, runs, run, log, rerun, trigger \(got "delete"\)/,
        );
    });

    test("a parameter the action does not take, for this adapter", () => {
        assert.equal(
            said({ action: "runs", run_id: 3 }),
            "ci runs: GitHub Actions (orders-api) does not take run_id. Usage: ci runs {service, branch?, sha?, state?, limit?}",
        );
        h.configure(withCi(jenkinsCi()));
        assert.equal(
            said({ action: "status", branch: "main" }),
            "ci status: Jenkins (orders-api) does not take branch. Usage: ci status {service, run_id?, waitFor?, timeoutSec?}",
        );
        h.configure(withCi(gitlabCi()));
        assert.match(
            said({ action: "status", number: 4 }) as string,
            /^ci status: GitLab CI \(orders-api\) does not take number\./,
        );
    });

    test("a missing parameter", () => {
        assert.equal(said({ action: "run" }), "ci run needs run_id. Usage: ci run {service, run_id}");
        assert.equal(
            said({ action: "rerun" }),
            "ci rerun needs run_id. Usage: ci rerun {service, run_id, failed_only?}",
        );
        h.configure(withCi(gitlabCi()));
        assert.equal(
            said({ action: "trigger" }),
            "ci trigger needs ref. Usage: ci trigger {service, ref, parameters?}",
        );
    });

    test("a value that breaks a limit", () => {
        assert.match(
            said({ action: "runs", limit: 51 }) as string,
            /^ci runs: limit must be a whole number from 1 to 50 \(got 51\)/,
        );
        assert.match(
            said({ action: "log", run_id: 1, tail: 401 }) as string,
            /tail must be a whole number from 1 to 400/,
        );
        assert.deepEqual(said({ action: "log", run_id: 1, grep: "(" }), {
            action: "log",
            environment: "external",
            effect: "read",
        });
        assert.match(said({ action: "status", branch: "--force" }) as string, /branch must be a branch or tag name/);
        assert.match(
            said({ action: "status", sha: "xyz" }) as string,
            /sha must be a commit id of 4 to 64 hexadecimal digits/,
        );
        assert.match(said({ action: "run", run_id: 0 }) as string, /run_id must be a whole number/);
        h.configure(noProduction(withCi(gitlabCi({ trigger: { parameters: { A: "^.*$" } } }))));
        assert.match(
            said({ action: "trigger", ref: "main", parameters: { "bad name": "x" } }) as string,
            /parameters: "bad name" is not a usable name/,
        );
        assert.match(
            said({ action: "trigger", ref: "main", parameters: { A: "x\ny" } }) as string,
            /parameters\.A must be plain text: no line break, control character or invisible character/,
        );
        assert.match(
            said({
                action: "trigger",
                ref: "main",
                parameters: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`P${i}`, "x"])),
            }) as string,
            /at most 20 names/,
        );
    });
});

describe("without a usable catalog", () => {
    test("the tool says ops is not set up and does nothing", () => {
        h.configure({ nonsense: 1 });
        assert.match(said({ action: "status" }) as string, /^ops is not set up/);
    });
});

test("services refuses parameters it does not use", () => {
    h.configure();
    assert.match(said({ action: "services", service: undefined, branch: "main" }) as string, /does not use branch/);
});

test("services is a local read with no service", () => {
    h.configure();
    assert.deepEqual(said({ action: "services", service: undefined }), {
        action: "services",
        environment: "local",
        effect: "read",
    });
});
