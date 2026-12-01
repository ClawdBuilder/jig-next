// The `review` tool's actions. `status` reads; `start`, `resolve` and `close` write only this connector's files and its
// local page; `passkey` carries out a passkey change the person started in the page, and always asks them first. No action
// approves a review: only a passkey assertion verified by the page's server does.
import type { CallContext, Preview, ToolResult } from "@clawdbuilder/jig-protocol";
import { InputError, RefusedError } from "@clawdbuilder/jig-runtime";
import type { PendingPasskey } from "./approval.ts";
import { grouped } from "./approval.ts";
import { describe, statusText, told } from "./format.ts";
import { HttpError } from "./http.ts";
import { collect } from "./scope.ts";
import type { ScopeRequest } from "./scope.ts";
import type { Opener, ReviewSession } from "./session.ts";
import type { ReviewFileScope, ReviewResolutionLocation } from "./types.ts";

type Input = Readonly<Record<string, unknown>>;

export interface Env {
    session: ReviewSession;
    stateDir: string;
    opener: Opener;
    openBrowser: boolean;
    heartbeatMs: number;
}

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/** A refusal of the session (an `HttpError` the page would get) as the tool's own. */
function asInput<T>(run: () => T): T {
    try {
        return run();
    } catch (error) {
        if (error instanceof HttpError) throw new InputError(`review: ${error.message}`);
        throw error;
    }
}

export function status(env: Env): ToolResult {
    const record = env.session.current();
    const pending = env.session.approval.pending();
    return {
        text: statusText(record, env.session.store.list(10), env.session.openPages(), pending),
        data: {
            ...(record === undefined
                ? {}
                : {
                      reviewId: record.id,
                      status: record.status,
                      round: record.iterations.length,
                      scope: record.fileScope,
                      openComments: record.comments.filter((c) => c.status === "submitted").length,
                      approved: record.status === "approved",
                      pendingConfirmation: record.pageApprovedAt !== undefined,
                  }),
            ...(pending === undefined ? {} : { passkeyChange: pending.kind }),
        },
    };
}

class NotOpened extends Error {}

export async function start(env: Env, input: Input, call: CallContext): Promise<ToolResult> {
    const request: ScopeRequest = {
        cwd: call.cwd,
        stateDir: env.stateDir,
        ...(input.scope === undefined ? {} : { scope: input.scope as ReviewFileScope }),
        ...(str(input.repo) === undefined ? {} : { repo: input.repo as string }),
        ...(str(input.path) === undefined ? {} : { path: input.path as string }),
        ...(str(input.ticket) === undefined ? {} : { ticket: (input.ticket as string).toUpperCase() }),
    };
    const collected = await collect({ jig: call.jig, signal: call.signal }, request);
    if (collected.diff.trim() === "") {
        const names = collected.repos.map((repo) => repo.name).join(", ");
        return {
            text: `Nothing to review: ${names} ${collected.repos.length === 1 ? "has" : "have"} no ${collected.scope} changes${collected.path === undefined ? "" : ` under ${collected.path}`}.`,
            data: { outcome: "nothing", scope: collected.scope },
        };
    }
    const { record } = env.session.round(collected, request);
    const waiting = `Waiting for the person to review ${describe(record)} in their browser.`;
    const heartbeat =
        call.progress === undefined ? undefined : setInterval(() => call.progress?.(waiting), env.heartbeatMs);
    heartbeat?.unref();
    try {
        const outcome = await env.session.wait(call.signal, async () => {
            const address = await env.session.pageAddress(record);
            // A page that is open already gets the new round by its event stream.
            if (env.openBrowser && env.session.openPages() === 0 && !(await env.opener(address, call.cwd))) {
                throw new NotOpened();
            }
            call.progress?.(waiting);
        });
        const reply = told(outcome, env.session.current() ?? record);
        return { text: reply.text, data: reply.data, facts: { round: record.iterations.length } };
    } catch (error) {
        if (!(error instanceof NotOpened)) throw error;
        return {
            text:
                `The review page could not be opened in a browser on this machine, so nobody can see ${describe(record)}. ` +
                "Ask the person whether a browser can be opened here (xdg-open, open, or cmd.exe on WSL), then call review start again.",
            data: { reviewId: record.id, outcome: "not-opened" },
            isError: true,
        };
    } finally {
        if (heartbeat !== undefined) clearInterval(heartbeat);
    }
}

