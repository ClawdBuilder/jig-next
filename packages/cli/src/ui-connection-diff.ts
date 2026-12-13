// The change a save would make, as a unified diff of the file's text: what the person reads before pressing Save. Both
// texts have been through `hideValues` first, so a credential that is no reference never reaches the page, and a
// URL's user and password never do either.
const CONTEXT = 3;
/** Past this many lines changed in one stretch, the diff is one hunk of "everything here changed". */
const MAX_MIDDLE = 1500;

/** Lines of a text, without the final empty one a line break leaves. */
const linesOf = (text: string): string[] => {
    const all = text.replace(/\r\n/g, "\n").split("\n");
    if (all.at(-1) === "") all.pop();
    return all;
};

type Edit = { kind: " " | "-" | "+"; line: string };

/** The longest common subsequence of two short stretches of lines, as a list of edits. */
function between(a: readonly string[], b: readonly string[]): Edit[] {
    if (a.length > MAX_MIDDLE || b.length > MAX_MIDDLE) {
        return [...a.map((line): Edit => ({ kind: "-", line })), ...b.map((line): Edit => ({ kind: "+", line }))];
    }
    const width = b.length + 1;
    const table = new Uint16Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            table[i * width + j] =
                a[i] === b[j]
                    ? (table[(i + 1) * width + j + 1] as number) + 1
                    : Math.max(table[(i + 1) * width + j] as number, table[i * width + j + 1] as number);
        }
    }
    const edits: Edit[] = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) {
            edits.push({ kind: " ", line: a[i] as string });
            i++;
            j++;
        } else if ((table[(i + 1) * width + j] as number) >= (table[i * width + j + 1] as number)) {
            edits.push({ kind: "-", line: a[i++] as string });
        } else edits.push({ kind: "+", line: b[j++] as string });
    }
    while (i < a.length) edits.push({ kind: "-", line: a[i++] as string });
    while (j < b.length) edits.push({ kind: "+", line: b[j++] as string });
    return edits;
}

/** The edits that turn `before` into `after`, with the lines both share at the two ends kept out of the search. */
function editsOf(before: readonly string[], after: readonly string[]): Edit[] {
    let head = 0;
    while (head < before.length && head < after.length && before[head] === after[head]) head++;
    let tail = 0;
    while (
        tail < before.length - head &&
        tail < after.length - head &&
        before[before.length - 1 - tail] === after[after.length - 1 - tail]
    ) {
        tail++;
    }
    return [
        ...before.slice(0, head).map((line): Edit => ({ kind: " ", line })),
        ...between(before.slice(head, before.length - tail), after.slice(head, after.length - tail)),
        ...before.slice(before.length - tail).map((line): Edit => ({ kind: " ", line })),
    ];
}

/**
 * A unified diff of two texts, three lines of context, with `from` and `to` as the names of the two sides. Empty when
 * the texts hold the same lines. A side that is not there (a first save makes the file) is `undefined`.
 */
export function unifiedDiff(before: string | undefined, after: string, from: string, to: string): string {
    const old = before === undefined ? [] : linesOf(before);
    const edits = editsOf(old, linesOf(after));
    if (!edits.some((edit) => edit.kind !== " ")) return "";
    const out = [`--- ${before === undefined ? "/dev/null" : from}`, `+++ ${to}`];
    let at = 0;
    while (at < edits.length) {
        while (at < edits.length && edits[at]?.kind === " ") at++;
        if (at >= edits.length) break;
        const first = Math.max(0, at - CONTEXT);
        let last = at;
        let end = at;
        // A hunk goes on while another change follows within twice the context.
        for (let i = at; i < edits.length; i++) {
            if (edits[i]?.kind !== " ") {
                last = i;
                end = i;
            } else if (i - last > CONTEXT * 2) break;
        }
        end = Math.min(edits.length, end + 1 + CONTEXT);
        const hunk = edits.slice(first, end);
        const oldStart = edits.slice(0, first).filter((edit) => edit.kind !== "+").length + 1;
        const newStart = edits.slice(0, first).filter((edit) => edit.kind !== "-").length + 1;
        const oldCount = hunk.filter((edit) => edit.kind !== "+").length;
        const newCount = hunk.filter((edit) => edit.kind !== "-").length;
        out.push(
            `@@ -${oldCount === 0 ? oldStart - 1 : oldStart},${oldCount} +${newCount === 0 ? newStart - 1 : newStart},${newCount} @@`,
        );
        for (const edit of hunk) out.push(edit.kind + edit.line);
        at = end;
    }
    return `${out.join("\n")}\n`;
}
