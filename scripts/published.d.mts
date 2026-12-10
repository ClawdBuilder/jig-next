export const REPOSITORY: string;
/** The packages Jig publishes, in the order the release publishes them. */
export const PUBLISHED: { name: string; folder: string }[];
export function isPublished(name: string): boolean;
/** What a published package's package.json must say. */
export function manifestProblems(manifest: Record<string, unknown>, folder: string): string[];
/** `--tarball <file>` and `--keep`, as every `check:*` script takes them. */
export function checkArguments(args?: string[]): { tarball: string | undefined; keep: boolean };
/** The given tarball, which must be the named package's, or a new one from `npm pack` in `packDir`. */
export function tarballOf(
    name: string,
    options: { tarball: string | undefined; packDir: string; root?: string },
): string;
/** What a published package's unpacked tarball must hold. `entries` are its paths without `package/`. */
export function tarballProblems(pkgDir: string, entries: string[], folder: string, root?: string): string[];
