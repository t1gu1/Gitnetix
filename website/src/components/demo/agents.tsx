import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../../../../src/components/Icon';
import type { LogLine } from '../../../../src/api/types';
// The app's own reading of an agent's log: chat blocks, and the options it waits on you to pick.
import { blocks, questions, type Question } from '../../../../src/lib/agentLog';
import { t, tn, tx } from '../../lib/t';
import type { File } from '../HeroDemo';
import { Avatar, Choice, Markdown, Menu, Modal, Seg, useDemo, useMenu, type MenuItem } from './ui';

/**
 * Scripted agent sessions, one per worktree, shared by the workspace's agent pane and the Worktrees & agents page.
 * Logs use the app's raw lines ("$ claude · task", "✦ reply", tool steps), so src/lib/agentLog.ts reads them as the app does.
 */

export const ME = 'Grace Hopper';
export type Ai = { provider: string; model: string; effort: string };
export type Status = 'idle' | 'running' | 'waiting' | 'paused' | 'failed' | 'stopped';
export type Session = {
  key: string;
  project: string;
  branch: string;
  base: string;
  behind: number;
  /** Lines the agent added and removed in its worktree. */
  add: number;
  del: number;
  status: Status;
  ai: Ai;
  lines: LogLine[];
  ago: string;
  /** What it does with the next messages, before the generic replies. */
  script?: Turn[];
};
/** One answer: the steps it streams, its reply, what it changed. */
type Turn = { steps: string[]; reply: string; add?: number; del?: number; wip?: File[] };

export const cmd = (text: string): LogLine => ({ kind: 'cmd', text });
export const dim = (text: string): LogLine => ({ kind: 'dim', text });
export const ai = (text: string): LogLine => ({ kind: 'ai', text: `✦ ${text}` });
export const WAIT: LogLine = { kind: 'wait', text: '' };
export const RETRY = () => t("The last run failed. Read the errors above, fix them and try again.");
export const keyOf = (project: string, branch: string) => `${project}/${branch}`;
/** The folder `git worktree add` gets, as worktree_path in crates/core/src/app.rs names it. */
export const pathOf = (s: { project: string; branch: string }) => `~/code/${s.project}.${s.branch.replace(/\//g, '-')}`;

/** The workspace's suggested request. */
export const TRY = () => t("add a pulse that travels down the branch path");
const PULSE: Turn = {
  steps: ['Read src/screens/BranchTree.tsx', 'Read src/styles/app.css', 'Edit src/screens/BranchTree.tsx', 'Bash npm test'],
  get reply() { return t("Done: the pulse now runs from the trunk to the checked-out branch and restarts when you switch. Tests pass. Want me to slow it down on long paths?"); },
  add: 31,
  wip: [{ path: 'src/lib/pulse.ts', add: 31, del: 0, s: 'A' }],
};

const FILES: Record<string, [string, string]> = {
  'acme-web': ['src/screens/BranchTree.tsx', 'src/styles/app.css'],
  'acme-api': ['src/routes/orders.ts', 'src/services/cart.ts'],
  'design-system': ['src/components/Button.tsx', 'docs/button.mdx'],
};
/** No script left: a plan with options first, then the work. */
function reply(s: Session, text: string): Turn {
  if (text.trim() === TRY() || /puls/i.test(text)) return PULSE;
  const [a, b] = FILES[s.project] ?? FILES['acme-web'];
  const name = (p: string) => p.split('/').pop()!;
  if (!s.lines.some((l) => l.kind === 'cmd'))
    return {
      steps: [`Grep ${/\p{Script=Latin}{5,}/u.exec(text)?.[0] ?? 'TODO'} src`, `Read ${a}`, `Read ${b}`],
      reply: t("I read {a} and {b}. Two ways to go:\n\n1. **Small change**: touch only what the request needs\n2. **Cleaner**: tidy the module first, then add it\n\nWhich one do you prefer?", { a: name(a), b: name(b) }),
    };
  return {
    steps: [`Edit ${a}`, `Edit ${b}`, 'Bash pnpm test'],
    reply: t("Done: {a} and {b} are updated, and every test passes.", { a: name(a), b: name(b) }),
    add: 46,
    del: 9,
    wip: s.project === 'acme-web' ? [{ path: a, add: 38, del: 7, s: 'M' }, { path: b, add: 8, del: 2, s: 'M' }] : undefined,
  };
}

