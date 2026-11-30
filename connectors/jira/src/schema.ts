// What the model reads about the `jira` tool, and its parameters as plain JSON Schema. One flat object, because several
// model providers reject a top-level union; params.ts says which parameters each action takes and checks them.
import type { JsonSchema } from "@clawdbuilder/jig-protocol";
import { JIRA_ACTIONS } from "./params.ts";

export const JIRA_DESCRIPTION =
    "Read, search and change issues in Jira Data Center or Cloud. Text is Jira wiki markup, not Markdown. Reads run " +
    "at once; every write shows the person a preview and asks first. Read an issue before you change it, and read the " +
    "jira skill if you have it.";

const text = (description: string): JsonSchema => ({ type: "string", description });

export function jiraInput(): JsonSchema {
    return {
        type: "object",
        properties: {
            action: { type: "string", enum: [...JIRA_ACTIONS], description: `What to do: ${JIRA_ACTIONS.join(", ")}` },
            key: text("Key, e.g. PROJ-123"),
            jql: text('JQL; search may omit it only when jig.json lists "projects".'),
            page: text("search: page from the previous result."),
            limit: { type: "integer", minimum: 1, maximum: 100, description: "search/assignable: up to 50." },
            include: {
                type: "array",
                items: { type: "string" },
                description: "get/comments/search: extra fields by name/id, max 10.",
            },
            full: { type: "boolean", description: "get/comments: full text." },
            query: text("assignable/find_field: user or field name part."),
            commentId: text("Comment id, from comments"),
            text: text("Comment text, in Jira wiki markup"),
            transition: text("Transition name (or id), from transitions"),
            project: text("Project key, such as PROJ"),
            type: text("Issue type name, such as Bug"),
            summary: text("One-line title"),
            description: text("Description, in Jira wiki markup"),
            to: text("The other issue's key, for link and unlink"),
            linkType: text('Link type: a name or phrase from link_types, such as "Blocks" or "is blocked by"'),
            fields: {
                type: "object",
                additionalProperties: true,
                description: 'Fields to set, by name or id: {"labels": ["a"], "priority": "High", "assignee": "<id>"}',
            },
            commented: {
                type: "object",
                properties: {
                    by: text('"me" or id/name/email.'),
                    from: text("First day, YYYY-MM-DD, user's clock, included."),
                    to: text("Last day, YYYY-MM-DD, user's clock, included."),
                },
                required: ["by"],
                description: "search: issues a person commented on, in whole days on the user's clock, both included.",
            },
        },
        required: ["action"],
        additionalProperties: false,
    };
}
