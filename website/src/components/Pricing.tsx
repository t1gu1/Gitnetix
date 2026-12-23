import type { ReactNode } from 'react';
import { to } from '../lib/pageLang';
import { t, tx, usd } from '../lib/t';
import { Icon } from '../../../src/components/Icon';

type Plan = { id: string; name: string; who: string; price: string; per: string; cta: string; href: string; lead: string; items: [title: string, text: ReactNode, icon?: string][] };

/** The plans as the back-end opens them (gitnetix-back-end, src/plans.ts). The amounts in `per` must match the Stripe prices (STRIPE_PRICE_PRO, STRIPE_PRICE_TEAM). */
const plans = (): Plan[] => [
  {
    id: 'free',
    name: t("plan|Free"),
    who: t("For anyone, on as many computers as you like."),
    price: usd(0),
    per: t("No account, no card."),
    cta: t("Download"),
    href: to('download/'),
    lead: t("The whole app, including"),
    items: [
      [t("The branch map"), t("Your branches on a map of releases, instead of a commit graph.")],
      [t("Releases from any branch"), t("The changelog dated, the tag made, the branch and its tag pushed, in one action.")],
      [t("An agent on every branch"), t("Claude Code, Codex, Antigravity, Copilot or Ollama, each in its own worktree, on your own sign-in or API key.")],
      [t("Pull requests and tickets"), t("Review, comment and merge without leaving the app, with tickets matched to your branches.")],
    ],
  },
  {
    id: 'pro',
    name: 'Pro',
    who: t("For you, on every computer you use."),
    price: t("7 days free"),
    per: t("Then {price} a month.", { price: usd(6.99) }),
    cta: t("Try 7 days free"),
    href: to('account/'),
    lead: t("Everything in Free, plus"),
    items: [
      [t("Sync across computers"), t("Your profiles, project lists and settings follow you to every computer you sign in on.")],
      [t("Encrypted backups"), t("Your settings, templates, AI setup, agent sessions and project list, with each project's name and folder but none of its files. Never your tokens. Once a day when something changed, or when you ask. The newest 100 are kept, up to 25 MB.")],
      [t("Live updates"), t("Pull requests, checks and pushes on the GitHub, GitLab, Bitbucket and Gitea repositories you administer show up within seconds, not at the next check.")],
      [t("End-to-end encrypted"), t("Your devices encrypt your lists, settings and backups, so the Gitnetix server can't read them.")],
      [t("Your phone from anywhere"), <>{t("Code and manage agents from your phone on any network. Photograph a QR code and the app opens in its browser. Your phone says when an agent needs you, and a message you send while your computer is off reaches the agent when it is back.")}<span className="plan-note">{tx("Works with the PWA {link}", { link: <a className="u" href="https://app.gitnetix.app/">app.gitnetix.app</a> })}</span><span className="plan-note">iOS, Android<span className="vtag">{t("Coming soon")}</span></span></>, 'phone'],
    ],
  },
  {
    id: 'team',
    name: 'Team',
    who: t("For a company that shares projects and rules."),
    price: t("7 days free"),
    per: t("Then {price} a month, per seat.", { price: usd(11.99) }),
    cta: t("Try 7 days free"),
    href: '#start',
    lead: t("Pro for every member, plus"),
    items: [
      [t("A shared project list"), t("The enterprise's projects on every member's computer, encrypted with a key only members hold.")],
      [t("Who works on what"), t("Each branch on the map says which teammate's agent is working on it now, or who committed on it last and when, even before they push.")],
      [t("Twice the backup space"), t("Each member keeps up to 50 MB of backups, instead of Pro's 25 MB.")],
      [t("Roles and invitations"), t("Owner, admin, member and viewer. Invite by GitHub login or email.")],
      [t("Policies"), t("Protected branches, signed commits, the branch types allowed and which agents may run. Each member's Gitnetix follows them.")],
      [t("Shared templates"), t("Admins share their AI templates for commit messages, pull requests, release notes and the rest. Each member's Gitnetix writes with them first on the enterprise's projects.")],
      [t("The enterprise's log"), t("Members, roles, keys, policies and projects, for admins, kept a year.")],
      [t("Billing for a company"), t("Seats, card and invoices in the billing portal, with your company tax ID on invoices.")],
    ],
  },
];

/** What changed lately in a paid plan's item, keyed by its title: a dot and a line under the item. Drop an entry once it is old news. */
const news = (): Record<string, string> => ({
  [t("Sync across computers")]: t("Open a project lists the projects on your other computers that aren't on this one, and one click clones them here."),
  [t("Live updates")]: t("GitLab, Bitbucket, Gitea and Forgejo repositories, not only GitHub."),
  [t("Your phone from anywhere")]: t("Notifications on your phone, and messages that wait while your computer is off."),
  [t("Who works on what")]: t("Mine on the map also keeps the branches your teammates worked on lately."),
  [t("Shared templates")]: t("Admins turn each template on or off for the team, and share their edits in one click."),
});