const SEED = (): Session[] => [
  // acme-web's Claude worktrees beside fix/stale-remote: one working, one asking, one done (the workspace's map shows them all).
  {
    key: 'acme-web/feat/author-filter', project: 'acme-web', branch: 'feat/author-filter', base: 'main', behind: 0, add: 0, del: 0, status: 'running', ago: 'just now',
    ai: { provider: 'claude', model: 'claude-opus-5-5', effort: 'xhigh' },
    lines: [
      cmd(`$ claude · ${t("WEB-224: let me filter the branch map by author, from the Everyone menu.")}`),
      dim('Read src/screens/BranchMap.tsx'), dim('Grep author src/api'),
      ai(t("Branches already carry their author. I am adding an author list under **Everyone**, and parents of the branches shown stay as faded boxes.")),
      dim('Edit src/screens/BranchMap.tsx'),
    ],
  },
  {
    key: 'acme-web/feat/diff-tokens', project: 'acme-web', branch: 'feat/diff-tokens', base: 'release/0.6.0', behind: 1, add: 0, del: 0, status: 'waiting', ago: '6 min ago',
    ai: { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'high' },
    lines: [
      cmd(`$ claude · ${t("Finish PR #144: give the light themes their diff tokens too.")}`),
      dim('Read src/lib/themes.ts'), dim('Grep --diff- src/styles'), dim('Bash pnpm test themes'),
      ai(t("Light themes mix their diff colors from a white background, so a 12% tint is hard to see. Two ways to go:\n\n1. **Stronger tint**: 20% on light themes, 12% on dark ones\n2. **Per theme**: each light theme sets its own `addBg` and `delBg`\n\nWhich one do you prefer?")),
      WAIT,
    ],
    script: [{
      steps: ['Edit src/lib/themes.ts', 'Edit src/styles/app.css', 'Bash pnpm test themes'],
      reply: t("Done: light themes tint added and removed lines at 20%, dark ones keep 12%. Every theme passes the contrast check."),
      add: 16,
      del: 3,
      wip: [{ path: 'src/lib/themes.ts', add: 12, del: 3, s: 'M' }, { path: 'src/styles/app.css', add: 4, del: 0, s: 'M' }],
    }],
  },
  {
    key: 'acme-web/feat/tree-keys', project: 'acme-web', branch: 'feat/tree-keys', base: 'release/0.6.0', behind: 0, add: 24, del: 2, status: 'waiting', ago: '9 min ago',
    ai: { provider: 'claude', model: 'claude-opus-5-5', effort: 'xhigh' },
    lines: [
      cmd(`$ claude · ${t("Ana asked on PR #148: make Home and End jump to the trunk and to the last release.")}`),
      dim('Read src/screens/BranchTree.tsx'), dim('Read src/lib/keys.ts'), dim('Edit src/lib/keys.ts'), dim('Edit src/screens/BranchTree.tsx'), dim('Bash pnpm test tree'),
      ai(t("Done: **Home** jumps to the trunk and **End** to the last release, and focus stays on the row after the jump.\n\n- `NAV_KEYS` has `Home` and `End`\n- 3 new tests, all 96 pass")),
      WAIT,
    ],
  },
  {
    key: 'acme-web/fix/stale-remote', project: 'acme-web', branch: 'fix/stale-remote', base: 'release/0.6.0', behind: 2, add: 14, del: 9, status: 'running', ago: 'just now',
    ai: { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'high' },
    lines: [
      cmd(`$ claude · ${t("Branches deleted on origin stay in the tree until the app restarts (WEB-218). Find out why and fix it.")}`),
      dim('Grep prune crates/core/src'), dim('Read crates/core/src/git.rs'), dim('Read crates/core/src/watch.rs'),
      ai(t("Found it: the background fetch runs without `--prune`, so refs deleted on origin stay until a full refresh. Fixing it in `git.rs`.")),
      dim('Edit crates/core/src/git.rs'),
    ],
  },
  {
    key: 'acme-api/fix/tax-rounding', project: 'acme-api', branch: 'fix/tax-rounding', base: 'main', behind: 0, add: 0, del: 0, status: 'waiting', ago: '4 min ago',
    ai: { provider: 'codex', model: 'gpt-5-codex', effort: 'high' },
    lines: [
      cmd(`$ codex · ${t("Some cart totals are off by one cent. Find out why and fix the rounding.")}`),
      dim('Grep total src/cart'), dim('Read src/cart/total.ts'), dim('Read src/cart/line.ts'), dim('Bash pnpm test cart'),
      ai(t("Totals add floats: 0.1 + 0.2 gives 0.30000000000000004, and the last line rounds up. Three ways to fix it:\n\n1. **Cents everywhere**: store and add integer cents, format at the edge\n2. **Round each line**: keep floats, round every line to 2 decimals\n3. **Decimal library**: add decimal.js for money math\n\nWhich one do you prefer?")),
      WAIT,
    ],
    script: [{
      steps: ['Edit src/cart/money.ts', 'Edit src/cart/total.ts', 'Edit src/cart/line.ts', 'Bash pnpm test cart'],
      reply: t("Done: prices stay integer cents from the API to the receipt, and only `formatMoney()` turns them into dollars. The 3 carts that were off now match their invoices.\n\n- New `src/cart/money.ts`\n- 31 cart tests pass, 4 of them new"),
      add: 96,
      del: 41,
    }],
  },
  {
    key: 'acme-api/feat/rate-limit', project: 'acme-api', branch: 'feat/rate-limit', base: 'main', behind: 3, add: 184, del: 12, status: 'waiting', ago: '12 min ago',
    ai: { provider: 'claude', model: 'claude-opus-5-5', effort: 'xhigh' },
    lines: [
      cmd(`$ claude · ${t("Add a per-token rate limit to the public API: 100 requests a minute, then 429 with Retry-After.")}`),
      dim('Read src/middleware/index.ts'), dim('Read src/routes/public.ts'), dim('Edit src/middleware/rateLimit.ts'), dim('Edit src/routes/public.ts'), dim('Edit test/rateLimit.test.ts'), dim('Bash pnpm test'),
      ai(t("Done. `rateLimit()` keeps a sliding window per token in Redis and answers **429** with `Retry-After` once a token passes 100 requests a minute.\n\n- New middleware in `src/middleware/rateLimit.ts`\n- On every `/v1/public` route\n- 14 new tests, all 212 pass")),
      WAIT,
    ],
  },
  {
    key: 'design-system/feat/dark-tokens', project: 'design-system', branch: 'feat/dark-tokens', base: 'main', behind: 0, add: 58, del: 0, status: 'failed', ago: '1 h ago',
    ai: { provider: 'gemini', model: 'gemini-3.8-flash', effort: '' },
    lines: [
      cmd(`$ agy · ${t("Generate dark mode tokens from the light palette and export them as CSS variables.")}`),
      dim('Read tokens/light.json'), dim('Edit tokens/dark.json'), dim('Edit src/index.ts'), dim('Bash pnpm build'),
      { kind: 'err', text: '✕ pnpm build exited with 1: Cannot find module "./tokens/dark.css"' },
    ],
    script: [{ steps: ['Read package.json', 'Edit scripts/tokens.ts', 'Bash pnpm build'], reply: t("Fixed: the build script now writes `tokens/dark.css` before bundling. The build passes, and every light token has a dark one."), add: 12, del: 2 }],
  },
  { key: 'design-system/docs/button-usage', project: 'design-system', branch: 'docs/button-usage', base: 'main', behind: 5, add: 0, del: 0, status: 'idle', ago: '', ai: { provider: 'claude', model: 'claude-opus-5-5', effort: 'xhigh' }, lines: [] },
];
/** Turns already under way, played once their page is looked at: the running agent is still at work when you get there. */
const PARKED: Record<string, { turn: Turn; i: number }> = {
  'acme-web/feat/author-filter': {
    i: 0,
    turn: {
      steps: ['Edit src/styles/app.css', 'Bash pnpm test map'],
      get reply() { return t("Done: the Everyone menu lists every author, and picking one fades the other branches but keeps their parents.\n\n- `BranchMap.tsx`: the author list and its filter\n- 4 new tests, all 100 pass"); },
      add: 64,
      del: 7,
      wip: [{ path: 'src/screens/BranchMap.tsx', add: 52, del: 7, s: 'M' }, { path: 'src/styles/app.css', add: 12, del: 0, s: 'M' }],
    },
  },
  'acme-web/fix/stale-remote': {
    i: 0,
    turn: {
      steps: ['Bash cargo test -p gitnetix-core fetch', 'Read crates/core/src/cache.rs', 'Edit crates/core/src/cache.rs', 'Bash cargo test -p gitnetix-core'],
      get reply() { return t("Done: fetch now passes `--prune`, and the branch cache drops refs that left origin, so they leave the tree on the next fetch.\n\n- `git.rs`: `--prune` on every fetch\n- `cache.rs`: evict pruned refs\n- 142 tests pass"); },
      add: 22,
      del: 3,
      wip: [{ path: 'crates/core/src/cache.rs', add: 19, del: 1, s: 'M' }, { path: 'crates/core/src/git.rs', add: 3, del: 2, s: 'M' }],
    },
  },
};

