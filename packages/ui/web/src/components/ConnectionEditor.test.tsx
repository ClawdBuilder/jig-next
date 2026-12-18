// The form, the review and the notes around them, rendered on the server side as the other components are: what each connector's
// form shows, what a lock does to it, what a credential field offers, and what a review says. The requests themselves are
// tested in connection-edit-flow.test.ts; what the form sends, in connection-edit.test.ts.
import { isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { UiConnectionForm, UiConnectionSaved, UiEnvironment } from "../../../src/types.ts";
import { loaded, row, section, status, vals } from "../connection-fixtures.ts";
import type { ReviewEntry } from "../connection-edit-flow.ts";
import type { ConnectionTests } from "../connection-tests.ts";
import { ConnectionPage } from "./ConnectionPage.tsx";
import type { PageEdit } from "./ConnectionPage.tsx";
import { ConnectionsView } from "./ConnectionsView.tsx";
import type { ViewEdit } from "./ConnectionsView.tsx";
import { EditorForm } from "./ConnectionEditor.tsx";
import { Diff, Review, SavedNote } from "./ConnectionReview.tsx";
import type { EditorHost } from "./ConnectionReview.tsx";

const ENVIRONMENTS: UiEnvironment[] = [
  { name: "local", kind: "local", masked: false },
  { name: "external", kind: "external", masked: false },
  { name: "staging", kind: "test", masked: true },
  { name: "prod", kind: "production", masked: true },
];

const formOf = (patch: Partial<UiConnectionForm> = {}): UiConnectionForm => ({
  connector: "jira",
  id: "jira",
  exists: true,
  own: true,
  values: { site: "https://jira.example.com", auth: { email: "casey@example.com", token: "pass:work/jira" } },
  defaults: {},
  locked: [],
  environments: ENVIRONMENTS,
  secretBackends: ["pass", "env"],
  ...patch,
});

const HOST: EditorHost = { canTestDraft: true, testsBusy: false, onSaved: () => undefined, onCancel: () => undefined };
const form = (value: UiConnectionForm, host: EditorHost = HOST): string => renderToStaticMarkup(<EditorForm form={value} host={host} />);

describe("the form of a Jira site", () => {
  const html = form(formOf());

  test("is labelled, holds the person's own values and offers the review first", () => {
    expect(html).toContain('aria-label="Change the jira site"');
    expect(html).toContain('<label class="edit-label" for="f-site">Site</label>');
    expect(html).toContain('value="https://jira.example.com"');
    expect(html).toContain('value="casey@example.com"');
    expect(html).toContain('value="pass:work/jira"');
    expect(html.indexOf("Review changes")).toBeLessThan(html.indexOf("Cancel"));
    expect(html).toContain("Nothing is written until you review the changes and press Save.");
  });

  test("never shows a Save before there is a review, and never writes by itself", () => {
    expect(html).not.toContain(">Save<");
    expect(html).not.toContain("edit-review");
  });

  test("offers Test this draft only where the workbench can, and not while another test runs", () => {
    expect(html).toContain("Test this draft");
    expect(form(formOf(), { ...HOST, canTestDraft: false })).not.toContain("Test this draft");
    const busy = form(formOf(), { ...HOST, testsBusy: true });
    expect(busy).toMatch(/<button[^>]*disabled=""[^>]*title="Another connection is being tested\."/);
  });

  test("offers Remove only for a connection the person's own file has", () => {
    expect(html).toContain("Remove connection");
    expect(form(formOf({ own: false }))).not.toContain("Remove connection");
    expect(form(formOf({ exists: false, own: false, id: undefined, values: {} }))).not.toContain("Remove connection");
  });

  test("takes a reference where a credential goes, says what may start one, and keeps the field plain text", () => {
    expect(html).toMatch(/<input id="f-auth-token" class="field edit-input mono" type="text"[^>]*value="pass:work\/jira"/);
    expect(html).toContain("A reference to where the secret is kept (pass: env:), never the secret.");
    expect(html).not.toContain('type="password"');
    expect(html).toContain('autoComplete="off"');
    expect(html).toContain('spellCheck="false"');
  });
});

describe("a credential the page was not given", () => {
  const kept = formOf({ values: { site: "https://jira.example.com", auth: { email: "casey@example.com", token: { keep: true } } } });
  const html = form(kept);

  test("is said to be kept, with a way to replace it, and has no field that holds a value", () => {
    expect(html).toContain("Kept as it is in jig.json, not shown");
    expect(html).toMatch(/<button id="f-auth-token" type="button" class="btn">Replace<\/button>/);
    expect(html).not.toContain('<input id="f-auth-token"');
  });
});

describe("what the company gives and locks", () => {
  test("a company's value is what the field holds, with a lock where it is locked and the secret it hides said to be its", () => {
    const html = form(
      formOf({
        values: {},
        exists: true,
        defaults: { site: "https://company.example.com", auth: { token: { keep: true } } },
        locked: ["site"],
      }),
    );
    expect(html).toMatch(/<input id="f-site"[^>]*disabled=""[^>]*value="https:\/\/company.example.com"/);
    expect(html).toContain("Locked by your company");
    expect(html).toContain("conn-lock");
    // A locked field has no line about entering another value, and a secret the company hides is not one of yours to keep.
    expect(html).not.toContain("until you enter another");
    expect(html).toContain("Set by your company, not shown");
    expect(html).not.toContain("Kept as it is in jig.json");
  });

  test("a value of the company's that is not locked says it keeps following the company, until another is entered", () => {
    const html = form(formOf({ values: {}, defaults: { site: "https://company.example.com", auth: { email: "a@example.com", token: "pass:work/t" } } }));
    expect(html).toMatch(/<input id="f-site"[^>]*value="https:\/\/company.example.com"/);
    expect(html).toContain("It stays your company&#x27;s until you enter another.");
    const own = form(formOf({ values: { site: "https://mine.example.com" }, defaults: { site: "https://company.example.com" } }));
    expect(own).toContain('Your company&#x27;s: <span class="mono">https://company.example.com</span>');
    expect(own).not.toContain("until you enter another");
  });

  test("a locked choice shows the company's value as the choice", () => {
    const html = form(formOf({ defaults: { environment: "external" }, locked: ["environment"] }));
    expect(html).toMatch(/<select id="f-environment"[^>]*disabled=""/);
    expect(html).toContain('<option value="external" selected="">external</option>');
  });

  test("a locked group locks the choice of how to sign in and its fields", () => {
    const html = form(formOf({ locked: ["auth"] }));
    expect(html).toMatch(/<select id="f-auth-method"[^>]*disabled=""/);
    expect(html).toMatch(/<input id="f-auth-token"[^>]*disabled=""/);
    expect(html).not.toMatch(/<input id="f-site"[^>]*disabled=""/);
    expect(html).not.toContain("Keep what jig.json has");
  });

  test("a form locked whole says so, has no fields and no review, and still allows a test and Cancel", () => {
    const html = form(formOf({ locked: [""] }));
    expect(html).toContain("Your company locks this connection");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("Review changes");
    expect(html).toContain("Test this draft");
    expect(html).toContain("Cancel");
  });
});

describe("a new connection", () => {
  test("marks what a new connection needs, and has no Remove", () => {
    const html = form(formOf({ exists: false, own: false, id: undefined, values: {}, connector: "jira" }));
    expect(html).toContain('aria-label="Add a jira site"');
    expect(html).toContain("New jira site");
    expect(html).not.toContain("Remove connection");
    expect(html).toContain('placeholder="https://jira.example.com"');
  });

  test("marks the fields a new connection needs, for the eye and for a screen reader, and not those of one that exists", () => {
    const html = form(formOf({ exists: false, own: false, id: undefined, values: {} }));
    expect(html).toContain('for="f-site">Site<span aria-hidden="true"> *</span><span class="sr-only"> (required)</span></label>');
    expect(html).not.toContain("Environment<span aria-hidden");
    expect(form(formOf())).not.toContain("(required)");
    // The company gives it, so the person need not.
    const given = form(formOf({ exists: false, own: false, id: undefined, values: {}, defaults: { site: "https://company.example.com" } }));
    expect(given).toContain('for="f-site">Site</label>');
  });

  test("Mongo: picks the environment, with a new one on offer, and takes the password as a reference", () => {
    const html = form(
      formOf({ connector: "mongo", id: undefined, environment: undefined, exists: false, own: false, values: {} }),
    );
    expect(html).toContain('<option value="staging" selected="">staging (test)</option>');
    expect(html).toContain('<option value="">Pick one</option>');
    expect(html).not.toContain("local (local)");
    expect(html).toContain("A new environment…");
    expect(html).toMatch(/<input id="f-connection-password" class="field edit-input mono"/);
    expect(html).toContain("No user or password here: they have their own fields.");
  });

  test("Mongo: one that exists keeps its environment, which is shown and not chosen", () => {
    const html = form(
      formOf({
        connector: "mongo",
        id: "mongo:staging",
        environment: "staging",
        values: { connection: { uri: "mongodb://db.example.com", user: "agent", password: { keep: true } } },
      }),
    );
    expect(html).toContain('<span class="mono">staging</span>');
    expect(html).not.toContain("A new environment");
    expect(html).toContain('value="mongodb://db.example.com"');
  });

  test("Mongo: several connections by name are left for a hand edit, with a way to test or remove", () => {
    const html = form(
      formOf({
        connector: "mongo",
        id: "mongo:staging",
        environment: "staging",
        values: { connection: { primary: { uri: "mongodb://a.example.com", user: "u", password: "pass:a" } } },
      }),
    );
    expect(html).toContain("several connections by name");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("Review changes");
    expect(html).toContain("Remove connection");
  });
});

describe("a connection that comes from the company's file", () => {
  const relay = formOf({
    own: false,
    values: {},
    defaults: { site: "https://jira.example.com", environment: "jira", auth: { transport: "relay" } },
    environments: [...ENVIRONMENTS, { name: "jira", kind: "external", masked: false }],
  });

  test("Jira opens on the company's relay and environment, not on a way to sign in nobody chose", () => {
    const html = form(relay);
    expect(html).toContain('aria-label="Change the jira site"');
    expect(html).toContain('<option value="transport" selected="">A transport or relay that holds the session</option>');
    expect(html).not.toContain('<option value="cloud" selected="">');
    expect(html).toMatch(/<input id="f-auth-transport"[^>]*value="relay"/);
    expect(html).toContain('<option value="jira" selected="">jira (external)</option>');
    expect(html).not.toContain('<option value="" selected="">Default (external)</option>');
    expect(html).toMatch(/<input id="f-site"[^>]*value="https:\/\/jira.example.com"/);
    expect(html).not.toContain("Remove connection");
  });

  test("an environment nobody defined is still the choice shown", () => {
    const html = form(formOf({ values: {}, defaults: { environment: "jira" } }));
    expect(html).toContain('<option value="jira" selected="">jira (not defined)</option>');
  });

  test("the log store's table lists the company's environments, with a name and a remove that are fixed", () => {
    const html = form(
      formOf({
        connector: "logs",
        id: "logs",
        own: false,
        values: {},
        defaults: {
          backend: { url: "https://search.example.com:9200", transport: "relay" },
          environments: { prod: { index: "app-prod-*" }, dev: { index: "app-dev-*" }, qa: { index: "app-qa-*" } },
        },
      }),
    );
    for (const name of ["prod", "dev", "qa"]) {
      expect(html).toMatch(new RegExp(`<input[^>]*aria-label="Environment name"[^>]*disabled=""[^>]*value="${name}"`));
      expect(html).toMatch(new RegExp(`<button[^>]*aria-label="Remove ${name}"[^>]*disabled=""`));
    }
    expect(html).toContain('value="app-dev-*"');
    expect(html).toContain('<option value="transport" selected="">A transport or relay</option>');
    expect(html).not.toContain("No environment of your own yet.");
  });
});

describe("the form of a log store", () => {
  const store = formOf({
    connector: "logs",
    id: "logs",
    values: {
      backend: { url: "https://search.example.com:9200", auth: { apiKey: "pass:work/es" } },
      environments: { staging: { index: "app-staging-*", filter: { service: ["orders"] } } },
    },
    defaults: { environments: { prod: { index: "app-prod-*" } } },
  });

  test("lists its environments as rows to edit, add and remove", () => {
    const html = form(store);
    expect(html).toContain("Index pattern");
    expect(html).toContain('value="staging"');
    expect(html).toContain('value="app-staging-*"');
    expect(html).toContain('aria-label="Remove staging"');
    expect(html).toContain("Add an environment");
    // The company's own environment is a row too: its name cannot be changed, and it cannot be removed.
    expect(html).toContain('value="prod"');
    expect(html).toMatch(/<input[^>]*aria-label="Environment name"[^>]*disabled=""[^>]*value="prod"/);
    expect(html).toMatch(/<button[^>]*aria-label="Remove prod"[^>]*disabled=""/);
    expect(html).not.toMatch(/<button[^>]*aria-label="Remove staging"[^>]*disabled=""/);
    expect(html).toContain("Your company&#x27;s</p>");
    expect(html).toContain("Filters and the other keys of an environment stay");
  });

  test("a Loki store names a stream selector and a tenant, and no console proxy", () => {
    const loki = form(
      formOf({
        ...store,
        values: {
          backend: { type: "loki", url: "https://loki.example.com", auth: { token: "env:LOKI_TOKEN" } },
          environments: { staging: { selector: '{app="orders"}' } },
        },
      }),
    );
    expect(loki).toContain("Stream selector");
    expect(loki).toContain("Tenant");
    expect(loki).not.toContain("Console proxy path");
    expect(loki).not.toContain("Index pattern");
    expect(loki).toContain('value="{app=&quot;orders&quot;}"');
  });

  test("environments the company locks have no way to add or remove", () => {
    const html = form(formOf({ ...store, locked: ["environments"] }));
    expect(html).not.toContain("Add an environment");
    expect(html).toMatch(/<button type="button" class="btn btn-icon" aria-label="Remove staging"[^>]*disabled=""/);
  });
});

describe("a review", () => {
  const entry = (patch: Partial<ReviewEntry> = {}): ReviewEntry => ({
    running: false,
    key: "k",
    preview: {
      diff: "--- jig.json (now)\n+++ jig.json (after Save)\n@@ -1,3 +1,3 @@\n {\n-  \"a\": 1,\n+  \"a\": 2,\n }\n",
      warnings: [],
      problems: [],
      token: "t".repeat(32),
      file: "/home/dev/.config/jig/jig.json",
    },
    ...patch,
  });
  const review = (patch: Partial<ReviewEntry> = {}, saving: { running: boolean; error?: string } = { running: false }, canSave = true, removing = false): string =>
    renderToStaticMarkup(<Review entry={entry(patch)} removing={removing} save={saving} canSave={canSave} onSave={() => undefined} onBack={() => undefined} />);

  test("shows the diff line by line, and where it will write", () => {
    const html = review();
    expect(html).toContain('aria-label="The changes to jig.json"');
    expect(html).toContain('<span class="diff-line diff-del">-  &quot;a&quot;: 1,</span>');
    expect(html).toContain('<span class="diff-line diff-add">+  &quot;a&quot;: 2,</span>');
    expect(html).toContain('<span class="diff-line diff-meta">--- jig.json (now)</span>');
    expect(html).toContain('<span class="diff-line diff-meta">@@ -1,3 +1,3 @@</span>');
    expect(html).toContain("/home/dev/.config/jig/jig.json");
    expect(html).toContain("copied to the settings history first");
  });

  test("has a Save only for a review that is clean, and Back to editing always", () => {
    expect(review()).toMatch(/<button type="button" class="btn btn-primary" aria-busy="false">Save<\/button>/);
    expect(review({}, { running: false }, false)).toMatch(/class="btn btn-primary" disabled=""[^>]*>Save</);
    expect(review()).toContain("Back to editing");
    expect(review({}, { running: true })).toContain("Saving…");
  });

  test("keeps its Save and Back to editing controls wired", () => {
    const calls: string[] = [];
    const tree = Review({
      entry: entry(),
      removing: false,
      save: { running: false },
      canSave: true,
      onSave: () => calls.push("save"),
      onBack: () => calls.push("back"),
    });
    const buttons: ReactElement<Record<string, any>>[] = [];
    const walk = (node: ReactNode): void => {
      if (Array.isArray(node)) {
        for (const child of node) walk(child);
        return;
      }
      if (!isValidElement(node)) return;
      const element = node as ReactElement<Record<string, any>>;
      if (element.type === "button") buttons.push(element);
      walk(element.props.children);
    };
    walk(tree);
    const save = buttons.find((button) => button.props.children === "Save");
    const back = buttons.find((button) => button.props.children === "Back to editing");
    if (save === undefined || back === undefined) throw new Error("review buttons not found");
    save.props.onClick();
    back.props.onClick();
    expect(calls).toEqual(["save", "back"]);
  });

  test("puts a problem first as an error and leaves Save off", () => {
    const html = review({ preview: { diff: "", warnings: [], problems: ["jira.site: must start with https"], file: "/x/jig.json" } }, { running: false }, false);
    expect(html).toContain('role="alert"');
    expect(html).toContain("jira.site: must start with https");
    expect(html).not.toContain("edit-diff");
    expect(html).toMatch(/class="btn btn-primary" disabled=""/);
  });

  test("says warnings in the ask colour, and a refusal to save under the buttons", () => {
    const html = review(
      { preview: { diff: "-x\n+y\n", warnings: ["The new environment qa is a test kind: calls there run with less asking."], problems: [], token: "t", file: "/x" } },
      { running: false, error: "jig.json changed since you reviewed this change." },
    );
    expect(html).toContain('<p class="note-ask">');
    expect(html).toContain("calls there run with less asking");
    expect(html.indexOf("jig.json changed since you reviewed")).toBeLessThan(html.indexOf("Back to editing"));
  });

  test("names a removal, and is busy while the preview is asked for", () => {
    expect(review({}, { running: false }, true, true)).toContain("Review: remove this connection");
    const waiting = review({ running: true, preview: undefined });
    expect(waiting).toContain('aria-busy="true"');
    expect(waiting).toContain("Loading the changes");
  });

  test("renders the text of a diff as text", () => {
    const html = renderToStaticMarkup(<Diff text={'+  "x": "<img src=x onerror=alert(1)>"\n'} />);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});

describe("the note after a save", () => {
  test("says what was done and where the old file is kept, as text", () => {
    const saved: UiConnectionSaved = { message: "Saved. New sessions use it.", file: "/x/jig.json", history: "/state/settings-history/2026-12-13T10-00-00Z-jig.json" };
    const html = renderToStaticMarkup(<SavedNote saved={saved} onDismiss={() => undefined} />);
    expect(html).toContain('role="status"');
    expect(html).toContain("Saved. New sessions use it.");
    expect(html).toContain("The file as it was is kept in");
    expect(html).toContain("2026-12-13T10-00-00Z-jig.json");
    expect(html).toContain('aria-label="Dismiss"');
    const first = renderToStaticMarkup(<SavedNote saved={{ message: "Saved.", file: "/x" }} onDismiss={() => undefined} />);
    expect(first).not.toContain("kept in");
  });
});

// Where the form is reached from ----------------------------------------------------------------------------------------------

const testsOf = (busy = false): ConnectionTests => ({ states: {}, busy, run: () => undefined });
const PAGE_EDIT: PageEdit = { canTestDraft: true, canExplain: false, saved: undefined, onSaved: () => undefined, onDismiss: () => undefined };
const VIEW_EDIT: ViewEdit = { ...PAGE_EDIT, testsBusy: false };
const page = (id: string, edit?: PageEdit): string =>
  renderToStaticMarkup(<ConnectionPage status={loaded(status())} id={id} tests={testsOf()} onBack={() => undefined} {...(edit === undefined ? {} : { edit })} />);
const overview = (edit?: ViewEdit, data = status()): string =>
  renderToStaticMarkup(<ConnectionsView status={loaded(data)} onRefresh={() => undefined} onOpen={() => undefined} {...(edit === undefined ? {} : { edit })} />);

describe("a connection's page where the workbench can change connections", () => {
  test("has an Edit button for a card that has a form, and not otherwise", () => {
    expect(page("jira", PAGE_EDIT)).toContain(">Edit</button>");
    expect(page("mongo:staging", PAGE_EDIT)).toContain(">Edit</button>");
    expect(page("logs", PAGE_EDIT)).toContain(">Edit</button>");
    expect(page("jira")).not.toContain(">Edit</button>");
    const other = renderToStaticMarkup(
      <ConnectionPage
        status={loaded(status({}, [section("workflow", [row("ticketsDir", vals("", { ticketsDir: "/srv/tickets" }))])]))}
        id="workflow"
        tests={testsOf()}
        onBack={() => undefined}
        edit={PAGE_EDIT}
      />,
    );
    expect(other).not.toContain(">Edit</button>");
    expect(other).toContain("To change one, edit the file");
  });

  test("keeps Test connection beside Edit, and says what the footnote now means", () => {
    const html = page("jira", PAGE_EDIT);
    expect(html).toContain("Test connection");
    expect(html).toContain("Edit changes your own jig.json and never the company&#x27;s");
    expect(page("jira")).toContain("To change one, edit the file");
  });

  test("says the last save at the top until it is dismissed", () => {
    const html = page("jira", { ...PAGE_EDIT, saved: { message: "Saved. New sessions use it.", file: "/x/jig.json", history: "/s/h.json" } });
    expect(html.indexOf("Saved. New sessions use it.")).toBeLessThan(html.indexOf("How it connects"));
  });

  test("marks a value the company locks with a lock, in the lists, and not one it does not", () => {
    const locked = section(
      "jira",
      [
        row("site", vals("", { site: "https://jira.example.com" }, "company").map((one) => ({ ...one, locked: true as const }))),
        row("auth", vals("auth", { token: { text: "pass:a", secret: "found" } }, "yours")),
      ],
      { connector: "jira" },
    );
    const html = renderToStaticMarkup(
      <ConnectionPage status={loaded(status({}, [locked]))} id="jira" tests={testsOf()} onBack={() => undefined} />,
    );
    expect(html.match(/conn-lock/g)?.length).toBe(1);
    expect(html).toContain("Locked by your company");
  });
});

describe("the overview where the workbench can change connections", () => {
  test("has Add connection beside Look again, and only then", () => {
    const html = overview(VIEW_EDIT);
    expect(html).toContain("Add connection");
    expect(html).toContain("Look again");
    expect(overview()).not.toContain("Add connection");
    expect(overview()).toContain("Look again");
  });

  test("says how to add one when none is set, and keeps the old words otherwise", () => {
    const empty = status({}, []);
    expect(overview(VIEW_EDIT, empty)).toContain("Add one with the button above");
    expect(overview(undefined, empty)).toContain("A connection (a database, a Jira site, a log store) is written in jig.json");
  });

  test("does not offer to add before the settings have been read, or from a jig that is too old", () => {
    const old = { ...status(), connections: undefined } as unknown as ReturnType<typeof status>;
    expect(overview(VIEW_EDIT, old)).toMatch(/<button[^>]*disabled=""[^>]*>Add connection/);
  });
});
