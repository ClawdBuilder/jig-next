// The parameters of `pr`, as plain JSON Schema.
import type { JsonSchema } from "@clawdbuilder/jig-protocol";
import { choice, integer, strings, text } from "./schema.ts";

export function prSchema(actions: readonly string[], described: string): JsonSchema {
    return {
        type: "object",
        properties: {
            action: choice(actions, described),
            repo: text(
                "A folder in the workspace, owner/name of one of its folders, or an absolute path in a work tree. Default: the repository of the working folder.",
                1000,
            ),
            number: integer("Pull/merge request number."),
            branch: text("Head branch; default the checked-out one.", 200),
            base: text("create, edit: base branch; create defaults to git.base or the default branch.", 200),
            title: text("One line.", 256),
            body: text(
                "Markdown. create needs it (without it you are shown the repository's template); edit replaces the whole description.",
                60_000,
            ),
            draft: { type: "boolean", description: "create: open it as a draft." },
            method: choice(["merge", "squash", "rebase"], "merge: how to merge."),
            auto: { type: "boolean", description: "merge: turn on auto-merge instead of merging now." },
            event: choice(
                ["comment", "request_changes"],
                "review: comment or request changes; only a person approves.",
            ),
            thread: { ...text("reply, resolve: a thread id from pr comments.", 200), minLength: 8 },
            author: text("list, comments: author or @me (list).", 100),
            unresolved: { type: "boolean", description: "comments: unresolved threads only." },
            state: choice(["open", "closed", "merged", "all"], "list: state; default open."),
            limit: integer("list: how many, default 20.", 50),
            path: text("diff: only this file path or folder prefix (e.g. src/auth).", 500),
            labels: strings("edit: labels to add."),
            reviewers: strings("edit: reviewers to add. GitLab: usernames."),
        },
        required: ["action"],
        additionalProperties: false,
    };
}
