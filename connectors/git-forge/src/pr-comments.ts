// `pr comments` on GitHub. It puts together what GitHub keeps in three places (the conversation, the reviews, and the
// threads of line comments) so a reviewer's findings are read in one call, with the thread ids that `pr reply` and
// `pr resolve` take.
import type { Call, Planned, Reply } from "./call.ts";
import { readOnly } from "./call.ts";
import { ghOptions, ghTarget, graphql } from "./github.ts";
import { checkLine } from "./names.ts";
import { selectorFor, viewPr } from "./pr-read.ts";
import { resolveRepo } from "./repo.ts";
import { entry, oldestFirst, plural } from "./text.ts";

const QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      comments(first: 100) { totalCount nodes { author { login } body createdAt } }
      reviews(first: 100) { totalCount nodes { author { login } state body submittedAt } }
      reviewThreads(first: 100) {
        totalCount
        nodes { id isResolved isOutdated path line comments(first: 50) { nodes { author { login } body createdAt } } }
      }
    }
  }
}`;

interface Node {
    author?: { login?: string } | null;
    body?: string;
    createdAt?: string;
    submittedAt?: string;
    state?: string;
}

interface Thread {
    id: string;
    isResolved: boolean;
    isOutdated: boolean;
    path: string;
    line: number | null;
    comments: { nodes: Node[] };
}

interface PullComments {
    comments: { totalCount: number; nodes: Node[] };
    reviews: { totalCount: number; nodes: Node[] };
    reviewThreads: { totalCount: number; nodes: Thread[] };
}

export interface CommentsParams {
    repo?: string;
    number?: number;
    branch?: string;
    author?: string;
    unresolved?: boolean;
}

const login = (node: Node): string => node.author?.login ?? "unknown";
const when = (at: string | undefined): string => (at ?? "").slice(0, 16);

function threadText(thread: Thread): string {
    const where = `${thread.path}${thread.line ? `:${thread.line}` : ""}`;
    const state = `${thread.isResolved ? "resolved" : "unresolved"}${thread.isOutdated ? ", outdated" : ""}`;
    const inner = thread.comments.nodes
        .map((comment, index) =>
            entry(
                `${index === 0 ? "" : "reply "}@${login(comment)} ${when(comment.createdAt)}`,
                comment.body ?? "",
            ).replace(/^/gm, "  "),
        )
        .join("\n");
    return `thread ${thread.id} ${where} [${state}]\n${inner}`;
}

/** The comments, reviews and threads the filters let through, each with its time. */
function itemsOf(pr: PullComments, author: string | undefined, unresolved: boolean) {
    const by = (node: Node) => author === undefined || login(node).toLowerCase() === author.toLowerCase();
    const items: Array<{ at: string; text: string }> = [];
    if (!unresolved) {
        for (const comment of pr.comments.nodes.filter(by)) {
            const head = `${when(comment.createdAt)} comment @${login(comment)}`;
            items.push({ at: comment.createdAt ?? "", text: entry(head, comment.body ?? "") });
        }
        for (const review of pr.reviews.nodes.filter((node) => by(node) && (node.body ?? "").trim() !== "")) {
            const head = `${when(review.submittedAt)} review ${(review.state ?? "").toLowerCase()} @${login(review)}`;
            items.push({ at: review.submittedAt ?? "", text: entry(head, review.body ?? "") });
        }
    }
    for (const thread of pr.reviewThreads.nodes) {
        if (unresolved && thread.isResolved) continue;
        if (author !== undefined && !thread.comments.nodes.some(by)) continue;
        items.push({ at: thread.comments.nodes[0]?.createdAt ?? "", text: threadText(thread) });
    }
    return items;
}

function report(number: number, pr: PullComments, author: string | undefined, unresolved: boolean): Reply {
    const items = itemsOf(pr, author, unresolved);
    if (items.length === 0) {
        return { text: `pull request ${number}: nothing to show${unresolved ? " (no unresolved threads)" : ""}.` };
    }
    const { shown, left } = oldestFirst(items);
    const more = (["comments", "reviews", "reviewThreads"] as const).filter((kind) => pr[kind].totalCount > 100);
    return {
        text: [
            `pull request ${number}: ${plural(items.length, "item")}`,
            ...shown,
            left > 0 ? `... ${left} more items; filter by author or unresolved` : "",
            more.length > 0
                ? `(GitHub holds more than 100 ${more.join(", ")}; only the first 100 of each are read)`
                : "",
        ]
            .filter(Boolean)
            .join("\n"),
        facts: { pr: number },
        data: { threads: pr.reviewThreads.nodes.map((thread) => thread.id) },
    };
}

export function planComments(params: CommentsParams, call: Call): Planned {
    const author = params.author === undefined ? undefined : checkLine(params.author, "author").replace(/^@/, "");
    return readOnly(`pr comments ${params.number ?? params.branch ?? "here"} in ${params.repo ?? "here"}`, async () => {
        const repo = await resolveRepo(params.repo, call.cwd, call.jig, call.signal);
        const target = await ghTarget(repo, call);
        if (target.remote === undefined) {
            throw new Error(`origin of ${repo.name} is not a GitHub repository, so GitHub cannot be asked about it`);
        }
        const number =
            params.number ?? (await viewPr(target, await selectorFor(repo, params, call), call, "number")).number;
        const { owner, name } = target.remote;
        const data = await graphql<{ repository: { pullRequest: PullComments | null } }>(
            call,
            QUERY,
            { owner, name, number },
            ghOptions(target, call),
        );
        const pr = data.repository.pullRequest;
        if (!pr) throw new Error(`pull request ${number} was not found in ${target.remote.slug}`);
        return report(number, pr, author, params.unresolved === true);
    });
}
