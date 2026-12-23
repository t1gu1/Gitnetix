// Checks the interface's catalogs (src/i18n/*.json) against the text the code sends through t() and tn(), and the
// engine's (crates/core/i18n/*.json) against its msg!() templates, and the website's (website/src/i18n/*.json, for what the
// interface's lack): every text translated in every catalog, no entry left
// that no code uses, the same {placeholders} as the English, and every plural form the language needs. German labels
// much longer than the English are warnings. Exits 1 on an error. How to translate: .claude/skills/translate/SKILL.md.
//
//   bun scripts/i18n-check.mjs
//
// It reads t("…"), tx("…", nodes) and tn(count, "…", "…") with plain double-quoted strings, so text built at run time can't hide:
// pass values through {placeholders}.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const STR = String.raw`"((?:[^"\\\n]|\\.)*)"`;
const T = new RegExp(String.raw`(?<![\w.$])tx?\(\s*${STR}`, "g");
const TN = new RegExp(String.raw`(?<![\w.$])tn\(([^"\x60]*?),\s*${STR}\s*,\s*${STR}`, "g");
const ANY_TN = /(?<![\w.$])tn\(/g;
const BUILT = /(?<![\w.$])(?:tx?\(\s*`|tn\([^"`)]*?,\s*`)/g;
const CONTEXT = /^[a-z][a-z ]*\|/;
const unquote = (raw) => {
  try {
    return JSON.parse(`"${raw.replace(/\\'/g, "'")}"`);
  } catch {
    return raw;
  }
};
const holes = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Errors and warnings for `files` ({ path, text }) against `catalogs` ({ lang: catalog }). `shared`: catalogs that `files`
 * read too, first, and that other code keeps complete: a text in both is an error. */
export function check(files, catalogs, shared = {}) {
  const errors = [];
  const warnings = [];
  const used = new Map(); // key → { english, one?, plural, at }
  for (const { path, text } of files) {
    const line = (i) => `${path}:${text.slice(0, i).split("\n").length}`;
    const use = (key, entry, at) => {
      const was = used.get(key);
      if (!was) return used.set(key, { ...entry, at });
      if (was.plural !== entry.plural) errors.push(`"${key}" is both a text and a plural (${was.at}, ${at}): add a context`);
      else if (entry.plural && was.one !== entry.one) errors.push(`"${key}" has two singulars, "${was.one}" and "${entry.one}" (${was.at}, ${at}): add a context`);
    };
    for (const m of text.matchAll(T)) use(unquote(m[1]), { plural: false }, line(m.index));
    let plurals = 0;
    for (const m of text.matchAll(TN)) {
      plurals++;
      use(unquote(m[3]), { plural: true, one: unquote(m[2]) }, line(m.index));
    }
    const all = [...text.matchAll(ANY_TN)];
    if (all.length !== plurals) errors.push(`${path}: a tn() without two plain "…" strings after its count (${all.map((m) => line(m.index)).join(", ")})`);
    for (const m of text.matchAll(BUILT)) errors.push(`${line(m.index)}: text built in a template literal: write it in "…" with {placeholders}`);
  }

  for (const [lang, catalog] of Object.entries(catalogs)) {
    const rules = new Intl.PluralRules(lang);
    const reach = (cat) => Array.from({ length: 1001 }, (_, i) => i).filter((i) => rules.select(i) === cat);
    // Forms integers reach: Spanish and French "many" (a million) fall back to "other".
    const needed = rules.resolvedOptions().pluralCategories.filter((c) => reach(c).length);
    const bad = (key, what) => errors.push(`${lang}: "${key}" ${what} (${used.get(key)?.at ?? "no code uses it"})`);
    const own = (key, english, text, mayDropN) => {
      if (!text) return bad(key, "is empty");
      if (CONTEXT.test(text)) return bad(key, "keeps its context in the translation");
      const want = holes(english).filter((h) => !(mayDropN && h === "n"));
      const got = holes(text);
      if (!want.every((h) => got.includes(h)) || got.some((h) => !holes(english).includes(h))) bad(key, `has {${got.join("}, {")}} where the English has {${holes(english).join("}, {")}}`);
      const short = english.replace(CONTEXT, "");
      if (lang === "de" && short.length <= 20 && text.length > short.length * 1.5) warnings.push(`de: "${text}" is ${(text.length / short.length).toFixed(1)}× "${short}": check it fits (${used.get(key).at})`);
    };
    for (const [key, entry] of used) {
      const value = shared[lang]?.[key] ?? catalog[key];
      if (shared[lang]?.[key] !== undefined && catalog[key] !== undefined) bad(key, "is in the app's catalog too: drop it here");
      const english = key.replace(CONTEXT, "");
      if (value === undefined) bad(key, "is missing");
      else if (!entry.plural && typeof value !== "string") bad(key, "is a plural in the catalog but t() in the code");
      else if (entry.plural && typeof value !== "object") bad(key, "is one text in the catalog but tn() in the code: give its plural forms");
      else if (!entry.plural) own(key, english, value);
      else {
        for (const cat of needed) if (!value[cat]) bad(key, `has no "${cat}" form`);
        for (const [cat, text] of Object.entries(value)) {
          if (!rules.resolvedOptions().pluralCategories.includes(cat)) bad(key, `has a "${cat}" form, which ${lang} doesn't use`);
          // A form only the number 1 takes may say "one" instead of {n}; French "one" also takes 0, so it can't.
          else own(key, english, text, same(reach(cat), [1]));
        }
      }
    }
    for (const key of Object.keys(catalog)) if (!used.has(key)) bad(key, "is in the catalog but no code uses it");
  }
  return { errors, warnings };
}

