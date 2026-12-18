import { describe, expect, test } from "vitest";
import { viewOf } from "./view.ts";

describe("a stored view", () => {
  test("is read back only when it is one", () => {
    expect(viewOf({ kind: "inbox" })).toEqual({ kind: "inbox" });
    expect(viewOf({ kind: "activity", blockedOnly: true })).toEqual({ kind: "activity", blockedOnly: true });
    expect(viewOf({ kind: "board" })).toEqual({ kind: "board" });
    expect(viewOf({ kind: "usage", month: "2026-03" })).toEqual({ kind: "usage" });
    expect(viewOf({ kind: "connections" })).toEqual({ kind: "connections" });
    expect(viewOf({ kind: "operations" })).toEqual({ kind: "operations" });
    expect(viewOf({ kind: "connection", id: "mongo:staging" })).toEqual({ kind: "connection", id: "mongo:staging" });
    expect(viewOf({ kind: "connection", id: "transports:acme-relay", extra: 1 })).toEqual({ kind: "connection", id: "transports:acme-relay" });
    // A connection without a usable id goes back to the overview rather than to a page with nothing to show.
    expect(viewOf({ kind: "connection" })).toEqual({ kind: "connections" });
    expect(viewOf({ kind: "connection", id: 4 })).toEqual({ kind: "connections" });
    expect(viewOf({ kind: "connection", id: "" })).toEqual({ kind: "connections" });
    expect(viewOf({ kind: "connection", id: "x".repeat(121) })).toEqual({ kind: "connections" });
    expect(viewOf({ kind: "activity", days: 7 })).toEqual({ kind: "activity", days: 7 });
    expect(viewOf({ kind: "activity", days: 0.5 })).toEqual({ kind: "activity" });
    expect(viewOf({ kind: "usage" })).toEqual({ kind: "usage" });
    expect(viewOf({ kind: "plugins" })).toEqual({ kind: "plugins" });
    expect(viewOf({ kind: "runs" })).toEqual({ kind: "runs" });
    expect(viewOf({ kind: "runs", starting: true, ticket: "ORDERS-12" })).toEqual({
      kind: "runs",
      starting: true,
      ticket: "ORDERS-12",
    });
    // The Start form's ticket is a short key: anything else is dropped, and only `starting: true` starts it open.
    expect(viewOf({ kind: "runs", starting: "yes", ticket: 42 })).toEqual({ kind: "runs" });
    expect(viewOf({ kind: "runs", starting: false, ticket: "" })).toEqual({ kind: "runs" });
    expect(viewOf({ kind: "runs", ticket: "x".repeat(121) })).toEqual({ kind: "runs" });
    expect(viewOf({ kind: "run", id: "0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11" })).toEqual({
      kind: "run",
      id: "0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11",
    });
    expect(viewOf({ kind: "run", id: "0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11", from: "operations" })).toEqual({
      kind: "run",
      id: "0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11",
      from: "operations",
    });
    expect(viewOf({ kind: "run", id: "0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11", from: "elsewhere" })).toEqual({
      kind: "run",
      id: "0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11",
    });
    // A run page without a usable id goes back to the list rather than to a page with nothing to show.
    for (const patch of [{}, { id: "" }, { id: 4 }, { id: "x".repeat(121) }]) {
      expect(viewOf({ kind: "run", ...patch }), JSON.stringify(patch)).toEqual({ kind: "runs" });
    }
    expect(viewOf({ kind: "ticket", key: "ORD-1482", doc: "plan.md" })).toEqual({ kind: "ticket", key: "ORD-1482", doc: "plan.md" });
    expect(viewOf({ kind: "ticket", key: "ORD-1482", doc: "evidence/check.txt", from: "operations" })).toEqual({
      kind: "ticket",
      key: "ORD-1482",
      doc: "evidence/check.txt",
      from: "operations",
    });
    expect(viewOf({ kind: "ticket", key: "ORD-1482", from: "elsewhere" })).toEqual({ kind: "ticket", key: "ORD-1482" });
    expect(viewOf({ kind: "ticket", key: 4 })).toEqual({ kind: "ticket" });
    expect(viewOf("trace")).toEqual({ kind: "ticket" });
    expect(viewOf(null)).toEqual({ kind: "ticket" });
  });
});