import { locale, num, t, tn } from "../i18n";

/** English only, for screens not translated yet: translated text counts with tn. */
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
/** "1.5 KB" in the interface language: "1,5 ko" in French. */
export const bytes = (n: number) =>
  n < 1024
    ? t("{n} B", { n })
    : n < 1024 * 1024
      ? t("{n} KB", { n: num(n / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })
      : n < 1024 ** 3
        ? t("{n} MB", { n: num(n / 1024 / 1024, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })
        : t("{n} GB", { n: num(n / 1024 ** 3, { maximumFractionDigits: 2 }) });
export const stashCount = (n: number) => tn(n, "{n} stash", "{n} stashes");
/** How long since `iso`, after a status: "for 20 min", "for 5 h", "for 3 days", then "since Nov 2". */
export function lasted(iso: string) {
  const at = Date.parse(iso);
  if (!at) return "";
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 3600) return tn(Math.max(1, Math.round(s / 60)), "for {n} min", "for {n} min");
  if (s < 86400) return tn(Math.round(s / 3600), "for {n} h", "for {n} h");
  if (s < 30 * 86400) return tn(Math.round(s / 86400), "for {n} day", "for {n} days");
  return t("since {date}", { date: new Date(at).toLocaleDateString(locale(), { month: "short", day: "numeric" }) });
}
/** Rough time to go, for a progress line. */
export function timeLeft(secs: number) {
  if (secs < 10) return t("a few seconds left");
  if (secs < 60) return t("about {n} s left", { n: Math.round(secs / 5) * 5 });
  return t("about {n} min left", { n: Math.round(secs / 60) });
}

let clocks: [string, Intl.DateTimeFormat, Intl.DateTimeFormat] | undefined;
/** "2:32 PM" today, else "Nov 2, 2:32 PM", in the interface language: "14:32" and "2 nov., 14:32" in French. */
export function clock(at: number) {
  const d = new Date(at);
  const l = locale();
  // Made once per language: the agent panel shows one per message.
  if (clocks?.[0] !== l) clocks = [l, new Intl.DateTimeFormat(l, { hour: "numeric", minute: "2-digit" }), new Intl.DateTimeFormat(l, { month: "short", day: "numeric" })];
  const time = clocks[1].format(d);
  // Joined here, not by Intl: WebKit's English date with a time reads "Nov 2 at 2:32 PM".
  return d.toDateString() === new Date().toDateString() ? time : t("{date}, {time}", { date: clocks[2].format(d), time });
}

let relative: [string, Intl.RelativeTimeFormat] | undefined;
/** The assignee trackers report for a ticket nobody has, as a value to compare and save: `assigneeName()` shows it. */
export const NOBODY = "Unassigned";
export const assigneeName = (name?: string) => (name && name !== NOBODY ? name : t("Unassigned"));

/** "just now", "5m ago", "3h ago", "2d ago", then the date, in the interface language: "il y a 5 min" in French. */
export function ago(iso: string) {
  const at = Date.parse(iso);
  if (!at) return "";
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 60) return t("just now");
  const l = locale();
  // English narrow is "5m ago", but French narrow is "-5 min": the other languages take the short style.
  // Made once per language: the branch map asks for thousands.
  if (relative?.[0] !== l) relative = [l, new Intl.RelativeTimeFormat(l, { style: l === "en" ? "narrow" : "short" })];
  const r = relative[1];
  if (s < 3600) return r.format(-Math.floor(s / 60), "minute");
  if (s < 86400) return r.format(-Math.floor(s / 3600), "hour");
  if (s < 30 * 86400) return r.format(-Math.floor(s / 86400), "day");
  return new Date(at).toLocaleDateString(l);
}

/** Saves `rows` as the CSV file `name`; cells holding a comma, a quote or a line break are quoted. */
export function downloadCsv(name: string, rows: (string | number | null | undefined)[][]) {
  const cell = (v: string | number | null | undefined) => {
    // Spreadsheets run text starting with = + - @ as a formula: a ticket title from a tracker must stay text.
    const s = v == null ? "" : typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([rows.map((r) => r.map(cell).join(",")).join("\n")], { type: "text/csv" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
