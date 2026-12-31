import { type ClipboardEvent, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useAction, useAgentBlobs, useAgentDiff, useAgentFile, useAgentMedia, useAiCatalog, useConfig, useProjectPrefs, useSkills } from "../api/hooks";
import { base64, captureArtifact, clipboardFiles, copyAgentFile, copyImage, downloadAgentFile, downloadDataUrl, isLocal, localHead, localImage, onPathDrop, openArtifact, openExternal, revealPath, rpc } from "../api/transport";
import type { AgentAsk, AgentLimit, AgentSession, AgentTask, Blobs, Hunk, LogLine, PromptCache, Skill, TaskOutput } from "../api/types";
import { locale, num, t, tn, tx, useLang } from "../i18n";
import { askFields, askReply, blocks, engineText, errText, folds, lastOwn, lastReply, outputFile, questions, said, serverLabel, signInLinks, signInsNamed, stepsLabel, subagents, subBlocks, subName, subState, tasksLabel, toSub, took, withYours, type Block, type Field, type Fold, type Got, type Opt, type Question, type SubBlock } from "../lib/agentLog";
import { Mic } from "../lib/dictation";
import { bytes, clock } from "../lib/format";
import { copyToClipboard, toast } from "../lib/toast";
import { composing, undoKey } from "../lib/keys";
import { coarse, enterSends } from "../lib/touch";
import { FileLink, FileRoot } from "./Adf";
import { AudioPlayer, isAudio } from "./AudioPlayer";
import { Avatar } from "./Avatar";
import { DiffView, FileModes, type DiffMode } from "./DiffView";
import { Icon } from "./Icon";
import { ImageDiff, MARKDOWN, comparable, dataUrl, decodeText, isImage, useImageMode } from "./ImageDiff";
import { FindBar, findRanges, Markdown, MarkdownDoc, Modal, repoPath, useFindKey } from "./ui";
import { VideoPlayer, isVideo } from "./VideoPlayer";
import { TextArea } from "./WriteBox";
import { Zoom } from "./Zoom";

// A new line regroups the whole log: every block gets fresh arrays of the same line objects, so compare items.
const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((x, i) => x === b[i]);

const Steps = memo(function Steps({ lines, open }: { lines: LogLine[]; open: boolean }) {
  useLang();
  return (
    <details className="ag-steps" open={open}>
      <summary>
        <span className="ag-steps-n">{tn(lines.length, "{n} step", "{n} steps")}</span>
        <span className="ellipsis">{stepsLabel(lines)}</span>
      </summary>
      <div className="ag-steps-list">
        {lines.map((l, i) => {
          const [name, ...rest] = l.text.trim().split(" ");
          const detail = rest.join(" ");
          return (
            <div key={i} className={l.kind === "run" ? "ag-step ag-step-run" : "ag-step"}>
              <span className="ag-step-name">{name}</span>
              {/* The file a Read, Write or Edit step names opens, under a `FileRoot`. */}
              <span className="ag-step-detail" title={detail}>{l.kind === "run" ? detail : <FileLink to={detail} code>{detail}</FileLink>}</span>
            </div>
          );
        })}
      </div>
    </details>
  );
}, (a, b) => a.open === b.open && same(a.lines, b.lines));

/** Who "you" are: the active profile. */
function useMe() {
  const c = useConfig().data;
  return c?.userProfiles.find((p) => p.id === c.activeProfile);
}

// Claude's starburst: rays of alternating length around the centre.
const RAYS = Array.from({ length: 12 }, (_, i) => {
  const a = (i * Math.PI) / 6;
  const r = i % 2 ? 5.2 : 6.6;
  return `M${8 + 1.6 * Math.cos(a)} ${8 + 1.6 * Math.sin(a)}L${8 + r * Math.cos(a)} ${8 + r * Math.sin(a)}`;
}).join("");

/** The agent's mark: its maker's logo when we draw one, else the provider's short code. Unset = the routed default. */
function AgentMark({ provider }: { provider?: string }) {
  const c = useAiCatalog().data;
  const id = provider ?? c?.routing.agent?.provider ?? c?.defaultProvider;
  const mark =
    id === "claude" ? (
      <svg width={17} height={17} viewBox="0 0 16 16" stroke="#d97757" style={{ strokeWidth: 1.7 }} strokeLinecap="round"><path d={RAYS} /></svg>
    ) : id === "gemini" ? (
      <svg width={17} height={17} viewBox="0 0 16 16" fill="#4796e3"><path d="M8 1c0 3.9 3.1 7 7 7-3.9 0-7 3.1-7 7 0-3.9-3.1-7-7-7 3.9 0 7-3.1 7-7z" /></svg>
    ) : (
      <span className="ag-mono">{c?.providers.find((p) => p.info.id === id)?.info.mono ?? "✦"}</span>
    );
  return <span className="ag-avatar" aria-hidden="true">{mark}</span>;
}

/** An option picked from the agent's suggestions, waiting in the prompt box. `q`/`qi` are its question's text and place; `key` names the question when there are several. */
export type Choice = { q: string; qi: number; key: string; n: string; label: string };

/** "2. Postgres", or "A: 2. Postgres" when the agent asked several questions. */
const choiceText = (c: Choice) => `${c.key ? `${c.key}: ` : ""}${c.n}. ${c.label}`;

