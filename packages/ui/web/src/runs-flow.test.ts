// How the page's requests about runs run and what it is told while they do: a review of a start, the start its token
// allows, a stop and a reply. The server is a stand-in, so no network is used, and each failure becomes plain words.
import { describe, expect, test } from "vitest";
import type { UiRun, UiRunPreview, UiRunRequest } from "../../src/types.ts";
import { ApiError } from "./api.ts";
import type { RunAnswer } from "./api.ts";
import { runReply, runReview, runStart, runStop, wordsFor } from "./runs-flow.ts";
import type { ActionEntry, RunsServer, ReviewEntry } from "./runs-flow.ts";

const ID = "0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11";
const RUN: UiRun = {
    id: ID,
    agent: "claude-code",
    ticket: "ORDERS-12",
    state: "finished",
    checkout: "/work/orders-api",
    createdAt: "2026-03-04T05:06:07.000Z",
    canReply: true,
};
const ANSWER: RunAnswer = { run: RUN };
const PREVIEW: UiRunPreview = {
    problems: [],
    token: "t".repeat(32),
    plan: {
        agent: "claude-code",
        ticket: "ORDERS-12",
        checkout: "/work/orders-api",
        profile: { dir: "/home/dev/.claude", from: "the default" },
        will: ["It runs in the background with no terminal."],
    },
};

/** A server that answers as each test says; `seen` holds what it was asked. */
function api(patch: Partial<RunsServer> = {}) {
    const seen: unknown[] = [];
    const server: RunsServer = {
        preview: async (request) => {
            seen.push(["preview", request]);
            return PREVIEW;
        },
        start: async (token) => {
            seen.push(["start", token]);
            return ANSWER;
        },
        stop: async (id) => {
            seen.push(["stop", id]);
            return ANSWER;
        },
        reply: async (id, message) => {
            seen.push(["reply", id, message]);
            return ANSWER;
        },
        ...patch,
    };
    return { seen, server };
}

const steps = <T>(): { entries: T[]; set: (entry: T) => void } => {
    const entries: T[] = [];
    return { entries, set: (entry) => void entries.push(entry) };
};

describe("the words for a request that failed", () => {
    test("a workbench without the runs routes says so, on every action", () => {
        const missing = new ApiError(404, "Not found");
        for (const what of ["review", "start", "stop", "reply"] as const) {
            expect(wordsFor(missing, what), what).toBe("This workbench cannot start or stop agents.");
        }
    });

    test("a missing run on stop or reply says it is gone, while another 404 is the server's own line", () => {
        const gone = new ApiError(404, "There is no such run.");
        expect(wordsFor(gone, "stop")).toBe("There is no such run any more.");
        expect(wordsFor(gone, "reply")).toBe("There is no such run any more.");
        expect(wordsFor(gone, "review")).toBe("There is no such run.");
        expect(wordsFor(gone, "start")).toBe("There is no such run.");
    });

    test("keeps the server's own refusal, and does not quote an unknown error", () => {
        expect(wordsFor(new ApiError(409, "That run has already ended."), "stop")).toBe("That run has already ended.");
        expect(wordsFor(new ApiError(410, "This review has expired."), "start")).toBe("This review has expired.");
        expect(wordsFor(new ApiError(503, "No Jig daemon runs for this state folder."), "reply")).toBe(
            "No Jig daemon runs for this state folder.",
        );
        for (const what of ["start", "reply"] as const) {
            expect(wordsFor(new TypeError("fetch failed"), what)).toBe(
                "The workbench could not be reached. Look at the Runs page before you try again.",
            );
            expect(wordsFor("not an error", what)).toBe(
                "The workbench could not be reached. Look at the Runs page before you try again.",
            );
        }
        for (const what of ["review", "stop"] as const) {
            expect(wordsFor(new TypeError("fetch failed"), what)).toBe("The workbench could not be reached. Nothing was changed.");
            expect(wordsFor(undefined, what)).toBe("The workbench could not be reached. Nothing was changed.");
        }
    });
});

