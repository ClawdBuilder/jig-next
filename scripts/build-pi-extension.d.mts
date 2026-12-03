export interface BuiltPiExtension {
    name: string;
    file: string;
    bytes: number;
    /** The review page copied beside the bundle. */
    web: { file: string; bytes: number };
}

export const BUNDLE_NAME: string;

/** Builds Jig for Pi's extension into `outDir`, by default `adapters/pi/dist`, as `jig-pi.mjs`, with `review-web/`. */
export function buildPiExtension(options?: { outDir?: string }): Promise<BuiltPiExtension>;
