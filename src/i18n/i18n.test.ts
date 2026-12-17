import { expect, test } from "bun:test";
import { browserLang, pseudo, shown, translate, translatePlural, tx, type Catalog } from "./index";
import { check } from "../../scripts/i18n-check.mjs";

const fr: Catalog = {
  "Delete {branch}?": "Supprimer {branch} ?",
  "stash|Drop": "Supprimer",
  "{n} branches": { one: "{n} branche", other: "{n} branches" },
  "{n} files": { one: "{n} fichier" },
};

test("a catalog's text, with its placeholders filled", () => {
  expect(translate("fr", fr, "Delete {branch}?", { branch: "feat/map" })).toBe("Supprimer feat/map ?");
});

test("English when the catalog lacks the text or holds it empty", () => {
  expect(translate("fr", fr, "Shortcuts")).toBe("Shortcuts");
  expect(translate("fr", { Shortcuts: "" }, "Shortcuts")).toBe("Shortcuts");
});

test("a context tells two meanings apart and never shows", () => {
  expect(translate("fr", fr, "stash|Drop")).toBe("Supprimer");
  expect(translate("en", {}, "stash|Drop")).toBe("Drop");
});

test("plural forms follow each language's rules", () => {
  // French takes "one" for 0 and 1.
  expect(translatePlural("fr", fr, 0, "{n} branch", "{n} branches")).toBe("0 branche");
  expect(translatePlural("fr", fr, 2, "{n} branch", "{n} branches")).toBe("2 branches");
  expect(translatePlural("en", {}, 0, "{n} branch", "{n} branches")).toBe("0 branches");
  expect(translatePlural("en", {}, 1, "{n} branch", "{n} branches")).toBe("1 branch");
  // Japanese has one form; a missing form falls back to the language's "other", then to English.
  expect(translatePlural("ja", { "{n} branches": { other: "{n} 個のブランチ" } }, 1, "{n} branch", "{n} branches")).toBe("1 個のブランチ");
  expect(translatePlural("fr", fr, 3, "{n} file", "{n} files")).toBe("3 files");
});

test("the count is written the language's way", () => {
  expect(translatePlural("de", {}, 1234, "{n} branch", "{n} branches")).toBe("1.234 branches");
  expect(translatePlural("en", {}, 1234, "{n} branch", "{n} branches")).toBe("1,234 branches");
});

test("the pseudo-language keeps placeholders and grows the text", () => {
  expect(pseudo("Delete {branch}?")).toBe("[Đéļéţé {branch}?~~~~~~~]");
  expect(translate("pseudo", fr, "Delete {branch}?", { branch: "main" })).toBe("[Đéļéţé main?~~~~~~~]");
});

test("a language not ready yet shows English outside dev builds", () => {
  expect(shown("en")).toBe("en");
  expect(shown("fr")).toBe("en");
  expect(shown("pseudo")).toBe("en");
  expect(shown("xx")).toBe("en");
  expect(shown(undefined)).toBe("en");
});

test("check:i18n finds missing, stale and wrong translations", () => {
  const files = [{ path: "a.tsx", text: 'a = t("Delete {branch}?"); b = tn(n, "{n} file", "{n} files"); c = t("theme|System");\nd = t(`Hi ${x}`);' }];
  const right = {
    fr: { "Delete {branch}?": "Supprimer {branch} ?", "{n} files": { one: "{n} fichier", other: "{n} fichiers" }, "theme|System": "Système" },
    // German "one" is only 1, so it may say "one" instead of {n}; Japanese has one form.
    de: { "Delete {branch}?": "{branch} löschen?", "{n} files": { one: "Eine Datei", other: "{n} Dateien" }, "theme|System": "System" },
    ja: { "Delete {branch}?": "{branch} を削除しますか？", "{n} files": { other: "{n} 個のファイル" }, "theme|System": "システム" },
  };
  expect(check(files, right).errors).toEqual(["a.tsx:2: text built in a template literal: write it in \"…\" with {placeholders}"]);
  const wrong = {
    // French "one" also takes 0, so "Un fichier" would say "Un fichier" for 0 files.
    fr: { "Delete {branch}?": "Supprimer {name} ?", "{n} files": { one: "Un fichier", other: "{n} fichiers" }, "Old text": "Ancien texte" },
    es: { "Delete {branch}?": "¿Eliminar {branch}?", "{n} files": { other: "{n} archivos" }, "theme|System": "theme|Sistema" },
  };
  const errors = check([{ path: "a.tsx", text: files[0].text.split("\n")[0] }], wrong).errors.join("\n");
  for (const bit of ['fr: "Delete {branch}?" has {name}', 'fr: "{n} files" has {}', 'fr: "theme|System" is missing', 'fr: "Old text" is in the catalog but no code uses it', 'es: "{n} files" has no "one" form', 'es: "theme|System" keeps its context'])
    expect(errors).toContain(bit);
  expect(errors.split("\n")).toHaveLength(6);
});

test("tx() puts React nodes in the placeholders", () => {
  const out = tx("Install {bin} to use it", { bin: "BIN" });
  expect(out[0]).toBe("Install ");
  expect((out[1] as { props: { children: string } }).props.children).toBe("BIN");
  expect(out[2]).toBe(" to use it");
});

test("the browser's first language the app has", () => {
  expect(browserLang(["de-AT", "fr"])).toBe("de");
  expect(browserLang(["zh-TW", "zh-CN"])).toBe("zh-Hans");
  expect(browserLang(["en-US", "fr"])).toBe("en");
  expect(browserLang(["it", "pt-BR"])).toBeUndefined();
});
