// `.http` files: the request files of JetBrains IDEs, the VS Code REST Client and Visual Studio, kept in a folder in git.
//
// What is read: requests separated by `###` and named by `# @name` (or `// @name`, or the text after `###`); a request is a
// method and address, headers, a blank line and a body. `{{variables}}` and `@name = value` lines; the bodies in text, JSON,
// URL-encoded form, multipart form and GraphQL; `< ./file` includes; `Authorization: Basic user password`. Environments come
// from `http-client.env.json`, and from `http-client.private.env.json`, whose every key is a secret.
// What is never done: a script is not run. A pre-request script (`< {% ... %}`) refuses the request by name, a response
// handler (`> {% ... %}`) is ignored with a note. WebSocket and gRPC requests are listed and refused as unsupported.
import fs from "node:fs";
import path from "node:path";
import { CREDENTIAL_HEADERS, declaredSecrets } from "../model.ts";
import type { Auth, Collection, Problem, SavedRequest } from "../model.ts";
import { unsupportedVariable, variablesIn } from "../template.ts";
import { expandHome, readFailure, readText, whyNotRead } from "./files.ts";
import { environmentsOf, FILE_MAX_BYTES } from "./http-file-env.ts";
import { bodyOf, bodyTexts, contentTypeOf, parseBlock, splitBlocks } from "./http-file-parse.ts";
import type { Parsed } from "./http-file-parse.ts";
import type { Places, Source } from "./source.ts";

export interface HttpConfig {
    folder: string;
}

const MAX_FILES = 500;
const SENT_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]);

function check(
    entry: Readonly<Record<string, unknown>>,
    at: string,
    errors: string[],
    places: Places,
): HttpConfig | undefined {
    const before = errors.length;
    for (const key of Object.keys(entry)) if (key !== "http") errors.push(`${at}.${key}: unknown field`);
    const value = entry.http;
    let folder: string | undefined;
    if (typeof value !== "string" || value.trim() === "" || value.length > 1000 || value.includes("\0")) {
        errors.push(`${at}.http: must be the path of a folder of .http files`);
    } else if (!path.isAbsolute(expandHome(value.trim(), places.home))) {
        errors.push(`${at}.http: must be an absolute path or start with ~/`);
    } else {
        folder = path.normalize(expandHome(value.trim(), places.home));
    }
    return errors.length > before || folder === undefined ? undefined : { folder };
}

// ---------------------------------------------------------------------------------------------------------------------
// Request files

/** Every `.http` and `.rest` file below the folder, in a fixed order. Links are not followed. */
function findFiles(root: string, problems: Problem[]): string[] {
    const found: string[] = [];
    const visit = (directory: string): void => {
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(directory, { withFileTypes: true });
        } catch (error) {
            problems.push({
                file: path.relative(root, directory) || ".",
                key: "",
                message: readFailure(error),
                level: "error",
            });
            return;
        }
        for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
            if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
            const full = path.join(directory, entry.name);
            if (entry.isSymbolicLink()) {
                problems.push({
                    file: path.relative(root, full),
                    key: "",
                    message: "is a link, and links are not followed",
                    level: "warning",
                });
            } else if (entry.isDirectory()) {
                visit(full);
            } else if (entry.isFile() && /\.(?:http|rest)$/i.test(entry.name)) {
                found.push(full);
            }
        }
    };
    visit(root);
    if (found.length > MAX_FILES) {
        const message = `holds more than ${MAX_FILES} request files; only the first ${MAX_FILES} are read`;
        problems.push({ file: ".", key: "", message, level: "warning" });
    }
    return found.slice(0, MAX_FILES);
}

interface Reading {
    collection: string;
    secretNames: ReadonlySet<string>;
}

/** The user name and password of `Basic user password` or `Basic user:password`; none for an encoded credential. */
function basicCredentials(
    first: string,
    second: string | undefined,
): { username: string; password: string } | undefined {
    if (second !== undefined) return { username: first, password: second };
    const colon = first.indexOf(":");
    return colon < 0 ? undefined : { username: first.slice(0, colon), password: first.slice(colon + 1) };
}

