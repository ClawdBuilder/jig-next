// Opt-in Linux/WSL2 benchmark for the detached ACP worker's extra supervisor process. Simulated stdio peer only.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
    accessSync,
    constants as fsConstants,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { performance } from "node:perf_hooks";

if (process.platform !== "linux") throw new Error("This benchmark requires Linux with /proc.");
const argv = process.argv.slice(2);
const option = (name, fallback) => {
    const index = argv.indexOf(name);
    return index >= 0 ? (argv[index + 1] ?? fallback) : fallback;
};
const trials = Number(option("--trials", "10"));
const warmup = Number(option("--warmup", "1"));
const settleMs = Number(option("--settle-ms", "150"));
if (
    !Number.isSafeInteger(trials) ||
    trials < 1 ||
    !Number.isSafeInteger(warmup) ||
    warmup < 0 ||
    !Number.isSafeInteger(settleMs) ||
    settleMs < 0 ||
    settleMs > 60000
) {
    throw new Error("--trials and --warmup must be integers, --settle-ms must be an integer between 0 and 60000");
}
const json = argv.includes("--json");
const here = import.meta.dirname;
const workerScript = path.join(here, "worker.mjs");
const peerScript = path.join(here, "peer.mjs");
const nodeSupervisor = path.join(here, "supervisor-node.mjs");
const rustSource = path.join(here, "supervisor.rs");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function executable(file) {
    try {
        accessSync(file, fsConstants.X_OK);
        return statSync(file).isFile();
    } catch {
        return false;
    }
}

function searchPath(name) {
    for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
        if (dir === "") continue;
        const candidate = path.join(dir, name);
        if (executable(candidate)) return candidate;
    }
    return undefined;
}

function findRustc() {
    const asked = process.env.RUSTC;
    if (asked !== undefined && asked !== "") {
        if (asked.includes(path.sep)) return executable(asked) ? asked : undefined;
        return searchPath(asked);
    }
    const found = searchPath("rustc");
    if (found !== undefined) return found;
    const fallback = path.join(homedir(), ".cargo", "bin", "rustc");
    return executable(fallback) ? fallback : undefined;
}

let buildDir;
let rustBinary;
let rustVersion = "unavailable";
if (!argv.includes("--no-rust")) {
    const rustc = findRustc();
    if (rustc === undefined) throw new Error("rustc was not found; set RUSTC or pass --no-rust for the Node baseline");
    buildDir = mkdtempSync(path.join(tmpdir(), "jig-supervisor-bench-build-"));
    rustBinary = path.join(buildDir, "supervisor-rust");
    try {
        const run = (args) => {
            const result = spawnSync(rustc, args, { encoding: "utf8", timeout: 30000 });
            if (result.error) throw result.error;
            if (result.status !== 0) throw new Error(`rustc failed: ${result.stderr}`);
            return result.stdout;
        };
        rustVersion = run(["--version"]).trim();
        run(["--edition=2021", "-O", "-o", rustBinary, rustSource]);
    } catch (error) {
        rmSync(buildDir, { recursive: true, force: true });
        throw error;
    }
}

const arms = [
    { name: "direct", args: ["--mode", "direct", "--peer-script", peerScript] },
    { name: "node", args: ["--mode", "node", "--boundary", nodeSupervisor, "--peer-script", peerScript] },
];
if (rustBinary !== undefined) {
    arms.push({ name: "rust", args: ["--mode", "rust", "--boundary", rustBinary, "--peer-script", peerScript] });
}

function readStat(pid) {
    try {
        const raw = readFileSync(`/proc/${pid}/stat`, "utf8");
        const close = raw.lastIndexOf(")");
        const fields = raw.slice(close + 2).split(" ");
        return { pid, state: fields[0], startTime: fields[19] };
    } catch {
        return undefined;
    }
}

// Inspect only this worker's descendants. Polling the entire process table would distort startup times.
function tree(rootPid) {
    const queue = new Set([rootPid]);
    const found = [];
    for (const pid of queue) {
        const stat = readStat(pid);
        if (!stat) continue;
        found.push(stat);
        const tasks = `/proc/${pid}/task`;
        try {
            for (const tid of readdirSync(tasks)) {
                const children = readFileSync(`${tasks}/${tid}/children`, "utf8");
                for (const child of children.match(/\d+/g) ?? []) queue.add(Number(child));
            }
        } catch (error) {
            if (!["ENOENT", "ESRCH"].includes(error.code)) throw error;
        }
    }
    return found;
}