/** Done = waiting with changes to merge and no question asked, as shownStatus in src/lib/agentLog.ts. */
export const shown = (s: Session): Status | 'done' => (s.status === 'waiting' && s.add + s.del > 0 && !questions(s.lines).length ? 'done' : s.status);

export type Agents = ReturnType<typeof useAgents>;

/** `onTurn` hears each finished answer, to put its files in the workspace. */
export function useAgents(onTurn: (s: Session, wip: File[]) => void) {
  const [sessions, setSessions] = useState(SEED);
  // The agent picked for new sessions, like useAgentPick.
  const [pick, setPick] = useState<Ai>({ provider: 'claude', model: 'claude-opus-5-5', effort: 'xhigh' });
  const timers = useRef<Record<string, number[]>>({});
  const doing = useRef(Object.fromEntries(Object.entries(PARKED).map(([k, d]) => [k, { ...d }])));
  const parked = useRef(new Set(Object.keys(PARKED)));
  const latest = useRef({ sessions, onTurn });
  latest.current = { sessions, onTurn };
  useEffect(() => () => Object.values(timers.current).flat().forEach(clearTimeout), []);

  const patch = (key: string, f: (s: Session) => Partial<Session>) => setSessions((l) => l.map((s) => (s.key === key ? { ...s, ...f(s) } : s)));
  const log = (key: string, ...lines: LogLine[]) => patch(key, (s) => ({ lines: [...s.lines, ...lines] }));
  const at = (key: string, ms: number, f: () => void) => (timers.current[key] ??= []).push(window.setTimeout(f, ms));
  const halt = (key: string) => {
    (timers.current[key] ?? []).forEach(clearTimeout);
    timers.current[key] = [];
    parked.current.delete(key);
  };
  /** Plays the rest of the turn: a step at a time, then the reply. */
  const drive = (key: string) => {
    const d = doing.current[key];
    if (!d) return;
    const left = d.turn.steps.slice(d.i);
    left.forEach((step, j) => at(key, 900 + j * 750, () => {
      d.i++;
      log(key, dim(step));
    }));
    at(key, 900 + left.length * 750 + 700, () => {
      delete doing.current[key];
      const { turn } = d;
      patch(key, (s) => ({ status: 'waiting', ago: 'just now', add: s.add + (turn.add ?? 0), del: s.del + (turn.del ?? 0), lines: [...s.lines, ai(turn.reply), WAIT] }));
      const s = latest.current.sessions.find((x) => x.key === key);
      if (s && turn.wip) latest.current.onTurn(s, turn.wip);
    });
  };
  const ask = (s: Session, text: string) => {
    halt(s.key);
    const [next, ...rest] = s.script ?? [];
    doing.current[s.key] = { turn: next ?? reply(s, text), i: 0 };
    const first = !s.lines.some((l) => l.kind === 'cmd');
    patch(s.key, (x) => ({ status: 'running', ago: 'just now', script: rest, lines: [...x.lines, cmd(first ? `$ ${s.ai.provider} · ${text}` : `› ${text}`)] }));
    drive(s.key);
  };
  const get = (k: string) => sessions.find((s) => s.key === k);

  return {
    sessions,
    get,
    pick,
    setPick,
    /** A new session in its own worktree, or a first message to an idle one. */
    start: (w: { project: string; branch: string; base: string; behind?: number }, text: string, ai = pick) => {
      const s: Session = get(keyOf(w.project, w.branch)) ?? { ...w, key: keyOf(w.project, w.branch), behind: w.behind ?? 0, add: 0, del: 0, status: 'idle', ago: '', ai, lines: [] };
      if (!get(s.key)) setSessions((l) => [...l, s]);
      ask(s, text);
    },
    send: (k: string, text: string) => {
      const s = get(k);
      if (s) ask(s, text);
    },
    pause: (k: string) => {
      halt(k);
      patch(k, () => ({ status: 'paused' }));
      log(k, { kind: 'dim', text: `⏸ ${t("Paused by you")}` });
    },
    resume: (k: string) => {
      patch(k, () => ({ status: 'running' }));
      log(k, { kind: 'dim', text: `▶ ${t("Resumed")}` });
      drive(k);
    },
    stop: (k: string) => {
      halt(k);
      delete doing.current[k];
      patch(k, () => ({ status: 'stopped' }));
      log(k, { kind: 'dim', text: `■ ${t("Agent stopped")}` });
    },
    remove: (k: string) => {
      halt(k);
      delete doing.current[k];
      setSessions((l) => l.filter((s) => s.key !== k));
    },
    update: (k: string, p: Partial<Session>) => patch(k, () => p),
    /** Lets a parked turn play on. */
    wake: (k?: string) => {
      for (const p of [...parked.current].filter((x) => !k || x === k)) {
        parked.current.delete(p);
        drive(p);
      }
    },
  };
}

