// What the git form holds while it is filled in, and how it becomes the draft the server previews and saves. The git section
// is not a connection with a secret: it is rules (templates that Jig compiles), lists (ticket keys, protected branches) and a
// table of accounts. Pure functions, so connection-git.test.ts checks them in Node. The page cannot read a rule itself, since
// the bundle holds no policy code: what a rule means (its sentence, its examples, what is wrong with it) comes from the server
// while it is typed, and the server checks the whole again at review. What is checked here is only what needs no policy: the
// shape of a name, a list, a pattern and a remote.
import type { UiConnectionDraft, UiConnectionForm, UiRuleExplainRequest, UiRuleName } from "../../src/types.ts";
import { effectiveValues, isFullyLocked, isLocked, same } from "./connection-edit.ts";

export const GIT_KEYS = ["base", "protected", "ticketKeys", "branchName", "commitMessage", "prTitle", "accounts"] as const;
export type GitKey = (typeof GIT_KEYS)[number];
export const RULES: readonly UiRuleName[] = ["branchName", "commitMessage", "prTitle"];

/** How a rule is written: not at all, as a template, or as a regular expression of one's own (a custom pattern). */
export type RuleMode = "none" | "template" | "custom";

export interface RuleState {
  mode: RuleMode;
  /** A branch rule: its formats, one a line. */
  formats: string[];
  /** A commit message or pull request title: it starts with a ticket. */
  ticket: boolean;
  /** A commit message: the text it may not contain. */
  forbid: string[];
  /** A custom pattern. */
  pattern: string;
}

/** One remote of the accounts table. `key` keeps a row's place while its text is typed. */
export interface AccountRow {
  key: number;
  remote: string;
  account: string;
}

