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
import { statSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Effect, GateVerdict, Operation } from "@clawdbuilder/jig-protocol";
import { containingRepo, gitDirOf, readSmall } from "./git-files.ts";
import { coversHome } from "./protected-paths.ts";
import { subcommands } from "./shipped-match.ts";
import { gitPlace, isInside, pathFrom, realOrResolved, walkShell } from "./shell-walk.ts";
import { normalizeModel } from "./usage-prices.ts";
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

/** The models one stage allows for a ticket: written for the host LLM proxy to check every request against. */
export interface StageModels {
    ticket: string;
    workflow: string;
    stage: string;
    /** Patterns that match a model's full id or its normalized id: 1 to 20. */
    allowed: readonly string[];
    /** The real paths of the repositories bound to the ticket; empty when none is bound, since the ticket still matches. */
    repos: readonly string[];
}

export interface WorkflowHoldsFile {
    version: 1;
    holds: readonly ActiveWorkflowHold[];
    /**
     * The active stages that limit models, when any does. `readWorkflowHolds` leaves them out and checks only that they
     * are a list, so the hook carries no model code; `stageModelLimits` reads and checks them in full.
     */
    models?: readonly StageModels[];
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
const MAX_STAGE_MODELS = 1000;
const MAX_MODEL_PATTERNS = 20;
const MAX_MODEL_PATTERN_CHARS = 200;
const MAX_MODEL_STARS = 5;
const MODEL_PATTERN = /^[A-Za-z0-9._:/@*-]{1,200}$/;
const LINE_BREAK = /[\r\n\u2028\u2029]/;
/** The words of `calls` that a file tool that writes answers to, and a shell command. */
const FILE_WRITE = ["write", "edit"];
const SHELL = "bash";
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
const isModelPattern = (value: unknown): value is string =>
    typeof value === "string" &&
    !LINE_BREAK.test(value) &&
    value.length <= MAX_MODEL_PATTERN_CHARS &&
    MODEL_PATTERN.test(value) &&
    (value.match(/\*/g)?.length ?? 0) <= MAX_MODEL_STARS;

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

function modelPatternsOf(raw: unknown, at: string): string[] {
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_MODEL_PATTERNS) {
        throw new TypeError(`${at} is not a list of 1 to ${MAX_MODEL_PATTERNS} model patterns`);
    }
    const out: string[] = [];
    raw.forEach((item, index) => {
        if (!isModelPattern(item)) {
            throw new TypeError(
                `${at}[${index}] is not a model pattern of 1 to ${MAX_MODEL_PATTERN_CHARS} letters, digits or . _ : / @ * - with at most ${MAX_MODEL_STARS} *`,
            );
        }
        if (out.includes(item)) throw new TypeError(`${at}[${index}] is listed twice`);
        out.push(item);
    });
    return out;
}

function stageModelsOf(raw: unknown, index: number): StageModels {
    const at = `models[${index}]`;
    if (!isObject(raw)) throw new TypeError(`${at} is not an object`);
    for (const key of ["ticket", "workflow", "stage"] as const) {
        if (!isText(raw[key])) throw new TypeError(`${at}.${key} is not text`);
    }
    const allowed = modelPatternsOf(raw.allowed, `${at}.allowed`);
    if (!isTextList(raw.repos) || !raw.repos.every((repo) => path.isAbsolute(repo))) {
        throw new TypeError(`${at}.repos is not a list of absolute paths`);
    }
    return {
        ticket: raw.ticket as string,
        workflow: raw.workflow as string,
        stage: raw.stage as string,
        allowed,
        repos: [...raw.repos],
    };
}

/** The file's holds, checked; a `TypeError` that says what is wrong when it is not a holds file. Models are left out. */
function parseHolds(raw: Record<string, unknown>): WorkflowHoldsFile {
    if (raw.version !== 1) throw new TypeError(`version ${JSON.stringify(raw.version)} is not one Jig reads`);
    if (!Array.isArray(raw.holds)) throw new TypeError("holds is not a list");
    if (raw.holds.length > MAX_HOLDS) throw new TypeError(`it has more than ${MAX_HOLDS} holds`);
    if (raw.models !== undefined && !Array.isArray(raw.models)) throw new TypeError("models is not a list");
    return { version: 1, holds: raw.holds.map(holdOf) };
}

