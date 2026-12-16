// What is wrong with Jig's setup in Codex, and what to do about each thing. It reads and changes nothing.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { configFile, describeProblem, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type { AgentDoctorContext, DoctorLine } from "@clawdbuilder/jig-protocol";
import { effectiveNetworkMode, probeSandbox } from "@clawdbuilder/jig-sandbox/pure";
import type { ProbeOptions, SandboxProbe } from "@clawdbuilder/jig-sandbox/pure";
import { readTextIfAny } from "./files.ts";
import { findCodex, meetsMinimum, MINIMUM_CODEX } from "./install.ts";
import type { CodexFinding, CodexProgramRunner } from "./install.ts";
import { CODEX_CONFIG_FILE } from "./setup.ts";
import { CODEX_SKILL_MARKER } from "./skills.ts";
import { inspectCodexConfig } from "./toml.ts";

const SETUP = "Run `jig setup codex`";
const SKILLS_FIX = "Run `jig skills sync --agent codex`";

/** Said whenever Codex is there: no hooks mean no Claude-style per-call file or shell checks. */
export const CODEX_NO_HOOKS_INFO =
    "Codex has no Jig PreToolUse/PostToolUse hooks: `jig run codex` confines it in Jig's outer OS sandbox with the host MCP gateway and LLM credential proxy, but there is no file or shell ask approval, no shell git rules and no shell git push hold (no Claude-style hook parity; the MCP gateway still enforces its own holds)";

/** Checks whether the OS sandbox works here. A test gives its own. */
export type SandboxProber = (options: ProbeOptions) => Promise<SandboxProbe>;

function configLines(jig: LoadedPolicyConfig): DoctorLine[] {
    const label = "Jig configuration";
    if (jig.problems.length > 0) {
        return jig.problems.map((problem) => ({
            status: "error",
            label,
            detail: describeProblem(problem),
            fix: `Fix ${problem.source}. Until then only reads go on`,
        }));
    }
    if (!jig.exists) {
        const detail = `there is no ${jig.configFile}, so the defaults apply`;
        return [{ status: "warn", label, detail, fix: SETUP }];
    }
    const extended = jig.files.length > 1 ? ` and ${jig.files.length - 1} extended file(s)` : "";
    return [{ status: "ok", label, detail: `${jig.configFile}${extended}` }];
}

function installLine({ program, folder, version, configDir }: CodexFinding): DoctorLine {
    const label = "Codex";
    if (!program && !folder) {
        return { status: "error", label, detail: "not found on this machine", fix: "Install Codex" };
    }
    const check = `Check that \`codex --version\` shows ${MINIMUM_CODEX} or newer`;
    if (!program) {
        const detail = `${configDir} is there, but the codex program did not answer`;
        return { status: "warn", label, detail, fix: check };
    }
    if (version === undefined) {
        return { status: "warn", label, detail: "its version could not be read", fix: check };
    }
    if (!meetsMinimum(version, MINIMUM_CODEX)) {
        const detail = `${version} is older than ${MINIMUM_CODEX}, the oldest Codex that Jig runs with`;
        return { status: "error", label, detail, fix: "Update Codex" };
    }
    return { status: "ok", label, detail: version };
}

function configTomlLines(codexHome: string): DoctorLine[] {
    const file = join(codexHome, CODEX_CONFIG_FILE);
    const label = "Codex MCP server";
    const text = readTextIfAny(file);
    if (text === undefined) {
        return [{ status: "warn", label, detail: `there is no ${file}`, fix: SETUP }];
    }
    const inspected = inspectCodexConfig(text);
    if (inspected.tomlProblem !== undefined) {
        return [
            {
                status: "error",
                label: "Codex config",
                detail: `${file}: ${inspected.tomlProblem}`,
                fix: `Repair ${file}`,
            },
        ];
    }
    if (inspected.markerProblem !== undefined) {
        return [
            {
                status: "error",
                label: "Codex config",
                detail: `${file}: ${inspected.markerProblem}`,
                fix: `Repair the Jig managed markers in ${file}, or run \`jig setup codex\``,
            },
        ];
    }
    if (inspected.managed) return [{ status: "ok", label, detail: `${file} lists jig in [mcp_servers.jig]` }];
    if (inspected.unmanaged) {
        return [
            {
                status: "warn",
                label,
                detail: `${file} defines [mcp_servers.jig] outside Jig's managed block`,
                fix: `Remove or rename it, then run \`jig setup codex\``,
            },
        ];
    }
    return [
        {
            status: "warn",
            label,
            detail: `${file} has no Jig managed [mcp_servers.jig] block`,
            fix: SETUP,
        },
    ];
}

