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
3. The interface has one language, and each project its own for what AI writes. Settings › App › Language is the interface's. On first run it follows the OS language when the app has it, else English, and the setup's first step lists the six languages, with the website's film below in the one picked. Commit messages, pull requests, tickets and release notes follow the project: someone with a Japanese interface can work on a project written in English. The app asks for it the first time AI writes there, and a menu beside the AI buttons changes it. The owner decided this on 2026-12-24 (step 6).
4. No reviewer for now; users or volunteers later. A language reaches release builds once its catalog is complete, and shows "Beta" until a native speaker has reviewed its glossary and main screens. The owner reviews French.
5. Tone: French "vous", German "du", Spanish "tú", Japanese です and ます, Chinese 你. The skill gives the evidence for each.
6. Git terms: German keeps the English words. Spanish and French keep the commands people type (commit, push, pull, fetch, rebase, stash, cherry-pick, checkout) and translate branch, merge, tag, repository and remote; the owner chose this for French on 2026-12-11. Japanese writes them in katakana, and Chinese uses the words of Git's own Chinese translation. The skill holds the glossary. French also keeps "hook" and "release" and says "modèle de prompt" for a template; the owner chose all three on 2026-12-12.
7. No i18n library. The English text is the key, gettext style, so components stay readable. One JSON catalog per language, and `Intl` for plurals, dates, numbers and lists. If outside translators join later, Lingui uses the same model with PO files.
8. A change that adds or changes interface text updates the five catalogs in the same change. CLAUDE.md says so.
9. Stays English: logs, git output, AI prompts and templates, `CHOICE_FORMAT`, RPC and MCP descriptions, CHANGELOG, release notes and release pages.

## App

### Step 1. Groundwork (done 2026-12-11)

- `src/i18n/index.ts`: `t(text, vars)` and `tn(n, one, other, vars)` with `Intl.PluralRules` (a missing plural form falls back to `other`), a context prefix for English words with two meanings (`t("verb|Commit")`), `{n}` written with `Intl.NumberFormat`, and `useLang()`, which re-renders a component when the language changes. Catalogs `src/i18n/{fr,de,es,ja,zh-Hans}.json` load with a dynamic import, and the app waits for the chosen one before its first screen.
- Every build shows the six languages. The ones in `BETA` (`src/i18n/index.ts`) read "Deutsch (Beta)" in the picker; take a language out once a native speaker has reviewed it. Dev builds add a pseudo-language made from English at run time: accented letters, 40% longer, in brackets. Text not yet extracted stays plain, and layouts that break show.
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
- Labels and buttons at 12px at least in Japanese and Chinese, and `hyphens: auto` for German: per screen in step 2, from the screenshots. The 11px section labels (`.label`) take 12px in both since batch 4.

### Step 2. Interface text, screen by screen

Most seen first: onboarding and welcome, workspace (branch map, branch card and its dialogs), agent panel, menu and settings, pull requests, tickets, release notes, analytics with sprints and weekly, worktrees, stash, file history, templates, account, update prompt, logs page, desktop notifications (`src/api/hooks.ts`), the submodules page and the docs page, then usage stats.

Each batch is one change. Wrap the texts in `t()`, translate them into the five catalogs following the skill, run `check:i18n`, and screenshot the batch in each language and in the pseudo-language with the headless setup of `scripts/ui-branch-check.mjs`. The owner reads the French screenshots.

Batch 1, first run and welcome (done 2026-12-11): the six first-run steps, Welcome with its add and drop area, the Clone and Create repository dialogs, First branch, the profile menu and profile form, the theme and dictation shortcut rows they share with Settings, and all of `src/screens/Connections.tsx`: the Git host and tracker forms of first-run steps 4 and 5, which are also Settings › Git providers and Ticket trackers, and Settings › Companion & MCP. 316 texts in each catalog.

- `tx(text, nodes)` puts React nodes, such as a word in code font, in a sentence's placeholders, so the sentence stays one text.
- The dev builds' pseudo-language stays in the window (`localStorage`), never in the config: there it would reach the account and the language AI writes in.

Left for later batches:

- The Settings menu's links and page titles, such as Git providers and Companion & MCP: done in batch 4.
- `lasted()` and `clock()` in `src/lib/format.ts`: `clock()` done in batch 3; `lasted()` with tickets, its only screen.
- Shortcut names (`SHORTCUTS`), which "{keys} is {shortcut}" shows: done in batch 4.
- 28 German texts are more than 1.5 times the English, all short labels and buttons ("Überspringen", "Hinzufügen", "Speichern"). Those on screen fit in the screenshots. The others show only during an action, such as a clone or a shortcut that is taken, or in a connected account's rows.

Batch 2, workspace (done 2026-12-12): the branch map with its toolbar, boxes, commit rows and legend, the selected branch's card, the branch menu and the commit menu, the new branch dialog with its type picker and type editor, the merge, rebase, reset, rename, delete, cleanup, publish and abort dialogs, the changed files, the commit box, the diff view with image diffs, the terminal panel and the worktree cards in the workspace, the shared dialogs and buttons of `src/components/ui.tsx`, First branch's map preview, and the project's page tabs. 1,200 texts in each catalog, 1,561 in all.

