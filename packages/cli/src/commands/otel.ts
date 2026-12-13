// Records as OpenTelemetry logs: the OTLP/JSON form of `ExportLogsServiceRequest`, which a collector's HTTP receiver
// takes at `/v1/logs`. An export leaves the machine, so it is built from a list of fields and nothing else of a line goes
// with it. No arguments or output (a record has no place for them), and no free text either: the `error` and `reason`
// lines are masked, but may still quote what a call was given.
import type { RecordLine } from "@clawdbuilder/jig-protocol";
import { clip } from "../output.ts";
import { CLI_NAME, CLI_VERSION } from "../version.ts";
import { isBlocked } from "./records-read.ts";

export type OtlpValue = { stringValue: string } | { intValue: string } | { doubleValue: number };

export interface OtlpAttribute {
    key: string;
    value: OtlpValue;
}

export interface OtlpLogRecord {
    /** Nanoseconds since 1970, as a string: OTLP/JSON writes 64-bit integers so. */
    timeUnixNano: string;
    severityNumber: number;
    severityText: "INFO" | "WARN" | "ERROR";
    body: { stringValue: string };
    attributes: OtlpAttribute[];
}

export interface OtlpLogs {
    resourceLogs: {
        resource: { attributes: OtlpAttribute[] };
        scopeLogs: { scope: { name: string; version: string }; logRecords: OtlpLogRecord[] }[];
    }[];
}

type Kind = "string" | "int" | "double";

/** The attribute, the field of the line it comes from, and its type. */
const ATTRIBUTES: readonly (readonly [string, string, Kind])[] = [
    ["jig.record.id", "id", "string"],
    ["jig.record.kind", "kind", "string"],
    ["jig.agent", "agent", "string"],
    ["jig.agent.role", "agentRole", "string"],
    ["jig.session", "session", "string"],
    ["jig.session.parent", "parentSession", "string"],
    ["jig.condition", "condition", "string"],
    ["jig.ticket", "ticket", "string"],
    ["jig.tool", "tool", "string"],
    ["jig.tool.call_id", "toolCallId", "string"],
    ["jig.action", "action", "string"],
    ["jig.plugin", "plugin", "string"],
    ["jig.operation.kind", "opKind", "string"],
    ["jig.environment", "environment", "string"],
    ["jig.environment.kind", "environmentKind", "string"],
    ["jig.effect", "effect", "string"],
    ["jig.decision", "decision", "string"],
    ["jig.decision.source", "decisionSource", "string"],
    ["jig.approval", "approval", "string"],
    ["jig.approval.answer", "answer", "string"],
    ["jig.approval.waited_ms", "waitedMs", "int"],
    ["jig.outcome", "outcome", "string"],
    ["jig.enforced_by", "enforcedBy", "string"],
    ["jig.duration_ms", "durationMs", "int"],
    ["jig.error.kind", "errorKind", "string"],
    ["jig.model", "model", "string"],
    ["jig.tokens.input", "input", "int"],
    ["jig.tokens.output", "output", "int"],
    ["jig.tokens.cache_read", "cacheRead", "int"],
    ["jig.tokens.cache_write", "cacheWrite", "int"],
    ["jig.cost_usd", "cost", "double"],
    ["jig.settings.connection", "connection", "string"],
    ["jig.settings.proof", "proof", "string"],
];

const MAX_TEXT = 256;

/** A field of the line as a typed value, or undefined when it is missing or not of that type. */
function typedValue(raw: unknown, kind: Kind): OtlpValue | undefined {
    if (kind === "string") {
        return typeof raw === "string" && raw !== "" ? { stringValue: clip(raw, MAX_TEXT) } : undefined;
    }
    if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
    if (kind === "double") return { doubleValue: raw };
    return Number.isSafeInteger(Math.round(raw)) ? { intValue: String(Math.round(raw)) } : undefined;
}

function attributesOf(record: RecordLine): OtlpAttribute[] {
    const fields = record as unknown as Record<string, unknown>;
    return ATTRIBUTES.flatMap(([key, field, kind]) => {
        const value = typedValue(fields[field], kind);
        return value === undefined ? [] : [{ key, value }];
    });
}

function severityOf(record: RecordLine): Pick<OtlpLogRecord, "severityNumber" | "severityText"> {
    if (record.kind === "call" && record.outcome === "error") return { severityNumber: 17, severityText: "ERROR" };
    if (isBlocked(record)) return { severityNumber: 13, severityText: "WARN" };
    return { severityNumber: 9, severityText: "INFO" };
}

/** Built from text fields only: whatever else a line holds under these names stays behind. */
function bodyOf(record: RecordLine): string {
    const fields = record as unknown as Record<string, unknown>;
    const text = (name: string): string[] => (typeof fields[name] === "string" ? [fields[name]] : []);
    if (record.kind === "turn") return ["turn", ...text("model")].join(" ");
    if (record.kind === "settings") return ["settings", ...text("action"), ...text("connection")].join(" ");
    const what = [record.kind, ...text("tool"), ...text("action")].join(" ");
    const [result] = text(record.kind === "call" ? "outcome" : "decision");
    return result === undefined ? what : `${what}: ${result}`;
}

export function toOtlpLogRecord(record: RecordLine): OtlpLogRecord {
    return {
        timeUnixNano: String(BigInt(Date.parse(record.time)) * 1_000_000n),
        ...severityOf(record),
        body: { stringValue: clip(bodyOf(record), MAX_TEXT) },
        attributes: attributesOf(record),
    };
}

export function toOtlpLogs(records: readonly RecordLine[], version: string = CLI_VERSION): OtlpLogs {
    return {
        resourceLogs: [
            {
                resource: {
                    attributes: [
                        { key: "service.name", value: { stringValue: "jig" } },
                        { key: "service.version", value: { stringValue: version } },
                    ],
                },
                scopeLogs: [{ scope: { name: CLI_NAME, version }, logRecords: records.map(toOtlpLogRecord) }],
            },
        ],
    };
}
