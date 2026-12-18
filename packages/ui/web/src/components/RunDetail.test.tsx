// One run's page, its facts, its last words and its controls: rendered on the server side as the other components are,
// with the hooks' answers supplied so each state can be seen. Text from the server is always shown as text.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import type { UiRun, UiRunDetail, UiRuns } from "../../../src/types.ts";
import type { Loaded } from "../hooks.ts";

const hooks = vi.hoisted(() => ({
    detail: { data: undefined, error: undefined, loading: true } as Loaded<UiRunDetail>,
    now: Date.parse("2026-03-04T12:00:00.000Z"),
}));

vi.mock("../hooks.ts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../hooks.ts")>();
    return { ...actual, useJson: () => hooks.detail, useNow: () => hooks.now };
});

import { Facts, ReplyRun, RunDetailView, Said, StartedNote, StopRun } from "./RunDetail.tsx";

const ID = "0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11";
const RESUMED_FROM = "9a8b7c6d-1e2f-4a3b-8c4d-5e6f7a8b9c0d";
const STARTED = "2026-03-04T11:55:00.000Z";

const run = (patch: Partial<UiRun> = {}): UiRun => ({
    id: ID,
    agent: "claude-code",
    ticket: "ORDERS-12",
    state: "finished",
    checkout: "/work/orders-api",
    createdAt: STARTED,
    startedAt: STARTED,
    endedAt: "2026-03-04T11:58:00.000Z",
    canReply: true,
    ...patch,
});

const detail = (patch: Partial<UiRunDetail> = {}): UiRunDetail => ({
    run: run(),
    profile: { claudeConfigDir: "/home/dev/.claude" },
    errors: [],
    ...patch,
});

const runs = (list: UiRun[], patch: Partial<UiRuns> = {}): UiRuns => ({
    runs: list,
    more: false,
    checkouts: ["/work/orders-api"],
    control: { available: true, agent: "claude-code" },
    cacheMs: 3_600_000,
    ...patch,
});

const loaded = <T,>(data: T | undefined, patch: Partial<Loaded<T>> = {}): Loaded<T> => ({
    data,
    error: undefined,
    loading: false,
    ...patch,
});

const detailPage = ({
    value = loaded(detail()),
    runs: runsValue = loaded(runs([run()])),
    revision = 0,
    notice = undefined as string | undefined,
}: {
    value?: Loaded<UiRunDetail>;
    runs?: Loaded<UiRuns>;
    revision?: number;
    notice?: string;
} = {}): string => {
    hooks.detail = value;
    return renderToStaticMarkup(
        <RunDetailView
            id={ID}
            runs={runsValue}
            revision={revision}
            notice={notice}
            onDismiss={() => undefined}
            onBack={() => undefined}
            onOpenRun={() => undefined}
            onOpenTicket={() => undefined}
            onChanged={() => undefined}
            onContinued={() => undefined}
        />,
    );
};

