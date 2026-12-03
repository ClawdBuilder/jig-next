// The theme switch's side: the choice is stored in localStorage (as the review page does) and applied to <html> at once.
import { resolvedTheme, THEME_KEY, themeChoice } from "../theme/theme-client.ts";
import type { ThemeChoice } from "../theme/theme-client.ts";

export type { ThemeChoice };

const systemDark = (): boolean => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;

/** The workbench is dark unless the person chose otherwise: its design language is a dark one. */
export const DEFAULT_THEME: ThemeChoice = "dark";

export function storedTheme(): ThemeChoice {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    return stored === null ? DEFAULT_THEME : themeChoice(stored);
  } catch {
    return DEFAULT_THEME;
  }
}

export function applyTheme(choice: ThemeChoice): void {
  const applied = resolvedTheme(choice, systemDark());
  document.documentElement.dataset.theme = applied;
  document.documentElement.style.colorScheme = applied;
  try {
    localStorage.setItem(THEME_KEY, choice);
  } catch {
    // The choice lasts this page only when storage is blocked.
  }
}