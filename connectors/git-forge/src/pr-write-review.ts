// What is said on a pull request on GitHub: comment, reply, resolve and review. The whole text is on the review screen
// before it is sent, and each is sent once.
import { InputError } from "@clawdbuilder/jig-runtime";
import type { Call, Planned, Reply } from "./call.ts";
import { afterwards, digest, reviewPreview } from "./call.ts";
import { ghJson, ghOptions, ghTarget, ghWrite, graphql, lastLine } from "./github.ts";
import type { GhOptions } from "./github.ts";
import { checkBody, checkNumber } from "./names.ts";
import { placeOf } from "./pr-write-basic.ts";
import { resolveRepo } from "./repo.ts";
import type { Repo } from "./repo.ts";
import { scrub } from "./run.ts";
import { afterLostReply } from "./sent.ts";

/** The time a write began, to the second, as GitHub writes times: what a lost reply's check looks from. */
const startedAt = (): string => new Date(Date.now() - 1000).toISOString().slice(0, 19);

export async function planComment(
    params: { repo?: string; number?: number; body?: string },
    call: Call,
): Promise<Planned> {
    const number = checkNumber(params.number);
    const body = checkBody(params.body);
    const repo = await resolveRepo(params.repo, call.cwd, call.jig, call.signal);
    const target = await ghTarget(repo, call);
    return {
        preview: reviewPreview(
            `comment on pull request ${number} in ${placeOf(target)}`,
            body,
            digest("pr comment", target.id, number, body),
        ),
        run: async () => {
            const started = startedAt();
            const args = ["pr", "comment", String(number), "--body-file", "-", ...target.flags];
            const sent = await ghWrite(call, "gh pr comment", args, { ...ghOptions(target, call), input: body });
            if (sent.kind === "sent") {
                const url = lastLine(sent.result.stdout);
                return {
                    text: `Commented on pull request #${number} in ${repo.name}${url.startsWith("http") ? `: ${url}` : "."}`,
                    facts: { pr: number },
                    data: { number, url: url || undefined },
                };
            }
            return afterLostReply("gh pr comment", sent.why, async () => {
                const later = afterwards(call);
                const view = ["pr", "view", String(number), "--json", "comments", ...target.flags];
                const now = await ghJson<{ comments: { body: string; createdAt: string; url: string }[] }>(
                    later,
                    "gh pr view",
                    view,
                    ghOptions(target, later),
                );
                const found = now.comments
                    .slice(-10)
                    .find((comment) => comment.body.trim() === body.trim() && comment.createdAt >= started);
                return found ? `Commented on pull request #${number} in ${repo.name}: ${found.url}` : undefined;
            });
        },
    };
}

// ---- review threads -------------------------------------------------------------------------------------------------

const REPLY = `mutation($thread: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $thread, body: $body}) { comment { url } }
}`;
const RESOLVE = `mutation($thread: ID!) {
  resolveReviewThread(input: {threadId: $thread}) { thread { isResolved } }
}`;
const THREAD = `query($thread: ID!) {
  node(id: $thread) { ... on PullRequestReviewThread { isResolved comments(last: 5) { nodes { body url createdAt } } } }
}`;

interface ThreadState {
    node: { isResolved?: boolean; comments?: { nodes: { body: string; url: string; createdAt: string }[] } } | null;
}

function checkThread(value: unknown): string {
    if (typeof value !== "string" || !/^[A-Za-z0-9_=-]{8,200}$/.test(value)) {
        throw new InputError("thread must be a review thread id such as PRRT_kwDO...; pr comments lists them");
    }
    return value;
}

/**
 * Where a thread's calls go. A thread id is global on GitHub, so a call needs no repository; when there is one, it says
 * which host and account to use.
 */
async function threadPlace(repo: Repo | undefined, call: Call) {
    if (repo === undefined) {
        const options = (from: Call): GhOptions => ({ cwd: from.cwd, signal: from.signal });
        return { id: "github.com", where: "", options };
    }
    const target = await ghTarget(repo, call);
    return {
        id: target.id,
        where: ` (from ${placeOf(target)})`,
        options: (from: Call): GhOptions => ghOptions(target, from),
    };
}

type Place = Awaited<ReturnType<typeof threadPlace>>;

interface Mutation {
    what: string;
    query: string;
    variables: Record<string, unknown>;
    /** Whether the change is there, after a lost reply: the success text, or undefined. */
    look(): Promise<string | undefined>;
    done(data: unknown): string;
}

