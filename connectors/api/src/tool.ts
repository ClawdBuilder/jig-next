// The `api` tool: how a call is classified, previewed and run. `classify`, `preview` and `execute` plan the call the same
// way, from the same files, so what Jig classified and what the person approved is what is sent (prepare.ts). Planning is
// where invalid input is found, and every such finding is an InputError: Jig blocks the call without asking.
//
// Jig is reached only through what is handed in: `call.jig` in `execute`, and for `classify` and `preview`, which get no
// API of their own, the one the connector was registered with. Two checks tie a run to what was decided before it: the
// fingerprint of the preview the person approved (`call.seen`), and the plan that classify saw (pins.ts), for a call that
// did not ask.
import type { CallClass, EngineTool, Facts, JigApi, Preview, ToolResult } from "@clawdbuilder/jig-protocol";
import { checkTimeout } from "./ad-hoc.ts";
import { createCollectionCache } from "./catalog.ts";
import { jigEnvironmentOf } from "./config.ts";
import { createHttp } from "./engine/http.ts";
import type { HttpOptions, Sent } from "./engine/http.ts";
import type { Plan } from "./engine/plan.ts";
import { previewOf, previewOfAll } from "./engine/preview.ts";
import { framed, newTag, untrustedLines } from "@clawdbuilder/jig-runtime";
import { MAX_TEXT, renderResult } from "./engine/render.ts";
import { RefusedError } from "./engine/values.ts";
import { asInvalidInput, describeFailure } from "./errors.ts";
import { runFolder } from "./folder.ts";
import { previewChanged } from "./messages.ts";
import { parseCall } from "./params.ts";
import type { Call } from "./params.ts";
import { createPins } from "./pins.ts";
import { pinnedHosts } from "./planning.ts";
import { environmentsText, listerOf } from "./postman-list.ts";
import { contextOf, prepare, requiredSettings } from "./prepare.ts";
import type { Prepared } from "./prepare.ts";
import { refreshable, refreshCollections, refreshPreview } from "./refresh.ts";
import { API_DESCRIPTION, apiInput } from "./schema.ts";
import { listText, showText } from "./show.ts";

export interface ApiOptions extends HttpOptions {
    /** For tests: where the Postman API is, in place of its hosts. */
    postmanApi?: string;
    /** For tests: the tag of the markers around untrusted text, in place of a new one for every call. */
    tag?: () => string;
}

/** A fact is kept only up to 64 characters; a longer name is cut, so the record still says which. */
const fact = (text: string): string => (text.length <= 64 ? text : `${text.slice(0, 63)}…`);

/** Text from a collection's files, framed: names, addresses, bodies and docs are written by whoever edits those files. */
function collectionText(text: string, tag: string): string {
    return framed(untrustedLines(text), "collection text", "from the collection's own files", tag).join("\n");
}

/** Nothing is sent if what would be sent now is not what the person approved. */
function guard(seen: Preview | undefined, label: string, fingerprint: string): void {
    if (seen?.fingerprint !== undefined && seen.fingerprint !== fingerprint)
        throw new RefusedError(previewChanged(label));
}

type Sending = Extract<Call, { action: "run" | "run_folder" | "call" }>;