function skillCount(skillsDir: string): number {
    try {
        return readdirSync(skillsDir, { withFileTypes: true }).filter(
            (entry) => entry.isDirectory() && existsSync(join(skillsDir, entry.name, CODEX_SKILL_MARKER)),
        ).length;
    } catch {
        return 0;
    }
}

function skillsLines(codexHome: string): DoctorLine[] {
    const label = "Jig skills";
    const skillsDir = join(codexHome, "skills");
    const count = skillCount(skillsDir);
    if (count === 0) {
        return [
            {
                status: "warn",
                label,
                detail: `no Jig-managed skills are in ${skillsDir}`,
                fix: SKILLS_FIX,
            },
        ];
    }
    return [
        {
            status: "ok",
            label,
            detail: `${count} Jig-managed skill${count === 1 ? "" : "s"} in ${skillsDir}`,
        },
    ];
}

async function sandboxLine(
    jig: LoadedPolicyConfig,
    env: NodeJS.ProcessEnv,
    home: string,
    probe: SandboxProber,
): Promise<DoctorLine> {
    const label = "Codex OS sandbox";
    if (!jig.sandbox.enabled) {
        return {
            status: "warn",
            label,
            detail: "sandbox.enabled is false in jig.json: outer Codex sessions cannot start under Jig's OS sandbox",
            fix: 'Remove "enabled": false from sandbox in jig.json once bubblewrap (Linux) or sandbox-exec (macOS) is there',
        };
    }
    const result = await probe({ env, home, programs: jig.sandbox.programs });
    const mode = effectiveNetworkMode(jig.sandbox.network.mode);
    if (result.ok) {
        const version = result.version === undefined ? "" : ` ${result.version}`;
        return {
            status: "ok",
            label,
            detail: `${result.backend}${version}, network ${mode}; outer sessions run Codex inside it`,
        };
    }
    if (result.backend === "none" && process.platform !== "linux" && process.platform !== "darwin") {
        const fix = result.fix ?? 'Set "sandbox": { "enabled": false } in jig.json on this platform';
        return { status: "warn", label, detail: result.reason ?? "no OS sandbox on this platform", fix };
    }
    const wsl = result.wsl === true && result.wslInteropBlocked === false ? " (WSL interop reached Windows)" : "";
    return {
        status: "error",
        label,
        detail: `${result.reason ?? "the OS sandbox does not start"}${wsl}: Jig refuses Codex outer sessions`,
        fix:
            result.fix ??
            'Install bubblewrap (sudo apt install bubblewrap), or set "sandbox": { "enabled": false } in jig.json',
    };
}

export async function doctor(
    ctx: AgentDoctorContext,
    options: { run: CodexProgramRunner; home: string; probeSandbox?: SandboxProber },
): Promise<DoctorLine[]> {
    const jig = loadPolicyConfig({ file: configFile(ctx.configDir) });
    const found = await findCodex(ctx.env, options.run, options.home);
    const present = found.program || found.folder;
    return [
        ...configLines(jig),
        installLine(found),
        ...(present
            ? [
                  ...configTomlLines(found.configDir),
                  ...skillsLines(found.configDir),
                  await sandboxLine(jig, ctx.env, options.home, options.probeSandbox ?? probeSandbox),
                  { status: "info" as const, label: "Codex no hooks", detail: CODEX_NO_HOOKS_INFO },
              ]
            : []),
    ];
}