/** What the back-end stores and can't open, and what it reads (gitnetix-back-end README, "What the server still sees"). */
const hidden = () => [t("Your project list and the addresses of your repositories"), t("Your settings, templates and AI setup"), t("Your backups"), t("Your enterprise's project list, policies and templates"), t("Which branches your team works on")];
const seen = () => [t("Your GitHub login, email and plan"), t("Enterprise names, members, roles and invitations"), t("Device names and when they are online"), t("When your computers share team activity"), t("How many projects you sync, their sizes and when they changed"), t("Sign-in IP addresses, in your security log"), t("Which screens and buttons you use and which errors you meet, without names or code, until you turn off Usage statistics")];

const faq = (): [string, string][] => [
  [t("Do I need an account to use Gitnetix?"), t("No. The app works without one, on as many computers as you like. An account only matters with Pro or Team.")],
  [t("How do the 7 free days work?"), t("A first subscription starts with 7 free days. Stripe asks for a card at checkout and charges it when the 7 days end, unless you cancel before. The free days come once per person. An account or enterprise that subscribed before pays from the first day, and so does a new enterprise bought by someone who already had a free trial.")],
  [t("What happens if I cancel?"), t("Your plan runs to the end of the period you paid for. After that, sync, new backups and live updates stop. Your data stays on your account. You can still restore or delete your backups, and sync resumes if you subscribe again.")],
  [t("How do I pay? Is tax included?"), t("Through Stripe. Checkout shows the tax for your billing address before you pay, and takes a company tax ID. Your card, invoices, seats and cancelling are in Stripe's billing portal. Open it from Gitnetix, in Settings, Gitnetix account, Billing, Manage, or from your account page on this site.")],
  [t("How do Team seats work?"), t("Each member and each pending invitation takes a seat, and you buy at least as many seats as members. Every member gets the Pro features through the enterprise, so nobody needs their own Pro. Admins change the seat count in the billing portal.")],
  [t("What's in a backup?"), t("Gitnetix's own files, not your repositories. A backup holds your project list with each project's name, folder and settings, your profiles, templates and AI setup, and your agent sessions with their chats. Your code stays in Git and on your Git host. Your tokens stay in each computer's keychain. Your computer compresses and encrypts each backup before sending it, and a backup is usually under 1 MB. Pro keeps up to 25 MB of backups, and Team up to 50 MB for each member. When a new backup doesn't fit, the oldest ones are deleted to make room. A restore replaces this computer's settings and keeps the current ones in a folder next to them.")],
  [t("Can the Gitnetix server read my code?"), t("No. Your code never goes to it. The account's GitHub sign-in asks only for your profile and email, so the server holds no token that opens a repository. For live updates, your Git host tells the server that a repository changed, and your Gitnetix reads what changed with its own sign-in.")],
  [t("Do I need GitHub?"), t("Yes, to sign in. The account uses Sign in with GitHub. Your projects can be on any Git host, and sync and backups work with all of them. Live updates need a repository you administer on GitHub, GitLab, Bitbucket or Gitea.")],
];

const h2 = { fontSize: 'clamp(36px, 4.6vw, 56px)' };

