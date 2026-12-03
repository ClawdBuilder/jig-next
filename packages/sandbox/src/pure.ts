// The narrow surface of `@clawdbuilder/jig-sandbox` for a policy-only plugin (`adapters/opencode/dist/jig-plugin.js`):
// probing, path rules, the workspace guard audit, environment scrubbing and the network mode. It reaches neither the
// bwrap/Seatbelt argument builders nor the managed provider nor the proxy, so a bundle of it holds no in-sandbox bridge
// and no `node:http`, `node:https`, `node:net`, `node:tls`, `node:dns`, `node:dgram` or `node:http2`.
export { auditWorkspaceGuards, formatAuditReport } from "./audit.ts";
export { HOST_SOCKET_VARS, scrubSandboxEnv } from "./env.ts";
export { effectiveNetworkMode } from "./mode.ts";
export { canonicalPath, computeSandboxRules, detectWsl, isInsideOrEqual } from "./paths.ts";
export { probeSandbox } from "./probe.ts";
export type { ProbeOptions } from "./probe.ts";
export { SHIM_SPEC_ENV } from "./types.ts";
export type { SandboxAuditReport, SandboxProbe, SandboxRules, SandboxShimSpec } from "./types.ts";