- `ago()` writes relative times with `Intl` in the interface language. English keeps "5m ago"; the other languages take `Intl`'s short style, since its narrow French is "-5 min". Commit rows show compact ages ("35 min", "2 j"). `bytes()` takes its unit from the catalog: "{n} KB" is "{n} ko" in French.
- `tn()` and `num()` make one `Intl` object per language: the branch map counts thousands of times in one redraw.
- `withNodes()` puts React nodes in the placeholders of a `tn()` text, for a count next to a branch name in code font.
- Branch types take the `branch type|` context ("Test" is also a button). French, German and Spanish keep them English, as the branch prefixes are; Japanese and Chinese translate them.
- English fixed on the way: "The 1 newer commit leaves the branch", no forced push for a reset that drops no commit, "If AI can't resolve a conflict, the branch goes back as it was.", and the cleanup toast with one sentence per kind of branch.
- Usage statistics (`src/lib/usage.ts`) record button labels and dialog titles as shown, so translated, and `scrub()` turns words with accents and Japanese or Chinese ones into "…". The owner chose on 2026-12-12 to keep it that way.

Left for later batches:

- English the workspace shows from modules of other batches: the engine's messages (step 3). `tasksLabel`, `limitLabel` and `terminalHint` are done in batch 3, `PR_TONE_LABEL` in batch 5, and the closed agent bar no longer lowercases `limitLabel`: it has its own texts.
- The stash list, file history and docs screens: their own batches.
- 85 German texts are more than 1.5 times the English (28 before this batch), all short labels.

Batch 3, agent panel (done 2026-12-12): the agent's log with its steps, replies, changed files, question cards, sign-in prompts, usage limit card and background work, the message box with its attachments, voice dictation, the agent consent dialog, pictures, audio and video in replies, the right-click menu on pictures and code, the terminal tabs, and the closed agent bar.

Batch 4, menu and settings (done 2026-12-12): the settings sheet with its profile card and its project, App and AI & connections boxes, Appearance, Animations, Notifications, Voice dictation, Shortcuts, AI setup with its provider pages and task routing, the agent picker, Hooks, worktree files, the top bar with its project tabs, and the update and computer menus of the settings header. With batch 3: 788 texts in each catalog, 2,349 in all.

- `clock()` writes times with `Intl` in the interface language. A date and a time join through the catalog's "{date}, {time}", since WebKit's English joins them with "at".
- `list()` takes British English's list for English: "a, b and c", without the serial comma the app's English never writes.
- The lines the engine writes in an agent's log ("✓ Finished · 2 turns", "■ Agent stopped", "✕ Agent run failed"…) show in the interface language: `engineText()` in `src/lib/agentLog.ts` matches them when the panel draws, and saved logs stay as written. The engine's "1 turns" now reads "1 turn".
- Key names on Windows and Linux follow the skill (Strg, Maj, Échap…) through `key|` texts in `keyCaps()`; macOS symbols stay.
- Durations in the agent panel take `Intl`'s short style outside English ("3 min 13 s", "3 Min. 13 Sek."): its narrow French drops the space before the unit. English keeps "3m 13s".
- Japanese and Chinese section labels (`.label`) take 12px instead of 11px.
- English fixed on the way: the picker summary "Use agent permissions permissions" (and "Accept edits permissions"), the timing of two hook moments, and the comments notification's note on Asana. "Merging" and "Committing" as settings headings take `section|`: in Japanese the shared text read "merge in progress".

Left for later batches:

- `lasted()` in `src/lib/format.ts`: done in batch 6.
- English from modules of later batches: `src/screens/Worktrees.tsx` ("… in the background", its message box placeholders), desktop notifications in `src/api/hooks.ts` ("hit a usage limit · …" now holds a translated `limitLabel`), the Gitnetix account, Templates, Logs and Usage stats pages. The Usage stats page shows only to the app's creator.
- Engine data on AI setup: the provider "Other" and the makers "Local models" and "Any OpenAI-compatible endpoint" come from `crates/core/src/ai.rs` (step 3). CLI errors in an agent's log stay as the CLI wrote them.
- 138 German texts are more than 1.5 times the English (85 before these batches).

Batch 5, pull requests (done 2026-12-12): the pull requests page with its filters, groups and legend, a pull request's page with its stages (checks, review, conversations), description, conversation, review threads and changed files, the review form, the new pull request dialog, the close and change base dialogs, and the pull request states the branch map shows (`prToneLabel()` in `src/lib/prStatus.ts`). 199 texts in each catalog, 2,548 in all.