const readCatalogs = (dir) =>
  Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => [f.slice(0, -5), JSON.parse(readFileSync(join(dir, f), "utf8"))]),
  );

/** The engine's sources, outside their tests and comments, with each msg!("…") read as a t("…") and msgn!(n, "…", "…") as a tn(). */
export const asTemplates = (text) =>
  text
    .split("#[cfg(test)]\nmod tests")[0]
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/(?<![\w.$])(tx?|tn)\(/g, "_$1(")
    .replace(/(?<![\w.$])msg!\(/g, "t(")
    .replace(/(?<![\w.$])msgn!\(/g, "tn(");

function rustFiles(root) {
  return ["crates", "src-tauri/src"].flatMap((top) =>
    readdirSync(join(root, top), { recursive: true })
      .filter((f) => f.endsWith(".rs") && !/(^|\/)(tests|target)\//.test(f))
      .map((f) => ({ path: join(top, f), text: asTemplates(readFileSync(join(root, top, f), "utf8")) })),
  );
}

if (import.meta.main) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const dir = join(root, "src/i18n");
  const files = readdirSync(join(root, "src"), { recursive: true })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.startsWith("i18n"))
    .map((f) => ({ path: relative(root, join(root, "src", f)), text: readFileSync(join(root, "src", f), "utf8") }));
  // The native phone app's relay errors, error("code", "…"): the same texts as src/api/relay.ts, shown through t().
  const relay = "crates/relay/src/phone.rs";
  files.push({ path: relay, text: asTemplates(readFileSync(join(root, relay), "utf8")).replace(/(?<![\w.$])error\(\s*"\w+",\s*(?=")/g, "t(") });
  const catalogs = readCatalogs(dir);
  const app = check(files, catalogs);
  const engine = check(rustFiles(root), readCatalogs(join(root, "crates/core/i18n")));
  const pages = readdirSync(join(root, "website/src"), { recursive: true })
    .filter((f) => /\.(tsx?|astro)$/.test(f))
    .map((f) => ({ path: join("website/src", f), text: readFileSync(join(root, "website/src", f), "utf8") }));
  const site = check(pages, readCatalogs(join(root, "website/src/i18n")), catalogs);
  const errors = [...app.errors, ...engine.errors.map((e) => `engine: ${e}`), ...site.errors.map((e) => `website: ${e}`)];
  const warnings = [...app.warnings, ...engine.warnings.map((w) => `engine: ${w}`), ...site.warnings.map((w) => `website: ${w}`)];
  for (const w of warnings) console.warn(`warning: ${w}`);
  for (const e of errors) console.error(`error: ${e}`);
  console.log(`${Object.keys(catalogs).join(", ")}: ${errors.length} errors, ${warnings.length} warnings`);
  process.exit(errors.length ? 1 : 0);
}
