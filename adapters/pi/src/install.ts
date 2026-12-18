// Finding Pi on this machine: its agent folder and the version of the `pi` program. Pi itself is never loaded.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute } from "node:path";
import type { AgentInstallation } from "@clawdbuilder/jig-protocol";
import { piAgentDir } from "./paths.ts";

export const PI_AGENT_NAME = "pi";
/** The oldest Pi that Jig for Pi runs with: the first with `sourceInfo` on every tool, `structuredContent` in
 *  `tool_result` and `parentToolCallId` on calls a `codemode` script makes. */
export const MINIMUM_PI = "1.7.0";

/** Runs a program without a shell and gives its standard output. Rejects when it cannot run or fails. */
export type PiProgramRunner = (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => Promise<string>;

const TIMEOUT_MS = 5_000;

/** A relative entry of `PATH` would let the folder one happens to be in supply the program. Its input is closed and it
 *  is killed when its time is up, so that a program waiting for something cannot hold the command. */
export const runProgram: PiProgramRunner = (file, args, env) => {
    const path = (env.PATH ?? "").split(delimiter).filter((entry) => isAbsolute(entry));
    const options = {
        env: { ...env, PATH: path.join(delimiter) },
        timeout: TIMEOUT_MS,
        killSignal: "SIGKILL",
    } as const;
    return new Promise((done, failed) => {
        const child = execFile(file, [...args], options, (error, stdout) =>
            error === null ? done(String(stdout)) : failed(error),
        );
        child.stdin?.end();
    });
};

export const homeOf = (env: NodeJS.ProcessEnv): string => env.HOME || homedir();

const VERSION = /\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?/;

function partsOf(version: string): { numbers: number[]; pre: string[] } {
    const [core = "", ...rest] = version.split("+")[0]?.split("-") ?? [];
    const pre = rest.join("-");
    return { numbers: core.split(".").map(Number), pre: pre === "" ? [] : pre.split(".") };
}

function comparePre(left: string | undefined, right: string | undefined): number {
    if (left === right) return 0;
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (/^\d+$/.test(left) && /^\d+$/.test(right)) return Math.sign(Number(left) - Number(right));
    return left < right ? -1 : 1;
}

/** Compares two semantic versions: negative when `a` is lower, 0 when equal, positive when higher. */
export function compareVersions(a: string, b: string): number {
    const [left, right] = [partsOf(a), partsOf(b)];
    for (const index of [0, 1, 2]) {
        const difference = (left.numbers[index] ?? 0) - (right.numbers[index] ?? 0);
        if (difference !== 0) return Math.sign(difference);
    }
    // A prerelease is below the release it belongs to.
    if (left.pre.length === 0 || right.pre.length === 0) return Math.sign(right.pre.length - left.pre.length);
    for (let index = 0; index < Math.max(left.pre.length, right.pre.length); index++) {
        const difference = comparePre(left.pre[index], right.pre[index]);
        if (difference !== 0) return difference;
    }
    return 0;
}

/** Whether `version` is at least `minimum`. A version that is not known does not meet it. */
export function meetsMinimum(version: string | undefined, minimum: string = MINIMUM_PI): boolean {
    return version !== undefined && VERSION.test(version) && compareVersions(version, minimum) >= 0;
}

export interface PiFinding {
    /** Whether the `pi` program answered. */
    program: boolean;
    folder: boolean;
    configDir: string;
    version: string | undefined;
}

export async function findPi(
    env: NodeJS.ProcessEnv,
    run: PiProgramRunner,
    home: string,
    profileDir?: string,
): Promise<PiFinding> {
    const configDir = profileDir ?? piAgentDir(env, home);
    const folder = existsSync(configDir);
    try {
        const version = VERSION.exec(await run("pi", ["--version"], env))?.[0];
        return { program: true, folder, configDir, version };
    } catch {
        // No program on PATH, or one that does not answer.
        return { program: false, folder, configDir, version: undefined };
    }
}

/** Undefined when there is neither a `pi` program nor an agent folder. */
export async function detectPi(
    env: NodeJS.ProcessEnv,
    run: PiProgramRunner = runProgram,
    home: string = homeOf(env),
    profileDir?: string,
): Promise<AgentInstallation | undefined> {
    const { program, folder, configDir, version } = await findPi(env, run, home, profileDir);
    if (!program && !folder) return undefined;
    return {
        agent: PI_AGENT_NAME,
        ...(version === undefined ? {} : { version }),
        configDir,
        ...(program ? {} : { detail: "the folder is there, but the pi program did not answer" }),
    };
}
