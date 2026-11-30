// What is said on a merge request: comment, reply, resolve and review. The whole text is on the review screen before it
// is sent, and each is sent once.
import { InputError } from "@clawdbuilder/jig-runtime";
import type { Call, Planned } from "./call.ts";
import { afterwards, digest, reviewPreview } from "./call.ts";
import type { GitlabHome } from "./forge.ts";
import { answerOf, mrUrl, withQuery } from "./gitlab.ts";
import { get, glOf, placeOf, send } from "./gitlab-mr.ts";
import type { Gl } from "./gitlab-mr.ts";
import { parseThread, threadId } from "./gitlab-pr-comments.ts";
import type { GlDiscussion, GlNote } from "./gitlab-pr-comments.ts";
import { checkBody, checkNumber } from "./names.ts";
import { afterLostReply } from "./sent.ts";

const later = (gl: Gl): Gl => ({ ...gl, call: afterwards(gl.call) });

/** The newest notes of a merge request, for the one read that follows a write. */
function recentNotes(gl: Gl, number: number): Promise<GlNote[]> {
    const query = { sort: "desc", order_by: "created_at", per_page: 10 };
    return get<GlNote[]>(later(gl), "glab api (notes)", withQuery(`merge_requests/${number}/notes`, query));
}

/** A note made at or after `started` whose text is `body`. */
function madeSince(note: GlNote, body: string, started: string): boolean {
    return note.system !== true && (note.body ?? "").trim() === body.trim() && (note.created_at ?? "") >= started;
}

/** GitLab and this machine keep their own clocks, so a second is allowed. */
const startedAt = (): string => new Date(Date.now() - 1000).toISOString().slice(0, 19);

export async function planComment(
    params: { repo?: string; number?: number; body?: string },
    call: Call,
    home: GitlabHome,
): Promise<Planned> {
    const number = checkNumber(params.number);
    const body = checkBody(params.body);
    const gl = await glOf(params, call, home);
    return {
        preview: reviewPreview(
            `comment on merge request ${number} in ${placeOf(gl)}`,
            body,
            digest("mr comment", home.host, home.path, number, body),
        ),
        run: async () => {
            const started = startedAt();
            const what = "glab api (comment)";
            const endpoint = `merge_requests/${number}/notes`;
            const sent = await send(gl, { what, method: "POST", endpoint, body: { body } });
            const said = (id: number | undefined) =>
                `Commented on merge request !${number} in ${gl.repo.name}${id === undefined ? "." : `: ${mrUrl(home, number)}#note_${id}`}`;
            if (sent.kind === "sent") return { text: said(answerOf<GlNote>(sent)?.id), facts: { pr: number } };
            const look = async () => {
                const found = (await recentNotes(gl, number)).find((note) => madeSince(note, body, started));
                return found ? said(found.id) : undefined;
            };
            return afterLostReply(what, sent.why, look, "GitLab");
        },
    };
}

// ---- threads ------------------------------------------------------------------------------------------------------

function checkThread(value: unknown): { number: number; discussion: string } {
    const found = parseThread(value);
    if (!found) {
        throw new InputError(
            "thread must be a GitLab thread id such as 42:6a9c1750b37d513a43987b574953fceb50b03ce7 (the merge request number, a colon, the discussion); pr comments lists them",
        );
    }
    return found;
}

const discussionOf = (gl: Gl, number: number, discussion: string): Promise<GlDiscussion> =>
    get<GlDiscussion>(gl, "glab api (discussion)", `merge_requests/${number}/discussions/${discussion}`);

export async function planReply(
    params: { repo?: string; thread?: string; body?: string },
    call: Call,
    home: GitlabHome,
): Promise<Planned> {
    const { number, discussion } = checkThread(params.thread);
    const body = checkBody(params.body);
    const gl = await glOf(params, call, home);
    const thread = threadId(number, discussion);
    return {
        preview: reviewPreview(
            `reply in thread ${thread} of merge request ${number} in ${placeOf(gl)}`,
            body,
            digest("mr reply", home.host, home.path, thread, body),
        ),
        run: async () => {
            const started = startedAt();
            const what = "glab api (reply)";
            const endpoint = `merge_requests/${number}/discussions/${discussion}/notes`;
            const sent = await send(gl, { what, method: "POST", endpoint, body: { body } });
            const said = (id: number | undefined) =>
                `Replied in thread ${thread}${id === undefined ? "." : `: ${mrUrl(home, number)}#note_${id}`}`;
            if (sent.kind === "sent") return { text: said(answerOf<GlNote>(sent)?.id), facts: { pr: number } };
            const look = async () => {
                const now = await discussionOf(later(gl), number, discussion);
                const found = now.notes.find((note) => madeSince(note, body, started));
                return found ? said(found.id) : undefined;
            };
            return afterLostReply(what, sent.why, look, "GitLab");
        },
    };
}

