// What the model reads: a status line, the request and its environment, and the server's answer (a few headers and the
// body) between two markers. A non-2xx answer is a normal result, not an error: the status and the body are what the model
// reasons from.
//
// The answer is the server's text, and a server can write anything into it, including lines that look like instructions or
// like the end of the answer. So the answer goes between two markers that carry a tag the server cannot know (a new one for
// every call, made after the answer came), every kind of line break is made a plain one before the lines are counted, and a
// line of the answer that looks like a marker is replaced. The whole result fits in MAX_TEXT, so that Jig never cuts it and
// the end marker is always there; when the answer does not fit, what is shown is cut here, the note saying so comes after the
// end marker, and the whole answer goes in the result's structured data, which Jig keeps in a file and points to.
//
// None of the lines written here holds a brace, a bracket, a quote or an equals sign, so Jig's masking leaves them as they are.
import { STATUS_CODES } from "node:http";
import { fitted, framed, plainLine, untrustedLines } from "@clawdbuilder/jig-runtime";
import { prettyJson } from "./json.ts";
import { READ_METHODS } from "./plan.ts";
import type { Plan } from "./plan.ts";
import type { Sent } from "./http.ts";
import { MAX_ANSWER_BYTES } from "./wire.ts";
import type { Answer } from "./wire.ts";

/** The longest text a result has, under the size at which Jig cuts a result, so the end marker is always shown. */
export const MAX_TEXT = 40_000;
/** Room kept after the answer for the notes that follow the end marker. */
const TAIL_ROOM = 400;

const SHOWN_HEADERS = 6;
/** What a follow-up needs: the id of the request, to find it in the other side's logs. */
const TRACE = /trace|request-?id|correlation-?id/i;

/** A header value on one line, cut: it is text from outside. */
const headerValue = (text: string): string =>
    text
        .replace(/[\x00-\x1f\x7f\x85\u2028\u2029\s]+/g, " ")
        .trim()
        .slice(0, 200);

/** `content-type`, `location` and trace or request ids: what a follow-up needs, and not the rest. */
export function shownHeaders(headers: Readonly<Record<string, string>>): string[] {
    return Object.entries(headers)
        .filter(([name]) => name === "content-type" || name === "location" || TRACE.test(name))
        .slice(0, SHOWN_HEADERS)
        .map(([name, value]) => `${name}: ${headerValue(value)}`);
}

/** Whether a body says it is JSON, by its type or by how it starts. */
function looksLikeJson(answer: Answer): boolean {
    const type = answer.headers["content-type"] ?? "";
    return /json/i.test(type) || /^\s*[{[]/.test(answer.text);
}

/** The body as lines, and notes about how it is shown. */
function bodyOf(answer: Answer): { lines: string[]; notes: string[] } {
    const pretty = prettyJson(answer.text);
    if (pretty !== undefined) return { lines: untrustedLines(pretty), notes: [] };
    if (looksLikeJson(answer)) {
        // JSON that does not parse, most often an answer that was cut: on one line, so that Jig's masking, which reads JSON
        // as a whole, withholds it in an environment that masks, instead of reading it line by line and letting a name through.
        const line = answer.text.replace(/[\s\x85\u2028\u2029]+/g, " ").trim();
        return { lines: untrustedLines(line), notes: ["The answer is not valid JSON, so it is shown on one line."] };
    }
    return { lines: untrustedLines(answer.text), notes: [] };
}

/** Sentences for the cases where the status alone would mislead the model. */
function notesFor(plan: Plan, sent: Sent): string[] {
    const { status, headers } = sent.answer;
    const notes = [...sent.notes];
    if (status >= 300 && status < 400 && headers.location !== undefined) {
        notes.push("Redirects are not followed: the location header says where the server points.");
    }
    if (!READ_METHODS.has(plan.method) && (status >= 500 || status === 408)) {
        notes.push(
            "The server reported an error, but a write may still have been carried out: " +
                "check with a GET before sending it again.",
        );
    }
    return notes;
}

/** `Get order (orders) in Staging (staging)`: which request ran, and where. */
export function whereOf(plan: Plan): string {
    const from = plan.collection === undefined ? "" : ` (${plainLine(plan.collection)})`;
    return `${plainLine(plan.request)}${from} in ${plainLine(plan.environment)} (${plan.jigEnvironment})`;
}

export function statusLine(plan: Plan, answer: Answer): string {
    const statusText = STATUS_CODES[answer.status];
    return `${plan.method} ${plan.url} -> HTTP ${answer.status}${statusText === undefined ? "" : ` ${statusText}`}`;
}

/** A result: the text the model reads, and the whole body when the text holds only part of it. */
export interface Rendered {
    text: string;
    whole?: string;
}

/** The result of one request, in at most `budget` characters, its answer framed with `tag`. */
export function renderResult(plan: Plan, sent: Sent, tag: string, budget = MAX_TEXT): Rendered {
    const { answer } = sent;
    const head = [statusLine(plan, answer), `Request: ${whereOf(plan)}`, ...notesFor(plan, sent)];
    const headers = shownHeaders(answer.headers);
    const tail: string[] = [];
    if (answer.cut) tail.push(`[the answer was cut at ${MAX_ANSWER_BYTES} bytes]`);
    let inside = headers;
    let whole: string | undefined;
    if (answer.binary) {
        head.push(`(binary body, ${answer.bytes} bytes${answer.cut ? ", cut" : ""})`);
    } else if (answer.text.trim() === "") {
        head.push("(empty body)");
    } else {
        const body = bodyOf(answer);
        head.push(...body.notes);
        const all = [...headers, "", ...body.lines];
        // What the frame and the lines around it take, before the answer's own lines.
        const around = [...head, ...framed([], "http answer", "the server's answer", tag), ...tail].join("\n").length;
        const fit = fitted(all, budget - around - TAIL_ROOM);
        inside = fit.lines;
        if (fit.cut) {
            whole = answer.text;
            tail.unshift(
                `[the answer is cut to fit: ${Math.max(fit.lines.length - headers.length - 1, 0)} of its ${body.lines.length} lines are shown; the whole answer is in this result's structured data]`,
            );
        }
    }
    const lines = [
        ...head,
        ...(inside.length === 0 ? [] : framed(inside, "http answer", "the server's answer", tag)),
        ...tail,
    ];
    return whole === undefined ? { text: lines.join("\n") } : { text: lines.join("\n"), whole };
}
