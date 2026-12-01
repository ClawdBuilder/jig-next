// Opens the workbench in the person's browser with the platform's own opener and never a shell: `open` on macOS,
// `xdg-open` on Linux, `cmd.exe /c start "" <url>` on Windows and from WSL. The opener is looked for only in absolute
// `PATH` folders outside the folders an agent works in, so an agent cannot plant one. The address carries a one-time
// token, which is why only a plain address is ever passed on. The same design as the review connector's opener, which
// this package does not import.
import { spawn as nodeSpawn } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

export interface OpenerOptions {
    platform?: NodeJS.Platform;
    spawn?: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
    env?: NodeJS.ProcessEnv;
    /** Folders the agent works in: no opener is looked for there. */
    agentFolders?: readonly string[];
    /** True on Windows Subsystem for Linux, where the browser is the Windows one. Default: worked out. */
    wsl?: boolean;
    settleMs?: number;
}

const SETTLE_MS = 2000;
/** What an address may hold: nothing that `cmd` reads as its own (no `&`, `^`, `%` or quote), and no spaces. */
const PLAIN_ADDRESS = /^https?:\/\/[A-Za-z0-9._~:/?#=-]+$/;

function isWsl(env: NodeJS.ProcessEnv): boolean {
    if (env.WSL_DISTRO_NAME !== undefined || env.WSL_INTEROP !== undefined) return true;
    try {
        return /microsoft/i.test(readFileSync("/proc/sys/kernel/osrelease", "utf8"));
    } catch {
        return false;
    }
}

/** The opener's program and arguments. `start`'s first quoted argument is a window title, so an empty one comes first. */
export function browserCommand(
    url: string,
    platform: NodeJS.Platform,
    wsl = false,
): { command: string; args: string[] } {
    if (platform === "darwin") return { command: "open", args: [url] };
    if (platform === "win32") return { command: "cmd", args: ["/c", "start", "", url] };
    if (wsl) return { command: "cmd.exe", args: ["/c", "start", "", url] };
    return { command: "xdg-open", args: [url] };
}

function realOf(folder: string): string {
    try {
        return realpathSync(folder);
    } catch {
        return path.resolve(folder);
    }
}

/** The entries of `PATH` that are absolute and outside every folder the agent works in. */
export function safeSearchPath(value: string | undefined, agentFolders: readonly string[] = []): string {
    const writable = agentFolders.map(realOf).filter((folder) => folder !== path.parse(folder).root);
    return (value ?? "")
        .split(path.delimiter)
        .filter((entry) => {
            if (!path.isAbsolute(entry)) return false;
            const real = realOf(entry);
            return !writable.some((folder) => real === folder || real.startsWith(folder + path.sep));
        })
        .join(path.delimiter);
}

/** True when the opener took the page: it ended well, or was still running after a moment. */
export function openBrowserUrl(url: string, options: OpenerOptions = {}): Promise<boolean> {
    if (!PLAIN_ADDRESS.test(url)) return Promise.resolve(false);
    const platform = options.platform ?? process.platform;
    const env = options.env ?? process.env;
    const wsl = options.wsl ?? (platform === "linux" && isWsl(env));
    const { command, args } = browserCommand(url, platform, wsl);
    // Windows looks for a program in the starting folder first, so the opener starts in a system folder; cmd.exe from WSL
    // warns about a Linux folder, so it starts on the Windows drive.
    let cwd = "/";
    if (platform === "win32") cwd = env.SystemRoot ?? "C:\\Windows";
    else if (wsl && existsSync("/mnt/c")) cwd = "/mnt/c";
    return new Promise<boolean>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const done = (opened: boolean): void => {
            if (timer !== undefined) clearTimeout(timer);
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
            timer.unref();
            child.unref();
        } catch {
            done(false);
        }
    });
}
