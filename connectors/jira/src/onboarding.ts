// What a Jira needs from a person, as data a host's setup can ask from: the ways to sign in, then where the Jira is and
// which projects to work in.
import type { OnboardingMethod, OnboardingMethodField, OnboardingSetup } from "@clawdbuilder/jig-protocol";

/** A Jira token: a secret reference the person builds from a store, with the shapes and the add commands setup shows. */
function jiraToken(label: string): OnboardingMethodField {
    return {
        kind: "reference",
        path: "auth.token",
        label,
        why: "Jig reads the token from there when a tool needs it; it never sees the value here.",
        stores: ["pass", "op", "keychain", "env", "file"],
        suggested: {
            pass: "pass:work/jira-pat",
            env: "env:JIRA_API_TOKEN",
            op: "op://Work/jira/pat",
        },
        addHints: {
            pass: "pass insert work/jira-pat",
            env: "export JIRA_API_TOKEN=… where your agent starts",
            op: "Save the token as the pat field of a Jira item in a vault.",
        },
    };
}

/** The ways to sign in. The shape of `auth` says which one is in use, so no id is written to jig.json. */
export const JIRA_METHODS: readonly OnboardingMethod[] = [
    {
        id: "cloud-basic",
        label: "Email and API token",
        who: "Jira Cloud",
        fields: [
            {
                kind: "text",
                path: "auth.email",
                label: "Your Jira email",
                why: "Jira Cloud signs each request with it.",
            },
            jiraToken("The Jira API token"),
        ],
    },
    {
        id: "data-center-pat",
        label: "Personal access token",
        who: "Jira Data Center",
        fields: [jiraToken("The Jira personal access token")],
    },
    {
        id: "oauth",
        label: "Token command (your OAuth helper prints a short-lived token)",
        who: "Jira Cloud or Data Center",
        fields: [
            {
                kind: "reference",
                path: "auth.oauth",
                label: "The OAuth token command",
                why: "A command you trust prints a short-lived token; Jig stores only the command.",
            },
            {
                kind: "text",
                path: "auth.cloudId",
                label: "The Cloud site id",
                optional: true,
                why: "Only Jira Cloud needs it; the token then goes to api.atlassian.com.",
            },
        ],
    },
    {
        id: "sign-in-service",
        label: "Company sign-in service",
        companyOnly: true,
        fields: [{ kind: "text", path: "auth.signIn", label: "The sign-in service name" }],
    },
    {
        id: "transport",
        label: "Through a session relay or transport",
        who: "it holds your session, so Jig holds no Jira token",
        viaTransport: true,
        fields: [
            {
                kind: "text",
                path: "auth.transport",
                label: "Relay or transport for Jira requests",
                why: "Jig sends each request to it by name, and it signs in; no Jira token is kept.",
            },
            {
                kind: "number",
                path: "timeoutSeconds",
                label: "Jira request time limit (seconds)",
                optional: true,
                default: 30,
                question: "How long may most Jira requests take, in seconds?",
                why: "A request that takes longer is stopped (5 to 120 seconds); a browser relay may need up to 120 right after you sign in. A search has its own limit, searchTimeoutSeconds in your settings (60 seconds unless you set it), which this does not change.",
            },
        ],
    },
];

export const JIRA_SETUP: OnboardingSetup = {
    summary: "Read, search and comment on issues in your Jira.",
    items: [
        {
            kind: "info",
            label: "Your Jira",
            detail: "Jig never signs in for you: it reads a token from a store you choose, or sends requests through a session relay that holds your sign-in.",
        },
        {
            kind: "text",
            section: "jira",
            path: "site",
            label: "Your Jira address",
            placeholder: "https://example.atlassian.net",
            why: "Every request goes to this https address.",
        },
        {
            kind: "text",
            section: "jira",
            path: "projects",
            label: "Project keys to work in",
            placeholder: "PROJ, OPS",
            list: true,
            optional: true,
            why: "Search without JQL and writes stay in these projects. Empty allows any project.",
        },
    ],
};
