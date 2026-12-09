// The connector's pure parts: workflow files, the `workflow` section, plan.md, the test command of a repository, and the
// JDK a Gradle build is given. Nothing here starts a program.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import {
    chooseJava,
    parsePlan,
    parseWorkflow,
    settingsFrom,
    validateWorkflowSection,
} from "@clawdbuilder/jig-workflow";
import type { WorkflowStateFile } from "@clawdbuilder/jig-protocol";
import { newState, readState, statePath, writeState } from "../src/store.ts";
import type { WorkflowState } from "../src/store.ts";
import { detectCommand, planTest, withEnvironment } from "../src/tests.ts";
import { FEATURE, folder, PLAN } from "./support.ts";

const parsed = (value: unknown, name = "feature") => parseWorkflow(JSON.stringify(value), name);
const errors = (value: unknown, name = "feature") => {
    const result = parsed(value, name);
    return "errors" in result ? result.errors : [];
};

describe("workflow files", () => {
    test("a valid file gives the workflow, with the default branch", () => {
        const result = parsed(FEATURE);
        assert.ok("workflow" in result);
        assert.equal(result.workflow.stages.length, 6);
        assert.deepEqual(result.workflow.holds[1], { until: "tests-pass-at-head", calls: ["git push", "pr create"] });
        const plain = parsed({ name: "fix_1", stages: [{ id: "one" }] }, "fix_1");
        assert.ok("workflow" in plain && plain.workflow.branch === "{ticket}" && plain.workflow.holds.length === 0);
    });

    test("is checked strictly, each problem naming its key", () => {
        assert.deepEqual(errors({ ...FEATURE, owner: "me" }), ["owner: unknown field"]);
        assert.match(
            errors({ ...FEATURE, name: "other" })[0] ?? "",
            /name: is "other", and the file is "feature\.json"/,
        );
        assert.deepEqual(errors({ name: "feature", stages: [] }), ["stages: must be a list of 1 to 30 stages"]);
        assert.deepEqual(errors({ name: "feature", stages: [{ id: "a", exit: ["coffee"] }] }), [
            'stages[0].exit[0]: "coffee" is not a condition (notes-updated, plan-approved, tests-pass-at-head, review-done, pull-request-open, checks-pass, pull-request-merged, ticket-closed, scenarios-pass, you-approve)',
        ]);
        assert.deepEqual(errors({ name: "feature", stages: [{ id: "a" }, { id: "a" }] }), [
            'stages[1].id: "a" is used by an earlier stage',
        ]);
        assert.deepEqual(errors({ name: "feature", stages: [{ id: "a", when: 1 }] }), [
            "stages[0].when: unknown field",
        ]);
        assert.deepEqual(errors({ name: "feature", stages: [{ id: "a", scenarios: [0] }] }), [
            "stages[0].scenarios[0]: 0 is not a scenario number from 1 to 50",
        ]);
        assert.match(
            errors({ name: "feature", match: { ticket: "(" }, stages: [{ id: "a" }] })[0] ?? "",
            /^match\.ticket: not a regular expression/,
        );
        assert.deepEqual(errors({ name: "feature", branch: "main", stages: [{ id: "a" }] }), [
            'branch: must be text with {ticket} in it, such as "feature/{ticket}"',
        ]);
        assert.deepEqual(
            errors({ name: "feature", stages: [{ id: "a" }], holds: [{ until: "plan-approved", calls: [] }] }),
            ['holds[0].calls: name at least one call, such as "git push" or "write"'],
        );
        assert.deepEqual(
            errors({
                name: "feature",
                stages: [{ id: "a" }],
                holds: [{ until: "lunch", calls: ["git push --force"] }],
            }),
            [
                'holds[0].until: "lunch" is not a condition (notes-updated, plan-approved, tests-pass-at-head, review-done, pull-request-open, checks-pass, pull-request-merged, ticket-closed, scenarios-pass, you-approve)',
                'holds[0].calls[0]: "git push --force" is not a call such as "git push" or "write"',
            ],
        );
        assert.match(errors("{" as unknown)[0] ?? "", /^the file must hold one JSON object|^not valid JSON/);
        assert.match((parseWorkflow("{ nope", "feature") as { errors: string[] }).errors[0] ?? "", /^not valid JSON/);
    });
});

