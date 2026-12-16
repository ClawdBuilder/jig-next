// A daemon of the test's own with the real Claude Code launcher, the fake `claude` named in jig.json, a Jig-ready profile and a
// git checkout, for the tests of `jig work`, `jig runs` and the workbench's runs. Nothing here starts a real Claude Code.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { after } from "node:test";
import { createClaudeCodeLauncher } from "@clawdbuilder/jig-claude-code";
import { startDaemon } from "@clawdbuilder/jig-daemon";
import type { RunningDaemon, UiModule } from "@clawdbuilder/jig-daemon";
import { readRunRecord, readRunRecords } from "@clawdbuilder/jig-daemon/runs-files";
import type { RunRecord } from "@clawdbuilder/jig-protocol";
import { installFakeClaude, installNodeShim, jigProfile } from "../../../adapters/claude-code/test/launcher-support.ts";
import { CLI_VERSION } from "../src/version.ts";
import { machine } from "./support.ts";
import type { Machine, RunOptions } from "./support.ts";

const daemons: RunningDaemon[] = [];
const stateDirs: string[] = [];
after(async () => {
    for (const daemon of daemons.splice(0)) await daemon.stop().catch(() => {});
    for (const dir of stateDirs) {
        for (const record of readRunRecords(dir)) {
            if (record.process === undefined || record.endedAt !== undefined) continue;
            try {
                process.kill(-record.process.pid, "SIGKILL");
            } catch {
                // Gone.
            }
        }
    }
});

export const git = (args: string[], cwd: string): void => {
    const done = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(done.status, 0, `git ${args.join(" ")}: ${done.stderr}`);
};

/** A git checkout with one commit, under the machine's folder. */
export function checkout(m: Machine, name: string): string {
    const dir = path.join(m.root, name);
    mkdirSync(dir, { recursive: true });
    git(["init", "-q", "-b", "main"], dir);
    git(
        ["-c", "user.name=Example", "-c", "user.email=dev@example.com", "commit", "-q", "--allow-empty", "-m", "start"],
        dir,
    );
    return realpathSync(dir);
}

const fakeUi = {
    openBrowserUrl: async () => false,
    startUi: async () => ({
        url: "http://localhost:4321/#t=first",
        origin: "http://localhost:4321",
        port: 4321,
        opened: Promise.resolve(false),
        bootUrl: () => "http://localhost:4321/#t=boot",
        listeners: () => 0,
        polling: () => false,
        close: async () => {},
    }),
} as unknown as UiModule;

export interface Bench {
    m: Machine;
    repo: string;
    claude: string;
    /** Runs the CLI with the real clock: the daemon's records carry it. */
    run(argv: string[], options?: RunOptions): ReturnType<Machine["run"]>;
}

export interface BenchOptions {
    mode?: string;
    streamCapMiB?: number;
    change?: (s: Record<string, any>) => void;
    /** Names the Claude Code profile in jig.json, as the workbench needs: it never reads `CLAUDE_CONFIG_DIR`. */
    profileInSettings?: boolean;
}

export async function bench(options: BenchOptions = {}): Promise<Bench> {
    const m = machine();
    stateDirs.push(m.stateDir);
    const claude = installFakeClaude(m.root);
    m.env.PATH = [installNodeShim(m.root), "/usr/bin", "/bin"].join(":");
    m.env.JIG_CONFIG_DIR = m.configDir;
    m.settings({
        agents: {
            "claude-code": {
                command: claude,
                ...(options.profileInSettings === true ? { configDir: m.claudeDir } : {}),
            },
        },
    });
    jigProfile({
        profile: m.claudeDir,
        home: m.home,
        configDir: m.configDir,
        stateDir: m.stateDir,
        mode: options.mode ?? "complete",
        ...(options.change === undefined ? {} : { change: options.change }),
    });
    const daemon = await startDaemon({
        stateDir: m.stateDir,
        configDir: m.configDir,
        cliVersion: CLI_VERSION,
        settings: {
            maintenance: { spillDays: 14 },
            runs: { maxConcurrent: 8, streamCapMiB: options.streamCapMiB ?? 512, streamDays: 14 },
        },
        loadUi: async () => fakeUi,
        source: () => ({}) as never,
        launchers: {
            "claude-code": createClaudeCodeLauncher({
                configDir: m.configDir,
                stateDir: m.stateDir,
                home: m.home,
                managedDir: null,
            }),
        },
        runHost: {
            env: m.env,
            home: m.home,
            startCwd: m.cwd,
            tickMs: 25,
            watchMs: 50,
            stopGraceMs: 500,
            startTimeoutMs: 2000,
        },
    });
    daemons.push(daemon);
    const repo = checkout(m, "repo");
    return { m, repo, claude, run: (argv, over = {}) => m.run(argv, { now: () => new Date(), ...over }) };
}

/** The record of a run once it has ended; fails the test after 15 s. */
export async function ended(m: Machine, runId: string): Promise<RunRecord> {
    const end = Date.now() + 15_000;
    for (;;) {
        const record = readRunRecord(m.stateDir, runId);
        if (record?.endedAt !== undefined) return record;
        if (Date.now() > end) throw new Error(`run ${runId} did not end: ${record?.status}`);
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
}
