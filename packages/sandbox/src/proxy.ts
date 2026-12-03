// Zero-dependency HTTP/1.1 + HTTPS CONNECT forward proxy for `sandbox.network.mode === "filtered"`.
// Enforces:
//   - normalized domain allow-list (`deniedDomains` always wins over `allowedDomains`);
//   - port allow-list (443 for CONNECT, 80/443 for plain HTTP);
//   - strict global-unicast IP allow-list after host DNS lookup (blocking loopback, RFC1918, link-local, metadata,
//     CGNAT, NAT64, 6to4, Teredo, ULA, mapped IPv4, 0.0.0.0, broadcast, multicast), dialing the validated IP directly
//     to prevent DNS rebinding;
//   - TLS ClientHello SNI == CONNECT hostname verification to block CDN domain fronting.
// Listens on a short Unix socket (<108 bytes) on Linux or `127.0.0.1:0` on macOS.
import { randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { mkdirSync, rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { domainMatches, normalizeDomain } from "@clawdbuilder/jig-policy";

export interface SandboxProxyOptions {
    allowedDomains: readonly string[];
    deniedDomains: readonly string[];
    /** Override DNS lookup for unit tests. */
    lookup?: (hostname: string) => Promise<ReadonlyArray<{ address: string; family: number }>>;
    /** Force TCP listen on `127.0.0.1:0` (used on macOS and in unit tests). Default: Unix socket on Linux, TCP on macOS. */
    listen?: "unix" | "tcp";
}

export interface SandboxProxyHandle {
    readonly socketPath?: string;
    readonly port?: number;
    readonly host?: string;
    close(): Promise<void>;
}

const CONNECT_PORTS = new Set([443]);
const HTTP_PORTS = new Set([80, 443]);
const SNI_WAIT_MS = 10_000;
const MAX_HELLO_BYTES = 16 * 1024;

/** Parses dotted IPv4 into 4 octets, or undefined. */
function parseIpv4(ip: string): [number, number, number, number] | undefined {
    const parts = ip.split(".");
    if (parts.length !== 4) return undefined;
    const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
    if (nums.some((n) => n < 0 || n > 255)) return undefined;
    return nums as [number, number, number, number];
}

/** Strict allow-list: true ONLY for publicly routable global-unicast IPv4 addresses. */
export function isPublicIpv4(ip: string): boolean {
    const octets = parseIpv4(ip);
    if (octets === undefined) return false;
    const [a, b, c] = octets;
    if (a === 0 || a === 10 || a === 127) return false; // 0/8, 10/8, 127/8
    if (a === 100 && b >= 64 && b <= 127) return false; // 100.64/10 CGNAT
    if (a === 169 && b === 254) return false; // 169.254/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return false; // 172.16/12 RFC1918
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // 192.0.0/24, 192.0.2/24
    if (a === 192 && b === 168) return false; // 192.168/16 RFC1918
    if (a === 198 && (b === 18 || b === 19)) return false; // 198.18/15 benchmark
    if (a === 198 && b === 51 && c === 100) return false; // 198.51.100/24 TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return false; // 203.0.113/24 TEST-NET-3
    if (a >= 224) return false; // 224/4 multicast, 240/4 reserved, 255.255.255.255 broadcast
    return true;
}

/** Parses an IPv6 address (with optional embedded IPv4 tail and zone stripped) into 8 16-bit groups. */
function parseIpv6(raw: string): number[] | undefined {
    const ip = raw.split("%")[0]?.toLowerCase() ?? "";
    if (ip === "") return undefined;
    let normalized = ip;
    const lastColon = ip.lastIndexOf(":");
    if (lastColon >= 0 && ip.slice(lastColon + 1).includes(".")) {
        const v4 = parseIpv4(ip.slice(lastColon + 1));
        if (v4 === undefined) return undefined;
        const hi = ((v4[0] << 8) | v4[1]).toString(16);
        const lo = ((v4[2] << 8) | v4[3]).toString(16);
        normalized = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
    }
    const halves = normalized.split("::");
    if (halves.length > 2) return undefined;
    const parseSide = (s: string): number[] | undefined => {
        if (s === "") return [];
        const segs = s.split(":");
        const out: number[] = [];
        for (const seg of segs) {
            if (!/^[0-9a-f]{1,4}$/.test(seg)) return undefined;
            out.push(Number.parseInt(seg, 16));
        }
        return out;
    };
    const left = parseSide(halves[0] ?? "");
    const right = halves.length === 2 ? parseSide(halves[1] ?? "") : [];
    if (left === undefined || right === undefined) return undefined;
    if (halves.length === 1) return left.length === 8 ? left : undefined;
    const fill = 8 - (left.length + right.length);
    if (fill < 1) return undefined;
    return [...left, ...new Array<number>(fill).fill(0), ...right];
}

/** Strict allow-list: true ONLY for publicly routable global-unicast IPv6 addresses (excluding embedding prefixes). */
export function isPublicIpv6(ip: string): boolean {
    const g = parseIpv6(ip);
    if (g === undefined) return false;
    const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0] = g;
    // Allow ONLY global unicast 2000::/3 (0x2000..0x3fff), excluding special sub-ranges:
    // That automatically blocks ::/96, ::1, ::ffff:0:0/96, 64:ff9b::/96, 64:ff9b:1::/48, fc00::/7, fe80::/10, ff00::/8.
    if ((g0 & 0xe000) !== 0x2000) return false;
    if (g0 === 0x2001 && g1 === 0x0000) return false; // Teredo 2001::/32
    if (g0 === 0x2001 && g1 === 0x0db8) return false; // Documentation 2001:db8::/32
    if (g0 === 0x2001 && g1 === 0x0002 && g2 === 0x0000) return false; // Benchmarking 2001:2::/48
    if (g0 === 0x2001 && g1 === 0x0010) return false; // ORCHID
    if (g0 === 0x2001 && g1 === 0x0020) return false; // ORCHIDv2
    if (g0 === 0x2002) return false; // 6to4 2002::/16 (can embed private IPv4)
    // Suppress unused-var lint while keeping structure clear.
    void g3;
    void g4;
    void g5;
    return true;
}

/** True ONLY when `ip` is a public global-unicast IPv4 or IPv6 address. */
export function isPublicUnicastIp(ip: string): boolean {
    const version = net.isIP(ip);
    if (version === 4) return isPublicIpv4(ip);
    if (version === 6) return isPublicIpv6(ip);
    return false;
}

/** Checks a raw hostname against denied and allowed domain lists. Returns normalized host or denial reason. */
export function checkDomainPolicy(
    rawHost: string,
    allowedDomains: readonly string[],
    deniedDomains: readonly string[],
): { ok: true; host: string } | { ok: false; reason: string } {
    if (net.isIP(rawHost.replace(/^\[|\]$/g, "")) !== 0) {
        return { ok: false, reason: "IP literals are not permitted in filtered network mode" };
    }
    const host = normalizeDomain(rawHost);
    if (host === undefined) {
        return { ok: false, reason: `invalid domain "${rawHost}"` };
    }
    for (const denied of deniedDomains) {
        if (domainMatches(host, denied)) return { ok: false, reason: `domain ${host} matches denied rule ${denied}` };
    }
    for (const allowed of allowedDomains) {
        if (domainMatches(host, allowed)) return { ok: true, host };
    }
    return { ok: false, reason: `domain ${host} is not in sandbox.network.allowedDomains` };
}

/**
 * Extracts the SNI server_name from a TLS ClientHello record.
 * Returns `{ status: "ok", sni }`, `{ status: "incomplete" }` (wait for more bytes), or `{ status: "invalid" }`.
 */
export function extractClientHelloSni(
    buf: Buffer,
): { status: "ok"; sni: string } | { status: "incomplete" } | { status: "invalid" } {
    if (buf.length < 5) return { status: "incomplete" };
    // TLS record header: contentType=22 (Handshake), version 0x03 0x00..0x04
    if (buf[0] !== 0x16 || buf[1] !== 0x03) return { status: "invalid" };
    const recordLen = buf.readUInt16BE(3);
    if (recordLen > MAX_HELLO_BYTES) return { status: "invalid" };
    if (buf.length < 5 + recordLen) return { status: "incomplete" };
    let pos = 5;
    const end = 5 + recordLen;
    if (pos + 4 > end || buf[pos] !== 0x01) return { status: "invalid" }; // HandshakeType.client_hello
    const hsLen = (buf[pos + 1]! << 16) | (buf[pos + 2]! << 8) | buf[pos + 3]!;
    pos += 4;
    if (pos + hsLen > end) return { status: "invalid" };
    const hsEnd = pos + hsLen;
    pos += 2 + 32; // client_version + random
    if (pos + 1 > hsEnd) return { status: "invalid" };
    pos += 1 + buf[pos]!; // session_id
    if (pos + 2 > hsEnd) return { status: "invalid" };
    pos += 2 + buf.readUInt16BE(pos); // cipher_suites
    if (pos + 1 > hsEnd) return { status: "invalid" };
    pos += 1 + buf[pos]!; // compression_methods
    if (pos + 2 > hsEnd) return { status: "invalid" };
    const extLen = buf.readUInt16BE(pos);
    pos += 2;
    const extEnd = Math.min(hsEnd, pos + extLen);
    while (pos + 4 <= extEnd) {
        const extType = buf.readUInt16BE(pos);
        const len = buf.readUInt16BE(pos + 2);
        pos += 4;
        if (pos + len > extEnd) return { status: "invalid" };
        if (extType === 0x0000) {
            // server_name extension
            let sPos = pos + 2; // skip server_name_list length
            while (sPos + 3 <= pos + len) {
                const nameType = buf[sPos]!;
                const nameLen = buf.readUInt16BE(sPos + 1);
                sPos += 3;
                if (sPos + nameLen > pos + len) return { status: "invalid" };
                if (nameType === 0) {
                    return { status: "ok", sni: buf.subarray(sPos, sPos + nameLen).toString("ascii") };
                }
                sPos += nameLen;
            }
            return { status: "invalid" };
        }
        pos += len;
    }
    return { status: "invalid" };
}

/** Resolves `host` via DNS and verifies EVERY returned address is public global unicast. Returns the first IP. */
async function resolveSafeIp(
    host: string,
    lookup: NonNullable<SandboxProxyOptions["lookup"]>,
): Promise<{ ok: true; ip: string; family: number } | { ok: false; reason: string }> {
    let entries: ReadonlyArray<{ address: string; family: number }>;
    try {
        entries = await lookup(host);
    } catch {
        return { ok: false, reason: `could not resolve ${host}` };
    }
    if (entries.length === 0) return { ok: false, reason: `${host} resolved to no address` };
    for (const entry of entries) {
        if (!isPublicUnicastIp(entry.address)) {
            return { ok: false, reason: `${host} resolved to non-public address ${entry.address}` };
        }
    }
    const first = entries[0]!;
    return { ok: true, ip: first.address, family: first.family };
}

function parseAuthority(authority: string): { host: string; port: number } | undefined {
    const idx = authority.lastIndexOf(":");
    if (idx <= 0) return undefined;
    const host = authority.slice(0, idx);
    const portText = authority.slice(idx + 1);
    if (!/^\d{1,5}$/.test(portText)) return undefined;
    const port = Number(portText);
    if (port < 1 || port > 65535) return undefined;
    return { host, port };
}

/** Reads the initial TLS ClientHello from `socket` and verifies its SNI matches `expectedHost`. */
function readAndVerifyClientHello(
    socket: net.Socket,
    initial: Buffer,
    expectedHost: string,
): Promise<{ ok: true; buffered: Buffer } | { ok: false }> {
    return new Promise((resolve) => {
        let chunks = initial;
        const timer = setTimeout(() => {
            cleanup();
            resolve({ ok: false });
        }, SNI_WAIT_MS);
        timer.unref();

        const cleanup = (): void => {
            clearTimeout(timer);
            socket.off("data", onData);
            socket.off("end", onEnd);
            socket.off("error", onEnd);
        };
        const check = (): boolean => {
            const parsed = extractClientHelloSni(chunks);
            if (parsed.status === "incomplete") {
                if (chunks.length > MAX_HELLO_BYTES) {
                    cleanup();
                    resolve({ ok: false });
                    return true;
                }
                return false;
            }
            cleanup();
            if (parsed.status !== "ok") {
                resolve({ ok: false });
                return true;
            }
            const sniHost = normalizeDomain(parsed.sni);
            if (sniHost !== expectedHost) {
                resolve({ ok: false });
                return true;
            }
            resolve({ ok: true, buffered: chunks });
            return true;
        };
        const onData = (data: Buffer): void => {
            chunks = Buffer.concat([chunks, data]);
            check();
        };
        const onEnd = (): void => {
            cleanup();
            resolve({ ok: false });
        };

        if (check()) return;
        socket.on("data", onData);
        socket.once("end", onEnd);
        socket.once("error", onEnd);
    });
}

/** Starts the zero-dependency filtered network proxy. */
export async function startSandboxProxy(options: SandboxProxyOptions): Promise<SandboxProxyHandle> {
    const allowed = options.allowedDomains.flatMap((d) => {
        const n = normalizeDomain(d);
        return n === undefined ? [] : [n];
    });
    const denied = options.deniedDomains.flatMap((d) => {
        const n = normalizeDomain(d);
        return n === undefined ? [] : [n];
    });
    const lookup = options.lookup ?? ((hostname: string) => dnsLookup(hostname, { all: true, verbatim: true }));

    const server = http.createServer((req, res) => {
        void handleHttpRequest(req, res, allowed, denied, lookup);
    });
    server.on("connect", (req, clientSocket, head) => {
        void handleConnect(req, clientSocket as net.Socket, head, allowed, denied, lookup);
    });

    const listenMode = options.listen ?? (process.platform === "linux" ? "unix" : "tcp");
    if (listenMode === "unix") {
        // Keep socket path short (< 108 byte sun_path limit on Linux).
        const uid = typeof process.getuid === "function" ? process.getuid() : 0;
        const dir = path.join("/tmp", `jig-p-${uid}-${randomBytes(4).toString("hex")}`);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const socketPath = path.join(dir, "s.sock");
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(socketPath, () => {
                server.off("error", reject);
                resolve();
            });
        });
        return {
            socketPath,
            async close() {
                await new Promise<void>((resolve) => server.close(() => resolve()));
                rmSync(dir, { recursive: true, force: true });
            },
        };
    }

    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            server.off("error", reject);
            resolve();
        });
    });
    const addr = server.address() as net.AddressInfo;
    return {
        host: "127.0.0.1",
        port: addr.port,
        async close() {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}

async function handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    allowed: readonly string[],
    denied: readonly string[],
    lookup: NonNullable<SandboxProxyOptions["lookup"]>,
): Promise<void> {
    const deny = (status: number, message: string): void => {
        res.writeHead(status, { "content-type": "text/plain", connection: "close" });
        res.end(`jig-sandbox proxy: ${message}\n`);
    };
    let targetUrl: URL;
    try {
        targetUrl = new URL(req.url ?? "");
    } catch {
        deny(400, "bad request URL");
        return;
    }
    if (targetUrl.protocol !== "http:") {
        deny(403, "only http:// requests or HTTPS CONNECT are allowed");
        return;
    }
    const port = targetUrl.port === "" ? 80 : Number(targetUrl.port);
    if (!HTTP_PORTS.has(port)) {
        deny(403, `port ${port} is not allowed`);
        return;
    }
    const verdict = checkDomainPolicy(targetUrl.hostname, allowed, denied);
    if (!verdict.ok) {
        deny(403, verdict.reason);
        return;
    }
    const resolved = await resolveSafeIp(verdict.host, lookup);
    if (!resolved.ok) {
        deny(403, resolved.reason);
        return;
    }
    const headers: Record<string, string | string[] | undefined> = { ...req.headers, host: targetUrl.host };
    delete headers["proxy-connection"];
    delete headers["proxy-authorization"];
    const upstream = http.request(
        {
            host: resolved.ip,
            family: resolved.family,
            port,
            method: req.method,
            path: `${targetUrl.pathname}${targetUrl.search}`,
            headers,
        },
        (upRes) => {
            res.writeHead(upRes.statusCode ?? 502, upRes.headers);
            upRes.pipe(res);
        },
    );
    upstream.on("error", () => {
        if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
        res.end("jig-sandbox proxy: upstream connection failed\n");
    });
    req.pipe(upstream);
}

