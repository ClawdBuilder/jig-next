// The words the Connections page uses for what jig.json holds: a human label for each known key, the one line that says
// where a connection's values came from, and what an environment's kind lets a call do. Pure, so connection-labels.test.ts
// checks them in Node.
import type { UiEnvironment, UiSettingValue } from "../../src/types.ts";

type Origin = UiSettingValue["origin"];
export type EnvKind = UiEnvironment["kind"];

// Labels ---------------------------------------------------------------------------------------------------------------

/** A label for each key a connector reads, by section. A key is the value's path in the section; for a Mongo connection
 *  and for a relay it is the path within that one connection or relay. */
const LABELS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  jira: {
    site: "Site",
    auth: "Signs in",
    environment: "Environment",
    timeoutSeconds: "Timeout",
    searchTimeoutSeconds: "Search timeout",
    fields: "Field names",
    updateFields: "Fields agents may update",
    projects: "Projects",
    me: "You are",
    createDefaults: "Defaults for new issues",
    privateNames: "Private names",
    othersComments: "May change others' comments",
    commentSearch: "Comment search",
  },
  mongo: {
    uri: "Address",
    user: "User",
    password: "Password",
    authSource: "Auth database",
    tls: "TLS",
    via: "Route",
    requireIndex: "Reads must use an index",
    services: "Services",
    "access.deny": "Not readable",
    "access.allow": "Only readable",
    "access.javascript": "Server-side JavaScript",
  },
  logs: {
    "backend.type": "Backend",
    "backend.url": "Address",
    "backend.auth": "Signs in",
    "backend.transport": "Relay",
    "backend.consoleProxy": "Console proxy",
    "backend.tenant": "Tenant",
    maxWindow: "Longest search window",
    timeoutSeconds: "Timeout",
  },
  git: {
    base: "Base branch",
    protected: "Protected branches",
    branchName: "Branch name rule",
    commitMessage: "Commit message rule",
    prTitle: "Pull request title rule",
    accounts: "Accounts",
  },
  workflow: {
    folders: "Workflow folders",
    tests: "Test commands",
    testTimeoutSeconds: "Test timeout",
    values: "Values",
  },
  transports: {
    kind: "Kind",
    url: "Address",
    client: "Client",
    token: "Token",
    services: "Services",
  },
};

/** A log store's environments are named by the person: `environments.prod.index` reads "Index (prod)". */
const ENVIRONMENT_KEYS: Readonly<Record<string, string>> = {
  index: "Index",
  selector: "Stream selector",
  timeField: "Time field",
  messageField: "Message field",
  filter: "Filter",
  jigEnvironment: "Jig environment",
};
const LOGS_ENVIRONMENT = /^environments\.(.+?)\.(index|selector|timeField|messageField|filter|jigEnvironment)(?:\.(.+))?$/;

const NUMBER = /^\d+$/;

/** A dotted path or a camelCase key as words: `updateFields` is "Update fields", `backend.consoleProxy` "Backend console
 *  proxy", and a list position (`rules.0.tool`) counts from 1. */
export function wordsOf(path: string): string {
  const words = path
    .split(".")
    .flatMap((part) => (NUMBER.test(part) ? [String(Number(part) + 1)] : part.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[\s_-]+/)))
    .filter((word) => word !== "")
    .map((word) => word.toLowerCase());
  // A value of seconds says so itself ("30 s"), so its label need not.
  if (/Seconds$/.test(path) && words.length > 1) words.pop();
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The label of a value, from its path `rel` in the section (or in the one connection). The longest known key that
 *  starts the path leads and the rest follows as typed ("Field names · storyPoints"); a key inside a named cluster is
 *  the known key with the cluster after it ("Address (orders)"); anything else is its path in words. */
