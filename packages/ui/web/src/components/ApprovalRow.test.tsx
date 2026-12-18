// The row of an approval question, rendered on the server side as the other components are: what the person is shown,
// and which answers are offered. Everything in a question comes from a gateway, so it is shown as text.
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import { describe, expect, test } from "vitest";
import type { AnswerApi } from "../approvals.ts";
import { questionCount, type AnswerState } from "../model.ts";
import { AnswerContext, ApprovalList, ApprovalRow, Preview } from "./ApprovalRow.tsx";

const question = (patch: Partial<WorkbenchQuestion> = {}): WorkbenchQuestion => ({
  version: 1,
  id: "6f1c1c8e-2a4d-4a39-9d62-5f4f7b1d9a10",
  gatewayPid: 4242,
  agent: "claude-code",
  cwd: "/work/orders-api",
  tool: "git-forge",
  action: "pr create",
  environment: "staging",
  header: "Open a pull request in orders-api",
  summary: "Opens acme/orders-api#12 from feat/retry into main.",
  body: "Adds a **backoff** to the orders client.",
  format: "markdown",
  askedAt: new Date(Date.now() - 120_000).toISOString(),
  expiresAt: new Date(Date.now() + 8 * 60_000).toISOString(),
  choices: ["allow", "allow-session", "decline"],
  passkey: { rpId: "localhost", origin: "http://localhost:4321", credentialIds: ["BwgJ"], challenges: { allow: "BAUG", "allow-session": "AQID" } },
  ...patch,
});

const api = (states: Record<string, AnswerState> = {}, patch: Partial<AnswerApi> = {}): AnswerApi => ({
  states,
  fetched: 1,
  signing: false,
  answer: () => undefined,
  ...patch,
});

const row = (q: WorkbenchQuestion, answers: AnswerApi = api()): string =>
  renderToStaticMarkup(
    <AnswerContext.Provider value={answers}>
      <ApprovalList questions={[q]} label="Questions waiting for you" />
    </AnswerContext.Provider>,
  );

describe("a question's row", () => {
  test("counts only the rows a person can still answer, including a refusal on the next read", () => {
    const waiting = [question({ id: "pending" }), question({ id: "sent", problem: "Try again" }), question({ id: "open" })];
    const states: Record<string, AnswerState> = { pending: { kind: "signing" }, sent: { kind: "sent", revision: 4 } };
    expect(questionCount(waiting, states, 4)).toBe(1);
    expect(questionCount(waiting, states, 5)).toBe(2);
    expect(questionCount(waiting, { ...states, pending: { kind: "sending" } }, 4)).toBe(1);
    expect(questionCount(waiting, { ...states, pending: { kind: "cancelled" } }, 4)).toBe(2);
    expect(questionCount(waiting, { ...states, pending: { kind: "failed", message: "Offline" } }, 5)).toBe(3);
  });

  test("shows the header as the title, the summary, and one muted line with the agent, tool, action, place, age and closing time", () => {
    const html = row(question());
    expect(html).toContain('<p class="row-title">Open a pull request in orders-api</p>');
    expect(html).toContain("Opens acme/orders-api#12 from feat/retry into main.");
    expect(html).toContain("claude-code · ");
    expect(html).toContain('<code class="mono">git-forge pr create</code>');
    expect(html).toContain("staging");
    expect(html).toContain("asked 2 min ago");
    expect(html).toContain("closes in 8 min");
    expect(html).toContain('<span class="tile" data-tone="ask">');
  });

  test("offers Go ahead, Allow for this session when the gateway offered it, and Don't", () => {
    const html = row(question());
    expect(html).toContain('class="btn btn-primary"');
    for (const word of ["Go ahead", "Allow for this session", "Don&#x27;t"]) expect(html).toContain(word);
    const narrow = row(question({ choices: ["allow", "decline"] }));
    expect(narrow).toContain("Go ahead");
    expect(narrow).not.toContain("Allow for this session");
  });

  test("names each button's question for a screen reader, so rows are told apart", () => {
    const html = row(question());
    expect(html).toContain('aria-label="Go ahead: Open a pull request in orders-api"');
    expect(html).toContain('aria-label="Don&#x27;t: Open a pull request in orders-api"');
  });

  test("keeps its details closed until they are asked for, with a toggle the keyboard reaches", () => {
    const html = row(question());
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Show details");
    expect(html).not.toContain("backoff");
    expect(row(question({ body: undefined }))).not.toContain("aria-expanded");
  });

  test("shows each state in words, and waits while an answer is in flight", () => {
    expect(row(question(), api({ [question().id]: { kind: "signing" } }))).toContain("Waiting for your passkey…");
    expect(row(question(), api({ [question().id]: { kind: "sent", revision: 1 } }))).toContain("Sent. Waiting for the agent&#x27;s gateway…");
    expect(row(question(), api({ [question().id]: { kind: "cancelled" } }))).toContain("Passkey cancelled. Nothing was sent.");
    const busy = row(question(), api({ [question().id]: { kind: "sent", revision: 1 } }));
    expect(busy.match(/disabled=""/g)?.length).toBe(3);
    const idle = row(question());
    expect(idle).not.toContain("disabled");
  });

  test("keeps another row's passkey prompt from being opened over this one's, but still lets a no through", () => {
    const html = row(question(), api({}, { signing: true }));
    expect(html.match(/disabled=""/g)?.length).toBe(2);
  });

  test("tells a problem the gateway wrote as an alert", () => {
    const html = row(question({ problem: "The passkey could not be verified." }));
    expect(html).toContain('role="alert"');
    expect(html).toContain("The passkey could not be verified.");
  });

  test("shows a question that has closed as closed, with no answer left to give", () => {
    const html = row(question({ expiresAt: new Date(Date.now() - 1000).toISOString() }));
    expect(html).toContain("closed");
    expect(html.match(/disabled=""/g)?.length).toBe(3);
  });

  test("shows text from a gateway as text, never as markup", () => {
    const html = row(question({ header: "<img src=x onerror=alert(1)>", summary: "<script>alert(1)</script>", agent: "<b>agent</b>" }));
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>agent");
    expect(html).toContain("&lt;img src=x");
  });
});

describe("a question's details", () => {
  const preview = (q: WorkbenchQuestion): string => renderToStaticMarkup(<Preview question={q} />);

  test("are Markdown as the page's own safe renderer shows it", () => {
    const html = preview(question({ body: "Adds a **retry**.\n\n<script>alert(1)</script>" }));
    expect(html).toContain("<strong>retry</strong>");
    expect(html).not.toContain("<script>");
  });

  test("are mono text for a diff and for plain text, as written", () => {
    const diff = "--- a/client.ts\n+++ b/client.ts\n@@ -1 +1 @@\n-old <b>\n+new\n";
    for (const format of ["diff", "text", undefined] as const) {
      const html = preview(question({ body: diff, format }));
      expect(html).toContain('<pre class="md-code aprow-pre">');
      expect(html).toContain("-old &lt;b&gt;");
      expect(html).not.toContain("<b>");
    }
  });
});

describe("a row on its own", () => {
  test("renders with no answers given by the page, with buttons that do nothing", () => {
    expect(renderToStaticMarkup(<ApprovalRow question={question()} />)).toContain("Go ahead");
  });
});
