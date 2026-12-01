// The `review` section of jig.json. Jig checks it with `validateReviewSection` when it loads; with errors it hands out no
// section, and the connector runs on its defaults.
import type { JigApi } from "@clawdbuilder/jig-protocol";
import { isObject } from "@clawdbuilder/jig-runtime";

export const SECTION = "review";
const FIELDS = ["openBrowser"];

export interface ReviewSection {
    /** Open the person's browser at the review page when a round starts. Default true; false only where nobody looks. */
    openBrowser: boolean;
}

/** The errors in a raw `review` section, each naming its key. Empty when the section is valid. */
export function validateReviewSection(raw: unknown): string[] {
    if (!isObject(raw)) return ["review: must be an object"];
    const errors = Object.keys(raw)
        .filter((key) => !FIELDS.includes(key))
        .map((key) => `review.${key}: unknown field. Valid keys: ${FIELDS.join(", ")}`);
    if (raw.openBrowser !== undefined && typeof raw.openBrowser !== "boolean") {
        errors.push("review.openBrowser: must be true or false");
    }
    return errors;
}

/** The section with its defaults filled in. */
export function sectionOf(jig: JigApi): ReviewSection {
    const raw = jig.config.section(SECTION);
    const section = isObject(raw) && validateReviewSection(raw).length === 0 ? raw : {};
    return { openBrowser: section.openBrowser !== false };
}
