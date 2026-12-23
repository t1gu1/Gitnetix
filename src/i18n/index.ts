import { createElement, Fragment, useSyncExternalStore, type ReactNode } from "react";

// The interface's translations (TRANSLATION-PLAN.md, rules in .claude/skills/translate/SKILL.md). English is the
// source: each catalog maps the English text, as written in t() and tn(), to its translation.

export type Lang = "en" | "fr" | "de" | "es" | "ja" | "zh-Hans";
/** A language, or the dev builds' pseudo-language: accented, longer, in brackets. */
export type UiLang = Lang | "pseudo";
export type Vars = Record<string, string | number>;
type Forms = Partial<Record<Intl.LDMLPluralRule, string>>;
export type Catalog = Record<string, string | Forms>;

/** Every language by its own name. */
export const NAMES: Record<Lang, string> = { en: "English", fr: "Français", de: "Deutsch", es: "Español", ja: "日本語", "zh-Hans": "简体中文" };

/** Languages no native speaker has reviewed yet: the Language setting says so. */
const BETA: Lang[] = ["de", "es", "ja", "zh-Hans"];

const DEV = !!import.meta.env.DEV;

const LOAD: Record<Exclude<Lang, "en">, () => Promise<{ default: Catalog }>> = {
  fr: () => import("./fr.json"),
  de: () => import("./de.json"),
  es: () => import("./es.json"),
  ja: () => import("./ja.json"),
  "zh-Hans": () => import("./zh-Hans.json"),
};

/** The Language setting's choices, and in dev builds the pseudo-language. */
export const UI_LANGS = [
  ...(Object.keys(NAMES) as Lang[]).map((l) => ({ value: l, label: BETA.includes(l) ? `${NAMES[l]} (Beta)` : NAMES[l] })),
  ...(DEV ? [{ value: "pseudo", label: "Pseudo" }] : []),
];

/** A "context|" before the English tells apart two meanings of one word: t("stash|Drop"), t("files|Drop"). */
const CONTEXT = /^[a-z][a-z ]*\|/;

const fill = (text: string, vars?: Vars) => (vars ? text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : text);

const PLAIN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const FANCY = Array.from("áƀçđéƒĝĥíĵķļɱñóþǫŕšţúṽŵẋýžÁƁÇĐÉƑĜĤÍĴĶĻṀÑÓÞǪŔŠŢÚṼŴẊÝŽ");

/** `text` accented, 40% longer and in brackets, its placeholders kept: text that skipped t() stays plain. */
export function pseudo(text: string) {
  const out = text.replace(/\{\w+\}|[a-zA-Z]/g, (c) => (c.length > 1 ? c : FANCY[PLAIN.indexOf(c)]));
  return `[${out}${"~".repeat(Math.ceil(text.length * 0.4))}]`;
}

/** `text` in `lang` from `catalog`, its {placeholders} filled from `vars`. English when the catalog lacks it. */
export function translate(lang: UiLang, catalog: Catalog, text: string, vars?: Vars) {
  const english = text.replace(CONTEXT, "");
  const own = catalog[text];
  return fill(lang === "pseudo" ? pseudo(english) : typeof own === "string" && own ? own : english, vars);
}

/** The form of a count `n` in `lang`: `one` and `other` are the English forms, and `other` is the catalog's key. A
 * language's missing form falls back to its `other`. {n} is the number, written the language's way. */
export function translatePlural(lang: UiLang, catalog: Catalog, n: number, one: string, other: string, vars?: Vars) {
  const [rules, numbers] = counting(lang === "pseudo" ? "en" : lang);
  const rule = rules.select(n);
  const english = (rule === "one" ? one : other).replace(CONTEXT, "");
  const forms = catalog[other];
  const own = typeof forms === "object" ? (forms[rule] ?? forms.other) : undefined;
  const text = lang === "pseudo" ? pseudo(english) : (own ?? english);
  return fill(text, { ...vars, n: numbers.format(n) });
}

// Made once per language: the branch map counts thousands of times in one redraw, and each new Intl object costs ~10 µs.
const counters = new Map<string, [Intl.PluralRules, Intl.NumberFormat]>();
function counting(locale: string) {
  let c = counters.get(locale);
  if (!c) counters.set(locale, (c = [new Intl.PluralRules(locale), new Intl.NumberFormat(locale)]));
  return c;
}

/** The language the interface shows for the saved setting: English for one the app doesn't have. */
export function shown(code: string | undefined): UiLang {
  if (code === "pseudo") return DEV ? "pseudo" : "en";
  return code && code in NAMES ? (code as Lang) : "en";
}

