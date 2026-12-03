import assert from "node:assert/strict";
import { describe, test } from "vitest";

import {
  countViewed,
  parseViewed,
  pruneViewed,
  readViewed,
  serializeViewed,
  setViewedPath,
  viewedStorageKey,
  writeViewed,
  type ViewedStorage,
} from "./viewedFiles.js";

function memoryStorage(initial: Record<string, string> = {}): ViewedStorage & { data: Record<string, string> } {
  const data = { ...initial };

  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe("the storage key", () => {
  test("names the review and the round's diff hash, so a new round starts clean", () => {
    assert.notEqual(viewedStorageKey("r1", "hash-a"), viewedStorageKey("r1", "hash-b"));
    assert.notEqual(viewedStorageKey("r1", "hash-a"), viewedStorageKey("r2", "hash-a"));
    assert.equal(viewedStorageKey("r1", "hash-a"), viewedStorageKey("r1", "hash-a"));
  });
});

describe("reading and writing the marks", () => {
  test("round-trips a set through its stored text, sorted", () => {
    const text = serializeViewed(new Set(["src/b.ts", "src/a.ts"]));

    assert.equal(text, '["src/a.ts","src/b.ts"]');
    assert.deepEqual([...parseViewed(text)], ["src/a.ts", "src/b.ts"]);
  });

  test("treats missing, malformed and wrongly shaped values as no marks", () => {
    assert.equal(parseViewed(null).size, 0);
    assert.equal(parseViewed(undefined).size, 0);
    assert.equal(parseViewed("not json").size, 0);
    assert.equal(parseViewed('{"a":1}').size, 0);
    assert.deepEqual([...parseViewed('["a.ts", 4, null, "b.ts"]')], ["a.ts", "b.ts"]);
  });

  test("a reload of the same round reads what was saved, and another round reads nothing", () => {
    const storage = memoryStorage();
    const key = viewedStorageKey("r1", "hash-a");

    assert.equal(writeViewed(storage, key, new Set(["src/a.ts"])), true);
    assert.deepEqual([...readViewed(storage, key)], ["src/a.ts"]);
    assert.equal(readViewed(storage, viewedStorageKey("r1", "hash-b")).size, 0);
  });

  test("storage that throws, or is absent, never breaks the page", () => {
    const blocked: ViewedStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };

    assert.equal(readViewed(blocked, "k").size, 0);
    assert.equal(writeViewed(blocked, "k", new Set(["a"])), false);
    assert.equal(readViewed(undefined, "k").size, 0);
    assert.equal(writeViewed(undefined, "k", new Set(["a"])), false);
  });
});

describe("changing the marks", () => {
  test("marks and unmarks a path without touching the input", () => {
    const before = new Set(["a.ts"]);
    const marked = setViewedPath(before, "b.ts", true);
    const unmarked = setViewedPath(marked, "a.ts", false);

    assert.deepEqual([...before], ["a.ts"]);
    assert.deepEqual([...marked].sort(), ["a.ts", "b.ts"]);
    assert.deepEqual([...unmarked], ["b.ts"]);
  });

  test("drops marks for files that are no longer in the diff", () => {
    assert.deepEqual([...pruneViewed(new Set(["a.ts", "gone.ts"]), ["a.ts", "b.ts"])], ["a.ts"]);
  });

  test("counts only the files of this diff", () => {
    assert.equal(countViewed(new Set(["a.ts", "gone.ts"]), ["a.ts", "b.ts", "c.ts"]), 1);
    assert.equal(countViewed(new Set(), ["a.ts"]), 0);
    assert.equal(countViewed(new Set(["a.ts"]), []), 0);
  });
});
