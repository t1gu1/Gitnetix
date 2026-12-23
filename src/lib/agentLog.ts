import type { AgentAsk, AgentLimit, AgentSession, AgentStatus, AgentTask, LogLine } from "../api/types";
import { list, locale, num, t, tn } from "../i18n";
import { clock } from "./format";

/** A file a turn changed and its added and removed lines, null for a binary file. */
export type Changed = [path: string, added: number | null, removed: number | null];

/** What a subagent was started on (its "agent" line, agents.rs `subagent_started`). */
export type SubInfo = { description: string; type?: string; prompt?: string; background?: boolean; worktree?: boolean };

/** `at`: when its first line was logged. A subagent ("agent") is one block where it started, with all its lines and how it ended. */
export type Block = { at?: number } & (
  | { kind: "you"; text: string; files: string[] }
  | { kind: "ai"; text: string }
  | { kind: "steps"; lines: LogLine[] }
  | { kind: "files"; from: string; to: string; files: Changed[]; more: number }
  | { kind: "note" | "ok" | "err" | "wait" | "limit"; text: string }
  | { kind: "agent"; id: string; info: SubInfo; lines: LogLine[]; end?: "done" | "failed" | "stopped" | "limited" }
);

export type SubBlock = Extract<Block, { kind: "agent" }>;

// "✦ " starts a reply; older logs and plain CLIs continue it line by line.
const REPLY = /^✦ /;
const STATUS = /^\s*[■⏸▶]/;

/** A message of yours: its text, then the files sent with it, which close it, one "- path" per line. */
export function said(msg: string) {
  const [text, list = ""] = msg.split(/\n*Attached files:\n(?=- )/);
  return { text, files: list.split("\n").flatMap((f) => (f.startsWith("- ") ? [f.slice(2)] : [])) };
}

// A new line replaces a session's array, never changes it: each array is grouped once, however often it redraws.
const grouped = new WeakMap<LogLine[], Block[]>();
const own = new WeakMap<LogLine[], Block[]>();

/** Group raw log lines into chat blocks: your messages, replies, tool steps, status. A subagent's lines go in its one block. Shared per `lines`: read it, don't change it. */
export const blocks = (lines: LogLine[]) => group(lines, grouped, false);

/** A subagent's lines (`SubBlock.lines`) as its own chat blocks. */
export const subBlocks = (lines: LogLine[]) => group(lines, own, true);

function group(lines: LogLine[], memo: WeakMap<LogLine[], Block[]>, inner: boolean): Block[] {
  const done = memo.get(lines);
  if (done) return done;
  const out: Block[] = [];
  memo.set(lines, out);
  const subs = new Map<string, SubBlock>();
  for (const l of lines) {
    if (l.agent && !inner) {
      let b = subs.get(l.agent);
      if (!b) {
        b = { kind: "agent", id: l.agent, info: { description: "" }, lines: [], at: l.at };
        subs.set(l.agent, b);
        // Its row says it started: the agent's "Agent" step before it would say it twice.
        const steps = lastOwn(out);
        if (steps?.kind === "steps") {
          const call = steps.lines.map((s) => /^\s*(Agent|Task)\b/.test(s.text)).lastIndexOf(true);
          if (call >= 0) steps.lines = steps.lines.filter((_, i) => i !== call);
          if (!steps.lines.length) out.splice(out.indexOf(steps), 1);
        }
        out.push(b);
      }
      if (l.kind === "agent") b.info = subInfo(l.text);
      // "◷": a usage limit stopped it (agents.rs task_ended).
      else if (l.kind === "task") b.end = l.text.startsWith("✓") ? "done" : l.text.startsWith("✕") ? "failed" : l.text.startsWith("◷") ? "limited" : "stopped";
      else b.lines.push(l);
      continue;
    }
    const last = out.at(-1);
    switch (l.kind) {
      case "cmd": {
        // "$ claude · request" opens the session, "› text" follows up.
        out.push({ kind: "you", ...said(l.text.replace(/^(\$ \S+ · |› )/, "")), at: l.at });
        break;
      }
      case "ai": {
        const text = l.text.replace(/^(✦ | {2})/, "");
        if (last?.kind === "ai") last.text += (REPLY.test(l.text) ? "\n\n" : "\n") + text;
        else out.push({ kind: "ai", text, at: l.at });
        break;
      }
      case "dim":
      case "run":
        if (STATUS.test(l.text)) out.push({ kind: "note", text: l.text.trim(), at: l.at });
        else if (last?.kind === "steps") last.lines.push(l);
        else out.push({ kind: "steps", lines: [l], at: l.at });
        break;
      case "files":
        try {
          const f = JSON.parse(l.text) as { from: string; to: string; files: Changed[]; more?: number };
          out.push({ kind: "files", from: f.from, to: f.to, files: f.files, more: f.more ?? 0, at: l.at });
        } catch {
          // Not ours to show: a line cut short.
        }
        break;
      case "ok":
      case "err":
      case "wait":
        out.push({ kind: l.kind, text: l.text.replace(/^[✓✕◆] /, ""), at: l.at });
        break;
      case "limit":
        out.push({ kind: "limit", text: l.text, at: l.at });
        break;
      default:
        out.push({ kind: "note", text: l.text, at: l.at });
    }
  }
  return out;
}