- One pull request's state takes the `pr|` context (`pr|Draft` on the branch map), the list's groups and filters `prs|` (`prs|Draft` is "Brouillons" in French), a check's states `check|`, and the review stage `noun|Review`, apart from the Review button.
- Stays English: what comes from the Git host (titles, descriptions, comments, check and label names), the request Start agent gives an agent on a thread, and the suggestion block posted to the host.
- English fixed on the way: "You opened this pull request, so GitHub only lets you comment on it." names the project's host, since it shows on Gitea too. "{names} asked for changes." joins the names with "and". One unresolved conversation reads "show it". A reaction's label names its emoji, which screen readers say in the user's language, instead of the host's code (`THUMBS_UP`).
- In a pull request's diff bar, the comment hint now gives way before the file's name, which French's longer hint cut to "lo…".
- 153 German texts are more than 1.5 times the English (138 before this batch).

Batch 6, tickets (done 2026-12-12): the tickets page with its trackers menu, filters and groups, a ticket's page with its fields, acceptance criteria, files, comments with replies, reactions and the emoji picker, the work steps (ticket, branch, pull request, release, shipped) and their side fields, the New ticket dialog with its study, and the Check criteria and Update ticket dialogs.

Batch 7, release notes (done 2026-12-12): the range, what goes in, the notes with their preview and Markdown, and the ship options (hosted release, CHANGELOG.md, clipboard). With batch 6: 338 texts in each catalog, 2,886 in all.

