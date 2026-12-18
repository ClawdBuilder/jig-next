// Finding OpenCode on this machine: its config folder and the version of the `opencode` program. OpenCode itself is
// never loaded.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute } from "node:path";
import type { AgentInstallation } from "@clawdbuilder/jig-protocol";
import { opencodeConfigDir } from "./paths.ts";

export const OPENCODE_AGENT_NAME = "opencode";
/** The oldest OpenCode that Jig for OpenCode runs with: the first v2 whose plugins have `tool.hook` before and after a
 *  call, `permission.hook("evaluate")`, `shell.hook("create.before")`, `mcp.transform` and MCP form elicitation. */
export const MINIMUM_OPENCODE = "2.0.27";

/** Runs a program without a shell and gives its standard output. Rejects when it cannot run or fails. */
export type OpenCodeProgramRunner = (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => Promise<string>;

const TIMEOUT_MS = 5_000;

/** A relative entry of `PATH` would let the folder one happens to be in supply the program. Its input is closed and it
 *  is killed when its time is up, so that a program waiting for something cannot hold the command. */
export const runProgram: OpenCodeProgramRunner = (file, args, env) => {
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
export function meetsMinimum(version: string | undefined, minimum: string = MINIMUM_OPENCODE): boolean {
    return version !== undefined && VERSION.test(version) && compareVersions(version, minimum) >= 0;
}

export interface OpenCodeFinding {
    /** Whether the `opencode` program answered. */
    program: boolean;
    folder: boolean;
    configDir: string;
    version: string | undefined;
}

/** `opencode --version` says `opencode v2.0.27`, or only the number. */
export async function findOpenCode(
    env: NodeJS.ProcessEnv,
    run: OpenCodeProgramRunner,
    home: string,
    profileDir?: string,
): Promise<OpenCodeFinding> {
    const configDir = profileDir ?? opencodeConfigDir(env, home);
    const folder = existsSync(configDir);
    try {
        const version = VERSION.exec(await run("opencode", ["--version"], env))?.[0];
        return { program: true, folder, configDir, version };
    } catch {
        // No program on PATH, or one that does not answer.
        return { program: false, folder, configDir, version: undefined };
    }
}

/** Undefined when there is neither an `opencode` program nor a config folder. */
export async function detectOpenCode(
    env: NodeJS.ProcessEnv,
    run: OpenCodeProgramRunner = runProgram,
    home: string = homeOf(env),
    profileDir?: string,
): Promise<AgentInstallation | undefined> {
    const { program, folder, configDir, version } = await findOpenCode(env, run, home, profileDir);
    if (!program && !folder) return undefined;
    return {
        agent: OPENCODE_AGENT_NAME,
        ...(version === undefined ? {} : { version }),
        configDir,
        ...(program ? {} : { detail: "the folder is there, but the opencode program did not answer" }),
    };
}
