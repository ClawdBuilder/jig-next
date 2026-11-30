// Reading the gateway's pin files without loading the gateway, which would bring in the MCP packages and the network.
// Only reading is here: what a pin holds, how it is compared and how it is written stay the gateway's, which `jig pin
// --check` and `--accept` load. A test holds `pinFileFor` to the gateway's `pinFilePath`.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { UpstreamToolPin } from "@clawdbuilder/jig-gateway";

export type PinState =
    | { state: "pinned"; file: string; hash: string; tools: UpstreamToolPin[]; pinnedAt?: string }
    | { state: "unpinned"; file: string }
    | { state: "unreadable"; file: string };

export function pinFileFor(stateDir: string, name: string): string {
    const plain = name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
    const digest = createHash("sha256").update(JSON.stringify(name)).digest("hex");
    const safe = plain === name && plain !== "" ? plain : `${plain}-${digest.slice(0, 12)}`;
    return join(stateDir, "connector-pins", `${safe}.json`);
}

const isTool = (value: unknown): value is UpstreamToolPin =>
    typeof value === "object" && value !== null && typeof (value as { name?: unknown }).name === "string";

export function readPinState(stateDir: string, name: string): PinState {
    const file = pinFileFor(stateDir, name);
    try {
        const value = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown> | null;
        if (typeof value?.hash !== "string") return { state: "unreadable", file };
        const tools = Array.isArray(value.tools) ? value.tools.filter(isTool) : [];
        const when = typeof value.pinnedAt === "string" ? { pinnedAt: value.pinnedAt } : {};
        return { state: "pinned", file, hash: value.hash, tools, ...when };
    } catch (error) {
        const absent = (error as NodeJS.ErrnoException).code === "ENOENT";
        return { state: absent ? "unpinned" : "unreadable", file };
    }
}

/** A pin without the tools' descriptions and schemas, for a report. */
export function pinReport(pin: PinState): Record<string, unknown> {
    if (pin.state !== "pinned") return { state: pin.state, file: pin.file };
    const { tools, ...rest } = pin;
    return { ...rest, tools: tools.length };
}

export function describePin(pin: PinState): string {
    if (pin.state === "unpinned") return "unpinned";
    if (pin.state === "unreadable") return `unreadable (${pin.file})`;
    const when = pin.pinnedAt === undefined ? "" : `, pinned ${pin.pinnedAt}`;
    return `pinned ${pin.hash} (${pin.tools.length} tool${pin.tools.length === 1 ? "" : "s"}${when})`;
}
