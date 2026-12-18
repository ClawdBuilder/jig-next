// Opt-in Linux compatibility probe, outside the default suite. Uses a local model simulator and a temporary profile.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { runStreamFiles } from "../../packages/daemon/src/runs-files.ts";
import { acpLauncher } from "../../packages/daemon/test/fixtures/acp-launcher.ts";
import { gitRepo, runsDaemon, waitFor } from "../../packages/daemon/test/runs-support.ts";
import { stateFolder } from "../../packages/daemon/test/support.ts";
import { IN_SANDBOX_MCP_SOCK } from "../../packages/sandbox/src/mcp-socket.ts";
import * as ui from "../../packages/ui/src/index.ts";
import { idleSource, sessionOf, stream } from "../../packages/ui/test/support.ts";
import { FIRST, NEXT, startModel } from "./model.mjs";

function profileAt(root) {
    const dir = path.join(root, "profile/.config/opencode");
    mkdirSync(dir, { recursive: true });
    const config = {
        update: "disable",
        mcp: {
            servers: {
                jig: {
                    type: "local",
                    command: [
                        process.execPath,
                        path.resolve(import.meta.dirname, "../../packages/sandbox/src/mcp-bridge-main.ts"),
                        "--socket",
                        IN_SANDBOX_MCP_SOCK,
                    ],
                    codemode: false,
                    timeout: 15000,
                },
            },
        },
        // The real gateway must decide the call, even if the client allows it.
        permissions: [{ effect: "allow", action: "jig_publish_note" }],
        model: "example/example-model",
        providers: {
            example: {
                name: "Example",
                env: ["OPENAI_API_KEY"],
                package: "@opencode/ai/providers/openai-compatible",
                settings: { baseURL: "{env:OPENAI_BASE_URL}" },
                models: { "example-model": { name: "Example model" } },
            },
        },
    };
    writeFileSync(path.join(dir, "opencode.json"), JSON.stringify(config));
    mkdirSync(path.join(root, "config"));
    writeFileSync(
        path.join(root, "config/jig.json"),
        JSON.stringify({
            environments: { prod: { kind: "production" } },
            sandbox: { enabled: true, network: { mode: "off" } },
        }),
    );
}

