// `health` by address: one GET on the https address the catalog gives, to see whether the service answers.
//
// The address is the catalog's: the model gives no path, header or body. The request is Jig's `http.request`, so a
// redirect is never followed, the time limit holds, only the first 4 KiB of the body is read, and a failure is an
// HttpError whose words hold no address, header or query. The answer is its status and the first part of its body, which
// is outside text: it is shown between markers that carry the tag of the result, with terminal sequences and control
// characters taken out (see framing.ts). A status that is not 2xx is a result, not an error: that is what the check is
// for. A request that gets no answer is an error that says why, in words of this plugin and never Node's.
import type { HttpResponse, JigApi } from "@clawdbuilder/jig-protocol";
import { isHttpError } from "@clawdbuilder/jig-runtime";
import { healthProblem } from "../catalog.ts";
import { BODY_BUDGET, frame } from "../framing.ts";
import { clean, oneLine } from "../values.ts";
import type { Outcome } from "../values.ts";

/** How long the service has to answer. */
export const HEALTH_TIMEOUT_MS = 10_000;
/** How much of the body is read and shown. The rest is not read at all. */
export const BODY_BYTES = BODY_BUDGET.bytes;
/** The system the request is made for, as sign-in services, transports and the record know it. */
const SYSTEM = "ops:health";
const SNIFF_BYTES = 512;

/** The parts of the check a test replaces, and the tag of the call's result. */
export interface HealthDeps {
    timeoutMs: number;
    tag?: string;
}

/** The address as a message may show it: a query string can hold a token, so it is left out. */
export function shownAddress(address: string): string {
    const url = new URL(address);
    return `${url.origin}${url.pathname}${url.search === "" ? "" : "?…"}`;
}

/** Why a request got no answer, as one clause. HttpError's own words are plain, so those not named here are used as they are. */
function noAnswer(error: unknown, signal: AbortSignal | undefined, timeoutMs: number): string {
    if (signal?.aborted === true) return "the check was cancelled";
    if (!isHttpError(error)) return "the connection failed";
    switch (error.code) {
        case "aborted":
            return "the check was cancelled";
        case "timeout":
            return `no answer within ${timeoutMs / 1000} s`;
        case "ENOTFOUND":
        case "EAI_AGAIN":
            return `the name does not resolve (${error.code})`;
        case "ECONNREFUSED":
            return "the connection was refused (ECONNREFUSED)";
        default:
            return oneLine(clean(error.message), 160);
    }
}

/** True when the start of the body holds a NUL byte, which text never does. */
function isBinary(body: string): boolean {
    return Buffer.from(body.slice(0, SNIFF_BYTES), "utf8").subarray(0, SNIFF_BYTES).includes(0);
}

/** The status line, the reply in a frame (or a word that says why not), and a note when the body goes on. */
function answer(where: string, reply: HttpResponse, tag: string | undefined): Outcome {
    const location = reply.headers.location;
    const binary = isBinary(reply.body);
    const lines = [`${where} -> HTTP ${reply.status}${location === undefined ? "" : " (a redirect, not followed)"}`];
    // The address a redirect points to is the service's own word, so it is framed with the body.
    const outside = [...(location === undefined ? [] : [`location: ${location}`]), ...(binary ? [] : [reply.body])];
    const text = clean(outside.join("\n"));
    if (binary) lines.push(`(not text: ${reply.bytes} bytes read)`);
    if (text !== "") {
        const options = tag === undefined ? {} : { tag };
        lines.push(frame(text, "health reply", "the reply of the service to the health check", BODY_BUDGET, options));
    } else if (!binary) {
        lines.push("(empty body)");
    }
    if (reply.truncated) lines.push(`[the body goes on; only the first ${BODY_BYTES} bytes are read]`);
    return {
        text: lines.join("\n"),
        facts: { status: reply.status, cut: reply.truncated },
        details: { status: reply.status, bytes: reply.bytes, cut: reply.truncated, redirect: location !== undefined },
    };
}

export async function urlHealth(
    jig: JigApi,
    address: string,
    signal: AbortSignal | undefined,
    deps: HealthDeps,
): Promise<Outcome> {
    const problem = healthProblem(address);
    if (problem !== undefined) throw new Error(`The health address is refused (it ${problem}). Nothing was sent`);
    const where = `GET ${shownAddress(address)}`;
    let reply: HttpResponse;
    try {
        reply = await jig.http.request(
            {
                system: SYSTEM,
                url: address,
                method: "GET",
                defaultHeaders: { accept: "*/*", "user-agent": "jig-ops" },
                timeoutMs: deps.timeoutMs,
                maxBytes: BODY_BYTES,
            },
            signal,
        );
    } catch (error) {
        throw new Error(`${where}: ${noAnswer(error, signal, deps.timeoutMs)}`);
    }
    return answer(where, reply, deps.tag);
}
