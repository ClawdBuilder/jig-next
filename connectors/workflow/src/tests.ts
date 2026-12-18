// Running a repository's tests and recording what happened against the exact commit. The command comes from
// `workflow.tests` or from the build file in the repository's root. It runs in Jig's sandbox when one can run it;
// otherwise, and for a command set to run `outside`, only after the person approved the exact commands.
import type { JigApi } from "@clawdbuilder/jig-protocol";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { TestRule, WorkflowSettings } from "./config.ts";
import { chooseJava } from "./java.ts";
import type { JavaSources } from "./java.ts";
import type { RepoView } from "./repos.ts";
import type { TestRecord } from "./store.ts";
import { short } from "./values.ts";

/** What `workflow test` runs in one repository. */
export interface TestPlan {
    root: string;
    name: string;
    /** Absent when no command is known; `problem` then says what to set. */
    command?: string;
    env?: Readonly<Record<string, string>>;
    /** Runs outside the sandbox, with the person's approval. */
    outside: boolean;
    /** Where the command came from: the `workflow.tests` entry, or the build file found. */
    source?: string;
    problem?: string;
    /** One line on the JDK a Gradle build is given, or why it is left alone. */
    java?: string;
    /** No installed JDK fits the build: this repository's run does not start. */
    javaProblem?: string;
}

const TAIL_LINES = 60;
const TAIL_CHARS = 8000;
const NPM_PLACEHOLDER = /no test specified/;

/** The `workflow.tests` entry for a repository: by folder name, by the name origin gives it, or `<name>-<ticket>`. */
export function ruleFor(settings: WorkflowSettings, view: RepoView, ticket: string): TestRule | undefined {
    return settings.tests.find(
        (rule) => rule.key === view.name || rule.key === view.remoteName || `${rule.key}-${ticket}` === view.name,
    );
}

/** The default command for the build file in a repository's root, and that file. */
export function detectCommand(root: string): { command: string; file: string } | undefined {
    const has = (name: string): boolean => existsSync(path.join(root, name));
    if (has("gradlew")) return { command: "./gradlew test", file: "gradlew" };
    for (const file of ["build.gradle", "build.gradle.kts"]) if (has(file)) return { command: "gradle test", file };
    if (has("pom.xml")) return { command: "mvn test", file: "pom.xml" };
    if (has("package.json")) {
        try {
            const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
                scripts?: { test?: unknown };
            };
            const script = manifest.scripts?.test;
            if (typeof script === "string" && !NPM_PLACEHOLDER.test(script)) {
                return { command: "npm test", file: "package.json" };
            }
        } catch {
            // A package.json that is not valid has no test script to run.
        }
    }
    if (has("go.mod")) return { command: "go test ./...", file: "go.mod" };
    if (has("Cargo.toml")) return { command: "cargo test", file: "Cargo.toml" };
    for (const file of ["pyproject.toml", "pytest.ini", "tox.ini", "setup.py"]) {
        if (has(file)) return { command: "pytest", file };
    }
    return undefined;
}

/** What to run in a repository: its `workflow.tests` entry, else its build file's default, with a JDK for Gradle. */
export function planTest(settings: WorkflowSettings, view: RepoView, ticket: string, java?: JavaSources): TestPlan {
    const base = { root: view.root, name: view.name };
    const rule = ruleFor(settings, view, ticket);
    const found = rule === undefined ? detectCommand(view.root) : undefined;
    let plan: TestPlan;
    if (rule !== undefined) {
        plan = {
            ...base,
            command: rule.command,
            ...(rule.env === undefined ? {} : { env: rule.env }),
            outside: rule.outside === true,
            source: `workflow.tests "${rule.key}"`,
        };
    } else if (found !== undefined) {
        plan = { ...base, command: found.command, outside: false, source: found.file };
    } else {
        const example = JSON.stringify({ [view.name]: "npm test" });
        return {
            ...base,
            outside: false,
            problem: `no test command is known for ${view.name}: set workflow.tests in jig.json, such as ${example}`,
        };
    }
    if (java === undefined || plan.command === undefined || plan.env?.JAVA_HOME !== undefined) return plan;
    const choice = chooseJava(view.root, plan.command, java);
    if (choice === undefined) return plan;
    return {
        ...plan,
        ...(choice.home === undefined ? {} : { env: { ...plan.env, JAVA_HOME: choice.home } }),
        java: choice.note,
        ...(choice.problem === undefined ? {} : { javaProblem: choice.problem }),
    };
}

