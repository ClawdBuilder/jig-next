// The theme toggle's side: the choice is stored in localStorage (as the review page does) and applied to <html> at once.
import { resolvedTheme, THEME_KEY, themeChoice } from "../theme/theme-client.ts";
import type { ThemeChoice } from "../theme/theme-client.ts";

export type { ThemeChoice };

const systemDark = (): boolean => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;

export function storedTheme(): ThemeChoice {
  try {
    return themeChoice(localStorage.getItem(THEME_KEY));
  } catch {
    return "system";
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
