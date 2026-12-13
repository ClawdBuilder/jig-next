// What a git command asks for, read from its words: a commit and where its message comes from, a branch that is made,
// moved or deleted, a push and what it names, a merge. It reads text and runs nothing, so what the shell fills in when it
// runs (a variable, a command substitution) is a word marked `dynamic`: its value is not known. `git-enforce.ts` judges
// what is read here. It is the reading of a person skimming a command, so a script file or an alias is not seen.
import path from "node:path";
import { gitPlace } from "./shell-walk.ts";
import type { Segment, ShellRun } from "./shell-walk.ts";

/** One word of a command. `dynamic` is true when the shell fills part of it in, so its text is not what git will see. */
export interface Word {
    text: string;
    dynamic: boolean;
}

/** Where a commit's message comes from. */
export type Message =
    | { how: "text"; text: string }
    | { how: "file"; file: Word }
    | { how: "stdin" }
    | { how: "editor" }
    | { how: "reuse" }
    | { how: "unknown" };

export type Intent =
    | { kind: "commit"; messages: Message[] }
    /** A branch made, or reset when `force`: checkout -b, switch -c, branch <name>, worktree add -b. */
    | { kind: "create"; name: Word; force: boolean }
    | { kind: "delete"; names: Word[] }
    /** `from` is the current branch when it is not given. `copy` leaves the old name in place. */
    | { kind: "rename"; from: Word | undefined; to: Word; copy: boolean }
    /** HEAD moves to a branch: checkout and switch. `name` is undefined for a detached HEAD or a branch Jig cannot tell. */
    | { kind: "switch"; name: Word | undefined; created: boolean }
    | { kind: "push"; refspecs: Word[]; delete: boolean; all: boolean; mirror: boolean }
    /** A command that adds to the current branch or changes it: merge, rebase, cherry-pick, revert, am. */
    | { kind: "advance"; verb: string; branch?: Word };

/** What one `git` run asks for, and where it works. */
export interface GitAct {
    where: string | undefined;
    sub: string;
    intents: Intent[];
}

// Words ------------------------------------------------------------------------------------------------------------------

/**
 * A here-document given to `cat` inside `$(...)`, as the text the command substitution makes: how an agent passes a long
 * commit message. Undefined for anything else, and for an unquoted one that holds a `$`, a backquote or a backslash, which
 * the shell would change.
 */
