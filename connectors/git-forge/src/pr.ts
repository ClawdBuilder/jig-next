// The `pr` tool: pull requests and reviews on GitHub, through gh, and merge requests on GitLab, through glab. The
// repository's origin decides which, never the call. Reads are external reads. Every write is an external write, so it
// asks, and text that people will read is on the review screen before it is sent.
import type { CallClass, EngineTool, JigApi, JsonSchema } from "@clawdbuilder/jig-protocol";
import type { Call, Planned } from "./call.ts";
import { forgeOf } from "./forge.ts";
import type { GitlabHome, Home } from "./forge.ts";
import { parseThread, planComments as planGitlabComments } from "./gitlab-pr-comments.ts";
import { planDiff as planGitlabDiff, planFiles as planGitlabFiles } from "./gitlab-pr-diff.ts";
import { planMerge as planGitlabMerge } from "./gitlab-pr-merge.ts";
import { planList as planGitlabList, planView as planGitlabView } from "./gitlab-pr-read.ts";
import * as gitlabBasic from "./gitlab-pr-write-basic.ts";
import * as gitlabReview from "./gitlab-pr-write-review.ts";
import { describeActions, unknownAction } from "./kit.ts";
import type { ActionTable } from "./kit.ts";
import { planComments } from "./pr-comments.ts";
import { planDiff, planFiles } from "./pr-diff.ts";
import { planMerge } from "./pr-merge.ts";
import { planList, planView } from "./pr-read.ts";
import { planCreate, planEdit, planReady } from "./pr-write-basic.ts";
import { planComment, planReply, planResolve, planReview } from "./pr-write-review.ts";
import { resolveRepo } from "./repo.ts";
import type { Repo } from "./repo.ts";
import { prSchema } from "./pr-schema.ts";
import { at, buildTool } from "./tool.ts";

export const PR_ACTIONS = {
    view: { summary: "state, review, checks and body", optional: ["repo", "number", "branch"] },
    list: {
        summary: "pull requests by state, author or branch",
        optional: ["repo", "state", "author", "branch", "limit"],
    },
    comments: {
        summary: "conversation, reviews and line comments, with thread ids",
        optional: ["repo", "number", "branch", "author", "unresolved"],
    },
    files: {
        summary: "changed files with status and line counts",
        optional: ["repo", "number", "branch"],
    },
    diff: {
        summary: "unified diff of the pull request, whole or filtered by path",
        optional: ["repo", "number", "branch", "path"],
    },
    create: {
        summary: "open one from a pushed branch; returns the open one if there is one",
        required: ["title"],
        optional: ["repo", "body", "branch", "base", "draft"],
    },
    edit: {
        summary: "title, body, base, labels, reviewers",
        required: ["number"],
        optional: ["repo", "title", "body", "base", "labels", "reviewers"],
    },
    ready: { summary: "draft to ready for review", required: ["number"], optional: ["repo"] },
    comment: { summary: "a comment on the conversation", required: ["number", "body"], optional: ["repo"] },
    reply: { summary: "a reply in a review thread", required: ["thread", "body"], optional: ["repo"] },
    resolve: { summary: "resolve a review thread", required: ["thread"], optional: ["repo"] },
    review: {
        summary: "comment or request changes; never approves",
        required: ["number", "event", "body"],
        optional: ["repo"],
    },
    merge: {
        summary: "merge, squash or rebase at the head you saw; or auto-merge",
        required: ["number", "method"],
        optional: ["repo", "auto"],
    },
} satisfies ActionTable;

const INPUT: JsonSchema = prSchema(Object.keys(PR_ACTIONS), describeActions(PR_ACTIONS));

