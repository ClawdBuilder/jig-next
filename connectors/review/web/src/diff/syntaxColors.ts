// Syntax colours that can be read. The diff library's Pierre themes are written for a white or black page: on paper-coloured
// light surfaces and on the green and red line fills, several of their colours fall under 4.5:1 (strings are 3:1, constants
// under 2:1). The page keeps each theme's hues and scopes and moves only the lightness of each colour, as far as it takes to
// reach 4.6:1 on every surface code is drawn on: the code well, the added and removed lines, their changed words, a selected
// line and a hovered line, in that theme.

type Rgb = readonly [number, number, number];

export type SyntaxMode = "dark" | "light";

/** The tokens the surfaces come from. `src/contrast.test.ts` checks they are the values in `src/tokens.css`. */
export const SURFACE_TOKENS = {
  dark: { accent: "#e6f438", allow: "#8fe3a8", allowBg: "#1b2f21", deny: "#f49c92", denyBg: "#351c19", ink: "#d9d8d0", raised: "#1b1b18" },
  light: { accent: "#e6f438", allow: "#1d6234", allowBg: "#d4efdc", deny: "#9a2a1f", denyBg: "#f8dcd6", ink: "#2a2a26", raised: "#f7f7f2" },
} as const;

/** The least contrast a syntax colour keeps on any surface, a little above the 4.5:1 the page promises. */
export const MIN_SYNTAX_CONTRAST = 4.6;

/** How much accent a selected line takes, and how much white or black a hovered line takes, as the diff theme sets them. */
const SELECTED_SHARE = 0.1;
const HOVERED_SHARE = 0.1;
/** How much of the allow or deny ink a changed word takes; `--diff-add-word` in `src/tokens.css`. */
export const WORD_SHARE = 0.1;

function parseHex(color: string): Rgb | undefined {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color.trim());
  const digits = match?.[1];

  if (digits === undefined) {
    return undefined;
  }

  const full = digits.length === 3 ? [...digits].map((digit) => digit + digit).join("") : digits.slice(0, 6);

  return [0, 2, 4].map((index) => Number.parseInt(full.slice(index, index + 2), 16)) as unknown as Rgb;
}

function toHex(rgb: Rgb): string {
  return `#${rgb.map((channel) => Math.round(Math.min(255, Math.max(0, channel))).toString(16).padStart(2, "0")).join("")}`;
}

