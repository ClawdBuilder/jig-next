import type { Metafile } from "esbuild";

export interface BuiltBundle {
    name: string;
    /** A bundle's file, the review page's folder, or the notices. */
    file: string;
    bytes: number;
    /** A bundle's: what went into it. */
    metafile?: Metafile;
}

export const NOTICES: string;

/** Builds the Claude Code plugin's hook and gateway into `outDir`, by default `adapters/claude-code/dist`, emptied first
 *  unless `clean` is false, copies the review page to `review-web/` there and writes `THIRD-PARTY-NOTICES.txt`; the
 *  bundles come first, then the page's folder with its total size, then the notices. */
export function buildClaudePlugin(options?: { outDir?: string; clean?: boolean }): Promise<BuiltBundle[]>;

/** Builds a standalone gateway and notices in a dedicated directory outside the published plugin's dist. */
export function buildMinimalGateway(options?: { outDir?: string }): Promise<BuiltBundle[]>;