function classifyPr(input: Readonly<Record<string, unknown>>): CallClass | undefined {
    const action = input.action;
    switch (action) {
        case "view":
        case "list":
        case "comments":
        case "files":
        case "diff":
            return at(action, "external", "read");
        case "create":
        case "edit":
        case "comment":
        case "reply":
        case "review":
            return at(action, "external", "write", { approval: "review" });
        case "ready":
        case "resolve":
        case "merge":
            return at(action, "external", "write");
        default:
            return undefined;
    }
}

type Input = Readonly<Record<string, unknown>>;

function planGitlab(params: Input, call: Call, home: GitlabHome): Planned | Promise<Planned> {
    const p = params as never;
    switch (params.action) {
        case "view":
            return planGitlabView(p, call, home);
        case "list":
            return planGitlabList(p, call, home);
        case "comments":
            return planGitlabComments(p, call, home);
        case "files":
            return planGitlabFiles(p, call, home);
        case "diff":
            return planGitlabDiff(p, call, home);
        case "create":
            return gitlabBasic.planCreate(p, call, home);
        case "edit":
            return gitlabBasic.planEdit(p, call, home);
        case "ready":
            return gitlabBasic.planReady(p, call, home);
        case "comment":
            return gitlabReview.planComment(p, call, home);
        case "reply":
            return gitlabReview.planReply(p, call, home);
        case "resolve":
            return gitlabReview.planResolve(p, call, home);
        case "review":
            return gitlabReview.planReview(p, call, home);
        case "merge":
            return planGitlabMerge(p, call, home);
        default:
            throw new Error(unknownAction("pr", params.action, Object.keys(PR_ACTIONS)));
    }
}

/** `repo` is the repository of a reply or a resolve; the other actions find their own. */
function planGithub(params: Input, call: Call, repo: Repo | undefined): Planned | Promise<Planned> {
    const p = params as never;
    switch (params.action) {
        case "view":
            return planView(p, call);
        case "list":
            return planList(p, call);
        case "comments":
            return planComments(p, call);
        case "files":
            return planFiles(p, call);
        case "diff":
            return planDiff(p, call);
        case "create":
            return planCreate(p, call);
        case "edit":
            return planEdit(p, call);
        case "ready":
            return planReady(p, call);
        case "comment":
            return planComment(p, call);
        case "reply":
            return planReply(p, call, repo);
        case "resolve":
            return planResolve(p, call, repo);
        case "review":
            return planReview(p, call);
        case "merge":
            return planMerge(p, call);
        default:
            throw new Error(unknownAction("pr", params.action, Object.keys(PR_ACTIONS)));
    }
}

/**
 * Finds the forge of the repository a call means. A reply or a resolve on GitHub names a thread by a global id, so with
 * no `repo` and no repository in the working folder it goes on without one; a GitLab thread needs its project.
 */
async function planPr(params: Input, call: Call): Promise<Planned> {
    const input = params.repo as string | undefined;
    const aThread = params.action === "reply" || params.action === "resolve";
    let repo: Repo | undefined;
    try {
        repo = await resolveRepo(input, call.cwd, call.jig, call.signal);
    } catch (error) {
        // A repository that was named, and is not there, is never passed over.
        if (!aThread || (input ?? "") !== "" || parseThread(params.thread) !== undefined) throw error;
    }
    const home: Home = repo === undefined ? { forge: "github" } : await forgeOf(repo, call);
    return home.forge === "gitlab" ? planGitlab(params, call, home) : planGithub(params, call, repo);
}

export function createPrTool(registered: () => JigApi): EngineTool {
    return buildTool(
        {
            name: "pr",
            label: "Pull request",
            description:
                "Pull requests on GitHub (through gh) and merge requests on GitLab (through glab); the repository's origin decides which. Reads: view, list, comments, files, diff. Writes, each of which asks the person first: create, edit, ready, comment, reply, resolve, review (never approves), merge (only at the head commit that was shown). It does not push: push the branch before create.",
            input: INPUT,
            table: PR_ACTIONS,
            classify: classifyPr,
            plan: planPr,
        },
        registered,
    );
}
