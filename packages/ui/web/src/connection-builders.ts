// How each kind of section becomes connections: Jira, Mongo, the log store, git, the workflow, the relays, and any other
// section as one generic card. The server sends rows of values with full paths; a builder picks out what its connector
// reads and says it in words. A builder that finds nothing it knows gives no connection, and the section is shown as a
// generic card, so a section that is set is never missing from the page.
import { environmentOf, labelOf, settingText } from "./connection-labels.ts";
import type { Draft, EnvironmentRow, Group, InfoLine, Line, Own, Sec } from "./connection-model.ts";
import {
  capital,
  countOf,
  environmentLine,
  find,
  hostsOf,
  infoLine,
  m,
  plural,
  present,
  say,
  settingLine,
  signInOf,
  siteAddress,
  t,
  unique,
  urlHost,
  valueLine,
} from "./connection-model.ts";

/** The values of a row, with each one's path inside the row (an empty path when the row is one value). */
function within(row: Sec["rows"][number]): Own[] {
  return row.values.map((value) => ({ value, rel: value.path === row.path ? "" : value.path.slice(row.path.length + 1) }));
}

const own = (sec: Sec): Own[] => sec.values.map((value) => ({ value, rel: value.path }));

const firstOf = (rel: string): string => rel.split(".", 1)[0] ?? "";

/** The rows of a key that holds named entries (`connections.staging`): each entry's name and its row. */
function entriesOf(sec: Sec, key: string): { name: string; row: Sec["rows"][number] }[] {
  return sec.rows.filter((row) => row.path.startsWith(`${key}.`)).map((row) => ({ name: row.path.slice(key.length + 1), row }));
}

// Jira ----------------------------------------------------------------------------------------------------------------------

function jira(sec: Sec): Draft[] {
  const values = own(sec);
  const site = find(values, "site");
  const signIn = signInOf(values, "auth", "auth.transport");
  const environment = environmentOf(find(values, "environment")?.text ?? "external", sec.environments);
  const address = site === undefined ? "" : siteAddress(site.text);
  return [
    {
      id: "jira",
      title: "Jira",
      address,
      facts: signIn.facts,
      environment,
      own: values,
      connects: [...(site === undefined || address === "" ? [] : [{ label: "Address", origin: site.origin, ...(site.locked === true ? { locked: true } : {}), parts: [m(address)] }]), ...signIn.connects, environmentLine(environment)],
    },
  ];
}

// Mongo ---------------------------------------------------------------------------------------------------------------------

/** The keys of one connection; an entry that holds none of them holds named clusters, each with these keys. */
const CONNECTION_KEYS: ReadonlySet<string> = new Set(["uri", "user", "password", "authSource", "tls", "requireIndex", "services", "via"]);

function route(connection: Own[], at: (field: string) => string): { fact: Line | undefined; lines: InfoLine[] } {
  const get = (field: string) => find(connection, at(field));
  const host = get("via.ssh.host");
  const tunnel = get("via.tunnel");
  if (host !== undefined) {
    const key = infoLine("SSH key", get("via.ssh.key"));
    return { fact: say([t("Through SSH"), m(host.text)]), lines: [{ label: "Route", parts: [t("Through SSH"), m(host.text)] }, ...present([key])] };
  }
  if (tunnel !== undefined) {
    return { fact: say([t("Through tunnel"), m(tunnel.text)]), lines: [{ label: "Route", parts: [t("Through tunnel"), m(tunnel.text)] }] };
  }
  return { fact: undefined, lines: [] };
}

