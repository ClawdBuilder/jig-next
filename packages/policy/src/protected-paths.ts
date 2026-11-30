// Protected paths: files that an agent's file tools must not touch, and the check of one file operation against them.
//
// Two kinds, and both are part of the floor, so configuration can add paths and never remove one:
//   secret    no reading and no writing, such as a credential folder;
//   guarded   reading is allowed, writing is not, such as `jig.json` or a file that runs later outside a sandbox.
//
// A path is protected when it equals a protected path or is inside one (see path-forms.ts for how it is read).
// This checks file operations only. A shell command is the sandbox's job.
import path from "node:path";
import type { Operation } from "@clawdbuilder/jig-protocol";
import { errorMessage } from "./values.ts";
import { comparable, flavour, formsOf, isInside, readingsOf } from "./path-forms.ts";

export type ProtectedKind = "secret" | "guarded";

/** Where an entry came from. */
export type ProtectedSource = "default" | "personal" | "company";

export interface ProtectedPath {
    /** Absolute, as it is matched. */
    path: string;
    /** For messages: the path with the home folder written as `~`. */
    shown: string;
    kind: ProtectedKind;
    source: ProtectedSource;
    /** What the model should do instead, when the person can: said after a write refusal. */
    advice?: string;
    /** The write asks the person instead of being refused: the path runs later, and a person may want the change. */
    ask?: boolean;
}

/** What differs between systems, so a test can simulate Windows or macOS on Linux. */
export interface PathContext {
    /** Default: this process's platform. `win32` and `darwin` compare paths without regard to case. */
    platform?: NodeJS.Platform;
}

/** What a file operation is checked against. */
export interface ProtectedCheckContext extends PathContext {
    entries: readonly ProtectedPath[];
    /** The session's working folder: where a relative path starts when the operation names no folder of its own. */
    cwd: string;
    home: string;
    /** Whether this absolute path may be written without asking. Default: it is inside the real form of `cwd`. */
    canWrite?: (absolute: string) => boolean;
    /** The agent's name, for the advice in a message. Default: `the agent`. */
    agentName?: string;
}

export interface Refusal {
    /** One line for the model, naming the protected path and never any file content. */
    reason: string;
    /** The write is not refused outright: the person is asked (and with no screen it is refused). */
    ask?: boolean;
    /** The protected path that stopped the call. */
    entry?: ProtectedPath;
}

/** `~` for the home folder, so a message does not spell out where the user lives. */
function abbreviate(absolute: string, home: string, pathApi: typeof path.posix): string {
    if (home === "") return absolute;
    const relative = pathApi.relative(home, absolute);
    if (relative === "") return "~";
    if (relative.startsWith("..") || pathApi.isAbsolute(relative)) return absolute;
    return `~/${relative.split(pathApi.sep).join("/")}`;
}

export function protectedEntry(
    absolute: string,
    kind: ProtectedKind,
    source: ProtectedSource,
    home: string,
    platform?: NodeJS.Platform,
): ProtectedPath {
    return { path: absolute, shown: abbreviate(absolute, home, flavour(platform)), kind, source };
}

function noted(
    kind: ProtectedKind,
    absolute: string,
    note: string,
    home: string,
    platform: NodeJS.Platform | undefined,
): ProtectedPath {
    const found = protectedEntry(absolute, kind, "default", home, platform);
    return { ...found, shown: `${found.shown} (${note})` };
}

/** A guarded entry whose `shown` says what named it: `~/work/ext (a package in the settings)`. */
export function guardedEntry(absolute: string, note: string, home: string, platform?: NodeJS.Platform): ProtectedPath {
    return noted("guarded", absolute, note, home, platform);
}

/** A secret entry whose `shown` says what named it: `/srv/pass (from PASSWORD_STORE_DIR)`. */
export function secretEntry(absolute: string, note: string, home: string, platform?: NodeJS.Platform): ProtectedPath {
    return noted("secret", absolute, note, home, platform);
}

/** True when protecting `absolute` would protect the whole home folder, a folder above it, or the root. */
export function coversHome(absolute: string, home: string, platform?: NodeJS.Platform): boolean {
    const pathApi = flavour(platform);
    return (
        absolute === pathApi.parse(absolute).root ||
        (home !== "" && isInside(comparable(home, platform), comparable(absolute, platform), pathApi.sep))
    );
}