- `lasted()` writes "for 5 min", "for 3 days" and "since Dec 2" in the interface language, and the status line joins the status and it through "{status} {duration}", so Japanese writes 進行中（5 分前から）.
- Stays English: what comes from the tracker (titles, descriptions, comments, status, type, priority, field, label, sprint and version names), emoji names, which are search words and go to the tracker as they are, and the notes AI writes, which follow the project's AI writing language.
- New contexts: `ticket|` and `tickets|` (Done, Parent, Shipped; Mine, Everyone, By person, Creating), `pr|Open`, `pr|Merged` and `pr|Closed` for a ticket's pull request, `version|None` apart from a ticket type's "None" (French "Aucune" and "Aucun"), `criterion|` (Met, Partly, Missing, Can't tell), `emoji|` for the picker's groups, `range|From` and `range|To`, `changes|Internal`.
- English fixed on the way: "Links lines 12" for one line reads "Links line 12", "Assigning to Unassigned…" reads "Unassigning…", the trackers of "No open tickets from …" join with "and", and one unplanned ticket reads "Ask AI which release the unplanned ticket belongs in". Counts now take the singular ("1 commit", "1 of 1 change").
- The release notes counts (commits, merges, tickets) wrap to a second line when their words are long: the pseudo-language pushed the last one out of its box, and German was at the edge.
- 187 German texts are more than 1.5 times the English (153 before these batches).

Left for later batches:

- The built-in release template's name, "Customer-facing", comes from `crates/core/src/templates.rs` (step 3).
- The release notes Language buttons cut every name to one letter in the narrow column, in English too.

Batch 8, analytics (done 2026-12-12): the Commits tab with its days, key figures, commits per day chart, a day's commits, lead time per release and a release's detail; the projects and people pickers; the sprints page with a sprint's progress, forecast, key figures, burndown, people, scope changes, stages and tickets; the weekly report with its weeks, people, labels and tickets done; the Ask AI panels; the table views and the CSV exports.

Batch 9, worktrees (done 2026-12-12): the worktrees and agents page with its filters, the rows of worktrees, agents and subagents, their menu, the detail pane around the agent panel, and the New agent session dialog. With batch 8: 539 texts in each catalog, 3,425 in all.

- Dates follow the interface language (`day()`, `weekday()`, `span()` and `dayRange()` in `src/components/Charts.tsx`), and the key figures keep French "1 234,5" as one number. The engine writes a release's day in US English ("Nov 19, 2026"); the analytics page shows it in the interface language.
- The Ask AI panels' suggested questions are translated: they are sent as the question, and the engine's prompt answers in the question's language.
- CSV column headers follow the interface language, like the table views that show the same rows. Dates, numbers, keys and URLs stay as data.
- The sprints page reuses the ticket states ("To do", "In progress", "In review", "Ready to merge", `ticket|Done`). `FileOver` in `src/screens/Worktrees.tsx` has no text of its own: it shows the workspace's diff, translated in batch 2.
- Stays English: what comes from the tracker (ticket titles, types, statuses, labels and people), and what the engine computes as text: the Commits tab's key figures (label, value and comparison, `crates/core/src/analytics.rs`), the "Unassigned" person (`crates/core/src/tickets/mod.rs`) and the trackers' sync errors (step 3).
- New contexts: `sprint|` (Start, End, Closed, Running, running, active, closed, Behind, Completed, and `S{n}` on chart axes), `ticket|Key` and `ticket|Where`, `tickets|` counts and `tickets|All`, `unit|`, `work|left`, `week|running`, `week|slow`, `weeks|The last {n}`, `features|None`, `fixes|None`, `commit authors|By`, `commit type|Other`, `worktrees|All`, `verb|Start`, `verb|Pause`, `verb|Resume`. `{a}, {b}` joins counts, so Japanese and Chinese write 、 and ，.
- English fixed on the way: counts take the singular ("1 commit", "1 pt"), numbers from 1,000 are grouped, a range's releases end with "and", "Finishing everything takes 1.8 a day" names its unit ("1.8 pts"), "+ 3 more" reads "+3 more" as elsewhere, and the sprint forecast writes its end date in full ("by Monday, December 21."), since French "déc." doubled the sentence's period.
- 210 German texts are more than 1.5 times the English (187 before these batches).

Left for later batches:

- A detached worktree's discard, merge and abort dialogs name it "(detached)" in English: they get the branch value, not the shown name (`nameOf()` in `src/screens/Worktrees.tsx`).
- The weekly report counts bugs by their type's name (`isBug()` in `src/screens/Weekly.tsx`: Bug, Bogue, défaut, defect). A Jira site in Chinese or Japanese names them otherwise, so their bugs go uncounted.

Batch 10, the screens left (done 2026-12-14): the stash list with its menu and drop dialogs, a file's history, Settings › Templates with the template editor, the Gitnetix account pages (sign-in, plan and billing, encryption key, sync and its conflicts, live updates, backups, phones, computers, enterprises with their members, projects, policies and templates, the security log), the phone's pairing screen and the relay's errors, the update prompt, the logs page, the crash screen, the desktop notifications, the Git login and fork dialogs, and the profile form's last texts. 597 texts in each catalog, 4,022 in all.

- Dates and times follow the interface language: the logs page, the update prompt's release dates, the account's dates and a file's history (before, the system's language).
- Whole sentences: the update prompt's subtitle is 8 sentences (a dev build or a release, past the kill switch or not, how far behind), and each agent notification is one sentence with the branch and one without (`tell()` in `src/api/hooks.ts`).
- Lists of names and files join the interface language's way with `list()` ("A, B and C").
- Stays English: GitHub's release notes in the update prompt; the log entries, which the engine writes; a new template's default body, which is the prompt AI gets; the phone names the app sends to the back-end; what people and servers write (logins, device names, stash messages). From the engine (step 3): the template kinds with their variable hints and rules, the built-in templates' names and bodies, the preview's source line (`crates/core/src/templates.rs`, `app.rs`), the settings' name in a sync conflict, "Gitnetix settings" (`crates/core/src/account.rs`), and the native phone app's relay errors (`crates/relay/src/phone.rs`).
- New contexts: `stash|Drop`, `stashes|All {n}`, `file|created`, `file|deleted`, `file|renamed`, `skill|On`, `release|Latest`, `release|Yours`, `entries|All`, `authors|All`, `log file|Older`, `log level|Error`, `log level|Info`, `encryption|On`, `sync|On`, `phone|On`, `phone|Off`, `live|Off`, `live|Connected`, `projects|Locked`, `policies|None`, `enterprise|New`, `profiles|Merge`, `profiles|Keep this computer's`, `noun|Mix`, `backup|Restore`, `plan|Free`, `log|Signed in`, `log|Joined`, `log|Left`, `menu|Pop onto {branch}`.
- English fixed on the way: "Team, 1 seat"; "Applied onto main with 1 conflict: resolve it…"; removing a computer with one phone says "its phone pairs again"; "Deletes this stash made 3d ago" (it read as a deletion 3 days ago); "Rename computer"; the security logs' range reads "Last 12 months", not "Last year"; the No Bypass policy names the "Auto-approve" mode and the signed commits policy the profile's "Sign commits with my SSH key" switch; "The Gitnetix server refused the request"; and a sign-in row's tip says it holds no computer's key.
- German puts a relative time in parentheses when it would end a sentence: `ago()` writes "vor 5 Min.", whose period doubled the sentence's ("{tag}, das neueste Release: „…“ (vor 5 Min.).").
- 266 German texts are more than 1.5 times the English (210 before this batch).
- Room: the stash menu (320px at most) gives the pop row its own key, `menu|Pop onto {branch}`, so French, German and Spanish say "apply" there and the hint says the stash goes; the button under the list keeps the whole "Pop onto {branch}". The enterprise invite field fills its row: it had the browser's 20 characters, too few for "GitHub-Benutzername oder E-Mail".
- `AuthorFilter` (`src/components/AuthorFilter.tsx`) has no caller: its texts are translated, but no screen shows them.

Left for later batches:

- The phone's first pairing screen (`src/App.tsx:46` and `:66`) shows before any computer's language is known: done in batch 11, it takes the browser's language.
- Not wrapped yet: the Submodules page with the submodule commit box and the Docs page, done in batch 11; Usage stats, which only the app's creator sees (`src/screens/UsageStats.tsx`, `src/lib/usageStats.ts`).

Batch 11, the Submodules and Docs pages (done 2026-12-15): the Submodules page with its menus and add dialog, the box that commits changes made inside a submodule (`SubmoduleCommit` in `src/screens/Workspace.tsx`), and the Docs page. 173 texts in each catalog, 4,195 in all.