function mongoEntry(sec: Sec, name: string, row: Sec["rows"][number]): Draft {
  const connection = within(row);
  const accessRow = sec.rows.find((one) => one.path === `access.${name}`);
  const access = (accessRow === undefined ? [] : within(accessRow)).map((one) => ({ ...one, rel: one.rel === "" ? "access" : `access.${one.rel}` }));
  const single = connection.some((one) => one.rel === "" || CONNECTION_KEYS.has(firstOf(one.rel)));
  const clusters = single ? [""] : unique(connection.map((one) => firstOf(one.rel)));
  const at = (cluster: string) => (field: string) => (cluster === "" ? field : `${cluster}.${field}`);
  const value = (cluster: string, field: string) => find(connection, at(cluster)(field));

  const hosts = unique(clusters.flatMap((cluster) => present([value(cluster, "uri")]).map((uri) => hostsOf(uri.text))));
  const first = clusters[0] ?? "";
  const routed = clusters.map((cluster) => route(connection, at(cluster))).find((one) => one.fact !== undefined);
  const facts = single
    ? present([valueLine("User", value(first, "user")), valueLine("Password", value(first, "password")), routed?.fact])
    : present([say([t(plural(clusters.length, "cluster", "clusters"))]), routed?.fact]);

  const connects: InfoLine[] = clusters.flatMap((cluster) => {
    const label = (words: string) => (cluster === "" ? words : `${words} (${cluster})`);
    const uri = value(cluster, "uri");
    const lines = [
      uri === undefined ? undefined : { label: label("Address"), origin: uri.origin, ...(uri.locked === true ? { locked: true } : {}), parts: [m(hostsOf(uri.text))] },
      infoLine(label("User"), value(cluster, "user")),
      infoLine(label("Password"), value(cluster, "password")),
      infoLine(label("Auth database"), value(cluster, "authSource")),
    ];
    return [...present(lines), ...route(connection, at(cluster)).lines.map((line) => ({ ...line, label: label(line.label) }))];
  });

  const environment = environmentOf(name, sec.environments);
  const limits: Group = {
    title: "Read limits",
    lines: access.map((one) => settingLine(sec.name, one)),
  };
  const services: Group = {
    title: "Services",
    lines: connection
      .filter((one) => one.rel.split(".").slice(0, 2).includes("services"))
      .map((one) => {
        const parts = one.rel.split(".");
        const inside = parts.indexOf("services");
        const rest = parts.slice(inside + 1).join(".");
        const cluster = inside === 0 ? "" : `${parts[0]}`;
        return settingLine(sec.name, one, rest === "" ? "Services" : cluster === "" ? rest : `${rest} (${cluster})`);
      }),
  };
  return {
    id: `mongo:${name}`,
    title: `Mongo · ${name}`,
    address: hosts.join(", "),
    facts: facts.slice(0, 3),
    environment,
    own: [...connection, ...access],
    connects: [...connects, environmentLine(environment)],
    groups: [limits, services].filter((group) => group.lines.length > 0),
    prefixes: [`${sec.name}.connections.${name}`, `${sec.name}.access.${name}`],
  };
}

function mongo(sec: Sec): Draft[] {
  return entriesOf(sec, "connections").map(({ name, row }) => mongoEntry(sec, name, row));
}

// Logs ----------------------------------------------------------------------------------------------------------------------

const BACKENDS: Readonly<Record<string, string>> = { elasticsearch: "Elasticsearch", opensearch: "OpenSearch", loki: "Loki" };

function logsEnvironment(sec: Sec, name: string, row: Sec["rows"][number]): EnvironmentRow {
  const values = within(row);
  const text = (rel: string) => find(values, rel)?.text;
  const filter = values.filter((one) => one.rel.startsWith("filter.")).map((one) => `${one.rel.slice("filter.".length)}=${one.value.text}`);
  return {
    name,
    target: text("index") ?? text("selector") ?? "",
    filter,
    environment: environmentOf(text("jigEnvironment") ?? name, sec.environments),
  };
}

function logs(sec: Sec): Draft[] {
  const values = own(sec);
  const type = find(values, "backend.type")?.text ?? "elasticsearch";
  const url = find(values, "backend.url");
  const proxy = find(values, "backend.consoleProxy");
  const signIn = signInOf(values, "backend.auth", "backend.transport");
  const environments = entriesOf(sec, "environments").map(({ name, row }) => logsEnvironment(sec, name, row));
  const backend = `${BACKENDS[type] ?? capital(type)}${proxy === undefined ? "" : " through a console proxy"}`;
  const facts = [
    say([t(backend)]),
    ...signIn.facts.slice(0, 1),
    ...(environments.length === 0 ? [] : [say([t(plural(environments.length, "environment", "environments"))])]),
  ];
  return [
    {
      id: "logs",
      title: "Logs",
      address: url === undefined ? "" : urlHost(url.text),
      facts,
      own: values,
      connects: present([
        infoLine("Address", url),
        ...signIn.connects,
        infoLine("Console proxy", proxy),
        infoLine("Tenant", find(values, "backend.tenant")),
      ]),
      environments,
    },
  ];
}

// Git -----------------------------------------------------------------------------------------------------------------------

const RULES: [string, string][] = [
  ["branchName", "branch"],
  ["commitMessage", "commit"],
  ["prTitle", "PR title"],
];

