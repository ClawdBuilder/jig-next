// The browser side of the one palette, vendored from the review page's theme/theme-client.ts and cut to what this page
// uses: choose system, light or dark, remember it, and the boot script that applies it before first paint. This file has
// no Node imports, so the Vite build can import it directly. Nothing here writes HTML: the page's own toggle is React.
export type ThemeChoice = "system" | "light" | "dark";

export const THEME_KEY = "jig-theme";
export const THEME_CHOICES: readonly ThemeChoice[] = ["system", "light", "dark"];

/** A stored or configured value, or system when it is not one of the three. */
export function themeChoice(value: unknown): ThemeChoice {
    return value === "light" || value === "dark" || value === "system" ? value : "system";
}

/** The theme a choice puts on screen now: system asks the system. */
export function resolvedTheme(choice: ThemeChoice, systemDark: boolean): "light" | "dark" {
    return choice === "system" ? (systemDark ? "dark" : "light") : choice;
}

/** The script that runs before first paint, as a same-origin file (the page's policy allows no inline script). */
export function themeBootScript(defaultChoice: ThemeChoice = "system"): string {
    return `(function(){try{
var d=${JSON.stringify(themeChoice(defaultChoice))};
var c="system";try{c=localStorage.getItem("${THEME_KEY}")||d}catch(e){}
if(c!=="light"&&c!=="dark"&&c!=="system")c="system";
var m=window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches;
var r=c==="system"?(m?"dark":"light"):c;
document.documentElement.dataset.theme=r;
document.documentElement.style.colorScheme=r;
}catch(e){}})();`;
}
