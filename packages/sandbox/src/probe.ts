// Probing the host OS sandbox: resolves `bwrap` (Linux) or `sandbox-exec` (macOS) from a non-writable system path,
// runs a smoke command with the full flag set, and on WSL2 asserts that Windows `.exe` interop is actually blocked.
import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { programProblem } from "@clawdbuilder/jig-policy";
import type { SandboxPolicyConfig } from "@clawdbuilder/jig-policy";
import { detectWsl } from "./paths.ts";
import type { SandboxProbe } from "./types.ts";

const PROBE_TIMEOUT_MS = 5_000;
const VERSION_RE = /(\d+)\.(\d+)\.(\d+)/;
const SYSTEM_DIRS = ["/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"];
const WSL_TEST_EXE = "/mnt/c/Windows/System32/cmd.exe";

export interface ProbeOptions {
    env?: NodeJS.ProcessEnv;
    home?: string;
    platform?: NodeJS.Platform;
    wsl?: boolean;
    programs?: SandboxPolicyConfig["programs"];
}

function isExecutable(file: string): boolean {
    try {
        accessSync(file, constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

/** Resolves a sandbox binary from config or safe system PATH entries, refusing home or world-writable directories. */
export function resolveSandboxProgram(
    name: string,
    configured: string | undefined,
    env: NodeJS.ProcessEnv,
    home: string,
): { file?: string; error?: string } {
    if (configured !== undefined && configured !== "") {
        const problem = programProblem(configured, home);
        if (problem !== undefined) return { error: `configured ${name} (${configured}): ${problem}` };
        try {
            const real = realpathSync(configured);
            const realProblem = programProblem(real, home);
            if (realProblem !== undefined) return { error: `configured ${name} resolves to ${real}: ${realProblem}` };
            if (!isExecutable(real)) return { error: `configured ${name} (${configured}) is not executable` };
            return { file: real };
        } catch {
            return { error: `configured ${name} (${configured}) was not found` };
        }
    }
    const pathEntries = (env.PATH ?? "")
        .split(path.delimiter)
        .filter((entry) => path.isAbsolute(entry) && programProblem(path.join(entry, name), home) === undefined);
    const search = [...new Set([...pathEntries, ...SYSTEM_DIRS])];
    for (const dir of search) {
        const candidate = path.join(dir, name);
        if (!existsSync(candidate)) continue;
        try {
            const real = realpathSync(candidate);
            if (programProblem(real, home) !== undefined) continue;
            if (isExecutable(real)) return { file: real };
        } catch {
            // Try next entry.
        }
    }
    return {};
}

interface ExecResult {
    code: number | null;
    stdout: string;
    stderr: string;
    error?: string;
}

function runQuick(file: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<ExecResult> {
    return new Promise((resolve) => {
        const child = execFile(
            file,
            [...args],
            { env, timeout: PROBE_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: 64 * 1024 },
            (error, stdout, stderr) => {
                if (error === null) {
                    resolve({ code: 0, stdout: String(stdout), stderr: String(stderr) });
                    return;
                }
                const err = error as NodeJS.ErrnoException & { code?: number | string };
                const code = typeof err.code === "number" ? err.code : null;
                resolve({ code, stdout: String(stdout), stderr: String(stderr), error: err.message });
            },
        );
        child.stdin?.end();
    });
}

/** True when a bubblewrap version string is >= 0.8.0 (where `--disable-userns` is supported). */
export function supportsDisableUserns(version: string | undefined): boolean {
    if (version === undefined) return false;
    const match = VERSION_RE.exec(version);
    if (match === null) return false;
    const major = Number(match[1]);
    const minor = Number(match[2]);
    return major > 0 || minor >= 8;
}

function classifyLinuxError(stderr: string, fallback: string): { reason: string; fix: string } {
    const text = `${stderr}\n${fallback}`.trim();
    if (/uid map|user namespace|permission denied|operation not permitted/i.test(text)) {
        return {
            reason: `bubblewrap cannot create a user namespace (${text.split("\n")[0] ?? "permission denied"})`,
            fix: "Add an AppArmor profile permitting /usr/bin/bwrap unprivileged userns (Ubuntu 24.04+: /etc/apparmor.d/bwrap), or set sandbox.enabled: false in jig.json",
        };
    }
    return {
        reason: `bubblewrap smoke check failed: ${text.split("\n")[0] ?? "unknown error"}`,
        fix: "Check `bwrap --version` and unprivileged user namespace support, or set sandbox.enabled: false in jig.json",
    };
}

async function probeLinux(
    env: NodeJS.ProcessEnv,
    home: string,
    wsl: boolean,
    configured?: string,
): Promise<SandboxProbe> {
    const found = resolveSandboxProgram("bwrap", configured, env, home);
    if (found.file === undefined) {
        return {
            ok: false,
            backend: "none",
            wsl,
            reason: found.error ?? "bubblewrap (bwrap) is not installed in a trusted system folder",
            fix: "Install bubblewrap (e.g. `sudo apt install bubblewrap`), or set sandbox.enabled: false in jig.json",
        };
    }
    const ver = await runQuick(found.file, ["--version"], env);
    const version = VERSION_RE.exec(`${ver.stdout} ${ver.stderr}`)?.[0];
    const disableUserns = supportsDisableUserns(version);

    const baseFlags = [
        "--unshare-user",
        ...(disableUserns ? ["--disable-userns"] : []),
        "--cap-drop",
        "ALL",
        "--unshare-pid",
        "--unshare-ipc",
        "--unshare-uts",
        "--unshare-net",
        "--die-with-parent",
        "--new-session",
        "--ro-bind",
        "/",
        "/",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--tmpfs",
        "/run",
        "--tmpfs",
        "/tmp",
        "--unsetenv",
        "WSL_INTEROP",
        "--chdir",
        "/",
    ];
    const smoke = await runQuick(found.file, [...baseFlags, "--", "/bin/sh", "-c", "true"], env);
    if (smoke.code !== 0) {
        const classified = classifyLinuxError(smoke.stderr, smoke.error ?? "");
        return {
            ok: false,
            backend: "bwrap",
            ...(version === undefined ? {} : { version }),
            program: found.file,
            supportsDisableUserns: disableUserns,
            wsl,
            ...classified,
        };
    }

    if (wsl && existsSync(WSL_TEST_EXE)) {
        // Assert WSL interop cannot escape to Windows from inside the sandbox.
        const interop = await runQuick(
            found.file,
            [...baseFlags, "--", "/bin/sh", "-c", `"${WSL_TEST_EXE}" /c echo ESCAPED`],
            env,
        );
        if (interop.code === 0 || interop.stdout.includes("ESCAPED")) {
            return {
                ok: false,
                backend: "bwrap",
                ...(version === undefined ? {} : { version }),
                program: found.file,
                supportsDisableUserns: disableUserns,
                wsl: true,
                wslInteropBlocked: false,
                reason: "WSL interop escaped the sandbox (cmd.exe ran inside bwrap)",
                fix: "Disable WSL binfmt interop or update WSL2 so `--tmpfs /run` blocks /run/WSL/*_interop",
            };
        }
    }

    return {
        ok: true,
        backend: "bwrap",
        ...(version === undefined ? {} : { version }),
        program: found.file,
        supportsDisableUserns: disableUserns,
        wsl,
        ...(wsl ? { wslInteropBlocked: true } : {}),
    };
}

async function probeMacos(env: NodeJS.ProcessEnv, home: string, configured?: string): Promise<SandboxProbe> {
    const found = resolveSandboxProgram("sandbox-exec", configured ?? "/usr/bin/sandbox-exec", env, home);
    if (found.file === undefined) {
        return {
            ok: false,
            backend: "none",
            reason: found.error ?? "/usr/bin/sandbox-exec was not found",
            fix: "Ensure macOS Seatbelt (`/usr/bin/sandbox-exec`) is available, or set sandbox.enabled: false in jig.json",
        };
    }
    const profile = "(version 1)(deny default)(allow process-exec)(allow file-read*)";
    const smoke = await runQuick(found.file, ["-p", profile, "--", "/usr/bin/true"], env);
    if (smoke.code !== 0) {
        return {
            ok: false,
            backend: "seatbelt",
            program: found.file,
            reason: `sandbox-exec smoke check failed: ${smoke.stderr.trim() || smoke.error || "unknown error"}`,
            fix: "Check macOS sandbox-exec permissions, or set sandbox.enabled: false in jig.json",
        };
    }
    return { ok: true, backend: "seatbelt", program: found.file };
}

/** Probes whether the host OS sandbox is installed and functional. Never throws. */
export async function probeSandbox(options: ProbeOptions = {}): Promise<SandboxProbe> {
    const env = options.env ?? process.env;
    const home = options.home ?? (env.HOME || homedir());
    const platform = options.platform ?? process.platform;
    if (platform === "linux") {
        const wsl = options.wsl ?? detectWsl(platform);
        return probeLinux(env, home, wsl, options.programs?.bwrap);
    }
    if (platform === "darwin") {
        return probeMacos(env, home, options.programs?.sandboxExec);
    }
    return {
        ok: false,
        backend: "none",
        reason: `OS sandbox is not supported on platform "${platform}" yet`,
        fix: "Set sandbox.enabled: false in jig.json on unsupported platforms",
    };
}
