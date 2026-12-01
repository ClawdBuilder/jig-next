// Who may use the workbench. No cookie is ever set: a cookie for `localhost` is sent to every port of it, so any other
// local server would receive it. Instead:
//   - the browser is opened at `http://localhost:<port>/#t=<boot token>`. A fragment never leaves the browser, and the token
//     works once, for five minutes;
//   - the page swaps it, with `POST /api/session`, for a session token it keeps in `sessionStorage` (scoped to this
//     origin, port included) and sends as `Authorization: Bearer` on every request. A header no other site can make a
//     browser send, so there is nothing to forge across sites.
// Tokens are 32 random bytes. Sessions are kept as SHA-256 digests, so a lookup takes the same time whatever it is given.
import { createHash, randomBytes } from "node:crypto";

export const BOOT_TTL_MS = 5 * 60 * 1000;
const MAX_BOOT_TOKENS = 8;
const MAX_SESSIONS = 32;
/** What a token looks like: 32 bytes as base64url. */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const digest = (token: string): string => createHash("sha256").update(token).digest("hex");
const newToken = (): string => randomBytes(32).toString("base64url");

export class Tokens {
    /** Boot token digests, each with when it expires. */
    private readonly boot = new Map<string, number>();
    /** Session token digests, oldest first. */
    private readonly sessions = new Set<string>();
    private readonly now: () => number;

    public constructor(now: () => number = Date.now) {
        this.now = now;
    }

    /** A new one-time boot token. The oldest is dropped when there are too many. */
    public mintBoot(): string {
        const now = this.now();
        for (const [key, expires] of this.boot) if (expires <= now) this.boot.delete(key);
        while (this.boot.size >= MAX_BOOT_TOKENS) this.boot.delete(this.boot.keys().next().value as string);
        const token = newToken();
        this.boot.set(digest(token), now + BOOT_TTL_MS);
        return token;
    }

    /** A session token for a boot token that is fresh, or undefined. The boot token is spent either way. */
    public exchange(bootToken: unknown): string | undefined {
        if (typeof bootToken !== "string" || !TOKEN_PATTERN.test(bootToken)) return undefined;
        const key = digest(bootToken);
        const expires = this.boot.get(key);
        this.boot.delete(key);
        if (expires === undefined || expires <= this.now()) return undefined;
        while (this.sessions.size >= MAX_SESSIONS) this.sessions.delete(this.sessions.values().next().value as string);
        const session = newToken();
        this.sessions.add(digest(session));
        return session;
    }

    /** Whether an `Authorization` header carries a live session. */
    public isSession(header: string | undefined): boolean {
        const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header ?? "");
        return match !== null && this.sessions.has(digest(match[1] as string));
    }

    public clear(): void {
        this.boot.clear();
        this.sessions.clear();
    }
}