function requestOf(
    parsed: Parsed,
    file: string,
    position: number,
    fileVariables: ReadonlyMap<string, string>,
    reading: Reading,
): SavedRequest {
    const folder = [
        ...path
            .dirname(file)
            .split(path.sep)
            .filter((part) => part !== "." && part !== ""),
        path.basename(file),
    ];
    const notes: string[] = [];
    let headers = [...parsed.headers];
    let method = parsed.method;
    let auth: Auth = { kind: "none" };
    let unsupported: string | undefined;

    // `GRAPHQL <address>` (JetBrains) and `X-Request-Type: GraphQL` (VS Code) both post a query and its variables as JSON.
    const typed = headers.find(([name]) => name.toLowerCase() === "x-request-type");
    const graphql = method === "GRAPHQL" || (typed !== undefined && typed[1].toLowerCase() === "graphql");
    if (typed !== undefined) headers = headers.filter((header) => header !== typed);
    if (method === "GRAPHQL") {
        method = "POST";
        if (contentTypeOf(headers) === "") headers.push(["Content-Type", "application/json"]);
    }

    // `Authorization: Basic user password` (and `user:password`) is a sign-in; the tool builds the header.
    const authorization = headers.find(([name]) => name.toLowerCase() === "authorization");
    if (authorization !== undefined) {
        const basic = /^Basic\s+(\S+)(?:\s+(\S+))?$/i.exec(authorization[1]);
        const credentials = basic === null ? undefined : basicCredentials(basic[1] as string, basic[2]);
        if (credentials !== undefined) {
            auth = { kind: "basic", ...credentials };
            headers = headers.filter((header) => header !== authorization);
        } else if (/^Digest\b/i.test(authorization[1])) {
            unsupported = "Digest authentication is not sent";
        }
    }

    const body = bodyOf(parsed.bodyLines, headers, graphql);
    const authTexts = auth.kind === "basic" ? [auth.username, auth.password] : [];
    const variables = variablesIn(
        parsed.url,
        ...headers.map(([, value]) => value),
        ...bodyTexts(body.body),
        ...authTexts,
    );
    const signsIn = variablesIn(
        ...authTexts,
        ...headers.filter(([name]) => CREDENTIAL_HEADERS.has(name.toLowerCase())).map(([, value]) => value),
    );

    const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(parsed.url)?.[1]?.toLowerCase();
    if (method === "WEBSOCKET" || method === "GRPC") {
        unsupported ??= `${method} is not plain HTTP, and only HTTP is sent`;
    } else if (!SENT_METHODS.has(method)) {
        unsupported ??= `the method ${method} is not sent (GET, HEAD, OPTIONS, POST, PUT, PATCH and DELETE are)`;
    }
    if (scheme !== undefined && scheme !== "http" && scheme !== "https") {
        unsupported ??= `the address uses ${scheme}://, and only http and https are sent (not WebSocket, gRPC or MQTT)`;
    }
    unsupported ??= body.unsupported;
    unsupported ??= unsupportedVariable(variables);
    if (parsed.handler) notes.push("its response handler script is ignored (scripts never run)");
    if (parsed.saved) notes.push("its response is not saved to a file");

    const name = parsed.name ?? (parsed.heading !== "" ? parsed.heading : `${path.basename(file)}#${position}`);
    return {
        collection: reading.collection,
        folder,
        name,
        origin: `${file} (line ${parsed.line})`,
        method,
        url: parsed.url,
        headers,
        ...(body.body === undefined ? {} : { body: body.body }),
        auth,
        variables,
        secrets: variables.filter((variable) => reading.secretNames.has(variable)),
        signsIn,
        defaults: fileVariables,
        scripts: { prerequest: parsed.prerequest, ...(parsed.prerequest ? { where: "the request" } : {}) },
        ...(unsupported === undefined ? {} : { unsupported }),
        notes,
    };
}

function load(config: HttpConfig, name: string): Collection {
    const problems: Problem[] = [];
    const root = config.folder;
    const environments = environmentsOf(root, problems);
    const secretNames = declaredSecrets(environments.values());
    const reading: Reading = { collection: name, secretNames };

    const requests: SavedRequest[] = [];
    if (!fs.existsSync(root)) {
        problems.push({ file: ".", key: "", message: "the folder does not exist", level: "error" });
    } else {
        for (const file of findFiles(root, problems)) {
            const relative = path.relative(root, file);
            let text: string;
            try {
                text = readText(file, FILE_MAX_BYTES);
            } catch (error) {
                problems.push({ file: relative, key: "", message: whyNotRead(error), level: "error" });
                continue;
            }
            // The variables a file defines with `@name = value` belong to every request in it.
            const fileVariables = new Map<string, string>();
            const parsed = splitBlocks(text).flatMap((block) => parseBlock(block, fileVariables) ?? []);
            parsed.forEach((request, index) => {
                requests.push(requestOf(request, relative, index + 1, fileVariables, reading));
            });
        }
    }
    return { name, root, requests, environments, variables: new Map(), auth: { kind: "none" }, problems };
}

export const httpFile: Source<HttpConfig> = {
    kind: "http",
    check,
    load,
    watched: (config) => [config.folder],
};
