// The OS service manager commands behind `jig daemon install | uninstall`, and the delegation of `start` and `restart`
// to a login service that already exists. Linux uses `systemctl --user`, macOS `launchctl` in the `gui/<uid>` domain.
// Every program is a fixed absolute path, every argument an argv array, every wait bounded and every write through
// `replacePrivateFile`; tests hand in the runner and the readiness wait.
import { spawnSync } from "node:child_process";
import { closeSync, constants, existsSync, fchmodSync, mkdirSync, openSync, realpathSync, unlinkSync } from "node:fs";
import path from "node:path";
import { replacePrivateFile } from "@clawdbuilder/jig-policy";
import { daemonFileStatus, daemonPaths } from "./files.ts";
import type { DaemonState } from "./files.ts";
import { ensureDaemonDir } from "./lock.ts";
import { LAUNCHD_LABEL, SERVICE_LOG_NAME, serviceLayout, SYSTEMD_UNIT } from "./service-files.ts";
import type { ServiceLayout } from "./service-files.ts";

export interface ServiceCommandResult {
    status: number | null;
    stdout: string;
    stderr: string;
    error?: string;
}

export type ServiceRunner = (program: string, args: readonly string[], timeoutMs: number) => ServiceCommandResult;

export const COMMAND_TIMEOUT_MS = 10_000;
export const READY_WAIT_MS = 10_000;
export const READY_POLL_MS = 100;
const BOOTSTRAP_TRIES = 3;
const BOOTSTRAP_PAUSE_MS = 250;

export class ServiceError extends Error {}

export const defaultServiceRunner: ServiceRunner = (program, args, timeoutMs) => {
    const result = spawnSync(program, [...args], {
        encoding: "utf8",
        timeout: timeoutMs,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
    });
    const stderr = typeof result.stderr === "string" ? result.stderr : "";
    const stdout = typeof result.stdout === "string" ? result.stdout : "";
    if (result.error === undefined) return { status: result.status, stdout, stderr };
    const error = (result.error as NodeJS.ErrnoException).code ?? result.error.message;
    return { status: result.status, stdout, stderr, error };
};

export function systemctlProgram(): string {
    return existsSync("/usr/bin/systemctl") ? "/usr/bin/systemctl" : "/bin/systemctl";
}

export interface ServiceContext {
    platform: NodeJS.Platform;
    home: string;
    env: NodeJS.ProcessEnv;
    uid?: number;
    run?: ServiceRunner;
    stateDir: string;
    configDir: string;
    readyWaitMs?: number;
    readyPollMs?: number;
    sleep?: (ms: number) => Promise<void>;
    alive?: (pid: number) => boolean;
}

export interface ServiceInstallOptions extends ServiceContext {
    content: string;
    previous: string | null;
    wasEnabled: boolean;
    noStart: boolean;
}

export interface ServiceInstallResult {
    enabled: boolean;
    started: boolean;
}

export interface ServiceUninstallOptions extends ServiceContext {
    managerReachable?: boolean;
    managerProblem?: string;
}

export interface ServiceUninstallResult {
    removed: boolean;
    warnings: string[];
}

export interface ServiceDelegateOptions extends ServiceContext {
    action: "start" | "restart";
}

export interface ServiceProbeOptions {
    platform: NodeJS.Platform;
    home: string;
    env: NodeJS.ProcessEnv;
    uid?: number;
    run?: ServiceRunner;
}

export type ServiceProbe = { ok: true; manager: "systemd" | "launchd" } | { ok: false; message: string };

function uidOf(options: { uid?: number }): number {
    return options.uid ?? (typeof process.getuid === "function" ? process.getuid() : 0);
}

function runnerOf(options: { run?: ServiceRunner }): ServiceRunner {
    return options.run ?? defaultServiceRunner;
}

function isOk(result: ServiceCommandResult): boolean {
    return result.status === 0 && result.error === undefined;
}

function reasonOf(result: ServiceCommandResult): string {
    if (result.error !== undefined) return result.error;
    const text = (result.stderr || result.stdout || "").trim().split("\n").filter(Boolean).slice(-3).join(" | ");
    return text === "" ? `exit ${result.status ?? "signal"}` : text;
}

