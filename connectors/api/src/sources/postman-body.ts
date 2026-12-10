// A Postman request body (raw, URL-encoded form, multipart form, a file, GraphQL) read as a `Body`, with the content type Postman
// would send for it and a note for anything left out. A body type this connector cannot send is refused with the reason.
import { isObject } from "../engine/values.ts";
import type { Body, FormField } from "../model.ts";
import { text } from "./postman-values.ts";

const LANGUAGE_TYPES: Readonly<Record<string, string>> = {
    json: "application/json",
    xml: "application/xml",
    html: "text/html",
    text: "text/plain",
    javascript: "application/javascript",
};

interface BodyResult {
    body?: Body;
    /** The content type Postman sends for the body when the request sets none. */
    contentType?: string;
    unsupported?: string;
    notes: string[];
}

type Raw = Record<string, unknown>;

function rawBody(raw: Raw, notes: string[]): BodyResult {
    const content = typeof raw.raw === "string" ? raw.raw : "";
    if (content === "") return { notes };
    const options = isObject(raw.options) && isObject(raw.options.raw) ? raw.options.raw : {};
    const language = typeof options.language === "string" ? options.language : "text";
    const contentType = LANGUAGE_TYPES[language] ?? "text/plain";
    if (language === "json") return { body: { kind: "json", text: content }, contentType, notes };
    const markup = language === "xml" || language === "html" ? language : "text";
    return { body: { kind: "raw", text: content, language: markup }, contentType, notes };
}

/** The items of a form that are on and have a key. */
function formItems(items: unknown): Raw[] {
    if (!Array.isArray(items)) return [];
    return (items as unknown[]).filter(
        (item): item is Raw => isObject(item) && item.disabled !== true && typeof item.key === "string",
    );
}

function urlencodedBody(raw: Raw, notes: string[]): BodyResult {
    const fields: FormField[] = formItems(raw.urlencoded).map((item) => ({
        kind: "text",
        name: item.key as string,
        value: text(item.value) ?? "",
    }));
    if (fields.length === 0) return { notes };
    return {
        body: { kind: "form", encoding: "urlencoded", fields },
        contentType: "application/x-www-form-urlencoded",
        notes,
    };
}

/** The fields one multipart item gives: a text field, or one field for each file chosen. */
function formdataFields(item: Raw, notes: string[]): FormField[] {
    const name = item.key as string;
    const contentType = typeof item.contentType === "string" && item.contentType !== "" ? item.contentType : undefined;
    const typed = contentType === undefined ? {} : { contentType };
    if (item.type !== "file") return [{ kind: "text", name, value: text(item.value) ?? "", ...typed }];
    const sources = Array.isArray(item.src) ? (item.src as unknown[]) : [item.src];
    const files = sources.filter((source): source is string => typeof source === "string" && source !== "");
    if (files.length === 0) notes.push(`the file field "${name}" has no file chosen, so it is left out`);
    return files.map((file) => ({ kind: "file", name, file: { path: file }, ...typed }));
}

function formdataBody(raw: Raw, notes: string[]): BodyResult {
    const fields = formItems(raw.formdata).flatMap((item) => formdataFields(item, notes));
    if (fields.length === 0) return { notes };
    return { body: { kind: "form", encoding: "multipart", fields }, notes };
}

function fileBody(raw: Raw, notes: string[]): BodyResult {
    const src = isObject(raw.file) ? raw.file.src : undefined;
    if (typeof src !== "string" || src === "") {
        notes.push("its body is a file, but no file is chosen, so it has no body");
        return { notes };
    }
    return { body: { kind: "file", file: { path: src } }, notes };
}

function graphqlBody(raw: Raw, notes: string[]): BodyResult {
    const graphql = isObject(raw.graphql) ? raw.graphql : {};
    const query = typeof graphql.query === "string" ? graphql.query : "";
    if (query.trim() === "") return { notes };
    const variables =
        typeof graphql.variables === "string" && graphql.variables.trim() !== "" ? graphql.variables : undefined;
    return {
        body: { kind: "graphql", query, ...(variables === undefined ? {} : { variables }) },
        contentType: "application/json",
        notes,
    };
}

/** How each body mode Postman saves is read. */
const MODES: Readonly<Record<string, (raw: Raw, notes: string[]) => BodyResult>> = {
    raw: rawBody,
    urlencoded: urlencodedBody,
    formdata: formdataBody,
    file: fileBody,
    graphql: graphqlBody,
};

export function bodyOf(raw: unknown): BodyResult {
    const notes: string[] = [];
    if (!isObject(raw) || raw.disabled === true || typeof raw.mode !== "string") return { notes };
    const read = Object.hasOwn(MODES, raw.mode) ? MODES[raw.mode] : undefined;
    if (read === undefined) return { unsupported: `the body type "${raw.mode}" is not sent`, notes };
    return read(raw, notes);
}
