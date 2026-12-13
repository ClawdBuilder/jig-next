// The git form without the server: what it opens with (what is in effect), the draft it makes (only what changed, nothing the
// company locks, a null to take out what is yours), what the page says is wrong before anything is sent, and what it asks the
// server to explain. The words of a rule come from the server, so they are not tested here.
import { describe, expect, test } from "vitest";
import type { UiConnectionForm } from "../../src/types.ts";
import {
  addAccount,
  companyAccounts,
  draftOf,
  explainRequestFor,
  isBranchName,
  isRemotePattern,
  problemsOf,
  removalOf,
  removeAccount,
  ruleValue,
  setAccount,
  setBase,
  setList,
  setMode,
  setRule,
  startState,
  valueOf,
} from "./connection-git.ts";
import { isEditableId } from "./connection-edit.ts";

const formOf = (patch: Partial<UiConnectionForm> = {}): UiConnectionForm => ({
  connector: "git",
  id: "git",
  exists: true,
  own: true,
  values: {
    base: "main",
    protected: ["main", "release/*"],
    ticketKeys: ["ABC", "XYZ"],
    branchName: { formats: ["feature/{ticket}[-{word}]"] },
    commitMessage: { startsWith: "ticket", forbid: ["Co-authored-by"] },
    prTitle: "^PROJ-\\d+",
    accounts: { "github.com:acme/*": "acme-work" },
  },
  defaults: {},
  locked: [],
  environments: [],
  secretBackends: [],
  ...patch,
});

const NEW = (): UiConnectionForm => formOf({ exists: false, own: false, id: undefined, values: {} });

describe("what the form opens with", () => {
  test("is what is in effect: your values, laid over your company's", () => {
    const form = formOf({
      values: { base: "develop", commitMessage: { forbid: ["Signed-off-by"] } },
      defaults: { base: "main", protected: ["main"], commitMessage: { startsWith: "ticket" } },
    });
    const state = startState(form);
    expect(state).toMatchObject({ action: "edit", base: "develop", protected: ["main"] });
    expect(state.rules.commitMessage).toEqual({ mode: "template", formats: [], ticket: true, forbid: ["Signed-off-by"], pattern: "" });
    expect(state.rules.branchName.mode).toBe("none");
  });

  test("tells a template from a custom pattern, and reads the accounts as rows", () => {
    const state = startState(formOf());
    expect(state.rules.branchName).toMatchObject({ mode: "template", formats: ["feature/{ticket}[-{word}]"] });
    expect(state.rules.prTitle).toEqual({ mode: "custom", formats: [], ticket: false, forbid: [], pattern: "^PROJ-\\d+" });
    expect(state.accounts).toEqual([{ key: 0, remote: "github.com:acme/*", account: "acme-work" }]);
  });

  test("is empty, and an add, for a git section that is not set", () => {
    const state = startState(NEW());
    expect(state).toMatchObject({ action: "add", base: "", protected: [], ticketKeys: [], accounts: [] });
    expect(valueOf(state, "branchName")).toBeUndefined();
  });
});

describe("the values a form says", () => {
  test("a template says what the section writes: formats, a ticket, lines it must not contain", () => {
    const state = startState(formOf());
    expect(ruleValue("branchName", state.rules.branchName)).toEqual({ formats: ["feature/{ticket}[-{word}]"] });
    expect(ruleValue("commitMessage", state.rules.commitMessage)).toEqual({ startsWith: "ticket", forbid: ["Co-authored-by"] });
    expect(ruleValue("prTitle", state.rules.prTitle)).toBe("^PROJ-\\d+");
  });

  test("a rule with nothing in it says nothing, and blank lines are left out", () => {
    const state = setRule(setRule(startState(NEW()), "branchName", { mode: "template", formats: ["", "  "] }), "prTitle", { mode: "template", ticket: false });
    expect(valueOf(state, "branchName")).toBeUndefined();
    expect(valueOf(state, "prTitle")).toBeUndefined();
    const lines = setRule(startState(NEW()), "commitMessage", { mode: "template", forbid: ["", " Fixes "] });
    expect(valueOf(lines, "commitMessage")).toEqual({ forbid: ["Fixes"] });
  });

  test("a pull request title has no forbidden lines, even if the state holds some", () => {
    const state = setRule(startState(NEW()), "prTitle", { mode: "template", ticket: true, forbid: ["x"] });
    expect(valueOf(state, "prTitle")).toEqual({ startsWith: "ticket" });
  });

  test("choosing a way to write a rule opens it with something to fill in", () => {
    const state = startState(NEW());
    expect(setMode(state, "branchName", "template").rules.branchName.formats).toEqual([""]);
    expect(setMode(state, "commitMessage", "template").rules.commitMessage.ticket).toBe(true);
    expect(setMode(state, "prTitle", "custom").rules.prTitle.mode).toBe("custom");
  });
});

