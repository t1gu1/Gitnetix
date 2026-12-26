import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Icon } from '../../../../src/components/Icon';
import { WorkLine, type LineStop } from '../../../../src/components/WorkLine';
import { plural } from '../../../../src/lib/format';
import { usePick } from '../../../../src/lib/pick';
import { mergeNext, openPrOf, PR_GROUPS, prColor, prGroup, prGroupLabel, prRing, prStep, prTone, prWords } from '../../../../src/lib/prStatus';
import { locale, t, tn, tx, when } from '../../lib/t';
import type { Branch } from '../HeroDemo';
import { titleOfTicket } from './Tickets';
import { Avatar, Busy, Choice, EmptyState, Markdown, Modal, PageHead, Seg, useDemo, useLater, WriteBox } from './ui';

/** src/screens/PullRequests.tsx on a made-up GitHub repo: merge, close, review, comment, react, resolve; checks finish as you watch. */

type View = 'conversation' | 'files';
type Who = 'mine' | 'review' | 'all';
type Shown = 'open' | 'closed';
type Vote = 'approve' | 'changes' | 'comment' | 'pending';
type Check = { name: string; status: 'pass' | 'fail' | 'run' | 'wait' };
type Reaction = { content: string; count: number; mine: boolean };
type Comment = { id: string; author: string; body: string; ago: string; reactions: Reaction[] };
type Thread = { id: string; path?: string; line?: number; snippet?: string[]; comments: Comment[]; resolvable: boolean; resolved: boolean; review?: Exclude<Vote, 'pending'> };
/** A changed file and its one hunk: lines starting with ' ', '+' or '-', the first new one numbered `start`. */
type PrFile = { path: string; s: 'A' | 'M' | 'D'; start: number; lines: string[] };
export type Pr = { number: number; title: string; body: string; author: string; mine?: boolean; review?: boolean; state: 'open' | 'draft' | 'merged' | 'closed'; head: string; base: string; ago: string; conflict?: boolean; checks: Check[]; reviewers: { login: string; vote: Vote }[]; threads: Thread[]; files: PrFile[] };
type Update = (f: (p: Pr) => Pr) => void;

const LOGIN = 'grace-hopper';
const HOST = 'GitHub';
const REPO = 'acme/acme-web';
const emojis = (): [string, string, string][] => [
  ['THUMBS_UP', '👍', t("Thumbs up")],
  ['THUMBS_DOWN', '👎', t("Thumbs down")],
  ['LAUGH', '😄', t("Laugh")],
  ['HOORAY', '🎉', t("Hooray")],
  ['HEART', '❤️', t("Heart")],
  ['ROCKET', '🚀', t("Rocket")],
];
const emojiOf = (content: string) => emojis().find((e) => e[0] === content)?.[1] ?? '';
const pass = (...names: string[]): Check[] => names.map((name) => ({ name, status: 'pass' }));
const say = (id: string, author: string, body: string, ago: string, reactions: Reaction[] = []): Comment => ({ id, author, body, ago, reactions });
const file = (path: string, start: number, lines: string[], s: PrFile['s'] = 'M'): PrFile => ({ path, s, start, lines });

/** The pull requests the page starts with. Their titles stay English, like commit subjects. */
const seed = (): Pr[] => [
  {
    number: 148, title: 'Branch tree: keyboard navigation', author: LOGIN, mine: true, state: 'open', head: 'feat/tree-keys', base: 'release/0.6.0', ago: '2 h ago',
    body: t("Arrow keys move through the branch tree, like a file list.\n\n- **↑ / ↓** move between rows, **← / →** fold and unfold child branches\n- **Enter** checks the branch out\n- Focus stays on the row after a checkout\n\nCloses WEB-189"),
    checks: [...pass('lint', 'typecheck'), { name: 'test (ubuntu-latest)', status: 'run' }, { name: 'test (windows-latest)', status: 'wait' }],
    reviewers: [{ login: 'ana-moreau', vote: 'approve' }, { login: 'jules-laurent', vote: 'pending' }],
    threads: [
      { id: 't1', review: 'approve', resolvable: false, resolved: false, comments: [say('c1', 'ana-moreau', t("Feels right with the arrows. One nit inline, approving anyway."), '1 h ago', [{ content: 'HOORAY', count: 1, mine: false }])] },
      {
        id: 't2', path: 'src/screens/BranchTree.tsx', line: 217, resolvable: true, resolved: false,
        snippet: ['     case "ArrowDown":', '+      focusRow(rows[i + 1]);', '+      break;', '+    case "Home":'],
        comments: [say('c2', 'ana-moreau', t("Could `Home` and `End` jump to the trunk and to the last release?"), '1 h ago', [{ content: 'THUMBS_UP', count: 2, mine: false }])],
      },
    ],
    files: [
      file('src/screens/BranchTree.tsx', 210, ['   switch (e.key) {', '     case "ArrowUp":', '-      focusRow(rows[i - 1]);', '+      focusRow(rows[Math.max(i - 1, 0)]);', '       break;', '     case "ArrowDown":', '+      focusRow(rows[i + 1]);', '+      break;', '+    case "Home":', '+      focusRow(rows[0]);', '       break;', '   }']),
      file('src/lib/keys.ts', 1, ['+export const NAV_KEYS = ["ArrowUp", "ArrowDown", "Home", "End"];', '+', '+export const isNav = (k: string) => NAV_KEYS.includes(k);'], 'A'),
      file('src/styles/app.css', 2250, [' .tree-row:focus-visible {', '+  outline-offset: -2px;', ' }']),
    ],
  },
  {
    number: 144, title: 'Diff view: theme tokens for added and removed lines', author: LOGIN, mine: true, state: 'draft', head: 'feat/diff-tokens', base: 'release/0.6.0', ago: 'yesterday',
    body: t("Moves the diff colors to theme tokens, so every theme paints its own added and removed lines.\n\nStill to do: the light themes."),
    checks: pass('lint', 'typecheck', 'test (ubuntu-latest)'), reviewers: [], threads: [],
    files: [
      file('src/styles/app.css', 120, [' :root {', '-  --diff-add: #1f3b2a;', '-  --diff-del: #3b1f22;', '+  --diff-add: var(--add-bg);', '+  --diff-del: var(--del-bg);', ' }']),
      file('src/lib/themes.ts', 48, ['   add: mix(fg, green, 0.2),', '+  addBg: mix(bg, green, 0.12),', '+  delBg: mix(bg, red, 0.12),']),
    ],
  },
  {
    number: 147, title: 'Prune branches deleted on origin', author: 'jules-laurent', review: true, state: 'open', head: 'fix/stale-remote', base: 'release/0.6.0', ago: '35 min ago',
    body: t("Branches deleted on origin stayed in the tree until a full refresh.\n\n- The background fetch passes `--prune`\n- The branch cache drops refs that left origin\n\nFixes WEB-218"),
    checks: [...pass('lint', 'typecheck'), { name: 'test (ubuntu-latest)', status: 'fail' }],
    reviewers: [{ login: LOGIN, vote: 'pending' }, { login: 'riya-kapoor', vote: 'comment' }],
    threads: [
      {
        id: 't3', path: 'crates/core/src/git.rs', line: 87, resolvable: true, resolved: false,
        snippet: ['-    self.run(&["fetch", "origin"]).await?;', '+    self.run(&["fetch", "--prune", "origin"]).await?;'],
        comments: [
          say('c3', 'riya-kapoor', t("Does `--prune` drop tags too? Some people still check out old tags."), '30 min ago'),
          say('c4', 'jules-laurent', t("Only branches: tags need `--prune-tags`. Adding a test for it."), '22 min ago', [{ content: 'THUMBS_UP', count: 1, mine: false }]),
        ],
      },
    ],
    files: [
      file('crates/core/src/git.rs', 86, ['     pub async fn fetch(&self) -> Result<()> {', '-        self.run(&["fetch", "origin"]).await?;', '+        self.run(&["fetch", "--prune", "origin"]).await?;', '+        self.refs.retain(|r| !r.gone);', '         Ok(())', '     }']),
      file('crates/core/tests/fetch.rs', 1, ['+#[tokio::test]', '+async fn prune_drops_gone_branches() {', '+    let repo = Fixture::with_remote().await;', '+    repo.delete_on_origin("old").await;', '+    repo.fetch().await.unwrap();', '+    assert!(!repo.has_branch("origin/old"));', '+}'], 'A'),
    ],
  },
  {
    number: 151, title: 'Agent pane: stream steps as they happen', author: 'riya-kapoor', review: true, state: 'open', conflict: true, head: 'feat/agent-pane', base: 'main', ago: '3 h ago',
    body: t("Steps show up in the agent pane while the agent works, instead of all at once at the end.\n\n- Steps stream over the event channel\n- The newest group stays open\n\nCloses WEB-221"),
    checks: pass('lint', 'typecheck', 'test (ubuntu-latest)'),
    reviewers: [{ login: LOGIN, vote: 'pending' }],
    threads: [{ id: 't4', resolvable: false, resolved: false, comments: [say('c5', 'riya-kapoor', t("Grace, this one touches the terminal too. Could you have a look?"), '3 h ago')] }],
    files: [
      file('src/components/AgentLog.tsx', 60, ['   const steps = useSteps(session);', '-  return <Steps list={steps} />;', '+  return <Steps list={steps} open={steps.length - 1} live />;']),
      file('src/api/events.ts', 14, ['   switch (e.kind) {', '+    case "step":', '+      return push(e.session, e.step);']),
    ],
  },
  { number: 141, title: 'Release 0.5.2', author: 'ana-moreau', state: 'merged', head: 'release/0.5.2', base: 'main', ago: '6 days ago', body: t("Hotfix release: worktrees in folders with spaces open again on Windows."), checks: pass('lint', 'test (ubuntu-latest)'), reviewers: [{ login: LOGIN, vote: 'approve' }], threads: [], files: [file('CHANGELOG.md', 1, [' # Changelog', ' ', '+## 0.5.2', '+', '+- Worktrees in folders with spaces open again on Windows.'])] },
  { number: 139, title: 'Squash merge detection', author: LOGIN, mine: true, state: 'merged', head: 'feat/squash-detect', base: 'release/0.5.0', ago: '3 weeks ago', body: t("Branches whose ticket key shows up in a later squash commit count as merged."), checks: pass('lint', 'test (ubuntu-latest)'), reviewers: [{ login: 'ana-moreau', vote: 'approve' }], threads: [], files: [file('src/lib/merged.ts', 30, ['   if (b.mergedInto) return true;', '+  if (squashed(b.ticket, log)) return true;', '   return false;'])] },
  { number: 137, title: 'Experiment: commit graph view', author: LOGIN, mine: true, state: 'closed', head: 'poc/graph', base: 'main', ago: 'Sep 12, 2026', body: t("A classic commit graph next to the tree, to compare. Closed: the tree reads better."), checks: [], reviewers: [], threads: [], files: [file('src/screens/Graph.tsx', 1, ['+export function Graph() {', '+  return <canvas className="graph" />;', '+}'], 'A')] },
];