/** "Read ×3 · Edit · Bash ×2" */
function summary(lines: LogLine[]) {
  const counts = new Map<string, number>();
  for (const l of lines) {
    const name = l.text.trim().split(/\s/)[0] || t("output");
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join(' · ');
}

// Claude's starburst: rays of alternating length around the centre.
const RAYS = Array.from({ length: 12 }, (_, i) => {
  const a = (i * Math.PI) / 6;
  const r = i % 2 ? 5.2 : 6.6;
  return `M${8 + 1.6 * Math.cos(a)} ${8 + 1.6 * Math.sin(a)}L${8 + r * Math.cos(a)} ${8 + r * Math.sin(a)}`;
}).join('');

/** Same catalog as crates/core/src/ai.rs: models listed for Claude, typed for the others. */
const PROVIDERS: { id: string; name: string; mono: string; effort?: boolean; models?: [string, string][] }[] = [
  { id: 'claude', name: 'Claude', mono: 'CL', effort: true, models: [['claude-opus-5-5', 'Claude Opus 5.5'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5'], ['claude-haiku-5-5', 'Claude Haiku 5.5'], ['claude-fable-5-2', 'Claude Fable 5.2']] },
  { id: 'codex', name: 'Codex', mono: 'CX', effort: true },
  { id: 'gemini', name: 'Antigravity / Gemini', mono: 'AG' },
  { id: 'copilot', name: 'GitHub Copilot', mono: 'CP', effort: true },
  { id: 'ollama', name: 'Ollama', mono: 'OL' },
];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** An effort level's label and the picker's summary of it, as effortTexts in src/components/AgentPicker.tsx. */
const effortTexts = (): Record<string, { label: string; summary: string }> => ({
  low: { label: t("effort|Low"), summary: t("Low effort") },
  medium: { label: t("effort|Medium"), summary: t("Medium effort") },
  high: { label: t("effort|High"), summary: t("High effort") },
  xhigh: { label: t("effort|XHigh"), summary: t("XHigh effort") },
  max: { label: t("effort|Max"), summary: t("Max effort") },
});

/** The agent's mark, like AgentMark in src/components/AgentLog.tsx: its maker's logo when there is one, else its short code. */
function AgentMark({ provider }: { provider: string }) {
  return (
    <span className="ag-avatar" aria-hidden="true">
      {provider === 'claude' ? (
        <svg width={17} height={17} viewBox="0 0 16 16" stroke="#d97757" strokeWidth={1.7} strokeLinecap="round"><path d={RAYS} /></svg>
      ) : provider === 'gemini' ? (
        <svg width={17} height={17} viewBox="0 0 16 16" fill="#4796e3"><path d="M8 1c0 3.9 3.1 7 7 7-3.9 0-7 3.1-7 7 0-3.9-3.1-7-7-7 3.9 0 7-3.1 7-7z" /></svg>
      ) : (
        <span className="ag-mono">{PROVIDERS.find((p) => p.id === provider)?.mono ?? '✦'}</span>
      )}
    </span>
  );
}

/**
 * Provider, model and effort, like AgentPicker in src/components/AgentPicker.tsx: under the prompt, its compact chip (the
 * model and its effort) opening one menu for all three; `field`, the modal's form fields.
 */
export function AgentPicker({ value, onChange, field }: { value: Ai; onChange: (a: Ai) => void; field?: boolean }) {
  const m = useMenu();
  const p = PROVIDERS.find((x) => x.id === value.provider) ?? PROVIDERS[0];
  const set = (patch: Partial<Ai>) => onChange({ ...value, ...patch });
  const efforts = effortTexts();
  if (field)
    return (
      <div className="row" style={{ gap: 6, margin: 0 }}>
        <Choice className="select menu-select" label={t("Agent provider")} value={p.id} options={PROVIDERS.map((x) => ({ value: x.id, label: x.name }))} onChange={(v) => set({ provider: v, model: v === 'claude' ? 'claude-opus-5-5' : '', effort: '' })} />
        {p.models ? (
          <Choice className="select menu-select" label={t("Agent model")} value={value.model} options={[{ value: '', label: t("Default model") }, ...p.models.map(([v, l]) => ({ value: v, label: l }))]} onChange={(v) => set({ model: v })} />
        ) : (
          <input aria-label={t("Agent model")} className="input mono" style={{ width: 120 }} placeholder={t("model id")} value={value.model} onChange={(e) => set({ model: e.target.value })} />
        )}
        {p.effort && <Choice className="select menu-select" label={t("Agent effort")} value={value.effort} options={[{ value: '', label: t("Default effort") }, ...EFFORTS.map((x) => ({ value: x, label: efforts[x].label }))]} onChange={(v) => set({ effort: v })} />}
      </div>
    );
  const model = p.models?.find(([v]) => v === value.model)?.[1] ?? value.model;
  const level = EFFORTS.indexOf(value.effort) + 1;
  const summary = [p.name, model, efforts[value.effort]?.summary].filter(Boolean).join(' · ');
  const one = (id: string, label: string, on: boolean, run: () => void): MenuItem => ({ id, label, icon: null, hint: on && <Icon name="check" size={13} />, keep: true, run });
  return (
    <>
      <button type="button" className="picker-act agent-chip" aria-haspopup="menu" aria-expanded={!!m.at} aria-label={t("Agent settings: {summary}", { summary })} title={summary} onClick={(e) => m.toggle(e, true)}>
        <Icon name="sparkle" size={13} className="c-acc" />
        <span className="agent-name">
          <span className="ellipsis">{model || p.name}</span>
        </span>
        {level > 0 && (
          <span className="effort-bars" aria-hidden="true">
            {EFFORTS.map((x, i) => <i key={x} className={i < level ? 'on' : undefined} style={{ height: `${(i + 1) * 20}%` }} />)}
          </span>
        )}
        <Icon name="chevronDown" size={10} />
      </button>
      {m.at && (
        <Menu
          {...m.at}
          up
          alignRight
          label={t("Agent settings")}
          onClose={m.close}
          items={[
            { heading: t("Agent") },
            ...PROVIDERS.map((x) => one(`p:${x.id}`, x.name, x.id === p.id, () => set({ provider: x.id, model: x.id === 'claude' ? 'claude-opus-5-5' : '', effort: '' }))),
            ...(p.models ? ['sep' as const, { heading: t("Model") }, ...p.models.map(([v, l]) => one(`m:${v}`, l, v === value.model, () => set({ model: v })))] : []),
            ...(p.effort ? ['sep' as const, { heading: t("Effort") }, ...EFFORTS.map((x) => one(`e:${x}`, efforts[x].label, x === value.effort, () => set({ effort: x })))] : []),
          ]}
        />
      )}
    </>
  );
}

/** An option picked from the agent's suggestions, waiting in the prompt box. */
export type Pick = { q: string; qi: number; key: string; n: string; label: string };
const pickText = (c: Pick) => `${c.key ? `${c.key}: ` : ''}${c.n}. ${c.label}`;

function Choices({ qs, picks, onPicks }: { qs: Question[]; picks: Pick[]; onPicks: (c: Pick[]) => void }) {
  const on = (qi: number, n: string) => picks.some((p) => p.qi === qi && p.n === n);
  const toggle = (qi: number, o: { n: string; label: string }) => {
    const rest = picks.filter((p) => p.qi !== qi);
    const key = qs.length > 1 ? qs[qi].id || `Q${qi + 1}` : '';
    onPicks(on(qi, o.n) ? rest : [...rest, { q: qs[qi].text, qi, key, n: o.n, label: o.label }].sort((a, b) => a.qi - b.qi));
  };
  return (
    <>
      {qs.map((q, i) => (
        <div key={i} className="ag-q">
          {qs.length > 1 && <span className="ag-q-text">{q.text}</span>}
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

/** The chat, like AgentLog in src/components/AgentLog.tsx; `actions` show under "Your turn!" when the agent asked nothing. */
export function AgentLog({ s, empty, picks, onPicks, actions, error }: { s?: { key: string; lines: LogLine[]; status: Status; ai: Ai }; empty: string; picks: Pick[]; onPicks: (c: Pick[]) => void; actions?: ReactNode; error?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const lines = s?.lines ?? [];
  const list = blocks(lines);
  const qs = questions(lines);
  // Picks for questions no longer asked (answered, another session) leave the prompt box.
  const live = picks.filter((p) => qs[p.qi]?.text === p.q && qs[p.qi].opts.some((o) => o.n === p.n));
  useEffect(() => {
    if (live.length !== picks.length) onPicks(live);
  });
  const thinking = s?.status === 'running';
  // One mark per answer: on the first reply or steps after each message of yours.
  const opens = new Set<number>();
  let fresh = true;
  list.forEach((b, i) => {
    if (b.kind === 'you') fresh = true;
    else if (fresh && (b.kind === 'ai' || b.kind === 'steps')) {
      opens.add(i);
      fresh = false;
    }
  });
  const mark = <AgentMark provider={s?.ai.provider ?? 'claude'} />;
  // New lines keep the log scrolled to the bottom.
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines.length, thinking, error, s?.key]);
  return (
    <div ref={ref} className="term-log ag-log" aria-live="polite">
      {lines.length === 0 && !error && <div className="ag-empty">{empty}</div>}
      {list.map((b, i) => {
        switch (b.kind) {
          case 'you':
            return (
              <div key={i} className="ag-you">
                <div className="ag-you-row">
                  <Avatar name={ME} size={22} />
                  <div className="ag-bubble">
                    {b.text && <span>{b.text}</span>}
                    {b.files.length > 0 && (
                      <span className="ag-files">
                        {b.files.map((f) => <span key={f} className="ag-file"><Icon name="file" size={15} /><span className="ellipsis">{f}</span></span>)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          case 'ai':
            return (
              <div key={i} className="ag-ai">
                {opens.has(i) && mark}
                <Markdown text={b.text} />
              </div>
            );
          case 'steps':
            // The newest steps stay open while the agent works on them.
            return (
              <div key={i} className="ag-act">
                {opens.has(i) && mark}
                <details className="ag-steps" open={i === list.length - 1}>
                  <summary>
                    <span className="ag-steps-n">{tn(b.lines.length, "{n} step", "{n} steps")}</span>
                    <span className="ellipsis">{summary(b.lines)}</span>
                  </summary>
                  <div className="ag-steps-list">
                    {b.lines.map((l, j) => {
                      const [name, ...rest] = l.text.trim().split(' ');
                      return (
                        <div key={j} className="ag-step">
                          <span className="ag-step-name">{name}</span>
                          <span className="ag-step-detail" title={rest.join(' ')}>{rest.join(' ')}</span>
                        </div>
                      );
                    })}
                  </div>
                </details>
              </div>
            );
          case 'wait':
            // Only the latest wait matters; older ones are history.
            return i !== list.length - 1 ? null : (
              <div key={i} className="ag-wait">
                <span className="ag-wait-chip">{t("Your turn!")}</span>
                {qs.length > 0 && (
                  <div className="ag-sugg" role="group" aria-label={t("Suggestions")}>
                    <span className="ag-sugg-label">{t("Suggestions")}</span>
                    <Choices qs={qs} picks={picks} onPicks={onPicks} />
                  </div>
                )}
                {qs.length === 0 && actions}
              </div>
            );
          case 'err':
            return <div key={i} className="ag-err">✕ {b.text}</div>;
          case 'ok':
            return <div key={i} className="ag-note ag-ok">✓ {b.text}</div>;
          case 'files':
            // The demo's logs have no turn snapshots to diff.
            return null;
          default:
            return <div key={i} className="ag-note">{b.text}</div>;
        }
      })}
      {error && <div className="ag-err">✕ {error}</div>}
      {thinking && (
        <div className="ag-act" role="status" aria-label={t("Agent is thinking")}>
          {fresh && mark}
          <span className="ag-dots" aria-hidden="true"><i /><i /><i /></span>
        </div>
      )}
    </div>
  );
}

/** The prompt box: picked options ride above it and go first in the message; `onStop` swaps Send for Stop while the agent works. */
/** The prompt box, like AgentInput in src/components/AgentLog.tsx: the text on top, then the model and the action. Enter sends, Shift+Enter breaks the line. */
export function AgentInput({ id, value, onChange, picks, onPicks, onSend, onStop, placeholder, disabled, picker }: { id: string; value: string; onChange: (v: string) => void; picks: Pick[]; onPicks: (c: Pick[]) => void; onSend: (text: string) => void; onStop?: () => void; placeholder: string; disabled?: boolean; picker?: ReactNode }) {
  const ready = !disabled && !onStop && (!!value.trim() || picks.length > 0);
  const send = () => {
    if (!ready) return;
    onSend([picks.map(pickText).join('\n'), value.trim()].filter(Boolean).join('\n\n'));
    onPicks([]);
  };
  return (
    <form
      className="term-input"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {picks.length > 0 && (
        <div className="ag-attach">
          {picks.map((p) => (
            <span key={p.qi} className="ag-file ag-pick" title={p.q}>
              <span className="c-acc">{p.key ? `${p.key} · ${p.n}` : p.n}</span>
              <span className="ellipsis">{p.label}</span>
              <button type="button" className="ag-file-x" aria-label={t("Remove answer {n}", { n: p.n })} onClick={() => onPicks(picks.filter((x) => x !== p))}>
                <Icon name="close" size={10} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="term-input-row">
        <label htmlFor={id} className="sr-only">{t("Ask the agent")}</label>
        <textarea
          id={id}
          rows={1}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey) return;
            e.preventDefault();
            send();
          }}
          placeholder={placeholder}
        />
        <div className="term-tools">
          {picker}
          <span className="grow" />
          {onStop ? (
            <button type="button" className="btn btn-danger term-send" aria-label={t("Stop the agent")} title={t("Stop")} onClick={onStop}>
              <Icon name="stop" size={14} />
              {t("Stop")}
            </button>
          ) : (
            <button type="submit" className="btn btn-primary term-send" aria-label={t("Send")} title={t("Send · Shift+Enter for a new line")} disabled={!ready}>
              <Icon name="send" size={14} />
              {t("Send")}
            </button>
          )}
        </div>
      </div>
    </form>
  );
}

/** The close options inline under the agent's last reply, like CloseWorktreeModal in src/screens/Workspace.tsx. */
export function FinishCard({ s }: { s: Session }) {
  const { finish } = useDemo();
  const [then, setThen] = useState<'continue' | 'merge'>('merge');
  const [sw, setSw] = useState(true);
  const [discarding, setDiscarding] = useState(false);
  const branch = <span className="mono">{s.branch}</span>;
  return (
    <div className="ag-finish">
      <p style={{ margin: 0, lineHeight: 1.55 }}>
        {t("The agent will stop and the worktree folder will be deleted.")}
        <br />
        {then === 'merge'
          ? sw
            ? tx("The folder will be deleted once {branch} is merged, and you will switch to the branch it went into.", { branch })
            : tx("The folder will be deleted once {branch} is merged.", { branch })
          : sw
            ? tx("{branch} and its commits will stay, and you will switch to {branch}.", { branch })
            : tx("{branch} and its commits will stay.", { branch })}
      </p>
      <Seg grid label={t("Then")} value={then} onChange={setThen} options={[['continue', t("Continue on branch")], ['merge', t("Merge it")]]} />
      <label className="check">
        <input type="checkbox" checked={sw} onChange={() => setSw(!sw)} />
        <span>{then === 'merge' ? t("Switch to the branch it merges into") : tx("Switch to {branch}", { branch })}</span>
      </label>
      <div className="ag-finish-foot" style={{ flexDirection: 'column-reverse' }}>
        <button type="button" className="btn btn-md btn-danger" title={t("Delete the worktree, its uncommitted changes and the local {branch} branch", { branch: s.branch })} onClick={() => setDiscarding(true)}>{t("Cancel and Delete all")}</button>
        <button type="button" className="btn btn-md btn-primary" title={then === 'merge' ? undefined : t("Finish with the agent / worktree")} onClick={() => finish(s.key, then, sw)}>
          {then === 'merge' ? t("Finish and merge into {branch}", { branch: s.base }) : t("Finish & Continue on branch")}
        </button>
      </div>
      {discarding && <DiscardModal s={s} onClose={() => setDiscarding(false)} />}
    </div>
  );
}

/** DiscardWorktreeModal in src/screens/Workspace.tsx. */
export function DiscardModal({ s, onClose }: { s: Session; onClose: () => void }) {
  const { finish } = useDemo();
  return (
    <Modal
      title={t("Delete worktree and branch")}
      sub={<span className="mono">{s.branch}</span>}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-md" autoFocus onClick={onClose}>{t("Back")}</button>
          <button className="btn btn-md btn-danger" onClick={() => { finish(s.key, 'discard', false); onClose(); }}>{t("Cancel and Delete all")}</button>
        </>
      }
    >
      <p style={{ margin: 0, lineHeight: 1.55 }}>
        {tx("The agent stops and the worktree at {path} is deleted with its uncommitted changes, then the local branch {branch}, even unmerged. The branch on origin is kept.", { path: <span className="mono">{pathOf(s)}</span>, branch: <span className="mono">{s.branch}</span> })}
      </p>
    </Modal>
  );
}
