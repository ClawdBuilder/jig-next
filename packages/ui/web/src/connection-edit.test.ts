// The form's rules and how it becomes a draft: what is a secret reference, what a company's lock covers, what each connector's
// form sends (and what it leaves as it was), and what the page says is wrong before anything is sent.
import { describe, expect, test } from "vitest";
import type { UiConnectionForm, UiEnvironment } from "../../src/types.ts";
import {
  addRow,
  defaultText,
  environmentHint,
  draftOf,
  effectiveValues,
  fieldsOf,
  HAS_USER_INFO,
  isEditable,
  isEditableId,
  isFullyLocked,
  isLocked,
  isNamedConnections,
  isReference,
  keptFromCompany,
  keepAgain,
  keyOf,
  lockedField,
  problemsOf,
  removalOf,
  removeRow,
  replaceKept,
  setRow,
  setText,
  startState,
  textOf,
  wasKept,
} from "./connection-edit.ts";

const ENVIRONMENTS: UiEnvironment[] = [
  { name: "local", kind: "local", masked: false },
  { name: "external", kind: "external", masked: false },
  { name: "staging", kind: "test", masked: true },
  { name: "prod", kind: "production", masked: true },
];

const formOf = (patch: Partial<UiConnectionForm> = {}): UiConnectionForm => ({
  connector: "jira",
  id: "jira",
  exists: true,
  own: true,
  values: {},
  defaults: {},
  locked: [],
  environments: ENVIRONMENTS,
  secretBackends: ["pass", "env"],
  ...patch,
});

const jira = (values: Record<string, unknown>, patch: Partial<UiConnectionForm> = {}) => formOf({ values, ...patch });
const mongo = (values: Record<string, unknown>, patch: Partial<UiConnectionForm> = {}) =>
  formOf({ connector: "mongo", id: "mongo:staging", environment: "staging", values, ...patch });
const logs = (values: Record<string, unknown>, patch: Partial<UiConnectionForm> = {}) =>
  formOf({ connector: "logs", id: "logs", values, ...patch });

describe("the environment's hint", () => {
  test("says what a call may do in the chosen environment, from its kind", () => {
    const form = jira({});
    expect(environmentHint(form, "")).toBe("What a call may do in external (external): reads run, writes ask.");
    expect(environmentHint(form, "staging")).toBe("What a call may do in staging (test): reads run, writes ask, results are masked.");
    expect(environmentHint(form, "prod")).toBe("What a call may do in prod (production): reads run, writes are denied, results are masked.");
    expect(environmentHint(form, "nowhere")).toBe("This environment is not defined in jig.json yet.");
  });
});

describe("what the page counts as a secret reference", () => {
  test("is a backend, a colon and something, or op://", () => {
    for (const text of ["pass:work/token", "env:JIRA_TOKEN", "keychain:jira", "cmd:jira-oauth", "file:/home/dev/.token", "op://vault/item/field"]) {
      expect(isReference(text), text).toBe(true);
    }
    for (const text of ["", "token", "pass:", "pass: x", "https://jira.example.com", "ghp_abcdefghijklmnop", "Bearer abc", "sk-ant-123", "vault:path"]) {
      expect(isReference(text), text).toBe(false);
    }
  });

  test("sees a user or password in an address, and not a plain one", () => {
    expect(HAS_USER_INFO.test("mongodb://user:pw@db.example.com")).toBe(true);
    expect(HAS_USER_INFO.test("https://me@jira.example.com")).toBe(true);
    expect(HAS_USER_INFO.test("mongodb+srv://cluster.example.com/orders?authSource=a@b")).toBe(false);
    expect(HAS_USER_INFO.test("https://jira.example.com/path@x")).toBe(false);
  });

  test("knows which cards have a form", () => {
    for (const id of ["jira", "logs", "git", "mongo:staging", "mongo:prod-2"]) expect(isEditableId(id), id).toBe(true);
    for (const id of ["workflow", "mongo:", "mongo:1x", "transports:corp", "mongo:a/b", "jira:x"]) expect(isEditableId(id), id).toBe(false);
  });
});

