// The address of the cluster a deploy goes to, read from the kubeconfig files kubectl will use, so that the review screen shows
// where the command lands and not only what the catalog calls it. A staging environment that was pointed at the production
// cluster by a mistake in the catalog is only visible here. The files are read, never run: kubectl is not started, and
// nothing but the address of one cluster is taken out of them. This is a small reader for the layout kubectl writes (and for
// JSON), not a YAML parser; whatever it cannot read is reported as not known, which is a fact the person can act on.
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_LINE = 2000;

/** What the files say: which cluster a context uses, and where each cluster is. */
interface Layout {
    contexts: Map<string, string>;
    clusters: Map<string, string>;
}

const unquote = (text: string): string => {
    const value = text.replace(/\s+#.*$/, "").trim();
    return /^(["']).*\1$/.test(value) ? value.slice(1, -1) : value;
};

/** The two lists of a kubeconfig written as JSON. */
function fromJson(text: string): Layout {
    const layout: Layout = { contexts: new Map(), clusters: new Map() };
    const root = JSON.parse(text) as
        | Record<string, Array<Record<string, Record<string, unknown> | string>>>
        | undefined;
    for (const entry of root?.clusters ?? []) {
        const server = (entry.cluster as Record<string, unknown> | undefined)?.server;
        if (typeof entry.name === "string" && typeof server === "string") layout.clusters.set(entry.name, server);
    }
    for (const entry of root?.contexts ?? []) {
        const cluster = (entry.context as Record<string, unknown> | undefined)?.cluster;
        if (typeof entry.name === "string" && typeof cluster === "string") layout.contexts.set(entry.name, cluster);
    }
    return layout;
}

/** The `clusters:` and `contexts:` lists of a kubeconfig written as block YAML: each item's name and its server or cluster. */
function fromYaml(text: string): Layout {
    const layout: Layout = { contexts: new Map(), clusters: new Map() };
    let section: "clusters" | "contexts" | undefined;
    let itemAt = -1;
    let fieldAt = -1;
    let name: string | undefined;
    let value: string | undefined;
    const close = (): void => {
        const into = section === "clusters" ? layout.clusters : layout.contexts;
        if (section !== undefined && name !== undefined && value !== undefined && !into.has(name))
            into.set(name, value);
        name = undefined;
        value = undefined;
    };
    for (const line of text.split("\n")) {
        const body = line.trimStart();
        if (body === "" || body.startsWith("#") || line.length > MAX_LINE) continue;
        const indent = line.length - body.length;
        if (indent === 0 && !body.startsWith("-")) {
            close();
            section = body.startsWith("clusters:") ? "clusters" : body.startsWith("contexts:") ? "contexts" : undefined;
            itemAt = -1;
            continue;
        }
        if (section === undefined) continue;
        let field = body;
        let at = indent;
        if (/^-\s/.test(body) && (itemAt < 0 || indent === itemAt)) {
            close();
            itemAt = indent;
            const rest = body.slice(1);
            field = rest.trimStart();
            fieldAt = indent + 1 + (rest.length - field.length);
            at = fieldAt;
        }
        const colon = field.indexOf(":");
        if (colon < 0) continue;
        const key = field.slice(0, colon).trim();
        const scalar = unquote(field.slice(colon + 1));
        if (key === "name" && at === fieldAt) name = scalar;
        else if (key === (section === "clusters" ? "server" : "cluster") && at > fieldAt && value === undefined) {
            value = scalar;
        }
    }
    close();
    return layout;
}

function layoutOf(file: string): Layout | undefined {
    try {
        if (statSync(file).size > MAX_BYTES) return undefined;
        const text = readFileSync(file, "utf8");
        return text.trimStart().startsWith("{") ? fromJson(text) : fromYaml(text);
    } catch {
        return undefined;
    }
}

/** An address as it is shown: scheme, host and port and path, with no user name, password, query or fragment. */
function plainAddress(address: string): string | undefined {
    try {
        const url = new URL(address);
        if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
        const text = `${url.protocol}//${url.host}${url.pathname === "/" ? "" : url.pathname}`;
        return text.length > 200 ? undefined : text;
    } catch {
        return undefined;
    }
}

/**
 * The server address of the cluster of `context`, in the files kubectl reads: the first file that names a context or a
 * cluster wins, as kubectl merges them. With no file named, kubectl's own default under `home` is read. When the address
 * cannot be found the text says so and says why.
 */
export function serverOf(files: readonly string[], context: string, home: string | undefined): string {
    const read = files.length > 0 ? files : home === undefined ? [] : [path.join(home, ".kube", "config")];
    if (read.length === 0) return "not known: no kubeconfig file is named, and the default one is not read";
    const merged: Layout = { contexts: new Map(), clusters: new Map() };
    for (const file of read) {
        const layout = layoutOf(file);
        for (const [key, to] of layout?.contexts ?? []) if (!merged.contexts.has(key)) merged.contexts.set(key, to);
        for (const [key, to] of layout?.clusters ?? []) if (!merged.clusters.has(key)) merged.clusters.set(key, to);
    }
    const cluster = merged.contexts.get(context);
    const address = cluster === undefined ? undefined : merged.clusters.get(cluster);
    if (address === undefined) return `not known: the kubeconfig has no cluster for the context ${context}`;
    return plainAddress(address) ?? "not known: the address in the kubeconfig is not an http or https address";
}
