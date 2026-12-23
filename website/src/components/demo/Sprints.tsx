import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { SprintBoard, SprintStat, SprintTicket, Stage, Work } from '../../../../src/api/types';
import { Icon } from '../../../../src/components/Icon';
import { assigneeName, downloadCsv } from '../../../../src/lib/format';
import { num as numeral, t, tn, tx, when } from '../../lib/t';
import { Ask, Card, day, FigStrip, heat, Key, LevelChip, niceMax, NoteLayout, PageNote, path, pct, r1, r2, rank, slug, span, ticks, tipAt, TipRow, weekday, type Cell, type Level, type Pt, type Qa } from './charts';
import { sprints as sprintsOf } from './sprintData';
import type { Pane } from './Analytics';
import { AssigneePicker, Avatar, Busy, Choice, Empty, Modal, Seg, useDemo, useLater } from './ui';

/** src/screens/Sprints.tsx over the made-up WEB board of ./sprintData: the same charts, tables and ticket view. */

type Unit = keyof Work;

const UNITS = (): { value: Unit; label: string }[] => [
  { value: 'points', label: t("Points") },
  { value: 'tickets', label: t("Tickets") },
  { value: 'hours', label: t("Hours") },
];
const COUNTS = ['4', '6', '8', '12'];
const STATUS = (): [SprintTicket['status'], string][] => [['todo', t("To do")], ['progress', t("In progress")], ['review', t("In review")], ['ready', t("Ready to merge")], ['done', t("ticket|Done")]];
/** Status blocks: not started in gray, then the series hue darkening along the workflow to done. */
const STATUS_FILL = ['var(--s-ctx)', 'color-mix(in srgb, var(--s1) 45%, var(--panel))', 'color-mix(in srgb, var(--s1) 62%, var(--panel))', 'color-mix(in srgb, var(--s1) 80%, var(--panel))', 'var(--s1)'];
/** Where time after the start goes, in workflow order: the statuses a ticket waits or works in, each with its name, the
 * same in a tooltip line and its CSV column. */
const STAGES = (): [Stage, string, string, string][] => [
  ['progress', t("In progress"), t("in progress"), t("In progress (h)")],
  ['review', t("In review"), t("in review"), t("In review (h)")],
  ['ready', t("Ready to merge"), t("ready to merge"), t("Ready to merge (h)")],
  ['waiting', t("Waiting or blocked"), t("waiting or blocked"), t("Waiting or blocked (h)")],
  ['todo', t("Sent back to do"), t("sent back to do"), t("Sent back to do (h)")],
];
const suggestions = () => [t("Will we finish this sprint on time?"), t("Why did velocity change since the previous sprint?"), t("Who has the most work left?"), t("Which tickets are at risk?"), t("Where do tickets wait the longest?"), t("Write a short sprint review.")];

const yes = (b: boolean) => (b ? t("yes") : t("no"));
/** Facts in a row, each with its own count: "5 completed, 3 not completed", with the language's comma. */
const commas = (items: string[]) => items.reduce((a, b) => (a ? t("{a}, {b}", { a, b }) : b), '');
/** "45%", the sign where the language puts it. */
const percent = (n: number) => t("{n}%", { n: numeral(n) });
/** Stage colors: the validated series hues in their order, gray for time sent back to do; and the ink on each. */
const STAGE_FILL = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s-ctx)'];
const STAGE_KEY = ['s1', 's2', 's3', 's4', 'ctx'];
const STAGE_INK = ['var(--bg)', 'var(--bg)', 'var(--fg)', 'var(--fg)', 'var(--fg)'];

/** "12 pts", "1 ticket", "40 h". */
function amount(v: number, u: Unit) {
  if (u === 'tickets') return tn(Math.round(v), "{n} ticket", "{n} tickets");
  if (u === 'hours') return hrs(Math.round(v));
  return tn(r1(v), "{n} pt", "{n} pts");
}
/** "40 h", "2.5 h". */
const hrs = (v: number) => t("{n} h", { n: numeral(v) });
/** The bare number, for axes and marks. */
const num = (v: number, u: Unit) => numeral(u === 'points' ? r1(v) : Math.round(v));
const unitName = (u: Unit) => ({ points: t("unit|pts"), hours: t("unit|h"), tickets: t("unit|tickets") })[u];

/** A sprint's number, for tight labels: "MNC Sprint 24" → "S24". */
function short(s: SprintStat) {
  const words = s.name.trim().split(/\s+/);
  const n = words.find((w) => /^\d+$/.test(w));
  const last = words[words.length - 1] ?? s.name;
  return n ? t("sprint|S{n}", { n }) : /\d/.test(last) ? last : s.name;
}

/** A running sprint not past its first working day: too soon to say how it goes. */
const early = (s: SprintStat) => s.state === 'active' && s.workdaysDone <= 1;

/** How a sprint is going: its burn rate, where that rate takes it by the end, and the rate finishing needs. */
function pace(s: SprintStat, u: Unit) {
  const done = s.completed[u];
  const total = s.committed[u];
  const left = Math.max(0, s.workdays - s.workdaysDone);
  const rate = done / Math.max(1, s.workdaysDone);
  const projected = Math.min(total, done + rate * left);
  const need = left > 0 ? (total - done) / left : 0;
  const share = total > 0 ? (s.state === 'closed' ? done : projected) / total : 1;
  // On track only when the pace finishes everything, so it never disagrees with the rate the burn rate tile asks for.
  const level: Level = share >= 0.995 ? 'good' : share >= 0.85 ? 'warn' : 'bad';
  return { done, total, left, rate, projected, need, level };
}

function sprintRows(sprints: SprintStat[]): Cell[][] {
  return [
    [t("Sprint"), t("State"), t("sprint|Start"), t("sprint|End"), t("sprint|Closed"), t("Committed tickets"), t("Committed points"), t("Committed hours"), t("Completed tickets"), t("Completed points"), t("Completed hours"), t("Completion % (tickets)"), t("Bugs fixed"), t("Bugs"), t("From earlier sprints (tickets)"), t("Added after the start (tickets)"), t("Estimate left over (h)"), t("Remaining estimate left over (h)")],
    ...sprints.map((x) => [x.name, x.state === 'active' ? t("sprint|active") : t("sprint|closed"), x.start, x.end, x.complete, x.committed.tickets, r2(x.committed.points), r2(x.committed.hours), x.completed.tickets, r2(x.completed.points), r2(x.completed.hours), pct(x.completed.tickets, x.committed.tickets), x.bugsFixed, x.bugs, x.carried.tickets, x.added.tickets, r2(x.leftEstimate), r2(x.leftRemaining)]),
  ];
}

function ticketRows(sprints: SprintStat[]): Cell[][] {
  return [
    [t("Sprint"), t("ticket|Key"), t("Title"), t("Type"), t("Assignee"), t("Status"), t("Completed in the sprint"), t("From an earlier sprint"), t("Added after the start"), t("Moved to a later sprint"), t("Points"), t("Estimate (h)"), t("Remaining (h)"), t("Started"), t("Done on"), t("Start to done (h)"), t("Open for (h)"), t("In progress (h)"), t("In review (h)"), t("Ready to merge (h)"), t("Waiting or blocked (h)"), t("Cancelled"), t("Commits"), t("Branches"), 'URL'],
    ...sprints.flatMap((x) =>
      x.tickets.map((t) => [
        x.name, t.key, t.title, t.kind, assigneeName(t.assignee), t.statusLabel, yes(t.completed), yes(t.carried), yes(t.added), yes(t.moved), t.points,
        t.estimate == null ? null : r2(t.estimate), t.remaining == null ? null : r2(t.remaining), t.startedAt?.slice(0, 10) ?? null, t.doneAt,
        t.cycleHours == null ? null : r2(t.cycleHours), t.ageHours == null ? null : r2(t.ageHours),
        r2(t.stages.progress ?? 0), r2(t.stages.review ?? 0), r2(t.stages.ready ?? 0), r2(t.stages.waiting ?? 0), yes(t.cancelled),
        t.code?.commits.length ?? 0, t.code?.branches.map((b) => b.name).join(' ') ?? '', t.url,
      ]),
    ),
  ];
}

/** The sprints of the WEB board. `focus`: a ticket key to open, from the Commits tab; `onDay` shows a day there;
 * `onWeekly` switches to the weekly view. */
export function Sprints({ lead, header, focus, onFocused, onDay, onWeekly, pane, onPicked }: { lead: ReactNode; header: (crumb?: string) => ReactNode; focus?: string | null; onFocused: () => void; onDay: (date: string) => void; onWeekly: () => void; pane: Pane; onPicked: () => void }) {
  const { flash, go } = useDemo();
  const later = useLater();
  const [count, setCount] = useState('6');
  const [unitPref, setUnit] = useState<Unit>('points');
  const [pick, setPick] = useState<number | null>(null);
  const [asking, setAsking] = useState(false);
  const [chat, setChat] = useState<Qa[]>([]);
  const [cell, setCell] = useState<{ name: string; sprint: SprintStat } | null>(null);
  const [opened, setOpened] = useState<{ key: string; sprint: number } | null>(null);
  const [syncing, setSyncing] = useState(false);
  // Tracker names of the people counted; empty means everyone.
  const [who, setWho] = useState<string[]>([]);
  const r = useMemo(() => sprintsOf(Number(count), who), [count, who]);
  const board = r.board;
  const sprints = board.sprints;
  const s = sprints.find((x) => x.id === pick) ?? [...sprints].reverse().find((x) => x.state === 'active') ?? sprints.at(-1);
  const prev = s && sprints[sprints.indexOf(s) - 1];
  // A unit no ticket has falls back to tickets.
  const has = (u: Unit) => u === 'tickets' || (u === 'points' ? r.points : r.hours);
  const unit: Unit = has(unitPref) ? unitPref : 'tickets';
  const open = (key: string, sprint: number) => setOpened({ key, sprint });
  // How long 85% of the tickets finished in the sprints shown took: an open ticket past it is at risk.
  const p85 = rank(sprints.flatMap((x) => x.tickets.flatMap((t) => (t.completed && t.cycleHours != null ? [t.cycleHours] : []))).sort((a, b) => a - b), 0.85);

  // A key picked on the Commits tab: its latest sprint shown, and the ticket open.
  useEffect(() => {
    if (!focus) return;
    const hit = [...sprints].reverse().find((x) => x.tickets.some((t) => t.key === focus));
    if (hit) {
      setPick(hit.id);
      setOpened({ key: focus, sprint: hit.id });
      onPicked();
    } else {
      flash(t("{key} is in none of the sprints shown", { key: focus }), true);
    }
    onFocused();
  }, [focus]);

  const controls = (
    <div className="map-bar ana-bar" data-detail={pane === 'detail' || undefined}>
      {lead}
      <Seg label={t("Count work in")} value={unit} onChange={setUnit} options={UNITS().filter((u) => has(u.value)).map((u): [Unit, string] => [u.value, u.label])} />
      <Choice className="select menu-select" style={{ height: 32 }} label={t("Sprints shown")} value={count} options={COUNTS.map((c) => ({ value: c, label: tn(Number(c), "Last {n} sprint", "Last {n} sprints") }))} onChange={(v) => { setCount(v); setPick(null); }} />
      <AssigneePicker everyone={r.assignees} who={who} onChange={setWho} />
      <span className="grow" />
      <span className="hint hide-narrow">{t("Synced {ago}", { ago: when('4 min ago') })}</span>
      <button className="btn btn-sm btn-icon" aria-label={t("Sync now")} title={t("Sync now · synced {ago}", { ago: when('4 min ago') })} onClick={() => { setSyncing(true); later(900, () => { setSyncing(false); flash(t("Synced with {tracker}", { tracker: 'Jira' })); }); }}>
        <Busy on={syncing}><Icon name="refresh" size={13} /></Busy>
      </button>
      <button className="btn btn-sm" disabled={!s} onClick={() => setAsking(true)}>
        <Icon name="sparkle" size={12} className="c-acc" />
        {t("Ask AI")}
      </button>
      <button className="btn btn-sm hide-narrow" onClick={() => downloadCsv(`gitnetix-sprint-tickets-${slug(board.name)}.csv`, ticketRows(board.sprints))}>
        <Icon name="download" size={12} />
        {t("Export CSV")}
      </button>
    </div>
  );

  let body: ReactNode;
  if (!s) {
    body = (
      <NoteLayout rail={t("Sprints")}>
        <PageNote title={t("No sprint found")} actions={<button className="btn btn-sm btn-primary" onClick={onWeekly}>{t("See tickets done per week")}</button>}>
          <p>{t("No Jira board holding these projects' tickets ran a sprint lately. Sprints come from Scrum boards in Jira Software; a Kanban team's work shows per week.")}</p>
        </PageNote>
      </NoteLayout>
    );
  } else {
    const shown = opened && sprints.find((x) => x.id === opened.sprint);
    const ticket = shown && shown.tickets.find((t) => t.key === opened.key);
    body = (
      <div className="body split ana">
        <SprintRail sprints={sprints} sel={s} u={unit} hours={r.hours} board={board.name} onPick={(id) => { setPick(id); onPicked(); }} active={pane === 'rail'} />
        <main className="detail ana-det spr" data-pane data-active={pane === 'detail'}>
          <Hero s={s} u={unit} />
          <Kpis s={s} prev={prev} sprints={sprints} u={unit} />
          <div className="spr-grid2">
            <Burndown s={s} u={unit} />
            <SprintPeople s={s} u={unit} onPick={(name) => setCell({ name, sprint: s })} />
          </div>
          <SprintList s={s} u={unit} p85={p85} onOpen={open} onTickets={() => go('tickets')} />
          <div className="spr-grid-even">
            <Makeup s={s} u={unit} points={r.points} />
            <Leftover sprints={sprints} sel={s} onPick={setPick} hasHours={r.hours} onOpen={open} />
          </div>
          <Velocity sprints={sprints} sel={s.id} onPick={setPick} u={unit} />
          <Cycle board={board} s={s} p85={p85} onOpen={open} />
          <People sprints={sprints} sel={s.id} u={unit} onCell={(name, sprint) => setCell({ name, sprint })} />
          <Tickets s={s} u={unit} p85={p85} onOpen={open} />
        </main>
        {asking && (
          <Ask
            title={t("Ask about {sprint}", { sprint: s.name })}
            sub={t("Answers come from the {board} sprints on screen", { board: board.name })}
            intro={t("Ask anything about these sprints, or start with one of these:")}
            suggestions={suggestions()}
            chat={chat}
            setChat={setChat}
            onClose={() => setAsking(false)}
            answer={(q) => answer(q, s, prev, sprints, unit, p85)}
          />
        )}
        {cell && <PersonSprint name={cell.name} s={cell.sprint} u={unit} onClose={() => setCell(null)} onOpen={open} />}
        {shown && ticket && <TicketModal t={ticket} s={shown} onClose={() => setOpened(null)} onDay={onDay} />}
      </div>
    );
  }
  return (
    <>
      {header(s?.name)}
      {controls}
      {body}
    </>
  );
}