describe("what a company locks", () => {
  test("covers the key, what is under it, a key above it, and with an empty lock the whole form", () => {
    expect(isLocked(["auth"], "auth")).toBe(true);
    expect(isLocked(["auth"], "auth.token")).toBe(true);
    expect(isLocked(["auth.token"], "auth")).toBe(true);
    expect(isLocked(["auth.token"], "auth.email")).toBe(false);
    expect(isLocked(["auth"], "authors")).toBe(false);
    expect(isLocked(["site"], "environment")).toBe(false);
    expect(isLocked([""], "anything")).toBe(true);
    expect(isLocked([], "anything")).toBe(false);
    expect(isFullyLocked(jira({}, { locked: [""] }))).toBe(true);
    expect(isFullyLocked(jira({}, { locked: ["auth"] }))).toBe(false);
  });

  test("makes a field read-only by its own path, or by the group it signs in with", () => {
    const form = jira({}, { locked: ["auth.token"] });
    const fields = fieldsOf(form, startState(form));
    const by = (path: string) => fields.find((one) => one.path === path);
    expect(lockedField(form, by("auth.token")!)).toBe(true);
    expect(lockedField(form, by("auth.email")!)).toBe(false);
    expect(lockedField(form, by("site")!)).toBe(false);
    // A way of signing in is chosen for its whole group, so a lock inside it locks the choice.
    expect(lockedField(form, by("auth.method")!)).toBe(true);
  });
});

describe("a form opened on what jig.json holds", () => {
  test("Jira: the person's values, the way of signing in they use, and nothing kept when every credential is a reference", () => {
    const state = startState(jira({ site: "https://jira.example.com", environment: "external", auth: { email: "casey@example.com", token: "pass:work/jira" } }));
    expect(state.action).toBe("edit");
    expect(state.kept).toEqual([]);
    expect(state.text).toMatchObject({
      site: "https://jira.example.com",
      environment: "external",
      "auth.method": "cloud",
      "auth.email": "casey@example.com",
      "auth.token": "pass:work/jira",
    });
  });

  test("Jira: finds the way of signing in from the keys", () => {
    const how = (auth: unknown) => startState(jira({ auth })).text["auth.method"];
    expect(how({ token: "pass:a" })).toBe("pat");
    expect(how({ email: "a@example.com", token: "pass:a" })).toBe("cloud");
    expect(how({ oauth: "cmd:x", cloudId: "c" })).toBe("oauth");
    expect(how({ transport: "corp" })).toBe("transport");
    expect(how({ signIn: "svc" })).toBe("signin");
    expect(how(undefined)).toBe("cloud");
  });

  test("a credential the page was not given is kept, not shown, and can be replaced and then kept again", () => {
    const form = jira({ site: "https://jira.example.com", auth: { token: { keep: true } } });
    let state = startState(form);
    expect(state.kept).toEqual(["auth.token"]);
    expect(textOf(state, "auth.token")).toBe("");
    expect(wasKept(form, "auth.token")).toBe(true);
    expect(wasKept(form, "auth.email")).toBe(false);
    state = replaceKept(state, "auth.token");
    expect(state.kept).toEqual([]);
    state = setText(state, "auth.token", "env:JIRA_TOKEN");
    expect(draftOf(form, state).values.auth).toEqual({ token: "env:JIRA_TOKEN" });
    state = keepAgain(form, state, "auth.token");
    expect(state.kept).toEqual(["auth.token"]);
    expect(draftOf(form, state).values.auth).toEqual({ token: { keep: true } });
    // A credential that was never kept cannot be "kept again".
    const empty = jira({});
    expect(keepAgain(empty, startState(empty), "auth.token").kept).toEqual([]);
  });

  test("a new Mongo connection starts on the first test environment; a new Jira or log connection is empty", () => {
    const state = startState(mongo({}, { exists: false, own: false, id: undefined, environment: undefined }));
    expect(state).toMatchObject({ action: "add", environment: "staging", created: false });
    expect(startState(jira({}, { exists: false, own: false })).action).toBe("add");
    const newLogs = startState(logs({}, { exists: false, own: false }));
    expect(newLogs.text).toMatchObject({ "backend.method": "none", "backend.type": "elasticsearch" });
    expect(newLogs.rows).toEqual([]);
  });

  test("Logs: reads the store, the way of signing in and the environments, keeping each row's other keys", () => {
    const state = startState(
      logs({
        backend: { type: "loki", url: "https://loki.example.com", tenant: "orders", auth: { token: "env:LOKI_TOKEN" } },
        environments: { staging: { selector: '{app="x"}', filter: { region: "eu" }, jigEnvironment: "staging" }, prod: { selector: "{}" } },
      }),
    );
    expect(state.text).toMatchObject({ "backend.type": "loki", "backend.method": "token", "backend.tenant": "orders", "backend.auth.token": "env:LOKI_TOKEN" });
    expect(state.rows.map((one) => [one.name, one.target, one.jigEnvironment])).toEqual([
      ["staging", '{app="x"}', "staging"],
      ["prod", "{}", ""],
    ]);
    expect(state.rows[0]?.base).toEqual({ selector: '{app="x"}', filter: { region: "eu" }, jigEnvironment: "staging" });
  });
});

