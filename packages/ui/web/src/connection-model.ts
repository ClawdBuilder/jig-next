// The shapes the Connections pages are drawn from, and the small helpers the builders share. A connection is turned from the
// server's rows of values into a ConnectionCard by connection-builders.ts and connection-cards.ts; nothing here knows React.
import type { UiConnectionSection, UiEnvironment, UiGitView, UiSecretState, UiSettingValue } from "../../src/types.ts";
import type { Mark } from "./components/Icon.tsx";
import { settingText, labelOf } from "./connection-labels.ts";
import type { EnvironmentView } from "./connection-labels.ts";
import { CUT } from "./connections.ts";

export type Origin = UiSettingValue["origin"];

/** A piece of a line: plain words, or something a person could type (a name, an address, a reference) in mono. */
export interface Part {
  text: string;
  mono?: boolean;
  muted?: boolean;
}

/** One line of words. A secret reference in it carries its state, which the page shows when it needs attention. */
export interface Line {
  parts: Part[];
  secret?: UiSecretState;
}

/** A line of "How it connects", under a label. */
export interface InfoLine extends Line {
  label: string;
  /** Where its value came from, when it is one value of the settings: yours gets the same tag as in the lists. */
  origin?: Origin;
  /** True when a company file locks the value: the page marks it with a lock. */
  locked?: boolean;
}

/** One value, as "All settings" and the other lists show it. */
export interface SettingLine {
  /** Its path inside the connection, so the page can leave out what "How it connects" already says. */
  rel: string;
  label: string;
  text: string;
  origin: Origin;
  secret?: UiSecretState;
  /** True when a company file locks the value: the page marks it with a lock. */
  locked?: boolean;
}

export interface Group {
  title: string;
  lines: SettingLine[];
}

/** One row of a log store's environments. */
export interface EnvironmentRow {
  name: string;
  /** The index (Elasticsearch, OpenSearch) or the stream selector (Loki). */
  target: string;
  /** One "field=value" a line. */
  filter: string[];
  /** The Jig environment its results are judged in; the environment's name when none is set. */
  environment: EnvironmentView;
}

export interface CardProblem {
  tone: "ask" | "deny";
  text: string;
  title: string;
}

export interface ConnectionCard {
  /** Stable while the settings are: the section's name, or "section:entry" (mongo:staging, transports:<relay>). */
  id: string;
  /** The key of jig.json this came from. */
  section: string;
  /** Whether the page offers "Test connection": the Jira site, a Mongo database and the log store, as the CLI maps them. */
  testable: boolean;
  title: string;
  /** The connector's logo or page icon; none gives the section's letters. */
  mark: Mark | undefined;
  /** One short line: a host, a site, a branch; empty when there is none. */
  address: string;
  /** At most three short lines. */
  facts: Line[];
  environment: EnvironmentView | undefined;
  /** Said once for the whole connection: "Set by company", "Yours" or "Company · 2 yours". */
  origin: string;
  problem: CardProblem | undefined;
  page: {
    connects: InfoLine[];
    /** The log store's environments; none for any other connection. */
    environments: EnvironmentRow[];
    /** Extra lists before "All settings": a Mongo connection's read limits and services. */
    groups: Group[];
    settings: SettingLine[];
    /** What is wrong, one note each, for the top of the page. */
    errors: string[];
    /** What the server says it left out. */
    cut: string[];
    /** The git section's rules, lists and accounts said in words, for the Git connection; none for any other. */
    git?: UiGitView;
  };
}

/**
 * The connections that can be tested: the ids the CLI maps to a connector (`jira`, `logs`, `mongo:<environment>`), with a
 * Mongo name of the characters the server's route takes. A card that is anything else has no test button.
 */
export const isTestable = (id: string): boolean => /^(?:jira|logs|mongo:[A-Za-z0-9_.-]{1,64})$/.test(id);

// Words -------------------------------------------------------------------------------------------------------------------

export const t = (text: string): Part => ({ text });
export const m = (text: string): Part => ({ text, mono: true });
export const quiet = (text: string): Part => ({ text, muted: true });

export function say(parts: Part[], secret?: UiSecretState): Line {
  return secret === undefined ? { parts } : { parts, secret };
}

/** A line as plain text, for a title, a test or a screen reader. */
export const lineText = (line: Line): string => line.parts.map((part) => part.text).join(" ");

export const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export const unique = <T>(items: readonly T[]): T[] => [...new Set(items)];

/** How many items a list value has: the server writes a list as its items joined by a comma, and an empty one as "(empty)". */
export function countOf(value: UiSettingValue | undefined): number {
  if (value === undefined || value.text === "(empty)" || value.text === "") return 0;
  return value.text.split(", ").length;
}

// Addresses ---------------------------------------------------------------------------------------------------------------

/** The hosts of a database address, never what is before an "@": the server hides a user, and anything that is left
 *  of one is cut here too. */
