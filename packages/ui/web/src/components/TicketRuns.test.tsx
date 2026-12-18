import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { UiRun, UiRuns } from "../../../src/types.ts";
import { TicketRuns } from "./TicketRuns.tsx";

const now = new Date().toISOString();
const active: UiRun = {
  id: "0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11",
  agent: "claude-code",
  ticket: "orders-12",
  state: "running",
  checkout: "/work/orders-api",
  branch: "feat/retry",
  createdAt: now,
  startedAt: now,
  canReply: false,
};
const ended: UiRun = {
  ...active,
  id: "1c4e6a70-9c2d-4e11-8b30-5a6c7d8e9f00",
  state: "stopped",
  reason: "stopped",
  endedAt: now,
  canReply: true,
};

const noop = () => undefined;
function render(list: UiRun[], patch: Partial<Parameters<typeof TicketRuns>[0]> = {}, options: Partial<UiRuns> = {}) {
  return renderToStaticMarkup(
    <TicketRuns
      ticket="ORDERS-12"
      runs={{
        runs: list,
        control: { available: true, agent: active.agent },
        more: false,
        cacheMs: 3_600_000,
        checkouts: [active.checkout],
        ...options,
      }}
      questions={0}
      unavailable={false}
      onOpenRun={noop}
      onStartRun={noop}
      onChanged={noop}
      onContinued={noop}
      {...patch}
    />,
  );
}

describe("the run on a ticket", () => {
  test("a fresh profile offers the start form and no controls for a different ticket", () => {
    const html = render([{ ...active, ticket: "ORDERS-13" }]);
    expect(html).toContain("No agent has worked on this ticket yet.");
    expect(html).toContain(">Start a run</button>");
    expect(html).not.toMatch(/disabled|Stop|Resume|0b3f2a52/);
    expect(render([], {}, { more: true })).toContain("No recent runs for this ticket.");
  });

  test("prefers a live run, identifies the checkout and keeps other runs accessible without a second action", () => {
    const html = render([ended, active]);
    expect(html).toContain("Claude Code is working.");
    expect(html).toContain("orders-api · feat/retry");
    expect(html).toMatch(/disabled=""[^>]*>Start a run/);
    expect(html).toContain(">Stop<span");
    expect(html).toContain("run 0b3f2a52");
    expect(html).toContain("<summary>Other runs (1)</summary>");
    expect(html).toContain("1c4e6a70");
    expect(html).not.toContain("Resume");
  });

  test("a question takes precedence over the agent, and a missing route points to the terminal", () => {
    const html = render([active], { questions: 1 });
    expect(html).toContain("Your turn to answer the question above.");
    expect(html).not.toContain("is working.");
    expect(render([active], { answering: true })).toContain("Waiting for the answer to go through.");
    expect(render([active], { unavailable: true })).toContain("Approvals are unavailable here.");
    expect(render([{ ...active, state: "starting" }])).toContain("Waiting for the agent to start.");
  });

  test("only the latest ended run can offer Resume and the form starts closed", () => {
    const html = render([ended]);
    expect(html).toContain('aria-expanded="false" aria-controls="ticket-reply">Resume');
    expect(html).toContain('id="ticket-reply" hidden=""');
    expect(html).toContain("Your message to the agent");
    expect(html).not.toContain(">Stop");
    const failed = render([{ ...active, state: "failed", endedAt: now }, ended]);
    expect(failed).toContain("Open the run to check the error.");
    expect(failed).not.toMatch(/Resume|textarea|>Stop/);
  });

  test("a disconnected daemon offers commands and no buttons that could send a request", () => {
    const control = { available: false, reason: "The daemon is offline." } as const;
    const running = render([active], {}, { control });
    expect(running).toContain("jig-v2 runs stop 0b3f2a52");
    expect(running).not.toContain(">Stop");
    const stopped = render([ended], {}, { control });
    expect(stopped).toContain("The daemon is offline.");
    expect(stopped).toContain("jig-v2 runs resume 1c4e6a70");
    expect(stopped).not.toContain(">Send</button>");
  });
});