/** What the AI CLI would say about the sprints on screen, for the suggested questions. */
function answer(q: string, s: SprintStat, prev: SprintStat | undefined, sprints: SprintStat[], u: Unit, p85: number | null) {
  const p = pace(s, u);
  const open = s.tickets.filter((t) => !t.completed && !t.cancelled);
  const left = (x: SprintStat['people'][number]) => x.committed[u] - x.completed[u];
  const people = [...s.people].sort((a, b) => left(b) - left(a));
  const biggest = [...open].sort((a, b) => (b.remaining ?? 0) - (a.remaining ?? 0)).slice(0, 3);
  const bullets = (lines: string[]) => lines.map((l) => `- ${l}`).join('\n');
  const [sprint, end] = [s.name, weekday(s.end)];
  switch (suggestions().indexOf(q)) {
    case 0: {
      if (s.state === 'closed') return t("{sprint} is closed: {percent}% of the committed work was completed, {left} left over.", { sprint, percent: numeral(pct(p.done, p.total)), left: amount(p.total - p.done, u) });
      const verdict = p.level === 'good' ? t("Yes, at this pace.") : p.level === 'warn' ? t("Probably not all of it.") : t("Not at this pace.");
      const say = [
        `**${verdict}**`,
        tn(s.workdays, "{sprint} burned {done} of {total} in {days} of {n} working day, {rate} a day.", "{sprint} burned {done} of {total} in {days} of {n} working days, {rate} a day.", { sprint, done: amount(p.done, u), total: amount(p.total, u), days: s.workdaysDone, rate: amount(p.rate, u) }),
        t("That leads to about {projected} by {end}.", { projected: amount(p.projected, u), end }),
        ...(p.need > p.rate ? [tn(p.left, "Finishing everything takes {need} a day over the {n} working day left.", "Finishing everything takes {need} a day over the {n} working days left.", { need: num(p.need, u) })] : []),
      ];
      return `${say.join(' ')}\n\n${t("The most work left sits in:")}\n${bullets(biggest.map((x) => t("**{key}** {title}: {status}, {hours} h remaining, {assignee}", { key: x.key, title: x.title, status: x.statusLabel, hours: x.remaining == null ? '?' : numeral(x.remaining), assignee: assigneeName(x.assignee) })))}`;
    }
    case 1: {
      if (!prev) return t("No earlier sprint is on screen to compare with. Show more sprints and ask again.");
      const running = s.state === 'active';
      const d = s.completed[u] - prev.completed[u];
      const v = { sprint, done: amount(s.completed[u], u), before: amount(prev.completed[u], u), previous: prev.name, change: `${d >= 0 ? '+' : '−'}${amount(Math.abs(d), u)}` };
      const facts = [
        prev.carried.tickets
          ? tn(s.carried.tickets, "{n} ticket came from earlier sprints, {amount}, against {before} before.", "{n} tickets came from earlier sprints, {amount}, against {before} before.", { amount: amount(s.carried[u], u), before: amount(prev.carried.tickets, 'tickets') })
          : tn(s.carried.tickets, "{n} ticket came from earlier sprints, {amount}.", "{n} tickets came from earlier sprints, {amount}.", { amount: amount(s.carried[u], u) }),
        tn(s.added.tickets, "{n} ticket joined after the start.", "{n} tickets joined after the start."),
        tn(s.bugsFixed, "{n} bug fixed, against {before}.", "{n} bugs fixed, against {before}.", { before: numeral(prev.bugsFixed) }),
      ];
      return `${running ? t("{sprint} has completed {done}, against {before} in {previous} ({change}).", v) : t("{sprint} completed {done}, against {before} in {previous} ({change}).", v)}\n\n${bullets(facts)}${running ? `\n\n${t("{sprint} is still running, so the gap can close by {end}.", { sprint, end })}` : ''}`;
    }
    case 2: {
      const lines = people.filter((x) => left(x) > 0).map((x) => t("**{name}**: {left} of {total}, {hours} h remaining", { name: assigneeName(x.name), left: amount(left(x), u), total: amount(x.committed[u], u), hours: numeral(Math.round(x.leftHours)) }));
      return `${t("Work not completed yet, per person:")}\n\n${bullets(lines.length ? lines : [t("No one: everything is completed.")])}`;
    }
    case 3: {
      const late = open.filter((t) => old(t, p85));
      const waiting = open.filter((t) => t.status === 'todo' && (t.estimate ?? 0) >= 8);
      const stage = (x: SprintTicket) => STAGES().find(([k]) => k === x.status)![2];
      return [
        late.length
          ? `${t("Open longer than 85% of the finished tickets took ({time}):", { time: span(p85!) })}\n${bullets(late.map((x) => t("**{key}** {title}: {time} since it started, {status}", { key: x.key, title: x.title, time: span(x.ageHours!), status: stage(x) })))}`
          : t("No open ticket has run longer than 85% of the finished ones."),
        ...(waiting.length ? [`${t("Not started, with a large estimate:")}\n${bullets(waiting.map((x) => t("**{key}** {title}: {hours} h, {assignee}", { key: x.key, title: x.title, hours: numeral(x.estimate!), assignee: assigneeName(x.assignee) })))}`] : []),
      ].join('\n\n');
    }
    case 4: {
      const done = sprints.flatMap((x) => x.tickets.filter((t) => t.completed && t.cycleHours != null));
      const avg = STAGES().map(([k, label]) => [label, done.reduce((a, t) => a + (t.stages[k] ?? 0), 0) / Math.max(1, done.length)] as const).sort((a, b) => b[1] - a[1]);
      return `${tn(done.length, "Over {n} completed ticket in the sprints shown, a ticket spends on average:", "Over {n} completed tickets in the sprints shown, a ticket spends on average:")}\n\n${bullets(avg.map(([label, h]) => t("{stage}: {time}", { stage: label, time: span(h) })))}\n\n${t("Waiting or blocked time is the part to cut first: it is time no one works on the ticket.")}`;
    }
    case 5: {
      const facts = [
        t("{done} completed of {total} ({percent}%)", { done: amount(s.completed[u], u), total: amount(s.committed[u], u), percent: numeral(pct(s.completed[u], s.committed[u])) }),
        tn(s.bugs, "{fixed} of {n} bug fixed", "{fixed} of {n} bugs fixed", { fixed: numeral(s.bugsFixed) }),
        tn(open.length, "{n} ticket not completed, {hours} h remaining", "{n} tickets not completed, {hours} h remaining", { hours: numeral(Math.round(s.leftRemaining)) }),
        commas([tn(s.added.tickets, "{n} ticket added after the start", "{n} tickets added after the start"), tn(s.carried.tickets, "{n} ticket carried in", "{n} tickets carried in")]),
      ];
      return `${s.goal ? t("**{sprint}**: {goal}", { sprint, goal: s.goal }) : `**${sprint}**`}\n\n${bullets(facts)}`;
    }
    default:
      return t("This demo answers the suggested questions. In Gitnetix, your AI CLI reads the sprints on screen and answers any question about them.");
  }
}

