// The sidebar's current item, rendered on the server side as the other components are.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { View } from "../view.ts";
import { Sidebar } from "./Sidebar.tsx";

const sidebar = (view: View): string =>
  renderToStaticMarkup(<Sidebar view={view} onView={() => undefined} tickets={[]} openKey={undefined} changed={new Set()} inboxCount={0} errorCount={0} />);

/** The nav items that are marked as the current page. */
const current = (html: string): string[] => [...html.matchAll(/<button[^>]*aria-current="page"[^>]*>.*?<span class="nav-label">([^<]*)<\/span>/g)].map((match) => match[1] ?? "");

describe("the sidebar", () => {
  test("marks the open view's item as the current page", () => {
    expect(current(sidebar({ kind: "board" }))).toEqual(["Board"]);
    expect(current(sidebar({ kind: "connections" }))).toEqual(["Connections"]);
    expect(current(sidebar({ kind: "plugins" }))).toEqual(["Plugins"]);
    expect(current(sidebar({ kind: "usage" }))).toEqual(["Usage"]);
  });

  test("keeps Connections current while one connection's page is open", () => {
    expect(current(sidebar({ kind: "connection", id: "mongo:staging" }))).toEqual(["Connections"]);
  });
});
