// The ACP ownership experiment: a detached worker owns the bidirectional ACP connection to a local scripted peer while
// the daemon supervises the run through files. Closing and reopening the daemon mid-turn must not restart the worker,
// deliver the prompt twice, or lose the session or progress. Unsupported load, wrong checkout, peer EOF and cancellation
// must each end explicitly, and private content must stay out of the public run record.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { pidAlive } from "../src/files.ts";
import { readProcessIdentity } from "../src/process-identity.ts";
import { runRecordFile, runStreamFiles } from "../src/runs-files.ts";
import { acpLauncher } from "./fixtures/acp-launcher.ts";
import { gitRepo, refusal, runIn, runsDaemon, waitFor } from "./runs-support.ts";
import { stateFolder } from "./support.ts";

const root = (state: string): string => path.dirname(state);
const PROMPT = "acp-private-prompt: implement the ticket";
const BEFORE = "acp-progress-before";
const AFTER = "acp-progress-after";
const FINAL = "acp-final-private";

interface PeerEvent {
    event: string;
    [key: string]: unknown;
}

function fixtureDir(state: string, name = "acp"): string {
    const dir = path.join(root(state), name);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
}

function jsonLines(file: string): Record<string, unknown>[] {
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
}

const peerEvents = (dir: string): PeerEvent[] => jsonLines(path.join(dir, "peer.log")) as unknown as PeerEvent[];
const effectLines = (dir: string): Record<string, unknown>[] => jsonLines(path.join(dir, "effects.log"));
const streamLines = (state: string, runId: string): Record<string, unknown>[] =>
    jsonLines(runStreamFiles(state, runId).stream);

function processGone(pid: number): boolean {
    return !pidAlive(pid) || readProcessIdentity(pid) === undefined;
}

async function waitGone(pid: number | undefined, what: string): Promise<void> {
    assert.ok(pid !== undefined, `${what} has no pid`);
    await waitFor(`${what} (pid ${pid}) to end`, () => (processGone(pid) ? true : undefined));
}

function peerPids(events: PeerEvent[]): number[] {
    return events.filter((one) => one.event === "start" && typeof one.pid === "number").map((one) => one.pid as number);
}

