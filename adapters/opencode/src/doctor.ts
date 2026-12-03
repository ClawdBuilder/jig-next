// What is wrong with Jig's setup in OpenCode, and what to do about each thing. It reads and changes nothing.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { configFile, describeProblem, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type { AgentDoctorContext, DoctorLine } from "@clawdbuilder/jig-protocol";
import { readTextIfAny } from "./files.ts";
import { findOpenCode, meetsMinimum, MINIMUM_OPENCODE } from "./install.ts";
import type { OpenCodeFinding, OpenCodeProgramRunner } from "./install.ts";
import { parseJsonc } from "./jsonc.ts";
import { isJigLoader, loaderBundle, PLUGIN_FILE_NAME } from "./loader.ts";
import { CONFIG_FILE, GATEWAY_BUNDLE } from "./setup.ts";
import { denyRulesForJig, jigServerOf } from "./settings.ts";

const SETUP = "Run `jig setup opencode`";
export const NO_SANDBOX =
    "no OS sandbox is active in OpenCode; file tools, shell rules and credential env stripping are enforced, but shell can still reach user-owned files; prompts and MCP forms are confirmations, not cryptographic proof of a person";
export const AUTO_APPROVE =
    "avoid --auto / --yolo / TUI auto-accept when relying on prompts, and note OpenCode loads repo-level .opencode/ plugins and configs automatically";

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

/** What a person relying on Jig in OpenCode should know, said whenever OpenCode is there. */
function honestLines({ program, folder }: OpenCodeFinding): DoctorLine[] {
    if (!program && !folder) return [];
    return [
        { status: "warn", label: "OpenCode OS sandbox", detail: NO_SANDBOX },
        { status: "warn", label: "OpenCode auto-approve & repo plugins", detail: AUTO_APPROVE },
    ];
}

/** The loader in OpenCode's plugins folder, and the bundles it reaches. */
function pluginLines(opencodeDir: string): DoctorLine[] {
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
    options: { run: OpenCodeProgramRunner; home: string },
): Promise<DoctorLine[]> {
    const jig = loadPolicyConfig({ file: configFile(ctx.configDir) });
    const found = await findOpenCode(ctx.env, options.run, options.home);
    return [
        ...configLines(jig),
        installLine(found),
        ...honestLines(found),
        ...pluginLines(found.configDir),
        ...serverLines(found.configDir),
    ];
}