/** The file's stage models, checked in full: for the model check only, so that the hook does not carry this code. */
function parseStageModels(raw: Record<string, unknown>): StageModels[] {
    if (raw.models === undefined) return [];
    if (!Array.isArray(raw.models)) throw new TypeError("models is not a list");
    if (raw.models.length > MAX_STAGE_MODELS) throw new TypeError(`models has more than ${MAX_STAGE_MODELS} entries`);
    return raw.models.map(stageModelsOf);
}

/** The file as a JSON object: undefined when there is none. Throws when it is there and cannot be read as one. */
function readHoldsObject(stateDir: string): Record<string, unknown> | undefined {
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
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        throw new TypeError("it is not valid JSON");
    }
    if (!isObject(raw)) throw new TypeError("it is not a JSON object");
    return raw;
}

/**
 * The holds in force: undefined when there is no file, which is the usual case. Throws when the file is there and cannot
 * be read or is not a holds file, so that a caller can fail closed. The stage models are not part of the result.
 */
export function readWorkflowHolds(stateDir: string): WorkflowHoldsFile | undefined {
    const raw = readHoldsObject(stateDir);
    return raw === undefined ? undefined : parseHolds(raw);
}

/**
 * The stage model limits that apply to a session: an entry whose bound repositories hold `root` (a link followed, as
 * for holds), or whose ticket is this session's. No file means no limits; a file that cannot be read throws.
 */
export function stageModelLimits(input: { stateDir: string; root: string; ticket?: string }): StageModels[] {
    const raw = readHoldsObject(input.stateDir);
    if (raw === undefined) return [];
    parseHolds(raw);
    const models = parseStageModels(raw);
    if (models.length === 0) return [];
    const real = realOrResolved(input.root);
    return models.filter(
        (entry) =>
            (input.ticket !== undefined && entry.ticket === input.ticket) ||
            entry.repos.some((repo) => isInside(real, realOrResolved(repo))),
    );
}

/** One `*`-separated pattern matched against a value, without a regex that can backtrack. */
function patternMatches(pattern: string, value: string): boolean {
    const parts = pattern.split("*");
    if (parts.length === 1) return value === pattern;
    const head = parts[0] as string;
    if (!value.startsWith(head)) return false;
    let at = head.length;
    for (let index = 1; index < parts.length - 1; index++) {
        const part = parts[index] as string;
        if (part === "") continue;
        const found = value.indexOf(part, at);
        if (found < 0) return false;
        at = found + part.length;
    }
    const tail = parts[parts.length - 1] as string;
    return value.length - tail.length >= at && value.endsWith(tail);
}

function modelAllowed(pattern: string, model: string): boolean {
    return patternMatches(pattern, model) || patternMatches(pattern, normalizeModel(model));
}

/**
 * Why a request for `model` is refused by the stage model limits: undefined when every limit allows it. An undefined
 * model is refused when there is any limit. The message names the ticket, stage, workflow and allowed models.
 */
export function stageModelProblem(limits: readonly StageModels[], model: string | undefined): string | undefined {
    for (const limit of limits) {
        if (model !== undefined && limit.allowed.some((pattern) => modelAllowed(pattern, model))) continue;
        const asked = model === undefined ? "no model" : shown(model);
        return (
            `Jig: stage ${shown(limit.stage)} of ${shown(limit.ticket)} (workflow ${shown(limit.workflow)}) ` +
            `allows the models ${limit.allowed.map(shown).join(", ")}, and this request asked for ${asked}. ` +
            "Choose an allowed model and try again."
        );
    }
    return undefined;
}

// ---- where a call acts ---------------------------------------------------------------------------------------------

/** Something a call does: the words of `calls` that hold it, and where it happens (undefined: a folder Jig cannot tell). */
interface Act {
    names: readonly string[];
    where: string | undefined;
}

/** Where git works after its options before the subcommand, and the subcommand. */
function gitAct(args: readonly string[], dir: string | undefined, home: string | undefined): Act {
    const { where, sub } = gitPlace(args, dir, home);
    const name = args[sub];
    return { names: ["git", ...(name === undefined ? [] : [`git ${name}`]), SHELL], where };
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

/** What a shell command does, segment by segment, each where it runs: `cd` moves the segments after it. */
function shellActs(command: string, start: string | undefined, home: string | undefined): Act[] {
    return walkShell(command, start, home).map((run): Act => {
        // Text nested too deep to read is a command Jig cannot tell, which a hold on the shell holds.
        if (run.unreadable === true) return { names: [SHELL], where: undefined };
        if (run.program === "cd" || run.program === "pushd") return { names: [SHELL], where: run.where };
        if (run.program === "git") return gitAct(run.args, run.where, home);
        return programAct(run.program, run.args, run.where);
    });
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
