// The Runs view, the Start form and its review, and the runs a ticket shows: rendered on the server side as the other
// components are, with the text from the server always shown as text.
import { isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { UiRun, UiRunPlan, UiRuns, UiTicket } from "../../../src/types.ts";
import type { Loaded } from "../hooks.ts";
import type { RunsServer } from "../runs-flow.ts";
import { PlanReview, StartFormView } from "./RunStart.tsx";
import { RunsView } from "./RunsView.tsx";
import { TicketView } from "./TicketView.tsx";

const ID_A = "0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11";
const ID_B = "1c4e6a70-9c2d-4e11-8b30-5a6c7d8e9f00";
const ID_C = "2d5f7b81-0d3e-4f22-9c41-6b7d8e9f0a11";
const NOW = new Date().toISOString();

const run = (patch: Partial<UiRun> = {}): UiRun => ({
    id: ID_A,
    agent: "claude-code",
    ticket: "ORDERS-12",
    state: "running",
    checkout: "/work/orders-api",
    createdAt: NOW,
    startedAt: NOW,
    canReply: false,
    ...patch,
});

const runs = (list: UiRun[], patch: Partial<UiRuns> = {}): UiRuns => ({
    runs: list,
    more: false,
    checkouts: ["/work/orders-api", "/work/other"],
    control: { available: true, agent: "claude-code" },
    cacheMs: 3_600_000,
    ...patch,
});

const loaded = (data: UiRuns | undefined, patch: Partial<Loaded<UiRuns>> = {}): Loaded<UiRuns> => ({
    data,
    error: undefined,
    loading: false,
    ...patch,
});

const noopApi: RunsServer = {
    preview: async () => ({ problems: [] }),
    start: async () => ({ run: run() }),
    stop: async () => ({ run: run() }),
    reply: async () => ({ run: run() }),
};

const view = ({
    runs: value = loaded(runs([run()])),
    starting = false,
    ticket = undefined as string | undefined,
    notice = undefined as string | undefined,
    onStart = () => undefined,
    onCancel = () => undefined,
    onStarted = () => undefined,
    onOpenRun = () => undefined,
    onDismiss = () => undefined,
}: Partial<Parameters<typeof RunsView>[0]> = {}): ReactElement =>
    RunsView({
        runs: value,
        starting,
        ticket,
        notice,
        api: noopApi,
        onDismiss,
        onStart,
        onCancel,
        onStarted,
        onOpenRun,
    });

const page = (props: Partial<Parameters<typeof RunsView>[0]> = {}): string => renderToStaticMarkup(view(props));

type Element = ReactElement<Record<string, any>>;

function walk(node: ReactNode, visit: (element: Element) => void): void {
    if (Array.isArray(node)) {
        for (const child of node) walk(child, visit);
        return;
    }
    if (!isValidElement(node)) return;
    const element = node as Element;
    visit(element);
    walk(element.props.children, visit);
}

const find = (tree: ReactNode, match: (element: Element) => boolean): Element => {
    let found: Element | undefined;
    walk(tree, (element) => {
        if (found === undefined && match(element)) found = element;
    });
    if (found === undefined) throw new Error("element not found");
    return found;
};

const buttonWithText = (tree: ReactNode, text: string): Element =>
    find(tree, (element) => element.type === "button" && String(element.props.children).includes(text));

describe("the Runs view", () => {
    test("lists each run with its state, checkout, agent, times and cost", () => {
        const data = runs([
            run({ id: ID_A, ticket: "ORDERS-12", state: "running", agent: "claude-code" }),
            run({
                id: ID_B,
                ticket: "ORDERS-13",
                state: "failed",
                reason: "error_max_turns",
                agent: "opencode",
                checkout: "/work/other",
                startedAt: undefined,
                createdAt: NOW,
                endedAt: NOW,
                costUsd: 0.42,
                canReply: true,
            }),
        ]);
        const html = page({ runs: loaded(data) });
        expect(html).toContain('<h1 class="view-title">Runs</h1>');
        expect(html).toContain("1 going, 2 runs");
        for (const head of ["Ticket", "State", "Checkout", "Started", "Ended", "Cost"]) {
            expect(html).toContain(`>${head}</th>`);
        }
        expect(html).toContain('<button type="button" class="row-open mono">ORDERS-12');
        expect(html).toContain("ORDERS-12<span class=\"sr-only\">, run 0b3f2a52</span>");
        expect(html).toContain('<span class="live-dot" aria-hidden="true"></span><span>running</span>');
        expect(html).toContain('<span class="chip chip-deny">failed</span>');
        expect(html).toContain('<span class="mono">orders-api</span>');
        expect(html).toContain('<span class="mono">other</span><span class="text-muted"> opencode</span>');
        expect(html).toContain(`title="${NOW}"`);
        expect(html).toContain("$0.42");
        expect(html).toContain("–");
        expect(html).not.toContain("Only the newest");
    });

    test("says when no run has been started, and while loading or after an error", () => {
        const empty = page({ runs: loaded(runs([])) });
        expect(empty).toContain('<p class="empty-title">No runs yet</p>');
        expect(empty).toContain("Start an agent on a ticket here, or with jig-v2 work in a terminal. Its runs appear here.");
        expect(empty).not.toContain("run-table");
        expect(empty).toContain(">Start a run</button>");

        const loading = page({ runs: loaded(undefined, { loading: true }) });
        expect(loading).toContain("Loading runs…");
        expect(loading).toContain("the agents Jig started");
        expect(loading).not.toContain("No runs yet");
        expect(loading).not.toContain("run-table");

        const failed = page({ runs: loaded(undefined, { error: "The workbench answered 500." }) });
        expect(failed).toContain('<div class="note-deny" role="alert">');
        expect(failed).toContain("The workbench answered 500.");
        expect(failed).not.toContain("Loading runs…");
    });

    test("shows a start or reply notice until it is dismissed, and says when older runs were left out", () => {
        const html = page({
            runs: loaded(runs([run()], { more: true })),
            notice: "The agent was started as run 0b3f2a52.",
        });
        expect(html).toContain('<div class="note-saved" role="status">');
        expect(html).toContain("The agent was started as run 0b3f2a52.");
        expect(html).toContain('aria-label="Dismiss"');
        expect(html).toContain("Only the newest 1 are listed.");
        expect(html).toContain('<code class="mono tick">jig-v2 runs list</code> shows more.');
        expect(html).not.toContain("`jig-v2 runs list`");
    });

    test("opens a run once from its ticket button, or from anywhere on its row", () => {
        const opened: string[] = [];
        const tree = view({ runs: loaded(runs([run()])), onOpenRun: (id) => opened.push(id) });
        const row = find(tree, (element) => element.type === "tr" && typeof element.props.onClick === "function");
        const button = find(row, (element) => element.type === "button" && element.props.className === "row-open mono");
        let stopped = 0;
        button.props.onClick({ stopPropagation: () => stopped++ } as never);
        expect(stopped).toBe(1);
        expect(opened).toEqual([ID_A]);
        opened.length = 0;
        row.props.onClick();
        expect(opened).toEqual([ID_A]);
    });

    test("opens the Start form instead of the header button, with the ticket it was asked for", () => {
        let started = 0;
        const onStart = () => {
            started += 1;
        };
        const tree = view({ runs: loaded(runs([])), starting: false, onStart });
        buttonWithText(tree, "Start a run").props.onClick();
        expect(started).toBe(1);

        const html = page({ runs: loaded(runs([])), starting: true, ticket: "ORDERS-12" });
        expect(html).not.toContain(">Start a run</button>");
        expect(html).toContain('<section class="group run-start" aria-label="Start a run" aria-busy="false">');
        expect(html).toContain("Start an agent on a ticket");
        expect(html).toContain('id="run-ticket"');
        expect(html).toContain('value="ORDERS-12"');
        expect(html).toContain(">Review</button>");
        expect(html).toContain(">Cancel</button>");
    });

    test("offers checkouts used before as quick picks, and the daemon's note when there is one", () => {
        const data = runs([run()], {
            control: { available: true, agent: "claude-code", note: "The daemon runs an older jig." },
        });
        const html = page({ runs: loaded(data), starting: true });
        expect(html).toContain("The daemon runs an older jig.");
        expect(html).toContain('<div class="run-picks" role="group" aria-label="Checkouts used before">');
        expect(html).toContain('<span class="text-muted">Used before</span>');
        expect(html).toContain('title="/work/orders-api"');
        expect(html).toContain('<span class="mono">orders-api</span>');
        expect(html).toContain('title="/work/other"');
        expect(html).toContain('<span class="mono">other</span>');
    });

    test("shows the commands to copy when no daemon can be reached, and no Review button", () => {
        const data = runs([], {
            control: { available: false, reason: "No Jig daemon runs for this state folder." },
            configFlag: "--config-dir /work/settings",
        });
        const html = page({ runs: loaded(data), starting: true, ticket: "ORDERS-12" });
        expect(html).toContain('<div class="note-ask run-nodaemon" role="status">');
        expect(html).toContain("No Jig daemon runs for this state folder.");
        expect(html).toContain("The page starts and stops agents only through the Jig daemon, so here it shows the commands instead.");
        expect(html).toContain('<span class="text-muted">Start the daemon</span>');
        expect(html).toContain('<code class="cmd-text" title="jig-v2 daemon start --config-dir /work/settings">jig-v2 daemon start --config-dir /work/settings</code>');
        expect(html).toContain('<span class="text-muted">Then start the run</span>');
        expect(html).toContain(
            '<code class="cmd-text" title="jig-v2 work ORDERS-12 --repo &lt;path&gt; --config-dir /work/settings">jig-v2 work ORDERS-12 --repo &lt;path&gt; --config-dir /work/settings</code>',
        );
        expect(html).not.toContain(">Review</button>");
        expect(html).toContain(">Cancel</button>");
    });

    test("says it is loading what the daemon can do while the runs are not known yet", () => {
        const html = page({ runs: loaded(undefined, { loading: true }), starting: true });
        expect(html).toContain("Loading what the daemon can do…");
        expect(html).not.toContain(">Review</button>");
    });
});

describe("the Start form, its review and a refusal", () => {
    const plan: UiRunPlan = {
        agent: "claude-code",
        ticket: "ORDERS-12",
        checkout: "/work/orders-api",
        profile: { dir: "/home/dev/.claude", from: "agents.claude-code.configDir in jig.json" },
        will: [
            "It runs in the background with no terminal, and keeps going if you close this page.",
            "It may edit files in the checkout.",
            "Every question it would ask, Claude Code's or Jig's, is answered no.",
            "Jig's rules judge every call it makes. A call that would need your yes is refused, not asked.",
        ],
    };

    test("the review says the agent, ticket, checkout, profile and source, and what will happen", () => {
        const html = renderToStaticMarkup(
            <PlanReview plan={plan} action={{ running: false }} onStart={() => undefined} onBack={() => undefined} />,
        );
        expect(html).toContain('<section class="group edit-review run-review" aria-label="Review the start" aria-busy="false">');
        expect(html).toContain("Review: start an agent");
        expect(html).toContain("<dt>Agent</dt><dd>Claude Code</dd>");
        expect(html).toContain("<dt>Ticket</dt><dd class=\"mono\">ORDERS-12</dd>");
        expect(html).toContain("<dt>Checkout</dt><dd class=\"mono\">/work/orders-api</dd>");
        expect(html).toContain(
            '<dt>Claude Code profile</dt><dd><span class="mono">/home/dev/.claude</span><span class="text-muted">from agents.claude-code.configDir in jig.json</span></dd>',
        );
        expect(html).toContain("None. The agent is told to work on the ticket, following its workflow.");
        expect(html).toContain('<ul class="run-will" aria-label="What will happen">');
        const escaped = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("'", "&#x27;");
        for (const line of plan.will) expect(html).toContain(`<li>${escaped(line)}</li>`);
        expect(html).toContain(">Start</button>");
        expect(html).toContain(">Back to editing</button>");
        // The review never writes by itself: it says what starts.
        expect(html).not.toContain("Save");
    });

    test("the review shows the person's first message, and keeps it as text", () => {
        const html = renderToStaticMarkup(
            <PlanReview
                plan={{ ...plan, message: "<script>alert(1)</script>\nFix the retry." }}
                action={{ running: false }}
                onStart={() => undefined}
                onBack={() => undefined}
            />,
        );
        expect(html).toContain('<span class="run-message">&lt;script&gt;alert(1)&lt;/script&gt;\nFix the retry.</span>');
        expect(html).not.toContain("<script>");
    });

    test("the review starts, goes back, and says while starting or after a refusal", () => {
        const calls: string[] = [];
        const tree = PlanReview({
            plan,
            action: { running: false },
            onStart: () => calls.push("start"),
            onBack: () => calls.push("back"),
        });
        buttonWithText(tree, "Start").props.onClick();
        buttonWithText(tree, "Back to editing").props.onClick();
        expect(calls).toEqual(["start", "back"]);

        const busy = renderToStaticMarkup(
            <PlanReview plan={plan} action={{ running: true }} onStart={() => undefined} onBack={() => undefined} />,
        );
        expect(busy).toContain('aria-busy="true"');
        expect(busy).toContain(">Starting…</button>");
        expect(busy.match(/disabled=""/g)?.length).toBe(2);

        const refused = renderToStaticMarkup(
            <PlanReview
                plan={plan}
                action={{ running: false, error: "The Claude Code profile changed since you reviewed this start." }}
                onStart={() => undefined}
                onBack={() => undefined}
            />,
        );
        expect(refused).toContain('<div class="note-deny" role="alert">');
        expect(refused).toContain("The Claude Code profile changed since you reviewed this start.");
    });

    test("a refusal comes back to the form with its words, and problems sit beside the fields", () => {
        const form = { ticket: "ORDERS-12", repo: "/work/orders-api", prompt: "" };
        const refused = renderToStaticMarkup(
            <StartFormView
                runs={runs([])}
                control={{ available: true, agent: "claude-code" }}
                form={form}
                review={undefined}
                refused="The Claude Code profile changed since you reviewed this start. Nothing was started. Review it again."
                onChange={() => undefined}
                onBegin={() => undefined}
                onCancel={() => undefined}
            />,
        );
        expect(refused).toContain(
            '<div class="note-deny" role="alert"><svg',
        );
        expect(refused).toContain("The Claude Code profile changed since you reviewed this start. Nothing was started. Review it again.");
        expect(refused).toContain('<label class="edit-label" for="run-ticket">Ticket</label>');
        expect(refused).toContain(">Review</button>");

        const problems = renderToStaticMarkup(
            <StartFormView
                runs={runs([])}
                control={{ available: true, agent: "claude-code" }}
                form={form}
                review={{ running: false, preview: { problems: ["There is no folder /work/gone."] } }}
                refused={undefined}
                onChange={() => undefined}
                onBegin={() => undefined}
                onCancel={() => undefined}
            />,
        );
        expect(problems).toContain("There is no folder /work/gone.");
        expect(problems).toContain(">Review</button>");
    });

    test("the form's Review and Cancel buttons call their handlers", () => {
        const calls: string[] = [];
        const tree = StartFormView({
            runs: runs([]),
            control: { available: true, agent: "claude-code" },
            form: { ticket: "ORDERS-12", repo: "", prompt: "" },
            review: undefined,
            refused: undefined,
            onChange: (patch) => calls.push(`change:${JSON.stringify(patch)}`),
            onBegin: () => calls.push("review"),
            onCancel: () => calls.push("cancel"),
        });
        buttonWithText(tree, "Review").props.onClick();
        buttonWithText(tree, "Cancel").props.onClick();
        expect(calls).toEqual(["review", "cancel"]);
    });
});

const TICKET: UiTicket = {
    key: "ORDERS-12",
    workflow: {
        name: "orders",
        stage: "build",
        stageSince: NOW,
        startedAt: NOW,
        stages: ["plan", "build"],
        history: [],
    },
    holds: [],
    repos: [],
    scenarios: [],
    files: [],
};

describe("a ticket's runs", () => {
    test("lists only its own runs, newest first, with a way to start another", () => {
        const data = runs([
            run({ id: ID_A, ticket: "ORDERS-12", state: "running", agent: "claude-code" }),
            run({ id: ID_B, ticket: "orders-12", state: "finished", agent: "claude-code", canReply: true }),
            run({ id: ID_C, ticket: "ORDERS-99", state: "finished", agent: "claude-code" }),
        ]);
        const html = renderToStaticMarkup(
            <TicketView
                ticket={TICKET}
                doc={undefined}
                revision={0}
                waiting={[]}
                runs={data}
                onOpenRun={() => undefined}
                onStartRun={() => undefined}
            />,
        );
        expect(html).toContain('<section class="tv-runs" aria-labelledby="tv-runs-title">');
        expect(html).toContain('<h2 class="label group-title" id="tv-runs-title">Runs <span class="num">2</span>');
        expect(html).toContain(">Start a run</button>");
        expect(html).toContain('<ul class="run-list" aria-label="Runs on ORDERS-12">');
        expect(html).toContain("0b3f2a52");
        expect(html).toContain("1c4e6a70");
        expect(html).not.toContain("2d5f7b81");
        expect(html).toContain('<button type="button" class="run-item">');
        expect(html).toContain("orders-api");
    });

    test("with no run yet, offers to start one; with none and none can be started, shows nothing", () => {
        const data = runs([run({ id: ID_C, ticket: "ORDERS-99" })]);
        const empty = renderToStaticMarkup(
            <TicketView
                ticket={TICKET}
                doc={undefined}
                revision={0}
                waiting={[]}
                runs={data}
                onOpenRun={() => undefined}
                onStartRun={() => undefined}
            />,
        );
        expect(empty).toContain("No agent has worked on this ticket yet.");
        expect(empty).toContain(">Start a run</button>");

        const noStart = renderToStaticMarkup(
            <TicketView
                ticket={TICKET}
                doc={undefined}
                revision={0}
                waiting={[]}
                runs={data}
                onOpenRun={() => undefined}
            />,
        );
        expect(noStart).not.toContain("tv-runs");

        const noRuns = renderToStaticMarkup(
            <TicketView
                ticket={TICKET}
                doc={undefined}
                revision={0}
                waiting={[]}
                onOpenRun={() => undefined}
                onStartRun={() => undefined}
            />,
        );
        expect(noRuns).not.toContain("tv-runs");
    });
});