function runCommand(options: { run?: ServiceRunner }, program: string, args: readonly string[]): ServiceCommandResult {
    try {
        const result = runnerOf(options)(program, args, COMMAND_TIMEOUT_MS);
        return {
            status: result.status,
            stdout: typeof result.stdout === "string" ? result.stdout : "",
            stderr: typeof result.stderr === "string" ? result.stderr : "",
            ...(result.error === undefined ? {} : { error: result.error }),
        };
    } catch (error) {
        return { status: null, stdout: "", stderr: "", error: (error as Error).message };
    }
}

function layoutOf(options: ServiceContext): ServiceLayout {
    return serviceLayout({ platform: options.platform, home: options.home, env: options.env });
}

function sameFile(a: string, b: string): boolean {
    try {
        return realpathSync(a) === realpathSync(b);
    } catch {
        return path.resolve(a) === path.resolve(b);
    }
}

function parseProperties(stdout: string): Record<string, string> {
    const values: Record<string, string> = {};
    for (const line of stdout.split("\n")) {
        const at = line.indexOf("=");
        if (at > 0) values[line.slice(0, at).trim()] = line.slice(at + 1).trim();
    }
    return values;
}

function pause(sleep: ((ms: number) => Promise<void>) | undefined, ms: number): Promise<void> {
    if (sleep !== undefined) return sleep(ms);
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Probes the user's service manager without changing anything. Linux: `systemctl --user show -p UnitPath` (not
 *  `is-system-running`, which fails when merely degraded). macOS: `launchctl print gui/<uid>`. */
export function probeServiceManager(options: ServiceProbeOptions): ServiceProbe {
    if (options.platform === "linux") {
        const result = runCommand(options, systemctlProgram(), ["--user", "show", "-p", "UnitPath"]);
        if (isOk(result)) return { ok: true, manager: "systemd" };
        return {
            ok: false,
            message: `systemd --user is not reachable (${reasonOf(result)}). It needs a user session (SSH or \`su\` without one, a container, or WSL without \`systemd=true\` has none)`,
        };
    }
    if (options.platform === "darwin") {
        const uid = uidOf(options);
        const result = runCommand(options, "/bin/launchctl", ["print", `gui/${uid}`]);
        if (isOk(result)) return { ok: true, manager: "launchd" };
        return {
            ok: false,
            message: `launchd has no GUI session for uid ${uid} (${reasonOf(result)}). Run this from a logged-in desktop session, not a bare SSH shell`,
        };
    }
    return { ok: false, message: `no service manager is supported on ${options.platform}` };
}

function readinessMessage(options: ServiceContext, ms: number): string {
    if (options.platform === "darwin") {
        const log = path.join(options.stateDir, "daemon", SERVICE_LOG_NAME);
        return `the daemon did not become ready in ${ms / 1000} s; read ${log} and run \`launchctl print gui/${uidOf(options)}/${LAUNCHD_LABEL}\``;
    }
    return `the daemon did not become ready in ${ms / 1000} s; run \`journalctl --user -u ${SYSTEMD_UNIT}\` and read ${daemonPaths(options.stateDir).log}`;
}

export async function waitForServiceReady(options: ServiceContext & { excludePid?: number }): Promise<DaemonState> {
    const waitMs = options.readyWaitMs ?? READY_WAIT_MS;
    const pollMs = options.readyPollMs ?? READY_POLL_MS;
    const deadline = Date.now() + waitMs;
    for (;;) {
        const found = daemonFileStatus(options.stateDir, options.alive);
        if (found.status === "running" && found.state.pid !== options.excludePid) return found.state;
        if (Date.now() >= deadline) throw new ServiceError(readinessMessage(options, waitMs));
        await pause(options.sleep, pollMs);
    }
}

function writeServiceFile(file: string, text: string): void {
    try {
        mkdirSync(path.dirname(file), { recursive: true });
        replacePrivateFile(file, text);
    } catch (error) {
        throw new ServiceError(`could not write ${file}: ${(error as Error).message}`);
    }
}

function removeFile(file: string): boolean {
    try {
        unlinkSync(file);
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw new ServiceError(`could not remove ${file}: ${(error as Error).message}`);
    }
}

function removeFileQuietly(file: string): void {
    try {
        unlinkSync(file);
    } catch {
        // Already gone or not ours to remove; the next systemd operation reports what is wrong.
    }
}

function prepareServiceLog(stateDir: string): string {
    try {
        const dir = ensureDaemonDir(stateDir);
        const log = path.join(dir, SERVICE_LOG_NAME);
        const fd = openSync(
            log,
            constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0),
            0o600,
        );
        try {
            fchmodSync(fd, 0o600);
        } finally {
            closeSync(fd);
        }
        return log;
    } catch (error) {
        throw new ServiceError(`could not prepare the service log: ${(error as Error).message}`);
    }
}

