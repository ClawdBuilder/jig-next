// What the git section needs from the workbench that the other connectors do not: its rules said in words for the Git page,
// a rule explained while it is typed, and the check that a change leaves the section readable by the hook that enforces it.
// The words come from the policy package, the same code the hook and the pr tool judge with, so what the page says a rule
// means is what is enforced.
import {
    explainGitRule,
    gitSectionProblems,
    layerSection,
    lockOf,
    readGitRules,
    RULE_NAMES,
} from "@clawdbuilder/jig-policy";
import type { GitRules, LoadedPolicyConfig, RuleName } from "@clawdbuilder/jig-policy";
import type { UiGitList, UiGitRuleView, UiGitView, UiRuleExplanation, UiSettingValue } from "@clawdbuilder/jig-ui";
import { isRecord, mergedSection, sectionParts } from "./settings.ts";
import { originOf } from "./ui-connections.ts";

type Origin = UiSettingValue["origin"];

const MAX_REQUEST_VALUE = 6000;
const MAX_KEYS = 50;
const MAX_ATTEMPT = 300;

const problemsOf = (section: unknown): string[] => (isRecord(section) ? gitSectionProblems(section) : []);

/**
 * The first problem a change brings to the git section, or undefined. A problem the section had before the change is not
 * the change's, so a person who fixes only the base branch is not stopped by a rule they have not touched. `before` and
 * `after` are the person's own section; `defaults` is what the extended files give.
 */
export function newGitProblem(before: unknown, after: unknown, defaults: unknown): string | undefined {
    const was = new Set(problemsOf(layerSection(defaults, before)));
    return problemsOf(layerSection(defaults, after)).find((problem) => !was.has(problem));
}

// The page -----------------------------------------------------------------------------------------------------------------

type Parts = ReturnType<typeof sectionParts>;

function listOf(
    jig: LoadedPolicyConfig,
    parts: Parts,
    key: string,
    merged: Record<string, unknown>,
    items: string[],
    problem?: string,
): UiGitList | undefined {
    if (!Object.hasOwn(merged, key)) return undefined;
    const locked = lockOf(jig.locks, ["git", key]) !== undefined;
    return {
        items,
        origin: originOf(parts, [key]),
        ...(locked ? { locked: true } : {}),
        ...(problem === undefined ? {} : { problem }),
    };
}

function ruleView(jig: LoadedPolicyConfig, parts: Parts, rules: GitRules, name: RuleName, raw: unknown): UiGitRuleView {
    const rule = rules.rules[name];
    const locked = lockOf(jig.locks, ["git", name]) !== undefined;
    const base = { name, origin: originOf(parts, [name]), ...(locked ? { locked: true as const } : {}) };
    if (rule === undefined) {
        return {
            ...base,
            kind: "invalid",
            sentence: "",
            pass: [],
            fail: [],
            problems: rules.problems[name] ?? ["It cannot be read."],
        };
    }
    return {
        ...base,
        kind: rule.kind,
        sentence: rule.sentence,
        pass: rule.examples.pass,
        fail: rule.examples.fail,
        ...(rule.kind === "custom" ? { pattern: rule.regex.source } : {}),
        value: raw,
        problems: [],
    };
}

/** The accounts of the section, yours first as the runtime orders them, each with where it came from. */
function accountsOf(jig: LoadedPolicyConfig, parts: Parts): UiGitView["accounts"] {
    const own = isRecord(parts.own) && isRecord(parts.own.accounts) ? parts.own.accounts : {};
    const company = isRecord(parts.defaults) && isRecord(parts.defaults.accounts) ? parts.defaults.accounts : {};
    const rows: UiGitView["accounts"] = [];
    for (const [remote, account] of [
        ...Object.entries(own),
        ...Object.entries(company).filter(([key]) => !Object.hasOwn(own, key)),
    ]) {
        if (typeof account !== "string") continue;
        const origin: Origin = !Object.hasOwn(own, remote)
            ? "company"
            : Object.hasOwn(company, remote) && company[remote] !== account
              ? "yours-over-company"
              : "yours";
        const locked = lockOf(jig.locks, ["git", "accounts", remote]) !== undefined;
        rows.push({ remote, account, origin, ...(locked ? { locked: true } : {}) });
    }
    return rows;
}

/** The git section in words, or undefined when it is not set. */
export function gitViewOf(jig: LoadedPolicyConfig): UiGitView | undefined {
    const merged = mergedSection(jig, "git");
    if (!isRecord(merged)) return undefined;
    const parts = sectionParts(jig, "git");
    const read = readGitRules(merged);
    const rules = RULE_NAMES.filter((name) => Object.hasOwn(merged, name)).map((name) =>
        ruleView(jig, parts, read, name, merged[name]),
    );
    const ticketKeys = listOf(jig, parts, "ticketKeys", merged, read.ticketKeys, read.problems.ticketKeys?.[0]);
    const protectedList = listOf(jig, parts, "protected", merged, read.protected, read.problems.protected?.[0]);
    return {
        ...(ticketKeys === undefined ? {} : { ticketKeys }),
        ...(protectedList === undefined ? {} : { protected: protectedList }),
        rules,
        accounts: accountsOf(jig, parts),
    };
}

// Explaining a rule while it is typed ---------------------------------------------------------------------------------------

/** What the page sent to be explained, checked; undefined when it is not one. */
function readRequest(
    raw: unknown,
): { name: RuleName; value: unknown; ticketKeys: unknown; attempt: string | undefined } | undefined {
    if (!isRecord(raw)) return undefined;
    const { name, value, ticketKeys, attempt } = raw;
    if (!RULE_NAMES.includes(name as RuleName)) return undefined;
    if (JSON.stringify(value ?? null).length > MAX_REQUEST_VALUE) return undefined;
    if (
        ticketKeys !== undefined &&
        (!Array.isArray(ticketKeys) ||
            ticketKeys.length > MAX_KEYS ||
            ticketKeys.some((one) => typeof one !== "string" || one.length > 40))
    ) {
        return undefined;
    }
    if (attempt !== undefined && (typeof attempt !== "string" || attempt.length > MAX_ATTEMPT)) return undefined;
    return { name: name as RuleName, value, ticketKeys, attempt };
}

/** Explains a rule as it stands in the form. A request that is not one is answered as a problem, not thrown at. */
export function explainRequest(raw: unknown): UiRuleExplanation {
    const request = readRequest(raw);
    if (request === undefined) return { pass: [], fail: [], problem: "That is not a rule the page can explain." };
    return explainGitRule(request.name, request.value, request.ticketKeys, request.attempt);
}
