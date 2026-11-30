// The shape of the `jira` section of jig.json once it has been checked: where the Jira is, how to sign in, and what the
// writes may touch. Types and the few constants that more than one file needs.

/** How requests are signed in. Exactly one of these, as the section's `auth` object says. */
export type Auth =
    /** Jira Cloud: the account's email and an API token (a secret reference), sent as Basic authentication. */
    | { kind: "basic"; email: string; token: string }
    /** A personal access token (a secret reference), sent as a Bearer token, as Jira Data Center takes it. */
    | { kind: "bearer"; token: string }
    /** A company sign-in service that Jig knows by name and that supplies the headers of each request. */
    | { kind: "signIn"; name: string }
    /** A company transport that carries each request through a local sign-in proxy. The proxy holds the session, so the
     *  tool holds no token and adds no header. */
    | { kind: "transport"; name: string }
    /** OAuth 2.0 (3LO Cloud, or PKCE Data Center): a token printed by a command the person trusts. `cloudId` selects
     *  api.atlassian.com/ex/jira/<cloudId>; without it the token goes to the site URL, as Data Center takes it. */
    | { kind: "oauth"; token: string; cloudId?: string };

export interface JiraSettings {
    /** The base address: https, no trailing slash. It may have a path, for a Jira served below one. */
    site: string;
    auth: Auth;
    /** The project keys this setup works in, upper case. A `search` with no JQL looks in them, and `create`, `link` and
     *  `unlink` only accept them. Empty when none is set: `search` then needs JQL, and the writes take any project. */
    projects: readonly string[];
    /** The fields `update` may set, by name or id. */
    updateFields: readonly string[];
    /** Friendly names for field ids, such as `Story Points` for `customfield_10016`. */
    fields: Readonly<Record<string, string>>;
    /** Values `create` gives a field when the call does not set it, by field name or id. */
    createDefaults: Readonly<Record<string, unknown>>;
    /** Folder or host names that must not appear in text sent to Jira. They are flagged in the preview. */
    privateNames: readonly string[];
    /** The environment name that Jig's rules know this Jira by. Never `local`. */
    environment: string;
    /** A normal request's timeout, in seconds (5 to 120). Default 30. */
    timeoutSeconds: number;
    /** A search's timeout, in seconds (5 to 120). Default 60. */
    searchTimeoutSeconds: number;
    /** Who "me" is when the site does not answer `GET /myself`, for `search`'s `commented` filter and for the check that
     *  a comment being edited or deleted is yours: an account id (Jira Cloud), or a user name or key (Data Center).
     *  Undefined when not set. */
    me: string | undefined;
    /** True lets `edit_comment` and `delete_comment` change other people's comments. False by default: only your own. */
    othersComments: boolean;
    /** How `search`'s `commented` filter finds issues: ScriptRunner's `commented()` when the site has it, else by
     *  reading every candidate's comments. */
    commentSearch: CommentSearch;
}

/** `auto` tries ScriptRunner's `issueFunction in commented(...)` once and remembers that a site does not have it. */
export const COMMENT_SEARCH_MODES = ["auto", "scriptrunner", "read"] as const;
export type CommentSearch = (typeof COMMENT_SEARCH_MODES)[number];
export const DEFAULT_COMMENT_SEARCH: CommentSearch = "auto";

export const DEFAULT_UPDATE_FIELDS: readonly string[] = ["summary", "description", "labels", "priority", "assignee"];
export const DEFAULT_ENVIRONMENT = "external";
/** A project key as Jira writes it: letters first, then letters, digits and underscores. */
export const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,19}$/;

/** The address as a URL when it is an https one, else undefined. Plain http is refused everywhere: a token must not
 *  cross the network in the clear. */
export function httpsOnly(address: unknown): URL | undefined {
    if (typeof address !== "string") return undefined;
    try {
        const url = new URL(address);
        return url.protocol === "https:" && url.hostname !== "" ? url : undefined;
    } catch {
        return undefined;
    }
}
