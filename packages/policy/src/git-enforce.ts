// The git rules, enforced: a shell command an agent runs is read for the git it asks for, and refused when a commit message,
// a new branch name or a protected branch breaks what the `git` section of jig.json says. It is the agent's hook, so the
// person's own terminal is not affected. It reads text and git's own files and runs nothing. A command that is read
// wrongly, or not at all (a script, an alias, a name built from variables), is not judged: this is a rule the agent is
// held to, not a sandbox. Where a message or name cannot be seen, it asks; with no screen to ask on, that is a refusal.
import path from "node:path";
import type { GateVerdict, Operation } from "@clawdbuilder/jig-protocol";
import { gitActsOf } from "./git-commands.ts";
import type { GitAct, Intent, Message, Word } from "./git-commands.ts";
import { branchExists, containingRepo, headBranch, readSmall } from "./git-files.ts";
import { clip, layerSection, protectedMatcher, readGitRules, ruleAllows, ruleRefusal } from "./git-rules.ts";
import type { GitRules, RuleName } from "./git-rules.ts";
import { isInside, pathFrom, realOrResolved, walkShell } from "./shell-walk.ts";
import { errorMessage } from "./values.ts";

/** What a check needs besides the operation. */
export interface GitRulesContext {
    /** The `git` section as it is in effect: the company's laid under yours (`gitSectionOf`). */
    section: unknown;
    /** The session's working folder: where an operation without its own starts. */
    cwd: string;
    /** For `~` in a path. */
    home: string;
}

const own = (record: Readonly<Record<string, unknown>>, name: string): unknown =>
    Object.hasOwn(record, name) ? record[name] : undefined;

/** The `git` section in effect for a loaded configuration: the extended files' section with your own laid over it. */
export function gitSectionOf(config: {
    sectionDefaults: Readonly<Record<string, unknown>>;
    sections: Readonly<Record<string, unknown>>;
}): unknown {
    return layerSection(own(config.sectionDefaults, "git"), own(config.sections, "git"));
}

/** What the section says about naming and protection, as the configuration has it. */
export const gitRulesOf = (config: Parameters<typeof gitSectionOf>[0]): GitRules => readGitRules(gitSectionOf(config));

interface State {
    rules: GitRules;
    isProtected: (branch: string) => string | undefined;
    home: string;
    /** The branch each repository's HEAD is on as the command goes on: a checkout earlier in it moves it. */
    heads: Map<string, string | null | undefined>;
}

const deny = (reason: string): GateVerdict => ({ decision: "deny", reason });
const ask = (reason: string): GateVerdict => ({ decision: "ask", reason });

const hasProtected = (st: State): boolean => st.rules.protected.length > 0 || st.rules.problems.protected !== undefined;
const hasRule = (st: State, name: RuleName): boolean =>
    st.rules.rules[name] !== undefined || st.rules.problems[name] !== undefined;

/** A rule that is set and cannot be read stops what it would judge, and says where to look. */
function unreadable(key: string, what: string, st: State): GateVerdict {
    const problem = (st.rules.problems[key as keyof GitRules["problems"]] ?? [])[0] ?? "";
    return deny(
        `Jig cannot read git.${key} in Jig's settings, so it cannot judge ${what} (${clip(problem, 200)}). Ask the person to run \`jig doctor\`.`,
    );
}

const cannotSee = (what: string, rule: string, how: string): GateVerdict =>
    ask(
        `Jig cannot see ${what} in this command (${how}), so it cannot check it against ${rule}. Write it out in the command.`,
    );

// Where HEAD is --------------------------------------------------------------------------------------------------------

type Head = { repo: string } | "unknown" | undefined;

/** The repository a git run works in: undefined for a folder that is no repository (git itself will refuse). */
function repoOf(act: GitAct): Head {
    if (act.where === undefined) return "unknown";
    const repo = containingRepo(act.where);
    return repo === undefined ? undefined : { repo };
}

function branchOf(repo: string, st: State): string | null | undefined {
    if (!st.heads.has(repo)) st.heads.set(repo, headBranch(repo));
    return st.heads.get(repo);
}

const lostFolder = (what: string): GateVerdict =>
    ask(
        `Jig cannot tell which folder this git command works in, so it cannot check ${what}. Use a plain path with cd or git -C.`,
    );

