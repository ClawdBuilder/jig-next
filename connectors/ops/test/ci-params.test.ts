// What a call to the ci tool must look like (B8) and what its search text means (B7). Jig's engine does not check a call
// against the schema of the tool, so every length and range the schema states is enforced by the tool itself, and a call
// that breaks one is refused with the limit it broke. The tests ask the tool to classify, which is where a call is checked
// first, and then to execute, for the way the tool runs when nothing classified the call.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { selectLog } from "../src/ci/logs.ts";
import { parameters } from "../src/ci/params.ts";
import { framesOf } from "./support/ci-world.ts";
import { ok, setupHarness } from "./support/harness.ts";
import type { Harness } from "./support/harness.ts";
import { ciSection, concourseCi, gitlabCi, jenkinsCi, withCi, withoutEnvironment } from "./support/section.ts";

let h: Harness;
beforeEach(() => {
    h = setupHarness();
    h.configure(ciSection());
});
afterEach(() => h.close());

type Input = Record<string, unknown>;

/** What the tool says about a call: its class, or the message that blocks it. */
function said(input: Input): unknown {
    try {
        return h.ci.declaration.classify({ service: "orders-api", ...input });
    } catch (error) {
        assert.ok(error instanceof TypeError, `a refusal must be a TypeError: ${String(error)}`);
        return error.message;
    }
}

const refusal = (input: Input): string => {
    const found = said(input);
    assert.equal(typeof found, "string", `expected a refusal of ${JSON.stringify(input).slice(0, 80)}`);
    return found as string;
};
const accepted = (input: Input): void =>
    assert.equal(
        typeof said(input),
        "object",
        `expected ${JSON.stringify(input).slice(0, 80)} to be accepted: ${String(said(input))}`,
    );

describe("(B8) a branch or a ref follows the rules of git for a name", () => {
    const BAD = [
        "a/../b",
        "..",
        "a..b",
        "feature/",
        "/feature",
        "x.lock",
        "a/b.lock/c",
        "a/b.lock",
        "a@{1}",
        "@{",
        "a b",
        " a",
        "a ",
        "a\tb",
        "a\nb",
        "a\x01b",
        "a\x7fb",
        "-x",
        "--force",
        "a//b",
        "a~1",
        "a^",
        "a:b",
        "a?b",
        "a*b",
        "a[b",
        "a\\b",
        "@",
        "a.",
        ".hidden",
        "a/.hidden",
        `a${String.fromCodePoint(0x200b)}b`,
        `a${String.fromCodePoint(0x202e)}b`,
        `a${String.fromCodePoint(0x2028)}b`,
    ];

    for (const name of ["branch", "ref"]) {
        // A ref belongs to a trigger, which GitLab has and GitHub Actions has not.
        const action = name === "branch" ? "status" : "trigger";
        test(`${name}: a name git would not accept is refused, each with the same message`, () => {
            h.configure(ciSectionFor(action));
            for (const bad of BAD) {
                assert.match(
                    refusal({ action, [name]: bad }),
                    new RegExp(
                        `^ci ${action}: ${name} must be a branch or tag name: at most 200 characters, no spaces or control characters`,
                    ),
                    JSON.stringify(bad),
                );
            }
        });

        test(`${name}: the usual names are accepted`, () => {
            h.configure(ciSectionFor(action));
            for (const good of [
                "main",
                "feature/one",
                "release/1.2",
                "v1.0.0",
                "a.b",
                "fix-123",
                "user/ünï/ñ",
                "a_b",
                "HEAD",
                "x".repeat(200),
            ]) {
                accepted({ action, [name]: good });
            }
        });

        test(`${name}: at most 200 characters, and a value of 10,000 is refused with a short message`, () => {
            h.configure(ciSectionFor(action));
            const message = refusal({ action, [name]: "x".repeat(10_000) });
            assert.match(message, /at most 200 characters/);
            assert.ok(message.length < 700, `the message does not repeat the value: ${message.length} characters`);
            assert.match(refusal({ action, [name]: "x".repeat(201) }), /at most 200 characters/);
            assert.match(refusal({ action, [name]: 5 }), /must be a branch or tag name/);
            assert.match(refusal({ action, [name]: "" }), /must be a branch or tag name/);
        });
    }
});