function rollbackFile(layout: ServiceLayout, previous: string | null): void {
    try {
        if (previous === null) removeFile(layout.file);
        else writeServiceFile(layout.file, previous);
    } catch {
        // The original error is more useful than a rollback failure.
    }
}

async function installSystemd(options: ServiceInstallOptions, layout: ServiceLayout): Promise<ServiceInstallResult> {
    const systemctl = systemctlProgram();
    const sys = (...args: string[]): ServiceCommandResult => runCommand(options, systemctl, ["--user", ...args]);
    try {
        ensureDaemonDir(options.stateDir);
    } catch (error) {
        throw new ServiceError(`could not make ${daemonPaths(options.stateDir).dir}: ${(error as Error).message}`);
    }
    writeServiceFile(layout.file, options.content);
    let enabled = false;
    const rollback = (): void => {
        rollbackFile(layout, options.previous);
        if (!options.wasEnabled && enabled && layout.wantsFile !== undefined) removeFileQuietly(layout.wantsFile);
        try {
            sys("daemon-reload");
        } catch {
            // Best effort after a failure.
        }
    };
    try {
        const reload = sys("daemon-reload");
        if (!isOk(reload)) throw new ServiceError(`systemctl --user daemon-reload failed: ${reasonOf(reload)}`);
        const show = sys("show", SYSTEMD_UNIT, "-p", "FragmentPath", "-p", "DropInPaths");
        if (!isOk(show))
            throw new ServiceError(`could not check what systemd reads for ${SYSTEMD_UNIT}: ${reasonOf(show)}`);
        const properties = parseProperties(show.stdout);
        const fragment = properties.FragmentPath ?? "";
        if (fragment === "" || !sameFile(fragment, layout.file)) {
            throw new ServiceError(
                `systemd reads ${fragment || "no unit"} for ${SYSTEMD_UNIT}, not ${layout.file}; check XDG_CONFIG_HOME and the user manager's unit path`,
            );
        }
        const dropins = (properties.DropInPaths ?? "").trim();
        if (dropins !== "") {
            throw new ServiceError(
                `systemd also reads drop-ins for ${SYSTEMD_UNIT}: ${dropins}; review or remove them first`,
            );
        }
        const enable = sys("enable", SYSTEMD_UNIT);
        if (!isOk(enable))
            throw new ServiceError(`systemctl --user enable ${SYSTEMD_UNIT} failed: ${reasonOf(enable)}`);
        enabled = true;
        if (!options.noStart) {
            sys("reset-failed", SYSTEMD_UNIT);
            const restart = sys("restart", SYSTEMD_UNIT);
            if (!isOk(restart))
                throw new ServiceError(`systemctl --user restart ${SYSTEMD_UNIT} failed: ${reasonOf(restart)}`);
            await waitForServiceReady(options);
        }
        return { enabled: true, started: !options.noStart };
    } catch (error) {
        rollback();
        if (error instanceof ServiceError) throw error;
        throw new ServiceError((error as Error).message);
    }
}

async function installLaunchd(options: ServiceInstallOptions, layout: ServiceLayout): Promise<ServiceInstallResult> {
    ensureDaemonDirSafe(options.stateDir);
    prepareServiceLog(options.stateDir);
    writeServiceFile(layout.file, options.content);
    if (options.noStart) return { enabled: false, started: false };
    const uid = uidOf(options);
    const target = `gui/${uid}/${layout.label}`;
    let bootstrapped = false;
    const rollback = (): void => {
        if (bootstrapped) {
            runCommand(options, "/bin/launchctl", ["bootout", target]);
            bootstrapped = false;
        }
        rollbackFile(layout, options.previous);
    };
    try {
        runCommand(options, "/bin/launchctl", ["bootout", target]);
        const enable = runCommand(options, "/bin/launchctl", ["enable", target]);
        if (!isOk(enable)) throw new ServiceError(`launchctl enable ${target} failed: ${reasonOf(enable)}`);
        let last: ServiceCommandResult | undefined;
        for (let attempt = 0; attempt < BOOTSTRAP_TRIES; attempt++) {
            last = runCommand(options, "/bin/launchctl", ["bootstrap", `gui/${uid}`, layout.file]);
            if (isOk(last)) {
                bootstrapped = true;
                break;
            }
            if (attempt + 1 < BOOTSTRAP_TRIES) await pause(options.sleep, BOOTSTRAP_PAUSE_MS);
        }
        if (!bootstrapped) {
            throw new ServiceError(
                `launchctl bootstrap gui/${uid} ${layout.file} failed: ${last === undefined ? "no attempt" : reasonOf(last)}`,
            );
        }
        await waitForServiceReady(options);
        return { enabled: true, started: true };
    } catch (error) {
        rollback();
        if (error instanceof ServiceError) throw error;
        throw new ServiceError((error as Error).message);
    }
}

