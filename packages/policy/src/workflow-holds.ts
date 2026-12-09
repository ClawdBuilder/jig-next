// Workflow holds, across processes. The workflow connector keeps `<stateDir>/workflow-holds.json`: for each active
// workflow, the holds whose condition is not met yet, with the repositories bound to its ticket. Every judgement reads
// it, a Claude Code hook as much as the gateway, so a hold stops the shell's `git push` as surely as a tool's. This
// file decides no condition; it only matches a call against the holds in force. It reads one small file and follows
// links; it runs nothing and reaches no network.
//
// What the words of a hold's `calls` hold, inside a bound repository:
//   - `write` or `edit`: every file write (either word holds both, since an edit can write anything a write can);
//   - `bash`: every shell command;
//   - `git push`, `git commit` and the like: that git subcommand in a shell command, also after `cd <dir> &&`, through
//     `git -C <dir>` and inside `sh -c`; `pr create` and `release create` are also `gh` and `glab`'s own commands;
//   - any other `<tool>` or `<tool> <action>`: that tool's calls, by the folder they work on.
// Where the reading of a command is unsure, such as a folder built from a variable, it errs toward a hold.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { Effect, GateVerdict, Operation } from "@clawdbuilder/jig-protocol";
import { coversHome } from "./protected-paths.ts";
import { commandOf, isShell, joinedLines, MAX_DEPTH, shellText, subcommands, wordsOf } from "./shipped-match.ts";
import { errorMessage, isObject } from "./values.ts";

export const WORKFLOW_HOLDS_FILE = "workflow-holds.json";

/** One hold in force: a call it holds waits for `until`, in the repositories bound to the ticket. */
export interface ActiveWorkflowHold {
    ticket: string;
    workflow: string;
    /** The stage the work was in when the file was written. */
    stage: string;
    /** The condition the hold waits for, which was not met when the file was written. */
    until: string;
    /** What it holds: `write`, `bash`, `git push`, `pr create`. */
    calls: readonly string[];
    /** The real paths of the repositories bound to the ticket. */
    repos: readonly string[];
    /**
     * For a condition that is about a repository's HEAD (`tests-pass-at-head`, `review-done`, `checks-pass`): the
     * repositories where it was met, each with the commit it was met at. The hold is lifted there while HEAD is still that
     * commit, and back in force once HEAD moves, before any workflow call writes the file again.
     */
    metAt?: Readonly<Record<string, string>>;
}

export interface WorkflowHoldsFile {
    version: 1;
    holds: readonly ActiveWorkflowHold[];
}

/** What a hold check needs besides the operation. */
export interface WorkflowHoldsContext {
    /** Jig's state folder. Empty: nothing is held. */
    stateDir: string;
    /** The session's working folder: where an operation without its own starts. */
    cwd: string;
    /** For `~` in a path. Without it a path that starts with `~` is a folder Jig cannot tell. */
    home?: string;
    /** The call's effect, as classified. A tool call that reads is never blocked by a file that cannot be read. */
    effect?: Effect;
    /** The call's action, as classified, for a tool whose input names none. */
    action?: string;
}

/** The tool that keeps the file: it is never held, so that it can always mend the holds. */
const WORKFLOW_TOOL = "workflow";
/** The holds are a few lines per ticket; a file past this is not Jig's. */
const MAX_BYTES = 1024 * 1024;
const MAX_HOLDS = 1000;
/** The words of `calls` that a file tool that writes answers to, and a shell command. */
const FILE_WRITE = ["write", "edit"];
const SHELL = "bash";
/** git's options before the subcommand that take the next word as their value. */
const GIT_VALUE_FLAGS: ReadonlySet<string> = new Set(["-c", "--namespace", "--config-env", "--super-prefix"]);
/** git's options that move where it works, alone or with `=`. */
const GIT_PLACE_FLAGS: ReadonlySet<string> = new Set(["-C", "--work-tree", "--git-dir"]);
/** The forge commands of `gh` and `glab`, as the tool that does the same. */
const FORGE_NOUNS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    gh: { pr: "pr", release: "release" },
    glab: { mr: "pr", release: "release" },
};
/** A folder name in the workspace, as a tool's `repo` may give it. */
const DIR_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** A full commit: SHA-1, or SHA-256. */
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** Where workflow files are read from when the configuration names no other folder: beside `jig.json`. */
export const WORKFLOWS_FOLDER = "workflows";

