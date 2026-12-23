import { REPO, u } from '../lib/changelog';
import { to } from '../lib/pageLang';
import { t, tn } from '../lib/t';
import { THEMES } from '../../../src/lib/themes';
import { Logo } from '../../../src/components/Logo';
import ThemePicker from './ThemePicker';
import type { Lang } from '../lib/i18n';

export type Page = 'home' | 'releases' | 'download' | 'compare' | 'pricing';
/** The language switcher's links (Base.astro): empty when the build makes English alone. */
export type Langs = { lang: Lang; name: string; href: string }[];

/** [label, href, the page it marks as current] */
const nav = () => [
  [t("Agents"), to('#agents')],
  [t("The map"), to('#map')],
  [t("Publish"), to('#ship')],
  [t("Releases"), u('releases/'), 'releases'],
  [t("Compare"), to('compare/'), 'compare'],
  [t("Pricing"), to('pricing/'), 'pricing'],
  [t("FAQ"), to('#faq')],
];

export default function Header({ page, lang, langs }: { page?: Page; lang: Lang; langs: Langs }) {
  const here = langs.find((l) => l.lang === lang)?.name;
  return (
    <header className="site-hdr">
    <nav aria-label={t("Main")} className="hdr-nav">
    <a href={to()} style={{ display: 'flex', alignItems: 'center', gap: '10px', fontWeight: '600', fontSize: '18px', letterSpacing: '-0.01em' }} aria-label={t("Gitnetix home")}>
    <Logo size={30} />
    <span>Gitnetix</span>
    </a>
    <div className="muted-links hdr-links">
    {nav().map(([label, href, key]) => {
      const on = key !== undefined && key === page;
      return <a key={label} href={href} aria-current={on ? 'page' : undefined} style={on ? { color: 'var(--fg)' } : undefined}>{label}{key === 'releases' && lang !== 'en' && ' (EN)'}</a>;
    })}
    </div>
    <div className="hdr-acts">
    {/* a native popover: opens, light-dismisses and closes on Esc without JS; Base.astro's script runs the picks */}
    <button type="button" className="hdr-btn icon" popoverTarget="theme-pop" aria-label={t("Theme")} title={t("Theme")}>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22a10 10 0 1 1 10-10c0 2.8-2.2 4-4.5 4H15a2 2 0 0 0-1.5 3.3A1.6 1.6 0 0 1 12 22Z"></path><circle cx="7.5" cy="10.5" r="1"></circle><circle cx="12" cy="7.5" r="1"></circle><circle cx="16.5" cy="10.5" r="1"></circle></svg>
    </button>
    <div id="theme-pop" popover="auto" className="theme-pop" role="dialog" aria-label={t("Theme")}>
    <p className="eyebrow" style={{ margin: '0 0 14px' }}>{tn(THEMES.length, "{n} theme", "{n} themes")}</p>
    <ThemePicker />
    </div>
    {langs.length > 0 && (
      <>
      {/* each language in its own name, no flags (TRANSLATION-PLAN.md); the footer lists them too, and alone on phones */}
      <button type="button" className="hdr-btn hdr-lang" popoverTarget="lang-pop" aria-label={t("Language: {name}", { name: here ?? '' })} title={t("Language")}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z"></path></svg>
      <span className="hdr-lbl">{here}</span>
      </button>
      <nav id="lang-pop" popover="auto" className="theme-pop" style={{ width: 'max-content' }} aria-label={t("Language")}>
      <p className="eyebrow" style={{ margin: '0 0 14px' }}>{t("Language")}</p>
      <div className="muted-links" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {langs.map((l) => <a key={l.lang} href={l.href} lang={l.lang} hrefLang={l.lang} aria-current={l.lang === lang ? 'true' : undefined} style={l.lang === lang ? { color: 'var(--fg)' } : undefined}>{l.name}</a>)}
      </div>
      </nav>
      </>
    )}
    <a className="hdr-btn" href={REPO} aria-label="GitHub">
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"></path></svg>
    <span className="hdr-lbl">GitHub</span>
    </a>
    <a className="btn-p" href={to('download/')} aria-current={page === 'download' ? 'page' : undefined}>{t("Download")}</a>
    </div>
    </nav>
    </header>
  );
}
