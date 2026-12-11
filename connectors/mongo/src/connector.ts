// The connector as data: the `mongo` tool, the `mongo` section of jig.json and the skill. One call to the factory makes one
// connector for one runtime. The Jig API that runtime gives at registration is kept by that connector alone, for `preview`
// and the routes to a database, which get no API of their own. The connections it opens are its own, and `close` ends
// them when the runtime stops.
import type { ConnectorModule, ConnectorSectionSpec, JigApi } from "@clawdbuilder/jig-protocol";
import { fileURLToPath } from "node:url";
import { MONGO_REPLACE, validateMongoSection } from "./config.ts";
import { MONGO_SETUP } from "./onboarding.ts";
import { createMongoProbe } from "./probe.ts";
import { createMongoTool } from "./tool.ts";
import type { MongoOptions } from "./tool.ts";

export const MONGO_VERSION = "0.2.0-beta.1";

/** A person's `via` replaces a company's whole: a route is an SSH forward or a company tunnel, never both. */
const mongoSection: ConnectorSectionSpec = {
    name: "mongo",
    validate: validateMongoSection,
    replace: MONGO_REPLACE,
    setup: MONGO_SETUP,
};

/** Makes the connector. `options` are for tests: the connection to a database, the session's timers and the deadline. Making
 *  it opens nothing, loads no driver and starts no timer. */
export function createMongoConnector(options: MongoOptions = {}): ConnectorModule {
    let api: JigApi | undefined;
    const registered = (): JigApi => {
        if (api === undefined) throw new Error("mongo: the connector is not registered with a Jig runtime");
        return api;
    };
    const { tool, close } = createMongoTool(registered, options);
    return {
        name: "mongo",
        version: MONGO_VERSION,
        tools: [tool],
        sections: [mongoSection],
        skillsDir: fileURLToPath(new URL("../skills", import.meta.url)),
        probe: createMongoProbe(options),
        register(given) {
            // A second runtime would have its calls previewed with the first one's settings, and through its connections.
            if (api !== undefined && api !== given) {
                throw new Error("mongo: make one connector for each runtime with createMongoConnector()");
            }
            api = given;
        },
        close,
    };
}
