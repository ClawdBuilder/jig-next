// The ticket's status in the issue tracker, for `ticket-closed` and the workbench's card. This connector may not import
// the jira connector, and it does not need to: the `jira` section of jig.json is configuration both can read (as
// forge.ts reads `git`'s), and its `auth` names secret references, never a secret. So this file reads that section as
// data and asks Jig's HTTP (`jig.http.request`) for one issue's status, saying where the credential comes from. Jig reads
// the credential and sends the request; no value is ever in this connector's hands. It is a GET, it never asks the person
// anything, and it ends after READ_TIMEOUT_MS, a secret store that waits to be unlocked included.
import type { HttpAuth, JigApi } from "@clawdbuilder/jig-protocol";
import { errorMessage, isHttpError, isObject, oneLine } from "@clawdbuilder/jig-runtime";
import type { TicketStatusReading } from "./store.ts";

export const READ_TIMEOUT_MS = 10_000;
/** A reply is a small JSON document: `fields=status` keeps it so. */
const MAX_ANSWER_BYTES = 256 * 1024;
const MAX_TEXT = 190;
/** A secret reference has a scheme and a name (`pass:work/jira-token`); a token pasted into `jig.json` has neither. */
const SECRET_REFERENCE = /^[a-z][a-z0-9+.-]*:\S+$/;
const CLOUD_ID = /^[A-Za-z0-9-]{1,128}$/;
const HINTS: Readonly<Record<number, string>> = {
    401: "Jira did not accept the sign-in; the token may have expired or be wrong",
    403: "Jira denied access; the account may lack permission for this ticket",
    404: "Jira does not know this ticket, or the account cannot see it",
    429: "Jira is rate limiting; try again later",
};

/** What a read came to: the status, or why there is none. `notSetUp` marks a person who has no `jira` section. */
export type StatusOutcome =
    | { ok: true; name: string; category: string }
    | { ok: false; error: string; notSetUp?: true };

/** Where a request goes and where its credential comes from. */
interface Access {
    base: string;
    how: { auth: HttpAuth } | { transport: string };
}

const failure = (error: string, notSetUp = false): StatusOutcome => ({
    ok: false,
    error: oneLine(error.replace(/[\u0000-\u001f\u007f]/g, " "), MAX_TEXT),
    ...(notSetUp ? { notSetUp: true as const } : {}),
});

/** A text field of Jira's answer as one short line, or undefined when it holds nothing. */
function lineOf(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const line = oneLine(value.replace(/[\u0000-\u001f\u007f]/g, " "), MAX_TEXT);
    return line === "" ? undefined : line;
}

function httpsSite(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    try {
        const url = new URL(value);
        const plain = url.username === "" && url.password === "" && url.search === "" && url.hash === "";
        return url.protocol === "https:" && url.hostname !== "" && plain
            ? `${url.origin}${url.pathname.replace(/\/+$/, "")}`
            : undefined;
    } catch {
        return undefined;
    }
}

const reference = (value: unknown): value is string => typeof value === "string" && SECRET_REFERENCE.test(value);

/**
 * The address and the credential source from the `jira` section, which the jira connector has already checked. It is
 * read again here and anything unexpected is a reason, not a guess: this must never send a request somewhere, or with
 * something, the section did not say.
 */
function accessFrom(section: unknown): Access | string {
    if (!isObject(section)) return "its settings are not an object";
    const site = httpsSite(section.site);
    if (site === undefined) return "jira.site is not an https address";
    const auth = section.auth;
    if (!isObject(auth)) return "jira.auth is missing";
    const { email, token, oauth, cloudId, signIn, transport } = auth;
    if (oauth !== undefined) {
        if (!reference(oauth)) return "jira.auth.oauth is not a secret reference";
        if (cloudId !== undefined && (typeof cloudId !== "string" || !CLOUD_ID.test(cloudId))) {
            return "jira.auth.cloudId is not a Cloud site id";
        }
        // The same cache label as the jira connector's, so one token serves both.
        const how = { auth: { oauth: { grant: "command" as const, command: oauth, cache: `jira:${oauth}` } } };
        return { base: cloudId === undefined ? site : `https://api.atlassian.com/ex/jira/${cloudId}`, how };
    }
    if (signIn !== undefined) {
        return typeof signIn === "string" && signIn !== ""
            ? { base: site, how: { auth: { signIn } } }
            : "jira.auth.signIn is not a service name";
    }
    if (transport !== undefined) {
        return typeof transport === "string" && transport !== ""
            ? { base: site, how: { transport } }
            : "jira.auth.transport is not a transport name";
    }
    if (!reference(token)) return "jira.auth.token is not a secret reference";
    if (email === undefined) return { base: site, how: { auth: { bearer: token } } };
    if (typeof email !== "string" || email === "") return "jira.auth.email is not an address";
    return { base: site, how: { auth: { basic: { user: email, password: token } } } };
}

