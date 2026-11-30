// A real Jig runtime with the connector in it, over folders of its own, and a made-up `git`, `gh` and `glab` in place of
// the programs: `exec.git` and `exec.run` of the runtime's API are replaced, so nothing is started and no network is used.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import { createGitForgeConnector } from "@clawdbuilder/jig-git-forge";
import type { JigApi, RunOptions, RunResult } from "@clawdbuilder/jig-protocol";
import { createRuntime } from "@clawdbuilder/jig-runtime";
import type { ApprovalRequest, ExecuteResult, Runtime } from "@clawdbuilder/jig-runtime";

const folders: string[] = [];
after(() => {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

export function folder(): string {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-git-forge-")));
    folders.push(root);
    return root;
}

/** A real repository with an origin, for what only needs git itself. */
export function realRepo(at: string, origin?: string): string {
    mkdirSync(at, { recursive: true });
    const env = { PATH: process.env.PATH, HOME: at, GIT_CONFIG_NOSYSTEM: "1" };
    execFileSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: at, env });
    if (origin !== undefined) execFileSync("git", ["remote", "add", "origin", origin], { cwd: at, env });
    return realpathSync(at);
}

export const ok = (stdout = ""): RunResult => ({ code: 0, stdout, stderr: "", timedOut: false });
export const json = (value: unknown): RunResult => ok(JSON.stringify(value));
export const fail = (stderr: string, code = 1): RunResult => ({ code, stdout: "", stderr, timedOut: false });

export const HEAD = "1a".repeat(20);
export const MOVED = "2b".repeat(20);

export interface Run {
    file: string;
    args: readonly string[];
    options: RunOptions;
}

/** The repository the made-up git speaks for. A test changes it to move the world. */
export interface World {
    root: string;
    origin: string;
    branch: string;
    head: string;
    pushUrl: string;
    /** The `gh` and `glab` calls, in order. */
    runs: Run[];
    /** Answers a `gh` or `glab` call; undefined is a call no test expected. */
    forge(file: string, line: string, options: RunOptions): RunResult | undefined;
}

export function newWorld(origin = "https://github.com/acme/orders-api.git"): World {
    const root = path.join(folder(), "orders-api");
    mkdirSync(root);
    return {
        root,
        origin,
        branch: "feature/totals",
        head: HEAD,
        pushUrl: origin,
        runs: [],
        forge: () => undefined,
    };
}

function fakeGit(world: World, repo: string, args: readonly string[]): RunResult {
    if (repo !== world.root && !repo.startsWith(`${world.root}/`)) return fail("not a git repository", 128);
    const line = args.join(" ");
    if (line === "rev-parse --show-toplevel") return ok(`${world.root}\n`);
    if (line === "config --get remote.origin.url") return ok(`${world.origin}\n`);
    if (line === "branch --show-current") return ok(`${world.branch}\n`);
    if (line.startsWith("symbolic-ref")) return ok("origin/main\n");
    if (line.startsWith("rev-parse --verify --quiet")) {
        return ok(`${world.head}\n`);
    }
    if (line.startsWith("ls-remote")) return ok("");
    if (line.startsWith("remote get-url")) return ok(`${world.pushUrl}\n`);
    if (line.startsWith("log -1")) return ok("Round the totals\n");
    return assert.fail(`unexpected git ${line}`);
}

/** Puts the made-up programs in the place of the runtime's. */
export function fakeExec(api: JigApi, world: World): void {
    const exec = api.exec as { -readonly [Key in keyof JigApi["exec"]]: JigApi["exec"][Key] };
    exec.git = async (repo, args) => fakeGit(world, repo, args);
    exec.run = async (file, args, options = {}) => {
        world.runs.push({ file, args, options });
        const answer = world.forge(file, args.join(" "), options);
        return answer ?? assert.fail(`unexpected ${file} ${args.join(" ")}`);
    };
}

export interface Harness {
    runtime: Runtime;
    world: World;
    /** The questions that were asked. */
    asked: ApprovalRequest[];
    /** What the person does with the next question. Default: allow. */
    person: (request: ApprovalRequest) => "allow" | "decline";
    call(tool: string, input: Record<string, unknown>, cwd?: string): Promise<ExecuteResult>;
    records(): string;
}

export function harness(world: World = newWorld(), settings: unknown = {}): Harness {
    const root = folder();
    const configDir = path.join(root, "config");
    const stateDir = path.join(root, "state");
    mkdirSync(configDir);
    writeFileSync(path.join(configDir, "jig.json"), JSON.stringify(settings));
    let calls = 0;
    const made: Harness = {
        world,
        asked: [],
        person: () => "allow",
        runtime: createRuntime({
            cwd: world.root,
            configDir,
            stateDir,
            home: root,
            env: { PATH: process.env.PATH, HOME: root },
            connectors: [createGitForgeConnector()],
            askApproval: async (request) => {
                made.asked.push(request);
                return made.person(request);
            },
        }),
        call: (tool, input, cwd = world.root) =>
            made.runtime.executeCall({ callId: `call-${++calls}`, tool, input, cwd }),
        records() {
            const records = path.join(stateDir, "records");
            return readdirSync(records)
                .map((name) => readFileSync(path.join(records, name), "utf8"))
                .join("");
        },
    };
    fakeExec(made.runtime.api, world);
    return made;
}

export const PR = {
    number: 7,
    title: "Round the totals",
    state: "OPEN",
    isDraft: false,
    author: { login: "dev" },
    baseRefName: "main",
    headRefName: "feature/totals",
    headRefOid: HEAD,
    mergeable: "MERGEABLE",
    reviewDecision: "APPROVED",
    statusCheckRollup: [{ name: "build", status: "COMPLETED", conclusion: "SUCCESS" }],
    url: "https://github.com/acme/orders-api/pull/7",
    body: "Rounds order totals.",
};

/** A `gh` that knows one pull request and no release. `pr` is read each time, so a test can move it. */
export function githubForge(pr: () => typeof PR = () => PR): World["forge"] {
    return (file, line) => {
        if (file !== "gh") return undefined;
        if (line.startsWith("pr view 7 --json")) return json(pr());
        if (line.startsWith("pr list --head")) return json([]);
        if (line.startsWith("pr list --state")) return json([pr()]);
        if (line.startsWith("repo view acme/orders-api")) return json({ name: "orders-api" });
        if (line.startsWith("pr create")) return ok(`${PR.url}\n`);
        if (line.startsWith("pr comment 7")) return ok(`${PR.url}#issuecomment-1\n`);
        if (line.startsWith("pr merge 7")) return ok();
        if (line.startsWith("release view v1.2.0 --json url ")) return fail("release not found");
        if (line.startsWith("release view v1.1.0 --json name")) {
            return json({
                name: "Totals",
                tagName: "v1.1.0",
                isDraft: false,
                isPrerelease: false,
                publishedAt: "2026-01-02T00:00:00Z",
                url: "https://github.com/acme/orders-api/releases/tag/v1.1.0",
                targetCommitish: "main",
                body: "Rounded.",
                assets: [],
            });
        }
        if (line.startsWith("release list")) {
            const row = { name: "v1.1.0", tagName: "v1.1.0", isDraft: false, isPrerelease: false, isLatest: true };
            return json([{ ...row, publishedAt: "2026-01-02T00:00:00Z" }]);
        }
        if (line.startsWith("release create v1.2.0")) {
            return ok("https://github.com/acme/orders-api/releases/tag/v1.2.0\n");
        }
        return undefined;
    };
}
