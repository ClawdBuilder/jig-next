// A real Jig runtime with the workflow connector in it, over folders of its own: real git repositories, a `jig.json`
// with a `workflow` section, workflow files beside it, and a made-up `gh` in place of the program (every other program
// is the real one). The person is a function a test sets.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import { createWorkflowConnector } from "@clawdbuilder/jig-workflow";
import type { ConnectorModule, JigApi, RunOptions, RunResult, SandboxProvider } from "@clawdbuilder/jig-protocol";
import { createRuntime } from "@clawdbuilder/jig-runtime";
import type { ApprovalRequest, ExecuteResult, Runtime } from "@clawdbuilder/jig-runtime";

const folders: string[] = [];
after(() => {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

export function folder(): string {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-workflow-")));
    folders.push(root);
    return root;
}

const GIT_ENV = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

/** Runs git as a person would, outside Jig. */
export function git(cwd: string, ...args: string[]): string {
    return execFileSync("git", ["-c", "user.name=Dev", "-c", "user.email=dev@example.com", ...args], {
        cwd,
        env: { ...GIT_ENV, HOME: cwd },
        encoding: "utf8",
    }).trim();
}

/** A repository with one commit on main, and an origin address. */
export function realRepo(at: string, origin = "https://github.com/acme/orders-api.git"): string {
    mkdirSync(at, { recursive: true });
    git(at, "init", "--quiet", "--initial-branch=main");
    git(at, "remote", "add", "origin", origin);
    writeFileSync(path.join(at, "README.md"), "# orders\n");
    git(at, "add", "README.md");
    git(at, "commit", "--quiet", "-m", "first");
    return realpathSync(at);
}

/** A new commit in a repository. Returns its HEAD. */
export function commit(repo: string, file = "change.txt", text = `${Date.now()} ${Math.random()}`): string {
    writeFileSync(path.join(repo, file), text);
    git(repo, "add", file);
    git(repo, "commit", "--quiet", "-m", `change ${file}`);
    return git(repo, "rev-parse", "HEAD");
}

export const FEATURE = {
    name: "feature",
    description: "A change from plan to acceptance",
    match: { ticket: "^ACME-\\d+$" },
    branch: "feature/{ticket}",
    stages: [
        { id: "understand", goal: "Write what you learn in the notes", exit: ["notes-updated"] },
        { id: "plan", goal: "Write plan.md and have it approved", exit: ["plan-approved"] },
        { id: "build", goal: "Change the code, commit, and test it", exit: ["tests-pass-at-head", "review-done"] },
        { id: "deliver", goal: "Open the pull request", exit: ["pull-request-open", "checks-pass"], tools: ["pr"] },
        { id: "accept", exit: ["scenarios-pass", "you-approve"], scenarios: [1] },
        { id: "done" },
    ],
    holds: [
        { until: "plan-approved", calls: ["git commit", "write", "edit"] },
        { until: "tests-pass-at-head", calls: ["git push", "pr create"] },
    ],
};

export const PLAN = [
    "# ACME-1 plan",
    "",
    "## Approach",
    "Round the order totals in OrdersService.",
    "",
    "## Repositories",
    "- orders-api",
    "",
    "## Scenarios",
    "1. An order of 3 items at 0.10 totals 0.30.",
    "2. An empty order totals 0.",
    "",
].join("\n");

export interface Run {
    file: string;
    args: readonly string[];
    options: RunOptions;
}

export interface Harness {
    runtime: Runtime;
    jig: JigApi;
    root: string;
    home: string;
    configDir: string;
    stateDir: string;
    ticketsDir: string;
    /** The working folder: a workspace that holds the repository. */
    workspace: string;
    repo: string;
    asked: ApprovalRequest[];
    person: (request: ApprovalRequest) => "allow" | "allow-session" | "decline";
    /** Answers a `gh` call; undefined is a call no test expected. */
    gh: (line: string, options: RunOptions) => RunResult | undefined;
    ghRuns: Run[];
    call(input: Record<string, unknown>, cwd?: string): Promise<ExecuteResult>;
    tool(tool: string, input: Record<string, unknown>, cwd?: string): Promise<ExecuteResult>;
    holdsFile(): { version: 1; holds: Array<Record<string, unknown>> };
    events: unknown[];
}

export interface HarnessOptions {
    workflows?: readonly unknown[];
    section?: Record<string, unknown>;
    sandbox?: SandboxProvider;
    connectors?: readonly ConnectorModule[];
    settings?: Record<string, unknown>;
}

export const ok = (stdout = ""): RunResult => ({ code: 0, stdout, stderr: "", timedOut: false });

export function harness(options: HarnessOptions = {}): Harness {
    const root = folder();
    const home = path.join(root, "home");
    const configDir = path.join(home, ".config", "jig");
    const stateDir = path.join(root, "state");
    const ticketsDir = path.join(home, "tickets");
    const workspace = path.join(home, "work");
    mkdirSync(path.join(configDir, "workflows"), { recursive: true });
    for (const workflow of options.workflows ?? [FEATURE]) {
        const name = (workflow as { name: string }).name;
        writeFileSync(path.join(configDir, "workflows", `${name}.json`), JSON.stringify(workflow, null, 2));
    }
    const settings = {
        ...options.settings,
        workflow: { ticketsDir, tests: { "orders-api": "true" }, ...options.section },
    };
    writeFileSync(path.join(configDir, "jig.json"), JSON.stringify(settings, null, 2));
    const repo = realRepo(path.join(workspace, "orders-api"));
    let calls = 0;
    const made: Harness = {
        root,
        home,
        configDir,
        stateDir,
        ticketsDir,
        workspace,
        repo,
        asked: [],
        person: () => "allow",
        gh: () => undefined,
        ghRuns: [],
        events: [],
        runtime: createRuntime({
            cwd: workspace,
            configDir,
            stateDir,
            home,
            env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
            connectors: [createWorkflowConnector(), ...(options.connectors ?? [])],
            ...(options.sandbox === undefined ? {} : { sandbox: options.sandbox }),
            askApproval: async (request) => {
                made.asked.push(request);
                return made.person(request);
            },
        }),
        get jig() {
            return made.runtime.api;
        },
        call: (input, cwd = repo) => made.tool("workflow", input, cwd),
        tool: (tool, input, cwd = repo) => made.runtime.executeCall({ callId: `call-${++calls}`, tool, input, cwd }),
        holdsFile: () => JSON.parse(readFileSync(path.join(stateDir, "workflow-holds.json"), "utf8")),
    };
    const exec = made.runtime.api.exec as { -readonly [Key in keyof JigApi["exec"]]: JigApi["exec"][Key] };
    const real = exec.run;
    exec.run = async (file, args, runOptions = {}) => {
        if (file !== "gh") return real(file, args, runOptions);
        made.ghRuns.push({ file, args, options: runOptions });
        return made.gh(args.join(" "), runOptions) ?? assert.fail(`unexpected gh ${args.join(" ")}`);
    };
    made.runtime.api.events?.on("jig:stage-done", (payload) => made.events.push(payload));
    return made;
}

/** The text of a result, failing the test with it when the call did not succeed. */
export function succeeded(result: ExecuteResult): string {
    assert.equal(result.isError, false, result.text);
    return result.text;
}

/** Starts ACME-1 on the feature workflow and binds the repository. */
export async function started(h: Harness, ticket = "ACME-1"): Promise<void> {
    succeeded(await h.call({ action: "start", ticket }));
    succeeded(await h.call({ action: "bind", ticket }));
}

export function writePlan(h: Harness, text = PLAN, ticket = "ACME-1"): void {
    writeFileSync(path.join(h.ticketsDir, ticket, "plan.md"), text);
}

export function writeNotes(h: Harness, text: string, ticket = "ACME-1"): void {
    writeFileSync(path.join(h.ticketsDir, ticket, "notes.md"), text);
}
