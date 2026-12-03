export interface BuiltBundle {
    name: string;
    /** A bundle's file, or the review page's folder. */
    file: string;
    bytes: number;
}

export const PLUGIN_BUNDLE: string;
export const GATEWAY_BUNDLE: string;
export const SHIM_BUNDLE: string;
export const PROXY_BUNDLE: string;

/** Builds Jig for OpenCode into `outDir`, by default `adapters/opencode/dist`: the plugin (`jig-plugin.js`), the gateway
 *  (`jig-gateway.mjs`), the sandbox shell's program (`jig-sandbox-shim.mjs`) and the filtered-network proxy
 *  (`jig-sandbox-proxy.mjs`), then the review page in `review-web/`. Fails if the plugin holds anything beyond the
 *  policy engine and the pure part of jig-sandbox. */
export function buildOpenCode(options?: { outDir?: string }): Promise<BuiltBundle[]>;
