## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- When graphify-out/graph.json exists, run `graphify query "<question>"` before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. Read raw files only for lines the graph or an earlier read already located. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
- A committed graphify-out/graph.json is rewritten whole on every build, so a large diff to it in a pull request is expected. Do not flag it as churn or suggest skipping the graph rebuild or its hooks.

## Branch test list

- `list-of-test.md` at the repo root lists every branch, commit, worktree and AI conflict test case, each with its status and the test that checks it. Read its "How this file works" section before writing or changing one of these tests.
- The user adds new cases there with the status `To automate`. To automate one, follow "Turning a case into a test" in that file, then update its row.
- After changing branch, commit, worktree or conflict code, run `cargo test -p gitnetix-core --test branch_regression` and update the rows whose behavior changed.

## Branch view cache

- Branch views are saved per project in `~/.config/gitnetix/overview-cache/<id>.json`, keyed by the ref fingerprint and `VIEW_CACHE_VERSION` (`crates/core/src/app.rs`). Branches whose refs did not move reuse their saved view.
- When you change how a `BranchView` field is computed (`branch_view`, `plain_view`), bump `VIEW_CACHE_VERSION` in the same change. Otherwise tests pass but the running app keeps showing the old values.
- When the app shows stale branch state that the code says should have changed, check that branch in the cache JSON first.

## App logs

- The app appends every Logs page entry to `<data dir>/logs/gitnetix.log`. On macOS that is `~/Library/Application Support/gitnetix/logs/gitnetix.log`, or `$GITNETIX_HOME/logs/` when `GITNETIX_HOME` is set. Past 5 MB the file moves to `gitnetix.old.log` (`crates/core/src/log.rs`).
- Each run starts with a `Started Gitnetix` line: the version, or for a dev build the last tag, the branch and the commit. To debug a run, read the log from the last `Started Gitnetix` line onward.

## Agent reply detection

- `src/lib/agentLog.ts` reads an agent's last reply to show question cards (`questions`) and Sign in buttons (`signInLinks`, `signInsNamed`). The agent writes replies in the format `CHOICE_FORMAT` asks for (`crates/core/src/templates.rs`). Change the two together.
- Every reply the user shares where this went wrong (a card for a reply that asks nothing, no card for one that asks, a wrong Sign in button) becomes a case in `src/lib/agentLog.test.ts`, in the reply's own words and language, before the fix. Then run `bun test src/lib/agentLog.test.ts`.
- It must work in any language: rely on structure and the question mark of any script (`?`, `？`, `؟`). Words like "which" or "quel" are only a fallback for English and French.

## Translations

- The app, the engine's messages and the website are translated into French, German, Spanish, Japanese and Simplified Chinese. French goes first, as the pilot. Before you translate, review or fix a translation, add a language, or add or change text users see, read `.claude/skills/translate/SKILL.md` and follow it: which Git terms stay English, the glossary, tone, punctuation, plurals and layout checks.
- English is the source. Interface text goes through `t()` and `tn()` (`src/i18n`). A change that adds or changes text that already goes through them updates every catalog (`src/i18n/*.json`) in the same change and runs `bun run check:i18n`.
- Engine errors, toasts and phone notifications users see go through `msg!` and `msgn!` (`crates/core/src/i18n.rs`), never `format!`, with catalogs in `crates/core/i18n/*.json`. The same rule applies: update every catalog in the same change, then run `bun run check:i18n`.
- Website text goes through `t()` and `tn()` from `website/src/lib/t.ts`, inside functions, never at module level. Texts the app's catalogs lack go in `website/src/i18n/*.json`, in the same change. `bun run check:i18n` covers them too.
- `TRANSLATION-PLAN.md` holds the plan for the app and the website. Update it when a step is done or a decision changes.
