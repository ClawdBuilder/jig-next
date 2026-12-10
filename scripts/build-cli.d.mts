import type { Metafile } from "esbuild";
import type { BuiltBundle } from "./build-opencode.mjs";

export const ENTRY: string;
export const NOTICES: string;

/** What an entry loads before any command runs: the outputs it reaches through static imports, and their inputs and
 *  external modules. */
export function startupClosure(
    metafile: Metafile,
    entry: string,
): { outputs: string[]; inputs: string[]; external: string[] };

/** Fails if the start-up closure of the entry holds the UI, the gateway, the runtime, a connector, MCP or a network module. */
export function assertLightStart(metafile: Metafile, entry: string): void;

export interface BuiltCli {
    cli: { file: string; bytes: number };
    chunks: number;
    metafile: Metafile;
    opencode: BuiltBundle[];
    uiWeb: { file: string; bytes: number };
    skills: { file: string; bytes: number };
    notices: { file: string; bytes: number };
}

/** Builds the CLI into `outDir`, by default `packages/cli/dist`, emptied first. */
export function buildCli(options?: { outDir?: string }): Promise<BuiltCli>;