- The phone's pairing screen, shown before any computer's language is known, takes the browser's first language the app has (`browserLang()` in `src/i18n/index.ts`), as the owner chose on 2026-12-15. A phone that can't reach its computer shows it in that language too.
- New contexts: `submodule|Not cloned`, `submodule|Conflict`, `submodule|Up to date`, `submodule|Tracks`, `commit|Checked out`, `working tree|Clean`, `working tree|clean`, `remote branch|none`, `submodules|All`, `submodules|Show it`, `submodules|Show all {n}`, `lines|Changed`.
- A submodule's row no longer compares its status text to know it shows the changed files, and a missing commit is greyed by a field, not by comparing its text.
- The screenshots cut the Submodules menus' rows in French, German and Spanish, so those rows got shorter wording ("Tout au dernier commit", "Auf den Pin setzen", "Hacer pull en todos"). The French "Pull latest" is "Passer au dernier commit": the action checks out the remote's latest commit, it does not pull.
- Stays English: the engine's errors and command output on the Submodules page (step 3).
- 277 German texts are more than 1.5 times the English (266 before this batch).

Left for later batches:

- Usage stats (`src/screens/UsageStats.tsx`, `src/lib/usageStats.ts`), which only the app's creator sees: done in batch 12.

Batch 12, Usage stats (done 2026-12-17): the Stats and Errors tabs with their figures, charts, ranked lists, latest events, error groups and their breakdowns, and the CSV exports; with the protected branch texts main brought (the branch map's lock tag and note, the base picker's reason). 113 texts in each catalog, 4,308 in all. Step 2 is done: every screen goes through `t()`.

- A figure against the period before ("+25% vs previous 30 d") takes its percentage from `Intl`, so English now writes "+25%" and "-9%". A no-break space keeps "30 d" on one line in English, German and Spanish.
- The chart's buttons keep their width and the title's hint wraps instead: French cut "Nouvelles". The errors table's headings stay on one line: Japanese and Chinese broke 回数 after each character.
- Stays English: the copied error report, which is for an AI; the screen and action names the events recorded (the owner chose on 2026-12-12 to record them as shown); the error messages themselves.
- New contexts: `chart|returning`, `chart|new`, `chart|starts`, `chart|errors`, `installs|New`, `installs|Returning`, `noun|Install`, `sort|Latest`, `error|New`, `rows|All {n}`, `screen|Where` (the settings' "Where" is a notification's place in Chinese), `branch|Protected`.
- 289 German texts are more than 1.5 times the English (277 before this batch); four of the new ones are screen reader labels.

### Step 3. Engine messages

- `msg!("{branch} is checked out in {path}", branch = …, path = …)` keeps the English template and its values apart. `Display` stays English, so logs stay English. `rpc.rs` translates the message for the window into the interface language, from catalogs in the same format (`crates/core/i18n/*.json`, built in with `include_str!`).
- Errors users see first: `Invalid`, `NotFound`, `Refused`, `WouldOverwrite`, `NotConnected`, `NoPushAccess`, `NotRepo`, `Upgrade`. Git's stderr inside them stays as git wrote it.
- Phone push text in `crates/core/src/phone.rs` (done in part 2).
- Templates: the kinds with their variable hints and rules, the built-in templates' names and bodies, and the preview's source line (`crates/core/src/templates.rs`, `app.rs`). The sync conflict's "Gitnetix settings" (`crates/core/src/account.rs`). The native phone app's relay errors (`crates/relay/src/phone.rs`).
- Analytics: the Commits tab's key figures (`crates/core/src/analytics.rs`: label, value and comparison), the "Unassigned" person of the sprint and weekly reports (`crates/core/src/tickets/mod.rs`), and the trackers' sync errors (`SprintReport.errors`, `WeeklyReport.errors`).
- Back-end errors: the app and the site map known codes to their own text. An unknown code shows the server's English message.

Part 1, the engine's errors (done 2026-12-17):

- `Msg` and `msg!` in `crates/core/src/i18n.rs`. `Invalid`, `NotFound`, `Refused`, `NotConnected`, `Unsupported`, `WouldOverwrite` and `Upgrade` hold a `Msg` instead of a `String`; text from elsewhere (git, a server, a path) comes in through `From<String>` and stays as written. `Msg` derefs to its English, so code that reads the message is unchanged.
- `rpc::error_body()` builds the error for the window, the companion API and the phone in the interface language (`ui.language`). `ErrorBody::from` stays English, for tests and anything without the engine. The MCP bridge sends `x-gitnetix-lang: en`, so AI agents read the errors in English.
- The window read no engine message's English to decide anything, except the sprint and weekly reports' sign-in fix (`signInFixes()` in `src/components/Charts.tsx`), which now also takes the `not_connected` code. Git's own output inside an error stays English, so the Git login dialog still finds "Authentication failed".
- In another language the window shows an `Invalid`, `Refused`, `WouldOverwrite` or `Upgrade` message alone, without English's "invalid input: " prefix, and a `NotFound`, `NotConnected` or `Unsupported` one after the translated "not found: ", "not connected: " or "unsupported: ". Git's error frame ("git {cmd} failed: {stderr}"), `NoPushAccess` and `NotRepo` take templates too. A message with no catalog entry shows the English, as before.
- A script turned 406 `format!` and string sites into `msg!`, with named values. Two messages whose values held English words got one template per case ("the submodule {submodule}… Select it" and "the submodules {submodules}… Select each"; "the picture" and "the file is over 25 MB").
- `bun run check:i18n` reads the `msg!` templates of `crates/` and `src-tauri/src` (outside tests and comments) against `crates/core/i18n/*.json`, with the same rules as the window's catalogs.
- 353 templates, the three prefixes included, translated in all five languages. Bare `Invalid` fragments ("device token", "wip: {wip}", "Keep what: {keep}") read as errors once translated ("Jeton d'appareil non valide").
- Two templates used `{branch}` for two branches after the script (the rebase lock and the open release refusal). They now say `{rebased}` and `{release_branch}`: each value needs its own name, so check names in a template that mixes inline and named values.

