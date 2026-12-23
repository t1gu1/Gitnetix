import { REPO, longDate, releases } from '../lib/changelog';
import { to } from '../lib/pageLang';
import { t, tx, usd } from '../lib/t';

/** The day every claim below was checked against the vendors' own sites. Re-check before changing it. */
export const CHECKED = '2026-11-08';

const APPS = ['Gitnetix', 'GitKraken', 'Fork', 'Sourcetree'];

type Mark = 'yes' | 'part' | 'no';
/** A table cell: a mark with an optional note, or only a note when the row is not a yes/no question. */
type Cell = { mark?: Mark; note?: string };
const y = (note?: string): Cell => ({ mark: 'yes', note });
const p = (note: string): Cell => ({ mark: 'part', note });
const n = (note?: string): Cell => ({ mark: 'no', note });
const only = (note: string): Cell => ({ note });

const groups = (): { title: string; rows: [string, Cell, Cell, Cell, Cell][] }[] => [
  {
    title: t("The basics"),
    rows: [
      [t("Price"), only(t("Free. Optional Pro and Team plans add sync, backups and team lists.")), only(t("Free for local and public repos. Private repos need a paid plan.")), only(t("{price} once. Free to evaluate.", { price: usd(59.99) })), only(t("Free"))],
      ['macOS, Windows, Linux', y(t("All three")), y(t("All three")), p(t("macOS and Windows")), p(t("macOS and Windows"))],
      [t("Use it without an account"), y(), p(t("Sign-in asked at setup (GitKraken account)")), y(), p(t("Windows asks for a Bitbucket sign-in at setup. Optional on Mac."))],
      [t("Manage it from your phone"), y(t("With Pro, on any network")), n(), n(), n()],
    ],
  },
  {
    title: t("How it shows your repo"),
    rows: [
      [t("Main view"), only(t("Branch map: main, then releases, then features and fixes, left to right")), only(t("Commit graph")), only(t("Commit graph")), only(t("Commit graph"))],
      [t("Knows which release a branch belongs to"), y(t("Even after a squash-merged pull request")), n(), n(), n()],
    ],
  },
  {
    title: t("Shipping"),
    rows: [
      [t("Release from any branch"), y(t("Dates the changelog, tags, pushes the branch and the tag together")), p(t("Git-flow finish: merge and tag")), p(t("Git-flow finish: merge and tag")), p(t("Git-flow finish: merge and tag"))],
      [t("Changelog written for you"), y(t("AI adds each branch to Unreleased")), n(), n(), n()],
    ],
  },
  {
    title: t("AI and agents"),
    rows: [
      [t("AI commit messages"), y(), y(t("Paid plans")), y(t("Claude Code, Codex or Cursor. Windows: Claude Code only.")), n()],
      [t("AI conflict resolution"), y(t("Proposed per file during a rebase")), y(t("Paid plans, in preview")), n(), n()],
      [t("AI pull request descriptions"), y(), y(t("Paid plans")), n(), n()],
      [t("Coding agents on branches"), y(t("Built-in agent chat per branch, in its own worktree")), y(t("Agent Sessions run your CLI agent in a worktree")), p(t("Worktrees, no agent runner")), n()],
      [t("AI provider"), only(t("Your signed-in CLI or API key: Claude Code, Codex, Antigravity, Copilot, Ollama")), only(t("GitKraken AI credits in paid plans, or your own key")), only(t("Your Claude Code, Codex or Cursor CLI. Windows: Claude Code only.")), only(t("No AI features"))],
      [t("Other agents can drive it (MCP)"), y(t("Every action is a tool")), y(t("GitKraken MCP server")), n(), n()],
    ],
  },
  {
    title: t("Everyday Git"),
    rows: [
      [t("Stash, cherry-pick, tags, submodules"), y(), y(), y(), y()],
      [t("Worktrees"), y(), y(), y(), n()],
      [t("Stage single lines or hunks"), y(t("Select lines in the diff, or take a whole hunk")), y(), y(), y()],
      [t("Interactive rebase"), n(t("Rebase onto the parent only")), y(), y(), y()],
      [t("Merge conflict editor"), p(t("AI resolves them during the rebase. No 3-way editor needed.")), y(t("Built-in merge tool. Editing the result needs a paid plan.")), y(t("Built-in resolver")), p(t("Mine, theirs, or an external tool"))],
      [t("Blame and file history"), y(t("Blame from the diff. History follows renames.")), y(), y(), y()],
      [t("Git LFS"), n(t("No UI for it")), y(), y(), y()],
      [t("Clone from the app"), y(t("From the welcome screen, over HTTPS or SSH")), y(), y(), y()],
    ],
  },
  {
    title: t("Team tools"),
    rows: [
      [t("Pull requests in the app"), y(t("GitHub, GitLab, Bitbucket Cloud, Gitea and Azure DevOps")), y(t("GitHub, GitLab, Bitbucket, Azure DevOps (some on higher plans)")), n(t("Opens the host's page in the browser")), n(t("Opens the host's page in the browser"))],
      [t("Tickets"), y(t("Jira, Trello, Asana, GitHub issues")), y(t("Jira, Trello, GitHub issues, GitLab issues")), p(t("Issue links in commits")), p(t("Issue links in commits"))],
      [t("Sprint and team analytics"), y(t("Commits by person, Jira sprint burndown and velocity, tickets done per week")), p(t("Insights on gitkraken.dev: DORA metrics, PR cycle time. Paid add-on.")), p(t("Repo stats: commits per author, weekday and hour")), n()],
    ],
  },
];

