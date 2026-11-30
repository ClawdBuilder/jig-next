// Which program runs, and with what environment. A program name has to mean the program the user installed, not one the
// agent planted, and a child gets a short allow-list of variables, not the caller's whole environment.
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { RunOptions } from "@clawdbuilder/jig-protocol";

/** Asks the sandbox (when there is one) whether the agent's shell can write a place. Passed in by the runtime. */
export interface ExecGuard {
    /** True when a command in the sandbox can write this real path. */
    writable(real: string): boolean;
}

/** What a program run needs from the host. What is left out takes this process's own. */
export interface ExecContext {
    /** The environment the allowed variables, and `PATH`, come from. Default: this process's. */
    env?: NodeJS.ProcessEnv;
    /** The agent's working folder: it can write there, so a program there is refused. */
    cwd?: string;
    /** The sandbox, when there is one. */
    guard?: ExecGuard;
    /** Hides a token attached to one call from every result. A call with a credential needs it. */
    registerCredential?: (value: string) => void;
}

/** A call that could not run, or whose outcome is not a normal exit: the program is missing, it was aborted, or the
 *  repository's own configuration was refused. A program that ran and failed is a `RunResult` with its exit code. */
export class ExecError extends Error {}

/**
 * Put before the subcommand of every git call. They switch off what a repository could make git execute:
 * - `core.fsmonitor`: a command that git runs on status, diff and checkout;
 * - `core.hooksPath`: hooks planted in `.git/hooks` run with the user's credentials; `/dev/null` has none. Hooks a
 *   team keeps on purpose (husky, git-lfs) do not run either.
 */
export const GIT_FIXED_FLAGS: readonly string[] = [
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "color.ui=false",
];

// ---- the environment ------------------------------------------------------------------------------------------------

/** What every program inherits from the caller's environment. Nothing else is passed on: not tokens, not cloud credentials. */
export const BASE_ENV = [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TZ",
    "TMPDIR",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
    "XDG_RUNTIME_DIR",
];

/** What git also inherits: the user's own ssh agent and ssh command, so a push signs in the way the user set up. */
export const GIT_ENV = [
    "SSH_AUTH_SOCK",
    "GIT_SSH",
    "GIT_SSH_COMMAND",
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_SYSTEM",
    "GIT_CONFIG_NOSYSTEM",
    "DBUS_SESSION_BUS_ADDRESS",
];

/** Set for every git call. The values keep git from waiting for a person or running a pager, and a repository-local
 *  remote URL cannot pick a transport that runs commands (`ext::`). */
export const GIT_FIXED_ENV: Readonly<Record<string, string>> = {
    GIT_TERMINAL_PROMPT: "0",
    GIT_PAGER: "cat",
    PAGER: "cat",
    GIT_EDITOR: "true",
    GCM_INTERACTIVE: "never",
    NO_COLOR: "1",
    LC_ALL: "C",
    GIT_ALLOW_PROTOCOL: "file:git:https:ssh",
};

/** Set for `gh` as well: no prompts, no update notice, no pager. */
export const GH_FIXED_ENV: Readonly<Record<string, string>> = {
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_PAGER: "cat",
};

/**
 * Set for `glab` as well: no prompts, no update notice, no usage data, no colour, no pager, no hyperlinks, no editor. glab
 * starts git in its folder, so it gets git's fixed environment too.
 */
export const GLAB_FIXED_ENV: Readonly<Record<string, string>> = {
    GLAB_NO_PROMPT: "1",
    GLAB_CHECK_UPDATE: "false",
    GLAB_SEND_TELEMETRY: "false",
    GLAB_NOTIFY_SKILL_UPDATES: "false",
    GLAB_SHOW_WHATS_NEW: "false",
    GLAB_COLOR: "never",
    GLAB_PAGER: "cat",
    GLAB_DISPLAY_HYPERLINKS: "false",
};

