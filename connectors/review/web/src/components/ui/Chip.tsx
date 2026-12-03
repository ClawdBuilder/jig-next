import type { FC, ReactNode } from "react";

/** ask for waiting and held, deny for errors, allow for a granted decision, quiet for the rest; always with words. */
export type ChipTone = "allow" | "ask" | "deny" | "quiet";

/**
 * A small label that says a state in words, in a decision colour pair. Colour never carries the state alone.
 */
export const Chip: FC<{ children: ReactNode; title?: string; tone: ChipTone }> = ({ children, title, tone }) => (
  <span className={`chip chip-${tone}`} title={title}>
    {children}
  </span>
);
