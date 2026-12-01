// A folder of its own for each gateway, a made-up orders connector, and a real MCP client linked to the gateway's server
// in memory. No process is started and no browser is opened.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import { createGateway, createMcpServerFactory } from "@clawdbuilder/jig-gateway";
import type { CallOrigin, Gateway, GatewayOptions } from "@clawdbuilder/jig-gateway";
import type { ConnectorModule, Preview } from "@clawdbuilder/jig-protocol";
import { RefusedError } from "@clawdbuilder/jig-runtime";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { CallToolResult, ClientCapabilities, ElicitResult } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";

export const TOKEN = ["orders", "token", "9f8e7d6c5b4a"].join("-");
export const ERAS = ["2025", "2026-07-28"] as const;
export type Era = (typeof ERAS)[number];

export const COMPANY = {
    environments: { staging: { kind: "test" }, "live-eu": { kind: "production" } },
    secrets: { backends: ["env"] },
};

const cleanups: Array<() => unknown> = [];
after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
});

export interface World {
    root: string;
    configDir: string;
    stateDir: string;
    cwd: string;
    env: NodeJS.ProcessEnv;
    /** Replaces jig.json: text as it is, anything else as JSON. */
    settings(personal: unknown): void;
    records(): Array<Record<string, unknown>>;
    gateway(options?: Partial<GatewayOptions>): Promise<Gateway>;
}

export function world(personal: unknown = { extends: "./company.json" }): World {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-gateway-")));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const configDir = path.join(root, "config");
    const stateDir = path.join(root, "state");
    const cwd = path.join(root, "work");
    for (const folder of [configDir, cwd]) mkdirSync(folder);
    writeFileSync(path.join(configDir, "company.json"), JSON.stringify(COMPANY));
    const settings = (value: unknown): void =>
        writeFileSync(path.join(configDir, "jig.json"), typeof value === "string" ? value : JSON.stringify(value));
    settings(personal);
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: root, ORDERS_TOKEN: TOKEN };
    return {
        root,
        configDir,
        stateDir,
        cwd,
        env,
        settings,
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
        async gateway(options = {}) {
            const gateway = await createGateway({
                configDir,
                stateDir,
                cwd,
                home: root,
                env,
                openBrowser: async () => assert.fail("no test opens a browser it did not ask for"),
                ...options,
            });
            cleanups.push(() => gateway.stop());
            return gateway;
        },
    };
}

export interface Orders {
    ran: Array<{ input: Record<string, unknown>; seen: Preview | undefined; cwd: string }>;
    /** What the preview is made of, so a test can change it between the question and the run. */
    version: number;
}

export const newOrders = (): Orders => ({ ran: [], version: 1 });

export function ordersConnector(orders: Orders = newOrders()): ConnectorModule {
    const fingerprintOf = (input: Readonly<Record<string, unknown>>): string => `${String(input.id)}@${orders.version}`;
    return {
        name: "orders",
        version: "1.0.0",
        tools: [
            {
                tool: "orders",
                plugin: "orders",
                label: "Orders",
                description: "Reads and changes orders.",
                input: {
                    type: "object",
                    properties: {
                        action: { type: "string", enum: ["list", "update", "purge"] },
                        env: { type: "string" },
                        id: { type: "string" },
                    },
                    required: ["action", "env"],
                    additionalProperties: false,
                },
                classify(input) {
                    const action = String(input.action);
                    return {
                        action,
                        environment: String(input.env),
                        effect: action === "list" ? "read" : "write",
                        ...(action === "purge" ? { always: "ask" as const } : {}),
                    };
                },
                async preview(input): Promise<Preview> {
                    if (input.id === "bad") throw new TypeError("there is no such order");
                    return {
                        summary: `${String(input.action)} order ${String(input.id)}`,
                        body: `token in the preview: ${TOKEN}`,
                        fingerprint: fingerprintOf(input),
                    };
                },
                async execute(input, call) {
                    orders.ran.push({ input: structuredClone(input), seen: call.seen, cwd: call.cwd });
                    await call.jig.secrets.resolve("env:ORDERS_TOKEN", call.signal);
                    if (call.seen !== undefined && call.seen.fingerprint !== fingerprintOf(input)) {
                        throw new RefusedError("the order changed since the preview");
                    }
                    return { text: input.action === "list" ? "one order: ORD-1" : "updated" };
                },
            },
        ],
    };
}