describe("a review of a start", () => {
    test("asks nothing for a form with a blank field, and says what is missing", async () => {
        const { seen, server } = api();
        const { entries, set } = steps<ReviewEntry>();
        await runReview({ ticket: "", repo: "/work/orders-api", prompt: "" }, server, set);
        expect(entries).toEqual([
            {
                running: false,
                preview: { problems: ["Write the ticket's key, such as ORDERS-12."] },
            },
        ]);
        expect(seen).toEqual([]);
    });

    test("runs, sends the trimmed request, and holds the preview", async () => {
        const { seen, server } = api();
        const { entries, set } = steps<ReviewEntry>();
        const form = { ticket: " ORDERS-12 ", repo: " /work/orders-api ", prompt: " Fix  it. " };
        await runReview(form, server, set);
        expect(entries).toEqual([{ running: true }, { running: false, preview: PREVIEW }]);
        expect(seen).toEqual([
            ["preview", { ticket: "ORDERS-12", repo: "/work/orders-api", prompt: " Fix  it. " } satisfies UiRunRequest],
        ]);
    });

    test("turns a refusal into words and does not take an answer that is not a preview", async () => {
        for (const [rejection, words] of [
            [new ApiError(400, "That is not a ticket key."), "That is not a ticket key."],
            [new ApiError(404, "Not found"), "This workbench cannot start or stop agents."],
            [new TypeError("fetch failed"), "The workbench could not be reached. Nothing was changed."],
        ] as const) {
            const { server } = api({ preview: async () => Promise.reject(rejection) });
            const { entries, set } = steps<ReviewEntry>();
            await runReview({ ticket: "ORDERS-12", repo: "/work/orders-api", prompt: "" }, server, set);
            expect(entries).toEqual([{ running: true }, { running: false, error: words }]);
        }
        for (const answer of [null, "text", { problems: "no" }, { plan: {} }]) {
            const { server } = api({ preview: async () => answer as never });
            const { entries, set } = steps<ReviewEntry>();
            await runReview({ ticket: "ORDERS-12", repo: "/work/orders-api", prompt: "" }, server, set);
            expect(entries[1], JSON.stringify(answer)).toEqual({
                running: false,
                error: "The workbench's answer could not be read.",
            });
        }
    });
});

describe("a start, a stop and a reply", () => {
    test("send the token, the id or the message, and hold the answer", async () => {
        const { seen, server } = api();
        const started = steps<ActionEntry>();
        await runStart("t".repeat(32), server, started.set);
        expect(started.entries).toEqual([{ running: true }, { running: false, answer: ANSWER }]);

        const stopped = steps<ActionEntry>();
        await runStop(ID, server, stopped.set);
        expect(stopped.entries).toEqual([{ running: true }, { running: false, answer: ANSWER }]);

        const replied = steps<ActionEntry>();
        await runReply(ID, "Carry on.", server, replied.set);
        expect(replied.entries).toEqual([{ running: true }, { running: false, answer: ANSWER }]);

        expect(seen).toEqual([
            ["start", "t".repeat(32)],
            ["stop", ID],
            ["reply", ID, "Carry on."],
        ]);
    });

    test("a refusal keeps the server's words, including a missing run on stop and reply", async () => {
        const cases: [string, (server: RunsServer, set: (entry: ActionEntry) => void) => Promise<void>, ApiError, string][] = [
            ["start", (server, set) => runStart("token", server, set), new ApiError(409, "The daemon refused."), "The daemon refused."],
            ["stop", (server, set) => runStop(ID, server, set), new ApiError(404, "There is no such run."), "There is no such run any more."],
            ["reply", (server, set) => runReply(ID, "Hi", server, set), new ApiError(404, "There is no such run."), "There is no such run any more."],
            ["stop", (server, set) => runStop(ID, server, set), new ApiError(404, "Not found"), "This workbench cannot start or stop agents."],
        ];
        for (const [what, call, rejection, words] of cases) {
            const { server } = api({
                start: async () => Promise.reject(rejection),
                stop: async () => Promise.reject(rejection),
                reply: async () => Promise.reject(rejection),
            });
            const { entries, set } = steps<ActionEntry>();
            await call(server, set);
            expect(entries, what).toEqual([{ running: true }, { running: false, error: words }]);
        }
    });

    test("a request that never arrived says to look at the Runs page for a start or a reply, and nothing changed for a stop", async () => {
        const offline = async () => Promise.reject(new TypeError("fetch failed"));
        const { server } = api({ start: offline, stop: offline, reply: offline });
        const cases: [((set: (entry: ActionEntry) => void) => Promise<void>), string][] = [
            [(set) => runStart("t", server, set), "The workbench could not be reached. Look at the Runs page before you try again."],
            [(set) => runReply(ID, "Hi", server, set), "The workbench could not be reached. Look at the Runs page before you try again."],
            [(set) => runStop(ID, server, set), "The workbench could not be reached. Nothing was changed."],
        ];
        for (const [call, words] of cases) {
            const entry = steps<ActionEntry>();
            await call(entry.set);
            expect(entry.entries[1]).toEqual({ running: false, error: words });
        }
    });

    test("does not take an answer that is not a run for one", async () => {
        for (const answer of [null, [], "text", {}, { run: null }, { run: {} }, { run: { id: 4 } }]) {
            const { server } = api({
                start: async () => answer as never,
                stop: async () => answer as never,
                reply: async () => answer as never,
            });
            for (const call of [
                (set: (entry: ActionEntry) => void) => runStart("t", server, set),
                (set: (entry: ActionEntry) => void) => runStop(ID, server, set),
                (set: (entry: ActionEntry) => void) => runReply(ID, "Hi", server, set),
            ]) {
                const { entries, set } = steps<ActionEntry>();
                await call(set);
                expect(entries[1], JSON.stringify(answer)).toEqual({
                    running: false,
                    error: "The workbench's answer could not be read. Look at the Runs page before you try again.",
                });
            }
        }
    });
});
