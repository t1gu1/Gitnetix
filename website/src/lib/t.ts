// The site's texts, through the app's own t, tn and tx: what the demo shows is the app's translation.
// While building, middleware.ts sets each page's language. In the browser, the demo and the account page find their texts
// in the page (Base.astro's `texts`): importing this reads them, before anything renders.
import { locale, setCatalog, t, type Lang } from '../../../src/i18n';

const page = typeof document === 'undefined' ? null : document.getElementById('texts');
if (page) setCatalog(document.documentElement.lang as Lang, JSON.parse(page.textContent!));

export { list, locale, num, t, tn, tx, withNodes } from '../../../src/i18n';

/** Prices are in US dollars in every language. */
export const usd = (n: number) => new Intl.NumberFormat(locale(), { style: 'currency', currency: 'USD', minimumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);

const UNITS = { m: 'minute', h: 'hour', d: 'day', w: 'week' } as const;
/** A made-up date of the demo ("just now", "4d ago", "30 min ago", "Oct 8", "Sep 30, 2026") in the page's language, as the app's ago() writes it. */
export function when(text: string) {
  const l = locale();
  if (l === 'en') return text;
  if (text === 'just now') return t("just now");
  const rel = new Intl.RelativeTimeFormat(l, { style: 'short', numeric: 'auto' });
  if (text === 'yesterday') return rel.format(-1, 'day');
  if (text === 'last week') return rel.format(-1, 'week');
  const back = /^(\d+) ?([mhdw])\w*( ago)?$/.exec(text);
  if (back) return new Intl.RelativeTimeFormat(l, { style: 'short' }).format(-Number(back[1]), UNITS[back[2] as keyof typeof UNITS]);
  const year = /, \d{4}$/.test(text);
  return new Date(`${text}${year ? '' : ', 2026'} 12:00`).toLocaleDateString(l, { month: 'short', day: 'numeric', ...(year && { year: 'numeric' }) });
}
