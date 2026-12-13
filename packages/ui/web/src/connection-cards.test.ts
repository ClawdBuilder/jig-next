import { describe, expect, test } from "vitest";
import type { UiConnections, UiConnectionSection, UiEnvironment } from "../../src/types.ts";
import { cardsOf, lineText } from "./connection-cards.ts";
import type { ConnectionCard } from "./connection-cards.ts";
import { environmentChip, environmentOf, kindWord, labelOf, originSummary, settingText, wordsOf } from "./connection-labels.ts";
import { ENVIRONMENTS, row, SAMPLE, section, vals } from "./connection-fixtures.ts";
import type { Spec } from "./connection-fixtures.ts";
import { hostsOf, siteAddress, urlHost } from "./connection-model.ts";

const cards = (sections: UiConnectionSection[], environments: UiEnvironment[] | null = ENVIRONMENTS): ConnectionCard[] =>
  cardsOf({ sections, ...(environments === null ? {} : { environments }) } satisfies UiConnections);

const one = (sections: UiConnectionSection[], index = 0): ConnectionCard => {
  const found = cards(sections)[index];
  if (found === undefined) throw new Error("no such card");
  return found;
};

const facts = (card: ConnectionCard): string[] => card.facts.map(lineText);

describe("a Jira site", () => {
  test("is one card with the site as its address, and says it signs in through a relay", () => {
    const card = one([
      section("jira", [row("site", vals("", { site: "https://jira.example.com/jira/" })), row("auth", vals("auth", { transport: "acme-relay" }))], { connector: "jira" }),
    ]);
    expect(card).toMatchObject({ id: "jira", section: "jira", title: "Jira", address: "jira.example.com/jira", origin: "Yours", problem: undefined });
    expect(card.mark).toEqual({ brand: "jira" });
    expect(facts(card)).toEqual(["Signs in through relay acme-relay"]);
    // No environment is set, so it is external.
    expect(card.environment).toMatchObject({ name: "external", kind: "external", words: "External: reads run, writes ask" });
    expect(card.page.connects.map((line) => [line.label, lineText(line)])).toEqual([
      ["Address", "jira.example.com/jira"],
      ["Signs in", "Through a relay"],
      ["Relay", "acme-relay"],
      ["Environment", "external External: reads run, writes ask"],
    ]);
  });

  test("with a token whose secret is missing, shows the reference and its state, and the ask chip", () => {
    const card = one([
      section("jira", [
        row("site", vals("", { site: "https://jira.example.com" })),
        row("auth", vals("auth", { email: "dev@example.com", token: { text: "pass:work/jira-token", secret: "missing" } })),
        row("environment", vals("", { environment: "staging" })),
      ]),
    ]);
    expect(facts(card)).toEqual(["Token pass:work/jira-token", "As dev@example.com"]);
    expect(card.facts[0]?.secret).toMatchObject({ reference: "pass:work/jira-token", state: "missing" });
    expect(card.problem).toMatchObject({ tone: "ask", text: "Secret not there" });
    expect(card.page.errors).toEqual(["Signs in · token: pass:work/jira-token is not there."]);
    expect(card.environment?.words).toBe("Test: reads run, writes ask, masked");
    expect(card.page.connects.find((line) => line.label === "Signs in")?.secret?.state).toBe("missing");
  });

  test("signs in through an OAuth command, or a sign-in service", () => {
    const oauth = one([section("jira", [row("auth", vals("auth", { oauth: { text: "cmd:jira-oauth", secret: "declared" } }))])]);
    expect(facts(oauth)).toEqual(["OAuth through cmd:jira-oauth"]);
    expect(oauth.problem).toBeUndefined();
    const service = one([section("jira", [row("auth", vals("auth", { signIn: "acme-sso" }))])]);
    expect(facts(service)).toEqual(["Sign-in service acme-sso"]);
  });
});

const staging = (patch: Record<string, Spec> = {}) => vals("connections.staging", { uri: "mongodb://•••@db1.example.com:27017,db2.example.com:27017/orders?replicaSet=rs0", user: "agent", password: { text: "pass:mongo/staging", secret: "found" }, ...patch });