export function labelOf(section: string, rel: string): string {
  const environment = section === "logs" ? LOGS_ENVIRONMENT.exec(rel) : null;
  if (environment !== null) {
    const [, name = "", key = "", rest] = environment;
    return `${ENVIRONMENT_KEYS[key] ?? key}${rest === undefined ? "" : ` · ${rest}`} (${name})`;
  }
  const labels = LABELS[section] ?? {};
  const exact = labels[rel];
  if (exact !== undefined) return exact;
  const parts = rel.split(".");
  for (let length = parts.length - 1; length >= 1; length--) {
    const lead = labels[parts.slice(0, length).join(".")];
    if (lead !== undefined) return `${lead} · ${parts.slice(length).join(".")}`;
  }
  const last = labels[parts.at(-1) ?? ""];
  if (last !== undefined && parts.length > 1) return `${last} (${parts.slice(0, -1).join(".")})`;
  return wordsOf(rel);
}

/** Whole seconds in the largest unit that divides them: 120 is "2 min", 1800 "30 min", 45 "45 s". */
export function durationOf(seconds: number): string {
  if (seconds >= 3600 && seconds % 3600 === 0) return `${seconds / 3600} h`;
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60} min`;
  return `${seconds} s`;
}

/** A value's text as the page shows it: a number of seconds says so. */
export function settingText(rel: string, text: string): string {
  const key = rel.split(".").at(-1) ?? "";
  if (!/Seconds$/.test(key) || !/^\d+(\.\d+)?$/.test(text)) return text;
  return /^\d+$/.test(text) ? durationOf(Number(text)) : `${text} s`;
}

// Where a value came from -----------------------------------------------------------------------------------------------

/** One line for a whole connection: said once, never "Company" on each value. */
export function originSummary(origins: readonly Origin[]): string {
  if (origins.length === 0) return "";
  const yours = origins.filter((origin) => origin !== "company").length;
  if (yours === 0) return "Set by company";
  if (yours === origins.length) return "Yours";
  return `Company · ${yours} yours`;
}

/** The small tag on a value that is yours; a value that is the company's has none. */
export const YOURS_TAG: Readonly<Record<Origin, string | undefined>> = {
  company: undefined,
  yours: "yours",
  "yours-over-company": "yours, over company",
};

// Environments ----------------------------------------------------------------------------------------------------------

const KIND_WORDS: Readonly<Record<EnvKind, string>> = {
  local: "Local: everything runs",
  external: "External: reads run, writes ask",
  test: "Test: reads run, writes ask",
  production: "Production: reads run, writes are denied",
};

/** The environment a connection is in, as the page says it. `kind` is missing when the CLI sent no list of environments. */
export interface EnvironmentView {
  name: string;
  kind: EnvKind | undefined;
  masked: boolean;
  /** False for a name nobody defined: it counts as production. */
  defined: boolean;
  /** What the kind lets a call do, in words; empty when the kind is not known. */
  words: string;
}

export function environmentOf(name: string, list: readonly UiEnvironment[] | undefined): EnvironmentView {
  if (list === undefined) return { name, kind: undefined, masked: false, defined: true, words: "" };
  const found = list.find((one) => one.name === name);
  if (found === undefined) {
    return { name, kind: "production", masked: true, defined: false, words: `${KIND_WORDS.production}. Not a defined environment, so it counts as production` };
  }
  const masked = found.kind === "test" && found.masked ? ", masked" : "";
  return { name, kind: found.kind, masked: found.masked, defined: true, words: `${KIND_WORDS[found.kind]}${masked}` };
}

/** The label on an environment's chip: its name, and its kind unless the name is the kind. */
export function environmentChip(environment: EnvironmentView): string {
  if (environment.kind === undefined || environment.name === environment.kind) return environment.name;
  return `${environment.name} · ${environment.kind}`;
}

/** The kind in one word, for a table cell. */
export function kindWord(environment: EnvironmentView): string {
  if (environment.kind === undefined) return "";
  const word = environment.kind.charAt(0).toUpperCase() + environment.kind.slice(1);
  return environment.defined ? word : `${word} (not defined)`;
}
