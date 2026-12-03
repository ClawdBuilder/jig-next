// The network mode a sandboxed shell really gets. Pure: no Node modules at all.
import type { SandboxNetworkSetting } from "@clawdbuilder/jig-policy";

/** Resolves the effective network mode (`ask` maps to `off` in Phase 1). */
export function effectiveNetworkMode(mode: SandboxNetworkSetting): "off" | "filtered" | "open" {
    return mode === "ask" ? "off" : mode;
}