export function createApiTool(registered: () => JigApi, options: ApiOptions = {}): EngineTool {
    const cache = createCollectionCache();
    const pins = createPins();
    const tagOf = options.tag ?? newTag;

    /** Nothing is sent if what would be sent now is not what classify saw: a file may change between the two. */
    function checkPin(input: Readonly<Record<string, unknown>>, prepared: Prepared): void {
        if (pins.get(input) === prepared.pin) return;
        const label = (prepared.plans[0] as Plan).label;
        throw new RefusedError(
            `${label}: changed while Jig was deciding about it (a file of the collection or the configuration changed). Nothing was sent; call it again.`,
        );
    }

    async function list(
        jig: JigApi,
        call: Extract<Call, { action: "list" | "show" }>,
        tag: string,
    ): Promise<ToolResult> {
        const ctx = contextOf(jig, cache);
        if (call.action === "list") {
            const filter = { collection: call.collection, folder: call.folder, text: call.text };
            const text = `Saved requests:\n${collectionText(listText(ctx.catalog, ctx.settings, filter), tag)}`;
            return { text, data: { action: "list" } };
        }
        const request = ctx.catalog.request(call.request, call.collection, call.folder);
        const label = call.environment;
        const kind = label === undefined ? undefined : ctx.kindOf(jigEnvironmentOf(ctx.settings, label));
        const lines = [
            `Saved request ${JSON.stringify(request.name)}:`,
            collectionText(showText(ctx.catalog, ctx.settings, request, label, kind), tag),
        ];
        if (label !== undefined) {
            const hosts = [...pinnedHosts(ctx, label)];
            lines.push(
                `Hosts jig.json pins for ${label}: ${hosts.length === 0 ? "none, so no request runs there" : hosts.join(", ")}`,
            );
        }
        return { text: lines.join("\n"), data: { action: "show", request: request.name } };
    }

    async function environments(
        jig: JigApi,
        call: Extract<Call, { action: "postman_environments" }>,
        signal: AbortSignal,
        tag: string,
    ): Promise<ToolResult> {
        const settings = requiredSettings(jig);
        const { name, lister } = listerOf(settings, call);
        const deps = {
            http: createHttp(jig, options),
            timeoutSec: checkTimeout(call.timeoutSec, settings.timeoutSec),
            allowPlainLocal: settings.allowPlainLocal,
            serviceUrl: options.postmanApi,
        };
        const found = await lister.list(call.workspace, deps, signal);
        if (!found.ok) throw new Error(environmentsText(name, call.workspace, found, tag));
        const count = found.environments.length + found.more;
        return {
            text: environmentsText(name, call.workspace, found, tag),
            data: { action: "postman_environments", collection: name, environments: count },
            facts: { environments: count },
        };
    }

    async function refresh(
        jig: JigApi,
        call: Extract<Call, { action: "refresh" }>,
        seen: Preview | undefined,
        signal: AbortSignal,
        tag: string,
    ): Promise<ToolResult> {
        const settings = requiredSettings(jig);
        const chosen = refreshable(settings, call.collection);
        const approved = refreshPreview(chosen, options.postmanApi);
        // A refresh always asks: without an approved preview, nobody decided about it.
        if (seen === undefined)
            throw new RefusedError("api refresh runs only after the person approved it. Nothing was fetched.");
        guard(seen, "api refresh", approved.fingerprint as string);
        const deps = {
            http: createHttp(jig, options),
            timeoutSec: settings.timeoutSec,
            allowPlainLocal: settings.allowPlainLocal,
            serviceUrl: options.postmanApi,
        };
        const report = await refreshCollections(chosen, deps, signal);
        const names = chosen.map((collection) => collection.name);
        const text = [
            `Refreshed ${names.join(", ")}${report.failed ? ", with failures" : ""}:`,
            ...framed(
                report.lines.flatMap(untrustedLines),
                "refresh report",
                "the refresh's report, which quotes names from Postman",
                tag,
            ),
        ].join("\n");
        return {
            text,
            ...(report.failed ? { isError: true } : {}),
            data: { action: "refresh", collections: names, failed: report.failed },
            facts: { collections: names.length, failed: report.failed ? 1 : 0 },
        };
    }

    async function send(
        jig: JigApi,
        input: Readonly<Record<string, unknown>>,
        call: Sending,
        seen: Preview | undefined,
        signal: AbortSignal,
        progress: ((text: string) => void) | undefined,
        tag: string,
    ): Promise<ToolResult> {
        const prepared = prepare(contextOf(jig, cache), call);
        checkPin(input, prepared);
        const http = createHttp(jig, options);
        const first = prepared.plans[0] as Plan;
        if (prepared.folder !== undefined) {
            guard(seen, `api run_folder ${prepared.folder}`, prepared.pin.slice(prepared.pin.indexOf(":") + 1));
            const folder = await runFolder(http, prepared, signal, tag, progress);
            const facts: Facts = {
                folder: fact(prepared.target),
                requests: prepared.plans.length,
                ran: folder.ran,
                failed: folder.failed ? 1 : 0,
            };
            return {
                text: folder.text,
                data: {
                    action: "run_folder",
                    folder: prepared.folder,
                    requests: prepared.plans.length,
                    ran: folder.ran,
                    failed: folder.failed,
                    ...(folder.whole === undefined ? {} : { body: folder.whole }),
                },
                facts,
            };
        }
        guard(seen, first.label, first.fingerprint);
        let sent: Sent;
        try {
            sent = await http.send(first, signal);
        } catch (error) {
            throw describeFailure(first, error);
        }
        const rendered = renderResult(first, sent, tag, MAX_TEXT);
        return {
            text: rendered.text,
            data: {
                action: prepared.action,
                request: first.request,
                method: first.method,
                status: sent.answer.status,
                ...(rendered.whole === undefined ? {} : { body: rendered.whole }),
            },
            facts: { request: fact(prepared.target), status: sent.answer.status },
        };
    }

    return {
        tool: "api",
        plugin: "api",
        label: "API",
        description: API_DESCRIPTION,
        promptSnippet:
            "run the team's saved API requests by name (list, show, run, run_folder); call for an ad-hoc one",
        input: apiInput(),
        // One call at a time and in order: a write must be done before the read that checks it.
        sequential: true,

        classify(input): CallClass {
            const call = parseCall(input);
            const jig = registered();
            switch (call.action) {
                case "list":
                case "show":
                    requiredSettings(jig);
                    return { action: call.action, environment: "local", effect: "read" };
                case "postman_environments":
                    // A read of the Postman API, outside the machine; the collection is found now, so a wrong one blocks.
                    listerOf(requiredSettings(jig), call);
                    return { action: call.action, environment: "external", effect: "read" };
                case "refresh":
                    // It replaces what every later call plans from: the person sees it every time, whatever a rule says.
                    refreshable(requiredSettings(jig), call.collection);
                    return { action: "refresh", environment: "external", effect: "write", always: "ask" };
                default: {
                    // The call is planned in full, so that anything invalid is found now and blocks the call without asking.
                    const prepared = prepare(contextOf(jig, cache), call);
                    pins.set(input, prepared.pin);
                    return { action: prepared.action, environment: prepared.environment, effect: prepared.effect };
                }
            }
        },

        async preview(input) {
            try {
                const call = parseCall(input);
                const jig = registered();
                if (call.action === "list" || call.action === "show") return { summary: `api ${call.action}` };
                if (call.action === "postman_environments") {
                    const { name } = listerOf(requiredSettings(jig), call);
                    return { summary: `api postman_environments with the key of ${name}: names and ids only` };
                }
                if (call.action === "refresh") {
                    return refreshPreview(refreshable(requiredSettings(jig), call.collection), options.postmanApi);
                }
                const prepared = prepare(contextOf(jig, cache), call);
                return prepared.folder === undefined
                    ? previewOf(prepared.plans[0] as Plan)
                    : previewOfAll(`Folder ${prepared.folder}`, prepared.plans);
            } catch (error) {
                throw asInvalidInput(error);
            }
        },

        async execute(input, call) {
            const parsed = parseCall(input);
            const tag = tagOf();
            switch (parsed.action) {
                case "list":
                case "show":
                    return list(call.jig, parsed, tag);
                case "postman_environments":
                    return environments(call.jig, parsed, call.signal, tag);
                case "refresh":
                    return refresh(call.jig, parsed, call.seen, call.signal, tag);
                default:
                    return send(call.jig, input, parsed, call.seen, call.signal, call.progress?.bind(call), tag);
            }
        },
    };
}
