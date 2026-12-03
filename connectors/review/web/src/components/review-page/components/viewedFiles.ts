// Which files of a review round the person has marked viewed. The marks live in sessionStorage for this tab, under the review
// and the round's diff hash, so a new round (a new diff) starts with none and a reload of the same round keeps them.

/** The part of `Storage` the helpers use, so a test can pass a plain object. */
export type ViewedStorage = Pick<Storage, "getItem" | "setItem">;

const KEY_PREFIX = "jig-review-viewed";

/** The sessionStorage key for one round of one review. */
export function viewedStorageKey(reviewId: string, diffHash: string): string {
  return `${KEY_PREFIX}:${reviewId}:${diffHash}`;
}

/** The paths a stored value names; an empty set when it is missing, not JSON, or not a list of strings. */
export function parseViewed(raw: string | null | undefined): Set<string> {
  if (raw === null || raw === undefined) {
    return new Set();
  }

  try {
    const value: unknown = JSON.parse(raw);

    return Array.isArray(value)
      ? new Set(value.filter((item): item is string => typeof item === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

/** The stored value for a set of paths: a sorted JSON list, so equal sets store equal text. */
export function serializeViewed(viewed: ReadonlySet<string>): string {
  return JSON.stringify([...viewed].sort());
}

/** The same set with one path marked or unmarked; the input is not changed. */
export function setViewedPath(viewed: ReadonlySet<string>, path: string, isViewed: boolean): Set<string> {
  const next = new Set(viewed);

  if (isViewed) {
    next.add(path);
  } else {
    next.delete(path);
  }

  return next;
}

/** Only the marks whose file is still in the diff. */
export function pruneViewed(viewed: ReadonlySet<string>, paths: readonly string[]): Set<string> {
  const present = new Set(paths);

  return new Set([...viewed].filter((path) => present.has(path)));
}

/** How many of the files are marked viewed. */
export function countViewed(viewed: ReadonlySet<string>, paths: readonly string[]): number {
  return paths.filter((path) => viewed.has(path)).length;
}

/** Reads the marks of one round; storage that is missing or throws (blocked cookies) reads as none. */
export function readViewed(storage: ViewedStorage | undefined, key: string): Set<string> {
  try {
    return parseViewed(storage?.getItem(key));
  } catch {
    return new Set();
  }
}

/** Saves the marks of one round. Returns false when the browser refused, and the marks then last this page only. */
export function writeViewed(storage: ViewedStorage | undefined, key: string, viewed: ReadonlySet<string>): boolean {
  try {
    storage?.setItem(key, serializeViewed(viewed));

    return storage !== undefined;
  } catch {
    return false;
  }
}
