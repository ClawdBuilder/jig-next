// The connector as data: the `api` tool, the `api` section of jig.json and the skill. One call to the factory makes one
// connector for one runtime. The Jig API that runtime gives at registration is kept by that connector alone, for `classify`
// and `preview`, which get no API of their own. It holds nothing open, so it has nothing to close.
import type { ConnectorModule, ConnectorSectionSpec, JigApi } from "@clawdbuilder/jig-protocol";
import { fileURLToPath } from "node:url";
import { API_REPLACE, validateApi } from "./config.ts";
import { API_METHODS, API_SETUP } from "./onboarding.ts";
import { createApiTool } from "./tool.ts";
import type { ApiOptions } from "./tool.ts";

export const API_VERSION = "0.2.0-beta.1";

const apiSection: ConnectorSectionSpec = {
    name: "api",
    validate: validateApi,
    replace: API_REPLACE,
    methods: API_METHODS,
    setup: API_SETUP,
};

/** Makes the connector. `options` are for tests: the clock, the timeouts, the resolver, the Postman API's address and the
 *  markers' tag. Making it reads no file and sends nothing. */
export function createApiConnector(options: ApiOptions = {}): ConnectorModule {
    let api: JigApi | undefined;
    const registered = (): JigApi => {
        if (api === undefined) throw new Error("api: the connector is not registered with a Jig runtime");
        return api;
    };
    const tool = createApiTool(registered, options);
    return {
        name: "api",
        version: API_VERSION,
        tools: [tool],
        sections: [apiSection],
        skillsDir: fileURLToPath(new URL("../skills", import.meta.url)),
        register(given) {
            // A second runtime would have its calls classified with the first one's settings.
            if (api !== undefined && api !== given) {
                throw new Error("api: make one connector for each runtime with createApiConnector()");
            }
            api = given;
        },
    };
}
