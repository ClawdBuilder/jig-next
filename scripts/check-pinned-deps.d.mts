/** An exact version: `1.2.3`, or a prerelease of one such as `0.2.0-beta.1`. No range, tag or build metadata. */
export const EXACT: RegExp;

/** The problems in one package.json: each dependency that is not an exact version. */
export function unpinned(manifest: Record<string, unknown>): string[];

/** Every package.json under `root` and its problems. */
export function check(root: string): { files: string[]; problems: string[] };
