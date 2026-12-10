// The connectors Jig ships, and where each one's skill is. A skill is found through its package's `./skills/*` export,
// from this package's own folder: the CLI lists the eight as its dependencies, so a strict install (pnpm) has them here
// too. Resolving a file runs none of its package's code, so `jig skills sync` and `jig ui` stay free of connectors.
import { createRequire } from "node:module";
import path from "node:path";

export type BuiltInName = "git-forge" | "logs" | "jira" | "workflow" | "review" | "mongo" | "api" | "ops";

export interface BuiltInConnector {
    readonly name: BuiltInName;
    readonly packageName: string;
    /** What `jig ui` says it does. */
    readonly description: string;
    /** Its skill is on unless `skills.builtIns` says otherwise: always, or while this section of `jig.json` is there.
     *  A connector with a section of its own refuses every call without it, so its skill would only mislead. */
    readonly skillOnBy: true | { readonly section: string };
}

/** In the order the gateway registers them (adapters/claude-code/src/gateway-main.ts; a test holds the two together). */
export const BUILT_INS: readonly BuiltInConnector[] = [
    {
        name: "git-forge",
        packageName: "@clawdbuilder/jig-git-forge",
        description: "pr and release on GitHub and GitLab",
        skillOnBy: true,
    },
    {
        name: "logs",
        packageName: "@clawdbuilder/jig-logs",
        description: "read-only logs over Elasticsearch, OpenSearch and Loki",
        skillOnBy: { section: "logs" },
    },
    {
        name: "jira",
        packageName: "@clawdbuilder/jig-jira",
        description: "jira over Jira Data Center and Cloud",
        skillOnBy: { section: "jira" },
    },
    {
        name: "workflow",
        packageName: "@clawdbuilder/jig-workflow",
        description: "staged work per ticket, and its holds",
        skillOnBy: true,
    },
    {
        name: "review",
        packageName: "@clawdbuilder/jig-review",
        description: "the change in a browser page, approved by passkey",
        skillOnBy: true,
    },
    {
        name: "mongo",
        packageName: "@clawdbuilder/jig-mongo",
        description: "MongoDB: reads with access lists, writes to test environments after a preview",
        skillOnBy: { section: "mongo" },
    },
    {
        name: "api",
        packageName: "@clawdbuilder/jig-api",
        description: "saved HTTP requests from Postman, Bruno, OpenAPI and .http collections, on pinned hosts",
        skillOnBy: { section: "api" },
    },
    {
        name: "ops",
        packageName: "@clawdbuilder/jig-ops",
        description:
            "CI, deploy plans and Kubernetes reads for a service catalog; deploys to test environments only, after a preview",
        skillOnBy: { section: "ops" },
    },
];

export const builtInNamed = (name: string): BuiltInConnector | undefined => BUILT_INS.find((one) => one.name === name);

/** "git-forge, logs, jira, workflow, review, mongo, api and ops", for messages. */
export function builtInList(): string {
    const names = BUILT_INS.map((one) => one.name);
    return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** Finds the file a package specifier names, as Node would, without loading it. */
export type ResolvePackageFile = (specifier: string) => string;

const fromHere = createRequire(import.meta.url);
export const resolvePackageFile: ResolvePackageFile = (specifier) => fromHere.resolve(specifier);

/** The folder of a built-in connector's skill, or why it cannot be found. */
export function builtInSkillDir(
    connector: BuiltInConnector,
    resolve: ResolvePackageFile = resolvePackageFile,
): { dir: string } | { problem: string } {
    try {
        return { dir: path.dirname(resolve(`${connector.packageName}/skills/${connector.name}/SKILL.md`)) };
    } catch {
        return {
            problem: `the built-in skill ${connector.name} is not installed (${connector.packageName}); reinstall Jig`,
        };
    }
}