/** Folders the agent's own shell can write to: this process's folder, the agent's workspace and the call's own. */
export function writableFolders(cwd: string | undefined, context: ExecContext): string[] {
    const folders: string[] = [];
    for (const folder of [safeCwd(), context.cwd, cwd]) {
        if (folder === undefined) continue;
        const real = realPath(folder);
        if (real !== path.parse(real).root) folders.push(real);
    }
    return folders;
}

function safeCwd(): string | undefined {
    try {
        return process.cwd();
    } catch {
        return undefined;
    }
}

function realPath(folder: string): string {
    try {
        return realpathSync(folder);
    } catch {
        return path.resolve(folder);
    }
}

function isInside(folder: string, parents: readonly string[], guard?: ExecGuard): boolean {
    const real = realPath(folder);
    return (
        parents.some((parent) => real === parent || real.startsWith(parent + path.sep)) ||
        guard?.writable(real) === true
    );
}

/** PATH without relative entries and without folders the agent can write to. A `git` or `ssh` planted in such a
 *  folder would otherwise run the next time git starts one. */
function safePath(value: string | undefined, writable: readonly string[], guard?: ExecGuard): string {
    return (value ?? "")
        .split(path.delimiter)
        .filter((entry) => path.isAbsolute(entry) && !isInside(entry, writable, guard))
        .join(path.delimiter);
}

export function childEnv(
    options: RunOptions,
    extraNames: readonly string[],
    fixed: Readonly<Record<string, string>>,
    context: ExecContext,
): NodeJS.ProcessEnv {
    const source = context.env ?? process.env;
    const env: NodeJS.ProcessEnv = {};
    for (const name of [...BASE_ENV, ...extraNames]) {
        const value = source[name];
        if (value !== undefined) env[name] = value;
    }
    env.PATH = safePath(env.PATH, writableFolders(options.cwd, context), context.guard);
    // The caller's own variables come last: a tool passing credentials is trusted code, and the agent's shell
    // cannot reach this process's environment.
    return { ...env, ...fixed, ...options.env };
}

// ---- which program runs ---------------------------------------------------------------------------------------------

function isExecutableFile(file: string): boolean {
    try {
        if (!statSync(file).isFile()) return false;
        accessSync(file, constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

/** An absolute path to run for `file`: a name is looked up in the safe part of PATH, an absolute path is kept. Throws
 *  `ExecError` when the program is missing or only in a folder the agent can write to. With a sandbox registered, a
 *  folder counts as one the agent can write when the sandbox lets `bash` write there, and an absolute path is checked
 *  too: a program that bash can replace is not one to run with your credentials. */
export function resolveProgram(file: string, cwd?: string, context: ExecContext = {}): string {
    const { guard } = context;
    if (path.isAbsolute(file)) {
        if (guard?.writable(realPath(file)) === true) {
            throw new ExecError(
                `${file} is in a place the sandbox lets bash write, so a program there could have been planted`,
            );
        }
        return file;
    }
    if (file.includes("/") || file.includes("\\"))
        throw new ExecError(`give a program name or an absolute path, not ${file}`);
    const writable = writableFolders(cwd, context);
    const wanted = ((context.env ?? process.env).PATH ?? "")
        .split(path.delimiter)
        .filter((entry) => path.isAbsolute(entry));
    let rejected: string | undefined;
    for (const entry of wanted) {
        const candidate = path.join(entry, file);
        if (!isExecutableFile(candidate)) continue;
        // The program itself may be a link into a writable place, so its own real path is looked at as well.
        if (!isInside(entry, writable, guard) && guard?.writable(realPath(candidate)) !== true) return candidate;
        rejected ??= entry;
    }
    if (rejected !== undefined) {
        throw new ExecError(
            `${file} is on PATH only in ${rejected}, a folder the agent can write to: install it in a system folder`,
        );
    }
    throw new ExecError(`${file} is not installed or not on PATH`);
}
