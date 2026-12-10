// What a `ci trigger` may send. B5: the catalog lists, for each service, the parameters a call may set and the pattern
// each value must match; with no list a trigger takes none, and a name that changes how the CI job itself runs is refused
// unless the entry says otherwise. B4: the preview shows each parameter on a line of its own with its whole value, quoted,
// and a value that holds an invisible or a line-breaking character, or that is too long, is refused and never cut.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { describe, test } from "node:test";
import { layered } from "@clawdbuilder/jig-runtime";
import { OPS_REPLACE, validateOps } from "../src/catalog.ts";
import { compileRule, DANGEROUS_NAME, MAX_RULE_CHARS, MAX_VALUE_CHARS } from "../src/ci/trigger.ts";
import { ciWorld } from "./support/ci-world.ts";
import type { CiWorld } from "./support/ci-world.ts";
import { gitlabResponder, gitlabWorld, job, pipeline, TOKEN as GITLAB_TOKEN } from "./support/fake-gitlab.ts";
import { jenkinsResponder, jenkinsWorld, build, TOKEN as JENKINS_TOKEN } from "./support/fake-jenkins.ts";
import { ok } from "./support/harness.ts";
import { concourseCi, gitlabCi, jenkinsCi, withCi, withJobs } from "./support/section.ts";
import type { Raw } from "./support/section.ts";

const CI_AT = "ops.services.orders-api.ci";
const trigger = (parameters: Record<string, unknown>, more: Raw = {}): Raw => ({ parameters, ...more });
const gitlabWith = (entry: unknown): string[] => validateOps(withCi(gitlabCi({ trigger: entry })));
const char = (code: number): string => String.fromCodePoint(code);

