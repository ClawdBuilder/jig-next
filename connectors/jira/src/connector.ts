// The connector as data: the `jira` tool, the `jira` section of jig.json and the skill. One call to the factory makes one
// connector for one runtime. The Jig API that runtime gives at registration is kept by that connector alone, for
// `classify` and `preview`, which get no API of their own.
//
// Nothing else is registered: a session cookie stays with a relay or a transport that holds the person's sign-in
// (`auth.transport`), and a company's sign-in service (`auth.signIn`) is registered by the company, not by this connector.
import type { ConnectorModule, ConnectorSectionSpec, JigApi } from "@clawdbuilder/jig-protocol";
import { fileURLToPath } from "node:url";
import { validateJiraSection } from "./config.ts";
import { JIRA_METHODS, JIRA_SETUP } from "./onboarding.ts";
import { createJiraProbe } from "./probe.ts";
import { createJiraTool } from "./tool.ts";

export const JIRA_VERSION = "0.2.0-beta.1";

/** `auth` is one choice among several, so a person's replaces a company's whole. `privateNames` protects against leaking
 *  an internal name: a person's list adds to the company's and cannot drop it. */
const jiraSection: ConnectorSectionSpec = {
    name: "jira",
    validate: validateJiraSection,
    replace: ["auth"],
    union: ["privateNames"],
    methods: JIRA_METHODS,
    setup: JIRA_SETUP,
};

export function createJiraConnector(): ConnectorModule {
    let api: JigApi | undefined;
    const registered = (): JigApi => {
        if (api === undefined) throw new Error("jira: the connector is not registered with a Jig runtime");
        return api;
    };
    return {
        name: "jira",
        version: JIRA_VERSION,
        tools: [createJiraTool(registered)],
        sections: [jiraSection],
        skillsDir: fileURLToPath(new URL("../skills", import.meta.url)),
        probe: createJiraProbe(),
        register(given) {
            // A second runtime would have its calls judged and previewed with the first one's settings and sign-in.
            if (api !== undefined && api !== given) {
                throw new Error("jira: make one connector for each runtime with createJiraConnector()");
            }
            api = given;
        },
    };
}