test("real OpenCode ACP through the run host, sandbox and gateway", { timeout: 90000 }, async (t) => {
    assert.equal(process.platform, "linux");
    assert.ok(
        path.isAbsolute(process.env.JIG_OPENCODE_BIN ?? ""),
        "set JIG_OPENCODE_BIN to the absolute OpenCode executable",
    );
    const program = realpathSync(process.env.JIG_OPENCODE_BIN);
    const state = stateFolder();
    const root = path.dirname(state);
    const repo = gitRepo(root, "repo");
    profileAt(root);
    const credential = randomBytes(32).toString("hex");
    const model = await startModel(t, credential);
    const args = [path.join(import.meta.dirname, "worker.mjs"), program, String(model.port), root];
    const launcher = {
        ...acpLauncher(),
        async preflight(spec) {
            return spec.repo === repo ? [] : ["unexpected checkout"];
        },
        command({ resumeSessionId }) {
            return {
                file: process.execPath,
                args: [...args, ...(resumeSessionId ? [resumeSessionId] : [])],
                env: {},
                sessionId: resumeSessionId,
            };
        },
    };
    let workbench;
    const open = () =>
        runsDaemon(state, {
            launchers: { acp: launcher },
            runHost: { stopGraceMs: 7000 },
            source: () => idleSource,
            loadUi: async () => ({
                ...ui,
                async startUi(options) {
                    workbench = await ui.startUi(options);
                    return workbench;
                },
            }),
        });
    const events = (run) => {
        const file = runStreamFiles(state, run.runId).stream;
        return readFileSync(file, "utf8")
            .split("\n")
            .slice(0, -1)
            .map((line) => JSON.parse(line));
    };
    const until = (client, run, what, ready) =>
        waitFor(
            what,
            async () => {
                model.check();
                const now = await client.runs.get(run.runId);
                assert.notEqual(now.status, "failed", now.exitReason);
                if (ready(now, events(run))) return now;
                assert.ok(["starting", "running"].includes(now.status), `run ended before ${what}`);
                return undefined;
            },
            30000,
        );
    let current = await open();
    if (process.env.JIG_ACP_SLOW_GATEWAY === "1") writeFileSync(path.join(state, "delay-discovery"), "");
    const browser = stream(workbench.port, await sessionOf(workbench));
    t.after(() => browser.stop());
    await waitFor("workbench connected", () =>
        browser.status() === 200 && workbench.listeners() === 1 ? true : undefined,
    );
    writeFileSync(path.join(state, "run-streams", "example-credential"), credential, { mode: 0o600 });
    let run = await current.client.runs.start({ agent: "acp", ticket: "ABC-1", repo, prompt: FIRST });
    try {
        const received = (message) => (record, lines) =>
            record.status === "running" &&
            lines
                .map((line) => line.text)
                .join("")
                .includes(message);
        const running = await until(current.client, run, "first progress", received("before disconnect"));
        browser.stop();
        await waitFor("workbench disconnected", () => (workbench.listeners() === 0 ? true : undefined));
        model.disconnected();
        await until(current.client, run, "progress without a browser", received("before restart"));
        await current.daemon.stop();
        current = await open();
        const recovered = await current.client.runs.get(run.runId);
        assert.equal(recovered.status, "running");
        assert.ok(running.process && running.agentSessionId);
        assert.deepEqual(recovered.process, running.process);
        assert.equal(recovered.agentSessionId, running.agentSessionId);
        model.restarted();
        const done = await until(current.client, run, "completion", (r) => r.status === "completed");
        assert.ok(
            events(run)
                .map((line) => line.text)
                .join("")
                .includes("after restart"),
        );
        assert.equal(events(run).filter((x) => x.type === "result").length, 1);
        assert.equal(events(run).at(-1).stopReason, "end_turn");
        assert.equal(existsSync(path.join(root, "marker")), false);
        const visible = JSON.stringify([done, await current.client.runs.list({})]);
        assert.ok(!visible.includes(FIRST) && !visible.includes("after restart"));
        assert.ok(!JSON.stringify(events(run)).includes(credential));
        run = await current.client.runs.resume({ runId: run.runId, prompt: NEXT });
        const resumed = await until(current.client, run, "resumed progress", received("waiting for cancellation"));
        assert.equal(resumed.agentSessionId, running.agentSessionId);
        assert.equal(events(run)[0].replayedAssistant, true);
        assert.ok(
            !events(run)
                .map((line) => line.text)
                .join("")
                .includes("after restart"),
        );
        await current.client.runs.stop(run.runId);
        await until(current.client, run, "cancellation", (r) => r.status === "stopped");
        assert.equal(events(run).at(-1).stopReason, "cancelled");
        assert.equal(existsSync(path.join(root, "marker")), false);
        model.check();
        assert.deepEqual(model.requests, ["prompt", "denied", "resume"]);
        const folder = path.join(state, "records");
        const records = readdirSync(folder).flatMap((file) =>
            readFileSync(path.join(folder, file), "utf8")
                .trim()
                .split("\n")
                .map((line) => JSON.parse(line)),
        );
        const calls = records.filter((r) => r.tool === "publish_note");
        assert.equal(calls.length, 1);
        assert.partialDeepStrictEqual(calls[0], {
            decision: "deny",
            outcome: "blocked",
            environment: "prod",
            effect: "write",
        });
        assert.ok(!JSON.stringify(records).includes(credential));
        assert.equal(existsSync(path.join(state, "effects")), false);
    } catch (err) {
        console.error(
            "Last events:",
            events(run)
                .slice(-8)
                .map((e) => e.update ?? e.type),
        );
        await current.client.runs.stop(run.runId).catch(() => {});
        await waitFor("supervisor cleanup", () => (!existsSync(path.join(root, "marker")) ? true : undefined), 8000);
        throw err;
    }
});
