import { describe, expect, test } from "vitest";
import { bootTokenOf, parseEvents, sectionsOf } from "./api.ts";

describe("the boot fragment", () => {
  test("is read only as #t= and a 32-byte token", () => {
    const token = "A".repeat(43);
    expect(bootTokenOf(`#t=${token}`)).toBe(token);
    for (const hash of ["", "#", `#t=${token}x`, `#t=${token.slice(1)}`, `#x=${token}`, `#t=${"%".repeat(43)}`]) {
      expect(bootTokenOf(hash), hash).toBeUndefined();
    }
  });
});

describe("the event stream", () => {
  test("splits complete events and keeps the rest for the next chunk", () => {
    const parsed = parseEvents('event: connected\ndata: {}\n\n: heartbeat\n\nevent: update\ndata: {"sections":["trace"]}\n\nevent: upd');
    expect(parsed.events).toEqual([
      ["connected", "{}"],
      ["update", '{"sections":["trace"]}'],
    ]);
    expect(parsed.rest).toBe("event: upd");
  });

  test("reads only the sections it knows from an update", () => {
    expect(sectionsOf('{"sections":["trace","tickets","nope"]}')).toEqual(["tickets", "trace"]);
    expect(sectionsOf('{"sections":["approvals","status"]}')).toEqual(["status", "approvals"]);
    expect(sectionsOf("not json")).toEqual([]);
    expect(sectionsOf('{"sections":"trace"}')).toEqual([]);
  });
});