/** What a person's yes to running a repository's tests rests on: the folder, the command, its variables and the commit. */
export function testIdentity(plan: TestPlan, head: string | undefined): unknown[] {
    return [plan.root, plan.command ?? null, plan.env ?? {}, plan.outside, head ?? null];
}

/** A shell line that sets the variables, then runs the command: the sandbox takes one command and nothing else. */
export function withEnvironment(command: string, env: Readonly<Record<string, string>> | undefined): string {
    const entries = Object.entries(env ?? {});
    if (entries.length === 0) return command;
    const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
    return `export ${entries.map(([name, value]) => `${name}=${quote(value)}`).join(" ")}; ${command}`;
}

const ERROR_LINE = /(error|failed|failure|cannot|not found|exception|panic|assert|expected|fatal|timed out)/i;

/** Up to three lines of the output that say what went wrong. */
export function errorLines(output: string, limit = 3): string[] {
    return output
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "" && ERROR_LINE.test(line))
        .slice(0, limit)
        .map((line) => line.slice(0, 300));
}

/** The end of what a command printed, for the agent to read. */
export function tailOf(output: string): string {
    const kept = output.replace(/\r\n?/g, "\n").trimEnd().split("\n").slice(-TAIL_LINES).join("\n");
    return kept.length > TAIL_CHARS ? kept.slice(-TAIL_CHARS) : kept;
}

export interface TestRun {
    record: TestRecord;
    /** The end of the output. Not saved. */
    tail: string;
}

/**
 * Runs a plan's command at the commit `view` is at, in the sandbox or as a shell of the person's, and describes how it
 * ended. A cancelled run throws, and nothing is recorded for it.
 */
export async function runTest(
    jig: JigApi,
    plan: TestPlan,
    view: RepoView,
    options: { sandboxed: boolean; timeoutSeconds: number; now: () => Date; signal?: AbortSignal },
): Promise<TestRun> {
    if (plan.command === undefined) throw new Error(plan.problem ?? "no test command");
    if (plan.javaProblem !== undefined) throw new Error(plan.javaProblem);
    if (view.head === undefined) throw new Error(view.problem ?? `${view.name} has no commit to test`);
    const timeoutMs = options.timeoutSeconds * 1000;
    const signal = options.signal === undefined ? {} : { signal: options.signal };
    const started = options.now();
    let code: number | null;
    let timedOut: boolean;
    let output: string;
    if (options.sandboxed) {
        const ran = await jig.sandbox.run(withEnvironment(plan.command, plan.env), {
            cwd: plan.root,
            writableRoots: [plan.root],
            timeoutMs,
            ...signal,
        });
        ({ code, timedOut, output } = ran);
    } else {
        const ran = await jig.exec.run("/bin/sh", ["-c", plan.command], {
            cwd: plan.root,
            timeoutMs,
            keep: "tail",
            ...(plan.env === undefined ? {} : { env: plan.env }),
            ...signal,
        });
        code = ran.code;
        timedOut = ran.timedOut;
        output = [ran.stdout, ran.stderr].filter((part) => part !== "").join("\n");
    }
    if (options.signal?.aborted === true) throw new Error("the test run was cancelled");
    const seconds = ((options.now().getTime() - started.getTime()) / 1000).toFixed(1);
    const passed = code === 0 && !timedOut;
    const outputLines = output.trim() === "" ? 0 : output.replace(/\r\n?/g, "\n").trimEnd().split("\n").length;
    const where = options.sandboxed ? "in the sandbox" : "outside the sandbox, as approved";
    const how = passed
        ? `command succeeded (exit 0)${outputLines === 0 ? ", no output" : ""}`
        : timedOut
          ? `timed out after ${options.timeoutSeconds} s`
          : `failed (exit ${code})`;
    const why = passed ? "" : (errorLines(output, 1).map((line) => `: ${line}`)[0] ?? "");
    return {
        record: {
            head: view.head,
            passed,
            exitCode: code,
            command: plan.command,
            ranAt: started.toISOString(),
            summary: `${how} at ${short(view.head)} ${where} in ${seconds} s${why}`,
            clean: view.clean === true,
            sandboxed: options.sandboxed,
            outputLines,
            ...(plan.java === undefined ? {} : { java: plan.java }),
        },
        tail: tailOf(output),
    };
}
