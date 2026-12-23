import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Icon } from '../../../../src/components/Icon';
import { withPrefix, withTicket } from '../../../../src/lib/kinds';
import { t, tn, when } from '../../lib/t';
import { branchWords } from './charts';
import { Avatar, Busy, Choice, EmptyState, Markdown, Menu, PageHead, Seg, useDemo, useLater, useMenu } from './ui';

/** src/screens/Tickets.tsx on a made-up Jira project, a Trello board and an Asana project: filter, triage, move, plan, start a branch. */

type Status = 'todo' | 'progress' | 'review' | 'ready' | 'done';
type Ticket = {
  key: string;
  source: 'jira' | 'trello' | 'asana';
  place: string;
  whereLabel: string;
  title: string;
  kind: string;
  status: Status;
  statusLabel: string;
  assignee: string;
  mine: boolean;
  /** In Jira's open sprint. */
  sprint?: boolean;
  release: string;
  branch?: string;
  description: string;
  criteria: { text: string; done: boolean }[];
  comments: number;
  priority?: string;
  timeRemaining?: string;
  timeEstimate?: string;
  parentKey?: string;
  parentTitle?: string;
  fixVersions?: string[];
  /** What tickets.activity tells: how long it has had its status, when it was opened and by whom. */
  since: string;
  opened: string;
  by: string;
};
type Suggestion = { release: string; kind: 'feat' | 'fix'; reason: string };

/** Each status's name, in the list's order: the work under way first, then what waits, then what's done. */
const STATUS = (): Record<Status, string> => ({
  progress: t("In progress"),
  review: t("In review"),
  ready: t("Ready to merge"),
  todo: t("To do"),
  done: t("ticket|Done"),
});
const RANK: Record<string, number> = { Highest: 0, High: 1, Medium: 2, Low: 3 };
/** A tracker's own names for its priorities and ticket types, as it shows them in the page's language. */
const PRIORITY = (): Record<string, string> => ({ Highest: t("priority|Highest"), High: t("priority|High"), Medium: t("priority|Medium"), Low: t("priority|Low") });
const KIND = (): Record<string, string> => ({ Story: t("Story"), Bug: t("Bug"), Task: t("Task"), Card: t("Card") });
/** A ticket's status as a station ring: empty to do, filling up through review, green once ready or done. */
const Ring = ({ tk }: { tk: Ticket }) => <span className="tk-ring" data-status={tk.status} title={tk.statusLabel} aria-hidden="true" />;
/** A ticket's priority: the alert icon when urgent, else bars filled by how urgent it is; `bare` leaves its name to the tooltip. */
function Prio({ tk, bare }: { tk: Ticket; bare?: boolean }) {
  if (!tk.priority) return null;
  const rank = RANK[tk.priority] ?? 4;
  const name = PRIORITY()[tk.priority];
  return (
    <span className={`tk-prio ${['c-del', 'tk-prio-high', 'tk-prio-medium'][rank] ?? 'faint'}`} title={t("Priority · {priority}", { priority: name })}>
      {rank === 0 ? <Icon name="alert" size={11} /> : <span className="tk-bars" aria-hidden="true">{[1, 2, 3].map((b) => <i key={b} data-on={b <= 4 - rank || undefined} />)}</span>}
      {bare ? <span className="sr-only">{name}</span> : name}
    </span>
  );
}
const SRC = { jira: 'Jira', trello: 'Trello', asana: 'Asana' };
/** Where a ticket can move: Jira transitions, Trello lists, Asana sections. */
const MOVES = (): Record<Ticket['source'], [Status, string][]> => ({
  jira: [['todo', t("To Do")], ['progress', t("In Progress")], ['review', t("In Review")], ['ready', t("Ready to merge")], ['done', t("ticket|Done")]],
  trello: [['todo', t("To do")], ['progress', t("Doing")], ['done', t("ticket|Done")]],
  asana: [['todo', t("Next up")], ['progress', t("In progress")], ['done', t("ticket|Done")]],
});
const VERSIONS = [['0.5.2', true], ['0.6.0', false], ['0.7.0', false]] as const;
const ME = 'Grace Hopper';
const ADD = '\0add';