export interface GitState {
  action: "add" | "edit";
  base: string;
  protected: string[];
  ticketKeys: string[];
  rules: Record<UiRuleName, RuleState>;
  /** Your own accounts. Your company's are shown beside them and are not part of the form. */
  accounts: AccountRow[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const textList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : [];

export const EMPTY_RULE: RuleState = { mode: "none", formats: [], ticket: false, forbid: [], pattern: "" };

function ruleOf(raw: unknown): RuleState {
  if (typeof raw === "string") return { ...EMPTY_RULE, mode: "custom", pattern: raw };
  if (isRecord(raw)) {
    return { mode: "template", formats: textList(raw.formats), ticket: raw.startsWith === "ticket", forbid: textList(raw.forbid), pattern: "" };
  }
  return EMPTY_RULE;
}

const accountRows = (raw: unknown): AccountRow[] =>
  isRecord(raw) ? Object.entries(raw).map(([remote, account], key) => ({ key, remote, account: typeof account === "string" ? account : "" })) : [];

/** The state a form opens with: what is in effect (yours over your company's), and your own accounts. */
export function startState(form: UiConnectionForm): GitState {
  const now = effectiveValues(form);
  return {
    action: form.exists ? "edit" : "add",
    base: typeof now.base === "string" ? now.base : "",
    protected: textList(now.protected),
    ticketKeys: textList(now.ticketKeys),
    rules: { branchName: ruleOf(now.branchName), commitMessage: ruleOf(now.commitMessage), prTitle: ruleOf(now.prTitle) },
    accounts: accountRows(form.values.accounts),
  };
}

// The values -------------------------------------------------------------------------------------------------------------

const filled = (items: readonly string[]): string[] => items.map((one) => one.trim()).filter((one) => one !== "");

/** What a rule says as the section writes it: a template object, a custom pattern, or undefined when it says nothing. */
export function ruleValue(name: UiRuleName, rule: RuleState): unknown {
  if (rule.mode === "custom") return rule.pattern.trim() === "" ? undefined : rule.pattern;
  if (rule.mode === "none") return undefined;
  if (name === "branchName") {
    const formats = filled(rule.formats);
    return formats.length === 0 ? undefined : { formats };
  }
  const out: Record<string, unknown> = {};
  if (rule.ticket) out.startsWith = "ticket";
  const forbid = name === "commitMessage" ? filled(rule.forbid) : [];
  if (forbid.length > 0) out.forbid = forbid;
  return Object.keys(out).length === 0 ? undefined : out;
}

/** What the form says for a key, as the section writes it; undefined when it says nothing. */
export function valueOf(state: GitState, key: GitKey): unknown {
  if (key === "base") return state.base.trim() === "" ? undefined : state.base.trim();
  if (key === "protected" || key === "ticketKeys") {
    const items = filled(state[key]);
    return items.length === 0 ? undefined : items;
  }
  if (key === "accounts") {
    const rows = state.accounts.filter((row) => row.remote.trim() !== "");
    return rows.length === 0 ? undefined : Object.fromEntries(rows.map((row) => [row.remote.trim(), row.account.trim()]));
  }
  return ruleValue(key, state.rules[key]);
}

/** Of a template rule that is changed: what your own file is to say. A key you already set stays in it; a key you did not set
 *  goes in only when it now says something other than the form opened with, so what your company gives keeps following it. */
function changedOnly(own: unknown, now: Record<string, unknown>, then: unknown): Record<string, unknown> {
  const mine = isRecord(own) ? own : {};
  const before = isRecord(then) ? then : {};
  return Object.fromEntries(Object.entries(now).filter(([key, value]) => Object.hasOwn(mine, key) || !same(value, before[key])));
}

/** The draft of what the form holds now: only the keys that changed, and none that the company locks. */
export function draftOf(form: UiConnectionForm, state: GitState): UiConnectionDraft {
  const start = startState(form);
  const values: Record<string, unknown> = {};
  for (const key of GIT_KEYS) {
    if (isLocked(form.locked, key)) continue;
    const now = valueOf(state, key);
    const then = valueOf(start, key);
    if (same(now, then)) continue;
    if (now === undefined) {
      // A value of yours that is emptied goes; what your company gives cannot be emptied from here (problemsOf says so).
      if (form.values[key] !== undefined) values[key] = null;
    } else values[key] = isRecord(now) && key !== "accounts" ? changedOnly(form.values[key], now, then) : now;
  }
  return {
    ...(state.action === "edit" ? { id: "git" } : {}),
    connector: "git",
    action: state.action,
    values,
  };
}

/** The draft that takes your own git settings out of your jig.json. */
export const removalOf = (): UiConnectionDraft => ({ id: "git", connector: "git", action: "remove", values: {} });

// What is wrong with what was typed ----------------------------------------------------------------------------------------

const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const PROTECTED = /^[A-Za-z0-9._/*-]+$/;
const TICKET_KEY = /^[A-Z][A-Z0-9_]{0,19}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PATH = /^[A-Za-z0-9_.*/-]+$/;
const ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
export const MAX_TICKET_KEYS = 50;
export const MAX_FORMATS = 10;
export const MAX_FORBID = 10;
export const MAX_ACCOUNTS = 100;

/** Whether a base branch is a branch name git takes (the policy package's rule, written again for the page). */
export function isBranchName(text: string): boolean {
  return (
    text.length <= 200 &&
    BRANCH.test(text) &&
    !text.includes("..") &&
    !text.includes("//") &&
    !text.endsWith("/") &&
    !text.endsWith(".") &&
    !text.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"))
  );
}

/** Whether a remote is `host:owner/name` or `host:owner/*` (the policy package's rule, written again for the page). */
export function isRemotePattern(pattern: string): boolean {
  const colon = pattern.indexOf(":");
  if (colon <= 0) return false;
  const path = pattern.slice(colon + 1);
  return HOST.test(pattern.slice(0, colon)) && colon <= 100 && PATH.test(path) && path.includes("/") && path.length <= 300;
}

export const isAccountName = (text: string): boolean => ACCOUNT.test(text);
export const isTicketKey = (text: string): boolean => TICKET_KEY.test(text);
export const isProtectedName = (text: string): boolean => PROTECTED.test(text) && text.length <= 200;

const COMPANY_GIVES = "Your company sets this. Enter one of your own: it cannot be left out from here.";

/** The pattern's own problem, in words, or undefined. */
function patternProblem(pattern: string): string | undefined {
  if (pattern.length > 1000) return "A pattern is at most 1000 characters.";
  try {
    new RegExp(pattern);
    return undefined;
  } catch (error) {
    return `This is not a valid regular expression: ${(error as Error).message.replace(/^Invalid regular expression: /, "")}`;
  }
}

function ruleProblem(name: UiRuleName, rule: RuleState, strict: boolean): string | undefined {
  if (rule.mode === "custom") {
    if (rule.pattern.trim() === "") return strict ? "Enter a pattern, or choose another way to write this rule." : undefined;
    return patternProblem(rule.pattern);
  }
  if (rule.mode !== "template") return undefined;
  if (name === "branchName") {
    if (filled(rule.formats).length === 0) return strict ? "Add a format, or choose no rule." : undefined;
    if (rule.formats.length > MAX_FORMATS) return `At most ${MAX_FORMATS} formats.`;
    return undefined;
  }
  if (ruleValue(name, rule) === undefined) {
    return strict ? "Say what a message starts with or a line it must not contain, or choose no rule." : undefined;
  }
  if (name === "commitMessage" && rule.forbid.length > MAX_FORBID) return `At most ${MAX_FORBID} lines.`;
  return undefined;
}

/**
 * What is wrong with the form, by field, in words for under it. Text that is typed and cannot be right is always said; what is
 * only missing is said when `strict` (after the person asked to review). The server says the rest at the review.
 */
export function problemsOf(form: UiConnectionForm, state: GitState, strict: boolean): Record<string, string> {
  const found: Record<string, string> = {};
  if (isFullyLocked(form)) return found;
  const base = state.base.trim();
  if (base !== "" && !isBranchName(base)) found.base = "A branch name: letters, digits, . _ - and /, not starting with a dot or a dash.";
  const keys = filled(state.ticketKeys);
  const badKey = keys.find((key) => !isTicketKey(key));
  if (badKey !== undefined) found.ticketKeys = `"${badKey.slice(0, 30)}" is not a ticket key: capital letters and digits, starting with a letter, such as ABC.`;
  else if (new Set(keys).size !== keys.length) found.ticketKeys = "A key is listed twice.";
  else if (keys.length > MAX_TICKET_KEYS) found.ticketKeys = `At most ${MAX_TICKET_KEYS} keys.`;
  const protectedBad = filled(state.protected).find((one) => !isProtectedName(one));
  if (protectedBad !== undefined) found.protected = `"${protectedBad.slice(0, 30)}" is not a branch name. A name may hold * for any characters.`;
  for (const name of RULES) {
    const problem = ruleProblem(name, state.rules[name], strict);
    if (problem !== undefined) found[name] = problem;
  }
  const seen = new Set<string>();
  for (const row of state.accounts) {
    const remote = row.remote.trim();
    const account = row.account.trim();
    if (remote === "" && account === "") continue;
    if (remote === "" || !isRemotePattern(remote)) found[`accounts.${row.key}.remote`] = 'A remote is "host:owner/name" or "host:owner/*", such as github.com:acme/*.';
    else if (seen.has(remote)) found[`accounts.${row.key}.remote`] = "Two rows have this remote.";
    seen.add(remote);
    if (!isAccountName(account)) found[`accounts.${row.key}.account`] = "An account name: letters, digits, . _ -, such as acme-work.";
  }
  if (state.accounts.filter((row) => row.remote.trim() !== "").length > MAX_ACCOUNTS) found.accounts = `At most ${MAX_ACCOUNTS} accounts.`;
  if (strict) {
    const start = startState(form);
    for (const key of GIT_KEYS) {
      if (key === "accounts" || isLocked(form.locked, key) || found[key] !== undefined) continue;
      // What you set can be taken out; what only your company gives cannot be left out from here.
      const ownIt = form.values[key] !== undefined;
      if (!ownIt && valueOf(state, key) === undefined && valueOf(start, key) !== undefined) found[key] = COMPANY_GIVES;
    }
  }
  return found;
}

// Asking what a rule means ---------------------------------------------------------------------------------------------------

/** What to ask the server to explain for a rule, or undefined when it says nothing yet. `attempt` is a name or message to try. */
export function explainRequestFor(state: GitState, name: UiRuleName, attempt = ""): UiRuleExplainRequest | undefined {
  const value = ruleValue(name, state.rules[name]);
  if (value === undefined) return undefined;
  return { name, value, ticketKeys: valueOf(state, "ticketKeys"), ...(attempt === "" ? {} : { attempt }) };
}

// Changing the state --------------------------------------------------------------------------------------------------------------

export const setBase = (state: GitState, base: string): GitState => ({ ...state, base });
export const setList = (state: GitState, key: "protected" | "ticketKeys", items: string[]): GitState => ({ ...state, [key]: items });

export const setRule = (state: GitState, name: UiRuleName, patch: Partial<RuleState>): GitState => ({
  ...state,
  rules: { ...state.rules, [name]: { ...state.rules[name], ...patch } },
});

/** Chooses how a rule is written. A rule that was not there opens with something to fill in. */
export function setMode(state: GitState, name: UiRuleName, mode: RuleMode): GitState {
  const rule = state.rules[name];
  if (mode === "template" && name === "branchName" && rule.formats.length === 0) return setRule(state, name, { mode, formats: [""] });
  if (mode === "template" && name !== "branchName" && !rule.ticket && rule.forbid.length === 0) return setRule(state, name, { mode, ticket: true });
  return setRule(state, name, { mode });
}

export const addAccount = (state: GitState): GitState => ({
  ...state,
  accounts: [...state.accounts, { key: Math.max(-1, ...state.accounts.map((one) => one.key)) + 1, remote: "", account: "" }],
});
export const removeAccount = (state: GitState, key: number): GitState => ({ ...state, accounts: state.accounts.filter((one) => one.key !== key) });
export const setAccount = (state: GitState, key: number, patch: Partial<Pick<AccountRow, "remote" | "account">>): GitState => ({
  ...state,
  accounts: state.accounts.map((one) => (one.key === key ? { ...one, ...patch } : one)),
});

/** Your company's accounts, in the order they are tried (after yours), for the table's read-only rows. */
export function companyAccounts(form: UiConnectionForm): { remote: string; account: string }[] {
  const mine = isRecord(form.values.accounts) ? form.values.accounts : {};
  const theirs = isRecord(form.defaults.accounts) ? form.defaults.accounts : {};
  return Object.entries(theirs)
    .filter(([remote, account]) => typeof account === "string" && !Object.hasOwn(mine, remote))
    .map(([remote, account]) => ({ remote, account: account as string }));
}

/** Whether a company locks the key, so the form shows it as read-only. */
export const lockedKey = (form: UiConnectionForm, key: GitKey): boolean => isLocked(form.locked, key);

/** What the company gives for a key, as plain text for a hint; undefined when it gives nothing. */
export function companyWords(form: UiConnectionForm, key: GitKey): string | undefined {
  const given = form.defaults[key];
  if (typeof given === "string") return given;
  if (Array.isArray(given)) return textList(given).join(", ");
  return undefined;
}
