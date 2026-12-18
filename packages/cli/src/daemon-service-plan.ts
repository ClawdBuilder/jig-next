// What `jig daemon install` and `uninstall` inspect, render and plan before anything is written or a manager is called.
// Pure file reads for `--dry-run`: no runner is spawned, and no file or folder is made.
import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import {
    daemonFileStatus,
    daemonPaths,
    openWorkbench,
    parseDaemonSection,
    socketPathProblem,
} from "@clawdbuilder/jig-daemon/files";
import { loadPolicyConfig } from "@clawdbuilder/jig-policy";
import { booleanFlag } from "./args.ts";
import type { ParsedArgs } from "./args.ts";
import type { CliContext, ServiceRuntime } from "./context.ts";
import { daemonEntry, DaemonStartRefused } from "./commands/daemon-start.ts";
import { portFlag } from "./commands/serve.ts";
import { messageOf } from "./errors.ts";
import { mergedSection } from "./settings.ts";
import {
    existingDropInDirs,
    existingDropInFiles,
    inspectServiceFile,
    renderServiceFile,
    serviceEnvironment,
    serviceLayout,
    supportedServicePlatform,
    SYSTEMD_UNIT,
} from "@clawdbuilder/jig-daemon/service-files";
import type {
    DroppedPathEntry,
    ServiceFileInspection,
    ServiceLayout,
    ServicePlatform,
} from "@clawdbuilder/jig-daemon/service-files";
import type { ServiceCommandResult, ServiceContext, ServiceRunner } from "@clawdbuilder/jig-daemon/service";
export class ServiceRefusal extends Error {}
export interface ServiceChange {
    kind: string;
    target: string;
    summary: string;
}
export interface ManualDaemonInfo {
    pid: number;
    origin: string;
    port: number;
    configDir: string;
}
export interface InstallPlan {
    action: "install";
    platform: ServicePlatform;
    layout: ServiceLayout;
    content: string;
    env: Record<string, string>;
    droppedPath: DroppedPathEntry[];
    warnings: string[];
    changes: ServiceChange[];
    previous: string | null;
    wasEnabled: boolean;
    manualDaemon?: ManualDaemonInfo;
    existing: ServiceFileInspection;
    managerProbeSkipped: boolean;
    serviceContext: ServiceContext;
}
export interface UninstallPlan {
    action: "uninstall";
    platform: ServicePlatform;
    layout: ServiceLayout;
    filePresent: boolean;
    changes: ServiceChange[];
    warnings: string[];
    managerReachable: boolean;
    managerProblem?: string;
    serviceContext: ServiceContext;
}
export function runtimePlatform(ctx: CliContext): NodeJS.Platform {
    return ctx.service?.platform ?? process.platform;
}
export function runtimeUid(ctx: CliContext): number {
    return ctx.service?.uid ?? (typeof process.getuid === "function" ? process.getuid() : 0);
}
/** The service manager context a `ServiceRuntime` gives the daemon package. */
export function serviceContextOf(ctx: CliContext, platform: ServicePlatform): ServiceContext {
    const runtime: ServiceRuntime = ctx.service ?? {};
    const run: ServiceRunner | undefined =
        runtime.run === undefined
            ? undefined
            : (program, args, timeoutMs): ServiceCommandResult => {
                  const result = runtime.run?.(program, args, timeoutMs) ?? { status: null };
                  return {
                      status: result.status,
                      stdout: typeof result.stdout === "string" ? result.stdout : "",
                      stderr: typeof result.stderr === "string" ? result.stderr : "",
                      ...(result.error === undefined ? {} : { error: result.error }),
                  };
              };
    return {
        platform,
        home: ctx.home,
        env: ctx.env,
        uid: runtimeUid(ctx),
        ...(run === undefined ? {} : { run }),
        stateDir: ctx.stateDir,
        configDir: ctx.configDir,
        ...(runtime.readyWaitMs === undefined ? {} : { readyWaitMs: runtime.readyWaitMs }),
        ...(runtime.readyPollMs === undefined ? {} : { readyPollMs: runtime.readyPollMs }),
        ...(runtime.sleep === undefined ? {} : { sleep: runtime.sleep }),
        ...(runtime.alive === undefined ? {} : { alive: runtime.alive }),
    };
}
/** Platform and uid: both a login service and root's home are the wrong owner. */
export function servicePreflight(ctx: CliContext, action: "install" | "uninstall"): ServicePlatform {
    const platform = runtimePlatform(ctx);
    if (platform === "win32")
        throw new ServiceRefusal("the Jig daemon service does not run on Windows yet; use `jig-v2 ui`");
    if (!supportedServicePlatform(platform))
        throw new ServiceRefusal(`no login service manager is supported on ${platform}`);
    if (runtimeUid(ctx) === 0) {
        throw new ServiceRefusal(
            `run \`jig-v2 daemon ${action}\` as your own user, not root: the login service belongs to your user session`,
        );
    }
    return platform;
}
export function isInstalledServiceEntry(entry: string | undefined): entry is string {
    if (entry === undefined || !path.isAbsolute(entry)) return false;
    const installed = /[/\\]node_modules[/\\]@clawdbuilder[/\\]jig-cli[/\\]dist[/\\]jig\.mjs$/.test(entry);
    if (!installed) return false;
    return !/(?:^|[/\\])(?:_npx|dlx|bunx|\.bun)(?:[/\\]|$)/.test(entry);
}
/** The `--service` entry must be an installed `@clawdbuilder/jig-cli` package, never a checkout, link or cache. */
export function serviceEntry(given: string | undefined): { entry: string; warnings: string[] } {
    let entry: string;
    try {
        entry = daemonEntry(given);
    } catch (error) {
        if (error instanceof DaemonStartRefused) throw new ServiceRefusal(error.message);
        throw error;
    }
    if (!isInstalledServiceEntry(entry)) {
        throw new ServiceRefusal(
            `this jig runs from ${entry}, not an installed @clawdbuilder/jig-cli package: a login service must not run a checkout, npm link, npx, dlx or bunx cache. Install it with \`npm install -g @clawdbuilder/jig-cli\``,
        );
    }
    const warnings: string[] = [];
    const temporary = temporaryPrefixWarning(entry, "this jig");
    if (temporary !== undefined) warnings.push(temporary);
    return { entry, warnings };
}
export function temporaryPrefixWarning(entry: string, what: string): string | undefined {
    const temp = ["/tmp/", "/var/tmp/"].some((root) => entry.startsWith(root) || entry === root.slice(0, -1));
    return temp
        ? `${what} is in a temporary folder (${entry}); reinstall from a durable install before relying on it at login`
        : undefined;
}
/** Node's durable binary: a Homebrew Cellar version is mapped to `<prefix>/opt/node/bin/node` when that links to it. */
export function serviceNodePath(execPath: string, platform: NodeJS.Platform = process.platform): string {
    if (!path.isAbsolute(execPath)) return execPath;
    let resolved = execPath;
    try {
        resolved = realpathSync(execPath);
    } catch {
        // A path that cannot be resolved is kept as given.
    }
    if (platform === "darwin") {
        const marker = "/Cellar/node/";
        const at = resolved.indexOf(marker);
        if (at > 0) {
            const candidate = path.join(resolved.slice(0, at), "opt", "node", "bin", "node");
            try {
                if (realpathSync(candidate) === resolved) return candidate;
            } catch {
                // No stable link there.
            }
        }
    }
    return resolved;
}
function fileExistsNoFollow(file: string): boolean {
    try {
        lstatSync(file);
        return true;
    } catch {
        return false;
    }
}
function existingProblem(existing: ServiceFileInspection): string | undefined {
    if (existing.status === "not-regular") {
        const target = existing.linkTarget === undefined ? "" : ` -> ${existing.linkTarget}`;
        const masked =
            existing.linkTarget === "/dev/null"
                ? " It is a masked unit: remove the link if you want Jig to manage the service."
                : "";
        return `${existing.file} cannot be used: ${existing.reason}${target}.${masked}`;
    }
    if (existing.status === "foreign") {
        return `${existing.file} was not written by Jig (no "${"Managed by Jig (jig daemon install), format 1"}" marker); move it or review it first`;
    }
    return undefined;
}
async function manualDaemonAtInstall(ctx: CliContext): Promise<ManualDaemonInfo | undefined> {
    const alive = ctx.service?.alive;
    const found = daemonFileStatus(ctx.stateDir, alive);
    if (found.status === "starting") {
        throw new ServiceRefusal(
            `a Jig daemon (pid ${found.lock.pid}) is starting; run \`jig-v2 daemon stop --force\` before installing`,
        );
    }
    if (found.status !== "running") return undefined;
    const { pid, origin, port, configDir } = found.state;
    try {
        const { connectDaemon } = await import("@clawdbuilder/jig-daemon/client");
        await connectDaemon(ctx.stateDir, { timeoutMs: 2000 });
    } catch (error) {
        throw new ServiceRefusal(
            `the running Jig daemon (pid ${pid}) does not answer (${messageOf(error)}); run \`jig-v2 daemon stop --force\` before installing`,
        );
    }
    return { pid, origin, port, configDir };
}
export async function planInstall(ctx: CliContext, args: ParsedArgs): Promise<InstallPlan> {
    const dryRun = booleanFlag(args, "dry-run");
    const noStart = booleanFlag(args, "no-start");
    const platform = servicePreflight(ctx, "install");
    const { entry, warnings: entryWarnings } = serviceEntry(ctx.cliEntry ?? process.argv[1]);
    const tooLong = socketPathProblem(daemonPaths(ctx.stateDir).socket, platform);
    if (tooLong !== undefined) throw new ServiceRefusal(tooLong);
    const jig = loadPolicyConfig({ file: ctx.configFile.file });
    const { problems } = parseDaemonSection(mergedSection(jig, "daemon"));
    if (problems.length > 0) {
        throw new ServiceRefusal(`the daemon section of jig.json is not right: ${problems.join("; ")}`);
    }
    const layout = serviceLayout({ platform, home: ctx.home, env: ctx.env });
    const existing = inspectServiceFile(layout.file);
    const problem = existingProblem(existing);
    if (problem !== undefined) throw new ServiceRefusal(problem);
    if (layout.manager === "systemd") {
        const dropIns = existingDropInFiles(layout);
        if (dropIns.length > 0) {
            throw new ServiceRefusal(
                `systemd drop-ins for ${SYSTEMD_UNIT} exist (${dropIns.join(", ")}); review or remove them before installing`,
            );
        }
    }
    const daemonFound = daemonFileStatus(ctx.stateDir, ctx.service?.alive);
    const open = openWorkbench(ctx.stateDir, ctx.service?.alive);
    if (open !== undefined && !(daemonFound.status === "running" && open.pid === daemonFound.state.pid)) {
        throw new ServiceRefusal(
            `a \`jig-v2 ui\` (pid ${open.pid}) is open${open.origin === "" ? "" : ` at ${open.origin}`}; close it first, then install the service`,
        );
    }
    const manualDaemon = noStart ? undefined : await manualDaemonAtInstall(ctx);
    const serviceContext = serviceContextOf(ctx, platform);
    if (!dryRun) {
        const { probeServiceManager } = await import("@clawdbuilder/jig-daemon/service");
        const probe = probeServiceManager(serviceContext);
        if (!probe.ok) throw new ServiceRefusal(probe.message);
    }
    const node = serviceNodePath(process.execPath, platform);
    const environment = serviceEnvironment({
        platform,
        env: ctx.env,
        home: ctx.home,
        cwd: ctx.cwd,
        configDir: ctx.configDir,
        stateDir: ctx.stateDir,
    });
    const warnings = [...entryWarnings, ...environment.warnings];
    const tempNode = temporaryPrefixWarning(node, "node");
    if (tempNode !== undefined) warnings.push(tempNode);
    if (platform === "linux") {
        const xdg = ctx.env.XDG_CONFIG_HOME;
        const defaultConfig = path.join(ctx.home, ".config");
        if (typeof xdg === "string" && path.isAbsolute(xdg) && path.resolve(xdg) !== path.resolve(defaultConfig)) {
            warnings.push(
                `the systemd unit is under a custom XDG_CONFIG_HOME (${layout.file}), which Jig's policy does not yet protect from agent writes; review its rules before relying on it`,
            );
        }
        warnings.push(
            "without `loginctl enable-linger`, logging out stops the user manager and the daemon; `jig-v2 daemon install` does not enable linger",
        );
        const emptyDropInDirs = existingDropInDirs(layout);
        if (emptyDropInDirs.length > 0) {
            warnings.push(
                `drop-in folders exist at ${emptyDropInDirs.join(", ")}; review them before relying on the unit`,
            );
        }
    }
    const port = portOf(args);
    const content = renderServiceFile(platform, {
        node,
        entry,
        configDir: ctx.configDir,
        stateDir: ctx.stateDir,
        port,
        env: environment.env,
    });
    const changes: ServiceChange[] = [];
    if (manualDaemon !== undefined) {
        const differs = manualDaemon.configDir !== ctx.configDir ? ` (it reads ${manualDaemon.configDir})` : "";
        changes.push({
            kind: "stop",
            target: `daemon (pid ${manualDaemon.pid})`,
            summary: `stop the running daemon over its socket${differs}; its open workbench pages and port ${manualDaemon.port} may change while the service starts`,
        });
    }
    changes.push(writeChange(existing, content, ctx, layout));
    if (environment.droppedPath.length > 0) {
        changes.push({
            kind: "env",
            target: "PATH",
            summary: `leave out ${environment.droppedPath.length} PATH ${environment.droppedPath.length === 1 ? "entry" : "entries"} that would not be durable (listed in the plan)`,
        });
    }
    changes.push(...managerInstallChanges(layout, noStart));
    return {
        action: "install",
        platform,
        layout,
        content,
        env: environment.env,
        droppedPath: environment.droppedPath,
        warnings,
        changes,
        previous: existing.status === "marked" ? existing.text : null,
        wasEnabled: layout.wantsFile !== undefined && fileExistsNoFollow(layout.wantsFile),
        ...(manualDaemon === undefined ? {} : { manualDaemon }),
        existing,
        managerProbeSkipped: dryRun,
        serviceContext,
    };
}
function writeChange(
    existing: ServiceFileInspection,
    content: string,
    ctx: CliContext,
    layout: ServiceLayout,
): ServiceChange {
    const manager = layout.manager === "systemd" ? "systemd user unit" : "launchd plist";
    if (existing.status === "absent") {
        return {
            kind: "write",
            target: layout.file,
            summary: `write Jig's ${manager} for config ${ctx.configDir}, state ${ctx.stateDir}`,
        };
    }
    if (existing.status !== "marked") return { kind: "write", target: layout.file, summary: `write ${manager}` };
    const meta = existing.metadata;
    if (meta === undefined) {
        return {
            kind: "write",
            target: layout.file,
            summary: "replace the Jig service file (its format line could not be read; it was edited or is old)",
        };
    }
    if (meta.configDir !== ctx.configDir || meta.stateDir !== ctx.stateDir) {
        return {
            kind: "write",
            target: layout.file,
            summary: `replace the Jig service for config ${meta.configDir}, state ${meta.stateDir} with config ${ctx.configDir}, state ${ctx.stateDir}`,
        };
    }
    if (existing.text !== content) {
        return { kind: "write", target: layout.file, summary: "replace the edited Jig service file" };
    }
    return { kind: "write", target: layout.file, summary: "rewrite the Jig service file (identical)" };
}
function managerInstallChanges(layout: ServiceLayout, noStart: boolean): ServiceChange[] {
    if (layout.manager === "systemd") {
        const changes: ServiceChange[] = [
            { kind: "service", target: "systemctl --user daemon-reload", summary: "reload systemd's user units" },
            {
                kind: "service",
                target: `systemctl --user show ${SYSTEMD_UNIT} -p FragmentPath -p DropInPaths`,
                summary: "verify systemd reads this unit and no drop-in replaces it",
            },
            { kind: "service", target: `systemctl --user enable ${SYSTEMD_UNIT}`, summary: "enable the unit at login" },
        ];
        if (noStart) {
            changes.push({
                kind: "note",
                target: SYSTEMD_UNIT,
                summary:
                    "enabled for the next login; a running daemon keeps the old command until `jig-v2 daemon restart`",
            });
        } else {
            changes.push(
                {
                    kind: "service",
                    target: `systemctl --user reset-failed ${SYSTEMD_UNIT}`,
                    summary: "clear any failed state",
                },
                {
                    kind: "service",
                    target: `systemctl --user restart ${SYSTEMD_UNIT}`,
                    summary: "restart the daemon under systemd",
                },
                { kind: "wait", target: "daemon", summary: "wait up to 10 s for the daemon to report ready" },
            );
        }
        return changes;
    }
    const label = layout.label;
    if (noStart) {
        return [
            { kind: "note", target: layout.file, summary: "loads at the next login; it is not loaded or started now" },
        ];
    }
    return [
        {
            kind: "service",
            target: `launchctl bootout gui/<uid>/${label}`,
            summary: "unload the old job if it was loaded",
        },
        { kind: "service", target: `launchctl enable gui/<uid>/${label}`, summary: "enable the job" },
        { kind: "service", target: `launchctl bootstrap gui/<uid> ${layout.file}`, summary: "load and start the job" },
        { kind: "wait", target: "daemon", summary: "wait up to 10 s for the daemon to report ready" },
    ];
}
export async function planUninstall(ctx: CliContext, args: ParsedArgs): Promise<UninstallPlan> {
    const dryRun = booleanFlag(args, "dry-run");
    const platform = servicePreflight(ctx, "uninstall");
    const layout = serviceLayout({ platform, home: ctx.home, env: ctx.env });
    const existing = inspectServiceFile(layout.file);
    if (existing.status === "not-regular" || existing.status === "foreign") {
        throw new ServiceRefusal(existingProblem(existing) ?? `${layout.file} cannot be used`);
    }
    const serviceContext = serviceContextOf(ctx, platform);
    if (existing.status === "absent") {
        return {
            action: "uninstall",
            platform,
            layout,
            filePresent: false,
            changes: [],
            warnings: [],
            managerReachable: true,
            serviceContext,
        };
    }
    const warnings: string[] = [];
    let managerReachable = true;
    let managerProblem: string | undefined;
    if (!dryRun) {
        const { probeServiceManager } = await import("@clawdbuilder/jig-daemon/service");
        const probe = probeServiceManager(serviceContext);
        if (!probe.ok) {
            managerReachable = false;
            managerProblem = probe.message;
            warnings.push(`${probe.message}. Jig will still remove its marked file and warn`);
        }
    }
    const changes: ServiceChange[] = [];
    if (layout.manager === "systemd") {
        if (managerReachable) {
            changes.push({
                kind: "service",
                target: `systemctl --user disable --now ${SYSTEMD_UNIT}`,
                summary: "stop and disable the unit",
            });
        }
        changes.push({ kind: "remove", target: layout.file, summary: "remove Jig's systemd user unit" });
        if (layout.wantsFile !== undefined) {
            changes.push({ kind: "remove", target: layout.wantsFile, summary: "remove its default.target.wants link" });
        }
        if (managerReachable) {
            changes.push(
                { kind: "service", target: "systemctl --user daemon-reload", summary: "reload systemd's user units" },
                {
                    kind: "service",
                    target: `systemctl --user reset-failed ${SYSTEMD_UNIT}`,
                    summary: "forget a failed state",
                },
            );
        }
    } else {
        if (managerReachable) {
            changes.push({
                kind: "service",
                target: `launchctl bootout gui/<uid>/${layout.label}`,
                summary: "unload the job",
            });
        }
        changes.push({ kind: "remove", target: layout.file, summary: "remove Jig's launchd plist" });
    }
    return {
        action: "uninstall",
        platform,
        layout,
        filePresent: true,
        changes,
        warnings,
        managerReachable,
        ...(managerProblem === undefined ? {} : { managerProblem }),
        serviceContext,
    };
}
export const portOf = (args: ParsedArgs): number | null => portFlag(args) ?? null;
