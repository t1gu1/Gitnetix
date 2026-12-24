// What make.sh sets: FILM_LANG is the film's language, FILM_TOOLS holds Playwright, FILM_OUT what is made for that language.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
export const { FILM_LANG: LANG, FILM_TOOLS: TOOLS, FILM_OUT: OUT } = process.env;
if (!LANG || !TOOLS || !OUT) throw new Error("make.sh runs this script: it sets FILM_LANG, FILM_TOOLS and FILM_OUT");
export const REPO = fileURLToPath(new URL("../..", import.meta.url));
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
/** The film's own texts, by file: titles or sample. */
export const text = (name) => read(new URL(`${LANG}/${name}.json`, import.meta.url));
const catalog = LANG !== "en" && read(`${REPO}src/i18n/${LANG}.json`);
/** The app's text in the film's language, by its English: ui("Draft reply"). */
export function ui(english) {
  if (!catalog) return english.replace(/^[a-z ]+\|/, "");
  if (!(english in catalog)) throw new Error(`"${english}" is no longer in src/i18n/${LANG}.json`);
  return catalog[english];
}