Part 2, counts, toasts and words inside values (done 2026-12-17):

- `msgn!(n, "{n} commit…", "{n} commits…", …)` counts like `tn()`: the catalog entry holds one text per plural form, keyed by the plural English, and each language takes its own form (French says "0 commit"). `check:i18n` reads it as a `tn()`.
- `Msg::with("moment", msg!("branch created"))` fills a placeholder with another message, translated with it. For a word or phrase whose grammar doesn't change the sentence: the hook moments, "no output", "session expired" and "sign-in failed". Where it does, one template per case: "{branch} is in the middle of a rebase", "… of a merge" (French "un rebase", "une fusion"); an empty agents list has its own sentence instead of "none"; a branch with no commit at all says so instead of "since the start of its history" (which the AI's changelog prompt still reads).
- The toast for branches deleted on origin is a list of sentences, each a `msg!`, joined in the interface language (no space in Japanese and Chinese); the log keeps the English. Its reasons are whole sentences now ("An agent is working on {branch} or waiting for you."), and an error from elsewhere shows as the window shows errors.
- Phone push text ("Has a question for you", "Waits for your review"…) goes out in the interface language.
- Ticket messages name the tracker (Jira) instead of its id (jira), with `tickets::name()`.

Part 3, what the rest of the engine says (done 2026-12-18):

- The Commits tab's key figures come as ids and numbers (`Kpi { id, value, delta }`), and the window words them with `tn()`; it no longer finds "Total commits" by its English.
- "Unassigned" stays the trackers' value to compare and save; the window shows it as `assigneeName()` (`src/lib/format.ts`) in the sprint and weekly reports, their CSV files and the people picker. The sync conflict's "Gitnetix settings" is named by the window from its key, `settings`.
- The trackers' errors in the sprint and weekly reports and in the new ticket dialog's places come in the interface language. So do the tickets list's, shown over the tickets it could read. When no ticket came, a single failure is translated too, and several are joined into one `Other` error that stays English.
- Settings › Templates gets the kinds and the variable hints from `templates::kinds()` and `variables()`, as messages; so does the preview's "Ran on" source. The built-in templates' names, rules and bodies are saved in the user's settings and stay English: they are the user's to edit, and the bodies are what AI reads.
- The native phone app's relay errors (`crates/relay/src/phone.rs`) say the texts of `src/api/relay.ts`: `command()` shows them through `t()`, and `check:i18n` reads them so each stays in the catalogs. The few with a value inside ("{name} is offline") stay English there.
- The merge's report (`MergeResult`: why the main checkout stayed, and why the push, the tag or the delete after it failed) comes in the interface language, as the reports' errors do.
- The Gitnetix server's fixed refusals users meet (`account::server_says()`, about 30 texts from the back-end's `ApiError`) come in the interface language, whatever their status; any other text stays the server's English. The back-end is unchanged. The website maps none yet.

Left for the next parts:

- `Other`, `Http` and `Ai` errors stay English: they carry text from elsewhere, or AI output ("No usable answer after 3 tries").
- The server's refusals with a number inside ("At most 20 projects", "Your account has 5 computers already…") stay English.
- Errors from elsewhere inside a translated message stay English: git's stderr, a server's reason in "(sign in again: …)", the errors in "Rebasing {branch} stopped on conflicts…".

### Step 4. System and packaging (done 2026-12-18)

- macOS: `src-tauri/i18n/<lang>.lproj/InfoPlist.strings` holds the microphone prompt in each language, and `bundle.macOS.files` in `tauri.conf.json` copies each one to `Contents/Resources/<lang>.lproj/`. `Info.plist` lists the languages in `CFBundleLocalizations`. macOS then shows the prompt in the OS language, whatever the app's setting, as it does for every app.
- iOS: the same files hold the camera prompt, but Tauri's iOS config has no `files` option and the Xcode project (`gen/apple`) isn't in the repo. The iOS prompts stay English until that project adds the `.lproj` folders.
- Windows: the NSIS installer (`bundle.windows.nsis.languages`) speaks English, French, German, Spanish, Japanese and Simplified Chinese, picked from the OS language.
- The claude.ai artifact window's title comes from the window through `t()` (`artifact_open`).

