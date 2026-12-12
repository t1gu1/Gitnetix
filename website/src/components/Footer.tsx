import { REPO, u } from '../lib/changelog';
import { Logo } from '../../../src/components/Logo';
import type { Lang } from '../lib/i18n';
import type { Langs } from './Header';

export default function Footer({ lang, langs }: { lang: Lang; langs: Langs }) {
  return (
    <footer style={{ borderTop: '1px solid var(--line)' }}>
    <div style={{ maxWidth: '1240px', margin: '0 auto', padding: '36px 24px', display: 'flex', flexWrap: 'wrap', gap: '20px 40px', alignItems: 'center', fontSize: '14px', color: 'var(--muted)' }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: '1 1 260px' }}><Logo size={24} /><span>Gitnetix</span></div>
    <nav aria-label="Footer" className="muted-links" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 24px' }}>
    <a href={REPO}>GitHub</a>
    <a href={u('releases/')}>Changelog</a>
    <a href={u('compare/')}>Compare</a>
    <a href={u('pricing/')}>Pricing</a>
    <a href={u('account/')}>Account</a>
    <a href={u('#faq')}>FAQ</a>
    <a href={u('download/')}>Download</a>
    <a href={u('releases.xml')}>RSS</a>
    <a href={`${REPO}/blob/main/LICENSE`}>License</a>
    <a href={`${REPO}/blob/main/POLICY.md`}>Policy</a>
    <a href="https://adevjourney.wtf/en/">Made by Guillaume Huard Hughes</a>
    </nav>
    {langs.length > 0 && (
      <nav aria-label="Language" className="muted-links" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 24px' }}>
      {langs.map((l) => <a key={l.lang} href={l.href} lang={l.lang} hrefLang={l.lang} aria-current={l.lang === lang ? 'true' : undefined} style={l.lang === lang ? { color: 'var(--fg)' } : undefined}>{l.name}</a>)}
      </nav>
    )}
    </div>
    </footer>
  );
}
