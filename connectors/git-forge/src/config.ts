// The `git` section of jig.json: what it may hold, how it is checked, and the defaults that fill the gaps. The section is
// shared with other Jig git tooling, so every key it may hold is accepted here, also those these two tools do not read.
// With errors Jig hands out no section, and the tools run on the defaults, so a typo never leaves one half configured.
// The rules that name things (branchName, commitMessage, prTitle, ticketKeys, protected) are read by the policy package.
import type { JigApi } from "@clawdbuilder/jig-protocol";
import { gitSectionProblems, readGitRules } from "@clawdbuilder/jig-policy";
import type { GitRule } from "@clawdbuilder/jig-policy";
import { isObject } from "@clawdbuilder/jig-runtime";
import type { AccountMap } from "@clawdbuilder/jig-runtime";
import { unknownField } from "./kit.ts";

/** The kinds of forge the tools can talk to: GitHub through `gh`, GitLab through `glab`. */
export type Forge = "github" | "gitlab";

/** What `git.forges` says about a host: the forge it is, and optionally the real host when origin's is an ssh alias. */
export type ForgeEntry = Forge | { forge: Forge; host?: string };

/** The settings `pr` and `release` read. */
export interface GitSettings {
    base?: string;
    /** The rule for a pull request title, compiled: a template or a custom pattern (see the policy package's git rules). */
    prTitle?: GitRule;
    prTemplate?: string;
    cloneHost: string;
    /** Hosts that are not github.com or gitlab.com, and the forge each one is. */
    forges?: Readonly<Record<string, ForgeEntry>>;
    /** Which `gh` account a remote is used with; the first matching pattern wins. */
    accounts?: AccountMap;
}

const DEFAULT_CLONE_HOST = "github.com";

const TOP = [
    "base",
    "protected",
    "ticketKeys",
    "commitMessage",
    "branchName",
    "prTitle",
    "prTemplate",
    "cloneHost",
    "watchComments",
    "watchBots",
    "forges",
    "accounts",
];
/** Settings that moved to another section, and where they are now. */
const MOVED: Readonly<Record<string, string>> = { watch: "ops.watch", artifacts: "ops.artifacts" };
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const isHost = (value: unknown): value is string =>
    typeof value === "string" && HOST.test(value) && value.length <= 100;
const isForge = (value: unknown): value is Forge => value === "github" || value === "gitlab";

/** A word, or `{ forge, host? }` where `host` is a bare host name, since it is put in a command line. */
function validForgeEntry(entry: unknown): boolean {
    if (isForge(entry)) return true;
    if (!isObject(entry) || !isForge(entry.forge)) return false;
    if (Object.keys(entry).some((key) => key !== "forge" && key !== "host")) return false;
    return entry.host === undefined || isHost(entry.host);
}

const validForges = (value: unknown): boolean =>
    isObject(value) && Object.entries(value).every(([host, entry]) => isHost(host) && validForgeEntry(entry));

/** The error messages for a `git` section, each naming the key. Empty when the section is fine. */
export function validateGitSection(raw: unknown): string[] {
    if (!isObject(raw)) return ["git must be an object"];
    const errors: string[] = [];
    for (const key of Object.keys(raw)) {
        if (Object.hasOwn(MOVED, key)) errors.push(`git.${key} moved to ${MOVED[key]}`);
        else if (!TOP.includes(key)) errors.push(unknownField("git", key, TOP));
    }
    // The base branch, the rules (templates or custom patterns), the ticket keys, the protected branches and the accounts are
    // read by the same code that enforces them and that the workbench edits them with, so what is accepted here is what the
    // hook and the workbench understand.
    errors.push(...gitSectionProblems(raw));
    if (raw.prTemplate !== undefined && (typeof raw.prTemplate !== "string" || raw.prTemplate === "")) {
        errors.push("git.prTemplate must be the path of a Markdown file");
    }
    if (raw.cloneHost !== undefined && !isHost(raw.cloneHost)) {
        errors.push("git.cloneHost must be a host name or an ssh alias such as github.com");
    }
    if (raw.watchComments !== undefined && raw.watchComments !== "after-create" && raw.watchComments !== "off") {
        errors.push('git.watchComments must be "after-create" or "off"');
    }
    if (raw.watchBots !== undefined && typeof raw.watchBots !== "boolean") {
        errors.push("git.watchBots must be true or false");
    }
    if (raw.forges !== undefined && !validForges(raw.forges)) {
        errors.push(
            'git.forges must map host names to "github" or "gitlab", such as { "gitlab.example.com": "gitlab" }, ' +
                'or to { "forge": ..., "host": ... } when the host is an ssh alias for a real one, such as ' +
                '{ "github.com-work": { "forge": "github", "host": "github.com" } }',
        );
    }
    return errors;
}

/** The configured forges with host names in lower case, as a remote's host is compared. */
function forgesFrom(value: unknown): Record<string, ForgeEntry> | undefined {
    if (!isObject(value) || Object.keys(value).length === 0) return undefined;
    return Object.fromEntries(
        Object.entries(value).map(([host, entry]): [string, ForgeEntry] => {
            const given = entry as ForgeEntry;
            if (typeof given === "string" || given.host === undefined) return [host.toLowerCase(), given];
            return [host.toLowerCase(), { forge: given.forge, host: given.host.toLowerCase() }];
        }),
    );
}

/** The settings with every default filled in. Pure. */
export function settingsFrom(raw: unknown): GitSettings {
    const section: Record<string, unknown> = isObject(raw) && validateGitSection(raw).length === 0 ? raw : {};
    const forges = forgesFrom(section.forges);
    const accounts = section.accounts as AccountMap | undefined;
    const prTitle = readGitRules(section).rules.prTitle;
    return {
        base: section.base as string | undefined,
        ...(prTitle === undefined ? {} : { prTitle }),
        prTemplate: section.prTemplate as string | undefined,
        cloneHost: (section.cloneHost as string | undefined) ?? DEFAULT_CLONE_HOST,
        ...(forges === undefined ? {} : { forges }),
        ...(accounts === undefined ? {} : { accounts }),
    };
}

/** The settings as the runtime has them now. Read per call, never kept. */
export function gitSettings(jig: JigApi): GitSettings {
    return settingsFrom(jig.config.section("git"));
}
