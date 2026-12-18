// Host LLM auth proxy tests: AWS SigV4 known vectors, host credential resolution, live proxy auth injection/re-signing,
// allow-lists, body cap, streaming pass-through, Unix socket mode and absence of secret leaks.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import {
    canonicalQueryString,
    canonicalUriEncode,
    defaultLlmOrigin,
    LLM_PROVIDER_IDS,
    llmSandboxEnvFor,
    resolveHostAwsCredentials,
    sha256Hex,
    signAwsV4,
    startLlmProxy,
} from "../src/llm-proxy.ts";
import type { RunningLlmProxy } from "../src/llm-proxy.ts";

const temps: string[] = [];
after(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface CapturedRequest {
    readonly method: string;
    readonly url: string;
    readonly headers: http.IncomingHttpHeaders;
    readonly body: Buffer;
}

async function startUpstream(
    handler: (req: http.IncomingMessage, res: http.ServerResponse, body: Buffer) => void,
): Promise<{ url: string; requests: CapturedRequest[]; close(): Promise<void> }> {
    const requests: CapturedRequest[] = [];
    const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
            const body = Buffer.concat(chunks);
            requests.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
            handler(req, res, body);
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address() as net.AddressInfo;
    return {
        url: `http://127.0.0.1:${address.port}`,
        requests,
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

interface ClientResponse {
    readonly status: number;
    readonly headers: http.IncomingHttpHeaders;
    readonly body: Buffer;
}

function clientRequest(
    proxy: RunningLlmProxy,
    options: { method?: string; path?: string; headers?: Record<string, string>; body?: string | Buffer },
): Promise<ClientResponse> {
    return new Promise((resolve, reject) => {
        const headers: Record<string, string> = { ...(options.headers ?? {}) };
        const body =
            options.body === undefined
                ? undefined
                : Buffer.isBuffer(options.body)
                  ? options.body
                  : Buffer.from(options.body);
        if (
            body !== undefined &&
            headers["content-length"] === undefined &&
            headers["transfer-encoding"] === undefined
        ) {
            headers["content-length"] = String(body.length);
        }
        const requestOptions: http.RequestOptions = {
            method: options.method ?? "POST",
            path: options.path ?? "/",
            headers,
            ...(proxy.port === undefined ? { socketPath: proxy.socketPath } : { host: "127.0.0.1", port: proxy.port }),
        };
        const req = http.request(requestOptions, (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.on("end", () =>
                resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
            );
        });
        req.on("error", reject);
        req.end(body);
    });
}

function rawTcp(port: number, text: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const socket = net.connect({ host: "127.0.0.1", port }, () => socket.write(text));
        let data = "";
        socket.on("data", (chunk: Buffer) => {
            data += chunk.toString("utf8");
        });
        socket.on("end", () => resolve(data));
        socket.on("error", reject);
    });
}

function tempDir(prefix: string): string {
    const dir = mkdtempSync(path.join(tmpdir(), prefix));
    temps.push(dir);
    return dir;
}

const VECTOR = {
    region: "us-east-1",
    service: "service",
    accessKeyId: "AKIDEXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
    date: new Date("2015-08-30T12:36:00Z"),
};

describe("SigV4 signer", () => {
    test("passes official AWS SigV4 test suite vectors", () => {
        const vanilla = signAwsV4({
            ...VECTOR,
            method: "GET",
            path: "/",
            host: "example.amazonaws.com",
        });
        assert.equal(
            vanilla.canonicalRequest,
            "GET\n/\n\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\n" +
                "host;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        );
        assert.equal(
            vanilla.authorization,
            "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, " +
                "SignedHeaders=host;x-amz-date, " +
                "Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
        );
        assert.equal(vanilla["x-amz-date"], "20150830T123600Z");
        assert.equal(vanilla["x-amz-content-sha256"], sha256Hex(""));

        const queryOrder = signAwsV4({
            ...VECTOR,
            method: "GET",
            path: "/",
            query: "Param2=value2&Param1=value1",
            host: "example.amazonaws.com",
        });
        assert.equal(queryOrder.canonicalRequest.split("\n")[2], "Param1=value1&Param2=value2");
        assert.match(
            queryOrder.authorization,
            /Signature=b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500$/,
        );

        const postQuery = signAwsV4({
            ...VECTOR,
            method: "POST",
            path: "/?Param1=value1",
            host: "example.amazonaws.com",
        });
        assert.match(
            postQuery.authorization,
            /Signature=28038455d6de14eafc1f9222cf5aa6f1a96197d7deb8263271d420d138af7f11$/,
        );

        const headerCase = signAwsV4({
            ...VECTOR,
            method: "POST",
            path: "/",
            headers: { "My-Header1": "VALUE1" },
            host: "example.amazonaws.com",
        });
        assert.match(headerCase.authorization, /SignedHeaders=host;my-header1;x-amz-date,/);
        assert.match(
            headerCase.authorization,
            /Signature=cdbc9802e29d2942e5e10b5bccfdd67c5f22c7c4e8ae67b53629efa58b974b7d$/,
        );

        assert.equal(canonicalQueryString("b=2&a=2&a=1&x=a%20b"), "a=1&a=2&b=2&x=a%20b");
    });

    test("double-encodes the Bedrock model colon path and signs session tokens/content hash", () => {
        const modelPath = "/model/anthropic.claude-sonnet-4-5-20250929-v1%3A0/invoke-with-response-stream";
        assert.equal(
            canonicalUriEncode(modelPath),
            "/model/anthropic.claude-sonnet-4-5-20250929-v1%253A0/invoke-with-response-stream",
        );
        const body = '{"anthropic_version":"bedrock-2023-05-31"}';
        const signed = signAwsV4({
            method: "POST",
            path: modelPath,
            headers: { "content-type": "application/json", "x-amz-content-sha256": sha256Hex(body) },
            body,
            region: "us-east-1",
            service: "bedrock",
            accessKeyId: "AKIDEXAMPLE",
            secretAccessKey: VECTOR.secretAccessKey,
            sessionToken: "test-session-token",
            host: "bedrock-runtime.us-east-1.amazonaws.com",
            date: VECTOR.date,
        });
        assert.equal(signed.canonicalRequest.split("\n")[1], canonicalUriEncode(modelPath));
        assert.equal(signed["x-amz-security-token"], "test-session-token");
        assert.equal(signed["x-amz-content-sha256"], sha256Hex(body));
        assert.match(signed.signedHeaders, /x-amz-content-sha256/);
        assert.match(signed.signedHeaders, /x-amz-security-token/);
        assert.match(signed.authorization, /Credential=AKIDEXAMPLE\/20150830\/us-east-1\/bedrock\/aws4_request/);
    });
});

describe("host AWS credential loader", () => {
    test("prefers complete host env credentials and reads region from env or shared profile", () => {
        const root = tempDir("jig-aws-env-");
        mkdirSync(path.join(root, ".aws"));
        writeFileSync(path.join(root, ".aws", "config"), "[profile team]\nregion = ap-southeast-2\n");
        writeFileSync(
            path.join(root, ".aws", "credentials"),
            "[team]\naws_access_key_id = file-access-key\naws_secret_access_key = file-secret-key\n",
        );
        const fromEnv = resolveHostAwsCredentials({
            env: {
                HOME: root,
                AWS_ACCESS_KEY_ID: "env-access-key",
                AWS_SECRET_ACCESS_KEY: "env-secret-key",
                AWS_SESSION_TOKEN: "env-session-token",
                AWS_REGION: "us-west-2",
            },
        });
        assert.deepEqual(fromEnv, {
            accessKeyId: "env-access-key",
            secretAccessKey: "env-secret-key",
            sessionToken: "env-session-token",
            region: "us-west-2",
        });
        const incompleteEnv = resolveHostAwsCredentials({
            env: { HOME: root, AWS_PROFILE: "team", AWS_ACCESS_KEY_ID: "only-access" },
        });
        assert.deepEqual(incompleteEnv, {
            accessKeyId: "file-access-key",
            secretAccessKey: "file-secret-key",
            region: "ap-southeast-2",
        });
    });

    test("reads shared credentials/config files honoring AWS_PROFILE, AWS_DEFAULT_PROFILE and file overrides", () => {
        const root = tempDir("jig-aws-files-");
        const credentialsFile = path.join(root, "custom-credentials");
        const configFile = path.join(root, "custom-config");
        writeFileSync(
            credentialsFile,
            "[default]\naws_access_key_id = default-key\naws_secret_access_key = default-secret\n" +
                "[work]\naws_access_key_id = work-key\naws_secret_access_key = work-secret\naws_session_token = work-token\n",
        );
        writeFileSync(
            configFile,
            "[default]\nregion = eu-west-1\n" +
                "[profile work]\nregion = eu-central-1\naws_access_key_id = config-key\naws_secret_access_key = config-secret\n",
        );
        const baseEnv = {
            HOME: root,
            AWS_SHARED_CREDENTIALS_FILE: credentialsFile,
            AWS_CONFIG_FILE: configFile,
        };
        assert.deepEqual(resolveHostAwsCredentials({ env: baseEnv }), {
            accessKeyId: "default-key",
            secretAccessKey: "default-secret",
            region: "eu-west-1",
        });
        assert.deepEqual(resolveHostAwsCredentials({ env: { ...baseEnv, AWS_PROFILE: "work" } }), {
            accessKeyId: "work-key",
            secretAccessKey: "work-secret",
            sessionToken: "work-token",
            region: "eu-central-1",
        });
        assert.deepEqual(resolveHostAwsCredentials({ env: { ...baseEnv, AWS_DEFAULT_PROFILE: "work" } }), {
            accessKeyId: "work-key",
            secretAccessKey: "work-secret",
            sessionToken: "work-token",
            region: "eu-central-1",
        });
    });

    test("refuses credential_process by default and runs it only when explicitly opted in without leaking output", () => {
        const root = tempDir("jig-aws-process-");
        const marker = path.join(root, "ran");
        const script = path.join(root, "cred-process.sh");
        writeFileSync(
            script,
            `#!/bin/sh\n: > '${marker.replaceAll("'", "'\\''")}'\n` +
                `printf '%s\\n' '{"Version":1,"AccessKeyId":"proc-access","SecretAccessKey":"proc-secret","SessionToken":"proc-token","Expiration":"2030-01-01T00:00:00Z"}'\n`,
            { mode: 0o700 },
        );
        chmodSync(script, 0o700);
        const configFile = path.join(root, "config");
        const credentialsFile = path.join(root, "credentials");
        writeFileSync(
            configFile,
            `[profile proc]\ncredential_process = /bin/sh '${script.replaceAll("'", "'\\''")}'\n`,
        );
        const env = {
            HOME: root,
            AWS_PROFILE: "proc",
            AWS_CONFIG_FILE: configFile,
            AWS_SHARED_CREDENTIALS_FILE: credentialsFile,
        };

        assert.throws(() => resolveHostAwsCredentials({ env }), /credential_process.*disabled by default.*opt in/i);
        assert.equal(existsSync(marker), false, "credential_process must not run without opt-in");

        assert.deepEqual(resolveHostAwsCredentials({ env, allowCredentialProcess: true }), {
            accessKeyId: "proc-access",
            secretAccessKey: "proc-secret",
            sessionToken: "proc-token",
            expiration: "2030-01-01T00:00:00Z",
        });
        assert.equal(existsSync(marker), true);

        const badScript = path.join(root, "bad-process.sh");
        writeFileSync(badScript, "#!/bin/sh\nprintf '%s\\n' 'not-json-super-secret-output'\n", { mode: 0o700 });
        writeFileSync(configFile, `[profile proc]\ncredential_process = /bin/sh '${badScript}'\n`);
        assert.throws(
            () => resolveHostAwsCredentials({ env, allowCredentialProcess: true }),
            (error: unknown) => {
                assert.ok(error instanceof Error);
                assert.match(error.message, /credential_process.*invalid JSON/i);
                assert.ok(!error.message.includes("super-secret-output"));
                return true;
            },
        );
    });
});

describe("LLM provider registry and env", () => {
    test("maps clean dummy env vars per provider and validates origins/regions", () => {
        assert.deepEqual(
            [...LLM_PROVIDER_IDS],
            ["anthropic", "openai", "deepseek", "openrouter", "opencode-go", "gemini", "bedrock"],
        );
        assert.deepEqual(llmSandboxEnvFor("anthropic", "http://127.0.0.1:1", "dummy"), {
            ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
            ANTHROPIC_API_KEY: "dummy",
        });
        assert.deepEqual(llmSandboxEnvFor("openai", "http://127.0.0.1:1", "dummy"), {
            OPENAI_BASE_URL: "http://127.0.0.1:1/v1",
            OPENAI_API_KEY: "dummy",
        });
        assert.deepEqual(llmSandboxEnvFor("deepseek", "http://127.0.0.1:1", "dummy"), {
            DEEPSEEK_BASE_URL: "http://127.0.0.1:1",
            DEEPSEEK_API_KEY: "dummy",
            OPENAI_BASE_URL: "http://127.0.0.1:1/v1",
            OPENAI_API_KEY: "dummy",
        });
        assert.deepEqual(llmSandboxEnvFor("openrouter", "http://127.0.0.1:1", "dummy"), {
            OPENROUTER_BASE_URL: "http://127.0.0.1:1/api/v1",
            OPENROUTER_API_KEY: "dummy",
        });
        assert.deepEqual(llmSandboxEnvFor("opencode-go", "http://127.0.0.1:1", "dummy"), {
            OPENCODE_GO_BASE_URL: "http://127.0.0.1:1",
            OPENCODE_GO_API_KEY: "dummy",
        });
        assert.deepEqual(llmSandboxEnvFor("gemini", "http://127.0.0.1:1", "dummy"), {
            GEMINI_BASE_URL: "http://127.0.0.1:1",
            GEMINI_API_KEY: "dummy",
        });
        assert.deepEqual(
            llmSandboxEnvFor("bedrock", "http://127.0.0.1:1", "AKIAJIGDUMMY12345678", {
                region: "us-east-1",
                dummyAccessKeyId: "AKIAJIGDUMMY12345678",
                dummySecretAccessKey: "dummy-secret",
            }),
            {
                CLAUDE_CODE_USE_BEDROCK: "1",
                AWS_REGION: "us-east-1",
                AWS_DEFAULT_REGION: "us-east-1",
                AWS_ACCESS_KEY_ID: "AKIAJIGDUMMY12345678",
                AWS_SECRET_ACCESS_KEY: "dummy-secret",
                ANTHROPIC_BEDROCK_BASE_URL: "http://127.0.0.1:1",
            },
        );
        assert.equal(defaultLlmOrigin("anthropic"), "https://api.anthropic.com");
        assert.equal(defaultLlmOrigin("bedrock", "us-east-1"), "https://bedrock-runtime.us-east-1.amazonaws.com");
        assert.throws(() => defaultLlmOrigin("bedrock", "not-a-region"), /region/i);
        assert.throws(() => llmSandboxEnvFor("bedrock", "http://127.0.0.1:1", "x", { region: "bad" }), /region/i);
    });
});

describe("host LLM auth proxy", () => {
    test("Anthropic strips caller auth, validates the dummy key in constant time and injects the real key", async () => {
        const upstream = await startUpstream((_req, res) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end('{"ok":true}');
        });
        const proxy = await startLlmProxy({
            provider: "anthropic",
            credential: "real-anthropic-secret",
            upstreamUrl: upstream.url,
            allowInsecureLoopback: true,
            listen: "tcp",
        });
        try {
            assert.ok(!JSON.stringify(proxy.env).includes("real-anthropic-secret"));
            const wrong = await clientRequest(proxy, {
                path: "/v1/messages",
                headers: { "x-api-key": "wrong-key" },
                body: "{}",
            });
            assert.equal(wrong.status, 401);
            assert.ok(!wrong.body.toString().includes("wrong-key"));
            assert.equal(upstream.requests.length, 0);

            const body = JSON.stringify({ model: "claude-test", messages: [] });
            const ok = await clientRequest(proxy, {
                path: "/v1/messages",
                headers: {
                    "x-api-key": proxy.dummyCredential,
                    authorization: "Bearer caller-token",
                    "x-custom": "kept",
                    "content-type": "application/json",
                },
                body,
            });
            assert.equal(ok.status, 200);
            assert.equal(ok.body.toString(), '{"ok":true}');
            const seen = upstream.requests[0];
            assert.ok(seen);
            assert.equal(seen.headers["x-api-key"], "real-anthropic-secret");
            assert.equal(seen.headers.authorization, undefined);
            assert.equal(seen.headers["x-custom"], "kept");
            assert.equal(seen.body.toString(), body);
            assert.ok(!JSON.stringify(seen.headers).includes("caller-token"));
        } finally {
            await proxy.close();
            await proxy.close();
            await upstream.close();
        }
    });

    test("OpenAI injects Bearer auth and Gemini strips ?key= before forwarding", async () => {
        const upstream = await startUpstream((_req, res) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end("{}");
        });
        const openai = await startLlmProxy({
            provider: "openai",
            credential: "real-openai-secret",
            upstreamUrl: upstream.url,
            allowInsecureLoopback: true,
            listen: "tcp",
        });
        const gemini = await startLlmProxy({
            provider: "gemini",
            credential: "real-gemini-secret",
            upstreamUrl: upstream.url,
            allowInsecureLoopback: true,
            listen: "tcp",
        });
        try {
            const res = await clientRequest(openai, {
                path: "/v1/responses",
                headers: { authorization: `Bearer ${openai.dummyCredential}`, "x-api-key": "caller" },
                body: '{"model":"test"}',
            });
            assert.equal(res.status, 200);
            const seen = upstream.requests[0];
            assert.ok(seen);
            assert.equal(seen.headers.authorization, "Bearer real-openai-secret");
            assert.equal(seen.headers["x-api-key"], undefined);

            const wrongQuery = await clientRequest(gemini, {
                method: "POST",
                path: "/v1beta/models/gemini-2.5-pro:generateContent?alt=sse&key=wrong",
                body: "{}",
            });
            assert.equal(wrongQuery.status, 401);
            assert.equal(upstream.requests.length, 1);

            const gem = await clientRequest(gemini, {
                method: "POST",
                path: `/v1beta/models/gemini-2.5-pro:generateContent?alt=sse&key=${gemini.dummyCredential}`,
                body: "{}",
            });
            assert.equal(gem.status, 200);
            const gemSeen = upstream.requests[1];
            assert.ok(gemSeen);
            assert.equal(gemSeen.url, "/v1beta/models/gemini-2.5-pro:generateContent?alt=sse");
            assert.equal(gemSeen.headers["x-goog-api-key"], "real-gemini-secret");
            assert.equal(gemSeen.headers.authorization, undefined);
        } finally {
            await openai.close();
            await gemini.close();
            await upstream.close();
        }
    });

    test("Bedrock validates dummy access key, re-signs SigV4 with host credentials and relays event-stream bytes", async () => {
        const chunks = [Buffer.from("event: one\n\n"), Buffer.from("event: two\n\n")];
        const upstream = await startUpstream((_req, res) => {
            res.writeHead(200, { "content-type": "application/vnd.amazon.eventstream" });
            res.write(chunks[0]!);
            res.end(chunks[1]!);
        });
        const awsCredentials = {
            accessKeyId: "AKIATESTHOST00000001",
            secretAccessKey: "test-host-secret-key",
            sessionToken: "test-host-session-token",
        };
        const proxy = await startLlmProxy({
            provider: "bedrock",
            region: "us-east-1",
            awsCredentials,
            upstreamUrl: upstream.url,
            allowInsecureLoopback: true,
            listen: "tcp",
        });
        try {
            const dummyAccess = proxy.dummyAccessKeyId as string;
            assert.match(dummyAccess, /^AKIAJIGDUMMY[0-9A-F]{8}$/);
            assert.ok(!JSON.stringify(proxy.env).includes("test-host-secret-key"));
            assert.ok(!JSON.stringify(proxy.env).includes("test-host-session-token"));
            const modelPath = "/model/anthropic.claude-sonnet-4-5-20250929-v1%3A0/invoke-with-response-stream";
            const wrong = await clientRequest(proxy, {
                path: modelPath,
                headers: {
                    authorization:
                        "AWS4-HMAC-SHA256 Credential=AKIAJIGDUMMY00000000/20260101/us-east-1/bedrock/aws4_request, SignedHeaders=host, Signature=deadbeef",
                },
                body: "{}",
            });
            assert.equal(wrong.status, 401);
            assert.equal(upstream.requests.length, 0);

            const body = JSON.stringify({ anthropic_version: "bedrock-2023-05-31", messages: [] });
            const res = await clientRequest(proxy, {
                path: modelPath,
                headers: {
                    "content-type": "application/json",
                    authorization: `AWS4-HMAC-SHA256 Credential=${dummyAccess}/20260101/us-east-1/bedrock/aws4_request, SignedHeaders=host;x-amz-date, Signature=dummy`,
                    "x-amz-date": "20260101T000000Z",
                    "x-amz-security-token": "caller-token",
                    "x-amz-content-sha256": "caller-sha",
                },
                body,
            });
            assert.equal(res.status, 200);
            assert.equal(res.headers["content-type"], "application/vnd.amazon.eventstream");
            assert.deepEqual(res.body, Buffer.concat(chunks));
            const seen = upstream.requests[0];
            assert.ok(seen);
            assert.equal(seen.url, modelPath);
            assert.equal(seen.body.toString(), body);
            assert.equal(seen.headers["x-amz-security-token"], awsCredentials.sessionToken);
            assert.equal(seen.headers["x-amz-content-sha256"], sha256Hex(body));
            assert.equal(seen.headers["x-api-key"], undefined);
            assert.ok(!JSON.stringify(seen.headers).includes("caller-token"));
            const authorization = String(seen.headers.authorization ?? "");
            assert.match(
                authorization,
                /^AWS4-HMAC-SHA256 Credential=AKIATESTHOST00000001\/\d{8}\/us-east-1\/bedrock\/aws4_request,/,
            );
            const match = /SignedHeaders=([^,]+), Signature=([0-9a-f]{64})/.exec(authorization);
            assert.ok(match);
            const signedNames = (match[1] ?? "").split(";");
            assert.ok(signedNames.includes("x-amz-security-token"));
            assert.ok(signedNames.includes("x-amz-content-sha256"));
            const canonicalHeaders = signedNames
                .map(
                    (name) =>
                        `${name}:${String(seen.headers[name] ?? "")
                            .trim()
                            .replace(/\s+/g, " ")}\n`,
                )
                .join("");
            const amzDate = String(seen.headers["x-amz-date"] ?? "");
            const scope = `${amzDate.slice(0, 8)}/us-east-1/bedrock/aws4_request`;
            const canonicalRequest = [
                "POST",
                "/model/anthropic.claude-sonnet-4-5-20250929-v1%253A0/invoke-with-response-stream",
                "",
                canonicalHeaders,
                signedNames.join(";"),
                sha256Hex(body),
            ].join("\n");
            const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
            const hmac = (key: string | Buffer, data: string): Buffer =>
                createHmac("sha256", key).update(data).digest();
            const signingKey = hmac(
                hmac(hmac(hmac(`AWS4${awsCredentials.secretAccessKey}`, amzDate.slice(0, 8)), "us-east-1"), "bedrock"),
                "aws4_request",
            );
            const expectedSignature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
            assert.equal(match[2], expectedSignature);
        } finally {
            await proxy.close();
            await upstream.close();
        }
    });

    test("rejects disallowed paths, traversal, absolute-form targets, CONNECT and unlisted models", async () => {
        const upstream = await startUpstream((_req, res) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end("{}");
        });
        const anthropic = await startLlmProxy({
            provider: "anthropic",
            credential: "real-key",
            upstreamUrl: upstream.url,
            allowInsecureLoopback: true,
            allowedModels: ["claude-allowed*"],
            listen: "tcp",
        });
        const bedrock = await startLlmProxy({
            provider: "bedrock",
            region: "us-east-1",
            awsCredentials: { accessKeyId: "AKIATEST000000000001", secretAccessKey: "test-secret" },
            upstreamUrl: upstream.url,
            allowInsecureLoopback: true,
            allowedModels: ["anthropic.claude-sonnet-4-5-*"],
            listen: "tcp",
        });
        try {
            assert.ok(anthropic.port !== undefined);
            const auth = { "x-api-key": anthropic.dummyCredential };
            for (const pathValue of ["/v1/files", "/v1/messages/../files", "/model/../etc"]) {
                const res = await clientRequest(anthropic, {
                    path: pathValue,
                    headers: auth,
                    body: '{"model":"claude-allowed-1"}',
                });
                assert.equal(res.status, 403, pathValue);
            }
            const absolute = await clientRequest(anthropic, {
                path: "http://example.com/v1/messages",
                headers: auth,
                body: '{"model":"claude-allowed-1"}',
            });
            assert.equal(absolute.status, 403);
            const connectReply = await rawTcp(
                anthropic.port as number,
                "CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n",
            );
            assert.match(connectReply, /^HTTP\/1\.1 403 /);
            const method = await clientRequest(anthropic, {
                method: "DELETE",
                path: "/v1/messages",
                headers: auth,
                body: "{}",
            });
            assert.equal(method.status, 405);

            const blockedModel = await clientRequest(anthropic, {
                path: "/v1/messages",
                headers: auth,
                body: '{"model":"claude-blocked"}',
            });
            assert.equal(blockedModel.status, 403);
            assert.equal(upstream.requests.length, 0);
            const allowedModel = await clientRequest(anthropic, {
                path: "/v1/messages",
                headers: auth,
                body: '{"model":"claude-allowed-2"}',
            });
            assert.equal(allowedModel.status, 200);
            assert.equal(upstream.requests.length, 1);

            const bedrockAuth = {
                authorization: `AWS4-HMAC-SHA256 Credential=${bedrock.dummyAccessKeyId}/20260101/us-east-1/bedrock/aws4_request, SignedHeaders=host, Signature=dummy`,
            };
            for (const pathValue of ["/foundation-models", "/model/../etc/invoke", "/model/foo%2Fbar/invoke"]) {
                const res = await clientRequest(bedrock, { path: pathValue, headers: bedrockAuth, body: "{}" });
                assert.equal(res.status, 403, pathValue);
            }
            const blockedBedrock = await clientRequest(bedrock, {
                path: "/model/anthropic.claude-opus-4-1-v1%3A0/invoke",
                headers: bedrockAuth,
                body: "{}",
            });
            assert.equal(blockedBedrock.status, 403);
            assert.equal(upstream.requests.length, 1);
            const allowedBedrock = await clientRequest(bedrock, {
                path: "/model/anthropic.claude-sonnet-4-5-20250929-v1%3A0/invoke",
                headers: bedrockAuth,
                body: "{}",
            });
            assert.equal(allowedBedrock.status, 200);
        } finally {
            await anthropic.close();
            await bedrock.close();
            await upstream.close();
        }
    });

    test("caps request body size, hides upstream failures and serves Unix sockets with private permissions", async () => {
        const upstream = await startUpstream((_req, res) => {
            res.writeHead(200, { "content-type": "text/plain" });
            res.end("ok");
        });
        const cap = await startLlmProxy({
            provider: "anthropic",
            credential: "real-secret-should-not-leak",
            upstreamUrl: upstream.url,
            allowInsecureLoopback: true,
            maxBodyBytes: 64,
            listen: "unix",
        });
        try {
            assert.ok(cap.socketPath);
            assert.equal(statSync(cap.socketPath).mode & 0o777, 0o600);
            assert.equal(statSync(path.dirname(cap.socketPath)).mode & 0o777, 0o700);
            const tooBig = await clientRequest(cap, {
                path: "/v1/messages",
                headers: { "x-api-key": cap.dummyCredential, "content-type": "application/json" },
                body: Buffer.alloc(128, 0x61),
            });
            assert.equal(tooBig.status, 413);
            assert.ok(!tooBig.body.toString().includes("real-secret-should-not-leak"));
            const declaredTooBig = await clientRequest(cap, {
                path: "/v1/messages",
                headers: { "x-api-key": cap.dummyCredential, "content-length": "1000" },
                body: undefined,
            });
            assert.equal(declaredTooBig.status, 413);
            const ok = await clientRequest(cap, {
                path: "/v1/messages",
                headers: { "x-api-key": cap.dummyCredential },
                body: "{}",
            });
            assert.equal(ok.status, 200);
            assert.equal(ok.body.toString(), "ok");
            await upstream.close();

            const failed = await clientRequest(cap, {
                path: "/v1/messages",
                headers: { "x-api-key": cap.dummyCredential },
                body: "{}",
            });
            assert.equal(failed.status, 502);
            assert.ok(!failed.body.toString().includes("real-secret-should-not-leak"));
            const forbidden = await clientRequest(cap, {
                path: "/v1/files",
                headers: { "x-api-key": cap.dummyCredential },
                body: "{}",
            });
            assert.equal(forbidden.status, 403);
            assert.ok(!forbidden.body.toString().includes("real-secret-should-not-leak"));
            const socketPath = cap.socketPath;
            await cap.close();
            assert.equal(existsSync(socketPath), false);
        } finally {
            await cap.close().catch(() => undefined);
        }
        await assert.rejects(
            () =>
                startLlmProxy({
                    provider: "anthropic",
                    credential: "secret-not-leaked",
                    upstreamUrl: "http://127.0.0.1:9",
                    listen: "tcp",
                }),
            /allowInsecureLoopback/,
        );
        await assert.rejects(
            () =>
                startLlmProxy({
                    provider: "bedrock",
                    region: "bad-region",
                    awsCredentials: { accessKeyId: "AKIATEST000000000001", secretAccessKey: "secret-not-leaked" },
                    listen: "tcp",
                }),
            /region/i,
        );
    });

    test("applies the stage model gate on every request before upstream, and refuses with a JSON error", async () => {
        const upstream = await startUpstream((_req, res) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end("{}");
        });
        const seen: Array<string | undefined> = [];
        let refusal: string | undefined = "Jig: stage build allows claude-sonnet-*";
        const proxy = await startLlmProxy({
            provider: "anthropic",
            credential: "real-key",
            upstreamUrl: upstream.url,
            allowInsecureLoopback: true,
            modelGate: (model) => {
                seen.push(model);
                return refusal;
            },
            listen: "tcp",
        });
        try {
            const auth = { "x-api-key": proxy.dummyCredential };
            const refused = await clientRequest(proxy, {
                path: "/v1/messages",
                headers: auth,
                body: '{"model":"claude-opus-5-5"}',
            });
            assert.equal(refused.status, 400);
            assert.equal(refused.headers["content-type"], "application/json");
            assert.equal(refused.headers["cache-control"], "no-store");
            assert.deepEqual(JSON.parse(refused.body.toString()), {
                type: "error",
                message: "Jig: stage build allows claude-sonnet-*",
                error: { type: "invalid_request_error", message: "Jig: stage build allows claude-sonnet-*" },
            });
            assert.equal(upstream.requests.length, 0, "a refused model never reaches upstream");
            assert.deepEqual(seen, ["claude-opus-5-5"]);

            refusal = undefined;
            const allowed = await clientRequest(proxy, {
                path: "/v1/messages",
                headers: auth,
                body: '{"model":"claude-sonnet-5-5"}',
            });
            assert.equal(allowed.status, 200);
            assert.equal(upstream.requests.length, 1);
            assert.deepEqual(seen, ["claude-opus-5-5", "claude-sonnet-5-5"], "the gate is asked again");

            refusal = "count_tokens is gated too";
            const counted = await clientRequest(proxy, {
                path: "/v1/messages/count_tokens",
                headers: auth,
                body: '{"model":"claude-haiku-5-5"}',
            });
            assert.equal(counted.status, 400);
            assert.equal(upstream.requests.length, 1);
            assert.deepEqual(seen.at(-1), "claude-haiku-5-5");
        } finally {
            await proxy.close();
            await upstream.close();
        }
    });

    test("the gate also checks every fallback in a body's models list", async () => {
        const upstream = await startUpstream((_req, res) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end("{}");
        });
        const proxy = await startLlmProxy({
            provider: "openrouter",
            credential: "real-key",
            upstreamUrl: upstream.url,
            allowInsecureLoopback: true,
            modelGate: (model) => (model?.includes("sonnet") ? undefined : `refused ${String(model)}`),
            listen: "tcp",
        });
        try {
            const send = (body: object) =>
                clientRequest(proxy, {
                    path: "/api/v1/chat/completions",
                    headers: { authorization: `Bearer ${proxy.dummyCredential}` },
                    body: JSON.stringify(body),
                });
            const model = "anthropic/claude-sonnet-5-5";
            const hidden = await send({ model, models: ["anthropic/claude-opus-5-5"] });
            assert.equal(hidden.status, 400);
            assert.match(hidden.body.toString(), /refused anthropic\/claude-opus-5-5/);
            assert.equal((await send({ model, models: "anthropic/claude-opus-5-5" })).status, 400);
            assert.equal((await send({ model, models: [42] })).status, 400);
            assert.equal(upstream.requests.length, 0, "no refused request reaches upstream");
            assert.equal((await send({ model, models: [model] })).status, 200);
        } finally {
            await proxy.close();
            await upstream.close();
        }
    });

    test("a gate that throws refuses with the check message", async () => {
        const upstream = await startUpstream((_req, res) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end("{}");
        });
        const proxy = await startLlmProxy({
            provider: "anthropic",
            credential: "real-key",
            upstreamUrl: upstream.url,
            allowInsecureLoopback: true,
            modelGate: () => {
                throw new Error("holds file is broken");
            },
            listen: "tcp",
        });
        try {
            const refused = await clientRequest(proxy, {
                path: "/v1/messages",
                headers: { "x-api-key": proxy.dummyCredential },
                body: '{"model":"claude-sonnet-5-5"}',
            });
            assert.equal(refused.status, 400);
            assert.equal(refused.headers["content-type"], "application/json");
            const expected =
                "Jig could not check which models this stage allows: holds file is broken. " +
                "Ask the person to run `workflow status` in an agent outside `jig run`, or to delete the holds file.";
            assert.deepEqual(JSON.parse(refused.body.toString()), {
                type: "error",
                message: expected,
                error: { type: "invalid_request_error", message: expected },
            });
            assert.equal(upstream.requests.length, 0);
        } finally {
            await proxy.close();
            await upstream.close();
        }
    });

    test("the gate reads the Bedrock path model, and a GET of a model list skips it", async () => {
        const upstream = await startUpstream((_req, res) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end("{}");
        });
        const bedrockCalls: Array<string | undefined> = [];
        const bedrock = await startLlmProxy({
            provider: "bedrock",
            region: "us-east-1",
            awsCredentials: { accessKeyId: "AKIATEST000000000001", secretAccessKey: "test-secret" },
            upstreamUrl: upstream.url,
            allowInsecureLoopback: true,
            modelGate: (model) => {
                bedrockCalls.push(model);
                return model === "anthropic.claude-opus-5-5-v1:0" ? "opaque is not allowed" : undefined;
            },
            listen: "tcp",
        });
        const openaiCalls: Array<string | undefined> = [];
        const openai = await startLlmProxy({
            provider: "openai",
            credential: "real-key",
            upstreamUrl: upstream.url,
            allowInsecureLoopback: true,
            modelGate: (model) => {
                openaiCalls.push(model);
                return "not allowed";
            },
            listen: "tcp",
        });
        try {
            const bedrockAuth = {
                authorization: `AWS4-HMAC-SHA256 Credential=${bedrock.dummyAccessKeyId}/20260101/us-east-1/bedrock/aws4_request, SignedHeaders=host, Signature=dummy`,
            };
            const allowed = await clientRequest(bedrock, {
                path: "/model/anthropic.claude-sonnet-4-5-20250929-v1%3A0/invoke",
                headers: bedrockAuth,
                body: "{}",
            });
            assert.equal(allowed.status, 200);
            assert.deepEqual(bedrockCalls, ["anthropic.claude-sonnet-4-5-20250929-v1:0"]);
            const refused = await clientRequest(bedrock, {
                path: "/model/anthropic.claude-opus-5-5-v1%3A0/invoke",
                headers: bedrockAuth,
                body: "{}",
            });
            assert.equal(refused.status, 400);
            assert.deepEqual(bedrockCalls, [
                "anthropic.claude-sonnet-4-5-20250929-v1:0",
                "anthropic.claude-opus-5-5-v1:0",
            ]);

            const listed = await clientRequest(openai, {
                method: "GET",
                path: "/v1/models",
                headers: { authorization: `Bearer ${openai.dummyCredential}` },
            });
            assert.equal(listed.status, 200);
            assert.deepEqual(openaiCalls, [], "GET /v1/models skips the gate");
            const noModel = await clientRequest(openai, {
                path: "/v1/responses",
                headers: { authorization: `Bearer ${openai.dummyCredential}` },
                body: "{}",
            });
            assert.equal(noModel.status, 400);
            assert.deepEqual(openaiCalls, [undefined], "a JSON body without a model gives undefined to the gate");
        } finally {
            await bedrock.close();
            await openai.close();
            await upstream.close();
        }
    });
});
