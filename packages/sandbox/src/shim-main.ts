// OpenCode shell shim entrypoint (`jig-sandbox-shim.mjs`): invoked by `<opencodeDir>/jig-sh` with `-c <command>`.
// Imports ONLY the pure sandbox core (never `proxy.ts`, never `node:http`/`net`). Reads and deletes `JIG_SANDBOX_SPEC`
// from the environment, wraps the command via `bwrap` or `sandbox-exec` with zero quoting, waits for exit, runs the
// post-exit workspace guard audit (catching OpenCode background shells too!), and exits with the child's status.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { constants as osConstants, homedir } from "node:os";
import {
    configDir as defaultConfigDir,
    configFile,
    loadPolicyConfig,
    stateDir as defaultStateDir,
} from "@clawdbuilder/jig-policy";
import { auditWorkspaceGuards, formatAuditReport } from "./audit.ts";
import { scrubSandboxEnv } from "./env.ts";
import { buildLinuxBwrapArgs, bwrapSetupFailed, effectiveNetworkMode } from "./linux.ts";
import { buildMacosSandboxArgs } from "./macos.ts";
import { canonicalPath, computeSandboxRules, detectWsl } from "./paths.ts";
import { probeSandbox } from "./probe.ts";
import { defaultInnerShell } from "./provider.ts";
import { SHIM_SPEC_ENV } from "./types.ts";
import type { SandboxShimSpec } from "./types.ts";

function parseCommand(argv: readonly string[]): string | undefined {
    const idx = argv.indexOf("-c");
    if (idx < 0 || idx + 1 >= argv.length) return undefined;
    return argv[idx + 1];
}

function fail(message: string, code = 126): never {
    process.stderr.write(`jig-sandbox: ${message}\n`);
    process.exit(code);
}

