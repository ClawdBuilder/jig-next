// The framing every result with database content has: a warning, then the lines between two markers tagged with the
// call's tag. Tests make the tag TEST_TAG, build the expected text with it, and read the lines back out of a result.
import { framed } from "../src/render.ts";
import type { Untrusted } from "../src/render.ts";

/** The tag the test harness gives the connector, so that a result's text is known before the call. */
export const TEST_TAG = "testtagx";

/** The header and the lines as the model gets them. */
export const framedText = (head: string, lines: readonly string[], what: Untrusted = "documents"): string =>
    [head, ...framed(lines, what, TEST_TAG)].join("\n");

/** The lines between the markers of a result, or none when there are no markers. */
export function between(text: string): string[] {
    const lines = text.split("\n");
    const begin = lines.findIndex((line) => /^--- begin untrusted /.test(line));
    const end = lines.findIndex((line) => /^--- end untrusted /.test(line));
    return begin < 0 || end < begin ? [] : lines.slice(begin + 1, end);
}