function memoryOf(pids, expected) {
    assert.equal(pids.length, expected, "incomplete worker process tree");
    let rssKb = 0;
    let pssKb = 0;
    for (const { pid } of pids) {
        const stats = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
        const rss = Number(stats.match(/^Rss:\s+(\d+) kB$/m)?.[1]);
        const pss = Number(stats.match(/^Pss:\s+(\d+) kB$/m)?.[1]);
        assert.ok(rss > 0 && pss > 0, "missing RSS or PSS sample");
        rssKb += rss;
        pssKb += pss;
    }
    return { rssKb, pssKb, processes: pids.length };
}

function alive(entry) {
    const stat = readStat(entry.pid);
    return stat !== undefined && stat.startTime === entry.startTime && stat.state !== "Z";
}

function startWorker(arm, scenario, extra = []) {
    const runDir = mkdtempSync(path.join(tmpdir(), "jig-supervisor-bench-run-"));
    const gate = path.join(runDir, "gate");
    const args = [workerScript, ...arm.args, "--scenario", scenario, ...extra];
    if (scenario === "turn") args.push("--gate", gate);
    const startedAt = performance.now();
    const child = spawn(process.execPath, args, { detached: true, stdio: ["pipe", "pipe", "pipe"] });
    const events = [];
    const seen = new Map();
    let stderr = "";
    let closeInfo;
    let closeResolve;
    const closed = new Promise((resolve) => {
        closeResolve = resolve;
    });
    const track = () => {
        if (child.pid === undefined) return;
        for (const stat of tree(child.pid)) seen.set(`${stat.pid}:${stat.startTime}`, stat);
    };
    const markClosed = (info) => {
        if (closeInfo !== undefined) return;
        closeInfo = { ...info, at: performance.now() };
        clearInterval(trackTimer);
        closeResolve(closeInfo);
    };
    const trackTimer = setInterval(track, 20);
    trackTimer.unref();
    child.stdin.on("error", () => {});
    child.stdin.end("benchmark prompt\n");
    child.once("error", (error) => markClosed({ code: null, signal: null, error }));
    child.once("close", (code, signal) => markClosed({ code, signal }));
    child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => {
        try {
            const event = JSON.parse(line);
            event.at = performance.now();
            events.push(event);
        } catch {
            // Ignore malformed worker output.
        }
    });

    return {
        child,
        gate,
        startedAt,
        get stderr() {
            return stderr;
        },
        track,
        sample() {
            track();
            const pids = child.pid === undefined ? [] : tree(child.pid);
            return memoryOf(pids, arm.name === "direct" ? 2 : 3);
        },
        async waitEvent(predicate, what, timeoutMs = 5000) {
            const deadline = performance.now() + timeoutMs;
            for (;;) {
                const found = events.find(predicate);
                if (found !== undefined) return found;
                if (closeInfo !== undefined) {
                    throw new Error(`${arm.name}: closed before ${what}; stderr: ${stderr}`);
                }
                if (performance.now() >= deadline) {
                    throw new Error(`${arm.name}: timed out waiting for ${what}; stderr: ${stderr}`);
                }
                await sleep(5);
            }
        },
        async waitClosed(timeoutMs = 5000) {
            let timer;
            const timeout = new Promise((resolve) => {
                timer = setTimeout(resolve, timeoutMs);
            });
            const result = await Promise.race([closed, timeout]);
            clearTimeout(timer);
            if (result === undefined) throw new Error(`${arm.name}: worker did not close; stderr: ${stderr}`);
            assert.equal(events.filter((event) => event.type === "result").length, 1, "expected one terminal result");
            return result;
        },
        async waitGone(timeoutMs = 4000) {
            const deadline = performance.now() + timeoutMs;
            for (;;) {
                if (closeInfo === undefined) track();
                const remaining = [...seen.values()].filter(alive);
                if (remaining.length === 0) return performance.now();
                if (performance.now() >= deadline) {
                    throw new Error(`${arm.name}: processes left: ${remaining.map((one) => one.pid).join(", ")}`);
                }
                await sleep(5);
            }
        },
        async dispose() {
            clearInterval(trackTimer);
            if (closeInfo === undefined) track();
            for (const entry of [...seen.values()].reverse()) {
                if (!alive(entry)) continue;
                try {
                    process.kill(entry.pid, "SIGKILL");
                } catch (error) {
                    if (error.code !== "ESRCH") throw error;
                }
            }
            if (closeInfo === undefined) await Promise.race([closed, sleep(1000)]);
            rmSync(runDir, { recursive: true, force: true });
        },
    };
}

