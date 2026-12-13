// Reading a shell command the way a person skims it: which programs it runs, and in which folder, following `cd`, `git -C`,
// `sh -c` and command substitutions. It runs nothing and reaches no network. A command built from variables or a script file
// is not seen, and where the reading is unsure a caller errs toward holding or asking. Shared by the workflow holds and the
// git rules, so a folder means the same to both.
import { realpathSync } from "node:fs";
import path from "node:path";
import { commandOf, isShell, joinedLines, MAX_DEPTH, shellText, wordsOf } from "./shipped-match.ts";

// ---- paths ---------------------------------------------------------------------------------------------------------

/** The real form of a path: the links of the part that exists followed, and the rest added as written. */
export function realOrResolved(target: string): string {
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

export function isInside(child: string, parent: string): boolean {
    const relative = path.relative(parent, child);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** A path as a call wrote it, from the folder it starts in, with `~` as the home folder. */
export function pathFrom(base: string, written: string, home: string | undefined): string | undefined {
    if (written === "~" || written.startsWith("~/")) {
        return home === undefined ? undefined : path.join(home, written.slice(1));
    }
    if (written.startsWith("~")) return undefined;
    return path.resolve(base, written);
}

/** A folder a shell command names. Undefined when it cannot be told: a variable, a substitution or a pattern. */
export function shellFolder(base: string | undefined, word: string, home: string | undefined): string | undefined {
    if (/[$`*?[]/.test(word)) return undefined;
    if (base === undefined && !path.isAbsolute(word) && !word.startsWith("~")) return undefined;
    return pathFrom(base ?? "/", word, home);
}

// ---- git's options before the subcommand -----------------------------------------------------------------------------

/** git's options before the subcommand that take the next word as their value. */
const GIT_VALUE_FLAGS: ReadonlySet<string> = new Set(["-c", "--namespace", "--config-env", "--super-prefix"]);
/** git's options that move where it works, alone or with `=`. */
const GIT_PLACE_FLAGS: ReadonlySet<string> = new Set(["-C", "--work-tree", "--git-dir"]);

/** Where git works after its options before the subcommand, and where the subcommand is among `args`. */
export function gitPlace(
    args: readonly string[],
    dir: string | undefined,
    home: string | undefined,
): { where: string | undefined; sub: number } {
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
    return { where, sub: index };
}

// ---- commands --------------------------------------------------------------------------------------------------------

/** Where `cd` or `pushd` goes: its folder, the home folder without one, and a folder Jig cannot tell for `-`. */
function changedFolder(dir: string | undefined, args: readonly string[], home: string | undefined): string | undefined {
    const target = args.find((arg) => !/^-[LPe@]+$/.test(arg));
    if (target === undefined) return home;
    return target === "-" ? undefined : shellFolder(dir, target, home);
}

/** One simple command of a command line, with the command substitutions written in it. */
export interface Segment {
    text: string;
    substitutions: string[];
}

/** The index after a here-document that starts at `start` (the first `<` of `<<`), its body and closing line, or -1 when it
 *  is not one. A body may hold quotes and brackets that are text, so reading it as shell would lose the end of the command. */
function heredocEnd(command: string, start: number): number {
    const head = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([A-Za-z0-9_]+))/.exec(command.slice(start, start + 200));
    if (head === null || command[start + 2] === "<") return -1;
    const delimiter = head[2] ?? head[3] ?? head[4] ?? "";
    if (delimiter === "") return -1;
    const bodyStart = command.indexOf("\n", start + head[0].length);
    if (bodyStart < 0) return -1;
    let line = bodyStart + 1;
    while (line <= command.length) {
        const next = command.indexOf("\n", line);
        const end = next < 0 ? command.length : next;
        const text = command.slice(line, end).replace(/\r$/, "");
        if ((head[1] === "-" ? text.replace(/^\t+/, "") : text) === delimiter) return end;
        if (next < 0) break;
        line = next + 1;
    }
    return command.length;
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
        } else if (char === "<" && command[i + 1] === "<") {
            // `$(cat <<'EOF' ... EOF)` is how a long commit message is passed: skip the body, which is text.
            const end = heredocEnd(command, i);
            if (end >= 0) i = end;
            else i++;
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

/** One simple command of a command line, where it runs, and the segment of text it was read from. */
export interface ShellRun {
    /** The program, which is `cd` or `pushd` for a change of folder. Empty when `unreadable`. */
    program: string;
    /** Its words after the program, quotes removed. A command substitution in a word is `$_`. */
    args: string[];
    /** The folder it runs in: undefined when Jig cannot tell (a variable, a pattern). */
    where: string | undefined;
    /** The text it was read from, for a caller that reads the words more closely. */
    segment: Segment;
    /** Text nested too deep to read: a command Jig cannot tell. */
    unreadable?: true;
}

/**
 * What a shell command runs, in order, each where it runs: `cd` moves the commands after it, and `sh -c`, `eval` and command
 * substitutions are read as commands of their own.
 */
export function walkShell(command: string, start: string | undefined, home: string | undefined, depth = 0): ShellRun[] {
    const none: Segment = { text: "", substitutions: [] };
    if (depth > MAX_DEPTH) return [{ program: "", args: [], where: undefined, segment: none, unreadable: true }];
    const runs: ShellRun[] = [];
    let dir = start;
    for (const segment of segmentsOf(joinedLines(command))) {
        for (const inner of segment.substitutions) runs.push(...walkShell(inner, dir, home, depth + 1));
        const run = commandOf(wordsOf(segment.text));
        if (run === undefined) continue;
        const nested =
            run.text ??
            (run.program === "eval" ? run.args.join(" ") : isShell(run.program) ? shellText(run.args) : undefined);
        if (nested !== undefined) {
            // Text nested too deep to read is a command Jig cannot tell, which a hold on the shell holds.
            runs.push(...walkShell(nested, dir, home, depth + 1));
            continue;
        }
        if (run.program === "cd" || run.program === "pushd") dir = changedFolder(dir, run.args, home);
        runs.push({ program: run.program, args: run.args, where: dir, segment });
    }
    return runs;
}