/** The sprints shown, newest first: each row is its velocity, completed in ink over committed in grey, marked at the average. */
function SprintRail({ sprints, sel: s, u, hours, board, onPick, active }: { sprints: SprintStat[]; sel: SprintStat; u: Unit; hours: boolean; board: string; onPick: (id: number) => void; active: boolean }) {
  const sel = s.id;
  const st = standing(s, u);
  const closed = sprints.filter((x) => x.state === 'closed');
  const avg = closed.length ? closed.reduce((a, x) => a + x.completed[u], 0) / closed.length : null;
  const max = Math.max(1e-9, ...sprints.map((x) => Math.max(x.committed[u], x.completed[u])));
  return (
    <section className="master ana-rail" data-pane data-active={active} aria-label={t("Sprints")}>
      {/* A phone opens on this list: the sprint on screen sums up above it. */}
      <div className="show-narrow ana-rail-head">
        <div className="ana-sum">
          <strong>{s.name}</strong>
          <span className="hint grow">{s.state === 'active' && s.workdaysDone > 0 ? t("day {n} of {total}", { n: Math.min(s.workdaysDone, s.workdays), total: s.workdays }) : `${day(s.start)} – ${day(s.complete ?? s.end)}`}</span>
          {st.waiting ? <span className="spr-level">{st.waiting}</span> : <LevelChip level={st.level} label={st.word} />}
        </div>
        <div className="spr-meters">
          <Meter label={t("Time gone")} value={pct(s.workdaysDone, s.workdays)} detail={tn(s.workdays, "{done} of {n} working day", "{done} of {n} working days", { done: s.workdaysDone })} kind="time" />
          <Meter label={t("Work done")} value={pct(st.p.done, st.p.total)} detail={t("{done} of {total}", { done: amount(st.p.done, u), total: amount(st.p.total, u) })} kind="work" />
        </div>
      </div>
      <div className="ana-rh">
        <h3>{t("Sprints")}</h3>
        <span className="hint">{board} · {unitName(u)}</span>
      </div>
      {[...sprints].reverse().map((x) => {
        const of = Math.max(x.committed[u], x.completed[u]);
        return (
          <button key={x.id} className="ana-sprint" aria-pressed={x.id === sel} aria-label={t("{name}: {done} completed of {total}", { name: x.name, done: amount(x.completed[u], u), total: amount(x.committed[u], u) })} onClick={() => onPick(x.id)}>
            <span className="ana-sprint-1">
              <strong>{x.name}</strong>
              <span className="hint grow ellipsis">{x.state === 'active' ? `${t("sprint|running")}${x.workdaysDone > 0 ? ` · ${t("day {n} of {total}", { n: Math.min(x.workdaysDone, x.workdays), total: x.workdays })}` : ''}` : `${day(x.start)} – ${day(x.complete ?? x.end)}`}</span>
              <span className="mono">{num(x.completed[u], u)} / {num(x.committed[u], u)}</span>
            </span>
            <span className="ana-vel" style={{ width: `${(of / max) * 100}%` }}>
              <span className="ana-vel-c" />
              <span className="ana-vel-d" style={{ width: `${(x.completed[u] / Math.max(1e-9, of)) * 100}%` }} />
              {avg != null && avg <= of && <span className="ana-vel-avg" style={{ left: `${(avg / of) * 100}%` }} />}
            </span>
            <span className="ana-sprint-3">
              <span>{t("{n}% done", { n: numeral(pct(x.completed[u], x.committed[u])) })}</span>
              <span>{tn(x.bugsFixed, "{n} bug fixed", "{n} bugs fixed")}</span>
              {hours && <span>{t("{n} h left over", { n: numeral(Math.round(x.leftEstimate)) })}</span>}
            </span>
          </button>
        );
      })}
      <div className="ana-legend">
        <span className="ana-key"><i />{t("Completed")}</span>
        <span className="ana-key"><i data-soft />{t("Committed")}</span>
        {avg != null && <span className="ana-key"><i data-dash />{tn(closed.length, "Average {amount}, {n} closed sprint", "Average {amount}, {n} closed sprints", { amount: amount(avg, u) })}</span>}
      </div>
    </section>
  );
}

/** Each person's share of the sprint: completed of committed, and a ring per ticket for where it stands. Picking one lists their tickets. */
function SprintPeople({ s, u, onPick }: { s: SprintStat; u: Unit; onPick: (name: string) => void }) {
  const people = [...s.people].sort((a, b) => b.committed[u] - a.committed[u] || a.name.localeCompare(b.name));
  return (
    <section className="ana-sec" aria-label={t("People")}>
      <div className="ana-sh">
        <div>
          <h2>{t("People")}</h2>
          <span className="hint">{t("Completed of committed in {sprint} · a ring per ticket", { sprint: s.name })}</span>
        </div>
      </div>
      {people.length === 0 && <Empty>{t("No ticket is assigned yet.")}</Empty>}
      {people.map((p) => {
        const mine = s.tickets.filter((t) => t.assignee === p.name && !t.cancelled);
        return (
          <button key={p.name} className="ana-pr" onClick={() => onPick(p.name)} aria-label={t("{name}: {done} completed of {total}", { name: assigneeName(p.name), done: amount(p.completed[u], u), total: amount(p.committed[u], u) })}>
            <Avatar name={assigneeName(p.name)} size={22} decorative />
            <span className="ana-pr-n">
              <span className="ellipsis">{assigneeName(p.name)}</span>
              <span className="ana-rings">{mine.map((t) => <span key={t.key} className="tk-ring" data-status={t.completed ? 'done' : t.status} title={`${t.key} · ${t.statusLabel}`} />)}</span>
            </span>
            <span className="ana-meter"><span style={{ width: `${pct(p.completed[u], p.committed[u])}%` }} /></span>
            <span className="mono ana-pr-v"><b>{num(p.completed[u], u)}</b> / {amount(p.committed[u], u)}</span>
          </button>
        );
      })}
    </section>
  );
}

function Meter({ label, value, detail, kind }: { label: string; value: number; detail: string; kind: 'time' | 'work' }) {
  return (
    <div className="spr-meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-valuetext={t("{n}%, {detail}", { n: numeral(value), detail })}>
      <div className="row" style={{ margin: 0, gap: 8 }}>
        <span className="muted grow">{label}</span>
        <strong>{percent(value)}</strong>
        <span className="faint">{detail}</span>
      </div>
      <span className={`spr-track ${kind}`}>
        <span style={{ width: `${Math.min(100, value)}%` }} />
      </span>
    </div>
  );
}

/** How a sprint stands in a word: its pace's level, or why there is none yet (`waiting`). */
function standing(s: SprintStat, u: Unit) {
  const p = pace(s, u);
  const running = s.state === 'active';
  const word = (running ? { good: t("On track"), warn: t("At risk"), bad: t("sprint|Behind") } : { good: t("sprint|Completed"), warn: t("Mostly done"), bad: t("Fell short") })[p.level];
  const waiting = early(s) ? (s.workdaysDone === 0 ? t("Starts {day}", { day: weekday(s.start) }) : t("First working day")) : null;
  return { p, level: p.level, word, waiting };
}

/** The sprint on screen: dates, goal, time gone against work done, and where its pace leads. */
function Hero({ s, u }: { s: SprintStat; u: Unit }) {
  const p = pace(s, u);
  const running = s.state === 'active';
  const word = standing(s, u).word;
  const left = p.total - p.done;
  const moved = s.tickets.filter((t) => t.moved).length;
  // Not past its first working day yet: no pace to read.
  const waiting = early(s);
  const estimated = u !== 'hours' && s.committed.hours > 0;
  const v = { day: weekday(s.start), planned: amount(p.total, u), estimated: amount(s.committed.hours, 'hours'), done: amount(p.done, u), left: amount(left, u), percent: numeral(pct(p.done, p.total)) };
  const text = waiting
    ? s.workdaysDone === 0
      ? estimated
        ? t("Starts {day} with {planned} planned and {estimated} estimated.", v)
        : t("Starts {day} with {planned} planned.", v)
      : p.done > 0
      ? estimated
        ? t("First working day, with {planned} planned and {estimated} estimated and {done} done already.", v)
        : t("First working day, with {planned} planned and {done} done already.", v)
      : estimated
      ? t("First working day, with {planned} planned and {estimated} estimated.", v)
      : t("First working day, with {planned} planned.", v)
    : running
    ? p.left > 0
      ? `${t("At {rate} a working day, about {projected} of {total} will be done by {end}.", { rate: amount(p.rate, u), projected: amount(p.projected, u), total: amount(p.total, u), end: day(s.end, { weekday: 'long', month: 'long', day: 'numeric' }) })}${p.need > p.rate + 1e-9 ? ` ${t("Finishing everything takes {n} a day.", { n: amount(p.need, u) })}` : ''}`
      : t("Last working day, with {left} still to do.", v)
    : moved
    ? left > 0
      ? tn(moved, "{percent}% of the committed work was completed, {left} left over, and {n} ticket moved on to a later sprint.", "{percent}% of the committed work was completed, {left} left over, and {n} tickets moved on to a later sprint.", v)
      : tn(moved, "{percent}% of the committed work was completed, and {n} ticket moved on to a later sprint.", "{percent}% of the committed work was completed, and {n} tickets moved on to a later sprint.", v)
    : left > 0
    ? t("{percent}% of the committed work was completed, {left} left over.", v)
    : t("{percent}% of the committed work was completed.", v);
  return (
    <section className="spr-hero" aria-label={t("Sprint")}>
      <div className="row wrap" style={{ alignItems: 'flex-start', gap: 16, margin: 0 }}>
        <div className="col grow" style={{ gap: 6, minWidth: 0 }}>
          <div className="row" style={{ gap: 10, margin: 0 }}>
            <h2 className="spr-title">{s.name}</h2>
            <span className="tag">{running ? t("sprint|Running") : t("sprint|Closed")}</span>
          </div>
          <span className="muted">
            {day(s.start)} – {day(s.complete ?? s.end)} · {running && s.workdaysDone > 0 ? t("working day {n} of {total}", { n: Math.min(s.workdaysDone, s.workdays), total: s.workdays }) : tn(s.workdays, "{n} working day", "{n} working days")}
          </span>
          {s.goal && (
            <span className="spr-goal">
              <Icon name="flag" size={13} />
              {s.goal}
            </span>
          )}
        </div>
        {waiting ? <span className="spr-level">{s.workdaysDone === 0 ? t("Starts {day}", { day: weekday(s.start) }) : t("First working day")}</span> : <LevelChip level={p.level} label={word} />}
      </div>
      <div className="spr-meters">
        <Meter label={t("Time gone")} value={pct(s.workdaysDone, s.workdays)} detail={tn(s.workdays, "{done} of {n} working day", "{done} of {n} working days", { done: s.workdaysDone })} kind="time" />
        <Meter label={t("Work done")} value={pct(p.done, p.total)} detail={t("{done} of {total}", { done: amount(p.done, u), total: amount(p.total, u) })} kind="work" />
      </div>
      <p className="spr-say">{text}</p>
    </section>
  );
}

interface Delta {
  text: string;
  /** Up, down, or none. */
  dir: number;
  /** Whether the change is good news; undefined when neither. */
  good?: boolean;
}

/** The sprint's figures, each against the sprint before when that comparison is fair. */
function Kpis({ s, prev, sprints, u }: { s: SprintStat; prev?: SprintStat; sprints: SprintStat[]; u: Unit }) {
  const closed = sprints.filter((x) => x.state === 'closed');
  const avg = closed.length ? closed.reduce((a, x) => a + x.completed[u], 0) / closed.length : 0;
  const p = pace(s, u);
  const running = s.state === 'active';
  // A running sprint is still filling up: shown next to the last one's total, not as a change from it.
  const change = (now: number, before: number, fmt: (v: number) => string, upGood = true): Delta => {
    const d = now - before;
    if (running) return { text: t("{value} in {sprint}", { value: fmt(before), sprint: short(prev!) }), dir: 0 };
    if (Math.abs(d) < 0.05) return { text: t("Same vs {sprint}", { sprint: short(prev!) }), dir: 0 };
    return { text: t("{change} vs {sprint}", { change: `${d > 0 ? '+' : '−'}${fmt(Math.abs(d))}`, sprint: short(prev!) }), dir: Math.sign(d), good: d > 0 === upGood };
  };
  const notDone = s.tickets.filter((t) => !t.completed && !t.cancelled).length;
  const tiles: { label: string; value: string; delta: Delta }[] = [
    { label: running ? t("Velocity so far") : t("Velocity"), value: amount(s.completed[u], u), delta: prev ? change(s.completed[u], prev.completed[u], (v) => amount(v, u)) : { text: t("No earlier sprint shown"), dir: 0 } },
    { label: t("Average velocity"), value: amount(avg, u), delta: { text: closed.length ? tn(closed.length, "Over {n} closed sprint", "Over {n} closed sprints") : t("No closed sprint yet"), dir: 0 } },
    {
      label: t("Burn rate"),
      value: t("{amount}/day", { amount: amount(p.rate, u) }),
      delta: early(s) ? { text: t("{n}/day to finish on time", { n: num(s.committed[u] / Math.max(1, s.workdays), u) }), dir: 0 } : running && p.left > 0 ? { text: t("{n}/day needed to finish", { n: num(p.need, u) }), dir: 0, good: p.rate + 1e-9 >= p.need } : { text: t("Per working day"), dir: 0 },
    },
    { label: t("Bugs fixed"), value: numeral(s.bugsFixed), delta: prev ? change(s.bugsFixed, prev.bugsFixed, numeral) : { text: tn(s.bugs, "Of {n} bug in the sprint", "Of {n} bugs in the sprint"), dir: 0 } },
    {
      label: running ? t("Completion so far") : t("Completion"),
      value: percent(pct(s.completed[u], s.committed[u])),
      delta: prev ? change(pct(s.completed[u], s.committed[u]), pct(prev.completed[u], prev.committed[u]), (v) => percent(Math.round(v))) : { text: t("{done} of {total}", { done: amount(s.completed[u], u), total: amount(s.committed[u], u) }), dir: 0 },
    },
    { label: t("Estimate left over"), value: amount(s.leftEstimate, 'hours'), delta: { text: tn(notDone, "{hours} h remaining on {n} open ticket", "{hours} h remaining on {n} open tickets", { hours: numeral(Math.round(s.leftRemaining)) }), dir: 0 } },
  ];
  return <FigStrip items={tiles.map((t) => ({ label: t.label, value: t.value, sub: t.delta.text, good: t.delta.good }))} />;
}

