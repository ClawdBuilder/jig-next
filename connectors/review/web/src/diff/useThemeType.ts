import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);

  observer.observe(document.documentElement, { attributeFilter: ["data-theme"], attributes: true });

  return (): void => {
    observer.disconnect();
  };
}

function getSnapshot(): "dark" | "light" {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

/**
 * The page's colour theme now, `light` or `dark`, as the shared theme installer sets it on the root element.
 * The diff library follows it instead of the system setting, so the two never disagree.
 */
export function useThemeType(): "dark" | "light" {
  return useSyncExternalStore(subscribe, getSnapshot, () => "light");
}
