import type { Body, FormField } from "../model.ts";

export interface Block {
    /** The first line of the block, 1-based. */
    line: number;
    /** The text after `###` on the line that opened the block. */
    heading: string;
    lines: string[];
}

export function splitBlocks(text: string): Block[] {
    const blocks: Block[] = [{ line: 1, heading: "", lines: [] }];
    text.split(/\r?\n/).forEach((line, index) => {
        const separator = /^#{3,}\s*(.*)$/.exec(line);
        if (separator !== null) blocks.push({ line: index + 2, heading: (separator[1] as string).trim(), lines: [] });
        else (blocks.at(-1) as Block).lines.push(line);
    });
    return blocks;
}

const HEADER = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+)\s*:\s*(.*)$/;
const COMMENT = /^(?:#|\/\/)/;
/** The line that ends a body: a response handler, a response file, or a reference to an earlier response. */
const AFTER_BODY = /^(?:<>|>>?!?)(?:\s|$)/;

/** A request read from a block, before its file's variables and the collection's environments are known. */
export interface Parsed {
    name: string | undefined;
    heading: string;
    line: number;
    method: string;
    url: string;
    headers: Array<[string, string]>;
    bodyLines: string[];
    prerequest: boolean;
    handler: boolean;
    saved: boolean;
}

/** The lines before the request line: comments (some are annotations), variables, and a pre-request script. */
function readPreamble(
    lines: readonly string[],
    variables: Map<string, string>,
): { next: number; name: string | undefined; prerequest: boolean } {
    let name: string | undefined;
    let prerequest = false;
    let i = 0;
    for (; i < lines.length; i++) {
        const trimmed = (lines[i] as string).trim();
        if (trimmed === "") continue;
        if (COMMENT.test(trimmed)) {
            const annotation = /^(?:#|\/\/)\s*@([\w-]+)(?:\s+(.*))?$/.exec(trimmed);
            if (annotation?.[1] === "name") name = (annotation[2] ?? "").replace(/^=\s*/, "").trim() || undefined;
            continue;
        }
        const variable = /^@([^\s=]+)\s*=\s*(.*)$/.exec(trimmed);
        if (variable !== null) {
            variables.set(variable[1] as string, (variable[2] as string).trim());
            continue;
        }
        if (!/^<\s*\{%/.test(trimmed)) break;
        prerequest = true;
        while (i < lines.length && !(lines[i] as string).includes("%}")) i++;
    }
    return { next: i, name, prerequest };
}

/** The request line, with the lines below it that continue a long address: indented, or starting with ? or &. */
function readRequestLine(lines: readonly string[], start: number): { requestLine: string; next: number } {
    let requestLine = (lines[start] as string).trim();
    let i = start + 1;
    for (; i < lines.length; i++) {
        const next = lines[i] as string;
        if (next.trim() === "" || !(/^\s/.test(next) || /^[?&]/.test(next))) break;
        requestLine += next.trim();
    }
    return { requestLine, next: i };
}

/** The headers, up to a blank line or a line that is not a header. A comment among them is skipped. */
function readHeaders(lines: readonly string[], start: number): { headers: Array<[string, string]>; next: number } {
    const headers: Array<[string, string]> = [];
    let i = start;
    for (; i < lines.length; i++) {
        const line = lines[i] as string;
        if (line.trim() === "") break;
        if (COMMENT.test(line.trim())) continue;
        const header = HEADER.exec(line);
        if (header === null) break;
        headers.push([header[1] as string, (header[2] as string).trim()]);
    }
    return { headers, next: i };
}

/** "GET https://..."; a request line that is only an address is a GET. A method is written in capitals. */
function methodAndUrl(requestLine: string): { method: string; url: string } {
    const parts = /^([A-Za-z]+)\s+(\S.*)$/.exec(requestLine);
    const method = parts !== null && parts[1] === parts[1]?.toUpperCase() ? (parts[1] as string) : undefined;
    const address = method === undefined ? requestLine : (parts?.[2] as string);
    return { method: method ?? "GET", url: address.replace(/\s+HTTP\/[\d.]+$/i, "").trim() };
}

export function parseBlock(block: Block, variables: Map<string, string>): Parsed | undefined {
    const lines = block.lines;
    const { next: afterPreamble, name, prerequest } = readPreamble(lines, variables);
    if (afterPreamble >= lines.length) return undefined;
    const { requestLine, next: afterRequest } = readRequestLine(lines, afterPreamble);
    const { headers, next: afterHeaders } = readHeaders(lines, afterRequest);

    let i = afterHeaders;
    while (i < lines.length && (lines[i] as string).trim() === "") i++;
    const bodyLines: string[] = [];
    for (; i < lines.length && !AFTER_BODY.test(lines[i] as string); i++) bodyLines.push(lines[i] as string);
    while (bodyLines.length > 0 && (bodyLines.at(-1) as string).trim() === "") bodyLines.pop();

    // What follows the body: a response handler ("> ..."), a file the response is saved to (">> ..."), a reference to an
    // earlier response ("<> ..."). None of them changes what is sent.
    const trailer = lines.slice(i);
    const handler = trailer.some((line) => /^>\s/.test(line) && !line.startsWith(">>"));
    const saved = trailer.some((line) => line.startsWith(">>"));
    const { method, url } = methodAndUrl(requestLine);
    return {
        name,
        heading: block.heading,
        line: block.line,
        method,
        url,
        headers,
        bodyLines,
        prerequest,
        handler,
        saved,
    };
}

export const contentTypeOf = (headers: ReadonlyArray<readonly [string, string]>): string =>
    (headers.find(([name]) => name.toLowerCase() === "content-type")?.[1] ?? "").toLowerCase();

interface BodyResult {
    body?: Body;
    unsupported?: string;
}

/** A multipart body written out in the file, with its boundary, read into parts. */
function multipartOf(lines: readonly string[], boundary: string): BodyResult {
    const fields: FormField[] = [];
    let current: { head: string[]; content: string[]; inHead: boolean } | undefined;
    const finish = (): string | undefined => {
        if (current === undefined) return undefined;
        const head = new Map<string, string>(
            current.head.flatMap((line): Array<[string, string]> => {
                const match = HEADER.exec(line);
                return match === null ? [] : [[(match[1] as string).toLowerCase(), (match[2] as string).trim()]];
            }),
        );
        const disposition = head.get("content-disposition") ?? "";
        const field = /\bname="([^"]*)"/.exec(disposition)?.[1];
        if (field === undefined) return "a part of the multipart body has no name";
        const contentType = head.get("content-type");
        const content = [...current.content];
        while (content.length > 0 && (content.at(-1) as string).trim() === "") content.pop();
        const include = content.length === 1 ? /^<\s+(\S.*)$/.exec((content[0] as string).trim()) : null;
        const filename = /\bfilename="([^"]*)"/.exec(disposition)?.[1];
        if (include !== null) {
            fields.push({
                kind: "file",
                name: field,
                file: { path: include[1] as string },
                ...(filename === undefined ? {} : { filename }),
                ...(contentType === undefined ? {} : { contentType }),
            });
        } else {
            fields.push({
                kind: "text",
                name: field,
                value: content.join("\r\n"),
                ...(contentType === undefined ? {} : { contentType }),
            });
        }
        return undefined;
    };
    for (const line of lines) {
        if (line === `--${boundary}` || line === `--${boundary}--`) {
            const problem = finish();
            if (problem !== undefined) return { unsupported: problem };
            current = line.endsWith("--") ? undefined : { head: [], content: [], inHead: true };
            if (current === undefined) break;
        } else if (current !== undefined) {
            if (current.inHead) {
                if (line.trim() === "") current.inHead = false;
                else current.head.push(line);
            } else {
                current.content.push(line);
            }
        }
    }
    if (fields.length === 0) return { unsupported: "its multipart body has no parts" };
    return { body: { kind: "form", encoding: "multipart", fields, boundary } };
}

