// Reading JSON with comments, as OpenCode's `opencode.jsonc` is written. Only the doctor reads such a file; Jig never
// writes one.

/** First takes out `//` and `/*` comments, keeping strings whole, then trailing commas before `}` or `]`. */
function withoutComments(text: string): string {
    let out = "";
    let index = 0;
    while (index < text.length) {
        const char = text[index];
        const next = text[index + 1];
        if (char === '"') {
            const start = index;
            index++;
            while (index < text.length && text[index] !== '"') index += text[index] === "\\" ? 2 : 1;
            out += text.slice(start, index + 1);
            index++;
        } else if (char === "/" && next === "/") {
            while (index < text.length && text[index] !== "\n") index++;
        } else if (char === "/" && next === "*") {
            const end = text.indexOf("*/", index + 2);
            index = end < 0 ? text.length : end + 2;
        } else {
            out += char;
            index++;
        }
    }
    return out;
}

/** The text without its comments and trailing commas, so that `JSON.parse` reads it. Strings are kept as they are. */
export function stripJsonComments(text: string): string {
    const clean = withoutComments(text);
    let out = "";
    let index = 0;
    while (index < clean.length) {
        const char = clean[index];
        if (char === '"') {
            const start = index;
            index++;
            while (index < clean.length && clean[index] !== '"') index += clean[index] === "\\" ? 2 : 1;
            out += clean.slice(start, index + 1);
            index++;
        } else if (char === "," && /^\s*[}\]]/.test(clean.slice(index + 1))) {
            index++;
        } else {
            out += char;
            index++;
        }
    }
    return out;
}

/** The value of a JSON or JSONC text. Throws a message that never quotes the text. */
export function parseJsonc(text: string): unknown {
    try {
        return JSON.parse(stripJsonComments(text.replace(/^\u{feff}/u, "")));
    } catch {
        throw new SyntaxError("the file is not valid JSON with comments");
    }
}
