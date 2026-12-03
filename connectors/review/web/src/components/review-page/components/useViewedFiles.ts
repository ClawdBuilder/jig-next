import { useCallback, useMemo, useState } from "react";

import {
  countViewed,
  pruneViewed,
  readViewed,
  setViewedPath,
  viewedStorageKey,
  writeViewed,
} from "./viewedFiles.js";

type ViewedFiles = {
  /** How many of the diff's files are marked. */
  count: number;
  isViewed: (path: string) => boolean;
  setViewed: (path: string, isViewed: boolean) => void;
};

function getStorage(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

/**
 * The files of this round the person has marked viewed. They are kept in sessionStorage under the review and the round's
 * diff hash, so a reload keeps them and a new round (a new diff) starts with none.
 *
 * @param reviewId The review.
 * @param diffHash The hash of the diff the page shows.
 * @param paths The files of that diff; a mark for a file that is not in it is ignored.
 */
export function useViewedFiles(reviewId: string, diffHash: string, paths: readonly string[]): ViewedFiles {
  const key = viewedStorageKey(reviewId, diffHash);
  const [state, setState] = useState(() => ({ key, viewed: readViewed(getStorage(), key) }));

  // A new round has another key: read its marks (none, the first time) instead of showing the last round's.
  if (state.key !== key) {
    setState({ key, viewed: readViewed(getStorage(), key) });
  }

  const viewed = useMemo(() => pruneViewed(state.viewed, paths), [paths, state.viewed]);
  const setViewed = useCallback(
    (path: string, isViewed: boolean): void => {
      setState((current) => {
        const next = setViewedPath(current.viewed, path, isViewed);

        writeViewed(getStorage(), current.key, next);

        return { key: current.key, viewed: next };
      });
    },
    [],
  );

  return {
    count: countViewed(viewed, paths),
    isViewed: (path) => viewed.has(path),
    setViewed,
  };
}
