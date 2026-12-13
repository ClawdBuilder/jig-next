// What a connection's form holds while it is filled in, and how it becomes the draft the server previews, tests and saves.
// Pure functions, so connection-edit.test.ts checks them in Node. Three rules shape it. A credential field takes a secret
// reference and nothing else: the page never sends a pasted secret, and says so before anything is sent. A credential the
// page was never given (the file holds a value that is not a reference) stays "kept", and goes back as { keep: true }.
// And what the company locks is not editable: its fields are read-only, and the draft leaves them out.
import type { UiConnectionDraft, UiConnectionForm, UiConnectionKind } from "../../src/types.ts";

export interface Choice {
  value: string;
  label: string;
}

/** One input of a form. `path` is where its text sits in `values` (dotted), which is also its key in the form's state. */
export interface Field {
  path: string;
  label: string;
  type: "address" | "text" | "reference" | "choice";
  /** A new connection needs it, unless the company gives one. */
  required: boolean;
  example?: string;
  hint?: string;
  choices?: readonly Choice[];
  /** The path a lock is looked up by, where it is not the field's own (a way to sign in is locked with its group). */
  lock?: string;
}

/**
 * One log environment of a log store. `base` is what is in effect for it (yours over your company's), and `own` is what
 * your own jig.json says of it: the keys the form does not cover go back as they are in `own`, and what the company gives
 * is never copied into it. An environment your company defines (`inCompany`) cannot be renamed or removed from here.
 */
export interface EnvRow {
  key: number;
  name: string;
  target: string;
  jigEnvironment: string;
  base: Record<string, unknown>;
  own: Record<string, unknown>;
  inCompany: boolean;
}

export interface FormState {
  kind: UiConnectionKind;
  action: "add" | "edit";
  /** The text of every field, by its path. */
  text: Record<string, string>;
  /** The credential fields that still hold what `jig.json` has: shown as kept, sent as `{ "keep": true }`. */
  kept: readonly string[];
  /** Mongo: the environment of the connection; a new one, with a kind, when `created`. */
  environment: string;
  created: boolean;
  createdKind: "test" | "production";
  /** Logs: the environments of the store. */
  rows: readonly EnvRow[];
}

// Rules the page can check by itself ------------------------------------------------------------------------------------

/** Whether the text is a secret reference, by the same rule the settings use (the backend may still be off). */
export function isReference(text: string): boolean {
  return text.startsWith("op://") || /^(?:pass|env|keychain|cmd|file):\S/.test(text);
}

