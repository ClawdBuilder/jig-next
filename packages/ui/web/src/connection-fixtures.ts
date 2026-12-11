// What the Connections tests share: values written the way the server writes them, a sample of sections and environments, and a
// status that carries them. Test support only; the page never imports it.
import type { UiConnectionSection, UiEnvironment, UiSecretState, UiSettingValue, UiStatus } from "../../src/types.ts";
import type { Loaded } from "./hooks.ts";

export type Origin = UiSettingValue["origin"];
export type Spec = string | { text: string; origin?: Origin; secret?: UiSecretState["state"] };

/** Values under a prefix: a path from the section, the text, where it came from and a reference's state. */
export const vals = (prefix: string, spec: Record<string, Spec>, origin: Origin = "yours"): UiSettingValue[] =>
  Object.entries(spec).map(([key, one]) => {
    const { text, ...rest } = typeof one === "string" ? { text: one } : one;
    const secret = "secret" in rest && rest.secret !== undefined ? { secret: { reference: text, backend: text.split(":")[0] ?? "pass", state: rest.secret } } : {};
    return { path: prefix === "" ? key : `${prefix}.${key}`, text, origin: ("origin" in rest && rest.origin) || origin, ...secret };
  });

export const row = (path: string, values: UiSettingValue[]) => ({ path, values });

export const section = (name: string, rows: ReturnType<typeof row>[], patch: Partial<UiConnectionSection> = {}): UiConnectionSection => ({
  name,
  rows,
  problems: [],
  ...patch,
});

export const ENVIRONMENTS: UiEnvironment[] = [
  { name: "local", kind: "local", masked: false },
  { name: "external", kind: "external", masked: false },
  { name: "production", kind: "production", masked: true },
  { name: "staging", kind: "test", masked: true },
  { name: "sandbox", kind: "test", masked: false },
  { name: "prod", kind: "production", masked: true },
];

/** Jira through a relay, all the company's; Mongo in staging (yours, a secret that is missing) and prod (through SSH); logs. */
export const SAMPLE: UiConnectionSection[] = [
  section(
    "jira",
    [row("site", vals("", { site: "https://jira.example.com" }, "company")), row("auth", vals("auth", { transport: "acme-relay" }, "company"))],
    { connector: "jira" },
  ),
  section(
    "mongo",
    [
      row(
        "connections.staging",
        vals("connections.staging", {
          uri: { text: "mongodb://•••@db.example.com:27017/orders", origin: "company" },
          user: "agent",
          password: { text: "pass:mongo/staging", secret: "missing" },
        }),
      ),
      row(
        "connections.prod",
        vals(
          "connections.prod",
          {
            uri: "mongodb+srv://cluster.example.com/orders",
            user: "reader",
            password: { text: "pass:mongo/prod", secret: "found" },
            "via.ssh.host": "bastion.example.com",
            "services.orders": "orders",
          },
          "company",
        ),
      ),
      row("access.staging", vals("access.staging", { deny: "billing.cards, *.notes" }, "company")),
    ],
    { connector: "mongo" },
  ),
  section(
    "logs",
    [
      row("backend", vals("backend", { type: "elasticsearch", url: "https://logs.example.com:9243", "auth.token": { text: "pass:logs/token", secret: "found" } }, "company")),
      row("environments.prod", vals("environments.prod", { index: "app-prod-*", "filter.app": "orders-api", jigEnvironment: "production" }, "company")),
      row("environments.staging", vals("environments.staging", { index: "app-stg-*" }, "company")),
    ],
    { connector: "logs" },
  ),
];

export const status = (patch: Partial<UiStatus> = {}, sections: UiConnectionSection[] = SAMPLE): UiStatus =>
  ({
    generatedAt: new Date().toISOString(),
    configFile: { path: "/home/dev/.config/jig/jig.json", exists: true, source: "default" },
    extendsFiles: ["/work/company.json"],
    commands: [{ label: "Check everything", command: "jig doctor" }],
    connections: { sections, environments: ENVIRONMENTS },
    ...patch,
  }) as UiStatus;

export const loaded = (data: UiStatus | undefined, patch: Partial<Loaded<UiStatus>> = {}): Loaded<UiStatus> => ({
  data,
  error: undefined,
  loading: false,
  ...patch,
});
