// The sidebar's current item, rendered on the server side as the other components are.
import { isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { View } from "../view.ts";
import { Sidebar } from "./Sidebar.tsx";

const sidebar = (view: View, patch: Partial<Parameters<typeof Sidebar>[0]> = {}): string =>
  renderToStaticMarkup(
    <Sidebar
      view={view}
      onView={() => undefined}
      tickets={[]}
      openKey={undefined}
      changed={new Set()}
      inboxCount={0}
      errorCount={0}
      {...patch}
    />,
  );

/** The nav items that are marked as the current page. */
const current = (html: string): string[] => [...html.matchAll(/<button[^>]*aria-current="page"[^>]*>.*?<span class="nav-label">([^<]*)<\/span>/g)].map((match) => match[1] ?? "");

describe("the sidebar", () => {
  test("pairs the local tab icon with a single accessible brand name", () => {
    const html = sidebar({ kind: "inbox" });
    expect(html).toMatch(/<img [^>]*src="\/favicon\.svg"[^>]*alt=""/);
    expect(html).toContain('class="wordmark">Jig</span>');
  });

  test("marks the open view's item as the current page", () => {
    expect(current(sidebar({ kind: "board" }))).toEqual(["Board"]);
    expect(current(sidebar({ kind: "connections" }))).toEqual(["Connections"]);
    expect(current(sidebar({ kind: "plugins" }))).toEqual(["Plugins"]);
    expect(current(sidebar({ kind: "usage" }))).toEqual(["Usage"]);
  });

  test("keeps Connections current while one connection's page is open", () => {
    expect(current(sidebar({ kind: "connection", id: "mongo:staging" }))).toEqual(["Connections"]);
  });

  test("shows Runs only when this workbench has them, and keeps it current on the list or a run", () => {
    expect(sidebar({ kind: "ticket" })).not.toContain('<span class="nav-label">Runs</span>');
    const list = sidebar({ kind: "runs" }, { onOpenRuns: () => undefined });
    expect(current(list)).toEqual(["Runs"]);
    expect(current(sidebar({ kind: "run", id: "0b3f2a52" }, { onOpenRuns: () => undefined }))).toEqual(["Runs"]);
    expect(list).toContain('<span class="nav-label">Runs</span>');
  });

  test("shows how many runs are going beside Runs, and none when none goes", () => {
    const going = sidebar({ kind: "runs" }, { onOpenRuns: () => undefined, runsGoing: 2 });
    expect(going).toContain('<span class="count" title="2 going">2</span>');
    expect(sidebar({ kind: "runs" }, { onOpenRuns: () => undefined, runsGoing: 0 })).not.toContain("going</span>");
    expect(sidebar({ kind: "runs" }, { onOpenRuns: () => undefined, runsGoing: undefined })).not.toContain("going</span>");
  });

  test("keeps the existing navigation entries and adds Operations only when the host has runs", () => {
    const plain = sidebar({ kind: "ticket" });
    for (const label of ["Inbox", "Board", "Activity", "Usage", "Connections", "Plugins"]) {
      expect(plain).toContain(`<span class="nav-label">${label}</span>`);
    }
    expect(plain).not.toContain('<span class="nav-label">Operations</span>');
    expect(plain).not.toContain('<span class="nav-label">Runs</span>');
    const withOperations = sidebar(
      { kind: "operations" },
      { onOpenRuns: () => undefined, onOpenOperations: () => undefined },
    );
    expect(current(withOperations)).toEqual(["Operations"]);
    expect(withOperations).toContain('<span class="nav-label">Runs</span>');
    expect(withOperations).toContain('<span class="nav-label">Operations</span>');
    expect(current(sidebar({ kind: "board" }, { onOpenOperations: () => undefined }))).toEqual(["Board"]);
  });

  test("opens the Runs list from its nav item", () => {
    const calls: string[] = [];
    const tree = Sidebar({
      view: { kind: "ticket" },
      onView: (next) => calls.push(next.kind),
      tickets: [],
      openKey: undefined,
      changed: new Set(),
      inboxCount: 0,
      errorCount: 0,
      onOpenRuns: () => calls.push("runs"),
    }) as ReactElement<{ children?: ReactNode }>;
    const find = (node: ReactNode): ReactElement<{ label?: string; onSelect?: () => void; children?: ReactNode }> | undefined => {
      if (Array.isArray(node)) {
        for (const child of node) {
          const found = find(child);
          if (found !== undefined) return found;
        }
        return undefined;
      }
      if (!isValidElement(node)) return undefined;
      const element = node as ReactElement<{ label?: string; onSelect?: () => void; children?: ReactNode }>;
      if (element.props.label === "Runs") return element;
      return find(element.props.children);
    };
    const item = find(tree);
    if (item === undefined) throw new Error("Runs item not found");
    item.props.onSelect?.();
    expect(calls).toEqual(["runs"]);
  });
});
