// A connection's page, rendered on the server side as the other components are: how it connects, the tables and lists of its
// kind, and every setting with its label. The page only looks, so the one control is the way back.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { UiStatus } from "../../../src/types.ts";
import { loaded, row, section, status, vals } from "../connection-fixtures.ts";
import type { Loaded } from "../hooks.ts";
import { ConnectionPage } from "./ConnectionPage.tsx";

/** `null` is a status that has not come yet. */
const page = (id: string, data: UiStatus | null = status(), patch: Partial<Loaded<UiStatus>> = {}): string =>
  renderToStaticMarkup(<ConnectionPage status={loaded(data ?? undefined, patch)} id={id} onBack={() => undefined} />);

describe("a connection's page", () => {
  test("has a way back above a head with its tile, title, address and where it came from", () => {
    const html = page("mongo:staging");
    expect(html.indexOf("conn-back")).toBeLessThan(html.indexOf("<h1"));
    expect(html).toContain('<button type="button" class="conn-back" aria-label="Back to Connections">');
    expect(html).toContain('<span class="conn-arrow" aria-hidden="true">←</span> Connections</button>');
    expect(html).toContain('<h1 class="view-title">Mongo · staging</h1>');
    expect(html).toContain('<p class="conn-page-address">db.example.com:27017</p>');
    expect(html).toContain('<p class="view-meta">Company · 2 yours</p>');
    expect(html).toContain("conn-tile conn-tile-lg");
  });

  test("says how it connects in a list of labels and values, with the environment's kind in words", () => {
    const html = page("mongo:staging");
    expect(html).toContain('<h2 class="label group-title">How it connects</h2>');
    expect(html).toContain("<dt>Address</dt>");
    expect(html).toContain("<dt>User</dt>");
    expect(html).toContain("<dt>Password</dt>");
    expect(html).toContain('<span class="mono">pass:mongo/staging</span><span class="conn-yours">yours</span><span class="chip chip-ask">missing</span>');
    expect(html).toContain('<dt>Environment</dt><dd><span class="mono">staging</span> <span class="text-muted">Test: reads run, writes ask, masked</span></dd>');
  });

  test("lists every setting under its label, and tags only the values that are yours", () => {
    const html = page("mongo:staging");
    // What "How it connects" and "Read limits" say is not listed again, so nothing is left for "Other settings".
    expect(html).not.toContain("Other settings");
    expect(html.match(/<dt>Address<\/dt>/g)).toHaveLength(1);
    expect(html).toContain('<dt>Not readable</dt><dd><span class="mono">billing.cards, *.notes</span></dd>');
    // The company's address has no tag; yours has one, and a value that is yours over the company's says so.
    expect(html).toContain('<dt>User</dt><dd><span class="mono">agent</span><span class="conn-yours">yours</span></dd>');
    expect(html).not.toContain(">company<");
    const over = section("jira", [row("site", vals("", { site: "https://jira.example.com" }, "yours-over-company"))]);
    expect(page("jira", status({}, [over]))).toContain('<span class="conn-yours">yours, over company</span>');
  });

  test("shows a secret's state: quiet text when it is fine, muted when it cannot be checked, a chip when it needs attention", () => {
    const html = page("mongo:prod");
    expect(html).toContain('<span class="mono">pass:mongo/prod</span><span class="state">found</span>');
    const unchecked = section("jira", [row("auth", vals("auth", { token: { text: "op://work/jira/token", secret: "not-checked" } }))], { connector: "jira" });
    expect(page("jira", status({}, [unchecked]))).toContain('<span class="text-muted">not checked</span>');
    expect(page("mongo:staging")).toContain('<span class="chip chip-ask">missing</span>');
  });

  test("tells what is wrong as alerts at the top, before anything else", () => {
    const html = page("mongo:staging");
    expect(html.indexOf('role="alert"')).toBeGreaterThan(0);
    expect(html.indexOf('role="alert"')).toBeLessThan(html.indexOf("How it connects"));
    expect(html).toContain("Password: pass:mongo/staging is not there.");
    const hidden = section("jira", [row("auth", vals("auth", { token: "(hidden: not a secret reference)" }))], {
      connector: "jira",
      problems: ["jira.auth.token: holds a value where a secret reference belongs"],
    });
    expect(page("jira", status({}, [hidden]))).toContain("jira.auth.token: holds a value where a secret reference belongs");
  });

  test("has, for a log store, a table of its environments", () => {
    const html = page("logs");
    expect(html).toContain('<h2 class="label group-title">Environments');
    for (const head of ["Name", "Index or selector", "Filter", "Jig environment", "Kind"]) expect(html).toContain(`<th scope="col">${head}</th>`);
    expect(html).toContain("<td>prod</td><td>app-prod-*</td><td><div>app=orders-api</div></td><td>production</td>");
    expect(html).toContain('<td class="conn-kind" title="Production: reads run, writes are denied"><span class="chip chip-deny">Production</span></td>');
    expect(html).toContain('<td>staging</td><td>app-stg-*</td><td></td><td>staging</td><td class="conn-kind" title="Test: reads run, writes ask, masked">Test</td>');
    expect(page("mongo:prod")).not.toContain("<table");
  });

  test("has, for a Mongo connection, its read limits and services when it has them", () => {
    expect(page("mongo:staging")).toContain('<h2 class="label group-title">Read limits');
    expect(page("mongo:staging")).not.toContain("Services");
    const prod = page("mongo:prod");
    expect(prod).toContain('<h2 class="label group-title">Services');
    expect(prod).toContain("<dt>orders</dt>");
    expect(prod).not.toContain("Read limits");
  });

  test("ends with where the values come from and the command that checks them, and offers no control that writes", () => {
    const html = page("jira");
    expect(html).toContain("These come from jig.json and the files it extends. To change one, edit the file;");
    expect(html).toContain('<code class="cmd-text" title="jig doctor">jig doctor</code>');
    expect(html).toContain("checks it.");
    expect(html.match(/<button/g)?.length).toBe(2);
    expect(html).not.toMatch(/Save|Add connection|Test connection|<input|<textarea|<select/);
    expect(page("jira", status({ commands: [{ label: "Check everything", command: "jig doctor --config-dir /x" }] }))).toContain("jig doctor --config-dir /x");
  });

  test("says that a section was cut short, in a quiet line under the settings", () => {
    const cut = section("ops", [row("a", vals("", { a: "1" })), row("…", vals("", { "…": "11 more rows not shown" }))]);
    expect(page("ops", status({}, [cut]))).toContain('<p class="conn-note">11 more rows not shown</p>');
  });

  test("with an id that is no longer there says so and keeps the way back", () => {
    const html = page("mongo:gone");
    expect(html).toContain("This connection is not there");
    expect(html).toContain("conn-back");
    expect(html).not.toContain("<h1");
    expect(html).not.toContain("All settings");
  });

  test("while it loads, says so; on an older jig, says to update; with an error, says what", () => {
    expect(page("jira", null, { loading: true })).toContain("Loading the connection…");
    expect(page("jira", status({ connections: undefined }))).toContain("This jig is older than the page: update it to see connections.");
    const failed = page("jira", null, { error: "The workbench answered 500." });
    expect(failed).toContain("The workbench answered 500.");
    expect(failed).toContain("conn-back");
  });

  test("shows text from jig.json as text, never as markup", () => {
    const hostile = section("<img src=x onerror=alert(1)>", [row("<b>k</b>", vals("", { "<b>k</b>": "<script>alert(1)</script>" }))]);
    const html = page("<img src=x onerror=alert(1)>", status({}, [hostile]));
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>k");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });
});