describe("a run's facts", () => {
    test("show the ticket, state, ending code, agent, checkout, profile, times, usage, denials and what it continues", () => {
        const html = renderToStaticMarkup(
            <Facts
                detail={detail({
                    run: run({
                        ticket: "ORDERS-12",
                        state: "stopped",
                        reason: "no-init",
                        branch: "feat/retry",
                        resumedFrom: RESUMED_FROM,
                        costUsd: 1.2,
                    }),
                    profile: { claudeConfigDir: "/home/dev/.claude" },
                    usage: { turns: 3, inputTokens: 1200, outputTokens: 340, cacheReadTokens: 5000, costUsd: 1.2 },
                    denials: 2,
                })}
                onOpenRun={() => undefined}
                onOpenTicket={() => undefined}
            />,
        );
        expect(html).toContain('<dl class="conn-dl run-facts">');
        expect(html).toContain('<button type="button" class="link-button mono">ORDERS-12</button>');
        expect(html).toContain('<span class="chip chip-ask">stopped</span>');
        expect(html).toContain("It did not show within 30 seconds that it was running under Jig&#x27;s rules, so it was stopped.");
        expect(html).toContain('<code class="mono text-muted">no-init</code>');
        expect(html).toContain("<dt>Agent</dt><dd>Claude Code</dd>");
        expect(html).toContain('<span class="mono">/work/orders-api</span><span class="text-muted">on feat/retry</span>');
        expect(html).toContain('<dt>Claude Code profile</dt><dd><span class="mono" title="claudeConfigDir">/home/dev/.claude</span></dd>');
        expect(html).toContain('<span class="mono">$1.20</span>');
        expect(html).toContain("3 turns, 1200 in, 340 out, 5000 cache read");
        expect(html).toContain('<dt>Refused calls</dt><dd class="text-ask">2</dd>');
        expect(html).toContain('<dt>Continues</dt><dd><button type="button" class="link-button mono">9a8b7c6d</button></dd>');
        expect(html).toContain(`<dt>Run</dt><dd class="mono">${ID}</dd>`);
    });

    test("leave out what the run does not have, and show a plain failed state's ending", () => {
        const html = renderToStaticMarkup(
            <Facts
                detail={detail({
                    run: run({ state: "failed", reason: "error_max_turns", branch: undefined, resumedFrom: undefined, costUsd: undefined }),
                    profile: {},
                    usage: undefined,
                    denials: 0,
                })}
                onOpenRun={() => undefined}
                onOpenTicket={() => undefined}
            />,
        );
        expect(html).toContain('<span class="chip chip-deny">failed</span>');
        expect(html).toContain("It used all the turns it was allowed.");
        expect(html).toContain('<code class="mono text-muted">error_max_turns</code>');
        expect(html).not.toContain("profile</dt>");
        expect(html).not.toContain("Refused calls");
        expect(html).not.toContain("Continues");
        expect(html).not.toContain("on feat/");
        expect(html).not.toContain("turns,");
        expect(html).toContain('<span class="mono">–</span>');
        // A going run says no ending at all.
        const going = renderToStaticMarkup(
            <Facts detail={detail({ run: run({ state: "running", endedAt: undefined }) })} onOpenRun={() => undefined} onOpenTicket={() => undefined} />,
        );
        expect(going).toContain('<span class="run-state"><span class="live-dot" aria-hidden="true"></span><span>running</span></span>');
        expect(going).not.toContain("It ended on its own");
        expect(going).not.toContain("<dt>Ended</dt>");
    });

    test("render text from the server as text, never as markup", () => {
        const html = renderToStaticMarkup(
            <Facts
                detail={detail({
                    run: run({ ticket: "<img src=x onerror=alert(1)>" }),
                    profile: { claudeConfigDir: "<script>alert(1)</script>" },
                })}
                onOpenRun={() => undefined}
                onOpenTicket={() => undefined}
            />,
        );
        expect(html).not.toContain("<img");
        expect(html).not.toContain("<script");
        expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
        expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    });
});

describe("a run's last words and errors", () => {
    test("says when nothing was said, differently while it goes and after it ended", () => {
        expect(renderToStaticMarkup(<Said detail={detail({ summary: undefined, errors: [], run: run({ state: "running" }) })} />)).toContain(
            "It has not said anything yet. Its last words appear here when it ends.",
        );
        expect(renderToStaticMarkup(<Said detail={detail({ summary: undefined, errors: [] })} />)).toContain(
            "No last words were kept for this run.",
        );
    });

    test("shows the summary and each error, as text", () => {
        const hostile = "<img src=x onerror=alert(1)>";
        const html = renderToStaticMarkup(
            <Said
                detail={detail({
                    summary: `Done.\n${hostile}`,
                    errors: [`<script>alert(1)</script>`, "A second error."],
                })}
            />,
        );
        expect(html).toContain('<section class="group" aria-label="Its last words">');
        expect(html).toContain("Its last words");
        expect(html).toContain("Done.\n&lt;img src=x onerror=alert(1)&gt;");
        expect(html).toContain('<section class="group" aria-label="Its errors">');
        expect(html).toContain("Its errors");
        expect(html.match(/role="alert"/g)?.length).toBe(2);
        expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
        expect(html).toContain("A second error.");
        expect(html).not.toContain("<img");
        expect(html).not.toContain("<script>");
    });
});