/** `~`, `~/x` or an absolute path, made absolute. A relative path has no meaning in a list of protected paths. */
export function expandProtected(text: string, home: string, platform?: NodeJS.Platform): string | undefined {
    const pathApi = flavour(platform);
    if (text === "~") return home === "" ? undefined : home;
    if (text.startsWith("~/") || (pathApi === path.win32 && text.startsWith("~\\"))) {
        return home === "" ? undefined : pathApi.join(home, text.slice(2));
    }
    return pathApi.isAbsolute(text) ? pathApi.resolve(text) : undefined;
}

/** True when `text` is a path a configuration may list: `~`, `~/...` or absolute. */
export function isListablePath(text: string): boolean {
    const home = text === "~" || text.startsWith("~/") || (path.sep === "\\" && text.startsWith("~\\"));
    return home || path.isAbsolute(text);
}

/** How strict an entry is: a write that asks, then a refused write, then a secret. */
function rank(item: ProtectedPath): number {
    if (item.kind === "secret") return 2;
    return item.ask === true ? 0 : 1;
}
const SECRET_RANK = 2;

/** Adds entries after others. For a path listed twice the stricter entry stays, and the first of two equals. */
export function mergeProtected(
    base: readonly ProtectedPath[],
    additions: readonly ProtectedPath[],
    platform?: NodeJS.Platform,
): ProtectedPath[] {
    const seen = new Map<string, ProtectedPath>();
    for (const item of [...base, ...additions]) {
        const key = comparable(item.path, platform);
        const kept = seen.get(key);
        if (kept === undefined || rank(item) > rank(kept)) seen.set(key, item);
    }
    return [...seen.values()];
}

/** Whether a path's real form (links followed, the nearest existing folder for a file not made yet) is inside the real
 *  form of one of these folders. A link out of a folder is outside it. */
function writableFolders(folders: readonly string[], platform: NodeJS.Platform | undefined) {
    const pathApi = flavour(platform);
    const real = (value: string): string => formsOf(pathApi.resolve(value), platform).at(-1) ?? value;
    const wanted = folders.map((folder) => real(folder));
    return (absolute: string): boolean => {
        const target = real(absolute);
        return wanted.some((folder) => isInside(target, folder, pathApi.sep));
    };
}

type Formed = ReadonlyArray<{ item: ProtectedPath; forms: readonly string[] }>;

/** The strictest entry of at least rank `atLeast` that a target is inside (or, with `contains`, that a target holds). An
 *  entry that asks never hides a stricter one listed after it. */
function strictest(
    targets: readonly string[],
    entries: Formed,
    relation: "inside" | "contains",
    atLeast: number,
    sep: string,
): ProtectedPath | undefined {
    let found: ProtectedPath | undefined;
    for (const { item, forms } of entries) {
        if (rank(item) < atLeast || (found !== undefined && rank(item) <= rank(found))) continue;
        const hit = forms.some((wanted) =>
            targets.some((have) => (relation === "inside" ? isInside(have, wanted, sep) : isInside(wanted, have, sep))),
        );
        if (hit) found = item;
    }
    return found;
}

/** Search tools that return names only, so a search of a folder that holds a secret shows none of its text. */
const NAMES_ONLY: ReadonlySet<string> = new Set(["ls", "find", "glob"]);

type FileOperation = Extract<Operation, { kind: "file.read" | "file.write" | "file.search" }>;

/** A repository can be nested anywhere, and a worktree's `.git` is a file that names the real one: rewriting it points
 *  plain git at the agent's own hooks. The path is the fact, not whether a repository was found. */
function insideGit(form: string): boolean {
    return /(^|\/)\.git(\/|$)/.test(form.split("\\").join("/").toLowerCase());
}

function secretRefusal(tool: string, item: ProtectedPath): Refusal {
    return {
        reason: `${tool} is refused: ${item.shown} holds credentials, so the file tools neither read nor write it`,
        entry: item,
    };
}

