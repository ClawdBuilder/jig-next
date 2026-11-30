// Running programs for tools: from an argument list, never a shell, with a timeout, an output cap and a minimal
// environment. Git gets extra care, because it runs in repositories the agent's shell can write to.
//
// Why so careful: these programs run outside the sandbox, with the user's credentials. Anything in a repository that git
// would execute (a hook, a `core.fsmonitor` command, a configured ssh command) has to be switched off or refused first
// (git-config-guard.ts), and a program name has to mean the program the user installed (exec-resolve.ts).
import type { ProgramCredential, RunOptions, RunResult } from "@clawdbuilder/jig-protocol";
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { collector } from "./exec-output.ts";
import {
    childEnv,
    ExecError,
    GH_FIXED_ENV,
    GIT_ENV,
    GIT_FIXED_ENV,
    GIT_FIXED_FLAGS,
    GLAB_FIXED_ENV,
    resolveProgram,
} from "./exec-resolve.ts";
import type { ExecContext } from "./exec-resolve.ts";
import { gitConfigRefusal } from "./git-config-guard.ts";

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
/** The exit code reported when a program was stopped for taking too long, as `timeout(1)` does. */
export const TIMEOUT_CODE = 124;

// ---- running ------------------------------------------------------------------------------------------------------------

type Child = ChildProcessByStdio<Writable, Readable, Readable>;

// Children still running. Each leads a session of its own (see below), so a host that quits no longer reaches them by
// itself: at exit their whole process groups are killed.
const running = new Set<Child>();
let exitHookInstalled = false;

function killGroup(child: Child): void {
    try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
    } catch {
        try {
            child.kill("SIGKILL");
        } catch {
            // Already gone.
        }
    }
}

function track(child: Child): void {
    if (!exitHookInstalled) {
        exitHookInstalled = true;
        process.on("exit", () => {
            for (const live of running) killGroup(live);
        });
    }
    running.add(child);
}

/** A name for messages: the program and, for git, its subcommand. Never the arguments, which can hold secrets. */
function label(file: string, args: readonly string[]): string {
    const name = path.basename(file);
    if (name !== "git") return name;
    const subcommand = gitSubcommand(args);
    return subcommand === undefined ? name : `git ${subcommand}`;
}

/** The git subcommand of an argument list: the first word that is neither a flag nor the value of `-c` or `-C`. */
function gitSubcommand(args: readonly string[]): string | undefined {
    for (let index = 0; index < args.length; index++) {
        const arg = args[index] as string;
        if (arg === "-c" || arg === "-C") index++;
        else if (!arg.startsWith("-")) return arg;
    }
    return undefined;
}

