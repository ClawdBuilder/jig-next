// The file setup puts in OpenCode's plugins folder: a loader of three lines that imports the plugin bundle from where the
// package keeps it and hands it the gateway's command. OpenCode loads `.js` files from that folder, not `.mjs` ones. The
// bundle stays beside the gateway bundle, so a rebuild reaches OpenCode without another setup, and the first line marks
// the file as Jig's, which is how removal and the doctor know it.
import { fileURLToPath, pathToFileURL } from "node:url";
import type { JigServerInput } from "./mcp-entry.ts";

export const PLUGIN_FILE_NAME = "jig.js";
export const LOADER_MARKER = "// Managed by Jig:";

export interface LoaderInput extends JigServerInput {
    /** The plugin bundle, `jig-plugin.js`. */
    bundlePath: string;
}

/** The loader's text. The same input gives the same text, so a setup that has nothing new changes nothing. */
export function loaderText({ bundlePath, nodePath, gatewayPath, configDir }: LoaderInput): string {
    const options = { nodePath, gatewayPath, ...(configDir === undefined || configDir === "" ? {} : { configDir }) };
    return [
        `${LOADER_MARKER} \`jig setup opencode\` wrote this file, and \`jig setup opencode --remove\` takes it out.`,
        `import { createOpenCodePlugin } from ${JSON.stringify(pathToFileURL(bundlePath).href)};`,
        `export default createOpenCodePlugin(${JSON.stringify(options)});`,
        "",
    ].join("\n");
}

/** Whether a plugin file is a loader Jig wrote. */
export const isJigLoader = (text: string): boolean => text.replace(/^\u{feff}/u, "").startsWith(LOADER_MARKER);

/** The bundle a loader imports, or undefined when it names none. */
export function loaderBundle(text: string): string | undefined {
    const url = /\bfrom\s+"(file:[^"]+)"/.exec(text)?.[1];
    if (url === undefined) return undefined;
    try {
        return fileURLToPath(url);
    } catch {
        return undefined;
    }
}
