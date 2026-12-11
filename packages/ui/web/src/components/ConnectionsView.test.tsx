// The Connections page, rendered on the server side as the other components are: what the person is shown, with every
// text from jig.json shown as text. The page changes nothing, so there is no control to press but "Look again".
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { UiConnectionSection, UiSettingValue, UiStatus } from "../../../src/types.ts";
import type { Loaded } from "../hooks.ts";
import { ConnectionValues, ConnectionsView } from "./ConnectionsView.tsx";

const setting = (patch: Partial<UiSettingValue> & { path: string; text: string }): UiSettingValue => ({ origin: "yours", ...patch });

const mongo: UiConnectionSection = {
  name: "mongo",
  connector: "mongo",
  rows: [
    {
      path: "connections.staging",
      values: [
        setting({ path: "connections.staging.uri", text: "mongodb://db.example.com", origin: "company" }),
        setting({ path: "connections.staging.user", text: "agent", origin: "yours-over-company" }),
        setting({
          path: "connections.staging.password",
          text: "pass:mongo/staging",
          secret: { reference: "pass:mongo/staging", backend: "pass", state: "missing" },
        }),
      ],
    },
    {
      path: "access.staging",
      values: [setting({ path: "access.staging.deny", text: "billing.cards, *.notes", origin: "company" })],
    },
  ],
  problems: [],
};

const git: UiConnectionSection = {
  name: "git",
  connector: "git-forge",
  rows: [{ path: "base", values: [setting({ path: "base", text: "main" })] }],
  problems: ["git.forges.0.token: holds a value where a secret reference belongs"],
};

const status = (patch: Partial<UiStatus> = {}): UiStatus =>
  ({
    generatedAt: new Date().toISOString(),
    configFile: { path: "/home/dev/.config/jig/jig.json", exists: true, source: "default" },
    extendsFiles: ["/work/company.json"],
    commands: [{ label: "Check everything", command: "jig doctor" }],
    connections: { sections: [mongo, git] },
    ...patch,
  }) as UiStatus;

const loaded = (data: UiStatus | undefined, patch: Partial<Loaded<UiStatus>> = {}): Loaded<UiStatus> => ({
  data,
  error: undefined,
  loading: false,
  ...patch,
});

const page = (data: UiStatus | undefined, patch: Partial<Loaded<UiStatus>> = {}): string =>
  renderToStaticMarkup(<ConnectionsView status={loaded(data, patch)} onRefresh={() => undefined} />);

