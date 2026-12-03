// What the approvals tests share: a way to ask the workbench server as a local program would, a valid question and a
// state folder to keep its files in.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import type { WorkbenchAssertion, WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import { startUi } from "../src/index.ts";
import type { UiOptions, UiServer, UiSource } from "../src/index.ts";

export interface Reply {
    status: number;
    headers: IncomingHttpHeaders;
    body: string;
    json(): any;
}

export interface Ask {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: string;
}

export function ask(port: number, { method = "GET", path: target = "/", headers = {}, body }: Ask): Promise<Reply> {
    return new Promise((resolve, reject) => {
        const req = httpRequest(
            { host: "127.0.0.1", port, method, path: target, headers: { host: `localhost:${port}`, ...headers } },
            (res) => {
                let text = "";
                res.setEncoding("utf8");
                res.on("data", (chunk: string) => {
                    text += chunk;
                });
                res.on("end", () =>
                    resolve({
                        status: res.statusCode ?? 0,
                        headers: res.headers,
                        body: text,
                        json: () => JSON.parse(text),
                    }),
                );
            },
        );
        req.on("error", reject);
        if (body !== undefined) req.write(body);
        req.end();
    });
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** Swaps the server's boot address for a session token, the way the page does. */
export async function sessionOf(server: UiServer): Promise<string> {
    const boot = /#t=([A-Za-z0-9_-]{43})$/.exec(server.url)?.[1];
    assert.ok(boot, server.url);
    const reply = await ask(server.port, {
        method: "POST",
        path: "/api/session",
        headers: { origin: server.origin, "content-type": "application/json" },
        body: JSON.stringify({ token: boot }),
    });
    assert.equal(reply.status, 200, reply.body);
    return reply.json().token;
}

export async function until(check: () => boolean, what: string, ms = 3000): Promise<void> {
    const end = Date.now() + ms;
    while (!check()) {
        if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

/** Opens the live stream and gathers what it says. */
export function stream(port: number, token: string) {
    let text = "";
    let response: IncomingMessage | undefined;
    const req = httpRequest(
        { host: "127.0.0.1", port, path: "/api/events", headers: { host: `localhost:${port}`, ...bearer(token) } },
        (res) => {
            response = res;
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => {
                text += chunk;
            });
        },
    );
    req.on("error", () => undefined);
    req.end();
    return { text: () => text, status: () => response?.statusCode, stop: () => req.destroy() };
}

/** A source that is never asked anything: the approvals do not use it. */
export const idleSource: UiSource = {
    revision: () => ({ tickets: "t", trace: "r", status: "s" }),
} as unknown as UiSource;

const folders: string[] = [];
after(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A new state folder, private as the real one is. */
export function stateFolder(): string {
    const folder = mkdtempSync(path.join(tmpdir(), "jig-ui-approvals-"));
    chmodSync(folder, 0o700);
    folders.push(folder);
    return folder;
}

const servers: UiServer[] = [];
after(async () => {
    for (const server of servers.splice(0)) await server.close();
});

export async function startedWith(options: Partial<UiOptions> & { stateDir?: string } = {}) {
    const { stateDir, ...rest } = options;
    const server = await startUi({
        source: idleSource,
        pollMs: 25,
        ...rest,
        ...(stateDir === undefined ? {} : { approvals: { stateDir } }),
    });
    servers.push(server);
    return { server, port: server.port, origin: server.origin, token: await sessionOf(server) };
}

export const b64 = (bytes: string | Buffer | number): string =>
    (typeof bytes === "number" ? randomBytes(bytes) : Buffer.from(bytes)).toString("base64url");

/** The five fields of an assertion, shaped as the browser's answer is (not a real signature: the gateway checks those). */
export function assertionOf(patch: Partial<WorkbenchAssertion> = {}): WorkbenchAssertion {
    return {
        credentialId: b64("credential"),
        clientDataJSON: b64('{"type":"webauthn.get"}'),
        authenticatorData: b64(37),
        signature: b64(70),
        ...patch,
    };
}

/** A question a gateway could have written, waiting for the workbench at `origin`. */
export function questionFor(origin: string, patch: Partial<WorkbenchQuestion> = {}): WorkbenchQuestion {
    return {
        version: 1,
        id: randomUUID(),
        gatewayPid: process.pid,
        agent: "claude-code",
        cwd: "/work/orders-api",
        tool: "git-forge",
        action: "pr create",
        environment: "staging",
        header: "Open a pull request in orders-api",
        summary: "Opens acme/orders-api#12 from feat/retry into main.",
        body: "Adds a retry to the orders client.",
        format: "markdown",
        askedAt: new Date(Date.now() - 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        choices: ["allow", "allow-session", "decline"],
        passkey: {
            rpId: "localhost",
            origin,
            credentialIds: [b64(16)],
            challenges: { allow: b64(32), "allow-session": b64(32) },
        },
        ...patch,
    };
}

/** Writes a question where a gateway would, private and whole. Returns its path. */
export function putQuestion(
    stateDir: string,
    question: unknown,
    id: string = (question as WorkbenchQuestion).id,
): string {
    const dir = path.join(stateDir, "approvals", "questions");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${id}.json`);
    writeFileSync(file, JSON.stringify(question), { mode: 0o600 });
    chmodSync(file, 0o600);
    return file;
}

/** Writes the passkey registry the way the review connector does, with one confirmed key and one that is not. */
export function putPasskeys(stateDir: string, entries: unknown[]): string {
    const dir = path.join(stateDir, "review");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, "passkeys.json");
    writeFileSync(file, JSON.stringify({ version: 1, passkeys: entries }), { mode: 0o600 });
    chmodSync(file, 0o600);
    return file;
}
