// The connector as data: the `workflow` tool, the `workflow` section of jig.json, the skill, and at registration the gate
// that holds gateway calls and the guard on the folders of workflow files. One call to the factory makes one connector
// for one runtime; the Jig API that runtime gives at registration is kept by that connector alone, for `classify`,
// `preview` and the gate, which get no API of their own.
import { JIG_EVENTS } from "@clawdbuilder/jig-protocol";
import type { ConnectorModule, ConnectorSectionSpec, JigApi } from "@clawdbuilder/jig-protocol";
import { fileURLToPath } from "node:url";
import { SECTION, settingsOf, validateWorkflowSection } from "./config.ts";
import { workflowGate } from "./gate.ts";
import { recordReviewApproval } from "./review-approved.ts";
import { createWorkflowTool } from "./tool.ts";

export const WORKFLOW_VERSION = "0.2.0-beta.1";

/** The folders of workflow files and the names turned off add up: a company's first, then a person's. */
const workflowSection: ConnectorSectionSpec = {
    name: SECTION,
    validate: validateWorkflowSection,
    union: ["folders", "disabled"],
};

export function createWorkflowConnector(): ConnectorModule {
    let api: JigApi | undefined;
    const registered = (): JigApi => {
        if (api === undefined) throw new Error("workflow: the connector is not registered with a Jig runtime");
        return api;
    };
    return {
        name: "workflow",
        version: WORKFLOW_VERSION,
        tools: [createWorkflowTool(registered)],
        sections: [workflowSection],
        skillsDir: fileURLToPath(new URL("../skills", import.meta.url)),
        register(given) {
            // A second runtime would judge its calls by the first one's holds.
            if (api !== undefined && api !== given) {
                throw new Error("workflow: make one connector for each runtime with createWorkflowConnector()");
            }
            api = given;
            given.gates.register(workflowGate(registered));
            // A workflow file decides what is held, so the agent's file tools must not change one.
            given.config.addProtectedPaths({ guarded: settingsOf(given).folders });
            // A branch review the person approved in the review page is `review-done` evidence at the commits it covers.
            given.events?.on(JIG_EVENTS.reviewApproved, (payload) => {
                recordReviewApproval(given, payload).catch(() => {
                    // The approval stays in the review's record; `workflow review` records it again.
                });
            });
        },
    };
}