/** Refuses a command that changes the branch HEAD is on, when that branch is protected. */
function onProtectedHead(what: string, act: GitAct, st: State): GateVerdict | undefined {
    if (!hasProtected(st)) return undefined;
    if (st.rules.problems.protected !== undefined) return unreadable("protected", what, st);
    const head = repoOf(act);
    if (head === undefined) return undefined;
    if (head === "unknown") return lostFolder("the protected branches (git.protected)");
    const branch = branchOf(head.repo, st);
    if (branch === undefined)
        return ask(
            `Jig cannot read which branch ${clip(path.basename(head.repo))} is on, so it cannot check git.protected.`,
        );
    if (branch === null || st.isProtected(branch) === undefined) return undefined;
    const example = st.rules.rules.branchName?.examples.pass[0] ?? "<name>";
    return deny(
        `Jig refuses ${what}: ${clip(branch)} is a protected branch (git.protected in Jig's settings). Work on a branch of your own, such as: git switch -c ${example}`,
    );
}

const protectedWords = (name: string): string =>
    `${clip(name)} is a protected branch (git.protected in Jig's settings)`;

// Commit messages ------------------------------------------------------------------------------------------------------

/** A message as git keeps it: no blank lines at the start, none at the end, no spaces at the end of a line. */
const cleaned = (text: string): string =>
    text
        .replace(/^(?:[ \t]*\r?\n)+/, "")
        .replace(/[ \t]+$/gm, "")
        .trimEnd();

function messageFile(file: Word, act: GitAct, st: State): GateVerdict | string {
    if (act.where === undefined) return lostFolder("the commit message file");
    const repo = containingRepo(act.where);
    const target = pathFrom(act.where, file.text, st.home);
    if (target === undefined || repo === undefined || !isInside(realOrResolved(target), realOrResolved(repo))) {
        return ask(
            `Jig cannot read the commit message file ${clip(file.text)}: only a file inside the repository is read, so it cannot check git.commitMessage.`,
        );
    }
    const text = readSmall(target);
    if (text === undefined) {
        return ask(
            `Jig cannot read the commit message file ${clip(file.text)} (missing, or too large), so it cannot check git.commitMessage.`,
        );
    }
    return text;
}

function judgeMessage(message: Message, act: GitAct, st: State): GateVerdict | undefined {
    const rule = st.rules.rules.commitMessage;
    if (rule === undefined) return unreadable("commitMessage", "this commit", st);
    let text: string | undefined;
    switch (message.how) {
        case "reuse":
            // git takes the message of a commit that exists, and it was judged when it was made.
            return undefined;
        case "editor":
            return deny(
                `Jig refuses this commit: it would open an editor for the message, which Jig cannot see. Give the message with -m or -F so it can be checked. ${rule.sentence}`,
            );
        case "stdin":
            return ask(
                "Jig cannot see a commit message that comes from standard input, so it cannot check it against git.commitMessage. Give it with -m, or with -F and a file inside the repository.",
            );
        case "unknown":
            return cannotSee("the commit message", "git.commitMessage", "the shell fills it in when it runs");
        case "file": {
            const read = messageFile(message.file, act, st);
            if (typeof read !== "string") return read;
            text = read;
            break;
        }
        default:
            text = message.text;
    }
    const given = cleaned(text);
    return ruleAllows(rule, given) ? undefined : deny(ruleRefusal(rule, given, "this commit"));
}

// Branch names ---------------------------------------------------------------------------------------------------------

/** A name that is about to exist must follow `git.branchName`. */
function judgeNewName(name: Word, what: string, st: State): GateVerdict | undefined {
    if (!hasRule(st, "branchName")) return undefined;
    if (name.dynamic) return cannotSee("the branch name", "git.branchName", "the shell fills it in when it runs");
    const rule = st.rules.rules.branchName;
    if (rule === undefined) return unreadable("branchName", what, st);
    return ruleAllows(rule, name.text) ? undefined : deny(ruleRefusal(rule, name.text, what));
}