/** The call that records what each condition waits for. */
const NEXT_STEP: Readonly<Record<string, string>> = {
    "notes-updated": "write what you learned in the ticket's notes.md",
    "plan-approved": "workflow submit_plan",
    "tests-pass-at-head": "commit, then workflow test",
    "review-done": "workflow review",
    "pull-request-open": "push the branch and open the pull request with pr create",
    "checks-pass": "push, then let the checks finish",
    "pull-request-merged": "get the pull request merged, then workflow status",
    "ticket-closed": "close the ticket in the issue tracker, then workflow status",
    "scenarios-pass": "workflow scenario, or workflow waive",
    "you-approve": "workflow advance, which asks the person",
};

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);

function holdOf(raw: unknown, index: number): ActiveWorkflowHold {
    const at = `holds[${index}]`;
    if (!isObject(raw)) throw new TypeError(`${at} is not an object`);
    for (const key of ["ticket", "workflow", "stage", "until"] as const) {
        if (!isText(raw[key])) throw new TypeError(`${at}.${key} is not text`);
    }
    if (!isTextList(raw.calls)) throw new TypeError(`${at}.calls is not a list of calls`);
    if (!isTextList(raw.repos) || !raw.repos.every((repo) => path.isAbsolute(repo))) {
        throw new TypeError(`${at}.repos is not a list of absolute paths`);
    }
    const metAt = raw.metAt;
    if (metAt !== undefined) {
        const valid =
            isObject(metAt) &&
            Object.entries(metAt).every(
                ([repo, head]) => path.isAbsolute(repo) && typeof head === "string" && COMMIT.test(head),
            );
        if (!valid) throw new TypeError(`${at}.metAt is not a map of repositories to commits`);
    }
    return {
        ticket: raw.ticket as string,
        workflow: raw.workflow as string,
        stage: raw.stage as string,
        until: raw.until as string,
        calls: [...raw.calls],
        repos: [...raw.repos],
        ...(metAt === undefined ? {} : { metAt: { ...(metAt as Record<string, string>) } }),
    };
}

/** The file's holds, checked; a `TypeError` that says what is wrong when it is not a holds file. */
function parseHolds(text: string): WorkflowHoldsFile {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        throw new TypeError("it is not valid JSON");
    }
    if (!isObject(raw)) throw new TypeError("it is not a JSON object");
    if (raw.version !== 1) throw new TypeError(`version ${JSON.stringify(raw.version)} is not one Jig reads`);
    if (!Array.isArray(raw.holds)) throw new TypeError("holds is not a list");
    if (raw.holds.length > MAX_HOLDS) throw new TypeError(`it has more than ${MAX_HOLDS} holds`);
    return { version: 1, holds: raw.holds.map(holdOf) };
}

/**
 * The holds in force: undefined when there is no file, which is the usual case. Throws when the file is there and cannot
 * be read or is not a holds file, so that a caller can fail closed.
 */
export function readWorkflowHolds(stateDir: string): WorkflowHoldsFile | undefined {
    const file = path.join(stateDir, WORKFLOW_HOLDS_FILE);
    let text: string;
    try {
        if (statSync(file).size > MAX_BYTES) throw new TypeError(`it is larger than ${MAX_BYTES / 1024} KiB`);
        text = readFileSync(file, "utf8");
    } catch (error) {
        // No file, or a state folder that is not a folder, so there cannot be one.
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return undefined;
        throw error;
    }
    return parseHolds(text);
}

// ---- where a call acts ---------------------------------------------------------------------------------------------

/** The real form of a path: the links of the part that exists followed, and the rest added as written. */
function realOrResolved(target: string): string {
    let current = path.resolve(target);
    const missing: string[] = [];
    for (;;) {
        try {
            return path.join(realpathSync(current), ...missing);
        } catch {
            const parent = path.dirname(current);
            if (parent === current) return path.resolve(target);
            missing.unshift(path.basename(current));
            current = parent;
        }
    }
}