/** "Branch, commit and PR title rules": the naming rules that are set. */
function rulesWords(values: readonly Own[]): string | undefined {
  // A rule is one value (a custom pattern) or a few under its name (a template: `branchName.formats`).
  const set = (key: string): boolean => values.some((one) => one.rel === key || one.rel.startsWith(`${key}.`));
  const names = RULES.filter(([key]) => set(key)).map(([, words]) => words);
  if (names.length === 0) return undefined;
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return capital(`${list} ${names.length === 1 ? "rule" : "rules"}`);
}

function git(sec: Sec): Draft[] {
  const values = own(sec);
  const base = find(values, "base");
  const protectedCount = countOf(find(values, "protected"));
  const accounts = sec.values.filter((one) => one.path.startsWith("accounts.")).length;
  const rules = rulesWords(values);
  const keys = countOf(find(values, "ticketKeys"));
  return [
    {
      id: "git",
      title: "Git",
      address: base === undefined ? "" : `base ${base.text}`,
      facts: present([
        protectedCount === 0 ? undefined : say([t(plural(protectedCount, "protected branch", "protected branches"))]),
        accounts === 0 ? undefined : say([t(plural(accounts, "account", "accounts"))]),
        keys === 0 ? undefined : say([t(plural(keys, "ticket key", "ticket keys"))]),
        rules === undefined ? undefined : say([t(rules)]),
      ]),
      own: values,
      connects: [],
    },
  ];
}

// Workflow ------------------------------------------------------------------------------------------------------------------

function workflow(sec: Sec): Draft[] {
  const values = own(sec);
  const folders = countOf(find(values, "folders"));
  const tests = unique(sec.values.filter((one) => one.path.startsWith("tests.")).map((one) => firstOf(one.path.slice("tests.".length)))).length;
  const timeout = find(values, "testTimeoutSeconds");
  const firstFolder = find(values, "folders")?.text.split(", ")[0];
  return [
    {
      id: "workflow",
      title: "Workflow",
      address: find(values, "ticketsDir")?.text ?? (folders === 0 ? "" : (firstFolder ?? "")),
      facts: present([
        folders === 0 ? undefined : say([t(plural(folders, "workflow folder", "workflow folders"))]),
        tests === 0 ? undefined : say([t(plural(tests, "test command", "test commands"))]),
        timeout === undefined ? undefined : say([t("Tests time out after"), m(settingText("testTimeoutSeconds", timeout.text))]),
      ]),
      own: values,
      connects: [],
    },
  ];
}

// Transports ----------------------------------------------------------------------------------------------------------------

function transports(sec: Sec): Draft[] {
  return sec.rows.map((row) => {
    const values = within(row);
    const url = find(values, "url");
    const kind = find(values, "kind");
    const client = find(values, "client");
    const token = find(values, "token");
    const served = unique(values.filter((one) => one.rel.startsWith("services.")).map((one) => firstOf(one.rel.slice("services.".length))));
    return {
      id: `transports:${row.path}`,
      title: row.path,
      address: url === undefined ? "" : urlHost(url.text),
      facts: present([
        valueLine("Kind", kind),
        valueLine("Client", client),
        served.length === 0 ? undefined : say([t("Serves"), m(served.join(", "))]),
      ]),
      own: values,
      connects: present([
        infoLine("Address", url),
        infoLine("Signs in", token),
        infoLine("Client", client),
        served.length === 0 ? undefined : { label: "Serves", parts: [m(served.join(", "))] },
      ]),
      prefixes: [`${sec.name}.${row.path}`],
    };
  });
}

// Any other section ---------------------------------------------------------------------------------------------------------

/** One card for a section no builder knows: its first three values, each as "Label value". */
export function generic(sec: Sec): Draft {
  const values = own(sec);
  return {
    id: sec.name,
    title: capital(sec.name),
    address: "",
    facts: values.slice(0, 3).map((one) => say([t(labelOf(sec.name, one.rel)), m(settingText(one.rel, one.value.text))], one.value.secret)),
    own: values,
    connects: [],
  };
}

const BUILDERS: Readonly<Record<string, (sec: Sec) => Draft[]>> = { jira, mongo, logs, git, workflow, transports };

/** The connections of a section: one or several by the builder for its name, or one generic card. */
export function draftsOf(sec: Sec): Draft[] {
  const made = BUILDERS[sec.name]?.(sec) ?? [];
  return made.length > 0 ? made : [generic(sec)];
}
