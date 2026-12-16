import { afterEach, describe, expect, test, vi } from "vitest";
import {
    ApiError,
    bootTokenOf,
    getJson,
    getRuns,
    parseEvents,
    postJson,
    previewRun,
    replyToRun,
    runDetailPath,
    sectionsOf,
    startRun,
    stopRun,
    testConnectionById,
} from "./api.ts";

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

describe("postJson", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("sends the body as JSON, with no cookie and nothing cached, and gives the JSON object answered", async () => {
    const seen: { path: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      seen.push({ path, init });
      return new Response('{"ok":true}', { status: 200 });
    });
    await expect(postJson("/api/x", { id: "jira" })).resolves.toEqual({ ok: true });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.path).toBe("/api/x");
    expect(seen[0]?.init).toMatchObject({ method: "POST", credentials: "omit", cache: "no-store", body: '{"id":"jira"}' });
    expect(seen[0]?.init.headers).toMatchObject({ "Content-Type": "application/json" });
  });

  test("throws the server's own line for a refusal, or says what it answered, and rejects an answer it cannot read", async () => {
    const answer = (body: string, status: number) => vi.stubGlobal("fetch", async () => new Response(body, { status }));
    answer('{"error":"Another connection is being tested."}', 409);
    await expect(postJson("/api/x", {})).rejects.toMatchObject({ status: 409, message: "Another connection is being tested." });
    answer("Bad Gateway", 502);
    await expect(postJson("/api/x", {})).rejects.toThrow("The server answered 502.");
    answer("null", 200);
    await expect(postJson("/api/x", {})).rejects.toBeInstanceOf(ApiError);
  });
});

describe("testConnectionById", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("posts the id to the connections test route and gives the test it answers", async () => {
    const seen: { path: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      seen.push({ path, body: JSON.parse(String(init.body)) });
      return new Response('{"ok":true,"summary":"Reached the log store.","at":"2026-03-04T05:06:07.000Z"}');
    });
    await expect(testConnectionById("logs")).resolves.toMatchObject({ ok: true, summary: "Reached the log store." });
    expect(seen).toEqual([{ path: "/api/connections/test", body: { id: "logs" } }]);
  });
});

describe("the runs client helpers", () => {
    afterEach(() => vi.unstubAllGlobals());

    const ID = "0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11";
    const RUN = {
        id: ID,
        agent: "claude-code",
        ticket: "ORDERS-12",
        state: "finished",
        checkout: "/work/orders-api",
        createdAt: "2026-03-04T05:06:07.000Z",
        canReply: true,
    };
    const LIST = { runs: [RUN], more: false, checkouts: ["/work/orders-api"], control: { available: true, agent: "claude-code" }, cacheMs: 3_600_000 };

    /** A fetch that records each request and answers the given JSON. */
    function recording(body: unknown = {}) {
        const seen: { path: string; init: RequestInit }[] = [];
        vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
            seen.push({ path, init });
            return new Response(JSON.stringify(body), { status: 200 });
        });
        return seen;
    }

    test("reads the list and builds one run's detail path", async () => {
        const seen = recording(LIST);
        await expect(getRuns()).resolves.toEqual(LIST);
        expect(seen).toHaveLength(1);
        expect(seen[0]?.path).toBe("/api/runs");
        expect(seen[0]?.init).toMatchObject({ credentials: "omit", cache: "no-store" });
        expect(seen[0]?.init.method).toBeUndefined();
        expect(runDetailPath(ID)).toBe(`/api/runs/detail?id=${ID}`);
        expect(runDetailPath("a b")).toBe("/api/runs/detail?id=a%20b");
    });

    test("posts the preview, the token, the id and the message to their routes", async () => {
        const seen = recording({ ok: true, run: RUN });
        const request = { ticket: "ORDERS-12", repo: "/work/orders-api", prompt: "Fix the retry." };
        await previewRun(request);
        await startRun("t".repeat(32));
        await stopRun(ID);
        await replyToRun(ID, "Carry on.");
        expect(seen.map((one) => one.path)).toEqual([
            "/api/runs/preview",
            "/api/runs/start",
            "/api/runs/stop",
            "/api/runs/reply",
        ]);
        expect(seen.map((one) => JSON.parse(String(one.init.body)))).toEqual([
            request,
            { token: "t".repeat(32) },
            { id: ID },
            { id: ID, message: "Carry on." },
        ]);
        for (const one of seen) {
            expect(one.init).toMatchObject({ method: "POST", credentials: "omit", cache: "no-store" });
            expect(one.init.headers).toMatchObject({ "Content-Type": "application/json" });
        }
    });

    test("throws the server's own line for a missing run or no runs routes", async () => {
        for (const [status, body] of [
            [404, '{"error":"There is no such run."}'],
            [404, '{"error":"Not found"}'],
            [409, '{"error":"That run has already ended."}'],
        ] as const) {
            vi.stubGlobal("fetch", async () => new Response(body, { status }));
            await expect(stopRun(ID)).rejects.toMatchObject({ status, message: JSON.parse(body).error });
        }
    });
});