describe("the fields a form shows", () => {
  test("follow the way of signing in", () => {
    const form = jira({});
    const paths = (how: string) => fieldsOf(form, setText(startState(form), "auth.method", how)).map((one) => one.path);
    expect(paths("cloud")).toEqual(["site", "environment", "auth.method", "auth.email", "auth.token"]);
    expect(paths("pat")).toEqual(["site", "environment", "auth.method", "auth.token"]);
    expect(paths("oauth")).toEqual(["site", "environment", "auth.method", "auth.oauth", "auth.cloudId"]);
    expect(paths("transport")).toEqual(["site", "environment", "auth.method", "auth.transport"]);
    expect(paths("signin")).toEqual(["site", "environment", "auth.method", "auth.signIn"]);
  });

  test("follow the kind of log store", () => {
    const form = logs({});
    const base = startState(form);
    const es = fieldsOf(form, setText(base, "backend.method", "basic")).map((one) => one.path);
    expect(es).toEqual(["backend.type", "backend.url", "backend.method", "backend.auth.username", "backend.auth.password", "backend.consoleProxy"]);
    const loki = fieldsOf(form, setText(setText(base, "backend.type", "loki"), "backend.method", "apiKey")).map((one) => one.path);
    expect(loki).toEqual(["backend.type", "backend.url", "backend.method", "backend.auth.apiKey", "backend.tenant"]);
  });

  test("only credential fields take references, and only they are marked so", () => {
    const form = mongo({});
    const types = Object.fromEntries(fieldsOf(form, startState(form)).map((one) => [one.path, one.type]));
    expect(types).toEqual({
      "connection.uri": "address",
      "connection.user": "text",
      "connection.password": "reference",
      "connection.authSource": "text",
      "connection.tls": "choice",
    });
  });

  test("offer the defined environments but local for a connection's environment", () => {
    const form = jira({});
    const environment = fieldsOf(form, startState(form)).find((one) => one.path === "environment");
    expect(environment?.choices?.map((one) => one.value)).toEqual(["", "external", "staging", "prod"]);
  });

  test("say what the company gives, and that a hidden value is set", () => {
    const form = jira({}, { defaults: { site: "https://company.example.com", auth: { token: { keep: true } }, enabled: true } });
    expect(defaultText(form, "site")).toBe("https://company.example.com");
    expect(defaultText(form, "auth.token")).toBe("set by your company, not shown");
    expect(defaultText(form, "enabled")).toBe("true");
    expect(defaultText(form, "auth.email")).toBeUndefined();
  });
});

