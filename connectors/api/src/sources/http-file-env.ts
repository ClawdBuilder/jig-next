// The environments of a `.http` collection: `http-client.env.json`, and `http-client.private.env.json`, whose every key
// is a secret. Nested objects become dotted names.
import fs from "node:fs";
import path from "node:path";
import { isObject } from "../engine/values.ts";
import type { Environment, Problem, Variable } from "../model.ts";
import { readText, whyNotRead } from "./files.ts";

export const FILE_MAX_BYTES = 1024 * 1024;
export const PUBLIC_ENV = "http-client.env.json";
export const PRIVATE_ENV = "http-client.private.env.json";

/** Nested objects become dotted names (`{ "client": { "host": "x" } }` is `client.host`), as `{{client.host}}` reads them. */
function flatten(
    value: unknown,
    prefix: string,
    into: Map<string, string>,
    report: (key: string, message: string) => void,
): void {
    if (!isObject(value)) return;
    for (const [key, item] of Object.entries(value)) {
        const name = prefix === "" ? key : `${prefix}.${key}`;
        if (isObject(item)) flatten(item, name, into, report);
        else if (Array.isArray(item))
            report(name, "is a list, which would send one request per element, and that is not supported");
        else if (typeof item === "string" || typeof item === "number" || typeof item === "boolean")
            into.set(name, String(item));
        else if (item === null) into.set(name, "");
    }
}

interface EnvFile {
    shared: Map<string, string>;
    byName: Map<string, Map<string, string>>;
}

function readEnvFile(root: string, name: string, problems: Problem[]): EnvFile | undefined {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) return undefined;
    let raw: unknown;
    try {
        raw = JSON.parse(readText(file, FILE_MAX_BYTES)) as unknown;
    } catch (error) {
        const message = error instanceof SyntaxError ? "is not valid JSON" : whyNotRead(error);
        problems.push({ file: name, key: "", message, level: "error" });
        return undefined;
    }
    if (!isObject(raw)) {
        problems.push({ file: name, key: "", message: "must be an object of environment names", level: "error" });
        return undefined;
    }
    const found: EnvFile = { shared: new Map(), byName: new Map() };
    for (const [environment, values] of Object.entries(raw)) {
        if (environment === "$schema") continue;
        if (!isObject(values)) {
            problems.push({ file: name, key: environment, message: "is not an object of variables", level: "warning" });
            continue;
        }
        const variables = new Map<string, string>();
        const { Security: security, ...rest } = values;
        if (security !== undefined) {
            problems.push({
                file: name,
                key: `${environment}.Security`,
                message: "is not read: {{$auth.token(...)}} is not supported",
                level: "warning",
            });
        }
        flatten(rest, "", variables, (key, message) =>
            problems.push({ file: name, key: `${environment}.${key}`, message, level: "warning" }),
        );
        if (environment === "$shared") for (const [key, value] of variables) found.shared.set(key, value);
        else found.byName.set(environment, variables);
    }
    return found;
}

export function environmentsOf(root: string, problems: Problem[]): Map<string, Environment> {
    const publicFile = readEnvFile(root, PUBLIC_ENV, problems);
    const privateFile = readEnvFile(root, PRIVATE_ENV, problems);
    const names = new Set([...(publicFile?.byName.keys() ?? []), ...(privateFile?.byName.keys() ?? [])]);
    const environments = new Map<string, Environment>();
    for (const name of names) {
        const variables = new Map<string, Variable>();
        for (const [key, value] of publicFile?.shared ?? []) variables.set(key, { value, secret: false });
        for (const [key, value] of publicFile?.byName.get(name) ?? []) variables.set(key, { value, secret: false });
        // Every key of the private file is a secret. A value in the file is not used: a secret comes from api.secrets.
        for (const [key, value] of [...(privateFile?.shared ?? []), ...(privateFile?.byName.get(name) ?? [])]) {
            if (value !== "") {
                problems.push({
                    file: PRIVATE_ENV,
                    key: `${name}.${key}`,
                    message: `is a secret with a value in the file. The value is ignored and never sent; give the secret in api.secrets as "${key}"`,
                    level: "warning",
                });
            }
            variables.set(key, { value: "", secret: true });
        }
        environments.set(name, { name, file: publicFile?.byName.has(name) ? PUBLIC_ENV : PRIVATE_ENV, variables });
    }
    return environments;
}
