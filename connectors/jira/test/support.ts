// A made-up Jira for the connector's tests: a few issues in memory behind the REST paths the connector asks for, and a
// real runtime whose network is that Jira. Nothing is sent anywhere.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import { createJiraConnector } from "@clawdbuilder/jig-jira";
import type { HttpRequest, HttpResponse, JigApi } from "@clawdbuilder/jig-protocol";
import { createRuntime } from "@clawdbuilder/jig-runtime";
import type { ApprovalDecision, ApprovalRequest, ExecuteResult, Runtime } from "@clawdbuilder/jig-runtime";

const folders: string[] = [];
after(() => {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** A made-up token, built from parts so that no secret-shaped text is in the source. */
export const TOKEN = ["jira", "reader", "7d2f9a1c4e"].join("-");
export const SITE = "https://jira.example.com";

export const DATA_CENTER = { site: SITE, auth: { token: "env:JIRA_TOKEN" }, projects: ["PROJ"] };
export const CLOUD = {
    site: "https://example.atlassian.net",
    auth: { email: "dev@example.com", token: "env:JIRA_TOKEN" },
};

export const settingsWith = (jira: unknown) => ({
    environments: { staging: { kind: "test" } },
    secrets: { backends: ["env"] },
    ...(jira === undefined ? {} : { jira }),
});

const ME = { name: "dev", key: "dev", displayName: "Dana Developer" };

export interface FakeComment {
    id: string;
    body: string;
    author: typeof ME;
    created: string;
    updated: string;
}

const comment = (id: string, body: string, author = ME): FakeComment => ({
    id,
    body,
    author,
    created: "2026-10-12T14:03:22.000+0000",
    updated: "2026-10-12T14:03:22.000+0000",
});

export interface FakeJira {
    /** The fields of PROJ-1, as a test may change them while a person is reading. */
    fields: Record<string, unknown>;
    comments: FakeComment[];
    /** Every request that changes something, in order, as "METHOD /path". */
    writes: string[];
    /** The bodies of those requests. */
    bodies: unknown[];
    /** A status to answer instead of the real reply, for a request whose "METHOD /path" holds the key. */
    fail: Map<string, { status: number; body?: unknown }>;
    answer(method: string, url: URL, body: unknown): { status: number; body?: unknown };
}

const STATUSES = { open: { name: "Open" }, progress: { name: "In Progress" } };

export function fakeJira(): FakeJira {
    const issue = () => ({ id: "10001", key: "PROJ-1", fields: { ...jira.fields, comment: embedded() } });
    const embedded = () => ({ total: jira.comments.length, comments: jira.comments });
    const route = (method: string, at: string, body: unknown): { status: number; body?: unknown } => {
        const call = `${method} ${at}`;
        const ok = (value?: unknown, status = 200) => ({ status, body: value });
        if (call === "GET /myself") return ok(ME);
        if (call === "GET /search/jql") return { status: 404, body: { errorMessages: ["no such endpoint"] } };
        if (call === "GET /search") return ok({ startAt: 0, total: 1, issues: [issue()] });
        if (call === "GET /issue/PROJ-1") return ok(issue());
        if (call === "GET /issue/PROJ-2") {
            return ok({ key: "PROJ-2", fields: { summary: "Ship the report", status: STATUSES.open } });
        }
        if (call === "GET /issue/PROJ-1/comment") return ok({ total: jira.comments.length, comments: jira.comments });
        const one = /^\/issue\/PROJ-1\/comment\/(\d+)$/.exec(at);
        const found = jira.comments.find((entry) => entry.id === one?.[1]);
        if (one !== null && found === undefined) return { status: 404, body: { errorMessages: ["no comment"] } };
        if (found !== undefined && method === "GET") return ok(found);
        if (found !== undefined && method === "PUT") {
            found.body = (body as { body: string }).body;
            return ok(found);
        }
        if (found !== undefined && method === "DELETE") {
            jira.comments.splice(jira.comments.indexOf(found), 1);
            return ok(undefined, 204);
        }
        if (call === "POST /issue/PROJ-1/comment") {
            const made = comment(String(20 + jira.comments.length), (body as { body: string }).body);
            jira.comments.push(made);
            return ok(made, 201);
        }
        if (call === "GET /issue/PROJ-1/transitions") {
            return ok({ transitions: [{ id: "31", name: "Start Work", to: STATUSES.progress }] });
        }
        if (call === "POST /issue/PROJ-1/transitions") {
            jira.fields.status = STATUSES.progress;
            return ok(undefined, 204);
        }
        if (call === "PUT /issue/PROJ-1") {
            Object.assign(jira.fields, (body as { fields: object }).fields);
            return ok(undefined, 204);
        }
        if (call === "GET /issue/createmeta/PROJ/issuetypes") {
            return ok({ values: [{ id: "1", name: "Bug" }], isLast: true });
        }
        if (call === "GET /issue/createmeta/PROJ/issuetypes/1") {
            const field = (fieldId: string, name: string, required = false) => ({ fieldId, name, required });
            const values = [field("summary", "Summary", true), field("description", "Description")];
            return ok({ values, isLast: true });
        }
        if (call === "POST /issue") return ok({ id: "10003", key: "PROJ-3" }, 201);
        if (call === "GET /issueLinkType") {
            return ok({ issueLinkTypes: [{ id: "1", name: "Blocks", inward: "is blocked by", outward: "blocks" }] });
        }
        if (call === "POST /issueLink") return ok(undefined, 201);
        return { status: 404, body: { errorMessages: ["Issue Does Not Exist"] } };
    };
    const jira: FakeJira = {
        fields: {
            summary: "Totals are rounded twice",
            status: STATUSES.open,
            issuetype: { name: "Bug" },
            priority: { name: "High" },
            assignee: ME,
            description: "h3. Steps\nOrder 123 shows *2* totals.",
            labels: ["billing"],
            updated: "2026-10-12T14:03:22.000+0000",
        },
        comments: [comment("10", "Seen on staging.")],
        writes: [],
        bodies: [],
        fail: new Map(),
        answer(method, url, body) {
            const at = url.pathname.slice(url.pathname.indexOf("/rest/api/2") + "/rest/api/2".length);
            if (method !== "GET") {
                jira.writes.push(`${method} ${at}`);
                jira.bodies.push(body);
            }
            const failure = [...jira.fail].find(([key]) => `${method} ${at}` === key);
            return failure?.[1] ?? route(method, at, body);
        },
    };
    return jira;
}

export function reply(status: number, body?: unknown): HttpResponse {
    const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
    return { status, headers: {}, cookies: [], body: text, bytes: text.length, truncated: false, binary: false };
}

/** What a request to the made-up Jira gets back. */
export function served(jira: FakeJira, method: string, url: string, body: unknown): HttpResponse {
    const sent = typeof body === "string" ? JSON.parse(body) : undefined;
    const answer = jira.answer(method, new URL(url), sent);
    return reply(answer.status, answer.body);
}

export interface HarnessOptions {
    /** The whole jig.json. Default: the Data Center settings. */
    settings?: unknown;
    /** A file that jig.json can extend, as `company.json`. */
    company?: unknown;
    jira?: FakeJira;
    /** Keeps the runtime's own `http.request`, for a test that fakes `fetch` under it. */
    live?: boolean;
    /** Replaces the made-up Jira's answer, such as to lose a reply. Absent: the Jira answers. */
    network?: (request: HttpRequest, jira: FakeJira) => HttpResponse | Promise<HttpResponse>;
}

export interface Harness {
    runtime: Runtime;
    jira: FakeJira;
    /** The requests that reached `http.request`, in order. */
    requests: HttpRequest[];
    /** The questions that were asked, in order. */
    asked: ApprovalRequest[];
    /** How the next questions are answered. Default: yes. It may change the Jira first, as time passes. */
    answer: (request: ApprovalRequest) => ApprovalDecision;
    call(input: Record<string, unknown>): Promise<ExecuteResult>;
    records(): Array<Record<string, unknown>>;
}

export function harness(options: HarnessOptions = {}): Harness {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-jira-")));
    folders.push(root);
    const configDir = path.join(root, "config");
    const stateDir = path.join(root, "state");
    mkdirSync(configDir);
    writeFileSync(path.join(configDir, "jig.json"), JSON.stringify(options.settings ?? settingsWith(DATA_CENTER)));
    if (options.company !== undefined) {
        writeFileSync(path.join(configDir, "company.json"), JSON.stringify(options.company));
    }
    let calls = 0;
    const made: Harness = {
        runtime: createRuntime({
            cwd: root,
            configDir,
            stateDir,
            home: root,
            env: { PATH: process.env.PATH, HOME: root, JIRA_TOKEN: TOKEN },
            connectors: [createJiraConnector()],
            askApproval: async (request) => {
                made.asked.push(request);
                return made.answer(request);
            },
        }),
        jira: options.jira ?? fakeJira(),
        requests: [],
        asked: [],
        answer: () => "allow",
        call: (input) => made.runtime.executeCall({ callId: `call-${++calls}`, tool: "jira", input, cwd: root }),
        records() {
            const folder = path.join(stateDir, "records");
            return readdirSync(folder)
                .flatMap((name) => readFileSync(path.join(folder, name), "utf8").split("\n"))
                .filter((line) => line !== "")
                .map((line) => JSON.parse(line) as Record<string, unknown>);
        },
    };
    const http = made.runtime.api.http as { -readonly [Key in keyof JigApi["http"]]: JigApi["http"][Key] };
    const own = http.request;
    http.request = async (request, signal) => {
        made.requests.push(request);
        if (options.live === true) return own(request, signal);
        if (options.network !== undefined) return options.network(request, made.jira);
        return served(made.jira, request.method, request.url, request.body);
    };
    return made;
}