/** The pricing page: the free app, then Pro and Team, which the app sells (Settings, Gitnetix account). Styles live in pages/pricing.astro. */
export default function Pricing() {
  const fresh = news();
  return (
    <div style={{ maxWidth: '1240px', margin: '0 auto', padding: '0 24px 40px' }}>
    {/* HERO */}
    <section aria-labelledby="pr-h" style={{ padding: '80px 0 56px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '20px' }}>
    <p className="eyebrow" style={{ margin: '0' }}>{t("Pricing")}</p>
    <h1 id="pr-h" className="display" style={{ fontSize: 'clamp(48px, 6.6vw, 88px)', maxWidth: '980px' }}>{t("The app is free.")}{' '}<span className="dim">{t("The account is Pro.")}</span></h1>
    <p style={{ margin: '0', fontSize: 'clamp(18px, 2vw, 21px)', color: 'var(--muted)', maxWidth: '720px', textWrap: 'pretty' }}>{t("The whole Git client is free on macOS, Windows and Linux, with no sign-in. Pro adds a Gitnetix account that syncs your projects and settings across computers, backs them up and brings live updates from your Git host. Team gives your company a shared project list and rules, and shows who works on which branch.")}</p>
    <p style={{ margin: '0', fontSize: '14px', color: 'var(--faint)' }}>{t("A first subscription starts with 7 free days.")}</p>
    </section>

    {/* PLANS */}
    <ul className="plans" aria-label={t("Plans")}>
    {plans().map((p) => (
    <li key={p.id} className={`box plan${p.id === 'pro' ? ' on' : ''}`}>
    <div>
    <h2>{p.name}</h2>
    <p className="plan-who">{p.who}</p>
    </div>
    <div>
    <p className="price">{p.price}</p>
    <p className="per">{p.per}</p>
    </div>
    <a className={p.id === 'pro' ? 'btn-p' : 'btn-s'} href={p.href}>{p.cta}</a>
    <div className="plan-adds">
    <p className="eyebrow">{p.lead}</p>
    <ul className="checks">
    {p.items.map(([title, text, icon = 'check']) => <li key={title}><Icon name={icon} size={16} stroke={1.6} /><span><b>{title}</b>{text}{fresh[title] && <span className="plan-new"><i className="new-dot" aria-hidden="true"></i><span><strong>{t("New")}</strong> {fresh[title]}</span></span>}</span></li>)}
    </ul>
    </div>
    </li>
    ))}
    </ul>

    {/* ENCRYPTION */}
    <section aria-labelledby="enc-h" style={{ marginTop: '96px' }}>
    <div style={{ maxWidth: '760px' }}>
    <p className="eyebrow">{t("End-to-end encrypted")}</p>
    <h2 id="enc-h" className="display" style={h2}>{t("Encrypted before it leaves your computer.")}</h2>
    <p className="lead" style={{ marginTop: '18px' }}>{t("Your devices encrypt your project lists, settings and backups with a key the Gitnetix server never gets. A new computer opens them once a computer already signed in approves it, after both show the same code, or with the recovery key you keep.")}</p>
    </div>
    <div className="cards" style={{ marginTop: '40px', gridTemplateColumns: 'repeat(auto-fit, minmax(min(420px, 100%), 1fr))' }}>
    <div className="box feat" style={{ padding: '30px', gap: '18px', borderColor: 'var(--line2)' }}>
    <h3>{t("What the server can't read")}</h3>
    <ul className="checks ink">{hidden().map((x) => <li key={x}><Icon name="lock" size={16} />{x}</li>)}</ul>
    </div>
    <div className="box feat" style={{ padding: '30px', gap: '18px' }}>
    <h3>{t("What the server sees")}</h3>
    <ul className="checks dim">{seen().map((x) => <li key={x}><Icon name="eye" size={16} />{x}</li>)}</ul>
    </div>
    </div>
    <p style={{ margin: '16px 0 0', fontSize: '14px', color: 'var(--faint)' }}>{t("Lose every signed-in computer and the recovery key, and the encrypted data is gone for good. Nobody can open it, us included.")}</p>
    </section>

    {/* FAQ */}
    <section aria-labelledby="pfaq-h" style={{ marginTop: '96px' }}>
    <p className="eyebrow">{t("Questions")}</p>
    <h2 id="pfaq-h" className="display" style={h2}>{t("Billing, answered.")}</h2>
    <div className="faq">
    {faq().map(([q, a], i) => (
    <details key={q} open={i === 0}>
    <summary><h3>{q}</h3><span className="chev" aria-hidden="true">+</span></summary>
    <p>{a}</p>
    </details>
    ))}
    </div>
    </section>

    {/* START: subscribing, from the app or the account page */}
    <section id="start" aria-labelledby="start-h" style={{ padding: '120px 0 80px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '22px' }}>
    <span className="stn-main" aria-hidden="true"></span>
    <h2 id="start-h" className="display" style={{ fontSize: 'clamp(44px, 6vw, 76px)' }}>{t("Start your 7 free days.")}</h2>
    <p style={{ margin: '0', fontSize: '19px', color: 'var(--muted)' }}>{t("Three steps, in the app. Pro can also start from your account page on this site.")}</p>
    <ol className="cards" style={{ width: '100%', margin: '24px 0 0', textAlign: 'left' }}>
    <li className="box feat"><span className="step-n" aria-hidden="true">1</span><h3>{t("Download Gitnetix")}</h3><p>{t("Free on macOS, Windows and Linux. Already have it? The account needs v0.37.0 or later, and the app offers the update on launch.")}</p></li>
    <li className="box feat"><span className="step-n" aria-hidden="true">2</span><h3>{t("Sign in with GitHub")}</h3><p>{t("Open Settings from your profile picture, top right, then Gitnetix account. Sign in, set up encryption and keep the recovery key it shows.")}</p></li>
    <li className="box feat" style={{ borderColor: 'var(--line2)' }}><span className="step-n on" aria-hidden="true">3</span><h3>{t("Subscribe")}</h3><p>{t("Press Subscribe next to Pro or Team. Team asks for your enterprise's name and its seats. Stripe's checkout opens in your browser.")}</p></li>
    </ol>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', justifyContent: 'center', marginTop: '12px' }}>
    <a className="btn-p btn-xl" href={to('download/')}>{t("Download Gitnetix")}</a>
    <a className="btn-s btn-xl" href={to('account/')}>{t("Your account")}</a>
    </div>
    </section>
    </div>
  );
}
