// The rules of the `git` section that say how things are named: branches, commit messages and pull request titles, and the
// branches that are protected. A rule is a template (see git-templates.ts) or a regular expression written by hand, which
// stays accepted and is shown as a custom pattern. Pure: the hook, the gateway, the CLI and the connector all read a
// section through here, so a rule means the same everywhere and a bad one is reported the same way.
import {
    anyCase,
    describeFormat,
    escapeRegExp,
    formatsSource,
    MAX_FORMATS,
    orList,
    parseFormat,
    plainOr,
    readTicketKeys,
    sampleName,
    sampleTicket,
    ticketPattern,
    ticketSentence,
    usesTicket,
} from "./git-templates.ts";
import type { Node } from "./git-templates.ts";
import { validateAccounts } from "./git-accounts.ts";
import { isObject, unknownFieldMessage } from "./values.ts";

export type RuleName = "branchName" | "commitMessage" | "prTitle";
export const RULE_NAMES: readonly RuleName[] = ["branchName", "commitMessage", "prTitle"];

/** What a rule's object may hold. A pull request title is judged by what it starts with and nothing else. */
const RULE_KEYS: Readonly<Record<RuleName, readonly string[]>> = {
    branchName: ["formats"],
    commitMessage: ["startsWith", "forbid"],
    prTitle: ["startsWith"],
};
const EXAMPLE_OF: Readonly<Record<RuleName, string>> = {
    branchName: '{ "formats": ["feature/{ticket}"] }',
    commitMessage: '{ "startsWith": "ticket" }',
    prTitle: '{ "startsWith": "ticket" }',
};
const SUBJECT: Readonly<Record<RuleName, string>> = {
    branchName: "A branch",
    commitMessage: "A commit message",
    prTitle: "A pull request title",
};
const MAX_FORBID = 10;
const MAX_FORBID_LENGTH = 100;
const MAX_PATTERN_LENGTH = 1000;
/** A message longer than this is not tested: a rule is about the start of a message and a few words in it. */
const MAX_TESTED = 100_000;

/** A rule as it judges a text. */
export interface GitRule {
    name: RuleName;
    /** `template` when the rule was written as one; `custom` for a regular expression written by hand. */
    kind: "template" | "custom";
    /** What a text must match. For a template, the one Jig compiled. */
    regex: RegExp;
    /** The rule in words, with what a ticket is when it uses one. A custom pattern is only called that. */
    sentence: string;
    /** Names or messages that pass and that do not, made from a template. A custom pattern has none. */
    examples: { pass: string[]; fail: string[] };
    usesTicket: boolean;
    /** For a message that must start with a ticket: what its start is held to. */
    start?: RegExp;
    /** Text a message may not contain, in any case. */
    forbid: readonly string[];
}

export type ReadRule = { rule: GitRule } | { errors: string[] };

const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

/** Text cut to a length, on one line, as a message may show it. */
export function clip(text: string, length = 40): string {
    const clean = text.replace(/[\u0000-\u001f\u007f]/g, "?");
    return clean.length > length ? `${clean.slice(0, length)}...` : clean;
}

const quoted = (terms: readonly string[]): string => plainOr(terms.map((term) => `"${clip(term, 60)}"`));

// Reading one rule -------------------------------------------------------------------------------------------------------

function readCustom(name: RuleName, text: string, at: string): ReadRule {
    if (text === "" || text.length > MAX_PATTERN_LENGTH) {
        return { errors: [`${at} must be a non-empty regular expression of at most ${MAX_PATTERN_LENGTH} characters`] };
    }
    try {
        const regex = new RegExp(text);
        return {
            rule: {
                name,
                kind: "custom",
                regex,
                sentence: "Custom pattern",
                examples: { pass: [], fail: [] },
                usesTicket: false,
                forbid: [],
            },
        };
    } catch (error) {
        return { errors: [`${at} is not a valid regular expression: ${(error as Error).message}`] };
    }
}