describe("the workflow section", () => {
    const places = { stateDir: "/state", configDir: "/home/dev/.config/jig", home: "/home/dev" };

    test("a valid section, with paths from jig.json's folder and the home folder", () => {
        const section = {
            folders: ["flows", "~/shared/flows", "/company/flows"],
            disabled: ["old"],
            ticketsDir: "~/notes/tickets",
            tests: {
                "orders-api": "./gradlew test",
                billing: { command: "npm test", env: { JAVA_HOME: "~/jdk" }, outside: true },
            },
            testTimeoutSeconds: 1200,
        };
        assert.deepEqual(validateWorkflowSection(section), []);
        const settings = settingsFrom(section, places, {});
        assert.deepEqual(settings.folders, [
            "/home/dev/.config/jig/workflows",
            "/home/dev/.config/jig/flows",
            "/home/dev/shared/flows",
            "/company/flows",
        ]);
        assert.equal(settings.ticketsDir, "/home/dev/notes/tickets");
        assert.deepEqual(settings.tests, [
            { key: "orders-api", command: "./gradlew test" },
            { key: "billing", command: "npm test", env: { JAVA_HOME: "/home/dev/jdk" }, outside: true },
        ]);
        assert.equal(settings.testTimeoutSeconds, 1200);
    });

    test("the defaults: tickets in the XDG data folder, 900 seconds", () => {
        assert.equal(settingsFrom(undefined, places, {}).ticketsDir, "/home/dev/.local/share/jig/tickets");
        assert.equal(settingsFrom({}, places, { XDG_DATA_HOME: "/data" }).ticketsDir, "/data/jig/tickets");
        assert.equal(settingsFrom({}, places, {}).testTimeoutSeconds, 900);
        assert.equal(settingsFrom({ testTimeoutSeconds: 0 }, places, {}).testTimeoutSeconds, 900, "invalid: defaults");
    });

    test("refuses unknown fields, credentials in env, and timeouts out of range", () => {
        assert.deepEqual(validateWorkflowSection([]), ["workflow: must be an object"]);
        assert.match(validateWorkflowSection({ folder: [] })[0] ?? "", /^workflow\.folder: unknown field/);
        for (const name of [
            "GITHUB_TOKEN",
            "NPM_AUTH",
            "API_KEY",
            "DB_PASSWORD",
            "AWS_REGION",
            "SESSION_COOKIE",
            "CLIENT_SECRET",
        ]) {
            const found = validateWorkflowSection({ tests: { api: { command: "make", env: { [name]: "x" } } } });
            assert.match(found[0] ?? "", /looks like a credential/, name);
        }
        assert.deepEqual(
            validateWorkflowSection({ tests: { api: { command: "make", env: { JAVA_HOME: "/jdk" } } } }),
            [],
        );
        assert.match(
            validateWorkflowSection({ tests: { api: { command: "make", timeoutSeconds: 3 } } })[0] ?? "",
            /timeoutSeconds: unknown field/,
        );
        assert.match(validateWorkflowSection({ tests: { api: "make\nrm -rf /" } })[0] ?? "", /a command on one line/);
        for (const timeout of [0, -1, 1.5, 7201, "60"]) {
            assert.equal(validateWorkflowSection({ testTimeoutSeconds: timeout }).length, 1, String(timeout));
        }
        assert.deepEqual(validateWorkflowSection({ testTimeoutSeconds: 7200 }), []);
        assert.match(validateWorkflowSection({ disabled: ["no spaces allowed"] })[0] ?? "", /workflow\.disabled/);
    });
});

