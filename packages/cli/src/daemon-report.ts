// The daemon as `jig status` and `jig doctor` report it: from its files in the state folder and the service file in the
// user's config folder, with no socket, no child process and no network module. So these commands stay light.
import { existsSync, lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import {
    daemonFileStatus,
    daemonPaths,
    notificationSettingsOf,
    parseDaemonSection,
} from "@clawdbuilder/jig-daemon/files";
import {
    existingDropInDirs,
    inspectServiceFile,
    renderServiceFile,
    serviceEnvironment,
    serviceLayout,
    supportedServicePlatform,
} from "@clawdbuilder/jig-daemon/service-files";
import type {
    ServiceFileInspection,
    ServiceLayout,
    ServiceMetadata,
    ServicePlatform,
} from "@clawdbuilder/jig-daemon/service-files";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type { DoctorLine } from "@clawdbuilder/jig-protocol";
import { mergedSection } from "./settings.ts";
import { CLI_VERSION } from "./version.ts";

export interface DaemonSummary {
    status: "running" | "starting" | "stale" | "none";
    pid?: number;
    origin?: string;
    port?: number;
    startedAt?: string;
    cliVersion?: string;
    configDir?: string;
}

export interface DaemonAutostart {
    manager: "systemd" | "launchd";
    file: string;
    enabled: boolean | null;
    matchesThisConfig: boolean;
}

export interface DaemonServiceOptions {
    stateDir: string;
    configDir: string;
    home: string;
    env: NodeJS.ProcessEnv;
    cwd?: string;
    platform?: NodeJS.Platform;
    cliEntry?: string;
}

interface InspectedService {
    platform: ServicePlatform;
    layout: ServiceLayout;
    existing: ServiceFileInspection;
    metadata?: ServiceMetadata;
}

function inspectService(options: DaemonServiceOptions): InspectedService | undefined {
    const platform = options.platform ?? process.platform;
    if (!supportedServicePlatform(platform)) return undefined;
    const layout = serviceLayout({ platform, home: options.home, env: options.env });
    const existing = inspectServiceFile(layout.file);
    const metadata = existing.status === "marked" ? existing.metadata : undefined;
    return { platform, layout, existing, ...(metadata === undefined ? {} : { metadata }) };
}

function existsNoFollow(file: string): boolean {
    try {
        lstatSync(file);
        return true;
    } catch {
        return false;
    }
}

/** The installed login service as JSON reports it, or null when no Jig-marked service file is there. */
export function daemonAutostart(options: DaemonServiceOptions): DaemonAutostart | null {
    const inspected = inspectService(options);
    if (inspected === undefined || inspected.existing.status !== "marked") return null;
    const { layout, metadata } = inspected;
    const enabled =
        layout.manager === "systemd" && layout.wantsFile !== undefined ? existsNoFollow(layout.wantsFile) : null;
    const matchesThisConfig =
        metadata !== undefined && metadata.configDir === options.configDir && metadata.stateDir === options.stateDir;
    return { manager: layout.manager, file: layout.file, enabled, matchesThisConfig };
}

/** One line for `jig status` and `jig daemon status` when a service is installed. */
export function describeAutostart(autostart: DaemonAutostart): string {
    const state = autostart.enabled === null ? "installed" : autostart.enabled ? "enabled" : "disabled";
    const which = autostart.matchesThisConfig ? "this config" : "another config or state folder";
    return `${autostart.manager} at ${autostart.file} (${state}; ${which})`;
}

export function daemonSummary(stateDir: string): DaemonSummary {
    const found = daemonFileStatus(stateDir);
    if (found.status === "running") {
        const { pid, origin, port, startedAt, cliVersion, configDir } = found.state;
        return { status: "running", pid, origin, port, startedAt, cliVersion, configDir };
    }
    if (found.status === "starting") return { status: "starting", pid: found.lock.pid };
    if (found.status === "stale")
        return found.pid === undefined ? { status: "stale" } : { status: "stale", pid: found.pid };
    return { status: "none" };
}

/** One line for `jig status`. */
export function describeDaemon(summary: DaemonSummary): string {
    switch (summary.status) {
        case "running":
            return `running (pid ${summary.pid}, ${summary.origin}, jig ${summary.cliVersion}, since ${summary.startedAt})`;
        case "starting":
            return `starting (pid ${summary.pid})`;
        case "stale":
            return `not running (a daemon${summary.pid === undefined ? "" : ` (pid ${summary.pid})`} left its files; the next start replaces them)`;
        default:
            return "not running";
    }
}

const SERVICE_LABEL = "Daemon service";
const INSTALL_FIX = "Run `jig daemon install`";
const INSTALLED_ENTRY = /[/\\]node_modules[/\\]@clawdbuilder[/\\]jig-cli[/\\]dist[/\\]jig\.mjs$/;

function currentInstalledEntry(options: DaemonServiceOptions): string | undefined {
    const raw = options.cliEntry ?? (INSTALLED_ENTRY.test(process.argv[1] ?? "") ? process.argv[1] : undefined);
    if (raw === undefined) return undefined;
    try {
        return realpathSync(raw);
    } catch {
        return path.resolve(raw);
    }
}

function durableNode(platform: NodeJS.Platform): string {
    let resolved = process.execPath;
    try {
        resolved = realpathSync(process.execPath);
    } catch {
        // Keep the path as given.
    }
    if (platform === "darwin") {
        const marker = "/Cellar/node/";
        const at = resolved.indexOf(marker);
        if (at > 0) {
            const candidate = path.join(resolved.slice(0, at), "opt", "node", "bin", "node");
            try {
                if (realpathSync(candidate) === resolved) return candidate;
            } catch {
                // No stable link.
            }
        }
    }
    return resolved;
}

function expectedServiceText(
    inspected: InspectedService,
    metadata: ServiceMetadata,
    options: DaemonServiceOptions,
): string {
    const environment = serviceEnvironment({
        platform: inspected.platform,
        env: options.env,
        home: options.home,
        cwd: options.cwd ?? process.cwd(),
        configDir: metadata.configDir,
        stateDir: metadata.stateDir,
    });
    return renderServiceFile(inspected.platform, {
        node: metadata.node,
        entry: metadata.entry,
        configDir: metadata.configDir,
        stateDir: metadata.stateDir,
        port: metadata.port,
        env: environment.env,
    });
}

function serviceDoctorLines(
    inspected: InspectedService,
    options: DaemonServiceOptions,
    summary: DaemonSummary,
): DoctorLine[] {
    const { existing, layout } = inspected;
    if (existing.status === "absent") return [];
    if (existing.status === "not-regular") {
        const link = existing.linkTarget === undefined ? "" : ` -> ${existing.linkTarget}`;
        return [
            { status: "info", label: SERVICE_LABEL, detail: `${layout.file}: ${existing.reason}${link}; left alone` },
        ];
    }
    if (existing.status === "foreign") {
        return [
            {
                status: "info",
                label: SERVICE_LABEL,
                detail: `a file at ${layout.file} was not written by Jig; left alone`,
            },
        ];
    }
    const metadata = existing.metadata;
    if (metadata === undefined) {
        return [
            {
                status: "warn",
                label: SERVICE_LABEL,
                detail: `the service file at ${layout.file} was edited or is in an old format`,
                fix: INSTALL_FIX,
            },
        ];
    }
    const lines: DoctorLine[] = [];
    const missing: string[] = [];
    if (!existsSync(metadata.node)) missing.push(`node ${metadata.node}`);
    if (!existsSync(metadata.entry)) missing.push(`jig ${metadata.entry}`);
    if (missing.length > 0) {
        lines.push({
            status: "warn",
            label: SERVICE_LABEL,
            detail: `the service file names ${missing.join(" and ")}, which no longer exists`,
            fix: INSTALL_FIX,
        });
    }
    const expectedNode = durableNode(inspected.platform);
    const currentEntry = currentInstalledEntry(options);
    const differs: string[] = [];
    if (metadata.node !== expectedNode) differs.push(`node ${metadata.node} (this is ${expectedNode})`);
    if (currentEntry !== undefined && metadata.entry !== currentEntry) {
        differs.push(`jig ${metadata.entry} (this is ${currentEntry})`);
    }
    if (differs.length > 0) {
        lines.push({
            status: "warn",
            label: SERVICE_LABEL,
            detail: `the service file runs ${differs.join(" and ")}`,
            fix: INSTALL_FIX,
        });
    }
    if (existing.text !== expectedServiceText(inspected, metadata, options)) {
        lines.push({
            status: "warn",
            label: SERVICE_LABEL,
            detail: `the service file at ${layout.file} differs from what Jig would write (edited or old format)`,
            fix: INSTALL_FIX,
        });
    }
    if (layout.manager === "systemd") {
        const dropIns = existingDropInDirs(layout);
        if (dropIns.length > 0) {
            lines.push({
                status: "warn",
                label: SERVICE_LABEL,
                detail: `systemd drop-in folders exist at ${dropIns.join(", ")}; they can override Jig's unit`,
                fix: "Review the drop-ins and remove them if they are not yours",
            });
        }
    }
    if (metadata.stateDir === options.stateDir && !existsSync(daemonPaths(options.stateDir).dir)) {
        lines.push({
            status: "warn",
            label: SERVICE_LABEL,
            detail: `${daemonPaths(options.stateDir).dir} is missing; the service cannot start without it`,
            fix: INSTALL_FIX,
        });
    }
    if (metadata.configDir !== options.configDir || metadata.stateDir !== options.stateDir) {
        lines.push({
            status: "info",
            label: SERVICE_LABEL,
            detail: `installed for config ${metadata.configDir}, state ${metadata.stateDir}; this is config ${options.configDir}, state ${options.stateDir}`,
        });
    }
    if (layout.manager === "systemd" && layout.wantsFile !== undefined && !existsNoFollow(layout.wantsFile)) {
        lines.push({
            status: "info",
            label: SERVICE_LABEL,
            detail: "the systemd unit is installed but not enabled at login",
            fix: INSTALL_FIX,
        });
    }
    if (summary.status !== "running") {
        const where =
            layout.manager === "systemd"
                ? "check `systemctl --user status jig-daemon`"
                : `check \`launchctl print gui/<uid>/${layout.label}\``;
        lines.push({
            status: "info",
            label: SERVICE_LABEL,
            detail: `a login service is installed but no Jig daemon is running; ${where}`,
            fix: "Run `jig daemon start`",
        });
    }
    return lines;
}

function notificationDoctorLines(options: Partial<DaemonServiceOptions>): DoctorLine[] {
    const label = "Desktop notifications";
    const platform = options.platform ?? process.platform;
    const env = options.env ?? process.env;
    if (platform === "win32") {
        return [
            {
                status: "warn",
                label,
                detail: "desktop notifications are enabled, but the daemon does not run on Windows",
                fix: "Turn off daemon.notifications in jig.json",
            },
        ];
    }
    if (platform === "linux") {
        if (env.WSL_DISTRO_NAME !== undefined || env.WSL_INTEROP !== undefined) {
            return [
                {
                    status: "warn",
                    label,
                    detail: "desktop notifications are enabled, but WSL shows no desktop toast in this version",
                    fix: "Turn off daemon.notifications in jig.json, and read `jig watches` and `jig runs` instead",
                },
            ];
        }
        if (!env.DISPLAY && !env.WAYLAND_DISPLAY && !env.DBUS_SESSION_BUS_ADDRESS) {
            return [
                {
                    status: "warn",
                    label,
                    detail: "desktop notifications are enabled, but DISPLAY, WAYLAND_DISPLAY and DBUS_SESSION_BUS_ADDRESS are not set (a Linux login service omits them), so notifications are skipped",
                    fix: "Start the daemon from a desktop session or turn off daemon.notifications in jig.json",
                },
            ];
        }
        return [
            {
                status: "info",
                label,
                detail: "desktop notifications are enabled; a Linux login service (`jig daemon install`) omits DISPLAY and DBUS_SESSION_BUS_ADDRESS, so notifications need a daemon started in the desktop session",
            },
        ];
    }
    if (platform === "darwin")
        return [{ status: "ok", label, detail: "desktop notifications are enabled (osascript)" }];
    return [];
}

/** What `jig doctor` says of the daemon: its settings' problems, the login service when one is installed, and how it
 *  runs when it does. Nothing when no daemon runs and its settings are fine: a daemon is optional. */
export function daemonDoctorLines(
    jig: LoadedPolicyConfig,
    stateDir: string,
    options: Partial<DaemonServiceOptions> = {},
): DoctorLine[] {
    const lines: DoctorLine[] = [];
    const { settings, problems } = parseDaemonSection(mergedSection(jig, "daemon"));
    for (const problem of problems) {
        lines.push({
            status: "error",
            label: "Daemon settings",
            detail: problem,
            fix: "Fix the daemon section of jig.json; until then `jig serve` does not start",
        });
    }
    if (notificationSettingsOf(settings).enabled) lines.push(...notificationDoctorLines(options));
    const summary = daemonSummary(stateDir);
    const fullOptions: DaemonServiceOptions | undefined =
        options.home !== undefined && options.env !== undefined && options.configDir !== undefined
            ? { ...options, home: options.home, env: options.env, configDir: options.configDir, stateDir }
            : undefined;
    const inspected = fullOptions === undefined ? undefined : inspectService(fullOptions);
    if (inspected !== undefined && fullOptions !== undefined) {
        lines.push(...serviceDoctorLines(inspected, fullOptions, summary));
    }
    if (summary.status === "running" && summary.cliVersion !== CLI_VERSION) {
        const currentEntry = fullOptions === undefined ? undefined : currentInstalledEntry(fullOptions);
        const entryDiffers =
            inspected?.metadata !== undefined &&
            currentEntry !== undefined &&
            inspected.metadata.entry !== currentEntry;
        lines.push({
            status: "warn",
            label: "Daemon",
            detail: `the running daemon (pid ${summary.pid}) is jig ${summary.cliVersion}; this is jig ${CLI_VERSION}`,
            fix: entryDiffers ? INSTALL_FIX : "Run `jig daemon restart`",
        });
    } else if (summary.status !== "none") {
        lines.push({
            status: summary.status === "running" ? "ok" : "info",
            label: "Daemon",
            detail: describeDaemon(summary),
        });
    }
    return lines;
}
