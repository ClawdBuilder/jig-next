// The `daemon` section of `jig.json`: the workbench's port and how long the state folder keeps what the daemon tidies.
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
}

export const DEFAULT_SPILL_DAYS = 14;
const MAX_DAYS = 3650;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a value is a TCP port the workbench may ask for: 0 (the system picks) to 65535. */
export function isPort(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 65_535;
}

function days(value: unknown, path: string, problems: string[]): number | undefined {
    if (value === undefined) return undefined;
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= MAX_DAYS) return value;
    problems.push(`daemon.${path} must be a whole number of days from 1 to ${MAX_DAYS}`);
    return undefined;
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
    unknownKeys(raw, ["port", "maintenance"], "daemon", problems);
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