describe("plan.md", () => {
    test("a plan with the three headings, its repositories and numbered scenarios", () => {
        const plan = parsePlan(PLAN);
        assert.deepEqual(plan.problems, []);
        assert.equal(plan.approach, "Round the order totals in OrdersService.");
        assert.deepEqual(plan.repositories, ["orders-api"]);
        assert.deepEqual(
            plan.scenarios.map((scenario) => [scenario.number, scenario.text]),
            [
                [1, "An order of 3 items at 0.10 totals 0.30."],
                [2, "An empty order totals 0."],
            ],
        );
        assert.equal(parsePlan(PLAN.replace(/\n/g, "\r\n")).fingerprint, plan.fingerprint, "line endings do not count");
        assert.notEqual(parsePlan(`${PLAN} `).fingerprint, plan.fingerprint);
    });

    test("what stops a plan: a missing heading, a gap in the numbers, a list inside a code block", () => {
        assert.deepEqual(parsePlan("# nothing").problems, [
            "## Approach: add the heading, with how the change will be made",
            "## Repositories: add the heading, with a list of the repositories it touches",
            "## Scenarios: add the heading, with a numbered list of what you will see",
        ]);
        const gap = parsePlan(PLAN.replace("2. An empty", "3. An empty"));
        assert.match(gap.problems[0] ?? "", /found 3 where 2 belongs/);
        const fenced = parsePlan(PLAN.replace(/## Scenarios[\s\S]*/, "## Scenarios\n```\n1. not a scenario\n```\n"));
        assert.match(fenced.problems[0] ?? "", /## Scenarios: needs a numbered list/);
        const continued = parsePlan(PLAN.replace("totals 0.30.", "totals 0.30,\n   rounded half up."));
        assert.equal(continued.scenarios[0]?.text, "An order of 3 items at 0.10 totals 0.30, rounded half up.");
    });
});

describe("the test command of a repository", () => {
    const view = (root: string, more: Record<string, string> = {}) => ({ root, name: path.basename(root), ...more });

    test("comes from the build file", () => {
        const cases: Array<[string, string, string]> = [
            ["gradlew", "", "./gradlew test"],
            ["build.gradle.kts", "", "gradle test"],
            ["pom.xml", "", "mvn test"],
            ["package.json", JSON.stringify({ scripts: { test: "node --test" } }), "npm test"],
            ["go.mod", "", "go test ./..."],
            ["Cargo.toml", "", "cargo test"],
            ["pyproject.toml", "", "pytest"],
        ];
        for (const [file, text, command] of cases) {
            const root = folder();
            writeFileSync(path.join(root, file), text);
            assert.equal(detectCommand(root)?.command, command, file);
        }
        const placeholder = folder();
        writeFileSync(
            path.join(placeholder, "package.json"),
            JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }),
        );
        assert.equal(detectCommand(placeholder), undefined);
    });

    test("workflow.tests matches the folder, origin's name, or a worktree named for the ticket", () => {
        const settings = settingsFrom(
            { tests: { "my-app": "make check" } },
            { stateDir: "/s", configDir: "/c", home: "/h" },
            {},
        );
        const root = folder();
        assert.equal(planTest(settings, view(path.join(root, "my-app")), "PROJ-1").command, "make check");
        assert.equal(planTest(settings, view(path.join(root, "my-app-PROJ-1")), "PROJ-1").command, "make check");
        assert.equal(
            planTest(settings, view(path.join(root, "checkout"), { remoteName: "my-app" }), "PROJ-1").command,
            "make check",
        );
        const unknown = planTest(settings, view(path.join(root, "other")), "PROJ-1");
        assert.equal(unknown.command, undefined);
        assert.match(unknown.problem ?? "", /no test command is known for other: set workflow\.tests/);
    });

    test("a sandbox command carries its variables in the line itself", () => {
        assert.equal(withEnvironment("make", undefined), "make");
        assert.equal(
            withEnvironment("make", { JAVA_HOME: "/j d k", X: "it's" }),
            "export JAVA_HOME='/j d k' X='it'\\''s'; make",
        );
    });
});

describe("the JDK for a Gradle build", () => {
    /** A JDK folder: a `release` file that says its version, and a compiler. */
    function jdk(at: string, version: string): string {
        mkdirSync(path.join(at, "bin"), { recursive: true });
        writeFileSync(path.join(at, "release"), `JAVA_VERSION="${version}"\n`);
        writeFileSync(path.join(at, "bin", "javac"), "");
        return at;
    }
    function gradleRepo(gradle: string, build = ""): string {
        const root = folder();
        mkdirSync(path.join(root, "gradle", "wrapper"), { recursive: true });
        writeFileSync(
            path.join(root, "gradle", "wrapper", "gradle-wrapper.properties"),
            `distributionUrl=https\\://services.gradle.org/distributions/gradle-${gradle}-bin.zip\n`,
        );
        writeFileSync(path.join(root, "gradlew"), "");
        if (build !== "") writeFileSync(path.join(root, "build.gradle"), build);
        return root;
    }

    test("picks the lowest installed Java that fits the build's level and the wrapper's Gradle", () => {
        const home = folder();
        const sdkman = path.join(home, ".sdkman", "candidates", "java");
        jdk(path.join(sdkman, "11.0.2-tem"), "11.0.2");
        const seventeen = jdk(path.join(sdkman, "17.0.9-tem"), "17.0.9");
        jdk(path.join(sdkman, "21.0.1-tem"), "21.0.1");
        const sources = { home, env: {}, platform: "linux" as const, linuxJvmDir: path.join(home, "none") };
        const root = gradleRepo("7.6.4", "java { sourceCompatibility = JavaVersion.VERSION_17 }");
        const choice = chooseJava(root, "./gradlew test", sources);
        assert.equal(choice?.home, seventeen);
        assert.match(
            choice?.note ?? "",
            /Java 17\.0\.9 .* the lowest installed that fits: Gradle 7\.6\.4 runs on Java 8 to 19/,
        );
    });

    test("finds JDKs in /usr/lib/jvm and JAVA_HOME, and says when none fits", () => {
        const home = folder();
        const jvm = path.join(home, "jvm");
        const eight = jdk(path.join(jvm, "java-8"), "1.8.0_392");
        const sources = {
            home,
            env: { JAVA_HOME: jdk(path.join(home, "j25"), "25.0.1") },
            platform: "linux" as const,
            linuxJvmDir: jvm,
        };
        const old = gradleRepo("6.9.4");
        // No level stated, and the default Java (25) is too new for Gradle 6.9: the newest that it runs on.
        assert.equal(chooseJava(old, "./gradlew test", sources)?.home, eight);
        const tooNew = gradleRepo("6.9.4", "java { toolchain { languageVersion = JavaLanguageVersion.of(21) } }");
        const choice = chooseJava(tooNew, "./gradlew test", sources);
        assert.equal(choice?.home, undefined);
        assert.match(
            choice?.problem ?? "",
            /no installed JDK fits: Gradle 6\.9\.4 runs on Java 8 to 15 and the build asks for Java 21/,
        );
    });

    test("leaves alone what is not a Gradle wrapper, or names its own Java", () => {
        const sources = { home: folder(), env: {}, platform: "linux" as const };
        const root = gradleRepo("8.5");
        assert.equal(chooseJava(root, "npm test", sources), undefined);
        assert.equal(chooseJava(root, "JAVA_HOME=/x ./gradlew test", sources), undefined);
        writeFileSync(path.join(root, "gradle.properties"), "org.gradle.java.home=/opt/jdk\n");
        assert.equal(chooseJava(root, "./gradlew test", sources), undefined);
    });

    test("a test plan for a Gradle wrapper carries the chosen JAVA_HOME; one from jig.json wins", () => {
        const home = folder();
        const seventeen = jdk(path.join(home, ".sdkman", "candidates", "java", "17"), "17.0.9");
        const sources = { home, env: {}, platform: "linux" as const, linuxJvmDir: path.join(home, "none") };
        const root = gradleRepo("8.5", "java { targetCompatibility = '17' }");
        const places = { stateDir: "/s", configDir: "/c", home };
        const detected = planTest(settingsFrom({}, places, {}), { root, name: "api" }, "PROJ-1", sources);
        assert.equal(detected.env?.JAVA_HOME, seventeen);
        const configured = settingsFrom(
            { tests: { api: { command: "./gradlew test", env: { JAVA_HOME: "/mine" } } } },
            places,
            {},
        );
        assert.deepEqual(planTest(configured, { root, name: "api" }, "PROJ-1", sources).env, { JAVA_HOME: "/mine" });
    });
});

describe("the state file's read contract", () => {
    // Readers outside the connector, such as `jig ui`, read workflow.json as the protocol's `WorkflowStateFile`. This
    // assignment is checked by `tsc` in `npm run check`: a field changed here without the protocol fails there.
    const asContract = (state: WorkflowState): WorkflowStateFile => state;

    test("a file written before ticketStatus and mergedAt is read, and a ticket status with them is kept", () => {
        const stateDir = folder();
        const base = newState({
            ticket: "ORDERS-12",
            workflow: "feature",
            stage: "plan",
            notes: null,
            now: new Date(0),
        });
        writeState(stateDir, base);
        const file = statePath(stateDir, "ORDERS-12");
        const old = JSON.parse(readFileSync(file, "utf8"));
        assert.equal("ticketStatus" in old, false);
        const read = readState(stateDir, "ORDERS-12");
        assert.equal(read.kind, "state");
        assert.equal((read as { state: WorkflowState }).state.ticketStatus, undefined);

        const status = {
            at: "2026-03-04T05:06:07.000Z",
            name: "In Progress",
            category: "indeterminate",
            error: "Jira said 503",
        };
        const pr = {
            number: 7,
            state: "MERGED",
            isDraft: false,
            url: "https://example.com/pull/7",
            headRefOid: "a".repeat(40),
        };
        writeState(stateDir, {
            ...base,
            ticketStatus: status,
            pullRequests: {
                "/work/orders-api": {
                    at: status.at,
                    branch: "feature/ORDERS-12",
                    head: "b".repeat(40),
                    pr: { ...pr, mergedAt: status.at },
                },
            },
        });
        const kept = (readState(stateDir, "ORDERS-12") as { state: WorkflowState }).state;
        assert.deepEqual(kept.ticketStatus, status);
        assert.equal(kept.pullRequests["/work/orders-api"]?.pr?.mergedAt, status.at);

        // A status that is not whole is dropped, not guessed at; the rest of the file is kept.
        writeFileSync(
            file,
            JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ticketStatus: { at: status.at, name: "x" } }),
        );
        const partial = readState(stateDir, "ORDERS-12") as { state: WorkflowState };
        assert.equal(partial.state.ticketStatus, undefined);
        assert.equal(partial.state.stage, "plan");
    });

    test("what onStart did is kept, an entry that is not whole is dropped, and a file without it reads as before", () => {
        const stateDir = folder();
        const base = newState({
            ticket: "ORDERS-12",
            workflow: "feature",
            stage: "plan",
            notes: null,
            now: new Date(0),
        });
        const run = {
            stage: "plan",
            at: "2026-03-04T05:06:07.000Z",
            results: [
                { tool: "jira", action: "transition", outcome: "ran" as const, text: "moved" },
                { tool: "jira", action: "update", outcome: "skipped" as const, text: "there is no value" },
            ],
        };
        writeState(stateDir, { ...base, onStart: run });
        const file = statePath(stateDir, "ORDERS-12");
        const kept = (readState(stateDir, "ORDERS-12") as { state: WorkflowState }).state;
        assert.deepEqual(kept.onStart, run);
        assert.deepEqual(asContract(kept).onStart, run);

        const written = JSON.parse(readFileSync(file, "utf8"));
        const damaged = (onStart: unknown) => {
            writeFileSync(file, JSON.stringify({ ...written, onStart }));
            return (readState(stateDir, "ORDERS-12") as { state: WorkflowState }).state;
        };
        const partial = damaged({
            ...run,
            results: [...run.results, { tool: "jira", action: "x", outcome: "won", text: "" }, 7],
        });
        assert.deepEqual(partial.onStart?.results, run.results, "an outcome Jig does not write is dropped");
        assert.equal(damaged({ stage: "plan" }).onStart, undefined);
        assert.equal(damaged("ran").onStart, undefined);
        assert.equal(damaged(undefined).stage, "plan", "the rest of the file is kept");
    });

    test("what the connector writes is a WorkflowStateFile", () => {
        const stateDir = folder();
        const state = newState({
            ticket: "ORDERS-12",
            workflow: "feature",
            stage: "plan",
            notes: null,
            now: new Date(0),
        });
        writeState(stateDir, { ...state, repos: ["/work/orders-api"] });
        const read = readState(stateDir, "ORDERS-12");
        assert.equal(read.kind, "state");
        const file = asContract((read as { state: WorkflowState }).state);
        assert.deepEqual(
            [file.version, file.ticket, file.stage, file.repos],
            [1, "ORDERS-12", "plan", ["/work/orders-api"]],
        );
    });
});