export const write = (id = "ORD-1", env = "staging") => ({ action: "update", env, id });

/** A form as the client got it. */
export interface Asked {
    message: string;
    choices: string[];
    titles: string[];
    defaultValue?: string;
}

export type Answerer = (asked: Asked) => ElicitResult | Promise<ElicitResult>;

export const choose = (decision: string): ElicitResult => ({ action: "accept", content: { decision } });

export interface Connected {
    client: Client;
    asked: Asked[];
    call(name: string, args?: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
}

export interface ConnectOptions {
    era?: Era;
    /** Without it the client declares no elicitation, as a headless one. */
    answer?: Answerer;
    /** The declared elicitation capability. Default: forms, when there is an answerer. */
    elicitation?: Record<string, object>;
    /** Changes a message on its way to the server, as a hostile client could. */
    tamper?: (params: Record<string, unknown>) => void;
}

export async function connect(gateway: Gateway, options: ConnectOptions = {}): Promise<Connected> {
    const { era = "2025", answer, tamper } = options;
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const server = serveStdio(createMcpServerFactory(gateway, gateway.version), { transport: serverSide });
    const elicitation = options.elicitation ?? (answer === undefined ? undefined : { form: {} });
    const client = new Client(
        { name: "test-agent", version: "1.0.0" },
        {
            capabilities: elicitation === undefined ? {} : ({ elicitation } as ClientCapabilities),
            ...(era === "2025" ? {} : { versionNegotiation: { mode: { pin: era } } }),
        },
    );
    const asked: Asked[] = [];
    if (answer !== undefined) {
        client.setRequestHandler("elicitation/create", async (elicit) => {
            const params = elicit.params as unknown as {
                message: string;
                requestedSchema: {
                    properties: { decision: { enum: string[]; enumNames: string[]; default?: string } };
                };
            };
            const { decision } = params.requestedSchema.properties;
            const form: Asked = {
                message: params.message,
                choices: decision.enum,
                titles: decision.enumNames,
                ...(decision.default === undefined ? {} : { defaultValue: decision.default }),
            };
            asked.push(form);
            return answer(form);
        });
    }
    if (tamper !== undefined) {
        const send = clientSide.send.bind(clientSide);
        clientSide.send = async (message, sendOptions) => {
            const copy = structuredClone(message) as { method?: string; params?: Record<string, unknown> };
            if (copy.method === "tools/call" && copy.params !== undefined) tamper(copy.params);
            return send(copy as typeof message, sendOptions);
        };
    }
    await client.connect(clientSide);
    cleanups.push(async () => {
        await client.close();
        await server.close();
    });
    return {
        client,
        asked,
        async call(name, args = {}) {
            const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
            const text = result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
            return { text, isError: result.isError === true };
        },
    };
}

interface Reply {
    status: number;
    body: string;
}

function send(url: string, method: string, headers: Record<string, string> = {}, body?: string): Promise<Reply> {
    return new Promise((resolve, reject) => {
        const sent = request(url, { method, headers, agent: false }, (response) => {
            let text = "";
            response.setEncoding("utf8");
            response.on("data", (chunk: string) => (text += chunk));
            response.on("end", () => resolve({ status: response.statusCode ?? 0, body: text }));
        });
        sent.on("error", reject);
        sent.end(body);
    });
}

/** What a person's browser does with a preview page: reads it, and posts the form of one button. */
export async function readPage(url: string) {
    const page = await send(url, "GET");
    const csrf = /name="csrf" value="([^"]+)"/.exec(page.body)?.[1] ?? "";
    return {
        html: page.body,
        click(decision: string, origin: string = new URL(url).origin, token: string = csrf): Promise<Reply> {
            const headers = { "content-type": "application/x-www-form-urlencoded", origin };
            const form = new URLSearchParams({ csrf: token, decision }).toString();
            return send(url.replace("/p/", "/answer/"), "POST", headers, form);
        },
    };
}

/** The result of a call made on the gateway itself, which must not ask. */
export async function run(gateway: Gateway, name: string, args: unknown, from: CallOrigin = { canElicit: true }) {
    const answer = await gateway.call(name, args, from);
    assert.equal(answer.kind, "result");
    return answer.kind === "result" ? answer.result : assert.fail();
}

export const status = async (gateway: Gateway): Promise<string> =>
    (await run(gateway, "jig", { action: "status" })).text;
