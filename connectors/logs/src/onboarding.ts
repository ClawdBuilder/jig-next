// What a log search needs from a person, as data a host's setup can ask from: the ways to sign in, and the questions
// about the backend and its environments. The backend is one for the whole section, and each environment says where its
// own logs are.
import type { OnboardingMethod, OnboardingSetup } from "@clawdbuilder/jig-protocol";

export const LOGS_METHODS: readonly OnboardingMethod[] = [
    {
        id: "basic",
        label: "User name and password",
        fields: [
            { kind: "text", path: "backend.auth.username", label: "The log user name" },
            { kind: "reference", path: "backend.auth.password", label: "The log password" },
        ],
    },
    {
        id: "api-key",
        label: "API key",
        fields: [{ kind: "reference", path: "backend.auth.apiKey", label: "The log API key" }],
    },
    {
        id: "token",
        label: "Service token",
        fields: [{ kind: "reference", path: "backend.auth.token", label: "The log service token" }],
    },
    {
        id: "sign-in-service",
        label: "Company sign-in service",
        companyOnly: true,
        fields: [{ kind: "text", path: "backend.auth.signIn", label: "The sign-in service name" }],
    },
    {
        id: "transport",
        label: "Through a session relay or transport",
        who: "it holds your session, so Jig holds no log credential",
        viaTransport: true,
        fields: [
            {
                kind: "text",
                path: "backend.transport",
                label: "Relay or transport for log searches",
                why: "Jig sends each request to it by name, and it signs in; no log credential is kept.",
            },
            {
                kind: "number",
                path: "timeoutSeconds",
                label: "Log request time limit (seconds)",
                optional: true,
                default: 30,
                question: "How long may a log request take, in seconds?",
                why: "A request that takes longer is stopped (5 to 120 seconds); a browser relay may need up to 120 right after you sign in.",
            },
        ],
    },
];

export const LOGS_SETUP: OnboardingSetup = {
    summary: "Search logs by phrase or query.",
    items: [
        {
            kind: "pick",
            section: "logs",
            path: "backend.type",
            label: "Log backend",
            choices: ["elasticsearch", "loki"],
            why: "Each kind says where an environment's logs are with a different field.",
        },
        {
            kind: "text",
            section: "logs",
            path: "backend.url",
            label: "Backend address",
            placeholder: "https://logs.example.com:9200",
            why: "Every search goes here: https, and no user name or password in it.",
        },
        {
            kind: "object",
            section: "logs",
            path: "environments",
            label: "Log environment",
            why: "Each environment says where its logs are; its name is the one a search uses.",
            keyLabel: "Which environment?",
            keyPlaceholder: "staging",
            repeat: true,
            forms: [
                {
                    // The fallback: an Elasticsearch or OpenSearch backend is the one a section has without saying so.
                    label: "An Elasticsearch index",
                    fields: [
                        {
                            kind: "text",
                            path: "index",
                            label: "The index or pattern to search",
                            placeholder: "app-logs-*",
                            why: "The index that holds this environment's logs; a filter narrows an index that holds several.",
                        },
                    ],
                },
                {
                    label: "A Loki stream selector",
                    when: { path: "backend.type", equals: "loki" },
                    fields: [
                        {
                            kind: "text",
                            path: "selector",
                            label: "The streams to search",
                            placeholder: '{app="orders-api", env="staging"}',
                            why: "Only the configuration sets the streams; the model cannot widen them.",
                        },
                    ],
                },
            ],
        },
    ],
};