function checkWrite(
    op: FileOperation,
    targets: readonly string[],
    entries: Formed,
    shownTarget: string,
    context: ProtectedCheckContext,
): Refusal | undefined {
    const tool = op.rawTool;
    const agent = context.agentName ?? "the agent";
    const hit = strictest(targets, entries, "inside", 0, flavour(context.platform).sep);
    if (hit?.kind === "secret") return secretRefusal(tool, hit);
    if (targets.some(insideGit)) {
        return {
            reason: `${tool} is refused: ${shownTarget} runs later outside the sandbox: git hooks and configuration are guarded. Ask the person to change it themselves, outside ${agent}.`,
            entry: { path: shownTarget, shown: shownTarget, kind: "guarded", source: "default" },
        };
    }
    if (hit !== undefined && hit.ask !== true) {
        const advice = hit.advice === undefined ? "" : `. ${hit.advice}`;
        return {
            reason: `${tool} is refused: ${hit.shown} is guarded: the file tools can read it but not write it${advice}`,
            entry: hit,
        };
    }
    if (hit !== undefined) {
        const advice = hit.advice?.replace(/\.$/, "") ?? "ask the person to allow the change";
        return { ask: true, reason: `${hit.shown} runs later outside the sandbox: ${advice}.`, entry: hit };
    }
    const writable = context.canWrite ?? writableFolders([context.cwd], context.platform);
    if (targets.every((form) => writable(form))) return undefined;
    return {
        ask: true,
        reason: `${tool} needs approval: ${shownTarget} is outside the folders ${agent} may write without asking. Ask the person to allow it, or to make the change themselves.`,
    };
}

/**
 * What stops a file operation, or undefined when nothing does (and for every other kind of operation).
 *   file.read     refused inside a secret path;
 *   file.search   refused inside a secret path, and, unless the tool returns names only, when the folder it searches
 *                 holds one;
 *   file.write    refused inside a secret or guarded path; asks for a guarded path that asks, and outside the writable
 *                 folder.
 * A search with no path searches the call's folder. A read or write with no path cannot be checked, so it asks.
 */
export function checkOperationPath(op: Operation, context: ProtectedCheckContext): Refusal | undefined {
    if (op.kind !== "file.read" && op.kind !== "file.write" && op.kind !== "file.search") return undefined;
    const tool = op.rawTool;
    const given: unknown = op.path ?? (op.kind === "file.search" ? "." : undefined);
    if (given === undefined) {
        const reason = `${tool} needs approval: it names no path, so it cannot be checked against the protected paths`;
        return { ask: true, reason };
    }
    if (typeof given !== "string") return { reason: `${tool} is refused: its path is not text` };

    const { platform, home } = context;
    const pathApi = flavour(platform);
    // The call's own folder may be written with `~`, or relative to the session's.
    const cwd =
        op.cwd === undefined || op.cwd === ""
            ? context.cwd
            : (expandProtected(op.cwd, home, platform) ?? pathApi.resolve(context.cwd, op.cwd));
    let targets: string[];
    let shownTarget: string;
    try {
        const readings = readingsOf(given, cwd, home, platform);
        targets = [...new Set(readings.flatMap((one) => formsOf(one.folded, platform, one.unfolded)))];
        shownTarget = abbreviate(readings[0]?.folded ?? given, home, pathApi);
    } catch (error) {
        return { reason: `${tool} is refused: its path cannot be read (${errorMessage(error)})` };
    }
    const entries = context.entries.map((item) => ({ item, forms: formsOf(item.path, platform) }));

    if (op.kind === "file.write") return checkWrite(op, targets, entries, shownTarget, context);
    const inside = strictest(targets, entries, "inside", SECRET_RANK, pathApi.sep);
    if (inside !== undefined) return secretRefusal(tool, inside);
    if (op.kind === "file.search" && !NAMES_ONLY.has(tool.toLowerCase())) {
        const holds = strictest(targets, entries, "contains", SECRET_RANK, pathApi.sep);
        if (holds !== undefined) {
            return {
                reason: `${tool} is refused: the folder to search contains ${holds.shown}, which holds credentials; search a narrower folder`,
                entry: holds,
            };
        }
    }
    return undefined;
}
