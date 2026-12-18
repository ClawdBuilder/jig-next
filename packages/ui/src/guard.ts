// What every write of the page has to pass before its body is read, in this order: the exact Origin of the page (any other
// origin, and a preflight, is refused), a session token only this server's own page is given, a source that has the method
// (else 404, and the page shows no control for it), a JSON content type, and a body of limited size. The routes that change
// connections (connections-api.ts) and those that start and stop agents (runs-api.ts) both go through here, so that the
// order is the same and cannot drift.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Tokens } from "./auth.ts";
import { HttpError, readJson, send, sendJson } from "./http.ts";

export interface Guard {
    tokens: Tokens;
    /** The page's own origin, `http://localhost:<port>`. */
    origin: () => string;
}

/**
 * The JSON body of a POST that passed the rules, wrapped so that a body of `null` is not taken for "answered already";
 * or undefined once the refusal is sent. Throws an `HttpError` for a content type or a body that is not right.
 */
export async function guardedJson(
    guard: Guard,
    req: IncomingMessage,
    res: ServerResponse,
    available: boolean,
    maxBytes: number,
): Promise<{ json: unknown } | undefined> {
    if (req.headers.origin !== guard.origin()) {
        send(res, 403, "Forbidden");
        return undefined;
    }
    if (!guard.tokens.isSession(req.headers.authorization)) {
        sendJson(res, 401, { error: "Open the workbench from the address `jig-v2 ui` printed." });
        return undefined;
    }
    if (!available) {
        sendJson(res, 404, { error: "Not found" });
        return undefined;
    }
    const type = req.headers["content-type"] ?? "";
    if (!/^application\/json(?:;|$)/i.test(type)) throw new HttpError(415, "The request must be JSON.");
    return { json: await readJson(req, maxBytes) };
}