async function main(): Promise<void> {
    const rawSpec = process.env[SHIM_SPEC_ENV];
    // Always remove the spec env var immediately so the sandboxed child never sees it.
    delete process.env[SHIM_SPEC_ENV];
    if (rawSpec === undefined || rawSpec === "") {
        fail("refused: missing JIG_SANDBOX_SPEC (shell must be invoked through Jig's plugin)");
    }

    let spec: SandboxShimSpec;
    try {
        spec = JSON.parse(rawSpec) as SandboxShimSpec;
    } catch {
        fail("refused: unreadable JIG_SANDBOX_SPEC");
    }

    const command = parseCommand(process.argv.slice(2));
    if (command === undefined) {
        fail("refused: expected POSIX `-c <command>` invocation");
    }
    if (command.includes("\0")) {
        fail("refused: command contains NUL byte");
    }

    const env = { ...process.env };
    const home = env.HOME || homedir();
    const platform = process.platform;
    const wsl = detectWsl(platform);
    const cfgDir = spec.configDir ?? defaultConfigDir(env);
    const stDir = spec.stateDir ?? defaultStateDir(env);
    const config = loadPolicyConfig({ file: configFile(cfgDir) });

    if (config.problems.length > 0) {
        fail("refused: jig.json has configuration problems — run `jig doctor`");
    }
    if (!config.sandbox.enabled) {
        fail("refused: shim invoked while sandbox.enabled is false");
    }

    const probe = await probeSandbox({ env, home, platform, wsl, programs: config.sandbox.programs });
    if (!probe.ok || probe.program === undefined) {
        fail(`${probe.reason ?? "OS sandbox unavailable"}${probe.fix === undefined ? "" : `. ${probe.fix}`}`);
    }

    const cwd = canonicalPath(process.cwd());
    const rules = computeSandboxRules({
        sessionRoot: spec.sessionRoot,
        cwd,
        home,
        env,
        config,
        configDir: cfgDir,
        stateDir: stDir,
        sessionTmp: spec.sessionTmp,
        extraProtectedPaths: spec.extraProtectedPaths,
        forbiddenRootContains: spec.forbiddenRootContains,
        roleReadOnly: spec.roleReadOnly,
        platform,
        wsl,
        neededReadPaths: [spec.nodePath ?? process.execPath],
    });
    if (rules.rootProblems.length > 0) {
        fail(`refused: ${rules.rootProblems.join("; ")}`);
    }

    // Stateless pre-command sweep before launching the child.
    auditWorkspaceGuards(rules, stDir);

    const mode = effectiveNetworkMode(config.sandbox.network.mode);
    const innerTmpDir = platform === "linux" ? "/tmp" : spec.sessionTmp;
    const extraSet: Record<string, string> = {};
    if (platform === "darwin" && mode === "filtered" && spec.proxyPort !== undefined) {
        const proxyUrl = `http://127.0.0.1:${spec.proxyPort}`;
        extraSet.HTTP_PROXY = proxyUrl;
        extraSet.HTTPS_PROXY = proxyUrl;
        extraSet.http_proxy = proxyUrl;
        extraSet.https_proxy = proxyUrl;
        extraSet.NO_PROXY = "";
        extraSet.no_proxy = "";
        extraSet.NODE_USE_ENV_PROXY = "1";
    }
    const scrubbed = scrubSandboxEnv(env, {
        config,
        secretPaths: rules.allSecrets,
        innerTmpDir,
        extraSet,
    });
    const innerShell = defaultInnerShell(spec.innerShell);
    const spawnCwd = existsSync(cwd) ? cwd : spec.sessionRoot;

    const useJsonStatus = probe.backend === "bwrap";
    const args = useJsonStatus
        ? buildLinuxBwrapArgs({
              rules,
              scrubbed,
              mode,
              command,
              innerShell,
              cwd: spawnCwd,
              supportsDisableUserns: probe.supportsDisableUserns === true,
              jsonStatusFd: 3,
              ...(spec.proxySocket === undefined ? {} : { proxySocket: spec.proxySocket }),
              nodePath: spec.nodePath ?? process.execPath,
          })
        : buildMacosSandboxArgs({
              rules,
              mode,
              command,
              innerShell,
              ...(spec.proxyPort === undefined ? {} : { proxyPort: spec.proxyPort }),
          });

    const child = spawn(probe.program, args, {
        cwd: spawnCwd,
        env: scrubbed.env,
        stdio: useJsonStatus ? ["inherit", "inherit", "inherit", "pipe"] : "inherit",
    });

    let statusRaw = "";
    if (useJsonStatus && child.stdio[3] !== undefined && child.stdio[3] !== null) {
        child.stdio[3].on("data", (chunk: Buffer) => {
            statusRaw += chunk.toString("utf8");
        });
    }

    const forward = (sig: NodeJS.Signals): void => {
        try {
            child.kill(sig);
        } catch {
            // Already gone.
        }
    };
    process.on("SIGINT", () => forward("SIGINT"));
    process.on("SIGTERM", () => forward("SIGTERM"));

    await new Promise<void>((resolve) => {
        child.once("error", (err) => {
            process.stderr.write(`jig-sandbox: failed to start ${probe.program}: ${err.message}\n`);
            process.exitCode = 126;
            resolve();
        });
        child.once("close", (code, sig) => {
            const report = auditWorkspaceGuards(rules, stDir);
            const note = formatAuditReport(report);
            if (note !== "") process.stderr.write(`${note}\n`);

            if (useJsonStatus && bwrapSetupFailed(statusRaw, sig)) {
                process.stderr.write("jig-sandbox: bubblewrap failed before starting the command\n");
                process.exitCode = 126;
                resolve();
                return;
            }
            if (sig !== null) {
                // A shell reports a command killed by a signal as 128 + its number.
                process.exitCode = 128 + (osConstants.signals[sig] ?? 0);
            } else {
                process.exitCode = code ?? 1;
            }
            resolve();
        });
    });
}

main().catch((error: unknown) => {
    process.stderr.write(`jig-sandbox: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(126);
});
