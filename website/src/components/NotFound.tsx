import { to } from '../lib/pageLang';
import { t } from '../lib/t';

export default function NotFound() {
  return (
    <section style={{ maxWidth: '760px', margin: '0 auto', padding: '120px 24px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '20px' }}>
    <p className="mono" style={{ margin: '0', color: 'var(--warn)' }}>fatal: not a valid ref</p>
    <h1 data-t className="display" style={{ fontSize: 'clamp(48px, 6.4vw, 84px)' }}>{t("This branch was cleaned up.")}</h1>
    <p data-t style={{ margin: '0', color: 'var(--muted)', fontSize: '19px' }}>{t("The page you were looking for isn't here.")}</p>
    <a data-t className="btn-p btn-xl" href={to()}>{t("Back to main")}</a>
    </section>
  );
}
