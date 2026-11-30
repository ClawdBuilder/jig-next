// The parts that reach outside: HTTP with a credential, a relay from the `transports` section, secrets and programs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { createRedactor } from "@clawdbuilder/jig-policy";
import { createSecrets, execGit, execRun, resolveProgram, SecretError } from "@clawdbuilder/jig-runtime";
import { TOKEN, world } from "./support.ts";

const root = mkdtempSync(path.join(tmpdir(), "jig-runtime-net-"));
after(() => rmSync(root, { recursive: true, force: true }));

async function serve(handle: (request: IncomingMessage, body: string, response: ServerResponse) => void) {
    const server = createServer((request, response) => {
        let body = "";
        request.on("data", (chunk: Buffer) => (body += chunk.toString()));
        request.on("end", () => handle(request, body, response));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    after(() => {
        server.close();
        server.closeAllConnections();
    });
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("http", () => {
    test("attaches the credential, takes it out of the reply and follows no redirect", async () => {
        const url = await serve((request, _body, response) => {
            response.writeHead(302, { location: "http://127.0.0.1:1/elsewhere" });
            response.end(`you sent ${request.headers.authorization}`);
        });
        const { api } = world().runtime();
        const reply = await api.http.request({
            system: "orders",
            method: "GET",
            url,
            auth: { bearer: "env:ORDERS_TOKEN" },
        });
        assert.equal(reply.status, 302);
        assert.equal(reply.headers.location, "http://127.0.0.1:1/elsewhere");
        assert.equal(reply.body, "you sent Bearer [redacted]");
    });

    test("runs a token command again after a 401, though the call had already read it", async () => {
        const made = world();
        const first = ["short", "lived", "token", "one"].join("-");
        const second = ["short", "lived", "token", "two"].join("-");
        made.env.SHORT_TOKEN = first;
        const sent: string[] = [];
        const url = await serve((request, _body, response) => {
            sent.push(String(request.headers.authorization));
            made.env.SHORT_TOKEN = second;
            response.writeHead(sent.length === 1 ? 401 : 200);
            response.end("done");
        });
        const signal = new AbortController().signal;
        const reply = await made.runtime().api.http.request(
            {
                system: "orders",
                method: "GET",
                url,
                auth: { oauth: { grant: "command", command: "env:SHORT_TOKEN" } },
            },
            signal,
        );
        assert.equal(reply.status, 200);
        assert.deepEqual(sent, [`Bearer ${first}`, `Bearer ${second}`]);
    });

    test("goes through a relay the transports section declares", async () => {
        const seen: Array<{ authorization: string; body: Record<string, unknown> }> = [];
        const url = await serve((request, body, response) => {
            const asked = JSON.parse(body) as Record<string, unknown>;
            seen.push({ authorization: String(request.headers.authorization), body: asked });
            response.end(
                JSON.stringify({
                    protocol: 1,
                    id: asked.id,
                    outcome: "response",
                    status: 200,
                    headers: {},
                    body: "via the relay",
                    truncated: false,
                }),
            );
        });
        const made = world({
            extends: "./company.json",
            transports: { office: { kind: "relay", url, token: "env:ORDERS_TOKEN" } },
        });
        const { api } = made.runtime();
        const reply = await api.http.request({
            system: "orders",
            method: "GET",
            url: "https://api.staging.example.com/orders",
            transport: "office",
        });
        assert.equal(reply.body, "via the relay");
        assert.equal(seen[0]?.authorization, `Bearer ${TOKEN}`);
        assert.equal(seen[0]?.body.service, "orders");

        // The same name from code and from the file: usable by neither, whichever came first.
        api.transports.register("office", { request: async () => ({ status: 200, headers: {}, body: "mine" }) });
        const request = { system: "orders", method: "GET", url: "https://api.staging.example.com/" } as const;
        await assert.rejects(api.http.request({ ...request, transport: "office" }), /same name/);
        assert.match(api.config.problems("transports").join(), /same name/);
    });
});

describe("secrets", () => {
    const config = () => ({ backends: ["env", "file"], disabledBackends: [], commands: {}, pass: {} });

    test("come from the environment given, are redacted, and are read once per signal", async () => {
        const redactor = createRedactor();
        const env: NodeJS.ProcessEnv = { NAME_OF_IT: TOKEN };
        const secrets = createSecrets({ config, env, redactor });
        const signal = new AbortController().signal;
        assert.equal(await secrets.resolve("env:NAME_OF_IT", signal), TOKEN);
        assert.equal(redactor.text(TOKEN), "[redacted]");
        env.NAME_OF_IT = "changed-since-then";
        assert.equal(await secrets.resolve("env:NAME_OF_IT", signal), TOKEN);
        assert.equal(await secrets.resolve("env:NAME_OF_IT", signal, { fresh: true }), "changed-since-then");
        assert.equal(await secrets.resolve("env:NAME_OF_IT"), "changed-since-then");
        await assert.rejects(secrets.resolve("env:PATH"), SecretError);
    });

    test("are refused from a backend that is off or a denied folder", async () => {
        const denied = path.join(root, "denied");
        mkdirSync(denied);
        writeFileSync(path.join(denied, "key"), "value\n");
        const secrets = createSecrets({ config, env: {}, redactor: createRedactor(), deniedDirs: () => [denied] });
        await assert.rejects(secrets.resolve("pass:work/token"), { code: "backend_disabled" });
        await assert.rejects(secrets.resolve(`file:${path.join(denied, "key")}`), { code: "invalid_ref" });
    });
});

describe("programs", () => {
    test("get only the allowed variables of the environment given", async () => {
        const env = { PATH: process.env.PATH, HOME: root, NOT_ALLOWED: "x" };
        const script = "process.stdout.write(JSON.stringify([process.env.HOME, process.env.NOT_ALLOWED ?? null]))";
        const result = await execRun(process.execPath, ["-e", script], { cwd: root }, { env });
        assert.deepEqual(JSON.parse(result.stdout), [root, null]);
    });

    test("are not taken from a folder the agent can write, and git is refused in an unsafe repository", async () => {
        const work = path.join(root, "work");
        mkdirSync(work);
        writeFileSync(path.join(work, "planted"), "#!/bin/sh\n");
        chmodSync(path.join(work, "planted"), 0o755);
        const env = { PATH: `${work}:${process.env.PATH}`, HOME: root };
        assert.throws(() => resolveProgram("planted", work, { env }), /folder the agent can write to/);
        assert.equal(spawnSync("git", ["init", "-q", work]).status, 0);
        spawnSync("git", ["-C", work, "config", "core.sshCommand", "run-me"]);
        await assert.rejects(execGit(work, ["status"], {}, { env }), /core\.sshcommand/i);
    });

    test("read no account token when nothing can redact it", async () => {
        const credential = { program: "gh", account: "someone", host: "github.com" } as const;
        await assert.rejects(execRun("gh", ["status"], { credential }, { env: {} }), /cannot redact/);
    });

    test("reads an account token when gh lives under HOME (e.g. ~/.local/bin) outside the workspace", async () => {
        const home = path.join(root, "home");
        const bin = path.join(home, ".local", "bin");
        const work = path.join(root, "repo");
        mkdirSync(bin, { recursive: true });
        mkdirSync(work, { recursive: true });
        writeFileSync(
            path.join(bin, "gh"),
            '#!/bin/sh\nif [ "$1" = "auth" ]; then echo "gho_fake_token_123"; else echo "token=$GH_TOKEN"; fi\n',
        );
        chmodSync(path.join(bin, "gh"), 0o755);
        const redacted: string[] = [];
        const credential = { program: "gh", account: "work", host: "github.com" } as const;
        const result = await execRun(
            "gh",
            ["pr", "list"],
            { cwd: work, credential },
            {
                cwd: work,
                env: { PATH: `${bin}:${process.env.PATH}`, HOME: home },
                registerCredential: (token) => redacted.push(token),
            },
        );
        assert.equal(result.code, 0);
        assert.equal(result.stdout.trim(), "token=gho_fake_token_123");
        assert.deepEqual(redacted, ["gho_fake_token_123"]);
    });
});
