// The `release` tool: tags and releases. Creating a tag is local. Pushing a tag and creating a release on GitHub or
// GitLab change the forge, so they ask. A tag is never deleted or moved from here, and a pushed tag is never forced. Tags
// are git; the releases go to the forge of the repository, through gh or glab (see forge.ts).
import type { CallClass, EngineTool, JigApi, JsonSchema } from "@clawdbuilder/jig-protocol";
import type { Call, Planned } from "./call.ts";
import { forgeOf } from "./forge.ts";
import { planReleaseCreate as planGitlabCreate, planReleases as planGitlabReleases } from "./gitlab-release.ts";
import { describeActions, unknownAction } from "./kit.ts";
import type { ActionTable } from "./kit.ts";
import { planReleaseCreate } from "./release-create.ts";
import { planReleases, planTags } from "./release-read.ts";
import { planTagCreate, planTagPush } from "./release-tags.ts";
import { resolveRepo } from "./repo.ts";
import { choice, integer, text } from "./schema.ts";
import { at, buildTool } from "./tool.ts";

export const RELEASE_ACTIONS = {
    tags: {
        summary: "tags: the latest matching a pattern, or those containing a commit",
        optional: ["repo", "pattern", "contains", "n"],
    },
    releases: { summary: "releases, listed; or one in full", optional: ["repo", "tag", "n"] },
    tag_create: { summary: "an annotated tag, locally", required: ["tag", "message"], optional: ["repo", "target"] },
    tag_push: { summary: "push a tag (asks)", required: ["tag"], optional: ["repo", "remote"] },
    release_create: {
        summary: "a GitHub or GitLab release (asks)",
        required: ["tag"],
        optional: ["repo", "title", "notes", "target", "draft", "prerelease", "generate_notes"],
    },
} satisfies ActionTable;

const flag = (description: string): JsonSchema => ({ type: "boolean", description });

const INPUT: JsonSchema = {
    type: "object",
    properties: {
        action: choice(Object.keys(RELEASE_ACTIONS), describeActions(RELEASE_ACTIONS)),
        repo: text(
            "A folder in the workspace, owner/name of one of its folders, or an absolute path in a work tree. Default: the repository of the working folder.",
            1000,
        ),
        tag: text("A tag name. releases: show this release in full.", 200),
        message: text("tag_create: the tag's message.", 10_000),
        target: text(
            "tag_create: the commit to tag, default HEAD. release_create: the branch or commit a new tag points at, default the default branch.",
            200,
        ),
        remote: text("tag_push: the remote, default origin.", 100),
        title: text("release_create: the release title, default the tag.", 256),
        notes: text("release_create: the release notes, Markdown.", 60_000),
        draft: flag("release_create: save it as a draft. GitHub only."),
        prerelease: flag("release_create: mark it as a pre-release. GitHub only."),
        generate_notes: flag("release_create: let GitHub write the notes. GitHub only."),
        pattern: text("tags: a glob such as v1.*.", 100),
        contains: text("tags: only tags that contain this commit.", 200),
        n: integer("tags, releases: how many, default 20.", 100),
    },
    required: ["action"],
    additionalProperties: false,
};

function classifyRelease(input: Readonly<Record<string, unknown>>): CallClass | undefined {
    const action = input.action;
    switch (action) {
        case "tags":
            return at(action, "local", "read");
        case "releases":
            return at(action, "external", "read");
        case "tag_create":
            return at(action, "local", "write");
        case "tag_push":
        case "release_create":
            return at(action, "external", "write");
        default:
            return undefined;
    }
}

async function planRelease(params: Readonly<Record<string, unknown>>, call: Call): Promise<Planned> {
    const p = params as never;
    // The releases are the forge's; the repository says which forge. Tags are git and need no answer.
    if (params.action === "releases" || params.action === "release_create") {
        const repo = await resolveRepo(params.repo as string | undefined, call.cwd, call.jig, call.signal);
        const home = await forgeOf(repo, call);
        if (home.forge === "gitlab") {
            return params.action === "releases" ? planGitlabReleases(p, call, home) : planGitlabCreate(p, call, home);
        }
    }
    switch (params.action) {
        case "tags":
            return planTags(p, call);
        case "releases":
            return planReleases(p, call);
        case "tag_create":
            return planTagCreate(p, call);
        case "tag_push":
            return planTagPush(p, call);
        case "release_create":
            return planReleaseCreate(p, call);
        default:
            throw new Error(unknownAction("release", params.action, Object.keys(RELEASE_ACTIONS)));
    }
}

export function createReleaseTool(registered: () => JigApi): EngineTool {
    return buildTool(
        {
            name: "release",
            label: "Release",
            description:
                "Tags and releases of a GitHub or GitLab repository. Reads: tags, releases. tag_create makes an annotated tag locally. tag_push and release_create ask the person first. A tag is never moved, deleted or forced.",
            input: INPUT,
            table: RELEASE_ACTIONS,
            classify: classifyRelease,
            plan: planRelease,
        },
        registered,
    );
}
