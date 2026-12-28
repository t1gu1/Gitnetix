// Stroke icons lifted from the design canvas (16×16 grid).

const PATHS: Record<string, { d: string[]; fill?: boolean; circles?: [number, number, number][] }> = {
  menu: { d: ["M2.5 4.5h11M2.5 8h11M2.5 11.5h11"] },
  plus: { d: ["M8 3v10M3 8h10"] },
  minus: { d: ["M3 8h10"] },
  undo: { d: ["M5.5 3.5L2.5 6.5l3 3M2.5 6.5H10a3.5 3.5 0 0 1 0 7H6.5"] },
  close: { d: ["M4 4l8 8M12 4l-8 8"] },
  back: { d: ["M10 3L5 8l5 5"] },
  chevronDown: { d: ["M4 6l4 4 4-4"] },
  chevronUp: { d: ["M4 10l4-4 4 4"] },
  chevronLeft: { d: ["M10 4L6 8l4 4"] },
  chevronRight: { d: ["M6 4l4 4-4 4"] },
  arrowRight: { d: ["M3 8h10M9.5 4.5L13 8l-3.5 3.5"] },
  download: { d: ["M8 2.5v8M4.5 7l3.5 3.5L11.5 7", "M2.5 13.5h11"] },
  tag: { d: ["M2 2.5h5.5L14 9l-5 5-6.5-6.5z"], circles: [[5.3, 5.3, 1]] },
  ship: { d: ["M8 13.5V3M4 7l4-4 4 4M3 14h10"] },
  push: { d: ["M8 13V3M4 7l4-4 4 4"] },
  send: { d: ["M14 2L2 7l5 2 2 5z", "M14 2L7 9"] },
  comment: { d: ["M2.5 3h11v8H7.5l-3 2.5V11h-2z"] },
  suggest: { d: ["M8 2.5v6M5 5.5h6M5 12.5h6"] },
  attach: { d: ["M13 7.5l-5.3 5.3a3.4 3.4 0 0 1-4.8-4.8l5.6-5.6a2.2 2.2 0 0 1 3.1 3.1L6 11.1a1.1 1.1 0 0 1-1.6-1.6l5-5"] },
  file: { d: ["M3.5 1.5H9l3.5 3.5v9.5h-9z", "M9 1.5V5h3.5"] },
  book: { d: ["M8 4.5C6.8 3.5 4.8 3 2 3v9.5c2.8 0 4.8.5 6 1.5 1.2-1 3.2-1.5 6-1.5V3c-2.8 0-4.8.5-6 1.5z", "M8 4.5V14"] },
  image: { d: ["M2 3h12v10H2z", "M2 11l3.5-3.5 3 3 2-2L14 12"], circles: [[10.5, 6, 1.2]] },
  stash: { d: ["M2.5 9.5v3.5h11V9.5", "M8 2.5v7M5 6.5l3 3 3-3"] },
  unstash: { d: ["M2.5 9.5v3.5h11V9.5", "M8 9.5v-7M5 5.5l3-3 3 3"] },
  box: { d: ["M8 1.5l5.5 3v7L8 14.5l-5.5-3v-7z", "M2.5 4.5L8 7.5l5.5-3M8 7.5v7"] },
  layers: { d: ["M8 2l6 3-6 3-6-3zM2 8.5l6 3 6-3M2 11.5l6 3 6-3"] },
  terminal: { d: ["M3 4l4 4-4 4M8.5 12H13"] },
  sun: { d: ["M8 1v1.6M8 13.4V15M1 8h1.6M13.4 8H15M3 3l1.1 1.1M11.9 11.9L13 13M3 13l1.1-1.1M11.9 4.1L13 3"], circles: [[8, 8, 3]] },
  moon: { d: ["M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5a5.8 5.8 0 1 0 7.1 7.1z"] },
  folder: { d: ["M2 4.5A1 1 0 0 1 3 3.5h3l1.4 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"] },
  sparkle: { d: ["M8 1l1.7 4.6L14.5 7.3 9.7 9 8 13.6 6.3 9 1.5 7.3l4.8-1.7z"], fill: true },
  refresh: { d: ["M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3"] },
  history: { d: ["M2 8a6 6 0 1 0 6-6 6.5 6.5 0 0 0-4.5 1.83L2 5.33", "M2 2v3.33h3.33", "M8 4.67V8l2.67 1.33"] },
  swap: { d: ["M3 5.5h10M10.5 3L13 5.5 10.5 8M13 10.5H3M5.5 8L3 10.5 5.5 13"] },
  copy: { d: ["M5.5 5.5h7v8h-7z", "M3.5 10.5v-8h7"] },
  paste: { d: ["M5.5 3.5h-2V14h9V3.5h-2", "M5.5 2h5v3h-5z"] },
  edit: { d: ["M11 2.5l2.5 2.5L6 12.5H3.5V10z"] },
  check: { d: ["M3 8.5l3 3 7-7"] },
  external: { d: ["M9 3h4v4M13 3L7 9M11 9.5V13H3V5h3.5"] },
  eye: { d: ["M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"], circles: [[8, 8, 2]] },
  search: { d: ["M11 11l3 3"], circles: [[7, 7, 4.5]] },
  branch: { d: ["M5 3v10M11 6.5c0 3-3 3.5-6 4"], circles: [[5, 3, 1.5], [5, 13, 1.5], [11, 5, 1.5]] },
  merged: { d: ["M4 4.5v1c0 2.5 4 3 4 5.5v.5", "M12 4.5v1c0 2.5-4 3-4 5.5"], circles: [[4, 3, 1.5], [12, 3, 1.5], [8, 13, 1.5]] },
  commit: { d: ["M8 1.5v4M8 10.5v4"], circles: [[8, 8, 2.5]] },
  pr: { d: ["M5 4.5v7M11 11.5V7a2 2 0 0 0-2-2H7M8.5 3.5L7 5l1.5 1.5"], circles: [[5, 3, 1.5], [5, 13, 1.5], [11, 13, 1.5]] },
  // A pull request closed without merging: its head's link to the base cut, a cross where the arrow was.
  prClosed: { d: ["M5 4.5v7M11 8.5v3", "M9.5 3l3 3M12.5 3l-3 3"], circles: [[5, 3, 1.5], [5, 13, 1.5], [11, 13, 1.5]] },
  ticket: { d: ["M2.5 4.5h11v2a1.5 1.5 0 0 0 0 3v2h-11v-2a1.5 1.5 0 0 0 0-3z"] },
  chart: { d: ["M2.5 13.5h11M4.5 11V8M8 11V4.5M11.5 11V6.5"] },
  table: { d: ["M2.5 3.5h11v9h-11z", "M2.5 6.5h11M2.5 9.5h11M6.5 6.5v6"] },
  alert: { d: ["M8 2.5L14 13H2z", "M8 6.5v3M8 11.3v.01"] },
  flag: { d: ["M3.5 14V2.5", "M3.5 3h8.5l-2 3 2 3H3.5"] },
  qr: { d: ["M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4z", "M9.5 9.5h1.5v1.5M13.5 9.5v.01M9.5 13.5h.01M12 12v1.5h1.5"] },
  phone: { d: ["M5 1.5h6a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zM7 12.5h2"] },
  globe: { d: ["M2 8h12", "M8 2c-2.2 2.2-2.2 9.8 0 12M8 2c2.2 2.2 2.2 9.8 0 12"], circles: [[8, 8, 6]] },
  user: { d: ["M3 13.5c.6-2.4 2.6-3.8 5-3.8s4.4 1.4 5 3.8"], circles: [[8, 5.5, 2.5]] },
  pause: { d: ["M5.5 3.5v9M10.5 3.5v9"] },
  play: { d: ["M5 3.5l7 4.5-7 4.5z"] },
  stop: { d: ["M4 4h8v8H4z"] },
  lock: { d: ["M3.5 7.5h9v6h-9z", "M5.5 7.5V5.5a2.5 2.5 0 0 1 5 0v2"] },
  grip: { d: [], circles: [[6, 4, 0.7], [10, 4, 0.7], [6, 8, 0.7], [10, 8, 0.7], [6, 12, 0.7], [10, 12, 0.7]] },
  pin: { d: ["M5.5 2h5M6.5 2v3.5L4 9h8L9.5 5.5V2", "M8 9v5"] },
  link: { d: ["M7 9a3 3 0 0 0 4.2 0l2-2A3 3 0 0 0 9 2.8l-.8.8", "M9 7a3 3 0 0 0-4.2 0l-2 2A3 3 0 0 0 7 13.2l.8-.8"] },
  keyboard: { d: ["M2.5 3.5h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z", "M4.5 6.5h.01M7 6.5h.01M9 6.5h.01M11.5 6.5h.01M5.5 9.5h5"] },
  mic: { d: ["M6 2.5a2 2 0 0 1 4 0v5a2 2 0 0 1-4 0z", "M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5"] },
  trash: { d: ["M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5"] },
  brush: { d: ["M13.7 2.3L10.8 5.2", "M9.1 3.4l3.5 3.5-1.8 1.8-3.5-3.5z", "M7.3 5.2L2.3 8.7l5 5 3.5-5", "M6.2 8.4L3.9 10.3M7.6 9.8L5.7 12.1"] },
  // A smile with a plus: add a reaction.
  smilePlus: { d: ["M14 8A6 6 0 1 1 8 2", "M5.8 9.6a2.8 2.8 0 0 0 4.4 0M6 6.5h.01M10 6.5h.01", "M12.5 1v4M10.5 3h4"] },
  // A file with code brackets: a file of the repository.
  fileCode: { d: ["M3.5 1.5H9l3.5 3.5v9.5h-9z", "M9 1.5V5h3.5", "M6.7 8.3L5.2 9.8l1.5 1.5M9.3 8.3l1.5 1.5-1.5 1.5"] },
  smile: { d: ["M5.8 9.6a2.8 2.8 0 0 0 4.4 0M6 6.5h.01M10 6.5h.01"], circles: [[8, 8, 6]] },
  gear: { d: ["M6.51 3.12L6.92 1.18A6.9 6.9 0 0 1 9.08 1.18L9.49 3.12A5.1 5.1 0 0 1 11.48 4.27L13.36 3.66A6.9 6.9 0 0 1 14.44 5.53L12.97 6.85A5.1 5.1 0 0 1 12.97 9.15L14.44 10.47A6.9 6.9 0 0 1 13.36 12.34L11.48 11.73A5.1 5.1 0 0 1 9.49 12.88L9.08 14.82A6.9 6.9 0 0 1 6.92 14.82L6.51 12.88A5.1 5.1 0 0 1 4.52 11.73L2.64 12.34A6.9 6.9 0 0 1 1.56 10.47L3.03 9.15A5.1 5.1 0 0 1 3.03 6.85L1.56 5.53A6.9 6.9 0 0 1 2.64 3.66L4.52 4.27A5.1 5.1 0 0 1 6.51 3.12z"], circles: [[8, 8, 2.2]] },
  more: { d: [], circles: [[3.5, 8, 0.7], [8, 8, 0.7], [12.5, 8, 0.7]] },
  home: { d: ["M2.5 7.5L8 3l5.5 4.5V13h-11z"] },
  maximize: { d: ["M9.5 2.5h4v4M13.5 2.5L9 7M6.5 13.5h-4v-4M2.5 13.5L7 9"] },
  minimize: { d: ["M13.5 2.5L9.5 6.5M9.5 3v3.5H13M2.5 13.5l4-4M6.5 13V9.5H3"] },
};

export function Icon({ name, size = 14, stroke = 1.25, className, label }: { name: keyof typeof PATHS | string; size?: number; stroke?: number; className?: string; label?: string }) {
  const p = PATHS[name] ?? PATHS.plus;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill={p.fill ? "currentColor" : "none"}
      stroke={p.fill ? "none" : "currentColor"}
      // A style, not the attribute: WebKitGTK page zoom scales the stroke-width attribute twice (bold blobs at 190%).
      style={{ strokeWidth: stroke }}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden={label ? undefined : true}
      role={label ? "img" : undefined}
      aria-label={label}
    >
      {p.d.map((d) => (
        <path key={d} d={d} />
      ))}
      {p.circles?.map(([cx, cy, r]) => (
        <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} fill="none" stroke="currentColor" />
      ))}
    </svg>
  );
}
