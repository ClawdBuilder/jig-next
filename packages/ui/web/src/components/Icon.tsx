// The page's icons: Lucide's outlines (ISC licence), drawn square to match the page, in one stroke weight.
import type { ReactNode } from "react";

const PATHS = {
  inbox: (
    <>
      <path d="M22 12h-6l-2 3h-4l-2-3H2" />
      <path d="M5.5 5h13L22 12v8H2v-8z" />
    </>
  ),
  activity: <path d="M22 12h-4l-3 9L9 3l-3 9H2" />,
  usage: <path d="M4 21V11M10 21V3M16 21v-8M22 21H2" />,
  board: <path d="M3 3h5v14H3zM10 3h5v18h-5zM17 3h4v9h-4z" />,
  plug: (
    <>
      <path d="M12 22v-5" />
      <path d="M9 8V2" />
      <path d="M15 8V2" />
      <path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8z" />
    </>
  ),
  link: (
    <>
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </>
  ),
  copy: (
    <>
      <path d="M8 8h14v14H8z" />
      <path d="M4 16H2V2h14v2" />
    </>
  ),
  check: <path d="M20 6 9 17l-5-5" />,
  external: (
    <>
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v8H3V6h8" />
    </>
  ),
  refresh: (
    <>
      <path d="M3 12a9 9 0 0 1 15.7-6L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-15.7 6L3 16" />
      <path d="M8 16H3v5" />
    </>
  ),
  chevron: <path d="m9 18 6-6-6-6" />,
  close: (
    <>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </>
  ),
  lock: (
    <>
      <path d="M3 11h18v11H3z" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </>
  ),
  alert: (
    <>
      <path d="m12 3 10 18H2z" />
      <path d="M12 10v4" />
      <path d="M12 18h.01" />
    </>
  ),
  shield: (
    <>
      <path d="M20 13c0 5-3.5 7.5-8 9-4.5-1.5-8-4-8-9V5l8-3 8 3z" />
      <path d="m14.5 9.5-5 5" />
      <path d="m9.5 9.5 5 5" />
    </>
  ),
  sun: (
    <>
      <path d="M8 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4" />
    </>
  ),
  moon: <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z" />,
  monitor: (
    <>
      <path d="M2 3h20v14H2z" />
      <path d="M8 21h8M12 17v4" />
    </>
  ),
  /* Connectors and the other plugin kinds. */
  forge: (
    <>
      <path d="M3 3h6v6H3zM15 15h6v6h-6z" />
      <path d="M6 9v12M12 6h6v9" />
    </>
  ),
  logs: <path d="M3 6h1M3 12h1M3 18h1M8 6h13M8 12h13M8 18h9" />,
  eye: (
    <>
      <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" />
      <path d="M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0" />
    </>
  ),
  workflow: (
    <>
      <path d="M3 3h8v8H3zM13 13h8v8h-8z" />
      <path d="M7 11v6h6" />
    </>
  ),
  server: (
    <>
      <path d="M3 3h18v7H3zM3 14h18v7H3z" />
      <path d="M7 6.5h.01M7 17.5h.01" />
    </>
  ),
  book: (
    <>
      <path d="M4 3h16v18H7a3 3 0 0 1-3-3z" />
      <path d="M4 18a3 3 0 0 1 3-3h13" />
    </>
  ),
  layers: (
    <>
      <path d="m12 2 10 5-10 5L2 7z" />
      <path d="m2 12 10 5 10-5M2 17l10 5 10-5" />
    </>
  ),
  terminal: <path d="m4 17 6-5-6-5M12 19h8" />,
  operations: (
    <>
      <path d="M10 6h11M10 12h11M10 18h11" />
      <path d="m3 6 1.5 1.5L7 5M3 12l1.5 1.5L7 11M3 18l1.5 1.5L7 17" />
    </>
  ),
  approve: (
    <>
      <path d="M9 11l3 3L22 4" />
      <path d="M21 12v9H3V3h12" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

/** Company and product marks as their owners draw them (paths from Simple Icons 16.39.0: Claude Code, Pi, Jira and Git;
 *  OpenCode's from 16.40.0; CC0). The page gives them its own colours. */
const BRANDS = {
  claudeCode: "M21 10.5h3v3h-3v3h-1.5v3H18v-3h-1.5v3H15v-3H9v3H7.5v-3H6v3H4.5v-3H3v-3H0v-3h3v-6h18Zm-15 0h1.5v-3H6Zm10.5 0H18v-3h-1.5z",
  pi: "M0 0v24h6v-6h6v-6H6V6h6v6h6V0Zm18 12v12h6V12Z",
  opencode: "M22 24H2V0h20zM17 4.8H7v14.4h10z",
  jira: "M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001zM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z",
  git: "M13.09 23.549a1.54 1.54 0 0 1-2.18 0L.451 13.089a1.54 1.54 0 0 1 0-2.179l7.191-7.19 2.733 2.733a1.85 1.85 0 0 0 .964 2.326v6.66a1.849 1.849 0 1 0 1.54 0V8.957l2.508 2.508a1.85 1.85 0 1 0 1.09-1.09l-2.634-2.634a1.85 1.85 0 0 0-2.378-2.377L8.73 2.63 10.91.451a1.54 1.54 0 0 1 2.179 0l10.459 10.46a1.54 1.54 0 0 1 0 2.179z",
} as const;

/** What a plugin is drawn with: its company's mark when it has one, else one of the page's icons. */
export type Mark = { brand: keyof typeof BRANDS } | { icon: IconName };

const AGENT_MARKS: Readonly<Record<string, Mark>> = {
  "claude-code": { brand: "claudeCode" },
  pi: { brand: "pi" },
  opencode: { brand: "opencode" },
};
const CONNECTOR_MARKS: Readonly<Record<string, Mark>> = {
  "git-forge": { brand: "git" },
  jira: { brand: "jira" },
  logs: { icon: "logs" },
  review: { icon: "eye" },
  workflow: { icon: "workflow" },
};

/** An agent's mark, when the page has one for it; any other agent gets letters. */
export const agentMark = (agent: string): Mark | undefined => AGENT_MARKS[agent];
/** A built-in connector's mark; a configured one gets letters. */
export const connectorMark = (name: string): Mark | undefined => CONNECTOR_MARKS[name];

export function MarkIcon({ mark, size = 16 }: { mark: Mark; size?: number }) {
  if ("icon" in mark) return <Icon name={mark.icon} size={size} />;
  return (
    <svg className="icon icon-brand" viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true" focusable="false">
      <path d={BRANDS[mark.brand]} />
    </svg>
  );
}

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
      className="icon"
    >
      {PATHS[name]}
    </svg>
  );
}