describe("Mongo connections", () => {
  const mongo = section(
    "mongo",
    [
      row("connections.staging", staging()),
      row(
        "connections.prod",
        vals("connections.prod", { uri: "mongodb+srv://cluster.example.com/orders", user: { text: "pass:mongo/prod-user", secret: "found" }, password: { text: "pass:mongo/prod", secret: "found" }, "via.ssh.host": "bastion.example.com", "via.ssh.key": { text: "pass:ssh/bastion", secret: "found" }, "services.orders": "orders" }, "company"),
      ),
      row(
        "connections.reports",
        vals("connections.reports", { "orders.uri": "mongodb://orders-db.example.com", "orders.user": "reader", "billing.uri": "mongodb://billing-db.example.com", "billing.user": "reader", "billing.requireIndex": "false" }),
      ),
      row("access.staging", vals("access.staging", { deny: "billing.cards, *.notes" })),
    ],
    { connector: "mongo" },
  );

  test("are one card for each entry of connections, named after the entry", () => {
    const all = cards([mongo]);
    expect(all.map((card) => [card.id, card.title, card.environment?.name])).toEqual([
      ["mongo:staging", "Mongo · staging", "staging"],
      ["mongo:prod", "Mongo · prod", "prod"],
      ["mongo:reports", "Mongo · reports", "reports"],
    ]);
    // The mark is letters: the page has no logo for Mongo.
    expect(all[0]?.mark).toBeUndefined();
  });

  test("give the hosts as the address, never a user, and the user, password and route as facts", () => {
    const [stagingCard, prod] = cards([mongo]);
    expect(stagingCard?.address).toBe("db1.example.com:27017,db2.example.com:27017");
    expect(facts(stagingCard as ConnectionCard)).toEqual(["User agent", "Password pass:mongo/staging"]);
    expect(prod?.address).toBe("cluster.example.com");
    expect(facts(prod as ConnectionCard)).toEqual(["User pass:mongo/prod-user", "Password pass:mongo/prod", "Through SSH bastion.example.com"]);
    expect(JSON.stringify(cards([mongo]).map((card) => [card.address, card.facts, card.page.connects]))).not.toContain("•••");
  });

  test("that has several clusters says how many, and gives each its own lines", () => {
    const reports = cards([mongo])[2] as ConnectionCard;
    expect(reports.address).toBe("orders-db.example.com, billing-db.example.com");
    expect(facts(reports)).toEqual(["2 clusters"]);
    expect(reports.page.connects.map((line) => line.label)).toEqual(["Address (orders)", "User (orders)", "Address (billing)", "User (billing)", "Environment"]);
    expect(reports.page.settings.map((line) => line.label)).toContain("Reads must use an index (billing)");
  });

  test("say what the environment lets a call do, and that an undefined one counts as production", () => {
    const [stagingCard, prod, reports] = cards([mongo]) as [ConnectionCard, ConnectionCard, ConnectionCard];
    expect(stagingCard.environment?.words).toBe("Test: reads run, writes ask, masked");
    expect(prod.environment?.words).toBe("Production: reads run, writes are denied");
    expect(reports.environment).toMatchObject({ defined: false, kind: "production" });
    expect(reports.environment?.words).toContain("counts as production");
  });

  test("have read limits and services on their page when they have them", () => {
    const [stagingCard, prod] = cards([mongo]) as [ConnectionCard, ConnectionCard];
    expect(stagingCard.page.groups.map((group) => group.title)).toEqual(["Read limits"]);
    expect(stagingCard.page.groups[0]?.lines).toEqual([{ rel: "access.deny", label: "Not readable", text: "billing.cards, *.notes", origin: "yours" }]);
    expect(prod.page.groups.map((group) => group.title)).toEqual(["Services"]);
    expect(prod.page.groups[0]?.lines).toEqual([{ rel: "services.orders", label: "orders", text: "orders", origin: "company" }]);
    // The read limits are among all the settings too, under their human label.
    // Address, user and password are in "How it connects", so the page does not list them again.
    expect(stagingCard.page.settings.map((line) => line.label)).toEqual([]);
  });

  test("keep each problem the server names on the connection it is about", () => {
    const withProblems = section("mongo", mongo.rows, {
      connector: "mongo",
      problems: ["mongo.connections.prod.password: holds a value where a secret reference belongs", "mongo: 3 more values hold a value where a secret reference belongs"],
    });
    const [stagingCard, prod] = cards([withProblems]) as [ConnectionCard, ConnectionCard];
    expect(stagingCard.page.errors).toEqual(["mongo: 3 more values hold a value where a secret reference belongs"]);
    expect(prod.page.errors).toHaveLength(2);
    expect(prod.problem).toMatchObject({ tone: "deny", text: "Hidden value" });
    expect(stagingCard.problem).toMatchObject({ tone: "deny", text: "Hidden value" });
  });

  test("with only a read limit and no connection are shown as a generic card, so nothing set is missing", () => {
    const only = section("mongo", [row("access.staging", vals("access.staging", { deny: "x" }))], { connector: "mongo" });
    expect(cards([only]).map((card) => [card.id, card.title])).toEqual([["mongo", "Mongo"]]);
  });
});