function subInfo(text: string): SubInfo {
  try {
    const i = JSON.parse(text) as Partial<Record<keyof SubInfo, unknown>>;
    const str = (v: unknown) => (typeof v === "string" ? v : undefined);
    return { description: str(i.description) ?? "", type: str(i.type), prompt: str(i.prompt), background: i.background === true, worktree: i.worktree === true };
  } catch {
    return { description: "" };
  }
}

/** The last block that is the agent's own: subagents' blocks sit where they started, wherever their work is now. */
export function lastOwn(list: Block[]) {
  for (let i = list.length - 1; i >= 0; i--) if (list[i].kind !== "agent") return list[i];
}

/** Whether the agent's turn is over: it waits for you, or for you or its background work while that goes on. */
export const yourTurn = (lines: LogLine[]) => lastOwn(blocks(lines))?.kind === "wait";

/** Each CLI whose terminal sessions show as agents (`terminal`): its name, and the command that picks a session up again. */
const TERMINAL_CLIS: Record<string, [string, (id: string) => string]> = {
  claude: ["Claude Code", (id) => `claude --resume ${id}`],
  copilot: ["Copilot", (id) => `copilot --resume ${id}`],
  codex: ["Codex", (id) => `codex resume ${id}`],
  agy: ["Antigravity", (id) => `agy --conversation ${id}`],
};

/** The prompt box of a CLI session run by hand in a terminal (`terminal`), which Gitnetix only shows. */
export const terminalHint = (s: AgentSession) => {
  const [name, resume] = TERMINAL_CLIS[s.terminal ?? ""] ?? ["", (id: string) => id];
  if (s.status === "running" || s.status === "waiting") return name ? t("{cli} runs in your terminal: reply there", { cli: name }) : t("The CLI runs in your terminal: reply there");
  return t("Ran in a terminal: {command} picks it up", { command: resume(s.resumeId ?? s.id) });
};

