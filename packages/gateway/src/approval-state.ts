// The state of a question that is out with the person, across the two requests of an MCP `input_required` round trip.
//
// `requestState` goes to the client and comes back, so it is attacker-controlled. What goes out is signed with a secret of
// this process (HMAC-SHA256), and it only names a question this process still holds: the preview and the classification
// never leave. A state is taken once, for the same call, before it runs out. Everything else is refused.
import type { ApprovalRequest } from "@clawdbuilder/jig-runtime";
import type { Preview } from "@clawdbuilder/jig-protocol";
import { acceptedContent, inputRequired, inputResponse } from "@modelcontextprotocol/server";
import type { InputRequiredResult, InputResponses } from "@modelcontextprotocol/server";
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { digestOf } from "./canonical.ts";

/** The key of the one input request, in `inputRequests` and in `inputResponses`. */
export const APPROVAL_KEY = "approve";
export const DEFAULT_APPROVAL_TTL_MS = 10 * 60 * 1000;
/** Questions held at once. Beyond this the oldest one is dropped. */
export const MAX_PENDING = 100;
/** How much of a preview's body the form shows. */
const FORM_BODY_CHARS = 2000;

export type ApprovalChoice = "allow" | "allow-session" | "look" | "decline";
/** A choice, or why there is none: the form was closed, or what came back is not one of the choices offered. */
export type FormAnswer = ApprovalChoice | "cancelled" | "invalid";

const TITLES: Readonly<Record<ApprovalChoice, string>> = {
    allow: "Go ahead",
    "allow-session": "Allow for this session",
    look: "Look in browser",
    decline: "Don't",
};

/** One question that is out. */
export interface PendingApproval {
    id: string;
    tool: string;
    input: Record<string, unknown>;
    cwd: string;
    inputDigest: string;
    /** The question as the runtime put it: its preview is the one the person is shown, cleaned. */
    request: ApprovalRequest;
    /** The tool's preview as it made it. The tool gets it back as `call.seen`. */
    preview: Preview;
    previewFingerprint: string;
    /** The runtime's digest of what is asked about. */
    question: string;
    allowSession: boolean;
    /** Whether "Look in browser" is among the choices. */
    look: boolean;
    /** A line the form adds below the preview, such as where the whole of it is shown. */
    note?: string;
    /** Ends what the question keeps open, such as a view-only preview page. Called once, when the question is settled. */
    release?: () => void;
    askedAt: number;
    expiresAt: number;
}

export type NewApproval = Pick<PendingApproval, "tool" | "input" | "cwd" | "request" | "preview" | "question"> &
    Partial<Pick<PendingApproval, "look" | "note" | "release">>;

/** How the form is put: whether it offers "Look in browser", and a line it adds below the preview. */
export interface FormOptions {
    /** Default true. */
    look?: boolean;
    note?: string;
}

export type Taken =
    | { ok: true; pending: PendingApproval }
    | { ok: false; errorKind: "denied" | "expired"; reason: string };

export interface ApprovalStates {
    /** Holds a question and gives the signed state that names it. `dropped` is the oldest question, when it had to make
     *  room. */
    mint(question: NewApproval): { requestState: string; pending: PendingApproval; dropped?: PendingApproval };
    /** The question a state names, for this call. It cannot be taken again. */
    take(requestState: string, call: { tool: string; inputDigest: string }): Taken;
    /** Removes and gives the questions that ran out of time. */
    expired(): PendingApproval[];
    /** Removes and gives every question. */
    drain(): PendingApproval[];
}

/** What binds a state to a call: the tool, its arguments and its folder. */
export function inputDigest(tool: string, input: unknown, cwd: string): string {
    return digestOf([tool, input, cwd]);
}

export function previewFingerprint(preview: Preview): string {
    return digestOf([preview.summary, preview.body, preview.format, preview.html, preview.fingerprint]);
}

export function offeredChoices(allowSession: boolean, look = true): ApprovalChoice[] {
    return ["allow", ...(allowSession ? (["allow-session"] as const) : []), ...(look ? (["look"] as const) : [])];
}

function formMessage(request: ApprovalRequest, { look = true, note }: FormOptions): string {
    const { summary, body, html } = request.preview;
    const cut = body !== undefined && body.length > FORM_BODY_CHARS;
    const more = look && (cut || html !== undefined) ? ['(Choose "Look in browser" to read all of it.)'] : [];
    return [
        `Jig asks: ${request.header}`,
        summary,
        ...(body === undefined ? [] : ["", cut ? `${body.slice(0, FORM_BODY_CHARS)}…` : body]),
        ...more,
        ...(note === undefined ? [] : [note]),
    ].join("\n");
}

/** The form that asks: one choice among those offered. */
export function approvalForm(request: ApprovalRequest, options: FormOptions = {}) {
    const choices = offeredChoices(request.allowSession, options.look ?? true);
    return inputRequired.elicit({
        message: formMessage(request, options),
        requestedSchema: {
            type: "object",
            properties: {
                decision: {
                    type: "string",
                    title: "Your decision",
                    enum: choices,
                    enumNames: choices.map((choice) => TITLES[choice]),
                    default: "allow",
                },
            },
            required: ["decision"],
        },
    });
}