/** The section of the call: GitLab for a trigger, which takes a ref, and GitHub Actions otherwise. */
function ciSectionFor(action: string) {
    return action === "trigger" ? gitlabSection() : ciSection();
}

/** A section whose CI is the given entry and whose service has no production, so a write is not refused for it. */
function ciSectionWith(ci: Record<string, unknown>) {
    return withoutEnvironment(withCi(ci), "orders-api", "production");
}

const gitlabSection = () => ciSectionWith(gitlabCi());

describe("(B8) an environment is a name of at most 40 characters", () => {
    test("a longer one, an odd one, or one that is not text is refused before the catalog is asked", () => {
        assert.match(
            refusal({ action: "status", environment: "e".repeat(41) }),
            /^ci status: environment must be an environment name of 1 to 40 letters/,
        );
        assert.match(refusal({ action: "status", environment: "e".repeat(10_000) }), /1 to 40 letters/);
        for (const bad of ["", "a b", "-a", "1a", "a/b", "a\nb", 7, true, { a: 1 }, ["staging"]]) {
            assert.match(
                refusal({ action: "status", environment: bad }),
                /environment must be an environment name of 1 to 40 letters/,
                JSON.stringify(bad),
            );
        }
    });

    test("a name of exactly 40 characters is looked up, and the catalog says it has none", () => {
        assert.match(refusal({ action: "status", environment: "e".repeat(40) }), /orders-api has no environment/);
    });
});

describe("(B8) a service is a name of at most 100 characters", () => {
    test("a longer one or one that is not text is refused without looking it up", () => {
        assert.match(
            refusal({ action: "status", service: "s".repeat(101) }),
            /^ci status: service must be a service name of 1 to 100 characters/,
        );
        assert.match(refusal({ action: "status", service: 5 }), /service must be a service name/);
        assert.match(refusal({ action: "status", service: "a\nb" }), /service must be a service name/);
        assert.match(refusal({ action: "status", service: "" }), /service must be a service name|needs service/);
    });
});

