import type { CSSProperties } from "react";

import { FACETS, logoBody } from "../lib/logo";

const BODY = logoBody("currentColor");

/** Gitnetix's mark in the theme's accent, so it follows the theme. Also the website's. */
export function Logo({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-hidden="true"
      style={{ flex: "none", color: "var(--accent)" }}
      dangerouslySetInnerHTML={{ __html: BODY }}
    />
  );
}

/** The mark putting itself together facet by facet, each from its own side: the first screen of a new install. */
export function LogoBuild({ size }: { size: number }) {
  return (
    <svg className="logo-build" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="currentColor" fillOpacity=".14" />
      {FACETS.map(([points, shade], i) => {
        const at = points.split(" ").map((p) => p.split(",").map(Number));
        const [x, y] = [0, 1].map((k) => at.reduce((sum, p) => sum + p[k], 0) / at.length - 32);
        return (
          <g key={i} style={{ "--i": i, "--x": `${x}px`, "--y": `${y}px` } as CSSProperties}>
            <polygon points={points} fill="currentColor" />
            <polygon points={points} fill={shade > 0 ? "#fff" : "#000"} fillOpacity={Math.abs(shade)} />
          </g>
        );
      })}
    </svg>
  );
}
