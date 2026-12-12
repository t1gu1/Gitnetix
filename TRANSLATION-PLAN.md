# Translation plan

Adds French, German, Spanish, Japanese and Simplified Chinese to the app and the website, French first. This file covers what to build and in which order. How to write each translation (Git terms, glossary, tone, punctuation, layout) is in `.claude/skills/translate/SKILL.md`.

## Where things stand

Counted on 2026-12-11, before step 1.

### App

- The interface is English, written inline in 59 React files: about 630 JSX text nodes, 900 `label`, `tip`, `title` and `placeholder` props, and 67 toasts, plus template literals. There is no i18n library.
- `plural()` in `src/lib/format.ts` adds an English "s" and has 182 calls. `stashCount()`, `lasted()` and `bytes()` build English text by hand. Dates follow the OS language (`toLocaleDateString(undefined, …)`), not the app's.
- Settings › App › Language (`ui.language`, options in `LANGS` in `src/components/ui.tsx`: English, Français) only picks the language AI writes in before any dictation. The account syncs it (`crates/core/src/account.rs`).
- Each project picks the language AI writes commits, pull requests, release notes and tickets in (`projects.setGenLang`). `language_name` in `crates/core/src/templates.rs` names fr, en, de, es, it and pt. Any other code reaches the prompt as a bare code.
- The engine builds about 480 error messages (`Error::Invalid`, `NotFound`, `Refused` and the rest) that reach error boxes and toasts, and the phone push text (`crates/core/src/phone.rs`). It writes 77 log entries.
- Git runs with `LC_ALL=C` (`crates/core/src/git.rs:580`). Parsing works whatever the OS language, and git's own messages stay English.
- Voice dictation uses Parakeet Ultra, which knows English, French and 23 more European languages. German and Spanish work, Japanese and Chinese don't. `dictation::language()` tells only French from English, for the "Spoken" writing language.
- Question cards in agent chat (`src/lib/agentLog.ts`) read the reply's structure and `?`, `？` or `؟`, so they don't depend on the interface language.
- 5 Enter handlers skip IME composition with `isComposing`. About 10 that act on a plain Enter don't, for example `src/screens/Hooks.tsx:139`, `src/screens/Tickets.tsx:1044`, `src/screens/Menu.tsx:478`, `src/screens/Welcome.tsx:482`, `src/components/TicketComments.tsx:332` and `src/components/ui.tsx:426`. None checks `keyCode === 229`, which WebKit needs: the Enter that confirms a Japanese or Chinese word arrives with `isComposing` false ([WebKit bug 165004](https://bugs.webkit.org/show_bug.cgi?id=165004), [Chrome guide](https://developer.chrome.com/docs/modern-web-guidance/guides/forms/ime-safe-enter-submit)). The macOS and Linux apps run WebKit.
- Inter, Antonio and JetBrains Mono have no Chinese or Japanese glyphs. `index.html` says `lang="en"`. Labels are 11px uppercase with 0.14em letter-spacing, and dialogs have a 100px label column (DESIGN.md).
- `src-tauri/Info.plist` and `src-tauri/Info.ios.plist` hold the microphone and camera prompts in English, with no `CFBundleLocalizations`.

### Website

- Astro static site on GitHub Pages, English only: `lang="en"`, `og:locale` `en_US`. Pages: home, compare, pricing, download, account, 404, releases (built from `CHANGELOG.md` and `stories.json`) and the RSS feed. 27 components and pages hold text, plus `faq.json` (8 questions), page titles, meta descriptions and JSON-LD.
- `HeroDemo.tsx` (1,757 lines) and `components/demo/` redraw app screens with made-up data. The site already imports app code from `../../../src/`.
- The account page shows back-end errors, which come as `{ code, message }`: about 30 codes with English messages. Stripe Checkout gets no `locale`, so Stripe shows its page in the browser's language.

### Back-end

No change needed. It sends no email, its error codes are stable, and the app encrypts phone push text before the back-end sees it.

## Decisions