describe("the log store", () => {
  const logs = (backend: Record<string, Spec>, extra: ReturnType<typeof row>[] = []) =>
    section(
      "logs",
      [
        row("backend", vals("backend", backend)),
        row("environments.prod", vals("environments.prod", { index: "app-prod-*", "filter.app": "orders-api", "filter.tier": "web, api", jigEnvironment: "production" })),
        row("environments.staging", vals("environments.staging", { index: "app-stg-*" }, "company")),
        row("maxWindow", vals("", { maxWindow: "24h" })),
        ...extra,
      ],
      { connector: "logs" },
    );

  test("is one card: the backend in words, how it signs in, and how many environments", () => {
    const card = one([logs({ type: "opensearch", url: "https://logs.example.com:9243/", consoleProxy: "https://proxy.example.com", "auth.token": { text: "pass:logs/token", secret: "found" } })]);
    expect(card).toMatchObject({ id: "logs", title: "Logs", address: "logs.example.com:9243", environment: undefined, origin: "Company · 9 yours" });
    expect(card.mark).toEqual({ icon: "logs" });
    expect(facts(card)).toEqual(["OpenSearch through a console proxy", "Token pass:logs/token", "2 environments"]);
  });

  test("through a relay needs no token, and Loki reads a selector", () => {
    const card = one([logs({ type: "loki", url: "https://loki.example.com", transport: "acme-relay" })]);
    expect(facts(card)).toEqual(["Loki", "Signs in through relay acme-relay", "2 environments"]);
    expect(card.page.connects.map((line) => line.label)).toEqual(["Address", "Signs in", "Relay"]);
  });

  test("has a table of its environments: the index or selector, the filter, the Jig environment and its kind", () => {
    const card = one([logs({ url: "https://logs.example.com" }, [row("environments.loki", vals("environments.loki", { selector: '{app="orders-api"}', jigEnvironment: "sandbox" }))])]);
    expect(card.page.environments.map((env) => [env.name, env.target, env.filter, env.environment.name, env.environment.kind])).toEqual([
      ["prod", "app-prod-*", ["app=orders-api", "tier=web, api"], "production", "production"],
      // With no Jig environment set, the environment is the one the entry is named for.
      ["staging", "app-stg-*", [], "staging", "test"],
      ["loki", '{app="orders-api"}', [], "sandbox", "test"],
    ]);
    expect(kindWord(card.page.environments[0]?.environment as never)).toBe("Production");
    // A log store with no type is Elasticsearch.
    expect(facts(card)[0]).toBe("Elasticsearch");
  });

  test("shows a backend that is off with the deny chip", () => {
    const card = one([logs({ url: "https://logs.example.com", "auth.token": { text: "file:/x", secret: "backend-off" } })]);
    expect(card.problem).toMatchObject({ tone: "deny", text: "Backend off" });
    expect(card.page.errors[0]).toBe("Signs in · token: file:/x cannot be read: the file backend is not turned on.");
  });
});

