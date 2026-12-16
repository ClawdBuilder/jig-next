// The `daemon` section of `jig.json`: the workbench's port, how long the state folder keeps what the daemon tidies, how
// many agents it runs at once, and how many watches it polls.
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
    /** The watches the daemon polls. Undefined: `DEFAULT_WATCH_SETTINGS`. */
    watches?: WatchSettings;
    /** Desktop notifications for the person. Undefined: `DEFAULT_NOTIFICATION_SETTINGS`. */
    notifications?: NotificationSettings;
}

export interface NotificationSettings {
    /** Whether the daemon may show desktop notifications. */
    enabled: boolean;
}

export interface WatchSettings {
    /** How many watches may be kept that have not ended, the paused ones included. */
    maxActive: number;
    /** How many of those may belong to one ticket, or to one session that has no ticket. */
    maxPerTicket: number;
    /** How many are polled at the same moment. */
    maxConcurrentPolls: number;
    /** A watch that ended is deleted after this many days. */
    retentionDays: number;
    /** Waking the run that started a watch when it ends. */
    wake: WatchWakeSettings;
}

export interface WatchWakeSettings {
    /** Off unless the person turns it on. */
    enabled: boolean;
    /** Which watch outcomes wake their run. Never stopped or error. */
    on: readonly WatchWakeOutcome[];
    /** How many wake links deep a chain may go: 1 wakes a normal run once. */
    maxDepth: number;
}

export type WatchWakeOutcome = "passed" | "failed" | "timed-out";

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
export const DEFAULT_WATCH_SETTINGS: Readonly<WatchSettings> = Object.freeze({
    maxActive: 16,
    maxPerTicket: 8,
    maxConcurrentPolls: 4,
    retentionDays: 14,
    wake: Object.freeze({
        enabled: false,
        on: Object.freeze(["passed", "failed", "timed-out"] as const),
        maxDepth: 3,
    }),
});
export const DEFAULT_NOTIFICATION_SETTINGS: Readonly<NotificationSettings> = Object.freeze({
    enabled: false,
});
const MAX_CONCURRENT = 8;
const MAX_WATCHES = 64;
/** Fewer than the requests the program that polls takes at once. */
const MAX_POLLS = 8;
const MAX_STREAM_MIB = 4096;
const WAKE_OUTCOMES: readonly WatchWakeOutcome[] = ["passed", "failed", "timed-out"];
const MAX_WAKE_DEPTH = 10;
const DEFAULT_WAKE: Readonly<WatchWakeSettings> = Object.freeze({
    enabled: false,
    on: Object.freeze(["passed", "failed", "timed-out"] as const),
    maxDepth: 3,
});

/** The run settings of a parsed section, with the defaults when it has none. */
export function runSettingsOf(settings: DaemonSettings): RunSettings {
    return settings.runs ?? { ...DEFAULT_RUN_SETTINGS };
}

/** The same for the watches. */
export function watchSettingsOf(settings: DaemonSettings): WatchSettings {
    return settings.watches ?? { ...DEFAULT_WATCH_SETTINGS };
}

/** The desktop notifications setting, off unless set. */
export function notificationSettingsOf(settings: DaemonSettings): NotificationSettings {
    return settings.notifications ?? { ...DEFAULT_NOTIFICATION_SETTINGS };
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

function parseNotifications(raw: unknown, problems: string[]): NotificationSettings {
    const notifications = { ...DEFAULT_NOTIFICATION_SETTINGS };
    if (!isRecord(raw)) {
        problems.push("daemon.notifications must be an object");
        return notifications;
    }
    unknownKeys(raw, ["enabled"], "daemon.notifications", problems);
    if (raw.enabled !== undefined) {
        if (typeof raw.enabled === "boolean") notifications.enabled = raw.enabled;
        else problems.push("daemon.notifications.enabled must be true or false");
    }
    return notifications;
}

function parseWake(raw: unknown, problems: string[]): WatchWakeSettings {
    const wake: { enabled: boolean; on: WatchWakeOutcome[]; maxDepth: number } = {
        enabled: DEFAULT_WAKE.enabled,
        on: [...DEFAULT_WAKE.on],
        maxDepth: DEFAULT_WAKE.maxDepth,
    };
    if (raw === undefined) return wake;
    if (!isRecord(raw)) {
        problems.push("daemon.watches.wake must be an object");
        return { ...DEFAULT_WAKE };
    }
    const before = problems.length;
    unknownKeys(raw, ["enabled", "on", "maxDepth"], "daemon.watches.wake", problems);
    if (raw.enabled !== undefined) {
        if (typeof raw.enabled === "boolean") wake.enabled = raw.enabled;
        else problems.push("daemon.watches.wake.enabled must be true or false");
    }
    if (raw.on !== undefined) {
        if (
            !Array.isArray(raw.on) ||
            !raw.on.every((outcome) => WAKE_OUTCOMES.includes(outcome as WatchWakeOutcome)) ||
            new Set(raw.on).size !== raw.on.length
        ) {
            problems.push("daemon.watches.wake.on must be a list of unique outcomes from passed, failed and timed-out");
        } else wake.on = [...(raw.on as WatchWakeOutcome[])];
    }
    wake.maxDepth = whole(raw.maxDepth, "watches.wake.maxDepth", 1, MAX_WAKE_DEPTH, "", problems) ?? wake.maxDepth;
    return problems.length > before ? { ...DEFAULT_WAKE, on: [...DEFAULT_WAKE.on] } : wake;
}

function parseWatches(raw: unknown, problems: string[]): WatchSettings {
    const watches: WatchSettings = { ...DEFAULT_WATCH_SETTINGS, wake: { ...DEFAULT_WAKE, on: [...DEFAULT_WAKE.on] } };
    if (!isRecord(raw)) {
        problems.push("daemon.watches must be an object");
        return watches;
    }
    unknownKeys(raw, Object.keys(DEFAULT_WATCH_SETTINGS), "daemon.watches", problems);
    const count = (name: "maxActive" | "maxPerTicket" | "maxConcurrentPolls", max: number): void => {
        watches[name] = whole(raw[name], `watches.${name}`, 1, max, "", problems) ?? watches[name];
    };
    count("maxActive", MAX_WATCHES);
    count("maxPerTicket", MAX_WATCHES);
    count("maxConcurrentPolls", MAX_POLLS);
    watches.retentionDays = days(raw.retentionDays, "watches.retentionDays", problems) ?? watches.retentionDays;
    watches.wake = parseWake(raw.wake, problems);
    return watches;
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
    unknownKeys(raw, ["port", "maintenance", "runs", "watches", "notifications"], "daemon", problems);
    if (raw.runs !== undefined) settings.runs = parseRuns(raw.runs, problems);
    if (raw.watches !== undefined) settings.watches = parseWatches(raw.watches, problems);
    if (raw.notifications !== undefined) settings.notifications = parseNotifications(raw.notifications, problems);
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
