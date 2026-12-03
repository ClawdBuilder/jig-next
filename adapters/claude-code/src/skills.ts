// Copying skills into Claude Code's skills folder, with what overlays add for the connectors in use. A skill folder is
// marked when Jig writes it, and one without the mark that holds something else is the person's: it is never replaced.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { SkillOverlay, SkillSource } from "@clawdbuilder/jig-protocol";
import { readTextIfAny, writeWhole } from "./files.ts";

export const SKILL_MARKER = ".jig-skill";
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const withoutFrontmatter = (text: string): string =>
    text.replace(/^\u{feff}/u, "").replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, "");

function syncFrontmatter(base: string, name: string, overlayNames: readonly string[]): string {
    const clean = base.replace(/^\u{feff}/u, "");
    const match = /^(---\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/.exec(clean);
    if (match === null) return base;
    const [, open, rawBlock = "", close] = match;
    let block = rawBlock.replace(/^name:[ \t]*.*$/m, `name: ${name}`);
    if (overlayNames.length > 0) {
        const note = `Includes ${overlayNames.join(", ")} rules.`;
        block = block.replace(/^description:[ \t]*(.+)$/m, (line, rawValue: string) => {
            const value = rawValue.trim();
            if (value === "" || value.startsWith("|") || value.startsWith(">")) return line;
            if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
                const inner = value.slice(1, -1).trimEnd();
                const sep = inner.endsWith(".") ? " " : ". ";
                return `description: "${inner}${sep}${note.replace(/"/g, '\\"')}"`;
            }
            if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
                const inner = value.slice(1, -1).trimEnd();
                const sep = inner.endsWith(".") ? " " : ". ";
                return `description: '${inner}${sep}${note.replace(/'/g, "''")}'`;
            }
            const sep = value.endsWith(".") ? " " : ". ";
            return `description: ${value}${sep}${note}`;
        });
    }
    return `${open}${block}${close}${clean.slice(match[0].length)}`;
}

interface Prepared {
    /** The folder to copy whole, for a skill that is one. */
    folder: string | undefined;
    target: string;
    text: string;
}

/** A folder without the mark is the person's, unless it is not there or holds nothing. */
function refuseTheirs(target: string, text: string): void {
    if (!existsSync(target) || existsSync(join(target, SKILL_MARKER))) return;
    const there = readTextIfAny(join(target, "SKILL.md"));
    if (there === text || (there === undefined && readdirSync(target).length === 0)) return;
    throw new Error(`${target} holds a skill Jig did not write; rename or remove it to take Jig's`);
}

function prepare(source: SkillSource, overlays: readonly SkillOverlay[], skillsDir: string): Prepared {
    if (!SKILL_NAME.test(source.name)) {
        throw new Error(`"${source.name}" is not a skill name: use letters, digits, "-" and "_"`);
    }
    const folder = statSync(source.path).isDirectory() ? source.path : undefined;
    const rawBase = readFileSync(folder === undefined ? source.path : join(folder, "SKILL.md"), "utf8");
    const matched = overlays.filter((overlay) => overlay.skill === source.name);
    const overlayNames = [...new Set(matched.map((overlay) => overlay.displayName))];
    const base = syncFrontmatter(rawBase, source.name, overlayNames);
    const sections = matched.map((overlay) => {
        const body = withoutFrontmatter(readFileSync(overlay.path, "utf8")).trim();
        return `\n\n## ${overlay.displayName} rules\n\n${body}`;
    });
    const text = sections.length === 0 ? base : `${base.trimEnd()}${sections.join("")}\n`;
    const target = join(skillsDir, source.name);
    refuseTheirs(target, text);
    return { folder, target, text };
}

/** Every skill is checked before the first one is written. */
export function syncSkillsInto(
    skillsDir: string,
    sources: readonly SkillSource[],
    overlays: readonly SkillOverlay[],
): void {
    const prepared = sources.map((source) => prepare(source, overlays, skillsDir));
    for (const { folder, target, text } of prepared) {
        // A skill of the person's with this very text stays theirs: it gets no mark.
        const theirs = existsSync(join(target, "SKILL.md")) && !existsSync(join(target, SKILL_MARKER));
        if (theirs) continue;
        mkdirSync(target, { recursive: true });
        writeWhole(join(target, SKILL_MARKER), "Written by Jig. Its next skill sync replaces this folder's skill.\n");
        if (folder !== undefined) cpSync(folder, target, { recursive: true });
        writeWhole(join(target, "SKILL.md"), text);
    }
}