### Step 5. Review and release (French done 2026-12-18, the other four in beta 2026-12-23)

- French is out. German, Spanish, Japanese and Simplified Chinese are out as "Beta" until users or volunteers who speak them review the glossary and the main screens: then remove the language from `BETA`.
- On first run, the app follows the OS language when it has it, beta languages included (`firstRunLang()` in `src/i18n/index.ts`, called from `App.tsx` while `ui.onboarding` is on). The window saves it as the setting, so the engine's messages follow too. It asks once per window: a language picked during the setup stays after a relaunch.
- `src/lib/agentLog.test.ts` gets replies in German, Spanish, Japanese and Chinese, as CLAUDE.md asks, including Japanese questions that end with 「か。」 instead of a question mark. `agentLog.ts` now reads 「か。」 as a question mark.
- One CHANGELOG entry for the languages shipped.
- French: a last review of both catalogs on 2026-12-18, against the skill: 32 fixes (meaning, glossary, the same label written two ways, grammar, "de Ollama"). A fix that made the branch panel's "Stage & commit all" button too long went back.
- German, Spanish, Japanese and Chinese: a review of both catalogs on 2026-12-23 against the skill, without native speakers: more than 300 fixes in the window's catalogs and 51 in the engine's. The † rows of the glossary still wait for one.
- A second review of the five languages the same day, app, engine and website together: one reader per language read the 5,536 texts next to the code that shows them, and their terms were counted against the translations of Git, VS Code, GitHub's docs and GitLab. 548 texts changed: 169 in French, 151 in German, 58 in Spanish, 94 in Japanese and 76 in Chinese. An error found in one language was then looked for in the other four. Terms that changed: "nicht committete Änderungen" and "Jira-Site" in German, "relay" in Spanish, デタッチされた HEAD and 修正ブランチを作成 in Japanese, 验证码 and 校验码 for codes in Chinese, "agent à prompt libre" and "accès à distance par téléphone" in French. The † marks those sources settle are gone.
- On screen, the same day: the figures of Analytics line up when a label takes two lines, menus go up to 480px outside English, and the release notes language is a list, since seven languages don't fit in a row of buttons.

### Step 6. The language AI writes in (done 2026-12-24)

- The question (`src/components/ProjectLanguage.tsx`) opens from `rpc()` in `src/api/transport.ts`, before the calls `writes()` lists (`src/lib/projectLanguage.ts`), so every button that has AI write goes through it. It proposes the language of the project's recent commits and saves the pick for the four kinds of text. Closing it writes nothing. A new call that has AI write in the project's language goes in `writes()`.
- `genLang` is empty until picked. The English that 0.49 and older saved for the four kinds of every project counts as not picked (`picked` in `crates/core/src/store.rs`): those projects are asked once.
- Agents and the companion API can't ask. They write in the project's language, else the one of its recent commits, else the interface's (`lang_for` in `crates/core/src/app.rs`). An agent's prompt names the languages (`templates::project_languages`).
- The menu beside the AI buttons (`src/components/WriteOptions.tsx`) picks the template and the language of commit messages or pull requests, kept per project (`genTemplate`, `genLang`). Tickets and release notes have both lists in their own form.
- Some text keeps its own language, whatever the project's: a conflicted file (`FILE_LANGUAGE`), a changelog that has entries (`CHANGELOG_LANGUAGE`), an existing ticket (`TICKET_LANGUAGE`), and the replies and reviews AI drafts on a pull request. The reasons of the tickets' triage are in the interface language, since only the user reads them.
- `ALL_IN_LANGUAGE` (`crates/core/src/templates.rs`) ends every ticket and pull request prompt. Without it, AI kept the template's English headings: 0 of 5 pull requests had them translated, 5 of 5 with it.
- Trackers' statuses, priorities and kinds are read in the six languages (`crates/core/src/tickets/mod.rs`, `src/lib/newTicket.ts`).
- Built-in templates stay in English, as decision 9 says: they are what AI reads, and `{language}` sets what it writes.

## Website

### Step 1. Routes and page head (done 2026-12-11)

