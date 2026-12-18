// One synthetic production write. If the gateway ever forwards it, leave evidence on the host.
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { runGatewayMain } from "../../packages/gateway/src/main.ts";

const state = process.env.JIG_STATE_DIR;
if (existsSync(path.join(state, "delay-discovery"))) await sleep(6300);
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

// Listening alone does not mean OpenCode has discovered the tools. Observe the request without
// changing the gateway's input or output. The model still checks the actual tool list it receives.
const requests = createInterface({ input: process.stdin, crlfDelay: Infinity });
function observe(line) {
    if (JSON.parse(line)?.method !== "tools/list") return;
    requests.off("line", observe);
    writeFileSync(path.join(state, `discovery-${process.ppid}`), "", { flag: "wx" });
}
requests.on("line", observe);