function locations(raw: unknown): ReviewResolutionLocation[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    return raw.flatMap((entry): ReviewResolutionLocation[] => {
        if (typeof entry !== "object" || entry === null) return [];
        const { file, line, side } = entry as Record<string, unknown>;
        if (typeof file !== "string" || typeof line !== "number" || !Number.isInteger(line) || line < 1) {
            throw new InputError("review resolve: each of lines needs file (text) and line (a whole number from 1)");
        }
        return [{ filePath: file, line, ...(side === "old" || side === "new" ? { side } : {}) }];
    });
}

export function resolve(env: Env, input: Input): ToolResult {
    const kind = input.resolution;
    if (kind !== "fixed" && kind !== "answered" && kind !== "wont-fix") {
        throw new InputError("review resolve: resolution must be fixed, answered or wont-fix");
    }
    const where = locations(input.lines);
    const { resolution, open } = asInput(() =>
        env.session.resolve(String(input.comment), {
            kind,
            summary: String(input.note),
            ...(str(input.diff) === undefined ? {} : { beforeAfter: input.diff as string }),
            ...(where === undefined || where.length === 0 ? {} : { addressedLocations: where }),
        }),
    );
    const next =
        open === 0
            ? "Every comment has an answer: call review start for the next round."
            : `${open} ${open === 1 ? "comment is" : "comments are"} still open.`;
    return {
        text: `Recorded ${kind} for ${input.comment}; the page shows it. ${next}`,
        data: { comment: input.comment, resolution: resolution.id, kind, open },
    };
}

export async function close(env: Env): Promise<ToolResult> {
    const record = await env.session.close();
    if (record === undefined) return { text: "No review is open. The local review page is stopped.", data: {} };
    const kept = record.status === "approved" ? "it stays approved" : "it is kept as closed";
    return {
        text: `Closed ${describe(record)}: ${kept}. The local review page is stopped.`,
        data: { reviewId: record.id, status: record.status },
    };
}

// ---- passkey ---------------------------------------------------------------------------------------------------------

/** What the person is shown before a passkey change: its fingerprint, to compare with their device's. */
export function passkeyPreview(change: PendingPasskey): Preview {
    const fp = grouped(change.fingerprint);
    if (change.kind === "register") {
        return {
            summary: `Trust the passkey ${fp} to approve code reviews?`,
            body: [
                "# A passkey was created on the review page",
                "",
                `SHA-256 fingerprint: \`${fp}\``,
                "",
                "Say yes only if you created it just now, in your own browser. Once trusted, it approves reviews without",
                "asking here, and the agent cannot use it: approving needs your device and you.",
            ].join("\n"),
            format: "markdown",
            fingerprint: `passkey:register:${change.fingerprint}:${change.at}`,
            answers: { allow: "Trust this passkey", decline: "Not mine" },
        };
    }
    return {
        summary: `Remove the passkey ${fp}? It will no longer approve reviews.`,
        fingerprint: `passkey:remove:${change.fingerprint}:${change.at}`,
        answers: { allow: "Remove it", decline: "Keep it" },
    };
}

export function pendingChange(env: Env): PendingPasskey {
    const change = env.session.approval.pending();
    if (change === undefined) throw new InputError("review passkey: no passkey change waits for the person's yes");
    return change;
}

export function passkey(env: Env, seen: Preview | undefined): ToolResult {
    const change = pendingChange(env);
    const preview = passkeyPreview(change);
    // Only the person's yes to this exact change carries it out.
    if (seen === undefined || seen.fingerprint !== preview.fingerprint) {
        throw new RefusedError(
            "review passkey needs the person's yes to this exact change. Nothing was changed; call it again.",
        );
    }
    env.session.approval.confirm(change.fingerprint);
    return {
        text:
            change.kind === "register"
                ? `The person trusted the passkey ${grouped(change.fingerprint)}. Call review start to wait for their review.`
                : `The person removed the passkey ${grouped(change.fingerprint)}.`,
        data: { change: change.kind, fingerprint: change.fingerprint },
    };
}
