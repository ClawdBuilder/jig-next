// How the diff library is dressed in the page's design language. The library draws inside a shadow root, so the page's own
// stylesheet cannot reach it; its `unsafeCSS` option puts this text in the library's last style layer, where it wins over
// the library's. Custom properties (`--bg`, `--allow-bg`, …) inherit through the shadow boundary, so this text uses the
// page's tokens and follows the light and dark themes without a second copy of any colour (src/tokens.css).
//
// What it sets: the code font (JetBrains Mono, ligatures off), the code well and gutter, added and removed lines as the allow
// and deny fills with their changed words, a selection as the accent at low strength, the "+" gutter button as a lime square,
// square corners and 1 px rules, no gradients (the empty side of a split diff is a flat fill, not hatching), and a focus ring.
export const REVIEW_DIFF_CSS = `
:host {
  --diffs-font-family: var(--mono);
  --diffs-header-font-family: var(--sans);
  --diffs-font-size: 12.5px;
  --diffs-line-height: 20px;
  --diffs-font-features: "calt" 0, "liga" 0;
  --diffs-tab-size: 2;
  --diffs-gap-block: 0px;
  --diffs-gap-inline: 0px;
  --diffs-gap-style: 1px solid var(--line);
  --diffs-bg: var(--diff-bg);
  --diffs-fg: var(--ink-2);
  --diffs-fg-number-override: var(--muted);
  --diffs-bg-context-override: var(--surface);
  --diffs-bg-context-gutter-override: var(--surface);
  --diffs-bg-separator-override: var(--surface);
  --diffs-bg-buffer-override: var(--surface);
  --diffs-addition-color-override: var(--allow);
  --diffs-deletion-color-override: var(--deny);
  --diffs-bg-addition-emphasis-override: var(--diff-add-word);
  --diffs-bg-deletion-emphasis-override: var(--diff-del-word);
  --diffs-selection-base: var(--accent);
  --diffs-selection-number-fg: var(--ink);
}

*, *::before, *::after { border-radius: 0; }

/* The gutter sits on the surface tone; added and removed lines are the allow and deny fills, a little stronger in the gutter. */
[data-gutter-buffer], [data-column-number] { --diffs-computed-decoration-bg: var(--diff-gutter); }
[data-line][data-line-type="change-addition"], [data-no-newline][data-line-type="change-addition"] { --diffs-computed-diff-line-bg: var(--diff-add); }
[data-line][data-line-type="change-deletion"], [data-no-newline][data-line-type="change-deletion"] { --diffs-computed-diff-line-bg: var(--diff-del); }
[data-column-number][data-line-type="change-addition"], [data-gutter-buffer][data-line-type="change-addition"] { --diffs-computed-diff-line-bg: var(--diff-add-gutter); }
[data-column-number][data-line-type="change-deletion"], [data-gutter-buffer][data-line-type="change-deletion"] { --diffs-computed-diff-line-bg: var(--diff-del-gutter); }

/* A selection is the accent mixed into the line: 10% on code, 12% on its number. Kept light so syntax colours stay
   readable on it (src/diff/syntaxColors.ts). */
[data-selected-line]:is([data-line], [data-line-annotation], [data-no-newline]) { --mix-selection-light: 90%; --mix-selection-dark: 90%; }
[data-selected-line]:is([data-column-number], [data-gutter-buffer]) { --mix-selection-light: 88%; --mix-selection-dark: 88%; }
/* The "+" button that starts a comment: a lime square with a black glyph, outlined in the accent line so it shows on paper. */
[data-utility-button] {
  background-color: var(--accent);
  border: 1px solid var(--accent-line);
  color: var(--accent-ink);
}

/* No hatching: the empty side of a split diff is a flat surface. Split halves are divided by one 1 px rule. */
[data-content-buffer] { background-color: var(--surface); background-image: none; }
[data-diff-type="split"] [data-additions] { border-left: 1px solid var(--line); }
[data-diff-type="split"] [data-deletions] { border-right: 0; }

[data-separator] { font-family: var(--sans); font-size: 12px; }
[data-separator="line-info"] { height: 28px; }

button:focus-visible, [tabindex]:focus-visible, code:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
`;
