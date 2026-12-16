// What is wrong with Jig's setup in OpenCode, and what to do about each thing. It reads and changes nothing.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { configFile, configuredAgentConfigDir, describeProblem, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type { AgentDoctorContext, DoctorLine } from "@clawdbuilder/jig-protocol";
import { effectiveNetworkMode, probeSandbox } from "@clawdbuilder/jig-sandbox/pure";
import type { ProbeOptions, SandboxProbe } from "@clawdbuilder/jig-sandbox/pure";
import { readTextIfAny } from "./files.ts";
import { findOpenCode, meetsMinimum, MINIMUM_OPENCODE } from "./install.ts";
import type { OpenCodeFinding, OpenCodeProgramRunner } from "./install.ts";
import { parseJsonc } from "./jsonc.ts";
import { isJigLoader, isJigShim, loaderBundle, PLUGIN_FILE_NAME, SHIM_BUNDLE, SHIM_FILE_NAME } from "./loader.ts";
import { CONFIG_FILE, GATEWAY_BUNDLE } from "./setup.ts";
import { denyRulesForJig, jigServerOf } from "./settings.ts";

const SETUP = "Run `jig setup opencode`";
/** Said when the person switched the sandbox off. */
export const NO_SANDBOX =
    "sandbox.enabled is false in jig.json: OpenCode's shells run without an OS sandbox; file tools, shell rules and credential env stripping are enforced, but a shell can still reach user-owned files";
export const AUTO_APPROVE =
    "avoid --auto / --yolo / TUI auto-accept when relying on prompts (they are confirmations, not proof of a person); OpenCode loads repo-level .opencode/ plugins and configs automatically, and runs !-templates of commands, PTY terminals, opencode_worktree_create hooks and codemode outside any sandbox";

/** Checks whether the OS sandbox works here. A test gives its own. */
export type SandboxProber = (options: ProbeOptions) => Promise<SandboxProbe>;

/** The labels and the wording of the CLI for the same facts, so that each is said once. */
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

function installLine({ program, folder, version, configDir }: OpenCodeFinding): DoctorLine {
    const label = "OpenCode";
    if (!program && !folder) {
        return { status: "error", label, detail: "not found on this machine", fix: "Install OpenCode" };
    }
    const check = `Check that \`opencode --version\` shows ${MINIMUM_OPENCODE} or newer`;
    if (!program) {
        const detail = `${configDir} is there, but the opencode program did not answer`;
        return { status: "warn", label, detail, fix: check };
    }
    if (version === undefined) {
        return { status: "warn", label, detail: "its version could not be read", fix: check };
    }
    if (!meetsMinimum(version, MINIMUM_OPENCODE)) {
        const detail = `${version} is older than ${MINIMUM_OPENCODE}, the oldest OpenCode that Jig runs with`;
        return { status: "error", label, detail, fix: "Update OpenCode with `opencode upgrade`" };
    }
    return { status: "ok", label, detail: version };
}

/** Whether OpenCode's shells, and the gateway's `workflow test`, run in the OS sandbox here. */
async function sandboxLine(
    jig: LoadedPolicyConfig,
    env: NodeJS.ProcessEnv,
    home: string,
    probe: SandboxProber,
): Promise<DoctorLine> {
    const label = "OpenCode OS sandbox";
    if (!jig.sandbox.enabled) {
        const fix =
            'Remove "enabled": false from sandbox in jig.json once bubblewrap (Linux) or sandbox-exec (macOS) is there';
        return { status: "warn", label, detail: NO_SANDBOX, fix };
    }
    const result = await probe({ env, home, programs: jig.sandbox.programs });
    const mode = effectiveNetworkMode(jig.sandbox.network.mode);
    if (result.ok) {
        const version = result.version === undefined ? "" : ` ${result.version}`;
        const review = mode === "open" ? "review is not offered with an open network" : "review is offered";
        return { status: "ok", label, detail: `${result.backend}${version}, network ${mode}; ${review}` };
    }
    if (result.backend === "none" && process.platform !== "linux" && process.platform !== "darwin") {
        const fix = result.fix ?? 'Set "sandbox": { "enabled": false } in jig.json to let shells run without one';
        return { status: "warn", label, detail: result.reason ?? "no OS sandbox on this platform", fix };
    }
    const wsl = result.wsl === true && result.wslInteropBlocked === false ? " (WSL interop reached Windows)" : "";
    return {
        status: "error",
        label,
        detail: `${result.reason ?? "the OS sandbox does not start"}${wsl}: Jig refuses every OpenCode shell`,
        fix:
            result.fix ??
            'Install bubblewrap (sudo apt install bubblewrap), or set "sandbox": { "enabled": false } in jig.json',
    };
}

/** What a person relying on Jig in OpenCode should know, said whenever OpenCode is there. */
async function honestLines(
    found: OpenCodeFinding,
    jig: LoadedPolicyConfig,
    env: NodeJS.ProcessEnv,
    home: string,
    probe: SandboxProber,
): Promise<DoctorLine[]> {
    if (!found.program && !found.folder) return [];
    return [
        await sandboxLine(jig, env, home, probe),
        { status: "warn", label: "OpenCode auto-approve & repo plugins", detail: AUTO_APPROVE },
    ];
}

