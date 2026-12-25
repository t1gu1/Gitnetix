# Gitnetix

<p align="center"><img src="gitnetix-logo-extended-animated.gif" alt="Gitnetix" /></p>

<p align="center"><b>See your work, not your commits.</b></p>

Gitnetix is a Git client with no commit graph. Branches as a tree. Releases from any branch. An agent on every branch.
Runs on macOS, Windows and Linux; pair your phone by QR code to manage it remotely.

Built with a Rust engine, a React UI and a Tauri 2 shell.

Gitnetix shows each branch as a piece of work: what it changes, which release it targets, and whether it is ahead of or behind its base.
You open a branch to see its files and its diff, not a list of hashes.
Every Git action runs the real `git` command, so a repository Gitnetix touches stays readable by any other Git tool.

**Website:** https://gitnetix.app/

## Workflow

- A **release** is a branch `release/x.y.z` cut from `main` (or from the latest tag for a hotfix).
- **Features and fixes** branch off a release, either by switching branch or in their own **worktree**.
- An **AI agent** (Claude Code CLI, Codex, Antigravity…) can work on each branch in parallel.
- **Create tag & Update changelog…** (just **Create tag…** without a `CHANGELOG.md`), in the context menu of every local branch (worktree branches included), dates the `Unreleased` section of `CHANGELOG.md`, tags the branch tip and pushes the branch and the tag together.
  It is disabled while that branch has a rebase or merge in progress. The optional AI step that first adds the branch to the changelog runs after its checks, before anything is committed.
  If origin refuses the push, the branch is left as it was: no tag, no changelog commit.
  A release branch takes its version from its name; any other branch picks **Major**, **Minor** or **Patch**, or **Custom** for a tag name of its own (typing in the tag field switches to it).
  Tags start with `v` or not: the choice is remembered per project, guessed from the existing tags, and also set on the Release row of **Branch types**.
- Release branches merge into `main` like any other branch. A release tagged on its own branch keeps its tag, unless it got new commits after publishing: then the tag moves to cover them. A release merged into `main` first and tagged there keeps its tag on `main`.
- AI writes commit messages, branch names, PR descriptions, release notes, conflict resolutions and ticket triage, driven by editable **templates** and per-task **model routing**.

## Layout

```
crates/core     engine: git CLI wrapper, release flow, AI providers, agents,
                GitHub, Jira/Trello/Asana/Linear, analytics, templates, RPC surface
crates/server   companion HTTP API (+ SSE events), headless server, MCP bridge
src-tauri       Tauri shell: hosts the engine on desktop, remote-only on mobile
src             React UI (all screens from the design canvas)
```

Every client goes through one RPC surface (`crates/core/src/rpc.rs`):
Tauri `invoke("rpc")` on desktop, `POST /rpc` for the phone/browser, and MCP tools for agents.
Adding a method there makes it available everywhere.

## Install

