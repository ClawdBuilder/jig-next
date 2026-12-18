// A daemon that stops or dies leaves its agents running, and the next one finds them by pid, start time and boot. One
// that cannot be found as the same process is never signalled. And a client tells a daemon without runs apart.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { privateDirIn, replacePrivateFile } from "@clawdbuilder/jig-policy";
import { connectDaemon, runsProblem } from "../src/client.ts";
import { DAEMON_PROTOCOL } from "../src/files.ts";
import { readProcessIdentity, sameProcess } from "../src/process-identity.ts";
import { runRecordFile, runStreamFiles } from "../src/runs-files.ts";
import { gitRepo, refusal, runIn, runsDaemon, waitFor } from "./runs-support.ts";
import { deadPid, sleeper, stateFolder } from "./support.ts";

const root = (state: string): string => path.dirname(state);
const RUN = "0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e";

/** A record an earlier daemon left, as it would have written it. */
function leftRecord(state: string, more: Record<string, unknown>): void {
    privateDirIn(state, "runs");
    const at = new Date().toISOString();
    const record = {
        version: 1,
        runId: RUN,
        agent: "fake",
        ticket: { key: "ABC-1" },
        ticketLock: ":ABC-1",
        repo: root(state),
        profile: {},
        status: "running",
        createdAt: at,
        updatedAt: at,
        startedAt: at,
        startedBy: { via: "cli" },
        ...more,
    };
    replacePrivateFile(runRecordFile(state, RUN), JSON.stringify(record));
}

const ticks = (state: string, runId: string): number[] =>
    readFileSync(runStreamFiles(state, runId).stream, "utf8")
        .split("\n")
        .filter((line) => line.includes('"tick'))
        .map((line) => JSON.parse(line) as { type: string; n: number })
        .map((line) => (line.type === "tick" ? line.n : -line.n - 1));

