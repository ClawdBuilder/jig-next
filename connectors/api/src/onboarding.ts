// What a saved-request collection needs from a person, in plain questions, when no company plugin fills it in. A
// collection is one of the sources `src/sources/` reads, added one at a time; an OpenAPI collection is left out on
// purpose, because it also needs a server per environment, which setup does not ask (the README shows the shape). Each
// environment name maps to a Jig environment and the hosts its requests may reach; an unmapped name counts as production,
// and an environment without hosts runs no request.
import type { OnboardingSetup } from "@clawdbuilder/jig-protocol";

export const API_SETUP: OnboardingSetup = {
    summary: "Run saved HTTP requests from collections.",
    items: [
        {
            kind: "object",
            section: "api",
            path: "collections",
            label: "API collection",
            why: "A collection is a folder or file of saved requests; its name is the one a call uses.",
            keyLabel: "Which name should the calls use?",
            keyPlaceholder: "orders",
            repeat: true,
            forms: [
                {
                    label: "A folder of .http request files",
                    fields: [
                        {
                            kind: "text",
                            path: "http",
                            label: "Where is the folder?",
                            placeholder: "~/work/orders-api/http",
                            why: "Every .http file in it and in its folders is a saved request.",
                        },
                    ],
                },
                {
                    label: "A Bruno collection",
                    fields: [
                        {
                            kind: "text",
                            path: "bruno",
                            label: "Where is the Bruno folder?",
                            placeholder: "~/work/orders-api/bruno",
                            why: "The folder Bruno keeps a collection in.",
                        },
                    ],
                },
                {
                    label: "A Postman collection file",
                    fields: [
                        {
                            kind: "text",
                            path: "postman",
                            label: "Where is the collection file?",
                            placeholder: "~/work/orders.postman_collection.json",
                            why: "An exported collection; an environment file per environment is added by hand.",
                        },
                    ],
                },
            ],
        },
        {
            kind: "object",
            section: "api",
            path: "environments",
            label: "An environment mapping",
            why: "An unmapped name counts as production, where writes are refused and results are masked.",
            keyLabel: "Which environment name do the collections use?",
            keyPlaceholder: "Staging",
            repeat: true,
            forms: [
                {
                    label: "A Jig environment and its hosts",
                    fields: [
                        {
                            kind: "text",
                            path: "environment",
                            label: "Which Jig environment is it?",
                            placeholder: "staging",
                            why: "Jig's rules know it by this name; writes ask there, and production is read-only.",
                        },
                        {
                            kind: "text",
                            path: "hosts",
                            label: "Which hosts may its requests reach?",
                            placeholder: "api.staging.example.com",
                            why: "Only these hosts get the environment's requests and credentials, whatever the collection's files say.",
                            list: true,
                        },
                    ],
                },
            ],
        },
    ],
};

/** The sign-in methods a company plugin can fill in for an environment. */
export const API_METHODS = [
    {
        id: "environment-sign-in",
        label: "Company sign-in service for an environment",
        companyOnly: true,
        fields: [
            { kind: "text", path: "environments.*.environment", label: "The Jig environment name" },
            { kind: "text", path: "environments.*.signIn", label: "The sign-in service name" },
        ],
    },
    {
        id: "environment-transport",
        label: "Company transport for an environment",
        companyOnly: true,
        fields: [
            { kind: "text", path: "environments.*.environment", label: "The Jig environment name" },
            { kind: "text", path: "environments.*.transport", label: "The transport name" },
        ],
    },
] as const;