/** Work left at the end of each day against the ideal line, with the stretch behind it shaded and the pace carried on to the end. */
function Burndown({ s, u }: { s: SprintStat; u: Unit }) {
  const [hi, setHi] = useState(-1);
  const days = s.burndown;
  const n = Math.max(1, days.length);
  const start = s.scopeStart[u];
  const seen = days.filter((d) => d.remaining);
  const now = seen.length - 1;
  const running = s.state === 'active';
  const max = niceMax(Math.max(1e-9, start, ...days.map((d) => Math.max(d.remaining?.[u] ?? 0, d.scope?.[u] ?? 0, d.ideal[u]))));
  const X = (i: number) => ((i + 1) / n) * 100;
  const Y = (v: number) => 100 - (v / max) * 100;
  // A past day's point is its end; today's is what is done so far, so it sits at today's start, where the ideal line also starts the day.
  const XP = (i: number) => (running && i === seen.length - 1 ? (i / n) * 100 : X(i));
  const idealAt = (i: number) => (running && i === seen.length - 1 ? (i === 0 ? start : days[i - 1].ideal[u]) : days[i].ideal[u]);
  const actual: Pt[] = [[0, Y(start)], ...seen.map((d, i): Pt => [XP(i), Y(d.remaining![u])])];
  const ideal: Pt[] = [[0, Y(start)], ...days.map((d, i): Pt => [X(i), Y(d.ideal[u])])];
  const scope: Pt[] = [[0, Y(start)], ...seen.map((d, i): Pt => [X(i), Y(d.scope![u])])];
  const scopeMoved = seen.some((d) => Math.abs(d.scope![u] - start) > 1e-9);
  const p = pace(s, u);
  const last = now >= 0 ? seen[now].remaining![u] : start;
  const forecast: Pt[] | null = running && now >= 0 && now < days.length - 1 && !early(s) ? [[XP(now), Y(last)], [X(days.length - 1), Y(Math.max(0, last - p.rate * p.left))]] : null;
  const gapAt = (i: number) => (days[i].remaining ? days[i].remaining![u] - idealAt(i) : 0);
  const behind = seen.some((_, i) => gapAt(i) > 1e-9);
  const nowGap = now >= 0 ? gapAt(now) : 0;
  const titles = new Map(s.tickets.map((t) => [t.key, t.title]));
  // First and last day, and evenly spaced ones between that keep clear of the last.
  const step = Math.max(1, Math.ceil((days.length - 1) / 6));
  const marks = [...Array.from({ length: days.length }, (_, i) => i).filter((i) => i % step === 0 && i < days.length - 1 - step / 2), days.length - 1].filter((i) => i >= 0);
  const h = hi >= 0 ? days[hi] : null;
  const area = `${path(actual)}L${actual[actual.length - 1][0].toFixed(2)},100L0,100Z`;
  const rows: Cell[][] = [
    [t("Date"), { points: t("Work left (pts)"), hours: t("Work left (h)"), tickets: t("Work left (tickets)") }[u], { points: t("Ideal (pts)"), hours: t("Ideal (h)"), tickets: t("Ideal (tickets)") }[u], { points: t("Scope (pts)"), hours: t("Scope (h)"), tickets: t("Scope (tickets)") }[u], t("Completed that day")],
    ...days.map((d) => [d.date, d.remaining ? r2(d.remaining[u]) : null, r2(d.ideal[u]), d.scope ? r2(d.scope[u]) : null, d.done.join(' ')]),
  ];
  const status = now < 0 || early(s) ? null : nowGap > 0.05 ? <LevelChip level="warn" label={t("{amount} behind", { amount: amount(nowGap, u) })} /> : <LevelChip level="good" label={nowGap < -0.05 ? t("{amount} ahead", { amount: amount(-nowGap, u) }) : t("On the line")} />;
  const summary = { left: amount(last, u), total: amount(start, u), sprint: s.name };
  return (
    <Card title={t("Burndown")} hint={t("Work left at the end of each day, against an even burn over the working days")} rows={rows} file={`gitnetix-burndown-${slug(s.name)}.csv`} right={status}>
      <div className="spr-legend">
        <Key kind="line" label={t("Work left")} />
        <Key kind="ideal" label={t("Ideal")} />
        {forecast && <Key kind="forecast" label={t("At this pace")} />}
        {scopeMoved && <Key kind="scope" label={t("Scope")} />}
        {behind && <Key kind="behind" label={t("Behind the ideal")} />}
      </div>
      <div className="chart spr-chart tall" role="group" aria-label={behind ? t("Burndown of {sprint}: {left} left of {total}, behind the ideal line at times.", summary) : t("Burndown of {sprint}: {left} left of {total}.", summary)}>
        <div className="chart-y">{ticks(max).map((t) => <span key={t.top} style={{ top: `${t.top}%` }}>{num(t.v, u)}</span>)}</div>
        <div className="chart-plot spr-plot" onMouseLeave={() => setHi(-1)}>
          {ticks(max).map((t) => <div key={t.top} className="spr-grid" style={{ top: `${t.top}%` }} />)}
          <svg className="spr-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
            <defs>
              <clipPath id={`spr-above-${s.id}`}>
                <path d={`${path(ideal)}L100,0L0,0Z`} />
              </clipPath>
            </defs>
            {days.map((d, i) => d.weekend && <rect key={d.date} className="spr-weekend" x={(i / n) * 100} y={0} width={100 / n} height={100} />)}
            <path className="spr-area" d={area} />
            <path className="spr-behind" d={area} clipPath={`url(#spr-above-${s.id})`} />
            {scopeMoved && <path className="spr-scope" d={path(scope)} />}
            <path className="spr-ideal" d={path(ideal)} />
            {forecast && <path className="spr-forecast" d={path(forecast)} />}
            <path className="spr-line" d={path(actual)} />
          </svg>
          {running && s.workdaysDone > 0 && now >= 0 && now < days.length - 1 && (
            <div className="spr-today" style={{ left: `${XP(now)}%` }}>
              <span>{t("Today")}</span>
            </div>
          )}
          {now >= 0 && hi < 0 && <span className="spr-dot" style={{ left: `${XP(now)}%`, top: `${Y(last)}%` }} />}
          {h && (
            <>
              <div className="spr-cross" style={{ left: `${h.remaining ? XP(hi) : X(hi)}%` }} />
              <span className="spr-dot ideal" style={{ left: `${h.remaining ? XP(hi) : X(hi)}%`, top: `${Y(h.remaining ? idealAt(hi) : h.ideal[u])}%` }} />
              {h.remaining && <span className="spr-dot" style={{ left: `${XP(hi)}%`, top: `${Y(h.remaining[u])}%` }} />}
            </>
          )}
          {days.map((d, i) => (
            <button
              key={d.date}
              className="spr-hit"
              style={{ left: `${(i / n) * 100}%`, width: `${100 / n}%` }}
              aria-label={d.remaining ? t("{day}: {left} left, ideal {ideal}", { day: weekday(d.date), left: amount(d.remaining[u], u), ideal: amount(d.ideal[u], u) }) : t("{day}: still to come, ideal {ideal}", { day: weekday(d.date), ideal: amount(d.ideal[u], u) })}
              onMouseEnter={() => setHi(i)}
              onFocus={() => setHi(i)}
              onBlur={() => setHi(-1)}
            />
          ))}
          {h && (
            <div className="chart-tip" style={tipAt(hi, n)}>
              <strong>{running && hi === now ? t("Today so far, {day}", { day: weekday(h.date) }) : weekday(h.date)}{h.weekend ? ` · ${t("weekend")}` : ''}</strong>
              {h.remaining && <TipRow kind="line" value={amount(h.remaining[u], u)} label={t("work|left")} />}
              <TipRow kind="ideal" value={amount(h.remaining ? idealAt(hi) : h.ideal[u], u)} label={running && hi === now ? t("ideal at the start of today") : t("ideal")} />
              {h.remaining &&
                (gapAt(hi) > 0.05 ? (
                  <span className="row c-warn" style={{ gap: 6, margin: 0 }}><Icon name="alert" size={11} />{t("Behind the ideal by {amount}", { amount: amount(gapAt(hi), u) })}</span>
                ) : gapAt(hi) < -0.05 ? (
                  <span className="row c-add" style={{ gap: 6, margin: 0 }}><Icon name="check" size={11} />{t("Ahead of the ideal by {amount}", { amount: amount(-gapAt(hi), u) })}</span>
                ) : (
                  <span className="faint">{t("On the ideal line")}</span>
                ))}
              {!h.remaining && <span className="faint">{t("Still to come")}</span>}
              {h.done.length > 0 && (
                <div className="col" style={{ gap: 3 }}>
                  <span className="muted">{t("Completed that day")}</span>
                  {h.done.slice(0, 4).map((k) => (
                    <span key={k} className="ellipsis" style={{ fontSize: 11 }}>
                      <span className="mono">{k}</span> <span className="muted">{titles.get(k)}</span>
                    </span>
                  ))}
                  {h.done.length > 4 && <span className="faint">{tn(h.done.length - 4, "+{n} more", "+{n} more")}</span>}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="chart-x">
          {marks.map((i, j) => (
            <span key={i} style={{ left: `${((i + 0.5) / n) * 100}%`, transform: `translateX(${j === 0 ? '-20%' : j === marks.length - 1 ? '-80%' : '-50%'})` }}>{day(days[i].date)}</span>
          ))}
        </div>
      </div>
    </Card>
  );
}

/** Committed and completed work per sprint around the average, and the bugs fixed in each below. */
function Velocity({ sprints, sel, onPick, u }: { sprints: SprintStat[]; sel: number; onPick: (id: number) => void; u: Unit }) {
  const [hi, setHi] = useState(-1);
  const n = sprints.length;
  const closed = sprints.filter((x) => x.state === 'closed');
  const avg = closed.length ? closed.reduce((a, x) => a + x.completed[u], 0) / closed.length : null;
  const max = niceMax(Math.max(1e-9, ...sprints.map((x) => Math.max(x.committed[u], x.completed[u]))));
  const bugMax = Math.max(1, ...sprints.map((x) => x.bugsFixed));
  const byDone = [...closed].sort((a, b) => b.completed[u] - a.completed[u]);
  const [best, low] = [byDone[0], byDone.at(-1)];
  const h = hi >= 0 ? sprints[hi] : null;
  const hover = (i: number) => ({ onMouseEnter: () => setHi(i), onFocus: () => setHi(i), onBlur: () => setHi(-1) });
  const off = h && avg != null ? numeral(pct(Math.abs(h.completed[u] - avg), avg)) : '';
  return (
    <Card title={t("Velocity and bugs fixed")} hint={t("Work completed per sprint against the work committed. Pick a sprint to look at it.")} rows={sprintRows(sprints)} file="gitnetix-velocity.csv">
      <div className="spr-legend">
        <Key kind="ctx" label={t("Committed")} />
        <Key kind="s1" label={t("Completed")} />
        {avg != null && <Key kind="avg" label={t("Average {amount}", { amount: amount(avg, u) })} />}
        <Key kind="s3" label={t("Bugs fixed")} />
      </div>
      <div className="chart spr-chart tall">
        <div className="chart-y">{ticks(max).map((t) => <span key={t.top} style={{ top: `${t.top}%` }}>{num(t.v, u)}</span>)}</div>
        <div className="chart-plot spr-plot spr-bars" onMouseLeave={() => setHi(-1)}>
          {ticks(max).map((t) => <div key={t.top} className="spr-grid" style={{ top: `${t.top}%` }} />)}
          {avg != null && <div className="spr-avg" style={{ bottom: `${(avg / max) * 100}%` }} />}
          {sprints.map((x, i) => {
            const low = avg != null && x.state === 'closed' && x.completed[u] < avg * 0.8;
            return (
              <button key={x.id} className={`spr-slot${x.id === sel ? ' sel' : ''}${hi >= 0 && hi !== i ? ' dim' : ''}`} aria-pressed={x.id === sel} aria-label={tn(x.bugsFixed, "{name}: {done} completed of {total}, {n} bug fixed", "{name}: {done} completed of {total}, {n} bugs fixed", { name: x.name, done: amount(x.completed[u], u), total: amount(x.committed[u], u) })} onClick={() => onPick(x.id)} {...hover(i)}>
                <span className="spr-bar ctx" style={{ height: `${(x.committed[u] / max) * 100}%` }} />
                <span className={`spr-bar s1${x.state === 'active' ? ' running' : ''}`} style={{ height: `${(x.completed[u] / max) * 100}%` }}>
                  {low && <span className="spr-flag"><Icon name="alert" size={11} /></span>}
                </span>
              </button>
            );
          })}
          {h && (
            <div className="chart-tip" style={tipAt(hi, n)}>
              <div className="row" style={{ margin: 0 }}>
                <strong className="grow">{h.name}</strong>
                <span className="faint">{day(h.start)} – {day(h.complete ?? h.end)}</span>
              </div>
              <TipRow kind="s1" value={amount(h.completed[u], u)} label={h.state === 'active' ? t("completed so far") : t("completed")} />
              <TipRow kind="ctx" value={amount(h.committed[u], u)} label={`${t("committed")} · ${t("{n}% done", { n: numeral(pct(h.completed[u], h.committed[u])) })}`} />
              <TipRow kind="s3" value={numeral(h.bugsFixed)} label={tn(h.bugs, "of {n} bug fixed", "of {n} bugs fixed")} />
              {avg != null && h.state === 'closed' && (
                <span className={`row ${h.completed[u] < avg * 0.8 ? 'c-warn' : 'muted'}`} style={{ gap: 6, margin: 0 }}>
                  {h.completed[u] < avg * 0.8 && <Icon name="alert" size={11} />}
                  {Math.abs(h.completed[u] - avg) < 0.05 ? t("On the average") : h.completed[u] > avg ? t("{n}% above the average", { n: off }) : t("{n}% below the average", { n: off })}
                </span>
              )}
              {h.carried.tickets > 0 && <span className="faint">{tn(h.carried.tickets, "{n} ticket from an earlier sprint", "{n} tickets from an earlier sprint")}</span>}
              {h.added.tickets > 0 && <span className="faint">{tn(h.added.tickets, "{n} ticket added after the start", "{n} tickets added after the start")}</span>}
            </div>
          )}
        </div>
        <span className="spr-mini-y">{t("Bugs")}</span>
        <div className="spr-mini" onMouseLeave={() => setHi(-1)}>
          {sprints.map((x, i) => (
            <div key={x.id} className={`spr-mini-slot${hi >= 0 && hi !== i ? ' dim' : ''}`} onMouseEnter={() => setHi(i)}>
              <span className="spr-mini-v">{x.bugsFixed}</span>
              <span className="spr-bar s3" style={{ height: `calc((100% - 16px) * ${x.bugsFixed / bugMax})` }} />
            </div>
          ))}
        </div>
        <div className="spr-xl">{sprints.map((x) => <span key={x.id} className={x.id === sel ? 'sel' : undefined} title={x.name}>{short(x)}</span>)}</div>
      </div>
      {best && low && (
        <dl className="spr-facts three">
          <div>
            <dt><Icon name="chevronUp" size={11} />{t("Best sprint")}</dt>
            <dd>{short(best)} · {amount(best.completed[u], u)}</dd>
          </div>
          <div>
            <dt><Icon name="chevronDown" size={11} />{t("Lowest sprint")}</dt>
            <dd>{short(low)} · {amount(low.completed[u], u)}</dd>
          </div>
          <div>
            <dt><Icon name="check" size={11} />{t("Average completion")}</dt>
            <dd>{t("{n}% of the committed work", { n: numeral(pct(closed.reduce((a, x) => a + x.completed[u], 0), closed.reduce((a, x) => a + x.committed[u], 0))) })}</dd>
          </div>
        </dl>
      )}
    </Card>
  );
}

/** Estimated hours of the tickets not completed in each sprint, and the biggest of them in the sprint on screen. */
function Leftover({ sprints, sel, onPick, hasHours, onOpen }: { sprints: SprintStat[]; sel: SprintStat; onPick: (id: number) => void; hasHours: boolean; onOpen: (key: string, sprint: number) => void }) {
  const [hi, setHi] = useState(-1);
  const n = sprints.length;
  const max = niceMax(Math.max(1e-9, ...sprints.map((x) => Math.max(x.leftEstimate, x.leftRemaining))));
  const avg = sprints.reduce((a, x) => a + x.leftEstimate, 0) / Math.max(1, n);
  const open = sel.tickets.filter((t) => !t.completed && !t.cancelled).sort((a, b) => (b.estimate ?? 0) - (a.estimate ?? 0));
  const h = hi >= 0 ? sprints[hi] : null;
  const rows: Cell[][] = [
    [t("Sprint"), t("Tickets not completed"), t("Estimate left over (h)"), t("Remaining estimate now (h)"), t("Moved to a later sprint")],
    ...sprints.map((x) => [x.name, x.tickets.filter((t) => !t.completed && !t.cancelled).length, r2(x.leftEstimate), r2(x.leftRemaining), x.tickets.filter((t) => t.moved).length]),
  ];
  return (
    <Card title={t("Estimated hours left over")} hint={t("Original estimate of the tickets each sprint did not complete, and what remains of it today")} rows={rows} file="gitnetix-hours-left-over.csv">
      {!hasHours ? (
        <Empty>{t("No ticket in these sprints has an original estimate. Fill in Jira's time tracking to see the hours left over here.")}</Empty>
      ) : (
        <>
          <div className="spr-legend">
            <Key kind="s2" label={t("Estimate left over")} />
            <Key kind="s2 soft" label={t("Remaining now")} />
          </div>
          <div className="chart spr-chart">
            <div className="chart-y">{ticks(max).map((t) => <span key={t.top} style={{ top: `${t.top}%` }}>{num(t.v, 'hours')}</span>)}</div>
            <div className="chart-plot spr-plot spr-bars" onMouseLeave={() => setHi(-1)}>
              {ticks(max).map((t) => <div key={t.top} className="spr-grid" style={{ top: `${t.top}%` }} />)}
              {sprints.map((x, i) => (
                <button key={x.id} className={`spr-slot${x.id === sel.id ? ' sel' : ''}${hi >= 0 && hi !== i ? ' dim' : ''}`} aria-pressed={x.id === sel.id} aria-label={t("{sprint}: {estimated} h estimated and {remaining} h remaining on the tickets not completed", { sprint: x.name, estimated: numeral(Math.round(x.leftEstimate)), remaining: numeral(Math.round(x.leftRemaining)) })} onClick={() => onPick(x.id)} onMouseEnter={() => setHi(i)} onFocus={() => setHi(i)} onBlur={() => setHi(-1)}>
                  <span className="spr-bar s2" style={{ height: `${(x.leftEstimate / max) * 100}%` }}>
                    {n > 1 && x.leftEstimate > avg * 1.5 && <span className="spr-flag"><Icon name="alert" size={11} /></span>}
                  </span>
                  <span className="spr-bar s2 soft" style={{ height: `${(x.leftRemaining / max) * 100}%` }} />
                </button>
              ))}
              {h && (
                <div className="chart-tip" style={tipAt(hi, n)}>
                  <strong>{h.name}</strong>
                  <TipRow kind="s2" value={hrs(r1(h.leftEstimate))} label={t("estimated, not completed")} />
                  <TipRow kind="s2 soft" value={hrs(r1(h.leftRemaining))} label={t("remaining on them now")} />
                  <span className="muted">{commas([tn(h.tickets.filter((x) => !x.completed && !x.cancelled).length, "{n} ticket not completed", "{n} tickets not completed"), ...(h.state === 'closed' ? [tn(h.tickets.filter((x) => x.moved).length, "tickets|{n} moved on", "tickets|{n} moved on")] : [])])}</span>
                  {n > 1 && h.leftEstimate > avg * 1.5 && <span className="row c-warn" style={{ gap: 6, margin: 0 }}><Icon name="alert" size={11} />{t("{n}% more than the average", { n: numeral(pct(h.leftEstimate - avg, avg)) })}</span>}
                </div>
              )}
            </div>
            <div className="spr-xl">{sprints.map((x) => <span key={x.id} className={x.id === sel.id ? 'sel' : undefined} title={x.name}>{short(x)}</span>)}</div>
          </div>
          <div className="col" style={{ gap: 6 }}>
            <span className="muted spr-label">{t("Biggest open estimates in {sprint}", { sprint: short(sel) })}</span>
            {open.length === 0 && <span className="faint">{t("Every ticket was completed.")}</span>}
            {open.slice(0, 4).map((tk) => (
              <div key={tk.key} className="spr-left-row">
                <button className="spr-keylink" onClick={() => onOpen(tk.key, sel.id)} title={t("See the ticket")}>{tk.key}</button>
                <span className="ellipsis grow" title={tk.title}>{tk.title}</span>
                <Avatar name={assigneeName(tk.assignee)} size={18} />
                <span className="mono faint">{tk.estimate == null ? t("no estimate") : hrs(r1(tk.estimate))}{tk.remaining != null && tk.estimate != null ? ` · ${t("{n} h left", { n: numeral(r1(tk.remaining)) })}` : ''}</span>
              </div>
            ))}
            {open.length > 4 && <span className="faint">{tn(open.length - 4, "+ {n} more in the ticket list below", "+ {n} more in the ticket list below")}</span>}
          </div>
        </>
      )}
    </Card>
  );
}

/** What each person completed of the work assigned to them, sprint by sprint: darker is more complete. */
function People({ sprints, sel, u, onCell }: { sprints: SprintStat[]; sel: number; u: Unit; onCell: (name: string, s: SprintStat) => void }) {
  const [hi, setHi] = useState<{ name: string; s: SprintStat; box: DOMRect } | null>(null);
  const totals = new Map<string, { done: number; total: number; tickets: number }>();
  for (const x of sprints) {
    for (const p of x.people) {
      const t = totals.get(p.name) ?? { done: 0, total: 0, tickets: 0 };
      t.done += p.completed[u];
      t.total += p.committed[u];
      t.tickets += p.committed.tickets;
      totals.set(p.name, t);
    }
  }
  const order = [...totals].sort((a, b) => b[1].done - a[1].done || b[1].tickets - a[1].tickets || a[0].localeCompare(b[0]));
  const rows: Cell[][] = [
    [t("Person"), t("Sprint"), t("Committed tickets"), t("Completed tickets"), t("Committed points"), t("Completed points"), t("Committed hours"), t("Completed hours"), { points: t("Completion % (pts)"), hours: t("Completion % (h)"), tickets: t("Completion % (tickets)") }[u], t("Bugs fixed"), t("Remaining hours not completed")],
    ...order.flatMap(([name]) =>
      sprints.flatMap((x) => {
        const p = x.people.find((y) => y.name === name);
        return p ? [[assigneeName(name), x.name, p.committed.tickets, p.completed.tickets, r2(p.committed.points), r2(p.completed.points), r2(p.committed.hours), r2(p.completed.hours), pct(p.completed[u], p.committed[u]), p.bugsFixed, r2(p.leftHours)]] : [];
      }),
    ),
  ];
  const ratio = (p: SprintStat['people'][number]) => (p.committed[u] > 0 ? p.completed[u] / p.committed[u] : p.completed.tickets / Math.max(1, p.committed.tickets));
  const hp = hi && hi.s.people.find((p) => p.name === hi.name);
  return (
    <Card title={t("Ticket completion by sprint and person")} hint={{ points: t("Completed of committed, in pts. Pick a cell to see the tickets."), hours: t("Completed of committed, in h. Pick a cell to see the tickets."), tickets: t("Completed of committed, in tickets. Pick a cell to see the tickets.") }[u]} rows={rows} file="gitnetix-completion-by-person.csv" table={false}>
      <div className="spr-heat-wrap">
        <table className="spr-heat">
          <thead>
            <tr>
              <th scope="col" style={{ textAlign: 'left' }}>{t("Person")}</th>
              {sprints.map((x) => <th key={x.id} scope="col" className={x.id === sel ? 'sel' : undefined} title={x.name}>{short(x)}</th>)}
              <th scope="col" className="spr-total">{t("All shown")}</th>
            </tr>
          </thead>
          <tbody>
            {order.map(([name, tot]) => (
              <tr key={name}>
                <th scope="row">
                  <span className="row" style={{ gap: 8, margin: 0 }}>
                    <Avatar name={assigneeName(name)} size={20} />
                    <span className="ellipsis">{assigneeName(name)}</span>
                  </span>
                </th>
                {sprints.map((x) => {
                  const p = x.people.find((y) => y.name === name);
                  if (!p) return <td key={x.id} className="spr-none">–</td>;
                  return (
                    <td key={x.id}>
                      <button
                        className="spr-cell"
                        style={heat(ratio(p))}
                        aria-label={t("{person}, {sprint}: {done} completed of {total}", { person: assigneeName(name), sprint: x.name, done: amount(p.completed[u], u), total: amount(p.committed[u], u) })}
                        onClick={() => onCell(name, x)}
                        onMouseEnter={(e) => setHi({ name, s: x, box: e.currentTarget.getBoundingClientRect() })}
                        onMouseLeave={() => setHi(null)}
                        onFocus={(e) => setHi({ name, s: x, box: e.currentTarget.getBoundingClientRect() })}
                        onBlur={() => setHi(null)}
                      >
                        <span>
                          <strong>{num(p.completed[u], u)}</strong>
                          <small>/{num(p.committed[u], u)}</small>
                        </span>
                      </button>
                    </td>
                  );
                })}
                <td className="spr-total">
                  <strong>{percent(pct(tot.done, tot.total))}</strong>
                  <span className="faint"> · {num(tot.done, u)}/{num(tot.total, u)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="spr-scale" aria-hidden>
        <span className="faint">{percent(0)}</span>
        <span className="spr-ramp" />
        <span className="faint">{t("100% of the committed work completed")}</span>
      </div>
      {hi && hp && (
        <div className="chart-tip spr-float" style={{ top: hi.box.bottom + 6, left: Math.min(window.innerWidth - 252, Math.max(12, hi.box.left + hi.box.width / 2 - 120)) }}>
          <div className="row" style={{ margin: 0 }}>
            <strong className="grow">{assigneeName(hi.name)}</strong>
            <span className="faint">{short(hi.s)}</span>
          </div>
          <TipRow kind="s1" value={percent(pct(hp.completed[u], hp.committed[u]))} label={t("{done} of {total}", { done: amount(hp.completed[u], u), total: amount(hp.committed[u], u) })} />
          <span className="muted">{commas([tn(hp.committed.tickets, "{done} of {n} ticket completed", "{done} of {n} tickets completed", { done: hp.completed.tickets }), ...(hp.bugsFixed ? [tn(hp.bugsFixed, "{n} bug fixed", "{n} bugs fixed")] : [])])}</span>
          {hp.leftHours > 0 && <span className="muted">{t("{n} h remaining on the rest", { n: numeral(r1(hp.leftHours)) })}</span>}
          {ratio(hp) < 0.5 && hi.s.state === 'closed' && <span className="row c-warn" style={{ gap: 6, margin: 0 }}><Icon name="alert" size={11} />{t("Less than half completed")}</span>}
        </div>
      )}
    </Card>
  );
}

/** The tickets of one person in one sprint. */
function PersonSprint({ name, s, u, onClose, onOpen }: { name: string; s: SprintStat; u: Unit; onClose: () => void; onOpen: (key: string, sprint: number) => void }) {
  const list = s.tickets.filter((t) => t.assignee === name).sort((a, b) => Number(b.completed) - Number(a.completed));
  const p = s.people.find((x) => x.name === name);
  return (
    <Modal title={<span className="row" style={{ gap: 10, margin: 0 }}><Avatar name={assigneeName(name)} size={24} />{assigneeName(name)}</span>} sub={`${s.name} · ${p ? t("{done} completed of {total}", { done: amount(p.completed[u], u), total: amount(p.committed[u], u) }) : ''}`} onClose={onClose} width={680}>
      <TicketList list={list} u={u} onOpen={(key) => { onClose(); onOpen(key, s.id); }} />
    </Modal>
  );
}

function TicketList({ list, u, onOpen }: { list: SprintTicket[]; u: Unit; onOpen: (key: string) => void }) {
  if (!list.length) return <Empty>{t("No ticket here.")}</Empty>;
  return (
    <div className="col" style={{ gap: 2 }}>
      {list.map((tk) => (
        <div key={tk.key} className="spr-left-row">
          <span className={`spr-state ${tk.completed ? 'done' : ''}`} aria-label={tk.completed ? t("Completed") : t("Not completed")}>{tk.completed ? <Icon name="check" size={11} /> : null}</span>
          <button className="spr-keylink" onClick={() => onOpen(tk.key)} title={t("See the ticket")}>{tk.key}</button>
          <span className="ellipsis grow" title={tk.title}>{tk.title}</span>
          <span className="faint">{tk.statusLabel}</span>
          <span className="mono faint">{u === 'hours' ? (tk.estimate == null ? '–' : hrs(r1(tk.estimate))) : u === 'points' ? (tk.points == null ? '–' : tn(tk.points, "{n} pt", "{n} pts")) : ''}</span>
        </div>
      ))}
    </div>
  );
}

/** Where the sprint's tickets stand, what kinds they are, and what makes its numbers less sure. */
function Makeup({ s, u, points }: { s: SprintStat; u: Unit; points: boolean }) {
  const total = s.committed.tickets;
  const parts = STATUS().map(([k, label], i) => ({ k, label, n: s.status[k] ?? 0, fill: STATUS_FILL[i], light: i > 1 })).filter((x) => x.n > 0);
  const kmax = Math.max(1e-9, ...s.kinds.map((k) => k.committed[u]));
  const moved = s.tickets.filter((t) => t.moved).length;
  const facts: [string, string, string][] = [
    ['swap', t("From earlier sprints"), amount(s.carried[u], u)],
    ['plus', t("Added after the start"), amount(s.added[u], u)],
    ...(s.state === 'closed' ? ([['chevronRight', t("Moved on after it"), tn(moved, "{n} ticket", "{n} tickets")]] as [string, string, string][]) : []),
    ...(s.cancelled ? ([['close', t("Cancelled, left out"), tn(s.cancelled, "{n} ticket", "{n} tickets")]] as [string, string, string][]) : []),
    ['user', t("Unassigned"), tn(s.unassigned, "{n} ticket", "{n} tickets")],
    ...(points ? ([['ticket', t("No story points"), tn(s.noPoints, "{n} ticket", "{n} tickets")]] as [string, string, string][]) : []),
    ['edit', t("No estimate"), tn(s.noEstimate, "{n} ticket", "{n} tickets")],
  ];
  // What the code says, when the chosen projects hold any of its tickets' commits.
  if (s.tickets.some((t) => t.code)) {
    const started = s.tickets.filter((t) => !t.completed && t.status !== 'todo');
    facts.push(['commit', t("In progress, no commit yet"), tn(started.filter((x) => !x.code?.commits.length).length, "{n} ticket", "{n} tickets")]);
    facts.push(['check', t("Done with no commit"), tn(s.tickets.filter((x) => x.completed && !x.code?.commits.length).length, "{n} ticket", "{n} tickets")]);
  }
  const rows: Cell[][] = [
    [t("Group"), t("Name"), { points: t("Committed (pts)"), hours: t("Committed (h)"), tickets: t("Committed (tickets)") }[u], { points: t("Completed (pts)"), hours: t("Completed (h)"), tickets: t("Completed (tickets)") }[u]],
    ...parts.map((x): Cell[] => [t("Status"), x.label, x.n, null]),
    ...s.kinds.map((k): Cell[] => [t("Type"), k.name, r2(k.committed[u]), r2(k.completed[u])]),
  ];
  return (
    <Card title={t("Sprint makeup")} hint={s.state === 'active' ? t("Where its tickets stand now and what they are") : t("Its tickets' status now and what they were")} rows={rows} file={`gitnetix-makeup-${slug(s.name)}.csv`}>
      <div className="col" style={{ gap: 8 }}>
        <span className="muted spr-label">{t("Status")} · {tn(total, "{n} ticket", "{n} tickets")}</span>
        <div className="spr-seg" role="img" aria-label={commas(parts.map((x) => t("{status}: {n}", { status: x.label, n: x.n })))}>
          {parts.map((x) => (
            <span key={x.k} style={{ flexGrow: x.n, background: x.fill, color: x.light ? 'var(--bg)' : 'var(--fg)' }} title={tn(x.n, "{status}: {n} ticket · {percent}%", "{status}: {n} tickets · {percent}%", { status: x.label, percent: numeral(pct(x.n, total)) })}>
              {x.n / total >= 0.1 ? x.n : ''}
            </span>
          ))}
        </div>
        <div className="spr-legend">
          {parts.map((x) => (
            <span key={x.k} className="spr-key-l">
              <span className="spr-key" style={{ background: x.fill }} />
              {x.label}
            </span>
          ))}
        </div>
      </div>
      <div className="col" style={{ gap: 8 }}>
        <span className="muted spr-label">{t("By type · completed of committed")}</span>
        {s.kinds.map((k) => (
          <div key={k.name} className="spr-hbar" title={t("{name}: {done} completed of {total}", { name: k.name, done: amount(k.completed[u], u), total: amount(k.committed[u], u) })}>
            <span className="ellipsis">{k.name}</span>
            <span className="spr-hbar-bar" style={{ width: `${Math.max(2, (k.committed[u] / kmax) * 100)}%` }}>
              {k.completed[u] > 0 && <span className="done" style={{ flexGrow: k.completed[u] }} />}
              {k.committed[u] - k.completed[u] > 1e-9 && <span className="rest" style={{ flexGrow: k.committed[u] - k.completed[u] }} />}
            </span>
            <span className="mono faint">{num(k.completed[u], u)}/{num(k.committed[u], u)}</span>
          </div>
        ))}
      </div>
      <dl className="spr-facts">
        {facts.map(([icon, label, v]) => (
          <div key={label}>
            <dt><Icon name={icon} size={11} />{label}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

/** The sprint's tickets in rows grouped by where they stand: a ring, the key, the title, who has it, its size and how long it has been open. */
function SprintList({ s, u, p85, onOpen, onTickets }: { s: SprintStat; u: Unit; p85: number | null; onOpen: (key: string, sprint: number) => void; onTickets: () => void }) {
  const [showDone, setShowDone] = useState(false);
  const live = s.tickets.filter((t) => !t.cancelled);
  const at = (t: SprintTicket) => (t.completed ? 'done' : t.status);
  const order: [SprintTicket['status'], string][] = [['progress', t("In progress")], ['review', t("In review")], ['ready', t("Ready to merge")], ['todo', t("To do")], ['done', t("ticket|Done")]];
  const size = (tk: SprintTicket) => (u === 'hours' ? (tk.estimate == null ? t("no estimate") : hrs(r1(tk.estimate))) : u === 'points' ? (tk.points == null ? t("no points") : tn(tk.points, "{n} pt", "{n} pts")) : '');
  const done = live.filter((t) => at(t) === 'done');
  const doneSize = done.reduce((a, t) => a + (u === 'hours' ? t.estimate ?? 0 : t.points ?? 0), 0);
  const med = rank(done.flatMap((t) => (t.cycleHours != null ? [t.cycleHours] : [])).sort((a, b) => a - b), 0.5);
  const row = (tk: SprintTicket) => (
    <div key={tk.key} className="ana-tk">
      <span className="tk-ring" data-status={at(tk)} aria-label={tk.statusLabel} />
      <button className="spr-keylink" onClick={() => onOpen(tk.key, s.id)} title={t("See the ticket")}>{tk.key}</button>
      <span className="ellipsis ana-tk-t" title={tk.title}>{tk.title}</span>
      <Avatar name={assigneeName(tk.assignee)} size={18} />
      <span className="mono faint ana-tk-n">{size(tk)}</span>
      <span className={`ana-tk-age${old(tk, p85) ? ' c-warn' : ''}`}>
        {tk.completed ? (tk.cycleHours != null ? t("took {time}", { time: span(tk.cycleHours) }) : tk.doneAt ? t("done {day}", { day: day(tk.doneAt) }) : t("done")) : tk.ageHours != null ? <>{old(tk, p85) && <Icon name="alert" size={11} />}{old(tk, p85) ? t("open {time}, at risk", { time: span(tk.ageHours) }) : t("open {time}", { time: span(tk.ageHours) })}</> : t("not started")}
      </span>
    </div>
  );
  return (
    <section className="ana-sec" aria-label={t("Tickets")}>
      <div className="ana-sh">
        <div>
          <h2>{t("Tickets")}</h2>
          <span className="hint">{tn(live.length, "{n} ticket in {sprint}", "{n} tickets in {sprint}", { sprint: s.name })}{p85 != null ? ` · ${t("open longer than {time} (85% of tickets finish sooner) is at risk", { time: span(p85) })}` : ''}</span>
        </div>
        <button className="btn btn-sm" onClick={onTickets}><Icon name="ticket" size={12} />{t("Open in Tickets")}</button>
      </div>
      {order.map(([k, label]) => {
        const list = live.filter((t) => at(t) === k).sort((a, b) => (b.ageHours ?? 0) - (a.ageHours ?? 0) || a.key.localeCompare(b.key, undefined, { numeric: true }));
        if (!list.length) return null;
        return (
          <div key={k}>
            <div className="ana-tg">
              <span className="tk-ring" data-status={k} aria-hidden="true" />
              {label}
              <span className="mono">{list.length}</span>
              {k === 'done' && (
                <span className="hint">
                  · {u === 'tickets' ? tn(list.length, "{n} ticket", "{n} tickets") : amount(doneSize, u)}{med != null ? ` · ${t("half took under {time}", { time: span(med) })}` : ''}
                  <button className="ana-more" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>{showDone ? t("Hide") : t("Show")}</button>
                </span>
              )}
            </div>
            {(k !== 'done' || showDone) && list.map(row)}
          </div>
        );
      })}
    </section>
  );
}

/** Whether open ticket `t` has been going longer than `p85`, what 85% of the finished tickets took at most. */
const old = (t: SprintTicket, p85: number | null) => t.ageHours != null && p85 != null && t.ageHours > p85;

/** Every ticket of the sprint on screen, the ones not completed first. */
function Tickets({ s, u, p85, onOpen }: { s: SprintStat; u: Unit; p85: number | null; onOpen: (key: string, sprint: number) => void }) {
  const [show, setShow] = useState<'open' | 'done' | 'all'>('open');
  const isOpen = (t: SprintTicket) => !t.completed && !t.cancelled;
  const open = s.tickets.filter(isOpen).length;
  const completed = s.tickets.filter((x) => x.completed).length;
  const list = s.tickets
    .filter((t) => show === 'all' || (show === 'done' ? t.completed : isOpen(t)))
    .sort((a, b) => Number(a.completed) - Number(b.completed) || (b.remaining ?? b.estimate ?? 0) - (a.remaining ?? a.estimate ?? 0) || a.key.localeCompare(b.key, undefined, { numeric: true }));
  return (
    <Card
      title={t("Ticket details, {sprint}", { sprint: s.name })}
      hint={commas([tn(completed, "tickets|{n} completed", "tickets|{n} completed"), tn(open, "tickets|{n} not completed", "tickets|{n} not completed"), ...(s.cancelled ? [tn(s.cancelled, "tickets|{n} cancelled", "tickets|{n} cancelled")] : [])])}
      rows={ticketRows([s])}
      file={`gitnetix-tickets-${slug(s.name)}.csv`}
      table={false}
      right={<Seg label={t("Tickets shown")} value={show} onChange={setShow} options={[['open', t("Not completed")], ['done', t("Completed")], ['all', t("tickets|All")]]} />}
    >
      {list.length === 0 ? (
        <Empty>{show === 'open' ? t("Every ticket was completed.") : t("No ticket completed yet.")}</Empty>
      ) : (
        <div className="spr-table-wrap">
          <table className="table spr-tickets">
            <thead>
              <tr>
                <th>{t("ticket|Key")}</th>
                <th>{t("Title")}</th>
                <th>{t("Assignee")}</th>
                <th>{t("Status")}</th>
                <th className="num">{t("Points")}</th>
                <th className="num">{t("Estimate")}</th>
                <th className="num">{t("Remaining")}</th>
                <th className="num" title={t("From its first move to work in progress to done; for an open ticket, since then")}>{t("Start to done")}</th>
                <th>{t("Code")}</th>
                <th>{t("ticket|Done")}</th>
              </tr>
            </thead>
            <tbody>
              {list.map((tk) => (
                <tr key={tk.key} className={u === 'points' && tk.points == null ? 'spr-unsized' : undefined}>
                  <td><button className="spr-keylink" onClick={() => onOpen(tk.key, s.id)} title={t("See the ticket")}>{tk.key}</button></td>
                  <td>
                    <span className="row" style={{ gap: 6, margin: 0, minWidth: 0 }}>
                      {tk.bug && <span className="kind-chip c-del">{t("bug")}</span>}
                      <span className="ellipsis" title={tk.title}>{tk.title}</span>
                      {tk.carried && <span className="tag" title={t("It was in an earlier sprint first")}>{t("carried")}</span>}
                      {tk.added && <span className="tag" title={t("Created after the sprint started")}>{t("added")}</span>}
                      {tk.moved && <span className="tag c-warn" title={t("Not completed, went on to a later sprint")}>{t("moved on")}</span>}
                      {tk.cancelled && <span className="tag" title={t("Dropped in this sprint: left out of its numbers")}>{t("cancelled")}</span>}
                    </span>
                  </td>
                  <td>
                    <span className="row" style={{ gap: 6, margin: 0 }}>
                      <Avatar name={assigneeName(tk.assignee)} size={18} />
                      <span className="ellipsis">{assigneeName(tk.assignee)}</span>
                    </span>
                  </td>
                  <td className="muted">{tk.statusLabel}</td>
                  <td className="num">{tk.points == null ? '–' : numeral(tk.points)}</td>
                  <td className="num">{tk.estimate == null ? '–' : hrs(r1(tk.estimate))}</td>
                  <td className="num">{tk.remaining == null ? '–' : hrs(r1(tk.remaining))}</td>
                  <td className="num">
                    {tk.cycleHours != null ? span(tk.cycleHours) : tk.ageHours != null ? <span className={old(tk, p85) ? 'c-warn' : 'muted'} title={old(tk, p85) ? t("Open longer than 85% of the finished tickets took") : t("Open since it started")}>{old(tk, p85) && <Icon name="alert" size={11} />} {t("{time} open", { time: span(tk.ageHours) })}</span> : '–'}
                  </td>
                  <td>{tk.code ? <button className="spr-code" onClick={() => onOpen(tk.key, s.id)}>{tn(tk.code.commits.length, "{n} commit", "{n} commits")}{tk.code.branches.length ? ` · ${tn(tk.code.branches.length, "{n} branch", "{n} branches")}` : ''}</button> : <span className="faint">–</span>}</td>
                  <td className="faint">{tk.doneAt ? day(tk.doneAt) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/** How long tickets took from start to done in the sprints shown, and where the time went in the sprint on screen. */
function Cycle({ board, s, p85, onOpen }: { board: SprintBoard; s: SprintStat; p85: number | null; onOpen: (key: string, sprint: number) => void }) {
  const [hi, setHi] = useState<string | null>(null);
  const sprints = board.sprints;
  const done = sprints.flatMap((x) => x.tickets.filter((t) => t.completed && t.cycleHours != null && t.doneAt).map((t) => ({ t, x })));
  const known = sprints.some((x) => x.tickets.some((t) => t.startedAt));
  const sorted = done.map((d) => d.t.cycleHours!).sort((a, b) => a - b);
  const med = rank(sorted, 0.5);
  // A few very slow tickets would squash the rest: the axis stops near twice the 85% mark, and slower ones sit on its top line.
  const max = Math.min(niceMax(Math.max(1, ...sorted.map((h) => h / 24))), niceMax(Math.max(1, ((p85 ?? 0) / 24) * 2)));
  const over = sorted.filter((h) => h / 24 > max).length;
  const from = Date.parse(`${sprints[0].start}T00:00:00Z`);
  const last = sprints[sprints.length - 1];
  const to = Math.max(Date.parse(`${last.complete ?? last.end}T23:59:59Z`), from + 86_400_000);
  const X = (iso: string) => ((Date.parse(`${iso.slice(0, 10)}T12:00:00Z`) - from) / (to - from)) * 100;
  const Y = (hours: number) => 100 - (Math.min(hours / 24, max) / max) * 100;
  // Tickets done the same day spread a little, so none hides another.
  const seen = new Map<string, number>();
  const dots = done.map(({ t, x }) => {
    const j = seen.get(t.doneAt!) ?? 0;
    seen.set(t.doneAt!, j + 1);
    return { t, x, left: Math.min(99.5, Math.max(0.5, X(t.doneAt!) + [0, 0.6, -0.6, 1.2, -1.2][j % 5])), top: Y(t.cycleHours!) };
  });
  const mine = s.tickets.filter((t) => t.completed && t.cycleHours != null);
  const named = STAGES();
  const stages = named.map(([k, label], i) => ({ k, label, fill: STAGE_FILL[i], h: mine.length ? mine.reduce((a, t) => a + (t.stages[k] ?? 0), 0) / mine.length : 0 })).filter((x) => x.h > 0);
  const stageMax = Math.max(1e-9, ...stages.map((x) => x.h));
  const risky = s.tickets.filter((t) => old(t, p85)).sort((a, b) => b.ageHours! - a.ageHours!);
  const h = hi ? dots.find((d) => `${d.x.id}:${d.t.key}` === hi) : undefined;
  const rows: Cell[][] = [
    [t("Sprint"), t("ticket|Key"), t("Title"), t("Type"), t("Assignee"), t("Started"), t("Done on"), t("Start to done (h)"), ...named.map(([, , , column]) => column)],
    ...done.map(({ t, x }): Cell[] => [x.name, t.key, t.title, t.kind, assigneeName(t.assignee), t.startedAt?.slice(0, 10) ?? null, t.doneAt, r2(t.cycleHours!), ...named.map(([k]) => r2(t.stages[k] ?? 0))]),
  ];
  return (
    <Card
      title={t("Time from start to done")}
      hint={t("Each dot is a ticket completed in the sprints shown, placed on the day it was done, as high as the time it took from its first move to work in progress.")}
      rows={rows}
      file={`gitnetix-start-to-done-${slug(board.name)}.csv`}
      right={med != null && p85 != null && <span className="muted spr-quant">{tx("Half within {median} · 85% within {p85}", { median: <strong>{span(med)}</strong>, p85: <strong>{span(p85)}</strong> })}</span>}
    >
      {!known ? (
        <Empty>{t("Jira did not give these tickets' history, so when work on them started is unknown.")}</Empty>
      ) : (
        <div className="spr-flow">
          <div className="col" style={{ gap: 10, minWidth: 0 }}>
            <div className="spr-legend">
              <Key kind="dot s1" label={t("Done in {sprint}", { sprint: short(s) })} />
              <Key kind="dot ctx" label={t("Other sprints")} />
              {med != null && <Key kind="q50" label={t("Half took less")} />}
              {p85 != null && <Key kind="q85" label={t("85% took less")} />}
              {over > 0 && <Key kind="dot hollow" label={tn(over, "{n} slower than {max} d, on the top line", "{n} slower than {max} d, on the top line", { max: numeral(max) })} />}
            </div>
            <div className="chart spr-chart">
              <div className="chart-y">{ticks(max).map((k) => <span key={k.top} style={{ top: `${k.top}%` }}>{t("{n} d", { n: numeral(r1(k.v)) })}</span>)}</div>
              <div className="chart-plot spr-plot" onMouseLeave={() => setHi(null)}>
                {ticks(max).map((t) => <div key={t.top} className="spr-grid" style={{ top: `${t.top}%` }} />)}
                {sprints.slice(1).map((x) => <div key={x.id} className="spr-band" style={{ left: `${X(x.start)}%` }} />)}
                {med != null && <div className="spr-quantile q50" style={{ top: `${Y(med)}%` }} />}
                {p85 != null && <div className="spr-quantile q85" style={{ top: `${Y(p85)}%` }} />}
                {dots.map((d) => (
                  <button
                    key={`${d.x.id}:${d.t.key}`}
                    className={`spr-pt${d.x.id === s.id ? ' sel' : ''}${d.t.cycleHours! / 24 > max ? ' over' : ''}${hi === `${d.x.id}:${d.t.key}` ? ' on' : ''}`}
                    style={{ left: `${d.left}%`, top: `${d.top}%` }}
                    aria-label={t("{key}, done {day}: {time} from start to done", { key: d.t.key, day: day(d.t.doneAt!), time: span(d.t.cycleHours!) })}
                    onMouseEnter={() => setHi(`${d.x.id}:${d.t.key}`)}
                    onFocus={() => setHi(`${d.x.id}:${d.t.key}`)}
                    onBlur={() => setHi(null)}
                    onClick={() => onOpen(d.t.key, d.x.id)}
                  />
                ))}
                {h && (
                  <div className="chart-tip spr-pt-tip" style={{ left: `${h.left}%`, top: `${h.top}%`, transform: `translate(${h.left < 20 ? '-10%' : h.left > 80 ? '-90%' : '-50%'}, ${h.top < 45 ? '16px' : 'calc(-100% - 16px)'})` }}>
                    <div className="row" style={{ margin: 0 }}>
                      <strong className="mono grow">{h.t.key}</strong>
                      <span className="faint">{short(h.x)} · {t("done {day}", { day: day(h.t.doneAt!) })}</span>
                    </div>
                    <span className="ellipsis">{h.t.title}</span>
                    <TipRow kind="dot s1" value={span(h.t.cycleHours!)} label={`${t("from start to done")} · ${assigneeName(h.t.assignee)}`} />
                    {named.map(([k, , tip], i) => (h.t.stages[k] ?? 0) > 0 && <TipRow key={k} kind={STAGE_KEY[i]} value={span(h.t.stages[k]!)} label={tip} />)}
                    {p85 != null && h.t.cycleHours! > p85 && <span className="row c-warn" style={{ gap: 6, margin: 0 }}><Icon name="alert" size={11} />{t("Slower than 85% of the tickets")}</span>}
                  </div>
                )}
              </div>
              <div className="chart-x">
                {sprints.map((x, i) => {
                  const end = sprints[i + 1]?.start ?? x.complete ?? x.end;
                  return <span key={x.id} className={x.id === s.id ? 'sel' : undefined} style={{ left: `${(X(x.start) + X(end)) / 2}%`, transform: 'translateX(-50%)' }}>{short(x)}</span>;
                })}
              </div>
            </div>
          </div>
          <div className="col spr-flow-side">
            <span className="muted spr-label">{t("Where the time went in {sprint}, on average", { sprint: short(s) })}</span>
            {stages.length === 0 && <span className="faint">{t("No ticket completed with its history yet.")}</span>}
            {stages.map((x) => (
              <div key={x.k} className="spr-hbar" title={tn(mine.length, "{stage}: {time} on average, over {n} completed ticket", "{stage}: {time} on average, over {n} completed tickets", { stage: x.label, time: span(x.h) })}>
                <span className="ellipsis">{x.label}</span>
                <span className="spr-hbar-bar" style={{ width: `${Math.max(2, (x.h / stageMax) * 100)}%` }}>
                  <span style={{ flexGrow: 1, background: x.fill }} />
                </span>
                <span className="mono faint">{span(x.h)}</span>
              </div>
            ))}
            <span className="muted spr-label" style={{ marginTop: 10 }}>{t("Open longer than 85% of the finished ones took")}</span>
            {risky.length === 0 && <span className="faint">{t("None.")}</span>}
            {risky.slice(0, 5).map((tk) => (
              <div key={tk.key} className="spr-left-row">
                <Icon name="alert" size={11} className="c-warn" />
                <button className="spr-keylink" onClick={() => onOpen(tk.key, s.id)} title={t("See the ticket")}>{tk.key}</button>
                <span className="ellipsis grow" title={tk.title}>{tk.title}</span>
                <span className="mono faint">{span(tk.ageHours!)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}

/** One ticket: its figures, how its time went, and its code, linked to the workspace and to the Commits tab. */
function TicketModal({ t: tk, s, onClose, onDay }: { t: SprintTicket; s: SprintStat; onClose: () => void; onDay: (date: string) => void }) {
  const { flash, openBranch, branches: live } = useDemo();
  const stages = STAGES().map(([k, label], i) => ({ k, label, fill: STAGE_FILL[i], ink: STAGE_INK[i], h: tk.stages[k] ?? 0 })).filter((x) => x.h > 0);
  const total = stages.reduce((a, x) => a + x.h, 0);
  const facts: [string, string][] = [
    [t("Points"), tk.points == null ? '–' : numeral(tk.points)],
    [t("Estimate"), tk.estimate == null ? '–' : hrs(r1(tk.estimate))],
    [t("Remaining"), tk.remaining == null ? '–' : hrs(r1(tk.remaining))],
    [t("Started"), tk.startedAt ? weekday(tk.startedAt) : t("Not yet")],
    [tk.completed ? t("ticket|Done") : t("Status now"), tk.completed && tk.doneAt ? weekday(tk.doneAt) : tk.statusLabel],
    [tk.completed ? t("Start to done") : t("Open for"), tk.cycleHours != null ? span(tk.cycleHours) : tk.ageHours != null ? span(tk.ageHours) : '–'],
  ];
  const workspace = (branch: string) => {
    if (!live[branch]) return flash(t("{branch} is not in this demo's workspace", { branch }), true);
    onClose();
    openBranch(branch);
  };
  return (
    <Modal
      title={
        <span className="row" style={{ gap: 10, margin: 0, minWidth: 0 }}>
          <span className="mono">{tk.key}</span>
          <span className="ellipsis">{tk.title}</span>
        </span>
      }
      sub={[tk.kind, assigneeName(tk.assignee), tk.statusLabel, s.name].join(' · ')}
      onClose={onClose}
      width={760}
      actions={
        <button className="btn btn-sm" onClick={() => flash(t("Opens {key} in {tracker}", { key: tk.key, tracker: 'Jira' }))}>
          <Icon name="external" size={12} />
          {t("Open in Jira")}
        </button>
      }
    >
      {/* Portaled out of the board: the series colors come with this class. */}
      <div className="spr col" style={{ gap: 18 }}>
      <dl className="spr-facts three">
        {facts.map(([label, v]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {stages.length > 0 && (
        <section className="col" style={{ gap: 8 }}>
          <span className="muted spr-label">{t("Time in each status after the start")}</span>
          <div className="spr-seg" role="img" aria-label={commas(stages.map((x) => t("{stage}: {time}", { stage: x.label, time: span(x.h) })))}>
            {stages.map((x) => (
              <span key={x.k} style={{ flexGrow: x.h, background: x.fill, color: x.ink }} title={t("{stage}: {time}", { stage: x.label, time: span(x.h) })}>
                {x.h / total >= 0.16 ? span(x.h) : ''}
              </span>
            ))}
          </div>
          <div className="spr-legend">
            {stages.map((x) => (
              <span key={x.k} className="spr-key-l">
                <span className="spr-key" style={{ background: x.fill }} />
                {x.label} · {span(x.h)}
              </span>
            ))}
          </div>
        </section>
      )}
      <section className="col" style={{ gap: 4 }}>
        <span className="muted spr-label">{t("Code")}</span>
        {!tk.code && <span className="faint">{t("No commit or branch names {key} in the projects linked to Jira.", { key: tk.key })}</span>}
        {tk.code?.branches.map((b) => (
          <div key={`${b.projectId}:${b.name}`} className="spr-left-row">
            <Icon name="branch" size={12} />
            <span className="mono ellipsis grow">{b.name}</span>
            <span className="faint">{b.project}</span>
            {b.live ? <button className="btn btn-sm" onClick={() => workspace(b.name)}>{t("Open in workspace")}</button> : <span className="tag" title={t("Deleted once merged")}>{t("merged")}</span>}
          </div>
        ))}
        {tk.code?.commits.map((c) => (
          <div key={c.sha} className="spr-left-row">
            <button className="spr-keylink" title={t("Show this day in Commits")} onClick={() => { onClose(); onDay(new Date(c.date).toISOString().slice(0, 10)); }}>{day(c.date)}</button>
            <span className="mono ellipsis grow" title={c.subject}>{c.subject}</span>
            <span className="faint ellipsis" style={{ maxWidth: 180 }} title={c.branch || c.project}>{c.branch || c.project}</span>
            <Avatar name={c.author} size={18} />
          </div>
        ))}
      </section>
      </div>
    </Modal>
  );
}