function isInside(child: string, parent: string): boolean {
    const relative = path.relative(parent, child);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** A path as a call wrote it, from the folder it starts in, with `~` as the home folder. */
function pathFrom(base: string, written: string, home: string | undefined): string | undefined {
    if (written === "~" || written.startsWith("~/")) {
        return home === undefined ? undefined : path.join(home, written.slice(1));
    }
    if (written.startsWith("~")) return undefined;
    return path.resolve(base, written);
}

/** A folder a shell command names. Undefined when it cannot be told: a variable, a substitution or a pattern. */
function shellFolder(base: string | undefined, word: string, home: string | undefined): string | undefined {
    if (/[$`*?[]/.test(word)) return undefined;
    if (base === undefined && !path.isAbsolute(word) && !word.startsWith("~")) return undefined;
    return pathFrom(base ?? "/", word, home);
}

/** Something a call does: the words of `calls` that hold it, and where it happens (undefined: a folder Jig cannot tell). */
interface Act {
    names: readonly string[];
    where: string | undefined;
}

/** Where git works after its options before the subcommand, and the subcommand. */
function gitAct(args: readonly string[], dir: string | undefined, home: string | undefined): Act {
    let where = dir;
    let index = 0;
    for (; index < args.length; index++) {
        const arg = args[index] as string;
        const joined = /^(--work-tree|--git-dir)=(.*)$/.exec(arg);
        if (GIT_PLACE_FLAGS.has(arg) || joined !== null) {
            const value = joined === null ? args[++index] : joined[2];
            where = value === undefined ? where : shellFolder(where, value, home);
        } else if (GIT_VALUE_FLAGS.has(arg)) index++;
        else if (!arg.startsWith("-")) break;
    }
    const sub = args[index];
    return { names: ["git", ...(sub === undefined ? [] : [`git ${sub}`]), SHELL], where };
}

/** The words of `calls` one program run answers to: the program, its first word, and for `gh` and `glab` the tool. */
function programAct(program: string, args: readonly string[], dir: string | undefined): Act {
    const names = [program, SHELL];
    const first = args.find((arg) => !arg.startsWith("-"));
    if (first !== undefined) names.push(`${program} ${first}`);
    const forge = FORGE_NOUNS[program];
    if (forge !== undefined) {
        const [noun, verb] = subcommands(args, 2);
        const tool = noun === undefined || !Object.hasOwn(forge, noun) ? undefined : forge[noun];
        if (tool !== undefined) names.push(tool, ...(verb === undefined ? [] : [`${tool} ${verb}`]));
    }
    return { names, where: dir };
}

/** Where `cd` or `pushd` goes: its folder, the home folder without one, and a folder Jig cannot tell for `-`. */
function changedFolder(dir: string | undefined, args: readonly string[], home: string | undefined): string | undefined {
    const target = args.find((arg) => !/^-[LPe@]+$/.test(arg));
    if (target === undefined) return home;
    return target === "-" ? undefined : shellFolder(dir, target, home);
}

/** One simple command of a command line, with the command substitutions written in it. */
interface Segment {
    text: string;
    substitutions: string[];
}

/** Where a command substitution ends, given where it opens (a backquote, or the `(` of `$(`): the index after it. */
function substitutionEnd(command: string, start: number): number {
    if (command[start] === "`") {
        const end = command.indexOf("`", start + 1);
        return end < 0 ? command.length : end + 1;
    }
    let depth = 1;
    let quote: string | undefined;
    for (let i = start + 1; i < command.length; i++) {
        const char = command[i];
        if (quote !== undefined) {
            if (char === quote) quote = undefined;
        } else if (char === "'" || char === '"') quote = char;
        else if (char === "(") depth++;
        else if (char === ")" && --depth === 0) return i + 1;
    }
    return command.length;
}

/** A separator between simple commands, outside quotes: a list, a pipe, a group or a redirection. */
const SEPARATOR = /[;&|<>(){}\r\n]/;

/**
 * The simple commands of a command line, split at separators outside quotes. A command substitution (`$(...)` or a
 * backquote, also inside double quotes) is taken out of its segment and read as a command of its own; in the segment it
 * leaves `$_`, a value Jig cannot tell.
 */
function segmentsOf(command: string): Segment[] {
    const segments: Segment[] = [];
    let current: Segment = { text: "", substitutions: [] };
    let quote: string | undefined;
    for (let i = 0; i < command.length; i++) {
        const char = command[i] as string;
        if (char === "\\" && quote !== "'") {
            current.text += command.slice(i, i + 2);
            i++;
        } else if (quote === "'") {
            current.text += char;
            if (char === "'") quote = undefined;
        } else if (char === "`" || (char === "$" && command[i + 1] === "(")) {
            const end = substitutionEnd(command, i + (char === "$" ? 1 : 0));
            current.substitutions.push(command.slice(i + (char === "$" ? 2 : 1), end - 1));
            current.text += "$_";
            i = end - 1;
        } else if (quote === '"') {
            current.text += char;
            if (char === '"') quote = undefined;
        } else if (char === "'" || char === '"') {
            quote = char;
            current.text += char;
        } else if (SEPARATOR.test(char)) {
            segments.push(current);
            current = { text: "", substitutions: [] };
        } else current.text += char;
    }
    segments.push(current);
    return segments;
}

/** What a shell command does, segment by segment, each where it runs: `cd` moves the segments after it. */
function shellActs(command: string, start: string | undefined, home: string | undefined, depth = 0): Act[] {
    if (depth > MAX_DEPTH) return [{ names: [SHELL], where: undefined }];
    const acts: Act[] = [];
    let dir = start;
    for (const segment of segmentsOf(joinedLines(command))) {
        for (const inner of segment.substitutions) acts.push(...shellActs(inner, dir, home, depth + 1));
        const run = commandOf(wordsOf(segment.text));
        if (run === undefined) continue;
        const nested =
            run.text ??
            (run.program === "eval" ? run.args.join(" ") : isShell(run.program) ? shellText(run.args) : undefined);
        if (nested !== undefined) {
            // Text nested too deep to read is a command Jig cannot tell, which a hold on the shell holds.
            acts.push(...shellActs(nested, dir, home, depth + 1));
            continue;
        }
        if (run.program === "cd" || run.program === "pushd") {
            dir = changedFolder(dir, run.args, home);
            acts.push({ names: [SHELL], where: dir });
        } else if (run.program === "git") acts.push(gitAct(run.args, dir, home));
        else acts.push(programAct(run.program, run.args, dir));
    }
    return acts;
}

/** The nearest folder at or above `dir` that holds a `.git`, or undefined. */
function containingRepo(dir: string): string | undefined {
    for (let current = realOrResolved(dir); ; current = path.dirname(current)) {
        if (existsSync(path.join(current, ".git"))) return current;
        if (path.dirname(current) === current) return undefined;
    }
}

/** The folder a tool call works on: its `repo` when it names one, else its `dir`, else its working folder. */
function toolFolder(input: Readonly<Record<string, unknown>>, cwd: string, home: string | undefined) {
    const base = isText(input.dir) ? (pathFrom(cwd, input.dir, home) ?? cwd) : cwd;
    const repo = input.repo;
    if (!isText(repo)) return base;
    if (path.isAbsolute(repo) || repo.startsWith("~")) return pathFrom(base, repo, home);
    if (!DIR_NAME.test(repo)) return undefined;
    // A folder name is looked for in the workspace: the folder that holds the working folder's repository.
    const here = containingRepo(base);
    return path.join(here === undefined ? base : path.dirname(here), repo);
}

function actsOf(op: Operation, ctx: WorkflowHoldsContext): Act[] {
    const cwd = op.cwd !== undefined && op.cwd !== "" ? path.resolve(ctx.cwd, op.cwd) : ctx.cwd;
    switch (op.kind) {
        case "file.write":
            return op.path === undefined || op.path === ""
                ? []
                : [{ names: FILE_WRITE, where: pathFrom(cwd, op.path, ctx.home) }];
        case "shell.exec":
            return shellActs(op.command, cwd, ctx.home);
        case "tool.call": {
            const action = typeof op.input.action === "string" ? op.input.action : ctx.action;
            const names = [op.rawTool, ...(action === undefined ? [] : [`${op.rawTool} ${action}`])];
            return [{ names, where: toolFolder(op.input, cwd, ctx.home) }];
        }
        default:
            return [];
    }
}

// ---- a repository's HEAD, read from its files -------------------------------------------------------------------

function readSmall(file: string): string | undefined {
    try {
        return statSync(file).size > 64 * 1024 ? undefined : readFileSync(file, "utf8");
    } catch {
        return undefined;
    }
}

/** The git folder of a work tree: `.git` itself, or the folder a worktree's `.git` file points to. */
function gitDirOf(repo: string): string | undefined {
    const dotGit = path.join(repo, ".git");
    try {
        if (statSync(dotGit).isDirectory()) return dotGit;
    } catch {
        return undefined;
    }
    const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(readSmall(dotGit) ?? "")?.[1];
    return pointer === undefined ? undefined : path.resolve(repo, pointer);
}

/**
 * The commit a repository's HEAD is at, read from its files as git keeps them: a detached HEAD, a loose ref, or a packed
 * one, in a worktree's own folder or the common one. Undefined when it cannot be read, which a caller treats as moved.
 */
export function headOf(repo: string): string | undefined {
    const gitDir = gitDirOf(repo);
    if (gitDir === undefined) return undefined;
    const head = readSmall(path.join(gitDir, "HEAD"))?.trim();
    if (head === undefined) return undefined;
    if (COMMIT.test(head)) return head;
    const ref = /^ref:\s*(refs\/\S+)$/.exec(head)?.[1];
    if (ref === undefined || ref.split("/").includes("..")) return undefined;
    const common = readSmall(path.join(gitDir, "commondir"))?.trim();
    const dirs = [gitDir, ...(common === undefined || common === "" ? [] : [path.resolve(gitDir, common)])];
    for (const dir of dirs) {
        const loose = readSmall(path.join(dir, ...ref.split("/")))?.trim();
        if (loose !== undefined && COMMIT.test(loose)) return loose;
    }
    for (const dir of dirs) {
        for (const line of (readSmall(path.join(dir, "packed-refs")) ?? "").split("\n")) {
            const [commit, name] = line.trim().split(" ");
            if (name === ref && commit !== undefined && COMMIT.test(commit)) return commit;
        }
    }
    return undefined;
}

// ---- the folders workflow files come from ----------------------------------------------------------------------

/**
 * The folders workflow files are read from, absolute: the one beside `jig.json`, then the `folders` of each `workflow`
 * section given (a company's defaults, then your own), each absolute, from the home folder (`~/`), or from the folder of
 * `jig.json`. They are guarded, because a changed workflow file changes what is held.
 */
export function workflowFolders(sections: readonly unknown[], configDir: string, home: string): string[] {
    const folders = configDir === "" ? [] : [path.join(configDir, WORKFLOWS_FOLDER)];
    for (const section of sections) {
        const listed = isObject(section) && Array.isArray(section.folders) ? section.folders : [];
        for (const folder of listed) {
            if (!isText(folder)) continue;
            const absolute =
                folder === "~" || folder.startsWith("~/")
                    ? home === ""
                        ? undefined
                        : path.join(home, folder.slice(1))
                    : path.isAbsolute(folder)
                      ? path.resolve(folder)
                      : configDir === ""
                        ? undefined
                        : path.resolve(configDir, folder);
            if (absolute !== undefined && !folders.includes(absolute)) folders.push(absolute);
        }
    }
    return folders;
}

/**
 * The folder where workflow ticket notes and plans (`<KEY>/notes.md`, `plan.md`) live: the last configured
 * `workflow.ticketsDir` among `sections` (company defaults, then your own), else `${XDG_DATA_HOME:-~/.local/share}/jig/tickets`.
 * Returns undefined when the resolved path covers `home` or the filesystem root, so a misconfigured value never opens
 * the home folder to silent writes.
 */
export function workflowTicketsDir(
    sections: readonly unknown[],
    configDir: string,
    home: string,
    env: NodeJS.ProcessEnv = process.env,
): string | undefined {
    let chosen: string | undefined;
    for (const section of sections) {
        if (!isObject(section) || !isText(section.ticketsDir)) continue;
        const folder = section.ticketsDir.trim();
        if (folder === "") continue;
        const absolute =
            folder === "~" || folder.startsWith("~/")
                ? home === ""
                    ? undefined
                    : path.join(home, folder.slice(1))
                : path.isAbsolute(folder)
                  ? path.resolve(folder)
                  : configDir === ""
                    ? undefined
                    : path.resolve(configDir, folder);
        if (absolute !== undefined) chosen = absolute;
    }
    if (chosen === undefined) {
        const data = env.XDG_DATA_HOME;
        if (data !== undefined && path.isAbsolute(data)) chosen = path.join(data, "jig", "tickets");
        else if (home !== "") chosen = path.join(home, ".local", "share", "jig", "tickets");
    }
    if (chosen === undefined) return undefined;
    return home !== "" && coversHome(chosen, home) ? undefined : chosen;
}

// ---- the check -----------------------------------------------------------------------------------------------------

/** A name from the file, safe in a message: one line, and short. */
function shown(text: string): string {
    const clean = text.replace(/[\u0000-\u001f\u007f]/g, "?");
    return clean.length > 80 ? `${clean.slice(0, 80)}...` : clean;
}

function reasonOf(hold: ActiveWorkflowHold, what: string, repo: string | undefined): string {
    const where = repo === undefined ? "in a folder Jig cannot tell" : `in ${shown(path.basename(repo))}`;
    const met = repo === undefined ? undefined : hold.metAt?.[repo];
    const state =
        met === undefined ? "which is not met yet" : `which was met at ${met.slice(0, 7)}, and HEAD has moved`;
    const next = NEXT_STEP[hold.until];
    return (
        `held by workflow ${shown(hold.workflow)} on ${shown(hold.ticket)} (stage ${shown(hold.stage)}): ` +
        `${shown(what)} ${where} waits for ${shown(hold.until)}, ${state}.` +
        `${next === undefined ? "" : ` Next: ${next}.`} \`workflow status\` says what is missing.`
    );
}

/**
 * Where a hold holds an act: the bound repository it happens in, `null` for a folder Jig cannot tell, or undefined when
 * the hold does not reach it (no bound repository there, or one where the condition was met at the HEAD it is still at).
 */
function heldIn(hold: ActiveWorkflowHold, where: string | undefined): string | null | undefined {
    if (hold.repos.length === 0) return undefined;
    if (where === undefined) return null;
    const real = realOrResolved(where);
    const repo = hold.repos.find((candidate) => isInside(real, realOrResolved(candidate)));
    const met = repo === undefined ? undefined : hold.metAt?.[repo];
    return met !== undefined && headOf(repo as string) === met ? undefined : repo;
}

function isRead(op: Operation, effect: Effect | undefined): boolean {
    if (op.kind === "file.read" || op.kind === "file.search") return true;
    return op.kind === "tool.call" && effect === "read";
}

/**
 * Whether a workflow holds this call: a deny with the ticket, the workflow, the stage, the condition and the call it
 * holds, or undefined. Reads are never held. When the file is there and cannot be read, every call that is not a read
 * is denied, because Jig cannot tell what it holds. Never throws.
 */
export function checkWorkflowHolds(op: Operation, ctx: WorkflowHoldsContext): GateVerdict | undefined {
    if (ctx.stateDir === "" || isRead(op, ctx.effect)) return undefined;
    if (op.kind === "tool.call" && op.rawTool === WORKFLOW_TOOL) return undefined;
    let file: WorkflowHoldsFile | undefined;
    try {
        file = readWorkflowHolds(ctx.stateDir);
    } catch (error) {
        const where = path.join(ctx.stateDir, WORKFLOW_HOLDS_FILE);
        return {
            decision: "deny",
            reason:
                `Jig cannot read the workflow holds in ${where} (${shown(errorMessage(error))}), so only reads go on ` +
                "until it can. Call `workflow status`, which writes them again, or ask the person to delete the file.",
        };
    }
    if (file === undefined || file.holds.length === 0) return undefined;
    try {
        const acts = actsOf(op, ctx);
        for (const hold of file.holds) {
            for (const act of acts) {
                const what = act.names.find((name) => hold.calls.includes(name));
                if (what === undefined) continue;
                const repo = heldIn(hold, act.where);
                if (repo !== undefined) return { decision: "deny", reason: reasonOf(hold, what, repo ?? undefined) };
            }
        }
    } catch (error) {
        return { decision: "deny", reason: `Jig could not check the workflow holds: ${shown(errorMessage(error))}` };
    }
    return undefined;
}