describe("the note after a start or reply", () => {
    test("is said once and can be dismissed", () => {
        const html = renderToStaticMarkup(<StartedNote text="The agent was started as run 0b3f2a52." onDismiss={() => undefined} />);
        expect(html).toContain('<div class="note-saved" role="status">');
        expect(html).toContain("The agent was started as run 0b3f2a52.");
        expect(html).toContain('aria-label="Dismiss"');
        expect(html).toContain('title="Dismiss"');
    });
});

describe("stopping a run", () => {
    test("offers Stop while it goes and the daemon can do it", () => {
        const html = renderToStaticMarkup(
            <StopRun
                run={run({ state: "running", endedAt: undefined })}
                runs={runs([], { control: { available: true, agent: "claude-code" } })}
                onDone={() => undefined}
            />,
        );
        expect(html).toContain('<button type="button" class="btn" aria-busy="false">Stop<span class="sr-only"> run 0b3f2a52</span></button>');
        expect(html).not.toContain("jig-v2 runs stop");
        expect(html).not.toContain("To stop it, run");
    });

    test("shows the command to copy with no daemon or no runs", () => {
        const unavailable = runs([], { control: { available: false, reason: "No Jig daemon runs." }, configFlag: "--config-dir /x" });
        for (const value of [undefined, runs([], { control: { available: false, reason: "No Jig daemon runs." } }), unavailable]) {
            const html = renderToStaticMarkup(
                <StopRun run={run({ state: "running", endedAt: undefined })} runs={value} onDone={() => undefined} />,
            );
            expect(html).toContain('<span class="text-muted">To stop it, run</span>');
            expect(html).toContain("jig-v2 runs stop 0b3f2a52");
            expect(html).not.toContain(">Stop<");
            if (value === unavailable) {
                expect(html).toContain('title="jig-v2 runs stop 0b3f2a52 --config-dir /x"');
            }
        }
    });
});

describe("replying to an ended run", () => {
    test("offers a message and Send when the daemon can continue it", () => {
        const html = renderToStaticMarkup(
            <ReplyRun
                run={run({ endedAt: "2026-03-04T11:30:00.000Z" })}
                runs={runs([], { cacheMs: 3_600_000, control: { available: true, agent: "claude-code" } })}
                now={hooks.now}
                onDone={() => undefined}
            />,
        );
        expect(html).toContain('<section class="group run-reply" aria-label="Reply">');
        expect(html).toContain("Reply");
        expect(html).toContain('<label class="sr-only" for="run-reply-text">Your message to the agent</label>');
        expect(html).toContain('<textarea id="run-reply-text" class="field field-area" rows="4"');
        expect(html).toContain('placeholder="What should it do next?"');
        expect(html).toContain("Sending starts the agent again in the same checkout and profile, and tells it this message. It continues this conversation as a new run.");
        expect(html).toMatch(/<button type="button" class="btn btn-primary" disabled="" aria-busy="false">Send<\/button>/);
        expect(html).not.toContain("note-ask");
        expect(html).not.toContain("To reply from a terminal");
    });

    test("warns when the conversation is out of the cache, in hours", () => {
        const html = renderToStaticMarkup(
            <ReplyRun
                run={run({ endedAt: "2026-03-04T08:30:00.000Z" })}
                runs={runs([], { cacheMs: 3_600_000, control: { available: true, agent: "claude-code" } })}
                now={hooks.now}
                onDone={() => undefined}
            />,
        );
        expect(html).toContain('<p class="note-ask">');
        expect(html).toContain("This run ended 3 h ago, so its conversation is no longer cached. Replying sends all of it again, which costs more.");
    });

    test("shows the copyable command when no daemon can continue it, with why", () => {
        const paused = runs([], {
            control: { available: false, reason: "No Jig daemon runs for this state folder." },
            configFlag: "--config-dir /work/settings",
        });
        const html = renderToStaticMarkup(
            <ReplyRun run={run()} runs={paused} now={hooks.now} onDone={() => undefined} />,
        );
        expect(html).toContain('<span class="text-muted">');
        expect(html).toContain("No Jig daemon runs for this state folder.");
        expect(html).toContain("To reply from a terminal, run");
        expect(html).toContain(
            '<code class="cmd-text" title="jig-v2 runs resume 0b3f2a52 --config-dir /work/settings">jig-v2 runs resume 0b3f2a52 --config-dir /work/settings</code>',
        );
        expect(html).not.toContain(">Send</button>");

        const unknown = renderToStaticMarkup(<ReplyRun run={run()} runs={undefined} now={hooks.now} onDone={() => undefined} />);
        expect(unknown).toContain("The daemon is not known yet.");
        expect(unknown).toContain("jig-v2 runs resume 0b3f2a52");
        expect(unknown).not.toContain(">Send</button>");
    });
});