/** The formats of a branch rule: each one read, or the messages that say which is wrong. */
function readFormats(raw: unknown, at: string): { formats: Node[][] } | { errors: string[] } {
    const where = `${at}.formats`;
    if (!Array.isArray(raw) || raw.length === 0 || raw.some((one) => typeof one !== "string")) {
        return { errors: [`${where} must be a list of formats such as ["feature/{ticket}[-{word}]"]`] };
    }
    if (raw.length > MAX_FORMATS) return { errors: [`${where} lists more than ${MAX_FORMATS} formats`] };
    const formats: Node[][] = [];
    const errors: string[] = [];
    for (const [index, format] of (raw as string[]).entries()) {
        const parsed = parseFormat(format);
        if ("error" in parsed) errors.push(`${where}[${index}]: "${clip(format, 60)}" ${parsed.error}`);
        else formats.push(parsed.nodes);
    }
    return errors.length > 0 ? { errors } : { formats };
}

function readForbid(raw: unknown, at: string): { forbid: string[] } | { errors: string[] } {
    const where = `${at}.forbid`;
    const terms = raw as unknown[];
    if (!Array.isArray(raw) || raw.length === 0 || terms.some((term) => typeof term !== "string" || term === "")) {
        return {
            errors: [`${where} must be a list of the words a message may not contain, such as ["Co-authored-by"]`],
        };
    }
    if (terms.length > MAX_FORBID) return { errors: [`${where} lists more than ${MAX_FORBID} words`] };
    if (
        terms.some(
            (term) => (term as string).length > MAX_FORBID_LENGTH || /[\u0000-\u001f\u007f]/.test(term as string),
        )
    ) {
        return {
            errors: [
                `${where} holds a word that is longer than ${MAX_FORBID_LENGTH} characters or has a control character`,
            ],
        };
    }
    return { forbid: terms as string[] };
}

function branchRule(formats: Node[][], keys: readonly string[]): GitRule {
    const regex = new RegExp(formatsSource(formats, keys));
    const names = (optional: boolean): string[] =>
        formats.map((nodes, index) => sampleName(nodes, keys, index, optional));
    // Short and full of each format, the formats in turn, so a rule with two formats shows both.
    const pass = [
        ...new Set(
            formats.flatMap((_, index) =>
                index === 0 ? [names(false)[0], names(true)[0]] : [names(true)[index], names(false)[index]],
            ),
        ),
    ]
        .filter((name): name is string => name !== undefined && regex.test(name))
        .slice(0, 3);
    const first = formats[0]?.[0];
    const lead = first?.kind === "text" ? first.text : "";
    const fail = [`${lead}login`, "wip"].filter((name) => !regex.test(name)).slice(0, 2);
    const ticket = formats.some(usesTicket);
    const described = formats.map(describeFormat);
    return {
        name: "branchName",
        kind: "template",
        regex,
        sentence: `A branch is ${orList(described)}.${ticket ? ` ${ticketSentence(keys)}` : ""}`,
        examples: { pass, fail },
        usesTicket: ticket,
        forbid: [],
    };
}

