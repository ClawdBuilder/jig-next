// The `daemon` section of `jig.json`: the workbench's port, how long the state folder keeps what the daemon tidies, and
// how many agents it runs at once.
// Pure: no file, no network. Records are kept until a person says otherwise: a ticket can take months to reach
// production, and the records are its only history so far.

export interface DaemonSettings {
    /** The workbench's port on 127.0.0.1. Undefined: one the system picks, fixed for the daemon's life. */
    port?: number;
    maintenance: {
        /** Spill files (the rest of a cut result) older than this many days are deleted. */
        spillDays: number;
        /** Record files older than this many days are deleted. Undefined: records are never deleted. */
        recordDays?: number;
    };
    /** The agents the daemon starts. Undefined: `DEFAULT_RUN_SETTINGS`. */
    runs?: RunSettings;
}

export interface RunSettings {
    /** How many agents may run at once. One until two runs cannot race on a workflow's holds file. */
    maxConcurrent: number;
    /** A run whose output grows past this many MiB is stopped. */
    streamCapMiB: number;
    /** What an ended run wrote is deleted after this many days. Its record stays. */
    streamDays: number;
}

export const DEFAULT_SPILL_DAYS = 14;
export const DEFAULT_RUN_SETTINGS: Readonly<RunSettings> = Object.freeze({
    maxConcurrent: 1,
    streamCapMiB: 512,
    streamDays: 14,
});
const MAX_CONCURRENT = 8;
const MAX_STREAM_MIB = 4096;

/** The run settings of a parsed section, with the defaults when it has none. */
export function runSettingsOf(settings: DaemonSettings): RunSettings {
    return settings.runs ?? { ...DEFAULT_RUN_SETTINGS };
}
const MAX_DAYS = 3650;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a value is a TCP port the workbench may ask for: 0 (the system picks) to 65535. */
export function isPort(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 65_535;
}

function days(value: unknown, path: string, problems: string[]): number | undefined {
    return whole(value, path, 1, MAX_DAYS, "days", problems);
}

function whole(value: unknown, path: string, min: number, max: number, unit: string, problems: string[]) {
    if (value === undefined) return undefined;
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max) return value;
    problems.push(`daemon.${path} must be a whole number${unit === "" ? "" : ` of ${unit}`} from ${min} to ${max}`);
    return undefined;
}

function parseRuns(raw: unknown, problems: string[]): RunSettings {
    const runs = { ...DEFAULT_RUN_SETTINGS };
    if (raw === undefined) return runs;
    if (!isRecord(raw)) {
        problems.push("daemon.runs must be an object");
        return runs;
    }
    unknownKeys(raw, ["maxConcurrent", "streamCapMiB", "streamDays"], "daemon.runs", problems);
    runs.maxConcurrent =
        whole(raw.maxConcurrent, "runs.maxConcurrent", 1, MAX_CONCURRENT, "", problems) ?? runs.maxConcurrent;
    runs.streamCapMiB =
        whole(raw.streamCapMiB, "runs.streamCapMiB", 1, MAX_STREAM_MIB, "MiB", problems) ?? runs.streamCapMiB;
    runs.streamDays = days(raw.streamDays, "runs.streamDays", problems) ?? runs.streamDays;
    return runs;
}

function unknownKeys(value: Record<string, unknown>, known: readonly string[], path: string, problems: string[]): void {
    for (const key of Object.keys(value)) {
        if (!known.includes(key))
            problems.push(`${path}: "${key}" is not a setting of the daemon (${known.join(", ")})`);
    }
}

/** The settings a `daemon` section gives, with the defaults for what it leaves out, and what is wrong with it. A
 *  problem is never a value: a section may hold a secret by mistake. */
export function parseDaemonSection(raw: unknown): { settings: DaemonSettings; problems: string[] } {
    const problems: string[] = [];
    const settings: DaemonSettings = { maintenance: { spillDays: DEFAULT_SPILL_DAYS } };
    if (raw === undefined || raw === null) return { settings, problems };
    if (!isRecord(raw)) return { settings, problems: ["daemon must be an object"] };
    unknownKeys(raw, ["port", "maintenance", "runs"], "daemon", problems);
    if (raw.runs !== undefined) settings.runs = parseRuns(raw.runs, problems);
    if (raw.port !== undefined) {
        if (isPort(raw.port)) {
            if (raw.port !== 0) settings.port = raw.port;
        } else problems.push("daemon.port must be a whole number from 0 to 65535");
    }
    const maintenance = raw.maintenance;
    if (maintenance !== undefined) {
        if (!isRecord(maintenance)) problems.push("daemon.maintenance must be an object");
        else {
            unknownKeys(maintenance, ["spillDays", "recordDays"], "daemon.maintenance", problems);
            const spill = days(maintenance.spillDays, "maintenance.spillDays", problems);
            if (spill !== undefined) settings.maintenance.spillDays = spill;
            const records = days(maintenance.recordDays, "maintenance.recordDays", problems);
            if (records !== undefined) settings.maintenance.recordDays = records;
        }
    }
    return { settings, problems };
}
