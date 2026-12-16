// Desktop notifications for the person: a watch that ended, paused or stalled, and a run that ended. The daemon only
// ever spawns `notify-send` on Linux or `/usr/bin/osascript` on macOS with plain arguments (no shell), a short
// environment without secrets, and a PATH without folders an agent works in. Headless, WSL and Windows do nothing.
// Notifications are off unless `daemon.notifications.enabled` is true; tests inject a sink.
import { spawn } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import type { RunRecord, WatchPauseCode, WatchRecord, WatchResult } from "@clawdbuilder/jig-protocol";
import type { WatchNoticeKind } from "./watch-record.ts";

export interface NotificationMessage {
    readonly title: string;
    readonly body: string;
}

/** One watch that ended, paused or stalled. */
export interface WatchNotification {
    readonly kind: "watch";
    readonly action: "ended" | "paused" | "stalled";
    readonly title: string;
    readonly outcome?: WatchResult["outcome"];
    readonly code?: WatchPauseCode;
}

/** One run that ended `completed` or `failed`. */
export interface RunNotification {
    readonly kind: "run";
    readonly ticket: string;
    readonly agent: string;
    readonly status: "completed" | "failed";
    readonly exitReason?: string;
}

export type DaemonNotification = WatchNotification | RunNotification;

/** Where the daemon delivers formatted notifications. Tests inject one that records them. */
export interface NotificationSink {
    notify(notification: DaemonNotification): void;
    close?(): void;
}

export type NotificationSpawn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface DesktopNotifierOptions {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    /** True under WSL, where no toast is sent in this phase. */
    wsl?: boolean;
    spawn?: NotificationSpawn;
    now?: () => number;
    /** Wait this long before showing a batch, so a burst is one popup. */
    coalesceMs?: number;
    /** The least time between two popups. */
    minGapMs?: number;
    /** At most this many popups in `windowMs`; more are dropped and counted in the log. */
    maxPerMinute?: number;
    windowMs?: number;
    /** Folders agents work in: their real paths are kept off the notifier's PATH. */
    agentFolders?: readonly string[] | (() => readonly string[]);
    setTimeout?: (work: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clearTimeout?: (timer: ReturnType<typeof setTimeout>) => void;
    log?: (message: string) => void;
}

const PAUSE_ORDER: readonly WatchPauseCode[] = ["locked", "denied", "errors", "invalid", "unknown-kind", "child"];
const OUTCOME_ORDER: readonly WatchResult["outcome"][] = ["passed", "failed", "timed-out", "error"];
const RUN_ORDER: readonly ("completed" | "failed")[] = ["completed", "failed"];
const TITLE_CHARS = 80;
const BODY_CHARS = 240;
const SPAWN_KILL_MS = 3000;

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]/g;

