// The connector as data: the `logs` tool, the `logs` section of jig.json and the skill. One call to the factory makes
// one connector for one runtime. The Jig API that runtime gives at registration is kept by that connector alone, for
// `classify`, which gets no API of its own and has to know which Jig environment a search acts in.
import type { ConnectorModule, ConnectorSectionSpec, JigApi } from "@clawdbuilder/jig-protocol";
import { fileURLToPath } from "node:url";
import { LOGS_METHODS, LOGS_SETUP } from "./onboarding.ts";
import { createLogsProbe } from "./probe.ts";
import { createLogsTool } from "./tool.ts";
import { validateLogsSection } from "./validate.ts";

export const LOGS_VERSION = "0.2.0-beta.1";

/** A person's `backend.auth` replaces a company's whole, and `auth` and `transport` drop each other. */
const logsSection: ConnectorSectionSpec = {
    name: "logs",
    validate: validateLogsSection,
    replace: ["backend.auth"],
    oneOf: [["backend.auth", "backend.transport"]],
    methods: LOGS_METHODS,
    setup: LOGS_SETUP,
};

export function createLogsConnector(): ConnectorModule {
    let api: JigApi | undefined;
    const registered = (): JigApi => {
        if (api === undefined) throw new Error("logs: the connector is not registered with a Jig runtime");
        return api;
    };
    return {
        name: "logs",
        version: LOGS_VERSION,
        tools: [createLogsTool(registered)],
        sections: [logsSection],
        skillsDir: fileURLToPath(new URL("../skills", import.meta.url)),
        probe: createLogsProbe(),
        register(given) {
            // A second runtime would have its calls judged by the first one's settings, and so by the wrong environment.
            if (api !== undefined && api !== given) {
                throw new Error("logs: make one connector for each runtime with createLogsConnector()");
            }
            api = given;
        },
    };
}