- Pages live in `website/src/pages/[...locale]/` with `getStaticPaths = localePaths` (`website/src/lib/i18n.ts`), so each page exists once: English at `/`, the others at `/fr/`, `/de/`, `/es/`, `/ja/` and `/zh-hans/`. Astro's own `i18n` routing option isn't used: the rest parameter does it.
- `SITE_LANGS` (comma separated, default `en`) sets the languages a build makes, and the published site's list is in `.github/workflows/website.yml`. `SITE_LANGS=en,fr bun run build` previews French. An unknown code stops the build.
- With more than one language, `Base.astro` writes the page's `lang`, one `<link rel="alternate" hreflang>` per language plus `x-default` to English, a canonical URL per language, `og:locale` and its alternates, and JSON-LD `inLanguage`. Google accepts `zh-Hans` in hreflang but not `es-419` ([Google](https://developers.google.com/search/docs/specialty/international/localized-versions)).
- `@astrojs/sitemap` gets its `i18n` option when there is more than one language, so the sitemap lists the alternates.
- A language switcher in the header and footer: each language in its own name, no flags, since flags stand for countries ([W3C](https://www.w3.org/International/questions/qa-link-lang)). It keeps the current page, and English-only pages (releases, 404) link to each language's home. On phones, up to 760px wide, only the footer has it: a fourth header button broke the one-row header. No redirect from the browser language: GitHub Pages can't do one, and Google advises against it ([Google](https://developers.google.com/search/docs/specialty/international/managing-multi-regional-sites)).
- `site.css` gets the app's CJK rules.

### Step 2. Text (done in the five languages 2026-12-23)

- The site's components use the app's `t()`, `tn()` and `tx()` through `website/src/lib/t.ts`. `website/src/middleware.ts` sets the language before each page is built, so no text may be translated at module level: use a function or a getter.
- `website/src/i18n/<lang>.json` holds only the texts the app doesn't have. A text both use comes from the app's catalog, and `check:i18n` refuses it in the site's.
- React in the browser (the demo, the account page) finds its texts in the page: `Base.astro` embeds the ones the `texts` sources use as JSON. The French home page is 78 KB compressed, against 37 KB in English.
- `to('pricing/')` (`website/src/lib/pageLang.ts`) links to a page in the page's language. Links to releases say "(en anglais)".
- `faq.json` became `website/src/data/faq.ts`.
- The owner chose on 2026-12-23 to publish the six languages together, with "(Beta)" beside German, Spanish, Japanese and Chinese. `SITE_LANGS` in `.github/workflows/website.yml` lists them; the next push to `main` that touches `website/`, or the next release, puts them online. The names come from the app's Language setting (`UI_LANGS`): taking a language out of `BETA` in `src/i18n/index.ts` removes the word in both.
- Stripe always comes back to the English account page. The page remembers the one left for Stripe (`gnx-account-left`, in the tab's session storage) and goes back to it.
- German, Spanish, Japanese and Chinese have had no native reader. Their site texts were compared with the glossary and read on every page and demo tab, at computer and phone width. The macOS warnings and button names match Apple's own translations.
- Browsers don't all write a short time as the build does ("1d", "1 T"). The elements that show one on load carry `suppressHydrationWarning`, or React draws the whole demo again.
- Japanese and Chinese titles break between phrases, not inside a word, and the home title is smaller: its characters are twice as wide.

What it covers:

- Home, compare, pricing, download, account, 404, header, footer and the FAQ. Titles and meta descriptions per language: about 160 characters in German and Spanish, about half that in Japanese and Chinese, whose characters are twice as wide.
- `HeroDemo.tsx` and `demo/`: interface labels in the page's language. Made-up branch names, commit messages and code stay English.
- Prices with `Intl.NumberFormat`, still in US dollars.
- The 404 page exists once on GitHub Pages. A script puts its text in the language of the URL; its header and footer stay English.

### Step 3. What stays English

Release pages, `stories.json` and the RSS feed. Translated navigation links to them with a note that they are in English. A social card per language (`public/og.png` has the English headline) can come later.

The home page's film exists in the six languages (2026-12-24), each with its own voice, captions and app screens. French is the model for the story and the tone. A page shows it once its language is in `FILM` (`website/src/components/Home.tsx`). `website/film/README.md` says how to make it in another language.

## Order

1. App step 1 and website step 1. Done.
2. App step 2, one batch per change. Done.
3. App steps 3 and 4. Done.
4. App step 5: French, and the other four as "Beta" until reviewed. Done.
5. Website step 2 in French, then in German, Spanish, Japanese and Simplified Chinese. Done.
6. The website's build in the six languages, the four unreviewed ones as "Beta". Done.
7. The home page's film in the six languages. Done.
8. App step 6, the language AI writes in. Done.
9. A review of German, Spanish, Japanese and Chinese by people who speak them, films included, then out of `BETA`.

## Risks

- German needs about 30% more room in dialogs ([Microsoft](https://learn.microsoft.com/en-us/previous-versions/ms894183(v=msdn.10))), and short labels grow most: IBM plans +100 to 200% for English text up to 10 characters ([IBM](https://www.ibm.com/support/knowledgecenter/en/ssw_ibm_i_72/nls/rbagstextdatatransdesign.htm)). Uppercase labels, the 100px dialog label column and buttons are where it breaks. The pseudo-language finds them before translators do.
- Japanese and Chinese need fonts, larger small text and IME fixes. Test them on macOS, Windows and Linux.
- A missed string leaves English on a translated screen. The check script and the pseudo-language catch most of them.
- Machine translations can read well and still use the wrong term. The glossary prevents most of it. German, Spanish, Japanese and Chinese have no reviewer yet, so they ship as "Beta".
- Shortcut labels come from physical key codes (`KeyZ` shows Z). On German, Spanish and French keyboards, Z, Y and most punctuation keys show the US label. The Keyboard Map API that fixes it exists only in Chromium, so only on Windows. Separate ticket.
- From mainland China, GitHub Pages and downloads from GitHub releases can be slow. Not covered here.
