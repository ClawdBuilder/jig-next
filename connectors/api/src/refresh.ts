// The `refresh` action: fetches the collections that are kept in a service (Postman's cloud) to their local copy, and says
// what changed. Every later call plans from that copy, so a refresh changes what the agent's requests will do: it is a write,
// and it always asks the person, who sees the collection, its environments and the service it comes from. The fetch goes
// through the sending engine, so a company transport or sign-in service carries it, and the key is read by Jig when it is
// sent.
import { createHash } from "node:crypto";
import type { Preview } from "@clawdbuilder/jig-protocol";
import type { ApiSettings, ConfiguredCollection } from "./config.ts";
import type { Http } from "./engine/http.ts";
import { errorMessage, InputError, shortList } from "./engine/values.ts";

/** The collections a refresh fetches: the one named, or every one that can be fetched. Throws an InputError when none. */
export function refreshable(settings: ApiSettings, wanted: string | undefined): ConfiguredCollection[] {
    const fetchable = [...settings.collections.values()].filter((collection) => collection.refresher !== undefined);
    if (wanted !== undefined) {
        const found = settings.collections.get(wanted);
        if (found === undefined) {
            const known = shortList([...settings.collections.keys()], ", ", 80);
            throw new InputError(`no collection named ${JSON.stringify(wanted.slice(0, 40))}. Known: ${known}`);
        }
        if (found.refresher === undefined) {
            const names = fetchable.map((each) => each.name).join(", ") || "none";
            throw new InputError(
                `${wanted} is read from files, so there is nothing to fetch. Collections that can be fetched: ${names}`,
            );
        }
        return [found];
    }
    if (fetchable.length === 0) {
        const how = '{ "postman": { "cloud": "<id>", "apiKey": "<secret reference>" } }';
        throw new InputError(
            `No collection is a Postman cloud collection: ask the person to add one under api.collections as ${how}`,
        );
    }
    return fetchable;
}

/** What the person approves: every collection the refresh fetches, from where, and with which key. */
export function refreshPreview(chosen: readonly ConfiguredCollection[], serviceUrl: string | undefined): Preview {
    const lines = chosen.flatMap((collection) => collection.refresher?.describe(serviceUrl) ?? []);
    const names = chosen.map((collection) => collection.name).join(", ");
    return {
        summary: `api refresh ${names}: fetch from Postman and replace the local copy that later calls run from`,
        body: lines.join("\n"),
        format: "text",
        fingerprint: createHash("sha256").update(JSON.stringify(lines)).digest("hex").slice(0, 32),
    };
}

/** What the refresh says, for the collections it fetched. A failure of one collection is a line, and the others still run. */
export async function refreshCollections(
    chosen: readonly ConfiguredCollection[],
    deps: { http: Http; timeoutSec: number; allowPlainLocal: readonly number[]; serviceUrl: string | undefined },
    signal: AbortSignal | undefined,
): Promise<{ lines: string[]; failed: boolean }> {
    const lines: string[] = [];
    let failed = false;
    for (const collection of chosen) {
        try {
            const report = await collection.refresher?.run(deps, signal);
            if (report === undefined) continue;
            lines.push(...report.lines);
            failed ||= report.failed;
        } catch (error) {
            // The engine and the source report what they know. This is for what they did not expect.
            lines.push(
                `${collection.name}: the refresh stopped (${errorMessage(error).replace(/\s+/g, " ").slice(0, 120)})`,
            );
            failed = true;
        }
    }
    return { lines, failed };
}
