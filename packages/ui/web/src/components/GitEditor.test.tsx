// The git rules as the page shows and edits them, rendered on the server side as the other components are. What a rule means
// (its sentence, its examples, what is wrong with it) is said by the server while it is typed; here the page is given those
// words and shown to keep them, to take only text, and to offer no way to write without a review.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { UiConnectionForm, UiGitView } from "../../../src/types.ts";
import { loaded, row, section, status, vals } from "../connection-fixtures.ts";
import type { ConnectionTests } from "../connection-tests.ts";
import { ConnectionPage } from "./ConnectionPage.tsx";
import type { PageEdit } from "./ConnectionPage.tsx";
import { ConnectionsView } from "./ConnectionsView.tsx";
import type { ViewEdit } from "./ConnectionsView.tsx";
import type { EditorHost } from "./ConnectionReview.tsx";
import { GitEditorForm } from "./GitEditor.tsx";
import { Examples, GitRules, Tried } from "./GitRules.tsx";

const VIEW: UiGitView = {
  ticketKeys: { items: ["ABC", "XYZ"], origin: "yours" },
  protected: { items: ["main", "release/*"], origin: "company", locked: true },
  rules: [
    {
      name: "branchName",
      kind: "template",
      sentence: "A branch is named feature/ABC-123, optionally followed by a dash and a word, or INTEG_ABC-123.",
      pass: ["feature/ABC-123", "feature/XYZ-9-login", "INTEG_ABC-7"],
      fail: ["feature/login", "fix/ABC-1"],
      value: { formats: ["feature/{ticket}[-{word}]", "INTEG_{ticket}"] },
      problems: [],
      origin: "yours",
    },
    {
      name: "commitMessage",
      kind: "custom",
      sentence: "Custom pattern",
      pass: [],
      fail: [],
      pattern: "^(?:ABC|XYZ)-\\d+\\b",
      value: "^(?:ABC|XYZ)-\\d+\\b",
      problems: [],
      origin: "yours",
    },
    {
      name: "prTitle",
      kind: "invalid",
      sentence: "",
      pass: [],
      fail: [],
      problems: ["git.prTitle: this is not a valid regular expression"],
      origin: "yours",
    },
  ],
  accounts: [
    { remote: "github.com:acme/*", account: "acme-work", origin: "yours" },
    { remote: "gitlab.example.com:team/*", account: "team", origin: "company", locked: true },
  ],
};

describe("the git rules as the page shows them", () => {
  const html = renderToStaticMarkup(<GitRules view={VIEW} />);

  test("says each rule as its sentence, with the names that fit marked apart from those that do not", () => {
    expect(html).toContain("A branch is named feature/ABC-123");
    expect(html).toContain('aria-label="Branch names"');
    expect(html).toContain('<span class="sr-only">Fits: </span><span class="mono">feature/ABC-123</span>');
    expect(html).toContain('<span class="sr-only">Does not fit: </span><span class="mono">feature/login</span>');
  });

  test("calls a rule written as a regular expression a custom pattern, and folds the expression away", () => {
    expect(html).toContain("Custom pattern");
    expect(html).toMatch(/<details class="git-pattern"><summary>Show the regular expression<\/summary><pre class="mono" tabindex="0">\^\(\?:ABC\|XYZ\)-\\d\+\\b<\/pre>/);
    // The expression is in a details element only, never in a sentence.
    expect(html.split("(?:ABC|XYZ)").length).toBe(2);
  });

  test("says why a rule that cannot be read cannot, and gives no examples for it", () => {
    expect(html).toContain("git.prTitle: this is not a valid regular expression");
    expect(html).toContain('role="alert"');
  });

  test("shows ticket keys as chips and protected branches as a list, with where they came from and the lock", () => {
    expect(html).toMatch(/<ul class="git-chips"><li class="git-chip">ABC<\/li><li class="git-chip">XYZ<\/li><\/ul>/);
    expect(html).toContain('<ul class="git-list"><li class="mono">main</li><li class="mono">release/*</li></ul>');
    expect(html).toContain("A ticket is one of these keys, a dash and a number, such as ABC-123.");
    expect(html).toContain("conn-yours");
  });

  test("shows the accounts as a table: remote, account, where it came from", () => {
    expect(html).toContain('<th scope="col">Remote</th><th scope="col">Account</th>');
    expect(html).toContain("<td>github.com:acme/*</td><td>acme-work</td>");
    expect(html).toContain("<td>gitlab.example.com:team/*</td><td>team</td>");
    expect(html).toContain("A remote is used with the first account whose pattern matches it.");
  });

  test("offers a box to try a name only where the workbench can explain", () => {
    expect(html).not.toContain("Try a branch name");
    const withBoxes = renderToStaticMarkup(<GitRules view={VIEW} explain={async () => ({ pass: [], fail: [] })} />);
    expect(withBoxes).toContain("Try a branch name");
    expect(withBoxes).toContain("Try a commit message");
    // Not for a rule that cannot be read.
    expect(withBoxes).not.toContain("Try a pull request title");
  });

  test("shows only what is set", () => {
    const nothing = renderToStaticMarkup(<GitRules view={{ rules: [], accounts: [] }} />);
    expect(nothing).toBe("");
  });

  test("shows a list that cannot be read as its problem", () => {
    const bad = renderToStaticMarkup(<GitRules view={{ rules: [], accounts: [], protected: { items: [], origin: "yours", problem: "git.protected must be a list" } }} />);
    expect(bad).toContain("git.protected must be a list");
  });

  test("renders text from the file as text", () => {
    const evil = renderToStaticMarkup(<Examples pass={["<img src=x onerror=alert(1)>"]} fail={[]} />);
    expect(evil).not.toContain("<img");
    expect(evil).toContain("&lt;img");
  });

  test("says how a name fares with a tick or a cross and the words", () => {
    expect(renderToStaticMarkup(<Tried fits words="Fits." />)).toContain("git-yes");
    const no = renderToStaticMarkup(<Tried fits={false} words="It does not start with a ticket." />);
    expect(no).toContain("git-no");
    expect(no).toContain("It does not start with a ticket.");
  });
});

