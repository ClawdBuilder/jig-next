/** Writes `version` into every file that states Jig's version, and gives the files it changed, relative to `root`. Throws for
 *  a version that is not exact. Does not touch package-lock.json: the command line runs npm for that. */
export function setVersion(root: string, version: string): string[];
