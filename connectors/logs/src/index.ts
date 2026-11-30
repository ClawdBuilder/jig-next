// @clawdbuilder/jig-logs: Jig's read-only `logs` tool for Elasticsearch, OpenSearch, an OpenSearch Dashboards or
// Kibana proxy, and Loki. It knows no agent. Every public name is listed here; there is no `export *`, so adding to the
// surface is a line in this file.
export { parseLogsConfig } from "./config.ts";
export { createLogsConnector, LOGS_VERSION } from "./connector.ts";
export { LOGS_ACTIONS } from "./params.ts";
export type { LogsAction } from "./params.ts";
export type {
    Auth,
    Backend,
    BackendType,
    ElasticTarget,
    FilterSetting,
    FilterValue,
    LogsSettings,
    LokiTarget,
    Target,
} from "./settings.ts";
export { validateLogsSection } from "./validate.ts";
