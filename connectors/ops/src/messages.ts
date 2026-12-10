// Sentences more than one tool says, so the words the model reads cannot drift.

/** The sentence for a write whose world changed between the preview and the call. `detail` says what moved. */
export function previewChanged(label: string, detail?: string): string {
    return `${label}: changed since the preview${detail === undefined ? "" : ` (${detail})`}. Nothing was changed; run it again to see the new preview.`;
}

/** The sentence for a call whose environment's kind is no longer the one it was classified in. */
export function kindChanged(label: string, before: string, now: string): string {
    return `${label}: the environment was ${before} when the call was checked and is ${now} now. Nothing was run; run it again.`;
}
