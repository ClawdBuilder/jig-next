// The `git` section of jig.json: what it may hold, how it is checked, and the defaults that fill the gaps. The section is
// shared with other Jig git tooling, so every key it may hold is accepted here, also those these two tools do not read.
// With errors Jig hands out no section, and the tools run on the defaults, so a typo never leaves one half configured.
import type { JigApi } from "@clawdbuilder/jig-protocol";
import { isObject } from "@clawdbuilder/jig-runtime";
import { validateAccounts } from "./accounts.ts";
import type { AccountMap } from "./accounts.ts";
import { unknownField } from "./kit.ts";
import { checkBranch } from "./names.ts";

/** The kinds of forge the tools can talk to: GitHub through `gh`, GitLab through `glab`. */
export type Forge = "github" | "gitlab";

/** What `git.forges` says about a host: the forge it is, and optionally the real host when origin's is an ssh alias. */
export type ForgeEntry = Forge | { forge: Forge; host?: string };

/** The settings `pr` and `release` read. */
export interface GitSettings {
    base?: string;
    prTitle?: string;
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
const BRANCH_PATTERN = /^[A-Za-z0-9._/*-]+$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const isHost = (value: unknown): value is string =>
    typeof value === "string" && HOST.test(value) && value.length <= 100;
const isForge = (value: unknown): value is Forge => value === "github" || value === "gitlab";

function checkRegExp(value: unknown, key: string, errors: string[]): void {
    if (typeof value !== "string" || value === "") {
        errors.push(`${key} must be a non-empty regular expression`);
        return;
    }
    try {
        new RegExp(value);
    } catch (error) {
        errors.push(`${key} is not a valid regular expression: ${(error as Error).message}`);
    }
}

/** A word, or `{ forge, host? }` where `host` is a bare host name, since it is put in a command line. */
function validForgeEntry(entry: unknown): boolean {
    if (isForge(entry)) return true;
    if (!isObject(entry) || !isForge(entry.forge)) return false;
    if (Object.keys(entry).some((key) => key !== "forge" && key !== "host")) return false;
    return entry.host === undefined || isHost(entry.host);
}

const validForges = (value: unknown): boolean =>
    isObject(value) && Object.entries(value).every(([host, entry]) => isHost(host) && validForgeEntry(entry));

function checkBranches(raw: Record<string, unknown>, errors: string[]): void {
    if (raw.base !== undefined) {
        try {
            checkBranch(raw.base);
        } catch {
            errors.push("git.base must be a branch name");
        }
    }
    const list = raw.protected;
    if (list === undefined) return;
    if (!Array.isArray(list) || list.some((item) => typeof item !== "string" || !BRANCH_PATTERN.test(item))) {
        errors.push("git.protected must be a list of branch names, where * matches any characters");
    }
}

/** The error messages for a `git` section, each naming the key. Empty when the section is fine. */
export function validateGitSection(raw: unknown): string[] {
    if (!isObject(raw)) return ["git must be an object"];
    const errors: string[] = [];
    for (const key of Object.keys(raw)) {
        if (Object.hasOwn(MOVED, key)) errors.push(`git.${key} moved to ${MOVED[key]}`);
        else if (!TOP.includes(key)) errors.push(unknownField("git", key, TOP));
    }
    checkBranches(raw, errors);
    for (const key of ["commitMessage", "branchName", "prTitle"]) {
        if (raw[key] !== undefined) checkRegExp(raw[key], `git.${key}`, errors);
    }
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
    if (raw.accounts !== undefined) errors.push(...validateAccounts(raw.accounts));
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
    return {
        base: section.base as string | undefined,
        prTitle: section.prTitle as string | undefined,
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