const cards = () => [
  { name: 'Gitnetix', price: t("Free, with optional Pro and Team plans"), os: 'macOS · Windows · Linux', view: t("Branch map"), best: t("You ship from release branches and run coding agents on them.") },
  { name: 'GitKraken', price: t("Free for public repos, paid for private"), os: 'macOS · Windows · Linux', view: t("Commit graph"), best: t("A team that wants the most complete graph client, with GitLab and Bitbucket built in.") },
  { name: 'Fork', price: t("{price}, once", { price: usd(59.99) }), os: 'macOS · Windows', view: t("Commit graph"), best: t("A native app you pay for once, with strong rebase and history tools.") },
  { name: 'Sourcetree', price: t("Free"), os: 'macOS · Windows', view: t("Commit graph"), best: t("A free, classic client close to Bitbucket, and still the one for Mercurial.") },
];

const marks = () => ({ yes: [t("Yes"), 'var(--add)'], part: [t("Partly"), 'var(--warn)'], no: [t("No"), 'var(--faint)'] }) as const;

function MarkIcon({ mark }: { mark: Mark }) {
  const [label, color] = marks()[mark];
  return (
    <svg role="img" aria-label={label} width="18" height="18" viewBox="0 0 18 18" style={{ flex: 'none', color, marginTop: '2px' }}>
    {mark === 'yes' && <><circle cx="9" cy="9" r="9" fill="currentColor" opacity=".18"></circle><path d="M5.5 9.3l2.3 2.3 4.7-4.9" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"></path></>}
    {mark === 'part' && <><circle cx="9" cy="9" r="7.6" fill="none" stroke="currentColor" strokeWidth="1.8"></circle><path d="M9 4a5 5 0 0 1 0 10z" fill="currentColor"></path></>}
    {mark === 'no' && <path d="M5.5 9h7" stroke="currentColor" strokeWidth="2" strokeLinecap="round"></path>}
    </svg>
  );
}

const card = { background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: '3px', padding: '26px', display: 'flex', flexDirection: 'column', gap: '14px' } as const;
const eyebrow = { margin: '0 0 14px', font: '600 12px/16px var(--sans)', letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--faint)' } as const;
const h2 = { margin: '0', font: '600 clamp(36px, 4.6vw, 56px)/1 var(--display)', letterSpacing: '.02em', textTransform: 'uppercase', textWrap: 'balance' } as const;

/** The comparison page: Gitnetix next to GitKraken, Fork and Sourcetree. Table styles live in pages/compare.astro. */
export default function Compare() {
  const first = releases[releases.length - 1];
  const others = [
    [t("You reorder, squash or reword commits with interactive rebase."), 'Fork, GitKraken, Sourcetree'],
    [t("You need Git LFS inside the app."), 'Fork, GitKraken, Sourcetree'],
    [t("You think best with the full commit graph in front of you."), t("Any of the three")],
    [t("You want a tool with years behind it. Gitnetix shipped its first release on {date}.", { date: longDate(first.date) }), t("Any of the three")],
    [t("You still work in Mercurial."), 'Sourcetree'],
  ];
  const ours = [
    t("You ship from release branches and want to see what goes out next, not a wall of commits."),
    t("You want to date the changelog, tag and push from any branch, the next version filled in for you."),
    t("You run coding agents and want one per branch, each in its own worktree."),
    t("You want it free on macOS, Windows and Linux, private repos included, no account."),
    t("You want AI to bill only your own provider, or run free on Ollama."),
    t("You want to check on releases and agents from your phone."),
  ];
  return (
    <div style={{ maxWidth: '1240px', margin: '0 auto', padding: '0 24px 40px' }}>
    {/* HERO */}
    <section aria-labelledby="cmp-h" style={{ padding: '80px 0 56px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '20px' }}>
    <p style={{ ...eyebrow, margin: '0' }}>{t("COMPARE")}</p>
    <h1 id="cmp-h" className="display" style={{ fontSize: 'clamp(48px, 6.6vw, 88px)', maxWidth: '980px' }}>{t("Gitnetix, GitKraken, Fork or Sourcetree?")}</h1>
    <p style={{ margin: '0', fontSize: 'clamp(18px, 2vw, 21px)', color: 'var(--muted)', maxWidth: '700px', textWrap: 'pretty' }}>{t("Four good desktop Git clients. Three of them draw your commit graph. Gitnetix draws your releases. Here is what each one does well, and what it costs.")}</p>
    <p style={{ margin: '0', fontSize: '14px', color: 'var(--faint)', maxWidth: '620px' }}>{tx("Written by the Gitnetix team, so we tried hard to be fair. Checked against each vendor's site on {date}.", { date: <time dateTime={CHECKED}>{longDate(CHECKED)}</time> })}</p>
    </section>

    {/* THE SHORT VERSION */}
    <section aria-labelledby="short-h">
    <h2 id="short-h" className="eyebrow" style={{ margin: '0 0 20px' }}>{t("The short version")}</h2>
    <ul style={{ listStyle: 'none', margin: '0', padding: '0', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(260px, 100%), 1fr))', gap: '16px' }}>
    {cards().map((c, i) => (
    <li key={c.name} style={{ ...card, ...(i === 0 && { borderColor: 'var(--fg)' }) }}>
    <h3 style={{ margin: '0', font: '600 30px/1 var(--display)', letterSpacing: '.02em', textTransform: 'uppercase' }}>{c.name}</h3>
    <dl style={{ margin: '0', display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 14px', fontSize: '15px' }}>
    <dt style={{ color: 'var(--faint)' }}>{t("Price")}</dt><dd style={{ margin: '0', fontWeight: '600' }}>{c.price}</dd>
    <dt style={{ color: 'var(--faint)' }}>{t("Runs on")}</dt><dd style={{ margin: '0' }}>{c.os}</dd>
    <dt style={{ color: 'var(--faint)' }}>{t("Shows")}</dt><dd style={{ margin: '0' }}>{c.view}</dd>
    </dl>
    <p style={{ margin: 'auto 0 0', paddingTop: '14px', borderTop: '1px solid var(--line)', fontSize: '15px', color: 'var(--muted)' }}><strong style={{ color: 'var(--fg)', fontWeight: '600' }}>{t("Best for:")}</strong> {c.best}</p>
    </li>
    ))}
    </ul>
    </section>

    {/* SIDE BY SIDE */}
    <section aria-labelledby="tbl-h" style={{ marginTop: '96px' }}>
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', gap: '20px 40px', marginBottom: '24px' }}>
    <div style={{ maxWidth: '640px' }}>
    <p style={eyebrow}>{t("SIDE BY SIDE")}</p>
    <h2 id="tbl-h" style={h2}>{t("Feature by feature.")}</h2>
    </div>
    <ul aria-label={t("Legend")} style={{ listStyle: 'none', margin: '0', padding: '0', display: 'flex', flexWrap: 'wrap', gap: '8px 20px', fontSize: '14px', color: 'var(--muted)' }}>
    <li style={{ display: 'flex', gap: '8px' }}><MarkIcon mark="yes" />{t("Yes")}</li>
    <li style={{ display: 'flex', gap: '8px' }}><MarkIcon mark="part" />{t("Partly, or with limits")}</li>
    <li style={{ display: 'flex', gap: '8px' }}><MarkIcon mark="no" />{t("No")}</li>
    </ul>
    </div>
    <div className="cmp-scroll" role="region" aria-labelledby="tbl-h" tabIndex={0}>
    <table className="cmp" aria-labelledby="tbl-h">
    <thead><tr><td></td>{APPS.map((a) => <th key={a} scope="col">{a}</th>)}</tr></thead>
    {groups().map((g) => (
    <tbody key={g.title}>
    <tr className="grp"><th scope="colgroup" colSpan={5}>{g.title}</th></tr>
    {g.rows.map(([label, ...cells]) => (
    <tr key={label}>
    <th scope="row">{label}</th>
    {cells.map((c, i) => (
    <td key={APPS[i]}><div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start' }}>{c.mark && <MarkIcon mark={c.mark} />}{c.note && <span style={{ color: c.mark ? 'var(--muted)' : 'var(--fg)' }}>{c.note}</span>}</div></td>
    ))}
    </tr>
    ))}
    </tbody>
    ))}
    </table>
    </div>
    <p style={{ margin: '16px 0 0', fontSize: '14px', color: 'var(--faint)' }}>{tx("Something wrong or out of date? {link} and we will fix it.", { link: <a className="muted u" href={`${REPO}/issues`}>{t("Open an issue")}</a> })}</p>
    </section>

    {/* WHICH ONE */}
    <section aria-labelledby="pick-h" style={{ marginTop: '96px' }}>
    <div style={{ maxWidth: '700px' }}>
    <p style={eyebrow}>{t("WHICH ONE")}</p>
    <h2 id="pick-h" style={h2}>{t("Pick the one that fits how you work.")}</h2>
    <p style={{ margin: '18px 0 0', fontSize: '19px', color: 'var(--muted)', textWrap: 'pretty' }}>{t("Gitnetix is not trying to be a better commit graph. If the graph is how you think, one of the others will suit you better.")}</p>
    </div>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(420px, 100%), 1fr))', gap: '18px', marginTop: '40px' }}>
    <div style={{ ...card, padding: '30px', borderColor: 'var(--fg)' }}>
    <h3 style={{ margin: '0', fontSize: '22px' }}>{t("Pick Gitnetix if")}</h3>
    <ul style={{ listStyle: 'none', margin: '0', padding: '0', display: 'flex', flexDirection: 'column', gap: '14px' }}>
    {ours.map((o) => <li key={o} style={{ display: 'flex', gap: '12px' }}><MarkIcon mark="yes" /><span>{o}</span></li>)}
    </ul>
    </div>
    <div style={{ ...card, padding: '30px' }}>
    <h3 style={{ margin: '0', fontSize: '22px' }}>{t("Pick another client if")}</h3>
    <ul style={{ listStyle: 'none', margin: '0', padding: '0', display: 'flex', flexDirection: 'column', gap: '14px' }}>
    {others.map(([o, who]) => <li key={o} style={{ display: 'flex', gap: '12px' }}><span aria-hidden="true" style={{ color: 'var(--faint)', lineHeight: '1.4' }}>→</span><span>{o} <span style={{ color: 'var(--faint)', whiteSpace: 'nowrap' }}>{who}</span></span></li>)}
    </ul>
    </div>
    </div>
    </section>

    {/* CTA */}
    <section aria-labelledby="try-h" style={{ padding: '120px 0 80px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '22px' }}>
    <span className="stn-main" aria-hidden="true"></span>
    <h2 id="try-h" className="display" style={{ fontSize: 'clamp(44px, 6vw, 76px)' }}>{t("Try it on your own repo.")}</h2>
    <p style={{ margin: '0', fontSize: '19px', color: 'var(--muted)' }}>{t("Free on macOS, Windows and Linux. Keep your current client next to it.")}</p>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', justifyContent: 'center', marginTop: '6px' }}>
    <a className="btn-p btn-xl" href={to('download/')}>{t("Download Gitnetix")}</a>
    <a className="btn-s btn-xl" href={to()}>{t("See how it works")}</a>
    </div>
    </section>
    </div>
  );
}
