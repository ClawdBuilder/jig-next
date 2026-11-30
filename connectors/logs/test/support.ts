// A real Jig runtime with the connector in it, over folders of its own. Only the network is made up: a test says what the
// backend answers, by replacing `http.request` of the runtime's API (or `fetch`, in the test that goes all the way down).
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import { createLogsConnector } from "@clawdbuilder/jig-logs";
import type { HttpRequest, HttpResponse, JigApi } from "@clawdbuilder/jig-protocol";
import { createRuntime } from "@clawdbuilder/jig-runtime";
import type { ExecuteResult, Runtime } from "@clawdbuilder/jig-runtime";

const folders: string[] = [];
after(() => {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** A made-up password, built from parts so that no secret-shaped text is in the source. */
export const PASSWORD = ["logs", "reader", "5c1e9a7b3d"].join("-");

export const BACKEND = {
    url: "https://logs.example.com:9200",
    auth: { username: "reader", password: "env:LOG_PASSWORD" },
};

export const ELASTIC = {
    backend: BACKEND,
    environments: {
        staging: { index: "app-logs-*", filter: { env: "staging", service: ["orders-api", "billing-api"] } },
        production: { index: "prod-logs-*" },
    },
};

export const LOKI = {
    backend: { type: "loki", url: "https://loki.example.com", tenant: "orders", auth: { token: "env:LOG_PASSWORD" } },
    environments: {
        staging: { selector: '{app="orders-api", env="staging"}' },
        prod: { selector: '{app="orders-api", env="prod"}', jigEnvironment: "production" },
    },
};

export const settingsWith = (logs: unknown) => ({
    environments: { staging: { kind: "test" } },
    secrets: { backends: ["env"] },
    ...(logs === undefined ? {} : { logs }),
});

export const reply = (body: unknown, status = 200): HttpResponse => {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return { status, headers: {}, cookies: [], body: text, bytes: text.length, truncated: false, binary: false };
};

/** An Elasticsearch reply with one hit for each message, a second apart. */
export function hits(messages: readonly string[], total = messages.length): HttpResponse {
    const rows = messages.map((message, n) => ({
        _source: { "@timestamp": `2026-03-10T09:00:${String(n).padStart(2, "0")}Z`, message },
    }));
    return reply({ timed_out: false, hits: { total: { value: total, relation: "eq" }, hits: rows } });
}

export const WINDOW = { from: "2026-03-10T09:00:00Z", to: "2026-03-10T10:00:00Z" };

export type Backend = (request: HttpRequest) => HttpResponse | Promise<HttpResponse>;

export interface Harness {
    runtime: Runtime;
    /** The requests that reached `http.request`, in order. */
    requests: HttpRequest[];
    call(input: Record<string, unknown>, progress?: (text: string) => void): Promise<ExecuteResult>;
    records(): Array<Record<string, unknown>>;
}

export interface HarnessOptions {
    /** The whole jig.json. Default: the Elasticsearch settings. */
    settings?: unknown;
    /** A file that jig.json can extend, as `company.json`. */
    company?: unknown;
    /** What the backend answers. Absent: the runtime's own `http.request` stays. */
    backend?: Backend;
}

export function harness(options: HarnessOptions = {}): Harness {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-logs-")));
    folders.push(root);
    const configDir = path.join(root, "config");
    const stateDir = path.join(root, "state");
    mkdirSync(configDir);
    writeFileSync(path.join(configDir, "jig.json"), JSON.stringify(options.settings ?? settingsWith(ELASTIC)));
    if (options.company !== undefined) {
        writeFileSync(path.join(configDir, "company.json"), JSON.stringify(options.company));
    }
    const runtime = createRuntime({
        cwd: root,
        configDir,
        stateDir,
        home: root,
        env: { PATH: process.env.PATH, HOME: root, LOG_PASSWORD: PASSWORD },
        connectors: [createLogsConnector()],
    });
    const requests: HttpRequest[] = [];
    const answer = options.backend;
    if (answer !== undefined) {
        const http = runtime.api.http as { -readonly [Key in keyof JigApi["http"]]: JigApi["http"][Key] };
        http.request = async (request) => {
            requests.push(request);
            return answer(request);
        };
    }
    let calls = 0;
    return {
        runtime,
        requests,
        call: (input, progress) =>
            runtime.executeCall({
                callId: `call-${++calls}`,
                tool: "logs",
                input,
                cwd: root,
                ...(progress === undefined ? {} : { progress }),
            }),
        records() {
            const folder = path.join(stateDir, "records");
            return readdirSync(folder)
                .flatMap((name) => readFileSync(path.join(folder, name), "utf8").split("\n"))
                .filter((line) => line !== "")
                .map((line) => JSON.parse(line) as Record<string, unknown>);
        },
    };
}