export function hostsOf(address: string): string {
  const rest = address.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  const bare = rest.split(/[?#]/, 1)[0] ?? "";
  const hosts = bare.slice(bare.lastIndexOf("@") + 1);
  return hosts.split("/", 1)[0] ?? "";
}

/** A site without its scheme and closing slash; a path stays, as a Data Center site often has one. */
export const siteAddress = (site: string): string => site.replace(/^https?:\/\//i, "").replace(/\/+$/, "");

/** The host, and the port when it is not the scheme's own, of an address. */
export function urlHost(address: string): string {
  try {
    return new URL(address).host || siteAddress(address);
  } catch {
    return hostsOf(address);
  }
}

// What the builders work on -----------------------------------------------------------------------------------------------

/** One value of a connection, with its path inside that connection (`uri`, `via.ssh.host`, `access.deny`). */
export interface Own {
  value: UiSettingValue;
  rel: string;
}

export const find = (own: readonly Own[], rel: string): UiSettingValue | undefined => own.find((one) => one.rel === rel)?.value;

/** A section as the builders read it: its rows with the cut note taken out, and every value in order. */
export interface Sec {
  name: string;
  connector: string | undefined;
  rows: { path: string; values: UiSettingValue[] }[];
  values: UiSettingValue[];
  /** What the server says it left out. */
  cut: string[];
  problems: string[];
  environments: readonly UiEnvironment[] | undefined;
}

export function secOf(section: UiConnectionSection, environments: readonly UiEnvironment[] | undefined): Sec {
  const cut: string[] = [];
  const rows = section.rows.flatMap((row) => {
    const values = row.values.filter((value) => {
      if (value.path !== CUT) return true;
      cut.push(value.text);
      return false;
    });
    return row.path === CUT ? [] : [{ path: row.path, values }];
  });
  return {
    name: section.name,
    connector: section.connector,
    rows,
    values: rows.flatMap((row) => row.values),
    cut,
    problems: section.problems,
    environments,
  };
}

/** A connection before the facts that every connection gets the same way (origin, problem, settings) are added. */
export interface Draft {
  id: string;
  title: string;
  address: string;
  facts: Line[];
  environment?: EnvironmentView;
  own: Own[];
  connects: InfoLine[];
  environments?: EnvironmentRow[];
  groups?: Group[];
  /** What the server's problems of this section start with when they are about this connection. Not set: all of them are. */
  prefixes?: string[];
}

export function settingLine(section: string, one: Own, label?: string): SettingLine {
  const line: SettingLine = {
    rel: one.rel,
    label: label ?? (labelOf(section, one.rel) || "Value"),
    text: settingText(one.rel, one.value.text),
    origin: one.value.origin,
  };
  if (one.value.secret !== undefined) line.secret = one.value.secret;
  if (one.value.locked === true) line.locked = true;
  return line;
}

/** A value as one line: its label, then the value in mono (a secret reference keeps its state). */
export function valueLine(label: string, value: UiSettingValue | undefined, rel = ""): Line | undefined {
  if (value === undefined) return undefined;
  return say([t(label), m(settingText(rel, value.text))], value.secret);
}

export function infoLine(label: string, value: UiSettingValue | undefined, rel = ""): InfoLine | undefined {
  if (value === undefined) return undefined;
  return { label, origin: value.origin, ...(value.locked === true ? { locked: true } : {}), ...say([m(settingText(rel, value.text))], value.secret) };
}

/** The lock a line carries when the value it shows is one the company locks. */
const lockOf = (value: UiSettingValue): { locked?: true } => (value.locked === true ? { locked: true } : {});

/** The environment's line of "How it connects": its name, then what its kind lets a call do. */
export function environmentLine(environment: EnvironmentView): InfoLine {
  return { label: "Environment", parts: [m(environment.name), ...(environment.words === "" ? [] : [quiet(environment.words)])] };
}

export const present = <T>(items: readonly (T | undefined)[]): T[] => items.filter((item): item is T => item !== undefined);

// How a connection signs in -----------------------------------------------------------------------------------------------

/**
 * How Jira or the log store signs in, from the values at `auth` (a token, an OAuth command, a sign-in service, an API key
 * or a password) and at `transport`, which names a relay that signs in for it. One of them is set.
 */
export function signInOf(
  own: readonly Own[],
  auth: string,
  transport: string,
): { facts: Line[]; connects: InfoLine[] } {
  const at = (key: string) => find(own, `${auth}.${key}`);
  const relay = find(own, transport);
  if (relay !== undefined) {
    return {
      facts: [say([t("Signs in through relay"), m(relay.text)])],
      connects: [
        { label: "Signs in", parts: [t("Through a relay")] },
        { label: "Relay", ...lockOf(relay), parts: [m(relay.text)] },
      ],
    };
  }
  const how: [string, string][] = [
    ["token", "Token"],
    ["oauth", "OAuth through"],
    ["signIn", "Sign-in service"],
    ["apiKey", "API key"],
    ["password", "Password"],
  ];
  for (const [key, words] of how) {
    const value = at(key);
    if (value === undefined) continue;
    const account = at("email") ?? at("username");
    const asLine = account === undefined ? [] : [say([t("As"), m(account.text)])];
    return {
      facts: [say([t(words), m(value.text)], value.secret), ...asLine],
      connects: [
        { label: "Signs in", ...lockOf(value), ...say([t(words), m(value.text)], value.secret) },
        ...(account === undefined ? [] : [{ label: "Account", ...lockOf(account), parts: [m(account.text)] }]),
      ],
    };
  }
  return { facts: [], connects: [] };
}