1. Language codes: `en` (source), `fr`, `de`, `es`, `ja`, `zh-Hans`. OS languages zh-CN, zh-SG and zh-Hans map to `zh-Hans`. zh-TW, zh-HK and zh-Hant get English until Traditional Chinese exists. Spanish is one neutral translation for Spain and Latin America.
2. French goes first, as the pilot: the owner reads French and judges each batch before the other four ship.
3. One setting. Settings › App › Language becomes the interface language, and stays the language AI writes in before any dictation. On first run it follows the OS language when the app has it, else English. The AI writing languages stay per project and gain the new languages.
4. No reviewer for now; users or volunteers later. A language reaches release builds once its catalog is complete, and shows "Beta" until a native speaker has reviewed its glossary and main screens. The owner reviews French.
5. Tone: French "vous", German "du", Spanish "tú", Japanese です and ます, Chinese 你. The skill gives the evidence for each.
6. Git terms: German keeps the English words. Spanish and French keep the commands people type (commit, push, pull, fetch, rebase, stash, cherry-pick, checkout) and translate branch, merge, tag, repository and remote; the owner chose this for French on 2026-12-11. Japanese writes them in katakana, and Chinese uses the words of Git's own Chinese translation. The skill holds the glossary.
7. No i18n library. The English text is the key, gettext style, so components stay readable. One JSON catalog per language, and `Intl` for plurals, dates, numbers and lists. If outside translators join later, Lingui uses the same model with PO files.
8. A change that adds or changes interface text updates the five catalogs in the same change. CLAUDE.md says so.
9. Stays English: logs, git output, AI prompts and templates, `CHOICE_FORMAT`, RPC and MCP descriptions, CHANGELOG, release notes and release pages.

## App

### Step 1. Groundwork (done 2026-12-11)

- `src/i18n/index.ts`: `t(text, vars)` and `tn(n, one, other, vars)` with `Intl.PluralRules` (a missing plural form falls back to `other`), a context prefix for English words with two meanings (`t("verb|Commit")`), `{n}` written with `Intl.NumberFormat`, and `useLang()`, which re-renders a component when the language changes. Catalogs `src/i18n/{fr,de,es,ja,zh-Hans}.json` load with a dynamic import, and the app waits for the chosen one before its first screen.
- Release builds show a language once it is in `READY` (`src/i18n/index.ts`). Until then they stay English, and the picker keeps English and Français as before: Français still sets the language AI writes in. Dev builds list every language, plus a pseudo-language made from English at run time: accented letters, 40% longer, in brackets. Text not yet extracted stays plain, and layouts that break show.
- `scripts/i18n-check.mjs`, run as `bun run check:i18n`. It lists `t()` texts missing from a catalog, entries no code uses, placeholders that differ from the English, plural forms a language needs, a context left in a translation and text built in template literals. German labels longer than 1.5 times the English are warnings. `src/i18n/i18n.test.ts` tests it.
- `document.documentElement.lang` follows the language. It picks Japanese or Chinese glyph shapes, hyphenation and the screen reader voice.
- `src/styles/app.css` under `:lang(ja)` and `:lang(zh-Hans)`: system CJK fonts after Inter, no letter-spacing, and `line-break: strict` for Japanese.
- `composing(e)` in `src/lib/keys.ts` (`isComposing`, or `keyCode` 229 for WebKit), checked by the 18 Enter handlers that act on the key.
- `LANGS` (AI writing languages) lists the six languages, and `language_name` gains `ja` and `zh-Hans`. `dictation::language()` knows German and Spanish. Settings › Voice dictation says the speech model doesn't support Japanese or Chinese; a model that does is a separate ticket.
- Pilot: the App box of Settings goes through `t()` and `tn()`, translated in the five catalogs.

Moved out of step 1:

- `src/lib/format.ts` (`plural`, `stashCount`, `lasted`, `bytes`, dates) and lists such as the connected services in `src/screens/Menu.tsx` move to `tn` and `Intl` in the interface language in step 2, with the screens that use them. Moved alone, they would show English dates to English users whose OS is in another language.
- First run following the OS language: with the release, step 5.
- Glossary terms in `check:i18n`: once a reviewer has settled the glossary.
- Labels and buttons at 12px at least in Japanese and Chinese, and `hyphens: auto` for German: per screen in step 2, from the screenshots.

### Step 2. Interface text, screen by screen

Most seen first: onboarding and welcome, workspace (branch map, branch card and its dialogs), agent panel, menu and settings, pull requests, tickets, release notes, analytics with sprints and weekly, worktrees, stash, file history, templates, account, update prompt, logs page, desktop notifications (`src/api/hooks.ts`).

Each batch is one change. Wrap the texts in `t()`, translate them into the five catalogs following the skill, run `check:i18n`, and screenshot the batch in each language and in the pseudo-language with the headless setup of `scripts/ui-branch-check.mjs`. The owner reads the French screenshots.

