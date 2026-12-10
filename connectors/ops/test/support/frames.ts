// Reads the frames in a result of the runtime tool, so that a test says what the model sees outside them and inside them.
// A frame is what framing.ts writes: an introduction that names the tag, a begin marker, the lines, and an end marker.
import assert from "node:assert/strict";

export interface Framed {
    /** The tag of the markers. */
    tag: string;
    /** What the markers say the text is: `runtime log`. */
    what: string;
    /** The sentence under which the lines stand, which says whose they are. */
    intro: string;
    /** The lines between the markers. */
    lines: string[];
    /** The lines of the result before the introduction. */
    before: string[];
    /** The lines of the result after the end marker. */
    after: string[];
}

const BEGIN = /^--- begin untrusted (.+) ([a-z]{8}) ---$/;

/** Every frame in a result, in order. */
export function framesOf(text: string): Framed[] {
    const all = text.split("\n");
    const found: Framed[] = [];
    let end = 0;
    for (let at = 0; at < all.length; at++) {
        const begin = BEGIN.exec(all[at] ?? "");
        if (begin === null) continue;
        const [, what = "", tag = ""] = begin;
        const closing = `--- end untrusted ${what} ${tag} ---`;
        const stop = all.indexOf(closing, at + 1);
        assert.notEqual(stop, -1, `the frame ${what} ${tag} is never closed`);
        found.push({
            tag,
            what,
            intro: all[at - 1] ?? "",
            lines: all.slice(at + 1, stop),
            before: all.slice(end, Math.max(end, at - 1)),
            after: all.slice(stop + 1),
        });
        end = stop + 1;
        at = stop;
    }
    return found;
}

/** The one frame of a result, which names its tag once in its introduction and once in each marker, and no other tag. */
export function oneFrame(text: string): Framed {
    const frames = framesOf(text);
    assert.equal(frames.length, 1, `expected one frame in:\n${text}`);
    const [only] = frames as [Framed];
    assert.ok(only.intro.includes(`tagged ${only.tag} `), `the introduction names the tag: ${only.intro}`);
    const tags = new Set(
        [...text.matchAll(/^--- (?:begin|end) untrusted .+ ([a-z]{8}) ---$/gm)].map((match) => match[1]),
    );
    assert.deepEqual([...tags], [only.tag], "one tag in the whole result");
    return only;
}