function luminance(rgb: Rgb): number {
  const [red, green, blue] = rgb.map((channel) => {
    const unit = channel / 255;

    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  }) as unknown as Rgb;

  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** WCAG contrast ratio of two #rgb or #rrggbb colours, from 1 to 21. */
export function contrastRatio(first: string, second: string): number {
  const one = parseHex(first);
  const two = parseHex(second);

  if (one === undefined || two === undefined) {
    throw new Error(`Not a hex colour: ${first} or ${second}`);
  }

  const [light, dark] = [luminance(one), luminance(two)].sort((left, right) => right - left) as [number, number];

  return (light + 0.05) / (dark + 0.05);
}

/** `share` of `toward` mixed into `color`, channel by channel in sRGB, as CSS `color-mix(in srgb, …)` does. */
export function mixColors(color: string, toward: string, share: number): string {
  const from = parseHex(color);
  const to = parseHex(toward);

  if (from === undefined || to === undefined) {
    throw new Error(`Not a hex colour: ${color} or ${toward}`);
  }

  return toHex(from.map((channel, index) => channel * (1 - share) + (to[index] ?? 0) * share) as unknown as Rgb);
}

/** Every surface syntax-coloured text sits on in one theme: plain, selected and hovered, for context, added and removed lines. */
export function getSyntaxSurfaces(mode: SyntaxMode): string[] {
  const tokens = SURFACE_TOKENS[mode];
  const added = tokens.allowBg;
  const removed = tokens.denyBg;
  const lines = [
    tokens.raised,
    added,
    removed,
    mixColors(added, tokens.allow, WORD_SHARE),
    mixColors(removed, tokens.deny, WORD_SHARE),
  ];
  const mixer = mode === "dark" ? "#ffffff" : "#000000";

  return lines.flatMap((line) => [
    line,
    mixColors(line, tokens.accent, SELECTED_SHARE),
    mixColors(line, mixer, HOVERED_SHARE),
  ]);
}

function toHsl([red, green, blue]: Rgb): [number, number, number] {
  const [r, g, b] = [red / 255, green / 255, blue / 255] as const;
  const high = Math.max(r, g, b);
  const low = Math.min(r, g, b);
  const lightness = (high + low) / 2;

  if (high === low) {
    return [0, 0, lightness];
  }

  const delta = high - low;
  const saturation = lightness > 0.5 ? delta / (2 - high - low) : delta / (high + low);
  const hue = high === r ? (g - b) / delta + (g < b ? 6 : 0) : high === g ? (b - r) / delta + 2 : (r - g) / delta + 4;

  return [hue * 60, saturation, lightness];
}

function fromHsl(hue: number, saturation: number, lightness: number): Rgb {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lightness - chroma / 2;
  const [r, g, b] =
    hue < 60 ? [chroma, x, 0] : hue < 120 ? [x, chroma, 0] : hue < 180 ? [0, chroma, x] : hue < 240 ? [0, x, chroma] : hue < 300 ? [x, 0, chroma] : [chroma, 0, x];

  return [(r + m) * 255, (g + m) * 255, (b + m) * 255] as unknown as Rgb;
}

/**
 * The colour moved in lightness, toward white on a dark theme and toward black on a light one, until it reaches `minimum`
 * contrast on every surface. A colour that already does is returned as it is, and one that cannot becomes white or black.
 */
export function ensureContrast(color: string, surfaces: readonly string[], minimum: number, mode: SyntaxMode): string {
  const rgb = parseHex(color);

  if (rgb === undefined) {
    return color;
  }

  const reaches = (candidate: string): boolean => surfaces.every((surface) => contrastRatio(candidate, surface) >= minimum);

  if (reaches(toHex(rgb))) {
    return toHex(rgb);
  }

  const [hue, saturation, start] = toHsl(rgb);
  const step = mode === "dark" ? 0.005 : -0.005;

  for (let lightness = start + step; lightness >= 0 && lightness <= 1; lightness += step) {
    const candidate = toHex(fromHsl(hue, saturation, lightness));

    if (reaches(candidate)) {
      return candidate;
    }
  }

  return mode === "dark" ? "#ffffff" : "#000000";
}

type ThemeSetting = { fontStyle?: string; foreground?: string };
type ThemeRule = { scope?: string | string[]; settings: ThemeSetting };

/** The parts of a Shiki theme this module reads; everything else passes through. */
export type SyntaxTheme = {
  colors?: Record<string, string>;
  displayName?: string;
  name: string;
  tokenColors?: readonly ThemeRule[];
  type?: string;
};

/**
 * A copy of a Pierre theme under a new name, with every foreground colour made readable on this theme's surfaces and the
 * editor colours set to the page's code well and ink.
 */
export function recolorTheme<T extends SyntaxTheme>(theme: T, mode: SyntaxMode, name: string): T {
  const surfaces = getSyntaxSurfaces(mode);
  const cache = new Map<string, string>();
  const readable = (color: string): string => {
    const known = cache.get(color);

    if (known !== undefined) {
      return known;
    }

    const next = ensureContrast(color, surfaces, MIN_SYNTAX_CONTRAST, mode);

    cache.set(color, next);

    return next;
  };

  return {
    ...theme,
    colors: {
      ...theme.colors,
      "editor.background": SURFACE_TOKENS[mode].raised,
      "editor.foreground": SURFACE_TOKENS[mode].ink,
      foreground: SURFACE_TOKENS[mode].ink,
    },
    displayName: name,
    name,
    tokenColors: theme.tokenColors?.map((rule) =>
      rule.settings.foreground === undefined
        ? rule
        : { ...rule, settings: { ...rule.settings, foreground: readable(rule.settings.foreground) } },
    ),
  };
}
