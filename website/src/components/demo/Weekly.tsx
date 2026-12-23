import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import type { DoneTicket, WeeklyReport } from '../../../../src/api/types';
import { Icon } from '../../../../src/components/Icon';
import { assigneeName, downloadCsv } from '../../../../src/lib/format';
import { list, locale, num, t, tn, when } from '../../lib/t';
import type { Pane } from './Analytics';
import { Ask, Card, day, FigStrip, NoteLayout, PageNote, r1, r2, rank, span, type Cell, type Qa } from './charts';
import { kindName, weekly } from './sprintData';
import { AssigneePicker, Avatar, Busy, Choice, Empty, useDemo, useLater } from './ui';

/** src/screens/Weekly.tsx over the made-up tickets of ./sprintData: Jira, Trello, Asana and GitHub issues, done per week, person and label. */

type Week = WeeklyReport['weeks'][number];

const WEEKS = ['8', '12', '26'];
const suggestions = () => [t("Is the team finishing more or less than before?"), t("Who finished the most, and who the least?"), t("Which weeks were slow?"), t("How long do tickets take from created to done?"), t("Which labels come up most, and are bugs going up?"), t("Write a short summary for the team.")];

const SOURCE: Record<DoneTicket['source'], string> = { jira: 'Jira', trello: 'Trello', asana: 'Asana', linear: 'Linear', github: 'GitHub' };

/** A bug by its type: "Bug", "Bogue", or a GitHub issue labelled as one. */
const isBug = (t: { kind: string }) => /bug|bogue|défaut|defect/i.test(t.kind);

