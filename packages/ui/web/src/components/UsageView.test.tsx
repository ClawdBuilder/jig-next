// The Usage page, rendered on the server side as the other components are: the cached and not cached columns side by side,
// the cost with a star where a price is missing, texts from the report as text, and the sessions cut at 25 until asked.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { UiUsage } from "../../../src/types.ts";
import { UsageReportView } from "./UsageView.tsx";

const row = (key: string, patch: Partial<UiUsage["total"]> = {}) => ({
  key,
  turns: 2,
  input: 1000,
  cacheWrite: 2000,
  cacheWrite1h: 500,
  cacheRead: 4_000_000,
  output: 300,
  tokens: 4_003_300,
  cacheHitPct: 99.9,
  cost: 1.5,
  unpriced: 0,
  ...patch,
});

const session = (key: string, patch: Partial<UiUsage["bySession"][number]> = {}) => ({
  ...row(key),
  agent: "claude-code",
  first: "2026-03-01T10:00:00.000Z",
  last: "2026-03-01T11:00:00.000Z",
  models: ["claude-sonnet-5-5"],
  ...patch,
});

const report = (patch: Partial<UiUsage> = {}): UiUsage => ({
  schema: 1,
  month: "2026-03",
  total: row("total", { turns: 4, cost: 3 }),
  byModel: [row("claude-sonnet-5-5"), row("claude-opus-5-5")],
  byAgent: [row("claude-code"), row("opencode")],
  byTicket: [],
  byDay: [],
  bySession: [session("s-a", { ticket: "ORDERS-12" }), session("s-b", { agent: "opencode" })],
  sessions: 2,
  unpricedModels: [],
  skippedLines: 0,
  skippedFiles: 0,
  ...patch,
});

const page = (value: UiUsage): string => renderToStaticMarkup(<UsageReportView report={value} />);

describe("the Usage page", () => {
  test("heads the month with its cost, turns, sessions, tokens and cache hit", () => {
    const html = page(report());
    expect(html).toContain('<b class="num">$3.00</b> cost');
    expect(html).toContain('<b class="num">4</b> turns');
    expect(html).toContain('<b class="num">2</b> sessions');
    expect(html).toContain('<b class="num">4,003,300</b> tokens');
    expect(html).toContain('cache hit <b class="num">99.9%</b>');
  });

  test("puts what was not cached beside what the cache took and gave, with the total and the cost last", () => {
    const html = page(report());
    const heads = [...html.matchAll(/<th class="label r">([^<]*)<\/th>/g)].map((match) => match[1]);
    expect(heads.slice(0, 7)).toEqual(["Input", "Cache write", "Cache read", "Output", "Total", "Cache hit", "Cost"]);
    expect(html).toContain('<td class="r num">1,000</td><td class="r num">2,000</td><td class="r num">4,000,000</td><td class="r num">300</td>');
    expect(html).toContain("&quot;Input&quot; is only what was not cached");
  });

  test("has a table for the month, the models, the agents and the sessions, and one for tickets only when there are some", () => {
    const html = page(report());
    for (const title of ["Month", "By model", "By agent", "By session, dearest first (2)"]) expect(html).toContain(`aria-label="${title}"`);
    expect(html).not.toContain('aria-label="By ticket"');
    expect(page(report({ byTicket: [row("ORDERS-12")] }))).toContain('aria-label="By ticket"');
    expect(html).toContain('class="cell-clip mono" title="claude-sonnet-5-5"');
  });

  test("shows a session's ticket, agent and times, and the models it used on hover", () => {
    const html = page(report());
    expect(html).toContain('<td class="mono">ORDERS-12</td>');
    expect(html).toContain('<td class="mono">–</td>');
    expect(html).toContain('title="s-a\nclaude-sonnet-5-5"');
  });

  test("marks a cost that leaves turns out, and says which models need a price", () => {
    const html = page(
      report({
        byModel: [row("acme-model-1", { cost: 0, unpriced: 2 })],
        total: row("total", { unpriced: 2 }),
        unpricedModels: ["acme-model-1"],
      }),
    );
    expect(html).toContain('<span class="usage-star" title="2 turns without a price: their cost is not in this">*</span>');
    expect(html).toContain("2 turns without a price, so the cost leaves them out:");
    expect(html).toContain('<span class="mono">acme-model-1</span>');
    expect(html).toContain('<code class="mono">usage.prices</code>');
    expect(page(report())).not.toContain("usage-star");
  });

  test("renders a model's or session's name as text, never as markup", () => {
    const html = page(report({ byModel: [row("<img src=x onerror=alert(1)>")], bySession: [session("<script>alert(1)</script>")], sessions: 1 }));
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  test("lists the 25 dearest sessions and offers the rest", () => {
    const many = Array.from({ length: 40 }, (_, index) => session(`s-${String(index).padStart(2, "0")}`));
    const html = page(report({ bySession: many, sessions: 40 }));
    expect(html.match(/<tr><td class="cell-clip mono" title="s-/g)?.length).toBe(25);
    expect(html).toContain("Show all 40");
    expect(page(report({ bySession: many.slice(0, 10), sessions: 10 }))).not.toContain("Show all");
  });

  test("says when cheaper sessions are in the totals but not listed", () => {
    const html = page(report({ sessions: 1500 }));
    expect(html).toContain("1,498 cheaper sessions are in the totals but not listed.");
  });

  test("says what was skipped", () => {
    expect(page(report({ skippedLines: 2, skippedFiles: 1 }))).toContain("Left out: 2 lines that are not records and 1 file too large or unreadable.");
  });

  test("a month with nothing says so, and how to count what Claude Code did before", () => {
    const html = page(report({ total: row("total", { turns: 0 }), byModel: [], byAgent: [], bySession: [], sessions: 0 }));
    expect(html).toContain("No usage is recorded for 2026-03");
    expect(html).toContain("jig-v2 usage import claude-code");
    expect(html).not.toContain("usage-table");
  });
});
