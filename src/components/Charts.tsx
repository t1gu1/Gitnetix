import { type CSSProperties, type Dispatch, type ReactNode, type SetStateAction, useEffect, useRef, useState } from "react";

import { useAction } from "../api/hooks";
import { locale, num, t } from "../i18n";
import { Icon } from "./Icon";
import { Busy, Markdown, Modal } from "./ui";
import { downloadCsv } from "../lib/format";
import { composing } from "../lib/keys";
import { enterSends } from "../lib/touch";

/** One cell of a chart's data: what its table view shows and its CSV holds. */
export type Cell = string | number | null;
export type Pt = [number, number];
export type Level = "good" | "warn" | "bad";
export interface Qa {
  question: string;
  answer: string;
}

export const r1 = (v: number) => Math.round(v * 10) / 10;
export const r2 = (v: number) => Math.round(v * 100) / 100;
export const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "data";
const formats = new Map<string, Intl.DateTimeFormat>();
/** A date format in the interface language, made once per language and options: a chart formats one per bar and row. */
function dateFormat(o: Intl.DateTimeFormatOptions) {
  const key = `${locale()} ${JSON.stringify(o)}`;
  let f = formats.get(key);
  if (!f) formats.set(key, (f = new Intl.DateTimeFormat(locale(), o)));
  return f;
}
/** A YYYY-MM-DD day, read at noon so no time zone moves it to the day before. */
export const day = (iso: string, o: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) => dateFormat(o).format(new Date(`${iso.slice(0, 10)}T12:00:00`));
export const weekday = (iso: string) => day(iso, { weekday: "short", month: "short", day: "numeric" });
/** The days `from` to `to`: "Nov 2 – 8", "Oct 26 – Nov 1"; "2–8 nov." in French. */
export function dayRange(from: Date, to: Date) {
  const f = dateFormat({ month: "short", day: "numeric" });
  // Across New Year Intl adds both years, which a rail row has no room for.
  return from.getFullYear() === to.getFullYear() ? f.formatRange(from, to) : `${f.format(from)} – ${f.format(to)}`;
}
/** "6 h" under a day, "2.5 d" from there. */
export const span = (hours: number) => (hours < 24 ? t("{n} h", { n: num(Math.max(0, Math.round(hours))) }) : t("{n} d", { n: num(r1(hours / 24)) }));

/** The value at least `share` of the sorted `v` are at or below (nearest rank), like the backend's. */
export function rank(v: number[], share: number) {
  return v.length ? v[Math.min(v.length, Math.max(1, Math.ceil(v.length * share))) - 1] : null;
}