// The form -------------------------------------------------------------------------------------------------------------------

const formOf = (patch: Partial<UiConnectionForm> = {}): UiConnectionForm => ({
  connector: "git",
  id: "git",
  exists: true,
  own: true,
  values: {
    base: "main",
    protected: ["main", "release/*"],
    ticketKeys: ["ABC"],
    branchName: { formats: ["feature/{ticket}[-{word}]"] },
    commitMessage: { startsWith: "ticket", forbid: ["Co-authored-by"] },
    prTitle: "^PROJ-\\d+",
    accounts: { "github.com:acme/*": "acme-work" },
  },
  defaults: { accounts: { "gitlab.example.com:team/*": "team" } },
  locked: [],
  environments: [],
  secretBackends: [],
  ...patch,
});

const HOST: EditorHost = { canTestDraft: true, canExplain: true, testsBusy: false, onSaved: () => undefined, onCancel: () => undefined };
const form = (value: UiConnectionForm, host: EditorHost = HOST): string => renderToStaticMarkup(<GitEditorForm form={value} host={host} />);

describe("the form of the git rules", () => {
  const html = form(formOf());

  test("is labelled, holds what is in effect, and offers the review first", () => {
    expect(html).toContain('aria-label="Change the git rules"');
    expect(html).toContain('<label class="edit-label" for="f-base">Base branch</label>');
    expect(html).toContain('value="main"');
    expect(html).toContain('value="feature/{ticket}[-{word}]"');
    expect(html).toContain('value="Co-authored-by"');
    expect(html.indexOf("Review changes")).toBeLessThan(html.indexOf("Cancel"));
    expect(html).toContain("Nothing is written until you review the changes and press Save.");
  });

  test("never shows a Save before there is a review, and has nothing to test", () => {
    expect(html).not.toContain(">Save<");
    expect(html).not.toContain("edit-review");
    expect(html).not.toContain("Test this draft");
  });

  test("shows the protected branches and the ticket keys as chips that can be taken out by name", () => {
    expect(html).toContain('aria-label="Remove release/*"');
    expect(html).toContain('aria-label="Remove ABC"');
  });

  test("shows a rule's format rows, a ticket toggle, the lines a message must not contain, and a custom pattern", () => {
    expect(html).toContain('aria-label="Format 1"');
    expect(html).toContain("Add a format");
    expect(html).toMatch(/<input type="checkbox" checked=""\/>Starts with a ticket/);
    expect(html).toContain("Lines it must not contain, in any case and anywhere:");
    expect(html).toContain('aria-label="Pull request titles: the pattern"');
    expect(html).toContain("Use a custom pattern instead");
    expect(html).toContain("Use a template instead");
  });

  test("tries a name against a rule where the workbench can explain, and says it cannot where it cannot", () => {
    expect(html).toContain("Try a branch name");
    const without = form(formOf(), { ...HOST, canExplain: false });
    expect(without).not.toContain("Try a branch name");
    expect(without).toContain("This workbench cannot show examples while you type. The review checks the rule.");
  });

  test("shows your accounts as inputs and your company's beside them as text", () => {
    expect(html).toContain('aria-label="Remote"');
    expect(html).toContain('value="github.com:acme/*"');
    expect(html).toContain("<td>gitlab.example.com:team/*</td><td>team</td>");
    expect(html).toContain("Your company&#x27;s");
  });

  test("offers Remove only for git settings that are in the person's own file", () => {
    expect(html).toContain("Remove my git settings");
    expect(form(formOf({ own: false }))).not.toContain("Remove my git settings");
  });

  test("opens empty, with an add, for a git section that is not set", () => {
    const empty = form(formOf({ exists: false, own: false, id: undefined, values: {}, defaults: {} }));
    expect(empty).toContain('aria-label="Add git rules"');
    expect(empty).toContain("No rule. Agents may name these as they like.");
    expect(empty).toContain("Add a rule");
    expect(empty).toContain("No account is set.");
    expect(empty).not.toContain("Remove my git settings");
  });

  test("shows what the company locks as read-only", () => {
    const locked = form(formOf({ locked: ["protected", "branchName"] }));
    expect(locked).toMatch(/<input id="f-protected"[^>]*disabled=""/);
    expect(locked).toMatch(/aria-label="Format 1"[^>]*disabled=""/);
    expect(locked).not.toContain("Remove this rule</button></div></div></div><div class=\"edit-row\"><span class=\"edit-label\" id=\"f-commitMessage-label\"");
    // Not what is not locked.
    expect(locked).not.toMatch(/<input id="f-base"[^>]*disabled=""/);
  });

  test("of a company that locks all of it says so, with no way to review", () => {
    const whole = form(formOf({ locked: [""] }));
    expect(whole).toContain("Your company locks the git rules, so your own jig.json cannot change them.");
    expect(whole).not.toContain("Review changes");
    expect(whole).toContain("Cancel");
  });

  test("a company that requires a ticket keeps its toggle on and says so", () => {
    const company = form(formOf({ values: {}, defaults: { commitMessage: { startsWith: "ticket" } }, own: false }));
    expect(company).toMatch(/<input type="checkbox" disabled="" checked=""\/>Starts with a ticket/);
    expect(company).toContain("Your company requires this.");
  });
});