/** An address that carries a user or a password. */
export const HAS_USER_INFO = /[a-z][a-z0-9+.-]*:\/\/[^\s/?#]*@/i;

/** The words for a name of a Jig environment, and of a log environment. */
export const ENVIRONMENT_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
export const LOG_ENVIRONMENT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const FORBIDDEN_NAMES: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/** The start an address of each field must have. */
const SCHEMES: Readonly<Record<string, { pattern: RegExp; words: string }>> = {
  site: { pattern: /^https:\/\//i, words: "A Jira site starts with https://." },
  "connection.uri": { pattern: /^mongodb(?:\+srv)?:\/\//i, words: "A Mongo address starts with mongodb:// or mongodb+srv://." },
  "backend.url": { pattern: /^https?:\/\//i, words: "A log store's address starts with https:// (or http://)." },
};

const SHOULD_NOT_CARRY = "An address cannot carry a user or password. Put them in their own fields, as secret references.";
const REFERENCE_WORDS = "Enter a secret reference such as pass:work/token, never the value itself.";

// Locks -----------------------------------------------------------------------------------------------------------------

/** Whether a company locks `path`, or something under it, or a key above it. An empty lock is the whole form. */
export function isLocked(locked: readonly string[], path: string): boolean {
  return locked.some((one) => one === "" || one === path || path.startsWith(`${one}.`) || one.startsWith(`${path}.`));
}

export const isFullyLocked = (form: UiConnectionForm): boolean => form.locked.includes("");

// Reading what the server gave --------------------------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isKeep = (value: unknown): boolean => isRecord(value) && value.keep === true;

function at(root: unknown, path: string): unknown {
  let here = root;
  for (const key of path.split(".")) {
    if (!isRecord(here) || !Object.hasOwn(here, key)) return undefined;
    here = here[key];
  }
  return here;
}

/** What the company gives at a path, in words: its value, or that a hidden one is set. */
export function defaultText(form: UiConnectionForm, path: string): string | undefined {
  const found = at(form.defaults, path);
  if (isKeep(found)) return "set by your company, not shown";
  if (typeof found === "string") return found;
  if (typeof found === "boolean") return String(found);
  return undefined;
}

export const JIRA_METHODS: readonly Choice[] = [
  { value: "cloud", label: "Jira Cloud: email and API token" },
  { value: "pat", label: "Data Center: personal access token" },
  { value: "oauth", label: "OAuth 2.0: a command that prints a token" },
  { value: "transport", label: "A transport or relay that holds the session" },
  { value: "signin", label: "A sign-in service the host registered" },
];

export const LOGS_METHODS: readonly Choice[] = [
  { value: "none", label: "Not set here" },
  { value: "apiKey", label: "API key" },
  { value: "basic", label: "User name and password" },
  { value: "token", label: "Bearer token" },
  { value: "signin", label: "A sign-in service the host registered" },
  { value: "transport", label: "A transport or relay" },
];

export const LOGS_TYPES: readonly Choice[] = [
  { value: "elasticsearch", label: "Elasticsearch or OpenSearch" },
  { value: "loki", label: "Loki" },
];

/** What a Mongo connection's keys are called when it is one connection, as against several by name. */
const CONNECTION_KEYS: readonly string[] = ["uri", "user", "password", "authSource", "tls", "requireIndex", "services", "via"];

/** Whether a Mongo environment's value holds several connections by name, which the form leaves for a hand edit. */
export function isNamedConnections(value: unknown): boolean {
  return isRecord(value) && Object.keys(value).length > 0 && !Object.keys(value).some((key) => CONNECTION_KEYS.includes(key));
}

function jiraMethod(auth: unknown): string {
  if (!isRecord(auth)) return "cloud";
  if (Object.hasOwn(auth, "oauth")) return "oauth";
  if (Object.hasOwn(auth, "transport")) return "transport";
  if (Object.hasOwn(auth, "signIn")) return "signin";
  if (Object.hasOwn(auth, "email")) return "cloud";
  return Object.hasOwn(auth, "token") ? "pat" : "cloud";
}

function logsMethod(backend: unknown): string {
  if (!isRecord(backend)) return "none";
  if (typeof backend.transport === "string") return "transport";
  const auth = backend.auth;
  if (!isRecord(auth)) return "none";
  if (Object.hasOwn(auth, "apiKey")) return "apiKey";
  if (Object.hasOwn(auth, "username") || Object.hasOwn(auth, "password")) return "basic";
  if (Object.hasOwn(auth, "token")) return "token";
  if (Object.hasOwn(auth, "signIn")) return "signin";
  return "none";
}

/** The choices, with the one the form holds when it is not among them (a name nobody defined, so the shown choice is the true one). */
export const withCurrent = (choices: readonly Choice[], current: string): Choice[] =>
  current === "" || choices.some((one) => one.value === current) ? [...choices] : [...choices, { value: current, label: `${current} (not defined)` }];

/** What a call may do in the environment a connection is judged in, from that environment's kind. */
export function environmentHint(form: UiConnectionForm, name: string): string {
  const chosen = name === "" ? "external" : name;
  const found = form.environments.find((one) => one.name === chosen);
  if (found === undefined) return "This environment is not defined in jig.json yet.";
  const writes = found.kind === "production" ? "writes are denied" : "writes ask";
  return `What a call may do in ${chosen} (${found.kind}): reads run, ${writes}${found.masked ? ", results are masked" : ""}.`;
}

/** The Jig environments a connection may be judged in: every defined one but local. */
export const environmentChoices = (form: UiConnectionForm): Choice[] =>
  form.environments.filter((one) => one.kind !== "local").map((one) => ({ value: one.name, label: one.name === one.kind ? one.name : `${one.name} (${one.kind})` }));

// What is in effect ----------------------------------------------------------------------------------------------------------

/** Where an object of yours replaces your company's whole: a way to sign in is one choice, so the two are never mixed. */
const REPLACED_WHOLE: readonly string[] = ["auth", "backend.auth"];

/** A log store's keys that take each other's place: a sign-in or a transport, not both. */
const RIVALS: readonly string[] = ["auth", "transport"];

/** Yours laid over your company's the way the sections are laid (objects merge key by key; `REPLACED_WHOLE` stand alone; one
 *  of `RIVALS` set by you leaves out the company's other). A test holds this to the runtime's own layering. */
function laid(theirs: unknown, mine: unknown, path: string): unknown {
  if (mine === undefined || mine === null) return theirs;
  if (!isRecord(theirs) || !isRecord(mine)) return mine;
  if (REPLACED_WHOLE.includes(path)) return mine;
  const chosen = path === "backend" ? RIVALS.filter((key) => mine[key] !== undefined && mine[key] !== null) : [];
  const out = new Map(Object.entries(theirs).filter(([key]) => !(chosen.length > 0 && RIVALS.includes(key) && !chosen.includes(key))));
  for (const [key, value] of Object.entries(mine)) {
    if (value === null) out.delete(key);
    else out.set(key, laid(out.get(key), value, path === "" ? key : `${path}.${key}`));
  }
  return Object.fromEntries(out);
}

/** What the connection says now, in the shape of `form.values`: your own values where you have them, else your company's. */
export function effectiveValues(form: UiConnectionForm): Record<string, unknown> {
  const found = laid(form.defaults, form.values, "");
  return isRecord(found) ? found : {};
}

/** Two values that say the same thing. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!isRecord(a) || !isRecord(b)) return Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((one, i) => same(one, b[i])) : false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]));
}

/** The state a form opens with: what is in effect (yours, else your company's), or the empty form of a new connection. */
export function startState(form: UiConnectionForm): FormState {
  const text: Record<string, string> = {};
  const kept: string[] = [];
  const now = effectiveValues(form);
  const seed = (path: string): void => {
    const found = at(now, path);
    if (isKeep(found)) kept.push(path);
    else if (typeof found === "string") text[path] = found;
    else if (typeof found === "boolean") text[path] = String(found);
  };
  const kind = form.connector;
  const rows: EnvRow[] = [];
  if (kind === "jira") {
    for (const path of ["site", "environment", "auth.email", "auth.token", "auth.oauth", "auth.cloudId", "auth.transport", "auth.signIn"]) seed(path);
    text["auth.method"] = jiraMethod(now.auth);
  } else if (kind === "mongo") {
    for (const path of ["connection.uri", "connection.user", "connection.password", "connection.authSource", "connection.tls"]) seed(path);
  } else {
    for (const path of [
      "backend.type",
      "backend.url",
      "backend.transport",
      "backend.consoleProxy",
      "backend.tenant",
      "backend.auth.apiKey",
      "backend.auth.username",
      "backend.auth.password",
      "backend.auth.token",
      "backend.auth.signIn",
    ]) seed(path);
    text["backend.method"] = logsMethod(now.backend);
    if (text["backend.type"] !== "loki") text["backend.type"] = "elasticsearch";
    const target = text["backend.type"] === "loki" ? "selector" : "index";
    const ours = isRecord(form.values.environments) ? form.values.environments : {};
    const company = isRecord(form.defaults.environments) ? form.defaults.environments : {};
    if (isRecord(now.environments)) {
      for (const [name, value] of Object.entries(now.environments)) {
        const base = isRecord(value) ? value : {};
        rows.push({
          key: rows.length,
          name,
          target: typeof base[target] === "string" ? base[target] : "",
          jigEnvironment: typeof base.jigEnvironment === "string" ? base.jigEnvironment : "",
          base,
          own: isRecord(ours[name]) ? ours[name] : {},
          inCompany: Object.hasOwn(company, name),
        });
      }
    }
  }
  const firstTest = form.environments.find((one) => one.kind === "test");
  return {
    kind,
    action: form.exists ? "edit" : "add",
    text,
    kept,
    environment: form.environment ?? (form.exists ? "" : (firstTest?.name ?? "")),
    created: false,
    createdKind: "test",
    rows,
  };
}

// Changing the state --------------------------------------------------------------------------------------------------------

export const textOf = (state: FormState, path: string): string => state.text[path] ?? "";

/** Whether a field still holds your company's own value, which the form opened with: it keeps following the company. */
export function followsCompany(form: UiConnectionForm, state: FormState, path: string): boolean {
  const company = defaultText(form, path);
  return company !== undefined && textOf(state, path) === company && at(form.values, path) === undefined;
}

export const setText = (state: FormState, path: string, value: string): FormState => ({
  ...state,
  text: { ...state.text, [path]: value },
});

/** The person chooses to type a new reference where a kept value stood. */
export const replaceKept = (state: FormState, path: string): FormState => ({
  ...state,
  kept: state.kept.filter((one) => one !== path),
  text: { ...state.text, [path]: "" },
});

/** The person goes back to what `jig.json` has. Only a credential that was kept to begin with can be kept again. */
export const keepAgain = (form: UiConnectionForm, state: FormState, path: string): FormState =>
  !wasKept(form, path)
    ? state
    : {
        ...state,
        kept: state.kept.includes(path) ? state.kept : [...state.kept, path],
        text: { ...state.text, [path]: "" },
      };

export const addRow = (state: FormState): FormState => ({
  ...state,
  rows: [...state.rows, { key: Math.max(-1, ...state.rows.map((one) => one.key)) + 1, name: "", target: "", jigEnvironment: "", base: {}, own: {}, inCompany: false }],
});

export const removeRow = (state: FormState, key: number): FormState => ({
  ...state,
  rows: state.rows.filter((one) => one.key !== key),
});

export const setRow = (state: FormState, key: number, patch: Partial<Pick<EnvRow, "name" | "target" | "jigEnvironment">>): FormState => ({
  ...state,
  rows: state.rows.map((one) => (one.key === key ? { ...one, ...patch } : one)),
});

// The fields -------------------------------------------------------------------------------------------------------------------

const reference = (path: string, label: string, example: string, required = true): Field => ({
  path,
  label,
  type: "reference",
  required,
  example,
});

/** The inputs a form shows now: they follow the way of signing in and, for logs, the kind of store. */
export function fieldsOf(form: UiConnectionForm, state: FormState): Field[] {
  const method = (path: string, choices: readonly Choice[]): Field => ({
    path,
    label: "Sign in with",
    type: "choice",
    required: false,
    choices,
    lock: path.startsWith("auth") ? "auth" : "backend.auth",
  });
  if (state.kind === "jira") {
    const how = textOf(state, "auth.method");
    return [
      { path: "site", label: "Site", type: "address", required: true, example: "https://jira.example.com" },
      {
        path: "environment",
        label: "Environment",
        type: "choice",
        required: false,
        choices: [{ value: "", label: "Default (external)" }, ...withCurrent(environmentChoices(form), textOf(state, "environment"))],
        hint: environmentHint(form, textOf(state, "environment")),
      },
      method("auth.method", JIRA_METHODS),
      ...(how === "cloud" ? [{ path: "auth.email", label: "Email", type: "text", required: true, example: "you@example.com" } satisfies Field] : []),
      ...(how === "cloud" || how === "pat" ? [reference("auth.token", how === "cloud" ? "API token" : "Access token", "pass:work/jira-token")] : []),
      ...(how === "oauth"
        ? [
            { ...reference("auth.oauth", "Token command", "cmd:jira-oauth"), hint: "A command that jig.json declares and that prints a token." },
            { path: "auth.cloudId", label: "Cloud id", type: "text", required: false, hint: "For Jira Cloud only." } satisfies Field,
          ]
        : []),
      ...(how === "transport" ? [{ path: "auth.transport", label: "Transport", type: "text", required: true, example: "corp" } satisfies Field] : []),
      ...(how === "signin" ? [{ path: "auth.signIn", label: "Sign-in service", type: "text", required: true } satisfies Field] : []),
    ];
  }
  if (state.kind === "mongo") {
    return [
      { path: "connection.uri", label: "Address", type: "address", required: true, example: "mongodb+srv://cluster.example.com/orders", hint: "No user or password here: they have their own fields." },
      { path: "connection.user", label: "User", type: "text", required: true },
      reference("connection.password", "Password", "pass:work/mongo-password"),
      { path: "connection.authSource", label: "Auth database", type: "text", required: false, example: "admin" },
      {
        path: "connection.tls",
        label: "TLS",
        type: "choice",
        required: false,
        choices: [
          { value: "", label: "As the address says" },
          { value: "true", label: "On" },
          { value: "false", label: "Off" },
        ],
      },
    ];
  }
  const how = textOf(state, "backend.method");
  const loki = textOf(state, "backend.type") === "loki";
  return [
    { path: "backend.type", label: "Kind of store", type: "choice", required: false, choices: LOGS_TYPES },
    { path: "backend.url", label: "Address", type: "address", required: true, example: loki ? "https://loki.example.com" : "https://search.example.com:9200" },
    method("backend.method", LOGS_METHODS),
    ...(how === "apiKey" ? [reference("backend.auth.apiKey", "API key", "pass:work/es-api-key")] : []),
    ...(how === "basic"
      ? [{ path: "backend.auth.username", label: "User name", type: "text", required: true } satisfies Field, reference("backend.auth.password", "Password", "pass:work/dashboards")]
      : []),
    ...(how === "token" ? [reference("backend.auth.token", "Bearer token", "env:LOKI_TOKEN")] : []),
    ...(how === "signin" ? [{ path: "backend.auth.signIn", label: "Sign-in service", type: "text", required: true } satisfies Field] : []),
    ...(how === "transport" ? [{ path: "backend.transport", label: "Transport", type: "text", required: true, example: "corp" } satisfies Field] : []),
    ...(loki
      ? [{ path: "backend.tenant", label: "Tenant", type: "text", required: false, hint: "Sent as X-Scope-OrgID." } satisfies Field]
      : [{ path: "backend.consoleProxy", label: "Console proxy path", type: "text", required: false, example: "/api/console/proxy", hint: "Only when the store is behind a Dashboards or Kibana console." } satisfies Field]),
  ];
}

/** Whether a field is read-only because the company locks it. */
export const lockedField = (form: UiConnectionForm, field: Field): boolean => isLocked(form.locked, field.lock ?? field.path);

// What is wrong with what was typed ---------------------------------------------------------------------------------------

/**
 * What is wrong with the fields, by path, in words for under the field. Text that is typed and cannot be right is always
 * said; a field that is only empty is said when `strict` (after the person asked to review). A rule here is only the page's
 * help: the server and the connector say the rest.
 */
export function problemsOf(form: UiConnectionForm, state: FormState, strict: boolean): Record<string, string> {
  const found: Record<string, string> = {};
  if (isFullyLocked(form)) return found;
  for (const field of fieldsOf(form, state)) {
    if (lockedField(form, field) || state.kept.includes(field.path)) continue;
    const text = textOf(state, field.path).trim();
    if (text === "") {
      if (strict && field.required && state.action === "add" && defaultText(form, field.path) === undefined) found[field.path] = "Fill this in.";
      continue;
    }
    if (field.type === "reference" && !isReference(text)) found[field.path] = REFERENCE_WORDS;
    else if (field.type === "address") {
      const scheme = SCHEMES[field.path];
      if (HAS_USER_INFO.test(text)) found[field.path] = SHOULD_NOT_CARRY;
      else if (scheme !== undefined && !scheme.pattern.test(text)) found[field.path] = scheme.words;
    } else if (field.type === "text" && HAS_USER_INFO.test(text)) found[field.path] = SHOULD_NOT_CARRY;
  }
  if (state.kind === "mongo" && state.action === "add") {
    const name = state.environment.trim();
    if (state.created) {
      if (name === "") {
        if (strict) found.environment = "Name the new environment.";
      } else if (!ENVIRONMENT_NAME.test(name) || FORBIDDEN_NAMES.has(name)) {
        found.environment = "A name uses letters, digits, - and _, and starts with a letter.";
      } else if (form.environments.some((one) => one.name === name)) {
        found.environment = "That environment is defined already: pick it from the list.";
      }
    } else if (name === "" && strict) found.environment = "Pick the environment this connection is in.";
  }
  if (state.kind === "logs") {
    const seen = new Set<string>();
    for (const row of state.rows) {
      const name = row.name.trim();
      if (name === "") {
        if (strict) found[`rows.${row.key}.name`] = "Name the environment.";
      } else if (!LOG_ENVIRONMENT_NAME.test(name) || FORBIDDEN_NAMES.has(name)) {
        found[`rows.${row.key}.name`] = "A name uses letters, digits, - . and _.";
      } else if (seen.has(name)) found[`rows.${row.key}.name`] = "Two environments have this name.";
      seen.add(name);
      if (strict && row.target.trim() === "") found[`rows.${row.key}.target`] = "Fill this in.";
    }
  }
  if (strict) Object.assign(found, companyProblems(form, state, found));
  return found;
}

const COMPANY_GIVES = "Your company gives this value. Enter one of your own: it cannot be left out from here.";
const COMPANY_SECRET = "Your company's secret cannot be copied into a sign-in of your own. Enter a reference.";
const COMPANY_SIGN_IN = "Your company sets how to sign in. Pick a way of your own.";

/**
 * What cannot be said about a connection that your company gives. Your own file can set a value over the company's, but it
 * cannot leave one out with an empty field, and a sign-in of yours stands alone, so a secret that only the company's file
 * holds cannot go into it. Said when the person asks for a review, and only for what the form shows.
 */
function companyProblems(form: UiConnectionForm, state: FormState, said: Record<string, string>): Record<string, string> {
  const found: Record<string, string> = {};
  const start = startState(form);
  const visible = fieldsOf(form, state).filter((field) => !lockedField(form, field) && said[field.path] === undefined);
  for (const field of visible) {
    const gone = textOf(state, field.path).trim() === "" && !state.kept.includes(field.path);
    if (gone && textOf(start, field.path) !== "" && at(form.values, field.path) === undefined) found[field.path] = COMPANY_GIVES;
  }
  const group =
    state.kind === "jira"
      ? { prefix: "auth.", changed: !same(jiraEdits(state).auth, jiraEdits(start).auth) }
      : state.kind === "logs"
        ? { prefix: "backend.auth.", changed: !same(backendEdits(form, state).auth, backendEdits(form, start).auth) }
        : undefined;
  if (group?.changed === true) {
    for (const field of visible) {
      if (field.path.startsWith(group.prefix) && state.kept.includes(field.path) && keptFromCompany(form, field.path)) found[field.path] = COMPANY_SECRET;
    }
  }
  if (state.kind === "logs" && textOf(state, "backend.method") === "none" && isRecord(form.defaults.backend)) {
    const theirs = form.defaults.backend;
    if (Object.hasOwn(theirs, "auth") || Object.hasOwn(theirs, "transport")) found["backend.method"] = COMPANY_SIGN_IN;
  }
  return found;
}

// The draft ------------------------------------------------------------------------------------------------------------------

/** What a credential field sends: the kept value, the reference typed, or nothing. */
function credential(state: FormState, path: string): unknown {
  if (state.kept.includes(path)) return { keep: true };
  const text = textOf(state, path).trim();
  return text === "" ? undefined : text;
}

function plain(state: FormState, path: string): string | undefined {
  const text = textOf(state, path).trim();
  return text === "" ? undefined : text;
}

/** `base` with `edits` applied in place: a key set to undefined is dropped, and a new key goes last. */
function merged(base: Record<string, unknown>, edits: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(base)) {
    if (!Object.hasOwn(edits, key)) out[key] = value;
    else if (edits[key] !== undefined) out[key] = edits[key];
  }
  for (const [key, value] of Object.entries(edits)) if (value !== undefined && !Object.hasOwn(base, key)) out[key] = value;
  return out;
}

const withoutUndefined = (value: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([, one]) => one !== undefined));

/**
 * What of `edits` your own file is to say. A key you already set stays in it; a key you did not set goes in only when it
 * now says something other than what the form opened with, so what your company gives keeps coming from the company (and
 * follows its changes) until you change it.
 */
function written(own: Record<string, unknown>, now: Record<string, unknown>, then: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(now)) if (Object.hasOwn(own, key) || !same(value, then[key])) out[key] = value;
  return out;
}

/** What the Jira form says for each key it covers. */
function jiraEdits(state: FormState): Record<string, unknown> {
  const how = textOf(state, "auth.method");
  const auth =
    how === "cloud"
      ? { email: plain(state, "auth.email"), token: credential(state, "auth.token") }
      : how === "pat"
        ? { token: credential(state, "auth.token") }
        : how === "oauth"
          ? { oauth: credential(state, "auth.oauth"), cloudId: plain(state, "auth.cloudId") }
          : how === "transport"
            ? { transport: plain(state, "auth.transport") }
            : { signIn: plain(state, "auth.signIn") };
  const filled = withoutUndefined(auth);
  return { site: plain(state, "site"), environment: plain(state, "environment"), auth: Object.keys(filled).length > 0 ? filled : undefined };
}

function jiraValues(form: UiConnectionForm, state: FormState): Record<string, unknown> {
  const now = jiraEdits(state);
  const then = jiraEdits(startState(form));
  const values: Record<string, unknown> = {};
  for (const key of ["site", "environment", "auth"]) {
    if (isLocked(form.locked, key)) continue;
    const ours = form.values[key] !== undefined;
    if (!ours && same(now[key], then[key])) continue;
    if (now[key] !== undefined) values[key] = now[key];
    // An environment of yours that is emptied goes back to the default; what your company gives cannot be emptied from here.
    else if (key === "environment" && typeof form.values.environment === "string") values.environment = null;
  }
  return values;
}

/** The keys of a Mongo connection the form covers, as the form says them. */
function connectionEdits(state: FormState): Record<string, unknown> {
  const tls = plain(state, "connection.tls");
  return {
    uri: plain(state, "connection.uri"),
    user: plain(state, "connection.user"),
    password: credential(state, "connection.password"),
    authSource: plain(state, "connection.authSource"),
    tls: tls === undefined ? undefined : tls === "true",
  };
}

function mongoValues(form: UiConnectionForm, state: FormState): Record<string, unknown> {
  // Several connections by name, or a connection the company locks whole, are not written from here.
  if (isNamedForm(form) || form.locked.includes("connection")) return {};
  const ours = isRecord(form.values.connection) ? form.values.connection : undefined;
  const connection = merged(ours ?? {}, written(ours ?? {}, connectionEdits(state), connectionEdits(startState(form))));
  // Nothing of yours to say: the company's connection stays as it is.
  return ours === undefined && Object.keys(connection).length === 0 ? {} : { connection };
}

/** The keys of a log store's backend the form covers, as the form says them. */
function backendEdits(form: UiConnectionForm, state: FormState): Record<string, unknown> {
  const loki = textOf(state, "backend.type") === "loki";
  const how = textOf(state, "backend.method");
  const auth =
    how === "apiKey"
      ? { apiKey: credential(state, "backend.auth.apiKey") }
      : how === "basic"
        ? { username: plain(state, "backend.auth.username"), password: credential(state, "backend.auth.password") }
        : how === "token"
          ? { token: credential(state, "backend.auth.token") }
          : how === "signin"
            ? { signIn: plain(state, "backend.auth.signIn") }
            : undefined;
  const filled = auth === undefined ? {} : withoutUndefined(auth);
  const typed = isRecord(form.values.backend) && Object.hasOwn(form.values.backend, "type");
  const company = isRecord(form.defaults.backend) && Object.hasOwn(form.defaults.backend, "type");
  return {
    type: loki ? "loki" : typed || company ? "elasticsearch" : undefined,
    url: plain(state, "backend.url"),
    auth: Object.keys(filled).length > 0 ? filled : undefined,
    transport: how === "transport" ? plain(state, "backend.transport") : undefined,
    consoleProxy: loki ? undefined : plain(state, "backend.consoleProxy"),
    tenant: loki ? plain(state, "backend.tenant") : undefined,
  };
}

/** What one environment row says for the keys the form covers. */
function rowEdits(row: EnvRow, loki: boolean): Record<string, unknown> {
  return {
    [loki ? "selector" : "index"]: row.target.trim() === "" ? undefined : row.target.trim(),
    [loki ? "index" : "selector"]: undefined,
    jigEnvironment: row.jigEnvironment === "" ? undefined : row.jigEnvironment,
  };
}

function logsValues(form: UiConnectionForm, state: FormState): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  const start = startState(form);
  if (!form.locked.includes("backend")) {
    const ours = isRecord(form.values.backend) ? form.values.backend : undefined;
    const backend = merged(ours ?? {}, written(ours ?? {}, backendEdits(form, state), backendEdits(form, start)));
    if (ours !== undefined || Object.keys(backend).length > 0) values.backend = backend;
  }
  if (!form.locked.includes("environments")) {
    const loki = textOf(state, "backend.type") === "loki";
    const wasLoki = textOf(start, "backend.type") === "loki";
    const environments: Record<string, unknown> = {};
    for (const row of state.rows) {
      const name = row.name.trim();
      if (name === "") continue;
      const first = start.rows.find((one) => one.key === row.key);
      const edits = written(row.own, rowEdits(row, loki), first === undefined ? {} : rowEdits(first, wasLoki));
      const out = merged(row.own, edits);
      // An environment of your company's that you did not change stays the company's.
      if (row.inCompany && Object.keys(row.own).length === 0 && Object.keys(out).length === 0) continue;
      environments[name] = out;
    }
    if (Object.keys(environments).length > 0) values.environments = environments;
    else if (isRecord(form.values.environments) && Object.keys(form.values.environments).length > 0) values.environments = null;
  }
  return values;
}

