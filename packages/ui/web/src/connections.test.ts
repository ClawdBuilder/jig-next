import { describe, expect, test } from "vitest";
import type { UiConnectionRow, UiSettingValue, UiStatus } from "../../src/types.ts";
import { connectionsMeta, originWord, relativePath, secretNeed, summaryOf } from "./connections.ts";

const value = (patch: Partial<UiSettingValue> & { path: string }): UiSettingValue => ({
  text: "x",
  origin: "yours",
  ...patch,
});

const secret = (state: NonNullable<UiSettingValue["secret"]>["state"], reference = "pass:mongo/staging"): UiSettingValue =>
  value({ path: "password", text: reference, secret: { reference, backend: reference.split(":")[0] ?? "pass", state } });

describe("where a row came from", () => {
  test("is one word when its values agree, and says so when yours is over the company's", () => {
    expect(originWord(["company", "company"])).toBe("Company");
    expect(originWord(["yours"])).toBe("Yours");
    expect(originWord(["yours-over-company"])).toBe("Yours, over company");
    expect(originWord(["company", "yours"])).toBe("Company and yours");
    expect(originWord(["company", "yours", "yours-over-company"])).toBe("Yours, over company");
    expect(originWord([])).toBe("");
  });
});

describe("the chip a row gets for its secrets", () => {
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

describe("a row's line", () => {
  const row = (values: UiSettingValue[], path = "connections.staging"): UiConnectionRow => ({ path, values });

  test("names up to three values from the row, and counts the rest", () => {
    const summary = summaryOf(
      row([
        value({ path: "connections.staging.uri", text: "mongodb://db.example.com" }),
        value({ path: "connections.staging.user", text: "agent" }),
        value({ path: "connections.staging.password", text: "pass:mongo/staging" }),
        value({ path: "connections.staging.tls", text: "true" }),
        value({ path: "…", text: "3 more values not shown" }),
      ]),
    );
    expect(summary.parts.map((part) => [part.label, part.text])).toEqual([
      ["uri", "mongodb://db.example.com"],
      ["user", "agent"],
      ["password", "pass:mongo/staging"],
    ]);
    expect(summary.more).toBe(1);
  });

  test("gives a row that is one value its text alone", () => {
    expect(summaryOf(row([value({ path: "site", text: "https://jira.example.com" })], "site")).parts).toEqual([
      { label: undefined, text: "https://jira.example.com" },
    ]);
  });

  test("shortens a value's path by its row's, and only by a whole name", () => {
    expect(relativePath("connections.staging", "connections.staging.uri")).toBe("uri");
    expect(relativePath("site", "site")).toBe("site");
    expect(relativePath("connections.stag", "connections.staging.uri")).toBe("connections.staging.uri");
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

  test("counts the sections and says which files they are from", () => {
    const sections = [1, 2, 3, 4, 5].map((n) => ({ name: `s${n}`, rows: [], problems: [] }));
    expect(connectionsMeta(status({ connections: { sections }, extendsFiles: ["/work/company.json"] }))).toMatch(
      /^5 sections · from jig\.json and 1 extended file · checked /,
    );
    expect(connectionsMeta(status({ connections: { sections: sections.slice(0, 1) } }))).toMatch(/^1 section · from jig\.json · checked /);
    expect(connectionsMeta(status({ configFile: { path: "/x/jig.json", exists: false, source: "default" } }))).toMatch(
      /^0 sections · no jig\.json yet · checked /,
    );
  });
});
