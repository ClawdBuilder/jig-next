// Checking an accounts map (`git.accounts`, for one): which CLI account (`gh`, `glab`) a repository's remote is used with. The
// check is here, in the policy package, so that the runtime that matches a remote and the CLI that edits the map for the
// workbench read it the same way. Keys and accounts are checked strictly, because both are put in a command.
import { isObject } from "./values.ts";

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
