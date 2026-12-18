// `jig daemon install` and `uninstall`: plan, show the whole rendered service file, confirm like `jig setup`, then hand
// the write and manager calls to the daemon package. Also decides whether `jig daemon start | restart` delegates to an
// installed login service.
import { realpathSync } from "node:fs";
import path from "node:path";
import { booleanFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import type { CliContext } from "../context.ts";
import {
    planInstall,
    planUninstall,
    portOf,
    runtimePlatform,
    serviceContextOf,
    ServiceRefusal,
} from "../daemon-service-plan.ts";
import type { InstallPlan, ServiceChange, UninstallPlan } from "../daemon-service-plan.ts";
import { messageOf } from "../errors.ts";
import { literal, printableText, say, warn, writeJson } from "../output.ts";
import { serviceLayout, inspectServiceFile, supportedServicePlatform } from "@clawdbuilder/jig-daemon/service-files";
import { logTail } from "./daemon-start.ts";

export interface ServiceResult {
    schema: 1;
    action: "install" | "uninstall";
    dryRun: boolean;
    applied: boolean;
    manager: "systemd" | "launchd";
    file: string;
    changes: ServiceChange[];
    warnings: string[];
    rendered?: string;
    env?: Record<string, string>;
    droppedPath?: Array<{ entry: string; reason: string }>;
    manualDaemon?: { pid: number; origin: string; port: number; configDir: string };
    error?: string;
}

type Plan = InstallPlan | UninstallPlan;

function writeResult(ctx: CliContext, args: ParsedArgs, result: ServiceResult, line?: string): number {
    if (booleanFlag(args, "json")) {
        writeJson(ctx.io, result);
    } else if (line !== undefined) {
        say(ctx.io, line);
    }
    return result.error === undefined ? 0 : 1;
}

function refusal(ctx: CliContext, args: ParsedArgs, action: "install" | "uninstall", message: string): number {
    if (booleanFlag(args, "json")) {
        writeJson(ctx.io, { schema: 1, action, ok: false, error: message });
    } else {
        warn(ctx.io, `error: ${message}`);
    }
    return 1;
}

function showPlan(ctx: CliContext, plan: Plan, toStderr: boolean): void {
    const show = (line: string, title = false): void => {
        if (toStderr) warn(ctx.io, line);
        else say(ctx.io, line, title ? "title" : undefined);
    };
    show(
        plan.action === "install"
            ? `Planned changes for the Jig daemon service (${plan.layout.manager}):`
            : `Planned removal of the Jig daemon service (${plan.layout.manager}):`,
        true,
    );
    for (const change of plan.changes) {
        show(`  ${change.kind}  ${change.target}`);
        show(`      ${change.summary}`);
    }
    if (plan.action === "install") {
        show("");
        show(`The service file ${plan.layout.file}:`, true);
        for (const line of plan.content.split("\n")) {
            if (toStderr) ctx.io.stderr(`${printableText(line)}\n`);
            else literal(ctx.io, line);
        }
        if (plan.droppedPath.length > 0) {
            show("");
            show(`PATH entries left out (${plan.droppedPath.length}):`);
            for (const one of plan.droppedPath) show(`  ${one.entry} (${one.reason})`);
        }
        if (plan.manualDaemon !== undefined) {
            const differs =
                plan.manualDaemon.configDir === ctx.configDir ? "" : ` (it reads ${plan.manualDaemon.configDir})`;
            show("");
            show(
                `A manual daemon runs (pid ${plan.manualDaemon.pid}, ${plan.manualDaemon.origin})${differs}; install stops it over its socket, so open workbench pages and port ${plan.manualDaemon.port} may change.`,
            );
        }
    }
    if (plan.warnings.length > 0) {
        show("");
        for (const warning of plan.warnings) show(`warning: ${warning}`);
    }
}

function baseResult(plan: Plan, applied: boolean, dryRun: boolean): ServiceResult {
    return {
        schema: 1,
        action: plan.action,
        dryRun,
        applied,
        manager: plan.layout.manager,
        file: plan.layout.file,
        changes: plan.changes,
        warnings: [...plan.warnings],
        ...(plan.action === "install"
            ? {
                  rendered: plan.content,
                  env: plan.env,
                  droppedPath: plan.droppedPath,
                  ...(plan.manualDaemon === undefined ? {} : { manualDaemon: plan.manualDaemon }),
              }
            : {}),
    };
}

async function stopManualDaemon(ctx: CliContext, info: { pid: number }): Promise<void> {
    const client = await import("@clawdbuilder/jig-daemon/client");
    try {
        const daemon = await client.connectDaemon(ctx.stateDir, { timeoutMs: 2000 });
        await daemon.stop();
        if (!(await client.waitForExit(info.pid, 10_000, ctx.service?.alive))) {
            throw new Error(`it did not stop within 10 s`);
        }
    } catch (error) {
        throw new ServiceRefusal(
            `could not stop the running Jig daemon (pid ${info.pid}): ${messageOf(error)}; run \`jig-v2 daemon stop --force\` and try again`,
        );
    }
}

async function applyInstall(ctx: CliContext, args: ParsedArgs, plan: InstallPlan): Promise<number> {
    const yes = booleanFlag(args, "yes");
    const json = booleanFlag(args, "json");
    const showing = !json || (!yes && ctx.io.isTty);
    if (showing) showPlan(ctx, plan, json);
    if (!yes) {
        if (!ctx.io.isTty) {
            warn(ctx.io, "jig: there is no terminal to ask at, so nothing was changed.");
            warn(ctx.io, "Pass --yes to apply without prompting, or --dry-run to inspect.");
            return 2;
        }
        if (!(await ctx.io.confirm("Install the Jig daemon service?"))) {
            writeResult(ctx, args, baseResult(plan, false, false), "Nothing was changed.");
            return 1;
        }
    }
    try {
        if (plan.manualDaemon !== undefined) await stopManualDaemon(ctx, plan.manualDaemon);
        const { installService } = await import("@clawdbuilder/jig-daemon/service");
        await installService({
            ...plan.serviceContext,
            content: plan.content,
            previous: plan.previous,
            wasEnabled: plan.wasEnabled,
            noStart: booleanFlag(args, "no-start"),
        });
    } catch (error) {
        const message = messageOf(error);
        const tail = logTail(ctx.stateDir);
        const detailed = tail === "" ? message : `${message}\nThe end of the daemon's log:\n${tail}`;
        if (json) {
            writeJson(ctx.io, { ...baseResult(plan, false, false), error: detailed });
        } else {
            warn(ctx.io, `error: ${detailed}`);
        }
        return 1;
    }
    const noStart = booleanFlag(args, "no-start");
    const line =
        plan.layout.manager === "systemd"
            ? noStart
                ? `Installed and enabled Jig's systemd user unit at ${plan.layout.file}; it starts at the next login. A running daemon keeps the old command until \`jig-v2 daemon restart\`.`
                : `Installed the Jig daemon systemd user unit at ${plan.layout.file} (enabled and running). \`jig-v2 daemon start\` and \`restart\` now delegate to systemd --user; \`jig-v2 daemon stop\` still stops it over its socket.`
            : noStart
              ? `Installed Jig's launchd plist at ${plan.layout.file}; launchd loads it at the next login.`
              : `Installed and loaded the Jig daemon launchd plist at ${plan.layout.file}. \`jig-v2 daemon start\` and \`restart\` now delegate to launchd; \`jig-v2 daemon stop\` still stops it over its socket.`;
    return writeResult(ctx, args, baseResult(plan, true, false), line);
}

async function applyUninstall(ctx: CliContext, args: ParsedArgs, plan: UninstallPlan): Promise<number> {
    const json = booleanFlag(args, "json");
    const yes = booleanFlag(args, "yes");
    if (!plan.filePresent) {
        return writeResult(
            ctx,
            args,
            baseResult(plan, false, false),
            `Nothing to remove: no Jig service file at ${plan.layout.file}.`,
        );
    }
    const showing = !json || (!yes && ctx.io.isTty);
    if (showing) showPlan(ctx, plan, json);
    if (!yes) {
        if (!ctx.io.isTty) {
            warn(ctx.io, "jig: there is no terminal to ask at, so nothing was changed.");
            warn(ctx.io, "Pass --yes to apply without prompting, or --dry-run to inspect.");
            return 2;
        }
        if (!(await ctx.io.confirm("Remove the Jig daemon service?"))) {
            writeResult(ctx, args, baseResult(plan, false, false), "Nothing was changed.");
            return 1;
        }
    }
    try {
        const { uninstallService } = await import("@clawdbuilder/jig-daemon/service");
        const result = await uninstallService({
            ...plan.serviceContext,
            managerReachable: plan.managerReachable,
            ...(plan.managerProblem === undefined ? {} : { managerProblem: plan.managerProblem }),
        });
        const resultPlan = baseResult(plan, result.removed, false);
        for (const warning of result.warnings) {
            if (!resultPlan.warnings.includes(warning)) resultPlan.warnings.push(warning);
        }
        for (const warning of resultPlan.warnings.slice(plan.warnings.length)) warn(ctx.io, `warning: ${warning}`);
        return writeResult(
            ctx,
            args,
            resultPlan,
            `Removed the Jig daemon service (${plan.layout.manager}) at ${plan.layout.file}.`,
        );
    } catch (error) {
        const message = messageOf(error);
        if (json) writeJson(ctx.io, { ...baseResult(plan, false, false), error: message });
        else warn(ctx.io, `error: ${message}`);
        return 1;
    }
}

export async function daemonServiceCommand(
    ctx: CliContext,
    args: ParsedArgs,
    action: "install" | "uninstall",
): Promise<number> {
    const dryRun = booleanFlag(args, "dry-run");
    const json = booleanFlag(args, "json");
    let plan: Plan;
    try {
        plan = action === "install" ? await planInstall(ctx, args) : await planUninstall(ctx, args);
    } catch (error) {
        if (error instanceof ServiceRefusal) return refusal(ctx, args, action, error.message);
        throw error;
    }
    if (dryRun) {
        const showing = !json;
        if (showing) showPlan(ctx, plan, false);
        return writeResult(ctx, args, baseResult(plan, false, true), "Dry run: nothing was changed.");
    }
    return plan.action === "install" ? applyInstall(ctx, args, plan) : applyUninstall(ctx, args, plan as UninstallPlan);
}

export type ServiceLifecycle =
    | { outcome: "none" }
    | { outcome: "fallback"; note: string }
    | { outcome: "refused"; message: string }
    | { outcome: "done"; code: number };

/** Whether `jig daemon start | restart` should call the service manager instead of forking a daemon of its own. */
export async function serviceLifecycle(
    ctx: CliContext,
    args: ParsedArgs,
    action: "start" | "restart",
): Promise<ServiceLifecycle> {
    const platform = runtimePlatform(ctx);
    if (!supportedServicePlatform(platform)) return { outcome: "none" };
    const layout = serviceLayout({ platform, home: ctx.home, env: ctx.env });
    const existing = inspectServiceFile(layout.file);
    if (existing.status !== "marked") return { outcome: "none" };
    const meta = existing.metadata;
    if (meta === undefined) {
        return {
            outcome: "refused",
            message: `the Jig service file at ${layout.file} could not be read; run \`jig-v2 daemon install\``,
        };
    }
    if (meta.configDir !== ctx.configDir || meta.stateDir !== ctx.stateDir) {
        return {
            outcome: "fallback",
            note: `the installed Jig service is for config ${meta.configDir}, state ${meta.stateDir}; this command runs a manual daemon instead`,
        };
    }
    const port = portOf(args);
    if (port !== null) {
        return {
            outcome: "refused",
            message: `the installed Jig service fixes the port; run \`jig-v2 daemon install --port ${port}\` to change it`,
        };
    }
    const raw = ctx.cliEntry ?? process.argv[1];
    let current: string | undefined;
    if (raw !== undefined) {
        try {
            current = realpathSync(raw);
        } catch {
            current = path.resolve(raw);
        }
    }
    if (current !== undefined && meta.entry !== current) {
        return {
            outcome: "refused",
            message: `the installed Jig service runs ${meta.entry}, not ${current}; run \`jig-v2 daemon install\``,
        };
    }
    const serviceContext = serviceContextOf(ctx, platform);
    const { probeServiceManager, delegateService } = await import("@clawdbuilder/jig-daemon/service");
    const probe = probeServiceManager(serviceContext);
    if (!probe.ok) return { outcome: "refused", message: probe.message };
    try {
        const state = await delegateService({ ...serviceContext, action });
        if (booleanFlag(args, "json")) {
            writeJson(ctx.io, { schema: 1, started: true, pid: state.pid, origin: state.origin, port: state.port });
        } else {
            say(
                ctx.io,
                `Jig daemon ${action === "restart" ? "restarted" : "started"} (pid ${state.pid}): the workbench is at ${state.origin}`,
            );
            say(ctx.io, "Run `jig-v2 ui` to open it, and `jig-v2 daemon stop` to stop it.");
        }
        return { outcome: "done", code: 0 };
    } catch (error) {
        return { outcome: "refused", message: messageOf(error) };
    }
}
