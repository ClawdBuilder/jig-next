// What the Connections pages work out about secrets and the head: the words for a secret reference's state, the one chip a
// connection gets when a secret in it is not ready, and the meta line. Pure functions, so connections.test.ts can check them
// in Node.
import type { UiSecretState, UiSettingValue, UiStatus } from "../../src/types.ts";
import { formatAgo } from "./format.ts";

/** The path of the value that says a row or a section was cut short, as the server writes it. */
export const CUT = "…";

/** The text the server puts where a value at a key that holds credentials is not a secret reference. */
const HIDDEN = "(hidden:";

/** Whether the server held this value back, because it may be a secret. */
export const isHidden = (value: UiSettingValue): boolean => value.text.startsWith(HIDDEN);

type SecretName = UiSecretState["state"];

/** The word for a secret reference's state, in a connection's details. */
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

/** What is wrong with a secret, as a sentence for a note at the top of a page. */
export function secretSentence(secret: UiSecretState): string {
  switch (secret.state) {
    case "missing":
      return `${secret.reference} is not there.`;
    case "not-set":
      return `${secret.reference} is not set in the environment the workbench runs in.`;
    case "not-declared":
      return `${secret.reference} is not declared in secrets.commands.`;
    case "backend-off":
      return `${secret.reference} cannot be read: the ${secret.backend} backend is not turned on.`;
    default:
      return `${secret.reference} is ${SECRET_WORD[secret.state]}.`;
  }
}

/** Whether a secret's state is one a person has to do something about. */
export const needsAttention = (secret: UiSecretState): boolean => SECRET_TONE[secret.state] !== "quiet";

/** The one chip a connection gets when a secret in it is not ready: the worst one's words, or a count when there are several. */
export function secretNeed(values: readonly UiSettingValue[]): { tone: "ask" | "deny"; text: string; title: string } | undefined {
  const needing = values.flatMap((value) => (value.secret !== undefined && needsAttention(value.secret) ? [value.secret] : []));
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

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "5 connections · from jig.json and 1 extended file · checked 2 min ago". */
export function connectionsMeta(data: UiStatus, connections: number): string {
  const extended = data.extendsFiles.length;
  const source = !data.configFile.exists
    ? "no jig.json yet"
    : extended === 0
      ? "from jig.json"
      : `from jig.json and ${count(extended, "extended file", "extended files")}`;
  return `${count(connections, "connection", "connections")} · ${source} · checked ${formatAgo(data.generatedAt)}`;
}