describe("(B5) ci.trigger.parameters in the catalog", () => {
    test("a GitLab or Jenkins entry may list parameters, each with an anchored pattern, and so may the job of an environment", () => {
        assert.deepEqual(gitlabWith(trigger({ DEPLOY_ENV: "^(dev|qa)$", REASON: "^[A-Za-z0-9 .-]{1,80}$" })), []);
        assert.deepEqual(validateOps(withCi(jenkinsCi({ trigger: trigger({ VERSION: "^[0-9.]+$" }) }))), []);
        assert.deepEqual(validateOps(withJobs({ qa: gitlabCi({ trigger: trigger({ A: "^1$" }) }) })), []);
        assert.deepEqual(gitlabWith(trigger({})), [], "an entry that lists none says so, and takes none");
        assert.deepEqual(gitlabWith({}), []);
    });

    test("GitHub Actions and Concourse have no trigger parameters, so the field is unknown there", () => {
        const wrong = trigger({ A: "^1$" });
        assert.deepEqual(validateOps(withCi({ system: "github-actions", trigger: wrong })), [
            `${CI_AT}.trigger: unknown field for github-actions`,
        ]);
        assert.deepEqual(validateOps(withCi(concourseCi({ trigger: wrong }))), [
            `${CI_AT}.trigger: unknown field for concourse`,
        ]);
    });

    test("a pattern is anchored with ^ and $, so that it matches the whole value", () => {
        for (const rule of ["abc", "^abc", "abc$", "^abc\\$", ".*"]) {
            assert.deepEqual(
                gitlabWith(trigger({ A: rule })),
                [
                    `${CI_AT}.trigger.parameters."A": must start with ^ and end with $, so that it matches the whole value`,
                ],
                rule,
            );
        }
    });

    test("a pattern is a regular expression that compiles, on one line, of at most 200 characters", () => {
        assert.match(gitlabWith(trigger({ A: "^(a$" }))[0] ?? "", /\."A": not a valid regular expression: /);
        assert.match(gitlabWith(trigger({ A: "^[$" }))[0] ?? "", /\."A": not a valid regular expression: /);
        const long = `^${"a".repeat(MAX_RULE_CHARS - 1)}$`;
        assert.equal(long.length, MAX_RULE_CHARS + 1);
        assert.match(
            gitlabWith(trigger({ A: long }))[0] ?? "",
            /\."A": must be one line of at most 200 characters, without control or formatting characters/,
        );
        assert.deepEqual(gitlabWith(trigger({ A: `^${"a".repeat(MAX_RULE_CHARS - 2)}$` })), [], "exactly 200 is fine");
        assert.match(gitlabWith(trigger({ A: "^a\nb$" }))[0] ?? "", /one line of at most 200 characters/);
        assert.match(
            gitlabWith(trigger({ A: `^a${char(0x200b)}$` }))[0] ?? "",
            /without control or formatting characters/,
        );
        assert.match(gitlabWith(trigger({ A: "" }))[0] ?? "", /\."A": must be a pattern: a non-empty string/);
        assert.match(gitlabWith(trigger({ A: 7 }))[0] ?? "", /\."A": must be a pattern: a non-empty string/);
    });

    test("the shape is checked: an object, known keys, usable names, at most 20 of them", () => {
        assert.match(gitlabWith("^a$")[0] ?? "", /^ops\.services\.orders-api\.ci\.trigger: must be an object/);
        assert.deepEqual(gitlabWith({ parameter: {} }), [`${CI_AT}.trigger."parameter": unknown field`]);
        assert.deepEqual(gitlabWith({ parameters: "A" }), [
            `${CI_AT}.trigger.parameters: must be an object of parameter names and anchored patterns`,
        ]);
        assert.match(
            gitlabWith(trigger({ "bad name": "^a$" }))[0] ?? "",
            /\.parameters\."bad name": not a usable name/,
        );
        const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`P${i}`, "^a$"]));
        assert.deepEqual(gitlabWith(trigger(many)), [`${CI_AT}.trigger.parameters: at most 20 names`]);
        assert.deepEqual(gitlabWith({ allowDangerous: "yes" }), [
            `${CI_AT}.trigger.allowDangerous: must be true or false`,
        ]);
        assert.match(
            validateOps(withJobs({ qa: gitlabCi({ trigger: trigger({ A: "x" }) }) }))[0] ?? "",
            /^ops\.services\.orders-api\.environments\.qa\.job\.trigger\.parameters\."A": must start with \^ and end with \$/,
        );
    });

    test("a name that changes how the CI job itself runs is refused, whatever its case, unless the entry allows it", () => {
        const names = [
            "CI_JOB_TOKEN",
            "GITLAB_USER_ID",
            "BASH_ENV",
            "ENV",
            "LD_PRELOAD",
            "DYLD_INSERT_LIBRARIES",
            "GIT_SSH_COMMAND",
            "SSH_AUTH_SOCK",
            "NODE_OPTIONS",
            "PYTHONPATH",
            "PERL5LIB",
            "RUBYOPT",
            "JAVA_TOOL_OPTIONS",
            "_JAVA_OPTIONS",
            "PATH",
            "HOME",
            "Path",
            "git_dir",
            "Bash_Env",
        ];
        for (const name of names) {
            assert.match(
                gitlabWith(trigger({ [name]: "^a$" }))[0] ?? "",
                /this name changes how the CI job itself runs .* set allowDangerous: true in this trigger entry only if you mean it/,
                name,
            );
            assert.deepEqual(
                gitlabWith(trigger({ [name]: "^a$" }, { allowDangerous: true })),
                [],
                `${name} with allowDangerous`,
            );
        }
        // Names that only look alike are fine.
        for (const name of [
            "ENVIRONMENT",
            "PATHS",
            "HOMEDIR",
            "MY_CI_X",
            "DEPLOY_ENV",
            "LDX",
            "GITHUB_REF",
            "CIRCLE",
        ]) {
            assert.deepEqual(gitlabWith(trigger({ [name]: "^a$" })), [], name);
        }
        assert.ok(DANGEROUS_NAME.test("Path"));
    });

    test("a pattern that has a top-level alternation is still anchored as a whole", () => {
        const rule = compileRule("^dev|qa$");
        assert.equal(rule.test("dev"), true);
        assert.equal(rule.test("qa"), true);
        assert.equal(rule.test("devils"), false, "a value that merely starts with dev is not a match");
        assert.equal(rule.test("aqa"), false);
    });

    test("the rules replace the company's whole when the user's layer names them, so the two are never a mix", () => {
        assert.ok(OPS_REPLACE.includes("services.*.ci.trigger"));
        assert.ok(OPS_REPLACE.includes("services.*.environments.*.job.trigger"));
        const company = { services: { "orders-api": { ci: gitlabCi({ trigger: trigger({ A: "^1$", B: "^2$" }) }) } } };
        const mine = { services: { "orders-api": { ci: { trigger: trigger({ A: "^3$" }) } } } };
        const merged = layered(company, mine, OPS_REPLACE) as typeof company;
        assert.deepEqual(merged.services["orders-api"].ci.trigger, trigger({ A: "^3$" }));
        const mixed = layered(company, mine) as {
            services: Record<string, { ci: { trigger: { parameters: unknown } } }>;
        };
        assert.deepEqual(mixed.services["orders-api"]?.ci.trigger.parameters, { A: "^3$", B: "^2$" });
    });
});

