// The connector as data: the `ci`, `deploy` and `runtime` tools, the `ops` section of jig.json, the skill and the two
// watch kinds. One call to the factory makes one connector for one runtime, and everything it keeps is its own (see
// context.ts). Making it starts nothing: nothing is read from a cluster or a CI server until a call is made.
import { fileURLToPath } from "node:url";
import type { ConnectorModule, ConnectorSectionSpec, JigApi } from "@clawdbuilder/jig-protocol";
import { OPS_REPLACE, validateOps } from "./catalog.ts";
import { createCiTool } from "./ci/tool.ts";
import { registerCiWatch } from "./ci/watch.ts";
import { createOps } from "./context.ts";
import type { OpsOptions } from "./context.ts";
import { createDeployTool } from "./deploy/tool.ts";
import { OPS_METHODS, OPS_SETUP } from "./onboarding.ts";
import { createRuntimeTool } from "./runtime/tool.ts";
import { registerRolloutWatch, startRolloutWatch } from "./watch.ts";

export const OPS_VERSION = "0.2.0-beta.2";

/** Where a person's object replaces a company's whole: each is one choice among several (see catalog.ts). */
const opsSection: ConnectorSectionSpec = {
    name: "ops",
    validate: validateOps,
    replace: OPS_REPLACE,
    methods: OPS_METHODS,
    setup: OPS_SETUP,
};

/** Makes the connector. `options` are for tests: the clock, the sleep, the timeouts and the environment variables. */
export function createOpsConnector(options: OpsOptions = {}): ConnectorModule {
    let api: JigApi | undefined;
    const ops = createOps(options, () => {
        if (api === undefined) throw new Error("ops: the connector is not registered with a Jig runtime");
        return api;
    });
    return {
        name: "ops",
        version: OPS_VERSION,
        tools: [
            createCiTool(ops),
            createDeployTool(ops),
            createRuntimeTool(ops, (jig, call) => startRolloutWatch(jig, ops, call)),
        ],
        sections: [opsSection],
        skillsDir: fileURLToPath(new URL("../skills", import.meta.url)),
        register(given) {
            // A second runtime would have its calls classified with the first one's catalog.
            if (api !== undefined && api !== given) {
                throw new Error("ops: make one connector for each runtime with createOpsConnector()");
            }
            if (api === given) return;
            api = given;
            registerRolloutWatch(given, ops);
            registerCiWatch(given, ops);
        },
        close() {
            // Ends every wait in flight (runtime rollout and ci status with waitFor), so a stopping runtime waits for none.
            ops.close();
        },
    };
}
