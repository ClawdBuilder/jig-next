export interface BuiltBundle {
    name: string;
    file: string;
    bytes: number;
}

/** Builds the Claude Code plugin's hook and gateway into `outDir`, by default `adapters/claude-code/dist`. */
export function buildClaudePlugin(options?: { outDir?: string }): Promise<BuiltBundle[]>;
