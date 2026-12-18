// The plain-text help layout: the root menu at each terminal width, and the renderer's reflow contract.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { COMMAND_FLAGS } from "../src/args.ts";
import { helpFor } from "../src/help.ts";
import { type HelpDoc, isWithinWidth, renderHelp } from "../src/help-render.ts";

const WIDTHS = [40, 60, 80, 88, 120] as const;

function isIndivisible(line: string): boolean {
    const trimmed = line.trim();
    return /^\S+$/.test(trimmed) || /^`[^`]+`$/.test(trimmed);
}

function assertLayout(text: string, width: number): void {
    assert.equal(text.endsWith("\n"), false, "no trailing newline");
    assert.equal(text, text.trim(), "no leading or trailing blank space");
    assert.equal(text.includes("\u001b"), false, "no ANSI escape");
    assert.equal(text.includes("\t"), false, "no tabs");
    for (const line of text.split("\n")) {
        assert.equal(line, line.trimEnd(), `trailing whitespace in ${JSON.stringify(line)}`);
        const leading = line.length - line.trimStart().length;
        if (line.trim() !== "") {
            assert.ok(leading === 0 || leading >= 2, `indent is at least two spaces: ${JSON.stringify(line)}`);
            assert.equal(leading % 2, 0, `indent is in two-space steps: ${JSON.stringify(line)}`);
        }
        if (line.length > width) {
            assert.ok(isIndivisible(line), `line exceeds ${width} columns (${line.length}): ${JSON.stringify(line)}`);
        }
    }
}

describe("the root help menu", () => {
    test("reflows cleanly at every width and keeps the installed name", () => {
        for (const width of WIDTHS) {
            const text = helpFor(undefined, width);
            assertLayout(text, width);
            assert.ok(text.startsWith("Jig • Coding agent tools and controls"));
            assert.ok(text.includes("jig-v2 doctor"));
            assert.ok(text.includes("Usage: jig-v2 <command> [flags]"));
        }
    });

    test("has every command topic reachable and the default is 88 columns", () => {
        const root = helpFor(undefined);
        assert.equal(root, helpFor(undefined, 88));
        assert.match(root, /^ {2}usage {9}What the agents cost in a month/m);
        for (const topic of Object.keys(COMMAND_FLAGS)) {
            assert.match(root, new RegExp(`^  ${topic}(?:\\s|$)`, "m"), topic);
        }
    });
});

describe("the help renderer", () => {
    const doc: HelpDoc = {
        blocks: [
            {
                kind: "usage",
                lines: ["Usage: jig demo [--alpha <value>] [--beta table|json|jsonl|otel] [--gamma <one:two=three>]"],
            },
            {
                kind: "section",
                heading: "Flags:",
                blocks: [
                    {
                        kind: "items",
                        items: [
                            {
                                label: "--alpha <value>",
                                description:
                                    "Set alpha for the session without breaking `--alpha <value>` or `jig demo` commands.",
                            },
                            {
                                label: "--long-option-name <path>",
                                description: "A longer description that reflows with an uncluttered two-space indent.",
                            },
                        ],
                    },
                    {
                        kind: "paragraph",
                        text: "Inline code like `jig help skills sync` stays intact, and /var/lib/example/very-long-directory-name/state.json is indivisible.",
                    },
                    { kind: "lines", lines: ["jig demo --alpha 1", "  nested example"] },
                ],
            },
        ],
    };

    test("reflows prose, option rows and usage at each width while preserving code and examples", () => {
        for (const width of WIDTHS) {
            const text = renderHelp(doc, width);
            assertLayout(text, width);
            assert.equal(isWithinWidth(text, width), true);
            assert.ok(text.startsWith("Usage: jig demo"));
            for (const kept of [
                "--alpha <value>",
                "--long-option-name <path>",
                "[--beta table|json|jsonl|otel]",
                "[--gamma <one:two=three>]",
                "`--alpha <value>`",
                "`jig demo`",
                "`jig help skills sync`",
                "/var/lib/example/very-long-directory-name/state.json",
                "  jig demo --alpha 1",
                "    nested example",
            ]) {
                assert.ok(text.includes(kept), `${width}: ${kept}`);
            }
        }
    });

    test("isWithinWidth rejects an over-wide line with several words", () => {
        assert.equal(isWithinWidth("one two", 5), false);
        assert.equal(isWithinWidth("/one/long/token", 5), true);
        assert.equal(isWithinWidth("`one long code span`", 5), true);
        assert.equal(isWithinWidth("fits", 5), true);
    });
});

describe("every command help topic", () => {
    for (const [name, flags] of Object.entries(COMMAND_FLAGS)) {
        test(`${name} shows examples and every command flag, without overflowing`, () => {
            for (const width of WIDTHS) {
                const text = helpFor(name, width);
                assert.ok(text.startsWith(`Usage: jig-v2 ${name}`));
                assert.match(text, /\nExamples?\n  jig-v2 /);
                assert.doesNotMatch(text, /\bjig /);
                for (const flag of Object.keys(flags)) assert.ok(text.includes(`--${flag}`), flag);
                for (const line of text.split("\n")) {
                    assert.ok(line.length <= width, `${width}: ${line}`);
                    assert.equal(line, line.trimEnd());
                }
            }
        });
    }
    test("documented record kinds include settings and the workbench describes reviewed changes", () => {
        assert.match(helpFor("lens"), /turn or settings/);
        assert.match(helpFor("ui"), /before applying them/);
    });
});
