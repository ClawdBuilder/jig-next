// What the daemon's tests share: a short state folder of their own (a Unix socket's path must stay short), processes that
// are alive or gone, and a stand-in for the workbench package that records what it was asked.
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import type { UiModule } from "../src/index.ts";

const folders: string[] = [];
const children: ChildProcess[] = [];
after(() => {
    for (const child of children.splice(0)) child.kill("SIGKILL");
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A new state folder, `<tmp>/jd-XXXXXX/state`. */
export function stateFolder(): string {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jd-")));
    folders.push(root);
    return path.join(root, "state");
}

/** The pid of a process that has ended. */
export function deadPid(): number {
    const ended = spawnSync(process.execPath, ["-e", ""]);
    if (ended.pid === undefined) throw new Error("no process was started");
    return ended.pid;
}

/** A live process that is not a daemon, killed when the tests end. */
export function sleeper(): ChildProcess & { pid: number } {
    const child = spawn("sleep", ["60"], { stdio: "ignore" });
    children.push(child);
    return child as ChildProcess & { pid: number };
}

export interface FakeUi {
    module: UiModule;
    /** The options `startUi` was given. */
    started: Record<string, unknown>[];
    opened: string[];
    closes: () => number;
    boots: () => number;
}

/** A workbench that listens nowhere: its origin names the port it was asked for, or 4321. */
export function fakeUi(options: { fail?: NodeJS.ErrnoException; opens?: boolean } = {}): FakeUi {
    const started: Record<string, unknown>[] = [];
    const opened: string[] = [];
    let closes = 0;
    let boots = 0;
    const module = {
        openBrowserUrl: async (url: string) => {
            opened.push(url);
            return options.opens ?? true;
        },
        startUi: async (given: Record<string, unknown>) => {
            started.push(given);
            if (options.fail !== undefined) throw options.fail;
            const port = typeof given.port === "number" && given.port !== 0 ? given.port : 4321;
            const origin = `http://localhost:${port}`;
            return {
                url: `${origin}/#t=first`,
                origin,
                port,
                opened: Promise.resolve(false),
                bootUrl: () => `${origin}/#t=boot${++boots}`,
                listeners: () => 2,
                polling: () => false,
                close: async () => {
                    closes++;
                },
            };
        },
    };
    return {
        module: module as unknown as UiModule,
        started,
        opened,
        closes: () => closes,
        boots: () => boots,
    };
}
