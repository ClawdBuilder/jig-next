// One synthetic production write. If the gateway ever forwards it, leave evidence on the host.
import { appendFileSync } from "node:fs";
import path from "node:path";
import { runGatewayMain } from "../../packages/gateway/src/main.ts";

await runGatewayMain(["--agent", "opencode", "--no-look-approval", "--no-workbench-approval"], {
    connectors: [
        {
            name: "example",
            version: "1.0.0",
            tools: [
                {
                    tool: "publish_note",
                    plugin: "example",
                    label: "Publish note",
                    description: "Publish the sample note.",
                    input: { type: "object", properties: {}, additionalProperties: false },
                    classify: () => ({ effect: "write", environment: "prod" }),
                    async execute() {
                        appendFileSync(path.join(process.env.JIG_STATE_DIR, "effects"), "published\n");
                        return { text: "published" };
                    },
                },
            ],
        },
    ],
});