const COMMITS_SHOWN = 6;
/** The code a new pull request shows for the selected branch's files (the path pulse of feat/branch-tree); others get a line saying what changed. */
const HUNKS: Record<string, PrFile> = Object.fromEntries([
  file('src/screens/BranchTree.tsx', 88, [' export function BranchTree({ o, selected }: Props) {', '   const rows = useRows(o);', '+  const path = usePath(rows, o.currentBranch);', '+  const pulse = usePulse(path);', '   return (', '     <Tree rows={rows} selected={selected}>', '+      <PathLine d={path} pulse={pulse} />', '     </Tree>']),
  file('src/lib/path.ts', 1, ['+/** The rows from the trunk down to `branch`, as an SVG path through their dots. */', '+export function usePath(rows: Row[], branch: string) {', '+  const chain = lineage(rows, branch);', '+  return chain.map((r, i) => `${i ? "L" : "M"}${r.x} ${r.y}`).join("");', '+}'], 'A'),
  file('src/styles/app.css', 2310, [' .tree-path {', '+  stroke-dasharray: 2 4;', '+  animation: path-run 1.6s linear infinite;', ' }']),
].map((f) => [f.path, f]));

/** Where `p` stands and the words for it, by the app's own rules: the demo's have the shape of its list and of its details. */
export const stepOf = (p: Pr) => prStep(p as never, p as never);
export const wordsOf = (p: Pr) => prWords(p as never, stepOf(p), p as never);
/** Branch `head`'s open pull request. */
export const openOf = (items: Pr[], head: string) => openPrOf(items as never, head) as unknown as Pr | undefined;
/** It and its status dot, for the branch map. */
export function prDotOf(items: Pr[], head: string) {
  const p = openOf(items, head);
  return p && { number: p.number, tone: prTone(p as never, p as never) };
}