// ---- the tool -----------------------------------------------------------------------------------------------------

const ALLOWED = { DEPLOY_ENV: "^(staging|qa)$", REASON: "^.{0,500}$", TICKET: "^[A-Z]+-[0-9]+$" };

async function gitlab(t: TestContext, ci: Raw = gitlabCi({ trigger: trigger(ALLOWED) })): Promise<CiWorld> {
    const world = gitlabWorld({ pipelines: [pipeline(8, "success")], jobs: { 8: [job(80, "build", "success")] } });
    return ciWorld(t, { ci, responder: gitlabResponder(world), secrets: { "env:GITLAB_TOKEN": GITLAB_TOKEN } });
}

async function jenkins(t: TestContext, ci: Raw): Promise<CiWorld> {
    const world = jenkinsWorld({ builds: [build(11, "SUCCESS")] });
    return ciWorld(t, { ci, responder: jenkinsResponder(world), secrets: { "env:JENKINS_TOKEN": JENKINS_TOKEN } });
}

const refused = async (g: CiWorld, parameters: Record<string, unknown>): Promise<string> =>
    (await g.call({ action: "trigger", ref: "main", parameters })).blocked ?? "";

const posts = (g: CiWorld) => g.requests.filter((request) => request.method === "POST");

describe("(B5) a trigger takes only the parameters the catalog lists", () => {
    test("with no entry a trigger takes none, and a trigger without parameters still works", async (t) => {
        const g = await gitlab(t, gitlabCi());
        assert.match(
            await refused(g, { DEPLOY_ENV: "qa" }),
            /ci trigger: orders-api allows no trigger parameters: the catalog's ci\.trigger\.parameters lists the ones a call may set, and it lists none/,
        );
        assert.deepEqual(posts(g), []);
        ok(await g.call({ action: "trigger", ref: "main" }));
        assert.equal(posts(g).length, 1);
        const empty = await gitlab(t, gitlabCi({ trigger: trigger({}) }));
        assert.match(await refused(empty, { A: "1" }), /allows no trigger parameters/);
    });

    test("a name that is not listed is refused, and says which are", async (t) => {
        const g = await gitlab(t);
        assert.match(
            await refused(g, { OTHER: "x" }),
            /parameters\.OTHER is not allowed for orders-api; the catalog allows: DEPLOY_ENV, REASON, TICKET/,
        );
        assert.deepEqual(g.requests, [], "nothing was asked of the server");
    });

    test("a value must match the whole pattern of its name", async (t) => {
        const g = await gitlab(t);
        for (const [name, value] of [
            ["DEPLOY_ENV", "staging-extra"],
            ["DEPLOY_ENV", "prod"],
            ["DEPLOY_ENV", " qa"],
            ["TICKET", "abc-1"],
            ["TICKET", "ABC-1 "],
        ] as const) {
            assert.match(
                await refused(g, { [name]: value }),
                new RegExp(`parameters\\.${name} does not match the pattern the catalog allows for it`),
                `${name}=${value}`,
            );
        }
        const result = await g.call({
            action: "trigger",
            ref: "main",
            parameters: { DEPLOY_ENV: "qa", TICKET: "ABC-1" },
        });
        ok(result);
        assert.deepEqual(JSON.parse(posts(g)[0]?.body ?? "{}").variables, [
            { key: "DEPLOY_ENV", value: "qa", variable_type: "env_var" },
            { key: "TICKET", value: "ABC-1", variable_type: "env_var" },
        ]);
    });

    test("a top-level alternation in a pattern does not let a longer value through", async (t) => {
        const g = await gitlab(t, gitlabCi({ trigger: trigger({ A: "^dev|qa$" }) }));
        assert.match(await refused(g, { A: "devils" }), /does not match the pattern/);
        ok(await g.call({ action: "trigger", ref: "main", parameters: { A: "dev" } }));
    });

    test("a name of the denylist is refused in the call, whatever its case, and works only when the entry allows it", async (t) => {
        const g = await gitlab(t);
        for (const name of [
            "GIT_SSH_COMMAND",
            "BASH_ENV",
            "CI_JOB_TOKEN",
            "PATH",
            "Path",
            "ld_preload",
            "NODE_OPTIONS",
        ]) {
            assert.match(
                await refused(g, { [name]: "x" }),
                new RegExp(`parameters: ${name} is refused: it changes how the CI job itself runs`),
                name,
            );
        }
        assert.deepEqual(g.requests, []);
        const open = await gitlab(t, gitlabCi({ trigger: trigger({ GIT_TRACE: "^1$" }, { allowDangerous: true }) }));
        ok(await open.call({ action: "trigger", ref: "main", parameters: { GIT_TRACE: "1" } }));
        assert.match(
            await refused(open, { PATH: "/tmp" }),
            /parameters\.PATH is not allowed for orders-api/,
            "listed names only, even then",
        );
    });

    test("a name that looks like a property of every object is just a name that is not listed", async (t) => {
        const g = await gitlab(t);
        const input = JSON.parse('{"__proto__": "x", "constructor": "y"}') as Record<string, unknown>;
        assert.match(await refused(g, input), /parameters\.__proto__ is not allowed for orders-api/);
        assert.match(await refused(g, { constructor: "y" }), /parameters\.constructor is not allowed for orders-api/);
        assert.match(await refused(g, { "bad name": "y" }), /"bad name" is not a usable name/);
    });

    test("Jenkins takes the same rules, and so does the job of an environment, by its own entry", async (t) => {
        const j = await jenkins(t, jenkinsCi({ trigger: trigger({ VERSION: "^[0-9.]+$" }) }));
        assert.match(
            (await j.call({ action: "trigger", parameters: { VERSION: "latest" } })).blocked ?? "",
            /does not match the pattern/,
        );
        assert.match(
            (await j.call({ action: "trigger", parameters: { OTHER: "1" } })).blocked ?? "",
            /parameters\.OTHER is not allowed/,
        );
        ok(await j.call({ action: "trigger", parameters: { VERSION: "1.4.3" } }));
        const world = gitlabWorld({ pipelines: [pipeline(8, "success")], jobs: { 8: [] } });
        const raw = withJobs(
            { qa: gitlabCi({ trigger: trigger({ A: "^1$" }) }) },
            undefined,
            gitlabCi({ trigger: trigger({ B: "^2$" }) }),
        );
        const g = await ciWorld(t, {
            section: raw,
            responder: gitlabResponder(world),
            secrets: { "env:GITLAB_TOKEN": GITLAB_TOKEN },
        });
        assert.match(
            (await g.call({ action: "trigger", environment: "qa", ref: "main", parameters: { B: "2" } })).blocked ?? "",
            /parameters\.B is not allowed for orders-api; the catalog allows: A/,
            "the job's own list, not the service's",
        );
        ok(await g.call({ action: "trigger", environment: "qa", ref: "main", parameters: { A: "1" } }));
    });

    test("the rules are checked when the tool runs without jig-core's classification too", async (t) => {
        const g = await gitlab(t);
        await assert.rejects(
            g.h.ci.tool.execute(
                { service: "orders-api", action: "trigger", ref: "main", parameters: { OTHER: "x" } },
                g.h.context(),
            ),
            /parameters\.OTHER is not allowed/,
        );
        assert.deepEqual(posts(g), []);
    });
});

