// Small helpers the policy modules share.

/** A plain object: not null, and not an array. */
export function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function editDistance(a: string, b: string): number {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        let previous = row[0] as number;
        row[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const current = row[j] as number;
            const swap = previous + (a[i - 1] === b[j - 1] ? 0 : 1);
            row[j] = Math.min((row[j] as number) + 1, (row[j - 1] as number) + 1, swap);
            previous = current;
        }
    }
    return row[b.length] as number;
}

/** The problem with a field a section does not have: the closest valid name within two edits, and every valid name. */
export function unknownFieldMessage(key: string, valid: readonly string[]): string {
    let near: string | undefined;
    let best = 3;
    for (const name of valid) {
        const distance = editDistance(key.toLowerCase(), name.toLowerCase());
        if (distance < best) {
            near = name;
            best = distance;
        }
    }
    const hint = near === undefined ? "" : ` Did you mean "${near}"?`;
    return `unknown field.${hint} Valid keys: ${valid.join(", ")}`;
}