describe("a daemon that goes away", () => {
    test("stopped: its agent goes on, and the next daemon watches it to the end", async () => {
        const state = stateFolder();
        const first = await runsDaemon(state);
        const go = path.join(root(state), "go");
        const run = await first.client.runs.start({
            agent: "fake",
            ticket: "ABC-1",
            repo: gitRepo(root(state), "repo"),
            profile: { mode: "complete", go },
        });
        await runIn(first.client, run.runId, "running");
        await first.daemon.stop();
        const proc = run.process;
        assert.ok(
            proc !== undefined && sameProcess(proc, readProcessIdentity(proc.pid)),
            "the agent outlived its daemon",
        );
        const second = await runsDaemon(state);
        assert.equal((await second.client.runs.get(run.runId)).status, "running");
        writeFileSync(go, "");
        const done = await runIn(second.client, run.runId, "completed");
        assert.equal(done.usage?.turns, 1);
    });

    test("killed mid-run: not one line of the agent's output is lost", async () => {
        const state = stateFolder();
        const main = path.join(import.meta.dirname, "fixtures", "daemon-main.ts");
        const daemonProcess = spawn(process.execPath, [main, state], { stdio: ["ignore", "pipe", "inherit"] });
        await waitFor("the daemon", () =>
            String(daemonProcess.stdout?.read() ?? "").includes("ready") ? true : undefined,
        );
        const client = await connectDaemon(state, { timeoutMs: 10_000 });
        const go = path.join(root(state), "go");
        const run = await client.runs.start({
            agent: "fake",
            ticket: "ABC-1",
            repo: gitRepo(root(state), "repo"),
            profile: { mode: "count", go },
        });
        await runIn(client, run.runId, "running");
        await waitFor("some output", () => (ticks(state, run.runId).length > 20 ? true : undefined));
        daemonProcess.kill("SIGKILL");
        await new Promise((resolve) => daemonProcess.once("exit", resolve));
        await new Promise((resolve) => setTimeout(resolve, 200));
        const proc = run.process;
        assert.ok(
            proc !== undefined && sameProcess(proc, readProcessIdentity(proc.pid)),
            "the agent outlived its daemon",
        );
        const second = await runsDaemon(state);
        writeFileSync(go, "");
        await runIn(second.client, run.runId, "completed");
        const seen = ticks(state, run.runId);
        const last = seen.pop() as number;
        const count = -last - 1;
        assert.ok(count > 20);
        assert.deepEqual(
            seen,
            Array.from({ length: count }, (_, n) => n),
        );
    });

    test("a run whose process is gone, with nothing said at the end, is stopped as lost", async () => {
        const state = stateFolder();
        leftRecord(state, { process: { pid: deadPid(), startTime: "1", bootId: "boot" } });
        const { client } = await runsDaemon(state);
        const record = await client.runs.get(RUN);
        assert.equal(record.status, "stopped");
        assert.equal(record.exitReason, "daemon-lost");
    });

    test("a pid that is another process now is never signalled, and the run is lost", async () => {
        const state = stateFolder();
        const other = sleeper();
        const now = readProcessIdentity(other.pid);
        leftRecord(state, { process: { pid: other.pid, startTime: "12345", bootId: now?.bootId ?? "boot" } });
        const sent: string[] = [];
        const { client } = await runsDaemon(state, { runHost: { signal: (pid, name) => sent.push(`${name} ${pid}`) } });
        const record = await client.runs.get(RUN);
        assert.equal(record.status, "stopped");
        assert.equal(record.exitReason, "daemon-lost");
        assert.equal(await refusal(client.runs.stop(RUN)), "ended");
        assert.deepEqual(sent, []);
        assert.ok(other.exitCode === null && other.signalCode === null, "the other process still runs");
    });

    test("a run that was starting and never got a pid is failed", async () => {
        const state = stateFolder();
        leftRecord(state, { status: "starting" });
        const { client } = await runsDaemon(state);
        const record = await client.runs.get(RUN);
        assert.equal(record.status, "failed");
        assert.equal(record.exitReason, "daemon-lost-before-spawn");
    });

    test("an ended run can be resumed in its checkout with its session; a running one cannot", async () => {
        const state = stateFolder();
        const { client } = await runsDaemon(state);
        const repo = gitRepo(root(state), "repo");
        const run = await client.runs.start({ agent: "fake", ticket: "ABC-1", repo, profile: { mode: "hang" } });
        assert.equal(await refusal(client.runs.resume({ runId: run.runId })), "not-ended");
        await client.runs.stop(run.runId);
        await runIn(client, run.runId, "stopped");
        writeFileSync(path.join(repo, "work.txt"), "the ticket's own changes\n");
        const again = await client.runs.resume({ runId: run.runId });
        assert.equal(again.resumedFrom, run.runId);
        assert.equal(again.agentSessionId, run.runId);
        assert.equal(again.profile.mode, "hang");
        await runIn(client, again.runId, "running");
        await client.runs.stop(again.runId);
        await runIn(client, again.runId, "stopped");
    });
});

describe("the protocol", () => {
    test("hello says protocol 3 and names the runs methods; an older daemon is told to restart", async () => {
        const state = stateFolder();
        const { client } = await runsDaemon(state);
        assert.equal(client.hello.protocol, DAEMON_PROTOCOL);
        assert.equal(DAEMON_PROTOCOL, 3);
        assert.ok(client.hello.methods?.includes("runs.start"));
        assert.equal(runsProblem(client.hello), undefined);
        const { methods: _methods, ...old } = { ...client.hello, protocol: 1, cliVersion: "0.1.0" };
        assert.equal(
            runsProblem(old),
            "the running daemon is jig 0.1.0 (protocol 1). Run `jig-v2 daemon restart`: running agents keep running",
        );
        const status = await client.status();
        assert.deepEqual(status.runs, { active: 0, total: 0 });
    });
});