function messageRule(
    name: "commitMessage" | "prTitle",
    startsWith: boolean,
    forbid: readonly string[],
    keys: readonly string[],
): GitRule {
    const start = startsWith ? `^${ticketPattern(keys)}\\b` : "^";
    const never = forbid.length === 0 ? "" : `(?![\\s\\S]*(?:${forbid.map(anyCase).join("|")}))`;
    const regex = new RegExp(`${start}${never}`);
    const example = (seed: number, text: string): string => (startsWith ? `${sampleTicket(keys, seed)} ${text}` : text);
    const pass = [example(0, "Fix login"), example(1, "Add retry to uploads")];
    const fail: string[] = [];
    if (startsWith) fail.push("Fix login");
    if (forbid.length > 0) fail.push(`${example(0, "Fix login")}\n\n${forbid[0]}: Sam`);
    const subject = SUBJECT[name];
    const sentences = [
        startsWith ? `${subject} starts with a ticket, such as ${example(0, "Fix login")}.` : undefined,
        forbid.length === 0
            ? undefined
            : startsWith
              ? `It must not contain ${quoted(forbid)}.`
              : `${subject} must not contain ${quoted(forbid)}.`,
        startsWith ? ticketSentence(keys) : undefined,
    ];
    return {
        name,
        kind: "template",
        regex,
        sentence: sentences.filter((one) => one !== undefined).join(" "),
        examples: { pass, fail: fail.filter((text) => !regex.test(text)) },
        usesTicket: startsWith,
        ...(startsWith ? { start: new RegExp(start) } : {}),
        forbid,
    };
}

/**
 * Reads the rule `name` as the section writes it. `keys` are `git.ticketKeys`. The errors name their key (`git.branchName.formats[1]`)
 * and say what is wrong, all of them, so a form can show each.
 */
export function readGitRule(name: RuleName, raw: unknown, keys: readonly string[], at = `git.${name}`): ReadRule {
    if (typeof raw === "string") return readCustom(name, raw, at);
    if (!isObject(raw)) {
        return {
            errors: [`${at} must be a template such as ${EXAMPLE_OF[name]}, or a regular expression written as text`],
        };
    }
    const allowed = RULE_KEYS[name];
    const unknown = Object.keys(raw).filter((key) => !allowed.includes(key));
    if (unknown.length > 0)
        return { errors: unknown.map((key) => `${at}.${key.slice(0, 40)}: ${unknownFieldMessage(key, allowed)}`) };
    if (Object.keys(raw).length === 0)
        return { errors: [`${at} says nothing: set ${plainOr(allowed.map((key) => `"${key}"`))}`] };
    if (name === "branchName") {
        const read = readFormats(raw.formats, at);
        return "errors" in read ? read : { rule: branchRule(read.formats, keys) };
    }
    const errors: string[] = [];
    if (raw.startsWith !== undefined && raw.startsWith !== "ticket") errors.push(`${at}.startsWith must be "ticket"`);
    let forbid: string[] = [];
    if (raw.forbid !== undefined) {
        const read = readForbid(raw.forbid, at);
        if ("errors" in read) errors.push(...read.errors);
        else forbid = read.forbid;
    }
    if (errors.length > 0) return { errors };
    return { rule: messageRule(name, raw.startsWith === "ticket", forbid, keys) };
}

// Judging a text --------------------------------------------------------------------------------------------------------

/** Whether a name or message follows the rule. */
export function ruleAllows(rule: GitRule, text: string): boolean {
    return text.length <= MAX_TESTED && rule.regex.test(text);
}

/** How a text breaks a rule, as the end of a sentence ("Yours starts with 'wip'."), or undefined when it does not. */
export function ruleBreach(rule: GitRule, text: string): string | undefined {
    if (ruleAllows(rule, text)) return undefined;
    if (rule.name === "branchName" || rule.kind === "custom") return `'${clip(text)}' does not fit.`;
    if (rule.start !== undefined && !rule.start.test(text)) {
        const start = text.trim().split(/\s+/, 1)[0] ?? "";
        return start === "" ? "Yours is empty." : `Yours starts with '${clip(start, 30)}'.`;
    }
    const lower = text.toLowerCase();
    const found = rule.forbid.find((term) => lower.includes(term.toLowerCase()));
    return found === undefined ? `'${clip(text)}' does not fit.` : `Yours contains "${clip(found, 60)}".`;
}

/**
 * The refusal for a text that breaks a rule: the rule in words, then how it is broken, then a name to try. `what` is the thing
 * that was refused ("this commit", "this new branch"). The message is one line of plain sentences.
 */
