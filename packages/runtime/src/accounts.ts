// An accounts map (`git.accounts`, for one): which CLI account (`gh`, `glab`) a repository's remote is used with. The
// map is ordered, a key is a remote pattern (`github.com:acme/*`), and the first match wins. A connector matches the
// pattern against the real remote, after ssh aliases are resolved. It is configuration only: a call cannot choose an
// account. Keys and accounts are checked strictly, because both are put in a command (the check is in the policy package).
import { validateAccounts } from "@clawdbuilder/jig-policy";

export type AccountMap = Readonly<Record<string, string>>;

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

export { validateAccounts };