/** The file shell `command` sends its output to (`cmd > /tmp/run.log 2>&1` → "/tmp/run.log"), so a command view with nothing printed can say where it went. Skips quoted text, stderr-only and /dev/null. */
export function outputFile(command: string) {
  for (const m of command.matchAll(/"(?:[^"\\]|\\.)*"|'[^']*'|(?<![\d>&])([1&]?)>>?\s*("(?:[^"\\]|\\.)*"|'[^']*'|[^\s;&|<>()]+)/g)) {
    const to = m[2]?.replace(/^(["'])(.*)\1$/, "$2");
    if (to && to !== "/dev/null") return to;
  }
}

/** Your message `text` for subagent `id` ("Fix card padding"), as the agent gets it: it passes it on with Claude Code's SendMessage. */
export const toSub = (id: string, name: string, text: string) => `For the subagent "${name}" (SendMessage to: ${id}):\n\n${text}`;
const TO_SUB = /^(› )For the subagent "[^\n]*" \(SendMessage to: ([^)\s]+)\):\n\n/;

/** Subagent `b`'s lines with your messages to it (`toSub`) among them, by time, as yours alone. */
export function withYours(b: SubBlock, lines: LogLine[]): LogLine[] {
  const yours = lines.flatMap((l) => {
    const m = l.kind === "cmd" ? TO_SUB.exec(l.text) : null;
    return m?.[2] === b.id ? [{ ...l, text: l.text.replace(TO_SUB, "$1") }] : [];
  });
  return yours.length ? [...b.lines, ...yours].sort((x, y) => (x.at ?? 0) - (y.at ?? 0)) : b.lines;
}

/** Where subagent `b` is: ended, else still at work while its run is (`working`) and has it going (in `tasks` when it went to the background). */
export function subState(b: SubBlock, working: boolean, tasks: AgentTask[]): "running" | "done" | "failed" | "stopped" | "limited" {
  if (b.end) return b.end;
  return working && (!b.info.background || tasks.some((t) => t.id === b.id)) ? "running" : "stopped";
}

/** The subagent task id a worktree's folder names: Claude Code makes a subagent's own worktree (isolation "worktree") in the main
 *  checkout's `.claude/worktrees/agent-<its task id>`, on branch `worktree-agent-<its task id>`, whichever checkout its agent is in. */
export const worktreeTask = (path?: string | null) => (path ? /[\\/]\.claude[\\/]worktrees[\\/]agent-([^\\/]+)[\\/]?$/.exec(path)?.[1] : undefined);

/** Whether `path` is one of Claude Code's own worktrees (`.claude/worktrees/<name>`): a subagent's, or one a session of it entered. */
export const claudeWorktree = (path?: string | null) => !!path && /[\\/]\.claude[\\/]worktrees[\\/][^\\/]+[\\/]?$/.test(path);

// Calls that work in a folder: commands, file edits and a subagent's start (its prompt). Reads and searches only look.
const EDITS = /^\s*(Edit|MultiEdit|Write|NotebookEdit) /;
const worked = new WeakMap<LogLine[], Map<string, { by?: string; at: number } | null>>();

/** The last call of a log that works in folder `dir`, such as `git worktree add … <dir>`, `cd <dir> && …` or an edit of a file in it:
 *  the subagent that made it (none: the agent itself) and when. Read it, don't change it.
 *  `start`: in any folder whose path starts with `dir` and goes on with a name (`app.` for `app.feat-x`). */
// shortcut: matches `dir` as git lists it; a Windows command spelling it with backslashes is missed. Normalize both if that shows up.
export function lastWorkIn(lines: LogLine[], dir: string, start = false) {
  const key = start ? `${dir}*` : dir;
  let found = worked.get(lines);
  if (!found) worked.set(lines, (found = new Map()));
  if (!found.has(key)) {
    let hit: { by?: string; at: number } | null = null;
    for (let i = lines.length - 1; i >= 0 && !hit; i--) {
      const l = lines[i];
      if ((l.kind === "run" || l.kind === "agent" || (l.kind === "dim" && EDITS.test(l.text))) && names(l.text, dir, start)) hit = { by: l.agent, at: l.at ?? 0 };
    }
    found.set(key, hit);
  }
  return found.get(key)!;
}

/** Whether `text` names folder `dir`, not a longer name that starts the same (`app` in `app.feat-x`); `start`: only such a longer name. */
function names(text: string, dir: string, start = false) {
  for (let i = text.indexOf(dir); i >= 0; i = text.indexOf(dir, i + 1)) {
    const next = text[i + dir.length] ?? "";
    if (start ? /\w/.test(next) : !/[\w.-]/.test(next)) return true;
  }
  return false;
}

const counted = new WeakMap<LogLine[], Map<string, { b: SubBlock; n: number }>>();

/** The subagents of a log by task id, each with its number: 1 for the first one started, as the agent counts them (templates.rs
 *  SUBAGENT_WORKTREES). Read it, don't change it. */
export function subagents(lines: LogLine[]) {
  let out = counted.get(lines);
  if (out) return out;
  out = new Map();
  counted.set(lines, out);
  const subs = new Map(blocks(lines).flatMap((b) => (b.kind === "agent" ? [[b.id, b] as const] : [])));
  for (const l of lines) {
    const b = l.kind === "agent" && l.agent ? subs.get(l.agent) : undefined;
    if (b && !out.has(b.id)) out.set(b.id, { b, n: out.size + 1 });
  }
  return out;
}

/** A subagent's name without the "Test:" its description starts with when its work is only a test (templates.rs
 *  SUBAGENT_WORKTREES), and whether it is one: so is a branch the agent renamed `subagent-<number>-test/…`. */
export function subName(description: string, branch?: string | null) {
  const m = /^\s*test\s*[:\-–—]\s*/i.exec(description);
  const name = (m ? description.slice(m[0].length) : description).trim();
  return { test: !!m || /^subagent-\d+-test\//i.test(branch ?? ""), name: name.charAt(0).toUpperCase() + name.slice(1) };
}

export type Opt = { n: string; label: string };
/** A question the agent waits on: its letter ("A") when it has one, its text, and its numbered options. */
export type Question = { id: string; text: string; opts: Opt[] };

// The agent may reply in French ("Quelle option ?", "Réponds 1, 2 ou 3").
// Not after a hyphen: "cherry-pick" is not asking you to pick. A hyphen after is fine: "Préfères-tu".
// "Par où commencer" / "Where to start" over a list asks you which item to do first; "Pour commencer" (steps) does not.
const PICK = /(?<![\w-])(which|prefer|choose|pick|quel(le)?s?|lequel|laquelle|choisi\w*|choix|préf[éè]r\w*|(où|quoi)\s+commencer|where\s+to\s+(start|begin))\b/i;

// The agent ends each question with a question mark (templates.rs CHOICE_FORMAT), its language's own: "?", "？" (Chinese,
// Japanese), "؟" (Arabic, Persian, Urdu), ";" (Greek, U+037E), or Japanese's 「か。」 when it writes none. That works in any
// language; PICK words only help in English and French.
const QMARK = /[?？؟;]|か。/;
const ASKS = /([?？؟;]|か。)$/;
const SENTENCES = /(?<=[.!?])\s+|(?<=[。！？])/;

/** Whether the line over a list asks you to pick: it ends with a question mark, or its last sentence names a pick ("Which one:",
 *  "Par où commencer", "Choose one.") without stating something ("…, which your notes list as a flake."). */
function asksPick(intro: string) {
  if (ASKS.test(intro)) return true;
  const last = (intro.split(SENTENCES).at(-1) ?? "").replace(/^[A-Z][.)]\s+/, "");
  const m = PICK.exec(last);
  return !!m && (m.index === 0 || !/[.!。！]$/.test(last));
}

/** The agent's last reply once its turn is over, with nothing of yours after it; "" otherwise. */
export function lastReply(lines: LogLine[]) {
  const b = blocks(lines);
  if (lastOwn(b)?.kind !== "wait") return "";
  const reply = [...b].reverse().find((x) => x.kind === "ai" || x.kind === "you");
  return reply?.kind === "ai" ? reply.text : "";
}

/** Numbered options ("1. **Foo:** bar") in the agent's last reply, when it now waits for you to pick: one entry per question. */
export const questions = (lines: LogLine[]) => asked(lastReply(lines));

function asked(reply: string): Question[] {
  if (!reply) return [];
  const rows = reply.split("\n");
  const out = numbered(rows);
  return out.length ? out : bulleted(rows);
}

// "needs you to sign in", "log in", "isn't connected", "authorize it", "needs authentication". Not "connectors".
const SIGN_IN_WORD = /\b((sign|log)(ged)?[\s-]*in|login|connect(ed|ing|ion)?|authori[sz]\w*|authenticat\w*|auth)\b/i;

const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s/;

/** The MCP servers of `signIns` (a session's) that `reply` names, as whole words, where it asks you to sign in: on a line
 *  that asks, in a list under one ending in ":" ("These need you to sign in:"), or alone on a line ("**Stripe**") over one
 *  that asks. The agent stopped for want of them. A server the run could not use but the reply only mentions asks nothing. */
export const signInsNamed = (reply: string, signIns: string[] = []) => {
  // The sign-in word must be prose: quoted code (a test string, an error) is not the agent asking. A name in `code` still counts.
  const lines = reply.replace(/```[\s\S]*?(```|$)/g, "").split("\n");
  const asks = (l = "") => SIGN_IN_WORD.test(l.replace(/`[^`]*`/g, ""));
  // The line the list item at `i` hangs from.
  const intro = (i: number) => {
    while (i > 0 && (LIST_ITEM.test(lines[i]) || !lines[i].trim())) i--;
    return lines[i];
  };
  return signIns.filter((x) => {
    const name = new RegExp(`(?<![\\w-])${serverLabel(x).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "i");
    return lines.some(
      (l, i) =>
        name.test(l) &&
        (asks(l) || (LIST_ITEM.test(l) && /:\s*$/.test(intro(i)) && asks(intro(i))) || (/^[\s*_#`>:.-]*$/.test(l.replace(name, "")) && asks(lines[i + 1]))),
    );
  });
};

/** The agent's turn ended asking you to pick something or to sign in somewhere. */
function asksYou(s: AgentSession) {
  const reply = lastReply(s.lines);
  return !!reply && (asked(reply).length > 0 || signInLinks(reply).length > 0 || signInsNamed(reply, s.signIns).length > 0);
}

/** No numbered question: the reply's last bullet list ("- Rename it"), right under a line ending with "?" and followed by no other list, is its options. */
function bulleted(rows: string[]): Question[] {
  let fence = false;
  const items = rows.map((row) => {
    if (/^\s*```/.test(row)) fence = !fence;
    // Top-level bullets only: indented ones are details of something above. `*` needs a space after it, so "**Bold**" is no bullet.
    return fence ? null : (/^[-*•]\s+(.+)$/.exec(row)?.[1] ?? null);
  });
  let end = items.length - 1;
  while (end >= 0 && items[end] === null) end--;
  if (end < 0 || rows.slice(end + 1).some((r) => /^\s*(\d+[.)]|[-*•])\s/.test(r))) return [];
  let start = end;
  while (start > 0 && items[start - 1] !== null) start--;
  const opts = items.slice(start, end + 1).map((x, i) => ({ n: String(i + 1), label: x!.replace(/\*\*|`/g, "") }));
  const intro = (rows.slice(0, start).filter((r) => r.trim()).at(-1) ?? "").replace(/\*\*|`/g, "").replace(/^\s*#+\s*/, "").trim();
  if (!ASKS.test(intro) || opts.every((o) => QMARK.test(o.label))) return [];
  return [{ id: /^([A-Z])[.)]\s/.exec(intro)?.[1] ?? "", text: intro, opts }];
}

function numbered(rows: string[]): Question[] {
  // A list starts at "1." and runs while the numbers follow; lines between items (sub-bullets) are skipped.
  const lists: { start: number; end: number; opts: Opt[] }[] = [];
  let fence = false;
  rows.forEach((row, i) => {
    if (/^\s*```/.test(row)) fence = !fence;
    // The number may sit inside the bold: "**1. Foo** bar", "**1.** Foo".
    const m = fence ? null : /^\s*(?:\*\*)?(\d+)[.)](?:\*\*)?\s+(.+)$/.exec(row);
    if (!m) return;
    const opt = { n: m[1], label: m[2].replace(/\*\*|`/g, "") };
    const last = lists.at(-1);
    if (m[1] === "1") lists.push({ start: i, end: i + 1, opts: [opt] });
    else if (last && Number(m[1]) === last.opts.length + 1) {
      last.opts.push(opt);
      last.end = i + 1;
    }
  });
  const found = lists.map((l, k) => {
    const final = k === lists.length - 1;
    // Items that are all questions ("What text? …") ask you to answer each one, not to pick one. One option asking
    // something ("Rename it. To what?") is still an option.
    const ask = !l.opts.every((o) => QMARK.test(o.label));
    // A plain list (steps, findings, changes) is not a question: only offer it when the text around it asks you to pick.
    // The intro may be bold or a heading: "**A. Which one?**".
    const intro = (rows.slice(0, l.start).filter((r) => r.trim()).at(-1) ?? "").replace(/\*\*|`/g, "").replace(/^\s*#+\s*/, "").trim();
    const after = final ? rows.slice(l.end).join("\n") : "";
    // After the list, only a sentence that asks counts: "…, which makes it stale" in a note is not a question.
    const asking = after
      .split(new RegExp(`${SENTENCES.source}|\\n`))
      .map((s) => s.replace(/\*\*|`/g, "").replace(/^\s*[-*•]\s+/, "").trim())
      .filter((s) => ASKS.test(s) || /\b(let me know|tell me|dis-moi)\b/i.test(s) || /^(pick|choose|choisis)/i.test(s))
      .join("\n");
    const asks = ask && (asksPick(intro) || PICK.test(asking) || /\b\d+\s+(or|ou)\s+\d+\b/i.test(after));
    return { l, ask, asks, intro, id: /^([A-Z])[.)]\s/.exec(intro)?.[1] ?? "" };
  });
  // "C. If it fails:" next to "A. Which one?" is a question too.
  const lettered = found.some((f) => f.asks && f.id);
  const out: Question[] = [];
  for (const [k, f] of found.entries()) {
    const asks = f.asks || (lettered && f.ask && !!f.id);
    // The questions close the reply: when the last list asks nothing, the earlier ones were not questions either.
    if (k === found.length - 1 && !asks) return [];
    if (asks) out.push({ id: f.id, text: f.intro, opts: f.l.opts });
  }
  return out;
}

/** One thing a question card asks (`askFields`): its options, each with what it means, and, unless `text` is "", a box to type in. */
export type Field = {
  key: string;
  title: string;
  /** AskUserQuestion's short tag ("Auth method"). */
  chip?: string;
  hint?: string;
  opts: { value: unknown; label: string; hint?: string }[];
  multi: boolean;
  text: "" | "string" | "number" | "integer";
  required: boolean;
};
/** What was picked (option places) and typed for each field, by its key. */
export type Got = Record<string, { picked: number[]; text: string }>;

type Schema = { type?: string; title?: string; description?: string; enum?: unknown[]; enumNames?: string[]; oneOf?: { const: unknown; title?: string }[]; items?: Schema };
type AskQuestion = { question: string; header?: string; multiSelect?: boolean; options?: { label: string; description?: string }[] };

/** What an ask wants answered: AskUserQuestion's questions (an "Other" answer can be typed), or the fields of an MCP server's
 *  form (`requested_schema`). None for an action to allow or a page to open. */
export function askFields(a: AgentAsk): Field[] {
  if (Array.isArray(a.form))
    return (a.form as AskQuestion[]).map((q) => ({
      key: q.question,
      title: q.question,
      chip: q.header,
      opts: (q.options ?? []).map((o) => ({ value: o.label, label: o.label, hint: o.description })),
      multi: !!q.multiSelect,
      text: "string",
      required: true,
    }));
  const f = a.form as { mode?: string; requested_schema?: { properties?: Record<string, Schema>; required?: string[] }; property_order?: string[] } | undefined;
  if (a.tool !== "elicitation" || !f || f.mode === "url") return [];
  const props = f.requested_schema?.properties ?? {};
  return (f.property_order ?? Object.keys(props))
    .filter((k) => props[k])
    .map((k) => {
      const p = props[k];
      // A multi-select is an array of enum items.
      const one = p.type === "array" ? (p.items ?? {}) : p;
      const opts = one.enum
        ? one.enum.map((v, i) => ({ value: v, label: (one.enumNames ?? p.enumNames)?.[i] ?? String(v) }))
        : one.oneOf
          ? one.oneOf.map((o) => ({ value: o.const, label: o.title ?? String(o.const) }))
          : p.type === "boolean"
            ? [{ value: true, label: t("Yes") }, { value: false, label: t("No") }]
            : [];
      const text = opts.length ? "" : p.type === "number" || p.type === "integer" ? p.type : "string";
      return { key: k, title: p.title ?? k, hint: p.description, opts, multi: p.type === "array", text, required: !!f.requested_schema?.required?.includes(k) };
    });
}

/** The answer to `a` from what `got` holds, as its CLI takes it; null while a needed field has none. AskUserQuestion takes each
 *  answer as text (several picks comma-separated, as Claude Code sends them), an MCP server its fields' values. */
export function askReply(a: AgentAsk, fields: Field[], got: Got): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const g = got[f.key] ?? { picked: [], text: "" };
    const picked = g.picked.map((i) => f.opts[i].value);
    const typed = g.text.trim();
    if (Array.isArray(a.form)) {
      const all = [...picked.map(String), ...(typed ? [typed] : [])];
      if (all.length) out[f.key] = all.join(", ");
    } else if (f.multi ? picked.length : picked.length === 1) out[f.key] = f.multi ? picked : picked[0];
    else if (typed) {
      const n = Number(typed);
      if (f.text !== "string" && (!Number.isFinite(n) || (f.text === "integer" && !Number.isInteger(n)))) return null;
      out[f.key] = f.text === "string" ? typed : n;
    }
    if (f.required && !(f.key in out)) return null;
  }
  return out;
}

/** An MCP server as people name it: "plugin:stripe:stripe" is Stripe, "claude.ai Google Drive" Google Drive. */
export function serverLabel(name: string) {
  const n = name.replace(/^claude\.ai\s+/i, "").split(":").at(-1) || name;
  return n.charAt(0).toUpperCase() + n.slice(1);
}

// "Sign in to Stripe", "Log in", "Connect GitHub", "Authorize the app".
const SIGN_IN = /^\s*((sign|log)\s*in|connect|authori[sz]e|authenticate)\b/i;

/** The sign-in links of an agent's reply, as its prompt asks it to write them: Markdown links whose text starts with "Sign in"
 *  or the like. A link to this computer is a page of the project, not a sign-in. */
export function signInLinks(text: string): { label: string; url: string }[] {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/\[([^\]\n]{1,80})\]\((https?:\/\/[^\s)]+)\)/g)) {
    const label = m[1].replace(/\*\*|`/g, "").trim();
    try {
      if (SIGN_IN.test(label) && !/^(localhost|127\.[\d.]+|0\.0\.0\.0|\[::1\])$/.test(new URL(m[2]).hostname)) out.set(m[2], label);
    } catch {
      // Not a link.
    }
  }
  return [...out].slice(0, 3).map(([url, label]) => ({ url, label }));
}

/** What a session's status shows as: "limited" while a usage limit holds it. */
export type ShownStatus = AgentStatus | "limited";

/** Each shown status's label and colour class, as on Worktrees & agents. Getters: the label is read in the language shown then. */
export const STATUS_SHOWN: Record<ShownStatus | "idle", [string, string]> = {
  get running(): [string, string] { return [t("agent|Running"), "c-acc"]; },
  get waiting(): [string, string] { return [t("Waiting for you"), "c-warn"]; },
  // Its label says when it continues (`limitLabel`).
  get limited(): [string, string] { return [t("Usage limit"), "c-warn"]; },
  get paused(): [string, string] { return [t("agent|Paused"), "muted"]; },
  get failed(): [string, string] { return [t("agent|Failed"), "c-del"]; },
  get done(): [string, string] { return [t("agent|Done"), "c-add"]; },
  get stopped(): [string, string] { return [t("agent|Stopped"), "faint"]; },
  get idle(): [string, string] { return [t("No agent"), "faint"]; },
};

/** A session a usage limit holds is "limited". A worktree run that ended asking you nothing (its branch `b` known) is done, even with nothing to merge: its Done button beside Send turns green.
 * A run whose turn ended asking you something (a pick, a sign-in) while its background work goes on waits for you. */
export const shownStatus = (s: AgentSession, b?: unknown): ShownStatus =>
  s.status === "running" && asksYou(s)
    ? "waiting"
    : s.status === "waiting" && s.limit
      ? "limited"
      : s.status === "waiting" && s.worktree && !!b && !asksYou(s)
        ? "done"
        : s.status;

/** A usage limit in a few words: when the agent continues, or why it waits for you. */
export const limitLabel = (l: AgentLimit) => (l.continueAt ? t("Continues at {time}", { time: clock(l.continueAt) }) : l.credits ? t("Out of credits") : t("Usage limit reached"));

// What a tool's calls did, said once for all of them: `first` begins the row, the others follow in its list. `files`: calls on the same file count once.
const TOOLS: { names: string[]; say: (n: number, first: boolean) => string; files?: boolean }[] = [
  { names: ["Read"], say: (n, first) => (first ? tn(n, "Read {n} file", "Read {n} files") : tn(n, "read {n} file", "read {n} files")), files: true },
  { names: ["Edit", "MultiEdit", "Write", "NotebookEdit"], say: (n, first) => (first ? tn(n, "Edited {n} file", "Edited {n} files") : tn(n, "edited {n} file", "edited {n} files")), files: true },
  { names: ["Bash"], say: (n, first) => (first ? tn(n, "Ran {n} command", "Ran {n} commands") : tn(n, "ran {n} command", "ran {n} commands")) },
  { names: ["Grep", "Glob", "LS"], say: (n, first) => (n === 2 ? (first ? t("Searched twice") : t("searched twice")) : first ? tn(n, "Searched once", "Searched {n} times") : tn(n, "searched once", "searched {n} times")) },
  { names: ["WebSearch"], say: (n, first) => (n === 2 ? (first ? t("Searched the web twice") : t("searched the web twice")) : first ? tn(n, "Searched the web once", "Searched the web {n} times") : tn(n, "searched the web once", "searched the web {n} times")) },
  { names: ["WebFetch"], say: (n, first) => (first ? tn(n, "Fetched {n} page", "Fetched {n} pages") : tn(n, "fetched {n} page", "fetched {n} pages")) },
  { names: ["Task", "Agent"], say: (n, first) => (first ? tn(n, "Started {n} subagent", "Started {n} subagents") : tn(n, "started {n} subagent", "started {n} subagents")) },
  { names: ["Workflow"], say: (n, first) => (first ? tn(n, "Started {n} workflow", "Started {n} workflows") : tn(n, "started {n} workflow", "started {n} workflows")) },
  // What a subagent said as it worked (agents.rs).
  { names: ["Subagent"], say: (n, first) => (first ? tn(n, "Got {n} subagent update", "Got {n} subagent updates") : tn(n, "got {n} subagent update", "got {n} subagent updates")) },
  { names: ["TodoWrite"], say: (_, first) => (first ? t("Updated its to-do list") : t("updated its to-do list")) },
];

/** "Read 3 files, edited 2 files, and ran 4 commands". Lines that are no tool the agent names (another CLI's output) are counted by their first word: "output ×3 · done". */
export function stepsLabel(lines: LogLine[]) {
  const seen = TOOLS.map(() => new Set<string>());
  const others = new Map<string, number>();
  lines.forEach((l, i) => {
    const [name = "", ...rest] = l.text.trim().split(/\s+/);
    const t = TOOLS.findIndex((x) => x.names.includes(name));
    if (t >= 0) seen[t].add(TOOLS[t].files ? rest.join(" ") : String(i));
    else others.set(name, (others.get(name) ?? 0) + 1);
  });
  const first = seen.findIndex((s) => s.size);
  const did = TOOLS.flatMap((x, i) => (seen[i].size ? [x.say(seen[i].size, i === first)] : []));
  if (!did.length) return [...others].map(([n, c]) => (c > 1 ? `${n || t("output")} ×${num(c)}` : n || t("output"))).join(" · ");
  const rest = [...others.values()].reduce((a, b) => a + b, 0);
  if (rest) did.push(tn(rest, "{n} other step", "{n} other steps"));
  return list(did);
}

/** "1 workflow and 2 subagents": what a run has going in the background. */
export function tasksLabel(tasks: AgentTask[]) {
  const n = new Map<AgentTask["kind"], number>();
  for (const x of tasks) n.set(x.kind, (n.get(x.kind) ?? 0) + 1);
  return list([...n].map(([k, c]) => (k === "workflow" ? tn(c, "{n} workflow", "{n} workflows") : k === "agent" ? tn(c, "{n} subagent", "{n} subagents") : k === "shell" ? tn(c, "{n} command", "{n} commands") : tn(c, "{n} task", "{n} tasks"))));
}

const units = new Map<string, Intl.NumberFormat>();
/** `n` seconds, minutes or hours, short in the interface language: "45s", "2 min" in French. Made once per language and unit: a log has a row per turn. */
function short(n: number, unit: "second" | "minute" | "hour") {
  const key = `${locale()} ${unit}`;
  // English narrow is "2m", but French narrow is "2min", without the space French puts before a unit: the others take the short style.
  if (!units.has(key)) units.set(key, new Intl.NumberFormat(locale(), { style: "unit", unit, unitDisplay: locale() === "en" ? "narrow" : "short" }));
  return units.get(key)!.format(n);
}

/** "45s", "2m 14s", "1h 5m". */
export function took(ms: number) {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return short(s, "second");
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${short(m, "minute")} ${short(s % 60, "second")}` : short(m, "minute");
  const h = Math.floor(m / 60);
  return m % 60 ? `${short(h, "hour")} ${short(m % 60, "minute")}` : short(h, "hour");
}

/** A finished turn's work in one row: its blocks from where it is keyed up to `end`, how long the turn took, its steps, and whether you stopped it. */
export type Fold = { end: number; ms?: number; steps: number; stopped: boolean };

/** The folds of `list`, keyed by their first block: in each turn that ended, the steps and replies before its last reply.
 * The last turn stays open while the agent works on it (`working`). */
export function folds(list: Block[], working: boolean): Map<number, Fold> {
  const out = new Map<number, Fold>();
  // The turn is the blocks from `start` up to `end`, after your message at `start - 1` (none at the top of an old log).
  const close = (start: number, end: number) => {
    let reply = -1;
    let steps = -1;
    for (let i = start; i < end; i++) {
      if (list[i].kind === "ai") reply = i;
      else if (list[i].kind === "steps" || list[i].kind === "agent") steps = i;
    }
    // The last reply stays out, and what came after it: a CLI's stderr may close the run after its answer.
    const to = reply >= 0 ? reply : steps + 1;
    const inner = list.slice(start, Math.max(start, to));
    if (!inner.some((b) => b.kind === "ai" || b.kind === "steps" || b.kind === "agent")) return;
    const from = list[start - 1]?.at ?? list[start].at;
    const last = list[end - 1].at;
    out.set(start, {
      end: to,
      ms: from !== undefined && last !== undefined ? last - from : undefined,
      steps: inner.reduce((n, b) => n + (b.kind === "steps" ? b.lines.length : 0), 0),
      stopped: list.slice(to, end).some((b) => b.kind === "note" && b.text.startsWith("■")),
    });
  };
  let start = 0;
  list.forEach((b, i) => {
    if (b.kind !== "you") return;
    if (i > start) close(start, i);
    start = i + 1;
  });
  if (!working && start < list.length) close(start, list.length);
  return out;
}

/** Claude's "Claude AI usage limit reached|1760000000": the time it resets at, in local time. */
export function errText(text: string) {
  const m = /^(.*usage limit reached)\|(\d{9,})/i.exec(text);
  if (!m) return engineText(text);
  return t("{error} · resets {time}", { error: m[1], time: clock(Number(m[2]) * 1000) });
}

/** The lines the engine writes itself in an agent's log (agents.rs), in the interface language. The log keeps them as
 *  written, in English, so sessions saved before a language change read the same. */
const ENGINE: [RegExp, (m: RegExpExecArray) => string][] = [
  [/^Finished · (\d+) turns?(.*)$/, (m) => tn(Number(m[1]), "Finished · {n} turn", "Finished · {n} turns") + m[2]],
  [/^Signed in to (.+)$/, (m) => t("Signed in to {name}", { name: m[1] })],
  [/^Agent run failed$/, () => t("Agent run failed")],
  [/^Could not start the agent: ([^]*)$/, (m) => t("Could not start the agent: {error}", { error: m[1] })],
  [/^Could not continue after the usage limit: ([^]*)$/, (m) => t("Could not continue after the usage limit: {error}", { error: m[1] })],
  [/^Sign-in to (.+?) failed: ([^]*)$/, (m) => t("Sign-in to {server} failed: {error}", { server: m[1], error: m[2] })],
  [/^■ Stopped when Gitnetix quit$/, () => `■ ${t("Stopped when Gitnetix quit")}`],
  [/^■ Agent stopped$/, () => `■ ${t("Agent stopped")}`],
  [/^■ Stopped to send your message$/, () => `■ ${t("Stopped to send your message")}`],
  [/^■ Closed in the terminal$/, () => `■ ${t("Closed in the terminal")}`],
  [/^▶ Continuing after the usage limit$/, () => `▶ ${t("Continuing after the usage limit")}`],
  [/^▶ Trying again$/, () => `▶ ${t("Trying again")}`],
  [/^▶ Resumed$/, () => `▶ ${t("Resumed")}`],
  [/^⏸ Paused by you$/, () => `⏸ ${t("Paused by you")}`],
];
export function engineText(text: string) {
  for (const [re, say] of ENGINE) {
    const m = re.exec(text);
    if (m) return say(m);
  }
  return text;
}
