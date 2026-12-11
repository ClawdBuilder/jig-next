// What the Connections page works out from a section's rows: the words for where a value came from and for a secret
// reference's state, and the one line a row is summed up in. Pure functions, so connections.test.ts can check them in Node.
import type { UiConnectionRow, UiSecretState, UiSettingValue, UiStatus } from "../../src/types.ts";
import { formatAgo } from "./format.ts";

/** The path of the value that says a row or a section was cut short, as the server writes it. */
export const CUT = "…";

type Origin = UiSettingValue["origin"];
type SecretName = UiSecretState["state"];

export const ORIGIN_WORD: Readonly<Record<Origin, string>> = {
  company: "Company",
  yours: "Yours",
  "yours-over-company": "Yours, over company",
};

/** One word for a row whose values came from more than one place. */
export function originWord(origins: readonly Origin[]): string {
  const set = new Set(origins);
  if (set.size <= 1) return origins[0] === undefined ? "" : ORIGIN_WORD[origins[0]];
  // Yours written over the company's is the thing worth saying; otherwise the row is theirs with some of yours added.
  return set.has("yours-over-company") ? ORIGIN_WORD["yours-over-company"] : "Company and yours";
}

/** The word for a secret reference's state, in a row's details. */
export const SECRET_WORD: Readonly<Record<SecretName, string>> = {
  found: "found",
  missing: "missing",
  set: "set",
  "not-set": "not set",
  declared: "declared",
  "not-declared": "not declared",
  "not-checked": "not checked",
  "backend-off": "backend off",
};

/** What a person has to do something about: ask for a secret that is not there, deny for a backend that is off. */
export const SECRET_TONE: Readonly<Record<SecretName, "quiet" | "ask" | "deny">> = {
  found: "quiet",
  set: "quiet",
  declared: "quiet",
  "not-checked": "quiet",
  missing: "ask",
  "not-set": "ask",
  "not-declared": "ask",
  "backend-off": "deny",
};

const NEED_WORD: Readonly<Record<SecretName, string>> = {
  ...SECRET_WORD,
  missing: "Secret not there",
  "not-set": "Variable not set",
  "not-declared": "Command not declared",
  "backend-off": "Backend off",
};

/** The one chip a row gets when a secret in it is not ready: the worst one's words, or a count when there are several. */
export function secretNeed(values: readonly UiSettingValue[]): { tone: "ask" | "deny"; text: string; title: string } | undefined {
  const needing = values.flatMap((value) => (value.secret !== undefined && SECRET_TONE[value.secret.state] !== "quiet" ? [value.secret] : []));
  const first = needing[0];
  if (first === undefined) return undefined;
  const tone = needing.some((secret) => SECRET_TONE[secret.state] === "deny") ? "deny" : "ask";
  const worst = needing.find((secret) => SECRET_TONE[secret.state] === tone) ?? first;
  return {
    tone,
    text: needing.length === 1 ? NEED_WORD[worst.state] : `${needing.length} secrets not ready`,
    title: needing.map((secret) => `${secret.reference}: ${SECRET_WORD[secret.state]}`).join("\n"),
  };
}

/** A value's path from its row, as the row's own name already says the rest. */
export function relativePath(row: string, path: string): string {
  return path.startsWith(`${row}.`) ? path.slice(row.length + 1) : path;
}

/** The values a row's line names, and how many more there are. A row that is one value gives its text alone. */
export function summaryOf(row: UiConnectionRow, limit = 3): { parts: { label: string | undefined; text: string }[]; more: number } {
  const values = row.values.filter((value) => value.path !== CUT);
  return {
    parts: values.slice(0, limit).map((value) => ({
      label: value.path === row.path ? undefined : relativePath(row.path, value.path),
      text: value.text,
    })),
    more: Math.max(0, values.length - limit),
  };
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "5 sections · from jig.json and 1 extended file · checked 2 min ago". */
export function connectionsMeta(data: UiStatus): string {
  const sections = count(data.connections?.sections.length ?? 0, "section", "sections");
  const extended = data.extendsFiles.length;
  const source = !data.configFile.exists
    ? "no jig.json yet"
    : extended === 0
      ? "from jig.json"
      : `from jig.json and ${count(extended, "extended file", "extended files")}`;
  return `${sections} · ${source} · checked ${formatAgo(data.generatedAt)}`;
}
