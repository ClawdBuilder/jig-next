import type { Metafile } from "esbuild";

export interface BuiltPiExtension {
    name: string;
    file: string;
    bytes: number;
    /** What went into the bundle. */
    metafile: Metafile;
    /** The review page copied beside the bundle. */
    web: { file: string; bytes: number };
    /** `THIRD-PARTY-NOTICES.txt` beside the bundle. */
    notices: { file: string; bytes: number };
}

export const BUNDLE_NAME: string;
export const NOTICES: string;

/** Builds Jig for Pi's extension into `outDir`, by default `adapters/pi/dist`, emptied first unless `clean` is false, as
 *  `jig-pi.mjs`, with `review-web/` and `THIRD-PARTY-NOTICES.txt`. */
export function buildPiExtension(options?: { outDir?: string; clean?: boolean }): Promise<BuiltPiExtension>;