describe("what is wrong with what was typed", () => {
  test("a pasted secret where a reference goes is refused, in the field it was typed in", () => {
    const form = jira({});
    const secret = ["ghp", "abcdefghijklmnop"].join("_");
    const found = problemsOf(form, setText(startState(form), "auth.token", secret), false);
    expect(Object.keys(found)).toEqual(["auth.token"]);
    expect(found["auth.token"]).toMatch(/secret reference/);
    expect(found["auth.token"]).not.toContain(secret);
    expect(problemsOf(form, setText(startState(form), "auth.token", "pass:work/jira"), false)).toEqual({});
  });

  test("an address with a user or password is refused, and so is one that starts wrongly", () => {
    const form = mongo({});
    let state = setText(startState(form), "connection.uri", "mongodb://user:pw@db.example.com");
    expect(problemsOf(form, state, false)["connection.uri"]).toMatch(/cannot carry a user or password/);
    state = setText(state, "connection.uri", "http://db.example.com");
    expect(problemsOf(form, state, false)["connection.uri"]).toMatch(/starts with mongodb/);
    state = setText(state, "connection.uri", "mongodb+srv://cluster.example.com/orders");
    expect(problemsOf(form, state, false)).toEqual({});
    const site = setText(startState(jira({})), "site", "http://jira.example.com");
    expect(problemsOf(jira({}), site, false).site).toMatch(/https/);
    const proxy = setText(setText(startState(logs({})), "backend.url", "https://me:pw@logs.example.com"), "backend.method", "none");
    expect(problemsOf(logs({}), proxy, false)["backend.url"]).toMatch(/cannot carry/);
  });

  test("an empty field is said only after a review was asked, only when adding, and not where the company gives one", () => {
    const adding = jira({}, { exists: false, own: false });
    const state = startState(adding);
    expect(problemsOf(adding, state, false)).toEqual({});
    expect(Object.keys(problemsOf(adding, state, true)).sort()).toEqual(["auth.email", "auth.token", "site"]);
    const withDefault = jira({}, { exists: false, own: false, defaults: { site: "https://company.example.com" } });
    expect(Object.keys(problemsOf(withDefault, startState(withDefault), true))).not.toContain("site");
    expect(problemsOf(jira({}), startState(jira({})), true)).toEqual({});
  });

  test("says nothing of a kept credential, a locked field or a form that is locked whole", () => {
    const kept = jira({ auth: { token: { keep: true } } });
    expect(problemsOf(kept, startState(kept), true)["auth.token"]).toBeUndefined();
    const locked = jira({}, { exists: false, own: false, locked: ["site"] });
    expect(problemsOf(locked, startState(locked), true).site).toBeUndefined();
    const all = jira({}, { exists: false, own: false, locked: [""] });
    expect(problemsOf(all, startState(all), true)).toEqual({});
  });

  test("a new Mongo environment needs a fresh name that is spelled right", () => {
    const form = mongo({}, { exists: false, own: false, id: undefined, environment: undefined });
    const created = { ...startState(form), created: true, environment: "" };
    expect(problemsOf(form, created, false).environment).toBeUndefined();
    expect(problemsOf(form, created, true).environment).toMatch(/Name the new environment/);
    expect(problemsOf(form, { ...created, environment: "1bad" }, false).environment).toMatch(/starts with a letter/);
    expect(problemsOf(form, { ...created, environment: "__proto__" }, false).environment).toBeDefined();
    expect(problemsOf(form, { ...created, environment: "staging" }, false).environment).toMatch(/defined already/);
    expect(problemsOf(form, { ...created, environment: "qa" }, true).environment).toBeUndefined();
    expect(problemsOf(form, { ...startState(form), environment: "" }, true).environment).toMatch(/Pick the environment/);
  });

  test("log environments need a name that is not used twice, and a target", () => {
    const form = logs({});
    let state = addRow(addRow(startState(form)));
    state = setRow(setRow(state, 0, { name: "prod", target: "app-*" }), 1, { name: "prod" });
    const found = problemsOf(form, state, true);
    expect(found["rows.1.name"]).toMatch(/Two environments/);
    expect(found["rows.1.target"]).toBeDefined();
    expect(found["rows.0.name"]).toBeUndefined();
    expect(problemsOf(form, setRow(state, 1, { name: "a b" }), false)["rows.1.name"]).toBeDefined();
    expect(problemsOf(form, setRow(state, 1, { name: "__proto__" }), false)["rows.1.name"]).toBeDefined();
  });
});

describe("the draft of a Jira form", () => {
  test("an edit carries the card, the changed values and a kept credential as it is", () => {
    const form = jira({ site: "https://jira.example.com", auth: { email: "casey@example.com", token: { keep: true } } });
    const draft = draftOf(form, setText(startState(form), "site", " https://other.example.com "));
    expect(draft).toEqual({
      id: "jira",
      connector: "jira",
      action: "edit",
      values: { site: "https://other.example.com", auth: { email: "casey@example.com", token: { keep: true } } },
    });
  });

  test("an add has no card, and sends only the way of signing in that is chosen", () => {
    const form = jira({}, { exists: false, own: false, id: undefined });
    let state = startState(form);
    state = setText(setText(state, "site", "https://jira.example.com"), "auth.method", "pat");
    state = setText(setText(state, "auth.token", "pass:a"), "auth.email", "stale@example.com");
    expect(draftOf(form, state)).toEqual({
      connector: "jira",
      action: "add",
      values: { site: "https://jira.example.com", auth: { token: "pass:a" } },
    });
  });

  test("clearing the environment removes it only when jig.json had one", () => {
    const had = jira({ site: "https://j.example.com", environment: "staging" });
    expect(draftOf(had, setText(startState(had), "environment", "")).values.environment).toBeNull();
    const none = jira({ site: "https://j.example.com" });
    expect(Object.hasOwn(draftOf(none, startState(none)).values, "environment")).toBe(false);
  });

  test("leaves out what the company locks, so a lock is never asked to change", () => {
    const form = jira({ site: "https://jira.example.com", auth: { token: "pass:a" } }, { locked: ["auth"] });
    expect(draftOf(form, setText(startState(form), "site", "https://k.example.com")).values).toEqual({ site: "https://k.example.com" });
    const site = jira({ site: "https://jira.example.com" }, { locked: ["site"] });
    expect(Object.hasOwn(draftOf(site, startState(site)).values, "site")).toBe(false);
  });

  test("a removal names the card and holds no values", () => {
    expect(removalOf(jira({ site: "https://jira.example.com" }))).toEqual({ id: "jira", connector: "jira", action: "remove", values: {} });
    expect(removalOf(mongo({}))).toEqual({ id: "mongo:staging", connector: "mongo", action: "remove", environment: "staging", values: {} });
  });
});