/** `jig-sh`, which OpenCode runs in place of its shell, and the shim program it starts. */
function shimLines(opencodeDir: string, bundle: string, jig: LoadedPolicyConfig): DoctorLine[] {
    if (!jig.sandbox.enabled) return [];
    const label = "OpenCode sandbox shell";
    const file = join(opencodeDir, SHIM_FILE_NAME);
    const text = readTextIfAny(file);
    if (text === undefined) {
        return [{ status: "error", label, detail: `there is no ${file}, so Jig refuses every shell`, fix: SETUP }];
    }
    if (!isJigShim(text)) {
        const detail = `${file} is not the shell Jig writes, so Jig refuses every shell`;
        return [{ status: "error", label, detail, fix: `Move it aside, then ${SETUP.toLowerCase()}` }];
    }
    const program = join(bundle, "..", SHIM_BUNDLE);
    if (!existsSync(program)) {
        const detail = `${program} is not there beside the plugin, so ${file} cannot run a command`;
        return [{ status: "error", label, detail, fix: "Build the bundles with `npm run build:opencode`" }];
    }
    return [{ status: "ok", label, detail: `${file} runs ${program}` }];
}

/** The loader in OpenCode's plugins folder, and the bundles it reaches. */
function pluginLines(opencodeDir: string, jig: LoadedPolicyConfig): DoctorLine[] {
    const label = "OpenCode plugin";
    const file = join(opencodeDir, "plugins", PLUGIN_FILE_NAME);
    const text = readTextIfAny(file);
    if (text === undefined) {
        return [{ status: "warn", label, detail: `there is no ${file}, so no tool call is judged`, fix: SETUP }];
    }
    if (!isJigLoader(text)) {
        const detail = `${file} is not the loader Jig writes`;
        return [{ status: "warn", label, detail, fix: `Move it aside, then ${SETUP.toLowerCase()}` }];
    }
    const bundle = loaderBundle(text);
    if (bundle === undefined || !existsSync(bundle)) {
        const detail = `${file} loads ${bundle ?? "nothing"}, which is not there: OpenCode cannot load Jig`;
        const fix = "Build the bundles with `npm run build:opencode`, or reinstall Jig, then run `jig setup opencode`";
        return [{ status: "error", label, detail, fix }];
    }
    const gateway = join(bundle, "..", GATEWAY_BUNDLE);
    const lines: DoctorLine[] = [{ status: "ok", label, detail: `${file} loads ${bundle}` }];
    if (!existsSync(gateway)) {
        const detail = `${gateway} is not there beside the plugin, so Jig's MCP server cannot start`;
        lines.push({
            status: "error",
            label: "Jig gateway",
            detail,
            fix: "Build the bundles with `npm run build:opencode`",
        });
    }
    lines.push(...shimLines(opencodeDir, bundle, jig));
    return lines;
}

interface Read {
    file: string;
    config?: unknown;
    problem?: string;
}

function readSettings(file: string): Read | undefined {
    const text = readTextIfAny(file);
    if (text === undefined) return undefined;
    try {
        return { file, config: parseJsonc(text) };
    } catch (error) {
        return { file, problem: error instanceof Error ? error.message : String(error) };
    }
}

/** Jig's MCP server in `opencode.json` or `opencode.jsonc`, and rules there that would deny its tools. */
function serverLines(opencodeDir: string): DoctorLine[] {
    const label = "OpenCode MCP server";
    const read = [CONFIG_FILE, "opencode.jsonc"].flatMap((name) => readSettings(join(opencodeDir, name)) ?? []);
    const lines: DoctorLine[] = [];
    for (const { file, problem } of read) {
        if (problem === undefined) continue;
        lines.push({
            status: "error",
            label: "OpenCode settings",
            detail: `${file}: ${problem}`,
            fix: `Repair ${file}`,
        });
    }
    const listed = read.flatMap(({ file, config }) => {
        const found = jigServerOf(config);
        return found === undefined ? [] : [{ file, ...found }];
    });
    if (listed.length === 0) {
        const detail = `neither opencode.json nor opencode.jsonc in ${opencodeDir} lists the jig MCP server`;
        lines.push({ status: "warn", label, detail, fix: SETUP });
    }
    for (const { file, shape } of listed) {
        lines.push({
            status: "ok",
            label,
            detail: `${file} lists jig in ${shape === "servers" ? "mcp.servers" : "mcp"}`,
        });
    }
    for (const { file, config } of read) {
        const denied = denyRulesForJig(config).map((rule) => rule.action);
        if (denied.length === 0) continue;
        lines.push({
            status: "warn",
            label: "OpenCode permissions",
            detail: `${file} denies ${denied.join(", ")}: Jig's gateway tools cannot run`,
            fix: `Take those rules out of ${file} if Jig's tools should run`,
        });
    }
    return lines;
}

export async function doctor(
    ctx: AgentDoctorContext,
    options: { run: OpenCodeProgramRunner; home: string; probeSandbox?: SandboxProber },
): Promise<DoctorLine[]> {
    const jig = loadPolicyConfig({ file: configFile(ctx.configDir) });
    const profileDir = configuredAgentConfigDir(jig, "opencode", options.home);
    const found = await findOpenCode(ctx.env, options.run, options.home, profileDir);
    return [
        ...configLines(jig),
        installLine(found),
        ...(await honestLines(found, jig, ctx.env, options.home, options.probeSandbox ?? probeSandbox)),
        ...pluginLines(found.configDir, jig),
        ...serverLines(found.configDir),
    ];
}
