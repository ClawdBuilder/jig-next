// Whether the settings a runtime was made with are still the ones on disk. A runtime reads `jig.json` and the files it extends
// once, which is right for a session and wrong for a program that runs for weeks: a rule tightened since would not hold.
import { loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { Runtime } from "@clawdbuilder/jig-runtime";
import { statSync } from "node:fs";

/** What tells one version of a file from the next. A file that is not there has a version too: it may appear. */
function versionOf(file: string): string {
    try {
        const { ino, size, mtimeMs, ctimeMs } = statSync(file);
        return [ino, size, mtimeMs, ctimeMs].join(":");
    } catch {
        return "missing";
    }
}

const filesOf = (runtime: Runtime): string[] => [...new Set([runtime.configFile.file, ...runtime.config.files])].sort();

export interface ConfigVersion {
    /** Whether the settings changed since this was made. Once true it stays true. */
    changed(): boolean;
}

/**
 * Notes the versions of the files now. Make it before the connectors are registered: registering reads the settings again, so
 * an edit made before that is in what the runtime holds, and an edit after it shows here.
 */
export function configVersion(runtime: Runtime): ConfigVersion {
    const files = filesOf(runtime);
    const { file } = runtime.configFile;
    // A file that could not be read names others that are not in the list, such as an extended file that is gone for a moment.
    // While there is a problem the settings are read whole, and the problem going away is a change too.
    const troubled = runtime.config.problems.length > 0;
    const trouble = (): string => {
        if (!troubled) return "";
        const { files: read, problems } = loadPolicyConfig({ file });
        return JSON.stringify([read, problems]);
    };
    const now = (): string => [...files.map(versionOf), trouble()].join("\n");
    const before = now();
    let changed = false;
    return {
        changed() {
            changed ||= now() !== before || filesOf(runtime).join("\n") !== files.join("\n");
            return changed;
        },
    };
}