/** A GraphQL mutation through gh, sent once like every other write. */
async function mutate(place: Place, mutation: Mutation, call: Call): Promise<Reply> {
    const { what, query, variables } = mutation;
    const sent = await ghWrite(call, what, ["api", "graphql", "--input", "-"], {
        ...place.options(call),
        input: JSON.stringify({ query, variables }),
    });
    if (sent.kind === "lost") return afterLostReply(what, sent.why, () => mutation.look());
    const parsed = JSON.parse(sent.result.stdout || "{}") as { data?: unknown; errors?: { message?: string }[] };
    if (parsed.errors?.length) {
        throw new Error(`${what} failed: ${scrub(parsed.errors[0]?.message ?? "GitHub refused it")}`);
    }
    return { text: mutation.done(parsed.data) };
}

function threadState(place: Place, thread: string, call: Call): Promise<ThreadState> {
    const later = afterwards(call);
    return graphql<ThreadState>(later, THREAD, { thread }, place.options(later));
}

export async function planReply(
    params: { thread?: string; body?: string },
    call: Call,
    repo: Repo | undefined,
): Promise<Planned> {
    const thread = checkThread(params.thread);
    const body = checkBody(params.body);
    const place = await threadPlace(repo, call);
    return {
        preview: reviewPreview(
            `reply in review thread ${thread}${place.where}`,
            body,
            digest("pr reply", place.id, thread, body),
        ),
        run: () => {
            const started = startedAt();
            return mutate(
                place,
                {
                    what: "gh api graphql (reply)",
                    query: REPLY,
                    variables: { thread, body },
                    look: async () => {
                        const now = await threadState(place, thread, call);
                        const found = now.node?.comments?.nodes.find(
                            (comment) => comment.body.trim() === body.trim() && comment.createdAt >= started,
                        );
                        return found ? `Replied in review thread ${thread}: ${found.url}` : undefined;
                    },
                    done: (data) => {
                        const answer = data as { addPullRequestReviewThreadReply?: { comment?: { url?: string } } };
                        const url = answer?.addPullRequestReviewThreadReply?.comment?.url ?? "";
                        return `Replied in review thread ${thread}: ${url}`.trimEnd();
                    },
                },
                call,
            );
        },
    };
}

export async function planResolve(params: { thread?: string }, call: Call, repo: Repo | undefined): Promise<Planned> {
    const thread = checkThread(params.thread);
    const place = await threadPlace(repo, call);
    const done = `Resolved review thread ${thread}.`;
    return {
        preview: {
            summary: `resolve review thread ${thread}${place.where}`,
            fingerprint: digest("pr resolve", place.id, thread),
        },
        run: () =>
            mutate(
                place,
                {
                    what: "gh api graphql (resolve)",
                    query: RESOLVE,
                    variables: { thread },
                    look: async () => ((await threadState(place, thread, call)).node?.isResolved ? done : undefined),
                    done: () => done,
                },
                call,
            ),
    };
}

// ---- review ---------------------------------------------------------------------------------------------------------

export async function planReview(
    params: { repo?: string; number?: number; event?: string; body?: string },
    call: Call,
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
    const repo = await resolveRepo(params.repo, call.cwd, call.jig, call.signal);
    const target = await ghTarget(repo, call);
    const verb = event === "comment" ? "a review comment" : "a request for changes";
    return {
        preview: reviewPreview(
            `send ${verb} on pull request ${number} in ${placeOf(target)}`,
            body,
            digest("pr review", target.id, number, event, body),
        ),
        run: async () => {
            const started = startedAt();
            const flag = event === "comment" ? "--comment" : "--request-changes";
            const done = `Sent ${verb} on pull request #${number} in ${repo.name}.`;
            const args = ["pr", "review", String(number), flag, "--body-file", "-", ...target.flags];
            const sent = await ghWrite(call, "gh pr review", args, { ...ghOptions(target, call), input: body });
            if (sent.kind === "sent") return { text: done, facts: { pr: number } };
            return afterLostReply("gh pr review", sent.why, async () => {
                const later = afterwards(call);
                const view = ["pr", "view", String(number), "--json", "reviews", ...target.flags];
                const now = await ghJson<{ reviews: { body: string; submittedAt: string; state: string }[] }>(
                    later,
                    "gh pr view",
                    view,
                    ghOptions(target, later),
                );
                const state = event === "comment" ? "COMMENTED" : "CHANGES_REQUESTED";
                const landed = now.reviews
                    .slice(-10)
                    .some(
                        (review) =>
                            review.state === state &&
                            review.body.trim() === body.trim() &&
                            review.submittedAt >= started,
                    );
                return landed ? done : undefined;
            });
        },
    };
}
