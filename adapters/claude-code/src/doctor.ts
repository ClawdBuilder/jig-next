// What is wrong with Jig's setup in Claude Code, and what to do about each thing. It reads and changes nothing.
import { join } from "node:path";
import { configDir, describeProblem } from "@clawdbuilder/jig-policy";
import type { AgentDoctorContext, DoctorLine } from "@clawdbuilder/jig-protocol";
import { readTextIfAny } from "./files.ts";
import { detectClaudeCode } from "./install.ts";
import type { ProgramRunner } from "./install.ts";
import { folderOption } from "./protected.ts";
import { PLUGIN_ID, pluginInstallHint } from "./plugin-install.ts";
import { mergeSettings, parseSettings } from "./settings.ts";
import { planFor } from "./setup.ts";
import type { Planned } from "./setup.ts";

/** The first version whose hooks can say that a hook that fails blocks the call (`onFailure`). */
export const MINIMUM_CLAUDE_CODE = "2.1.295";
const SETUP = "Run Jig's setup for Claude Code";
const INSTALL = pluginInstallHint();

type Json = Record<string, unknown>;

const objectAt = (value: unknown, key: string): Json => {
    const found = (value as Json | undefined)?.[key];
    return typeof found === "object" && found !== null ? (found as Json) : {};
};

/** Whether a dotted version is older than another, by its first three numbers. */
export function isOlder(version: string, than: string): boolean {
    const [left, right] = [version, than].map((text) => text.split(".").map(Number)) as [number[], number[]];
    const differs = [0, 1, 2].find((index) => left[index] !== right[index]);
    return differs !== undefined && (left[differs] ?? 0) < (right[differs] ?? 0);
}

function configLines({ jig }: Planned): DoctorLine[] {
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

async function installLine(
    ctx: AgentDoctorContext,
    run: ProgramRunner,
    home: string,
    profileDir: string,
): Promise<DoctorLine> {
    const label = "Claude Code";
    const found = await detectClaudeCode(ctx.env, run, home, profileDir);
    if (found === undefined) {
        return { status: "error", label, detail: "not found on this machine", fix: "Install Claude Code" };
    }
    if (found.version === undefined) {
        const fix = `Check that \`claude --version\` shows ${MINIMUM_CLAUDE_CODE} or newer`;
        return { status: "warn", label, detail: "its version could not be read", fix };
    }
    if (isOlder(found.version, MINIMUM_CLAUDE_CODE)) {
        const detail = `${found.version} is older than ${MINIMUM_CLAUDE_CODE}: a Jig hook that fails would not block the call`;
        return { status: "error", label, detail, fix: "Update Claude Code with `claude update`" };
    }
    return { status: "ok", label, detail: found.version };
}

function settingsLines({ plan }: Planned, text: string | undefined, settings: Json): DoctorLine[] {
    const lines: DoctorLine[] = [];
    const sandbox = objectAt(settings, "sandbox");
    if (sandbox.enabled !== true) {
        const detail = "sandbox.enabled is not true, so a shell command can reach what Jig protects";
        lines.push({ status: "error", label: "Sandbox", detail, fix: `Set sandbox.enabled to true. ${SETUP}` });
    }
    if (sandbox.allowUnsandboxedCommands !== false) {
        const detail = "sandbox.allowUnsandboxedCommands is not false, so a command may ask to leave the sandbox";
        lines.push({ status: "warn", label: "Sandbox", detail, fix: "Set sandbox.allowUnsandboxedCommands to false" });
    }
    const dry = mergeSettings(text, { ...plan.wants });
    const missing = dry.record.added.filter((entry) => entry.item);
    if (missing.length > 0) {
        const first = missing[0];
        const example = `${first?.path.join(".")}: ${JSON.stringify(first?.value)}`;
        const detail = `${missing.length} protection entries are missing, such as ${example}`;
        lines.push({ status: "warn", label: "Deny rules", detail, fix: SETUP });
    }
    for (const { path, wanted, found } of dry.record.conflicts) {
        const key = path.join(".");
        const listOrObject = typeof wanted === "object";
        if (listOrObject && (Array.isArray(wanted) || Array.isArray(found) || typeof found !== "object")) {
            const detail = `${key} is not the kind of value Claude Code reads there, so Jig's entries are not in it`;
            lines.push({ status: "error", label: "Claude Code settings", detail, fix: `Repair ${key}. ${SETUP}` });
        } else if (path[1] === "credentials") {
            const detail = `${key} holds an entry of yours that differs from Jig's; check that it protects as much`;
            lines.push({ status: "info", label: "Sandbox", detail });
        }
    }
    if (settings.disableAllHooks === true) {
        const detail = "disableAllHooks is true, so Jig judges nothing";
        lines.push({ status: "error", label: "Hooks", detail, fix: "Remove disableAllHooks from the settings" });
    }
    if (lines.every((line) => line.status === "info")) {
        const detail = "the sandbox and the deny rules cover Jig's protected paths";
        lines.unshift({ status: "ok", label: "Claude Code settings", detail });
    }
    return lines;
}

function pluginLines(ctx: AgentDoctorContext, home: string, settings: Json, profileDir: string): DoctorLine[] {
    const label = "Jig plugin";
    const enabled = objectAt(settings, "enabledPlugins")[PLUGIN_ID];
    const lines: DoctorLine[] = [];
    if (enabled === true) lines.push({ status: "ok", label, detail: `${PLUGIN_ID} is enabled` });
    else if (enabled === false) {
        const fix = `Run /plugin enable ${PLUGIN_ID} in Claude Code`;
        lines.push({ status: "error", label, detail: `${PLUGIN_ID} is disabled`, fix });
    } else {
        const registry = join(profileDir, "plugins", "installed_plugins.json");
        const installed = readTextIfAny(registry)?.includes(`"${PLUGIN_ID}"`) === true;
        const detail = installed
            ? `${PLUGIN_ID} is installed, but the user settings do not enable it`
            : `${PLUGIN_ID} is not installed`;
        lines.push({ status: "warn", label, detail, fix: INSTALL });
    }
    const options = objectAt(objectAt(objectAt(settings, "pluginConfigs"), PLUGIN_ID), "options");
    const chosen = typeof options.jig_config_dir === "string" ? options.jig_config_dir : undefined;
    const used = folderOption(chosen, home) ?? configDir(ctx.env);
    if (enabled !== undefined && used !== ctx.configDir) {
        const detail = `the plugin reads jig.json in ${used}, not in ${ctx.configDir}`;
        const fix = `Run /plugin configure ${PLUGIN_ID} and set jig_config_dir`;
        lines.push({ status: "warn", label, detail, fix });
    }
    return lines;
}

export async function doctor(
    ctx: AgentDoctorContext,
    options: { run: ProgramRunner; home: string },
): Promise<DoctorLine[]> {
    const planned = planFor(ctx, options.home);
    const lines = [...configLines(planned), await installLine(ctx, options.run, options.home, planned.configDir)];
    try {
        const text = readTextIfAny(planned.settingsFile);
        const settings = parseSettings(text);
        lines.push(
            ...settingsLines(planned, text, settings),
            ...pluginLines(ctx, options.home, settings, planned.configDir),
        );
    } catch (error) {
        const detail = `${planned.settingsFile}: ${error instanceof Error ? error.message : String(error)}`;
        const fix = "Repair the file so that it holds one JSON object";
        lines.push({ status: "error", label: "Claude Code settings", detail, fix });
    }
    return lines;
}