async function runTurn(arm) {
    const session = startWorker(arm, "turn");
    try {
        const init = await session.waitEvent((event) => event.type === "init", "init");
        await session.waitEvent((event) => event.type === "progress" && event.text === "bench-progress", "progress");
        await sleep(settleMs);
        const memory = session.sample();
        writeFileSync(session.gate, "");
        const result = await session.waitEvent((event) => event.type === "result", "result");
        const close = await session.waitClosed();
        const goneAt = await session.waitGone();
        assert.equal(result.ok, true);
        assert.equal(result.stopReason, "end_turn");
        assert.equal(close.code, 0, `${arm.name}: exit code ${close.code}; stderr: ${session.stderr}`);
        return {
            readyMs: init.at - session.startedAt,
            ...memory,
            cleanupMs: goneAt - result.at,
        };
    } finally {
        await session.dispose();
    }
}

async function runCancel(arm) {
    const session = startWorker(arm, "cancel");
    try {
        await session.waitEvent((event) => event.type === "init", "init");
        await session.waitEvent((event) => event.type === "progress" && event.text === "bench-progress", "progress");
        session.track();
        const signalAt = performance.now();
        process.kill(session.child.pid, "SIGTERM");
        const result = await session.waitEvent((event) => event.type === "result", "result");
        const close = await session.waitClosed();
        const goneAt = await session.waitGone();
        assert.equal(result.ok, false);
        assert.equal(result.failure, "cancelled");
        assert.equal(close.code, 0, `${arm.name}: exit code ${close.code}; stderr: ${session.stderr}`);
        assert.equal(result.stopReason, "cancelled", "peer must acknowledge cancellation");
        return { cancelMs: goneAt - signalAt };
    } finally {
        await session.dispose();
    }
}

async function checkFailure(arm, scenario, expectedFailures, extra = []) {
    const session = startWorker(arm, scenario, extra);
    try {
        const result = await session.waitEvent((event) => event.type === "result", "result");
        const close = await session.waitClosed();
        await session.waitGone();
        assert.equal(result.ok, false);
        assert.ok(
            expectedFailures.includes(result.failure),
            `${arm.name}: unexpected failure ${result.failure} (stderr: ${session.stderr})`,
        );
        assert.notEqual(close.code, 0, `${arm.name}: failure should exit non-zero`);
        return { failure: result.failure, exitCode: close.code };
    } finally {
        await session.dispose();
    }
}

async function checkForcedCancel(arm) {
    const session = startWorker(arm, "ignore-cancel", ["--cancel-timeout-ms", "400"]);
    try {
        await session.waitEvent((event) => event.type === "init", "init");
        await session.waitEvent((event) => event.type === "progress" && event.text === "bench-progress", "progress");
        session.track();
        const signalAt = performance.now();
        process.kill(session.child.pid, "SIGTERM");
        const result = await session.waitEvent((event) => event.type === "result", "result", 6000);
        const close = await session.waitClosed(6000);
        const goneAt = await session.waitGone(5000);
        assert.equal(result.ok, false);
        assert.equal(result.failure, "cancel-timeout");
        assert.equal(close.code, 0, `${arm.name}: exit code ${close.code}; stderr: ${session.stderr}`);
        return { forcedCancelMs: goneAt - signalAt };
    } finally {
        await session.dispose();
    }
}