describe("(B4) the preview of a trigger shows each parameter, whole and quoted", () => {
    test("one parameter per line, the value quoted as JSON quotes it", async (t) => {
        const g = await gitlab(t);
        const reason = 'say "hi" \\ and go';
        const result = await g.call({
            action: "trigger",
            ref: "main",
            parameters: { REASON: reason, DEPLOY_ENV: "qa" },
        });
        const body = result.preview?.body ?? "";
        assert.match(body, /\nVariables:\n {2}DEPLOY_ENV = "qa"\n {2}REASON = "say \\"hi\\" \\\\ and go"\n/);
        assert.equal(body.split("\n").filter((line) => line.startsWith("  ")).length, 2, "two lines, one for each");
        ok(result);
        assert.equal(
            JSON.parse(posts(g)[0]?.body ?? "{}").variables[1].value,
            reason,
            "what was previewed is what is sent",
        );
    });

    test("the value is shown whole, even at the limit of 500 characters, never cut", async (t) => {
        const g = await gitlab(t);
        const value = `${"x".repeat(MAX_VALUE_CHARS - 3)}end`;
        const result = await g.call({ action: "trigger", ref: "main", parameters: { REASON: value } });
        assert.ok((result.preview?.body ?? "").includes(`  REASON = ${JSON.stringify(value)}\n`), "all 500 characters");
        ok(result);
    });

    test("a value over its limit is refused, not cut", async (t) => {
        const g = await gitlab(t);
        assert.match(
            await refused(g, { REASON: "x".repeat(MAX_VALUE_CHARS + 1) }),
            /parameters\.REASON is 501 characters; the limit is 500, and a longer value is refused, never cut/,
        );
        assert.deepEqual(g.requests, []);
    });

    test("a value that holds a line break, a control character or an invisible one is refused", async (t) => {
        const g = await gitlab(t);
        const unsafe: Array<[string, string]> = [
            ["a line feed", "a\nb"],
            ["a carriage return", "a\rb"],
            ["a tab", "a\tb"],
            ["a nul", `a${char(0)}b`],
            ["an escape", `a${char(0x1b)}b`],
            ["a delete", `a${char(0x7f)}b`],
            ["a C1 control", `a${char(0x9f)}b`],
            ["next line (U+0085)", `a${char(0x85)}b`],
            ["line separator (U+2028)", `a${char(0x2028)}b`],
            ["paragraph separator (U+2029)", `a${char(0x2029)}b`],
            ["a zero-width space (U+200B)", `a${char(0x200b)}b`],
            ["a right-to-left override (U+202E)", `a${char(0x202e)}b`],
            ["a bidi isolate (U+2066)", `a${char(0x2066)}b`],
            ["a byte order mark (U+FEFF)", `a${char(0xfeff)}b`],
            ["a soft hyphen (U+00AD)", `a${char(0xad)}b`],
            ["a word joiner (U+2060)", `a${char(0x2060)}b`],
        ];
        for (const [what, value] of unsafe) {
            assert.match(
                await refused(g, { REASON: value }),
                /parameters\.REASON must be plain text: no line break, control character or invisible character/,
                what,
            );
        }
        assert.deepEqual(g.requests, []);
        ok(
            await g.call({
                action: "trigger",
                ref: "main",
                parameters: { REASON: "caf\u{e9} \u{1f680} \u{4e2d}\u{6587}" },
            }),
        );
    });

    test("it does not matter that the pattern of the catalog would have let such a value through", async (t) => {
        const g = await gitlab(t, gitlabCi({ trigger: trigger({ A: "^[\\s\\S]*$" }) }));
        assert.match(await refused(g, { A: "x\ny" }), /must be plain text/);
        assert.match(await refused(g, { A: `x${char(0x202e)}y` }), /must be plain text/);
    });

    test("Jenkins shows its parameters the same way, and sends them as a form", async (t) => {
        const g = await jenkins(t, jenkinsCi({ trigger: trigger({ VERSION: "^[0-9.]+$", NOTE: "^.*$" }) }));
        const result = await g.call({ action: "trigger", parameters: { NOTE: 'a & b = "c"', VERSION: "1.4.3" } });
        assert.match(
            result.preview?.body ?? "",
            /\nParameters:\n {2}NOTE = "a & b = \\"c\\""\n {2}VERSION = "1\.4\.3"\n/,
        );
        ok(result);
        assert.equal(posts(g)[0]?.body, "NOTE=a+%26+b+%3D+%22c%22&VERSION=1.4.3");
        const plain = async (parameters: Record<string, unknown>) =>
            (await g.call({ action: "trigger", parameters })).blocked ?? "";
        assert.match(await plain({ NOTE: "a\nb" }), /must be plain text/);
        assert.match(
            (await g.call({ action: "trigger", parameters: { NOTE: "x".repeat(501) } })).blocked ?? "",
            /is 501 characters; the limit is 500/,
        );
    });

    test("a change of a parameter is a change of the approval", async (t) => {
        const g = await gitlab(t);
        const one = await g.call({ action: "trigger", ref: "main", parameters: { DEPLOY_ENV: "qa" } });
        const two = await g.call({ action: "trigger", ref: "main", parameters: { DEPLOY_ENV: "staging" } });
        assert.notEqual(one.preview?.fingerprint, two.preview?.fingerprint);
    });
});
