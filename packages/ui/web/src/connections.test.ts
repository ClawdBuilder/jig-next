import { describe, expect, test } from "vitest";
import type { UiSettingValue, UiStatus } from "../../src/types.ts";
import { connectionsMeta, isHidden, needsAttention, secretNeed, secretSentence } from "./connections.ts";

const value = (patch: Partial<UiSettingValue> & { path: string }): UiSettingValue => ({
  text: "x",
  origin: "yours",
  ...patch,
});

const secret = (state: NonNullable<UiSettingValue["secret"]>["state"], reference = "pass:mongo/staging"): UiSettingValue =>
  value({ path: "password", text: reference, secret: { reference, backend: reference.split(":")[0] ?? "pass", state } });

describe("the chip a connection gets for its secrets", () => {
  test("is none while every secret is there, set, declared or not checkable", () => {
    expect(secretNeed([secret("found"), secret("set", "env:PW"), secret("declared", "cmd:gh"), secret("not-checked", "op://v/i/f")])).toBeUndefined();
    expect(secretNeed([value({ path: "uri" })])).toBeUndefined();
  });

  test("names the problem in words, ask for what is not there and deny for a backend that is off", () => {
    expect(secretNeed([secret("missing")])).toMatchObject({ tone: "ask", text: "Secret not there", title: "pass:mongo/staging: missing" });
    expect(secretNeed([secret("not-set", "env:PW")])).toMatchObject({ tone: "ask", text: "Variable not set" });
    expect(secretNeed([secret("not-declared", "cmd:gh")])).toMatchObject({ tone: "ask", text: "Command not declared" });
    expect(secretNeed([secret("backend-off", "file:/x")])).toMatchObject({ tone: "deny", text: "Backend off" });
  });

  test("counts several, and the worst tone wins", () => {
    const need = secretNeed([secret("missing"), secret("backend-off", "file:/x"), secret("found")]);
    expect(need).toMatchObject({ tone: "deny", text: "2 secrets not ready" });
    expect(need?.title.split("\n")).toEqual(["pass:mongo/staging: missing", "file:/x: backend off"]);
  });
});

describe("a secret that needs attention", () => {
  test("is told in a sentence for the top of a page", () => {
    const sentence = (state: Parameters<typeof secret>[0], reference: string) => secretSentence(secret(state, reference).secret as never);
    expect(sentence("missing", "pass:mongo/staging")).toBe("pass:mongo/staging is not there.");
    expect(sentence("not-set", "env:PW")).toBe("env:PW is not set in the environment the workbench runs in.");
    expect(sentence("not-declared", "cmd:gh")).toBe("cmd:gh is not declared in secrets.commands.");
    expect(sentence("backend-off", "file:/x")).toBe("file:/x cannot be read: the file backend is not turned on.");
    expect(sentence("found", "pass:a")).toBe("pass:a is found.");
  });

  test("is only one that is not found, set, declared or unreachable", () => {
    expect((["found", "set", "declared", "not-checked"] as const).map((state) => needsAttention(secret(state).secret as never))).toEqual([false, false, false, false]);
    expect((["missing", "not-set", "not-declared", "backend-off"] as const).map((state) => needsAttention(secret(state).secret as never))).toEqual([true, true, true, true]);
  });
});

describe("a value the server held back", () => {
  test("is the one whose text says it is hidden", () => {
    expect(isHidden(value({ path: "token", text: "(hidden: not a secret reference)" }))).toBe(true);
    expect(isHidden(value({ path: "token", text: "pass:work/token" }))).toBe(false);
  });
});

describe("the page's meta line", () => {
  const status = (patch: Partial<UiStatus>): UiStatus =>
    ({
      generatedAt: new Date().toISOString(),
      configFile: { path: "/home/dev/.config/jig/jig.json", exists: true, source: "default" },
      extendsFiles: [],
      connections: { sections: [] },
      ...patch,
    }) as UiStatus;

  test("counts the connections and says which files they are from", () => {
    expect(connectionsMeta(status({ extendsFiles: ["/work/company.json"] }), 5)).toMatch(/^5 connections · from jig\.json and 1 extended file · checked just now$/);
    expect(connectionsMeta(status({}), 1)).toMatch(/^1 connection · from jig\.json · checked /);
    expect(connectionsMeta(status({ configFile: { path: "/x/jig.json", exists: false, source: "default" } }), 0)).toMatch(/^0 connections · no jig\.json yet · checked /);
    expect(connectionsMeta(status({ extendsFiles: ["/a.json", "/b.json"] }), 2)).toContain("from jig.json and 2 extended files");
  });
});
