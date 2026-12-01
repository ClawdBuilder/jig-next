// A real Jig runtime with the review and workflow connectors in it, over folders of its own: a real git repository on a
// feature branch, a `jig.json`, and a workflow whose hold waits for `review-done`. No browser is opened: the opener is a
// function that keeps the address, and `Page` plays the browser over HTTP, as the review page would.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import { evaluateOperation, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { JigApi, Operation, ReviewApprovedEvent } from "@clawdbuilder/jig-protocol";
import { createReviewConnector } from "@clawdbuilder/jig-review";
import { createRuntime } from "@clawdbuilder/jig-runtime";
import type { ApprovalRequest, ExecuteResult, Runtime } from "@clawdbuilder/jig-runtime";
import { createWorkflowConnector } from "@clawdbuilder/jig-workflow";

const folders: string[] = [];
const runtimes: Array<() => Promise<unknown>> = [];
after(async () => {
    // Every review's page is stopped, so no handle keeps the test run alive.
    for (const stop of runtimes) await stop().catch(() => undefined);
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

export function folder(): string {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-review-")));
    folders.push(root);
    return root;
}

const GIT_ENV = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

export function git(cwd: string, ...args: string[]): string {
    return execFileSync("git", ["-c", "user.name=Dev", "-c", "user.email=dev@example.com", ...args], {
        cwd,
        env: { ...GIT_ENV, HOME: cwd },
        encoding: "utf8",
    }).trim();
}

/** A repository with one commit on main, then a branch with one change to review. */
export function featureRepo(at: string, branch = "feature/ACME-1"): string {
    mkdirSync(path.join(at, "src"), { recursive: true });
    git(at, "init", "--quiet", "--initial-branch=main");
    writeFileSync(path.join(at, "src", "orders.ts"), "export const total = (a: number, b: number) => a + b;\n");
    git(at, "add", ".");
    git(at, "commit", "--quiet", "-m", "first");
    git(at, "checkout", "--quiet", "-b", branch);
    writeFileSync(
        path.join(at, "src", "orders.ts"),
        "export const total = (a: number, b: number) => Math.round(a + b);\n",
    );
    git(at, "commit", "--quiet", "-am", "round totals");
    return realpathSync(at);
}

/** A new commit in a repository. Returns its HEAD. */
export function commit(repo: string, file: string, text: string): string {
    writeFileSync(path.join(repo, file), text);
    git(repo, "add", file);
    git(repo, "commit", "--quiet", "-m", `change ${file}`);
    return git(repo, "rev-parse", "HEAD");
}

export const WORKFLOW = {
    name: "feature",
    match: { ticket: "^ACME-\\d+$" },
    stages: [{ id: "build", goal: "Change the code and have it reviewed", exit: ["review-done"] }, { id: "done" }],
    holds: [{ until: "review-done", calls: ["git push"] }],
};

// ---- the browser -----------------------------------------------------------------------------------------------------

export interface Reply {
    status: number;
    headers: IncomingHttpHeaders;
    body: string;
    json: () => any;
}

/** One HTTP request to the review server on 127.0.0.1, with the Host the browser would send. */
export function send(
    port: number,
    method: string,
    pathname: string,
    headers: Record<string, string> = {},
    body?: unknown,
): Promise<Reply> {
    return new Promise((resolve, reject) => {
        const payload = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
        const req = httpRequest(
            {
                host: "127.0.0.1",
                port,
                // A new connection each time, as a closed server must refuse.
                agent: false,
                method,
                path: pathname,
                headers: {
                    host: `localhost:${port}`,
                    ...(payload === undefined ? {} : { "content-type": "application/json" }),
                    ...headers,
                },
            },
            (res) => {
                let text = "";
                res.setEncoding("utf8");
                res.on("data", (chunk) => {
                    text += chunk;
                });
                res.on("end", () =>
                    resolve({
                        status: res.statusCode ?? 0,
                        headers: res.headers,
                        body: text,
                        json: () => JSON.parse(text),
                    }),
                );
            },
        );
        req.on("error", reject);
        if (payload !== undefined) req.write(payload);
        req.end();
    });
}

/** The review page as a browser holds it: the cookie the boot address set, and the page's own origin on every write. */
export class Page {
    public readonly port: number;
    public readonly origin: string;
    public readonly cookie: string;

    private constructor(port: number, cookie: string) {
        this.port = port;
        this.origin = `http://localhost:${port}`;
        this.cookie = cookie;
    }

    /** Opens the address the opener was given: the one-time token is swapped for the cookie. */
    public static async enter(address: string): Promise<Page> {
        const url = new URL(address);
        const port = Number(url.port);
        const reply = await send(port, "GET", `${url.pathname}${url.search}`);
        assert.equal(reply.status, 200, reply.body);
        const set = String(reply.headers["set-cookie"] ?? "");
        assert.match(set, /HttpOnly; SameSite=Strict; Path=\//);
        return new Page(port, set.split(";")[0] as string);
    }

    public get(pathname: string): Promise<Reply> {
        return send(this.port, "GET", pathname, { cookie: this.cookie });
    }

    public write(method: string, pathname: string, body?: unknown): Promise<Reply> {
        return send(this.port, method, pathname, { cookie: this.cookie, origin: this.origin }, body);
    }

    public post(pathname: string, body?: unknown): Promise<Reply> {
        return this.write("POST", pathname, body);
    }

    /** The review the page shows now, and the hash of the diff it shows. */
    public async review(): Promise<{ review: any; diffHash: string }> {
        const reply = await this.get("/api/review");
        assert.equal(reply.status, 200, reply.body);
        const review = reply.json().review;
        return { review, diffHash: review.iterations.at(-1).diffHash };
    }
}

// ---- the runtime -----------------------------------------------------------------------------------------------------

export interface Harness {
    runtime: Runtime;
    jig: JigApi;
    home: string;
    configDir: string;
    stateDir: string;
    workspace: string;
    repo: string;
    asked: ApprovalRequest[];
    person: (request: ApprovalRequest) => "allow" | "allow-session" | "decline";
    /** Every address the opener was given, in order. */
    opened: string[];
    /** The next address the opener is given. */
    nextAddress(): Promise<string>;
    /** Whether the opener says it opened the page. */
    opens: boolean;
    events: ReviewApprovedEvent[];
    call(
        input: Record<string, unknown>,
        options?: { signal?: AbortSignal; progress?: (text: string) => void },
    ): Promise<ExecuteResult>;
    workflow(input: Record<string, unknown>): Promise<ExecuteResult>;
    /** The policy engine's judgement of a shell command, as a Claude Code hook in another process would make it. */
    shell(command: string): ReturnType<typeof evaluateOperation>;
    holdsFile(): { version: 1; holds: Array<Record<string, any>> };
    workflowState(ticket?: string): any;
}

export interface HarnessOptions {
    pageGoneMs?: number;
    heartbeatMs?: number;
    section?: Record<string, unknown>;
}

export function harness(options: HarnessOptions = {}): Harness {
    const root = folder();
    const home = path.join(root, "home");
    const configDir = path.join(home, ".config", "jig");
    const stateDir = path.join(root, "state");
    const workspace = path.join(home, "work");
    mkdirSync(path.join(configDir, "workflows"), { recursive: true });
    writeFileSync(path.join(configDir, "workflows", "feature.json"), JSON.stringify(WORKFLOW, null, 2));
    const settings = {
        workflow: { ticketsDir: path.join(home, "tickets") },
        ...(options.section === undefined ? {} : { review: options.section }),
    };
    writeFileSync(path.join(configDir, "jig.json"), JSON.stringify(settings, null, 2));
    const repo = featureRepo(path.join(workspace, "orders-api"));
    const waiting: Array<(address: string) => void> = [];
    let calls = 0;
    const made: Harness = {
        home,
        configDir,
        stateDir,
        workspace,
        repo,
        asked: [],
        person: () => "allow",
        opened: [],
        opens: true,
        events: [],
        nextAddress: () => new Promise((resolve) => waiting.push(resolve)),
        runtime: createRuntime({
            cwd: workspace,
            configDir,
            stateDir,
            home,
            env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
            connectors: [
                createWorkflowConnector(),
                createReviewConnector({
                    opener: async (address) => {
                        made.opened.push(address);
                        waiting.shift()?.(address);
                        return made.opens;
                    },
                    heartbeatMs: options.heartbeatMs ?? 50,
                    pageGoneMs: options.pageGoneMs ?? 60_000,
                }),
            ],
            askApproval: async (request) => {
                made.asked.push(request);
                return made.person(request);
            },
        }),
        get jig() {
            return made.runtime.api;
        },
        call: (input, more = {}) =>
            made.runtime.executeCall({
                callId: `call-${++calls}`,
                tool: "review",
                input,
                cwd: repo,
                ...(more.signal === undefined ? {} : { signal: more.signal }),
                ...(more.progress === undefined ? {} : { progress: more.progress }),
            }),
        workflow: (input) =>
            made.runtime.executeCall({ callId: `call-${++calls}`, tool: "workflow", input, cwd: repo }),
        shell: (command) => {
            const op: Operation = { kind: "shell.exec", rawTool: "Bash", command, cwd: repo };
            return evaluateOperation(op, {
                config: loadPolicyConfig({ file: path.join(configDir, "jig.json") }),
                cwd: workspace,
                home,
                env: { JIG_STATE_DIR: stateDir },
                configDir,
                stateDir,
                hasUI: true,
            });
        },
        holdsFile: () => JSON.parse(readFileSync(path.join(stateDir, "workflow-holds.json"), "utf8")),
        workflowState: (ticket = "ACME-1") =>
            JSON.parse(readFileSync(path.join(stateDir, "workflows", ticket, "workflow.json"), "utf8")),
    };
    made.runtime.api.events?.on("jig:review-approved", (payload) => made.events.push(payload as ReviewApprovedEvent));
    runtimes.push(() => made.call({ action: "close" }));
    return made;
}

/** The text of a result, failing the test with it when the call did not succeed. */
export function succeeded(result: ExecuteResult): string {
    assert.equal(result.isError, false, result.text);
    return result.text;
}

/** Waits until `check` holds, polling: what a listener does after an event is not awaited by anyone. */
export async function eventually(check: () => boolean, what: string, ms = 5000): Promise<void> {
    const until = Date.now() + ms;
    while (!check()) {
        if (Date.now() > until) assert.fail(`timed out waiting for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}