/** A notification text: no terminal sequences, control or bidi characters, one line, at most `max` characters. */
export function safeLine(text: string, max: number): string {
    const cleaned = text
        .replace(ANSI, "")
        .replace(/[\r\n]+/g, " ")
        .replace(UNSAFE, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (cleaned.length <= max) return cleaned;
    return `${cleaned.slice(0, Math.max(1, max - 1))}…`;
}

/** The watch event for a notification, or undefined when it is stopped or has no code. */
export function watchNotification(kind: WatchNoticeKind, record: WatchRecord): WatchNotification | undefined {
    if (kind === "ended") {
        const outcome = record.result?.outcome;
        if (outcome === undefined || outcome === "stopped") return undefined;
        return { kind: "watch", action: "ended", title: record.title, outcome };
    }
    if (kind === "paused") {
        const code = record.paused?.code;
        return code === undefined ? undefined : { kind: "watch", action: "paused", title: record.title, code };
    }
    return { kind: "watch", action: "stalled", title: record.title };
}

/** The run event for a notification, or undefined for a run the person stopped. */
export function runNotification(record: RunRecord): RunNotification | undefined {
    if (record.status !== "completed" && record.status !== "failed") return undefined;
    return {
        kind: "run",
        ticket: record.ticket.key,
        agent: record.agent,
        status: record.status,
        ...(record.exitReason === undefined ? {} : { exitReason: record.exitReason }),
    };
}

function oneMessage(notification: DaemonNotification): NotificationMessage {
    if (notification.kind === "run") {
        const tail = notification.exitReason === undefined ? "" : ` (${notification.exitReason})`;
        return finalMessage(`Jig run ${notification.status}`, `${notification.ticket} · ${notification.agent}${tail}`);
    }
    const where = notification.title === "" ? "watch" : notification.title;
    if (notification.action === "ended") return finalMessage(`Jig watch ${notification.outcome ?? "ended"}`, where);
    if (notification.action === "paused")
        return finalMessage(`Jig watch paused (${notification.code ?? "paused"})`, where);
    return finalMessage("Jig watch still waiting", where);
}

function finalMessage(title: string, body: string): NotificationMessage {
    return { title: safeLine(title, TITLE_CHARS), body: safeLine(body, BODY_CHARS) };
}

function plural(count: number, one: string, many: string): string {
    return `${count} ${count === 1 ? one : many}`;
}

function batchMessage(notifications: readonly DaemonNotification[]): NotificationMessage {
    const paused = new Map<WatchPauseCode, number>();
    const outcomes = new Map<WatchResult["outcome"], number>();
    const runStatuses = new Map<"completed" | "failed", number>();
    let stalled = 0;
    for (const one of notifications) {
        if (one.kind === "run") runStatuses.set(one.status, (runStatuses.get(one.status) ?? 0) + 1);
        else if (one.action === "stalled") stalled += 1;
        else if (one.action === "paused" && one.code !== undefined)
            paused.set(one.code, (paused.get(one.code) ?? 0) + 1);
        else if (one.action === "ended" && one.outcome !== undefined)
            outcomes.set(one.outcome, (outcomes.get(one.outcome) ?? 0) + 1);
    }
    const parts: string[] = [];
    for (const code of PAUSE_ORDER) {
        const count = paused.get(code);
        if (count !== undefined) parts.push(`${plural(count, "watch", "watches")} paused (${code})`);
    }
    for (const outcome of OUTCOME_ORDER) {
        const count = outcomes.get(outcome);
        if (count !== undefined) parts.push(`${plural(count, "watch", "watches")} ended ${outcome}`);
    }
    if (stalled > 0) parts.push(`${plural(stalled, "watch", "watches")} still waiting`);
    for (const status of RUN_ORDER) {
        const count = runStatuses.get(status);
        if (count !== undefined) parts.push(`${plural(count, "run", "runs")} ${status}`);
    }
    return finalMessage(`Jig: ${notifications.length} updates`, parts.join("; "));
}

function messageOf(notifications: readonly DaemonNotification[]): NotificationMessage {
    return notifications.length === 1
        ? oneMessage(notifications[0] as DaemonNotification)
        : batchMessage(notifications);
}

function isWsl(env: NodeJS.ProcessEnv): boolean {
    if (env.WSL_DISTRO_NAME !== undefined || env.WSL_INTEROP !== undefined) return true;
    try {
        return /microsoft/i.test(readFileSync("/proc/sys/kernel/osrelease", "utf8"));
    } catch {
        return false;
    }
}

function realOf(folder: string): string {
    try {
        return realpathSync(folder);
    } catch {
        return path.resolve(folder);
    }
}

/** The entries of PATH that are absolute and outside every folder given. */
export function safeSearchPath(value: string | undefined, agentFolders: readonly string[] = []): string {
    const writable = agentFolders.map(realOf).filter((folder) => folder !== path.parse(folder).root);
    const kept: string[] = [];
    for (const entry of (value ?? "").split(path.delimiter)) {
        if (!path.isAbsolute(entry)) continue;
        const real = realOf(entry);
        if (writable.some((folder) => real === folder || real.startsWith(`${folder}${path.sep}`))) continue;
        kept.push(entry);
    }
    return kept.join(path.delimiter);
}

const LINUX_ENV = [
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "TMPDIR",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
    "DBUS_SESSION_BUS_ADDRESS",
    "XDG_RUNTIME_DIR",
    "XDG_CURRENT_DESKTOP",
    "XDG_SESSION_TYPE",
];
const DARWIN_ENV = ["HOME", "USER", "LOGNAME", "LANG", "TMPDIR"];

function minimalEnv(source: NodeJS.ProcessEnv, names: readonly string[], searchPath: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(source)) {
        if (value === undefined || value === "" || value.includes("\0")) continue;
        if (names.includes(name) || /^LC_[A-Z_]{1,32}$/.test(name)) out[name] = value;
    }
    if (searchPath !== "") out.PATH = searchPath;
    return out;
}

export interface CommandSpec {
    readonly command: string;
    readonly args: readonly string[];
    readonly env: Record<string, string>;
}

