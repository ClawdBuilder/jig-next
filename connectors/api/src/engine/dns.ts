// What a host name points at, checked just before a request is sent. address.ts reads an address as written, so a name that
// the configuration pins but that points at a cloud metadata service, a link-local address or another form of this machine
// would pass it; this looks the name up and checks every address it gives by the same rules.
//
// The connection itself is made later, by the runtime's fetch, which looks the name up again: a name whose answer changes
// in between (DNS rebinding) is not caught here. The hosts a request may reach are pinned in jig.json, which keeps that to
// names the person chose.
import { lookup } from "node:dns/promises";
import { blockedIp, portOf } from "./address.ts";

/** One address a name points at, as `dns.lookup` gives it. */
export interface LookedUp {
    address: string;
    family: number;
}

/** Looks a host name up. Tests give their own. */
export type Lookup = (hostname: string) => Promise<readonly LookedUp[]>;

/** The system's resolver, as the runtime's fetch uses it: every address, in the order it gives them. */
export const systemLookup: Lookup = (hostname) => lookup(hostname, { all: true, verbatim: true });

/** How long a lookup may take before the request is given up, unsent. */
const LOOKUP_MS = 10_000;

const IP_LITERAL = /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:.]+\])$/i;

/**
 * Why the request may not go to what `address`'s host name points at, or undefined when it may. An address written as an
 * IP address is not looked up: address.ts has checked it. A name that cannot be looked up is a problem too, because the
 * request could not be sent anyway.
 */
export async function lookupProblem(
    address: string,
    allowPlainLocal: readonly number[],
    find: Lookup = systemLookup,
): Promise<string | undefined> {
    let url: URL;
    try {
        url = new URL(address);
    } catch {
        return "is not a valid address";
    }
    const hostname = url.hostname.replace(/\.$/, "").toLowerCase();
    if (IP_LITERAL.test(hostname)) return undefined;
    let found: readonly LookedUp[];
    try {
        found = await Promise.race([
            find(hostname),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), LOOKUP_MS).unref()),
        ]);
    } catch {
        return `${hostname} could not be looked up`;
    }
    if (found.length === 0) return `${hostname} could not be looked up`;
    for (const { address: ip } of found) {
        const blocked = blockedIp(ip);
        if (blocked === undefined) continue;
        if (!blocked.local) return `${hostname} points at ${blocked.reason}, which is never called`;
        // This machine is reached by its own name only, and on a port the configuration lists.
        const isLocalhost = hostname === "localhost";
        if (!isLocalhost) return `${hostname} points at this machine, which is called only as 127.0.0.1 or localhost`;
        if (!allowPlainLocal.includes(portOf(url)))
            return `is this machine, which needs its port ${portOf(url)} in "allowPlainLocal" in the api section`;
    }
    return undefined;
}