describe("git", () => {
  test("is one card with the base branch, the protected branches, the accounts and the naming rules", () => {
    const card = one([
      section(
        "git",
        [
          row("base", vals("", { base: "main" })),
          row("protected", vals("", { protected: "main, release/*" })),
          row("accounts", vals("accounts", { "github.com:acme/*": "acme-work", "gitlab.example.com:team/*": "team" })),
          row("branchName", vals("", { branchName: "^feat/" })),
          row("commitMessage", vals("", { commitMessage: "^[a-z]+:" })),
          row("prTitle", vals("", { prTitle: "^[A-Z]" })),
        ],
        { connector: "git-forge" },
      ),
    ]);
    expect(card).toMatchObject({ id: "git", title: "Git", address: "base main" });
    expect(card.mark).toEqual({ brand: "git" });
    expect(facts(card)).toEqual(["2 protected branches", "2 accounts", "Branch, commit and PR title rules"]);
  });

  test("counts the ticket keys, and counts a rule written as a template as set", () => {
    const card = one([
      section("git", [
        row("ticketKeys", vals("", { ticketKeys: "ABC, XYZ" })),
        row("branchName", vals("branchName", { formats: "feature/{ticket}[-{word}]" })),
        row("commitMessage", vals("commitMessage", { startsWith: "ticket", forbid: "Co-authored-by" })),
        row("prTitle", vals("prTitle", { startsWith: "ticket" })),
      ]),
    ]);
    expect(facts(card)).toEqual(["2 ticket keys", "Branch, commit and PR title rules"]);
  });

  test("leaves out of the settings what the rules block says in words, but only when the server sent the words", () => {
    const sec = section("git", [
      row("base", vals("", { base: "main" })),
      row("protected", vals("", { protected: "main" })),
      row("branchName", vals("branchName", { formats: "feature/{ticket}" })),
      row("accounts", vals("accounts", { "github.com:acme/*": "acme-work" })),
    ]);
    const view = { rules: [], accounts: [], protected: { items: ["main"], origin: "yours" as const } };
    const withWords = cardsOf({ sections: [sec], environments: ENVIRONMENTS, git: view })[0];
    expect(withWords?.page.git).toEqual(view);
    expect(withWords?.page.settings.map((line) => line.rel)).toEqual(["base"]);
    const without = cardsOf({ sections: [sec], environments: ENVIRONMENTS })[0];
    expect(without?.page.git).toBeUndefined();
    expect(without?.page.settings.map((line) => line.rel)).toEqual(["base", "protected", "branchName.formats", "accounts.github.com:acme/*"]);
  });

  test("names only the rules that are set, and leaves out what is not", () => {
    const card = one([section("git", [row("commitMessage", vals("", { commitMessage: "x" })), row("prTitle", vals("", { prTitle: "y" })), row("protected", vals("", { protected: "main" }))])]);
    expect(card.address).toBe("");
    expect(facts(card)).toEqual(["1 protected branch", "Commit and PR title rules"]);
    expect(facts(one([section("git", [row("branchName", vals("", { branchName: "x" }))])]))).toEqual(["Branch rule"]);
  });
});

describe("the workflow", () => {
  test("is one card: its folders, its test commands and the timeout", () => {
    const card = one([
      section("workflow", [
        row("folders", vals("", { folders: "~/jig/workflows, /srv/workflows" })),
        row("tests", vals("tests", { orders: "npm test", "billing.command": "make test" })),
        row("testTimeoutSeconds", vals("", { testTimeoutSeconds: "120" })),
        row("ticketsDir", vals("", { ticketsDir: "~/tickets" })),
      ], { connector: "workflow" }),
    ]);
    expect(card).toMatchObject({ id: "workflow", title: "Workflow", address: "~/tickets" });
    expect(card.mark).toEqual({ icon: "workflow" });
    expect(facts(card)).toEqual(["2 workflow folders", "2 test commands", "Tests time out after 2 min"]);
    expect(card.page.settings.map((line) => [line.label, line.text])).toContainEqual(["Test timeout", "2 min"]);
  });
});

describe("a relay", () => {
  const transports = section("transports", [
    row("acme-relay", vals("acme-relay", { kind: "relay", url: "https://relay.example.com:8443", client: "jig", token: { text: "env:RELAY_TOKEN", secret: "not-set" }, "services.jira": "jira-prod", "services.logs": "logs-prod" }, "company")),
    row("local", vals("local", { kind: "relay", url: "http://127.0.0.1:9000" })),
  ]);

  test("is one card for each, named after the relay, with its address and what it serves", () => {
    const [relay, local] = cards([transports]) as [ConnectionCard, ConnectionCard];
    expect([relay.id, relay.title, relay.address, relay.origin]).toEqual(["transports:acme-relay", "acme-relay", "relay.example.com:8443", "Set by company"]);
    expect(facts(relay)).toEqual(["Kind relay", "Client jig", "Serves jira, logs"]);
    expect(relay.problem).toMatchObject({ tone: "ask", text: "Variable not set" });
    expect(local.address).toBe("127.0.0.1:9000");
    expect(facts(local)).toEqual(["Kind relay"]);
    expect(local.problem).toBeUndefined();
    // Everything a relay holds is in "How it connects", so nothing is listed again.
    expect(relay.page.settings).toEqual([]);
  });
});

