// The file setup puts in OpenCode's plugins folder: a loader of three lines that imports the plugin bundle from where the
// package keeps it and hands it the gateway's command. OpenCode loads `.js` files from that folder, not `.mjs` ones. The
// bundle stays beside the gateway bundle, so a rebuild reaches OpenCode without another setup, and the first line marks
// the file as Jig's, which is how removal and the doctor know it.
import { fileURLToPath, pathToFileURL } from "node:url";
import type { JigServerInput } from "./mcp-entry.ts";

export const PLUGIN_FILE_NAME = "jig.js";
/** The sandbox shell setup writes in OpenCode's config folder: OpenCode runs it in place of its own shell. */
export const SHIM_FILE_NAME = "jig-sh";
/** The shim's program and the filtered-network proxy, bundled beside the plugin. */
export const SHIM_BUNDLE = "jig-sandbox-shim.mjs";
export const PROXY_BUNDLE = "jig-sandbox-proxy.mjs";
export const LOADER_MARKER = "// Managed by Jig:";

export interface LoaderInput extends JigServerInput {
    /** The plugin bundle, `jig-plugin.js`. */
    bundlePath: string;
    /** `jig-sh`, the sandbox shell setup writes in OpenCode's config folder. */
    shimPath?: string;
    /** The filtered-network proxy bundle, `jig-sandbox-proxy.mjs`. */
    proxyPath?: string;
}

/** The loader's text. The same input gives the same text, so a setup that has nothing new changes nothing. */
export function loaderText({ bundlePath, nodePath, gatewayPath, configDir, shimPath, proxyPath }: LoaderInput): string {
    const options = {
        nodePath,
        gatewayPath,
        ...(configDir === undefined || configDir === "" ? {} : { configDir }),
        ...(shimPath === undefined ? {} : { shimPath }),
        ...(proxyPath === undefined ? {} : { proxyPath }),
    };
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

/** The first two lines of `jig-sh`: a POSIX shell script, and the mark that makes it Jig's. */
const SHIM_HEAD = "#!/bin/sh\n# Managed by Jig:";

/** A path as one single-quoted word of a POSIX shell. */
const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/** `jig-sh`: OpenCode runs it as its shell (`jig-sh -c <command>`), and it runs Node with the shim bundle, both named by
 *  absolute path so that no `PATH` lookup happens. */
export function shimText({ nodePath, shimBundlePath }: { nodePath: string; shimBundlePath: string }): string {
    return [
        `${SHIM_HEAD} \`jig setup opencode\` wrote this file, and \`jig setup opencode --remove\` takes it out.`,
        `exec ${quoted(nodePath)} ${quoted(shimBundlePath)} "$@"`,
        "",
    ].join("\n");
}

/** Whether a file is a `jig-sh` Jig wrote. */
export const isJigShim = (text: string): boolean => text.startsWith(SHIM_HEAD);
