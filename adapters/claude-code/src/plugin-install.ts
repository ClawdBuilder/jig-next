// How a person installs Jig's Claude Code plugin from npm. Claude Code installs a plugin from a marketplace; the npm
// package is one (its `.claude-plugin/marketplace.json` lists the plugin at its own root), so the steps are: install the
// package globally, add its folder as a marketplace, install the plugin from it. `jig doctor` gives them as the fix when
// the plugin is missing, and `jig setup claude-code` prints them after the settings it writes.
import { ADAPTER_VERSION } from "./setup.ts";

/** The npm package that is the plugin and its marketplace. */
export const PLUGIN_PACKAGE = "@clawdbuilder/jig-claude-code";
/** The marketplace's name, from `.claude-plugin/marketplace.json`. */
export const MARKETPLACE_NAME = "clawdbuilder";
/** The plugin as Claude Code names it: `<plugin>@<marketplace>`. */
export const PLUGIN_ID = `jig@${MARKETPLACE_NAME}`;

export interface PluginInstallSteps {
    /** Shell commands, in order. The second expands `$(npm root -g)`, so it runs in a shell, not inside Claude Code. */
    commands: string[];
    /** The same from inside Claude Code. */
    inClaudeCode: string[];
}

/** The steps for this version of Jig: the package pinned exactly, since the plugin and the CLI are released together. */
export function pluginInstallSteps(version: string = ADAPTER_VERSION): PluginInstallSteps {
    const folder = `"$(npm root -g)/${PLUGIN_PACKAGE}"`;
    return {
        commands: [
            `npm install -g ${PLUGIN_PACKAGE}@${version}`,
            `claude plugin marketplace add ${folder}`,
            `claude plugin install ${PLUGIN_ID}`,
        ],
        inClaudeCode: [
            `/plugin marketplace add <the folder that npm root -g prints>/${PLUGIN_PACKAGE}`,
            `/plugin install ${PLUGIN_ID}`,
        ],
    };
}

/** The steps as one line, for a doctor's fix. */
export function pluginInstallHint(version: string = ADAPTER_VERSION): string {
    const { commands, inClaudeCode } = pluginInstallSteps(version);
    return `Install the plugin from npm: ${commands.map((one) => `\`${one}\``).join(", then ")} (inside Claude Code, the last two are ${inClaudeCode.map((one) => `\`${one}\``).join(" and ")})`;
}