/** "Nov 2 – 8", or "Oct 26 – Nov 1" across two months, for the week starting `monday`. */
function weekLabel(monday: string) {
  const start = new Date(`${monday}T12:00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  const f = new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric' });
  // Across New Year Intl adds both years, which a rail row has no room for.
  return start.getFullYear() === end.getFullYear() ? f.formatRange(start, end) : `${f.format(start)} – ${f.format(end)}`;
}

/** `r` with only the tickets of `who`, its weeks counted again from them, as the backend counts them. */
function ofPeople(r: WeeklyReport, who: string[]): WeeklyReport {
  const tickets = r.tickets.filter((t) => who.includes(t.assignee));
  const weeks = r.weeks.map((w): Week => {
    const mine = tickets.filter((t) => t.week === w.start);
    const people = new Map<string, number>();
    for (const t of mine) people.set(t.assignee, (people.get(t.assignee) ?? 0) + 1);
    return { start: w.start, done: mine.length, points: mine.reduce((a, t) => a + (t.points ?? 0), 0), people: [...people].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])) };
  });
  return { ...r, tickets, weeks };
}

function weekRows(r: WeeklyReport): Cell[][] {
  return [[t("Week (Monday)"), t("Tickets done"), t("Points done"), t("People")], ...r.weeks.map((w): Cell[] => [w.start, w.done, r2(w.points), w.people.map(([n, c]) => `${assigneeName(n)} (${c})`).join('; ')])];
}

function personRows(r: WeeklyReport): Cell[][] {
  return [[t("Week (Monday)"), t("Person"), t("Tickets done")], ...r.weeks.flatMap((w) => w.people.map(([n, c]): Cell[] => [w.start, assigneeName(n), c]))];
}

function doneRows(r: WeeklyReport): Cell[][] {
  return [
    [t("ticket|Key"), t("Title"), t("Tracker"), t("ticket|Where"), t("Type"), t("Labels"), t("Assignee"), t("Done on"), t("Week (Monday)"), t("Created"), t("Created to done (h)"), t("Points"), 'URL'],
    ...r.tickets.map((t): Cell[] => [t.key, t.title, t.source, t.place, kindName(t.kind), (t.labels ?? []).join('; '), assigneeName(t.assignee), t.doneAt, t.week, t.created, t.leadHours == null ? null : r2(t.leadHours), t.points, t.url]),
  ];
}

/** Tickets done per week and per person, from every tracker the chosen projects show tickets from. */
export function Weekly({ ids, lead, header, trackers, pane, onPicked }: { ids: string[]; lead: ReactNode; header: (crumb?: string) => ReactNode; trackers: string; pane: Pane; onPicked: () => void }) {
  const { flash } = useDemo();
  const later = useLater();
  const [weeks, setWeeks] = useState('12');
  // Tracker names of the people counted; empty means everyone.
  const [who, setWho] = useState<string[]>([]);
  const data = useMemo(() => weekly(ids, Number(weeks)), [ids, weeks]);
  const everyone = useMemo(() => [...new Set(data.tickets.map((t) => t.assignee))].sort((a, b) => Number(a === 'Unassigned') - Number(b === 'Unassigned') || a.localeCompare(b)), [data]);
  const r = useMemo(() => (who.length ? ofPeople(data, who) : data), [data, who]);
  const [asking, setAsking] = useState(false);
  const [chat, setChat] = useState<Qa[]>([]);
  // The week shown (its Monday), and the person and label the ticket list is narrowed to.
  const [week, setWeek] = useState<string | null>(null);
  const [person, setPerson] = useState<string | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  const controls = (
    <div className="map-bar ana-bar" data-detail={pane === 'detail' || undefined}>
      {lead}
      <Choice className="select menu-select" style={{ height: 32 }} label={t("Weeks shown")} value={weeks} options={WEEKS.map((w) => ({ value: w, label: tn(Number(w), "Last {n} week", "Last {n} weeks") }))} onChange={setWeeks} />
      <AssigneePicker everyone={everyone} who={who} onChange={setWho} />
      <span className="grow" />
      <span className="hint hide-narrow">{t("Synced {when}", { when: when('4 min ago') })}</span>
      <button className="btn btn-sm btn-icon" aria-label={t("Sync now")} title={t("Sync now · synced {when}", { when: when('4 min ago') })} onClick={() => { setSyncing(true); later(900, () => { setSyncing(false); flash(t("Synced with {tracker}", { tracker: trackers })); }); }}>
        <Busy on={syncing}><Icon name="refresh" size={13} /></Busy>
      </button>
      <button className="btn btn-sm" disabled={!r.tickets.length} onClick={() => setAsking(true)}>
        <Icon name="sparkle" size={12} className="c-acc" />
        {t("Ask AI")}
      </button>
      <button className="btn btn-sm hide-narrow" onClick={() => downloadCsv(`gitnetix-done-per-week-${weeks}w.csv`, doneRows(r))}>
        <Icon name="download" size={12} />
        {t("Export CSV")}
      </button>
    </div>
  );

  let body: ReactNode;
  let crumb: string | undefined;
  if (!r.tickets.length) {
    body = (
      <NoteLayout rail={t("Weeks")}>
        <PageNote
          title={t("Nothing done in these weeks")}
          facts={[[t("Trackers"), trackers], [t("Weeks shown"), tn(Number(weeks), "weeks|The last {n}", "weeks|The last {n}")], [t("Counted"), who.length ? list(who.map(assigneeName)) : t("tickets|Everyone")]]}
          actions={
            <>
              {who.length > 0 && data.tickets.length ? <button className="btn btn-sm btn-primary" onClick={() => setWho([])}>{t("Show everyone")}</button> : null}
              {weeks !== '26' && <button className="btn btn-sm" onClick={() => setWeeks('26')}>{t("Show 26 weeks")}</button>}
            </>
          }
        >
          <p>{who.length ? t("No ticket was finished by the people picked in these weeks. A ticket counts in the week it was moved to done.") : t("No ticket was finished in these weeks. A ticket counts in the week it was moved to done.")}</p>
        </PageNote>
      </NoteLayout>
    );
  } else {
    const w = r.weeks;
    // Nothing picked yet: the last full week, or this one when it is the only one.
    const at = Math.max(0, w.findIndex((x) => x.start === week) >= 0 ? w.findIndex((x) => x.start === week) : w.length - 2);
    const shown = w[at];
    crumb = t("Week of {week}", { week: weekLabel(shown.start) });
    const go = (i: number) => { setWeek(w[i].start); setPerson(null); setLabel(null); };
    body = (
      <div className="body split ana">
        <WeekRail r={r} at={at} onPick={(i) => { go(i); onPicked(); }} active={pane === 'rail'} />
        <main className="detail ana-det spr" data-pane data-active={pane === 'detail'}>
          <div className="hide-narrow"><Figures r={r} /></div>
          <WeekHead r={r} at={at} onGo={go} />
          <div className="spr-grid2 even">
            <WeekPeople r={r} at={at} person={person} onPick={(n) => setPerson(n === person ? null : n)} />
            <WeekLabels r={r} at={at} label={label} onPick={(l) => setLabel(l === label ? null : l)} />
          </div>
          <DoneList r={r} week={shown.start} only={person} label={label} onClear={() => { setPerson(null); setLabel(null); }} />
        </main>
        {asking && (
          <Ask
            title={t("Ask about these weeks")}
            sub={tn(Number(weeks), "Answers come from the tickets done in {trackers} over the last {n} week", "Answers come from the tickets done in {trackers} over the last {n} weeks", { trackers })}
            intro={t("Ask anything about the tickets done, or start with one of these:")}
            suggestions={suggestions()}
            chat={chat}
            setChat={setChat}
            onClose={() => setAsking(false)}
            answer={(q) => answer(q, r)}
          />
        )}
      </div>
    );
  }
  return (
    <>
      {header(crumb)}
      {controls}
      {body}
    </>
  );
}

/** What the AI CLI would say about the weeks on screen, for the suggested questions. */
function answer(q: string, r: WeeklyReport) {
  const w = r.weeks;
  const full = w.slice(0, -1);
  const avg = full.reduce((a, x) => a + x.done, 0) / Math.max(1, full.length);
  // The weeks shown are 8, 12 or 26: neither half is ever one week.
  const halfway = Math.floor(full.length / 2);
  const recent = full.length - halfway;
  const mean = (xs: Week[]) => xs.reduce((a, x) => a + x.done, 0) / Math.max(1, xs.length);
  const people = totals(r);
  const labels = new Map<string, number>();
  for (const t of r.tickets) for (const l of t.labels ?? []) labels.set(l, (labels.get(l) ?? 0) + 1);
  const top = [...labels].sort((a, b) => b[1] - a[1]).slice(0, 4);
  const bugs = (xs: Week[]) => r.tickets.filter((t) => isBug(t) && xs.some((x) => x.start === t.week)).length;
  const leads = r.tickets.flatMap((t) => (t.leadHours != null ? [t.leadHours] : [])).sort((a, b) => a - b);
  const bullets = (lines: string[]) => lines.map((l) => `- ${l}`).join('\n');
  const counts = (rows: [string, number][]) => bullets(rows.map(([name, n]) => t("**{name}**: {n}", { name, n: num(n) })));
  switch (suggestions().indexOf(q)) {
    case 0: {
      const [a, b] = [mean(full.slice(0, halfway)), mean(full.slice(halfway))];
      const verdict = b > a * 1.05 ? t("More.") : b < a * 0.95 ? t("Less.") : t("About the same.");
      const trend = tn(recent, "The last {n} full week averaged {now} tickets done a week, against {then} in the {before} weeks before.", "The last {n} full weeks averaged {now} tickets done a week, against {then} in the {before} weeks before.", { now: num(r1(b)), then: num(r1(a)), before: num(halfway) });
      return `**${verdict}** ${trend} ${tn(w[w.length - 1].done, "This week has {n} so far.", "This week has {n} so far.")}`;
    }
    case 1:
      return `${t("Tickets done in the weeks shown:")}\n\n${counts(people.map(([n, c]) => [assigneeName(n), c]))}\n\n${t("Counts are tickets, not effort: a person on fewer, larger tickets finishes fewer.")}`;
    case 2: {
      const slow = full.filter((x) => x.done < avg * 0.6);
      const average = num(r1(avg));
      return slow.length ? `${t("Weeks under 60% of the {average} average:", { average })}\n\n${bullets(slow.map((x) => tn(x.done, "Week of {week}: {n} ticket done", "Week of {week}: {n} tickets done", { week: weekLabel(x.start) })))}` : t("No full week fell under 60% of the {average} average.", { average });
    }
    case 3:
      return leads.length ? t("Half the tickets took less than **{median}** from created to done, and 85% less than {p85}. The slowest took {slowest}.", { median: span(rank(leads, 0.5)!), p85: span(rank(leads, 0.85)!), slowest: span(leads[leads.length - 1]) }) : t("No ticket done in these weeks has a creation date.");
    case 4:
      return `${top.length ? `${t("Most common labels:")}\n\n${counts(top)}` : t("No ticket done in these weeks has a label.")}\n\n${tn(recent, "Bugs fixed: {now} in the last {n} full week, against {then} in the {before} weeks before.", "Bugs fixed: {now} in the last {n} full weeks, against {then} in the {before} weeks before.", { now: num(bugs(full.slice(halfway))), then: num(bugs(full.slice(0, halfway))), before: num(halfway) })}`;
    case 5: {
      const facts = [
        tn(r.tickets.length, "{n} ticket done, {average} a full week on average", "{n} tickets done, {average} a full week on average", { average: num(r1(avg)) }),
        people[0] ? t("{name} finished the most ({n})", { name: assigneeName(people[0][0]), n: num(people[0][1]) }) : t("No one finished a ticket"),
        tn(r.tickets.filter(isBug).length, "{n} bug fixed", "{n} bugs fixed"),
        ...(top[0] ? [t("Most common label: {label}", { label: top[0][0] })] : []),
      ];
      return `${tn(w.length, "**Last {n} week in {trackers}**", "**Last {n} weeks in {trackers}**", { trackers: r.sources.join(', ') })}\n\n${bullets(facts)}`;
    }
    default:
      return t("This demo answers the suggested questions. In Gitnetix, your AI CLI reads the weeks on screen and answers any question about them.");
  }
}

/** Who finished what, over all the weeks shown, most first. */
function totals(r: WeeklyReport) {
  const m = new Map<string, number>();
  for (const w of r.weeks) for (const [n, c] of w.people) m.set(n, (m.get(n) ?? 0) + c);
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** Tickets done in a full week on average: the running week left out. */
function average(r: WeeklyReport) {
  const full = r.weeks.slice(0, -1);
  return full.length ? full.reduce((a, x) => a + x.done, 0) / full.length : null;
}

function Figures({ r }: { r: WeeklyReport }) {
  const w = r.weeks;
  const cur = w[w.length - 1];
  const prev = w[w.length - 2];
  const full = w.slice(0, -1);
  const avg = average(r) ?? 0;
  const best = full.reduce<Week | undefined>((b, x) => (!b || x.done > b.done ? x : b), undefined);
  const leads = r.tickets.flatMap((t) => (t.leadHours != null ? [t.leadHours] : [])).sort((a, b) => a - b);
  const lead = rank(leads, 0.5);
  const people = totals(r);
  const bugs = r.tickets.filter(isBug).length;
  return (
    <FigStrip
      items={[
        { label: t("Done this week"), value: num(cur.done), sub: prev ? tn(prev.done, "{n} last week", "{n} last week") : t("First week shown") },
        { label: t("Weekly average"), value: num(r1(avg)), sub: tn(full.length, "Over {n} full week", "Over {n} full weeks") },
        { label: t("Best week"), value: num(best?.done ?? 0), sub: best ? weekLabel(best.start) : t("No full week yet") },
        { label: t("Created to done"), value: lead == null ? '–' : span(lead), sub: t("Half the tickets took less") },
        ...(bugs ? [{ label: t("Bugs fixed"), value: num(bugs), sub: t("{pct} of the tickets done", { pct: num(bugs / r.tickets.length, { style: 'percent' }) }) }] : [{ label: t("People"), value: num(people.length), sub: people[0] ? t("{name} finished the most", { name: assigneeName(people[0][0]) }) : '' }]),
        ...(r.points ? [{ label: t("Points done"), value: num(r1(w.reduce((a, x) => a + x.points, 0))), sub: t("In the weeks shown") }] : []),
      ]}
    />
  );
}

/** The weeks shown, newest first: each row its tickets done, marked at the average, a slow week and the running one named. */
function WeekRail({ r, at, onPick, active }: { r: WeeklyReport; at: number; onPick: (i: number) => void; active: boolean }) {
  const w = r.weeks;
  const n = w.length;
  const avg = average(r);
  const max = Math.max(1, ...w.map((x) => x.done), avg ?? 0);
  const total = w.reduce((a, x) => a + x.done, 0);
  return (
    <section className="master ana-rail" data-pane data-active={active} aria-label={t("Weeks")}>
      <div className="show-narrow ana-rail-head"><Figures r={r} /></div>
      <div className="ana-rh">
        <h3>{t("Weeks")}</h3>
        {/* The weeks shown are 8, 12 or 26: never one. */}
        <span className="hint">{tn(total, "{n} done in {weeks} weeks", "{n} done in {weeks} weeks", { weeks: num(n) })}</span>
      </div>
      {[...w].map((x, i) => ({ x, i })).reverse().map(({ x, i }) => {
        const running = i === n - 1;
        const slow = !running && avg != null && x.done < avg * 0.6;
        const week = weekLabel(x.start);
        return (
          <button
            key={x.start}
            className="ana-row ana-week"
            data-soft={running || undefined}
            aria-pressed={i === at}
            aria-label={
              running
                ? tn(x.done, "Week of {week}: {n} ticket done, still running", "Week of {week}: {n} tickets done, still running", { week })
                : slow
                  ? tn(x.done, "Week of {week}: {n} ticket done, a slow week", "Week of {week}: {n} tickets done, a slow week", { week })
                  : tn(x.done, "Week of {week}: {n} ticket done", "Week of {week}: {n} tickets done", { week })
            }
            onClick={() => onPick(i)}
          >
            <span className="ana-row-l">{week}</span>
            <span className="ana-track">
              <span className="ana-fill" style={{ '--w': x.done / max } as CSSProperties} />
              {avg != null && <span className="ana-avg" style={{ '--w': avg / max } as CSSProperties} />}
              {(running || slow) && <span className="ana-note">{running ? t("week|running") : t("week|slow")}</span>}
            </span>
            <span className="ana-n">{num(x.done)}</span>
          </button>
        );
      })}
      <div className="ana-legend">
        <span className="ana-key"><i />{t("Tickets done")}</span>
        {avg != null && <span className="ana-key"><i data-dash />{t("Average {n} a full week", { n: num(r1(avg)) })}</span>}
        <span className="ana-key"><i data-soft />{t("This week, still running")}</span>
        <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => downloadCsv('gitnetix-done-per-week.csv', weekRows(r))}>
          <Icon name="download" size={12} />
          {t("CSV of the weeks")}
        </button>
      </div>
    </section>
  );
}

/** The week shown: its count against the average, and steps to the weeks around it. */
function WeekHead({ r, at, onGo }: { r: WeeklyReport; at: number; onGo: (i: number) => void }) {
  const x = r.weeks[at];
  const avg = average(r);
  const running = at === r.weeks.length - 1;
  const diff = avg == null ? null : r1(x.done - avg);
  const pts = r1(x.points);
  return (
    <div className="ana-dh">
      <h3>{t("Week of {week}", { week: weekLabel(x.start) })}</h3>
      <span className="muted">
        {running ? tn(x.done, "{n} ticket done so far", "{n} tickets done so far") : tn(x.done, "{n} ticket done", "{n} tickets done")}
        {r.points && x.points ? ` · ${tn(pts, "{n} pt", "{n} pts")}` : ''}
        {running || diff == null ? '' : Math.abs(diff) < 0.05 ? ` · ${t("on the average")}` : ` · ${diff > 0 ? t("{n} above the average", { n: num(Math.abs(diff)) }) : t("{n} below the average", { n: num(Math.abs(diff)) })}`}
      </span>
      <span className="grow" />
      <button className="btn btn-sm" disabled={at === 0} onClick={() => onGo(at - 1)}><Icon name="chevronLeft" size={12} />{t("Previous week")}</button>
      <button className="btn btn-sm" disabled={running} onClick={() => onGo(at + 1)}>{t("Next week")}<Icon name="chevronRight" size={12} /></button>
    </div>
  );
}

/** Each person's tickets done in the week shown, with a strip of their weeks (this one outlined). Picking one narrows the list. */
function WeekPeople({ r, at, person, onPick }: { r: WeeklyReport; at: number; person: string | null; onPick: (name: string) => void }) {
  const x = r.weeks[at];
  const count = (w: Week, name: string) => w.people.find(([n]) => n === name)?.[1] ?? 0;
  const people = totals(r).map(([name, total]) => ({ name, total, now: count(x, name) })).sort((a, b) => b.now - a.now || b.total - a.total);
  const top = Math.max(1, ...people.map((p) => p.now));
  const cell = Math.max(1, ...r.weeks.flatMap((w) => w.people.map(([, c]) => c)));
  return (
    <Card title={t("People")} hint={tn(r.weeks.length, "Done in the week · the strip is their {n} week, this one outlined. Pick a person to list theirs.", "Done in the week · the strip is their {n} weeks, this one outlined. Pick a person to list theirs.")} rows={personRows(r)} file="gitnetix-done-per-person.csv">
      <div className="col" style={{ gap: 0 }}>
        {people.map((p) => (
          <button key={p.name} className="ana-wp" aria-pressed={person === p.name} onClick={() => onPick(p.name)} aria-label={tn(p.now, "{name}: {n} ticket this week, {total} in the weeks shown", "{name}: {n} tickets this week, {total} in the weeks shown", { name: assigneeName(p.name), total: num(p.total) })}>
            <Avatar name={assigneeName(p.name)} size={22} decorative />
            <span className="ana-pr-n">
              <span className="ellipsis">{assigneeName(p.name)}</span>
              <span className="hint">{tn(r.weeks.length, "{total} in {n} week", "{total} in {n} weeks", { total: num(p.total) })}</span>
            </span>
            <span className="ana-meter"><span style={{ width: `${(p.now / top) * 100}%` }} /></span>
            <span className="mono ana-pr-v"><b>{num(p.now)}</b></span>
            <span className="ana-strip" aria-hidden="true">
              {r.weeks.map((w, i) => {
                const c = count(w, p.name);
                return <i key={w.start} data-on={i === at || undefined} style={{ background: c ? `color-mix(in srgb, var(--fg) ${Math.round(18 + (c / cell) * 72)}%, var(--panel))` : undefined }} />;
              })}
            </span>
          </button>
        ))}
      </div>
    </Card>
  );
}

/** Labels of the tickets done in the week shown, over their count in all the weeks. Picking one narrows the list. */
function WeekLabels({ r, at, label, onPick }: { r: WeeklyReport; at: number; label: string | null; onPick: (l: string) => void }) {
  const week = r.weeks[at].start;
  const all = new Map<string, { total: number; now: number }>();
  for (const t of r.tickets)
    for (const l of t.labels ?? []) {
      const e = all.get(l) ?? { total: 0, now: 0 };
      e.total += 1;
      if (t.week === week) e.now += 1;
      all.set(l, e);
    }
  if (!all.size) return null;
  const list = [...all].sort((a, b) => b[1].now - a[1].now || b[1].total - a[1].total || a[0].localeCompare(b[0]));
  const top = list.slice(0, 10);
  const max = Math.max(...top.map(([, e]) => e.total));
  const none = r.tickets.filter((t) => t.week === week && !t.labels?.length).length;
  return (
    <Card title={t("Labels")} hint={`${t("This week in ink over all the weeks in grey. Pick one to list its tickets.")}${none ? ` ${tn(none, "{n} ticket this week without a label.", "{n} tickets this week without a label.")}` : ''}`} rows={[[t("Label"), t("Tickets done this week"), t("Tickets done in the weeks shown")], ...list.map(([l, e]): Cell[] => [l, e.now, e.total])]} file="gitnetix-done-by-label.csv">
      <div className="col" style={{ gap: 0 }}>
        {top.map(([l, e]) => (
          <button key={l} className="ana-lb" aria-pressed={label === l} onClick={() => onPick(l)} aria-label={tn(e.now, "{label}: {n} this week, {total} in the weeks shown", "{label}: {n} this week, {total} in the weeks shown", { label: l, total: num(e.total) })}>
            <span className="ellipsis">{l}</span>
            <span className="ana-lb-t">
              <span className="ana-lb-all" style={{ width: `${(e.total / max) * 100}%` }} />
              <span className="ana-lb-now" style={{ width: `${(e.now / max) * 100}%` }} />
            </span>
            <span className="mono ana-pr-v"><b>{num(e.now)}</b></span>
            <span className="hint ana-lb-r">{tn(e.total, "{n} in all", "{n} in all")}</span>
          </button>
        ))}
        {list.length > top.length && <span className="faint" style={{ fontSize: 12, paddingTop: 6 }}>{tn(list.length, "The CSV holds all {n} label.", "The CSV holds all {n} labels.")}</span>}
      </div>
    </Card>
  );
}

/** The tickets done in the week shown, newest first; one person's when one is picked, one label's when a label is. */
function DoneList({ r, week, only, label, onClear }: { r: WeeklyReport; week: string; only: string | null; label: string | null; onClear: () => void }) {
  const { flash } = useDemo();
  const list = r.tickets.filter((t) => t.week === week && (!only || t.assignee === only) && (!label || t.labels?.includes(label)));
  const multi = new Set(r.tickets.map((t) => t.place)).size > 1;
  const picked = [only && assigneeName(only), label && t("Label “{label}”", { label })].filter(Boolean).join(' · ');
  return (
    <Card
      title={t("Tickets done")}
      hint={`${tn(list.length, "{n} ticket in the week of {week}", "{n} tickets in the week of {week}", { week: weekLabel(week) })}${picked ? ` · ${picked}` : ''}`}
      rows={doneRows(r)}
      file="gitnetix-tickets-done.csv"
      table={false}
      right={picked && <button className="btn btn-sm" onClick={onClear}><Icon name="close" size={11} />{t("Everyone's, all labels")}</button>}
    >
      {list.length === 0 ? (
        <Empty>{picked ? t("None this week with these picks.") : t("Nothing done this week yet.")}</Empty>
      ) : (
        <div className="col" style={{ gap: 0 }}>
          {list.slice(0, 200).map((tk) => (
            <div key={`${tk.source}:${tk.key}`} className="ana-tk ana-done">
              <span className="tk-ring" data-status="done" aria-label={t("ticket|Done")} />
              <button className="spr-keylink" onClick={() => flash(t("Opens {key} in {tracker}", { key: tk.key, tracker: SOURCE[tk.source] }))} title={t("Open it in {tracker}", { tracker: SOURCE[tk.source] })}>{tk.key}</button>
              <span className="ellipsis ana-tk-t" title={tk.title}>{tk.title}</span>
              <span className="faint ellipsis ana-tk-l" title={(tk.labels ?? []).join(', ')}>{(tk.labels ?? []).join(', ')}</span>
              <span className="muted ellipsis ana-tk-w" title={tk.place}>{multi ? tk.place : SOURCE[tk.source]}</span>
              <Avatar name={assigneeName(tk.assignee)} size={18} />
              <span className="mono faint ana-tk-n" title={t("From when it was created to when it was done")}>{tk.leadHours == null ? '–' : span(tk.leadHours)}</span>
              <span className="faint ana-tk-age">{day(tk.doneAt, { weekday: 'short' })}</span>
            </div>
          ))}
          {list.length > 200 && <span className="faint" style={{ paddingTop: 8 }}>{tn(list.length, "tickets|The CSV holds all {n}.", "tickets|The CSV holds all {n}.")}</span>}
        </div>
      )}
    </Card>
  );
}