describe("any other section", () => {
  test("is one generic card titled with the section's name and its first three values as Label value", () => {
    const card = one([
      section("acme-tool", [row("retryCount", vals("", { retryCount: "3" })), row("pollSeconds", vals("", { pollSeconds: "30" })), row("endpoint", vals("", { endpoint: "https://x.example.com" })), row("mode", vals("", { mode: "fast" }))]),
    ]);
    expect(card).toMatchObject({ id: "acme-tool", title: "Acme-tool", address: "", mark: undefined });
    expect(facts(card)).toEqual(["Retry count 3", "Poll 30 s", "Endpoint https://x.example.com"]);
    expect(card.page.settings).toHaveLength(4);
    expect(card.page.connects).toEqual([]);
  });

  test("keeps a note that the server left values out, for the page", () => {
    const card = one([section("ops", [row("a", vals("", { a: "1" })), row("…", vals("", { "…": "11 more rows not shown" }))])]);
    expect(card.page.cut).toEqual(["11 more rows not shown"]);
    expect(card.page.settings).toHaveLength(1);
  });
});

describe("where a connection's values came from", () => {
  test("is said once: by the company, yours, or the company's with a count of yours", () => {
    expect(originSummary(["company", "company"])).toBe("Set by company");
    expect(originSummary(["yours", "yours"])).toBe("Yours");
    expect(originSummary(["yours-over-company"])).toBe("Yours");
    expect(originSummary(["company", "yours", "yours-over-company", "company"])).toBe("Company · 2 yours");
    expect(originSummary([])).toBe("");
  });

  test("is on a card as that one line, and a value is tagged only when it is yours", () => {
    const card = one([section("mongo", [row("connections.staging", [...vals("connections.staging", { uri: "mongodb://db.example.com" }, "company"), ...vals("connections.staging", { user: "agent" }, "yours-over-company")])], { connector: "mongo" })]);
    expect(card.origin).toBe("Company · 1 yours");
    expect(card.page.connects.map((line) => [line.label, line.origin])).toEqual([
      ["Address", "company"],
      ["User", "yours-over-company"],
      ["Environment", undefined],
    ]);
    expect(card.page.settings).toEqual([]);
  });
});

describe("an environment's kind", () => {
  const view = (name: string) => environmentOf(name, ENVIRONMENTS);

  test("is said in words: what runs, what asks and what is denied", () => {
    expect(view("local").words).toBe("Local: everything runs");
    expect(view("external").words).toBe("External: reads run, writes ask");
    expect(view("sandbox").words).toBe("Test: reads run, writes ask");
    expect(view("staging").words).toBe("Test: reads run, writes ask, masked");
    expect(view("prod").words).toBe("Production: reads run, writes are denied");
  });

  test("is production for a name nobody defined, and the words say so", () => {
    const typo = view("stagng");
    expect(typo).toMatchObject({ kind: "production", masked: true, defined: false });
    expect(typo.words).toBe("Production: reads run, writes are denied. Not a defined environment, so it counts as production");
    expect(kindWord(typo)).toBe("Production (not defined)");
    expect(environmentChip(typo)).toBe("stagng · production");
  });

  test("has a chip that gives the name, and the kind unless the name is the kind", () => {
    expect(environmentChip(view("external"))).toBe("external");
    expect(environmentChip(view("staging"))).toBe("staging · test");
    expect(environmentChip(view("prod"))).toBe("prod · production");
  });

  test("is not guessed when the CLI sent no list of environments", () => {
    const card = cards([section("jira", [row("environment", vals("", { environment: "staging" }))])], null)[0];
    expect(card?.environment).toEqual({ name: "staging", kind: undefined, masked: false, defined: true, words: "" });
    expect(environmentChip(card?.environment as never)).toBe("staging");
  });
});

