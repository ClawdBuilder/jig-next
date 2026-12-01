export interface BuiltBundle {
    name: string;
    file: string;
    bytes: number;
}

/** Builds the Claude Code plugin's hook and gateway into `outDir`, by default `adapters/claude-code/dist`, and copies the
 *  review page to `review-web/` there; its entry is last, with the folder's total size. */
export function buildClaudePlugin(options?: { outDir?: string }): Promise<BuiltBundle[]>;
