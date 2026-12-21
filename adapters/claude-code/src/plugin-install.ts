// Claude Code reads the local marketplace shipped beside the CLI. A checkout uses the adapter folder itself.
import { resolve } from "node:path";

export const MARKETPLACE_NAME = "clawdbuilder";
export const PLUGIN_ID = `jig@${MARKETPLACE_NAME}`;
export const PLUGIN_DIRECTORY = resolve(import.meta.dirname, import.meta.url.endsWith(".ts") ? ".." : "claude-code");

export interface PluginInstallSteps {
    commands: string[];
    inClaudeCode: string[];
}

/** Manual registration for a source checkout or a profile that needs repair. */
export function pluginInstallSteps(folder: string = PLUGIN_DIRECTORY): PluginInstallSteps {
    const quoted = `'${folder.replaceAll("'", "'\\''")}'`;
    return {
        commands: [`claude plugin marketplace add ${quoted}`, `claude plugin install ${PLUGIN_ID}`],
        inClaudeCode: [`/plugin marketplace add ${quoted}`, `/plugin install ${PLUGIN_ID}`],
    };
}

export function pluginInstallHint(): string {
    const { commands } = pluginInstallSteps();
    return `Register the local plugin: ${commands.map((one) => `\`${one}\``).join(", then ")}`;
}
