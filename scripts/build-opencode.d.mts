export interface BuiltBundle {
    name: string;
    file: string;
    bytes: number;
}

export const PLUGIN_BUNDLE: string;
export const GATEWAY_BUNDLE: string;

/** Builds Jig for OpenCode's plugin (`jig-plugin.js`) and gateway (`jig-gateway.mjs`) into `outDir`, by default
 *  `adapters/opencode/dist`. */
export function buildOpenCode(options?: { outDir?: string }): Promise<BuiltBundle[]>;
