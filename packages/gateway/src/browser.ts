// Opens a page in the person's browser, with the platform's own opener and without a shell where there is a way.
//
// The address of a preview page is a capability: whoever has it can answer the question. It goes to the opener and nowhere
// else, never into a result or a log, and the opener is never one found in a folder the agent can write to. The opener's
// arguments can still be read by other programs of the same user while it runs.
import { spawn as nodeSpawn } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { safeSearchPath } from "./safe-path.ts";

export interface OpenerOptions {
    platform?: NodeJS.Platform;
    spawn?: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
    /** The opener's environment, before its `PATH` is made safe. Default: this process's. */
    env?: NodeJS.ProcessEnv;
    /** Folders the agent works in: no opener is looked for there. */
    agentFolders?: readonly string[];
    /** How long to wait for an opener to fail before it counts as having opened the page. */
    settleMs?: number;
}

const SETTLE_MS = 2000;
/** What an address may hold: nothing that `cmd` reads as its own, and no spaces. */
const PLAIN_ADDRESS = /^https?:\/\/[A-Za-z0-9._~:/?#=-]+$/;

export function browserCommand(url: string, platform: NodeJS.Platform): { command: string; args: string[] } {
    if (platform === "darwin") return { command: "open", args: [url] };
    // `start` is part of cmd; its first quoted argument is a window title, so an empty one comes first.
    if (platform === "win32") return { command: "cmd", args: ["/c", "start", "", url] };
    return { command: "xdg-open", args: [url] };
}

/** True when the opener took the page: it ended well, or was still running after a moment. */
export function openBrowserUrl(url: string, options: OpenerOptions = {}): Promise<boolean> {
    if (!PLAIN_ADDRESS.test(url)) return Promise.resolve(false);
    const platform = options.platform ?? process.platform;
    const { command, args } = browserCommand(url, platform);
    const env = options.env ?? process.env;
    // Windows looks for a program in the starting folder first, so the opener starts in a system folder.
    const cwd = platform === "win32" ? (env.SystemRoot ?? "C:\\Windows") : "/";
    return new Promise<boolean>((resolve) => {
        let timer: NodeJS.Timeout | undefined;
        const done = (opened: boolean): void => {
            clearTimeout(timer);
            resolve(opened);
        };
        try {
            const child = (options.spawn ?? nodeSpawn)(command, args, {
                cwd,
                env: { ...env, PATH: safeSearchPath(env.PATH, options.agentFolders) },
                detached: true,
                stdio: "ignore",
                shell: false,
            });
            child.once("error", () => done(false));
            child.once("exit", (code) => done(code === 0));
            timer = setTimeout(() => done(true), options.settleMs ?? SETTLE_MS);
            child.unref();
        } catch {
            done(false);
        }
    });
}