async function spawnProgram(
    file: string,
    args: readonly string[],
    options: RunOptions,
    env: NodeJS.ProcessEnv,
    context: ExecContext,
): Promise<RunResult> {
    const what = label(file, args);
    const program = resolveProgram(file, options.cwd, context);
    if (options.signal?.aborted) throw new ExecError(`${what} was aborted`);
    const limit = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    return new Promise((resolve, reject) => {
        let child: Child;
        try {
            // `detached` gives the child a session of its own: it has no controlling terminal, so ssh or gpg cannot
            // prompt on the host's screen, and its whole group (git's helpers, ssh) can be killed on a timeout.
            child = spawn(program, [...args], {
                cwd: options.cwd,
                env,
                detached: true,
                windowsHide: true,
                stdio: ["pipe", "pipe", "pipe"],
            });
        } catch (error) {
            reject(new ExecError(`${what} could not start: ${(error as Error).message}`));
            return;
        }
        track(child);

        const keep = options.keep ?? "head";
        const stdout = collector(limit, keep);
        const stderr = collector(limit, keep);
        let stop: "timeout" | "aborted" | undefined;
        let settled = false;
        let timer: NodeJS.Timeout | undefined;
        let onAbort: (() => void) | undefined;

        const finish = (settle: () => void): void => {
            if (settled) return;
            settled = true;
            if (timer !== undefined) clearTimeout(timer);
            if (onAbort !== undefined) options.signal?.removeEventListener("abort", onAbort);
            running.delete(child);
            settle();
        };
        const kill = (why: "timeout" | "aborted"): void => {
            stop ??= why;
            killGroup(child);
            // A grandchild may hold the pipes open after the kill; stop waiting for them.
            child.stdout.destroy();
            child.stderr.destroy();
        };

        child.stdout.on("data", (chunk: Buffer) => stdout.add(chunk));
        child.stderr.on("data", (chunk: Buffer) => stderr.add(chunk));
        child.once("error", (error: NodeJS.ErrnoException) =>
            finish(() => {
                if (error.code === "ENOENT") {
                    // The same error code says the program is missing or the working folder is.
                    const folderExists = existsSync(options.cwd ?? ".");
                    reject(
                        new ExecError(
                            folderExists
                                ? `${what} is not installed or not on PATH`
                                : `the working folder ${options.cwd} does not exist`,
                        ),
                    );
                } else {
                    reject(new ExecError(`${what} could not start: ${error.message}`));
                }
            }),
        );
        child.once("close", (code, signal) =>
            finish(() => {
                if (stop === "aborted") return reject(new ExecError(`${what} was aborted`));
                if (stop === "timeout")
                    return resolve({
                        code: TIMEOUT_CODE,
                        stdout: stdout.text(),
                        stderr: stderr.text(),
                        timedOut: true,
                    });
                if (typeof code === "number")
                    return resolve({ code, stdout: stdout.text(), stderr: stderr.text(), timedOut: false });
                const stopped = `${what} was stopped by ${signal ?? "a signal"}`;
                resolve({ code: 1, stdout: stdout.text(), stderr: stderr.text() || stopped, timedOut: false });
            }),
        );

        timer = setTimeout(() => kill("timeout"), timeoutMs);
        if (options.signal !== undefined) {
            onAbort = () => kill("aborted");
            options.signal.addEventListener("abort", onAbort, { once: true });
        }
        // A program that exits without reading its input must not turn the closed pipe into an unhandled error.
        child.stdin.on("error", () => {});
        child.stdin.end(options.input);
    });
}

const CREDENTIAL_ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const CREDENTIAL_HOST = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * The environment a named `gh` account's token makes: `GH_TOKEN` for github.com, `GH_ENTERPRISE_TOKEN` (and the host) for a
 * GitHub Enterprise host, as gh documents. The token never leaves this module except as environment of the one call, and it
 * is registered for redaction here.
 */
async function ghCredentialEnv(
    credential: ProgramCredential,
    options: RunOptions,
    context: ExecContext,
): Promise<Record<string, string>> {
    // A token nothing hides could reach the model through the program's output, so it is not read at all.
    const register = context.registerCredential;
    if (register === undefined) throw new TypeError("credential: this caller cannot redact a token, so none is read");
    if (credential.program !== "gh") throw new TypeError('credential.program: only "gh" is supported');
    if (!CREDENTIAL_ACCOUNT.test(credential.account))
        throw new TypeError("credential.account: must be a gh account name");
    if (!CREDENTIAL_HOST.test(credential.host) || credential.host.length > 100)
        throw new TypeError("credential.host: must be a bare host name");
    const result = await execRun(
        "gh",
        ["auth", "token", "--hostname", credential.host, "--user", credential.account],
        {
            timeoutMs: 15_000,
            maxOutputBytes: 16 * 1024,
            // The filesystem root: reading a token is not a repository operation, so an unsafe repository's config
            // cannot block it, and HOME is not treated as an agent-writable folder (which would block `gh` in ~/.local/bin).
            cwd: path.parse(process.cwd()).root,
            ...(options.signal === undefined ? {} : { signal: options.signal }),
        },
        context,
    );
    if (result.code === 0 && !result.timedOut && result.stdout.trim() !== "") {
        const token = result.stdout.trim();
        register(token);
        return credential.host.toLowerCase() === "github.com"
            ? { GH_TOKEN: token }
            : { GH_ENTERPRISE_TOKEN: token, GH_HOST: credential.host };
    }
    if (/unknown flag|unknown shorthand|flag provided but not defined|unexpected argument/i.test(result.stderr)) {
        throw new Error(
            'gh is too old to choose an account: this gh has no "gh auth token --user". Update gh, or make the account active with "gh auth switch" before this call',
        );
    }
    const said = result.stderr.split("\n")[0]?.trim() ?? "";
    throw new Error(
        `GitHub account "${credential.account}" has no token on ${credential.host}${said === "" ? "" : ` (${said})`}: sign in as it with "gh auth login --hostname ${credential.host}", or change that "git.accounts" entry`,
    );
}