Grab the latest build from [Releases](https://github.com/t1gu1/Gitnetix/releases/latest):
`.AppImage` (Linux), `.dmg` (macOS, Apple Silicon and Intel), `-setup.exe` (Windows).
Installed apps offer new releases on launch.

### macOS: first launch

Gitnetix is too early in development to pay for an Apple Developer ID, so the app is not
notarized. macOS quarantines anything downloaded from the internet and refuses to open
un-notarized apps, saying Gitnetix "is damaged" or "cannot be verified". The app is fine;
macOS just can't check who made it.

After dragging Gitnetix to Applications, clear the quarantine flag once:

```sh
xattr -cr /Applications/Gitnetix.app
```

Or open it once, then go to System Settings › Privacy & Security and click **Open Anyway**.
Updates installed from inside the app don't need this again.

## Run from source

```sh
bun install
bun run app           # desktop app in dev (tauri dev), on the dev back-end (.env.dev.example)
bun run app prod      # the same, on the production back-end (.env.prod.example)
bun run app local     # the same, on gitnetix-back-end's docker compose, with a test settings folder (.env.local.example)
GITNETIX_DEV_PORT=1430 bun run app   # when another app already uses port 1420 (or put GITNETIX_DEV_PORT=1430 in .env.local)
bun run app:build     # bundle (.app / .dmg / .msi / .deb)
cargo test --workspace
```

Requirements: Rust 1.80+, [Bun](https://bun.com) 1.4+ (no Node needed: the scripts run Vite, TypeScript and Tauri on Bun), `git` on PATH. AI and agents need an agent CLI signed in
(`claude`, `codex`, `agy`, `copilot` or `ollama`). Agent setup asks for one until it answers a test or you skip it.
API keys in AI setup can run the quick AI tasks on top of it.
Gitnetix also finds the copies that Claude Desktop, the ChatGPT and Ollama apps and `gh copilot` keep off PATH.

Headless (no window), e.g. on a dev box you drive from your phone (Pro, through the Gitnetix relay):

```sh
cargo run -p gitnetix-server
```

Config lives in `~/Library/Application Support/gitnetix` (macOS), `~/.config/gitnetix` (Linux),
or `$GITNETIX_HOME`. API keys and tokens go to the OS keychain; a debug build on its own `$GITNETIX_HOME` (a test
server, `bun run app:two`) keeps them in `secrets.json` there and never asks for the keychain.

## Mobile (management app)

The iOS/Android build ships the same React UI without the engine. It pairs with a desktop
(or headless) Gitnetix through the Gitnetix relay and manages releases, agents, worktrees,
PRs and tickets. The layout switches to single-pane with a bottom tab bar under 900 px.

With Pro, a phone pairs from anywhere through the Gitnetix relay:

1. Desktop: Settings › **Gitnetix on your phone** → **Turn on**. The card then shows a QR code.
2. Phone: point the camera at the QR code and open its link (https://app.gitnetix.app), then sign in with GitHub.
   The mobile build, or a copy of the page on an iPhone's Home Screen, photographs the code from its own pairing screen.

The companion API listens on 127.0.0.1 only. It also serves the UI to a browser on the same computer, which pairs
with its address and token (Settings › Companion & MCP). In dev (`bun run app`) it serves `dist/`: `bun run app` builds it when missing, and `bun run build` refreshes it after UI changes.

```sh
bun run tauri ios init && bun run ios          # needs Xcode
bun run tauri android init && bun run android  # needs Android SDK/NDK
```

A browser on this computer pairs the same way: `bun run dev` and open http://localhost:1420.

**Security:** the companion API is plain HTTP protected by a 64-hex-char token, and it listens on
127.0.0.1 only. Phones go through the relay, encrypted end to end with a key from the QR code.

## MCP

`gitnetix-mcp` exposes every RPC method as an MCP tool (stdio), forwarding to the running app:

```sh
cargo build -p gitnetix-server --release
claude mcp add gitnetix -- "$(pwd)/target/release/gitnetix-mcp"
```

- `app_open` brings the window to the front on an agent's chat, a worktree, a PR, a ticket or a page. When the app is
  closed, it starts the app the user last opened (its path is in `<data dir>/app-path`, written by installed builds).
- `agents_wait` blocks until an agent's run ends or it asks something, then returns its last reply.
- A Claude Code, Copilot, Codex or Antigravity (`agy`) session the user runs in a terminal (or an editor) with this
  server loaded shows in Gitnetix as a read-only agent of its checkout, from its first prompt. The server tells the CLI
  by the `clientInfo.name` of `initialize` and reports the session every 15 s (`agents.attach`), and once more on quit
  or hang-up (`agents.detach`). The app reads what each CLI writes: Claude Code's transcript in `~/.claude/projects`,
  Copilot's `~/.copilot/session-state/<id>/events.jsonl`, Codex's `~/.codex/sessions` (not `codex exec` runs), and
  Antigravity's prompt history, with working or waiting from its conversation database. Every AI CLI Gitnetix runs gets
  `GITNETIX_AGENT`, which the server sees and skips (Codex hides it: its `exec` runs are skipped by the app instead).

## Status

Working and tested (`crates/core/tests/release_flow.rs` drives the full flow on a real repo):
projects, releases, feature/fix branches, worktrees, file lists, diffs, blame and file history, commit/push,
rebase with conflict resolution, branch merge and delete, create tag & update changelog (changelog, tag, push), analytics, companion API, MCP bridge.

Implemented but not yet exercised against live services: AI calls (CLI and API), agent
sessions, GitHub PRs/reviews/releases, Jira/Trello/Asana/Linear.

Not done yet: GitLab / Azure DevOps / Bitbucket / Gitea PRs, French UI strings (the AI output
language setting works; the interface itself is English), mobile builds have not been generated.

---

Made by Guillaume Huard Hughes · [A Dev Journey](https://adevjourney.wtf/en/) · [License](LICENSE) · [Policy](POLICY.md)