// Where the form is reached from ---------------------------------------------------------------------------------------------

const testsOf = (): ConnectionTests => ({ states: {}, busy: false, run: () => undefined });
const PAGE_EDIT: PageEdit = { canTestDraft: true, canExplain: true, saved: undefined, onSaved: () => undefined, onDismiss: () => undefined };
const VIEW_EDIT: ViewEdit = { ...PAGE_EDIT, testsBusy: false };
const GIT = [
  section("git", [row("base", vals("", { base: "main" })), row("protected", vals("", { protected: "main, release/*" })), row("ticketKeys", vals("", { ticketKeys: "ABC, XYZ" })), row("branchName", vals("branchName", { formats: "feature/{ticket}[-{word}]" }))], {
    connector: "git-forge",
  }),
];
const gitStatus = (edit?: PageEdit): string => {
  const data = status({}, GIT);
  const connections = { sections: GIT, ...data.connections, git: VIEW };
  return renderToStaticMarkup(
    <ConnectionPage
      status={loaded({ ...data, connections })}
      id="git"
      tests={testsOf()}
      onBack={() => undefined}
      {...(edit === undefined ? {} : { edit })}
    />,
  );
};

describe("the Git connection's page", () => {
  test("says the rules in words, and does not list the same settings again", () => {
    const html = gitStatus();
    expect(html).toContain("A branch is named feature/ABC-123");
    expect(html).toContain('aria-label="Protected branches"');
    // The base branch is a plain setting and stays; what the words say is not listed twice.
    expect(html).toMatch(/<dt>Base branch<\/dt>/);
    expect(html).not.toMatch(/<dt>Protected branches<\/dt>/);
    expect(html).not.toMatch(/<dt>Branch name formats?<\/dt>/);
    expect(html).toContain("Other settings");
  });

  test("has an Edit button where the workbench can change connections, and a box to try a name", () => {
    const html = gitStatus(PAGE_EDIT);
    expect(html).toContain(">Edit</button>");
    expect(html).toContain("Try a branch name");
    expect(html).not.toContain("Test connection");
    expect(gitStatus()).not.toContain(">Edit</button>");
    expect(gitStatus({ ...PAGE_EDIT, canExplain: false })).not.toContain("Try a branch name");
  });

  test("a card with no words from the server (an older jig) still lists its values", () => {
    const html = renderToStaticMarkup(
      <ConnectionPage status={loaded(status({}, GIT))} id="git" tests={testsOf()} onBack={() => undefined} edit={PAGE_EDIT} />,
    );
    expect(html).toContain("<dt>Protected branches</dt>");
    expect(html).not.toContain("git-rule");
  });

  test("is a kind that can be added from the overview", () => {
    const html = renderToStaticMarkup(<ConnectionsView status={loaded(status())} onRefresh={() => undefined} onOpen={() => undefined} edit={VIEW_EDIT} />);
    expect(html).toContain("Add connection");
  });
});