async function handleConnect(
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer,
    allowed: readonly string[],
    denied: readonly string[],
    lookup: NonNullable<SandboxProxyOptions["lookup"]>,
): Promise<void> {
    const deny = (status: number, msg: string): void => {
        clientSocket.end(
            `HTTP/1.1 ${status} Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${msg}\n`,
        );
    };
    const authority = parseAuthority(req.url ?? "");
    if (authority === undefined) {
        deny(400, "jig-sandbox proxy: invalid CONNECT target");
        return;
    }
    if (!CONNECT_PORTS.has(authority.port)) {
        deny(403, `jig-sandbox proxy: CONNECT port ${authority.port} is not allowed (only 443)`);
        return;
    }
    const verdict = checkDomainPolicy(authority.host, allowed, denied);
    if (!verdict.ok) {
        deny(403, `jig-sandbox proxy: ${verdict.reason}`);
        return;
    }
    const resolved = await resolveSafeIp(verdict.host, lookup);
    if (!resolved.ok) {
        deny(403, `jig-sandbox proxy: ${resolved.reason}`);
        return;
    }

    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    const hello = await readAndVerifyClientHello(clientSocket, head, verdict.host);
    if (!hello.ok) {
        clientSocket.destroy();
        return;
    }

    const upstream = net.connect({ host: resolved.ip, port: authority.port, family: resolved.family });
    upstream.once("connect", () => {
        upstream.write(hello.buffered);
        clientSocket.pipe(upstream);
        upstream.pipe(clientSocket);
    });
    upstream.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => upstream.destroy());
}