describe("the draft", () => {
  test("of a form that was not changed says nothing", () => {
    const form = formOf();
    expect(draftOf(form, startState(form))).toEqual({ id: "git", connector: "git", action: "edit", values: {} });
  });

  test("holds only what changed", () => {
    const form = formOf();
    const next = setList(setBase(startState(form), "develop"), "protected", ["main", "release/*", "hotfix/*"]);
    expect(draftOf(form, next).values).toEqual({ base: "develop", protected: ["main", "release/*", "hotfix/*"] });
  });

  test("takes out what is yours when it is emptied, with null", () => {
    const form = formOf();
    const state = setMode(setBase(startState(form), ""), "branchName", "none");
    expect(draftOf(form, state).values).toEqual({ base: null, branchName: null });
  });

  test("of a new section is an add of what was typed", () => {
    const state = setRule(setList(startState(NEW()), "ticketKeys", ["ABC"]), "prTitle", { mode: "template", ticket: true });
    expect(draftOf(NEW(), state)).toEqual({ connector: "git", action: "add", values: { ticketKeys: ["ABC"], prTitle: { startsWith: "ticket" } } });
  });

  test("of a rule your company also sets is the keys you changed, so what the company gives keeps following it", () => {
    const form = formOf({
      values: {},
      defaults: { commitMessage: { startsWith: "ticket", forbid: ["Co-authored-by"] } },
      own: false,
    });
    const state = setRule(startState(form), "commitMessage", { forbid: ["Co-authored-by", "Signed-off-by"] });
    expect(draftOf(form, state).values).toEqual({ commitMessage: { forbid: ["Co-authored-by", "Signed-off-by"] } });
  });

  test("never holds a key the company locks", () => {
    const form = formOf({ locked: ["protected", "branchName"] });
    const state = setMode(setList(setBase(startState(form), "develop"), "protected", ["x"]), "branchName", "none");
    expect(draftOf(form, state).values).toEqual({ base: "develop" });
  });

  test("of the accounts is your own table, and a row left blank is not in it", () => {
    const form = formOf();
    const added = setAccount(addAccount(startState(form)), 1, { remote: "gitlab.example.com:team/*", account: "team" });
    expect(draftOf(form, added).values).toEqual({ accounts: { "github.com:acme/*": "acme-work", "gitlab.example.com:team/*": "team" } });
    expect(draftOf(form, addAccount(startState(form))).values).toEqual({});
    expect(draftOf(form, removeAccount(startState(form), 0)).values).toEqual({ accounts: null });
  });

  test("of the removal takes your own git settings out", () => {
    expect(removalOf()).toEqual({ id: "git", connector: "git", action: "remove", values: {} });
  });
});

