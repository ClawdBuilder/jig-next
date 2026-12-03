// Tests for the zero-dependency filtered network proxy (`@clawdbuilder/jig-sandbox/proxy`):
// global-unicast IP allow-list, domain matching, port restriction, DNS-rebinding/private-IP blocking,
// and TLS ClientHello SNI == CONNECT host verification.
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { describe, test } from "node:test";
import { checkDomainPolicy, extractClientHelloSni, isPublicUnicastIp, startSandboxProxy } from "../src/proxy.ts";

/** Builds a minimal valid TLS 1.2 ClientHello record carrying `sni` in its server_name extension. */
function makeClientHello(sni: string): Buffer {
    const nameBytes = Buffer.from(sni, "ascii");
    const sniEntry = Buffer.alloc(3 + nameBytes.length);
    sniEntry[0] = 0x00; // host_name
    sniEntry.writeUInt16BE(nameBytes.length, 1);
    nameBytes.copy(sniEntry, 3);
    const sniList = Buffer.alloc(2 + sniEntry.length);
    sniList.writeUInt16BE(sniEntry.length, 0);
    sniEntry.copy(sniList, 2);
    const sniExt = Buffer.alloc(4 + sniList.length);
    sniExt.writeUInt16BE(0x0000, 0);
    sniExt.writeUInt16BE(sniList.length, 2);
    sniList.copy(sniExt, 4);

    const extBlock = Buffer.alloc(2 + sniExt.length);
    extBlock.writeUInt16BE(sniExt.length, 0);
    sniExt.copy(extBlock, 2);

    const body = Buffer.concat([
        Buffer.from([0x03, 0x03]), // TLS 1.2
        Buffer.alloc(32), // random
        Buffer.from([0x00]), // session_id len 0
        Buffer.from([0x00, 0x02, 0x00, 0x2f]), // cipher_suites
        Buffer.from([0x01, 0x00]), // compression_methods
        extBlock,
    ]);
    const handshake = Buffer.alloc(4 + body.length);
    handshake[0] = 0x01; // ClientHello
    handshake[1] = (body.length >> 16) & 0xff;
    handshake[2] = (body.length >> 8) & 0xff;
    handshake[3] = body.length & 0xff;
    body.copy(handshake, 4);

    const record = Buffer.alloc(5 + handshake.length);
    record[0] = 0x16; // Handshake
    record[1] = 0x03;
    record[2] = 0x01;
    record.writeUInt16BE(handshake.length, 3);
    handshake.copy(record, 5);
    return record;
}

function rawHttp(port: number, requestText: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const socket = net.connect({ host: "127.0.0.1", port }, () => socket.write(requestText));
        let data = "";
        socket.on("data", (chunk) => {
            data += chunk.toString("utf8");
        });
        socket.on("end", () => resolve(data));
        socket.on("error", reject);
    });
}

describe("isPublicUnicastIp", () => {
    test("allows only public global-unicast IPv4 and IPv6 addresses", () => {
        for (const ok of [
            "1.1.1.1",
            "8.8.8.8",
            "93.184.216.34",
            "2606:2800:220:1:248:1893:25c8:1946",
            "2001:4860:4860::8888",
        ]) {
            assert.equal(isPublicUnicastIp(ok), true, ok);
        }
        for (const blocked of [
            "0.0.0.0",
            "127.0.0.1",
            "127.255.255.254",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "198.18.0.1",
            "224.0.0.1",
            "240.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
            "::127.0.0.1",
            "64:ff9b::7f00:1",
            "64:ff9b:1::10.0.0.1",
            "2002:7f00:0001::1",
            "2001:0000:4136:e378:8000:63bf:3fff:fdd2",
            "2001:db8::1",
            "fc00::1",
            "fd00:ec2::254",
            "fe80::1",
            "ff02::1",
        ]) {
            assert.equal(isPublicUnicastIp(blocked), false, blocked);
        }
    });
});

describe("extractClientHelloSni", () => {
    test("extracts SNI from valid TLS ClientHello and rejects garbage", () => {
        const hello = makeClientHello("api.github.com");
        assert.deepEqual(extractClientHelloSni(hello), { status: "ok", sni: "api.github.com" });
        assert.deepEqual(extractClientHelloSni(hello.subarray(0, 10)), { status: "incomplete" });
        assert.deepEqual(extractClientHelloSni(Buffer.from("GET / HTTP/1.1\r\n\r\n")), { status: "invalid" });
    });
});

