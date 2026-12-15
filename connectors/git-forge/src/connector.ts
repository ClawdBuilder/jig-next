// The connector as data: the `git`, `pr` and `release` tools, the `git` section of jig.json and the skill. One call to
// the factory makes one connector for one runtime. The Jig API that runtime gives at registration is kept by that
// connector alone, for the previews, which get no API of their own.
import type { ConnectorModule, ConnectorSectionSpec, JigApi } from "@clawdbuilder/jig-protocol";
import { fileURLToPath } from "node:url";
import { validateGitSection } from "./config.ts";
import { createGitTool } from "./git.ts";
import { createPrTool } from "./pr.ts";
import { createReleaseTool } from "./release.ts";

export const GIT_FORGE_VERSION = "0.2.0-beta.2";

const gitSection: ConnectorSectionSpec = { name: "git", validate: validateGitSection, first: ["accounts"] };

export function createGitForgeConnector(): ConnectorModule {
    let api: JigApi | undefined;
    const registered = (): JigApi => {
        if (api === undefined) throw new Error("git-forge: the connector is not registered with a Jig runtime");
        return api;
    };
    return {
        name: "git-forge",
        version: GIT_FORGE_VERSION,
        tools: [createPrTool(registered), createReleaseTool(registered), createGitTool(registered)],
        sections: [gitSection],
        skillsDir: fileURLToPath(new URL("../skills", import.meta.url)),
        register(given) {
            // A second runtime would take over the first one's previews.
            if (api !== undefined && api !== given) {
                throw new Error("git-forge: make one connector for each runtime with createGitForgeConnector()");
            }
            api = given;
        },
    };
}