export function bodyOf(
    lines: readonly string[],
    headers: ReadonlyArray<readonly [string, string]>,
    graphql: boolean,
): BodyResult {
    if (lines.length === 0) return {};
    const text = lines.join("\n");
    const include = /^<(@?)\s+(\S.*)$/.exec(text.trim());
    if (include !== null && !text.includes("\n")) {
        if (include[1] === "@")
            return { unsupported: "`<@` (variables inside the included file) is not supported; use `<`" };
        return { body: { kind: "file", file: { path: include[2] as string } } };
    }
    if (graphql) {
        // The query, then after a blank line a JSON object of variables. The last blank line that is followed by an object
        // splits them, because a query may have blank lines in it.
        let at = -1;
        lines.forEach((line, index) => {
            const after = lines
                .slice(index + 1)
                .join("\n")
                .trim();
            if (index > 0 && line.trim() === "" && after.startsWith("{") && after.endsWith("}")) at = index;
        });
        const query = (at < 0 ? lines : lines.slice(0, at)).join("\n").trim();
        const variables =
            at < 0
                ? ""
                : lines
                      .slice(at + 1)
                      .join("\n")
                      .trim();
        return { body: { kind: "graphql", query, ...(variables === "" ? {} : { variables }) } };
    }
    const type = contentTypeOf(headers);
    if (type.startsWith("multipart/")) {
        const boundary = /boundary="?([^";\s]+)"?/i.exec(
            headers.find(([name]) => name.toLowerCase() === "content-type")?.[1] ?? "",
        )?.[1];
        if (boundary === undefined) return { unsupported: "its multipart body names no boundary in Content-Type" };
        return multipartOf(lines, boundary);
    }
    if (type.includes("x-www-form-urlencoded")) {
        // A long form is written on several lines; they are one line to the server.
        return { body: { kind: "raw", text: lines.map((line) => line.trim()).join(""), language: "urlencoded" } };
    }
    if (type.includes("json")) return { body: { kind: "json", text } };
    if (type.includes("xml")) return { body: { kind: "raw", text, language: "xml" } };
    if (type.includes("html")) return { body: { kind: "raw", text, language: "html" } };
    return { body: { kind: "raw", text, language: "text" } };
}

export function bodyTexts(body: Body | undefined): string[] {
    if (body === undefined) return [];
    switch (body.kind) {
        case "raw":
        case "json":
            return [body.text];
        case "file":
            return [];
        case "graphql":
            return [body.query, ...(body.variables === undefined ? [] : [body.variables])];
        case "form":
            return body.fields.flatMap((field) => (field.kind === "text" ? [field.value] : []));
    }
}
