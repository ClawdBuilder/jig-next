import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiError, bootTokenOf, getJson, parseEvents, sectionsOf } from "./api.ts";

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

describe("getJson", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (body: string, status = 200) => vi.stubGlobal("fetch", async () => new Response(body, { status }));

  test("gives the JSON object of a good answer", async () => {
    answer('{"problems":[]}');
    await expect(getJson("/api/status")).resolves.toEqual({ problems: [] });
  });

  test("throws on a good answer it cannot read, rather than giving an empty object", async () => {
    for (const body of ['{"problems":[', "", "null", "42"]) {
      answer(body);
      await expect(getJson("/api/status")).rejects.toBeInstanceOf(ApiError);
    }
  });

  test("throws the server's error, or says what it answered", async () => {
    answer('{"error":"That is not a ticket key."}', 400);
    await expect(getJson("/api/ticket-file")).rejects.toThrow("That is not a ticket key.");
    answer("Bad Gateway", 502);
    await expect(getJson("/api/status")).rejects.toThrow("The server answered 502.");
  });
});