const jira = (tk: Omit<Ticket, 'source' | 'place' | 'whereLabel' | 'statusLabel'> & { statusLabel?: string }): Ticket => ({
  source: 'jira', place: 'WEB', whereLabel: 'Sprint 14', statusLabel: MOVES().jira.find(([s]) => s === tk.status)![1], ...tk,
});
const TICKETS = (): Ticket[] => [
  jira({
    key: 'WEB-212', since: tn(2, "for {n} day", "for {n} days"), opened: '6 days ago', by: 'Ana Moreau', kind: 'Story', title: t("Animate the path to the checked-out branch"), status: 'progress', assignee: ME, mine: true, sprint: true, release: '0.6.0', branch: 'feat/branch-tree',
    priority: 'High', timeRemaining: '3h', timeEstimate: '1d', parentKey: 'WEB-180', parentTitle: t("Branch tree polish"), fixVersions: ['0.6.0'], comments: 3,
    description: t("When you check a branch out, a soft light should run along the path, from `main` down to the branch, so you see at once where you are.\n\nIt restarts on every switch, and stays still when the system asks for **reduced motion**."),
    criteria: [{ text: t("The pulse starts at the trunk and ends on the checked-out row"), done: true }, { text: t("It restarts when you switch branch"), done: true }, { text: t("Reduced motion turns it off"), done: false }],
  }),
  jira({
    key: 'WEB-218', since: tn(5, "for {n} h", "for {n} h"), opened: '4 days ago', by: 'Riya Kapoor', kind: 'Bug', title: t("Branches deleted on origin stay in the tree"), status: 'review', assignee: 'Jules Laurent', mine: false, sprint: true, release: '0.6.0', branch: 'fix/stale-remote',
    priority: 'Highest', timeRemaining: '2h', timeEstimate: '4h', parentKey: 'WEB-170', parentTitle: t("Fetch and sync"), fixVersions: ['0.6.0'], comments: 5,
    description: t("After someone deletes a branch on GitHub, it stays in the tree until the app restarts.\n\n1. Delete a branch on origin\n2. Wait for the background fetch\n3. The branch is still listed"),
    criteria: [{ text: t("A deleted branch leaves the tree on the next fetch"), done: true }, { text: t("Tags are left alone"), done: false }],
  }),
  jira({
    key: 'WEB-221', since: tn(3, "for {n} day", "for {n} days"), opened: '3 days ago', by: 'Ana Moreau', kind: 'Story', title: t("Stream agent steps in the workspace"), status: 'todo', assignee: 'Riya Kapoor', mine: false, sprint: true, release: '', branch: 'feat/agent-pane',
    priority: 'Medium', timeEstimate: '3d', parentKey: 'WEB-195', parentTitle: t("Agents"), fixVersions: [], comments: 1,
    description: t("Show the agent's steps while it works, not all at once when it is done. The newest group of steps stays open."),
    criteria: [{ text: t("Steps appear as they run"), done: false }, { text: t("Older groups fold"), done: false }],
  }),
  jira({
    key: 'WEB-224', since: tn(1, "for {n} day", "for {n} days"), opened: 'yesterday', by: 'Grace Hopper', kind: 'Story', title: t("Filter branches by author"), status: 'progress', assignee: ME, mine: true, sprint: true, release: '', branch: 'feat/author-filter',
    priority: 'Medium', timeEstimate: '1d', parentKey: 'WEB-180', parentTitle: t("Branch tree polish"), fixVersions: [], comments: 0,
    description: t("Let me narrow the tree to my branches, or to a teammate's, from the filter's menu."),
    criteria: [{ text: t("An author list in the filter menu"), done: false }, { text: t("Branches of other authors fold away, their parents stay"), done: false }],
  }),
  jira({
    key: 'WEB-227', since: tn(2, "for {n} day", "for {n} days"), opened: '2 days ago', by: 'Jules Laurent', kind: 'Bug', title: t("Commit box loses its draft when switching branch"), status: 'todo', assignee: ME, mine: true, sprint: true, release: '',
    priority: 'High', timeEstimate: '2h', fixVersions: [], comments: 2,
    description: t("Type a commit message, switch branch and come back: the message is gone. It should stay with its branch."),
    criteria: [],
  }),
  jira({
    key: 'WEB-205', since: tn(1, "for {n} day", "for {n} days"), opened: '9 days ago', by: 'Ana Moreau', kind: 'Task', title: t("Date the changelog when a release ships"), status: 'done', assignee: ME, mine: true, sprint: true, release: '0.6.0',
    priority: 'Low', timeRemaining: '0m', timeEstimate: '3h', parentKey: 'WEB-150', parentTitle: t("Publish from any branch"), fixVersions: ['0.6.0'], comments: 1,
    description: t("Shipping moves the `Unreleased` section under the new version, with the date of the day."),
    criteria: [{ text: t("Unreleased becomes [0.6.0] with the date"), done: true }, { text: t("An empty Unreleased section stays"), done: true }],
  }),
  {
    key: 'WS-31', since: tn(4, "for {n} day", "for {n} days"), opened: '8 days ago', by: 'Grace Hopper', source: 'trello', place: t("Website"), whereLabel: 'Website · Doing', kind: 'Card', title: t("Landing page: a demo people can click"), status: 'progress', statusLabel: t("Doing"), assignee: ME, mine: true, release: '', comments: 2,
    description: t("Under the hero: the app itself, with every page clickable and made-up data to play with."),
    criteria: [{ text: t("Every page opens"), done: true }, { text: t("Agents run in their worktrees"), done: true }, { text: t("Works on a phone"), done: false }],
  },
  {
    key: 'Q4-8', since: tn(6, "for {n} day", "for {n} days"), opened: '6 days ago', by: 'Ana Moreau', source: 'asana', place: t("Q4 roadmap"), whereLabel: 'Q4 roadmap · Next up', kind: 'Task', title: t("Pairing page for the phone app"), status: 'todo', statusLabel: t("Next up"), assignee: 'Ana Moreau', mine: false, release: '', comments: 0,
    description: t("A page that explains the QR pairing, with a short video."),
    criteria: [],
  },
];
const SUGGEST = (): Record<string, Suggestion> => ({
  'WEB-224': { release: '0.6.0', kind: 'feat', reason: t("Small and about the branch tree, like the rest of v0.6.0; its parent WEB-180 ships there.") },
  'WEB-227': { release: '0.6.0', kind: 'fix', reason: t("A bug people hit every day in the commit box: worth fixing before v0.6.0 ships.") },
});