describe("sandbox proxy enforcement", () => {
    test("denies disallowed domains, denied domains, IP literals, non-443 CONNECT, private DNS and SNI mismatch", async () => {
        const proxy = await startSandboxProxy({
            allowedDomains: ["allowed.example", "*.npmjs.org", "private.example"],
            deniedDomains: ["blocked.npmjs.org"],
            listen: "tcp",
            lookup: async (host) => {
                if (host === "private.example") return [{ address: "10.0.0.5", family: 4 }];
                return [{ address: "93.184.216.34", family: 4 }];
            },
        });
        const port = proxy.port!;
        try {
            // Domain policy unit assertions
            assert.equal(checkDomainPolicy("registry.npmjs.org", ["*.npmjs.org"], ["blocked.npmjs.org"]).ok, true);
            assert.equal(checkDomainPolicy("blocked.npmjs.org", ["*.npmjs.org"], ["blocked.npmjs.org"]).ok, false);

            // Disallowed, denied, IP literals, weird IPv4 forms, non-443 port, and RFC1918 DNS all get 403.
            for (const req of [
                "CONNECT evil.example:443 HTTP/1.1\r\nHost: evil.example:443\r\n\r\n",
                "CONNECT blocked.npmjs.org:443 HTTP/1.1\r\nHost: blocked.npmjs.org:443\r\n\r\n",
                "CONNECT 127.0.0.1:443 HTTP/1.1\r\nHost: 127.0.0.1:443\r\n\r\n",
                "CONNECT 127.1:443 HTTP/1.1\r\nHost: 127.1:443\r\n\r\n",
                "CONNECT 0x7f000001:443 HTTP/1.1\r\nHost: 0x7f000001:443\r\n\r\n",
                "CONNECT [::ffff:127.0.0.1]:443 HTTP/1.1\r\nHost: [::ffff:127.0.0.1]:443\r\n\r\n",
                "CONNECT allowed.example:22 HTTP/1.1\r\nHost: allowed.example:22\r\n\r\n",
                "CONNECT private.example:443 HTTP/1.1\r\nHost: private.example:443\r\n\r\n",
                "GET http://localhost/ HTTP/1.1\r\nHost: localhost\r\n\r\n",
                "GET http://169.254.169.254/latest/meta-data/ HTTP/1.1\r\nHost: 169.254.169.254\r\n\r\n",
                "GET http://private.example/ HTTP/1.1\r\nHost: private.example\r\n\r\n",
            ]) {
                const reply = await rawHttp(port, req);
                assert.match(reply, /^HTTP\/1\.1 403 /, `expected 403 for ${req.split("\r\n")[0]}: ${reply}`);
            }

            // SNI mismatch (domain fronting): CONNECT allowed.example:443 with SNI=evil.example -> closed immediately!
            const closedOnMismatch = await new Promise<boolean>((resolve) => {
                const socket = net.connect({ host: "127.0.0.1", port }, () => {
                    socket.write("CONNECT allowed.example:443 HTTP/1.1\r\nHost: allowed.example:443\r\n\r\n");
                });
                let established = false;
                let received = "";
                socket.on("data", (chunk) => {
                    received += chunk.toString("utf8");
                    if (!established && received.includes("\r\n\r\n")) {
                        established = true;
                        socket.write(makeClientHello("evil.example"));
                    }
                });
                socket.on("close", () => resolve(established));
                socket.on("error", () => resolve(established));
            });
            assert.equal(closedOnMismatch, true);
        } finally {
            await proxy.close();
        }
    });

    test("plain HTTP request returns 403 for non-HTTP port", async () => {
        const proxy = await startSandboxProxy({
            allowedDomains: ["allowed.example"],
            deniedDomains: [],
            listen: "tcp",
            lookup: async () => [{ address: "93.184.216.34", family: 4 }],
        });
        try {
            const res = await new Promise<number>((resolve, reject) => {
                const req = http.request(
                    { host: "127.0.0.1", port: proxy.port, method: "GET", path: "http://allowed.example:8080/x" },
                    (reply) => {
                        reply.resume();
                        resolve(reply.statusCode ?? 0);
                    },
                );
                req.on("error", reject);
                req.end();
            });
            assert.equal(res, 403);
        } finally {
            await proxy.close();
        }
    });
});
