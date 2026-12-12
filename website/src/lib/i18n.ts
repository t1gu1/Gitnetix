// The site's languages (TRANSLATION-PLAN.md, website). English is the source and stays at the root; each other language
// lives under /<its code in lowercase>/, such as /zh-hans/. Production builds English only until a translation ships:
// `SITE_LANGS=en,fr bun run build` adds languages to a preview build.
export const LANGS = {
  en: { name: 'English', og: 'en_US' },
  fr: { name: 'Français', og: 'fr_FR' },
  de: { name: 'Deutsch', og: 'de_DE' },
  es: { name: 'Español', og: 'es_ES' },
  ja: { name: '日本語', og: 'ja_JP' },
  'zh-Hans': { name: '简体中文', og: 'zh_CN' },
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
