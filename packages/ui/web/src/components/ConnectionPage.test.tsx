// A connection's page, rendered on the server side as the other components are: how it connects, the tables and lists of its
// kind, and every setting with its label. The page only looks: its controls are the way back, the copy button of the command
// that checks the file and, for a connection that can be tested, "Test connection", which asks and never changes.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { UiConnectionTest, UiStatus } from "../../../src/types.ts";
import type { ConnectionTests, TestStates } from "../connection-tests.ts";
import { loaded, row, section, status, vals } from "../connection-fixtures.ts";
import type { Loaded } from "../hooks.ts";
import { ConnectionPage } from "./ConnectionPage.tsx";

/** The tests as the page holds them: none has run, unless `states` says so. */
const testsOf = (states: TestStates = {}, runs: string[] = []): ConnectionTests => ({
  states,
  busy: Object.values(states).some((entry) => entry.running),
  run: (id) => void runs.push(id),
});

/** `null` is a status that has not come yet. */
const page = (
  id: string,
  data: UiStatus | null = status(),
  patch: Partial<Loaded<UiStatus>> = {},
  tests: ConnectionTests = testsOf(),
): string =>
  renderToStaticMarkup(<ConnectionPage status={loaded(data ?? undefined, patch)} id={id} tests={tests} onBack={() => undefined} />);

const FOUND: UiConnectionTest = { ok: true, summary: "Signed in as Dana Reyes", ms: 41, at: new Date().toISOString() };
const REFUSED: UiConnectionTest = {
  ok: false,
  summary: "Jira answered but did not accept the sign-in (401).",
  detail: "Check the token behind auth.token in jig.json.",
  ms: 88,
  at: new Date().toISOString(),
};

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
    expect(html).toContain('<code class="cmd-text" title="jig-v2 doctor">jig-v2 doctor</code>');
    expect(html).toContain("checks it.");
    // The way back, the test and the copy button: no field, and nothing that saves or adds.
    expect(html.match(/<button/g)?.length).toBe(3);
    expect(html).not.toMatch(/Save|Add connection|Apply|Delete|<input|<textarea|<select/);
    expect(page("jira", status({ commands: [{ label: "Check everything", command: "jig doctor --config-dir /x" }] }))).toContain("jig-v2 doctor --config-dir /x");
  });

  test("offers to test a connection that can be tested, in the head, with words that only ask", () => {
    for (const id of ["jira", "mongo:staging", "mongo:prod", "logs"]) {
      const html = page(id);
      expect(html, id).toContain('<button type="button" class="btn" aria-busy="false"');
      expect(html, id).toContain("Test connection</button>");
      expect(html, id).toContain('title="Asks this connection one small question that only reads. Nothing is changed."');
      // The head holds it, below who the connection is and above everything the page lists.
      expect(html.indexOf("conn-test")).toBeGreaterThan(html.indexOf("view-meta"));
      expect(html.indexOf("conn-test")).toBeLessThan(html.indexOf("<div class=\"view-body\">"));
    }
    expect(page("jira")).not.toMatch(/disabled|Testing|conn-test-result|note-deny/);
  });

  test("offers no test for a connection that cannot be tested", () => {
    const git = section("git", [row("protectedBranches", vals("", { protectedBranches: "main" }))]);
    const html = page("git", status({}, [git]));
    expect(html).toContain("conn-back");
    expect(html).not.toContain("Test connection");
    expect(html).not.toContain("conn-test");
  });

  test("while it tests, says so and turns the button off", () => {
    const html = page("jira", status(), {}, testsOf({ jira: { running: true } }));
    expect(html).toContain('aria-busy="true"');
    expect(html).toMatch(/<button type="button" class="btn" disabled=""[^>]*>[^]*Testing…<\/button>/);
    expect(html).not.toContain("Test connection</button>");
    expect(html).not.toContain("conn-test-result");
  });

  test("while another connection is tested, keeps its own button off and says why", () => {
    const html = page("jira", status(), {}, testsOf({ "mongo:staging": { running: true } }));
    expect(html).toMatch(/<button type="button" class="btn" disabled=""/);
    expect(html).toContain("Test connection</button>");
    expect(html).not.toContain("Testing…");
    expect(html).toContain('title="Another connection is being tested."');
  });

  test("shows what a test found as a quiet line with an allow-tone tick, the summary, how long and when", () => {
    const html = page("jira", status(), {}, testsOf({ jira: { running: false, result: FOUND } }));
    expect(html).toContain(
      '<p class="conn-test-result" role="status"><span class="conn-test-ok"><svg',
    );
    expect(html).toContain("<span>Signed in as Dana Reyes</span>");
    expect(html).toContain('<span class="text-muted">· 41 ms · just now</span>');
    expect(html).not.toContain("note-deny");
    expect(html).toContain("Test connection</button>");
    // Another connection's answer is not shown here.
    expect(page("logs", status(), {}, testsOf({ jira: { running: false, result: FOUND } }))).not.toContain("Signed in as");
  });

  test("shows a failure as a deny note with the summary and, under it, what to check", () => {
    const html = page("jira", status(), {}, testsOf({ jira: { running: false, result: REFUSED } }));
    expect(html).toContain('<div class="note-deny" role="alert">');
    expect(html).toContain(
      '<span>Jira answered but did not accept the sign-in (401).<span class="note-more">Check the token behind auth.token in jig.json.</span></span>',
    );
    expect(html).not.toContain("conn-test-result");
    // A failure with no detail is the summary alone, and a time that is not known is left out.
    const plain = page("jira", status(), {}, testsOf({ jira: { running: false, result: { ok: false, summary: "No answer within 20 seconds.", at: FOUND.at } } }));
    expect(plain).toContain("<span>No answer within 20 seconds.</span>");
    expect(plain).not.toContain("note-more");
    // A connector's own words may start in lower case; the note starts with a capital.
    const lower = page("jira", status(), {}, testsOf({ jira: { running: false, result: { ok: false, summary: "no answer from Jira (it timed out).", at: FOUND.at } } }));
    expect(lower).toContain("<span>No answer from Jira (it timed out).</span>");
    const quick = page("jira", status(), {}, testsOf({ jira: { running: false, result: { ok: true, summary: "Reached it", at: FOUND.at } } }));
    expect(quick).toContain('<span class="text-muted">· just now</span>');
  });

  test("shows what the connection said as text, never as markup", () => {
    const hostile: UiConnectionTest = { ok: false, summary: "<img src=x onerror=alert(1)>", detail: "<script>alert(1)</script>", at: FOUND.at };
    const html = page("jira", status(), {}, testsOf({ jira: { running: false, result: hostile } }));
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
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
