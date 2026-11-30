// A folder of its own for each runtime: settings, state and work. The connector is a made-up orders service.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import type { ConnectorModule, EngineTool, Preview } from "@clawdbuilder/jig-protocol";
import { createRuntime, isObject, RefusedError } from "@clawdbuilder/jig-runtime";
import type { ApprovalRequest, Runtime, RuntimeOptions } from "@clawdbuilder/jig-runtime";

export const TOKEN = ["orders", "token", "9f8e7d6c5b4a"].join("-");
export const EMAIL = ["casey.sample", "example.com"].join("@");

export const COMPANY = {
    environments: { staging: { kind: "test" }, "live-eu": { kind: "production" } },
    rules: [{ tool: "orders", action: "purge", environment: "staging", decision: "deny" }],
    maskFields: ["subscriberAlias"],
    secrets: { backends: ["env"] },
    orders: { baseUrl: "https://api.staging.example.com", limit: 5 },
};

export interface World {
    root: string;
    configDir: string;
    stateDir: string;
    cwd: string;
    env: NodeJS.ProcessEnv;
    records(): Array<Record<string, unknown>>;
    runtime(options?: Partial<RuntimeOptions>): Runtime;
}

const roots: string[] = [];
const runtimes: Runtime[] = [];
after(async () => {
    for (const runtime of runtimes) await runtime.stop();
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** `personal` is the content of jig.json: text as it is, anything else as JSON. */
export function world(personal: unknown = { extends: "./company.json", orders: { limit: 10 } }): World {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-runtime-")));
    roots.push(root);
    const configDir = path.join(root, "config");
    const stateDir = path.join(root, "state");
    const cwd = path.join(root, "work");
    for (const folder of [configDir, cwd]) mkdirSync(folder);
    writeFileSync(path.join(configDir, "company.json"), JSON.stringify(COMPANY));
    const text = typeof personal === "string" ? personal : JSON.stringify(personal);
    writeFileSync(path.join(configDir, "jig.json"), text);
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: root, ORDERS_TOKEN: TOKEN };
    return {
        root,
        configDir,
        stateDir,
        cwd,
        env,
        records() {
            const folder = path.join(stateDir, "records");
            let names: string[];
            try {
                names = readdirSync(folder);
            } catch {
                return [];
            }
            return names.flatMap((name) =>
                readFileSync(path.join(folder, name), "utf8")
                    .split("\n")
                    .filter((line) => line !== "")
                    .map((line) => JSON.parse(line) as Record<string, unknown>),
            );
        },
        runtime(options = {}) {
            const runtime = createRuntime({
                configDir,
                stateDir,
                cwd,
                home: root,
                env,
                sessionId: "session-1",
                connectors: [ordersConnector()],
                ...options,
            });
            runtimes.push(runtime);
            return runtime;
        },
    };
}

export interface Orders {
    ran: Array<Record<string, unknown>>;
    /** What the preview is made of, so a test can change it between the question and the run. */
    version: number;
}

const fingerprintOf = (input: Readonly<Record<string, unknown>>, orders: Orders): string =>
    `${String(input.id)}@${orders.version}`;

export function ordersTool(orders: Orders = { ran: [], version: 1 }): EngineTool {
    return {
        tool: "orders",
        plugin: "orders",
        label: "Orders",
        description: "Reads and changes orders.",
        input: { type: "object" },
        classify(input) {
            if (typeof input.env !== "string") throw new TypeError("env is required");
            const action = String(input.action);
            return { action, environment: input.env, effect: action === "list" ? "read" : "write" };
        },
        async preview(input): Promise<Preview> {
            if (input.id === "bad") throw new TypeError("there is no such order");
            return { summary: `update order ${String(input.id)}`, fingerprint: fingerprintOf(input, orders) };
        },
        async execute(input, call) {
            orders.ran.push(structuredClone(input));
            const token = await call.jig.secrets.resolve("env:ORDERS_TOKEN", call.signal);
            if (input.action !== "list") {
                if (call.seen !== undefined && call.seen.fingerprint !== fingerprintOf(input, orders)) {
                    throw new RefusedError("the order changed since the preview");
                }
                return { text: "updated", facts: { updated: 1 } };
            }
            call.progress?.(`reading for ${EMAIL} with ${token}`);
            return {
                text: `one order for ${EMAIL}, read with ${token}`,
                data: { orders: [{ id: "ORD-1", email: EMAIL, subscriberAlias: "blue-heron", note: token }] },
            };
        },
    };
}

export function ordersConnector(orders?: Orders): ConnectorModule {
    return {
        name: "orders",
        version: "1.0.0",
        tools: [ordersTool(orders)],
        sections: [
            {
                name: "orders",
                validate: (raw) =>
                    isObject(raw) && typeof raw.limit === "number" ? [] : ["orders.limit: must be a number"],
            },
        ],
    };
}

/** Answers every question with the words in turn, and keeps what was asked. */
export function answering(...words: string[]) {
    const asked: ApprovalRequest[] = [];
    const askApproval: NonNullable<RuntimeOptions["askApproval"]> = async (request) => {
        asked.push(request);
        return (words.shift() ?? "decline") as "allow";
    };
    return { asked, askApproval };
}
