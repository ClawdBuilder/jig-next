// What the run tests share: git checkouts of their own, a daemon with the fake agent's launcher, waiting for a run to
// reach a state, and killing whatever agent a test left behind.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { after } from "node:test";
import type { RunRecord } from "@clawdbuilder/jig-protocol";
import { connectDaemon } from "../src/client.ts";
import type { DaemonClient } from "../src/client.ts";
import { readProcessIdentity, sameProcess } from "../src/process-identity.ts";
import { readRunRecords } from "../src/runs-files.ts";
import { startDaemon } from "../src/serve.ts";
import type { RunningDaemon, StartDaemonOptions } from "../src/serve.ts";
import { fakeUi } from "./support.ts";
import { testLauncher } from "./fixtures/test-launcher.ts";

const stateDirs = new Set<string>();
const daemons: RunningDaemon[] = [];

/** Kills, group and all, every agent a test's state folder still records as going, if it is still that process. */
export function killRuns(stateDir: string): void {
    for (const record of readRunRecords(stateDir)) {
        const proc = record.process;
        if (proc === undefined || !sameProcess(proc, readProcessIdentity(proc.pid))) continue;
        try {
            process.kill(-proc.pid, "SIGKILL");
        } catch {
            // Gone.
        }
    }
}

after(async () => {
    for (const daemon of daemons.splice(0)) await daemon.stop().catch(() => {});
    for (const dir of stateDirs) killRuns(dir);
});

const git = (args: string[], cwd: string): void => {
    const done = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(done.status, 0, `git ${args.join(" ")}: ${done.stderr}`);
};

/** A new checkout at `<root>/<name>`, with one empty commit on `main`. Its real path. */
export function gitRepo(root: string, name: string): string {
    const dir = path.join(root, name);
    mkdirSync(dir, { recursive: true });
    git(["init", "-q", "-b", "main"], dir);
    git(
        ["-c", "user.name=Example", "-c", "user.email=dev@example.com", "commit", "-q", "--allow-empty", "-m", "start"],
        dir,
    );
    return realpathSync(dir);
}

export function runOptions(stateDir: string, over: Partial<StartDaemonOptions> = {}): StartDaemonOptions {
    stateDirs.add(stateDir);
    return {
        stateDir,
        configDir: path.join(path.dirname(stateDir), "config"),
        cliVersion: "9.9.9",
        settings: { maintenance: { spillDays: 14 }, runs: { maxConcurrent: 8, streamCapMiB: 512, streamDays: 14 } },
        loadUi: async () => fakeUi().module,
        source: () => ({}) as never,
        launchers: { fake: testLauncher() },
        ...over,
        runHost: { tickMs: 20, watchMs: 50, stopGraceMs: 300, ...over.runHost },
    };
}

/** A daemon with the fake agent's launcher, stopped when the tests end, and its client. */
export async function runsDaemon(
    stateDir: string,
    over: Partial<StartDaemonOptions> = {},
): Promise<{ daemon: RunningDaemon; client: DaemonClient }> {
    const daemon = await startDaemon(runOptions(stateDir, over));
    daemons.push(daemon);
    return { daemon, client: await connectDaemon(stateDir, { timeoutMs: 10_000 }) };
}

/** Polls until `check` gives a value, for up to `ms`. */
export async function waitFor<T>(
    what: string,
    check: () => T | undefined | Promise<T | undefined>,
    ms = 15_000,
): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = await check();
        if (value !== undefined) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
}

/** Waits for the run to be in one of `statuses`, and gives its record. */
export function runIn(client: DaemonClient, runId: string, ...statuses: RunRecord["status"][]): Promise<RunRecord> {
    return waitFor(`run ${runId} to be ${statuses.join(" or ")}`, async () => {
        const record = await client.runs.get(runId);
        return statuses.includes(record.status) ? record : undefined;
    });
}

/** The refusal code a rejected request carries. */
export async function refusal(promise: Promise<unknown>): Promise<string | undefined> {
    try {
        await promise;
    } catch (error) {
        return (error as { reason?: string }).reason ?? (error as Error).message;
    }
    return "not refused";
}
