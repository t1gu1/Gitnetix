// The language of the page being built. Build time only: the browser gets its texts from the page (t.ts).
import { setCatalog, type Catalog } from '../../../src/i18n';
import { u } from './changelog';
import { langOf, pathIn, type Lang } from './i18n';

const APP = import.meta.glob<Catalog>('../../../src/i18n/*.json', { eager: true, import: 'default' });
const SITE = import.meta.glob<Catalog>('../i18n/*.json', { eager: true, import: 'default' });
/** The app's texts, and the site's own (src/i18n): a text both use is in the app's catalog alone. */
const catalogOf = (l: Lang): Catalog => ({ ...APP[`../../../src/i18n/${l}.json`], ...SITE[`../i18n/${l}.json`] });

let lang: Lang = 'en';
let catalog: Catalog = {};

/** Every text from here on in the language of the URL `path`. Astro builds one page at a time (build.concurrency). */
export function speak(path: string) {
  lang = langOf(path);
  catalog = lang === 'en' ? {} : catalogOf(lang);
  setCatalog(lang, catalog);
}

/** A page of the site in the language of the page being built: `to('pricing/')`. Releases are in English only: u(). */
export const to = (path = '') => pathIn(u(path), lang);

/** The source of the home page's demo and of the app's files it shows texts of. */
export const DEMO = Object.values(
  import.meta.glob<string>(['../components/{HeroDemo,AgentCards}.tsx', '../components/demo/*', '../../../src/lib/{agentLog,format,kinds,prStatus,themes,ticketStatus}.ts', '../../../src/components/WorkLine.tsx'], { eager: true, query: '?raw', import: 'default' }),
);

/** The texts `sources` write in t, tn and tx, translated, for the browser. Nothing in English: the code has them. */
export function textsOf(sources: string[]): Catalog {
  const code = sources.join('\n');
  return Object.fromEntries(Object.entries(catalog).filter(([key]) => code.includes(JSON.stringify(key))));
}