/** A protected name that a command takes away, resets or overwrites. */
function judgeProtectedName(name: Word, verb: string, st: State): GateVerdict | undefined {
    if (!hasProtected(st)) return undefined;
    if (st.rules.problems.protected !== undefined) return unreadable("protected", verb, st);
    if (name.dynamic) return cannotSee("the branch name", "git.protected", "the shell fills it in when it runs");
    return st.isProtected(name.text) === undefined
        ? undefined
        : deny(`Jig refuses ${verb}: ${protectedWords(name.text)}.`);
}

// Push -----------------------------------------------------------------------------------------------------------------

interface Refspec {
    src: string;
    dst: string;
}

/** The two sides of a refspec: `HEAD:name`, `name`, `+name`, `:name` (take it away). `head` is the branch HEAD is on. */
function refspecOf(text: string, head: string | null | undefined): Refspec {
    const plain = text.startsWith("+") ? text.slice(1) : text;
    const colon = plain.indexOf(":");
    const src = colon < 0 ? plain : plain.slice(0, colon);
    const dst = colon < 0 ? (src === "HEAD" ? (head ?? "") : src) : plain.slice(colon + 1);
    return { src, dst: dst.startsWith("refs/heads/") ? dst.slice("refs/heads/".length) : dst };
}

/** A push with no branch named sends the current one: refused when that is protected. */
function judgeCurrentPush(head: Head, current: string | null | undefined, st: State): GateVerdict | undefined {
    if (head === undefined) return undefined;
    if (head === "unknown") return lostFolder("the protected branches (git.protected)");
    if (current === undefined) return ask("Jig cannot read which branch HEAD is on, so it cannot check git.protected.");
    if (current !== null && st.isProtected(current) !== undefined) {
        return deny(
            `Jig refuses this push: ${protectedWords(current)}. Push a branch of your own and open a pull request.`,
        );
    }
    return undefined;
}