/** The first of the browser's languages the app has, for screens shown before any computer's setting is known: "fr-CA"
 *  is French, "zh-CN" Simplified Chinese, "zh-TW" none of them. */
export function browserLang(tags: readonly string[] = navigator.languages): Lang | undefined {
  for (const tag of tags) {
    const l = new Intl.Locale(tag).maximize();
    const code = l.language === "zh" ? (l.script === "Hans" ? "zh-Hans" : "") : l.language;
    if (code in NAMES) return code as Lang;
  }
  return undefined;
}

/** On a first run, the OS language when the app has it, asked once per window (`seen` says it was):
 *  a language picked during the setup stays after a relaunch. */
export function firstRunLang(seen = askedBefore, tags?: readonly string[]) {
  if (seen()) return undefined;
  const l = browserLang(tags);
  return l === "en" ? undefined : l;
}
function askedBefore() {
  const was = !!localStorage.getItem("gitnetix.firstRunLang");
  localStorage.setItem("gitnetix.firstRunLang", "1");
  return was;
}

let lang: UiLang = "en";
let catalog: Catalog = {};
let asked = 0;
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));

/** Shows the interface in the language the setting `code` names, once its catalog is loaded. */
export async function setLang(code: string | undefined) {
  const next = shown(code);
  const ask = ++asked;
  const cat = next === "en" || next === "pseudo" ? {} : (await LOAD[next]()).default;
  if (ask !== asked || next === lang) return;
  lang = next;
  catalog = cat;
  document.documentElement.lang = next === "pseudo" ? "en" : next;
  listeners.forEach((f) => f());
}

/** The language and its catalog at once, for the website: each page is built in one language and never changes it. */
export function setCatalog(code: Lang, cat: Catalog) {
  lang = code;
  catalog = cat;
}

/** The interface language. A component that calls it re-renders when it changes: the app's root does, so the whole
 * tree follows, except components in memo(), which call it themselves when they hold text. */
export const useLang = () => useSyncExternalStore(subscribe, () => lang);

export const t = (text: string, vars?: Vars) => translate(lang, catalog, text, vars);
export const tn = (n: number, one: string, other: string, vars?: Vars) => translatePlural(lang, catalog, n, one, other, vars);
/** t() with React nodes in its placeholders, for a sentence with code or a link inside:
 *  `tx("Install {bin} to use it", { bin: <span className="mono">git</span> })`. */
export const tx = (text: string, nodes: Record<string, ReactNode>) => withNodes(translate(lang, catalog, text), nodes);
/** `nodes` in the {placeholders} of a text already translated: tn() with code inside,
 *  `withNodes(tn(n, "{branch} is {n} commit behind", "{branch} is {n} commits behind"), { branch: <code>{b}</code> })`. */
export const withNodes = (text: string, nodes: Record<string, ReactNode>) =>
  text.split(/(\{\w+\})/).map((part, i) => {
    const key = /^\{(\w+)\}$/.exec(part)?.[1];
    return key && key in nodes ? createElement(Fragment, { key: i }, nodes[key]) : part;
  });

/** The `Intl` locale of the interface language: English for the pseudo-language. */
export const locale = () => (lang === "pseudo" ? "en" : lang);
/** A number written the interface language's way: `num(1.5, { maximumFractionDigits: 1 })` is "1,5" in French. */
export const num = (n: number, o?: Intl.NumberFormatOptions) => (o ? new Intl.NumberFormat(locale(), o) : counting(locale())[1]).format(n);
/** Names joined the interface language's way: "a, b and c", "a, b et c", "a、b和c". English takes British English's
 *  list, without the serial comma the app's English never writes. */
export const list = (items: string[]) => new Intl.ListFormat(locale() === "en" ? "en-GB" : locale(), { type: "conjunction" }).format(items);

// The dev builds' pseudo-language stays in this window: saved in the config, it would reach the account and the
// language AI writes in.
const PSEUDO = "gitnetix.pseudo";
/** The language to show for the saved setting `code`: the pseudo-language while it is on in this window. */
export const chosen = (code: string | undefined) => (DEV && localStorage.getItem(PSEUDO) ? "pseudo" : code);
/** Settings › Language: shows `code` at once, and saves a real language with `save`. */
export function pick(code: string, save: (code: string) => void) {
  if (DEV) localStorage.setItem(PSEUDO, code === "pseudo" ? "1" : "");
  if (code !== "pseudo") save(code);
  void setLang(code);
}