describe("the draft of a Mongo form", () => {
  const own = {
    connection: { uri: "mongodb://db.example.com", user: "agent", password: { keep: true }, requireIndex: false, via: { ssh: { host: "bastion.example.com", key: { keep: true } } }, services: { orders: "orders" } },
  };

  test("changes the keys it covers in place and sends the others back as they were", () => {
    const form = mongo(own);
    const state = setText(setText(startState(form), "connection.authSource", "admin"), "connection.tls", "true");
    const draft = draftOf(form, setText(state, "connection.uri", "mongodb+srv://cluster.example.com/orders"));
    expect(draft).toEqual({
      id: "mongo:staging",
      connector: "mongo",
      action: "edit",
      environment: "staging",
      values: {
        connection: {
          uri: "mongodb+srv://cluster.example.com/orders",
          user: "agent",
          password: { keep: true },
          requireIndex: false,
          via: { ssh: { host: "bastion.example.com", key: { keep: true } } },
          services: { orders: "orders" },
          authSource: "admin",
          tls: true,
        },
      },
    });
    expect(Object.keys((draft.values.connection as object))).toEqual(["uri", "user", "password", "requireIndex", "via", "services", "authSource", "tls"]);
  });

  test("clearing a covered key drops it, and tls goes both ways as a boolean", () => {
    const form = mongo({ connection: { uri: "mongodb://db.example.com", user: "agent", password: "pass:a", authSource: "admin", tls: false } });
    let state = startState(form);
    expect(textOf(state, "connection.tls")).toBe("false");
    state = setText(setText(state, "connection.authSource", ""), "connection.tls", "");
    expect(draftOf(form, state).values.connection).toEqual({ uri: "mongodb://db.example.com", user: "agent", password: "pass:a" });
  });

  test("an add names its environment, and a new one comes with its kind", () => {
    const form = mongo({}, { exists: false, own: false, id: undefined, environment: undefined });
    let state = startState(form);
    state = setText(setText(setText(state, "connection.uri", "mongodb://db.example.com"), "connection.user", "agent"), "connection.password", "pass:a");
    expect(draftOf(form, state)).toEqual({
      connector: "mongo",
      action: "add",
      environment: "staging",
      values: { connection: { uri: "mongodb://db.example.com", user: "agent", password: "pass:a" } },
    });
    const draft = draftOf(form, { ...state, created: true, environment: "qa", createdKind: "production" });
    expect(draft).toMatchObject({ environment: "qa", newEnvironments: [{ name: "qa", kind: "production" }] });
    expect(draftOf(form, { ...state, created: true, environment: "" }).newEnvironments).toBeUndefined();
  });

  test("an environment with several connections by name is not written from the form", () => {
    const named = mongo({ connection: { primary: { uri: "mongodb://a.example.com", user: "u", password: "pass:a" } } });
    expect(isNamedConnections(named.values.connection)).toBe(true);
    expect(isEditable(named)).toBe(false);
    expect(draftOf(named, startState(named)).values).toEqual({});
    expect(isNamedConnections(own.connection)).toBe(false);
    expect(isNamedConnections({})).toBe(false);
    expect(isNamedConnections(undefined)).toBe(false);
  });

  test("a connection the company locks whole is not written either", () => {
    const form = mongo(own, { locked: ["connection"] });
    expect(draftOf(form, startState(form)).values).toEqual({});
    expect(isEditable(mongo(own, { locked: [""] }))).toBe(false);
    expect(isEditable(mongo(own, { locked: ["connection.uri"] }))).toBe(true);
  });
});

