// What the watch tests share: a runner over the fake watch program, with a clock the test moves, and a look at what that
// program was asked.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after } from "node:test";
import type { WatchRecord } from "@clawdbuilder/jig-protocol";
import { DEFAULT_WATCH_SETTINGS } from "../src/config.ts";
import type { WatchSettings } from "../src/config.ts";
import { WatchChild } from "../src/watch-child.ts";
import type { WatchChildTuning } from "../src/watch-child.ts";
import type { WatchNoticeKind } from "../src/watch-record.ts";
import { WatchRunner } from "../src/watch-runner.ts";
import type { WatchRunnerTuning } from "../src/watch-runner.ts";
import { WatchStore } from "../src/watch-store.ts";
import { readWatchRecord } from "../src/watches-files.ts";
import { stateFolder } from "./support.ts";

export const FAKE_CHILD = path.join(import.meta.dirname, "fixtures", "fake-watch-child.mjs");
export const CONFIG_DIR = "/home/dev/.config/jig";
const MINUTE = 60_000;

const benches: Bench[] = [];
after(async () => {
    for (const bench of benches.splice(0)) await bench.runner.close();
});

export interface BenchOptions {
    stateDir?: string;
    settings?: Partial<WatchSettings>;
    runner?: Partial<WatchRunnerTuning>;
    child?: Partial<WatchChildTuning>;
    /** What `fake-watch.json` says. */
    setup?: Record<string, unknown>;
    entry?: string | null;
    env?: NodeJS.ProcessEnv;
}

export interface Bench {
    stateDir: string;
    runner: WatchRunner;
    child: WatchChild;
    logs: string[];
    notices: Array<{ kind: WatchNoticeKind; record: WatchRecord }>;
    /** Moves the runner's clock. */
    pass(minutes: number): void;
    record(id: string): WatchRecord | undefined;
    /** Starts a watch that goes through these steps. Its id. */
    start(steps: string[], over?: Record<string, unknown>): Promise<string>;
    /** The lines the fake program wrote of what it was asked. */
    asked(): string[];
    setup(value: Record<string, unknown>): void;
}

export function bench(options: BenchOptions = {}): Bench {
    const stateDir = options.stateDir ?? stateFolder();
    const folder = path.join(stateDir, "daemon");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const logs: string[] = [];
    const notices: Array<{ kind: WatchNoticeKind; record: WatchRecord }> = [];
    let offset = 0;
    const log = (message: string): void => void logs.push(message);
    const child = new WatchChild({
        entry: options.entry === null ? undefined : (options.entry ?? FAKE_CHILD),
        stateDir,
        configDir: CONFIG_DIR,
        env: options.env ?? { PATH: "/usr/bin:/bin", HOME: "/home/dev" },
        startCwd: "/nowhere",
        log,
        wanted: () => runner.hasOpen(),
        tuning: { backoffMs: 5, maxBackoffMs: 20, stopMs: 1000, maxFailures: 50, ...options.child },
    });
    const runner = new WatchRunner({
        store: new WatchStore(stateDir),
        child,
        settings: { ...DEFAULT_WATCH_SETTINGS, ...options.settings },
        log,
        now: () => new Date(Date.now() + offset),
        tuning: { minPollMs: 5, tickMs: 20, graceMs: 300, ...options.runner },
        onNotice: (kind, record) => void notices.push({ kind, record }),
    });
    const setup = (value: Record<string, unknown>): void =>
        writeFileSync(path.join(folder, "fake-watch.json"), JSON.stringify(value));
    if (options.setup !== undefined) setup(options.setup);
    const made: Bench = {
        stateDir,
        runner,
        child,
        logs,
        notices,
        pass: (minutes) => {
            offset += minutes * MINUTE;
        },
        record: (id) => readWatchRecord(stateDir, id),
        start: async (steps, over = {}) => (await runner.start({ kind: "fake", spec: { steps }, ...over })).id,
        asked: () => {
            const file = path.join(folder, "fake-watch.log");
            return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
        },
        setup,
    };
    benches.push(made);
    return made;
}

/** Waits until a check gives a value, for up to 10 s. */
export async function until<T>(what: string, check: () => T | undefined | false): Promise<T> {
    const end = Date.now() + 10_000;
    for (;;) {
        const value = check();
        if (value !== undefined && value !== false) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

export const inStatus = (one: Bench, id: string, status: WatchRecord["status"]): Promise<WatchRecord> =>
    until(`watch ${id} to be ${status}: ${JSON.stringify(one.record(id))}`, () => {
        const record = one.record(id);
        return record?.status === status ? record : undefined;
    });

/** The code a refused request carries. */
export async function refused(work: () => unknown): Promise<string> {
    try {
        await work();
    } catch (error) {
        return (error as { code?: string }).code ?? (error as Error).message;
    }
    return "not refused";
}
