// The page's colours, checked as numbers: text 4.5:1 or more, control outlines and focus rings 3:1 or more, on every surface they
// are drawn on, in both themes. The tokens are read from src/tokens.css, so a changed colour fails here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "vitest";

import pierreDark from "@pierre/theme/pierre-dark";
import pierreLight from "@pierre/theme/pierre-light";

import {
  contrastRatio,
  ensureContrast,
  getSyntaxSurfaces,
  mixColors,
  MIN_SYNTAX_CONTRAST,
  recolorTheme,
  SURFACE_TOKENS,
  type SyntaxMode,
  type SyntaxTheme,
  WORD_SHARE,
} from "./diff/syntaxColors.js";

const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");

function readBlock(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  assert.ok(start >= 0, `${selector} is in tokens.css`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));

  return Object.fromEntries([...body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6});/gi)].map((match) => [match[1] ?? "", match[2] ?? ""]));
}

const THEMES: Record<SyntaxMode, Record<string, string>> = {
  dark: readBlock(':root[data-theme="dark"]'),
  light: readBlock(':root[data-theme="light"]'),
};

function token(mode: SyntaxMode, name: string): string {
  const value = THEMES[mode][name];
  assert.ok(value !== undefined, `--${name} is defined for ${mode}`);

  return value;
}

const SURFACES = ["bg", "surface", "raised"] as const;

for (const mode of ["dark", "light"] as const) {
  describe(`${mode} theme`, () => {
    test("the syntax module's surfaces are the tokens in tokens.css", () => {
      const used = SURFACE_TOKENS[mode];

      assert.equal(used.accent, token(mode, "accent"));
      assert.equal(used.allow, token(mode, "allow"));
      assert.equal(used.allowBg, token(mode, "allow-bg"));
      assert.equal(used.deny, token(mode, "deny"));
      assert.equal(used.denyBg, token(mode, "deny-bg"));
      assert.equal(used.ink, token(mode, "ink-2"));
      assert.equal(used.raised, token(mode, "raised"));
      assert.match(css, new RegExp(`--diff-add-word: color-mix\\(in srgb, var\\(--allow-bg\\) ${Math.round((1 - WORD_SHARE) * 100).toString()}%`));
    });

    test("text is 4.5:1 or more on the surfaces it sits on", () => {
      const pairs: Array<[string, readonly string[]]> = [
        ["ink", [...SURFACES, "select", "code"]],
        ["ink-2", [...SURFACES, "code"]],
        ["muted", [...SURFACES, "select", "code"]],
        ["accent-text", SURFACES],
        ["ask", [...SURFACES, "ask-bg"]],
        ["deny", [...SURFACES, "deny-bg"]],
        ["allow", [...SURFACES, "allow-bg"]],
        ["accent-ink", ["accent"]],
        ["bg", ["ink"]],
      ];

      for (const [foreground, backgrounds] of pairs) {
        for (const background of backgrounds) {
          const ratio = contrastRatio(token(mode, foreground), token(mode, background));

          assert.ok(ratio >= 4.5, `${mode}: --${foreground} on --${background} is ${ratio.toFixed(2)}:1`);
        }
      }
    });

    test("control outlines and focus rings are 3:1 or more", () => {
      for (const surface of SURFACES) {
        for (const line of ["control-line", "focus"]) {
          const ratio = contrastRatio(token(mode, line), token(mode, surface));

          assert.ok(ratio >= 3, `${mode}: --${line} on --${surface} is ${ratio.toFixed(2)}:1`);
        }
      }

      // The lime Approve button and the lime tab are defined by their accent-line outline, which is the lime itself on dark.
      for (const surface of SURFACES) {
        const ratio = contrastRatio(token(mode, "accent-line"), token(mode, surface));

        assert.ok(ratio >= 3, `${mode}: --accent-line on --${surface} is ${ratio.toFixed(2)}:1`);
      }
    });

    test("the diff's gutter numbers and its +/− marks are 4.5:1 or more on their fills", () => {
      const gutter = token(mode, "surface");
      // --diff-add-gutter and --diff-del-gutter: 12% of the ink in the fill; a selected number takes 18% accent.
      assert.match(css, /--diff-add-gutter: color-mix\(in srgb, var\(--allow-bg\) 88%/);
      assert.match(css, /--diff-del-gutter: color-mix\(in srgb, var\(--deny-bg\) 88%/);
      const addGutter = mixColors(token(mode, "allow-bg"), token(mode, "allow"), 0.12);
      const delGutter = mixColors(token(mode, "deny-bg"), token(mode, "deny"), 0.12);
      const pairs: Array<[string, string]> = [
        [token(mode, "muted"), gutter],
        [token(mode, "muted"), token(mode, "raised")],
        [token(mode, "allow"), addGutter],
        [token(mode, "allow"), token(mode, "allow-bg")],
        [token(mode, "deny"), delGutter],
        [token(mode, "deny"), token(mode, "deny-bg")],
        [token(mode, "ink"), mixColors(gutter, token(mode, "accent"), 0.18)],
        [token(mode, "ink"), mixColors(addGutter, token(mode, "accent"), 0.18)],
        [token(mode, "ink"), mixColors(delGutter, token(mode, "accent"), 0.18)],
      ];

      for (const [foreground, background] of pairs) {
        const ratio = contrastRatio(foreground, background);

        assert.ok(ratio >= 4.5, `${mode}: ${foreground} on ${background} is ${ratio.toFixed(2)}:1`);
      }
    });

    test("every syntax colour is readable on every surface code is drawn on", () => {
      const source = (mode === "dark" ? pierreDark : pierreLight) as unknown as SyntaxTheme;
      const recolored = recolorTheme(source, mode, `jig-${mode}`);
      const surfaces = getSyntaxSurfaces(mode);
      const colors = new Set(
        (recolored.tokenColors ?? []).flatMap((rule) => (rule.settings.foreground === undefined ? [] : [rule.settings.foreground])),
      );

      assert.ok(colors.size >= 10, "the theme colours its tokens");
      assert.equal(recolored.name, `jig-${mode}`);
      assert.equal(recolored.colors?.["editor.background"], token(mode, "raised"));

      for (const color of colors) {
        for (const surface of surfaces) {
          const ratio = contrastRatio(color, surface);

          assert.ok(ratio >= 4.5, `${mode}: ${color} on ${surface} is ${ratio.toFixed(2)}:1`);
        }
      }
    });
  });
}

describe("moving a colour until it can be read", () => {
  test("leaves a colour that already reads, and moves one that does not toward the contrasting end", () => {
    const surfaces = ["#f7f7f2"];

    assert.equal(ensureContrast("#2a2a26", surfaces, 4.6, "light"), "#2a2a26");

    const darker = ensureContrast("#199f43", surfaces, 4.6, "light");

    assert.notEqual(darker, "#199f43");
    assert.ok(contrastRatio(darker, "#f7f7f2") >= 4.6);
  });

  test("the Pierre light theme alone would fail, so the module is needed", () => {
    const strings = contrastRatio("#199f43", mixColors(SURFACE_TOKENS.light.allowBg, SURFACE_TOKENS.light.allow, WORD_SHARE));

    assert.ok(strings < MIN_SYNTAX_CONTRAST);
  });
});