/** One branch a push names (`main`, `HEAD:main`, `:main` to delete): a protected one is refused, and a new name is judged. */
function judgeRefspec(
    word: Word,
    intent: Extract<Intent, { kind: "push" }>,
    current: string | null | undefined,
    st: State,
): GateVerdict | undefined {
    if (word.dynamic)
        return cannotSee(
            "the branch to push",
            "git.protected and git.branchName",
            "the shell fills it in when it runs",
        );
    const { src, dst } = intent.delete
        ? { src: "", dst: word.text.replace(/^refs\/heads\//, "") }
        : refspecOf(word.text, current);
    if (dst.includes("*") && hasProtected(st)) {
        return deny(
            "Jig refuses this push: a pattern could take in protected branches (git.protected in Jig's settings). Name the branch to push.",
        );
    }
    if (dst === "" || dst.startsWith("refs/")) return undefined;
    if (hasProtected(st)) {
        if (st.rules.problems.protected !== undefined) return unreadable("protected", "this push", st);
        if (st.isProtected(dst) !== undefined) {
            const what = intent.delete || src === "" ? "this delete" : "this push";
            const next =
                intent.delete || src === ""
                    ? "A protected branch is not deleted from here."
                    : "Push a branch of your own and open a pull request.";
            return deny(`Jig refuses ${what}: ${protectedWords(dst)}. ${next}`);
        }
    }
    // A name given on the command line that is not the branch's own name is a new name on the remote.
    if (!intent.delete && src !== "" && src !== dst)
        return judgeNewName({ text: dst, dynamic: false }, "this new branch", st);
    return undefined;
}

function judgePush(intent: Extract<Intent, { kind: "push" }>, act: GitAct, st: State): GateVerdict | undefined {
    const naming = hasRule(st, "branchName");
    if (!hasProtected(st) && !naming) return undefined;
    if ((intent.all || intent.mirror) && hasProtected(st)) {
        if (st.rules.problems.protected !== undefined) return unreadable("protected", "this push", st);
        return deny(
            `Jig refuses this push: --${intent.mirror ? "mirror" : "all"} would push every branch, the protected ones too (git.protected in Jig's settings). Name the branch to push.`,
        );
    }
    const head = repoOf(act);
    const current = typeof head === "object" ? branchOf(head.repo, st) : undefined;
    const words = intent.refspecs.filter((word, index, all) => word.text !== "tag" && all[index - 1]?.text !== "tag");
    if (words.length === 0 && !intent.delete && hasProtected(st)) return judgeCurrentPush(head, current, st);
    for (const word of words) {
        const verdict = judgeRefspec(word, intent, current, st);
        if (verdict !== undefined) return verdict;
    }
    return undefined;
}

// One intent -----------------------------------------------------------------------------------------------------------

function moveHead(intent: Extract<Intent, { kind: "switch" }>, act: GitAct, st: State): void {
    const head = repoOf(act);
    if (typeof head !== "object") return;
    const { name } = intent;
    if (name === undefined || name.dynamic) st.heads.set(head.repo, undefined);
    // A name that is no branch is a file or a commit, which leaves HEAD where it is. A protected name is taken as a branch
    // whether it is there yet or not, since git may make it from the remote.
    else if (intent.created || st.isProtected(name.text) !== undefined || branchExists(head.repo, name.text)) {
        st.heads.set(head.repo, name.text);
    }
}

function judgeIntent(intent: Intent, act: GitAct, st: State): GateVerdict | undefined {
    switch (intent.kind) {
        case "commit": {
            const held = onProtectedHead("this commit", act, st);
            if (held !== undefined) return held;
            if (!hasRule(st, "commitMessage")) return undefined;
            let pending: GateVerdict | undefined;
            for (const message of intent.messages) {
                const verdict = judgeMessage(message, act, st);
                if (verdict?.decision === "deny") return verdict;
                pending ??= verdict;
            }
            return pending;
        }
        case "create":
            return (
                (intent.force ? judgeProtectedName(intent.name, "to reset this branch", st) : undefined) ??
                judgeNewName(intent.name, "this new branch", st)
            );
        case "delete": {
            for (const name of intent.names) {
                const verdict = judgeProtectedName(name, "to delete this branch", st);
                if (verdict !== undefined) return verdict;
            }
            return undefined;
        }
        case "rename": {
            const from = intent.from;
            if (from !== undefined) {
                if (!intent.copy) {
                    const gone = judgeProtectedName(from, "to rename this branch", st);
                    if (gone !== undefined) return gone;
                }
            } else if (!intent.copy) {
                const gone = onProtectedHead("this rename", act, st);
                if (gone !== undefined) return gone;
            }
            return (
                judgeProtectedName(intent.to, "to overwrite this branch", st) ??
                judgeNewName(intent.to, "this new branch name", st)
            );
        }
        case "switch":
            moveHead(intent, act, st);
            return undefined;
        case "push":
            return judgePush(intent, act, st);
        case "advance": {
            if (intent.branch !== undefined) return judgeProtectedName(intent.branch, `this ${intent.verb}`, st);
            return onProtectedHead(`this ${intent.verb}`, act, st);
        }
    }
}

/**
 * Whether a shell command breaks the git rules: a deny that says the rule in words, an ask for what Jig cannot see, or
 * undefined. A rule that is set in `jig.json` and cannot be read stops the commands it would judge, so a typo is never a
 * rule that is quietly off. Never throws.
 */
export function checkGitRules(op: Operation, ctx: GitRulesContext): GateVerdict | undefined {
    if (op.kind !== "shell.exec" || !/\bgit\b/.test(op.command)) return undefined;
    try {
        const rules = readGitRules(ctx.section);
        const set = Object.keys(rules.rules).length + Object.keys(rules.problems).length + rules.protected.length;
        if (set === 0) return undefined;
        const cwd = op.cwd !== undefined && op.cwd !== "" ? path.resolve(ctx.cwd, op.cwd) : ctx.cwd;
        const runs = walkShell(op.command, cwd, ctx.home);
        const st: State = { rules, isProtected: protectedMatcher(rules.protected), home: ctx.home, heads: new Map() };
        let pending: GateVerdict | undefined;
        if (runs.some((run) => run.unreadable === true)) {
            pending = ask(
                "Jig cannot read this command, which nests shells too deep, so it cannot check it against the git rules.",
            );
        }
        for (const act of gitActsOf(runs, ctx.home)) {
            for (const intent of act.intents) {
                const verdict = judgeIntent(intent, act, st);
                if (verdict?.decision === "deny") return verdict;
                pending ??= verdict;
            }
        }
        return pending;
    } catch (error) {
        return deny(`Jig could not check the git rules, so this command is blocked: ${clip(errorMessage(error), 200)}`);
    }
}
