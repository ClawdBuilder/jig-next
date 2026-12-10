import type { Metafile } from "esbuild";

export interface BuiltBundle {
    name: string;
    /** A bundle's file, the review page's folder, or the notices. */
    file: string;
    bytes: number;
    /** A bundle's: what went into it. */
    metafile?: Metafile;
}

export const PLUGIN_BUNDLE: string;
export const GATEWAY_BUNDLE: string;
export const SHIM_BUNDLE: string;
export const PROXY_BUNDLE: string;
export const NOTICES: string;

/** Builds Jig for OpenCode into `outDir`, by default `adapters/opencode/dist`, emptied first unless `clean` is false: the
 *  plugin (`jig-plugin.js`), the gateway (`jig-gateway.mjs`), the sandbox shell's program (`jig-sandbox-shim.mjs`) and
 *  the filtered-network proxy (`jig-sandbox-proxy.mjs`), then the review page in `review-web/` and
 *  `THIRD-PARTY-NOTICES.txt`. Fails if the plugin holds anything beyond the policy engine and the pure part of
 *  jig-sandbox, or if a bundle needs a package it does not hold. */
export function buildOpenCode(options?: { outDir?: string; clean?: boolean }): Promise<BuiltBundle[]>;