describe("labels", () => {
  test("come from a small dictionary for the keys a connector reads", () => {
    expect(labelOf("jira", "updateFields")).toBe("Fields agents may update");
    expect(labelOf("jira", "me")).toBe("You are");
    expect(labelOf("logs", "backend.consoleProxy")).toBe("Console proxy");
    expect(labelOf("mongo", "requireIndex")).toBe("Reads must use an index");
    expect(labelOf("git", "prTitle")).toBe("Pull request title rule");
    expect(labelOf("workflow", "testTimeoutSeconds")).toBe("Test timeout");
    expect(labelOf("transports", "client")).toBe("Client");
  });

  test("lead a nested key with the known key before it, and put a cluster after the known key", () => {
    expect(labelOf("jira", "fields.storyPoints")).toBe("Field names · storyPoints");
    expect(labelOf("mongo", "via.ssh.host")).toBe("Route · ssh.host");
    expect(labelOf("mongo", "orders.uri")).toBe("Address (orders)");
  });

  test("name a log store's environments after the entry: the key first, the environment in brackets", () => {
    expect(labelOf("logs", "environments.prod.index")).toBe("Index (prod)");
    expect(labelOf("logs", "environments.prod.filter.app")).toBe("Filter · app (prod)");
    expect(labelOf("logs", "environments.eu.west.jigEnvironment")).toBe("Jig environment (eu.west)");
    expect(labelOf("logs", "environments.loki.selector")).toBe("Stream selector (loki)");
    // Only the log store has them.
    expect(labelOf("acme", "environments.prod.index")).toBe("Environments prod index");
  });

  test("fall back to the path in words: camelCase split, dots as spaces, list positions counted from 1", () => {
    expect(wordsOf("updateFields")).toBe("Update fields");
    expect(labelOf("acme", "updateFields")).toBe("Update fields");
    expect(labelOf("acme", "backend.consoleProxy")).toBe("Backend console proxy");
    expect(labelOf("acme", "rules.0.tool")).toBe("Rules 1 tool");
    expect(labelOf("acme", "pollSeconds")).toBe("Poll");
  });

  test("give seconds their unit, and nothing else", () => {
    expect(settingText("timeoutSeconds", "30")).toBe("30 s");
    expect(settingText("jira.searchTimeoutSeconds", "1.5")).toBe("1.5 s");
    expect(settingText("timeoutSeconds", "soon")).toBe("soon");
    expect(settingText("retries", "30")).toBe("30");
  });
});

describe("addresses", () => {
  test("keep the hosts of a database address and never what is before an @", () => {
    expect(hostsOf("mongodb://db1.example.com:27017,db2.example.com:27017/orders?replicaSet=rs0")).toBe("db1.example.com:27017,db2.example.com:27017");
    expect(hostsOf("mongodb+srv://cluster.example.com/orders")).toBe("cluster.example.com");
    expect(hostsOf("mongodb://•••@db.example.com/orders")).toBe("db.example.com");
    expect(hostsOf("mongodb://agent:s3cr3t/x@db.example.com/orders")).toBe("db.example.com");
    expect(hostsOf("mongodb://db.example.com/?authSource=a@b")).toBe("db.example.com");
  });

  test("keep a site's path and drop its scheme and closing slash, and a URL's host keeps a port that is not the scheme's own", () => {
    expect(siteAddress("https://jira.example.com/jira/")).toBe("jira.example.com/jira");
    expect(urlHost("https://relay.example.com")).toBe("relay.example.com");
    expect(urlHost("https://relay.example.com:8443/x")).toBe("relay.example.com:8443");
    expect(urlHost("not a url")).toBe("not a url");
  });
});

describe("which cards can be tested", () => {
  test("the Jira site, each Mongo database and the log store can; the rest cannot", () => {
    const git = section("git", [row("protectedBranches", vals("", { protectedBranches: "main" }))]);
    const relay = section("transports", [row("acme-relay", vals("acme-relay", { url: "https://relay.example.com" }))]);
    const found = cards([...SAMPLE, git, relay]).map((card) => [card.id, card.testable]);
    expect(found).toEqual([
      ["jira", true],
      ["mongo:staging", true],
      ["mongo:prod", true],
      ["logs", true],
      ["transports:acme-relay", false],
      ["git", false],
    ]);
  });
});