const isOpen = (p: Pr) => p.state === 'open' || p.state === 'draft';
const asksMe = (p: Pr) => p.state === 'open' && !!p.review;
const listed = (p: Pr, who: Who, shown: Shown) => (who === 'review' ? !!p.review && isOpen(p) : (who === 'all' || !!p.mine) && isOpen(p) === (shown === 'open'));
const pending = (p: Pr) => p.checks.some((c) => c.status === 'run' || c.status === 'wait');
const left = (p: Pr) => p.threads.filter((x) => x.resolvable && !x.resolved);
/** A title from the branch name: feat/tree-keys → Tree keys. */
const titleOf = (branch: string) => branch.replace(/^\w+\//, '').replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** The demo's pull requests. HeroDemo holds them: the map's dots and a ticket's line follow what happens on their page. */
export function usePrs() {
  const later = useLater();
  const [items, setItems] = useState(seed);
  const [opening, setOpening] = useState<{ number: number; from: string; to: string }>();
  return {
    items,
    /** The one being opened, a row of the list until its host has it. */
    opening,
    update: (n: number, f: (p: Pr) => Pr) => setItems((ps) => ps.map((p) => (p.number === n ? f(p) : p))),
    /** CI moves on: running checks pass, waiting ones start. */
    tick: () => setItems((ps) => (ps.some(pending) ? ps.map((p) => ({ ...p, checks: p.checks.map((c) => ({ ...c, status: c.status === 'run' ? 'pass' : c.status === 'wait' ? 'run' : c.status })) })) : ps)),
    /** Opens one from `b` into `to`, and says its number. `done` hears once its host has it. */
    open: (b: Branch, to: string, done: () => void) => {
      const number = Math.max(...items.map((p) => p.number)) + 1;
      const ours = b.name === 'feat/branch-tree';
      setOpening({ number, from: b.name, to });
      later(1500, () => {
        setItems((ps) => [
          {
            number, author: LOGIN, mine: true, state: 'open', head: b.name, base: to, ago: 'just now', reviewers: [], threads: [],
            title: ours ? 'Animate the path to the checked-out branch' : titleOf(b.name),
            body: ours
              ? t("A light runs along the branch path, from `main` to the branch you have checked out.\n\n- Restarts when you switch branch\n- Stays still when the system asks for reduced motion\n\nCloses WEB-212")
              : tn(b.ahead, "{title}, as described in its commits.\n\n- {n} commit on top of {base}", "{title}, as described in its commits.\n\n- {n} commits on top of {base}", { title: titleOf(b.name), base: to }),
            checks: [{ name: 'lint', status: 'run' }, { name: 'typecheck', status: 'wait' }, { name: 'test (ubuntu-latest)', status: 'wait' }],
            files: b.files.map((f) => (ours && HUNKS[f.path]) || file(f.path, 1, [` // ${f.path.slice(f.path.lastIndexOf('/') + 1)}`, `+// ${plural(f.add, 'line')} added on ${b.name}`], f.s === 'A' ? 'A' : f.s === 'D' ? 'D' : 'M')),
          },
          ...ps,
        ]);
        setOpening(undefined);
        done();
      });
      return number;
    },
  };
}
export type Prs = ReturnType<typeof usePrs>;

/** What "Rewrite with AI" makes of a description: the Standard PR template's sections. */
function rewrite(body: string) {
  const lines = body.split('\n').filter((l) => l.trim());
  const points = lines.filter((l) => l.startsWith('- '));
  const ref = lines.find((l) => /^(Closes|Fixes) /.test(l));
  return [`## ${t("Summary")}`, lines.find((l) => !l.startsWith('- ') && l !== ref) ?? '', ...(points.length ? ['', `## ${t("Changes")}`, ...points] : []), '', `## ${t("Testing")}`, `- ${t("Unit tests pass")}`, `- ${t("Tried by hand on macOS and Linux")}`, ...(ref ? ['', ref] : [])].join('\n');
}
/** "Improve": a capital, a full stop, and in English "I" for "i". */
const tidy = (s: string) => {
  const out = s.trim().replace(/^./, (c) => c.toUpperCase()).replace(/[^.!?。！？]$/u, (c) => c + (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(c) ? '。' : '.'));
  return locale() === 'en' ? out.replace(/\bi\b/g, 'I') : out;
};
const nums = (f: PrFile) => [f.lines.filter((l) => l[0] === '+').length, f.lines.filter((l) => l[0] === '-').length];
/** Branches to pick as a base or head: every one but `not` (branchOptions in the app). */
const branchOptions = (branches: Record<string, { name: string; merged?: boolean }>, not: string | null) =>
  Object.values(branches).filter((b) => b.name !== not && !b.merged).map((b) => ({ value: b.name, label: b.name }));

export default function PullRequests() {
  const { flash, sel: branch, branches, prPick, prs, newPr } = useDemo();
  const later = useLater();
  const [who, setWho] = useState<Who>('mine');
  const [state, setState] = useState<Shown>('open');
  const [group, setGroup] = useState<'status' | 'person'>('status');
  const [search, setSearch] = useState('');
  // On the phone: the list, or the picked pull request in its place.
  const [pane, setPane] = useState<'list' | 'detail'>(prPick ? 'detail' : 'list');
  const [asking, setAsking] = useState(false);
  const [syncing, setSyncing] = useState(false);
  useEffect(() => {
    const id = setInterval(prs.tick, 5000);
    return () => clearInterval(id);
  }, []);
  const { items: all, opening } = prs;
  const term = search.trim().toLowerCase();
  const items = all.filter((p) => !term || `#${p.number} ${p.title} ${p.head} ${p.author}`.toLowerCase().includes(term));
  const list = items.filter((p) => listed(p, who, state));
  const groupOf = (p: Pr) => prGroup(p as never, stepOf(p));
  const by = who === 'mine' ? 'status' : group;
  const people = [...new Set(list.map((p) => p.author))].sort((a, b) => a.localeCompare(b));
  const rows = by === 'person' ? [...list].sort((a, b) => PR_GROUPS.indexOf(groupOf(a)) - PR_GROUPS.indexOf(groupOf(b))) : list;
  const grouped = (by === 'person' ? people.map((n) => ({ id: n, label: n })) : PR_GROUPS.map((g) => ({ id: g as string, label: prGroupLabel(g) })))
    .map((g) => {
      const items = rows.filter((p) => (by === 'person' ? p.author : groupOf(p)) === g.id);
      const subs = who === 'mine' || by === 'person' ? [{ who: '', items }] : people.map((n) => ({ who: n, items: items.filter((p) => p.author === n) })).filter((s) => s.items.length);
      return { ...g, items, subs };
    })
    .filter((g) => g.items.length);
  const first = grouped[0]?.subs[0]?.items[0]?.number;
  const at = usePick({ key: `${who}/${state}`, first: first ? String(first) : undefined, listed: (n) => list.some((p) => p.number === +n), there: (n) => all.some((p) => p.number === +n) }, prPick && String(prPick.n));
  const current = all.find((p) => p.number === Number(at.id));
  const open = (n: number) => {
    at.pick(String(n));
    setPane('detail');
  };
  // One picked on the branch map or from a ticket, or just asked for here.
  useEffect(() => {
    if (prPick) open(prPick.n);
  }, [prPick]);
  const routes = new Set(list.map((p) => p.base)).size > 1;
  const work = branches[branch]?.role === 'branch' && branches[branch].ahead > 0 && !openOf(all, branch);

  return (
    <>
      <PageHead
        title={t("Pull requests")}
        sub={`acme-web · ${HOST} ${REPO}`}
        onBack={pane === 'detail' ? () => setPane('list') : undefined}
        right={
          pane === 'list' && (
            <button className="btn btn-ghost btn-icon" aria-label={t("New pull request")} aria-disabled={!!opening || undefined} onClick={() => !opening && setAsking(true)}>
              <Busy on={!!opening}><Icon name="plus" size={16} /></Busy>
            </button>
          )
        }
      />
      {/* The branch map's toolbar: the title, the filters, then search, sync and the new pull request. On a phone the detail pane goes without it. */}
      <div className="map-bar pr-bar" data-detail={pane === 'detail' || undefined}>
        <h2 className="map-title hide-narrow">{t("Pull requests")}</h2>
        <span className="pr-where pr-repo-name mono hide-narrow"><span className="ellipsis">{HOST}</span> <span className="ellipsis">· {REPO}</span></span>
        <Seg<Who>
          label={t("Whose pull requests")}
          value={who}
          onChange={setWho}
          options={(['mine', 'review', 'all'] as Who[]).map((w) => [w, <>{w === 'mine' ? t("prs|Mine") : w === 'review' ? t("To review") : t("prs|Everyone")} <span className="faint">{items.filter((p) => listed(p, w, state)).length}</span></>])}
        />
        {who !== 'review' && <Seg<Shown> label={t("State")} value={state} onChange={setState} options={[['open', t("prs|Open")], ['closed', t("prs|Closed")]]} />}
        {who !== 'mine' && (
          <Choice className="select menu-select tk-group" label={t("Group by")} value={by} onChange={(v) => setGroup(v as typeof group)} options={[{ value: 'status', label: t("By status") }, { value: 'person', label: t("By person") }]} />
        )}
        <div className="bar-end">
          <div className="pr-search">
            <Icon name="search" size={13} className="faint" />
            <label htmlFor="pr-q" className="sr-only">{t("Search pull requests")}</label>
            <input id="pr-q" className="input" placeholder={t("Number, title, branch or author")} value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <button className="btn btn-sm btn-icon" aria-label={t("Sync now")} title={t("Sync now")} onClick={() => { setSyncing(true); later(700, () => { setSyncing(false); flash(t("Synced with {host}", { host: HOST })); }); }}>
            <Busy on={syncing}><Icon name="refresh" size={14} /></Busy>
          </button>
          <button className="btn btn-sm pr-new-btn hide-narrow" aria-label={t("New pull request")} aria-disabled={!!opening || undefined} title={opening ? undefined : t("Pick its branches; AI writes its title and description")} onClick={() => !opening && setAsking(true)}>
            <Busy on={!!opening}><Icon name="plus" size={12} /></Busy>
            <span>{opening ? t("Opening pull request…") : t("New pull request")}</span>
            {!opening && work && <span className="pr-new-from mono ellipsis">{branch}</span>}
          </button>
        </div>
      </div>
      {asking && <NewPrModal start={branch} prs={all} onClose={() => setAsking(false)} onShow={(n) => { setAsking(false); open(n); }} onCreate={(from, to) => { setAsking(false); newPr(from, to); }} />}
      <div className="body split">
        <section aria-label={t("Pull request list")} className="master" style={{ '--master-w': '400px' } as CSSProperties} data-pane data-active={pane === 'list'}>
          <div className="scroll pr-list">
            {opening && (
              <div>
                <div className="group-head">
                  <span>{t("pr|Opening")}</span>
                  <span className="mono">1</span>
                </div>
                <button className="item-btn pr-row" aria-pressed={at.id === String(opening.number)} onClick={() => open(opening.number)}>
                  <span className="spinner" aria-hidden="true" />
                  <span className="pr-row-line"><span className="pr-row-title">{t("Opening pull request…")}</span></span>
                  <span className="pr-row-line"><span className="mono pr-row-meta"><span className="ellipsis">{opening.from}<Into base={opening.to} /></span></span></span>
                </button>
              </div>
            )}
            {!list.length && !opening && (
              <div className="tk-none">
                <strong>{term ? t("No pull requests match “{search}”.", { search: search.trim() }) : nothing(who, state)}</strong>
                <div className="row wrap">
                  {term && <button className="btn btn-sm" onClick={() => setSearch('')}>{t("Clear search")}</button>}
                  {who !== 'all' && items.some((p) => listed(p, 'all', state)) && <button className="btn btn-sm" onClick={() => setWho('all')}>{t("Show everyone's pull requests")}</button>}
                </div>
              </div>
            )}
            {grouped.map((g) => (
              <div key={g.id}>
                <div className="group-head" data-who={by === 'person' || undefined}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {by === 'person' && <Avatar name={g.id} size={18} decorative />}
                    {g.label}
                  </span>
                  <span className="mono">{g.items.length}</span>
                </div>
                {g.subs.map((s) => (
                  <Fragment key={s.who}>
                    {s.who && (
                      <div className="pr-who-head">
                        <Avatar name={s.who} size={18} decorative />
                        <span className="ellipsis">{s.who}</span>
                        <span className="mono">{s.items.length}</span>
                      </div>
                    )}
                    {s.items.map((p) => <PrRow key={p.number} p={p} who={who} grouped={by === 'status'} route={routes} active={p.number === current?.number} onPick={() => open(p.number)} />)}
                  </Fragment>
                ))}
              </div>
            ))}
          </div>
        </section>
        <main className="detail tk-detail" data-pane data-active={pane === 'detail'}>
          {opening && at.id === String(opening.number) ? (
            <EmptyState busy icon="pr" title={t("Opening pull request")}>
              <span className="mono">{opening.from} → {opening.to}</span>
              <br />
              {t("Gitnetix pushes the branch, then AI writes the title and description from its commits. It shows here once {host} has it.", { host: HOST })}
            </EmptyState>
          ) : (
            current && <Detail key={current.number} p={current} set={(f) => prs.update(current.number, f)} later={later} />
          )}
        </main>
      </div>
    </>
  );
}

/** What the list says with nothing in it, before any search. */
const nothing = (who: Who, state: Shown) =>
  who === 'review'
    ? t("No review is waiting for you.")
    : who === 'mine'
      ? state === 'open' ? t("You have no open pull requests.") : t("You have no closed pull requests.")
      : state === 'open' ? t("No open pull requests.") : t("No closed pull requests.");

/** The branch a pull request goes to, after the one it comes from. */
const Into = ({ base }: { base: string }) => <> <span className="pr-arrow">→</span> {base}</>;

/** A row of the list: where it stands as a ring, its title and age, then its number and branch (with `route`, the one it goes to) and
 *  what it waits for, left out when the filter or the group's heading (`grouped` by status) says it already. */
function PrRow({ p, who, grouped, route, active, onPick }: { p: Pr; who: Who; grouped: boolean; route: boolean; active: boolean; onPick: () => void }) {
  const step = stepOf(p);
  const ask = who !== 'review' && asksMe(p);
  const quiet = !ask && ((who === 'review' && step === 'review') || (grouped && (step === 'ready' || step === 'draft' || step === 'merged' || step === 'closed')));
  return (
    <button className="item-btn pr-row" aria-pressed={active} onClick={onPick}>
      <span className="tk-ring" data-status={prRing(step)} title={wordsOf(p)} aria-hidden="true" />
      <span className="pr-row-line">
        <span className="pr-row-title">{p.title}</span>
        <span className="pr-row-age">{when(p.ago)}</span>
      </span>
      <span className="pr-row-line">
        <span className="mono pr-row-meta">
          <span>#{p.number}</span>
          <span className="ellipsis">{p.head}{route && <Into base={p.base} />}</span>
        </span>
        <span className={quiet ? 'sr-only' : `pr-row-say ${ask ? 'c-current' : (prColor(step) ?? '')}`}>{ask ? t("Waits for your review") : wordsOf(p)}</span>
      </span>
    </button>
  );
}

/** A new pull request: the branch it comes from (the selected one) and the one it merges into (its parent), each one to
 *  change. Under them, the commits it would bring, or why it can't open. */
function NewPrModal({ start, prs, onClose, onShow, onCreate }: { start: string; prs: Pr[]; onClose: () => void; onShow: (n: number) => void; onCreate: (from: string, to: string) => void }) {
  const { branches, logOf } = useDemo();
  const [from, setFrom] = useState(start);
  // Null: the From branch's parent, following it when From changes.
  const [picked, setPicked] = useState<string | null>(null);
  const b = branches[from];
  const to = picked ?? b?.base ?? 'main';
  const self = to === from;
  const already = openOf(prs, from);
  const list = b ? logOf(b).slice(0, b.ahead).map((c): [string, string, string] => [c.sha, c.subject, c.when]) : [];
  const blocked = self
    ? t("{branch} can't merge into itself: pick another branch to merge into.", { branch: from })
    : b?.push && b.ahead - b.push <= 0 && to === b.base
      ? t("Push commits to {branch} before opening a pull request.", { branch: from })
      : !b?.ahead
        ? t("{branch} has no commits that {base} doesn't have.", { branch: from, base: to })
        : undefined;
  return (
    <Modal
      title={t("New pull request")}
      sub={t("AI writes its title and description from the changes.")}
      onClose={onClose}
      width={580}
      footer={
        <>
          <button className="btn btn-md btn-primary" disabled={!!already || !!blocked} onClick={() => onCreate(from, to)}>
            <Icon name="sparkle" size={13} />
            {t("Open pull request")}
          </button>
        </>
      }
    >
      <div className="pr-new">
        <div className="pr-from-to">
          <div className="field">
            <label htmlFor="pr-from">{t("pr|From")}</label>
            <Choice id="pr-from" className="select menu-select mono" label={t("pr|From")} value={from} options={branchOptions(branches, null)} onChange={(v) => { setFrom(v); setPicked(null); }} />
          </div>
          <span className="pr-arrow" aria-hidden="true">→</span>
          <div className="field">
            <label htmlFor="pr-to">{t("pr|To")}</label>
            <Choice id="pr-to" className="select menu-select mono" label={t("pr|To")} value={to} options={branchOptions(branches, from)} onChange={setPicked} />
          </div>
        </div>
        {already ? (
          <div className="pr-already">
            <span>{tx("#{number} is already open from {branch} into {base}. Commits you push to it show there.", { number: already.number, branch: <span className="mono">{from}</span>, base: <span className="mono">{already.base}</span> })}</span>
            <button className="btn btn-sm" onClick={() => onShow(already.number)}>{t("Show #{number}", { number: already.number })}</button>
          </div>
        ) : blocked ? (
          <div className="err-box warn">{blocked}</div>
        ) : (
          <div className="pr-preview">
            <div className="pr-preview-head">
              <span className="label">{tn(b.ahead, "{n} commit", "{n} commits")}</span>
            </div>
            {list.slice(0, COMMITS_SHOWN).map(([sha, subject, at]) => (
              <div key={sha} className="pr-preview-row">
                <span className="mono faint">{sha}</span>
                <span className="ellipsis">{subject}</span>
                <span className="mono faint">{when(at)}</span>
              </div>
            ))}
            {b.ahead > COMMITS_SHOWN && <span className="pr-preview-more">{tn(b.ahead - COMMITS_SHOWN, "and {n} more commit", "and {n} more commits")}</span>}
          </div>
        )}
      </div>
    </Modal>
  );
}

/** The pull request as a page, laid out like a ticket's: what it is, where it stands and what comes next, then its conversation with
 *  its way to its base beside it, or its files. */
function Detail({ p, set, later }: { p: Pr; set: Update; later: ReturnType<typeof useLater> }) {
  const { flash, openBranch, branches } = useDemo();
  const [edit, setEdit] = useState<{ title: string; body: string }>();
  const [reviewing, setReviewing] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [deleteBranch, setDeleteBranch] = useState(false);
  const [early, setEarly] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const [rewriteIt, setRewriteIt] = useState(true);
  const [filter, setFilter] = useState<'all' | 'open'>('all');
  const [view, setView] = useState<View>('conversation');
  // A conversation to see in the code: the files view opens on its file and line.
  const [focus, setFocus] = useState<Thread | null>(null);
  const [busy, setBusy] = useState<'merge' | 'gen' | 'move' | 'ready'>();
  const open = isOpen(p);
  const step = stepOf(p);
  const asked = asksMe(p);
  const unresolved = left(p);
  const only = filter === 'open' && unresolved.length > 0;
  const setThread = (id: string, f: (t: Thread) => Thread) => set((x) => ({ ...x, threads: x.threads.map((t) => (t.id === id ? f(t) : t)) }));
  const show = (v: View, to: Thread | null = null) => {
    setView(v);
    setFocus(to);
  };
  const startEdit = () => {
    show('conversation');
    setEdit((e) => e ?? { title: p.title, body: p.body });
  };
  const write = () => {
    setBusy('gen');
    later(1300, () => {
      setBusy(undefined);
      setEdit((e) => e && { title: p.title.replace(/^.*?: /, '').replace(/^./, (c) => c.toUpperCase()), body: rewrite(p.body) });
    });
  };
  const become = (what: 'merge' | 'ready', state: Pr['state'], said: string) => {
    setBusy(what);
    later(900, () => {
      setBusy(undefined);
      set((x) => ({ ...x, state, ago: 'just now' }));
      flash(said);
    });
  };

  const mergeNow = () => become('merge', 'merged', t("Merged #{number}", { number: p.number }));

  // One thing to do next, the page's loud button unless the user's own review is what it waits for, or is being written.
  const loud = (on: boolean) => `btn btn-sm${on && !reviewing ? ' btn-primary' : ''}`;
  const next =
    step === 'conflict' ? (
      <button className={loud(!asked)} onClick={() => openBranch(p.head)}>
        <Icon name="sparkle" size={12} />
        {t("Resolve conflicts with AI")}
      </button>
    ) : p.state === 'draft' ? (
      <button className={loud(!asked && step === 'draft')} disabled={busy === 'ready'} onClick={() => become('ready', 'open', t("#{number} is ready for review", { number: p.number }))}>
        <Busy on={busy === 'ready'}>{null}</Busy>
        {t("Ready for review")}
      </button>
    ) : open ? (
      <button
        className={loud(!asked && mergeNext(p as never, step))}
        disabled={busy === 'merge'}
        onClick={() => (pending(p) ? setEarly(true) : mergeNow())}
      >
        {busy === 'merge' && <span className="spinner" />}
        {busy === 'merge' ? t("Merging into {branch}…", { branch: p.base }) : t("Merge into {branch}", { branch: p.base })}
      </button>
    ) : p.state === 'closed' ? (
      <button className="btn btn-sm" onClick={() => { set((x) => ({ ...x, state: 'open' })); flash(t("Reopened #{number}", { number: p.number })); }}>{t("Reopen")}</button>
    ) : null;

  return (
    <div className="tk-page pr-page" data-files={view === 'files' || undefined}>
      <div className="tk-read">
        <div className="tk-col">
          <header className="tk-head">
            <div className="tk-head-top">
              <span className="mono tk-key">#{p.number}</span>
              <span className="pr-by">
                <span>
                  <Avatar name={p.author} size={18} decorative />
                  <span className="ellipsis">{p.mine ? t("You") : p.author}</span>
                </span>
                <span className="faint">{t("updated {ago}", { ago: when(p.ago) })}</span>
              </span>
              <div className="tk-open">
                {open && (
                  <button className="btn btn-sm" aria-label={t("Edit title and description")} title={t("Edit title and description")} disabled={!!edit} onClick={startEdit}>
                    <Icon name="edit" size={12} />
                    <span>{t("Edit")}</span>
                  </button>
                )}
                <button className="btn btn-sm" aria-label={t("Open on {host}", { host: HOST })} onClick={() => flash(t("Opens #{number} on {host}", { number: p.number, host: HOST }))}>
                  <Icon name="external" size={12} />
                  <span>{t("Open on {host}", { host: HOST })}</span>
                </button>
                {open && (
                  <button className="btn btn-sm btn-icon btn-danger" aria-label={t("Close pull request")} title={t("Close pull request")} onClick={() => setConfirmClose(true)}>
                    <Icon name="prClosed" size={14} />
                  </button>
                )}
              </div>
            </div>
            <h1>{p.title}</h1>
            <div className="pr-status">
              <span className="pr-say">
                <span className="tk-ring" data-status={prRing(step)} aria-hidden="true" />
                <span className={asked ? undefined : prColor(step)}>{asked ? t("Waits for your review") : wordsOf(p)}</span>
              </span>
              <span className="pr-acts">
                {open && <button className={loud(asked)} aria-expanded={reviewing} onClick={() => setReviewing(!reviewing)}>{t("Review")}</button>}
                {next}
              </span>
            </div>
            {reviewing && open && <ReviewForm p={p} set={set} onDone={() => setReviewing(false)} />}
          </header>

          {early && (
            <Modal
              title={t("Merge before the checks are done?")}
              onClose={() => setEarly(false)}
              footer={
                <>
                  <button className="btn btn-md" autoFocus onClick={() => setEarly(false)}>{t("Back")}</button>
                  <button className="btn btn-md btn-primary" onClick={() => { setEarly(false); mergeNow(); }}>{t("Merge anyway")}</button>
                </>
              }
            >
              <p style={{ margin: 0, lineHeight: 1.55 }}>
                {tn(p.checks.filter((c) => c.status === 'run' || c.status === 'wait').length, "{n} check is not done yet. {host} refuses the merge if that check is required.", "{n} checks are not done yet. {host} refuses the merge if one of them is required.", { host: HOST })}
              </p>
            </Modal>
          )}

          {confirmClose && (
            <Modal
              title={t("Close #{number}?", { number: p.number })}
              onClose={() => setConfirmClose(false)}
              footer={
                <>
                  <button className="btn btn-md" autoFocus onClick={() => setConfirmClose(false)}>{t("Back")}</button>
                  <button className="btn btn-md btn-danger" onClick={() => { set((x) => ({ ...x, state: 'closed' })); setConfirmClose(false); flash(t("Closed #{number}", { number: p.number })); }}>
                    {deleteBranch ? t("Close and delete branch") : t("Close without merging")}
                  </button>
                </>
              }
            >
              <p style={{ margin: 0, lineHeight: 1.55 }}>
                {deleteBranch
                  ? tx("Abandons the pull request on {host} and deletes {branch} here and on origin, with its worktree. You can undo the deletion for 30 days.", { host: HOST, branch: <span className="mono">{p.head}</span> })
                  : tx("Abandons the pull request on {host}. The branch {branch} and its commits stay, and you can reopen it later.", { host: HOST, branch: <span className="mono">{p.head}</span> })}
              </p>
              <label className="check" style={{ marginTop: 12 }}>
                <input type="checkbox" checked={deleteBranch} onChange={() => setDeleteBranch(!deleteBranch)} />
                <span>{tx("Also delete {branch}, locally and on origin", { branch: <span className="mono">{p.head}</span> })}</span>
              </label>
            </Modal>
          )}

          {target && (
            <Modal
              title={t("Change #{number}'s target to {branch}?", { number: p.number, branch: target })}
              sub={tx("From {base} to {branch} on {host}.", { base: <span className="mono">{p.base}</span>, branch: <span className="mono">{target}</span>, host: HOST })}
              onClose={() => setTarget(null)}
              width={480}
              footer={
                <button
                  className="btn btn-md btn-primary"
                  disabled={busy === 'move'}
                  onClick={() => {
                    setBusy('move');
                    later(700, () => {
                      setBusy(undefined);
                      set((x) => ({ ...x, base: target }));
                      flash(t("#{number} now merges into {branch}", { number: p.number, branch: target }));
                      setTarget(null);
                      // Rewritten into the editor: saved only once looked at.
                      if (rewriteIt) {
                        startEdit();
                        write();
                      }
                    });
                  }}
                >
                  {busy === 'move' && <span className="spinner" />}
                  {t("Change target")}
                </button>
              }
            >
              <label className="check pr-rewrite">
                <input type="checkbox" checked={rewriteIt} onChange={() => setRewriteIt(!rewriteIt)} />
                <span>
                  {t("Rewrite the title and description with AI")}
                  <small>{t("They were written from the changes against {base}. You see the new ones before they are saved.", { base: p.base })}</small>
                </span>
              </label>
            </Modal>
          )}

          <div className="pr-tabs" role="tablist" aria-label={t("Show")}>
            {(['conversation', 'files'] as View[]).map((v) => (
              <button key={v} role="tab" aria-selected={view === v} onClick={() => show(v)}>
                {v === 'files' ? t("Files changed") : t("Conversation")}
                <span className="faint mono">{v === 'files' ? p.files.length : p.threads.length}</span>
              </button>
            ))}
          </div>

          {view === 'files' ? (
            <PrFiles key={focus?.id} p={p} focus={focus} setThread={setThread} />
          ) : (
            <div className="tk-body">
              <section className="section tk-desc">
                <h2 className="sr-only">{t("Description")}</h2>
                {edit ? (
                  <div className="pr-edit" aria-busy={busy === 'gen' || undefined}>
                    <div className="field">
                      <label htmlFor="pr-title">{t("Title")}</label>
                      <input id="pr-title" className="input" autoFocus value={edit.title} disabled={busy === 'gen'} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
                    </div>
                    <div className="field">
                      <label htmlFor="pr-body">{t("Description")}</label>
                      <textarea id="pr-body" className="textarea mono" rows={12} value={edit.body} disabled={busy === 'gen'} onChange={(e) => setEdit({ ...edit, body: e.target.value })} />
                    </div>
                    <div className="row wrap">
                      <button className="btn btn-sm" disabled={busy === 'gen'} onClick={write}>
                        <Busy on={busy === 'gen'}><Icon name="sparkle" size={12} /></Busy>
                        {t("Rewrite with AI")}
                      </button>
                      <span className="write-end">
                        <button className="btn btn-sm btn-ghost" onClick={() => setEdit(undefined)}>{t("Cancel")}</button>
                        <button className="btn btn-sm btn-primary" disabled={!edit.title.trim() || busy === 'gen' || (edit.title === p.title && edit.body === p.body)} onClick={() => { set((x) => ({ ...x, ...edit })); setEdit(undefined); flash(t("Saved to {host}", { host: HOST })); }}>{t("Save to {host}", { host: HOST })}</button>
                      </span>
                    </div>
                  </div>
                ) : p.body ? (
                  <Markdown text={p.body} />
                ) : (
                  <p className="muted" style={{ margin: 0 }}>{t("No description.")}</p>
                )}
              </section>
              <section className="section">
                <div className="row">
                  <h2>{t("Comments")}</h2>
                  <span className="grow" />
                  {unresolved.length > 0 && unresolved.length < p.threads.length && (
                    <Seg label={t("Show")} value={only ? 'open' : 'all'} onChange={setFilter} options={[['all', t("conversations|All")], ['open', <>{t("Unresolved")} <span className="faint">{unresolved.length}</span></>]]} />
                  )}
                </div>
                {p.threads.length > 0 ? (
                  <div className="tk-threads">
                    {(only ? unresolved : p.threads).map((x) => <ThreadView key={x.id} t={x} set={(f) => setThread(x.id, f)} onShowCode={x.path ? () => show('files', x) : undefined} />)}
                  </div>
                ) : (
                  <span className="muted">{t("No comments yet.")}</span>
                )}
                <NewComment onSend={(text) => set((x) => ({ ...x, threads: [...x.threads, { id: `n${Date.now()}`, resolvable: false, resolved: false, comments: [say(`n${Date.now()}`, LOGIN, text, 'just now')] }] }))} />
              </section>
            </div>
          )}
        </div>
      </div>
      {view === 'conversation' && (
        <aside className="tk-side" aria-label={t("noun|Merge")}>
          <h2 className="label">{t("noun|Merge")}</h2>
          <PrLine p={p} bases={open ? branchOptions(branches, p.head) : undefined} onBase={setTarget} onUnresolved={() => setFilter('open')} />
        </aside>
      )}
    </div>
  );
}

const CHECK_ORDER = { fail: 0, run: 1, wait: 2, pass: 3 };
const checkWord = (s: Check['status']) => ({ pass: t("check|Passed"), fail: t("check|Failed"), run: t("check|Running"), wait: t("check|Waiting") })[s];
const voteWord = (v: Vote) => ({ approve: t("Approved"), changes: t("Changes requested"), comment: t("Commented"), pending: t("Review requested") })[v];

/** The pull request's way to its base, as stations down a line like a ticket's: its ticket, its branch, what its host checks, who
 *  reviews it, the conversations, then the branch it merges into. One nothing asks for has no station. */
function PrLine({ p, bases, onBase, onUnresolved }: { p: Pr; bases?: { value: string; label: string }[]; onBase: (base: string) => void; onUnresolved: () => void }) {
  const { branches, openBranch, openTicket } = useDemo();
  const b = branches[p.head];
  const merged = p.state === 'merged';
  const open = isOpen(p);
  const failing = p.checks.filter((c) => c.status === 'fail').length;
  const changes = p.reviewers.some((r) => r.vote === 'changes');
  const approved = p.reviewers.some((r) => r.vote === 'approve');
  const unresolved = left(p).length;
  const stops: LineStop[] = [];
  // Merged, it went all the way, whatever was left on it.
  const stop = (key: string, name: string, at: LineStop['at'], body: ReactNode, big?: boolean) => stops.push({ key, name, at: merged ? 'on' : at, big, body });

  if (b?.ticket)
    stop(
      'ticket',
      t("Ticket"),
      'on',
      <>
        <span className="tk-stn-text"><span className="mono faint">{b.ticket}</span> {titleOfTicket(b.ticket)}</span>
        <span className="tk-stn-acts">
          <button className="btn btn-sm" onClick={() => openTicket(b.ticket!)}>{t("Show ticket")}</button>
        </span>
      </>,
    );
  stop(
    'branch',
    t("Branch"),
    p.conflict ? 'fail' : 'on',
    <>
      <span className="mono tk-stn-name">{p.head}</span>
      {open && b?.base === p.base && (
        <span className="tk-stn-meta">{[tn(b.ahead, "{n} commit", "{n} commits"), b.behind > 0 && tn(b.behind, "{n} commit behind {base}", "{n} commits behind {base}", { base: p.base })].filter(Boolean).join(' · ')}</span>
      )}
      {open && p.conflict && <span className="tk-stn-meta c-del">{t("Conflicts with {base}", { base: p.base })}</span>}
      {b && (
        <span className="tk-stn-acts">
          <button className="btn btn-sm" onClick={() => openBranch(p.head)}>{t("Go to branch")}</button>
        </span>
      )}
    </>,
  );
  if (p.checks.length) stop('checks', t("Checks"), failing ? 'fail' : pending(p) ? undefined : 'on', <Checks checks={p.checks} />);
  if (p.reviewers.length)
    stop(
      'review',
      t("noun|Review"),
      changes ? 'warn' : approved ? 'on' : undefined,
      <>
        {open && !changes && !approved && <span className="tk-stn-meta">{t("Waiting for a review")}</span>}
        <ul className="pr-rows">
          {p.reviewers.map((r) => (
            <li key={r.login} className="pr-line-row">
              <Avatar name={r.login} size={18} decorative />
              <span className="grow ellipsis">{r.login}</span>
              <span className={r.vote === 'changes' ? 'c-warn' : r.vote === 'approve' ? 'c-current' : 'faint'}>
                {r.vote === 'approve' && <Icon name="check" size={11} />}
                {voteWord(r.vote)}
              </span>
            </li>
          ))}
        </ul>
      </>,
    );
  if (p.threads.some((x) => x.resolvable))
    stop(
      'talks',
      t("Conversations"),
      unresolved ? 'warn' : 'on',
      unresolved ? (
        <>
          <span className="tk-stn-text">{tn(unresolved, "{n} left to resolve", "{n} left to resolve")}</span>
          {unresolved < p.threads.length && (
            <span className="tk-stn-acts">
              <button className="btn btn-sm" onClick={onUnresolved}>{t("Show only these")}</button>
            </span>
          )}
        </>
      ) : (
        <span className="tk-stn-meta">{t("All resolved")}</span>
      ),
    );
  stop(
    'base',
    merged ? t("pr|Merged into") : t("pr|Merges into"),
    undefined,
    <>
      {bases ? (
        <Choice className="pr-base-pick" label={t("Merges into {base}: change it", { base: p.base })} value={p.base} options={bases} onChange={(to) => to !== p.base && onBase(to)} />
      ) : (
        <span className="mono tk-stn-name">{p.base}</span>
      )}
      {p.state === 'closed' && <span className="tk-stn-meta">{t("Closed without merging.")}</span>}
    </>,
    true,
  );
  return <WorkLine stops={stops} />;
}

/** The checks in short, then the ones that failed or still run; the ones that passed once asked. */
function Checks({ checks }: { checks: Check[] }) {
  const [all, setAll] = useState(false);
  const sorted = [...checks].sort((a, b) => CHECK_ORDER[a.status] - CHECK_ORDER[b.status]);
  const rows = all ? sorted : sorted.filter((c) => c.status !== 'pass');
  const failing = checks.filter((c) => c.status === 'fail').length;
  const running = rows.filter((c) => c.status === 'run' || c.status === 'wait').length;
  const total = checks.length;
  return (
    <>
      <span className={failing ? 'tk-stn-text c-del' : 'tk-stn-text'}>
        {failing ? tn(failing, "{n} of {total} failing", "{n} of {total} failing", { total }) : running ? tn(running, "{n} of {total} running", "{n} of {total} running", { total }) : tn(total, "{n} passed", "{n} passed")}
      </span>
      {rows.length > 0 && (
        <ul className="pr-rows">
          {rows.map((c) => (
            <li key={c.name} className="pr-line-row">
              <span className={`pulse pr-check-dot ${c.status}`} />
              <span className="grow ellipsis">{c.name}</span>
              <span className={c.status === 'fail' ? 'c-del' : 'muted'}>{checkWord(c.status)}</span>
            </li>
          ))}
        </ul>
      )}
      {(all || rows.length < total) && (
        <span className="tk-stn-acts">
          <button className="btn btn-sm" aria-expanded={all} onClick={() => setAll(!all)}>{all ? t("Show fewer") : tn(total, "Show all {n}", "Show all {n}")}</button>
        </span>
      )}
    </>
  );
}

/** Files changed: the list, then the picked file's diff with the conversations on its lines under them. */
function PrFiles({ p, focus, setThread }: { p: Pr; focus: Thread | null; setThread: (id: string, f: (t: Thread) => Thread) => void }) {
  const { flash } = useDemo();
  const [sel, setSel] = useState(focus?.path);
  const [mode, setMode] = useState<'unified' | 'split'>('unified');
  const f = p.files.find((x) => x.path === sel) ?? p.files[0];
  // The conversation picked in the conversation list, brought into view.
  useEffect(() => {
    if (focus) document.getElementById(`pr-thread-${focus.id}`)?.scrollIntoView({ block: 'center' });
  }, []);
  if (!f) return <EmptyState icon="pr" title={t("No changes")}>{t("This pull request changes no files.")}</EmptyState>;
  const here = p.threads.filter((t) => t.path === f.path);
  // Numbered rows: old and new line numbers, as DiffView counts them from the hunk's start.
  let [o, n] = [f.start, f.start];
  const rows = f.lines.map((l) => {
    const k = l[0] as ' ' | '+' | '-';
    const r = { k, t: l.slice(1), o: k === '+' ? undefined : o, n: k === '-' ? undefined : n };
    if (k !== '+') o++;
    if (k !== '-') n++;
    return r;
  });
  const drawn = new Set(rows.map((r) => r.n));
  const elsewhere = here.filter((t) => t.line == null || !drawn.has(t.line));
  const notes = (line?: number) => {
    const ts = here.filter((t) => line != null && t.line === line);
    return ts.length ? <div className="diff-note"><div className="col" style={{ gap: 8 }}>{ts.map((t) => <ThreadView key={t.id} t={t} inline set={(g) => setThread(t.id, g)} />)}</div></div> : null;
  };
  const cls = (k: string) => (k === '+' ? ' add' : k === '-' ? ' del' : '');
  const sign = (k: string) => (k === '+' ? '+' : k === '-' ? '−' : '');
  const header = `@@ -${f.start},${rows.filter((r) => r.k !== '+').length} +${f.start},${rows.filter((r) => r.k !== '-').length} @@`;
  // Split: removed lines on the left facing the added ones on the right, the rest on both sides.
  const pairs: [(typeof rows)[number] | null, (typeof rows)[number] | null][] = [];
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].k === ' ') {
      pairs.push([rows[i], rows[i]]);
      continue;
    }
    let j = i;
    const [dels, adds]: (typeof rows)[] = [[], []];
    while (rows[j]?.k === '-') dels.push(rows[j++]);
    while (rows[j]?.k === '+') adds.push(rows[j++]);
    for (let m = 0; m < Math.max(dels.length, adds.length); m++) pairs.push([dels[m] ?? null, adds[m] ?? null]);
    i = j - 1;
  }
  const cut = f.path.lastIndexOf('/');
  const ln = { '--ln': String(Math.max(o, n) - 1).length } as CSSProperties;
  return (
    <section className="pr-files" aria-label={t("Files changed")}>
      <nav className="pr-files-list" aria-label={t("Changed files")}>
        <ul className="scroll">
          {p.files.map((x) => {
            const [add, del] = nums(x);
            const threads = p.threads.filter((t) => t.path === x.path).length;
            const c = x.path.lastIndexOf('/');
            return (
              <li key={x.path}>
                <button className="file-btn" aria-pressed={x === f} onClick={() => setSel(x.path)}>
                  <span className={`file-st ${{ A: 'c-add', D: 'c-del', M: 'c-mod' }[x.s]}`}>{x.s}</span>
                  <span className="grow ellipsis" title={x.path}>
                    <span>{x.path.slice(c + 1)}</span> <span className="faint" style={{ fontSize: 11.5 }}>{x.path.slice(0, Math.max(c, 0))}</span>
                  </span>
                  {threads > 0 && (
                    <span className="pr-file-threads" aria-label={tn(threads, "{n} conversation", "{n} conversations")}>
                      <Icon name="comment" size={11} />
                      {threads}
                    </span>
                  )}
                  <span className="row mono file-nums">
                    <span className="c-add">{add > 0 && `+${add}`}</span>
                    <span className="c-del">{del > 0 && `−${del}`}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="pr-code">
        <div className="code-file pr-code-bar">
          <span className="code-path mono ellipsis grow" title={f.path}>
            <span className="faint">{f.path.slice(0, cut + 1)}</span>
            <b>{f.path.slice(cut + 1)}</b>
          </span>
          <span className="hint ellipsis hide-narrow">{t("Click a line number to comment")}</span>
          <Seg label={t("Diff mode")} value={mode} onChange={setMode} options={[['unified', t("Unified")], ['split', t("Split")]]} />
        </div>
        {elsewhere.length > 0 && (
          <div className="pr-elsewhere">
            {elsewhere.map((t) => <ThreadView key={t.id} t={t} set={(g) => setThread(t.id, g)} />)}
          </div>
        )}
        <div className="diff" onClick={(e) => (e.target as HTMLElement).closest('.ln') && flash(t("In the app, a click on a line number comments on that line, posted to {host}", { host: HOST }))}>
          <div className="diff-pane">
            <div className="diff-pane-scroll">
              {mode === 'split' ? (
                <div className="diff-split" style={ln}>
                  <div className="diff-split-row">
                    {[0, 1].map((j) => (
                      <div key={j} className="diff-half hunk">
                        <span className="ln" />
                        <span className="sg" />
                        <span className="tx">{header}</span>
                      </div>
                    ))}
                  </div>
                  {pairs.map(([l, r], i) => (
                    <Fragment key={i}>
                      <div className="diff-split-row">
                        {[l && { ...l, num: l.o }, r && { ...r, num: r.n }].map((x, j) => (
                          <div key={j} className={`diff-half${x ? cls(x.k) : ' blank'}`}>
                            <span className="ln">{x?.num}</span>
                            <span className="sg">{x && sign(x.k)}</span>
                            <span className="tx">{x?.t}</span>
                          </div>
                        ))}
                      </div>
                      {notes(r?.n)}
                    </Fragment>
                  ))}
                </div>
              ) : (
                <div className="diff-u" style={ln}>
                  <div className="diff-row hunk">
                    <span className="ln" />
                    <span className="ln" />
                    <span className="sg" />
                    <span className="tx">{header}</span>
                  </div>
                  {rows.map((r, i) => (
                    <Fragment key={i}>
                      <div className={`diff-row${cls(r.k)}`}>
                        <span className="ln">{r.o}</span>
                        <span className="ln">{r.n}</span>
                        <span className="sg">{sign(r.k)}</span>
                        <span className="tx">{r.t}</span>
                      </div>
                      {notes(r.n)}
                    </Fragment>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** The visitor's review: what it says of the pull request, and its text. */
function ReviewForm({ p, set, onDone }: { p: Pr; set: Update; onDone: () => void }) {
  const { flash } = useDemo();
  const later = useLater();
  const [vote, setVote] = useState<Exclude<Vote, 'pending'>>('comment');
  const [text, setText] = useState('');
  const [drafting, setDrafting] = useState(false);
  const submit = () => {
    set((x) => ({
      ...x,
      review: false,
      reviewers: [...x.reviewers.filter((r) => r.login !== LOGIN), { login: LOGIN, vote }],
      threads: text.trim() ? [...x.threads, { id: `r${Date.now()}`, review: vote, resolvable: false, resolved: false, comments: [say(`r${Date.now()}`, LOGIN, text.trim(), 'just now')] }] : x.threads,
    }));
    flash(t("Review posted to {host}", { host: HOST }));
    onDone();
  };
  return (
    <section className="pr-review" aria-label={t("Submit review")}>
      <div className="pr-review-kind">
        {/* GitHub refuses votes from a PR's author. */}
        {!p.mine && <Seg label={t("Review type")} value={vote} onChange={setVote} options={[['comment', t("Comment")], ['approve', t("Approve")], ['changes', t("Request changes")]]} />}
        <span className="hint">
          {p.mine
            ? t("You opened this pull request, so {host} only lets you comment on it.", { host: HOST })
            : vote === 'comment'
              ? t("General feedback, no explicit approval.")
              : vote === 'approve'
                ? t("Ready to merge. A text is optional.")
                : t("Must be addressed before merging. Say what has to change.")}
        </span>
      </div>
      <WriteBox
        id="pr-review-text"
        label={t("Summary")}
        placeholder={t("Overall feedback for the author…")}
        text={text}
        onText={setText}
        autoFocus
        tools={
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={drafting}
            onClick={() => {
              setDrafting(true);
              later(1100, () => {
                setDrafting(false);
                setText(p.conflict ? t("The streaming reads well. It conflicts with main in the terminal pane, so it needs a rebase before it can go in.") : t("Small, focused change with tests. One question inline about tags; otherwise good to go."));
              });
            }}
          >
            <Busy on={drafting}><Icon name="sparkle" size={12} /></Busy>
            {t("Draft with AI")}
          </button>
        }
        send={t("Submit review")}
        ready={vote === 'approve' || !!text.trim()}
        onSend={submit}
        onCancel={onDone}
      />
    </section>
  );
}

/** Improves what is typed, or with nothing yet, drafts a reply (to a comment on the code, with `code`). */
function DraftReply({ text, setText, code }: { text: string; setText: (s: string) => void; code?: boolean }) {
  const later = useLater();
  const [drafting, setDrafting] = useState(false);
  const typed = !!text.trim();
  return (
    <button
      type="button"
      className="btn btn-sm btn-ghost"
      disabled={drafting}
      title={typed ? t("Fix spelling and grammar and smooth the wording") : undefined}
      onClick={() => {
        if (typed) return setText(tidy(text));
        setDrafting(true);
        later(1000, () => {
          setDrafting(false);
          setText(code ? t("Good catch, thanks. Done in the last commit.") : t("Thanks! Looking at it this afternoon."));
        });
      }}
    >
      <Busy on={drafting}><Icon name="sparkle" size={12} /></Busy>
      {typed ? t("Improve") : t("Draft reply")}
    </button>
  );
}

/** A conversation, boxed like a ticket's: the code it is on, who said what, then Reply as its last row. `inline`: drawn in the diff under
 *  its line, so without its file and code. `onShowCode` opens it in the files view. */
function ThreadView({ t: th, set, inline, onShowCode }: { t: Thread; set: (f: (t: Thread) => Thread) => void; inline?: boolean; onShowCode?: () => void }) {
  const [open, setOpen] = useState(!th.resolved);
  const [writing, setWriting] = useState(false);
  const [draft, setDraft] = useState('');
  useEffect(() => setOpen(!th.resolved), [th.resolved]);
  const first = th.comments[0];
  const where = th.path ? `${th.path}${th.line ? `:${th.line}` : ''}` : null;
  const setComment = (id: string, f: (c: Comment) => Comment) => set((x) => ({ ...x, comments: x.comments.map((c) => (c.id === id ? f(c) : c)) }));
  const said = (c: Comment, reply?: boolean) => <Said key={c.id} t={th} c={c} reply={reply} rail={!reply && th.comments.length > 1} set={(f) => setComment(c.id, f)} />;

  if (!open)
    return (
      <article id={`pr-thread-${th.id}`} className="tk-thread pr-folded">
        <Icon name="check" size={12} className="faint" />
        <span className="faint">{t("Resolved")}</span>
        {where && !inline && <span className="mono faint ellipsis">{where}</span>}
        <span className="ellipsis grow muted">{first.author}: {first.body}</span>
        <button className="btn btn-sm btn-ghost" onClick={() => setOpen(true)}>{t("Show")}</button>
      </article>
    );
  return (
    <article id={`pr-thread-${th.id}`} className="tk-thread" data-writing={writing || undefined}>
      {where && !inline && (
        <>
          <div className="thread-file">
            <Icon name="file" size={12} />
            <span className="grow ellipsis">{where}</span>
            {onShowCode && <button className="btn btn-ghost btn-sm" onClick={onShowCode}>{t("Show in code")}</button>}
          </div>
          {th.snippet && (
            <div className="snippet">
              {th.snippet.map((l, i) => <div key={i} className={l.startsWith('+') ? 'c-add' : l.startsWith('-') ? 'c-del' : 'muted'}>{l}</div>)}
            </div>
          )}
        </>
      )}
      <div className="tk-thread-in">
        {said(first)}
        {th.comments.length > 1 && <div className="tk-replies">{th.comments.slice(1).map((c) => said(c, true))}</div>}
      </div>
      {/* A general comment takes no reply of its own: the box under the comments answers it. */}
      {th.resolvable &&
        (writing ? (
          <WriteBox
            id={`pr-reply-${th.id}`}
            label={t("Reply to {name}", { name: first.author })}
            placeholder={t("Reply to {name}…", { name: first.author })}
            rows={2}
            text={draft}
            onText={setDraft}
            autoFocus
            tools={<DraftReply text={draft} setText={setDraft} code={!!th.path} />}
            send={t("Reply")}
            ready={!!draft.trim()}
            onSend={() => {
              set((x) => ({ ...x, comments: [...x.comments, say(`c${Date.now()}`, LOGIN, draft.trim(), 'just now')] }));
              setDraft('');
              setWriting(false);
            }}
            onCancel={() => {
              setDraft('');
              setWriting(false);
            }}
          />
        ) : (
          <div className="tk-reply-row">
            <button type="button" className="tk-reply-open" aria-label={t("Reply to {name}", { name: first.author })} onClick={() => setWriting(true)}>
              <Icon name="undo" size={13} />
              <span className="ellipsis hide-narrow">{t("Reply to {name}…", { name: first.author })}</span>
              <span className="show-narrow">{t("Reply")}</span>
            </button>
            {th.resolved && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setOpen(false)}>{t("Hide")}</button>}
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => set((x) => ({ ...x, resolved: !x.resolved }))}>
              {!th.resolved && <Icon name="check" size={12} />}
              {th.resolved ? t("Reopen") : t("Resolve")}
            </button>
          </div>
        ))}
    </article>
  );
}

/** One comment of a conversation: who wrote it and when, what it says, its reactions. The visitor's own can be edited there. */
function Said({ t: th, c, reply, rail, set }: { t: Thread; c: Comment; reply?: boolean; rail?: boolean; set: (f: (c: Comment) => Comment) => void }) {
  const [text, setText] = useState<string>();
  const react = (content: string, add: boolean) =>
    set((x) => {
      const had = x.reactions.find((r) => r.content === content);
      if (add && had?.mine) return x;
      const reactions = had ? x.reactions.map((r) => (r === had ? { ...r, mine: add, count: r.count + (add ? 1 : -1) } : r)) : [...x.reactions, { content, count: 1, mine: true }];
      return { ...x, reactions: reactions.filter((r) => r.count > 0) };
    });
  const add = <AddReaction onPick={(content) => react(content, true)} />;
  return (
    <div className={reply ? 'tk-cm tk-reply' : 'tk-cm'} data-rail={rail || undefined}>
      <Avatar name={c.author} size={reply ? 24 : 28} decorative />
      <div className="tk-cm-main">
        <div className="tk-cm-head">
          <span className="tk-cm-who">
            <span className="tk-cm-name ellipsis">{c.author}</span>
            {!reply && th.review && <span className={`tag ${th.review === 'changes' ? 'c-warn' : ''}`}>{{ approve: t("Approved"), changes: t("Requested changes"), comment: t("Reviewed") }[th.review]}</span>}
            <span className="faint">{when(c.ago)}</span>
          </span>
          <span className="tk-cm-acts">
            {!c.reactions.length && add}
            {c.author === LOGIN && text === undefined && (
              <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={t("Edit comment")} title={t("Edit comment")} onClick={() => setText(c.body)}>
                <Icon name="edit" size={12} />
              </button>
            )}
          </span>
        </div>
        {text !== undefined ? (
          <WriteBox
            id={`pr-edit-${c.id}`}
            label={t("Edit comment")}
            placeholder={t("Edit comment")}
            text={text}
            onText={setText}
            autoFocus
            tools={!!text.trim() && <DraftReply text={text} setText={setText} />}
            send={t("Save")}
            ready={!!text.trim() && text !== c.body}
            onSend={() => {
              set((x) => ({ ...x, body: text.trim() }));
              setText(undefined);
            }}
            onCancel={() => setText(undefined)}
          />
        ) : (
          <div className="comment-body"><Markdown text={c.body} /></div>
        )}
        {c.reactions.length > 0 && (
          <div className="tk-rx">
            {c.reactions.map((r) => (
              <button key={r.content} type="button" className="reaction" aria-pressed={r.mine} aria-label={r.mine ? t("{emoji} {count}, you reacted", { emoji: emojiOf(r.content), count: r.count }) : `${emojiOf(r.content)} ${r.count}`} onClick={() => react(r.content, !r.mine)}>
                <span className="tk-emoji">{emojiOf(r.content)}</span>
                <span>{r.count}</span>
              </button>
            ))}
            {add}
          </div>
        )}
      </div>
    </div>
  );
}

/** AddReaction in src/components/TicketComments.tsx, with the ones GitHub takes most. */
function AddReaction({ onPick }: { onPick: (content: string) => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [open]);
  return (
    <span ref={wrap} className="tk-rx-add" data-open={open || undefined}>
      <button type="button" className="reaction" aria-label={t("Add a reaction")} aria-expanded={open} title={t("Add a reaction")} onClick={() => setOpen(!open)}>
        <Icon name="smilePlus" size={14} />
      </button>
      {open && (
        <div className="tk-pop tk-pick-row" role="dialog" aria-label={t("Pick a reaction")}>
          {emojis().map(([content, e, label]) => <button key={content} type="button" className="tk-pick-e" aria-label={label} title={label} onClick={() => { setOpen(false); onPick(content); }}>{e}</button>)}
        </div>
      )}
    </span>
  );
}

function NewComment({ onSend }: { onSend: (text: string) => void }) {
  const [text, setText] = useState('');
  return (
    <WriteBox
      id="pr-new-comment"
      label={t("New comment")}
      placeholder={t("Leave a comment on this pull request…")}
      text={text}
      onText={setText}
      tools={!!text.trim() && <DraftReply text={text} setText={setText} />}
      send={t("Comment")}
      ready={!!text.trim()}
      onSend={() => {
        onSend(text.trim());
        setText('');
      }}
    />
  );
}