export function ruleRefusal(rule: GitRule, text: string, what: string): string {
    const rest = rule.kind === "custom" ? `must match the custom pattern ${clip(rule.regex.source, 120)}.` : "";
    const lead = rule.kind === "custom" ? `${lowerFirst(SUBJECT[rule.name])} ${rest}` : lowerFirst(rule.sentence);
    const breach = ruleBreach(rule, text) ?? "";
    const try_ =
        rule.name === "branchName" && rule.examples.pass[0] !== undefined ? ` Try ${rule.examples.pass[0]}.` : "";
    return `Jig refuses ${what}: ${lead} ${breach}${try_}`.replace(/\s+/g, " ").trim();
}

// Protected branches ----------------------------------------------------------------------------------------------------

const PROTECTED_PATTERN = /^[A-Za-z0-9._/*-]+$/;

/** What is wrong with `git.protected`, or undefined. A name may hold `*`, which stands for any characters. */
export function protectedProblem(raw: unknown, at = "git.protected"): string | undefined {
    const fine =
        Array.isArray(raw) &&
        raw.length > 0 &&
        raw.every((item) => typeof item === "string" && PROTECTED_PATTERN.test(item));
    return fine ? undefined : `${at} must be a list of branch names, where * matches any characters`;
}

/** A matcher for the protected branches: the pattern a branch name matches, or undefined. */
export function protectedMatcher(patterns: readonly string[]): (branch: string) => string | undefined {
    const each = patterns.map((pattern) => ({
        pattern,
        regex: new RegExp(`^${pattern.split("*").map(escapeRegExp).join(".*")}$`),
    }));
    return (branch) => each.find((one) => one.regex.test(branch))?.pattern;
}

// The section -----------------------------------------------------------------------------------------------------------

const BASE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

/** What is wrong with `git.base`, or undefined: a branch name that git takes and that cannot be read as an option. */
export function baseProblem(raw: unknown, at = "git.base"): string | undefined {
    const bad =
        typeof raw !== "string" ||
        raw.length > 200 ||
        !BASE.test(raw) ||
        raw.includes("..") ||
        raw.includes("//") ||
        raw.endsWith("/") ||
        raw.endsWith(".") ||
        raw.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"));
    return bad ? `${at} must be a branch name` : undefined;
}

/** The keys of the section that this file reads. */
export const GIT_RULE_KEYS: readonly string[] = ["ticketKeys", "protected", ...RULE_NAMES];
export type RuleKey = "ticketKeys" | "protected" | RuleName;

/** What a `git` section says about naming and protection. A key that is set and cannot be read is in `problems`, not in the rest. */
export interface GitRules {
    ticketKeys: string[];
    rules: Partial<Record<RuleName, GitRule>>;
    protected: string[];
    problems: Partial<Record<RuleKey, string[]>>;
}

/** Reads the naming and protection keys of a `git` section. Never throws; what cannot be read is reported by key. */
export function readGitRules(section: unknown): GitRules {
    const out: GitRules = { ticketKeys: [], rules: {}, protected: [], problems: {} };
    if (!isObject(section)) return out;
    const keys = readTicketKeys(section.ticketKeys);
    if ("error" in keys) out.problems.ticketKeys = [keys.error];
    else out.ticketKeys = keys.keys;
    if (section.protected !== undefined) {
        const problem = protectedProblem(section.protected);
        if (problem === undefined) out.protected = section.protected as string[];
        else out.problems.protected = [problem];
    }
    for (const name of RULE_NAMES) {
        if (section[name] === undefined) continue;
        const read = readGitRule(name, section[name], out.ticketKeys);
        if ("errors" in read) {
            out.problems[name] = read.errors;
        } else if (read.rule.usesTicket && "error" in keys) {
            out.problems[name] = [`git.${name} uses tickets, and git.ticketKeys cannot be read`];
        } else out.rules[name] = read.rule;
    }
    return out;
}

/** The messages for the naming and protection keys of a section, for the section's own check. Empty when all are fine. */
export function gitRuleProblems(section: Record<string, unknown>): string[] {
    return Object.values(readGitRules(section).problems).flat();
}

/** Everything about a `git` section that is not about a forge: the base branch, the rules, the ticket keys and the accounts. */
export function gitSectionProblems(section: Record<string, unknown>): string[] {
    const base = section.base === undefined ? undefined : baseProblem(section.base);
    const accounts = section.accounts === undefined ? [] : validateAccounts(section.accounts, "git.accounts");
    return [...(base === undefined ? [] : [base]), ...gitRuleProblems(section), ...accounts];
}

/** `mine` laid over `theirs` as sections are: objects merge key by key, a null of yours takes an entry out, anything else of
 *  yours replaces. A copy of the part of the section that the rules above read, from the files a company extends and yours. */
export function layerSection(theirs: unknown, mine: unknown): unknown {
    if (mine === undefined) return theirs;
    if (!isObject(mine) || !isObject(theirs)) return mine;
    const out = new Map(Object.entries(theirs));
    for (const [key, value] of Object.entries(mine)) {
        if (value === null) out.delete(key);
        else out.set(key, layerSection(out.get(key), value));
    }
    return Object.fromEntries(out);
}

// For a form --------------------------------------------------------------------------------------------------------------

/** What a rule, as someone is writing it, comes to: for the page to show while it is typed. Never throws. */
export interface RuleExplanation {
    /** The rule in words; left out when nothing can be said yet. */
    sentence?: string;
    pass: string[];
    fail: string[];
    /** For a branch rule: for each format, why it cannot be read, or null. */
    formatProblems?: (string | null)[];
    /** Why the rule as a whole cannot be read (a custom pattern that is not one, keys that are not tickets). */
    problem?: string;
    /** For a name or message the person typed to try: whether it follows the rule, and how it does not. Only when the rule can be read. */
    tried?: { fits: boolean; words: string };
}

const MAX_TRIED = 300;

/** Explains a rule value without needing it to be whole: the formats that are fine give the sentence and the examples.
 *  `attempt` is a name or message to try against the rule. */
export function explainGitRule(name: RuleName, raw: unknown, ticketKeys: unknown, attempt?: string): RuleExplanation {
    const keys = readTicketKeys(ticketKeys);
    const list = "error" in keys ? [] : keys.keys;
    const out: RuleExplanation = { pass: [], fail: [] };
    if ("error" in keys) out.problem = keys.error;
    let value = raw;
    const formats = isObject(raw) && Array.isArray(raw.formats) ? raw.formats : undefined;
    if (
        name === "branchName" &&
        formats !== undefined &&
        formats.length > 0 &&
        formats.every((one) => typeof one === "string")
    ) {
        const problems = (formats as string[]).map((format) => {
            const parsed = parseFormat(format);
            return "error" in parsed ? `${parsed.error}` : null;
        });
        out.formatProblems = problems;
        // The formats that can be read still say what the rule is, while another is being typed.
        value = { formats: (formats as string[]).filter((_, index) => problems[index] === null) };
        if ((value as { formats: string[] }).formats.length === 0) return out;
    }
    const read = readGitRule(name, value, list);
    if ("errors" in read) {
        if (out.problem === undefined && out.formatProblems === undefined) out.problem = read.errors[0];
        return out;
    }
    const tried =
        attempt === undefined || attempt === ""
            ? undefined
            : {
                  fits: ruleAllows(read.rule, attempt.slice(0, MAX_TRIED)),
                  words: ruleBreach(read.rule, attempt.slice(0, MAX_TRIED)) ?? "Fits.",
              };
    return {
        ...out,
        sentence: read.rule.sentence,
        pass: read.rule.examples.pass,
        fail: read.rule.examples.fail,
        ...(tried === undefined ? {} : { tried }),
    };
}