/** Why a request got no answer, with no address and no credential in it. */
function lostBecause(error: unknown): string {
    if (!isHttpError(error)) return `no answer from Jira (${errorMessage(error)})`;
    if (error.code === "auth_failed") return `could not sign in to Jira: ${error.message}`;
    if (error.code === "timeout") return `Jira did not answer within ${READ_TIMEOUT_MS / 1000} s`;
    if (error.code === "aborted") return "the read was cancelled";
    return `no answer from Jira (${/^[A-Z][A-Z0-9_]+$/.test(error.code) ? error.code : error.message})`;
}

/** Jira's status and its category's key from an answer: `fields.status.name` and `fields.status.statusCategory.key`. */
function statusIn(body: string, ticket: string): StatusOutcome {
    let data: unknown;
    try {
        data = JSON.parse(body);
    } catch {
        return failure("Jira answered with something that is not JSON, such as a sign-in page");
    }
    const fields = isObject(data) && isObject(data.fields) ? data.fields : {};
    const status = isObject(fields.status) ? fields.status : {};
    const name = lineOf(status.name);
    const category = isObject(status.statusCategory) ? lineOf(status.statusCategory.key)?.toLowerCase() : undefined;
    if (name === undefined || category === undefined) return failure(`Jira's answer has no status for ${ticket}`);
    return { ok: true, name, category };
}

/**
 * Reads the ticket's status now. Never throws and never writes. Without a `jira` section it says so and does nothing;
 * with one, it sends one GET through `jig.http.request`.
 */
export async function readTicketStatus(jig: JigApi, ticket: string, signal?: AbortSignal): Promise<StatusOutcome> {
    const section = jig.config.section("jira");
    if (section === undefined) {
        const problem = jig.config.problems("jira")[0];
        return problem === undefined
            ? failure("Jira is not set up: jig.json has no jira section, so the ticket's status cannot be read", true)
            : failure(`the jira section of jig.json has a problem (${problem}), so the ticket's status cannot be read`);
    }
    const access = accessFrom(section);
    if (typeof access === "string") return failure(`the jira section cannot be used for a status read: ${access}`);
    const url = new URL(`${access.base}/rest/api/2/issue/${encodeURIComponent(ticket)}`);
    url.searchParams.set("fields", "status");
    const bound = AbortSignal.any([...(signal === undefined ? [] : [signal]), AbortSignal.timeout(READ_TIMEOUT_MS)]);
    try {
        const reply = await jig.http.request(
            {
                system: "jira",
                url: url.href,
                method: "GET",
                headers: { Accept: "application/json", "User-Agent": "jig-workflow" },
                ...access.how,
                timeoutMs: READ_TIMEOUT_MS,
                maxBytes: MAX_ANSWER_BYTES,
            },
            bound,
        );
        if (reply.truncated) return failure("Jira's answer is larger than it can be, so it was not read");
        if (reply.status >= 200 && reply.status < 300) return statusIn(reply.body, ticket);
        if (reply.status >= 300 && reply.status < 400) {
            return failure("Jira redirected the request, which is not followed: the sign-in may have expired");
        }
        return failure(`Jira said ${reply.status}: ${HINTS[reply.status] ?? "the read failed"}`);
    } catch (error) {
        return failure(lostBecause(error));
    }
}

/**
 * The reading to keep after a read. A read that worked replaces it. One that failed keeps the earlier name and category
 * (with their own time) and records why; with no earlier reading there is nothing to keep, and the reply says why.
 */
export function mergeTicketStatus(
    previous: TicketStatusReading | undefined,
    outcome: StatusOutcome,
    now: Date,
): TicketStatusReading | undefined {
    if (outcome.ok) return { at: now.toISOString(), name: outcome.name, category: outcome.category };
    return previous === undefined ? undefined : { ...previous, error: outcome.error };
}

/** A reading that still tells the age of a name that has not changed is written again after this long, not on every call. */
const REWRITE_AFTER_MS = 5 * 60_000;

/** Whether a reading is worth writing over the stored one: something differs, or the stored time is old enough to matter. */
export function worthSaving(stored: TicketStatusReading | undefined, next: TicketStatusReading): boolean {
    if (stored === undefined) return true;
    if (stored.name !== next.name || stored.category !== next.category || stored.error !== next.error) return true;
    return Date.parse(next.at) - Date.parse(stored.at) >= REWRITE_AFTER_MS;
}
