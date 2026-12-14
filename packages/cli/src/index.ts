// @clawdbuilder/jig-cli: Jig's command line for any agent. It needs no Pi, no Jig home and no plugin. Every public name
// is listed here; there is no `export *`, so adding to the surface is a line in this file.
export { defaultAdapters } from "./adapters.ts";
export type { AdapterSetupOptions, DefaultAdapterOptions, NextSteps, RegisteredAdapter } from "./adapters.ts";
export { toOtlpLogs } from "./commands/otel.ts";
export type { OtlpAttribute, OtlpLogRecord, OtlpLogs, OtlpValue } from "./commands/otel.ts";
export {
    isBlocked,
    MAX_DAYS,
    MAX_FILE_BYTES,
    readMonth,
    readRecords,
    summarizeRecords,
} from "./commands/records-read.ts";
export type { MonthOptions, ReadOptions, ReadResult, RecordSummary } from "./commands/records-read.ts";
export type { CliContext, CliIo, CliOptions } from "./context.ts";
export { runCli } from "./run.ts";
export { CLI_NAME, CLI_VERSION } from "./version.ts";