function probeSupervisor(name, program, prefix = []) {
    const run = (args) => {
        const result = spawnSync(program, [...prefix, ...args], {
            encoding: "utf8",
            timeout: 4000,
            killSignal: "SIGKILL",
        });
        if (result.error) throw result.error;
        return { code: result.status, stdout: result.stdout };
    };
    const code7 = run([process.execPath, "-e", "process.exit(7)"]);
    assert.equal(code7.code, 7, `${name}: did not propagate exit 7`);
    assert.equal(code7.stdout, "");
    const missing = run([path.join(buildDir ?? tmpdir(), "missing-jig-bench-peer")]);
    assert.equal(missing.code, 127, `${name}: missing child should exit 127`);
    const signal = run([process.execPath, "-e", "process.kill(process.pid, 'SIGTERM')"]);
    assert.equal(signal.code, 143, `${name}: did not map SIGTERM to 143`);
    return { exit7: code7.code, missing: missing.code, signal: signal.code };
}

function stats(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
    return {
        median: Number(median.toFixed(2)),
        min: Number(sorted[0].toFixed(2)),
        max: Number(sorted.at(-1).toFixed(2)),
    };
}

const results = {};
try {
    for (const arm of arms) {
        results[arm.name] = { turn: [], cancel: [], checks: {} };
        for (let index = 0; index < warmup; index += 1) await runTurn(arm);
    }
    for (let index = 0; index < trials; index += 1) {
        for (const arm of arms) {
            results[arm.name].turn.push(await runTurn(arm));
            results[arm.name].cancel.push(await runCancel(arm));
        }
    }
    for (const arm of arms) {
        results[arm.name].checks["peer-eof"] = await checkFailure(arm, "peer-eof", ["peer-eof"]);
        results[arm.name].checks["spawn-fail"] = await checkFailure(
            arm,
            "turn",
            ["spawn-failed", "peer-eof"],
            ["--peer-program", path.join(buildDir ?? tmpdir(), "missing-jig-bench-peer")],
        );
        results[arm.name].checks["forced-cancel"] = await checkForcedCancel(arm);
    }
    const probes = {};
    probes.node = probeSupervisor("node", process.execPath, [nodeSupervisor]);
    if (rustBinary !== undefined) probes.rust = probeSupervisor("rust", rustBinary);
    const packaging = {
        nodeScriptBytes: statSync(nodeSupervisor).size,
        rustBinaryBytes: rustBinary ? statSync(rustBinary).size : undefined,
    };
    const summary = { node: process.version, rustc: rustVersion, trials, warmup, settleMs, results, probes, packaging };
    if (json) {
        console.log(JSON.stringify(summary, null, 2));
    } else {
        console.log(`Supervisor boundary benchmark: Node ${summary.node}, ${summary.rustc}`);
        console.log(`Linux /proc measurements; trials=${trials}, warmup=${warmup}, settle=${settleMs}ms`);
        console.log("");
        const header = [
            "arm",
            "ready ms (med/min/max)",
            "tree RSS KiB (med/min/max)",
            "tree PSS KiB (med/min/max)",
            "procs",
            "normal ms",
            "cancel ms",
        ];
        console.log(header.join("\t"));
        for (const arm of arms) {
            const one = results[arm.name];
            const ready = stats(one.turn.map((row) => row.readyMs));
            const rss = stats(one.turn.map((row) => row.rssKb));
            const pss = stats(one.turn.map((row) => row.pssKb));
            const procs = stats(one.turn.map((row) => row.processes));
            const normal = stats(one.turn.map((row) => row.cleanupMs));
            const cancel = stats(one.cancel.map((row) => row.cancelMs));
            const fmt = (value) => `${value.median}/${value.min}/${value.max}`;
            console.log([arm.name, fmt(ready), fmt(rss), fmt(pss), procs.median, fmt(normal), fmt(cancel)].join("\t"));
        }
        console.log("");
        for (const arm of arms) {
            const checks = results[arm.name].checks;
            const forced = checks["forced-cancel"].forcedCancelMs;
            console.log(
                `${arm.name} checks: peer-eof=${checks["peer-eof"].exitCode}, spawn-fail=${checks["spawn-fail"].exitCode}, forced-cancel=${forced.toFixed(1)}ms ok`,
            );
        }
        console.log(`supervisor status probes: ${JSON.stringify(probes)}`);
        console.log(`artifacts: ${JSON.stringify(packaging)}`);
    }
} finally {
    if (buildDir !== undefined) rmSync(buildDir, { recursive: true, force: true });
}
