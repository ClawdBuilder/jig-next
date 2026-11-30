// `pr comments` on GitLab: the discussions of a merge request, with the thread ids that `pr reply` and `pr resolve` take.
// A thread is `<number>:<discussion id>`, because GitLab addresses a discussion by the merge request it is in and its id.
import type { Call, Planned, Reply } from "./call.ts";
import { readOnly } from "./call.ts";
import type { GitlabHome } from "./forge.ts";
import { glabPages, projectBase } from "./gitlab.ts";
import { glOf, mrNumber } from "./gitlab-mr.ts";
import { checkLine } from "./names.ts";
import type { CommentsParams } from "./pr-comments.ts";
import { entry, oldestFirst, plural } from "./text.ts";

/** Discussions are read this many pages of 100 deep. */
const DISCUSSION_PAGES = 5;

export interface GlNote {
    id: number;
    body?: string | null;
    author?: { username?: string } | null;
    created_at?: string;
    system?: boolean;
    resolvable?: boolean;
    resolved?: boolean;
    position?: {
        new_path?: string | null;
        old_path?: string | null;
        new_line?: number | null;
        old_line?: number | null;
    } | null;
}

export interface GlDiscussion {
    id: string;
    individual_note?: boolean;
    notes: GlNote[];
}

/** The thread a reply or a resolve takes: the merge request and the discussion, which GitLab needs both of. */
export const threadId = (iid: number, discussion: string): string => `${iid}:${discussion}`;

/** A thread id taken apart. Undefined when the text is not one. */
export function parseThread(value: unknown): { number: number; discussion: string } | undefined {
    const found = typeof value === "string" ? /^(\d{1,9}):([0-9a-f]{8,64})$/.exec(value) : null;
    return found ? { number: Number(found[1]), discussion: found[2] as string } : undefined;
}

const login = (note: GlNote): string => note.author?.username ?? "unknown";
const when = (note: GlNote): string => (note.created_at ?? "").slice(0, 16);

/** The file and line a diff comment stands on, such as `src/orders.ts:42`; the old side when the line was removed. */
function standsOn(note: GlNote): string {
    const position = note.position;
    if (!position) return "";
    const file = position.new_path ?? position.old_path ?? "";
    const line = position.new_line ?? position.old_line;
    return `${file}${line ? `:${line}` : ""}`;
}

/** A thread that can be resolved and is not: one of its notes is resolvable and open. */
const isOpen = (discussion: GlDiscussion): boolean =>
    discussion.notes.some((note) => note.resolvable === true && note.resolved !== true);

function stateOf(discussion: GlDiscussion): string {
    if (!discussion.notes.some((note) => note.resolvable === true)) return "not resolvable";
    return isOpen(discussion) ? "unresolved" : "resolved";
}

/** A discussion as text: a single comment, or a thread with its replies. */
function discussionText(thread: string, discussion: GlDiscussion, notes: readonly GlNote[]): string {
    const first = notes[0] as GlNote;
    if (discussion.individual_note === true) {
        return entry(`${when(first)} comment @${login(first)} (thread ${thread})`, first.body ?? "");
    }
    const inner = notes
        .map((note, index) =>
            entry(`${index === 0 ? "" : "reply "}@${login(note)} ${when(note)}`, note.body ?? "").replace(/^/gm, "  "),
        )
        .join("\n");
    const where = standsOn(first);
    return `thread ${thread}${where ? ` ${where}` : ""} [${stateOf(discussion)}]\n${inner}`;
}

function itemsOf(all: readonly GlDiscussion[], number: number, author: string | undefined, unresolved: boolean) {
    const by = (note: GlNote) => author === undefined || login(note).toLowerCase() === author.toLowerCase();
    return all.flatMap((discussion) => {
        const notes = discussion.notes.filter((note) => note.system !== true && (note.body ?? "").trim() !== "");
        if (notes.length === 0 || (unresolved && !isOpen(discussion))) return [];
        if (author !== undefined && !notes.some(by)) return [];
        const text = discussionText(threadId(number, discussion.id), discussion, notes);
        return [{ at: notes[0]?.created_at ?? "", text }];
    });
}

export function planComments(params: CommentsParams, call: Call, home: GitlabHome): Planned {
    const author = params.author === undefined ? undefined : checkLine(params.author, "author").replace(/^@/, "");
    const unresolved = params.unresolved === true;
    const summary = `pr comments ${params.number ?? params.branch ?? "here"} in ${params.repo ?? "here"}`;
    return readOnly(summary, async (): Promise<Reply> => {
        const gl = await glOf(params, call, home);
        const number = await mrNumber(gl, params);
        const { items: all, more } = await glabPages<GlDiscussion>(
            call,
            home,
            "glab api (discussions)",
            `${projectBase(home)}/merge_requests/${number}/discussions?per_page=100`,
            DISCUSSION_PAGES,
            gl.repo.root,
        );
        const items = itemsOf(all, number, author, unresolved);
        if (items.length === 0) {
            return { text: `merge request ${number}: nothing to show${unresolved ? " (no unresolved threads)" : ""}.` };
        }
        const { shown, left } = oldestFirst(items);
        const read = DISCUSSION_PAGES * 100;
        return {
            text: [
                `merge request ${number}: ${plural(items.length, "item")}`,
                ...shown,
                left > 0 ? `... ${left} more items; filter by author or unresolved` : "",
                more ? `(GitLab holds more than ${read} threads; only the first ${read} are read)` : "",
            ]
                .filter(Boolean)
                .join("\n"),
            facts: { pr: number },
            data: { threads: all.map((discussion) => threadId(number, discussion.id)) },
        };
    });
}
