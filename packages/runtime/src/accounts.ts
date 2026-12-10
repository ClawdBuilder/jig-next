// An accounts map (`git.accounts`, for one): which CLI account (`gh`, `glab`) a repository's remote is used with. The
// map is ordered, a key is a remote pattern (`github.com:acme/*`), and the first match wins. A connector matches the
// pattern against the real remote, after ssh aliases are resolved. It is configuration only: a call cannot choose an
// account. Keys and accounts are checked strictly, because both are put in a command.
import { isObject } from "./text.ts";

export type AccountMap = Readonly<Record<string, string>>;

/** A host name: no scheme, port or path, because the key is also put in a `gh` command. */
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** A pattern after the host: `owner/name`, with `*` for any characters. */
const PATH = /^[A-Za-z0-9_.*/-]+$/;
const ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

function validPattern(pattern: string): boolean {
    const colon = pattern.indexOf(":");
    if (colon <= 0) return false;
    const host = pattern.slice(0, colon);
    const path = pattern.slice(colon + 1);
    return HOST.test(host) && host.length <= 100 && PATH.test(path) && path.includes("/") && path.length <= 300;
}

/** Why a value is not an accounts map, one message each, naming it `setting` (`git.accounts`); empty when it is one. */
export function validateAccounts(value: unknown, setting: string): string[] {
    if (!isObject(value)) {
        return [`${setting} must map remote patterns to account names, such as { "github.com:acme/*": "acme-work" }`];
    }
    const errors: string[] = [];
    const entries = Object.entries(value);
    if (entries.length > 100) errors.push(`${setting} must have at most 100 entries`);
    for (const [pattern, account] of entries) {
        const key = `${setting}["${pattern.slice(0, 80)}"]`;
        if (!validPattern(pattern)) {
            errors.push(`${key} must be a remote pattern of "host:owner/name" or "host:owner/*"`);
        } else if (typeof account !== "string" || !ACCOUNT.test(account)) {
            errors.push(`${key} must be an account name, such as "acme-work"`);
        }
    }
    return errors;
}

/** A remote pattern as a regular expression: `*` matches any characters, and hosts and paths compare without case. */
function accountPattern(pattern: string): RegExp {
    const quoted = pattern.toLowerCase().replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^${quoted.replace(/\*/g, ".*")}$`);
}

/** The account a remote (`host:owner/name`) is used with, or undefined when no pattern matches. The first match wins. */
export function accountFor(accounts: AccountMap | undefined, remote: string): string | undefined {
    if (accounts === undefined) return undefined;
    const target = remote.toLowerCase();
    return Object.entries(accounts).find(([pattern]) => accountPattern(pattern).test(target))?.[1];
}