/** What to start for one notification on this platform, or undefined when there is no desktop to show it on. */
export function desktopCommand(
    message: NotificationMessage,
    options: {
        platform?: NodeJS.Platform;
        env?: NodeJS.ProcessEnv;
        wsl?: boolean;
        agentFolders?: readonly string[];
    } = {},
): CommandSpec | undefined {
    const platform = options.platform ?? process.platform;
    const env = options.env ?? process.env;
    const folders = options.agentFolders ?? [];
    const searchPath = safeSearchPath(env.PATH, folders);
    if (platform === "darwin") {
        return {
            command: "/usr/bin/osascript",
            args: [
                "-e",
                "on run argv",
                "-e",
                "display notification (item 2 of argv) with title (item 1 of argv)",
                "-e",
                "end run",
                "--",
                message.title,
                message.body,
            ],
            env: minimalEnv(env, DARWIN_ENV, searchPath),
        };
    }
    if (platform !== "linux" || options.wsl === true) return undefined;
    if (options.wsl === undefined && isWsl(env)) return undefined;
    if (!env.DISPLAY && !env.WAYLAND_DISPLAY && !env.DBUS_SESSION_BUS_ADDRESS) return undefined;
    if (searchPath === "") return undefined;
    return {
        command: "notify-send",
        args: ["--", message.title, message.body],
        env: minimalEnv(env, LINUX_ENV, searchPath),
    };
}

/** Shows desktop notifications, coalescing bursts and capping the rate. Off unless the daemon enables it. */
export class DesktopNotifier implements NotificationSink {
    private readonly options: DesktopNotifierOptions;
    private readonly now: () => number;
    private readonly setTimeout: (work: () => void, ms: number) => ReturnType<typeof setTimeout>;
    private readonly clearTimeout: (timer: ReturnType<typeof setTimeout>) => void;
    private readonly coalesceMs: number;
    private readonly minGapMs: number;
    private readonly maxPerMinute: number;
    private readonly windowMs: number;
    private queue: DaemonNotification[] = [];
    private sent: number[] = [];
    private timer: ReturnType<typeof setTimeout> | undefined;
    private readonly kills = new Set<ReturnType<typeof setTimeout>>();
    private closed = false;

    constructor(options: DesktopNotifierOptions = {}) {
        this.options = options;
        this.now = options.now ?? (() => Date.now());
        this.setTimeout = options.setTimeout ?? ((work, ms) => setTimeout(work, ms));
        this.clearTimeout = options.clearTimeout ?? ((timer) => clearTimeout(timer));
        this.coalesceMs = options.coalesceMs ?? 1500;
        this.minGapMs = options.minGapMs ?? 2000;
        this.maxPerMinute = options.maxPerMinute ?? 5;
        this.windowMs = options.windowMs ?? 60_000;
    }

    notify(notification: DaemonNotification): void {
        if (this.closed) return;
        this.queue.push(notification);
        if (this.timer === undefined) this.schedule(this.coalesceMs);
    }

    close(): void {
        this.closed = true;
        this.queue = [];
        if (this.timer !== undefined) {
            this.clearTimeout(this.timer);
            this.timer = undefined;
        }
        for (const timer of this.kills) this.clearTimeout(timer);
        this.kills.clear();
    }

    private schedule(ms: number): void {
        const timer = this.setTimeout(
            () => {
                this.timer = undefined;
                this.flush();
            },
            Math.max(1, ms),
        );
        timer.unref?.();
        this.timer = timer;
    }

    private folders(): readonly string[] {
        const given = this.options.agentFolders;
        return typeof given === "function" ? given() : (given ?? []);
    }

    private flush(): void {
        if (this.closed || this.queue.length === 0) return;
        const now = this.now();
        this.sent = this.sent.filter((at) => now - at < this.windowMs);
        if (this.sent.length >= this.maxPerMinute) {
            const dropped = this.queue.length;
            this.queue = [];
            this.options.log?.(`notifications: dropped ${dropped} over the rate cap`);
            return;
        }
        const last = this.sent.at(-1);
        if (last !== undefined && now - last < this.minGapMs) {
            this.schedule(this.minGapMs - (now - last));
            return;
        }
        const batch = this.queue.splice(0);
        const command = desktopCommand(messageOf(batch), {
            ...(this.options.platform === undefined ? {} : { platform: this.options.platform }),
            ...(this.options.env === undefined ? {} : { env: this.options.env }),
            ...(this.options.wsl === undefined ? {} : { wsl: this.options.wsl }),
            agentFolders: this.folders(),
        });
        if (command === undefined) return;
        this.send(command);
        this.sent.push(now);
    }

    private send(command: CommandSpec): void {
        try {
            const child = (this.options.spawn ?? spawn)(command.command, [...command.args], {
                cwd: "/",
                env: command.env,
                shell: false,
                stdio: "ignore",
                windowsHide: true,
            });
            const timer = this.setTimeout(() => {
                this.kills.delete(timer);
                try {
                    child.kill("SIGTERM");
                } catch {
                    // It already ended.
                }
            }, SPAWN_KILL_MS);
            timer.unref?.();
            this.kills.add(timer);
            const done = (): void => {
                this.clearTimeout(timer);
                this.kills.delete(timer);
            };
            child.once("error", done);
            child.once("exit", done);
            child.unref?.();
        } catch {
            // A notification that cannot run never stops the daemon.
        }
    }
}