function ensureDaemonDirSafe(stateDir: string): void {
    try {
        ensureDaemonDir(stateDir);
    } catch (error) {
        throw new ServiceError(`could not make ${daemonPaths(stateDir).dir}: ${(error as Error).message}`);
    }
}

export async function installService(options: ServiceInstallOptions): Promise<ServiceInstallResult> {
    const layout = layoutOf(options);
    return layout.manager === "launchd" ? installLaunchd(options, layout) : installSystemd(options, layout);
}

export async function uninstallService(options: ServiceUninstallOptions): Promise<ServiceUninstallResult> {
    const layout = layoutOf(options);
    const reachable = options.managerReachable ?? true;
    const warnings: string[] = [];
    if (!reachable) {
        const why =
            options.managerProblem === undefined || options.managerProblem === "" ? "" : `: ${options.managerProblem}`;
        warnings.push(`the service manager could not be reached${why}; removed the Jig-marked file only`);
    }
    if (layout.manager === "systemd") {
        const systemctl = systemctlProgram();
        const sys = (...args: string[]): ServiceCommandResult => runCommand(options, systemctl, ["--user", ...args]);
        if (reachable) sys("disable", "--now", SYSTEMD_UNIT);
        let removed = false;
        try {
            removed = removeFile(layout.file);
        } catch (error) {
            if (error instanceof ServiceError) throw error;
        }
        if (layout.wantsFile !== undefined) removeFileQuietly(layout.wantsFile);
        if (reachable) {
            const reload = sys("daemon-reload");
            if (!isOk(reload)) warnings.push(`systemctl --user daemon-reload failed: ${reasonOf(reload)}`);
            sys("reset-failed", SYSTEMD_UNIT);
        }
        return { removed, warnings };
    }
    const uid = uidOf(options);
    const target = `gui/${uid}/${LAUNCHD_LABEL}`;
    if (reachable) runCommand(options, "/bin/launchctl", ["bootout", target]);
    let removed = false;
    try {
        removed = removeFile(layout.file);
    } catch (error) {
        if (error instanceof ServiceError) throw error;
    }
    return { removed, warnings };
}

export async function delegateService(options: ServiceDelegateOptions): Promise<DaemonState> {
    const layout = layoutOf(options);
    const uid = uidOf(options);
    const before = daemonFileStatus(options.stateDir, options.alive);
    const excludePid = options.action === "restart" && before.status === "running" ? before.state.pid : undefined;
    if (layout.manager === "systemd") {
        const systemctl = systemctlProgram();
        const sys = (...args: string[]): ServiceCommandResult => runCommand(options, systemctl, ["--user", ...args]);
        sys("reset-failed", SYSTEMD_UNIT);
        const result = sys(options.action, SYSTEMD_UNIT);
        if (!isOk(result)) {
            throw new ServiceError(`systemctl --user ${options.action} ${SYSTEMD_UNIT} failed: ${reasonOf(result)}`);
        }
    } else {
        const target = `gui/${uid}/${layout.label}`;
        const loaded = runCommand(options, "/bin/launchctl", ["print", target]);
        if (isOk(loaded)) {
            const kick = runCommand(options, "/bin/launchctl", [
                "kickstart",
                ...(options.action === "restart" ? ["-k"] : []),
                target,
            ]);
            if (!isOk(kick)) throw new ServiceError(`launchctl kickstart ${target} failed: ${reasonOf(kick)}`);
        } else {
            const boot = runCommand(options, "/bin/launchctl", ["bootstrap", `gui/${uid}`, layout.file]);
            if (!isOk(boot))
                throw new ServiceError(`launchctl bootstrap gui/${uid} ${layout.file} failed: ${reasonOf(boot)}`);
        }
    }
    return await waitForServiceReady({ ...options, ...(excludePid === undefined ? {} : { excludePid }) });
}