function heredocText(substitution: string): string | undefined {
    const head = /^\s*cat\s+<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|([A-Za-z0-9_]+))[ \t]*\r?\n/.exec(substitution);
    if (head === null) return undefined;
    const delimiter = head[2] ?? head[3] ?? head[4] ?? "";
    const lines = substitution.slice(head[0].length).split("\n");
    const strip = (line: string): string => (head[1] === "-" ? line.replace(/^\t+/, "") : line).replace(/\r$/, "");
    const end = lines.findIndex((line) => strip(line) === delimiter);
    if (delimiter === "" || end < 0 || lines.slice(end + 1).some((line) => line.trim() !== "")) return undefined;
    const body = lines.slice(0, end).map(head[1] === "-" ? (line) => line.replace(/^\t+/, "") : (line) => line);
    const text = body.join("\n");
    if (head[4] !== undefined && /[$`\\]/.test(text)) return undefined;
    // A command substitution drops the line breaks at its end.
    return text.replace(/\n+$/, "");
}

/** The words of a segment, as `wordsOf` reads them, with each marked when the shell would fill something in. */
export function richWords(segment: Segment): Word[] {
    const { text, substitutions } = segment;
    const words: Word[] = [];
    let word = "";
    let dynamic = false;
    let started = false;
    let quote: string | undefined;
    let next = 0;
    const push = (): void => {
        if (started) words.push({ text: word, dynamic });
        word = "";
        dynamic = false;
        started = false;
    };
    for (let i = 0; i < text.length; i++) {
        const char = text.charAt(i);
        if (quote !== "'" && char === "\\") {
            const after = text.charAt(i + 1);
            if (quote === '"' && !['"', "\\", "$", "`"].includes(after)) word += char;
            else {
                word += after;
                i++;
            }
            started = true;
        } else if (quote === "'") {
            if (char === "'") quote = undefined;
            else word += char;
        } else if (char === "$") {
            const after = text.charAt(i + 1);
            started = true;
            if (after === "_") {
                // A command substitution was taken out of the text and left `$_`. A here-document is its own text.
                const given = substitutions[next++];
                const literal = given === undefined ? undefined : heredocText(given);
                if (literal === undefined) {
                    dynamic = true;
                    word += "$_";
                } else word += literal;
                i++;
            } else if (after === "'" && quote === undefined) {
                // $'text' is ANSI-C quoting: the text is what it says, bar its escapes.
            } else if (/[A-Za-z_{(0-9@*#?!-]/.test(after)) {
                dynamic = true;
                word += char;
            } else word += char;
        } else if (quote === '"') {
            if (char === '"') quote = undefined;
            else word += char;
        } else if (char === '"' || char === "'") {
            quote = char;
            started = true;
        } else if (/\s/.test(char)) push();
        else {
            word += char;
            started = true;
        }
    }
    push();
    return words;
}

// Options -----------------------------------------------------------------------------------------------------------------

interface Option {
    /** The long name without dashes, or the one letter of a short option. */
    name: string;
    value?: Word;
}

interface Table {
    /** Every long option of the command, so that an abbreviation such as `--mess` is read as git reads it. */
    long: readonly string[];
    /** The options that take a value, long names and letters. */
    valued: readonly string[];
    /** Short options whose value is attached to them or absent (`-S`, `-u`): the rest of the word is not more options. */
    attached?: readonly string[];
}

interface Scanned {
    options: Option[];
    /** The words that are not options, before a `--`. */
    positionals: Word[];
    /** Whether a `--` was there, after which come paths (and, for push, refspecs). */
    dashes: boolean;
    /** The words after the `--`. */
    after: Word[];
}

const has = (scanned: Scanned, ...names: string[]): boolean => scanned.options.some((one) => names.includes(one.name));
const firstValue = (scanned: Scanned, ...names: string[]): Word | undefined =>
    scanned.options.find((one) => names.includes(one.name) && one.value !== undefined)?.value;
const valuesOf = (scanned: Scanned, ...names: string[]): Word[] =>
    scanned.options.flatMap((one) => (names.includes(one.name) && one.value !== undefined ? [one.value] : []));

/** git takes a long option that is the start of exactly one: `--mess` is `--message`. */
function longName(name: string, table: Table): string {
    if (table.long.includes(name)) return name;
    const found = table.long.filter((one) => one.startsWith(name));
    return found.length === 1 ? (found[0] as string) : name;
}

/** Splits words into options, with the value each takes, and the rest. Short options may be grouped (`-am "text"`). */
function scan(words: readonly Word[], table: Table): Scanned {
    const out: Scanned = { options: [], positionals: [], dashes: false, after: [] };
    for (let i = 0; i < words.length; i++) {
        const word = words[i] as Word;
        const { text } = word;
        if (text === "--") {
            out.dashes = true;
            out.after = words.slice(i + 1);
            break;
        }
        if (text.startsWith("--")) {
            const equals = text.indexOf("=");
            const name = longName(equals < 0 ? text.slice(2) : text.slice(2, equals), table);
            if (equals >= 0) out.options.push({ name, value: { text: text.slice(equals + 1), dynamic: word.dynamic } });
            else if (table.valued.includes(name) && i + 1 < words.length)
                out.options.push({ name, value: words[++i] as Word });
            else out.options.push({ name });
        } else if (text.length > 1 && text.startsWith("-")) {
            for (let at = 1; at < text.length; at++) {
                const letter = text.charAt(at);
                if (table.valued.includes(letter)) {
                    const rest = text.slice(at + 1);
                    if (rest !== "") out.options.push({ name: letter, value: { text: rest, dynamic: word.dynamic } });
                    else if (i + 1 < words.length) out.options.push({ name: letter, value: words[++i] as Word });
                    else out.options.push({ name: letter });
                    break;
                }
                out.options.push({ name: letter });
                if (table.attached?.includes(letter) === true) break;
            }
        } else out.positionals.push(word);
    }
    return out;
}

// Commit ------------------------------------------------------------------------------------------------------------------

const COMMIT: Table = {
    long: [
        "all",
        "allow-empty",
        "allow-empty-message",
        "amend",
        "author",
        "branch",
        "cleanup",
        "date",
        "dry-run",
        "edit",
        "file",
        "fixup",
        "gpg-sign",
        "include",
        "interactive",
        "long",
        "message",
        "no-edit",
        "no-gpg-sign",
        "no-post-rewrite",
        "no-signoff",
        "no-status",
        "no-verify",
        "null",
        "only",
        "patch",
        "pathspec-from-file",
        "pathspec-file-nul",
        "porcelain",
        "quiet",
        "reedit-message",
        "reset-author",
        "reuse-message",
        "short",
        "signoff",
        "squash",
        "status",
        "template",
        "trailer",
        "untracked-files",
        "verbose",
        "verify",
    ],
    valued: [
        "message",
        "file",
        "reuse-message",
        "reedit-message",
        "fixup",
        "squash",
        "template",
        "author",
        "date",
        "cleanup",
        "trailer",
        "pathspec-from-file",
        "m",
        "F",
        "C",
        "c",
        "t",
    ],
    attached: ["u", "S"],
};

function commitIntent(args: readonly Word[]): Intent {
    const scanned = scan(args, COMMIT);
    const messages: Message[] = [];
    const texts = valuesOf(scanned, "message", "m");
    if (texts.length > 0) {
        // Every -m is a paragraph, and git joins them with a blank line.
        messages.push(
            texts.some((one) => one.dynamic)
                ? { how: "unknown" }
                : { how: "text", text: texts.map((one) => one.text).join("\n\n") },
        );
    }
    for (const file of valuesOf(scanned, "file", "F")) {
        messages.push(file.text === "-" ? { how: "stdin" } : file.dynamic ? { how: "unknown" } : { how: "file", file });
    }
    const edits = has(scanned, "edit", "e");
    // A message that git takes from a commit: it was judged when it was made, and Jig cannot read it here.
    const reused =
        has(scanned, "reuse-message", "C") ||
        has(scanned, "fixup", "squash") ||
        (has(scanned, "amend") && has(scanned, "no-edit"));
    if (messages.length === 0) messages.push(reused && !edits ? { how: "reuse" } : { how: "editor" });
    else if (edits) messages.push({ how: "editor" });
    return { kind: "commit", messages };
}

// Branches ----------------------------------------------------------------------------------------------------------------

const BRANCH: Table = {
    long: [
        "abbrev",
        "all",
        "column",
        "contains",
        "copy",
        "create-reflog",
        "delete",
        "edit-description",
        "force",
        "format",
        "ignore-case",
        "list",
        "merged",
        "move",
        "no-color",
        "color",
        "no-column",
        "no-contains",
        "no-merged",
        "no-track",
        "omit-empty",
        "points-at",
        "quiet",
        "recurse-submodules",
        "remotes",
        "set-upstream-to",
        "show-current",
        "sort",
        "track",
        "unset-upstream",
        "verbose",
    ],
    valued: ["set-upstream-to", "sort", "format", "abbrev", "points-at", "u"],
};

/** The options of `git branch` that make it list, show or set something, not make a branch. */
const BRANCH_READS = [
    "l",
    "list",
    "a",
    "all",
    "r",
    "remotes",
    "v",
    "verbose",
    "show-current",
    "contains",
    "no-contains",
    "merged",
    "no-merged",
    "points-at",
    "set-upstream-to",
    "u",
    "unset-upstream",
    "edit-description",
];

function branchIntents(args: readonly Word[]): Intent[] {
    const scanned = scan(args, BRANCH);
    const names = scanned.positionals;
    if (has(scanned, "d", "D", "delete")) {
        // `-r` takes out remote-tracking names, which only changes this machine's view.
        return has(scanned, "r", "remotes") ? [] : [{ kind: "delete", names }];
    }
    const copy = has(scanned, "c", "C", "copy");
    if (has(scanned, "m", "M", "move") || copy) {
        const [first, second] = names;
        if (first === undefined) return [];
        return [{ kind: "rename", from: second === undefined ? undefined : first, to: second ?? first, copy }];
    }
    if (has(scanned, ...BRANCH_READS)) return [];
    const [name] = names;
    return name === undefined ? [] : [{ kind: "create", name, force: has(scanned, "f", "force") }];
}

const CHECKOUT: Table = {
    long: [
        "detach",
        "force",
        "guess",
        "ignore-other-worktrees",
        "merge",
        "no-guess",
        "no-track",
        "orphan",
        "overlay",
        "patch",
        "progress",
        "quiet",
        "track",
        "conflict",
        "pathspec-from-file",
        "recurse-submodules",
        "theirs",
        "ours",
    ],
    valued: ["orphan", "pathspec-from-file", "b", "B"],
};
const SWITCH: Table = {
    long: [
        "create",
        "force-create",
        "detach",
        "discard-changes",
        "force",
        "guess",
        "ignore-other-worktrees",
        "merge",
        "no-guess",
        "no-track",
        "orphan",
        "progress",
        "quiet",
        "recurse-submodules",
        "track",
        "conflict",
    ],
    valued: ["create", "force-create", "orphan", "c", "C"],
};

/** What a branch name given to checkout or switch does to HEAD: `-` is the branch before, which Jig cannot tell. */
function moved(word: Word | undefined, created = false): Intent {
    const unknown = word === undefined || word.text === "-" || word.text.startsWith("@{");
    return { kind: "switch", name: unknown ? undefined : word, created };
}

function checkoutIntents(args: readonly Word[], sub: "checkout" | "switch"): Intent[] {
    const scanned = scan(args, sub === "checkout" ? CHECKOUT : SWITCH);
    const made =
        sub === "checkout"
            ? (firstValue(scanned, "b") ?? firstValue(scanned, "B") ?? firstValue(scanned, "orphan"))
            : (firstValue(scanned, "c", "create", "C", "force-create") ?? firstValue(scanned, "orphan"));
    if (made !== undefined) {
        const force = has(scanned, "B", "C", "force-create");
        return [{ kind: "create", name: made, force }, moved(made, true)];
    }
    if (has(scanned, "detach", "d", "p", "patch") || (sub === "checkout" && scanned.dashes)) {
        return has(scanned, "detach", "d") ? [{ kind: "switch", name: undefined, created: false }] : [];
    }
    const [name] = scanned.positionals;
    return name === undefined ? [] : [moved(name)];
}

const WORKTREE: Table = {
    long: [
        "checkout",
        "detach",
        "force",
        "guess-remote",
        "lock",
        "no-checkout",
        "no-guess-remote",
        "no-track",
        "orphan",
        "quiet",
        "reason",
        "track",
    ],
    valued: ["reason", "b", "B"],
};

function worktreeIntents(args: readonly Word[]): Intent[] {
    if (args[0]?.text !== "add") return [];
    const scanned = scan(args.slice(1), WORKTREE);
    const named = firstValue(scanned, "b") ?? firstValue(scanned, "B");
    if (named !== undefined) return [{ kind: "create", name: named, force: has(scanned, "B") }];
    // With no commit to start from, git makes a branch named after the folder.
    const [folder, commit] = scanned.positionals;
    if (folder === undefined || commit !== undefined || has(scanned, "detach", "orphan")) return [];
    const base = path.basename(folder.text.replace(/\/+$/, ""));
    return base === "" ? [] : [{ kind: "create", name: { text: base, dynamic: folder.dynamic }, force: false }];
}

// Push --------------------------------------------------------------------------------------------------------------------

const PUSH: Table = {
    long: [
        "all",
        "atomic",
        "branches",
        "delete",
        "dry-run",
        "exec",
        "follow-tags",
        "force",
        "force-if-includes",
        "force-with-lease",
        "ipv4",
        "ipv6",
        "mirror",
        "no-force-if-includes",
        "no-force-with-lease",
        "no-recurse-submodules",
        "no-thin",
        "no-verify",
        "porcelain",
        "progress",
        "prune",
        "push-option",
        "quiet",
        "receive-pack",
        "recurse-submodules",
        "repo",
        "set-upstream",
        "signed",
        "tags",
        "thin",
        "verbose",
        "verify",
    ],
    valued: ["repo", "receive-pack", "exec", "push-option", "o"],
};

function pushIntent(args: readonly Word[]): Intent {
    const scanned = scan(args, PUSH);
    // The first word is the remote, unless `--repo` named it.
    const named = [...scanned.positionals, ...scanned.after];
    const refspecs = has(scanned, "repo") ? named : named.slice(1);
    return {
        kind: "push",
        refspecs,
        delete: has(scanned, "d", "delete"),
        all: has(scanned, "all", "branches"),
        mirror: has(scanned, "mirror"),
    };
}

// What adds to a branch ---------------------------------------------------------------------------------------------------

const ADVANCE: Readonly<Record<string, Table>> = {
    merge: {
        long: [
            "abort",
            "continue",
            "quit",
            "message",
            "file",
            "strategy",
            "strategy-option",
            "into-name",
            "ff-only",
            "no-ff",
            "ff",
            "squash",
            "no-commit",
            "commit",
            "edit",
            "no-edit",
            "cleanup",
            "signoff",
            "verify",
            "no-verify",
            "gpg-sign",
            "quiet",
            "verbose",
            "stat",
            "no-stat",
            "autostash",
            "no-autostash",
            "allow-unrelated-histories",
            "rerere-autoupdate",
            "no-rerere-autoupdate",
            "progress",
            "no-progress",
            "overwrite-ignore",
            "no-overwrite-ignore",
            "log",
            "no-log",
            "verify-signatures",
            "no-verify-signatures",
            "summary",
            "no-summary",
        ],
        valued: ["message", "file", "strategy", "strategy-option", "into-name", "m", "F", "s", "X", "S"],
    },
    rebase: {
        long: [
            "abort",
            "continue",
            "quit",
            "skip",
            "edit-todo",
            "show-current-patch",
            "onto",
            "root",
            "strategy",
            "strategy-option",
            "exec",
            "empty",
            "interactive",
            "autosquash",
            "no-autosquash",
            "autostash",
            "no-autostash",
            "keep-base",
            "fork-point",
            "no-fork-point",
            "update-refs",
            "no-update-refs",
            "rebase-merges",
            "no-rebase-merges",
            "reapply-cherry-picks",
            "no-reapply-cherry-picks",
            "merge",
            "apply",
            "force-rebase",
            "no-ff",
            "signoff",
            "committer-date-is-author-date",
            "ignore-date",
            "reset-author-date",
            "quiet",
            "verbose",
            "stat",
            "no-stat",
            "verify",
            "no-verify",
            "whitespace",
            "gpg-sign",
            "no-gpg-sign",
            "trailer",
            "keep-empty",
            "no-keep-empty",
            "rerere-autoupdate",
            "no-rerere-autoupdate",
            "reschedule-failed-exec",
            "no-reschedule-failed-exec",
            "ignore-whitespace",
        ],
        valued: ["onto", "strategy", "strategy-option", "exec", "empty", "whitespace", "trailer", "s", "X", "x", "C"],
    },
    "cherry-pick": {
        long: [
            "abort",
            "continue",
            "quit",
            "skip",
            "mainline",
            "strategy",
            "strategy-option",
            "edit",
            "no-commit",
            "signoff",
            "ff",
            "allow-empty",
            "allow-empty-message",
            "keep-redundant-commits",
            "empty",
            "gpg-sign",
            "no-gpg-sign",
            "rerere-autoupdate",
            "no-rerere-autoupdate",
            "cleanup",
            "append-commit-name",
        ],
        valued: ["mainline", "strategy", "strategy-option", "empty", "cleanup", "m", "s", "X"],
    },
    revert: {
        long: [
            "abort",
            "continue",
            "quit",
            "skip",
            "mainline",
            "strategy",
            "strategy-option",
            "edit",
            "no-edit",
            "no-commit",
            "signoff",
            "gpg-sign",
            "no-gpg-sign",
            "rerere-autoupdate",
            "no-rerere-autoupdate",
            "cleanup",
            "reference",
        ],
        valued: ["mainline", "strategy", "strategy-option", "cleanup", "m", "s", "X"],
    },
    am: {
        long: [
            "abort",
            "continue",
            "quit",
            "skip",
            "resolved",
            "show-current-patch",
            "directory",
            "exclude",
            "include",
            "whitespace",
            "keep",
            "keep-non-patch",
            "signoff",
            "three-way",
            "message-id",
            "quiet",
            "utf8",
            "no-utf8",
            "keep-cr",
            "no-keep-cr",
            "scissors",
            "no-scissors",
            "patch-format",
            "reject",
            "committer-date-is-author-date",
            "ignore-date",
            "rerere-autoupdate",
            "gpg-sign",
            "no-gpg-sign",
            "empty",
            "interactive",
        ],
        valued: ["directory", "exclude", "include", "whitespace", "patch-format", "empty", "p", "C"],
    },
};

function advanceIntent(args: readonly Word[], verb: string): Intent[] {
    const scanned = scan(args, ADVANCE[verb] as Table);
    // Backing out of something half done adds nothing.
    if (has(scanned, "abort", "quit")) return [];
    // `git rebase <upstream> <branch>` switches to the branch first, so it is the branch that changes.
    const branch = verb === "rebase" && scanned.positionals.length >= 2 ? scanned.positionals.at(-1) : undefined;
    return [{ kind: "advance", verb, ...(branch === undefined ? {} : { branch }) }];
}

// Reading a command -----------------------------------------------------------------------------------------------------

/** What one `git` run asks for. Undefined when the run is not git, or is a git command the rules say nothing about. */
function actOf(run: ShellRun, home: string | undefined): GitAct | undefined {
    if (run.program !== "git" || run.unreadable === true) return undefined;
    // The words after the program, with what the shell fills in marked: the same count as `run.args`, taken from the end.
    const rich = richWords(run.segment);
    const args = rich.slice(Math.max(0, rich.length - run.args.length));
    const { where, sub } = gitPlace(run.args, run.where, home);
    const word = args[sub];
    if (word === undefined || word.dynamic) return undefined;
    const rest = args.slice(sub + 1);
    const intents = intentsOf(word.text, rest);
    return intents.length === 0 ? undefined : { where, sub: word.text, intents };
}

function intentsOf(sub: string, rest: readonly Word[]): Intent[] {
    switch (sub) {
        case "commit":
            return [commitIntent(rest)];
        case "branch":
            return branchIntents(rest);
        case "checkout":
        case "switch":
            return checkoutIntents(rest, sub);
        case "worktree":
            return worktreeIntents(rest);
        case "push":
            return [pushIntent(rest)];
        case "merge":
        case "rebase":
        case "cherry-pick":
        case "revert":
        case "am":
            return advanceIntent(rest, sub);
        default:
            return [];
    }
}

/** The git runs of a command that the rules may judge, in the order they run, each with where it works. */
export function gitActsOf(runs: readonly ShellRun[], home: string | undefined): GitAct[] {
    return runs.flatMap((run) => {
        const act = actOf(run, home);
        return act === undefined ? [] : [act];
    });
}