/** The draft of what the form holds now: add it, or edit it. */
export function draftOf(form: UiConnectionForm, state: FormState): UiConnectionDraft {
  const values = state.kind === "jira" ? jiraValues(form, state) : state.kind === "mongo" ? mongoValues(form, state) : logsValues(form, state);
  const environment = state.environment.trim();
  return {
    ...(state.action === "edit" && form.id !== undefined ? { id: form.id } : {}),
    connector: state.kind,
    action: state.action,
    ...(state.kind === "mongo" ? { environment: state.action === "edit" ? (form.environment ?? environment) : environment } : {}),
    ...(state.kind === "mongo" && state.action === "add" && state.created && environment !== ""
      ? { newEnvironments: [{ name: environment, kind: state.createdKind }] }
      : {}),
    values,
  };
}

/** The draft that takes the connection out of the person's own `jig.json`. */
export function removalOf(form: UiConnectionForm): UiConnectionDraft {
  return {
    ...(form.id === undefined ? {} : { id: form.id }),
    connector: form.connector,
    action: "remove",
    ...(form.environment === undefined ? {} : { environment: form.environment }),
    values: {},
  };
}

/** Two drafts are the same change when they say the same: a review only holds for the draft it was made of. */
export const keyOf = (draft: UiConnectionDraft): string => JSON.stringify(draft);

/** Whether the connection holds a credential at `path` that the page was not given, so that the field can go back to it. */
export const wasKept = (form: UiConnectionForm, path: string): boolean => isKeep(at(effectiveValues(form), path));

/** Whether such a credential is your company's, not in your own jig.json. */
export const keptFromCompany = (form: UiConnectionForm, path: string): boolean => wasKept(form, path) && !isKeep(at(form.values, path));

/** Whether a Mongo environment holds several connections by name, which the form leaves for a hand edit. */
export const isNamedForm = (form: UiConnectionForm): boolean => form.connector === "mongo" && isNamedConnections(effectiveValues(form).connection);

/** Whether a card is one that has a form: the Jira site, the log store, the git rules and a Mongo environment. */
export const isEditableId = (id: string): boolean => /^(?:jira|logs|git|mongo:[A-Za-z][A-Za-z0-9_-]{0,39})$/.test(id);

/** What a form may be changed at all: not when the company locks all of it, nor when it holds what only a hand edit covers. */
export function isEditable(form: UiConnectionForm): boolean {
  if (isFullyLocked(form)) return false;
  return !isNamedForm(form);
}