/** Why the filtered list shows nothing, a whole sentence per case, as emptyHint in src/screens/Tickets.tsx. */
function emptyHint(search: boolean, mine: boolean, sprint: boolean, place?: string) {
  if (search) {
    if (mine && sprint) return place ? t("Search reads keys and titles of your tickets in the active sprint or cycle in {place}.", { place }) : t("Search reads keys and titles of your tickets in the active sprint or cycle.");
    if (mine) return place ? t("Search reads keys and titles of your tickets in {place}.", { place }) : t("Search reads keys and titles of your tickets.");
    if (sprint) return place ? t("Search reads keys and titles in the active sprint or cycle in {place}.", { place }) : t("Search reads keys and titles in the active sprint or cycle.");
    return place ? t("Search reads keys and titles in {place}.", { place }) : t("Search reads keys and titles.");
  }
  if (mine && sprint) return place ? t("Nothing left of your tickets in the active sprint or cycle in {place}.", { place }) : t("Nothing left of your tickets in the active sprint or cycle.");
  if (mine) return place ? t("Nothing left of your tickets in {place}.", { place }) : t("Nothing left of your tickets.");
  if (sprint) return place ? t("Nothing left in the active sprint or cycle in {place}.", { place }) : t("Nothing left in the active sprint or cycle.");
  return place ? t("Nothing left in {place}.", { place }) : t("Nothing left.");
}

