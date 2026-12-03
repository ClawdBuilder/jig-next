import type { FC } from "react";

/** A chevron pointing right; the page turns it a quarter when what it opens is open. Square caps, mitred joins, hidden from
 *  assistive technology (the button that holds it has a name). */
export const Chevron: FC<{ size?: number }> = ({ size = 14 }) => (
  <svg
    aria-hidden="true"
    className="icon chevron"
    fill="none"
    height={size}
    stroke="currentColor"
    strokeLinecap="square"
    strokeLinejoin="miter"
    strokeWidth="2.2"
    viewBox="0 0 24 24"
    width={size}
  >
    <path d="M9 5l7 7-7 7" />
  </svg>
);
