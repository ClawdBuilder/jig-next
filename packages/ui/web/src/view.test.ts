import { describe, expect, test } from "vitest";
import { viewOf } from "./view.ts";

describe("a stored view", () => {
  test("is read back only when it is one", () => {
    expect(viewOf({ kind: "inbox" })).toEqual({ kind: "inbox" });
    expect(viewOf({ kind: "activity", blockedOnly: true })).toEqual({ kind: "activity", blockedOnly: true });
    expect(viewOf({ kind: "board" })).toEqual({ kind: "board" });
    expect(viewOf({ kind: "connections" })).toEqual({ kind: "connections" });
    expect(viewOf({ kind: "activity", days: 7 })).toEqual({ kind: "activity", days: 7 });
    expect(viewOf({ kind: "activity", days: 0.5 })).toEqual({ kind: "activity" });
    expect(viewOf({ kind: "ticket", key: "ORD-1482", doc: "plan.md" })).toEqual({ kind: "ticket", key: "ORD-1482", doc: "plan.md" });
    expect(viewOf({ kind: "ticket", key: 4 })).toEqual({ kind: "ticket" });
    expect(viewOf("trace")).toEqual({ kind: "ticket" });
    expect(viewOf(null)).toEqual({ kind: "ticket" });
  });
});