describe("the Connections page", () => {
  test("has a head with its count and sources, and a group for each section with its rows", () => {
    const html = page(status());
    expect(html).toContain('<h1 class="view-title">Connections</h1>');
    expect(html).toContain("2 sections · from jig.json and 1 extended file");
    expect(html).toContain("mongo");
    expect(html).toContain("read by git-forge");
    expect(html).not.toContain("read by mongo");
    expect(html).toContain("connections.staging");
    expect(html).toContain("access.staging");
  });

  test("sums a row up in one line of its first values, and says where it came from", () => {
    const html = page(status());
    expect(html).toContain("mongodb://db.example.com");
    expect(html).toContain("pass:mongo/staging");
    expect(html).toContain('<span class="state">Yours, over company</span>');
    expect(html).toContain('<span class="state">Company</span>');
    expect(html).toContain('<span class="state">Yours</span>');
  });

  test("gives a row with a missing secret the ask chip, and a row without one none", () => {
    const html = page(status());
    expect(html.match(/chip chip-ask/g)?.length).toBe(1);
    expect(html).toContain("Secret not there");
    expect(html).not.toContain("chip-deny");
  });

  test("gives a backend that is off the deny chip", () => {
    const off: UiConnectionSection = {
      ...mongo,
      rows: [
        {
          path: "connections.prod",
          values: [setting({ path: "connections.prod.password", text: "file:/x", secret: { reference: "file:/x", backend: "file", state: "backend-off" } })],
        },
      ],
    };
    const html = page(status({ connections: { sections: [off] } }));
    expect(html).toContain("chip chip-deny");
    expect(html).toContain("Backend off");
  });

  test("shows the note that a section was cut short as a plain line, not as a setting to open", () => {
    const cut: UiConnectionSection = {
      ...mongo,
      rows: [...mongo.rows, { path: "…", values: [setting({ path: "…", text: "11 more rows not shown" })] }],
    };
    const html = page(status({ connections: { sections: [cut] } }));
    expect(html).toContain("11 more rows not shown");
    expect(html.match(/aria-expanded/g)?.length).toBe(2);
    expect(html).toContain('data-fill="outline"');
  });

  test("tells a section's problems as alerts", () => {
    const html = page(status());
    expect(html).toContain('role="alert"');
    expect(html).toContain("git.forges.0.token: holds a value where a secret reference belongs");
  });

  test("says a jig older than the page has to be updated, with no groups", () => {
    const html = page(status({ connections: undefined }));
    expect(html).toContain("This jig is older than the page: update it to see connections.");
    expect(html).not.toContain("group-title");
    expect(html).not.toContain("view-meta");
  });

  test("with no section shows a dashed note with a command to copy, and no control that writes", () => {
    const html = page(status({ connections: { sections: [] }, commands: [{ label: "Check everything", command: "jig doctor --config-dir /x" }] }));
    expect(html).toContain("slot-later");
    expect(html).toContain("written in jig.json");
    expect(html).toContain("jig doctor --config-dir /x");
    expect(html).not.toContain("group-title");
    expect(html).not.toMatch(/Save|Add connection|Test connection/);
  });

  test("shows a loading note, then nothing but an error when the status could not be read", () => {
    expect(page(undefined, { loading: true })).toContain("Loading connections…");
    const failed = page(undefined, { error: "The workbench answered 500." });
    expect(failed).toContain("The workbench answered 500.");
    expect(failed).toContain("Nothing to show");
  });

  test("shows text from jig.json as text, never as markup", () => {
    const hostile: UiConnectionSection = {
      name: "<img src=x onerror=alert(1)>",
      rows: [{ path: "<script>alert(1)</script>", values: [setting({ path: "<script>alert(1)</script>", text: "<b>bold</b>" })] }],
      problems: [],
    };
    const html = page(status({ connections: { sections: [hostile] } }));
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>bold");
    expect(html).toContain("&lt;img src=x");
  });
});

describe("a row's values", () => {
  const values = (row: UiConnectionSection["rows"][number]): string => renderToStaticMarkup(<ConnectionValues row={row} />);

  test("list each path from its row, with where it came from and its secret's state", () => {
    const html = values(mongo.rows[0] as UiConnectionSection["rows"][number]);
    expect(html).toContain('<span class="mono cvalue-path">uri</span>');
    expect(html).toContain('<span class="mono cvalue-text">mongodb://db.example.com</span>');
    expect(html).toContain("Company");
    expect(html).toContain("Yours, over company");
    expect(html).toContain("chip chip-ask");
    expect(html).toContain("missing");
  });

  test("keep what is there quiet, and say a reference no one can check is not checked", () => {
    const html = values({
      path: "auth",
      values: [
        setting({ path: "auth.token", text: "env:JIRA_TOKEN", secret: { reference: "env:JIRA_TOKEN", backend: "env", state: "set" } }),
        setting({ path: "auth.password", text: "op://work/jira/token", secret: { reference: "op://work/jira/token", backend: "op", state: "not-checked" } }),
      ],
    });
    expect(html).toContain("chip chip-quiet");
    expect(html).toContain('<span class="text-muted">not checked</span>');
    expect(html).not.toContain("chip-ask");
    expect(html).not.toContain("chip-deny");
  });

  test("give the note that a row was cut no origin", () => {
    const html = values({ path: "access", values: [setting({ path: "…", text: "12 more values not shown" })] });
    expect(html).toContain("12 more values not shown");
    expect(html).not.toContain("Yours");
  });
});
