// Which tools are Jig's own: the tools of the MCP server the plugin pinned as `jig`, and nothing else. OpenCode says
// which server a tool came from as its namespace in `ctx.tool.list()`; a tool's name alone, such as `jig_pr`, proves
// nothing. Until the plugin's own entry is in place, no tool is Jig's, and when the list cannot be read none is either:
// every call is then judged here, which refuses what it does not know.
import type { OpenCodeToolInfo } from "./opencode-types.ts";

/** How long a reading of the list is trusted before it is read again. */
const FRESH_MS = 30_000;

export interface JigTools {
    /** Whether a tool is one of the gateway's. Never throws. */
    isJig(tool: string): Promise<boolean>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

export function createJigTools(
    list: () => unknown,
    namespace: string,
    pinned: () => boolean,
    now: () => number = Date.now,
): JigTools {
    let jig = new Set<string>();
    let known = new Set<string>();
    let readAt = Number.NEGATIVE_INFINITY;

    async function refresh(): Promise<void> {
        try {
            const listed: unknown = await list();
            if (!Array.isArray(listed)) throw new TypeError("the tool list is not a list");
            const nextJig = new Set<string>();
            const nextKnown = new Set<string>();
            for (const info of listed as OpenCodeToolInfo[]) {
                if (!isRecord(info) || typeof info.id !== "string") continue;
                nextKnown.add(info.id);
                const options = info.options;
                if (isRecord(options) && options.namespace === namespace) nextJig.add(info.id);
            }
            jig = nextJig;
            known = nextKnown;
            readAt = now();
        } catch {
            // Fail closed: nothing is Jig's until the list can be read.
            jig = new Set();
            known = new Set();
            readAt = Number.NEGATIVE_INFINITY;
        }
    }

    return {
        async isJig(tool) {
            if (!pinned()) return false;
            if (!known.has(tool) || now() - readAt > FRESH_MS) await refresh();
            return jig.has(tool);
        },
    };
}