describe("a run's page", () => {
    test("heads it with the ticket and run, and shows Stop and facts while it goes", () => {
        const html = detailPage({
            value: loaded(
                detail({
                    run: run({
                        state: "running",
                        endedAt: undefined,
                        canReply: false,
                        costUsd: 0.42,
                        startedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
                    }),
                }),
            ),
            notice: "The agent was started as run 0b3f2a52.",
        });
        expect(html).toContain('<h1 class="view-title"><span class="mono">ORDERS-12</span></h1>');
        expect(html).toContain('Run <span class="mono">0b3f2a52</span>');
        expect(html).toContain("started 5 min ago");
        expect(html).toContain("The agent was started as run 0b3f2a52.");
        expect(html).toContain(">Stop<span");
        expect(html).not.toContain('aria-label="Reply"');
        expect(html).not.toContain("cannot be continued");
    });

    test("shows Reply when it ended and can continue, with no Stop and no non-resumable note", () => {
        const html = detailPage({
            value: loaded(detail({ run: run({ endedAt: "2026-03-04T11:30:00.000Z", canReply: true }) })),
        });
        expect(html).not.toContain(">Stop<span");
        expect(html).toContain('<section class="group run-reply" aria-label="Reply">');
        expect(html).toContain(">Send</button>");
        expect(html).not.toContain("cannot be continued");
        expect(html).not.toContain("no longer cached");
    });

    test("says a run cannot be continued when it ended without a conversation to go on with", () => {
        const html = detailPage({ value: loaded(detail({ run: run({ state: "failed", canReply: false }) })) });
        expect(html).not.toContain(">Stop<span");
        expect(html).not.toContain('aria-label="Reply"');
        expect(html).toContain("This run cannot be continued: the agent kept no conversation to go on with.");
    });

    test("falls back to the commands to copy when no daemon serves the controls", () => {
        const html = detailPage({
            value: loaded(detail({ run: run({ endedAt: "2026-03-04T11:30:00.000Z", canReply: true }) })),
            runs: loaded(
                runs([], {
                    control: { available: false, reason: "No Jig daemon runs for this state folder." },
                    configFlag: "--config-dir /work/settings",
                }),
            ),
        });
        expect(html).not.toContain(">Send</button>");
        expect(html).toContain("No Jig daemon runs for this state folder.");
        expect(html).toContain('title="jig-v2 runs resume 0b3f2a52 --config-dir /work/settings"');
    });

    test("while it loads, says so; when it cannot be found, says so and keeps the way back", () => {
        const loading = detailPage({ value: loaded<UiRunDetail>(undefined, { loading: true }) });
        expect(loading).toContain("Loading the run…");
        expect(loading).toContain('<h1 class="view-title"><span class="mono">Run</span></h1>');
        expect(loading).toContain("Runs</button>");
        expect(loading).not.toContain("run-facts");

        const missing = detailPage({ value: loaded<UiRunDetail>(undefined, { error: "There is no such run." }) });
        expect(missing).toContain("There is no such run.");
        expect(missing).toContain("No such run");
        expect(missing).toContain("It may have been deleted. Go back to the runs.");
        expect(missing).toContain("Runs</button>");
    });
});
