// The site's languages (TRANSLATION-PLAN.md, website). English is the source and stays at the root; each other language
// lives under /<its code in lowercase>/, such as /zh-hans/. A build makes English only, plus what SITE_LANGS lists:
// `SITE_LANGS=en,fr bun run build`. The published site's list is in .github/workflows/website.yml.
export const LANGS = {
  en: { og: 'en_US' },
  fr: { og: 'fr_FR' },
  de: { og: 'de_DE' },
  es: { og: 'es_ES' },
  ja: { og: 'ja_JP' },
  'zh-Hans': { og: 'zh_CN' },
};
export type Lang = keyof typeof LANGS;

const asked = (process.env.SITE_LANGS ?? '').split(',').map((l) => l.trim()).filter(Boolean);
for (const l of asked) if (!(l in LANGS)) throw new Error(`SITE_LANGS: no language "${l}". Use ${Object.keys(LANGS).join(', ')}.`);
/** The languages this build makes, English first. */
export const SITE_LANGS = [...new Set(['en', ...asked])] as Lang[];

/** getStaticPaths for the pages in src/pages/[...locale]/: English at the root, the others under their code. */
export const localePaths = () => SITE_LANGS.map((l) => ({ params: { locale: l === 'en' ? undefined : l.toLowerCase() } }));

/** The language of a URL path: /ja/pricing/ is Japanese, /pricing/ and /releases/ English. */
export function langOf(path: string): Lang {
  const first = path.slice(import.meta.env.BASE_URL.length).split('/')[0];
  return SITE_LANGS.find((l) => l !== 'en' && l.toLowerCase() === first) ?? 'en';
}

/** A URL path in another language: /ja/pricing/ is /pricing/ in English and /fr/pricing/ in French. */
export function pathIn(path: string, lang: Lang): string {
  const base = import.meta.env.BASE_URL;
  const from = langOf(path);
  const page = path.slice(base.length + (from === 'en' ? 0 : from.length + 1));
  return base + (lang === 'en' ? '' : `${lang.toLowerCase()}/`) + page;
}
