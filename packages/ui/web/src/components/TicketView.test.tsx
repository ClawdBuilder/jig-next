// A ticket opened from Operations: its existing document reader shows the chosen synthetic document, and the quiet
// return control appears only when the view was opened from Operations.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import type { UiTicket, UiTicketFile } from "../../../src/types.ts";
import type { Loaded } from "../hooks.ts";

const hooks = vi.hoisted(() => ({
  file: {
    data: {
      name: "evidence/check.txt",
      content: "The synthetic check passed.",
      size: 27,
      updatedAt: "2026-03-04T11:40:00.000Z",
    },
    error: undefined,
    loading: false,
    updatedAt: "2026-03-04T11:40:00.000Z",
  } as Loaded<UiTicketFile>,
}));

vi.mock("../hooks.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hooks.ts")>();
  return { ...actual, useJson: () => hooks.file };
});

import { TicketView } from "./TicketView.tsx";

const TICKET: UiTicket = {
  key: "ORDERS-12",
  workflow: {
    name: "orders",
    stage: "build",
    stageSince: "2026-03-04T11:00:00.000Z",
    startedAt: "2026-03-04T10:00:00.000Z",
    stages: ["plan", "build", "review"],
    history: [],
  },
  holds: [],
  repos: [{ root: "/work/orders-api", name: "orders-api" }],
  scenarios: [],
  files: [
    { name: "plan.md", size: 20, updatedAt: "2026-03-04T10:00:00.000Z" },
    { name: "evidence/check.txt", size: 27, updatedAt: "2026-03-04T11:40:00.000Z" },
  ],
};

describe("a ticket's document route from Operations", () => {
  test("opens the chosen document in the existing reader and keeps a way back to Operations", () => {
    const html = renderToStaticMarkup(
      <TicketView
        ticket={TICKET}
        doc="evidence/check.txt"
        revision={0}
        waiting={[]}
        onBack={() => undefined}
      />,
    );
    expect(html).toContain('<h2 class="doc-tab mono" title="evidence/check.txt">evidence/check.txt</h2>');
    expect(html).toContain("The synthetic check passed.");
    expect(html).toContain('<button type="button" class="conn-back tv-back">');
    expect(html).toContain("Operations");
    // The existing ticket folder tab and sidebar documents stay as they were.
    expect(html).toContain('<h1 class="folder-tab mono">ORDERS-12</h1>');
  });

  test("keeps the document reader unchanged when opened without Operations", () => {
    const html = renderToStaticMarkup(
      <TicketView ticket={TICKET} doc="plan.md" revision={0} waiting={[]} />,
    );
    expect(html).toContain('<h1 class="folder-tab mono">ORDERS-12</h1>');
    expect(html).not.toContain("conn-back tv-back");
  });
});
