// What the `ops` section needs from a person, for `jig setup` and `jig doctor`. The catalog itself (services, environments,
// clusters) is written by hand or given by a company plugin, so setup asks only how a service's CI server is signed in to.
import type { OnboardingMethod, OnboardingSetup } from "@clawdbuilder/jig-protocol";

export const OPS_METHODS: readonly OnboardingMethod[] = [
    {
        id: "ci-token",
        requires: "ci",
        label: "CI token",
        who: "GitLab or Concourse",
        fields: [{ kind: "reference", path: "services.*.ci.auth.token", label: "The CI token" }],
    },
    {
        id: "ci-basic",
        requires: "ci",
        label: "User name and API token",
        who: "Jenkins",
        fields: [
            { kind: "text", path: "services.*.ci.auth.user", label: "The CI user name" },
            { kind: "reference", path: "services.*.ci.auth.token", label: "The CI API token" },
        ],
    },
    {
        id: "ci-sign-in",
        requires: "ci",
        label: "Company sign-in service",
        companyOnly: true,
        fields: [{ kind: "text", path: "services.*.ci.auth.signIn", label: "The sign-in service name" }],
    },
    {
        id: "ci-transport",
        requires: "ci",
        label: "Company transport",
        viaTransport: true,
        fields: [{ kind: "text", path: "services.*.ci.auth.transport", label: "The transport name" }],
    },
];

export const OPS_SETUP: OnboardingSetup = {
    summary: "CI runs, deploy plans and Kubernetes pods for your services.",
    pending: {
        doc: "connectors/ops/README.md",
        example: {
            services: {
                "orders-api": {
                    repo: "acme/orders-api",
                    ci: { system: "github-actions" },
                    environments: {
                        staging: {
                            runtime: {
                                kubernetes: {
                                    context: "staging-cluster",
                                    namespace: "orders",
                                    selector: "app=orders-api",
                                },
                            },
                        },
                    },
                },
            },
        },
    },
};
