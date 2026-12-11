// @clawdbuilder/jig-ui: Jig's local browser workbench. Every public name is listed here; there is no
// `export *`, so adding to the surface is a line in this file.
export {
    isTicketFileName,
    isTicketKey,
    listTicketFiles,
    MAX_LISTED_FILES,
    MAX_TICKET_FILE_BYTES,
    readConfinedTextFile,
    UiFileError,
} from "./files.ts";
export { browserCommand, openBrowserUrl, safeSearchPath } from "./opener.ts";
export type { OpenerOptions } from "./opener.ts";
export { startUi } from "./server.ts";
export type {
    UiAgent,
    UiApprovalAnswer,
    UiApprovals,
    UiCommand,
    UiConnectionRow,
    UiConnections,
    UiConnectionSection,
    UiConnectionTest,
    UiConnector,
    UiDoctorLine,
    UiEnvironment,
    UiHold,
    UiOpener,
    UiOptions,
    UiOverview,
    UiPinState,
    UiRecordKind,
    UiRepoStatus,
    UiRevision,
    UiScenario,
    UiSecretState,
    UiSection,
    UiServer,
    UiSettingValue,
    UiSource,
    UiSourceSection,
    UiStatus,
    UiTicket,
    UiTicketFile,
    UiTicketFileEntry,
    UiTickets,
    UiTrace,
    UiTraceQuery,
    UiTraceSummary,
    UiUpstream,
} from "./types.ts";
export { UI_VERSION } from "./version.ts";
