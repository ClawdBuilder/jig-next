// What a deploy or a rollback leaves behind for whoever reads the record of the call: a structured object and a few scalar
// facts that say what was done, to which service and environment, with which version and revision, when, and how it ended.
// Nothing here is free text: a version longer than a fact may hold is cut and its digest is added, so that two long versions
// that start alike are still told apart.
import { createHash } from "node:crypto";
import type { Facts } from "@clawdbuilder/jig-protocol";
import type { Plan } from "./plan.ts";
import type { RecordedOutcome } from "./records.ts";

/** The longest version that data and facts hold whole. Facts drop longer strings. */
export const VERSION_CHARS = 64;

/** The revision helm printed for an upgrade (`REVISION: 5`), or undefined when it printed none. */
export function revisionPrinted(stdout: string): number | undefined {
    const found = /^REVISION:\s*(\d{1,9})\s*$/m.exec(stdout);
    return found === null ? undefined : Number(found[1]);
}

/** The version as data holds it: whole up to 64 characters, else cut, with the sha256 of the whole one. */
function versionOf(version: string | undefined): { version: string | null; versionDigest?: string } {
    if (version === undefined) return { version: null };
    if (version.length <= VERSION_CHARS) return { version };
    return {
        version: version.slice(0, VERSION_CHARS),
        versionDigest: createHash("sha256").update(version).digest("hex"),
    };
}

/** The revision a call started or went back to: the one a rollback names, else the one helm printed. */
function revisionOf(plan: Plan, stdout: string): number | null {
    return plan.revision ?? revisionPrinted(stdout) ?? null;
}

/** What `deploy` hands back as its data, for a deploy or a rollback that was started. */
export function deployData(plan: Plan, outcome: RecordedOutcome, at: number, stdout: string): Record<string, unknown> {
    return {
        kind: "ops.deploy",
        service: plan.env.service,
        environment: plan.env.name,
        ...versionOf(plan.version),
        at: new Date(at).toISOString(),
        outcome,
        revision: revisionOf(plan, stdout),
    };
}

/** The facts of the call's record: the same scalars, and the method. A version or revision that is not known is left out. */
export function deployFacts(plan: Plan, outcome: RecordedOutcome, stdout = ""): Facts {
    const { version, versionDigest } = versionOf(plan.version);
    const revision = revisionOf(plan, stdout);
    return {
        service: plan.env.service,
        environment: plan.env.name,
        method: plan.method,
        outcome,
        ...(version === null ? {} : { version }),
        ...(versionDigest === undefined ? {} : { versionDigest }),
        ...(revision === null ? {} : { revision }),
    };
}
