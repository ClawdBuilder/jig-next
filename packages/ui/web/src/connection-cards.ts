// The Connections overview and each connection's page are drawn from these cards: the server's sections of rows of values,
// turned into one card for each thing a person would call a connection (the Jira site, a Mongo database, the log store, a
// relay). Pure functions, so connection-cards.test.ts checks them in Node.
import type { UiConnections, UiGitView } from "../../src/types.ts";
import { connectorMark } from "./components/Icon.tsx";
import { draftsOf } from "./connection-builders.ts";
import { originSummary } from "./connection-labels.ts";
import type { CardProblem, ConnectionCard, Draft, Sec } from "./connection-model.ts";
import { isTestable, secOf, settingLine } from "./connection-model.ts";
import { isHidden, needsAttention, secretNeed, secretSentence } from "./connections.ts";

export type {
  CardProblem,
  ConnectionCard,
  EnvironmentRow,
  Group,
  InfoLine,
  Line,
  Part,
  SettingLine,
} from "./connection-model.ts";
export { lineText } from "./connection-model.ts";

/** The keys each connector's "How it connects" already shows, so its page does not list them twice. */
const SHOWN_ABOVE: Readonly<Record<string, readonly string[]>> = {
  jira: ["site", "auth", "environment"],
  mongo: ["uri", "user", "password", "via", "authSource", "tls"],
  logs: ["backend", "environments"],
  transports: ["url", "token", "client", "kind", "services"],
};

/** The git keys the rules block says in words, so that "Other settings" does not list them twice. The base branch stays in the list. */
const SHOWN_IN_WORDS: readonly string[] = ["protected", "ticketKeys", "branchName", "commitMessage", "prTitle", "accounts"];

const shownAbove = (section: string, rel: string): boolean =>
  (SHOWN_ABOVE[section] ?? []).some((key) => rel === key || rel.startsWith(`${key}.`));

const inWords = (rel: string): boolean => SHOWN_IN_WORDS.some((key) => rel === key || rel.startsWith(`${key}.`));

/** Systems an agent reaches come first, then the rules for repositories and work, then anything else. */
const ORDER = ["jira", "mongo", "logs", "api", "ops", "transports", "git", "workflow"];
const rank = (section: string): number => {
  const at = ORDER.indexOf(section);
  return at === -1 ? ORDER.length : at;
};

const about = (problem: string, prefix: string): boolean => problem.startsWith(`${prefix}.`) || problem.startsWith(`${prefix}:`);

/** The server's problems that are about this connection: those that name its keys, and those that name no connection of the section. */
function problemsFor(sec: Sec, draft: Draft, all: readonly Draft[]): string[] {
  const mine = draft.prefixes;
  if (mine === undefined) return sec.problems;
  const others = all.flatMap((one) => one.prefixes ?? []);
  return sec.problems.filter((problem) => mine.some((prefix) => about(problem, prefix)) || !others.some((prefix) => about(problem, prefix)));
}

function cardOf(sec: Sec, draft: Draft, all: readonly Draft[], git: UiGitView | undefined): ConnectionCard {
  // An older CLI sends no words for the git rules: its values stay in the list.
  const words = sec.name === "git" && git !== undefined;
  const values = draft.own.map((one) => one.value);
  const problems = problemsFor(sec, draft, all);
  const need = secretNeed(values);
  const withheld = problems.length > 0 || values.some(isHidden);
  const problem: CardProblem | undefined = withheld
    ? { tone: "deny", text: "Hidden value", title: problems[0] ?? "A value that may be a secret is not shown: jig.json must hold a secret reference there." }
    : need;
  const settings = draft.own.map((one) => settingLine(sec.name, one));
  // A value a group on the page shows (read limits, services) is not listed again under the other settings.
  const inGroups = new Set((draft.groups ?? []).flatMap((group) => group.lines.map((line) => line.rel)));
  const notReady = settings.flatMap((line) => (line.secret !== undefined && needsAttention(line.secret) ? [`${line.label}: ${secretSentence(line.secret)}`] : []));
  return {
    id: draft.id,
    section: sec.name,
    testable: isTestable(draft.id),
    title: draft.title,
    mark: sec.connector !== undefined ? connectorMark(sec.connector) : sec.name === "transports" ? { icon: "link" } : undefined,
    address: draft.address,
    facts: draft.facts.slice(0, 3),
    environment: draft.environment,
    origin: originSummary(values.map((value) => value.origin)),
    problem,
    page: {
      connects: draft.connects,
      environments: draft.environments ?? [],
      groups: draft.groups ?? [],
      settings: settings.filter(
        (line) => !(draft.connects.length > 0 && shownAbove(sec.name, line.rel)) && !(words && inWords(line.rel)) && !inGroups.has(line.rel),
      ),
      errors: [...problems, ...notReady],
      cut: sec.cut,
      ...(words ? { git } : {}),
    },
  };
}

/** One card for each connection in the sections the server sent: the systems first, then the rules, then the rest. */
export function cardsOf(connections: UiConnections): ConnectionCard[] {
  const sections = [...connections.sections].sort((a, b) => rank(a.name) - rank(b.name));
  return sections.flatMap((section) => {
    const sec = secOf(section, connections.environments);
    const drafts = draftsOf(sec);
    return drafts.map((draft) => cardOf(sec, draft, drafts, connections.git));
  });
}