/** The agent's options as toggles: each pick, several per question if you like, goes to the prompt box, sent with Send. */
function Choices({ qs, picks, onPicks }: { qs: Question[]; picks: Choice[]; onPicks: (c: Choice[]) => void }) {
  const on = (qi: number, n: string) => picks.some((p) => p.qi === qi && p.n === n);
  const toggle = (qi: number, o: Opt) => {
    const key = qs.length > 1 ? qs[qi].id || `Q${qi + 1}` : "";
    onPicks(
      on(qi, o.n)
        ? picks.filter((p) => p.qi !== qi || p.n !== o.n)
        : [...picks, { q: qs[qi].text, qi, key, n: o.n, label: o.label }].sort((a, b) => a.qi - b.qi || Number(a.n) - Number(b.n)),
    );
  };
  return (
    <>
      {qs.map((q, i) => (
        <div key={i} className="ag-q">
          {q.text && <span className="ag-q-text">{q.text}</span>}
          <div className="ag-choices">
            {q.opts.map((o) => (
              <button key={o.n} type="button" className="btn btn-sm" title={o.label} aria-pressed={on(i, o.n)} onClick={() => toggle(i, o)}>
                <span className="c-acc">{o.n}</span>
                <span className="ellipsis">{o.label}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

/** Files in the log, one chip each; images preview from agent `session`, and open full size in a gallery of this group's images. Audio and video files play in a player instead. */
const Files = memo(function Files({ files, session }: { files: string[]; session?: string }) {
  useLang();
  const [open, setOpen] = useState<number>();
  const shots = files.filter(isImage);
  return files.length > 0 && (
    <span className="ag-files">
      {/* A key on the chip still focused behind the gallery must not jump it back. */}
      {files.map((f) => (session && isAudio(f) ? <AudioPlayer key={f} session={session} path={f} /> : session && isVideo(f) ? <VideoPlayer key={f} session={session} path={f} /> : <FileChip key={f} file={f} session={session} onOpen={() => setOpen((o) => o ?? shots.indexOf(f))} />))}
      {open !== undefined && session && <Gallery session={session} paths={shots} at={open} onClose={() => setOpen(undefined)} />}
    </span>
  );
}, (a, b) => a.session === b.session && same(a.files, b.files));

/** A long message of yours stops at about 11 lines, fading out, with a button for the rest; `open` shows it all (a search match in it). */
function Clamp({ text, open }: { text: string; open?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [long, setLong] = useState(false);
  const [opened, setFull] = useState(false);
  const full = opened || !!open;
  useEffect(() => {
    const el = ref.current;
    if (!el || full) return;
    // Measured once laid out: a log drawn in a hidden pane has no size yet.
    const ro = new ResizeObserver(() => setLong(el.scrollHeight > el.clientHeight + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, full]);
  return (
    <>
      <span ref={ref} className={full ? "ag-said" : long ? "ag-said ag-clamp ag-faded" : "ag-said ag-clamp"}>{text}</span>
      {long && !open && (
        <button type="button" className="ag-link ag-more" aria-expanded={full} onClick={() => setFull(!full)}>
          {full ? t("Show less") : t("Show full message")}
        </button>
      )}
    </>
  );
}

/** What you sent: its text, then the files that went with it. `clamp` cuts a long text (not where it scrolls already), unless `open`. */
function Said({ b, session, clamp = true, open }: { b: { text: string; files: string[] }; session?: string; clamp?: boolean; open?: boolean }) {
  return (
    <>
      {b.text && (clamp ? <Clamp text={b.text} open={open} /> : <span>{b.text}</span>)}
      <Files files={b.files} session={session} />
    </>
  );
}

/** When a message came: "14:32" today, else "Nov 2, 14:32"; the full date in its tooltip. */
function When({ at }: { at?: number }) {
  return at ? <span className="ag-when" data-tip={new Date(at).toLocaleString(locale())}>{clock(at)}</span> : null;
}

/** Under a message, shown on hover: when it came, and a button copying `text`. */
function Meta({ at, text }: { at?: number; text: string }) {
  return (
    <div className="ag-meta">
      <When at={at} />
      <button type="button" className="btn btn-ghost ag-meta-copy" aria-label={t("Copy the message")} data-tip={t("Copy")} onClick={() => copyToClipboard(text)}>
        <Icon name="copy" size={12} />
      </button>
    </div>
  );
}

/** A finished turn's work as one row; `open`, its blocks (`children`) are drawn under it. `at`: its first block, for the search. */
function FoldRow({ f, at, open, onToggle, mark, children }: { f: Fold; at: number; open: boolean; onToggle: () => void; mark?: ReactNode; children: () => ReactNode }) {
  const what = f.ms === undefined ? (f.stopped ? t("Stopped") : t("Worked")) : f.stopped ? t("Stopped after {time}", { time: took(f.ms) }) : t("Worked for {time}", { time: took(f.ms) });
  return (
    <>
      <div className="ag-act">
        {mark}
        <button type="button" className="ag-fold" aria-expanded={open} onClick={onToggle}>
          <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
          <span>{what}</span>
          {f.steps > 0 && <span className="faint">· {tn(f.steps, "{n} step", "{n} steps")}</span>}
        </button>
      </div>
      {open && <div className="ag-fold-body" data-fold={at}>{children()}</div>}
    </>
  );
}

/** "+12 −3", in columns that line up down a list; a count of 0 leaves its column empty. */
function Stat({ add, del }: { add: number; del: number }) {
  return (
    <span className="ag-stat">
      <span className="c-add">{add > 0 && `+${add}`}</span>
      <span className="c-del">{del > 0 && `−${del}`}</span>
    </span>
  );
}

// Listed until "Show all".
const FEW_FILES = 6;

/** What a turn changed: its files and their added and removed lines. A click shows a file's diff for that turn. */
function Changes({ b, session, pid }: { b: Extract<Block, { kind: "files" }>; session?: string; pid?: string }) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<number>();
  const add = b.files.reduce((n, f) => n + (f[1] ?? 0), 0);
  const del = b.files.reduce((n, f) => n + (f[2] ?? 0), 0);
  return (
    <div className="ag-changes">
      <div className="ag-changes-head">
        <span>{tn(b.files.length + b.more, "{n} file changed", "{n} files changed")}</span>
        <Stat add={add} del={del} />
      </div>
      {(all ? b.files : b.files.slice(0, FEW_FILES)).map(([path, a, d], i) => {
        const cut = path.lastIndexOf("/") + 1;
        return (
          <button key={path} type="button" className="ag-change" disabled={!session} title={path} onClick={() => setOpen(i)}>
            <span className="ellipsis">
              <span className="faint">{path.slice(0, cut)}</span>
              {path.slice(cut)}
            </span>
            {a === null ? <span className="faint">{isImage(path) ? t("image") : t("binary")}</span> : <Stat add={a} del={d ?? 0} />}
          </button>
        );
      })}
      {b.files.length > FEW_FILES && (
        <button type="button" className="ag-link ag-changes-all" onClick={() => setAll(!all)}>
          {all ? t("Show fewer") : tn(b.files.length, "Show all {n}", "Show all {n}")}
        </button>
      )}
      {all && b.more > 0 && <span className="faint ag-changes-all">{tn(b.more, "{n} more file not listed", "{n} more files not listed")}</span>}
      {open !== undefined && session && <TurnDiff session={session} pid={pid} b={b} at={open} onStep={setOpen} onClose={() => setOpen(undefined)} />}
    </div>
  );
}

const plays = (path: string) => isAudio(path) || isVideo(path);

/** Sound or video `path` of agent `session`'s checkout in the player of its replies: as the turn between snapshots `from` and `to` left it, else as it is now. */
function Played({ session, path, from, to }: { session: string; path: string; from?: string; to?: string }) {
  const copy = useAgentMedia(session, path, from, to);
  if (copy.isPending) return <div className="ag-diff"><span className="spinner" /></div>;
  // No copy of one outside the checkout (a subagent's in /tmp): the player reads it itself, or says it can't.
  const at = copy.data ?? path;
  return isAudio(path) ? <AudioPlayer key={at} session={session} path={at} /> : <VideoPlayer key={at} session={session} path={at} />;
}

/** File `at` of turn `b`'s changes, as that turn changed it; an image (SVG too, with a Code view) shows as its preview, a
 *  sound or a video in its player, a Markdown file of project `pid` has a Preview too. The arrows and ←/→ `onStep` through its files, round. */
function TurnDiff({ session, pid, b, at, onStep, onClose }: { session: string; pid?: string; b: Extract<Block, { kind: "files" }>; at: number; onStep: (i: number) => void; onClose: () => void }) {
  const [path, added] = b.files[at];
  const n = b.files.length;
  // An SVG is text too: it shows as a picture, its Code view as any other file.
  const svg = /\.svg$/i.test(path);
  const [svgCode, setSvgCode] = useState(false);
  const image = isImage(path) && (added === null || (svg && !svgCode));
  const media = plays(path);
  const markdown = !!pid && MARKDOWN.test(path);
  // Kept while stepping, so the next Markdown file opens on Preview too, and the next file in the same diff mode.
  const [preview, setPreview] = useState(false);
  const [diffMode, setDiffMode] = useState<DiffMode>("unified");
  const diff = useAgentDiff(session, b.from, b.to, path, !image && !media, diffMode === "full");
  const blobs = useAgentBlobs(session, b.from, b.to, path, image || svg || (markdown && preview));
  const text = markdown && preview && blobs.data ? decodeText(blobs.data.new ?? blobs.data.old) : undefined;
  const [imageMode, setImageMode] = useImageMode();
  const [anyway, setAnyway] = useState(false);
  const step = (d: number) => onStep((at + d + n) % n);
  useArrows(n, step);
  // A lone picture has nothing to switch, nor has a sound or a video.
  const modes = !media && (!image || svg || comparable(blobs.data)) && (
    <FileModes path={path} blobs={blobs.data} image={image} unchanged={false} {...{ imageMode, setImageMode, diffMode, setDiffMode, preview, setPreview, setSvgCode }} />
  );
  // A picture the Markdown links to, from the same snapshot as the file.
  const load = async (src: string) => {
    const pic = repoPath(path, src);
    if (!pic || !isImage(pic)) throw new Error("Not a picture of the repository");
    const p = await rpc<Blobs>("agents.blobs", { id: session, from: b.from, to: b.to, path: pic });
    const b64 = p.new ?? p.old;
    if (!b64) throw new Error("Picture not found");
    return dataUrl(pic, b64);
  };
  return (
    <Modal
      title={path}
      sub={[n > 1 && `${at + 1} / ${n}`, t("As this turn changed it")].filter(Boolean).join(" · ")}
      width={1000}
      onClose={onClose}
      actions={(modes || n > 1) && (
        <>
          {modes}
          {n > 1 && (
            <>
          <button type="button" className="btn btn-ghost btn-icon" aria-label={t("Previous file")} data-tip={t("Previous file · ←")} onClick={() => step(-1)}>
            <Icon name="chevronLeft" />
          </button>
          <button type="button" className="btn btn-ghost btn-icon" aria-label={t("Next file")} data-tip={t("Next file · →")} onClick={() => step(1)}>
            <Icon name="chevronRight" />
          </button>
            </>
          )}
        </>
      )}
    >
      {media ? (
        <Played key={path} session={session} path={path} from={b.from} to={b.to} />
      ) : markdown && preview ? (
        typeof text === "string" ? (
          <MarkdownDoc pid={pid!} id={`turn:${JSON.stringify([session, b.to, path])}`} text={text} load={load} hunks={diff.data} />
        ) : (
          <div className="ag-diff">{blobs.isError ? <span className="faint">{t("Could not load the file: {error}", { error: blobs.error.message })}</span> : blobs.data ? <span className="faint">{t("Not a text file")}</span> : <span className="spinner" />}</div>
        )
      ) : image ? (
        blobs.data ? (
          <ImageDiff key={path} path={path} blobs={blobs.data} mode={imageMode} />
        ) : (
          <div className="ag-diff">{blobs.isError ? <span className="faint">{t("Could not load the image: {error}", { error: blobs.error.message })}</span> : <span className="spinner" />}</div>
        )
      ) : (
      /* The diff fills a sized box: as tall as its rows (21px each, app.css), up to most of the screen. */
      <div className="diff ag-diff" style={{ height: `min(70vh, ${Math.max(120, diffRows(diff.data ?? [], diffMode) * 21 + 20)}px)` }}>
        {diff.isError ? (
          <span className="faint">{t("Could not load the diff: {error}", { error: diff.error.message })}</span>
        ) : !diff.data ? (
          <span className="spinner" />
        ) : diff.data.length ? (
          <DiffView key={path} path={path} hunks={diff.data} mode={diffMode} anyway={anyway} onAnyway={() => setAnyway(true)} />
        ) : (
          <span className="faint">{t("No text changes to show")}</span>
        )}
      </div>
      )}
    </Modal>
  );
}

/** The rows `hunks` take in diff mode `mode`, as DiffView draws them: a header row per hunk but in Full; in Split each run of
 *  changed lines between unchanged ones takes as many rows as its longer side. */
function diffRows(hunks: Hunk[], mode: DiffMode) {
  let rows = 0;
  for (const h of hunks) {
    if (mode !== "full") rows++;
    let del = 0;
    let add = 0;
    for (const l of h.lines) {
      if (mode !== "split" || l.kind === " ") {
        rows += 1 + Math.max(del, add);
        del = add = 0;
      } else if (l.kind === "-") del++;
      else add++;
    }
    rows += Math.max(del, add);
  }
  return rows;
}

/** The time now, again every `every` ms; never again for 0. */
function useNow(every: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!every) return;
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}

/** "2d 4h", "2h 14m", "14:05": the time left of `ms`. Units in the interface language: "2j 4h" in French. */
function countdown(ms: number) {
  const s = Math.ceil(ms / 1000);
  const unit = (n: number, unit: string) => num(n, { style: "unit", unit, unitDisplay: "narrow" });
  if (s >= 86400) return `${unit(Math.floor(s / 86400), "day")} ${unit(Math.floor((s % 86400) / 3600), "hour")}`;
  if (s >= 3600) return `${unit(Math.floor(s / 3600), "hour")} ${unit(Math.floor((s % 3600) / 60), "minute")}`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Below this, writing a conversation to the prompt cache again costs little: no note. */
const BIG_CACHE = 100_000;

/** Under "Your turn!": how long agent's conversation stays in the prompt cache, or that it left it. A message sent while
 * it is warm reads it back cheaply; after, the next one writes it all again. */
function CacheNote({ cache }: { cache: PromptCache }) {
  const end = cache.at ? cache.at + cache.ttl : 0;
  const now = useNow(end > Date.now() ? 30_000 : 0);
  const left = Math.max(0, end - now);
  const k = Math.round(cache.tokens / 1000);
  return left ? (
    <span className="ag-cache" data-tip={tn(k, "Sent before then, your message reads its {n}k token from the cache. After, it writes them all again, which costs more.", "Sent before then, your message reads its {n}k tokens from the cache. After, it writes them all again, which costs more.")}>
      {tn(k, "Cache warm for {min} min · {n}k token", "Cache warm for {min} min · {n}k tokens", { min: Math.ceil(left / 60_000) })}
    </span>
  ) : (
    <span className="ag-cache ag-cache-cold" data-tip={t("For new work, a new session starts smaller.")}>
      {cache.at ? tn(k, "Cache expired · your next message writes all {n}k token again", "Cache expired · your next message writes all {n}k tokens again") : tn(k, "New model, no cache · your next message writes all {n}k token again", "New model, no cache · your next message writes all {n}k tokens again")}
    </span>
  );
}

/** A battery with nothing left: what an agent out of credits waits on. */
const NoCredits = (
  <svg width={22} height={22} viewBox="0 0 16 16" fill="none" stroke="currentColor" style={{ strokeWidth: 1.4 }} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 5h10.5a.5.5 0 0 1 .5.5v5a.5.5 0 0 1-.5.5H2a.5.5 0 0 1-.5-.5v-5A.5.5 0 0 1 2 5zM15 7v2" />
    <path d="M4 7.2v1.6" opacity={0.45} />
  </svg>
);

/** A ring filled to `done` (0 to 1), `children` in its middle. */
function Ring({ done, children }: { done: number; children: ReactNode }) {
  const c = 2 * Math.PI * 26;
  return (
    <span className="ag-ring">
      <svg viewBox="0 0 64 64" aria-hidden="true">
        <circle className="ag-ring-track" cx={32} cy={32} r={26} />
        {done > 0 && <circle className="ag-ring-fill" cx={32} cy={32} r={26} strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(1, done))} />}
      </svg>
      <span className="ag-ring-mid">{children}</span>
    </span>
  );
}

/** The usage limit agent `session`'s last run stopped at, under its log. Waiting for a reset, its ring fills toward the
 * time the agent continues by itself and counts down to it. Without one (out of credits) it waits for you. Continue now
 * goes on at once: credits added, or another agent picked in the prompt box. `onCancel` stops it. */
function LimitCard({ session, limit, onCancel }: { session: string; limit: AgentLimit; onCancel?: () => void }) {
  const go = useAction("agents.continue", { invalidate: [["agents"], ["worktrees"]] });
  const at = limit.continueAt ?? undefined;
  // Counted in minutes an hour or more ahead: no need to redraw each second.
  const now = useNow(!at ? 0 : at - Date.now() > 3_600_000 ? 30_000 : 1000);
  const left = at ? Math.max(0, at - now) : 0;
  const title = at ? t("Usage limit reached") : limit.credits ? t("Out of credits") : t("Usage limit reached");
  return (
    <div className={at ? "ag-limit" : "ag-limit ag-limit-out"} role="group" aria-label={title}>
      <Ring done={at ? 1 - left / Math.max(1, at - limit.since) : 0}>
        {at ? (left ? countdown(left) : "0:00") : NoCredits}
      </Ring>
      <div className="ag-limit-body">
        <span className="ag-limit-title">{title}</span>
        <span className="ag-limit-msg">{errText(limit.message)}</span>
        <span className="ag-limit-when">
          {!at
            ? limit.credits
              ? t("Add credits to your account, or pick another agent below, then continue.")
              : t("Its CLI did not say when the limit resets. Continue once it has, or pick another agent below.")
            : left
              ? tx("Continues by itself at {time}", { time: <strong>{clock(at)}</strong> })
              : t("Continuing…")}
        </span>
        <div className="ag-limit-actions">
          <button type="button" className="btn btn-primary btn-sm" disabled={go.isPending} onClick={() => go.mutate({ id: session })}>
            {go.isPending ? <span className="spinner" /> : <Icon name="play" size={12} />}
            {at ? t("Continue now") : t("Continue")}
          </button>
          {onCancel && (
            <button type="button" className="btn btn-sm" disabled={go.isPending} data-tip={at ? t("Don't continue when the limit resets") : t("Stop the agent")} onClick={onCancel}>
              {t("Cancel")}
            </button>
          )}
        </div>
        {at && <span className="ag-limit-hint">{t("Added credits, or picked another agent below? Continue now.")}</span>}
      </div>
    </div>
  );
}

type AuthStatus = { loggedIn: boolean; expiresAt: string | null };

// Each CLI's sign-in as the first card after its last sign-in saw it, kept while the app runs. Every agent that failed
// on the same expired sign-in sees the one new sign-in; a run failing after it starts over. shortcut: lost on restart,
// then Continue waits for one more sign-in; save it if that bites.
const authSeen = new Map<string, { status: string; signedIn?: number }>();

/** Whether `provider`'s CLI signed in again since its run failed at `failedAt`. An expired or revoked sign-in still
 * reads as signed in: only a new one differs from what the cards saw. */
function signedInAgain(provider: string, a: AuthStatus, failedAt: number) {
  const status = JSON.stringify(a);
  let seen = authSeen.get(provider);
  if (!seen || (seen.signedIn && failedAt > seen.signedIn)) authSeen.set(provider, (seen = { status }));
  if (!a.loggedIn || status === seen.status) return false;
  seen.signedIn ??= Date.now();
  return true;
}

/** Agent `session`'s run stopped because its CLI's sign-in expired. Sign in opens the CLI's sign-in in a terminal; the
 * card asks the CLI every 3 s and shows Continue once it signed in again. A CLI that can't say shows Continue at once. */
function SignInCard({ provider, failedAt, onContinue }: { provider: string; failedAt: number; onContinue: () => void }) {
  const qc = useQueryClient();
  const name = useAiCatalog().data?.providers.find((p) => p.info.id === provider)?.info.name ?? provider;
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const fresh = (a?: AuthStatus) => !!a && signedInAgain(provider, a, failedAt);
  const auth = useQuery({
    queryKey: ["aiAuth", provider],
    queryFn: () => rpc<AuthStatus>("ai.authStatus", { id: provider }),
    refetchInterval: (q) => (q.state.error || fresh(q.state.data) ? false : 3000),
    retry: false,
    gcTime: 0,
  });
  const done = auth.isError || fresh(auth.data);
  const signIn = () => {
    setBusy(true);
    setError(null);
    // The same sign-in the app-wide prompt offers: this card takes over from it.
    qc.setQueryData(["aiSignedOut"], null);
    rpc("ai.signIn", { id: provider })
      .then(() => setOpened(true), setError)
      .finally(() => setBusy(false));
  };
  const title = done ? (auth.isError ? t("Signed in again? You can continue") : t("You're signed in, you can continue")) : opened ? t("When you're done, you can continue") : t("Sign in to {name} again", { name });
  return (
    <div className="ag-limit" role="group" aria-label={title}>
      <Icon name={done ? "check" : "lock"} size={18} />
      <div className="ag-limit-body grow">
        <span className="ag-limit-title">{title}</span>
        <span className="ag-limit-when">
          {done
            ? t("The agent goes on where it stopped.")
            : opened
              ? t("Finish signing in in the terminal and your browser. Continue shows here once you're signed in.")
              : isLocal
                ? t("Its sign-in expired, so the agent stopped. Sign in opens a terminal running {command}.", { command: provider === "claude" ? "claude auth login" : provider })
                : t("Its sign-in expired, so the agent stopped. Sign in on the computer running Gitnetix: Continue shows here once you're signed in.")}
        </span>
        {!!error && <span className="ag-limit-msg">{errText(error instanceof Error ? error.message : String(error))}</span>}
        <div className="ag-limit-actions">
          {done ? (
            <button type="button" className="btn btn-primary btn-sm" onClick={onContinue}>
              <Icon name="play" size={12} />
              {t("Continue")}
            </button>
          ) : opened ? (
            <span className="spinner" aria-label={t("Waiting for the sign-in")} />
          ) : (
            isLocal && (
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={signIn}>
                {busy && <span className="spinner" />}
                {t("Sign in")}
              </button>
            )
          )}
        </div>
      </div>
    </div>
  );
}

/** What a subagent waits on you for, in a few words. */
const waitingOn = (a: AgentAsk) => (a.form !== undefined ? t("Waiting for your answer") : t("Waiting for you to allow {tool}", { tool: a.tool }));

/** What agent `session`'s run waits on you for: a question to answer, else an action to allow. `by`: the subagent asking, when it isn't the agent. */
function AskCard(p: { session: string; ask: AgentAsk; by?: string }) {
  return p.ask.form !== undefined ? <QuestionCard {...p} /> : <AllowCard {...p} />;
}

/** A question agent `session`'s run waits on you for: a skill's (AskUserQuestion) or an MCP server's. Pick an option, or type an
 *  answer, and Send; Skip lets the agent go on without. A server asking you to open a page shows where it goes, Open opens it. */
function QuestionCard({ session, ask, by }: { session: string; ask: AgentAsk; by?: string }) {
  const answer = useAction("agents.answer", { invalidate: [["agents"]] });
  // Their Yes and No follow the interface language.
  const lang = useLang();
  const fields = useMemo(() => askFields(ask), [ask, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const [got, setGot] = useState<Got>({});
  const reply = askReply(ask, fields, got);
  const server = ask.tool === "elicitation" ? serverLabel(ask.detail) : "";
  const form = ask.form as { mode?: string; url?: string };
  const url = server && form.mode === "url" ? (form.url ?? "") : "";
  const go = (allow: boolean, r: unknown = null) => answer.mutate({ id: session, ask: ask.id, allow, reply: r });
  const set = (f: Field, next: Partial<Got[string]>) => setGot((g) => ({ ...g, [f.key]: { ...(g[f.key] ?? { picked: [], text: "" }), ...next } }));
  // One answer per question unless it takes several: a pick clears what was typed, and typing clears the pick.
  const pick = (f: Field, i: number) => {
    const now = got[f.key]?.picked ?? [];
    set(f, f.multi ? { picked: now.includes(i) ? now.filter((x) => x !== i) : [...now, i] } : { picked: now[0] === i ? [] : [i], text: "" });
  };
  const title = url ? t("{server} asks you to open a page", { server }) : server ? t("{server} asks you", { server }) : t("The agent asks you");
  return (
    <div className="ag-limit ag-asking" role="group" aria-label={title}>
      <Icon name={url ? "external" : "comment"} size={18} />
      <div className="ag-limit-body grow">
        {by !== undefined && <span className="ag-ask-by ellipsis">{t("Subagent")} · {by || t("Subagent")}</span>}
        <span className="ag-limit-title">{title}</span>
        {ask.description && <span className="ag-limit-msg">{ask.description}</span>}
        {url && <code className="ag-ask-detail">{url}</code>}
        {fields.map((f) => (
          <div key={f.key} className="ag-ask-q">
            <span className="ag-ask-q-text">
              {f.chip && <span className="ag-ask-chip">{f.chip}</span>}
              {f.title}
            </span>
            {f.hint && <span className="ag-limit-when">{f.hint}</span>}
            {f.opts.length > 0 && (
              <div className="ag-ask-opts">
                {f.opts.map((o, i) => (
                  <button key={i} type="button" className="btn btn-sm ag-ask-opt" aria-pressed={!!got[f.key]?.picked.includes(i)} onClick={() => pick(f, i)}>
                    <span className="ag-ask-opt-label">{o.label}</span>
                    {o.hint && <span className="ag-ask-opt-hint">{o.hint}</span>}
                  </button>
                ))}
              </div>
            )}
            {f.text && (
              <input
                className="input"
                type={f.text === "string" ? "text" : "number"}
                aria-label={f.title}
                placeholder={f.opts.length ? t("Or type your own answer") : undefined}
                value={got[f.key]?.text ?? ""}
                onChange={(e) => set(f, f.multi || !f.opts.length ? { text: e.target.value } : { text: e.target.value, picked: [] })}
              />
            )}
          </div>
        ))}
        <div className="ag-limit-actions ag-ask-actions">
          {url ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={answer.isPending}
              onClick={() => {
                void openExternal(url);
                go(true);
              }}
            >
              <Icon name="external" size={12} />
              {t("Open")}
            </button>
          ) : (
            <button type="button" className="btn btn-primary btn-sm" disabled={!reply || answer.isPending} onClick={() => go(true, reply)}>
              <Icon name="send" size={12} />
              {t("Send")}
            </button>
          )}
          <button type="button" className="btn btn-sm" disabled={answer.isPending} onClick={() => go(false)}>
            {server ? t("Decline") : t("Skip")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** MCP server `server` needs you to sign in before agent `session` can use it. Sign in opens its sign-in page in your browser;
 *  once its CLI says the server is connected, the agent goes on by itself (`agents.signIn`). A claude.ai connector is connected
 *  on claude.ai, which can't tell Gitnetix: Continue tells the agent then. */
function McpSignInCard({ session, server }: { session: string; server: string }) {
  const name = serverLabel(server);
  const start = useAction<{ url: string; waits: boolean }>("agents.signIn");
  const tell = useAction("agents.message", { invalidate: [["agents"]] });
  const opened = start.data?.url ? start.data : undefined;
  const signIn = () => start.mutate({ id: session, server }, { onSuccess: (r) => void (r.url && openExternal(r.url)) });
  const title = !opened ? t("Sign in to {name}", { name }) : opened.waits ? t("Finish signing in to {name}", { name }) : t("Connect {name}, then continue", { name });
  return (
    <div className="ag-limit" role="group" aria-label={title}>
      <Icon name="lock" size={18} />
      <div className="ag-limit-body grow">
        <span className="ag-limit-title">{title}</span>
        <span className="ag-limit-when">
          {!opened
            ? t("The agent needs {name}, which asks you to sign in first. Sign in opens its sign-in page in your browser.", { name })
            : opened.waits
              ? t("Sign in on the page your browser opened. The agent goes on by itself once you're signed in.")
              : t("Connect it on the claude.ai page your browser opened, then Continue.")}
        </span>
        {/* shortcut: the sign-in page sends the browser back to localhost, so from a phone it can't finish; take the address it ends on (mcp_oauth_callback_url) if phones need it. */}
        {!isLocal && !server.startsWith("claude.ai ") && <span className="ag-limit-hint">{t("Sign in from the computer running Gitnetix: the page comes back to it.")}</span>}
        <div className="ag-limit-actions">
          {!opened ? (
            <button type="button" className="btn btn-primary btn-sm" disabled={start.isPending} onClick={signIn}>
              {start.isPending ? <span className="spinner" /> : <Icon name="external" size={12} />}
              {t("Sign in")}
            </button>
          ) : (
            <>
              {opened.waits ? (
                <span className="spinner" aria-label={t("Waiting for the sign-in")} />
              ) : (
                <button type="button" className="btn btn-primary btn-sm" disabled={tell.isPending} onClick={() => tell.mutate({ id: session, text: `I connected ${server}. Go on with what needed it.` })}>
                  <Icon name="play" size={12} />
                  {t("Continue")}
                </button>
              )}
              <button type="button" className="btn btn-sm" onClick={() => void openExternal(opened.url)}>
                {t("Open again")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** An action agent `session`'s run waits on you for. Allow runs it; Refuse has the agent look for another way, or say what is blocked.
 *  `by`: the subagent asking, when it isn't the agent. */
function AllowCard({ session, ask, by }: { session: string; ask: AgentAsk; by?: string }) {
  const answer = useAction("agents.answer", { invalidate: [["agents"]] });
  const go = (allow: boolean) => answer.mutate({ id: session, ask: ask.id, allow });
  return (
    <div className="ag-limit" role="group" aria-label={t("Allow {tool}?", { tool: ask.tool })}>
      <Icon name="lock" size={18} />
      <div className="ag-limit-body grow">
        {by !== undefined && <span className="ag-ask-by ellipsis">{t("Subagent")} · {by || t("Subagent")}</span>}
        <span className="ag-limit-title">{t("Allow {tool}?", { tool: ask.tool })}</span>
        {ask.description && <span className="ag-limit-when">{ask.description}</span>}
        {ask.detail && <code className="ag-ask-detail">{ask.detail}</code>}
        <div className="ag-limit-actions ag-ask-actions">
          <button type="button" className="btn btn-primary btn-sm" disabled={answer.isPending} onClick={() => go(true)}>
            <Icon name="check" size={12} />
            {t("Allow")}
          </button>
          <button type="button" className="btn btn-danger btn-sm" disabled={answer.isPending} onClick={() => go(false)}>
            <Icon name="close" size={12} />
            {t("Refuse")}
          </button>
        </div>
      </div>
    </div>
  );
}

const TASK_ICON: Record<AgentTask["kind"], string> = { workflow: "layers", agent: "sparkle", shell: "terminal", other: "more" };

type SubShown = ReturnType<typeof subState> | "asking";
const subStates = (): Record<SubShown, [label: string, cls: string]> => ({
  running: [t("Working"), "glow-working"],
  asking: [t("Waiting for you"), "c-warn"],
  done: [t("Done"), "faint"],
  failed: [t("Failed"), "c-del"],
  stopped: [t("Stopped"), "faint"],
  limited: [t("Limit hit"), "c-warn"],
});

/** Subagent state `s`'s label and colour: one a usage limit stopped waits for the reset while that limit holds its agent (`held`). */
const subLabel = (s: SubShown, held?: boolean): [string, string] => (s === "limited" && held ? [t("Limit hit · Waiting for the reset"), "c-warn"] : subStates()[s]);

/** A subagent's steps, its own tool calls. */
const subSteps = (b: SubBlock) => b.lines.filter((l) => l.kind === "run" || l.kind === "dim");

/** What subagent `b` did: what it was asked, then its steps and words, drawn as the agent's own. `live`: it works on its last steps, which stay open.
 *  `lines`: its lines with your messages to it, when you sent some (`withYours`). */
function SubagentWork({ b, live, session, lines = b.lines }: { b: SubBlock; live: boolean; session?: string; lines?: LogLine[] }) {
  const list = subBlocks(lines);
  return (
    <div className="ag-sub-work">
      {b.info.prompt && (
        <div className="ag-sub-asked">
          <span className="ag-sub-label">{t("Asked")}</span>
          <Clamp text={b.info.prompt} />
        </div>
      )}
      {list.map((x, i) =>
        x.kind === "ai" ? (
          <div key={i} className="ag-ai">
            <Markdown text={x.text} />
            <Files files={shown(x.text)} session={session} />
          </div>
        ) : x.kind === "steps" ? (
          <Steps key={i} lines={x.lines} open={live && i === list.length - 1} />
        ) : x.kind === "err" ? (
          <div key={i} className="ag-err">
            <span>✕ {errText(x.text)}</span>
          </div>
        ) : x.kind === "you" ? (
          <div key={i} className="ag-sub-you">
            <span className="ag-sub-label">{t("You, through the agent")}</span>
            <Clamp text={x.text} />
          </div>
        ) : null,
      )}
      {!list.length && <span className="ag-sub-none">{live ? t("Starting…") : t("Nothing logged.")}</span>}
    </div>
  );
}

/** A subagent or command the view shows. Kept once it ends: a command then leaves the run's tasks. */
type Viewed = { id: string; kind: AgentTask["kind"]; description: string; session: string };

// Colors and cursor moves a command printed, and the lines a carriage return wrote over.
const plain = (out: string) => out.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/^.*\r(?!\n)/gm, ""); // eslint-disable-line no-control-regex

/** What went wrong in subagent `b`: how it failed, else the errors it hit on the way, which it may have got past. */
function problem(b: SubBlock, state: SubShown): { failed: boolean; title: string; text: string } | undefined {
  const errs = b.lines.filter((l) => l.kind === "err");
  const last = (kind: string) => b.lines.filter((l) => l.kind === kind).at(-1)?.text.replace(/^[✦✕] /, "");
  if (state === "failed") return { failed: true, title: t("It failed"), text: last("ai") ?? last("err") ?? t("Its CLI gave no reason.") };
  if (state === "limited") return { failed: false, title: t("A usage limit stopped it"), text: last("ai") ?? last("err") ?? "" };
  if (errs.length) return { failed: false, title: tn(errs.length, "{n} error on the way", "{n} errors on the way"), text: t("Last: {error}", { error: errText(last("err") ?? "") }) };
}

/** Where a subagent's view sits in a page instead of a modal (Worktrees & agents, `SubagentView`): its number, the agent's branch
 *  `parent` that `onParent` selects, and `actions` under its work (its worktree's close options). */
type Inline = { n?: number; parent?: string; onParent?: () => void; actions?: ReactNode };

/** Subagent or command `v` of agent `v.session`'s run, in a view of its own like an agent's. A subagent: what it was asked, its work as
 *  it goes, the actions it waits on you to allow, what went wrong, and a box to message it, which the agent passes on. A command: what
 *  it runs and what it prints, as it prints it, and how it ended. `task`: it, while it works in the background.
 *  The files its steps and words name, from the agent's folder `cwd`, preview over it as project `pid`'s (desktop only). */
function TaskView({ v, lines, sub, task, working, held, tasks, asks, over, onClose, inline, cwd, pid }: { v: Viewed; lines: LogLine[]; sub?: SubBlock; task?: AgentTask; working: boolean; held?: boolean; tasks: AgentTask[]; asks: AgentAsk[]; over: boolean; onClose?: () => void; inline?: Inline; cwd?: string; pid?: string }) {
  const now = useNow(task ? 1000 : 0);
  const [viewing, setViewing] = useState<string>();
  // No `open`: a file opened in the project would show under this view.
  const files = useMemo(() => (cwd && pid ? { root: cwd, view: setViewing } : null), [cwd, pid]);
  const stop = useAction<unknown, { id: string; task: string }>("agents.stopTask");
  const send = useAction<unknown, { id: string; text: string }>("agents.message", { invalidate: [["agents"]] });
  const [text, setText] = useState("");
  const mine = asks.filter((a) => a.agent === v.id);
  const state: SubShown | undefined = sub && (mine.length ? "asking" : subState(sub, working, tasks));
  const shell = v.kind === "shell";
  const out = useQuery({
    queryKey: ["taskOutput", v.session, v.id],
    queryFn: () => rpc<TaskOutput>("agents.taskOutput", { id: v.session, task: v.id }),
    enabled: shell,
    // Once a second while it runs, then until its end and last words come (none once its run is gone).
    refetchInterval: (q) => (task || !(q.state.data?.status || q.state.error) ? 1000 : false),
    retry: false,
  });
  const ended = out.data?.status;
  const [label, cls] = state ? subLabel(state, held) : task ? [t("Running"), "glow-working"] : ended === "failed" ? [t("Failed"), "c-del"] : ended === "stopped" ? [t("Stopped"), "faint"] : [t("Ended"), "faint"];
  const own = useMemo(() => (sub ? withYours(sub, lines) : []), [sub, lines]);
  const trouble = sub && state ? problem(sub, state) : ended === "failed" ? { failed: true, title: t("It failed"), text: out.data?.summary ?? "" } : undefined;
  // Its last words ask something: the box says you can answer.
  const asksYou = !!sub && /\?\s*$/.test(sub.lines.filter((l) => l.kind === "ai").at(-1)?.text ?? "");
  // Following the end of what it prints, unless scrolled up.
  const pre = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    if (pre.current && follow.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [out.data?.output]);
  const go = () => {
    const t = text.trim();
    if (!t || !sub) return;
    send.mutate({ id: v.session, text: toSub(v.id, sub.info.description || v.description, t) }, { onSuccess: () => setText("") });
  };
  const meta = [shell ? t("Command") : t("Subagent"), sub?.info.type, sub?.info.worktree && t("own worktree"), task && took(Math.max(0, now - task.at))].filter(Boolean).join(" · ");
  const title = v.description || (shell ? t("Background command") : t("Subagent"));
  const to = out.data?.command && outputFile(out.data.command);
  const head = (
    <span className="ag-view-sub">
      <span className={`ag-sub-state ${cls}`}>{label}</span>
      {meta}
    </span>
  );
  const stopIt = task && (
    <button type="button" className="btn btn-sm ag-view-stop" disabled={stop.isPending} onClick={() => stop.mutate({ id: v.session, task: v.id })}>
      <Icon name="stop" size={12} />
      {t("Stop")}
    </button>
  );
  const reply = sub && (
    <div className="ag-view-reply">
      <TextArea
        rows={2}
        value={text}
        placeholder={asksYou ? t("Answer the subagent…") : t("Message the subagent…")}
        aria-label={t("Message the subagent")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (!enterSends(e) || composing(e)) return;
          e.preventDefault();
          go();
        }}
      >
        <span className="hint">{over || !working ? t("The agent passes it on now.") : t("The agent passes it on once its turn ends.")}</span>
        <button type="button" className="btn btn-primary btn-sm" disabled={!text.trim() || send.isPending} onClick={go}>
          <Icon name="send" size={12} />
          {t("Send")}
        </button>
      </TextArea>
    </div>
  );
  const body = (
    <FileRoot.Provider value={files}>
      {viewing && pid && <LocalFile pid={pid} session={v.session} path={viewing} onClose={() => setViewing(undefined)} />}
      {trouble && (
        <div className="ag-view-problem" role="alert" data-failed={trouble.failed || undefined}>
          <Icon name="alert" size={16} />
          <div className="col grow">
            <span className="ag-view-problem-title">{trouble.title}</span>
            <span className="ag-view-problem-text">{trouble.text}</span>
          </div>
        </div>
      )}
      {mine.map((a) => (
        <AskCard key={a.id} session={v.session} ask={a} />
      ))}
      {sub && <SubagentWork b={sub} live={state === "running" || state === "asking"} session={v.session} lines={own} />}
      {shell && (
        <>
          {out.data?.command && <code className="ag-ask-detail">{out.data.command}</code>}
          {out.data?.output != null ? (
            <pre
              ref={pre}
              className="ag-view-out"
              onScroll={(e) => {
                const el = e.currentTarget;
                follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
              }}
            >
              {out.data.cut && <span className="faint">{t("… its start is cut")}{"\n"}</span>}
              {plain(out.data.output) || <span className="faint">{to ? t("Output goes to {file}", { file: to }) : t("Nothing printed yet.")}</span>}
            </pre>
          ) : (
            <span className="ag-sub-none">{out.isPending ? t("Loading…") : out.data ? t("Its output file is gone.") : out.error ? errText(out.error.message) : t("No output to show.")}</span>
          )}
          {out.data?.summary && ended !== "failed" && <span className="ag-sub-none">{out.data.summary}</span>}
        </>
      )}
      {!sub && !shell && <span className="ag-sub-none">{task?.doing || t("This task shows no work of its own.")}</span>}
    </FileRoot.Provider>
  );
  if (inline) {
    const { test, name } = subName(v.description);
    return (
      <div className="ag-view" role="region" aria-label={inline.n ? t("Subagent {n}", { n: inline.n }) : title}>
        <div className="ag-view-head">
          <div className="col grow" style={{ gap: 3, minWidth: 0 }}>
            <h2 className="ag-view-title">
              {inline.n && <span className="ag-view-n">{t("Subagent {n}", { n: inline.n })}</span>}
              {test && <span className="tag">{t("test")}</span>}
              <span className="ellipsis">{name || title}</span>
            </h2>
            <span className="muted ag-view-meta">
              {head}
              {inline.parent && (
                <span className="ag-view-by">
                  {tx("for the agent on {branch}", {
                    branch: (
                      <button type="button" className="link-btn mono" data-tip={t("Open the agent")} onClick={inline.onParent}>
                        {inline.parent}
                      </button>
                    ),
                  })}
                </span>
              )}
            </span>
          </div>
          {stopIt}
        </div>
        <div className="ag-view-body">
          {body}
          {inline.actions}
        </div>
        {reply && <div className="ag-view-foot">{reply}</div>}
      </div>
    );
  }
  return (
    <Modal title={title} sub={head} width={760} height={720} onClose={onClose} actions={stopIt} footer={reply}>
      {body}
    </Modal>
  );
}

/** Subagent `id` of agent session `s` in a page of its own (Worktrees & agents): its view, inline. */
export function SubagentView({ s, id, ...inline }: { s: AgentSession; id: string } & Inline) {
  const list = blocks(s.lines);
  const sub = list.find((b): b is SubBlock => b.kind === "agent" && b.id === id);
  const tasks = s.tasks ?? [];
  const v: Viewed = { id, kind: "agent", description: sub?.info.description ?? "", session: s.id };
  return <TaskView v={v} lines={s.lines} sub={sub} task={tasks.find((t) => t.id === id)} working={s.status === "running" || s.status === "paused"} held={!!s.limit} tasks={tasks} asks={s.asks ?? []} over={lastOwn(list)?.kind === "wait"} inline={inline} cwd={s.cwd} pid={s.projectId} />;
}

/** A subagent the agent started, as one row where it started: what it does and how far it got; opened, its work. `onView` opens its own view. */
function Subagent({ b, n, state, held, session, onView }: { b: SubBlock; n?: number; state: SubShown; held: boolean; session?: string; onView?: () => void }) {
  const [open, setOpen] = useState(false);
  const steps = subSteps(b);
  const [label, cls] = subLabel(state, held);
  const live = state === "running" || state === "asking";
  const meta = [b.info.type, b.info.worktree && t("own worktree"), tn(steps.length, "{n} step", "{n} steps")].filter(Boolean).join(" · ");
  return (
    <div className="ag-act">
      <div className="ag-sub">
        <div className="ag-sub-top">
          <button type="button" className="ag-sub-head" aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
            <span className="ag-sub-what ellipsis" title={b.info.description}>{b.info.description || t("Subagent")}</span>
            <span className={`ag-sub-state ${cls}`}>
              <span>{label}</span>
            </span>
          </button>
          {onView && (
            <button type="button" className="btn btn-ghost btn-icon ag-sub-view" aria-label={b.info.description ? t("Open {name}", { name: b.info.description }) : t("Open the subagent")} data-tip={t("Open its view")} onClick={onView}>
              <Icon name="maximize" size={12} />
            </button>
          )}
        </div>
        <span className="ag-sub-meta ellipsis">{n ? t("Subagent {n}", { n }) : t("Subagent")} · {meta}</span>
        {live && !open && steps.length > 0 && <span className="ag-sub-now ellipsis">{steps[steps.length - 1].text.trim()}</span>}
        {open && <SubagentWork b={b} live={live} session={session} />}
      </div>
    </div>
  );
}

/** What an agent's run left going in the background: its close options show only once all of it ends, but once its turn
 *  is over (`over`) you can reply meanwhile. `session`: the agent's id, for each task's Stop (Claude Code's `stop_task`:
 *  that task alone ends, the run goes on). `subs`: the subagents' work by task id; `asks`: what the run waits on you to
 *  allow, which a subagent asking says. A subagent's or command's row opens its view (`onView`). */
function TasksCard({ tasks, session, subs, over, asks, onView }: { tasks: AgentTask[]; session?: string; subs: Map<string, SubBlock>; over: boolean; asks: AgentAsk[]; onView: (t: AgentTask) => void }) {
  // Their running times count up.
  const now = useNow(1000);
  const stop = useAction<unknown, { id: string; task: string }>("agents.stopTask");
  return (
    <div className="ag-bg" role="group" aria-label={t("Working in the background")}>
      <div className="ag-bg-head">
        <span className="ag-bg-title">{t("Working in the background")}</span>
        <span className="faint">{tasksLabel(tasks)}</span>
      </div>
      <ul className="ag-bg-list">
        {tasks.map((task) => (
          <li key={task.id} className="ag-bg-task">
            <Icon name={TASK_ICON[task.kind]} size={13} />
            {session && (subs.has(task.id) || task.kind === "shell") ? (
              <button type="button" className="ag-bg-what ag-bg-open ellipsis" title={task.description} data-tip={task.kind === "shell" ? t("See what it runs and prints") : t("See what it does")} onClick={() => onView(task)}>
                <span className="ellipsis">{task.description || (task.kind === "shell" ? t("Background command") : t("Subagent"))}</span>
                <Icon name="chevronRight" size={11} />
              </button>
            ) : (
              <span className="ag-bg-what ellipsis" title={task.description}>{task.description || t("Background task")}</span>
            )}
            <span className="ag-bg-time">{took(Math.max(0, now - task.at))}</span>
            {session && (
              <button
                type="button"
                className="btn btn-ghost btn-icon ag-bg-stop"
                aria-label={task.description ? t("Stop {name}", { name: task.description }) : t("Stop this background task")}
                data-tip={t("Stop this task")}
                disabled={stop.isPending && stop.variables?.task === task.id}
                onClick={() => stop.mutate({ id: session, task: task.id })}
              >
                <Icon name="stop" size={12} />
              </button>
            )}
            {task.agents && (
              <span className="ag-bg-agents">
                <span className="ag-bg-bar" aria-hidden="true"><i style={{ width: `${(100 * task.agents[0]) / Math.max(1, task.agents[1])}%` }} /></span>
                {tn(task.agents[1], "{done} of {n} agent done", "{done} of {n} agents done", { done: task.agents[0] })}
              </span>
            )}
            {asks.some((a) => a.agent === task.id) ? (
              <span className="ag-bg-doing ag-bg-asks">{waitingOn(asks.find((a) => a.agent === task.id)!)}</span>
            ) : (
              task.doing && <span className="ag-bg-doing ellipsis" title={task.doing}>{task.doing}</span>
            )}
          </li>
        ))}
      </ul>
      <span className="ag-bg-hint">{over ? t("You can reply now: the agent answers while this works, and carries on with your task when it ends.") : t("The agent carries on with your task when this work ends.")}</span>
    </div>
  );
}

/** Images, audio and video a reply shows, as its prompt asks: the local paths of its Markdown images, `![What it shows](/path.png)`. */
const shown = (text: string) => [...new Set([...text.matchAll(/!\[[^\]]*\]\(<?([^<>)]+?)>?\)/g)].map((m) => m[1].trim()))].filter((p) => (isImage(p) || isAudio(p) || isVideo(p)) && !/^\w+:\/\//.test(p));

/** Blocks a log draws when opened, and adds each time it is scrolled near its top: drawn whole, a 600-line log froze WebKitGTK
 * ~100 ms on each switch to it, ~40 ms this way. (content-visibility on the blocks gained ~10% more there, but their guessed
 * heights made the log jump while scrolled up: WebKit has no scroll anchoring.) */
const TAIL = 60;

/** What the search looks through: the text of your messages, the replies (a code block's lines, not its language) and the notes. */
const SAID = ".ag-said, .ag-ai > .md > :not(.code-block), .ag-ai > .md > .code-block > pre, .ag-note, .ag-err > span";
const NOT_FOUND = { ranges: [] as Range[], at: -1 };
const NO_FOLDS: ReadonlySet<number> = new Set();

/** `actions` show under "Your turn!" when the agent did not ask a question; `picks` are its options picked for the prompt box; `session` is the agent's id, for the files you sent it; `queued` are your messages waiting for its run to end, and `onEditQueued` gets one taken off to edit.
 * `working`: its run is going (or paused), so the last turn stays unfolded. `canSendNow`: its run can be cut short for the queue (Claude Code, which resumes its task).
 * `limit`: the usage limit its last run stopped at, shown under the log until it continues; `onCancelLimit` stops it instead.
 * `asks`: actions its run waits on you to allow, each as a card at the end of the log. `tasks`: what its run has going in
 * the background, shown while it works. `cwd`: the folder it works in, which the files its replies name are in; `onOpenFile` opens one of them (its path from `cwd`), false when no file list has it.
 * A sound or a video they name plays here, and another image or Markdown file shows here, as project `projectId`'s (desktop only).
 */
export function AgentLog({ lines, empty, picks, onPicks, actions, thinking, working, provider, session, queued = [], onEditQueued, canSendNow, limit, onCancelLimit, asks = [], tasks = [], signIns, cwd, onOpenFile, projectId, cache }: { lines: LogLine[]; empty?: ReactNode; picks: Choice[]; onPicks: (c: Choice[]) => void; actions?: ReactNode; thinking?: boolean; working?: boolean; provider?: string; session?: string; queued?: string[]; onEditQueued?: (text: string) => void; canSendNow?: boolean; limit?: AgentLimit | null; onCancelLimit?: () => void; asks?: AgentAsk[]; tasks?: AgentTask[]; signIns?: string[]; cwd?: string; onOpenFile?: (path: string) => Promise<boolean>; projectId?: string; cache?: PromptCache | null }) {
  const me = useMe();
  // The history below is memoized: it is drawn again in a new language.
  const lang = useLang();
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const list = blocks(lines);
  // Drawn from block `from` on: a session opens on its last TAIL blocks, new ones join after them (the start stays put, so
  // nothing shifts under someone reading back) and older ones come as the log is scrolled up.
  const [tail, setTail] = useState({ session, from: Infinity });
  // Scrolled up from the end: where the log ended then, so the way back counts what came since. Another session's log starts at its end.
  const [away, setAway] = useState<number | null>(null);
  if (tail.session !== session && away !== null) setAway(null);
  if (tail.session !== session || (tail.from === Infinity && list.length)) setTail({ session, from: list.length ? Math.max(0, list.length - TAIL) : Infinity });
  const from = Math.min(tail.session === session ? tail.from : Infinity, Math.max(0, list.length - TAIL));
  // Distance to the bottom kept while blocks are added above, so what is on screen stays put (WebKit has no scroll anchoring).
  const keep = useRef<number | null>(null);
  const more = () => {
    const el = ref.current;
    if (!el || from === 0) return;
    keep.current = el.scrollHeight - el.scrollTop;
    setTail({ session, from: Math.max(0, from - TAIL) });
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Following the end, it stays at the end: opened on a short log, `keep` was taken before the log first scrolled there.
    if (keep.current !== null) el.scrollTop = stick.current ? el.scrollHeight : el.scrollHeight - keep.current;
    keep.current = null;
    // Too short to scroll up: nothing would ask for more.
    if (el.scrollHeight - el.clientHeight < 400) more();
  }, [from]); // eslint-disable-line react-hooks/exhaustive-deps
  const qs = questions(lines);
  // Its turn is over: what is left is work in the background, and you can reply meanwhile.
  const over = lastOwn(list)?.kind === "wait";
  // What its last reply asks you to sign in to: a page of its own (`stripe login`'s link), an MCP server it could not use.
  const reply = lastReply(lines);
  const links = useMemo(() => signInLinks(reply), [reply]);
  const servers = signInsNamed(reply, signIns);
  const subs = useMemo(() => new Map(list.flatMap((b) => (b.kind === "agent" ? [[b.id, b] as const] : []))), [list]);
  // What a subagent's row shows changes with these, not with each second of progress.
  const going = tasks.map((t) => t.id).join();
  const asking = asks.map((a) => a.agent ?? "").join();
  // Through a ref: a new handler on each key typed below would redraw every file link.
  const opener = useRef(onOpenFile);
  opener.current = onOpenFile;
  const canOpen = !!onOpenFile;
  const [viewing, setViewing] = useState<string>();
  // The subagent or command open in its own view.
  const [viewed, setViewed] = useState<Viewed>();
  const canPlay = !!session && !!projectId;
  const fileRoot = useMemo(() => {
    if (!cwd) return null;
    const open = async (p: string) => {
      // A diff has nothing to show of a sound or a video: it plays here, listed or not.
      if (!canPlay || !plays(p)) return opener.current!(p);
      setViewing(`${cwd}/${p}`);
      return true;
    };
    return { root: cwd, open: canOpen ? open : undefined, view: projectId ? setViewing : undefined };
  }, [cwd, canOpen, canPlay, projectId]);
  // A usage limit holds it: its card shows under the log.
  const held = !!limit && !!session && !working;
  // Picks for questions no longer asked (answered, another session) leave the prompt box.
  const live = picks.filter((p) => qs[p.qi]?.text === p.q && qs[p.qi].opts.some((o) => o.n === p.n));
  useEffect(() => {
    if (live.length !== picks.length) onPicks(live);
  });
  // A turn a usage limit holds isn't over: it goes on after the reset, its subagents in view meanwhile.
  const fold = useMemo(() => folds(list, !!working || held), [list, working, held]);
  // The folds you opened, in this session's log.
  const [unfolded, setUnfolded] = useState({ session, at: NO_FOLDS });
  const opened = unfolded.session === session ? unfolded.at : NO_FOLDS;
  const setFold = (at: number, open: boolean) => setUnfolded({ session, at: new Set([...opened].filter((x) => x !== at).concat(open ? [at] : [])) });
  // The search, on Ctrl+F (Cmd+F) while the focus is in the agent panel: it marks each match in the messages, starts on the
  // newest and steps through them. While it is open, the blocks with a match are drawn, unfolded and shown whole.
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState(NOT_FOUND);
  const findInput = useRef<HTMLInputElement>(null);
  // Typing and the arrows bring the current match into view; text redrawn under it doesn't.
  const jump = useRef(false);
  const q = finding ? query.toLowerCase() : "";
  const hits = useMemo(() => new Set(q ? list.flatMap((b, i) => ("text" in b && b.kind !== "wait" && b.text.toLowerCase().includes(q) ? [i] : [])) : []), [list, q]);
  // A match above what is drawn: drawn from there on.
  const [top = Infinity] = hits;
  if (top < from && tail.session === session) setTail({ session, from: top });
  const searched = useMemo(() => new Set([...fold].filter(([at, f]) => [...hits].some((h) => h >= at && h < f.end)).map(([at]) => at)), [fold, hits]);
  const openFind = () => {
    setFinding(true);
    // The bar is drawn once open: its field takes the focus after.
    requestAnimationFrame(() => {
      findInput.current?.focus();
      findInput.current?.select();
    });
  };
  useFindKey(openFind, false, ref);
  const closeFind = () => {
    // Closing leaves the log as the search showed it: the fold its match was in stays open.
    const body = found.ranges[found.at]?.startContainer.parentElement?.closest<HTMLElement>("[data-fold]");
    if (body) setFold(Number(body.dataset.fold), true);
    setFinding(false);
  };
  useEffect(() => {
    const el = ref.current;
    if (!q || !el) return setFound(NOT_FOUND);
    let frame = 0;
    const look = () => {
      frame = 0;
      const ranges = findRanges(el, q, SAID);
      setFound((f) => {
        // The match it was on stays current when matches come or go around it.
        const was = f.ranges[f.at];
        const k = was ? ranges.findIndex((r) => r.startContainer === was.startContainer && r.startOffset === was.startOffset) : -1;
        return { ranges, at: jump.current ? ranges.length - 1 : k >= 0 ? k : Math.min(f.at, ranges.length - 1) };
      });
    };
    look();
    // New lines, a fold opened, a code block's colors landing: the matches are found again.
    const mo = new MutationObserver(() => (frame ||= requestAnimationFrame(look)));
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      mo.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [q]);
  useEffect(() => {
    const { ranges, at } = found;
    // Without the highlight API (older WebKit) the arrows still scroll to each match.
    if ("highlights" in CSS && at >= 0) {
      CSS.highlights.set("ag-find", new Highlight(...ranges));
      const current = new Highlight(ranges[at]);
      current.priority = 1;
      CSS.highlights.set("ag-find-at", current);
    }
    const el = ref.current;
    if (el && at >= 0 && jump.current) {
      jump.current = false;
      const r = ranges[at].getBoundingClientRect();
      const v = el.getBoundingClientRect();
      if (r.top < v.top || r.bottom > v.bottom) el.scrollTop += r.top - v.top - v.height / 2;
    }
    return () => {
      if (!("highlights" in CSS)) return;
      CSS.highlights.delete("ag-find");
      CSS.highlights.delete("ag-find-at");
    };
  }, [found]);
  // One mark per answer: on the first reply, steps or folded work after each message of yours.
  const { opens, fresh } = useMemo(() => {
    const opens = new Set<number>();
    let fresh = true;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      const f = fold.get(i);
      if (b.kind === "you") fresh = true;
      else if (fresh && (f || b.kind === "ai" || b.kind === "steps")) {
        opens.add(i);
        fresh = false;
      }
      if (f) i = f.end - 1;
    }
    return { opens, fresh };
  }, [list, fold]);
  // A failed run can go again: the backend asks its last prompt again. Once: hidden while that call is out.
  const retry = useAction("agents.retry", { invalidate: [["agents"]] });
  const canRetry = !!session && !working && !thinking && !retry.isPending && list.at(-1)?.kind === "err";
  const again = useRef<() => void>(undefined);
  again.current = () => session && retry.mutate({ id: session });
  // The run failed because its CLI's sign-in expired (signed_out in ai.rs): a card offers to continue once signed in again.
  const signedOut = useMemo(() => canRetry && list.slice(list.map((b) => b.kind).lastIndexOf("you") + 1).some((b) => b.kind === "err" && /failed to authenticate|please run \/login/i.test(b.text)), [list, canRetry]);
  const unqueue = useAction<string>("agents.unqueue", { invalidate: [["agents"], ["worktrees"]] });
  const sendNow = useAction("agents.sendNow", { invalidate: [["agents"], ["worktrees"]] });
  // Blocks drawn since you scrolled up: a wait is drawn as "Your turn!", not as a block.
  const news = away === null ? 0 : list.slice(away).filter((b) => b.kind !== "wait").length;
  const mark = useMemo(() => <AgentMark provider={provider} />, [provider]);
  // Following the end. The log shrinking or its pane growing scrolls nothing, so no scroll event says the end is back in reach.
  const toEnd = () => {
    const el = ref.current;
    if (!el) return;
    stick.current = true;
    setAway(null);
    el.scrollTop = el.scrollHeight;
  };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (stick.current) el.scrollTop = el.scrollHeight;
    else if (el.scrollHeight - el.scrollTop - el.clientHeight <= 300) setAway(null);
  }, [lines.length, thinking, working, queued.length, asks.length, tasks.length]);
  // Your first message is the task: once it scrolls out of the log, it pins to the top; `peek` unfolds it there.
  const task = list.find((b): b is Extract<Block, { kind: "you" }> => b.kind === "you");
  const ti = task ? list.indexOf(task) : -1;
  const first = useRef<HTMLDivElement>(null);
  const [gone, setGone] = useState(false);
  const [peek, setPeek] = useState(false);
  // Not drawn yet: it is above what is, so out of view.
  const taskOut = ti >= 0 && ti < from;
  useEffect(() => {
    setPeek(false);
    const el = first.current;
    if (!el) return setGone(taskOut);
    const io = new IntersectionObserver(([e]) => {
      setGone(!e.isIntersecting);
      if (e.isIntersecting) setPeek(false);
    }, { root: ref.current });
    io.observe(el);
    return () => io.disconnect();
  }, [ti, task?.text, taskOut]);
  // Redrawn only when the log grows: not on each key typed in the box below, nor on another session's output.
  const history = useMemo(() => {
    const one = (b: Block, i: number, marked: boolean): ReactNode => {
      switch (b.kind) {
        case "you":
          return (
            <div key={i} ref={b === task ? first : undefined} className="ag-you">
              <div className="ag-you-row">
                <Avatar profile={me} size={22} />
                <div className="ag-bubble">
                  <Said b={b} session={session} open={hits.has(i)} />
                </div>
              </div>
              <Meta at={b.at} text={b.text} />
            </div>
          );
        case "ai":
          return (
            <div key={i} className="ag-ai">
              {marked && mark}
              <Markdown text={b.text.replace(TICKET_MARKS, "\n\n***\n\n")} />
              <Files files={shown(b.text)} session={session} />
              <Meta at={b.at} text={b.text} />
            </div>
          );
        case "steps":
          // The newest steps stay open while the agent works on them.
          return (
            <div key={i} className="ag-act">
              {marked && mark}
              <Steps lines={b.lines} open={i === list.length - 1} />
            </div>
          );
        case "files":
          return (
            <div key={i} className="ag-act">
              <Changes b={b} session={session} pid={projectId} />
            </div>
          );
        case "wait":
          // Only the latest wait matters, drawn after the history; older ones are history.
          return null;
        case "err":
          return (
            <div key={i} className="ag-err">
              <span>✕ {errText(b.text)}</span>
              {canRetry && !signedOut && i === list.length - 1 && (
                <button type="button" className="btn btn-sm ag-retry" onClick={() => again.current?.()}>
                  <Icon name="refresh" size={12} />
                  {t("Retry")}
                </button>
              )}
            </div>
          );
        case "ok":
          return <div key={i} className="ag-note ag-ok">✓ {engineText(b.text)}</div>;
        case "limit":
          // The latest one shows as its card while it holds the agent.
          return held && i === list.length - 1 ? null : <div key={i} className="ag-note ag-limited">{errText(b.text)}</div>;
        case "agent": {
          const state = asks.some((a) => a.agent === b.id) ? "asking" : subState(b, !!working, tasks);
          return <Subagent key={i} b={b} n={subagents(lines).get(b.id)?.n} state={state} held={held} session={session} onView={session ? () => setViewed({ id: b.id, kind: "agent", description: b.info.description, session }) : undefined} />;
        }
        default:
          return <div key={i} className="ag-note">{engineText(b.text)}</div>;
      }
    };
    const out: ReactNode[] = [];
    for (let i = 0; i < list.length; i++) {
      const f = fold.get(i);
      if (f) {
        const at = i;
        const open = opened.has(at) || searched.has(at);
        if (f.end > from) out.push(<FoldRow key={`f${at}`} f={f} at={at} open={open} onToggle={() => setFold(at, !open)} mark={opens.has(at) ? mark : undefined}>{() => list.slice(at, f.end).map((b, j) => one(b, at + j, false))}</FoldRow>);
        i = f.end - 1;
      } else if (i >= from) out.push(one(list[i], i, opens.has(i)));
    }
    return out;
  }, [list, fold, from, task, opens, mark, me, session, canRetry, signedOut, held, working, going, asking, opened, searched, hits, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      {finding && (
        <FindBar
          className="ag-find"
          label={t("Find in the chat")}
          icon={<Icon name="search" size={14} className="faint" />}
          query={query}
          onQuery={(v) => {
            setQuery(v);
            jump.current = true;
          }}
          hits={q ? { i: Math.max(found.at, 0), n: found.ranges.length } : undefined}
          onStep={(back) => {
            const n = found.ranges.length;
            if (!n) return;
            jump.current = true;
            setFound({ ...found, at: (found.at + (back ? -1 : 1) + n) % n });
          }}
          onClose={closeFind}
          inputRef={findInput}
        />
      )}
      <div
        ref={ref}
        className="term-log ag-log"
        onScroll={(e) => {
          const el = e.currentTarget;
          const below = el.scrollHeight - el.scrollTop - el.clientHeight;
          stick.current = below < 24;
          setAway((a) => (below > 300 ? (a ?? list.length) : null));
          if (el.scrollTop < 400) more();
        }}
      >
        {task && gone && (
          <div className="ag-task">
            <div className="ag-task-card">
              <button type="button" className="ag-task-bar" aria-expanded={peek} data-tip={peek ? t("Fold") : t("Read the whole task")} onClick={() => setPeek(!peek)}>
                <Avatar profile={me} size={18} />
                <span className="ag-task-label">{t("Task")}</span>
                <span className="ellipsis grow">{!peek && (task.text || task.files.join(", "))}</span>
                <Icon name={peek ? "chevronUp" : "chevronDown"} size={12} />
              </button>
              {peek && (
                <div className="ag-task-full">
                  <Said b={task} session={session} clamp={false} />
                </div>
              )}
            </div>
          </div>
        )}
        {lines.length === 0 && <div className="ag-empty">{empty ?? t("No output yet.")}</div>}
        <FileRoot.Provider value={fileRoot}>{history}</FileRoot.Provider>
        {viewing && projectId && session && <LocalFile pid={projectId} session={session} path={viewing} onClose={() => setViewing(undefined)} />}
        {over && (
          <div className="ag-wait">
            <span className="ag-wait-chip">{t("Your turn!")}</span>
            {cache && cache.tokens >= BIG_CACHE && <CacheNote cache={cache} />}
            {qs.length > 0 && (
              <div className="ag-sugg" role="group" aria-labelledby="ag-sugg-label">
                {mark}
                <span id="ag-sugg-label" className="ag-sugg-label">{t("Suggestions")}</span>
                <Choices qs={qs} picks={picks} onPicks={onPicks} />
              </div>
            )}
            {links.length > 0 && (
              <div className="ag-choices">
                {links.map((l) => (
                  <button key={l.url} type="button" className="btn btn-primary btn-sm" data-tip={l.url} onClick={() => void openExternal(l.url)}>
                    <Icon name="external" size={12} />
                    <span className="ellipsis">{l.label}</span>
                  </button>
                ))}
              </div>
            )}
            {/* Closing the work waits for the work in the background, and for a sign-in it asked for. */}
            {qs.length === 0 && !links.length && !servers.length && actions && !working && <div className="ag-choices">{actions}</div>}
          </div>
        )}
        {session && asks.map((a) => <AskCard key={a.id} session={session} ask={a} by={a.agent ? (subs.get(a.agent)?.info.description ?? "") : undefined} />)}
        {session && servers.map((x) => <McpSignInCard key={x} session={session} server={x} />)}
        {working && tasks.length > 0 && <TasksCard tasks={tasks} session={session} subs={subs} over={over} asks={asks} onView={(t) => session && setViewed({ id: t.id, kind: t.kind, description: t.description, session })} />}
        {viewed && viewed.session === session && <TaskView v={viewed} lines={lines} sub={subs.get(viewed.id)} task={tasks.find((t) => t.id === viewed.id)} working={!!working} held={held} tasks={tasks} asks={asks} over={over} onClose={() => setViewed(undefined)} cwd={cwd} pid={projectId} />}
        {thinking && !asks.length && !over && (
          <div className="ag-act" role="status" aria-label={t("Agent is thinking")}>
            {fresh && mark}
            <span className="ag-dots" aria-hidden="true"><i /><i /><i /></span>
          </div>
        )}
        {held && <LimitCard session={session} limit={limit} onCancel={onCancelLimit} />}
        {signedOut && <SignInCard provider={provider ?? "claude"} failedAt={list.at(-1)?.at ?? 0} onContinue={() => again.current?.()} />}
        {queued.map((msg, i) => (
          <div key={i} className="ag-you ag-queued">
            <div className="ag-you-row">
              <Avatar profile={me} size={22} />
              <div className="ag-bubble">
                <Said b={said(msg)} session={session} />
              </div>
            </div>
            <div className="ag-queued-bar">
              {i === queued.length - 1 && <span>{limit ? t("Queued · sends when the agent continues") : t("Queued · sends when the agent finishes")}</span>}
              {session && (
                <>
                  {onEditQueued && (
                    <button type="button" className="ag-link" disabled={unqueue.isPending} onClick={() => unqueue.mutate({ id: session, index: i, text: msg }, { onSuccess: (r) => onEditQueued(r) })}>
                      {t("Edit")}
                    </button>
                  )}
                  <button type="button" className="ag-link" disabled={unqueue.isPending} onClick={() => unqueue.mutate({ id: session, index: i, text: msg })}>
                    {t("Remove")}
                  </button>
                  {i === queued.length - 1 && canSendNow && !limit && (
                    <button type="button" className="ag-link" disabled={sendNow.isPending} data-tip={t("Stop the agent and send this now")} onClick={() => sendNow.mutate({ id: session })}>
                      {t("Send now")}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        ))}
        {away !== null && (
          <div className="ag-jump">
            <button type="button" className="btn btn-sm" onClick={toEnd}>
              <Icon name="chevronDown" size={12} />
              {news > 0 ? tn(news, "{n} new", "{n} new") : t("Jump to the end")}
              {queued.length > 0 && <span className="faint">· {tn(queued.length, "{n} queued", "{n} queued")}</span>}
            </button>
          </div>
        )}
      </div>
    </>
  );
}

/** A file to send with a message: picked, pasted or dropped in the page, or a path dropped on the desktop window. */
export type Attachment = File | string;
/** What `agents.message` and `agents.start` take as `files`. */
export type Upload = { name: string; data?: string; path?: string };

// Files travel base64 in the request, which the companion server caps at 48 MB.
const MAX_UPLOAD = 25 * 1024 * 1024;
const nameOf = (a: Attachment) => (typeof a === "string" ? (a.split(/[\\/]/).pop() ?? a) : a.name);

/** `files` as `agents.message`, `agents.start` and `items.create` take them. */
export const uploads = (files: Attachment[]) =>
  Promise.all(files.map(async (f): Promise<Upload> => (typeof f === "string" ? { name: nameOf(f), path: f } : { name: f.name, data: await base64(f) })));

/** A sent image, large, over the chip `at` (under it in the top half); placed once, so it hides on scroll. */
export function Preview({ at, children }: { at: HTMLElement; children: ReactNode }) {
  const r = at.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.left, window.innerWidth - 384));
  return createPortal(
    <div className="ag-preview" role="tooltip" style={r.top > window.innerHeight / 2 ? { left, bottom: window.innerHeight - r.top + 6 } : { left, top: r.bottom + 6 }}>
      {children}
    </div>,
    document.body,
  );
}

/** Image `path` agent `session` was sent or shows, loaded when it first appears. */
function Shot({ session, path }: { session: string; path: string }) {
  const shot = useAgentFile(session, path);
  return shot.data ? <img src={dataUrl(path, shot.data)} alt={nameOf(path)} data-agent={session} data-src={path} /> : shot.isError ? <span className="faint">{t("Could not load {name}", { name: nameOf(path) })}</span> : <span className="spinner" />;
}

/** ←/→ `step` back and forth through `n` things shown full size, when there are several. */
export function useArrows(n: number, step: (d: number) => void) {
  const latest = useRef(step);
  latest.current = step;
  useEffect(() => {
    if (n < 2) return;
    const k = (e: globalThis.KeyboardEvent) => {
      // A focused slider (an image's swipe, a sound's position) or video takes its own arrows.
      if (e.defaultPrevented || e.target instanceof HTMLInputElement || e.target instanceof HTMLVideoElement) return;
      if (e.key === "ArrowLeft") latest.current(-1);
      else if (e.key === "ArrowRight") latest.current(1);
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [n]);
}

/** The previous and next buttons over the edges of what is shown full size: `what` is "image" or "file". */
export function Arrows({ what, step }: { what: string; step: (d: number) => void }) {
  const image = what === "image";
  return (
    <>
      <button type="button" className="ag-shot-nav ag-shot-prev" aria-label={image ? t("Previous image") : t("Previous file")} onClick={() => step(-1)}>
        <Icon name="chevronLeft" />
      </button>
      <button type="button" className="ag-shot-nav ag-shot-next" aria-label={image ? t("Next image") : t("Next file")} onClick={() => step(1)}>
        <Icon name="chevronRight" />
      </button>
    </>
  );
}

/** The images `paths` agent `session` was sent or shows, full size from the `at`th: the arrows and ←/→ step through them, round. On the desktop, Copy puts the file itself on the clipboard (a GIF pasted still moves) and Download saves it in Downloads. The image opens full screen, to zoom into. */
function Gallery({ session, paths, at, onClose }: { session: string; paths: string[]; at: number; onClose: () => void }) {
  const [full, setFull] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const [i, setI] = useState(at);
  const n = paths.length;
  const path = paths[i];
  const name = nameOf(path);
  const step = (d: number) => setI((j) => (j + d + n) % n);
  // The next and previous load meanwhile, so stepping shows them at once.
  useAgentFile(session, paths[(i + 1) % n]);
  useAgentFile(session, paths[(i - 1 + n) % n]);
  useArrows(n, step);
  // One outside its attachments folder, read from disk (`useAgentFile`), which the window's own copy won't take: the picture shown goes.
  const shown = useAgentFile(session, path).data;
  const or = <T,>(e: unknown, go: (url: string) => Promise<T>) => (shown ? go(dataUrl(path, shown)) : Promise.reject(e));
  const copy = () => copyAgentFile(session, path).catch((e) => or(e, copyImage)).then(() => toast(t("Copied"), "ok"), (e) => toast(t("Could not copy {name}: {error}", { name, error: String(e) }), "error"));
  const download = () => downloadAgentFile(session, path).catch((e) => or(e, (url) => downloadDataUrl(name, url))).then((to) => toast(t("Saved to {path}", { path: to }), "ok"), (e) => toast(t("Could not save {name}: {error}", { name, error: String(e) }), "error"));
  return (
    <Modal
      title={name}
      sub={n > 1 && `${i + 1} / ${n}`}
      onClose={onClose}
      actions={isLocal && (
        <>
          <button type="button" className="btn btn-ghost btn-icon" aria-label={t("Copy {name}", { name })} data-tip={t("Copy the file")} onClick={copy}>
            <Icon name="copy" />
          </button>
          <button type="button" className="btn btn-ghost btn-icon" aria-label={t("Download {name}", { name })} data-tip={t("Save to Downloads")} onClick={download}>
            <Icon name="download" />
          </button>
        </>
      )}
    >
      <div className="ag-shot">
        <button ref={opener} type="button" className="ag-shot-open" aria-label={t("Zoom into {name}", { name })} onClick={() => setFull(true)}>
          <Shot session={session} path={path} />
        </button>
        {n > 1 && <Arrows what="image" step={step} />}
      </div>
      {/* Its steps step the gallery under it. */}
      {full && (
        <Zoom
          name={name}
          onStep={n > 1 ? step : undefined}
          onClose={() => {
            setFull(false);
            opener.current?.focus();
          }}
        >
          <Shot session={session} path={path} />
        </Zoom>
      )}
    </Modal>
  );
}

// A text preview shows the first MiB: the most `local_head` (src-tauri) reads.
export const TEXT_CAP = 1 << 20;

/** The lines a ticket study puts around its ticket (see `ticketDraft`): drawn as rules around it. */
const TICKET_MARKS = /^\[\[(?:TICKET|END)\]\]$/gm;

/** What a file about to be sent shows full size: the image, its text, or why it has none. */
type Peeked = { url: string } | { text: string; cut: boolean } | { none: string };

/** An image as an object URL (revoke it), else the text of a UTF-8 file, its first MiB: a NUL or invalid UTF-8 means it is not text. */
export async function peek(file: Attachment): Promise<Peeked> {
  const path = typeof file === "string";
  if (path ? isImage(file) : file.type.startsWith("image/") || isImage(file.name)) {
    try {
      return { url: URL.createObjectURL(path ? await localImage(file) : file) };
    } catch {
      // A dropped SVG: `local_image` turns it down, and its text shows instead.
    }
  }
  const head = new Uint8Array(path ? await localHead(file) : await file.slice(0, TEXT_CAP + 1).arrayBuffer());
  if (!head.length) return { none: t("Empty file") };
  const cut = head.length > TEXT_CAP;
  try {
    if (head.includes(0)) throw new Error("binary");
    // Streamed when cut, so a character split at the cap is dropped, not an error.
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(head.subarray(0, TEXT_CAP), { stream: cut }), cut };
  } catch {
    return { none: t("No preview") };
  }
}

/** A file that agent `session`'s reply or step names, at absolute `path`: a sound or a video in a player. On the desktop also one
 *  no file list has: an image, which opens full screen to zoom into, a Markdown file rendered, its pictures read next to it, or another text file's text. */
function LocalFile({ pid, session, path, onClose }: { pid: string; session: string; path: string; onClose: () => void }) {
  const name = nameOf(path);
  const media = plays(path);
  const [p, setP] = useState<Peeked>();
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (media) return;
    let live = true;
    let url = "";
    peek(path).then(
      (p) => {
        if ("url" in p) url = p.url;
        if (live) setP(p);
        else if (url) URL.revokeObjectURL(url);
      },
      (e) => live && setP({ none: t("Could not read {name}: {error}", { name, error: String(e) }) }),
    );
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  // `local_image` turns SVG down: its text draws it, in an <img>, which runs none of its scripts.
  const src = p && ("url" in p ? p.url : "text" in p && /\.svg$/i.test(path) ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(p.text)}` : undefined);
  const dir = path.replace(/[^\\/]*$/, "");
  const load = async (pic: string) => {
    const at = repoPath(nameOf(path), pic);
    if (!at || !isImage(at)) throw new Error("Not a picture next to the file");
    const b64 = await new Promise<string>((ok, no) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result).split(",")[1]);
      r.onerror = () => no(r.error);
      localImage(dir + at).then((b) => r.readAsDataURL(b), no);
    });
    return dataUrl(at, b64);
  };
  return (
    <Modal
      title={name}
      sub={p && "cut" in p && p.cut && t("First {size} shown", { size: bytes(TEXT_CAP) })}
      onClose={onClose}
      actions={isLocal &&
        <button type="button" className="btn btn-ghost btn-icon" aria-label={t("Open in file explorer")} data-tip={t("Open in file explorer")} onClick={() => revealPath(path).catch((e) => toast(String(e), "error"))}>
          <Icon name="folder" />
        </button>
      }
    >
      {media ? (
        <Played key={path} session={session} path={path} />
      ) : !p ? (
        <div className="ag-shot"><span className="spinner" /></div>
      ) : src ? (
        <div className="ag-shot">
          <button type="button" className="ag-shot-open" aria-label={t("Zoom into {name}", { name })} onClick={() => setFull(true)}>
            <img src={src} alt={name} data-src={path} data-path={path} />
          </button>
        </div>
      ) : "text" in p && MARKDOWN.test(path) ? (
        <MarkdownDoc pid={pid} id={`local:${path}`} text={p.text} load={load} />
      ) : "text" in p ? (
        <pre className="ag-peek-text">{p.text}</pre>
      ) : (
        <div className="ag-shot"><span className="faint">{"none" in p ? p.none : t("No preview")}</span></div>
      )}
      {full && src && (
        <Zoom name={name} onClose={() => setFull(false)}>
          <img src={src} alt={name} data-src={path} data-path={path} />
        </Zoom>
      )}
    </Modal>
  );
}

/** The files `files` about to be sent, full size from the `at`th: images, text files' text, else "No preview". The arrows and ←/→ `onStep` through them, round; Remove takes the one shown off the message. */
function Peek({ files, at, onStep, onRemove, onClose }: { files: Attachment[]; at: number; onStep: (i: number) => void; onRemove: () => void; onClose: () => void }) {
  const file = files[at];
  const n = files.length;
  const name = nameOf(file);
  const [shown, setShown] = useState<{ file: Attachment; p: Peeked }>();
  useEffect(() => {
    let live = true;
    let url = "";
    peek(file).then(
      (p) => {
        if ("url" in p) url = p.url;
        if (live) setShown({ file, p });
        else if (url) URL.revokeObjectURL(url);
      },
      (e) => live && setShown({ file, p: { none: t("Could not read {name}: {error}", { name, error: String(e) }) } }),
    );
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file]); // eslint-disable-line react-hooks/exhaustive-deps
  const p = shown?.file === file ? shown.p : undefined;
  const step = (d: number) => onStep((at + d + n) % n);
  useArrows(n, step);
  // It may open over the new session modal: Escape closes this one alone.
  useEffect(() => {
    const k = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onClose]);
  const sub = [n > 1 && `${at + 1} / ${n}`, typeof file !== "string" && bytes(file.size), p && "cut" in p && p.cut && t("First {size} shown", { size: bytes(TEXT_CAP) })].filter(Boolean).join(" · ");
  return (
    <Modal
      title={name}
      sub={sub}
      onClose={onClose}
      actions={
        <button type="button" className="btn btn-ghost btn-icon" aria-label={t("Remove {name}", { name })} data-tip={t("Remove from the message")} onClick={onRemove}>
          <Icon name="trash" />
        </button>
      }
    >
      <div className="ag-shot">
        {!p ? (
          <span className="spinner" />
        ) : "url" in p ? (
          <img src={p.url} alt={name} onError={() => setShown({ file, p: { none: t("Could not load {name}", { name }) } })} />
        ) : "text" in p ? (
          <pre className="ag-peek-text">{p.text}</pre>
        ) : (
          <span className="faint">{p.none}</span>
        )}
        {n > 1 && <Arrows what="file" step={step} />}
      </div>
    </Modal>
  );
}

/** Files about to be sent, one chip each: a click opens them full size; × there or Remove in the preview takes one off. */
export function Drafts({ files, onFiles }: { files: Attachment[]; onFiles: (f: Attachment[]) => void }) {
  const [open, setOpen] = useState<number>();
  const remove = (i: number) => {
    onFiles(files.filter((_, j) => j !== i));
    // The preview moves on to the next file, or the one before when it showed the last.
    setOpen((o) => (o === undefined || files.length < 2 ? undefined : o > i ? o - 1 : Math.min(o, files.length - 2)));
  };
  return (
    <>
      {files.map((f, i) => (
        <FileChip key={i} file={f} onOpen={() => setOpen(i)} onRemove={() => remove(i)} />
      ))}
      {open !== undefined && open < files.length && <Peek files={files} at={open} onStep={setOpen} onRemove={() => remove(open)} onClose={() => setOpen(undefined)} />}
    </>
  );
}

/** A file sent, or about to be: images in hand show a thumbnail, others their icon; images sent to agent `session` preview on hover or focus. A click runs `onOpen` on those, and on any file about to be sent (no `session`). `onRemove` takes it off the message. */
export function FileChip({ file, session, onOpen, onRemove }: { file: Attachment; session?: string; onOpen?: () => void; onRemove?: () => void }) {
  const name = nameOf(file);
  const [url, setUrl] = useState<string>();
  const sent = typeof file === "string" && !!session && isImage(file) ? file : undefined;
  const opens = !!sent || (!session && !!onOpen);
  // The chip of a sent image while it is hovered or focused.
  const [at, setAt] = useState<HTMLElement | null>(null);
  const open = () => {
    setAt(null);
    onOpen?.();
  };
  useEffect(() => {
    if (!at) return;
    const off = () => setAt(null);
    window.addEventListener("scroll", off, true);
    return () => window.removeEventListener("scroll", off, true);
  }, [at]);
  useEffect(() => {
    // A path dropped or pasted on the desktop window loads from it. Pasted files may come untyped.
    const shown = typeof file === "string" ? isLocal && !session && isImage(file) : file.type.startsWith("image/") || isImage(file.name);
    if (!shown) return setUrl(undefined);
    let u = "";
    let live = true;
    (typeof file === "string" ? localImage(file) : Promise.resolve(file)).then(
      (b) => live && setUrl((u = URL.createObjectURL(b))),
      () => live && setUrl(undefined),
    );
    return () => {
      live = false;
      if (u) URL.revokeObjectURL(u);
    };
  }, [file, session]);
  return (
    <span
      className="ag-file"
      // The preview stands where tooltips would.
      title={sent ? undefined : typeof file === "string" ? file : name}
      tabIndex={opens ? 0 : undefined}
      role={opens ? "button" : undefined}
      onClick={() => opens && open()}
      onPointerEnter={(e) => sent && setAt(e.currentTarget)}
      onPointerLeave={() => setAt(null)}
      onFocus={(e) => sent && setAt(e.currentTarget)}
      onBlur={() => setAt(null)}
      onKeyDown={(e) => {
        if (e.key === "Escape") setAt(null);
        // Not from the × inside it.
        else if (opens && e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          open();
        }
      }}
    >
      {/* A picture that doesn't decode (damaged, or a type the web view can't draw) shows its icon, not the broken one. */}
      {url ? <img src={url} alt="" onError={() => setUrl(undefined)} /> : <Icon name={isImage(name) ? "image" : "file"} size={15} />}
      <span className="ellipsis" data-tip-off={sent ? "" : undefined}>{name}</span>
      {typeof file !== "string" && <span className="faint">{bytes(file.size)}</span>}
      {onRemove && (
        <button
          type="button"
          className="ag-file-x"
          aria-label={t("Remove {name}", { name })}
          // Not opening the chip's preview on the way.
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          <Icon name="close" size={10} />
        </button>
      )}
      {at && sent && session && (
        <Preview at={at}>
          <Shot session={session} path={sent} />
        </Preview>
      )}
    </span>
  );
}

/** Adds to `files` within the upload cap, from `add` or a drop on `target()`; `over` while files hover it. */
export function useAttach(target: () => HTMLElement | null | undefined, files: Attachment[], onFiles: (f: Attachment[]) => void, disabled: boolean) {
  // Files are being dragged over the panel.
  const [over, setOver] = useState(false);
  const add = (more: Attachment[]) => {
    if (!more.length) return;
    const all = [...files, ...more];
    if (all.reduce((n, a) => n + (typeof a === "string" ? 0 : a.size), 0) > MAX_UPLOAD) return toast(t("Files sent together are limited to {size}", { size: bytes(MAX_UPLOAD) }), "error");
    onFiles(all);
  };
  // The drop listeners outlive renders: they call the latest `add`.
  const addRef = useRef(add);
  addRef.current = add;

  useEffect(() => {
    const panel = target();
    if (!panel || disabled) return;
    // What is on top there: a modal over the panel takes its drops.
    const inside = (p: { x: number; y: number }) => panel.contains(document.elementFromPoint(p.x, p.y));
    // In a browser: files dragged in from the desktop. The desktop window hands its drops to `onPathDrop` instead.
    const ac = new AbortController();
    const opts = { signal: ac.signal };
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    let depth = 0;
    panel.addEventListener("dragenter", (e) => hasFiles(e) && depth++ === 0 && setOver(true), opts);
    panel.addEventListener("dragleave", (e) => hasFiles(e) && --depth === 0 && setOver(false), opts);
    panel.addEventListener("dragover", (e) => hasFiles(e) && e.preventDefault(), opts);
    panel.addEventListener(
      "drop",
      (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth = 0;
        setOver(false);
        addRef.current([...(e.dataTransfer?.files ?? [])]);
      },
      opts,
    );
    const un = onPathDrop(
      (paths, p) => inside(p) && addRef.current(paths),
      (on, p) => setOver(on && !!p && inside(p)),
    );
    return () => {
      ac.abort();
      un();
    };
  }, [disabled]); // eslint-disable-line react-hooks/exhaustive-deps
  return { over, add };
}

/** The first claude.ai artifact link in `text`, with its #artboard. Those links are private to the user's claude.ai account: neither Gitnetix nor an agent can fetch them. */
export const artifactLink = (text: string) => /https:\/\/claude\.ai\/(?:code\/)?artifact\/[\w-]+(?:#[^\s)>\]]*)?/.exec(text)?.[0];

/** Over the message box while it holds a claude.ai artifact `link`: on the desktop, open it signed in to claude.ai and attach a picture of
 * what that window shows; or attach an export of it. Any failure leaves the export as the way. */
function ArtifactAsk({ link, onAttach, onChoose, onDismiss }: { link: string; onAttach: (path: string) => void; onChoose: () => void; onDismiss: () => void }) {
  const [step, setStep] = useState<"ask" | "open" | "failed">(isLocal ? "ask" : "failed");
  const [busy, setBusy] = useState(false);
  const run = (failed: (e: unknown) => string, job: () => Promise<void>) => {
    setBusy(true);
    job()
      .catch((e) => {
        toast(failed(e), "error");
        setStep("failed");
      })
      .finally(() => setBusy(false));
  };
  const open = () => run((e) => t("Could not open claude.ai: {error}", { error: String(e) }), () => openArtifact(link).then(() => setStep("open")));
  const capture = () => run((e) => t("Could not take the picture: {error}", { error: String(e) }), () => captureArtifact().then(onAttach));
  return (
    <div className="ag-limit ag-artifact" role="group" aria-label={t("Private claude.ai link")}>
      <Icon name="lock" size={18} />
      <div className="ag-limit-body grow">
        <span className="ag-limit-title">{t("The agent can't open this claude.ai link")}</span>
        <span className="ag-limit-when">
          {step === "ask"
            ? t("It is private to your claude.ai account. Open it with your claude.ai sign-in, and Gitnetix attaches a picture of it.")
            : step === "open"
              ? t("Sign in to claude.ai in the window that opened and show the artboard. Make the window bigger to fit it, then attach what it shows.")
              : t("Export it from claude.ai as HTML or a PNG, then attach the file or drop it here.")}
        </span>
        <div className="ag-limit-actions">
          {/* After a failure the export leads, and the sign-in stays to try again (the window may have been closed). */}
          {step !== "open" && isLocal && (
            <button type="button" className={`btn btn-sm ${step === "ask" ? "btn-primary" : "btn-ghost"}`} disabled={busy} onClick={open}>
              <Icon name="external" size={12} />
              {t("Open with my claude.ai sign-in")}
            </button>
          )}
          {step === "open" && (
            <>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={capture}>
                {busy ? <span className="spinner" /> : <Icon name="image" size={12} />}
                {t("Attach what the window shows")}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={open}>
                {t("Show the window")}
              </button>
            </>
          )}
          <button type="button" className={`btn btn-sm ${step === "failed" ? "btn-primary" : "btn-ghost"}`} onClick={onChoose}>
            <Icon name="attach" size={12} />
            {t("Attach a file")}
          </button>
        </div>
      </div>
      <button type="button" className="btn btn-ghost btn-icon" aria-label={t("Dismiss")} data-tip={t("Dismiss")} onClick={onDismiss}>
        <Icon name="close" size={12} />
      </button>
    </div>
  );
}

/** Screenshots, copied images and copied files attach instead of pasting nothing. WebKitGTK (the desktop app on Linux) hands the page none of them: they come from the desktop's clipboard. */
export function paste(e: ClipboardEvent<HTMLTextAreaElement>, files: Attachment[], add: (f: Attachment[]) => void) {
  const pasted = [...e.clipboardData.files];
  if (pasted.length) {
    e.preventDefault();
    return add(lettered(files, pasted));
  }
  if (!isLocal || e.clipboardData.getData("text/plain")) return;
  e.preventDefault();
  clipboardFiles().then((more) => add(lettered(files, more)), (err) => toast(t("Could not paste: {error}", { error: String(err) }), "error"));
}

/** Pasted images with no name of their own ("image.png") become A.png, B.png… after the letters the message already holds, so it can say "on image A". */
function lettered(files: Attachment[], pasted: Attachment[]) {
  const taken = new Set(files.map((a) => nameOf(a).replace(/\.[^.]*$/, "").toUpperCase()));
  return pasted.map((f) => {
    if (typeof f === "string" || !/^image\.\w+$/i.test(f.name)) return f;
    const letter = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].find((c) => !taken.has(c));
    if (!letter) return f;
    taken.add(letter);
    return new File([f], letter + f.name.slice("image".length), { type: f.type, lastModified: f.lastModified });
  });
}

/** The skills menu of a prompt box: typing `/` (or `$`) at the start of a word lists the skills of the agent's CLI whose name holds what follows.
 * ↑↓ move, Enter or Tab puts the skill in, Escape closes it for that word. `keyDown` runs before the box's own keys and says whether it took the key. */
function useSkillMenu(box: RefObject<HTMLTextAreaElement | null>, value: string, onChange: (v: string) => void, projectId?: string, provider?: string) {
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [at, setAt] = useState(0);
  // Where the word Escape closed the menu for starts.
  const [closed, setClosed] = useState(-1);
  const m = /(^|\s)[/$]([\w:.-]*)$/.exec(value.slice(0, caret));
  const start = m ? m.index + m[1].length : -1;
  const q = m?.[2].toLowerCase() ?? "";
  const open = focused && start >= 0 && start !== closed;
  // Loaded too when the text names a skill, for its rainbow.
  const { data } = useSkills(projectId, provider, open || /(^|\s)[/$][\w:.-]/.test(value));
  const starts = (s: Skill) => (s.name.toLowerCase().startsWith(q) ? 0 : 1);
  const hits = open && data ? data.skills.filter((s) => s.name.toLowerCase().includes(q)).sort((a, b) => starts(a) - starts(b)) : [];
  const cur = Math.min(at, hits.length - 1);
  useEffect(() => {
    setAt(0);
  }, [q, start]);
  const list = useRef<HTMLDivElement>(null);
  // Braces: browsers whose scrollIntoView returns a promise would hand React that as the cleanup.
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [cur]);

  const pick = (s: Skill) => {
    const text = `${data!.prefix}${s.name} `;
    const pos = start + text.length;
    onChange(value.slice(0, start) + text + value.slice(caret));
    setCaret(pos);
    requestAnimationFrame(() => box.current?.setSelectionRange(pos, pos));
  };
  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!hits.length || composing(e)) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") setAt((cur + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length);
    else if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey)) pick(hits[cur]);
    else if (e.key === "Escape") {
      // The modal around the box closes on Escape too: this one only closes the menu.
      e.stopPropagation();
      setClosed(start);
    } else return false;
    e.preventDefault();
    return true;
  };
  const r = hits.length ? box.current?.getBoundingClientRect() : undefined;
  // Opens on the side of the box with more room: above the prompt box at the bottom of a panel, below the field of a modal.
  const up = !!r && r.top > innerHeight - r.bottom;
  const room = r ? (up ? r.top : innerHeight - r.bottom) - 12 : 0;
  const menu =
    r &&
    createPortal(
      <div ref={list} id={`${box.current!.id}-skills`} className="ctx-menu skill-menu" role="listbox" aria-label={t("Skills")} style={{ left: r.left, width: Math.min(r.width, 460), maxHeight: Math.min(320, room), ...(up ? { bottom: innerHeight - r.top + 4 } : { top: r.bottom + 4 }), ["--origin" as string]: up ? "bottom left" : "top left" }}>
        <div className="skill-head">{t("Skills · Enter or Tab to use")}</div>
        {hits.map((s, i) => (
          <button
            key={s.name}
            type="button"
            id={`${box.current!.id}-skill-${i}`}
            role="option"
            aria-selected={i === cur}
            className="ctx-item skill-item"
            // Keeps the focus (and the caret) in the box.
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => setAt(i)}
            onClick={() => pick(s)}
          >
            <span>
              <span className="mono ellipsis">{data!.prefix}{s.name}</span>
              <span className="faint">{s.from}</span>
            </span>
            {s.description && <span className="skill-desc" title={s.description}>{s.description}</span>}
          </button>
        ))}
      </div>,
      document.body,
    );
  const caretAt = (e: { currentTarget: HTMLTextAreaElement }) => setCaret(e.currentTarget.selectionEnd);
  // Spread on the textarea.
  const bind = {
    onSelect: caretAt,
    onFocus: (e: { currentTarget: HTMLTextAreaElement }) => (setFocused(true), caretAt(e)),
    onBlur: () => setFocused(false),
    role: "combobox",
    "aria-autocomplete": "list" as const,
    "aria-expanded": !!r,
    "aria-controls": r ? `${box.current!.id}-skills` : undefined,
    "aria-activedescendant": r ? `${box.current!.id}-skill-${cur}` : undefined,
  };
  // The skills named in the text, in the rainbow; any other `/word` (a path) stays plain.
  const names = new Set(data?.skills.map((s) => s.name));
  const parts: ReactNode[] = [];
  let last = 0;
  if (data)
    for (const w of value.matchAll(/(^|\s)([/$][\w:.-]+)(?=\s|$)/g)) {
      const word = w[2];
      if (!word.startsWith(data.prefix) || !names.has(word.slice(data.prefix.length))) continue;
      const i = w.index + w[1].length;
      parts.push(value.slice(last, i), <span key={i} className="skill-mark">{word}</span>);
      last = i + word.length;
    }
  const marks = parts.length > 0 && <SkillMarks box={box}>{[...parts, value.slice(last)]}</SkillMarks>;
  return { keyDown, menu, bind, marks };
}

/** The text of a prompt box drawn again over it with its skills marked: the box's own text turns transparent under it (app.css `.skill-marks`).
 * Takes the box's font, padding, size and scroll so each letter lands on its own, under the box's caret and selection. */
function SkillMarks({ box, children }: { box: RefObject<HTMLTextAreaElement | null>; children: ReactNode }) {
  const layer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    const m = layer.current;
    if (!el || !m) return;
    const sync = () => {
      const s = getComputedStyle(el);
      // Sized by the layout over the whole box (app.css), not from clientWidth: that rounds a box of fractional width,
      // and a line at the edge then wraps apart from the caret's. The gutter keeps room for the box's scrollbar, which narrows the lines.
      Object.assign(m.style, {
        borderWidth: s.borderWidth,
        scrollbarGutter: el.scrollHeight > el.clientHeight ? "stable" : "auto",
        padding: s.padding,
        fontFamily: s.fontFamily,
        fontSize: s.fontSize,
        fontWeight: s.fontWeight,
        lineHeight: s.lineHeight,
        letterSpacing: s.letterSpacing,
        color: s.color,
      });
      m.scrollTop = el.scrollTop;
    };
    sync();
    const size = new ResizeObserver(sync);
    size.observe(el);
    el.addEventListener("scroll", sync);
    return () => {
      size.disconnect();
      el.removeEventListener("scroll", sync);
    };
  });
  return (
    <div ref={layer} className="skill-marks" aria-hidden="true">
      {children}
      {/* A last empty line, which the box shows after a final new line and a div drops. */}
      {"\u200b"}
    </div>
  );
}

/** What a new agent session should do, in a modal: files are picked, pasted, or dropped anywhere on it. ⌘↵ runs `onSubmit`. */
export function RequestField({ value, onChange, files, onFiles, onSubmit, projectId, provider, autoFocus = true }: { value: string; onChange: (v: string) => void; files: Attachment[]; onFiles: (f: Attachment[]) => void; onSubmit: () => void; projectId?: string; provider?: string; autoFocus?: boolean }) {
  const field = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const skills = useSkillMenu(box, value, onChange, projectId, provider);
  const chooser = useRef<HTMLInputElement>(null);
  const { over, add } = useAttach(() => field.current?.closest<HTMLElement>(".modal"), files, onFiles, false);
  const all = useConfig().data?.projects ?? [];
  const mine = all.find((p) => p.id === projectId)?.linked ?? [];
  const linked = all.filter((p) => mine.includes(p.id)).map((p) => p.name);
  // A file just pasted, dropped or picked can land below the modal's fold: its chip scrolls into view.
  const chips = useRef<HTMLDivElement>(null);
  const shown = useRef(files.length);
  useEffect(() => {
    if (files.length > shown.current) {
      const all = chips.current?.querySelectorAll(".ag-file");
      all?.[all.length - 1]?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
    shown.current = files.length;
  }, [files.length]);
  // Grows with the text until the modal reaches the window's height (its max-height), then scrolls. Never shrinks, so a box dragged taller stays.
  useLayoutEffect(() => {
    const el = box.current;
    const modal = el?.closest<HTMLElement>(".modal");
    if (!el || !modal) return;
    const want = el.scrollHeight + el.offsetHeight - el.clientHeight;
    const room = innerHeight - 32 - modal.offsetHeight;
    if (want > el.offsetHeight && room > 0) el.style.height = `${Math.min(want, el.offsetHeight + room)}px`;
  }, [value]);
  return (
    <div ref={field} className="field">
      <label htmlFor="ag-req">{t("What should the agent do?")}</label>
      <div className="text-box">
        <div className="skill-box">
          {skills.marks}
          <textarea
            id="ag-req"
            ref={box}
            {...skills.bind}
            className="textarea"
            rows={10}
            placeholder={t("Let users sign in with Google and GitHub.")}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (skills.keyDown(e) || e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || composing(e)) return;
              // Taken here, so the dialog around it doesn't press its primary too.
              e.preventDefault();
              onSubmit();
            }}
            onPaste={(e) => paste(e, files, add)}
            autoFocus={autoFocus}
          />
        </div>
        {files.length > 0 && (
          <div ref={chips} className="ag-files">
            <Drafts files={files} onFiles={onFiles} />
          </div>
        )}
        <div className="text-bar">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => chooser.current?.click()}>
            <Icon name="attach" size={12} />
            {t("Attach files")}
          </button>
          <Mic field={box} label />
          <span className="hint hide-narrow">{t("⌘↵ to start · / for skills · drop files to attach")}</span>
        </div>
      </div>
      {skills.menu}
      {linked.length > 0 && (
        <span className="hint" data-tip={t("Linked in the project's settings. The agent knows where they are and reads their code only when the work needs it, without editing them.")}>
          {tn(linked.length, "Knows about the linked project {projects}", "Knows about the linked projects {projects}", { projects: linked.join(", ") })}
        </span>
      )}
      <input
        ref={chooser}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          add([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
      {/* Covers the whole modal: `.modal:has(.ag-drop)` is its positioned parent. */}
      {over && (
        <div className="ag-drop" aria-hidden="true">
          <Icon name="attach" size={18} />
          {t("Drop to attach")}
        </div>
      )}
    </div>
  );
}

/** Whether the agents of project `pid` keep their branches rebased by themselves: a checkbox in the prompt box, after the model
 * (its icon alone in a narrow one). `session`: the agent of this chat, asked at once when it waits for you and its branch is behind. */
export function AutoRebase({ pid, session }: { pid: string; session?: string }) {
  const { autoRebase, setAutoRebase } = useProjectPrefs(pid);
  return (
    <button
      type="button"
      className="map-toggle term-rebase"
      aria-label={t("Auto-rebase")}
      aria-pressed={autoRebase}
      data-tip={t("Auto-rebase: the agent checks now and then whether its branch is behind, rebases it when the moment is right and resolves the conflicts · kept for this project")}
      onClick={() => setAutoRebase(!autoRebase, session)}
    >
      <Icon name="branch" size={14} />
      <span className="map-box" aria-hidden><Icon name="check" size={10} stroke={2.4} /></span>
      <span className="term-label">{t("Auto-rebase")}</span>
    </button>
  );
}

/** The prompt box under an agent log, shared by the workspace terminal and the worktrees page.
 * Enter sends, Shift+Enter or Ctrl+Enter starts a new line; on a touch screen Enter starts a new line (`enterSends`). Files come from the clip, a paste, or a drop anywhere on the panel it sits in.
 * `picks` (options picked in the log) go first in the message, the text after them adds to it.
 * `onStop` (while the agent works) swaps Send for Stop until something is typed, which then queues for the run's end; Up/Down on the first or last line walk your past messages in `log`.
 * `onUndo` takes the text a step back, or forward with `redo`, and answers where the caret goes (`undo` of its draft).
 * `onDone` adds Done beside Send (a worktree session's close options); `doneReady` turns it green: the agent is done, a good time to merge. */
export function AgentInput({ id, label, value, onChange, onUndo, files, onFiles, picks, onPicks, onSend, onStop, onDone, doneReady, log = [], placeholder, disabled, pending, picker, projectId, provider }: { id: string; label: string; value: string; onChange: (v: string) => void; onUndo: (redo: boolean) => number | undefined; files: Attachment[]; onFiles: (f: Attachment[]) => void; picks: Choice[]; onPicks: (c: Choice[]) => void; onSend: (files: Upload[], text: string) => void; onStop?: () => void; onDone?: () => void; doneReady?: boolean; log?: LogLine[]; placeholder: string; disabled: boolean; pending: boolean; picker?: ReactNode; projectId?: string; provider?: string }) {
  // Position in the history, and the unsent text it replaced.
  const [at, setAt] = useState<number | null>(null);
  const draft = useRef("");
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const { over, add } = useAttach(() => form.current?.parentElement, files, onFiles, disabled);
  const skills = useSkillMenu(input, value, onChange, projectId, provider);
  // A claude.ai artifact link in the text asks for its picture or an export; done or dismissed, that link asks no more.
  const link = artifactLink(value);
  const [settled, setSettled] = useState<string>();
  // Lines of text shown: Send stays square up to 3.
  const [lines, setLines] = useState(1);
  const sent = blocks(log).flatMap((b) => (b.kind === "you" ? [b.text] : []));
  const typed = !!value.trim() || files.length > 0 || picks.length > 0;
  const ready = !disabled && !pending && typed;
  // A pick lands in the box: type the details next, Enter sends.
  useEffect(() => {
    if (picks.length) input.current?.focus();
  }, [picks]);

  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    // Grows with the text up to half the panel, then scrolls.
    const cap = Math.min(240, (form.current?.parentElement?.clientHeight ?? 480) / 2);
    el.style.height = "auto";
    // Mounted in a hidden pane (mobile detail, inactive tab) it measures 0: keep the one-line height.
    if (!el.scrollHeight) return;
    // From 2 lines the attach button moves above the mic, which widens the text.
    // Count lines in the narrower layout below, or the text rewraps shorter and drops back at the next key.
    // The wider layout stays while its own count still needs it: the narrower one is only longer, and recounting rewraps the whole text again.
    const row = el.closest(".term-input-row")!.classList;
    // The textarea's 11px padding and 18px lines (app.css).
    const count = () => Math.max(1, Math.round((el.scrollHeight - 22) / 18));
    let n = count();
    if (!(row.contains("term-input-multi") && n >= 2)) {
      row.remove("term-input-multi");
      n = count();
    }
    row.toggle("term-input-multi", n >= 2);
    // A wider layout keeps its 2- or 3-line height even if the text now fits in fewer.
    const h = Math.min(Math.max(el.scrollHeight, n >= 3 ? 76 : n >= 2 ? 58 : 0), cap);
    el.style.height = `${h}px`;
    el.style.overflowY = el.scrollHeight > cap ? "auto" : "hidden";
    setLines(n);
  }, [value]);

  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (skills.keyDown(e)) return;
    const el = e.currentTarget;
    const way = !composing(e) && undoKey(e.nativeEvent);
    if (way) {
      // Never the browser's own history: it mixes texts up once React sets one, and the Linux app's web view has no key for it.
      e.preventDefault();
      const pos = onUndo(way === "redo");
      if (pos === undefined) return;
      setAt(null);
      requestAnimationFrame(() => el.setSelectionRange(pos, pos));
      return;
    }
    // Shift+Enter is the textarea's own new line.
    if (enterSends(e) && !composing(e)) {
      e.preventDefault();
      if (!coarse && (e.ctrlKey || e.metaKey)) {
        el.setRangeText("\n", el.selectionStart, el.selectionEnd, "end");
        onChange(el.value);
      } else el.form?.requestSubmit();
      return;
    }
    if (e.shiftKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown") || !sent.length) return;
    // Within a multi-line message the arrows move between its lines.
    if (e.key === "ArrowUp" ? el.value.slice(0, el.selectionStart).includes("\n") : el.value.slice(el.selectionEnd).includes("\n")) return;
    e.preventDefault();
    if (e.key === "ArrowUp") {
      if (at === null) draft.current = value;
      const i = Math.max(0, (at ?? sent.length) - 1);
      setAt(i);
      onChange(sent[i]);
    } else if (at !== null) {
      const i = at + 1;
      setAt(i < sent.length ? i : null);
      onChange(i < sent.length ? sent[i] : draft.current);
    }
  };
  return (
    <form
      ref={form}
      className="term-input"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!ready) return;
        setAt(null);
        const text = [picks.map(choiceText).join("\n"), value.trim()].filter(Boolean).join("\n\n");
        onSend(await uploads(files), text);
      }}
    >
      {link && link !== settled && !disabled && (
        <ArtifactAsk
          key={link}
          link={link}
          onAttach={(path) => {
            add([path]);
            setSettled(link);
          }}
          onChoose={() => chooser.current?.click()}
          onDismiss={() => setSettled(link)}
        />
      )}
      {picks.length + files.length > 0 && (
        <div className="ag-attach">
          {picks.map((p) => (
            <span key={`${p.qi}.${p.n}`} className="ag-file ag-pick" title={p.q}>
              <span className="c-acc">{p.key ? `${p.key} · ${p.n}` : p.n}</span>
              <span className="ellipsis">{p.label}</span>
              <button type="button" className="ag-file-x" aria-label={t("Remove answer {n}", { n: p.n })} onClick={() => onPicks(picks.filter((x) => x !== p))}>
                <Icon name="close" size={10} />
              </button>
            </span>
          ))}
          <Drafts files={files} onFiles={onFiles} />
        </div>
      )}
      <div className={`term-input-row${lines >= 2 ? " term-input-multi" : ""}`} style={{ "--lines": Math.min(lines, 3) } as CSSProperties}>
        <input
          ref={chooser}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            add([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        <label htmlFor={id} className="sr-only">{label}</label>
        <div className="skill-box">
          {skills.marks}
          <textarea
            id={id}
            ref={input}
            {...skills.bind}
            rows={1}
            value={value}
            disabled={disabled}
            onKeyDown={keys}
            onPaste={(e) => paste(e, files, add)}
            onChange={(e) => {
              setAt(null);
              onChange(e.target.value);
            }}
            placeholder={placeholder}
          />
        </div>
        {skills.menu}
        {/* Under the text: attach and dictate, the model, then the action. */}
        <div className="term-tools">
          <button type="button" className="btn btn-ghost btn-icon term-attach" aria-label={t("Attach files")} data-tip={t("Attach files or images")} disabled={disabled} onClick={() => chooser.current?.click()}>
            <Icon name="attach" size={14} />
          </button>
          <Mic field={input} disabled={disabled} />
          {picker}
          {/* Done and Send together at the right, only their icons in a narrow box; still short of room, they go to a line of their own. */}
          <span className="term-acts">
            {/* A worktree session's close options, opened by its owner: a dialog inside this form would submit it. */}
            {onDone && (
              <button type="button" className="btn term-send term-done" aria-label={t("Done")} data-ready={doneReady || undefined} data-tip={doneReady ? t("The agent is done: a good time to merge") : t("Close this worktree session: continue on its branch or merge it")} onClick={onDone}>
                <Icon name="check" size={14} />
                <span className="term-label">{t("Done")}</span>
              </button>
            )}
            {onStop && !typed ? (
              <button type="button" className="btn btn-danger term-send" aria-label={t("Stop the agent")} data-tip={t("Stop")} onClick={onStop}>
                <Icon name="stop" size={14} />
                <span className="term-label">{t("Stop")}</span>
              </button>
            ) : (
              <button type="submit" className="btn btn-primary term-send" aria-label={onStop ? t("Queue the message") : t("Send")} data-tip={onStop ? t("Queue · sends when the agent finishes") : t("Send · Shift+Enter for a new line")} disabled={!ready}>
                {pending ? <span className="spinner" /> : <Icon name="send" size={14} />}
                <span className="term-label">{onStop ? t("verb|Queue") : t("Send")}</span>
              </button>
            )}
          </span>
        </div>
      </div>
      {over && (
        <div className="ag-drop" aria-hidden="true">
          <Icon name="attach" size={18} />
          {t("Drop to attach")}
        </div>
      )}
    </form>
  );
}