describe("the draft of a log store's form", () => {
  test("Elasticsearch: a key (not the default type), the address and the way of signing in", () => {
    const form = logs({ backend: { url: "https://search.example.com:9200", auth: { apiKey: { keep: true } }, consoleProxy: "/api/console/proxy" } });
    const state = startState(form);
    expect(draftOf(form, state).values.backend).toEqual({
      url: "https://search.example.com:9200",
      auth: { apiKey: { keep: true } },
      consoleProxy: "/api/console/proxy",
    });
    const typed = logs({ backend: { type: "elasticsearch", url: "https://s.example.com" } });
    expect(draftOf(typed, startState(typed)).values.backend).toEqual({ type: "elasticsearch", url: "https://s.example.com" });
  });

  test("Loki: the type, a tenant and no console proxy; and switching the way of signing in replaces the old one", () => {
    const form = logs({ backend: { url: "https://logs.example.com", auth: { username: "svc", password: "pass:a" }, consoleProxy: "/x" } });
    let state = setText(startState(form), "backend.type", "loki");
    state = setText(setText(state, "backend.tenant", "orders"), "backend.method", "token");
    state = setText(state, "backend.auth.token", "env:LOKI_TOKEN");
    expect(draftOf(form, state).values.backend).toEqual({
      url: "https://logs.example.com",
      type: "loki",
      auth: { token: "env:LOKI_TOKEN" },
      tenant: "orders",
    });
  });

  test("a transport replaces the sign-in, and 'not set here' leaves neither", () => {
    const form = logs({ backend: { url: "https://logs.example.com", auth: { apiKey: "pass:a" } } });
    const viaTransport = setText(setText(startState(form), "backend.method", "transport"), "backend.transport", "corp");
    expect(draftOf(form, viaTransport).values.backend).toEqual({ url: "https://logs.example.com", transport: "corp" });
    const none = setText(startState(form), "backend.method", "none");
    expect(draftOf(form, none).values.backend).toEqual({ url: "https://logs.example.com" });
  });

  test("the environments: each row keeps the keys the form does not cover, and the target follows the kind", () => {
    const form = logs({
      backend: { url: "https://search.example.com" },
      environments: { staging: { index: "app-stg-*", filter: { service: ["orders"] }, timeField: "@timestamp" } },
    });
    let state = setRow(startState(form), 0, { target: "app-staging-*", jigEnvironment: "staging" });
    state = setRow(addRow(state), 1, { name: "prod", target: "app-prod-*" });
    expect(draftOf(form, state).values.environments).toEqual({
      staging: { index: "app-staging-*", filter: { service: ["orders"] }, timeField: "@timestamp", jigEnvironment: "staging" },
      prod: { index: "app-prod-*" },
    });
    const loki = draftOf(form, setRow(setText(state, "backend.type", "loki"), 0, { target: '{app="x"}' })).values.environments as Record<string, Record<string, unknown>>;
    expect(loki.staging).toEqual({ selector: '{app="x"}', filter: { service: ["orders"] }, timeField: "@timestamp", jigEnvironment: "staging" });
  });

  test("removing every row takes the key away, but only if there was one", () => {
    const form = logs({ backend: { url: "https://s.example.com" }, environments: { prod: { index: "app-*" } } });
    expect(draftOf(form, removeRow(startState(form), 0)).values.environments).toBeNull();
    const bare = logs({ backend: { url: "https://s.example.com" } });
    expect(Object.hasOwn(draftOf(bare, startState(bare)).values, "environments")).toBe(false);
  });

  test("a row without a name is not sent, and a lock on a key leaves the key out", () => {
    const form = logs({ backend: { url: "https://s.example.com" } });
    expect(Object.hasOwn(draftOf(form, addRow(startState(form))).values, "environments")).toBe(false);
    const backend = logs({ backend: { url: "https://s.example.com" } }, { locked: ["backend"] });
    expect(Object.hasOwn(draftOf(backend, startState(backend)).values, "backend")).toBe(false);
    const environments = logs({ environments: { prod: { index: "x" } } }, { locked: ["environments"] });
    expect(Object.hasOwn(draftOf(environments, startState(environments)).values, "environments")).toBe(false);
  });
});

// A connection that your company gives and you have not written yourself --------------------------------------------------------

