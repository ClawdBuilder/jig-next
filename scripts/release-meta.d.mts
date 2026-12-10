export class ReleaseError extends Error {}
/** The dist-tag a version is published under: latest, beta (-beta.N) or next (-rc.N). Throws for anything else. */
export function distTagOf(version: string): "latest" | "beta" | "next";
/** The version a tag names: `v1.2.3` names 1.2.3. */
export function versionOfTag(tag: string): string;
/** Whether `commit` is reachable from `branch`, from git in `root`. */
export function isReachable(commit: string, branch: string, root?: string): boolean;
export interface ReleaseMeta {
    version: string;
    distTag: "latest" | "beta" | "next";
    prerelease: boolean;
    packages: string[];
}
/** Checks the tarballs in `dir` (with their `npm pack --dry-run --json` output and SHA256SUMS) and gives a Markdown table. */
export function summarize(dir: string, version: string): string;
export function releaseMeta(input: {
    tag: string;
    branch?: string;
    commit?: string;
    root?: string;
    versions?: (root: string) => { version: string; problems: string[] };
}): ReleaseMeta;
