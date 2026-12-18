// Finding Claude Code on this machine: its folder and the version of the `claude` program.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute } from "node:path";
import type { AgentInstallation } from "@clawdbuilder/jig-protocol";
import { claudeConfigDir } from "./protected.ts";

/** Runs a program without a shell and gives its standard output. Rejects when it cannot run or fails. */
export type ProgramRunner = (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => Promise<string>;

/** A relative entry of `PATH` would let the folder one happens to be in supply the program. */
export const runProgram: ProgramRunner = (file, args, env) => {
    const path = (env.PATH ?? "").split(delimiter).filter((entry) => isAbsolute(entry));
    const options = { env: { ...env, PATH: path.join(delimiter) }, timeout: 10_000 };
    return new Promise((done, failed) => {
        execFile(file, [...args], options, (error, stdout) => (error === null ? done(String(stdout)) : failed(error)));
    });
};

export const homeOf = (env: NodeJS.ProcessEnv): string => env.HOME || homedir();

/** Undefined when there is neither a `claude` program nor a Claude Code folder. */
export async function detectClaudeCode(
    env: NodeJS.ProcessEnv,
    run: ProgramRunner,
    home: string = homeOf(env),
    profileDir?: string,
): Promise<AgentInstallation | undefined> {
    const configDir = profileDir ?? claudeConfigDir(env, home);
    let version: string | undefined;
    let found = false;
    try {
        version = /\d+\.\d+\.\d+/.exec(await run("claude", ["--version"], env))?.[0];
        found = true;
    } catch {
        // No program on PATH, or one that does not answer.
    }
    if (!found && !existsSync(configDir)) return undefined;
    return {
        agent: "claude-code",
        ...(version === undefined ? {} : { version }),
        configDir,
        ...(found ? {} : { detail: "the folder is there, but the claude program did not answer" }),
    };
}