/** A copy of the options without the credential, and its environment added. */
function withCredential(options: RunOptions, env: Readonly<Record<string, string>>): RunOptions {
    const { credential: _credential, ...rest } = options;
    return { ...rest, env: { ...rest.env, ...env } };
}

/**
 * Runs a program from an argument list, never a shell. The environment is a short allow-list plus `options.env`.
 * `git`, `gh` and `glab` go through the same checks as `execGit`, because all of them start git.
 */
export async function execRun(
    file: string,
    args: readonly string[],
    options: RunOptions = {},
    context: ExecContext = {},
): Promise<RunResult> {
    if (options.credential !== undefined) {
        const env = await ghCredentialEnv(options.credential, options, context);
        return execRun(file, args, withCredential(options, env), context);
    }
    const name = path.basename(file);
    if (name === "git") return runGit(file, options.cwd ?? context.cwd ?? process.cwd(), args, options, context);
    if (name === "gh" || name === "glab") {
        refuseUnsafeRepository(options.cwd ?? context.cwd ?? process.cwd(), args, context);
        const fixed = { ...GIT_FIXED_ENV, ...(name === "gh" ? GH_FIXED_ENV : GLAB_FIXED_ENV) };
        return spawnProgram(file, args, options, childEnv(options, GIT_ENV, fixed, context), context);
    }
    return spawnProgram(file, args, options, childEnv(options, [], {}, context), context);
}

/** Runs git in `repo` with hooks, `core.fsmonitor` and prompts off. Refuses when the repository's own configuration
 *  would make git run a command. */
export function execGit(
    repo: string,
    args: readonly string[],
    options: RunOptions = {},
    context: ExecContext = {},
): Promise<RunResult> {
    return runGit("git", repo, args, options, context);
}

/** `program` is "git", or the absolute path of a git the caller chose. */
async function runGit(
    program: string,
    repo: string,
    args: readonly string[],
    options: RunOptions,
    context: ExecContext,
): Promise<RunResult> {
    const withRepo: RunOptions = { ...options, cwd: repo };
    refuseUnsafeRepository(repo, args, context);
    return spawnProgram(
        program,
        [...GIT_FIXED_FLAGS, ...args],
        withRepo,
        childEnv(withRepo, GIT_ENV, GIT_FIXED_ENV, context),
        context,
    );
}

// ---- the repository's own configuration ----------------------------------------------------------------------------------

/**
 * `.git/config` is writable from the agent's shell, but git runs here with the user's credentials. A command or a
 * redirect planted in that file would run on the next fetch or push, so before git (or `gh` or `glab`, which start git) runs
 * in a repository, its local configuration is read and a key that runs a program or redirects a remote refuses the
 * call. `git clone` makes a new repository and reads no configuration of the folder around it, so it is not checked.
 */
function refuseUnsafeRepository(repo: string, args: readonly string[], context: ExecContext): void {
    if (gitSubcommand(args) === "clone") return;
    const refusal = gitConfigRefusal(repo, (cwd) => listLocalConfig(cwd, context));
    if (refusal !== undefined) throw new ExecError(refusal);
}

const CONFIG_LIST_MS = 10_000;
const CONFIG_LIST_BYTES = 4 * 1024 * 1024;

/** The output of `git config --list` for the repository at `cwd`, or undefined when that cannot be read (not a
 *  repository, or git is missing): the real call then fails for the same reason. */
function listLocalConfig(cwd: string, context: ExecContext): string | undefined {
    try {
        return execFileSync(
            resolveProgram("git", cwd, context),
            [...GIT_FIXED_FLAGS, "config", "--list", "--null", "--show-origin", "--show-scope"],
            {
                cwd,
                env: childEnv({ cwd }, GIT_ENV, GIT_FIXED_ENV, context),
                encoding: "utf8",
                timeout: CONFIG_LIST_MS,
                killSignal: "SIGKILL",
                maxBuffer: CONFIG_LIST_BYTES,
                stdio: ["ignore", "pipe", "ignore"],
                windowsHide: true,
            },
        );
    } catch {
        return undefined;
    }
}
