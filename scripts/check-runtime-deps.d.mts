/** The workspace packages published as a bundle. */
export const BUNDLED: Set<string>;
/** The bare imports of a file, with their line numbers. */
export function bareImports(text: string): { specifier: string; line: number }[];
export function check(root: string): { files: number; imports: number; problems: string[] };
