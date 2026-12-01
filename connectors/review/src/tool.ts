// The `review` tool: how the agent has the person review its change. `status` reads; `start`, `resolve` and `close` are
// local writes to this connector's own files and page; `passkey` always asks the person, with the fingerprint in view.
import type { CallClass, EngineTool, JigApi, Preview, ToolResult } from "@clawdbuilder/jig-protocol";
import { close, passkey, passkeyPreview, pendingChange, resolve, start, status } from "./actions.ts";
import type { Env } from "./actions.ts";
import { sectionOf } from "./config.ts";
import { checkParams, DESCRIPTION, reviewInput, TOOL_NAME } from "./schema.ts";

type Input = Readonly<Record<string, unknown>>;

export interface Registered {
    jig: JigApi;
    env: Omit<Env, "openBrowser">;
}

function classify(input: Input): CallClass {
    const action = checkParams(input);
    if (action === "status") return { action, environment: "local", effect: "read" };
    if (action === "passkey") return { action, environment: "local", effect: "write", always: "ask" };
    return { action, environment: "local", effect: "write" };
}

/** `registered` gives what the connector was registered with: `classify` and `preview` get no API of their own. */
export function createReviewTool(registered: () => Registered): EngineTool {
    const envOf = (jig: JigApi): Env => ({ ...registered().env, openBrowser: sectionOf(jig).openBrowser });
    return {
        tool: TOOL_NAME,
        plugin: "review",
        label: "Review",
        description: DESCRIPTION,
        promptSnippet: "Have the person review your change in their browser: start, resolve, status, close",
        input: reviewInput(),
        usesFolder: true,
        // One review is open at a time, and each action reads and writes it.
        sequential: true,
        classify: (input) => classify(input),
        async preview(input): Promise<Preview> {
            const action = checkParams(input);
            if (action === "passkey") return passkeyPreview(pendingChange(envOf(registered().jig)));
            return { summary: `review ${action}` };
        },
        async execute(input, call): Promise<ToolResult> {
            const action = checkParams(input);
            const env = envOf(call.jig);
            if (typeof input.ticket === "string") call.jig.setTicket(input.ticket.toUpperCase());
            switch (action) {
                case "status":
                    return status(env);
                case "start":
                    return start(env, input, call);
                case "resolve":
                    return resolve(env, input);
                case "close":
                    return close(env);
                case "passkey":
                    return passkey(env, call.seen);
            }
        },
    };
}