describe("ACP ownership across daemon restart", () => {
    test("a detached worker owns the turn across a stop and reopen, with one prompt, one result and saved progress", async () => {
        const state = stateFolder();
        const repo = gitRepo(root(state), "repo");
        const dir = fixtureDir(state);
        const go = path.join(dir, "go");
        const first = await runsDaemon(state, { launchers: { acp: acpLauncher() } });
        const run = await first.client.runs.start({
            agent: "acp",
            ticket: "ABC-1",
            repo,
            prompt: PROMPT,
            profile: { scenario: "turn", dir, go },
        });
        const running = await runIn(first.client, run.runId, "running");
        const sessionId = await waitFor("the peer's new session", () => {
            const event = peerEvents(dir).find((one) => one.event === "session-new");
            return typeof event?.sessionId === "string" ? event.sessionId : undefined;
        });
        assert.match(sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
        assert.notEqual(sessionId, run.runId);
        assert.notEqual(sessionId, `acp-${run.runId}`);
        assert.equal(running.agentSessionId, sessionId);
        await waitFor("the worker's first progress", () =>
            streamLines(state, run.runId).some((line) => line.type === "progress" && line.text === BEFORE)
                ? true
                : undefined,
        );
        const peerPid = await waitFor("the peer process", () => peerPids(peerEvents(dir))[0]);
        const workerPid = running.process?.pid;
        assert.ok(workerPid !== undefined);
        assert.ok(pidAlive(workerPid));
        assert.ok(pidAlive(peerPid));
        const started = peerEvents(dir);
        assert.deepEqual(started.find((one) => one.event === "initialize")?.clientCapabilities, {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
        });
        assert.equal(effectLines(dir).length, 1);
        assert.equal(effectLines(dir)[0]?.text, PROMPT);
        assert.equal(effectLines(dir)[0]?.sessionId, sessionId);
        assert.equal(started.filter((one) => one.event === "prompt").length, 1);

        await first.daemon.stop();
        assert.equal(processGone(workerPid), false, "the worker outlived its daemon");
        assert.equal(processGone(peerPid), false, "the peer outlived its daemon");

        const second = await runsDaemon(state, { launchers: { acp: acpLauncher() } });
        const recovered = await second.client.runs.get(run.runId);
        assert.equal(recovered.status, "running");
        assert.equal(recovered.agentSessionId, sessionId);
        assert.equal(recovered.process?.pid, workerPid);
        assert.equal(effectLines(dir).length, 1);
        writeFileSync(go, "");

        const done = await runIn(second.client, run.runId, "completed");
        assert.equal(done.agentSessionId, sessionId);
        assert.equal(done.usage?.turns, 1);
        assert.equal(done.exitReason, undefined);
        assert.equal(done.process?.pid, workerPid);
        await waitGone(workerPid, "worker");
        await waitGone(peerPid, "peer");

        const stream = streamLines(state, run.runId);
        const initIndex = stream.findIndex((line) => line.type === "init");
        const beforeIndex = stream.findIndex((line) => line.type === "progress" && line.text === BEFORE);
        const afterIndex = stream.findIndex((line) => line.type === "progress" && line.text === AFTER);
        const results = stream
            .map((line, index) => (line.type === "result" ? index : -1))
            .filter((index) => index >= 0);
        assert.ok(initIndex >= 0);
        assert.ok(beforeIndex > initIndex);
        assert.ok(afterIndex > beforeIndex);
        assert.equal(results.length, 1);
        assert.ok((results[0] as number) > afterIndex);
        assert.equal(effectLines(dir).length, 1);
        const events = peerEvents(dir);
        assert.equal(events.filter((one) => one.event === "prompt").length, 1);
        assert.equal(events.filter((one) => one.event === "initialize").length, 1);
        assert.equal(events.filter((one) => one.event === "session-new").length, 1);
        assert.deepEqual(peerPids(events), [peerPid]);

        const publicRecord = readFileSync(runRecordFile(state, run.runId), "utf8");
        const publicGet = JSON.stringify(await second.client.runs.get(run.runId));
        const publicList = JSON.stringify(await second.client.runs.list());
        for (const privateText of [PROMPT, BEFORE, AFTER, FINAL]) {
            assert.equal(publicRecord.includes(privateText), false, `record holds ${privateText}`);
            assert.equal(publicGet.includes(privateText), false, `runs.get holds ${privateText}`);
            assert.equal(publicList.includes(privateText), false, `runs.list holds ${privateText}`);
        }
        assert.ok(readFileSync(runStreamFiles(state, run.runId).summary, "utf8").includes(FINAL));
    });

    test("a supported resume loads the saved session and adds one turn without duplicating the first", async () => {
        const state = stateFolder();
        const repo = gitRepo(root(state), "repo");
        const dir = fixtureDir(state);
        const { client } = await runsDaemon(state, { launchers: { acp: acpLauncher() } });
        const firstPrompt = "acp-first-turn-prompt";
        const first = await client.runs.start({
            agent: "acp",
            ticket: "ABC-1",
            repo,
            prompt: firstPrompt,
            profile: { scenario: "turn", dir },
        });
        const doneFirst = await runIn(client, first.runId, "completed");
        const peerSession = await waitFor("the peer's new session", () => {
            const event = peerEvents(dir).find((one) => one.event === "session-new");
            return typeof event?.sessionId === "string" ? event.sessionId : undefined;
        });
        assert.equal(doneFirst.agentSessionId, peerSession);
        assert.notEqual(doneFirst.agentSessionId, first.runId);
        assert.equal(effectLines(dir).length, 1);
        assert.equal(effectLines(dir)[0]?.text, firstPrompt);

        const secondPrompt = "acp-second-turn-prompt";
        const resumed = await client.runs.resume({ runId: first.runId, prompt: secondPrompt });
        assert.equal(resumed.resumedFrom, first.runId);
        assert.equal(resumed.profile.scenario, "turn");
        const doneSecond = await runIn(client, resumed.runId, "completed");
        assert.equal(doneSecond.agentSessionId, doneFirst.agentSessionId);
        assert.equal(doneSecond.usage?.turns, 1);
        assert.equal((await client.runs.get(first.runId)).agentSessionId, doneFirst.agentSessionId);
        await waitGone(doneFirst.process?.pid, "first worker");
        await waitGone(doneSecond.process?.pid, "second worker");

        const events = peerEvents(dir);
        for (const pid of peerPids(events)) await waitGone(pid, "peer");
        assert.equal(peerPids(events).length, 2);
        const news = events.filter((one) => one.event === "session-new");
        assert.equal(news.length, 1);
        assert.equal(news[0]?.sessionId, peerSession);
        const loads = events.filter((one) => one.event === "session-load");
        assert.equal(loads.length, 1);
        assert.equal(loads[0]?.supported, true);
        assert.equal(loads[0]?.sessionId, peerSession);
        const prompts = events.filter((one) => one.event === "prompt");
        assert.deepEqual(
            prompts.map((one) => one.text),
            [firstPrompt, secondPrompt],
        );
        assert.deepEqual(
            effectLines(dir).map((one) => one.runId),
            [first.runId, resumed.runId],
        );
        assert.deepEqual(
            effectLines(dir).map((one) => one.text),
            [firstPrompt, secondPrompt],
        );
        const recordText = readFileSync(runRecordFile(state, resumed.runId), "utf8");
        for (const privateText of [firstPrompt, secondPrompt, BEFORE, AFTER, FINAL]) {
            assert.equal(recordText.includes(privateText), false, `record holds ${privateText}`);
        }
    });

    test("a worker that reports the wrong checkout fails attestation explicitly", async () => {
        const state = stateFolder();
        const repo = gitRepo(root(state), "repo");
        const dir = fixtureDir(state);
        const { client } = await runsDaemon(state, { launchers: { acp: acpLauncher() } });
        const prompt = "acp-wrong-checkout-prompt";
        const run = await client.runs.start({
            agent: "acp",
            ticket: "ABC-1",
            repo,
            prompt,
            profile: { scenario: "wrong-checkout", dir },
        });
        const failed = await runIn(client, run.runId, "failed");
        assert.equal(failed.exitReason, "not-governed:cwd");
        await waitGone(failed.process?.pid, "worker");
        const events = peerEvents(dir);
        for (const pid of peerPids(events)) await waitGone(pid, "peer");
        assert.equal(events.filter((one) => one.event === "session-new").length, 1);
        assert.equal(events.filter((one) => one.event === "prompt").length, 0);
        assert.equal(effectLines(dir).length, 0);
        assert.equal(readFileSync(runRecordFile(state, run.runId), "utf8").includes(prompt), false);
    });

    test("a resume after the checkout moved is refused as repo before a worker starts", async () => {
        const state = stateFolder();
        const repo = gitRepo(root(state), "repo");
        const dir = fixtureDir(state);
        const { client } = await runsDaemon(state, { launchers: { acp: acpLauncher() } });
        const run = await client.runs.start({
            agent: "acp",
            ticket: "ABC-1",
            repo,
            prompt: "acp-moved-checkout-prompt",
            profile: { scenario: "turn", dir },
        });
        await runIn(client, run.runId, "completed");
        const moved = path.join(root(state), "moved");
        renameSync(repo, moved);
        symlinkSync(moved, repo);
        assert.equal(await refusal(client.runs.resume({ runId: run.runId })), "repo");
        assert.equal((await client.runs.list()).runs.length, 1);
        assert.equal(peerPids(peerEvents(dir)).length, 1);
    });

    test("an unsupported session/load fails the resumed run explicitly and sends no prompt", async () => {
        const state = stateFolder();
        const repo = gitRepo(root(state), "repo");
        const dir = fixtureDir(state);
        const { client } = await runsDaemon(state, { launchers: { acp: acpLauncher() } });
        const initialPrompt = "acp-session-to-load";
        const run = await client.runs.start({
            agent: "acp",
            ticket: "ABC-1",
            repo,
            prompt: initialPrompt,
            profile: { scenario: "unsupported-load", dir },
        });
        const done = await runIn(client, run.runId, "completed");
        const resumedPrompt = "acp-must-not-be-sent";
        const resumed = await client.runs.resume({ runId: run.runId, prompt: resumedPrompt });
        const failed = await runIn(client, resumed.runId, "failed");
        assert.equal(failed.exitReason, "resume-unsupported");
        assert.equal(failed.agentSessionId, done.agentSessionId);
        assert.equal(failed.resumedFrom, run.runId);
        await waitGone(failed.process?.pid, "resumed worker");
        const events = peerEvents(dir);
        for (const pid of peerPids(events)) await waitGone(pid, "peer");
        assert.equal(peerPids(events).length, 2);
        assert.equal(events.filter((one) => one.event === "session-load").length, 0);
        assert.equal(
            events.filter(
                (one) => one.runId === resumed.runId && (one.event === "session-load" || one.event === "prompt"),
            ).length,
            0,
        );
        const resumedInit = events.filter((one) => one.runId === resumed.runId && one.event === "initialize");
        assert.equal(resumedInit.length, 1);
        assert.equal(resumedInit[0]?.offersLoadSession, false);
        const prompts = events.filter((one) => one.event === "prompt");
        assert.equal(prompts.length, 1);
        assert.equal(prompts[0]?.text, initialPrompt);
        assert.equal(effectLines(dir).length, 1);
        assert.equal(effectLines(dir)[0]?.runId, run.runId);
        const recordText = readFileSync(runRecordFile(state, resumed.runId), "utf8");
        assert.equal(recordText.includes(initialPrompt), false);
        assert.equal(recordText.includes(resumedPrompt), false);
    });

    test("a peer that answers another ACP protocol version fails explicitly before any session call", async () => {
        const state = stateFolder();
        const repo = gitRepo(root(state), "repo");
        const dir = fixtureDir(state);
        const { client } = await runsDaemon(state, { launchers: { acp: acpLauncher() } });
        const prompt = "acp-wrong-protocol-prompt";
        const run = await client.runs.start({
            agent: "acp",
            ticket: "ABC-1",
            repo,
            prompt,
            profile: { scenario: "wrong-protocol", dir },
        });
        const failed = await runIn(client, run.runId, "failed");
        assert.equal(failed.exitReason, "protocol-version");
        await waitGone(failed.process?.pid, "worker");
        const events = peerEvents(dir);
        for (const pid of peerPids(events)) await waitGone(pid, "peer");
        assert.equal(events.filter((one) => one.event === "initialize").length, 1);
        assert.equal(events.filter((one) => one.event === "session-new").length, 0);
        assert.equal(events.filter((one) => one.event === "session-load").length, 0);
        assert.equal(events.filter((one) => one.event === "prompt").length, 0);
        assert.equal(effectLines(dir).length, 0);
        assert.equal(readFileSync(runRecordFile(state, run.runId), "utf8").includes(prompt), false);
    });

    test("a peer EOF mid-turn fails the run explicitly with peer-eof", async () => {
        const state = stateFolder();
        const repo = gitRepo(root(state), "repo");
        const dir = fixtureDir(state);
        const { client } = await runsDaemon(state, { launchers: { acp: acpLauncher() } });
        const prompt = "acp-peer-eof-prompt";
        const run = await client.runs.start({
            agent: "acp",
            ticket: "ABC-1",
            repo,
            prompt,
            profile: { scenario: "peer-eof", dir },
        });
        const failed = await runIn(client, run.runId, "failed");
        assert.equal(failed.exitReason, "peer-eof");
        const events = peerEvents(dir);
        const news = events.filter((one) => one.event === "session-new");
        assert.equal(news.length, 1);
        assert.equal(failed.agentSessionId, news[0]?.sessionId);
        assert.notEqual(failed.agentSessionId, run.runId);
        await waitGone(failed.process?.pid, "worker");
        for (const pid of peerPids(events)) await waitGone(pid, "peer");
        assert.equal(peerPids(events).length, 1);
        assert.equal(events.filter((one) => one.event === "prompt").length, 1);
        assert.equal(events.filter((one) => one.event === "peer-eof").length, 1);
        assert.equal(effectLines(dir).length, 1);
        const recordText = readFileSync(runRecordFile(state, run.runId), "utf8");
        assert.equal(recordText.includes(prompt), false);
        assert.equal(recordText.includes(BEFORE), false);
    });

    test("a stop cancels the ACP turn over stdio and ends the run explicitly", async () => {
        const state = stateFolder();
        const repo = gitRepo(root(state), "repo");
        const dir = fixtureDir(state);
        const { client } = await runsDaemon(state, { launchers: { acp: acpLauncher() } });
        const prompt = "acp-cancel-prompt";
        const run = await client.runs.start({
            agent: "acp",
            ticket: "ABC-1",
            repo,
            prompt,
            profile: { scenario: "cancel", dir },
        });
        const running = await runIn(client, run.runId, "running");
        await waitFor("the worker's first progress", () =>
            streamLines(state, run.runId).some((line) => line.type === "progress") ? true : undefined,
        );
        const peerPid = await waitFor("the peer process", () => peerPids(peerEvents(dir))[0]);
        await client.runs.stop(run.runId);
        const stopped = await runIn(client, run.runId, "stopped");
        assert.equal(stopped.exitReason, "stopped");
        await waitGone(stopped.process?.pid, "worker");
        await waitGone(peerPid, "peer");
        const events = peerEvents(dir);
        const cancels = events.filter((one) => one.event === "session-cancel");
        assert.equal(cancels.length, 1);
        assert.equal(cancels[0]?.sessionId, running.agentSessionId);
        assert.equal(events.find((one) => one.event === "prompt-result")?.stopReason, "cancelled");
        assert.equal(effectLines(dir).length, 1);
        assert.equal(readFileSync(runRecordFile(state, run.runId), "utf8").includes(prompt), false);
    });
});