/** A thread is resolved when every note that can be resolved is. */
const resolved = (discussion: GlDiscussion): boolean =>
    discussion.notes.filter((note) => note.resolvable === true).every((note) => note.resolved === true);

export async function planResolve(
    params: { repo?: string; thread?: string },
    call: Call,
    home: GitlabHome,
): Promise<Planned> {
    const { number, discussion } = checkThread(params.thread);
    const gl = await glOf(params, call, home);
    const thread = threadId(number, discussion);
    const now = await discussionOf(gl, number, discussion);
    if (!now.notes.some((note) => note.resolvable === true)) {
        throw new InputError(`thread ${thread} is a plain comment, not a thread that can be resolved`);
    }
    const already = resolved(now);
    return {
        preview: {
            summary: already
                ? `thread ${thread} is already resolved; nothing will be changed`
                : `resolve thread ${thread} in ${placeOf(gl)}`,
            fingerprint: digest("mr resolve", home.host, home.path, thread, already),
        },
        run: async () => {
            if (already) return { text: `Thread ${thread} was already resolved.` };
            const what = "glab api (resolve)";
            const done = `Resolved thread ${thread}.`;
            const endpoint = `merge_requests/${number}/discussions/${discussion}`;
            const sent = await send(gl, { what, method: "PUT", endpoint, body: { resolved: true } });
            if (sent.kind === "lost") {
                const look = async () =>
                    resolved(await discussionOf(later(gl), number, discussion)) ? done : undefined;
                return afterLostReply(what, sent.why, look, "GitLab");
            }
            const answer = answerOf<GlDiscussion>(sent);
            if (answer?.notes && !resolved(answer)) {
                throw new Error(`${what}: GitLab did not resolve thread ${thread}; pr comments shows where it stands`);
            }
            return { text: done, facts: { pr: number } };
        },
    };
}

// ---- review ---------------------------------------------------------------------------------------------------------

export async function planReview(
    params: { repo?: string; number?: number; event?: string; body?: string },
    call: Call,
    home: GitlabHome,
): Promise<Planned> {
    const number = checkNumber(params.number);
    // Approval is a person's decision: this action has no way to give it.
    if (params.event !== "comment" && params.event !== "request_changes") {
        throw new InputError(
            "pr review sends a comment or requests changes. It never approves: approval stays with a person.",
        );
    }
    const event = params.event;
    const body = checkBody(params.body);
    const gl = await glOf(params, call, home);
    // Publishing a review publishes every draft comment the signed-in user has pending on the request, theirs included.
    const drafts = await get<unknown[]>(gl, "glab api (draft notes)", `merge_requests/${number}/draft_notes`);
    if (drafts.length > 0) {
        throw new InputError(
            `the signed-in GitLab user has ${drafts.length} pending draft comment${drafts.length === 1 ? "" : "s"} on merge request ${number}, and a review would publish them too; publish or delete them in GitLab first`,
        );
    }
    const verb = event === "comment" ? "a review comment" : "a request for changes";
    return {
        preview: reviewPreview(
            `send ${verb} on merge request ${number} in ${placeOf(gl)}`,
            body,
            digest("mr review", home.host, home.path, number, event, body),
        ),
        run: async () => {
            const started = startedAt();
            const what = "glab api (review)";
            const done = `Sent ${verb} on merge request !${number} in ${gl.repo.name}.`;
            const look = async (): Promise<string | undefined> =>
                (await recentNotes(gl, number)).some((note) => madeSince(note, body, started)) ? done : undefined;
            const sent = await send(gl, {
                what,
                method: "POST",
                endpoint: `merge_requests/${number}/draft_notes/bulk_publish`,
                body: { note: body, reviewer_state: event === "comment" ? "reviewed" : "requested_changes" },
            });
            if (sent.kind === "lost") return afterLostReply(what, sent.why, look, "GitLab");
            // GitLab answers with no body, so one read confirms that the review note is there before it is called sent.
            if ((await look()) === undefined) {
                throw new Error(
                    `${what}: GitLab accepted the request, but one check does not show the review on merge request ${number}. Nothing was sent twice; look at the merge request before trying again.`,
                );
            }
            return { text: done, facts: { pr: number } };
        },
    };
}