export function inputRequiredFor(pending: PendingApproval, requestState: string): InputRequiredResult {
    const form = approvalForm(pending.request, {
        look: pending.look,
        ...(pending.note === undefined ? {} : { note: pending.note }),
    });
    return inputRequired({ inputRequests: { [APPROVAL_KEY]: form }, requestState });
}

/** What came back from the form. Only an accepted form with exactly one offered choice is a choice. */
export function readDecision(
    responses: Record<string, unknown> | undefined,
    allowSession: boolean,
    look = true,
): FormAnswer {
    const view = inputResponse(responses as InputResponses | undefined, APPROVAL_KEY);
    if (view.kind !== "elicit") return "cancelled";
    if (view.action !== "accept") return view.action === "decline" ? "decline" : "cancelled";
    const content: unknown = acceptedContent(responses, APPROVAL_KEY);
    if (typeof content !== "object" || content === null || Array.isArray(content)) return "invalid";
    if (Object.keys(content).join() !== "decision") return "invalid";
    const { decision } = content as { decision: unknown };
    if (decision === "decline") return "decline";
    return offeredChoices(allowSession, look).find((choice) => choice === decision) ?? "invalid";
}

/** What of a question is signed into its state. */
function claimsOf(pending: PendingApproval) {
    const { id, tool, inputDigest, previewFingerprint, allowSession, look, expiresAt } = pending;
    return { id, tool, inputDigest, previewFingerprint, allowSession, look, expiresAt };
}

/** Ends what a question kept open. What fails to end changes nothing about the answer. */
export function releaseApproval(pending: PendingApproval): void {
    try {
        pending.release?.();
    } catch {
        // A page that cannot be closed runs out on its own.
    }
}

export function createApprovalStates(options: { ttlMs?: number; now?: () => number } = {}): ApprovalStates {
    const ttlMs = options.ttlMs ?? DEFAULT_APPROVAL_TTL_MS;
    const now = options.now ?? Date.now;
    const secret = randomBytes(32);
    const held = new Map<string, PendingApproval>();
    const sign = (payload: string): Buffer => createHmac("sha256", secret).update(payload).digest();

    /** The claims of a state this process signed, or undefined. */
    function verified(requestState: string): { id: string } | undefined {
        const [payload, mac, rest] = requestState.split(".");
        if (payload === undefined || mac === undefined || rest !== undefined) return undefined;
        const expected = sign(payload).toString("base64url");
        const given = Buffer.from(mac, "utf8");
        // The text is compared, not the decoded bytes: two spellings of the same bytes are not both ours.
        if (given.length !== expected.length || !timingSafeEqual(given, Buffer.from(expected, "utf8")))
            return undefined;
        return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { id: string };
    }

    const refused = (errorKind: "denied" | "expired", reason: string): Taken => ({ ok: false, errorKind, reason });

    return {
        mint(question) {
            const askedAt = now();
            const pending: PendingApproval = {
                ...question,
                input: structuredClone(question.input),
                id: randomUUID(),
                inputDigest: inputDigest(question.tool, question.input, question.cwd),
                previewFingerprint: previewFingerprint(question.preview),
                allowSession: question.request.allowSession,
                look: question.look ?? true,
                askedAt,
                expiresAt: askedAt + ttlMs,
            };
            const dropped = held.size >= MAX_PENDING ? held.values().next().value : undefined;
            if (dropped !== undefined) held.delete(dropped.id);
            held.set(pending.id, pending);
            const payload = Buffer.from(JSON.stringify(claimsOf(pending))).toString("base64url");
            return {
                requestState: `${payload}.${sign(payload).toString("base64url")}`,
                pending,
                ...(dropped === undefined ? {} : { dropped }),
            };
        },

        take(requestState, call) {
            const claims = verified(requestState);
            if (claims === undefined) {
                return refused("denied", "the approval state is not one this gateway signed; call the tool again");
            }
            const pending = held.get(claims.id);
            if (pending === undefined) {
                return refused("expired", "this approval was used already or is no longer held; call the tool again");
            }
            // From here on the question is spent, whatever comes of it. A refused one is released here; the caller
            // releases one it is given.
            held.delete(claims.id);
            const spent = (errorKind: "denied" | "expired", reason: string): Taken => {
                releaseApproval(pending);
                return refused(errorKind, reason);
            };
            if (digestOf(claims) !== digestOf(claimsOf(pending))) {
                return spent("denied", "the approval state does not match the question; call the tool again");
            }
            if (call.tool !== pending.tool || call.inputDigest !== pending.inputDigest) {
                return spent("denied", "the approval was given for a different call; call the tool again");
            }
            if (now() >= pending.expiresAt) {
                return spent("expired", "the approval ran out of time; call the tool again");
            }
            return { ok: true, pending };
        },

        expired() {
            const out = [...held.values()].filter((pending) => now() >= pending.expiresAt);
            for (const pending of out) held.delete(pending.id);
            return out;
        },

        drain() {
            const out = [...held.values()];
            held.clear();
            return out;
        },
    };
}
