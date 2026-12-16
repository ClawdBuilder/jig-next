// @clawdbuilder/jig-gateway: Jig as a zero-trust MCP governance gateway. It knows MCP and no agent. Every public name is
// listed here; there is no `export *`, so adding to the surface is a line in this file.
export {
    APPROVAL_KEY,
    approvalForm,
    createApprovalStates,
    DEFAULT_APPROVAL_TTL_MS,
    inputDigest,
    offeredChoices,
    readDecision,
    releaseApproval,
} from "./approval-state.ts";
export type {
    ApprovalChoice,
    ApprovalStates,
    FormAnswer,
    FormOptions,
    NewApproval,
    PendingApproval,
    Taken,
} from "./approval-state.ts";
export { browserCommand, openBrowserUrl } from "./browser.ts";
export type { OpenerOptions } from "./browser.ts";
export type { CallOrigin, GatewayCallResult } from "./calls.ts";
export { CONNECTORS_SECTION, connectorProblem, loadConnectorModule, validateConnectorsSection } from "./connectors.ts";
export type { LoadedConnector } from "./connectors.ts";
export { createGateway, GATEWAY_VERSION } from "./gateway.ts";
export type { Gateway, GatewayOptions } from "./gateway.ts";
export { jigTool, STATUS_OUTCOMES, statusText, WATCHES_DESCRIPTION } from "./jig-tool.ts";
export type { GatewayOutcome, StatusSource } from "./jig-tool.ts";
export { PREVIEW_NOT_SHOWN, PREVIEW_SHOWN } from "./look.ts";
export { runGatewayMain } from "./main.ts";
export type { GatewayMainExtra } from "./main.ts";
export { checkPin, hashUpstreamTools, pinFilePath, savePin } from "./pins.ts";
export type { PinCheck, PinTarget, UpstreamToolPin } from "./pins.ts";
export { createMcpServerFactory } from "./server.ts";
export { DIR_DESCRIPTION, describeTool, mcpInputSchema } from "./tool-list.ts";
export type { SchemaOptions, ToolListEntry } from "./tool-list.ts";
export { MAX_PROBE_REQUEST_BYTES, PROBE_AGENT, runProbeMain } from "./probe-main.ts";
export type { ProbeMainExtra } from "./probe-main.ts";
export { WATCH_ACTIONS, watchSource } from "./watch-actions.ts";
export type { WatchAction, WatchSource } from "./watch-actions.ts";
export { MAX_OPEN_REQUESTS, runWatchMain, WATCH_AGENT } from "./watch-main.ts";
export type { WatchMainExtra } from "./watch-main.ts";
export { pinnableTools, stdioConnector, upstreamLaunch } from "./upstream.ts";
export type { ConnectUpstream, UpstreamClient, UpstreamLaunch, UpstreamStart } from "./upstream.ts";
export { parseUpstreamsSection, UPSTREAMS_SECTION, validateUpstreamsSection } from "./upstream-config.ts";
export type { UpstreamServerConfig } from "./upstream-config.ts";
