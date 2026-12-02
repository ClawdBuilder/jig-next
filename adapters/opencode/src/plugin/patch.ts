// The paths an OpenCode `patch` call writes. Its `patchText` is a V4A patch:
//
//   *** Begin Patch
//   *** Environment ID: <id>            (optional, right after the first line)
//   *** Add File: <path>                then lines that start with +
//   *** Delete File: <path>
//   *** Update File: <path>             then @@ hunks, and *** Move to: <path> for a rename
//   *** End of File                     (inside a hunk)
//   *** End Patch
//
// Every line is trimmed before it is read, as OpenCode reads it. Anything this does not understand is refused, so that
// a patch never writes a path that was not judged.

export type PatchPaths = { ok: true; paths: string[] } | { ok: false; reason: string };

const BEGIN = "*** Begin Patch";
const END = "*** End Patch";
const END_OF_FILE = "*** End of File";
const ENVIRONMENT = "*** Environment ID:";
const TARGETS = ["*** Add File:", "*** Delete File:", "*** Update File:", "*** Move to:"];

const refused = (reason: string): PatchPaths => ({ ok: false, reason: `Jig cannot read this patch: ${reason}` });

/** Every file a patch adds, deletes, updates or moves to, each once, in order. */
export function extractPatchPaths(patchText: unknown): PatchPaths {
    if (typeof patchText !== "string") return refused("patchText is not text");
    const lines = patchText.split(/\r?\n/).map((line) => line.trim());
    let index = lines.findIndex((line) => line !== "");
    if (index < 0 || lines[index] !== BEGIN) return refused(`it does not start with "${BEGIN}"`);
    index++;
    if (lines[index]?.startsWith(ENVIRONMENT) === true) index++;
    const paths: string[] = [];
    let ended = false;
    for (; index < lines.length; index++) {
        const line = lines[index] ?? "";
        if (line === END) {
            ended = true;
            index++;
            break;
        }
        if (!line.startsWith("***") || line === END_OF_FILE) continue;
        const header = TARGETS.find((prefix) => line.startsWith(prefix));
        if (header === undefined) return refused("it has a header Jig does not know");
        const path = line.slice(header.length).trim();
        if (path === "") return refused(`"${header}" names no file`);
        if (!paths.includes(path)) paths.push(path);
    }
    if (!ended) return refused(`it does not end with "${END}"`);
    if (lines.slice(index).some((line) => line !== "")) return refused(`there is more after "${END}"`);
    if (paths.length === 0) return refused("it names no file");
    return { ok: true, paths };
}