describe("what is wrong before anything is sent", () => {
  const some = (text: string) => problemsOf(formOf(), setBase(startState(formOf()), text), false).base;

  test("a base branch must be a branch name", () => {
    expect(some("main")).toBeUndefined();
    expect(some("release/1.0")).toBeUndefined();
    expect(some("-x")).toMatch(/branch name/);
    expect(some("a..b")).toMatch(/branch name/);
    expect(some("feature/")).toMatch(/branch name/);
    expect(isBranchName("a b")).toBe(false);
  });

  test("a ticket key is capital letters and digits, and is not listed twice", () => {
    const form = formOf();
    const found = (keys: string[]) => problemsOf(form, setList(startState(form), "ticketKeys", keys), false).ticketKeys;
    expect(found(["ABC", "XYZ2"])).toBeUndefined();
    expect(found(["abc"])).toMatch(/not a ticket key/);
    expect(found(["ABC", "ABC"])).toMatch(/twice/);
  });

  test("a protected name may hold a star, and no spaces", () => {
    const form = formOf();
    const found = (names: string[]) => problemsOf(form, setList(startState(form), "protected", names), false).protected;
    expect(found(["main", "release/*"])).toBeUndefined();
    expect(found(["my branch"])).toMatch(/not a branch name/);
  });

  test("a custom pattern must be a regular expression, and a template rule must say something once reviewed", () => {
    const form = formOf();
    const bad = setRule(startState(form), "prTitle", { pattern: "(" });
    expect(problemsOf(form, bad, false).prTitle).toMatch(/not a valid regular expression/);
    const empty = setMode(startState(NEW()), "branchName", "template");
    expect(problemsOf(NEW(), empty, false).branchName).toBeUndefined();
    expect(problemsOf(NEW(), empty, true).branchName).toMatch(/Add a format/);
  });

  test("an account row needs a remote of host:owner/name and a name", () => {
    const form = formOf();
    const state = setAccount(addAccount(startState(form)), 1, { remote: "acme/x", account: "a b" });
    const found = problemsOf(form, state, false);
    expect(found["accounts.1.remote"]).toMatch(/host:owner/);
    expect(found["accounts.1.account"]).toMatch(/account name/);
    expect(isRemotePattern("github.com:acme/*")).toBe(true);
    expect(isRemotePattern("github.com:acme")).toBe(false);
    const twice = setAccount(addAccount(startState(form)), 1, { remote: "github.com:acme/*", account: "x" });
    expect(problemsOf(form, twice, false)["accounts.1.remote"]).toMatch(/Two rows/);
  });

  test("what only your company gives cannot be left out, but what you set can be taken out", () => {
    const company = formOf({ values: {}, defaults: { protected: ["main"] }, own: false });
    const cleared = setList(startState(company), "protected", []);
    expect(problemsOf(company, cleared, false).protected).toBeUndefined();
    expect(problemsOf(company, cleared, true).protected).toMatch(/Your company sets this/);
    const mine = formOf({ values: { protected: ["main"] }, defaults: { protected: ["main"] } });
    expect(problemsOf(mine, setList(startState(mine), "protected", []), true).protected).toBeUndefined();
  });

  test("a fully locked form has nothing to fix", () => {
    const form = formOf({ locked: [""] });
    expect(problemsOf(form, setBase(startState(form), "-x"), true)).toEqual({});
  });
});

describe("asking the server to explain", () => {
  test("sends the rule as the section writes it, the keys, and a name to try", () => {
    const state = startState(formOf());
    expect(explainRequestFor(state, "commitMessage")).toEqual({
      name: "commitMessage",
      value: { startsWith: "ticket", forbid: ["Co-authored-by"] },
      ticketKeys: ["ABC", "XYZ"],
    });
    expect(explainRequestFor(state, "branchName", "feature/ABC-1")).toMatchObject({ attempt: "feature/ABC-1" });
  });

  test("asks nothing of a rule that says nothing yet", () => {
    expect(explainRequestFor(startState(NEW()), "branchName")).toBeUndefined();
  });
});

describe("your company's accounts", () => {
  test("are the ones you did not write yourself, in order", () => {
    const form = formOf({ defaults: { accounts: { "github.com:acme/*": "company-one", "gitlab.example.com:team/*": "team" } } });
    expect(companyAccounts(form)).toEqual([{ remote: "gitlab.example.com:team/*", account: "team" }]);
  });

  test("git is a card that has a form", () => {
    expect(isEditableId("git")).toBe(true);
  });
});