/** The axis top for `v`: a round number that splits in quarters. */
export function niceMax(v: number) {
  for (const s of [4, 8, 12, 16, 20, 24, 32, 40, 60, 80, 100, 120, 160, 200, 240, 300, 400, 600, 800, 1000]) if (v <= s) return s;
  return Math.ceil(v / 400) * 400;
}
export const ticks = (max: number) => [0, 1, 2, 3, 4].map((i) => ({ v: (max * i) / 4, top: 100 - i * 25 }));
export const path = (pts: Pt[]) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`).join("");

/** A tooltip over the `i`th of `n` slots, kept inside the plot near its edges. */
export function tipAt(i: number, n: number): CSSProperties {
  const f = (i + 0.5) / n;
  return { left: `${f * 100}%`, transform: `translateX(${f < 0.2 ? "-10%" : f > 0.8 ? "-90%" : "-50%"})` };
}

/** A heat cell at `share` (0 to 1): a step of the series hue, and the ink that reads on it. */
export function heat(share: number): CSSProperties {
  const mix = Math.round(10 + Math.min(1, Math.max(0, share)) * 78);
  return { background: `color-mix(in srgb, var(--s1) ${mix}%, var(--panel))`, color: mix >= 55 ? "var(--bg)" : "var(--fg)" };
}

export interface Fig {
  label: string;
  value: string;
  sub?: ReactNode;
  /** Whether `sub` is good or bad news; plain when neither. */
  good?: boolean;
}

/** The headline figures in one row split by hairlines: the number in the display face, its unit smaller. */
export function FigStrip({ items }: { items: Fig[] }) {
  return (
    <section aria-label={t("Key figures")} className="ana-figs">
      {items.map((f) => {
        // French groups thousands with a narrow no-break space: "1 234,5" is one number.
        const [, n, unit] = f.value.match(/^([−+-]?\d+(?:[.,\u00a0\u202f]\d+)*)\s*(.*)$/) ?? [null, f.value, ""];
        return (
          <div key={f.label} className="ana-fig">
            <span className="ana-fig-l">{f.label}</span>
            <span className="ana-fig-v">{n}{unit && <small>{unit}</small>}</span>
            {f.sub && <span className={`ana-fig-d${f.good === undefined ? "" : f.good ? " c-add" : " c-del"}`}>{f.sub}</span>}
          </div>
        );
      })}
    </section>
  );
}

/** Where a page's content would be: a heading, why, the facts that help, then what to do. Left-aligned, like the page. */
export function PageNote({ title, error, children, facts, actions }: { title: ReactNode; error?: boolean; children?: ReactNode; facts?: [string, ReactNode][]; actions?: ReactNode }) {
  return (
    <div className="ana-empty" role={error ? "alert" : undefined}>
      <h3 className={error ? "ana-empty-err" : undefined}>
        {error && <Icon name="alert" size={16} />}
        {title}
      </h3>
      {children}
      {facts && (
        <dl className="ana-facts">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {actions && <div className="ana-acts">{actions}</div>}
    </div>
  );
}

/** A page note in the rail layout: the rail keeps its place (`rail`: its title) so the page does not jump when data comes. */
export function NoteLayout({ rail, children }: { rail?: string; children: ReactNode }) {
  return (
    <div className="body split ana">
      {rail && (
        <section className="master ana-rail hide-narrow" aria-label={rail}>
          <div className="ana-rh"><h3>{rail}</h3></div>
          <p className="ana-rail-none">{t("Nothing loaded")}</p>
        </section>
      )}
      <main className="detail ana-det" data-pane data-active>{children}</main>
    </div>
  );
}

/** An error a tracker or Git gave, read for whether signing in again would fix it. The engine's `not_connected`
 * ("Jira (sign in again: …)") comes in the interface language, so its code says it; a server's own text stays English. */
export const signInFixes = (e: unknown) =>
  (e as { code?: string } | null)?.code === "not_connected" || /401|403|unauthori[sz]ed|forbidden|expired|sign in|token/i.test(e instanceof Error ? e.message : String(e ?? ""));

/** A rail and its page in grey blocks while the first answer loads, so nothing jumps when it lands. */
export function RailSkeleton() {
  return (
    <div className="body split ana" aria-busy="true">
      <section className="master ana-rail" data-pane data-active>
        <div className="ana-rh"><span className="ana-sk" style={{ width: 60 }} /></div>
        {[60, 40, 85, 70, 95, 80, 20, 15, 75, 65, 50, 40].map((w, i) => (
          <div key={i} className="ana-row" aria-hidden="true">
            <span className="ana-sk" style={{ width: 44 }} />
            <span className="ana-track"><span className="ana-sk" style={{ width: `${w}%` }} /></span>
            <span className="ana-sk" style={{ width: 16 }} />
          </div>
        ))}
      </section>
      <main className="detail ana-det hide-narrow" data-pane>
        <div className="ana-figs">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="ana-fig">
              <span className="ana-sk" style={{ width: 96 }} />
              <span className="ana-sk" style={{ width: 56, height: 34 }} />
              <span className="ana-sk" style={{ width: 120 }} />
            </div>
          ))}
        </div>
        <div className="ana-sk-chart" aria-hidden="true">
          {[4, 60, 30, 40, 60, 70, 8, 8, 60, 80, 45, 55, 30, 20].map((h, i) => <span key={i} className="ana-sk" style={{ height: `${h}%` }} />)}
        </div>
      </main>
    </div>
  );
}

/** A chart's frame: title, the table view of its data and the CSV of the same rows. */
export function Card({ title, hint, rows, file, right, table = true, children }: { title: string; hint?: ReactNode; rows: Cell[][]; file: string; right?: ReactNode; table?: boolean; children: ReactNode }) {
  const [asTable, setAsTable] = useState(false);
  return (
    <section className="card spr-card" aria-label={title}>
      <div className="row spr-card-head">
        <div className="col grow" style={{ gap: 2, minWidth: 0 }}>
          <h2>{title}</h2>
          {hint && <span className="hint">{hint}</span>}
        </div>
        {right}
        {table && (
          <button className="btn btn-ghost btn-icon btn-sm" aria-pressed={asTable} aria-label={asTable ? t("Show the chart") : t("Show as a table")} data-tip={asTable ? t("Show the chart") : t("Show as a table")} onClick={() => setAsTable(!asTable)}>
            <Icon name={asTable ? "chart" : "table"} size={13} />
          </button>
        )}
        <button className="btn btn-ghost btn-sm" data-tip={t("Download these rows as CSV")} onClick={() => downloadCsv(file, rows)}>
          <Icon name="download" size={12} />
          CSV
        </button>
      </div>
      {asTable ? <DataTable rows={rows} /> : children}
    </section>
  );
}

export function DataTable({ rows }: { rows: Cell[][] }) {
  const [head, ...body] = rows;
  const numeric = head.map((_, i) => body.some((r) => typeof r[i] === "number"));
  return (
    <div className="spr-table-wrap">
      <table className="table">
        <thead>
          <tr>{head.map((h, i) => <th key={i} className={numeric[i] ? "num" : undefined}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {body.map((r, i) => (
            <tr key={i}>{r.map((c, j) => <td key={j} className={numeric[j] ? "num" : undefined}>{typeof c === "number" ? num(r2(c)) : c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A legend entry; its key mirrors the mark: a stroke for lines, a block for bars and areas. */
export function Key({ kind, label }: { kind: string; label: string }) {
  return (
    <span className="spr-key-l">
      <span className={`spr-key ${kind}`} />
      {label}
    </span>
  );
}

/** A tooltip line: its series' key, the value first, the name after. */
export function TipRow({ kind, value, label }: { kind: string; value: string; label: string }) {
  return (
    <div className="row" style={{ gap: 8, margin: 0 }}>
      <span className={`spr-key ${kind}`} />
      <strong>{value}</strong>
      <span className="muted">{label}</span>
    </div>
  );
}

export function LevelChip({ level, label }: { level: Level; label: string }) {
  return (
    <span className={`spr-level ${level}`}>
      <Icon name={level === "good" ? "check" : "alert"} size={12} />
      {label}
    </span>
  );
}

/** Questions about the data on screen, answered by AI. `data` builds what is sent, as JSON text. */
export function Ask({ title, sub, intro, suggestions, data, chat, setChat, onClose }: { title: string; sub: string; intro: string; suggestions: string[]; data: () => string; chat: Qa[]; setChat: Dispatch<SetStateAction<Qa[]>>; onClose: () => void }) {
  const [text, setText] = useState("");
  const [asked, setAsked] = useState("");
  const ask = useAction<{ answer: string }, { question: string; data: string; history: Qa[] }>("analytics.ask");
  const end = useRef<HTMLDivElement>(null);
  // In braces: Chromium's scrollIntoView returns a promise, which React would call as the effect's clean-up and crash.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [chat.length, ask.isPending]);
  const send = (question: string) => {
    const q = question.trim();
    if (!q || ask.isPending) return;
    setAsked(q);
    setText("");
    ask.mutate({ question: q, data: data(), history: chat.slice(-4) }, { onSuccess: (r) => setChat((c) => [...c, { question: q, answer: r.answer }]), onError: () => setText(q) });
  };
  return (
    <Modal
      title={
        <span className="row" style={{ gap: 8, margin: 0 }}>
          <Icon name="sparkle" size={14} className="c-acc" />
          {title}
        </span>
      }
      sub={sub}
      onClose={onClose}
      width={720}
      actions={chat.length > 0 && <button className="btn btn-ghost btn-sm" disabled={ask.isPending} onClick={() => setChat([])}>{t("Clear")}</button>}
      footer={
        <div className="row" style={{ gap: 8, margin: 0, alignItems: "flex-end" }}>
          <textarea
            className="textarea grow"
            rows={2}
            autoFocus
            aria-label={t("Question")}
            placeholder={t("Ask about velocity, workload, risks…")}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (enterSends(e) && !composing(e)) {
                e.preventDefault();
                send(text);
              }
            }}
          />
          <button className="btn btn-primary btn-md" disabled={!text.trim() || ask.isPending} onClick={() => send(text)}>
            <Busy on={ask.isPending}><Icon name="send" size={13} /></Busy>
            {t("Ask")}
          </button>
        </div>
      }
    >
      {chat.length === 0 && !ask.isPending && (
        <div className="col" style={{ gap: 8 }}>
          <span className="muted">{intro}</span>
          <div className="row wrap" style={{ gap: 6, margin: 0 }}>
            {suggestions.map((x) => <button key={x} className="btn btn-sm spr-suggest" onClick={() => send(x)}>{x}</button>)}
          </div>
        </div>
      )}
      {chat.map((c, i) => (
        <div key={i} className="spr-qa">
          <div className="spr-q">{c.question}</div>
          <div className="spr-a"><Markdown text={c.answer} /></div>
        </div>
      ))}
      {ask.isPending && (
        <div className="spr-qa">
          <div className="spr-q">{asked}</div>
          <div className="spr-a row muted" style={{ gap: 8, margin: 0 }}><span className="spinner" />{t("Reading the data on screen…")}</div>
        </div>
      )}
      <div ref={end} />
    </Modal>
  );
}