describe("(B8) the numbers and the texts have the limits the schema states", () => {
    const row =
        (name: string, action: string, extra: Input = {}) =>
        (value: unknown) =>
            refusal({ action, ...extra, [name]: value });

    test("whole numbers: run_id, number, limit, tail, timeoutSec", () => {
        for (const bad of [0, -1, 1.5, "3", Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, false, [], {}]) {
            assert.match(row("run_id", "run")(bad), /run_id must be a whole number from 1 to/, String(bad));
            assert.match(row("number", "status")(bad), /number must be a whole number from 1 to/, String(bad));
        }
        assert.match(row("limit", "runs")(0), /limit must be a whole number from 1 to 50 \(got 0\)/);
        assert.match(row("limit", "runs")(51), /limit must be a whole number from 1 to 50 \(got 51\)/);
        assert.match(row("tail", "log", { run_id: 1 })(0), /tail must be a whole number from 1 to 400/);
        assert.match(row("tail", "log", { run_id: 1 })(401), /tail must be a whole number from 1 to 400/);
        assert.match(
            row("timeoutSec", "status", { waitFor: "finished" })(301),
            /timeoutSec must be a whole number from 1 to 300/,
        );
        accepted({ action: "runs", limit: 50 });
        accepted({ action: "runs", limit: 1 });
        accepted({ action: "log", run_id: 1, tail: 400 });
        accepted({ action: "status", waitFor: "finished", timeoutSec: 300 });
        accepted({ action: "run", run_id: Number.MAX_SAFE_INTEGER });
    });

    test("texts: sha, state, job and grep", () => {
        assert.match(row("sha", "status")("abc"), /sha must be a commit id of 4 to 64 hexadecimal digits/);
        assert.match(row("sha", "status")("a".repeat(65)), /sha must be a commit id of 4 to 64 hexadecimal digits/);
        assert.match(row("sha", "status")("xyz1"), /sha must be a commit id/);
        accepted({ action: "status", sha: "abcd" });
        accepted({ action: "status", sha: "A".repeat(64) });
        assert.match(row("state", "runs")("s".repeat(31)), /state must be a state such as failure/);
        assert.match(row("state", "runs")("in progress"), /state must be a state such as failure/);
        assert.match(row("job", "log", { run_id: 1 })("j".repeat(201)), /job must be one line of 1 to 200 characters/);
        assert.match(row("job", "log", { run_id: 1 })(""), /job must be one line of 1 to 200 characters/);
        assert.match(row("job", "log", { run_id: 1 })("a\nb"), /job must be one line/);
        assert.match(
            row("grep", "log", { run_id: 1 })("g".repeat(201)),
            /grep must be one line of 1 to 200 characters/,
        );
        assert.match(row("grep", "log", { run_id: 1 })("a\u{85}b"), /grep must be one line/);
        accepted({ action: "log", run_id: 1, grep: "g".repeat(200) });
    });

    test("flags are true or false, and waitFor is only finished", () => {
        assert.match(
            refusal({ action: "status", required_only: "yes" }),
            /required_only must be true or false \(got "yes"\)/,
        );
        assert.match(refusal({ action: "status", required_only: 1 }), /required_only must be true or false/);
        h.configure(ciSection());
        assert.match(refusal({ action: "rerun", run_id: 1, failed_only: "no" }), /failed_only must be true or false/);
        assert.match(refusal({ action: "status", waitFor: "forever" }), /waitFor must be "finished" \(got "forever"\)/);
    });

    test("the schema states the same limits the tool enforces", () => {
        const properties = (parameters as unknown as { properties: Record<string, Record<string, unknown>> })
            .properties;
        assert.equal(properties.branch?.maxLength, 200);
        assert.equal(properties.environment?.maxLength, 40);
        assert.equal(properties.service?.maxLength, 100);
        assert.equal(properties.limit?.maximum, 50);
        assert.equal(properties.tail?.maximum, 400);
        assert.equal(properties.timeoutSec?.maximum, 300);
        assert.equal(properties.timeoutSec?.minimum, 1);
        assert.equal(properties.sha?.maxLength, 64);
        assert.equal(properties.sha?.minLength, 4);
    });

    test("the limits hold when the tool runs without a classification, and for a preview", async () => {
        const run = (input: Input) => h.ci.tool.execute({ service: "orders-api", ...input }, h.context());
        await assert.rejects(run({ action: "status", branch: "x".repeat(10_000) }), /at most 200 characters/);
        await assert.rejects(run({ action: "runs", limit: 1000 }), /limit must be a whole number from 1 to 50/);
        await assert.rejects(run({ action: "log", run_id: 1, tail: 0 }), /tail must be a whole number/);
        h.configure(gitlabSection());
        await assert.rejects(
            h.ci.tool.preview?.(
                { service: "orders-api", action: "trigger", ref: "a..b" },
                new AbortController().signal,
            ) ?? Promise.resolve(),
            /ref must be a branch or tag name/,
        );
        assert.deepEqual(h.gh.calls(), []);
    });
});