Batch 1, first run and welcome (done 2026-12-11): the six first-run steps, Welcome with its add and drop area, the Clone and Create repository dialogs, First branch, the profile menu and profile form, the theme and dictation shortcut rows they share with Settings, and all of `src/screens/Connections.tsx`: the Git host and tracker forms of first-run steps 4 and 5, which are also Settings › Git providers and Ticket trackers, and Settings › Companion & MCP. 316 texts in each catalog.

- `tx(text, nodes)` puts React nodes, such as a word in code font, in a sentence's placeholders, so the sentence stays one text.
- The dev builds' pseudo-language stays in the window (`localStorage`), never in the config: there it would reach the account and the language AI writes in.

Left for later batches:

- The Settings menu's links and page titles, such as Git providers and Companion & MCP: with menu and settings, named as in the glossary.
- `lasted()` and `clock()` in `src/lib/format.ts`: with tickets and the agent panel, their only screens.
- Shortcut names (`SHORTCUTS`), which "{keys} is {shortcut}" shows: with menu and settings.
- 28 German texts are more than 1.5 times the English, all short labels and buttons ("Überspringen", "Hinzufügen", "Speichern"). Those on screen fit in the screenshots. The others show only during an action, such as a clone or a shortcut that is taken, or in a connected account's rows.

Batch 2, workspace (done 2026-12-12): the branch map with its toolbar, boxes, commit rows and legend, the selected branch's card, the branch menu and the commit menu, the new branch dialog with its type picker and type editor, the merge, rebase, reset, rename, delete, cleanup, publish and abort dialogs, the changed files, the commit box, the diff view with image diffs, the terminal panel and the worktree cards in the workspace, the shared dialogs and buttons of `src/components/ui.tsx`, First branch's map preview, and the project's page tabs. 1,200 texts in each catalog, 1,561 in all.

- `ago()` writes relative times with `Intl` in the interface language. English keeps "5m ago"; the other languages take `Intl`'s short style, since its narrow French is "-5 min". Commit rows show compact ages ("35 min", "2 j"). `bytes()` takes its unit from the catalog: "{n} KB" is "{n} ko" in French.
- `tn()` and `num()` make one `Intl` object per language: the branch map counts thousands of times in one redraw.
- `withNodes()` puts React nodes in the placeholders of a `tn()` text, for a count next to a branch name in code font.
- Branch types take the `branch type|` context ("Test" is also a button). French, German and Spanish keep them English, as the branch prefixes are; Japanese and Chinese translate them.
- English fixed on the way: "The 1 newer commit leaves the branch", no forced push for a reset that drops no commit, "If AI can't resolve a conflict, the branch goes back as it was.", and the cleanup toast with one sentence per kind of branch.

Left for later batches:

- Usage statistics (`src/lib/usage.ts`) record button labels and dialog titles as shown, so translated, and `scrub()` turns words with accents and Japanese or Chinese ones into "…".
- English the workspace shows from modules of other batches: `tasksLabel`, `limitLabel` and `terminalHint` in `src/lib/agentLog.ts` (agent panel: Workspace lowercases the first letter of `limitLabel`, which German nouns can't take), `PR_TONE_LABEL` in `src/lib/prStatus.ts` (pull requests), and the engine's messages (step 3).
- The stash list, file history and docs screens: their own batches.
- 85 German texts are more than 1.5 times the English (28 before this batch), all short labels.

### Step 3. Engine messages

- `msg!("{branch} is checked out in {path}", branch = …, path = …)` keeps the English template and its values apart. `Display` stays English, so logs stay English. `rpc.rs` translates the message for the window into the interface language, from catalogs in the same format (`crates/core/i18n/*.json`, built in with `include_str!`).
- Errors users see first: `Invalid`, `NotFound`, `Refused`, `WouldOverwrite`, `NotConnected`, `NoPushAccess`, `NotRepo`, `Upgrade`. Git's stderr inside them stays as git wrote it.
- Phone push text in `crates/core/src/phone.rs`.
- Back-end errors: the app and the site map known codes to their own text. An unknown code shows the server's English message.

### Step 4. System and packaging

- macOS and iOS: `CFBundleLocalizations` and one `InfoPlist.strings` per language for the microphone and camera prompts. Check how Tauri copies `.lproj` folders into the bundle when doing it.
- Windows installer languages (`bundle.windows.nsis`): optional.

### Step 5. Review and release

- French ships once the owner approves it: add `fr` to `READY`. The other four ship together, with "Beta" until users or volunteers who speak them review the glossary and the main screens.
- On first run, the app follows the OS language when it has it.
- `src/lib/agentLog.test.ts` gets replies in German, Spanish, Japanese and Chinese, as CLAUDE.md asks, including Japanese questions that end with 「か。」 instead of a question mark.
- One CHANGELOG entry for the languages shipped.

## Website

### Step 1. Routes and page head (done 2026-12-11)

- Pages live in `website/src/pages/[...locale]/` with `getStaticPaths = localePaths` (`website/src/lib/i18n.ts`), so each page exists once: English at `/`, the others at `/fr/`, `/de/`, `/es/`, `/ja/` and `/zh-hans/`. Astro's own `i18n` routing option isn't used: the rest parameter does it.
- `SITE_LANGS` (comma separated, default `en`) sets the languages a build makes, so production stays English until a translation ships. `SITE_LANGS=en,fr bun run build` previews French. An unknown code stops the build.
- With more than one language, `Base.astro` writes the page's `lang`, one `<link rel="alternate" hreflang>` per language plus `x-default` to English, a canonical URL per language, `og:locale` and its alternates, and JSON-LD `inLanguage`. Google accepts `zh-Hans` in hreflang but not `es-419` ([Google](https://developers.google.com/search/docs/specialty/international/localized-versions)).
- `@astrojs/sitemap` gets its `i18n` option when there is more than one language, so the sitemap lists the alternates.
- A language switcher in the header and footer: each language in its own name, no flags, since flags stand for countries ([W3C](https://www.w3.org/International/questions/qa-link-lang)). It keeps the current page, and English-only pages (releases, 404) link to each language's home. On phones, up to 760px wide, only the footer has it: a fourth header button broke the one-row header. No redirect from the browser language: GitHub Pages can't do one, and Google advises against it ([Google](https://developers.google.com/search/docs/specialty/international/managing-multi-regional-sites)).
- `site.css` gets the app's CJK rules.
- Left for step 2: links inside translated pages still go to the English pages.

### Step 2. Text

- The site's components use the app's `t()` with the page's language and their own catalogs in `website/src/i18n/`. Demo labels copied from the app get the app's translation: the check script flags any that differ.
- Home, compare, pricing, download, account, 404, header, footer and `faq.json`. Titles and meta descriptions per language: about 160 characters in German and Spanish, about half that in Japanese and Chinese, whose characters are twice as wide.
- `HeroDemo.tsx` and `demo/`: interface labels in the page's language. Made-up branch names, commit messages and code stay English.
- Prices with `Intl.NumberFormat`, still in US dollars.
- The 404 page exists once on GitHub Pages. It reads the language from the URL.

### Step 3. What stays English

Release pages, `stories.json` and the RSS feed. Translated navigation links to them with a note that they are in English. A social card per language (`public/og.png` has the English headline) can come later.

## Order

1. App step 1 and website step 1. Done.
2. App step 2, one batch per change, with website step 2 alongside. The owner reads the French of each batch.
3. App steps 3 and 4.
4. French ships once the owner approves it. The other four ship together, as "Beta" until reviewed.

## Risks

- German needs about 30% more room in dialogs ([Microsoft](https://learn.microsoft.com/en-us/previous-versions/ms894183(v=msdn.10))), and short labels grow most: IBM plans +100 to 200% for English text up to 10 characters ([IBM](https://www.ibm.com/support/knowledgecenter/en/ssw_ibm_i_72/nls/rbagstextdatatransdesign.htm)). Uppercase labels, the 100px dialog label column and buttons are where it breaks. The pseudo-language finds them before translators do.
- Japanese and Chinese need fonts, larger small text and IME fixes. Test them on macOS, Windows and Linux.
- A missed string leaves English on a translated screen. The check script and the pseudo-language catch most of them.
- Machine translations can read well and still use the wrong term. The glossary prevents most of it. German, Spanish, Japanese and Chinese have no reviewer yet, so they ship as "Beta".
- Shortcut labels come from physical key codes (`KeyZ` shows Z). On German, Spanish and French keyboards, Z, Y and most punctuation keys show the US label. The Keyboard Map API that fixes it exists only in Chromium, so only on Windows. Separate ticket.
- From mainland China, GitHub Pages and downloads from GitHub releases can be slow. Not covered here.