export default function Tickets() {
  const { flash, addBranch, tkPick } = useDemo();
  const later = useLater();
  const [all, setAll] = useState(TICKETS);
  const [mine, setMine] = useState(true);
  const [sprint, setSprint] = useState(true);
  const [place, setPlace] = useState('all');
  const [group, setGroup] = useState<'release' | 'status'>('status');
  const [search, setSearch] = useState('');
  const [sel, setSel] = useState<string>();
  // On the phone: the list, or the picked ticket in its place.
  const [pane, setPane] = useState<'list' | 'detail'>('list');
  const [suggestions, setSuggestions] = useState<Record<string, Suggestion>>({});
  const [busy, setBusy] = useState<'sync' | 'triage'>();
  const [synced, setSynced] = useState('2 min ago');
  // A ticket picked on the branch map: open it, whoever's it is.
  useEffect(() => {
    if (!tkPick) return;
    setMine(false);
    setPlace('all');
    setSearch('');
    setSel(tkPick.key);
    setPane('detail');
  }, [tkPick]);
  const term = search.trim().toLowerCase();
  // Active sprint is Jira's: it hides Trello and Asana. The trackers menu counts before the search.
  const counted = all.filter((tk) => (!mine || tk.mine) && (!sprint || tk.sprint));
  const base = counted.filter((tk) => !term || `${tk.key} ${tk.title}`.toLowerCase().includes(term));
  const places = [...new Set(all.map((x) => x.place))].sort();
  const visible = base.filter((tk) => place === 'all' || tk.place === place);
  const groups =
    group === 'release'
      ? [{ id: '0.6.0', label: `${t("release|Next")} · v0.6.0` }, { id: '', label: t("Unplanned") }]
      : (Object.entries(STATUS()) as [Status, string][]).map(([id, label]) => ({ id, label }));
  const grouped = groups.map((g) => ({ ...g, items: visible.filter((tk) => (group === 'release' ? tk.release === g.id : tk.status === g.id)) })).filter((g) => g.items.length);
  const tk = all.find((x) => x.key === sel) ?? visible[0];
  const unplanned = visible.filter((x) => !x.release && x.status !== 'done');
  // Titles start at the same place on every row, as in the app.
  const keyW = Math.min(14, Math.max(4, ...visible.map((x) => x.key.length))) + 1;
  const set = (key: string, p: Partial<Ticket>) => setAll((l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const triage = () => {
    setBusy('triage');
    later(1500, () => {
      setBusy(undefined);
      const suggest = SUGGEST();
      setSuggestions(Object.fromEntries(unplanned.map((x) => [x.key, suggest[x.key] ?? { release: '0.6.0', kind: /bug|fix/i.test(x.kind) ? 'fix' : 'feat', reason: t("Fits the scope of v0.6.0, the next release.") }])));
      flash(tn(unplanned.length, "AI suggested a release for {n} ticket", "AI suggested a release for {n} tickets"));
    });
  };

  return (
    <>
      <PageHead title={t("Tickets")} sub={['acme-web', place === 'all' ? '' : place].filter(Boolean).join(' · ')} onBack={pane === 'detail' ? () => setPane('list') : undefined} />
      <div className="map-bar tk-bar" data-detail={pane === 'detail' || undefined}>
        <h2 className="map-title hide-narrow">{t("Tickets")}</h2>
        <Choice
          className="select menu-select tk-trackers"
          label={t("Tracker")}
          value={place}
          options={[
            { value: 'all', label: t("All trackers · {n}", { n: counted.length }) },
            ...places.map((p) => ({ value: p, label: `${p} · ${counted.filter((x) => x.place === p).length}` })),
            { value: ADD, label: t("Connect another tracker…") },
          ]}
          onChange={(v) => (v === ADD ? flash(t("Jira, Trello and Asana connect in the menu, under Ticket trackers")) : setPlace(v))}
        />
        <Seg<'mine' | 'all'> label={t("Whose tickets")} value={mine ? 'mine' : 'all'} onChange={(v) => setMine(v === 'mine')} options={[['mine', t("tickets|Mine")], ['all', t("tickets|Everyone")]]} />
        <button className="map-toggle" aria-pressed={sprint} title={t("Jira tickets in an open sprint; hides the other trackers")} onClick={() => setSprint(!sprint)}>
          <span className="map-box" aria-hidden><Icon name="check" size={10} stroke={2.4} /></span>
          <span>{t("Active sprint")}</span>
        </button>
        <Seg label={t("Group by")} value={group} onChange={setGroup} options={[['status', t("By status")], ['release', t("By release")]]} />
        <span className="grow" />
        <div className="pr-search">
          <Icon name="search" size={13} className="faint" />
          <label htmlFor="tk-q" className="sr-only">{t("Search tickets")}</label>
          <input id="tk-q" className="input" placeholder={t("Search by key or title")} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <button className="btn btn-sm btn-icon" aria-label={t("Sync now")} title={t("Sync now · synced {ago}", { ago: when(synced) })} onClick={() => { setBusy('sync'); later(900, () => { setBusy(undefined); setSynced('just now'); }); }}>
          <Busy on={busy === 'sync'}><Icon name="refresh" size={14} /></Busy>
        </button>
        {unplanned.length > 0 && (
          <button className="btn btn-sm tk-triage" aria-label={tn(unplanned.length, "Triage {n} unplanned with AI", "Triage {n} unplanned with AI")} disabled={busy === 'triage'} onClick={triage}>
            <Busy on={busy === 'triage'}><Icon name="sparkle" size={12} /></Busy>
            <span>
              <span className="hide-narrow">{tn(unplanned.length, "Triage {n} unplanned", "Triage {n} unplanned")}</span>
              <span className="show-narrow">{tn(unplanned.length, "Triage {n}", "Triage {n}")}</span>
            </span>
          </button>
        )}
      </div>
      <div className="body split">
        <section className="master" style={{ '--master-w': '360px', '--key-w': `${keyW}ch` } as CSSProperties} data-pane data-active={pane === 'list'} aria-label={t("Ticket list")}>
          <div className="scroll tk-list">
            {grouped.map((g) => (
              <div key={g.id || 'none'}>
                <div className="group-head">
                  <span>{g.label}</span>
                  <span className="mono">{g.items.length}</span>
                </div>
                <div className="col" style={{ gap: 1 }}>
                  {g.items.map((x) => (
                    <button key={x.key} className="item-btn tk-row" aria-pressed={x.key === tk?.key} onClick={() => { setSel(x.key); setPane('detail'); }}>
                      <Ring tk={x} />
                      <span className="mono tk-row-key">{x.key}</span>
                      <span className="tk-row-title">{x.title}</span>
                      <span className="sr-only">{x.statusLabel}</span>
                      {suggestions[x.key] && !x.release && <Icon name="sparkle" size={11} className="c-acc" />}
                      <Prio tk={x} bare />
                      {!mine && (
                        <span className="tk-row-who">
                          <Avatar name={x.assignee} size={18} />
                          <span className="tk-row-name" aria-hidden="true">{x.assignee.split(/\s+/)[0]}</span>
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            {grouped.length === 0 && (
              <div className="tk-none">
                <strong>{term ? t("No tickets match “{search}”.", { search: search.trim() }) : t("No tickets match these filters.")}</strong>
                <p className="hint">{emptyHint(!!term, mine, sprint, place !== 'all' ? place : undefined)}</p>
                <div className="row wrap">
                  {term && <button className="btn btn-sm" onClick={() => setSearch('')}>{t("Clear search")}</button>}
                  {mine && <button className="btn btn-sm" onClick={() => setMine(false)}>{term ? t("Search everyone's tickets") : t("Show everyone's tickets")}</button>}
                  {place !== 'all' && <button className="btn btn-sm" onClick={() => setPlace('all')}>{t("Show all trackers")}</button>}
                </div>
              </div>
            )}
          </div>
        </section>
        <main className="detail tk-detail" data-pane data-active={pane === 'detail'}>
          {tk ? (
            <TicketDetail
              key={tk.key}
              tk={tk}
              set={(p) => set(tk.key, p)}
              suggestion={!tk.release ? suggestions[tk.key] : undefined}
              onDismiss={() => setSuggestions(({ [tk.key]: _, ...rest }) => rest)}
              onStart={(kind) => {
                const name = withTicket(withPrefix(branchWords(tk.title) || tk.key, kind), tk.key);
                addBranch(name, 'release/0.6.0');
                set(tk.key, { branch: name, release: '0.6.0', status: 'progress', statusLabel: MOVES()[tk.source].find(([s]) => s === 'progress')![1], since: tn(1, "for {n} min", "for {n} min") });
                flash(t("Created {branch} off {base}", { branch: name, base: 'release/0.6.0' }));
              }}
            />
          ) : visible.length ? (
            <EmptyState icon="ticket" title={t("No ticket selected")}>{t("Pick one from the list to see its details and start a branch from it.")}</EmptyState>
          ) : null}
        </main>
      </div>
    </>
  );
}

/** The ticket as a page, with its way to a release beside it: src/screens/Tickets.tsx TicketDetail and WorkLine. */
function TicketDetail({ tk, set, suggestion, onDismiss, onStart }: { tk: Ticket; set: (p: Partial<Ticket>) => void; suggestion?: Suggestion; onDismiss: () => void; onStart: (kind: 'feat' | 'fix') => void }) {
  const { flash, go, openBranch, branches } = useDemo();
  const later = useLater();
  const [moving, setMoving] = useState<string>();
  const kind = /bug|fix/i.test(tk.kind) ? 'fix' : 'feat';
  const done = tk.criteria.filter((c) => c.done).length;
  const b = tk.branch ? branches[tk.branch] : undefined;
  // Ticket, branch, pull request, release, shipped: white up to where it stands, the next outlined, the ones after dashed.
  const reached = [true, !!tk.branch, false, false, false];
  const next = reached.indexOf(false);
  const stop = (i: number) => (i < next ? { 'data-on': true } : i === next ? { 'data-next': true } : { 'data-later': true });
  const line = (i: number) => (i + 1 < next ? 'on' : i + 1 > next ? 'later' : undefined);
  const station = (i: number, name: string, body: ReactNode, big?: boolean) => (
    <li className="tk-stn" data-link={i < 4 ? line(i) : undefined}>
      <span className="tk-stop" {...stop(i)} data-big={big || undefined} />
      <div className="tk-stn-body">
        <span className="label" data-on={reached[i] || undefined}>{name}</span>
        {body}
      </div>
    </li>
  );
  return (
    <div className="tk-page">
      <div className="tk-read">
        <div className="tk-col">
          <header className="tk-head">
            <h1>{tk.title}</h1>
            <button className="btn btn-sm tk-open" onClick={() => flash(t("Opens {name} in {tracker}", { name: tk.key, tracker: SRC[tk.source] }))}>
              <Icon name="external" size={11} />
              {t("Open in {tracker}", { tracker: SRC[tk.source] })}
            </button>
            <div className="tk-props">
              <span className="mono faint tk-key">{tk.key}</span>
              <Choice
                id="tk-status"
                className="select menu-select"
                label={t("Status")}
                lead={<Ring tk={tk} />}
                value=""
                options={[{ value: '', label: moving ? t("Moving to {status}…", { status: moving }) : tk.statusLabel, lead: <Ring tk={tk} /> }, ...MOVES()[tk.source].filter(([, n]) => n !== tk.statusLabel).map(([s, n]) => ({ value: s, label: n, lead: <span className="tk-ring" data-status={s} aria-hidden="true" /> }))]}
                onChange={(to) => {
                  const name = MOVES()[tk.source].find(([s]) => s === to)?.[1];
                  if (!name) return;
                  setMoving(name);
                  later(700, () => {
                    setMoving(undefined);
                    set({ status: to as Status, statusLabel: name, since: tn(1, "for {n} min", "for {n} min") });
                    flash(t("Status changed"));
                  });
                }}
              />
              <Prio tk={tk} />
              <span className="tk-kind">{KIND()[tk.kind]}</span>
              <span className="tk-who" title={t("Assignee")}>
                <Avatar name={tk.assignee} size={18} />
                {tk.assignee}
              </span>
            </div>
          </header>
          <div className="tk-body">
            <section className="section tk-desc">
              <h2 className="sr-only">{t("Description")}</h2>
              <Markdown text={tk.description} />
            </section>
            {tk.criteria.length > 0 && (
              <section className="section">
                <h2>{t("Acceptance criteria")} <span className="mono">{t("{done} of {total}", { done, total: tk.criteria.length })}</span></h2>
                <ul className="tk-criteria">
                  {tk.criteria.map((c, i) => (
                    <li key={i}>
                      <span className="tk-ring" data-status={c.done ? 'done' : 'todo'} aria-hidden="true" />
                      <span className={c.done ? 'muted' : ''}>{c.text}</span>
                      <span className="sr-only">{c.done ? t("(done)") : t("(not done)")}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <section className="section">
              <h2>{t("Comments")}</h2>
              <p className="hint">{tk.comments === 0 ? t("No comments in {tracker}.", { tracker: SRC[tk.source] }) : tn(tk.comments, "{n} comment in {tracker}, shown here in the app.", "{n} comments in {tracker}, shown here in the app.", { tracker: SRC[tk.source] })}</p>
            </section>
          </div>
        </div>
      </div>
      <aside className="tk-side" aria-label={t("Work")}>
        <h2 className="label">{t("Work")}</h2>
        <ol className="tk-work">
          {station(
            0,
            t("Ticket"),
            <>
              <span className="tk-stn-text">{t("{status} {duration}", { status: tk.statusLabel, duration: tk.since })}</span>
              <span className="tk-stn-meta">{t("Opened {ago} by {author}", { ago: when(tk.opened), author: tk.by })}</span>
            </>,
          )}
          {station(
            1,
            t("Branch"),
            tk.branch ? (
              <>
                <span className="mono tk-stn-name">{tk.branch}</span>
                {b && <span className="tk-stn-meta">{[tn(b.ahead, "{n} commit", "{n} commits"), b.wip.length > 0 && tn(b.wip.length, "WIP {n} file", "WIP {n} files"), b.base && t("off {parent}", { parent: b.base })].filter(Boolean).join(' · ')}</span>}
                <span className="tk-stn-acts">
                  <button className="btn btn-sm btn-primary" disabled={!b} title={b ? undefined : t("Not in this project")} onClick={() => openBranch(tk.branch!)}>{t("Go to branch")}</button>
                </span>
              </>
            ) : (
              <>
                <span className="tk-stn-text">{t("No branch yet")}</span>
                <span className="tk-stn-meta">{tk.release ? t("Branches off {branch}. AI names the branch from this ticket.", { branch: 'release/0.6.0' }) : t("Pick a release first, or choose one when you start. AI names the branch from this ticket.")}</span>
                <span className="tk-stn-acts">
                  <button className="btn btn-sm btn-primary" onClick={() => onStart(kind)}>
                    <Icon name="plus" size={11} />
                    {t("Start a branch")}
                  </button>
                </span>
              </>
            ),
          )}
          {station(
            2,
            t("Pull request"),
            tk.branch ? (
              <span className="tk-stn-acts">
                <button className="btn btn-sm" onClick={() => go('prs')}>{t("Pull requests")}</button>
              </span>
            ) : (
              <span className="tk-stn-meta faint">{t("Opens from the branch")}</span>
            ),
          )}
          {station(
            3,
            t("Release"),
            tk.release ? (
              <>
                <span className="tk-stn-num">
                  {tk.release}
                  <span className="tag">{t("release|Next")}</span>
                </span>
                <span className="tk-stn-meta mono">release/{tk.release}</span>
              </>
            ) : suggestion ? (
              <div className="col note-box tk-suggest">
                <span className="row" style={{ gap: 6, fontWeight: 500 }}>
                  <Icon name="sparkle" size={12} className="c-acc" />
                  {suggestion.kind === 'fix' ? t("Suggested: a fix in {release}", { release: `v${suggestion.release}` }) : t("Suggested: a feature in {release}", { release: `v${suggestion.release}` })}
                </span>
                <span className="muted">{suggestion.reason}</span>
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <button className="btn btn-sm" onClick={onDismiss}>{t("Dismiss")}</button>
                  <button className="btn btn-sm btn-primary" onClick={() => set({ release: suggestion.release })}>{t("Accept")}</button>
                </div>
              </div>
            ) : (
              <span className="tk-stn-meta">{t("Unplanned · pick one below")}</span>
            ),
            true,
          )}
          {station(4, t("ticket|Shipped"), <span className="tk-stn-meta faint">{t("Not yet")}</span>)}
        </ol>
        <dl className="tk-kvs">
          <div>
            <dt><label htmlFor="tk-rel">{t("Release")}</label></dt>
            <dd>
              <Choice id="tk-rel" className="select menu-select" label={t("Release")} value={tk.release} options={[{ value: '0.6.0', label: `v0.6.0 · ${t("release|Next")}` }, { value: '', label: t("Unplanned") }]} onChange={(v) => set({ release: v })} />
            </dd>
          </div>
          {tk.source === 'jira' && (
            <>
              <div>
                <dt><label htmlFor="tk-fix">{t("Fix versions")}</label></dt>
                <dd><FixVersions tk={tk} onSave={(v) => { set({ fixVersions: v }); flash(t("Fix versions changed")); }} /></dd>
              </div>
              <div>
                <dt>{t("ticket|Parent")}</dt>
                <dd>
                  {tk.parentKey ? (
                    <a className="ellipsis" style={{ display: 'block' }} href="#" title={t("Open {name} in {tracker}", { name: tk.parentKey, tracker: SRC.jira })} onClick={(e) => { e.preventDefault(); flash(t("Opens {name} in {tracker}", { name: tk.parentKey!, tracker: SRC.jira })); }}>
                      <span className="mono faint">{tk.parentKey}</span> {tk.parentTitle}
                    </a>
                  ) : (
                    <span className="faint">{t("None")}</span>
                  )}
                </dd>
              </div>
              <div>
                <dt>{t("Time left")}</dt>
                <dd className={tk.timeRemaining || tk.timeEstimate ? '' : 'faint'}>{tk.timeEstimate ? t("{done} of {total}", { done: tk.timeRemaining ?? '?', total: tk.timeEstimate }) : t("Not estimated")}</dd>
              </div>
            </>
          )}
          <div>
            <dt>{t("Tracker")}</dt>
            <dd className="muted">{SRC[tk.source]} · {tk.place}</dd>
          </div>
        </dl>
      </aside>
    </div>
  );
}

/** Jira fix versions, toggled in a menu that stays open and saved when it closes. */
function FixVersions({ tk, onSave }: { tk: Ticket; onSave: (v: string[]) => void }) {
  const m = useMenu();
  const [draft, setDraft] = useState<string[]>([]);
  const fix = tk.fixVersions ?? [];
  const close = () => {
    m.close();
    if (draft.length !== fix.length || draft.some((n) => !fix.includes(n))) onSave(VERSIONS.map(([v]) => v).filter((v) => draft.includes(v)));
  };
  return (
    <>
      <button id="tk-fix" className="select menu-select" aria-haspopup="menu" aria-expanded={!!m.at} aria-label={t("Fix versions")} onClick={(e) => { if (m.at) return close(); setDraft(fix); m.toggle(e); }}>
        <span className="ellipsis">{(m.at ? draft : fix).join(', ') || t("No fix versions")}</span>
        <Icon name="chevronDown" size={10} />
      </button>
      {m.at && (
        <Menu
          {...m.at}
          label={t("Fix versions")}
          onClose={close}
          items={VERSIONS.map(([v, released]) => ({ id: v, label: released ? t("{version} (released)", { version: v }) : v, icon: null, keep: true, hint: draft.includes(v) && <Icon name="check" size={13} />, run: () => setDraft((d) => (d.includes(v) ? d.filter((n) => n !== v) : [...d, v])) }))}
        />
      )}
    </>
  );
}