describe("(B8) a key the tool has no parameter for is refused", () => {
    test("an unknown key is named, with the parameters there are", () => {
        const message = refusal({ action: "status", foo: 1 });
        assert.match(
            message,
            /^ci status: "foo" is not a parameter of ci\. The parameters are: action, service, environment, number, branch, sha, run_id, /,
        );
        assert.match(refusal({ action: "log", run_id: 1, Grep: "x" }), /"Grep" is not a parameter of ci/);
        assert.match(
            refusal({ action: "runs", limit: 1, extra: undefined }),
            /"extra" is not a parameter of ci/,
            "whatever its value",
        );
        assert.match(refusal({ action: "status", foo: null }), /"foo" is not a parameter of ci/);
    });

    test("ticket is not a parameter of the ci tool: only the pin line of a trigger reads one, from the repository", () => {
        assert.match(
            refusal({ action: "status", ticket: "PROJ-1" }),
            /^ci status: "ticket" is not a parameter of ci\./,
        );
        assert.match(
            refusal({ action: "trigger", ref: "main", ticket: "PROJ-1" }),
            /"ticket" is not a parameter of ci/,
        );
    });

    test("many unknown keys are named, five at most, and each is cut", () => {
        const message = refusal({
            action: "status",
            ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}${"x".repeat(100)}`, 1])),
        });
        assert.equal((message.match(/"k\d/g) ?? []).length, 5);
        assert.ok(message.length < 1_200, String(message.length));
    });

    test("a parameter of ci that this action or this system does not take is refused too, with the usage line", () => {
        assert.match(
            refusal({ action: "runs", run_id: 1 }),
            /^ci runs: GitHub Actions \(orders-api\) does not take run_id\. Usage: ci runs \{/,
        );
        h.configure(ciSectionWith(jenkinsCi()));
        assert.match(
            refusal({ action: "status", branch: "main" }),
            /^ci status: Jenkins \(orders-api\) does not take branch\./,
        );
        h.configure(ciSectionWith(concourseCi()));
        assert.match(refusal({ action: "trigger", ref: "main" }), /Concourse \(orders-api\) does not take ref\./);
    });

    test("services takes nothing else, and every other action needs a known action", () => {
        assert.match(refusal({ action: "services", foo: 1, service: undefined }), /^ci services does not use foo\./);
        assert.match(refusal({ action: "nope" }), /^ci: action must be one of /);
        assert.match(refusal({ action: "x".repeat(1_000) }), /^ci: action must be one of .*\(got "x{30}"\)/);
    });
});

describe("(B7) a search of a log is a literal text, whatever its case, and never a pattern", () => {
    const LOG = ["start", "call(x) failed", "a.c and abc", "[error] boom", "ERROR: Boom", "end", ""].join("\n");

    test("a character a pattern would read is only itself", () => {
        const find = (grep: string) => selectLog(LOG, { grep });
        assert.deepEqual(
            find("a.c").text.split("\n"),
            ["3: a.c and abc"],
            "the dot is a dot, so abc does not match it alone",
        );
        assert.equal(find("a.c").note, "1 matching lines");
        assert.equal(find("(x)").text, "2: call(x) failed");
        assert.equal(find("[error]").text, "4: [error] boom");
        assert.equal(find("(").text, "2: call(x) failed");
        assert.equal(find("start|end").note, "no line contains start|end", "a bar is a bar");
        assert.equal(find("^start").note, "no line contains ^start");
        assert.equal(find("end$").note, "no line contains end$");
        assert.equal(find("\\").note, "no line contains \\");
        assert.equal(find("e.*r").note, "no line contains e.*r");
    });

    test("case does not matter", () => {
        assert.deepEqual(selectLog(LOG, { grep: "boom" }).text.split("\n"), ["4: [error] boom", "5: ERROR: Boom"]);
        assert.deepEqual(selectLog(LOG, { grep: "ERROR" }).text.split("\n"), ["4: [error] boom", "5: ERROR: Boom"]);
    });

    test("a pattern that would take minutes on a long line takes no time at all", () => {
        const evil = `${"a".repeat(60)}!\n`.repeat(2_000);
        const started = Date.now();
        const picked = selectLog(evil, { grep: "(a+)+$" });
        assert.equal(picked.note, "no line contains (a+)+$");
        assert.ok(Date.now() - started < 2_000, "no backtracking: the text is searched, not matched");
    });

    test("the same holds in every system's log action, and nothing in the call is a pattern", async () => {
        h.gh.on("run view", {
            json: {
                databaseId: 101,
                name: "ci",
                status: "completed",
                conclusion: "failure",
                headBranch: "b",
                headSha: "a".repeat(40),
                event: "push",
                createdAt: "",
                url: "",
                jobs: [{ databaseId: 12, name: "unit", status: "completed", conclusion: "failure", url: "" }],
            },
        });
        h.gh.on("api", { stdout: `${"a".repeat(50)}!\nfine (a+)+$ here\n` }, ["actions/jobs/12/logs"]);
        const found = ok(await h.ci.call({ service: "orders-api", action: "log", run_id: 101, grep: "(a+)+$" }));
        assert.deepEqual(framesOf(found)[0]?.lines, ["2: fine (a+)+$ here"]);
    });
});