describe("a connection that comes from the company's file", () => {
  // A relay holds the session, so there is no token: the form must open on that, not on a way to sign in that nobody chose.
  const company = { site: "https://jira.example.com", environment: "jira", auth: { transport: "relay" } };
  const viaCompany = (values: Record<string, unknown> = {}, patch: Partial<UiConnectionForm> = {}) =>
    jira(values, { own: false, defaults: company, ...patch });

  test("Jira opens on what is in effect: the site, the environment and the relay", () => {
    const state = startState(viaCompany());
    expect(state.action).toBe("edit");
    expect(state.text.site).toBe("https://jira.example.com");
    expect(state.text.environment).toBe("jira");
    expect(state.text["auth.method"]).toBe("transport");
    expect(state.text["auth.transport"]).toBe("relay");
    expect(state.kept).toEqual([]);
  });

  test("a form that is not changed has nothing to write, so a review has nothing to show", () => {
    const form = viaCompany();
    const draft = draftOf(form, startState(form));
    expect(draft).toEqual({ id: "jira", connector: "jira", action: "edit", values: {} });
  });

  test("changing only the site writes only the site", () => {
    const form = viaCompany();
    const draft = draftOf(form, setText(startState(form), "site", "https://other.example.com"));
    expect(draft.values).toEqual({ site: "https://other.example.com" });
  });

  test("changing the way to sign in writes the whole sign-in and nothing else", () => {
    const form = viaCompany();
    let state = setText(startState(form), "auth.method", "cloud");
    state = setText(setText(state, "auth.email", "casey@example.com"), "auth.token", "pass:work/jira");
    expect(draftOf(form, state).values).toEqual({ auth: { email: "casey@example.com", token: "pass:work/jira" } });
  });

  test("a value of yours is kept in the draft, changed or not, and the company's others are left to the company", () => {
    const form = viaCompany({ environment: "staging" });
    expect(startState(form).text.environment).toBe("staging");
    expect(draftOf(form, startState(form)).values).toEqual({ environment: "staging" });
    expect(draftOf(form, setText(startState(form), "environment", "prod")).values).toEqual({ environment: "prod" });
  });

  test("a sign-in of yours stands alone: the company's relay is not part of what is in effect, or of the form", () => {
    const form = viaCompany({ auth: { email: "casey@example.com", token: "pass:work/jira" } });
    expect(effectiveValues(form).auth).toEqual({ email: "casey@example.com", token: "pass:work/jira" });
    const state = startState(form);
    expect(state.text["auth.method"]).toBe("cloud");
    expect(state.text["auth.transport"]).toBeUndefined();
  });

  test("a field of the company's that is emptied is said, since your file cannot leave it out", () => {
    const form = viaCompany();
    const emptied = setText(startState(form), "site", "");
    expect(problemsOf(form, emptied, false)).toEqual({});
    expect(problemsOf(form, emptied, true).site).toMatch(/Your company gives this value/);
    const noEnvironment = setText(startState(form), "environment", "");
    expect(problemsOf(form, noEnvironment, true).environment).toMatch(/Your company gives this value/);
    // A value of yours may be emptied: the file goes back to the default.
    const mine = jira({ environment: "staging" }, { defaults: company });
    expect(problemsOf(mine, setText(startState(mine), "environment", ""), true).environment).toBeUndefined();
  });

  test("a secret that only the company's file holds is kept, and cannot be copied into a sign-in of yours", () => {
    const form = viaCompany(
      {},
      { defaults: { site: "https://jira.example.com", auth: { email: "casey@example.com", token: { keep: true } } } },
    );
    const state = startState(form);
    expect(state.kept).toEqual(["auth.token"]);
    expect(state.text["auth.email"]).toBe("casey@example.com");
    expect(keptFromCompany(form, "auth.token")).toBe(true);
    expect(wasKept(form, "auth.token")).toBe(true);
    // Untouched, nothing is written and nothing is said.
    expect(draftOf(form, state).values).toEqual({});
    expect(problemsOf(form, state, true)).toEqual({});
    // The email changes, so the sign-in is yours whole, and the token has to be one of yours.
    const edited = setText(state, "auth.email", "kim@example.com");
    expect(problemsOf(form, edited, true)["auth.token"]).toMatch(/cannot be copied/);
    const replaced = setText(replaceKept(edited, "auth.token"), "auth.token", "pass:work/jira");
    expect(problemsOf(form, replaced, true)).toEqual({});
    expect(draftOf(form, replaced).values).toEqual({ auth: { email: "kim@example.com", token: "pass:work/jira" } });
  });

  test("a company's secret and one of yours are told apart", () => {
    const form = viaCompany(
      { auth: { email: "casey@example.com", token: { keep: true } } },
      { defaults: { auth: { transport: "relay" } } },
    );
    expect(keptFromCompany(form, "auth.token")).toBe(false);
    expect(wasKept(form, "auth.token")).toBe(true);
    expect(draftOf(form, startState(form)).values).toEqual({ auth: { email: "casey@example.com", token: { keep: true } } });
  });

  test("Mongo opens on the company's connection and writes only the key that was changed", () => {
    const theirs = { uri: "mongodb+srv://cluster.example.com/orders", user: "reader", password: { keep: true }, authSource: "admin" };
    const form = mongo({}, { own: false, defaults: { connection: theirs } });
    const state = startState(form);
    expect(state.text["connection.uri"]).toBe("mongodb+srv://cluster.example.com/orders");
    expect(state.text["connection.user"]).toBe("reader");
    expect(state.text["connection.authSource"]).toBe("admin");
    expect(state.kept).toEqual(["connection.password"]);
    expect(draftOf(form, state)).toEqual({ id: "mongo:staging", connector: "mongo", action: "edit", environment: "staging", values: {} });
    expect(draftOf(form, setText(state, "connection.user", "writer")).values).toEqual({ connection: { user: "writer" } });
    expect(problemsOf(form, setText(state, "connection.user", "writer"), true)).toEqual({});
  });

  test("Mongo: what you already set is kept in the draft beside the change, and several connections by name are the company's to define", () => {
    const form = mongo({ connection: { user: "me" } }, { own: true, defaults: { connection: { uri: "mongodb://db.example.com/x", user: "reader" } } });
    expect(draftOf(form, startState(form)).values).toEqual({ connection: { user: "me" } });
    const named = mongo({}, { own: false, defaults: { connection: { east: { uri: "mongodb://e.example.com/x" }, west: { uri: "mongodb://w.example.com/x" } } } });
    expect(isEditable(named)).toBe(false);
    expect(draftOf(named, startState(named)).values).toEqual({});
  });

  describe("a log store", () => {
    const store = {
      backend: { url: "https://search.example.com:9200", transport: "relay" },
      environments: { prod: { index: "app-prod-*", jigEnvironment: "prod" }, dev: { index: "app-dev-*", filter: { service: ["orders"] } } },
    };
    const viaStore = (values: Record<string, unknown> = {}) => logs(values, { own: false, defaults: store });

    test("opens on the company's backend, the relay and the environments, as rows of the table", () => {
      const state = startState(viaStore());
      expect(state.text["backend.url"]).toBe("https://search.example.com:9200");
      expect(state.text["backend.method"]).toBe("transport");
      expect(state.text["backend.transport"]).toBe("relay");
      expect(state.rows.map((row) => [row.name, row.target, row.jigEnvironment, row.inCompany, row.own])).toEqual([
        ["prod", "app-prod-*", "prod", true, {}],
        ["dev", "app-dev-*", "", true, {}],
      ]);
    });

    test("with no change there is nothing to write; the company's environments are never copied", () => {
      const form = viaStore();
      expect(draftOf(form, startState(form)).values).toEqual({});
    });

    test("changing one environment writes only what changed in it, and its filter stays the company's", () => {
      const form = viaStore();
      const state = startState(form);
      const dev = state.rows.find((row) => row.name === "dev");
      const next = setRow(state, dev?.key ?? -1, { target: "app-dev-2-*" });
      expect(draftOf(form, next).values).toEqual({ environments: { dev: { index: "app-dev-2-*" } } });
    });

    test("a new environment is written whole, beside the company's, which stay out of the file", () => {
      const form = viaStore();
      const added = setRow(addRow(startState(form)), 2, { name: "qa", target: "app-qa-*" });
      expect(draftOf(form, added).values).toEqual({ environments: { qa: { index: "app-qa-*" } } });
    });

    test("changing the address writes only the address, so the company's relay keeps applying", () => {
      const form = viaStore();
      const state = setText(startState(form), "backend.url", "https://other.example.com:9200");
      expect(draftOf(form, state).values).toEqual({ backend: { url: "https://other.example.com:9200" } });
    });

    test("another way to sign in is written as the sign-in alone: the relay is the company's and is left out by the choice", () => {
      const form = viaStore();
      const state = setText(setText(startState(form), "backend.method", "apiKey"), "backend.auth.apiKey", "pass:work/es");
      expect(draftOf(form, state).values).toEqual({ backend: { auth: { apiKey: "pass:work/es" } } });
    });

    test("a store of yours over the company's: the relay is not in effect once you sign in another way", () => {
      const form = viaStore({ backend: { auth: { apiKey: "pass:work/es" } } });
      expect(effectiveValues(form).backend).toEqual({ url: "https://search.example.com:9200", auth: { apiKey: "pass:work/es" } });
      const state = startState(form);
      expect(state.text["backend.method"]).toBe("apiKey");
      expect(state.text["backend.transport"]).toBeUndefined();
      expect(state.text["backend.url"]).toBe("https://search.example.com:9200");
    });

    test("'not set here' is refused while the company says how to sign in", () => {
      const form = viaStore();
      const state = setText(startState(form), "backend.method", "none");
      expect(problemsOf(form, state, true)["backend.method"]).toMatch(/Your company sets how to sign in/);
      expect(problemsOf(form, state, false)["backend.method"]).toBeUndefined();
    });

    test("an environment of the company's that was not touched stays out even when yours is in the file", () => {
      const form = viaStore({ environments: { qa: { index: "app-qa-*" } } });
      const state = startState(form);
      expect(state.rows.map((row) => [row.name, row.inCompany])).toEqual([
        ["prod", true],
        ["dev", true],
        ["qa", false],
      ]);
      expect(draftOf(form, state).values).toEqual({ environments: { qa: { index: "app-qa-*" } } });
    });
  });
});

describe("a review is of one draft", () => {
  test("two drafts are the same change when they say the same", () => {
    const form = jira({ site: "https://j.example.com" });
    const a = draftOf(form, startState(form));
    const b = draftOf(form, startState(form));
    expect(keyOf(a)).toBe(keyOf(b));
    expect(keyOf(a)).not.toBe(keyOf(draftOf(form, setText(startState(form), "site", "https://k.example.com"))));
    expect(keyOf(a)).not.toBe(keyOf(removalOf(form)));
  });
});
