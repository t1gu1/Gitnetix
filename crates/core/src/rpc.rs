//! One RPC surface for every client: `call(method, params) -> JSON`.
//! The Tauri command, the companion HTTP API and the MCP bridge all go
//! through here, so an action added once is available everywhere.

use std::path::{Component, Path};

use serde_json::{json, Value};

use crate::agents::AgentStatus;
use crate::app::{Attachment, Bump, Gitnetix, MergeOptions, NewItem, NotesInclude, PrRefs, Take, ViewMode};
use crate::conflicts::Keep;
use crate::error::{Error, ErrorBody, Result};
use crate::msg;
use crate::git::{Git, LinePick};
use crate::store::{upsert, BranchType, BranchTypes, ConnectMethod, Connection, GitProfile, HostConf, JiraConf, ReleaseKind, Route, TrelloConf, AsanaConf, LinearConf, UserProfile, new_id};
use crate::templates::{self, Template};
use crate::providers::github_auth::{self, Poll};
use crate::providers::{azure_auth, bitbucket::{self, Bitbucket}, gitea::Gitea, github::LineAnchor, gitlab::{self, GitLab}, oauth, RepoRef};
use crate::tickets::{jira_auth, oauth as ticket_oauth};
use crate::{account, ai, secrets};
use reqwest::Method;

/// (method, description, params) — also the MCP tool list.
pub const METHODS: &[(&str, &str, &str)] = &[
    ("app.info", "App version and companion server address", ""),
    ("app.open", "Bring the Gitnetix window to the front, on a page: an agent's chat (agentId, from agents_list or agents_start), a worktree's agent panel (page worktrees, key = its path from worktrees_list), a pull request (page prs, key = its number), a ticket (page tickets, key = its key), a branch on the map (page workspace, branch), or notes, analytics, submodules. Started first when it is closed", "agentId?, projectId?, page?: workspace|worktrees|prs|tickets|notes|analytics|submodules, key?, branch?"),
    ("log.get", "Recent operations and errors, oldest first", ""),
    ("log.clear", "Empty the log", ""),
    ("config.get", "Full app configuration of the active profile (no secrets), with every profile", ""),
    ("git.identity", "The name and email Git commits with outside any repository (empty when unset)", ""),
    ("userProfiles.switch", "Use another profile: its projects, connections, AI setup and settings", "id"),
    ("userProfiles.save", "Create a profile, blank or a copy of profile `from` with its saved tokens; with `id`, rename one or change its avatar (an emoji, an image data URL, \"gravatar:\" and an email, or \"\" for the default one) and color hue. `git`: the identity Gitnetix commits with in all the profile's projects, all empty to leave it to the Git config; only the active profile's can change", "id?, name, avatar?, hue?, from?, git?: {name, email, sign, signingKey?}"),
    ("userProfiles.delete", "Delete a profile with its settings and saved tokens (repositories stay on disk); deleting the active one switches to another, the last one stays", "id"),
    ("ui.set", "Save UI preferences; `onboarding: false` ends the first-run setup", "language?, theme?, lastProject?, animationsOff?, dictationPolish?, onboarding?, usageStats?"),
    ("ui.setView", "Remember how a screen was left (pane width, collapsed section…); no value forgets it", "key, value?"),
    ("server.set", "Configure the companion API", "enabled?, port?, regenerateToken?"),
    ("projects.list", "List saved projects", ""),
    ("projects.recent", "Projects saved in the other profiles and not in this one, to add back", ""),
    ("projects.found", "Repositories the user's editors and coding agents opened on this computer and no profile has, to add in one step, the ones worked in last first: name, path, date (null when it sits in a folder macOS guards, so it was not read)", ""),
    ("projects.icon", "The own icon (favicon, app or PWA icon, logo) of a project that is saved, recent or listed by projects.found, from its tracked files: { path, data (base64) } or null", "path"),
    ("projects.add", "Add local Git repositories; a folder holding none is refused with code not_repo (and `path`), unless init creates one there", "paths: string[], init?"),
    ("projects.clone", "Clone a Git repository into a new folder and add it", "url, path"),
    ("projects.remove", "Remove a project from the list (files untouched)", "projectId"),
    ("projects.setHidden", "Close or reopen a project's tab (data kept)", "projectId, hidden"),
    ("projects.reorder", "Set the order of projects", "ids: string[]"),
    ("projects.setGenLang", "Language AI writes in for a project: a code (en, fr, de, es, ja, zh-Hans), spoken (the last dictation's) or, for release notes, template (each one the template asks for)", "projectId, commit?, pr?, release?, ticket?"),
    ("projects.language", "The language picked for a kind of text in a project: { language, suggested }; language is null until the user picks one, suggested is then its recent commits' when they tell", "projectId, kind: commit|pr|ticket|release"),
    ("projects.setLinked", "Link a project to other projects, both ways, and unlink it from the rest: an agent started in one knows where the others are and reads them when its work needs it", "projectId, linked: string[]"),
    ("projects.setDescription", "What a project holds, in one line: the agents of the projects linked to it read it to know when its code matters", "projectId, description"),
    ("projects.describe", "AI-written line saying what a project holds, from its top-level files, README and manifests (not saved)", "projectId"),
    ("projects.setPrefs", "Remembered merge, commit and dialog options for a project, and what AI writes its texts with", "projectId, genLang?: {commit?, pr?, ticket?, release?} (as projects.setGenLang), genTemplate?: {commit?, pr?} (the id of the template used in this project; empty = the default one), merge?: {squash?, squashMessage?: branch|ai, rebase?, deleteBranch?, push?, resolveConflicts?}, commit?: {autoPush?}, dialogs?: {finish?: continue|merge, finishSwitch?, newWorktree?, newAgent?, shipPush?, shipChangelog?, deleteOrigin?, cleanupOrigin?, prMedia? (pictures and HTML in pull requests and tickets)}, worktreeFiles?: string[] (paths copied from the main checkout into new worktrees), worktreeLinks?: string[] (paths linked instead), branchTypes?: {list?: [{id, pinned?}] (the new branch dialogs' types in order, the first 12 shown; release = the new release dialog, always kept), oneRow? (6 shown), tagV?: bool|null (release tags start with v; null follows the project's existing tags)}, prRepo?: {origin, to}|null (a GitHub fork's pull requests go to `to`, owner/repo, while origin is `origin`), agent?: {provider?, model?, effort?, permission?, ultracode?} (the agent last picked here; empty = the profile's agent routing), autoRebase?: bool (its agents rebase their branch onto its base by themselves when it falls behind, resolving the conflicts; turned on, the ones at work and `agentId`, the one it was turned on from, are asked now), agentId?, hooks?: {[moment]: {commands: string[], keepGoing?, off?}} (terminal commands run at each moment: branchCreated, branchSwitched, branchMerged, branchDeleted, worktreeCreated, worktreeRemoved, releaseCreated, releasePublished; replaces them all)"),
    ("hooks.runs", "Each hook's last run in a project since the app started, by moment: {at, branch, ok, steps: [{command, output, code}]}", "projectId"),
    ("workspace.overview", "Releases, their branches and repo state; `quick` skips history checks when nothing is cached", "projectId, quick?"),
    ("workspace.files", "Changed files of a branch, or of one commit when `commit` is given", "projectId, branch, mode: branch|wip|project, commit?"),
    ("workspace.diff", "Diff of one file; in wip mode `staged` picks the side; `commit` diffs that commit (`from` = the file's old path when that commit renamed it); `full` keeps the whole file", "projectId, branch, mode, path, staged?, commit?, from?, full?"),
    ("workspace.permalink", "A web link to lines start..end (both optional) of a file as origin has it on `branch`, else on the default branch (branch not pushed, or without the file there), for a ticket comment: url, sha (short), branch (the one it took)", "projectId, branch, path, start?, end?"),
    ("workspace.linkedLines", "The lines a web link into the project's origin points at (workspace.permalink's, or the host's own link to a file at a commit), read from this clone: path, sha, start, end, lines (40 at most), more (lines left out); null for a link elsewhere or a commit the clone lacks", "projectId, url"),
    ("workspace.blobs", "Old and new contents of one file, base64 (image previews); same picking as workspace.diff", "projectId, branch, mode, path, staged?, commit?"),
    ("workspace.commits", "Commits a branch has that its base does not (a trunk: recent history), newest first; once all are listed, the last one, flagged `base`, is where the branch left its base; `limit` (default 200 for a trunk, 500 for a branch) is raised to reach older ones; `unreleased`: the default branch lists only its commits since its latest tag, the tagged commit as `base`; `base`: the branch it is filed under, when the caller knows it already", "projectId, branch, limit?, unreleased?, base?"),
    ("workspace.blame", "Who last changed each line of one file on the new side of its diff (the old side with old: true, for removed lines), sides picked like workspace.diff: lines, runs [sha, line count] in file order, and their commits (the all-zero sha is uncommitted work)", "projectId, branch, mode, path, commit?, staged?, old?"),
    ("project.authors", "Everyone who committed to the project over the last year, on any branch: name and email, once each", "projectId"),
    ("workspace.fileHistory", "Commits of a branch that changed one file, newest first, following renames: each with the file's path there, from (its old path, on a rename), status and line counts; `limit` (default 200) is raised to reach older ones", "projectId, branch, path, limit?"),
    ("commits.revert", "Revert a commit with a new commit on its branch. On conflicts nobody resolves nothing changes; byHand = it stays stopped on them (returned) in the branch's checkout, for conflicts.* to resolve", "projectId, branch, sha, byHand?"),
    ("commits.cherryPick", "Copy a commit onto a checked-out branch; byHand as in commits.revert", "projectId, onto, sha, byHand?"),
    ("commits.reset", "Reset a checked-out branch to a commit; shipped = the commit is a shipped release's, reset onto to try that release: the branch map keeps the branch in view, drawn out of that release. Returns { undo: an id for undo.run, null when it changed nothing }", "projectId, branch, sha, mode: soft|mixed|hard, shipped?"),
    ("commits.amend", "Rewrite a checked-out branch's last commit, `sha` as it was read, with a new message; staged = with what is staged too (else it stays staged). Returns { sha, forcePushTo: its copy on origin when the old commit was pushed, undo: an id for undo.run }", "projectId, branch, sha, message, staged?"),
    ("commits.tag", "Tag a commit (annotated, message defaults to the name) and push it to origin", "projectId, sha, name, message?"),
    ("workspace.switch", "Check out a branch (uncommitted work comes along); abort = first abort the rebase/merge/cherry-pick/revert the checkout is stopped in; wip = stash|carry the uncommitted changes the checkout would overwrite (refused otherwise); returns conflicts left by carrying them", "projectId, branch, abort?, wip?"),
    ("workspace.stage", "Stage files (all when paths is empty)", "projectId, branch, paths?"),
    ("workspace.unstage", "Unstage files (all when paths is empty)", "projectId, branch, paths?"),
    ("workspace.stageLines", "Stage some changed lines of one file, picked from its unstaged diff: each a removal (kind \"-\", n = old line number) or an addition (kind \"+\", n = new line number) with its text; refused when the file changed since", "projectId, branch, path, lines: [{kind, n, text}]"),
    ("workspace.unstageLines", "Unstage some changed lines of one file, picked from its staged diff like workspace.stageLines", "projectId, branch, path, lines: [{kind, n, text}]"),
    ("workspace.discardLines", "Throw away some changed lines of one file, picked from its unstaged diff like workspace.stageLines: they go back to their staged version in the working tree", "projectId, branch, path, lines: [{kind, n, text}]"),
    ("workspace.discard", "Discard staged or unstaged changes (all on that side when paths is empty)", "projectId, branch, staged, paths?"),
    ("workspace.ignore", "Add a file or folder (dir = true) to the checkout's root .gitignore", "projectId, branch, path, dir?"),
    ("workspace.commitMessage", "AI-written commit message for the staged changes", "projectId, branch"),
    ("workspace.prepareCommitMessage", "Write ahead, staging nothing, the AI commit message that staging everything and committing would ask for; such a commit made before anything changes takes it", "projectId, branch"),
    ("workspace.firstBranch", "In a repository with no commit yet, name the branch and make its first commit: the folder's files (files) or none", "projectId, name, files?"),
    ("workspace.commit", "Commit staged changes (all = stage everything first); empty message = AI writes it", "projectId, branch, message?, all?"),
    ("workspace.push", "Push a branch to origin (or to the remote of its own copy, a fork's); force = replace its upstream after a rebase (--force-with-lease --force-if-includes); refused with code no_push_access (and `repo`) when GitHub says the user can't push to origin. Submodule commits its new pins point at that no remote has go first, on their branch in the checkout whose clone has them; when that fails, nothing is pushed", "projectId, branch, force?"),
    ("workspace.pushToFork", "Fork origin to the user's GitHub account (or reuse their fork), add a remote for it and push the branch there, tracking it; returns the fork (owner/repo)", "projectId, branch"),
    ("workspace.rebase", "Rebase a branch onto onto (a local or origin-only branch, or a commit SHA), else onto its release; its target stays unless target = onto becomes it; AI resolves the conflicts of every commit on the way when the project has it on (resolve = even when it is off); returns conflicts left, stashConflicts (files where the uncommitted changes it set aside conflict once it finished), errors (files AI could not resolve), resolved (files AI resolved), aborted, forcePushTo when it was already pushed, and undo (an id for undo.run) once it is done", "projectId, branch, onto?, target?, resolve?"),
    ("workspace.rebaseContinue", "AI resolves a paused rebase's conflicts and carries it through every commit left (even when the project has AI resolving off); returns like workspace.rebase", "projectId, branch"),
    ("workspace.rebaseRuns", "Rebases AI is carrying through right now: branch, onto, step of steps, subject, files being resolved, startedAt", ""),
    ("workspace.abort", "Abort the rebase, merge, cherry-pick or revert a branch's checkout is stopped in: back to where it was before it started; a rebase AI is carrying through stops first", "projectId, branch"),
    ("conflicts.list", "What is left to resolve in a branch's checkout: op (the rebase, merge, cherry-pick or revert it is stopped in; null for uncommitted changes put back), current and incoming (where each side comes from: branch, sha, subject; in a rebase, current is what the branch goes onto and incoming its own commit), files, and resolved (files staged since, which can go back to their conflicts)", "projectId, branch"),
    ("conflicts.get", "One conflicted file (null once resolved): kind lines, with its conflicts in blocks (their lines on each side); whole, one side's version to keep (a binary file, a link, a submodule); or presence, a file only one side has, to keep or delete. hash names what it holds, for conflicts.resolve", "projectId, branch, path"),
    ("conflicts.resolve", "Settle a conflicted file, or one of its blocks (block, from 0): take current, incoming, both (current lines then incoming ones) or text (these lines instead, of one block); keep or delete for kind presence; asIs = the file as it is now, edited elsewhere. Refused when the file no longer matches hash. Returns done: nothing is left to settle, the file is staged", "projectId, branch, path, hash, take: current|incoming|both|text|keep|delete|asIs, block?, text?"),
    ("conflicts.restore", "Put a file back in conflict as git left it, dropping what was done to it since, resolved or not", "projectId, branch, path"),
    ("conflicts.continue", "Carry on the rebase, merge, cherry-pick or revert a branch's checkout is stopped in, once every conflict is resolved; returns like workspace.rebase, conflicts when a rebase stopped on the next commit's", "projectId, branch"),
    ("releases.create", "Cut a release branch", "projectId, version, kind: next|hotfix, from?"),
    ("releases.suggestVersion", "Version for a new release (no leading v): major = major bump and minor (or next) = minor bump of the highest tag or release branch, patch (or hotfix) = patch bump of the latest tag", "projectId, kind: major|minor|patch|next|hotfix"),
    ("releases.ship", "Fast-forward main to the release and tag it (v<version>, or <version> when the project's tags go without the v)", "projectId, version, push?"),
    ("releases.delete", "Forget an open release (branch kept)", "projectId, version"),
    ("releases.commits", "Commits a tag shipped, newest first: those past the latest tag before it in its history (its whole history without one); `limit` defaults to 200", "projectId, tag, limit?"),
    ("releases.counts", "For each tag: how many commits it shipped (see releases.commits) and `since`, the tag before it", "projectId, tags: string[]"),
    ("map.commits", "What the branch map lists, for its search: by branch, the commits its tile lists since `base` (none: the default branch, since its latest tag), and by tag the commits it shipped; sha, subject and tags", "projectId, branches: [{name, base?}], tags: string[]"),
    ("map.commitBranches", "The branch map's search by a commit's SHA (or its start, 4 hex digits or more): the names of `branches` holding that commit since their `base` (none: all it holds), merged-in commits included; none when no commit, or several, start with it", "projectId, sha, branches: [{name, base?}]"),
    ("items.suggestName", "AI branch name for a feature or fix; the name keeps `kind`, and without it AI picks the type among the project's branch types", "projectId, kind?, description, ticket?"),
    ("items.create", "New feature/fix branch in a release, or off another branch or a tag (release empty, from = branch or tag); at = a commit to start at instead, still merging into the release or from (shipped = a shipped release's commit, marked like a tag start); kind may be a prefix of the user's own (wip), and without it AI picks the type when it names the branch; a prefix not in the project's branch types joins them", "projectId, release?, from?, at?, shipped?, kind?, description, branchName?, ticket?, where: switch|worktree, startAgent?, provider?, model?, effort?, permission?, ultracode?, files?"),
    ("items.attach", "Attach an existing branch to a release", "projectId, branch, release, kind"),
    ("items.remove", "Remove a branch from its release", "projectId, branch, deleteBranch?"),
    ("branches.stash", "Stash a checked-out branch's uncommitted changes, untracked files included", "projectId, branch"),
    ("stashes.list", "Every stash of the project, newest first, with the branch it was made on", "projectId"),
    ("stashes.files", "Files a stash holds, untracked ones included", "projectId, sha"),
    ("stashes.diff", "Diff of one file of a stash; `full` keeps the whole file", "projectId, sha, path, full?"),
    ("stashes.blobs", "Old and new contents of one file of a stash, base64", "projectId, sha, path"),
    ("stashes.apply", "Apply a stash onto a checked-out branch; pop = drop it once applied cleanly (kept on conflicts, which are returned)", "projectId, branch, sha, pop?"),
    ("stashes.drop", "Delete a stash for good", "projectId, sha"),
    ("branches.pull", "Fast-forward a branch to its upstream (checked out or not); wip = stash|carry the uncommitted changes the pull would overwrite (refused otherwise); returns conflicts left by carrying them. Diverged, its own commits are rebased onto the upstream; byHand as in commits.revert, for a checked-out branch", "projectId, branch, wip?, byHand?"),
    ("branches.tag", "Tag a branch's tip (annotated, message defaults to the name) and push it to origin", "projectId, branch, name, message?"),
    ("branches.publish", "Publish a branch (any, a release one too) as a version: date its CHANGELOG.md entry in a commit on it, tag its tip (\"Release <tag>\") and push the branch, under its own name (which it then tracks), and the tag to origin together (pushed = false without an origin remote). Refused before anything changes when the version is not one git can tag (a digit first, then letters, digits, dots and dashes, no \"..\", not ending in \".\" or \".lock\"; a leading v is dropped), the version is tagged already (with or without v), another open release holds it, the branch's checkout is in the middle of a rebase, merge, cherry-pick or revert, or origin has commits the branch lacks. A step failing later, a refused push too, leaves the branch, its tags and its release as they were. No other branch moves; an open release of this branch and version is marked shipped. Returns tag, pushed, changelog (a commit dated the changelog entry)", "projectId, branch, version, v? (the tag starts with v; default: the project's choice), tag? (the tag's full name, taken as written instead of version and v; the changelog dates it without a v before a digit), aiChangelog? (AI first adds the branch's changes to the Unreleased section, after every check; nothing new to add is fine), aiRequest? (what the user asks of that changelog step, added to its prompt)"),
    ("tags.checkout", "Check out a tag's commit (detached HEAD; uncommitted work comes along)", "projectId, name"),
    ("tags.delete", "Delete a tag, locally and on origin", "projectId, name"),
    ("branches.reset", "Hard-reset a branch to its upstream, dropping local commits (and uncommitted changes when checked out); safe = nothing is lost: refused when the branch has a commit origin never had, uncommitted changes stashed and put back on top. Returns conflicts left by putting them back (the stash is kept then), and undo (an id for undo.run)", "projectId, branch, safe?"),
    ("branches.merge", "Merge a branch into its release (or parent branch, or `into`): a merge commit, or rebase = rebase it onto the target and fast-forward; squash = collapse its commits first (\"squash | <branch>\", or squashAi = AI writes the message); deleteBranch = delete it last, locally and on origin; push = push the target after; stay = don't switch the main checkout to the target", "projectId, branch, into?, deleteBranch?, squash?, squashAi?, rebase?, push?, stay?"),
    ("branches.sync", "Merge a branch's base into it to bring it up to date; byHand as in commits.revert, for a checked-out branch", "projectId, branch, byHand?"),
    ("branches.setParent", "Choose what a branch merges into (an open release branch attaches it to that release; a release branch changes the branch it was cut from)", "projectId, branch, parent"),
    ("branches.fetch", "Fetch origin, pruning deleted branches. A local branch whose origin copy it pruned (merged elsewhere) moves to the branch it merges into: checked out, the checkout switches there with its uncommitted changes; commits origin never had go on top of it; then the branch is deleted. A branchGone event says what moved, or why a branch stayed (renamed on origin, open in a worktree, an agent running on it, a rebase or merge in progress)", "projectId"),
    ("branches.autoFetch", "Fetch origin only when its branch or tag tips moved since this last fetched (asked with ls-remote, which writes nothing); returns whether it fetched. Deleted branches follow as with branches.fetch. Origin is asked less often the longer it stays unchanged; back = someone just came back to the window, ask now", "projectId, back?"),
    ("branches.cleanup", "Delete branches, skipping the ones that can't go; force = even if unmerged, remote = on origin too. Returns deleted, skipped, and undo (an id for undo.run, for all of them at once)", "projectId, branches: string[], force?, remote?"),
    ("branches.delete", "Delete a local branch and its worktree; force = even if unmerged, remote = on origin too. Not the default or a host-protected branch. Returns { undo: an id for undo.run }", "projectId, branch, force?, remote?"),
    ("undo.list", "Deletions, resets, rebases and rewritten commits that can still be taken back, newest first, one per branch: { id, kind: delete|reset|rebase|amend, branches, at }. Git keeps them 30 days", "projectId"),
    ("undo.run", "Take one of undo.list back: deleted branches return with their settings, here and on origin (not their worktree); a moved branch returns to its commits, with the uncommitted changes a reset dropped. Refused once the branch moved on. Returns branches, skipped, notPushed (back here but refused by origin), forcePushTo, stashed (the changes went to the stashes instead)", "projectId, id"),
    ("branches.rename", "Rename a branch; remote = on origin too, for everyone (GitHub moves its open PRs along; Azure DevOps refuses while a PR is open from or into it). An open release's branch takes the version of its new name, release/<version>, and its CHANGELOG.md section is renamed in a commit (changelog = true; not pushed; changelogError says why that commit failed, the rename done). A local branch whose upstream is gone and whose renamedTo is set follows that rename and tracks it", "projectId, branch, name, remote?"),
    ("submodules.list", "Submodules of the project: URL, tracked branch, recorded vs checked-out commit, uncommitted files, commits behind its remote", "projectId"),
    ("submodules.add", "Add a submodule (path defaults to the URL's last segment) and clone it", "projectId, url, path?, branch?"),
    ("submodules.update", "Check out the recorded commit of one submodule (path) or all, cloning missing ones, nested included; remote = the tracked branch's tip instead", "projectId, path?, remote?"),
    ("submodules.sync", "Copy the URLs from .gitmodules into the local clones of one submodule or all", "projectId, path?"),
    ("submodules.set", "Change a submodule's URL and/or tracked branch (empty branch = the remote's default)", "projectId, path, url?, branch?"),
    ("submodules.stage", "Stage the commit checked out in a submodule as its new pin", "projectId, path"),
    ("submodules.files", "Uncommitted files inside the submodule at path in the branch's checkout, and the branch checked out there (null = detached)", "projectId, branch, path"),
    ("submodules.commit", "Commit every change inside the submodule at path in the branch's checkout, then stage its new pin there. A detached submodule first gets a branch named like the project's branch", "projectId, branch, path, message"),
    ("submodules.remove", "Remove a submodule: deinit, delete its folder and clone; the removal is staged", "projectId, path"),
    ("submodules.fetch", "Fetch every initialized submodule's origin", "projectId"),
    ("worktrees.list", "Every worktree across projects with its agent (log left out: agents.list has it); cached = the list last built (null before the first), at once and without agents", "cached?"),
    ("worktrees.create", "Open a branch in a new worktree", "projectId, branch"),
    ("worktrees.setFiles", "Paths copied (files) or linked (links) from the main checkout into new worktrees of every project", "files?: string[], links?: string[]"),
    ("worktrees.remove", "Remove a worktree", "projectId, path, force?"),
    ("agents.list", "Agent sessions", ""),
    ("agents.get", "One agent session with its log", "id"),
    ("agents.wait", "Wait for an agent to finish its run or ask you something, `timeout` seconds at most (default 600, up to 3600; call again while `working`): its status, its last reply, what it asks (answered in the app) and the usage limit it waits on", "id, timeout?"),
    ("agents.start", "Start an agent on a branch (or main checkout)", "projectId, branch?, request, ticket?, provider?, model?, effort?, permission?, ultracode?, files?"),
    ("agents.message", "Send a follow-up message to an agent, queued until its turn ends while it works (at once when its turn is over and only background work goes on); files: [{ name, data (base64) | path }]", "id, text, files?"),
    ("agents.file", "A file sent to an agent, base64 (only from its attachments folder); with `at`, its `len` bytes from there (4 MiB at most) as { size (of the whole file), data }", "id, path, at?, len?"),
    ("agents.unqueue", "Take a message waiting for the agent's run to end off its queue, when it is still `text` at `index`; returns it", "id, index, text"),
    ("agents.sendNow", "Stop the agent's run and send its queued messages now (Claude Code only: other CLIs can't resume)", "id"),
    ("agents.retry", "Run the agent's last prompt again, after its run failed", "id"),
    ("agents.continue", "Continue an agent a usage limit stopped, now instead of when the limit resets (credits added, another agent picked); stop cancels its wait", "id"),
    ("agents.diff", "Diff of one file a turn of the agent changed, between the snapshots its log's files line names; `full` keeps the whole file", "id, from, to, path, full?"),
    ("agents.media", "Copies a sound or video of the agent's checkout to its attachments folder and returns the copy's path, for agents.file: with `from` and `to` as that turn left it (same snapshots as agents.diff), else as it is on disk", "id, path, from?, to?"),
    ("agents.blobs", "Old and new contents of one file a turn of the agent changed, base64 (image previews); same snapshots as agents.diff", "id, from, to, path"),
    ("agents.pause", "Pause an agent", "id"),
    ("agents.resume", "Resume an agent", "id"),
    ("agents.stop", "Stop an agent", "id"),
    ("agents.remove", "Delete an agent session", "id"),
    ("shell.open", "Terminal of a checkout (main checkout or worktree) of the project, numbered from 0: starts its shell if needed, returns recent output", "projectId, path, tab?, cols, rows"),
    ("shell.write", "Type into a checkout's terminal", "path, tab?, data"),
    ("shell.resize", "Resize a checkout's terminal", "path, tab?, cols, rows"),
    ("shell.close", "End a checkout's terminal and forget its output", "path, tab"),
    ("shell.scripts", "Commands of every project tool in a checkout of the project (package.json scripts, Cargo, Docker Compose, Make, LÖVE…) whose program is installed, each with the command line that runs it from the checkout root", "projectId, path"),
    ("ai.catalog", "AI providers, their status and settings", ""),
    ("ai.skills", "Skills and custom commands the agent CLI (provider, else the one agents use) finds for the project, with what each is typed after (/ or $)", "projectId, provider?"),
    ("ai.models", "Models an AI provider offers, each with the effort levels it takes, and which one and effort its CLI runs by default when it says so (Claude's, Copilot's, Codex's, Antigravity's and Ollama's are read from their CLI)", "id"),
    ("ai.saveProvider", "Configure an AI provider", "id, method?, model?, effort?, baseUrl?, apiKey?"),
    ("ai.setDefault", "Default AI provider, handed every task and each project's agent pick too, each task on the model and effort Gitnetix recommends there (Claude's per-task models, or the same models on a provider that lists them; agent permissions stay). Called with the current default, it resets the routing to that recommendation", "id"),
    ("ai.test", "Test an AI provider", "id"),
    ("dictation.transcribe", "Turn recorded speech into text on this computer (the first time downloads a 740 MB speech model)", "audio (base64), mime"),
    ("dictation.cancel", "Stop the transcriptions under way; they end with an error", ""),
    ("dictation.polish", "Rewrite dictated text into clear text with AI and the project's context; unchanged when turned off or no AI is set up", "text, projectId?, branch?, field?, typed?"),
    ("ai.setRoute", "Which AI handles a task", "task, provider?, model?, effort?, permission?, ultracode?"),
    ("ai.signIn", "Open the provider CLI to sign in", "id"),
    ("ai.authStatus", "Whether the provider CLI is signed in, and when that sign-in expires (Claude Code only)", "id"),
    ("templates.list", "AI templates", ""),
    ("templates.save", "Create or update a template", "template"),
    ("templates.delete", "Delete a template", "id"),
    ("templates.setDefault", "Make a template the default for its kind", "id"),
    ("templates.preview", "Run a template on real project data", "projectId, id, language"),
    ("prs.list", "Pull requests of the project, every open one then the last ones closed or merged, on origin or, once picked for a GitHub fork, on the repository it was forked from; an open one's `hint` = what the host's list says of where it stands, each part left out when it doesn't say: {checks: pass|fail|run|none, review: approve|changes|none, conflict, unresolved, blocked (as in prs.get)}; `fork` (GitHub, null unless origin is a fork or read-only to the user): {origin, parent, canPush, to} with `to` the repository picked (null: origin)", "projectId"),
    ("prs.get", "Pull request details, checks, reviews and conversations; blocked = why its host won't merge it yet, conflicts aside: behind|checks|review|threads|rules, null when it doesn't say; checksUnread = some of its checks could not be read", "projectId, number"),
    ("prs.picture", "A picture of the project's Git host that needs the sign-in (private repository, GitLab or Gitea upload, Azure DevOps attachment), as a data: URL; relative links read from the host", "projectId, url"),
    ("prs.generate", "AI title and description for a branch, from its changes against base (its base by default)", "projectId, branch, base?"),
    ("prs.create", "Push and open a PR from a branch into base (its base by default); without a title, AI writes the text or, with none set up, it comes from the commits; on GitHub, when the user can't push to origin, origin is forked to their account (or their fork reused), the branch pushed there and the PR opened on origin (`fork` true in the answer); when origin is a fork, to = owner/repo it opens on (origin or its parent)", "projectId, branch, base?, to?, draft?, title?, body?"),
    ("prs.update", "Edit PR title and description", "projectId, number, title, body"),
    ("prs.retarget", "Change the branch an open PR merges into", "projectId, number, base"),
    ("prs.merge", "Merge a PR, the way method says (merge|squash|rebase) or one the repository allows; with head (its headSha from prs.get), refused when it got commits since", "projectId, number, method?, head?"),
    ("prs.ready", "Mark a draft PR as ready for review", "projectId, number"),
    ("prs.close", "Close (abandon) a PR without merging, or reopen it; deleteBranch = also delete its branch, local and on origin, even if unmerged (undo in the answer brings it back, see undo.run)", "projectId, number, reopen?, deleteBranch? (head branch name)"),
    ("prs.review", "Submit a review", "projectId, number, vote: approve|changes|comment, body?"),
    ("prs.comment", "Comment on a PR", "projectId, number, body"),
    ("prs.editComment", "Edit the text of a comment or review summary", "projectId, commentId (node id), body"),
    ("prs.files", "Files a PR changes, from where its head left its base, read from this clone (it fetches the PR's commits from origin when missing); a renamed one has `from`, its old path", "projectId, number, base, head, baseSha, headSha (as prs.get gives them)"),
    ("prs.diff", "Diff of one file of a PR as its host draws it (3 lines of context, from where the head left the base; `full` keeps the whole file); `from` = its old path when renamed", "projectId, number, base, head, baseSha, headSha, path, from?, full?"),
    ("prs.blobs", "Old and new contents of one file of a PR, base64 (image and Markdown previews); same versions as prs.diff", "projectId, number, base, head, baseSha, headSha, path"),
    ("prs.lineComment", "Comment on lines of a PR's diff, in a new thread: `end` (and `start`, for a range: GitHub, GitLab and Azure DevOps take one) is {kind: \"+\"|\"-\"|\" \", old, new}, the line's numbers in the base and the head as its hunk counts them; `head` = the headSha the diff was drawn at; `endLen` = the end line's length", "projectId, number, path, from?, head, start?, end, endLen?, body"),
    ("prs.reply", "Reply in a review thread", "projectId, number, threadId, commentId, body"),
    ("prs.resolve", "Resolve or reopen a review thread", "projectId, threadId, resolved"),
    ("prs.react", "Add or remove a reaction", "projectId, subjectId, content, add"),
    ("prs.draftReply", "AI-drafted reply for a thread; with draft, that started reply polished instead (editing = id of the comment it rewrites)", "projectId, number, threadId, draft?, editing?"),
    ("prs.draftReview", "AI-drafted review summary", "projectId, number"),
    ("tickets.list", "Tickets from Jira, Trello, Asana, Linear and the GitHub issues of the project's repository, with their release; mine = only the user's (and the Trello cards and Asana tasks assigned to nobody), sprint = only Jira tickets in an open sprint and Linear issues in an active cycle; cycles = a Linear team has cycles turned on, errors = each tracker that could not be read {conn, message}, conn as its tickets have it", "projectId, mine?, sprint?"),
    ("tickets.get", "One ticket with its full description, by key or by the branch linked to it; null when none. By key, with its release and branch as tickets.list gives them", "projectId, key? | branch?"),
    ("tickets.setRelease", "Plan a ticket into a release", "projectId, key, release"),
    ("tickets.places", "Where a new ticket can go, from each tracker the project's Tickets screen shows: places [{source, conn, id, name, kinds: [{id, name}] it can be filed as (Jira issue types, GitHub issue types or labels, Linear and Trello labels), kindRequired (Jira)}] and errors (one per tracker that failed)", "projectId"),
    ("tickets.draft", "AI title and description (Markdown, checks as \"- [ ]\" items) for a new ticket, written with a ticket template (its id, else the default one): about request, and with branch, about the work the branch adds over its base; with title and description (an existing ticket's, from tickets.text), the new version of that ticket; in the project's language, an existing ticket in its own, unless language names another", "projectId, template?, branch?, request?, language?, title?, description?"),
    ("tickets.text", "A ticket's title and description as Markdown (Jira's converted, its pictures and files as [[Picture]] and [[Files]] lines): the oldTitle and oldBody tickets.setText takes", "projectId, key"),
    ("tickets.create", "Create a ticket in a place from tickets.places, filed as one of its kinds: Jira gets the description as rich text with its checks as acceptance criteria, Trello as checklists. With branch, it becomes the branch's ticket; with study (a ticket study's session id), that session and its checkouts are deleted after. With affectsVersion (a Jira version id), the Jira ticket gets that Affects version. Returns key, id, url", "projectId, source, conn, place, kind?, title, body, affectsVersion?, branch?, study?"),
    ("tickets.study", "Start an agent that studies the code of the projects (projectId first, then projects) in throwaway checkouts of their default branch, running them when it helps, asks what is unclear, then ends its reply with a ticket about request between [[TICKET]] and [[END]] lines; the session's study holds where it goes (source, conn, place, kind) for tickets.create. With key, title and description (an existing ticket's, from tickets.text), it writes the new version of that ticket, the request optional, and the study keeps them (oldTitle, oldBody) for tickets.setText", "projectId, request, template?, projects?, source, conn, place, kind?, language?, key?, title?, description?"),
    ("tickets.triage", "AI suggestions for unplanned tickets: those of keys, else all the project's", "projectId, keys?"),
    ("tickets.refine", "AI's update of a ticket from the work on its branch (branchProject: the project holding it, when another): title and description (Markdown; Jira's converted, its pictures and files as [[Picture]] and [[Files]] lines), what the ticket leaves for the developer filled in and what the branch does otherwise said, the rest kept; oldTitle and oldBody: the text it started from, for tickets.setText", "projectId, key, branch, branchProject?"),
    ("tickets.check", "AI's quick read of whether a branch meets its ticket's acceptance criteria, from the ticket and the branch's diff (nothing runs): summary, and criteria [{criterion, status: met | partial | missing | unclear, note}] in the ticket's order", "projectId, key, branch, branchProject?"),
    ("tickets.setText", "Set a ticket's title and description (Markdown; Jira keeps the blocks whose Markdown is unchanged as they were, pictures included), unless it changed since oldTitle and oldBody were read (tickets.refine and tickets.text give them). With study (a ticket study's session id), that session and its checkouts are deleted after", "projectId, key, title, body, oldTitle, oldBody, study?"),
    ("tickets.statuses", "Statuses a ticket can move to (Jira transitions, Trello lists, Asana sections, Linear workflow states, GitHub project board columns and closed/open)", "source, conn, id"),
    ("tickets.setStatus", "Move a ticket to one of tickets.statuses", "source, conn, id, to"),
    ("tickets.assignees", "People a ticket can be assigned to (id, name): Jira assignable users, Trello board members, Asana workspace users, Linear team members, GitHub assignable users", "source, conn, id"),
    ("tickets.setAssignee", "Assign a ticket to one of tickets.assignees, or to nobody when to is empty; on Trello and GitHub that one becomes its only member or assignee", "source, conn, id, to"),
    ("tickets.fields", "Priorities, issue types and labels a Jira or Linear ticket can be set to (Jira: priorities and types; Linear: priorities and labels), and whether its sprint or cycle, parent and original estimate can change; empty for the other trackers", "source, conn, id"),
    ("tickets.comments", "A ticket's comments, oldest first (id, author, body as Markdown, doc for Jira's ADF, createdAt, replies: a Linear thread's replies under its first comment, reactions: [{key, emoji?, count, mine, people?}] on Linear, GitHub and Trello)", "source, conn, id"),
    ("tickets.activity", "When a ticket was opened and by whom, and since when it has had its status (createdAt?, createdBy, statusAt?; empty when the tracker doesn't say)", "source, conn, id"),
    ("tickets.comment", "Post a comment on a ticket (Markdown; plain text on Asana; Jira's links become links) with files uploaded to the tracker and linked under the text (GitHub's API takes no files); with parentId (the id of a Linear thread's first comment from tickets.comments), a reply in that thread", "source, conn, id, body, parentId?, files?: [{name, data (base64) | path}]"),
    ("tickets.react", "Leave an emoji reaction on a ticket comment, or take yours back (add false): emoji is a character, or a reaction's key from tickets.comments. Linear (any emoji), GitHub (its eight) and Trello; Jira's and Asana's APIs can't", "source, conn, id, comment, emoji, add"),
    ("tickets.picture", "A picture in a ticket that needs the tracker's sign-in (a Jira attachment's name or link, a Trello attachment, a Linear upload, a private GitHub picture), as a data: URL", "source, conn, id, url"),
    ("tickets.files", "A ticket's files (id, name, size?): Jira, Trello and Asana attachments, the files uploaded in a Linear or GitHub ticket's description and comments", "source, conn, id"),
    ("tickets.file", "A ticket's file by its id from tickets.files, as a data: URL (25 MB at most)", "source, conn, id, file"),
    ("tickets.setFields", "Set a Jira or Linear ticket's priority, type or labels to ids from tickets.fields, its sprint or cycle and parent to ids from tickets.sprints and tickets.parents (\"\" clears them), or its Jira original estimate (\"2d 4h\"); labels replaces every label, a missing field stays as it is", "source, conn, id, priority?, kind?, labels?, sprint?, parent?, estimate?"),
    ("tickets.sprints", "Open sprints of a Jira ticket's project, or cycles of a Linear ticket's team that haven't ended, active first", "source, conn, id"),
    ("tickets.parents", "Open issues a Jira or Linear ticket can go under: for Jira, its project's issues one level up (epics for a story)", "source, conn, id"),
    ("jira.versions", "Versions a Jira ticket's fix version can be set to", "id (connection), key"),
    ("jira.setFixVersions", "Set a Jira ticket's fix versions to exactly these version ids; empty clears them", "id (connection), key, versions"),
    ("integrations.save", "Connect GitHub, Azure DevOps (token = personal access token, config.org), GitLab (config.url = self-managed server), Bitbucket (config.email = Atlassian account of an API token), Gitea (config.url), Jira, Trello, Asana or Linear (token = personal API key, config.teams = team keys); a GitLab, Bitbucket or Gitea token is checked with the server first; a Jira, Trello, Asana or Linear config without id adds a connection", "kind, config?, token?"),
    ("integrations.checkJira", "Sign in to a Jira connection with its saved token; the user's name, or an error", "id"),
    ("jira.projects", "The Jira projects a connection can see", "id"),
    ("jira.signInStart", "Start \"Sign in with Atlassian\": the URL to open in the browser", ""),
    ("jira.signInFinish", "Wait for the browser sign-in to finish; done = Jira connected", ""),
    ("integrations.checkTrello", "Sign in to a Trello connection with its saved token: the user's name and open boards, or an error", "id"),
    ("trello.signInStart", "Start \"Sign in with Trello\": the URL to open in the browser", ""),
    ("trello.signInFinish", "Wait for the browser sign-in to finish; done = a Trello connection added", ""),
    ("integrations.checkAsana", "Sign in to an Asana connection with its saved token: the user's name and workspaces, or an error", "id"),
    ("asana.projects", "The active projects of an Asana workspace, by default the connection's", "id, workspace?"),
    ("asana.signInStart", "Start \"Sign in with Asana\": the URL to open in the browser", ""),
    ("asana.signInFinish", "Wait for the browser sign-in to finish; done = an Asana connection added, on the account's first workspace", ""),
    ("integrations.checkLinear", "Sign in to a Linear connection with its saved API key or sign-in: the user's name, the workspace's (org) and its teams, or an error", "id"),
    ("linear.signInStart", "Start \"Sign in with Linear\": the URL to open in the browser", ""),
    ("linear.signInFinish", "Wait for the browser sign-in to finish; done = a Linear connection added, on the workspace the user picked", ""),
    ("github.repos", "Repositories of the linked GitHub account, last pushed first: { fullName, description, private, cloneUrl, sshUrl }", ""),
    ("git.saveLogin", "Save the HTTPS login git signs in to a host with (token = password or access token), in the keychain; the next fetch or push to that host uses it", "host, username, token"),
    ("github.signInStart", "Start \"Sign in with GitHub\": a code for the user to enter at verificationUri", ""),
    ("github.signInPoll", "Check whether the user entered the code; done = token stored and GitHub connected", "deviceCode"),
    ("azure.signInStart", "Start \"Sign in with Azure DevOps\": a code for the user to enter at verificationUri", ""),
    ("azure.signInPoll", "Check whether the user entered the code; done = tokens stored and Azure DevOps connected", "deviceCode"),
    ("gitlab.signInStart", "Start \"Sign in with GitLab\" on gitlab.com, or on a self-managed server (url) with the ID of an OAuth app registered there (clientId): a code for the user to enter at verificationUri", "url?, clientId?"),
    ("gitlab.signInPoll", "Check whether the user entered the code; done = tokens stored and GitLab connected", "deviceCode, url?, clientId?"),
    ("bitbucket.signInStart", "Start \"Sign in with Bitbucket\": the URL to open in the browser", ""),
    ("bitbucket.signInFinish", "Wait for the browser sign-in to finish; done = Bitbucket connected", ""),
    ("gitea.signInStart", "Start \"Sign in with Gitea\" on a server (url) with the client ID of a public OAuth app registered there (redirect URI http://127.0.0.1/callback): the URL to open in the browser", "url, clientId"),
    ("gitea.signInFinish", "Wait for the browser sign-in to finish; done = Gitea connected", ""),
    ("gitlab.repos", "Repositories of the linked GitLab account, like github.repos", ""),
    ("bitbucket.repos", "Repositories of the linked Bitbucket account, like github.repos", ""),
    ("gitea.repos", "Repositories of the linked Gitea account, like github.repos", ""),
    ("integrations.disconnect", "Disconnect an integration (kind github, azure, gitlab, bitbucket, gitea, jira, trello, asana, linear; id = which Jira, Trello, Asana or Linear connection)", "kind, id?"),
    ("notes.refs", "Tags and branches for a notes range", "projectId"),
    ("notes.range", "Commit, branch and ticket counts in a range, and its changes (merged branches and direct commits)", "projectId, from, to"),
    ("notes.generate", "AI release notes, in the project's language unless another is given; exclude lists ids of notes.range changes to leave out", "projectId, from, to, templateId?, language?, include, exclude?"),
    ("notes.changelog", "Prepend notes to CHANGELOG.md", "projectId, markdown"),
    ("changelog.update", "AI adds what a branch changes to the Unreleased section of its CHANGELOG.md and commits it on the branch", "projectId, branch"),
    ("changelog.release", "Move the Unreleased section of an open release's CHANGELOG.md into its version and commit it on the release branch; when the version already lists entries, AI merges both (highlights first), else they are added under the matching headings", "projectId, version"),
    ("changelog.latest", "Merge the Unreleased section of a branch's CHANGELOG.md into its latest version, like changelog.release, and commit it on the branch", "projectId, branch"),
    ("notes.publish", "Publish a release on the project's git host (GitHub, GitLab or Gitea)", "projectId, tag, target, name, body"),
    ("analytics.get", "Activity and release stats; with emails, only those people's commits, merges and the releases holding their commits", "projectIds (empty = all) or projectId (or \"all\"), days, emails? (empty = everyone)"),
    ("analytics.day", "Commits authored on a day, with the branch each was made on", "projectIds (empty = all) or projectId (or \"all\"), date (YYYY-MM-DD), emails? (empty = everyone)"),
    ("analytics.sprints", "Jira sprint stats per board: velocity, burndown, hours left over, completion per person, over the last `count` sprints (2 to 12, default 6); with assignees, only their tickets. Jira's answers of the last 5 minutes are used again unless fresh", "projectIds (empty = all), count?, assignees? (empty = everyone), fresh?"),
    ("analytics.weekly", "Tickets done per week and per person over the last `weeks` weeks (4 to 52, default 12), from Jira, Trello, Asana and Linear", "projectIds (empty = all), weeks?"),
    ("analytics.ask", "AI answer to a question about the ticket charts; data = the sprints or weeks on screen as JSON text, history = earlier questions and answers", "question, data, history?: [{question, answer}]"),
];

fn s(v: &Value, k: &str) -> Result<String> {
    v.get(k)
        .and_then(Value::as_str)
        .map(String::from)
        .ok_or_else(|| Error::Invalid(msg!("missing `{k}`", k)))
}

/// `cur` with the fields given in `patch` replaced.
fn overlay<T: serde::Serialize + serde::de::DeserializeOwned>(cur: &T, patch: &Value) -> Result<T> {
    let mut v = serde_json::to_value(cur)?;
    if let (Some(obj), Some(p)) = (v.as_object_mut(), patch.as_object()) {
        for (k, x) in p {
            obj.insert(k.clone(), x.clone());
        }
    }
    Ok(serde_json::from_value(v)?)
}

fn os(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(String::from)
}

/// `projectIds`, else the one `projectId`.
/// The strings of array param `key`; none when it is missing.
fn strings(v: &Value, key: &str) -> Vec<String> {
    v.get(key).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect()
}

fn project_ids(v: &Value) -> Vec<String> {
    match v.get("projectIds").and_then(Value::as_array) {
        Some(a) => a.iter().filter_map(Value::as_str).map(String::from).collect(),
        None => os(v, "projectId").into_iter().collect(),
    }
}

/// Workspace view mode; defaults to "branch".
fn mode(v: &Value) -> Result<ViewMode> {
    os(v, "mode").as_deref().unwrap_or("branch").parse()
}

/// Release kind; anything but "hotfix" is the next release.
fn release_kind(v: &Value) -> ReleaseKind {
    if os(v, "kind").as_deref() == Some("hotfix") { ReleaseKind::Hotfix } else { ReleaseKind::Next }
}

/// Version part `kind` bumps: major, minor (next) or patch (hotfix); anything else the minor.
fn bump(v: &Value) -> Bump {
    match os(v, "kind").as_deref() {
        Some("major") => Bump::Major,
        Some("patch" | "hotfix") => Bump::Patch,
        _ => Bump::Minor,
    }
}

/// String list at `k`, empty when missing.
fn list(v: &Value, k: &str) -> Result<Vec<String>> {
    Ok(serde_json::from_value(v.get(k).cloned().unwrap_or(json!([])))?)
}

/// Files sent with an agent message, empty when missing.
fn line_picks(v: &Value) -> Result<Vec<LinePick>> {
    Ok(serde_json::from_value(v.get("lines").cloned().unwrap_or(json!([])))?)
}

fn files(v: &Value) -> Result<Vec<Attachment>> {
    Ok(serde_json::from_value(v.get("files").cloned().unwrap_or(json!([])))?)
}

fn b(v: &Value, k: &str) -> bool {
    v.get(k).and_then(Value::as_bool).unwrap_or(false)
}

fn u(v: &Value, k: &str) -> Result<u64> {
    v.get(k).and_then(Value::as_u64).ok_or_else(|| Error::Invalid(msg!("missing `{k}`", k)))
}

/// A checkout's terminal number; its first one when missing.
fn tab(v: &Value) -> u32 {
    v.get("tab").and_then(Value::as_u64).unwrap_or(0) as u32
}

fn ok() -> Result<Value> {
    Ok(json!({ "ok": true }))
}

fn to<T: serde::Serialize>(t: T) -> Result<Value> {
    Ok(serde_json::to_value(t)?)
}

/// The Jira connection named by `id` ("" = the one from before there could be several).
fn jira_conn(k: &Gitnetix, p: &Value) -> Result<JiraConf> {
    let id = os(p, "id").unwrap_or_default();
    k.store.read(|c| c.integrations.jira.iter().find(|j| j.id == id).cloned()).ok_or_else(|| Error::NotConnected(msg!("Jira")))
}

fn trello_conn(k: &Gitnetix, p: &Value) -> Result<TrelloConf> {
    let id = os(p, "id").unwrap_or_default();
    k.store.read(|c| c.integrations.trello.iter().find(|t| t.id == id).cloned()).ok_or_else(|| Error::NotConnected(msg!("Trello")))
}

fn asana_conn(k: &Gitnetix, p: &Value) -> Result<AsanaConf> {
    let id = os(p, "id").unwrap_or_default();
    k.store.read(|c| c.integrations.asana.iter().find(|a| a.id == id).cloned()).ok_or_else(|| Error::NotConnected(msg!("Asana")))
}

fn linear_conn(k: &Gitnetix, p: &Value) -> Result<LinearConf> {
    let id = os(p, "id").unwrap_or_default();
    k.store.read(|c| c.integrations.linear.iter().find(|l| l.id == id).cloned()).ok_or_else(|| Error::NotConnected(msg!("Linear")))
}

/// The account's first workspace: tasks are listed per workspace, so a connection needs one until the user picks another.
fn first_workspace(me: &Value) -> Result<String> {
    me["workspaces"][0]["id"].as_str().map(String::from).ok_or_else(|| Error::Invalid(msg!("this Asana account has no workspace")))
}

/// The Atlassian sign-in is shared by every OAuth connection; drop it once none is left.
fn drop_unused_atlassian_sign_in(k: &Gitnetix) -> Result<()> {
    if !k.store.read(|c| c.integrations.jira.iter().any(|j| j.cloud_id.is_some())) {
        secrets::delete(jira_auth::KEY)?;
    }
    Ok(())
}

/// A server address as typed, without its trailing slash; None when empty.
fn server_url(v: Option<String>) -> Result<Option<String>> {
    let Some(u) = v.map(|u| u.trim().trim_end_matches('/').to_string()).filter(|u| !u.is_empty()) else { return Ok(None) };
    match reqwest::Url::parse(&u) {
        Ok(url) if matches!(url.scheme(), "https" | "http") && url.host_str().is_some() => Ok(Some(u)),
        _ => Err(Error::Invalid(msg!("{u} is not a server address, like https://git.example.com", u))),
    }
}

/// The GitLab server and OAuth app a sign-in goes to: the app given (`clientId`) on `url`, else gitlab.com and the built-in app.
fn gitlab_app(p: &Value) -> Result<(String, String)> {
    let base = server_url(os(p, "url"))?.unwrap_or_else(|| gitlab::CLOUD.into());
    let given = os(p, "clientId").map(|i| i.trim().to_string()).filter(|i| !i.is_empty());
    match given.or_else(|| (base == gitlab::CLOUD && !gitlab::CLIENT_ID.is_empty()).then(|| gitlab::CLIENT_ID.into())) {
        Some(id) => Ok((base, id)),
        None if base == gitlab::CLOUD => Err(Error::Unsupported(msg!("GitLab sign-in is not set up in this build; use a personal access token"))),
        None => Err(Error::Invalid(msg!("enter the application ID of the OAuth app registered on {base}", base))),
    }
}

/// Mark a GitLab, Bitbucket or Gitea connection signed in: the account, and the server and OAuth app (None for a pasted token) its tokens belong to.
fn host_connected(k: &Gitnetix, kind: &str, url: Option<String>, client_id: Option<String>, user: Option<String>) -> Result<()> {
    k.store.write(|c| {
        let h = c.integrations.host_mut(kind).ok_or_else(|| Error::Invalid(msg!("unknown git provider {kind}", kind)))?;
        *h = HostConf { url, client_id, connected: true, user, ..Default::default() };
        Ok(())
    })
}

/// What a profile's avatar may be: an emoji, a photo as an image data URL (kept in profiles.json, so small), or "gravatar:" and an email.
fn valid_avatar(a: &str) -> bool {
    if a.starts_with("data:image/") {
        a.len() <= 256 * 1024
    } else if let Some(email) = a.strip_prefix("gravatar:") {
        email.contains('@') && email.len() <= 254
    } else {
        a.chars().count() <= 16
    }
}

/// A profile's Git identity as sent, trimmed: none when all empty, which leaves commits to the Git config.
fn git_identity(v: &Value) -> Result<Vec<GitProfile>> {
    let mut g: GitProfile = serde_json::from_value(v.clone())?;
    g.name = g.name.trim().into();
    g.email = g.email.trim().into();
    g.signing_key = g.signing_key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
    if !g.email.is_empty() && !g.email.contains('@') {
        return Err(Error::Invalid(msg!("That email has no @")));
    }
    Ok(if g.name.is_empty() && g.email.is_empty() && !g.sign { Vec::new() } else { vec![g] })
}

/// `git config --get-regexp` lines as `{ name, email }`; the last value wins, as in Git.
fn git_user(out: &str) -> Value {
    let mut user = json!({ "name": "", "email": "" });
    for (key, v) in out.lines().filter_map(|l| l.split_once(' ')) {
        user[key.trim_start_matches("user.")] = v.trim().into();
    }
    user
}

#[test]
fn git_user_keeps_the_last_value_of_each() {
    assert_eq!(git_user("user.name Old\nuser.email jo@example.com\nuser.name Jo Doe\n"), json!({ "name": "Jo Doe", "email": "jo@example.com" }));
    assert_eq!(git_user(""), json!({ "name": "", "email": "" }));
}

#[test]
fn avatars_are_an_emoji_a_photo_or_a_gravatar_email() {
    assert!(valid_avatar("") && valid_avatar("🦊") && valid_avatar("👩‍💻"));
    assert!(valid_avatar("data:image/jpeg;base64,/9j/4AAQ"));
    assert!(!valid_avatar(&format!("data:image/png;base64,{}", "A".repeat(300 * 1024))), "too big for profiles.json");
    assert!(valid_avatar("gravatar:me@example.com") && !valid_avatar("gravatar:nobody"));
    assert!(!valid_avatar("a sentence, not an avatar"));
}

/// Where the last `app.open` asked the window to go, and when (`app.takeOpen`).
static OPEN: std::sync::Mutex<Option<(std::time::Instant, Value)>> = std::sync::Mutex::new(None);

/// The desktop app's updater, which release builds set (src-tauri): the newer release it found, or none when this is the
/// latest. With `true` it also installs it in the background and restarts on it (`app.update`); with `false` it only looks (`app.newer`).
pub type Update = Box<dyn Fn(bool) -> futures_util::future::BoxFuture<'static, std::result::Result<Option<String>, String>> + Send + Sync>;
pub static UPDATE: std::sync::OnceLock<Update> = std::sync::OnceLock::new();

/// Reads polled all the time: logged only when they fail.
const QUIET: &[&str] = &[".info", ".linkedLines", ".get", ".list", ".overview", ".files", ".diff", ".blobs", ".commits", ".counts", ".catalog", ".statuses", ".versions", ".projects", ".refs", ".range", ".preview", ".clear", ".authors", "analytics.day", "analytics.sprints", "analytics.weekly", "shell.write", "shell.resize", "shell.scripts", "ui.setView", "agents.wait", "agents.file", "agents.media", "agents.attach", "agents.detach", "app.takeOpen", "app.newer", "usage.track", "usage.stats", "github.signInPoll", "azure.signInPoll", "account.status", "account.computers", "account.signInPoll", "account.sync", "account.enterprise", "account.invitations", "account.live", "account.audit", "account.enterpriseAudit", "account.backups", "team.activity", "phones.status", "phones.pair", "gitlab.signInPoll", "github.repos", "gitlab.repos", "bitbucket.repos", "gitea.repos"];

/// Actions in flight.
static BUSY: std::sync::Mutex<usize> = std::sync::Mutex::new(0);

/// One action in flight. While any is, the file named by `GITNETIX_BUSY_FILE` exists:
/// `bun run app` (scripts/dev.mjs) waits for it to go before restarting the app on a Rust change, and Vite before reloading the page.
/// Holds that file, read once: an action that started without one was not counted, so it must not count down.
struct Busy(Option<std::ffi::OsString>);

impl Busy {
    fn enter(file: Option<std::ffi::OsString>) -> Busy {
        let busy = Busy(file);
        busy.count(true);
        busy
    }

    fn count(&self, up: bool) {
        let Some(file) = &self.0 else { return };
        let mut n = BUSY.lock().unwrap_or_else(|e| e.into_inner());
        if up {
            *n += 1;
        } else {
            *n -= 1;
        }
        if up && *n == 1 {
            let _ = std::fs::write(file, "");
        } else if *n == 0 {
            let _ = std::fs::remove_file(file);
        }
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        self.count(false);
    }
}

#[test]
fn busy_file_lives_while_any_action_runs() {
    let file = std::env::temp_dir().join(format!("gitnetix-busy-test-{}", std::process::id()));
    // Given here, not through the environment: the actions other tests run at the same time would count too.
    let a = Busy::enter(Some(file.clone().into()));
    let b = Busy::enter(Some(file.clone().into()));
    assert!(file.exists());
    drop(a);
    assert!(file.exists());
    drop(b);
    assert!(!file.exists());
}

/// `e` for the window, the phone or the companion API: its message in the interface language (`crate::i18n`). Logs keep the English.
pub fn error_body(k: &Gitnetix, e: &Error) -> ErrorBody {
    ErrorBody::new(e, &k.lang())
}

/// Run `method`, logging what it will attempt and how it ended.
pub async fn call(k: &Gitnetix, method: &str, p: Value) -> Result<Value> {
    let quiet = QUIET.iter().any(|q| method.ends_with(q));
    let _busy = (!quiet).then(|| Busy::enter(std::env::var_os("GITNETIX_BUSY_FILE")));
    if !quiet {
        crate::log::info(format!("Will attempt to {method} {}", scrub(&p, "")));
    }
    let start = std::time::Instant::now();
    k.follow_profile();
    // Boxed: `dispatch`'s future is over 1 MiB in debug builds, and inline it overflows the 2 MiB test/worker stacks.
    let out = Box::pin(dispatch(k, method, p)).await;
    let ms = start.elapsed().as_millis();
    match &out {
        Ok(_) if !quiet => crate::log::info(format!("Done {method} in {ms}ms")),
        // Not a failure: the system asks the user first, and the window reads again once they allow it (`Event::KeychainOpen`).
        Err(Error::KeychainWait) => crate::log::info(format!("{method} waits for keychain access after {ms}ms: answer the system prompt")),
        Err(e @ (Error::Refused(_) | Error::OnConflicts(_))) => crate::log::info(format!("{method} refused after {ms}ms: {e}")),
        // Not a failure either: an account or remote the user hasn't set up. The window says what to connect, and the
        // minute-by-minute pull request and ticket reads would otherwise report it as an error on every run.
        Err(e @ Error::NotConnected(_)) => crate::log::info(format!("{method} skipped after {ms}ms: {e}")),
        Err(e) => crate::log::error(format!("{method} failed after {ms}ms: {e}")),
        _ => {}
    }
    out
}

/// Params as logged: secrets hidden, long text cut.
fn scrub(v: &Value, key: &str) -> Value {
    let k = key.to_ascii_lowercase();
    if ["token", "secret", "password", "key"].iter().any(|s| k.contains(s)) {
        return json!("***");
    }
    match v {
        Value::Object(m) => Value::Object(m.iter().map(|(k, v)| (k.clone(), scrub(v, k))).collect()),
        Value::Array(a) => Value::Array(a.iter().map(|v| scrub(v, key)).collect()),
        Value::String(s) if s.chars().count() > 120 => json!(format!("{}…", s.chars().take(120).collect::<String>())),
        _ => v.clone(),
    }
}

/// `?before=<the last entry's time>` for an audit log's next page; a malformed time never reaches the server.
fn before(p: &Value) -> String {
    p["before"].as_str().filter(|t| chrono::DateTime::parse_from_rfc3339(t).is_ok()).map(|t| format!("?before={}", t.replace('+', "%2B"))).unwrap_or_default()
}

async fn dispatch(k: &Gitnetix, method: &str, p: Value) -> Result<Value> {
    let p = if p.is_null() { json!({}) } else { p };
    match method {
        "log.get" => to(crate::log::all()),
        "hooks.runs" => to(crate::hooks::runs(&s(&p, "projectId")?)),
        "log.clear" => {
            crate::log::clear();
            ok()
        }
        // Not in METHODS, and debug builds only: test scripts take pictures of a real window with it (scripts/two-apps.mjs).
        "app.screenshot" if cfg!(debug_assertions) => {
            let _ = k.events.send(crate::events::Event::Screenshot {});
            ok()
        }
        "app.open" => {
            let key = p.get("key").filter(|v| !v.is_null()).map(|v| v.as_str().map(String::from).unwrap_or_else(|| v.to_string()));
            let (project, route) = match os(&p, "agentId") {
                Some(id) => {
                    let a = k.agents.get(&id)?;
                    // The Worktrees page's rows: a linked worktree by its path, an agent in the main checkout by its id.
                    (Some(a.project_id), json!({ "name": "worktrees", "key": if a.worktree { a.cwd } else { a.id } }))
                }
                None => {
                    // A key alone is a worktree's.
                    let page = os(&p, "page").or_else(|| key.as_ref().map(|_| "worktrees".into()));
                    let route = match (page.as_deref(), key) {
                        (None, _) => Value::Null,
                        (Some("prs"), n) => json!({ "name": "prs", "number": n.and_then(|n| n.trim_start_matches('#').parse::<u64>().ok()) }),
                        (Some(page @ ("tickets" | "worktrees")), key) => json!({ "name": page, "key": key }),
                        (Some(page @ ("workspace" | "notes" | "analytics" | "submodules")), _) => json!({ "name": page }),
                        (Some(other), _) => return Err(Error::Invalid(msg!("No page {other}: workspace, worktrees, prs, tickets, notes, analytics or submodules", other))),
                    };
                    (os(&p, "projectId"), route)
                }
            };
            if let Some(id) = &project {
                k.store.project(id)?;
            }
            let mut route = route;
            if let Some(m) = route.as_object_mut() {
                m.retain(|_, v| !v.is_null());
            }
            *OPEN.lock().unwrap() = Some((std::time::Instant::now(), json!({ "projectId": project, "route": route, "branch": os(&p, "branch") })));
            let _ = k.events.send(crate::events::Event::Open {});
            ok()
        }
        // Not in METHODS: the window's page takes where `app.open` asked it to go, once, within the minute.
        "app.takeOpen" => to(OPEN.lock().unwrap().take().filter(|(at, _)| at.elapsed().as_secs() < 60).map(|(_, v)| v)),
        // Not in METHODS: a paired phone updates the desktop app it reaches, which then restarts.
        "app.update" => {
            let update = UPDATE.get().ok_or_else(|| Error::Unsupported(msg!("only the desktop app updates itself, in a release build")))?;
            to(update(true).await.map_err(Error::Other)?)
        }
        // Not in METHODS: the dots on a paired phone's Update computer buttons. Null from a computer that can't update itself.
        "app.newer" => match UPDATE.get() {
            Some(update) => to(update(false).await.map_err(Error::Other)?),
            None => to(None::<String>),
        },
        "app.info" => {
            let server = k.store.read(|c| c.server.clone());
            to(json!({
                "version": env!("CARGO_PKG_VERSION"),
                "os": std::env::consts::OS,
                "server": { "enabled": server.enabled, "port": server.port },
                "dataDir": k.dir.to_string_lossy(),
            }))
        }
        "config.get" => {
            let mut c = to(k.store.snapshot())?;
            let profiles = k.store.profiles();
            let mut list = to(&profiles.list)?;
            // Each profile's Git identity, for its avatar: that email's Gravatar, else that name's initials.
            for (v, p) in list.as_array_mut().into_iter().flatten().zip(&profiles.list) {
                let g = k.store.profile_config(&p.id).ok().and_then(|c| c.profiles.into_iter().next()).unwrap_or_default();
                v["git"] = json!({ "name": g.name, "email": g.email });
            }
            c["userProfiles"] = list;
            c["activeProfile"] = profiles.active.into();
            Ok(c)
        }
        "git.identity" => {
            let (_, out, _) = Git::new(dirs::home_dir().unwrap_or_default()).try_run(&["config", "--get-regexp", r"^user\.(name|email)$"]).await?;
            to(git_user(&out))
        }
        "userProfiles.switch" => {
            k.switch_profile(&s(&p, "id")?)?;
            ok()
        }
        "userProfiles.save" => {
            let name = s(&p, "name")?.trim().to_string();
            if name.is_empty() {
                return Err(Error::Invalid(msg!("A profile needs a name")));
            }
            let avatar = os(&p, "avatar").unwrap_or_default();
            if !valid_avatar(&avatar) {
                return Err(Error::Invalid(msg!("An avatar is an emoji, a photo or a Gravatar email")));
            }
            let hue = p.get("hue").and_then(Value::as_u64).map(|h| (h % 360) as u16);
            let git = p.get("git").map(git_identity).transpose()?;
            let prof = UserProfile { id: os(&p, "id").unwrap_or_default(), name, avatar, hue, ..Default::default() };
            if prof.id.is_empty() {
                return to(k.create_profile(prof, os(&p, "from").as_deref(), git)?);
            }
            // The other profiles' settings are on disk only, unloaded.
            if git.is_some() && prof.id != k.store.active() {
                return Err(Error::Invalid(msg!("Switch to this profile to change its Git identity")));
            }
            k.store.update_profile(prof.clone())?;
            if let Some(g) = git {
                k.store.write(|c| {
                    c.profiles = g;
                    Ok(())
                })?;
            }
            to(prof)
        }
        "userProfiles.delete" => {
            k.delete_profile(&s(&p, "id")?)?;
            ok()
        }
        "ui.set" => {
            k.store.write(|c| {
                if let Some(x) = os(&p, "language") {
                    c.ui.language = x;
                }
                if let Some(x) = os(&p, "theme") {
                    c.ui.theme = x;
                }
                if let Some(x) = os(&p, "lastProject") {
                    c.ui.last_project = Some(x);
                }
                if let Some(x) = p.get("animationsOff").and_then(Value::as_array) {
                    c.ui.animations_off = x.iter().filter_map(|v| v.as_str().map(String::from)).collect();
                }
                if let Some(x) = p.get("dictationPolish").and_then(Value::as_bool) {
                    c.ui.dictation_polish = x;
                }
                if let Some(x) = p.get("onboarding").and_then(Value::as_bool) {
                    c.ui.onboarding = x;
                }
                if let Some(x) = p.get("usageStats").and_then(Value::as_bool) {
                    c.ui.usage_stats = x;
                }
                Ok(())
            })?;
            ok()
        }
        // Not in METHODS: an agent must not make up usage events, nor read the creator's statistics.
        "usage.track" => {
            crate::usage::track(k, &s(&p, "action")?, os(&p, "view").as_deref(), os(&p, "error").as_deref());
            ok()
        }
        "usage.stats" => {
            let mut q = vec![("days", p.get("days").and_then(Value::as_u64).unwrap_or(30).to_string())];
            for k in ["tz", "id", "os", "view", "by"] {
                q.extend(os(&p, k).map(|v| (k, v)));
            }
            // Encoded by Url: a time zone like Etc/GMT+5 has a plus.
            let url = reqwest::Url::parse_with_params("http://server/v1/usage/stats", &q).expect("a fixed base");
            account::api(Method::GET, &format!("{}?{}", url.path(), url.query().unwrap_or_default()), None).await
        }
        "ui.setView" => {
            let key = s(&p, "key")?;
            let value = os(&p, "value");
            k.store.write(|c| {
                match value {
                    Some(v) => c.ui.view.insert(key, v),
                    None => c.ui.view.remove(&key),
                };
                Ok(())
            })?;
            ok()
        }
        "server.set" => {
            let cfg = k.store.write(|c| {
                if let Some(x) = p.get("enabled").and_then(Value::as_bool) {
                    c.server.enabled = x;
                }
                if let Some(x) = p.get("port").and_then(Value::as_u64) {
                    c.server.port = x as u16;
                }
                if b(&p, "regenerateToken") {
                    c.server.token = crate::store::new_token();
                }
                Ok(c.server.clone())
            })?;
            to(json!({ "server": cfg, "restartRequired": true }))
        }

        // ---- projects & profiles ----
        "projects.list" => to(k.projects().await),
        "projects.recent" => to(k.recent_projects()),
        "projects.found" => to(k.found_repos().await?),
        "projects.icon" => to(k.project_icon(&s(&p, "path")?).await?.map(|(path, data)| json!({ "path": path, "data": data }))),
        "projects.add" => {
            let paths = list(&p, "paths")?;
            to(k.add_projects(paths, b(&p, "init")).await?)
        }
        "projects.clone" => to(k.clone_project(&s(&p, "url")?, &s(&p, "path")?).await?),
        "projects.remove" => {
            k.remove_project(&s(&p, "projectId")?)?;
            ok()
        }
        "projects.setHidden" => {
            let hidden = p.get("hidden").and_then(|v| v.as_bool()).unwrap_or(true);
            k.set_project_hidden(&s(&p, "projectId")?, hidden)?;
            ok()
        }
        "projects.reorder" => {
            let ids = list(&p, "ids")?;
            k.reorder_projects(&ids)?;
            ok()
        }
        "projects.setLinked" => {
            k.set_linked(&s(&p, "projectId")?, &list(&p, "linked")?)?;
            ok()
        }
        "projects.setDescription" => {
            // One line in the agents' prompt.
            let d = os(&p, "description").unwrap_or_default().split_whitespace().collect::<Vec<_>>().join(" ");
            k.store.with_project(&s(&p, "projectId")?, |pr| {
                pr.description = d;
                Ok(())
            })?;
            ok()
        }
        "projects.describe" => to(json!({ "text": k.describe_project(&s(&p, "projectId")?).await? })),
        "projects.setGenLang" => {
            k.store.with_project(&s(&p, "projectId")?, |pr| {
                pr.gen_lang.picked = true;
                if let Some(x) = os(&p, "commit") {
                    pr.gen_lang.commit = x;
                }
                if let Some(x) = os(&p, "pr") {
                    pr.gen_lang.pr = x;
                }
                if let Some(x) = os(&p, "release") {
                    pr.gen_lang.release = x;
                }
                if let Some(x) = os(&p, "ticket") {
                    pr.gen_lang.ticket = x;
                }
                Ok(())
            })?;
            ok()
        }
        "projects.language" => {
            let (language, suggested) = k.project_language(&s(&p, "projectId")?, &s(&p, "kind")?).await?;
            to(json!({ "language": language, "suggested": suggested }))
        }
        "projects.setPrefs" => {
            k.store.with_project(&s(&p, "projectId")?, |pr| {
                if let Some(l) = p.get("genLang") {
                    pr.gen_lang = overlay(&pr.gen_lang, l)?;
                    pr.gen_lang.picked = true;
                }
                if let Some(t) = p.get("genTemplate") {
                    pr.gen_template = overlay(&pr.gen_template, t)?;
                }
                if let Some(m) = p.get("merge") {
                    pr.merge = overlay(&pr.merge, m)?;
                }
                if let Some(c) = p.get("commit") {
                    pr.commit = overlay(&pr.commit, c)?;
                }
                if let Some(d) = p.get("dialogs") {
                    pr.dialogs = overlay(&pr.dialogs, d)?;
                }
                if let Some(f) = p.get("worktreeFiles") {
                    pr.worktree_files = worktree_files(f)?;
                }
                if let Some(f) = p.get("worktreeLinks") {
                    pr.worktree_links = worktree_files(f)?;
                }
                if let Some(t) = p.get("branchTypes") {
                    pr.branch_types = branch_types(overlay(&pr.branch_types, t)?)?;
                }
                if let Some(r) = p.get("prRepo") {
                    pr.pr_repo = serde_json::from_value(r.clone())?;
                }
                if let Some(a) = p.get("agent") {
                    pr.agent = serde_json::from_value(a.clone())?;
                }
                if let Some(on) = p.get("autoRebase") {
                    pr.auto_rebase = serde_json::from_value(on.clone())?;
                }
                if let Some(h) = p.get("hooks") {
                    pr.hooks = serde_json::from_value(h.clone())?;
                }
                Ok(())
            })?;
            if p.get("autoRebase").is_some() {
                k.auto_rebase_set(&s(&p, "projectId")?, os(&p, "agentId").as_deref()).await;
            }
            ok()
        }
        "worktrees.setFiles" => {
            let files = p.get("files").map(worktree_files).transpose()?;
            let links = p.get("links").map(worktree_files).transpose()?;
            k.store.write(|c| {
                if let Some(f) = files {
                    c.worktree_files = f;
                }
                if let Some(l) = links {
                    c.worktree_links = l;
                }
                Ok(())
            })?;
            ok()
        }

        // ---- workspace ----
        "workspace.overview" => to(k.overview(&s(&p, "projectId")?, b(&p, "quick")).await?),
        "workspace.files" => match os(&p, "commit") {
            Some(sha) => to(k.commit_files(&s(&p, "projectId")?, &sha).await?),
            None => to(k.files(&s(&p, "projectId")?, &s(&p, "branch")?, mode(&p)?).await?),
        },
        "workspace.diff" => match os(&p, "commit") {
            Some(sha) => to(k.commit_diff(&s(&p, "projectId")?, &sha, &s(&p, "path")?, b(&p, "full"), os(&p, "from").as_deref()).await?),
            None => to(k.diff(&s(&p, "projectId")?, &s(&p, "branch")?, mode(&p)?, &s(&p, "path")?, p.get("staged").and_then(Value::as_bool), b(&p, "full")).await?),
        },
        "workspace.permalink" => {
            let line = |k: &str| p.get(k).and_then(Value::as_u64).map(|n| n as u32);
            let lines = line("start").map(|a| (a, line("end").unwrap_or(a)));
            to(k.permalink(&s(&p, "projectId")?, &os(&p, "branch").unwrap_or_default(), &s(&p, "path")?, lines).await?)
        }
        "workspace.linkedLines" => to(k.linked_lines(&s(&p, "projectId")?, &s(&p, "url")?).await?),
        "workspace.blobs" => match os(&p, "commit") {
            Some(sha) => to(k.commit_blobs(&s(&p, "projectId")?, &sha, &s(&p, "path")?).await?),
            None => to(k.blobs(&s(&p, "projectId")?, &s(&p, "branch")?, mode(&p)?, &s(&p, "path")?, p.get("staged").and_then(Value::as_bool)).await?),
        },
        "workspace.commits" => to(k.commits(&s(&p, "projectId")?, &s(&p, "branch")?, p.get("limit").and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok()), b(&p, "unreleased"), os(&p, "base").as_deref()).await?),
        "workspace.blame" => to(k.blame(&s(&p, "projectId")?, &s(&p, "branch")?, mode(&p)?, &s(&p, "path")?, os(&p, "commit").as_deref(), p.get("staged").and_then(Value::as_bool), b(&p, "old")).await?),
        "project.authors" => to(k.authors(&s(&p, "projectId")?).await?),
        "workspace.fileHistory" => to(k.file_history(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "path")?, p.get("limit").and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok())).await?),
        "commits.revert" => {
            let (sha, conflicts) = k.revert_commit(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "sha")?, b(&p, "byHand")).await?;
            to(json!({ "sha": sha, "conflicts": conflicts }))
        }
        "commits.cherryPick" => {
            let (sha, conflicts) = k.cherry_pick(&s(&p, "projectId")?, &s(&p, "onto")?, &s(&p, "sha")?, b(&p, "byHand")).await?;
            to(json!({ "sha": sha, "conflicts": conflicts }))
        }
        "commits.reset" => to(json!({ "undo": k.reset_branch(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "sha")?, &s(&p, "mode")?, b(&p, "shipped")).await? })),
        "commits.amend" => to(k.amend_commit(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "sha")?, &s(&p, "message")?, b(&p, "staged")).await?),
        "commits.tag" => {
            k.tag_commit(&s(&p, "projectId")?, &s(&p, "sha")?, &s(&p, "name")?, os(&p, "message").as_deref()).await?;
            ok()
        }
        "workspace.switch" => to(json!({ "conflicts": k.switch_branch(&s(&p, "projectId")?, &s(&p, "branch")?, b(&p, "abort"), os(&p, "wip").as_deref()).await? })),
        "workspace.commitMessage" => to(json!({ "message": k.generate_commit_message(&s(&p, "projectId")?, &s(&p, "branch")?).await? })),
        "workspace.prepareCommitMessage" => {
            k.prepare_commit_message(&s(&p, "projectId")?, &s(&p, "branch")?).await?;
            ok()
        }
        "workspace.stage" => {
            k.stage(&s(&p, "projectId")?, &s(&p, "branch")?, &list(&p, "paths")?).await?;
            ok()
        }
        "workspace.unstage" => {
            k.unstage(&s(&p, "projectId")?, &s(&p, "branch")?, &list(&p, "paths")?).await?;
            ok()
        }
        "workspace.stageLines" | "workspace.unstageLines" => {
            k.stage_lines(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "path")?, &line_picks(&p)?, method == "workspace.unstageLines").await?;
            ok()
        }
        "workspace.discardLines" => {
            k.discard_lines(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "path")?, &line_picks(&p)?).await?;
            ok()
        }
        "workspace.discard" => {
            k.discard(&s(&p, "projectId")?, &s(&p, "branch")?, b(&p, "staged"), &list(&p, "paths")?).await?;
            ok()
        }
        "workspace.ignore" => {
            k.ignore(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "path")?, b(&p, "dir")).await?;
            ok()
        }
        "workspace.firstBranch" => to(k.first_branch(&s(&p, "projectId")?, &s(&p, "name")?, b(&p, "files")).await?),
        "workspace.commit" => to(k.commit(&s(&p, "projectId")?, &s(&p, "branch")?, os(&p, "message"), b(&p, "all")).await?),
        "workspace.push" => to(json!({ "output": k.push(&s(&p, "projectId")?, &s(&p, "branch")?, b(&p, "force")).await? })),
        "workspace.pushToFork" => to(json!({ "fork": k.push_via_fork(&s(&p, "projectId")?, &s(&p, "branch")?).await? })),
        "workspace.rebase" => to(k.rebase(&s(&p, "projectId")?, &s(&p, "branch")?, os(&p, "onto").as_deref(), b(&p, "target"), b(&p, "resolve")).await?),
        "workspace.rebaseContinue" => to(k.rebase_continue(&s(&p, "projectId")?, &s(&p, "branch")?).await?),
        "workspace.rebaseRuns" => to(k.rebase_runs()),
        "workspace.abort" => {
            k.abort_in_progress(&s(&p, "projectId")?, &s(&p, "branch")?).await?;
            ok()
        }

        // ---- conflicts ----
        "conflicts.list" => to(k.conflicts(&s(&p, "projectId")?, &s(&p, "branch")?).await?),
        "conflicts.get" => to(k.conflict_file(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "path")?).await?),
        "conflicts.resolve" => {
            let take = match s(&p, "take")?.as_str() {
                "current" => Take::Lines(Keep::Current),
                "incoming" => Take::Lines(Keep::Incoming),
                "both" => Take::Lines(Keep::Both),
                "text" => Take::Text(p["text"].as_str().ok_or_else(|| Error::Invalid(msg!("missing `{k}`", k = "text")))?.into()),
                "keep" => Take::Keep,
                "delete" => Take::Delete,
                "asIs" => Take::AsIs,
                other => return Err(Error::Invalid(msg!("unknown choice {other}", other))),
            };
            let block = p.get("block").and_then(Value::as_u64).map(|n| n as usize);
            to(json!({ "done": k.resolve_conflict(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "path")?, &s(&p, "hash")?, block, take).await? }))
        }
        "conflicts.restore" => {
            k.restore_conflict(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "path")?).await?;
            ok()
        }
        "conflicts.continue" => to(k.continue_by_hand(&s(&p, "projectId")?, &s(&p, "branch")?).await?),

        // ---- releases & items ----
        "releases.create" => {
            to(k.create_release(&s(&p, "projectId")?, &s(&p, "version")?, release_kind(&p), os(&p, "from")).await?)
        }
        "releases.suggestVersion" => to(json!({ "version": k.suggest_version(&s(&p, "projectId")?, bump(&p)).await? })),
        "releases.ship" => to(json!({ "tag": k.ship_release(&s(&p, "projectId")?, &s(&p, "version")?, b(&p, "push")).await? })),
        "releases.delete" => {
            k.delete_release(&s(&p, "projectId")?, &s(&p, "version")?)?;
            ok()
        }
        "releases.commits" => to(k.release_commits(&s(&p, "projectId")?, &s(&p, "tag")?, p.get("limit").and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok())).await?),
        "releases.counts" => to(k.release_counts(&s(&p, "projectId")?, &strings(&p, "tags")).await?),
        "map.commits" => {
            let lists: Vec<crate::app::MapList> = serde_json::from_value(p.get("branches").cloned().unwrap_or(json!([])))?;
            to(k.map_commits(&s(&p, "projectId")?, &lists, &strings(&p, "tags")).await?)
        }
        "map.commitBranches" => {
            let lists: Vec<crate::app::MapList> = serde_json::from_value(p.get("branches").cloned().unwrap_or(json!([])))?;
            to(k.map_commit_branches(&s(&p, "projectId")?, &s(&p, "sha")?, &lists).await?)
        }
        "items.suggestName" => {
            let (name, ai) = k
                .suggest_branch_name(&s(&p, "projectId")?, os(&p, "kind").as_deref(), &s(&p, "description")?, os(&p, "ticket").as_deref())
                .await?;
            to(json!({ "name": name, "ai": ai }))
        }
        "items.create" => {
            let req: NewItem = serde_json::from_value(p.clone())?;
            to(k.create_item(&s(&p, "projectId")?, req).await?)
        }
        "items.attach" => {
            k.attach_branch(&s(&p, "projectId")?, &s(&p, "branch")?, os(&p, "release"), &os(&p, "kind").unwrap_or_default())?;
            ok()
        }
        "items.remove" => {
            k.remove_item(&s(&p, "projectId")?, &s(&p, "branch")?, b(&p, "deleteBranch")).await?;
            ok()
        }
        "branches.stash" => {
            k.stash_branch(&s(&p, "projectId")?, &s(&p, "branch")?).await?;
            ok()
        }
        "stashes.list" => to(k.stashes(&s(&p, "projectId")?).await?),
        "stashes.files" => to(k.stash_files(&s(&p, "projectId")?, &s(&p, "sha")?).await?),
        "stashes.blobs" => to(k.stash_blobs(&s(&p, "projectId")?, &s(&p, "sha")?, &s(&p, "path")?).await?),
        "stashes.diff" => to(k.stash_diff(&s(&p, "projectId")?, &s(&p, "sha")?, &s(&p, "path")?, b(&p, "full")).await?),
        "stashes.apply" => to(k.apply_stash(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "sha")?, b(&p, "pop")).await?),
        "stashes.drop" => {
            k.drop_stash(&s(&p, "projectId")?, &s(&p, "sha")?).await?;
            ok()
        }
        "branches.pull" => {
            let (output, conflicts) = k.pull_branch(&s(&p, "projectId")?, &s(&p, "branch")?, os(&p, "wip").as_deref(), b(&p, "byHand")).await?;
            to(json!({ "output": output, "conflicts": conflicts }))
        }
        "branches.tag" => {
            k.tag_branch(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "name")?, os(&p, "message").as_deref()).await?;
            ok()
        }
        "branches.publish" => {
            to(k.publish_branch(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "version")?, p.get("v").and_then(Value::as_bool), os(&p, "tag").as_deref(), b(&p, "aiChangelog"), &os(&p, "aiRequest").unwrap_or_default()).await?)
        }
        "tags.checkout" => {
            k.checkout_tag(&s(&p, "projectId")?, &s(&p, "name")?).await?;
            ok()
        }
        "tags.delete" => {
            k.delete_tag(&s(&p, "projectId")?, &s(&p, "name")?).await?;
            ok()
        }
        "branches.reset" => {
            let (conflicts, undo) = k.reset_to_upstream(&s(&p, "projectId")?, &s(&p, "branch")?, b(&p, "safe")).await?;
            to(json!({ "conflicts": conflicts, "undo": undo }))
        }
        "branches.merge" => {
            let opts = MergeOptions { squash: b(&p, "squash"), squash_ai: b(&p, "squashAi"), rebase: b(&p, "rebase"), delete_after: b(&p, "deleteBranch"), push: b(&p, "push"), stay: b(&p, "stay") };
            to(k.merge_branch(&s(&p, "projectId")?, &s(&p, "branch")?, os(&p, "into").as_deref(), opts).await?)
        }
        "branches.sync" => to(k.sync_branch(&s(&p, "projectId")?, &s(&p, "branch")?, b(&p, "byHand")).await?),
        "branches.setParent" => {
            k.set_parent(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "parent")?)?;
            ok()
        }
        "branches.fetch" => {
            k.fetch(&s(&p, "projectId")?).await?;
            ok()
        }
        "branches.autoFetch" => to(k.auto_fetch(&s(&p, "projectId")?, b(&p, "back")).await?),
        "branches.cleanup" => {
            let branches = list(&p, "branches")?;
            to(k.cleanup_branches(&s(&p, "projectId")?, &branches, b(&p, "force"), b(&p, "remote")).await?)
        }
        "branches.rename" => to(k.rename_branch(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "name")?, b(&p, "remote")).await?),
        "branches.delete" => to(json!({ "undo": k.delete_branch(&s(&p, "projectId")?, &s(&p, "branch")?, b(&p, "force"), b(&p, "remote")).await? })),
        "undo.list" => to(k.undoables(&s(&p, "projectId")?).await?),
        "undo.run" => to(k.undo(&s(&p, "projectId")?, &s(&p, "id")?).await?),

        // ---- submodules ----
        "submodules.list" => to(k.submodules(&s(&p, "projectId")?).await?),
        "submodules.add" => to(json!({ "output": k.add_submodule(&s(&p, "projectId")?, &s(&p, "url")?, os(&p, "path").as_deref(), os(&p, "branch").as_deref()).await? })),
        "submodules.update" => to(json!({ "output": k.update_submodules(&s(&p, "projectId")?, os(&p, "path").as_deref(), b(&p, "remote")).await? })),
        "submodules.sync" => to(json!({ "output": k.sync_submodules(&s(&p, "projectId")?, os(&p, "path").as_deref()).await? })),
        "submodules.set" => {
            k.set_submodule(&s(&p, "projectId")?, &s(&p, "path")?, os(&p, "url").as_deref(), os(&p, "branch").as_deref()).await?;
            ok()
        }
        "submodules.stage" => {
            k.stage_submodule(&s(&p, "projectId")?, &s(&p, "path")?).await?;
            ok()
        }
        "submodules.files" => {
            let (branch, files) = k.submodule_files(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "path")?).await?;
            to(json!({ "branch": branch, "files": files }))
        }
        "submodules.commit" => {
            let (sha, branch) = k.commit_submodule(&s(&p, "projectId")?, &s(&p, "branch")?, &s(&p, "path")?, &s(&p, "message")?).await?;
            to(json!({ "sha": sha, "branch": branch }))
        }
        "submodules.remove" => {
            k.remove_submodule(&s(&p, "projectId")?, &s(&p, "path")?).await?;
            ok()
        }
        "submodules.fetch" => to(k.fetch_submodules(&s(&p, "projectId")?).await?),

        // ---- worktrees & agents ----
        "worktrees.list" if b(&p, "cached") => to(k.saved_worktrees()),
        "worktrees.list" => to(k.worktrees().await?),
        "worktrees.create" => to(json!({ "path": k.create_worktree(&s(&p, "projectId")?, &s(&p, "branch")?).await? })),
        "worktrees.remove" => {
            k.remove_worktree(&s(&p, "projectId")?, &s(&p, "path")?, b(&p, "force")).await?;
            ok()
        }
        "agents.list" => to(k.agents.list()),
        "agents.get" => to(k.agents.get(&s(&p, "id")?)?),
        "agents.wait" => {
            let id = s(&p, "id")?;
            let until = std::time::Instant::now() + std::time::Duration::from_secs(p["timeout"].as_u64().unwrap_or(600).min(3600));
            loop {
                let a = k.agents.get(&id)?;
                let working = matches!(a.status, AgentStatus::Running | AgentStatus::Paused) && a.asks.is_empty();
                if !working || std::time::Instant::now() >= until {
                    // Its own last words, not a subagent's.
                    let reply = a.lines.iter().rev().find(|l| l.kind == "ai" && l.agent.is_none()).map(|l| l.text.trim_start_matches("✦ "));
                    return to(json!({ "status": a.status, "working": working, "reply": reply, "asks": a.asks, "limit": a.limit, "branch": a.branch, "cwd": a.cwd }));
                }
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            }
        }
        // Not in METHODS: the Gitnetix MCP server says with these that the Claude Code session it serves runs in a terminal.
        "agents.attach" => {
            let since = p["since"].as_i64().unwrap_or_default();
            to(k.attach_terminal(&os(&p, "cli").unwrap_or_else(|| "claude".into()), &s(&p, "cwd")?, &s(&p, "session")?, &s(&p, "dir")?, since).await?)
        }
        "agents.detach" => {
            k.agents.detach_terminal(&s(&p, "session")?);
            ok()
        }
        "agents.start" => {
            let pick = Route { provider: os(&p, "provider"), model: os(&p, "model"), effort: os(&p, "effort"), permission: os(&p, "permission"), ultracode: p.get("ultracode").and_then(Value::as_bool), ..Default::default() };
            to(k.start_agent_on(&s(&p, "projectId")?, os(&p, "branch"), &s(&p, "request")?, os(&p, "ticket"), pick, &files(&p)?).await?)
        }
        "agents.configure" => {
            let pick = Route { provider: os(&p, "provider"), model: os(&p, "model"), effort: os(&p, "effort"), permission: os(&p, "permission"), ultracode: p.get("ultracode").and_then(Value::as_bool), ..Default::default() };
            to(k.agent_configure(&s(&p, "id")?, pick)?)
        }
        "agents.message" => {
            k.agent_message(&s(&p, "id")?, &s(&p, "text")?, &files(&p)?).await?;
            ok()
        }
        "agents.file" => match p.get("at").and_then(Value::as_u64) {
            Some(at) => to(k.agent_file_piece(&s(&p, "id")?, &s(&p, "path")?, at, u(&p, "len")?).await?),
            None => to(k.agent_file(&s(&p, "id")?, &s(&p, "path")?).await?),
        },
        "agents.unqueue" => to(k.agents.unqueue(&s(&p, "id")?, u(&p, "index")? as usize, &s(&p, "text")?)?),
        "agents.sendNow" => {
            k.agents.send_now(&s(&p, "id")?)?;
            ok()
        }
        "agents.retry" => {
            k.agent_retry(&s(&p, "id")?).await?;
            ok()
        }
        "agents.continue" => {
            k.agent_continue(&s(&p, "id")?).await?;
            ok()
        }
        "agents.diff" => to(k.agent_diff(&s(&p, "id")?, &s(&p, "from")?, &s(&p, "to")?, &s(&p, "path")?, b(&p, "full")).await?),
        "agents.media" => {
            let (from, to_) = (os(&p, "from"), os(&p, "to"));
            to(k.agent_media(&s(&p, "id")?, &s(&p, "path")?, from.as_deref().zip(to_.as_deref())).await?)
        }
        "agents.blobs" => to(k.agent_blobs(&s(&p, "id")?, &s(&p, "from")?, &s(&p, "to")?, &s(&p, "path")?).await?),
        "agents.pause" => {
            k.agents.pause(&s(&p, "id")?)?;
            ok()
        }
        "agents.resume" => {
            k.agents.resume(&s(&p, "id")?)?;
            ok()
        }
        "agents.stop" => {
            k.agents.stop(&s(&p, "id")?)?;
            ok()
        }
        // Not in METHODS: an agent must not allow its own actions through the MCP bridge.
        "agents.answer" => {
            k.agents.answer(&s(&p, "id")?, &s(&p, "ask")?, b(&p, "allow"), &p["reply"])?;
            ok()
        }
        // Not in METHODS: signing in to a service is yours to do, not an agent's.
        "agents.signIn" => to(k.agents.sign_in(&s(&p, "id")?, &s(&p, "server")?).await?),
        // Not in METHODS either: one agent must not stop another's work through the MCP bridge.
        "agents.stopTask" => {
            k.agents.stop_task(&s(&p, "id")?, &s(&p, "task")?)?;
            ok()
        }
        // Not in METHODS: it reads what another agent's commands printed.
        "agents.taskOutput" => to(k.agents.task_output(&s(&p, "id")?, &s(&p, "task")?)?),
        "agents.remove" => {
            k.remove_agent(&s(&p, "id")?).await?;
            ok()
        }
        "shell.open" => to(k.shell_open(&s(&p, "projectId")?, &s(&p, "path")?, tab(&p), u(&p, "cols")? as u16, u(&p, "rows")? as u16).await?),
        "shell.write" => {
            k.shells.write(&s(&p, "path")?, tab(&p), &s(&p, "data")?).await?;
            ok()
        }
        "shell.resize" => {
            k.shells.resize(&s(&p, "path")?, tab(&p), u(&p, "cols")? as u16, u(&p, "rows")? as u16)?;
            ok()
        }
        "shell.close" => {
            k.shells.remove(&s(&p, "path")?, Some(u(&p, "tab")? as u32));
            ok()
        }
        "shell.scripts" => to(k.shell_scripts(&s(&p, "projectId")?, &s(&p, "path")?).await?),

        // ---- AI setup ----
        "ai.catalog" => {
            // CLIs found only on the login shell's PATH show as found from the first launch on.
            crate::project_commands::login_dirs().await;
            let cfg = k.store.read(|c| c.ai.clone());
            let list: Vec<Value> = ai::catalog()
                .into_iter()
                .map(|info| {
                    let st = ai::status(&cfg, info.id).ok();
                    json!({ "info": info, "status": st, "conf": cfg.providers.get(info.id) })
                })
                .collect();
            to(json!({ "providers": list, "defaultProvider": cfg.default_provider, "routing": cfg.routing }))
        }
        "ai.models" => to(ai::models(&s(&p, "id")?).await?),
        "ai.skills" => {
            let cfg = k.store.read(|c| c.ai.clone());
            let provider = os(&p, "provider").or_else(|| cfg.routing.get("agent").and_then(|r| r.provider.clone())).unwrap_or(cfg.default_provider);
            let path = k.store.project(&s(&p, "projectId")?)?.path;
            to(json!({ "prefix": crate::skills::prefix(&provider), "skills": crate::skills::list(&provider, Path::new(&path)) }))
        }
        "ai.saveProvider" => {
            let id = s(&p, "id")?;
            let info = ai::provider_info(&id)?;
            let key = os(&p, "apiKey").filter(|k| !k.is_empty());
            if let (None, Some(url)) = (&key, os(&p, "baseUrl")) {
                // A saved key belongs to the server it was saved for: a new base URL needs its own.
                let saved = k.store.read(|c| c.ai.providers.get(&id).and_then(|c| c.base_url.clone()));
                if saved.filter(|u| !u.is_empty()) != Some(url).filter(|u| !u.is_empty()) && secrets::get(&secrets::ai_key(&id))?.is_some() {
                    return Err(Error::Invalid(msg!("Paste the API key for this base URL: the saved one is for the previous server.")));
                }
            }
            if let Some(key) = &key {
                secrets::set(&secrets::ai_key(&id), key)?;
            }
            k.store.write(|c| {
                let conf = c.ai.providers.entry(id.clone()).or_default();
                if let Some(m) = os(&p, "method") {
                    let m = if m == "api" { ConnectMethod::Api } else { ConnectMethod::Cli };
                    if !info.methods.contains(&if m == ConnectMethod::Api { "api" } else { "cli" }) {
                        return Err(Error::Invalid(msg!("{name} cannot connect that way", name = info.name)));
                    }
                    if conf.method != m {
                        conf.connected = false;
                    }
                    conf.method = m;
                }
                if let Some(x) = os(&p, "model") {
                    conf.model = x;
                }
                if let Some(x) = os(&p, "effort") {
                    conf.effort = x;
                }
                if let Some(x) = os(&p, "baseUrl") {
                    conf.base_url = Some(x);
                }
                if conf.effort.is_empty() {
                    conf.effort = "medium".into();
                }
                Ok(())
            })?;
            ok()
        }
        "ai.setDefault" => {
            let id = s(&p, "id")?;
            ai::provider_info(&id)?;
            // Another provider's list tells which of Claude's recommended models it has (Copilot's).
            let models = if id == "claude" { vec![] } else { ai::models(&id).await.unwrap_or_default() };
            k.store.write(|c| {
                c.ai.providers.entry(id.clone()).or_default();
                // Every task on what Gitnetix recommends for the default AI. The agent's permissions and ultracode stay.
                let mut routing = ai::recommended(&id, &models);
                for (task, old) in &c.ai.routing {
                    if old.permission.is_some() || old.ultracode.is_some() {
                        let r = routing.entry(task.clone()).or_default();
                        r.permission = old.permission.clone();
                        r.ultracode = old.ultracode;
                    }
                }
                c.ai.routing = routing;
                c.reset_agent_picks();
                c.ai.default_provider = id;
                Ok(())
            })?;
            ok()
        }
        "ai.test" => k.ai_test(&s(&p, "id")?).await,
        "dictation.transcribe" => {
            use base64::Engine;
            let audio = base64::engine::general_purpose::STANDARD.decode(s(&p, "audio")?).map_err(|e| Error::Invalid(msg!("audio: {e}", e)))?;
            let events = k.events.clone();
            let progress = move |done, total| {
                let _ = events.send(crate::events::Event::DictationModel { done, total });
            };
            let audio = crate::dictation::Audio::Recorded { bytes: audio, mime: os(&p, "mime").unwrap_or_default() };
            let text = k.dictate(audio, progress).await?;
            to(json!({ "text": text }))
        }
        "dictation.cancel" => {
            k.dictation.cancel();
            ok()
        }
        "dictation.polish" => {
            let text = k.polish_dictation(&s(&p, "text")?, os(&p, "projectId").as_deref(), os(&p, "branch").as_deref(), &os(&p, "field").unwrap_or_default(), &os(&p, "typed").unwrap_or_default()).await?;
            to(json!({ "text": text }))
        }
        "ai.setRoute" => {
            let task = s(&p, "task")?;
            let route = Route { provider: os(&p, "provider").filter(|x| !x.is_empty()), model: os(&p, "model"), effort: os(&p, "effort"), permission: os(&p, "permission").filter(|x| !x.is_empty()), ultracode: b(&p, "ultracode").then_some(true), ..Default::default() };
            k.store.write(|c| {
                if route.provider.is_none() && route.model.is_none() && route.effort.is_none() && route.permission.is_none() && route.ultracode.is_none() {
                    c.ai.routing.remove(&task);
                } else {
                    // What a newer version keeps on this route stays.
                    let newer = c.ai.routing.get(&task).map(|r| r.newer.clone()).unwrap_or_default();
                    c.ai.routing.insert(task, Route { newer, ..route });
                }
                Ok(())
            })?;
            ok()
        }
        "ai.authStatus" => to(ai::auth_status(&s(&p, "id")?).await?),
        "ai.signIn" => {
            let id = s(&p, "id")?;
            let (_, path) = ai::cli_path(&id)?;
            // Claude Code signs in right away with `auth login`; the other CLIs ask on their first run.
            let path = path.to_string_lossy();
            let words: &[&str] = if id == "claude" { &[&path, "auth", "login"] } else { &[&path] };
            open_terminal(words)?;
            ok()
        }

        // ---- templates ----
        "templates.list" => {
            let lang = k.lang();
            let kinds: Vec<Value> = templates::kinds()
                .into_iter()
                .map(|(id, label)| json!({ "id": id, "label": label.shown(&lang), "globals": id != templates::GLOBAL && !templates::NO_GLOBALS.contains(&id), "variables": templates::variables(id).into_iter().map(|(n, h)| json!({"name": n, "hint": h.shown(&lang)})).collect::<Vec<_>>() }))
                .collect();
            // What enterprises share, shown apart: their templates come first on the projects of their lists.
            let team: Vec<Value> = k.store.read(|c| {
                c.account.team_templates.values().map(|t| json!({ "by": t.by, "projects": c.projects.iter().filter(|p| t.projects.contains(&p.id)).map(|p| &p.name).collect::<Vec<_>>(), "projectIds": t.projects, "templates": t.templates })).collect()
            });
            to(json!({ "templates": k.store.read(|c| c.templates.clone()), "kinds": kinds, "team": team }))
        }
        "templates.save" => {
            let mut t: Template = serde_json::from_value(p.get("template").cloned().unwrap_or_default())?;
            if t.name.trim().is_empty() {
                return Err(Error::Invalid(msg!("Name is required")));
            }
            if t.id.is_empty() {
                t.id = new_id();
            }
            let saved = t.clone();
            k.store.write(|c| {
                match c.templates.iter_mut().find(|x| x.id == t.id) {
                    Some(x) => *x = t,
                    None => c.templates.push(t),
                }
                Ok(())
            })?;
            to(saved)
        }
        "templates.delete" => {
            let id = s(&p, "id")?;
            k.store.write(|c| {
                c.templates.retain(|t| t.id != id);
                Ok(())
            })?;
            ok()
        }
        "templates.setDefault" => {
            let id = s(&p, "id")?;
            k.store.write(|c| {
                let kind = c.templates.iter().find(|t| t.id == id).map(|t| t.kind.clone()).ok_or_else(|| Error::NotFound(msg!("template")))?;
                for t in c.templates.iter_mut().filter(|t| t.kind == kind) {
                    t.is_default = t.id == id;
                }
                Ok(())
            })?;
            ok()
        }
        "templates.preview" => {
            let (output, source) = k.template_preview(&s(&p, "projectId")?, &s(&p, "id")?, &os(&p, "language").unwrap_or_else(|| "en".into())).await?;
            to(json!({ "output": output, "source": source }))
        }

        // ---- pull requests ----
        "prs.list" => {
            let pid = s(&p, "projectId")?;
            let gh = k.prs_host(&pid).await?;
            let (items, fork) = tokio::join!(gh.list(), k.pr_fork(&pid));
            to(json!({ "provider": gh.provider(), "repo": gh.repo(), "items": items?, "fork": fork }))
        }
        "prs.get" => {
            let gh = k.prs_host(&s(&p, "projectId")?).await?;
            to(gh.detail(u(&p, "number")?).await?)
        }
        "prs.picture" => to(k.prs_host(&s(&p, "projectId")?).await?.picture(&s(&p, "url")?).await?),
        "prs.generate" => {
            let (title, body) = k.generate_pr(&s(&p, "projectId")?, &s(&p, "branch")?, os(&p, "base").as_deref()).await?;
            to(json!({ "title": title, "body": body }))
        }
        "prs.create" => to(k.create_pr(&s(&p, "projectId")?, &s(&p, "branch")?, os(&p, "base"), os(&p, "to"), b(&p, "draft"), os(&p, "title"), os(&p, "body")).await?),
        "prs.retarget" => {
            let gh = k.prs_host(&s(&p, "projectId")?).await?;
            gh.set_base(u(&p, "number")?, &s(&p, "base")?).await?;
            ok()
        }
        "prs.update" => {
            let gh = k.prs_host(&s(&p, "projectId")?).await?;
            gh.update(u(&p, "number")?, &s(&p, "title")?, &os(&p, "body").unwrap_or_default()).await?;
            ok()
        }
        "prs.merge" => {
            let pid = s(&p, "projectId")?;
            let gh = k.prs_host(&pid).await?;
            gh.merge(u(&p, "number")?, &os(&p, "method").unwrap_or_else(|| "merge".into()), os(&p, "head").filter(|h| !h.is_empty()).as_deref()).await?;
            // The merge happened on origin: fetch it so the branch shows merged here. The merge stands even if this fails.
            let _ = k.fetch(&pid).await;
            ok()
        }
        "prs.ready" => {
            let gh = k.prs_host(&s(&p, "projectId")?).await?;
            gh.set_ready(u(&p, "number")?).await?;
            ok()
        }
        "prs.close" => {
            let gh = k.prs_host(&s(&p, "projectId")?).await?;
            let number = u(&p, "number")?;
            gh.set_closed(number, !b(&p, "reopen")).await?;
            // The PR is closed either way; a refused delete is reported, not raised. Only its own head branch, on origin: a
            // fork's lives in the fork, and a branch of that name here (`release/2.5`, say) is someone else's work.
            let deleted = match os(&p, "deleteBranch") {
                Some(branch) => match gh.detail(number).await {
                    Ok(pr) if pr.summary.fork => Err(format!("it comes from a fork, so {branch} here is not its branch")),
                    Ok(pr) if pr.summary.head != branch => Err(format!("its branch is {}, not {branch}", pr.summary.head)),
                    Ok(_) => k.delete_branch(&s(&p, "projectId")?, &branch, true, true).await.map_err(|e| e.to_string()),
                    Err(e) => Err(format!("could not tell where its branch lives: {e}")),
                },
                None => Ok(None),
            };
            to(json!({ "undo": deleted.as_ref().ok(), "deleteError": deleted.as_ref().err() }))
        }
        "prs.review" => {
            let gh = k.prs_host(&s(&p, "projectId")?).await?;
            gh.review(u(&p, "number")?, &s(&p, "vote")?, &os(&p, "body").unwrap_or_default()).await?;
            ok()
        }
        "prs.comment" => {
            let gh = k.prs_host(&s(&p, "projectId")?).await?;
            gh.comment(u(&p, "number")?, &s(&p, "body")?).await?;
            ok()
        }
        "prs.files" => {
            let refs: PrRefs = serde_json::from_value(p.clone())?;
            to(k.pr_files(&s(&p, "projectId")?, u(&p, "number")?, &refs).await?)
        }
        "prs.diff" => {
            let refs: PrRefs = serde_json::from_value(p.clone())?;
            to(k.pr_diff(&s(&p, "projectId")?, u(&p, "number")?, &refs, &s(&p, "path")?, os(&p, "from").as_deref(), b(&p, "full")).await?)
        }
        "prs.blobs" => {
            let refs: PrRefs = serde_json::from_value(p.clone())?;
            to(k.pr_blobs(&s(&p, "projectId")?, u(&p, "number")?, &refs, &s(&p, "path")?).await?)
        }
        "prs.lineComment" => {
            let at: LineAnchor = serde_json::from_value(p.clone())?;
            let gh = k.prs_host(&s(&p, "projectId")?).await?;
            gh.line_comment(u(&p, "number")?, &at, &s(&p, "body")?).await?;
            ok()
        }
        "prs.reply" => {
            let gh = k.prs_host(&s(&p, "projectId")?).await?;
            gh.reply(u(&p, "number")?, &os(&p, "threadId").unwrap_or_default(), u(&p, "commentId")?, &s(&p, "body")?).await?;
            ok()
        }
        "prs.resolve" => {
            let gh = k.prs_host(&s(&p, "projectId")?).await?;
            gh.set_resolved(&s(&p, "threadId")?, b(&p, "resolved")).await?;
            ok()
        }
        "prs.editComment" => {
            let gh = k.prs_host(&s(&p, "projectId")?).await?;
            gh.edit_comment(&s(&p, "commentId")?, &s(&p, "body")?).await?;
            ok()
        }
        "prs.react" => {
            let gh = k.prs_host(&s(&p, "projectId")?).await?;
            gh.react(&s(&p, "subjectId")?, &s(&p, "content")?, b(&p, "add")).await?;
            ok()
        }
        "prs.draftReply" => to(json!({ "text": k.draft_reply(&s(&p, "projectId")?, u(&p, "number")?, &s(&p, "threadId")?, os(&p, "draft").as_deref(), os(&p, "editing").as_deref()).await? })),
        "prs.draftReview" => to(json!({ "text": k.draft_review(&s(&p, "projectId")?, u(&p, "number")?).await? })),

        // ---- tickets & integrations ----
        "tickets.list" => {
            let integ = k.store.read(|c| c.integrations.clone());
            let pid = s(&p, "projectId")?;
            let on = |repos: &Vec<String>| crate::store::shows_in(repos, &pid);
            let mut sources: Vec<&str> = [
                ("jira", integ.jira.iter().any(|j| on(&j.repos))),
                ("trello", integ.trello.iter().any(|t| on(&t.repos))),
                ("asana", integ.asana.iter().any(|a| on(&a.repos))),
                ("linear", integ.linear.iter().any(|l| on(&l.repos))),
            ]
                .into_iter()
                .filter(|(_, on)| *on)
                .map(|(n, _)| n)
                .collect();
            // The issues of a GitHub origin, with the account of Git providers.
            if k.github(&pid).await.is_ok() {
                sources.push("github");
            }
            if sources.is_empty() {
                return to(json!({ "sources": [], "tickets": [], "errors": [] }));
            }
            let (mine, sprint, jira) = (b(&p, "mine"), b(&p, "sprint"), sources.contains(&"jira"));
            // Sprint is on by default: with no Jira and no Linear cycles it would hide every ticket.
            let (cycles, (tickets, errors)) = if sprint && !jira {
                let cycles = k.linear_cycles(&pid).await;
                (cycles, k.tickets(&pid, mine, cycles).await?)
            } else {
                let (cycles, tickets) = tokio::join!(k.linear_cycles(&pid), k.tickets(&pid, mine, sprint));
                (cycles, tickets?)
            };
            to(json!({ "sources": sources, "cycles": cycles, "tickets": tickets, "errors": errors, "syncedAt": crate::store::now() }))
        }
        "tickets.get" => {
            let pid = s(&p, "projectId")?;
            match os(&p, "key").filter(|k| !k.trim().is_empty()) {
                Some(key) => to(k.ticket_view(&pid, &key).await?),
                None => to(k.branch_ticket(&pid, &s(&p, "branch")?).await?),
            }
        }
        "tickets.places" => {
            let (places, errors) = k.ticket_places(&s(&p, "projectId")?).await?;
            to(json!({ "places": places, "errors": errors }))
        }
        "tickets.draft" => {
            let current = os(&p, "title").map(|t| (t, os(&p, "description").unwrap_or_default()));
            let (title, body) = k.draft_ticket(&s(&p, "projectId")?, os(&p, "template").as_deref(), os(&p, "branch").as_deref(), &os(&p, "request").unwrap_or_default(), os(&p, "language").as_deref(), current.as_ref().map(|(t, d)| (t.as_str(), d.as_str()))).await?;
            to(json!({ "title": title, "body": body }))
        }
        "tickets.text" => {
            let (title, body) = k.ticket_text(&s(&p, "projectId")?, &s(&p, "key")?).await?;
            to(json!({ "title": title, "body": body }))
        }
        "tickets.create" => {
            let t: crate::tickets::NewTicket = serde_json::from_value(p.clone())?;
            to(k.create_ticket(&s(&p, "projectId")?, &t, os(&p, "branch").as_deref(), os(&p, "study").as_deref()).await?)
        }
        "tickets.study" => {
            let to_place = crate::agents::TicketStudy { source: s(&p, "source")?, conn: os(&p, "conn").unwrap_or_default(), place: os(&p, "place").unwrap_or_default(), kind: os(&p, "kind").filter(|k| !k.is_empty()), key: os(&p, "key").unwrap_or_default(), old_title: os(&p, "title").unwrap_or_default(), old_body: os(&p, "description").unwrap_or_default(), ..Default::default() };
            to(k.start_ticket_study(&s(&p, "projectId")?, &s(&p, "request")?, os(&p, "template").as_deref(), &list(&p, "projects")?, to_place, os(&p, "language").as_deref()).await?)
        }
        "tickets.setRelease" => {
            k.set_ticket_release(&s(&p, "projectId")?, &s(&p, "key")?, &os(&p, "release").unwrap_or_default())?;
            ok()
        }
        "tickets.triage" => to(k.triage(&s(&p, "projectId")?, &list(&p, "keys")?).await?),
        "tickets.refine" => to(k.refine_ticket(&s(&p, "projectId")?, &s(&p, "key")?, os(&p, "branchProject").as_deref(), &s(&p, "branch")?).await?),
        "tickets.check" => to(k.check_ticket(&s(&p, "projectId")?, &s(&p, "key")?, os(&p, "branchProject").as_deref(), &s(&p, "branch")?).await?),
        "tickets.setText" => {
            let (title, body) = (s(&p, "title")?, os(&p, "body").unwrap_or_default());
            k.set_ticket_text(&s(&p, "projectId")?, &s(&p, "key")?, &title, &body, &os(&p, "oldTitle").unwrap_or_default(), &os(&p, "oldBody").unwrap_or_default(), os(&p, "study").as_deref()).await?;
            ok()
        }
        "tickets.statuses" => to(k.ticket_status(&s(&p, "source")?, &os(&p, "conn").unwrap_or_default(), &s(&p, "id")?, None).await?),
        "tickets.fields" => to(k.ticket_fields(&s(&p, "source")?, &os(&p, "conn").unwrap_or_default(), &s(&p, "id")?, None).await?),
        "tickets.comments" => to(k.ticket_comments(&s(&p, "source")?, &os(&p, "conn").unwrap_or_default(), &s(&p, "id")?).await?),
        "tickets.activity" => to(k.ticket_activity(&s(&p, "source")?, &os(&p, "conn").unwrap_or_default(), &s(&p, "id")?).await?),
        "tickets.comment" => {
            k.ticket_add_comment(&s(&p, "source")?, &os(&p, "conn").unwrap_or_default(), &s(&p, "id")?, &os(&p, "body").unwrap_or_default(), os(&p, "parentId").as_deref(), &files(&p)?).await?;
            ok()
        }
        "tickets.react" => {
            k.ticket_react(&s(&p, "source")?, &os(&p, "conn").unwrap_or_default(), &s(&p, "id")?, &s(&p, "comment")?, &s(&p, "emoji")?, b(&p, "add")).await?;
            ok()
        }
        "tickets.picture" => to(k.ticket_picture(&s(&p, "source")?, &os(&p, "conn").unwrap_or_default(), &s(&p, "id")?, &s(&p, "url")?).await?),
        "tickets.files" => to(k.ticket_files(&s(&p, "source")?, &os(&p, "conn").unwrap_or_default(), &s(&p, "id")?).await?),
        "tickets.file" => to(k.ticket_file(&s(&p, "source")?, &os(&p, "conn").unwrap_or_default(), &s(&p, "id")?, &s(&p, "file")?).await?),
        "tickets.sprints" => to(k.ticket_choices(&s(&p, "source")?, &os(&p, "conn").unwrap_or_default(), &s(&p, "id")?, false).await?),
        "tickets.parents" => to(k.ticket_choices(&s(&p, "source")?, &os(&p, "conn").unwrap_or_default(), &s(&p, "id")?, true).await?),
        "tickets.setFields" => {
            let edit: crate::tickets::FieldEdit = serde_json::from_value(p.clone())?;
            k.ticket_fields(&s(&p, "source")?, &os(&p, "conn").unwrap_or_default(), &s(&p, "id")?, Some(&edit)).await?;
            ok()
        }
        "tickets.setStatus" => {
            k.ticket_status(&s(&p, "source")?, &os(&p, "conn").unwrap_or_default(), &s(&p, "id")?, Some(&s(&p, "to")?)).await?;
            ok()
        }
        "tickets.assignees" => to(k.ticket_assignee(&s(&p, "source")?, &os(&p, "conn").unwrap_or_default(), &s(&p, "id")?, None).await?),
        "tickets.setAssignee" => {
            k.ticket_assignee(&s(&p, "source")?, &os(&p, "conn").unwrap_or_default(), &s(&p, "id")?, Some(&os(&p, "to").unwrap_or_default())).await?;
            ok()
        }
        "integrations.save" => {
            let kind = s(&p, "kind")?;
            // Pasted credentials often carry stray whitespace, which Jira answers with a 401.
            let token = os(&p, "token").map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
            let mut cfg = p.get("config").cloned().unwrap_or(json!({}));
            for f in ["baseUrl", "email"] {
                if let Some(v) = cfg[f].as_str() {
                    cfg[f] = v.trim().into();
                }
            }
            if kind == "jira" {
                let mut conf = serde_json::from_value::<JiraConf>(cfg.clone())?;
                if cfg.get("id").is_none_or(Value::is_null) {
                    conf.id = new_id();
                }
                // A saved API token belongs to the site it was saved for: a new site needs its own.
                if token.is_none() && conf.cloud_id.is_none() {
                    let saved = k.store.read(|c| c.integrations.jira.iter().find(|j| j.id == conf.id).map(|j| j.base_url.clone()));
                    if saved.is_some_and(|b| b != conf.base_url) {
                        return Err(Error::Invalid(msg!("Paste the API token for this site: the saved one is for the previous site.")));
                    }
                }
                // Sign in before saving, so "Connected" means Jira accepted the token.
                let tok = match &token {
                    Some(t) => t.clone(),
                    None => jira_auth::token(&conf).await?,
                };
                let me = crate::tickets::jira_connect(&mut conf, &tok).await?;
                if let Some(t) = &token {
                    secrets::set(&conf.secret(), t)?;
                }
                k.store.write(|c| {
                    upsert(&mut c.integrations.jira, conf.clone());
                    Ok(())
                })?;
                drop_unused_atlassian_sign_in(k)?;
                return to(json!({ "ok": true, "id": conf.id, "user": me["displayName"] }));
            }
            if kind == "linear" {
                if cfg.get("id").is_none_or(Value::is_null) {
                    cfg["id"] = new_id().into();
                }
                let mut conf = serde_json::from_value::<LinearConf>(cfg)?;
                // Only a browser sign-in sets this: a pasted key replaces it, else it stays as saved.
                conf.oauth = token.is_none() && k.store.read(|c| c.integrations.linear.iter().any(|l| l.id == conf.id && l.oauth));
                // Checked before saving, so "Connected" means Linear took the key.
                let mut user = Value::Null;
                if let Some(t) = &token {
                    user = crate::tickets::linear_me(t).await?["user"].take();
                    secrets::set(&conf.secret(), t)?;
                }
                k.store.write(|c| {
                    upsert(&mut c.integrations.linear, conf.clone());
                    Ok(())
                })?;
                return to(json!({ "ok": true, "id": conf.id, "user": user }));
            }
            if kind == "trello" || kind == "asana" {
                // A config without id adds a connection.
                if cfg.get("id").is_none_or(Value::is_null) {
                    cfg["id"] = new_id().into();
                }
                let id = os(&cfg, "id").unwrap_or_default();
                // Only a browser sign-in sets this: a pasted token replaces it, else it stays as saved.
                let signed_in = token.is_none()
                    && k.store.read(|c| if kind == "trello" { c.integrations.trello.iter().any(|t| t.id == id && t.oauth) } else { c.integrations.asana.iter().any(|a| a.id == id && a.oauth) });
                cfg["oauth"] = signed_in.into();
                // Sign in before saving, so "Connected" means the tracker accepted the token.
                let mut user = Value::Null;
                if kind == "trello" {
                    let conf = serde_json::from_value::<TrelloConf>(cfg)?;
                    if let Some(t) = &token {
                        user = crate::tickets::trello_account(&conf, t).await?["user"].take();
                        secrets::set(&conf.secret(), t)?;
                    }
                    k.store.write(|c| {
                        upsert(&mut c.integrations.trello, conf.clone());
                        Ok(())
                    })?;
                } else {
                    let mut conf = serde_json::from_value::<AsanaConf>(cfg)?;
                    if let Some(t) = &token {
                        let mut me = crate::tickets::asana_me(t).await?;
                        if conf.workspace_gid.is_empty() {
                            conf.workspace_gid = first_workspace(&me)?;
                        }
                        user = me["user"].take();
                        secrets::set(&conf.secret(), t)?;
                    }
                    k.store.write(|c| {
                        upsert(&mut c.integrations.asana, conf.clone());
                        Ok(())
                    })?;
                }
                return to(json!({ "ok": true, "id": id, "user": user }));
            }
            if matches!(kind.as_str(), "gitlab" | "bitbucket" | "gitea") {
                let pat = token.ok_or_else(|| Error::Invalid(msg!("missing `token`")))?;
                let url = server_url(os(&cfg, "url"))?;
                let email = os(&cfg, "email").map(|e| e.trim().to_string()).filter(|e| !e.is_empty());
                let auth = oauth::Tokens { access_token: pat.clone(), email: email.clone(), ..Default::default() }.header();
                // Saved once the server took it, so "Connected" means it works.
                let user = match kind.as_str() {
                    "gitlab" => GitLab::new(RepoRef::default(), url.as_deref().unwrap_or(gitlab::CLOUD), auth).me().await?,
                    "bitbucket" => Bitbucket::new(RepoRef::default(), auth).me().await?,
                    _ => Gitea::new(RepoRef::default(), url.as_deref().ok_or_else(|| Error::Invalid(msg!("missing the Gitea server")))?, auth).me().await?,
                };
                oauth::save_pat(&kind, &pat, email)?;
                let user = Some(user).filter(|u| !u.is_empty());
                host_connected(k, &kind, url.filter(|_| kind != "bitbucket"), None, user.clone())?;
                return to(json!({ "ok": true, "user": user }));
            }
            if kind == "azure" {
                let pat = token.ok_or_else(|| Error::Invalid(msg!("missing `token`")))?;
                let user = Some(azure_auth::save_pat(&pat, cfg["org"].as_str().unwrap_or("")).await?).filter(|u| !u.is_empty());
                k.store.write(|c| {
                    c.integrations.azure_connected = true;
                    c.integrations.azure_user = user.clone();
                    Ok(())
                })?;
                return to(json!({ "ok": true, "user": user }));
            }
            if kind == "github" && token.is_none() {
                // The saved token belongs to the server it was saved for: a new API base needs its own.
                let api = os(&cfg, "apiBase").filter(|s| !s.is_empty());
                if api != k.store.read(|c| c.integrations.github_api.clone()) && secrets::get("github")?.is_some() {
                    return Err(Error::Invalid(msg!("Paste a token for this server: the saved one is for the previous server.")));
                }
            }
            if let Some(t) = &token {
                secrets::set(&kind, t)?;
            }
            k.store.write(|c| {
                match kind.as_str() {
                    "github" => {
                        c.integrations.github_api = os(&cfg, "apiBase").filter(|s| !s.is_empty());
                        c.integrations.github_connected = true;
                        if token.is_some() {
                            c.integrations.github_user = None;
                        }
                    }
                    other => return Err(Error::Invalid(msg!("unknown integration {other}", other))),
                }
                Ok(())
            })?;
            ok()
        }
        "integrations.checkJira" => {
            let conf = jira_conn(k, &p)?;
            let me = crate::tickets::jira_me(&conf, &jira_auth::token(&conf).await?).await?;
            to(json!({ "user": me["displayName"], "site": conf.base_url, "oauth": conf.cloud_id.is_some() }))
        }
        "jira.projects" => {
            let conf = jira_conn(k, &p)?;
            to(crate::tickets::jira_projects(&conf, &jira_auth::token(&conf).await?).await?)
        }
        "jira.versions" => {
            let conf = jira_conn(k, &p)?;
            to(crate::tickets::jira_versions(&conf, &jira_auth::token(&conf).await?, &s(&p, "key")?).await?)
        }
        "jira.setFixVersions" => {
            let conf = jira_conn(k, &p)?;
            let versions = list(&p, "versions")?;
            crate::tickets::jira_set_fix_versions(&conf, &jira_auth::token(&conf).await?, &s(&p, "key")?, &versions).await?;
            ok()
        }
        "jira.signInStart" => to(json!({ "url": jira_auth::start().await? })),
        "jira.signInFinish" => {
            let site = jira_auth::finish().await?;
            // Signing in to a site already connected replaces that connection, keeping its filters.
            let same = |j: &JiraConf| j.cloud_id.as_deref() == Some(site.cloud_id.as_str()) || j.base_url.trim_end_matches('/') == site.url.trim_end_matches('/');
            let old = k.store.read(|c| c.integrations.jira.iter().find(|j| same(j)).cloned());
            let mut conf = old.clone().unwrap_or_else(|| JiraConf { id: new_id(), ..Default::default() });
            conf.base_url = site.url.clone();
            conf.email = String::new();
            conf.cloud_id = Some(site.cloud_id.clone());
            conf.api_cloud_id = None;
            let me = crate::tickets::jira_me(&conf, &jira_auth::access_token().await?).await?;
            if old.is_some() {
                secrets::delete(&conf.secret())?;
            }
            k.store.write(|c| {
                upsert(&mut c.integrations.jira, conf.clone());
                Ok(())
            })?;
            to(json!({ "id": conf.id, "user": me["displayName"] }))
        }
        "integrations.checkTrello" => {
            let conf = trello_conn(k, &p)?;
            to(crate::tickets::trello_account(&conf, &crate::tickets::trello_token(&conf).await?).await?)
        }
        "trello.signInStart" => to(json!({ "url": ticket_oauth::start(&ticket_oauth::TRELLO).await? })),
        "trello.signInFinish" => {
            let v = ticket_oauth::finish(&ticket_oauth::TRELLO).await?;
            let conf = TrelloConf { id: new_id(), oauth: true, ..Default::default() };
            // Checked before saving, so a sign-in Trello then refuses leaves nothing behind.
            let me = crate::tickets::trello_account(&conf, v["access_token"].as_str().unwrap_or("")).await?;
            ticket_oauth::save(&conf.secret(), &v, None)?;
            k.store.write(|c| {
                upsert(&mut c.integrations.trello, conf.clone());
                Ok(())
            })?;
            to(json!({ "id": conf.id, "user": me["user"] }))
        }
        "integrations.checkAsana" => {
            let conf = asana_conn(k, &p)?;
            to(crate::tickets::asana_me(&crate::tickets::asana_token(&conf).await?).await?)
        }
        "asana.projects" => {
            let conf = asana_conn(k, &p)?;
            let workspace = os(&p, "workspace").filter(|w| !w.is_empty()).unwrap_or_else(|| conf.workspace_gid.clone());
            to(crate::tickets::asana_projects(&crate::tickets::asana_token(&conf).await?, &workspace).await?)
        }
        "integrations.checkLinear" => {
            let conf = linear_conn(k, &p)?;
            to(crate::tickets::linear_me(&crate::tickets::linear_token(&conf).await?).await?)
        }
        "linear.signInStart" => to(json!({ "url": ticket_oauth::start(&ticket_oauth::LINEAR).await? })),
        "linear.signInFinish" => {
            let v = ticket_oauth::finish(&ticket_oauth::LINEAR).await?;
            let me = crate::tickets::linear_me(&format!("Bearer {}", v["access_token"].as_str().unwrap_or(""))).await?;
            let conf = LinearConf { id: new_id(), oauth: true, ..Default::default() };
            ticket_oauth::save(&conf.secret(), &v, None)?;
            k.store.write(|c| {
                upsert(&mut c.integrations.linear, conf.clone());
                Ok(())
            })?;
            to(json!({ "id": conf.id, "user": me["user"] }))
        }
        "asana.signInStart" => to(json!({ "url": ticket_oauth::start(&ticket_oauth::ASANA).await? })),
        "asana.signInFinish" => {
            let v = ticket_oauth::finish(&ticket_oauth::ASANA).await?;
            let me = crate::tickets::asana_me(v["access_token"].as_str().unwrap_or("")).await?;
            let conf = AsanaConf { id: new_id(), workspace_gid: first_workspace(&me)?, oauth: true, ..Default::default() };
            ticket_oauth::save(&conf.secret(), &v, None)?;
            k.store.write(|c| {
                upsert(&mut c.integrations.asana, conf.clone());
                Ok(())
            })?;
            to(json!({ "id": conf.id, "user": me["user"] }))
        }
        "github.repos" => to(k.github_repos().await?),
        "git.saveLogin" => {
            // Pasted tokens often carry stray whitespace.
            let login = crate::git::Login { username: s(&p, "username")?.trim().into(), token: s(&p, "token")?.trim().into() };
            crate::git::save_login(&s(&p, "host")?, login)?;
            ok()
        }
        // Not in METHODS: an MCP agent must not sign in to the Gitnetix account, approve installs, change enterprises or pair phones.
        "account.status" => account::status().await,
        "account.signInStart" => to(account::sign_in_start().await?),
        "account.signInPoll" => match account::sign_in_poll(&s(&p, "deviceCode")?).await? {
            Poll::Token(_) => to(json!({ "status": "done", "user": account::api(Method::GET, "/v1/me", None).await?["login"] })),
            Poll::SlowDown(interval) => to(json!({ "status": "pending", "interval": interval })),
            Poll::Pending => to(json!({ "status": "pending" })),
        },
        "account.signOut" => {
            account::sign_out(k).await?;
            ok()
        }
        "account.setup" => to(json!({ "recoveryKey": account::setup().await? })),
        "account.reset" => to(json!({ "recoveryKey": account::reset().await? })),
        "account.approve" => {
            account::approve(&s(&p, "sessionId")?, &s(&p, "publicKey")?).await?;
            ok()
        }
        "account.recover" => {
            account::recover(&s(&p, "recoveryKey")?).await?;
            ok()
        }
        "account.trustNewKey" => {
            account::forget_key();
            ok()
        }
        "account.sync" => account::sync(k).await,
        "account.settleSync" => account::settle(k, &s(&p, "key")?, &s(&p, "keep")?, p.get("value").filter(|v| !v.is_null())).await,
        "account.mixSync" => account::mix(k, &p).await,
        "account.settleProfiles" => account::settle_profiles(k, &s(&p, "keep")?).await,
        "account.forgetProject" => account::api(Method::DELETE, &format!("/v1/me/projects/{}", account::hex_id(&s(&p, "id")?)?), None).await,
        // The account's computers with their phones. Removed, a computer signs in again to come back, a phone pairs again.
        "account.computers" => account::api(Method::GET, "/v1/me/computers", None).await,
        "account.removeComputer" => account::api(Method::DELETE, &format!("/v1/me/computers/{}", account::hex_id(&s(&p, "id")?)?), None).await,
        "account.removePhone" => account::api(Method::DELETE, &format!("/v1/devices/{}", account::hex_id(&s(&p, "id")?)?), None).await,
        // A computer's name goes on its sessions and relay device, so its phones show it too.
        "account.renameComputer" => account::api(Method::PATCH, &format!("/v1/me/computers/{}", account::hex_id(&s(&p, "id")?)?), Some(json!({ "name": s(&p, "name")? }))).await,
        "account.renamePhone" => account::api(Method::PATCH, &format!("/v1/devices/{}", account::hex_id(&s(&p, "id")?)?), Some(json!({ "name": s(&p, "name")? }))).await,
        "account.checkout" => account::api(Method::POST, "/v1/billing/checkout", Some(p.clone())).await,
        "account.portal" => account::api(Method::POST, "/v1/billing/portal", Some(p.clone())).await,
        "account.invitations" => account::api(Method::GET, "/v1/invitations", None).await,
        "account.acceptInvite" => account::api(Method::POST, &format!("/v1/invitations/{}/accept", account::hex_id(&s(&p, "id")?)?), None).await,
        "account.declineInvite" => account::api(Method::POST, &format!("/v1/invitations/{}/decline", account::hex_id(&s(&p, "id")?)?), None).await,
        "account.enterprise" => account::enterprise(k, &s(&p, "id")?).await,
        "account.createEnterprise" => account::create_enterprise(&s(&p, "name")?).await,
        "account.invite" => {
            let e = s(&p, "enterpriseId")?;
            let mut body = p.clone();
            body.as_object_mut().map(|m| m.remove("enterpriseId"));
            account::api(Method::POST, &format!("/v1/enterprises/{}/invitations", account::hex_id(&e)?), Some(body)).await
        }
        "account.revokeInvite" => {
            let (e, i) = (s(&p, "enterpriseId")?, s(&p, "id")?);
            account::api(Method::DELETE, &format!("/v1/enterprises/{}/invitations/{}", account::hex_id(&e)?, account::hex_id(&i)?), None).await
        }
        "account.setRole" => {
            let (e, u) = (s(&p, "enterpriseId")?, s(&p, "userId")?);
            account::api(Method::PATCH, &format!("/v1/enterprises/{}/members/{}", account::hex_id(&e)?, account::hex_id(&u)?), Some(json!({ "role": s(&p, "role")? }))).await
        }
        "account.removeMember" => {
            let (e, u) = (s(&p, "enterpriseId")?, s(&p, "userId")?);
            account::api(Method::DELETE, &format!("/v1/enterprises/{}/members/{}", account::hex_id(&e)?, account::hex_id(&u)?), None).await
        }
        "account.shareKey" => {
            account::share_key(&s(&p, "enterpriseId")?, &s(&p, "userId")?, &s(&p, "publicKey")?).await?;
            ok()
        }
        "account.rotateKey" => {
            account::rotate_key(&s(&p, "enterpriseId")?).await?;
            ok()
        }
        "account.addTeamProjects" => {
            let projects: Vec<account::TeamProject> = serde_json::from_value(p.get("projects").cloned().unwrap_or(json!([])))?;
            to(json!({ "added": account::add_team_projects(&s(&p, "enterpriseId")?, &projects).await? }))
        }
        "account.live" => Ok(crate::live::status(k)),
        "team.activity" => crate::team::activity(&s(&p, "projectId")?).await,
        "account.backups" => crate::backup::list(k).await,
        "account.backupNow" => crate::backup::now(k).await,
        "account.restore" => crate::backup::restore(k, &s(&p, "id")?).await,
        "account.deleteBackup" => account::api(Method::DELETE, &format!("/v1/backups/{}", account::hex_id(&s(&p, "id")?)?), None).await,
        "account.setDailyBackup" => {
            k.store.write(|c| {
                c.account.backups_off = !b(&p, "on");
                Ok(())
            })?;
            ok()
        }
        "account.setLive" => crate::live::set(k, b(&p, "on")).await,
        "phones.status" => crate::phone::status(k).await,
        "phones.set" => crate::phone::set(k, b(&p, "on")).await,
        "phones.pair" => crate::phone::pair(k).await,
        "phones.remove" => crate::phone::remove(k, &s(&p, "id")?).await,
        "account.audit" => account::api(Method::GET, &format!("/v1/me/audit{}", before(&p)), None).await,
        "account.enterpriseAudit" => account::api(Method::GET, &format!("/v1/enterprises/{}/audit{}", account::hex_id(&s(&p, "enterpriseId")?)?, before(&p)), None).await,
        "account.setPolicies" => {
            account::set_policies(&s(&p, "enterpriseId")?, &p["policies"]).await?;
            ok()
        }
        "account.setTeamTemplates" => {
            let ids: Vec<String> = serde_json::from_value(p.get("ids").cloned().unwrap_or(json!([])))?;
            account::set_team_templates(k, &s(&p, "enterpriseId")?, &ids).await?;
            ok()
        }
        "account.removeTeamProject" => {
            let (e, i) = (s(&p, "enterpriseId")?, s(&p, "id")?);
            account::api(Method::DELETE, &format!("/v1/enterprises/{}/projects/{}", account::hex_id(&e)?, account::hex_id(&i)?), None).await
        }
        "account.deleteEnterprise" => account::api(Method::DELETE, &format!("/v1/enterprises/{}", account::hex_id(&s(&p, "enterpriseId")?)?), None).await,
        "github.signInStart" => to(github_auth::start().await?),
        "github.signInPoll" => match github_auth::poll(&s(&p, "deviceCode")?).await? {
            Poll::Pending => to(json!({ "status": "pending" })),
            Poll::SlowDown(interval) => to(json!({ "status": "pending", "interval": interval })),
            // Stored by `poll`, with the refresh token that renews it.
            Poll::Token(t) => {
                let user = github_auth::login(&t).await.ok().filter(|u| !u.is_empty());
                k.store.write(|c| {
                    // OAuth tokens are for github.com, not an Enterprise host.
                    c.integrations.github_api = None;
                    c.integrations.github_connected = true;
                    c.integrations.github_user = user.clone();
                    Ok(())
                })?;
                to(json!({ "status": "done", "user": user }))
            }
        },
        "azure.signInStart" => to(azure_auth::start().await?),
        "azure.signInPoll" => match azure_auth::poll(&s(&p, "deviceCode")?).await? {
            Poll::Pending => to(json!({ "status": "pending" })),
            Poll::SlowDown(interval) => to(json!({ "status": "pending", "interval": interval })),
            Poll::Token(t) => {
                let user = azure_auth::login(&azure_auth::bearer(&t)).await.ok().filter(|u| !u.is_empty());
                k.store.write(|c| {
                    c.integrations.azure_connected = true;
                    c.integrations.azure_user = user.clone();
                    Ok(())
                })?;
                to(json!({ "status": "done", "user": user }))
            }
        },
        "gitlab.signInStart" => {
            let (base, id) = gitlab_app(&p)?;
            to(oauth::device_start(&format!("{base}/oauth/authorize_device"), &id, gitlab::SCOPE, "GitLab").await?)
        }
        "gitlab.signInPoll" => {
            let (base, id) = gitlab_app(&p)?;
            match oauth::device_poll(&format!("{base}/oauth/token"), &id, &s(&p, "deviceCode")?, "GitLab", "gitlab").await? {
                Poll::Pending => to(json!({ "status": "pending" })),
                Poll::SlowDown(interval) => to(json!({ "status": "pending", "interval": interval })),
                Poll::Token(t) => {
                    let user = GitLab::new(RepoRef::default(), &base, format!("Bearer {t}")).me().await.ok().filter(|u| !u.is_empty());
                    host_connected(k, "gitlab", (base != gitlab::CLOUD).then_some(base), Some(id), user.clone())?;
                    to(json!({ "status": "done", "user": user }))
                }
            }
        }
        "bitbucket.signInStart" => {
            let (id, secret) = bitbucket::client()?;
            let b = oauth::Browser {
                site: "Bitbucket",
                server: "https://bitbucket.org".into(),
                key: "bitbucket",
                authorize_url: bitbucket::AUTHORIZE_URL.into(),
                token_url: bitbucket::TOKEN_URL.into(),
                client_id: id.into(),
                secret: Some(secret),
                port: bitbucket::PORT,
            };
            to(json!({ "url": oauth::browser_start(b).await? }))
        }
        "gitea.signInStart" => {
            let url = server_url(os(&p, "url"))?.ok_or_else(|| Error::Invalid(msg!("missing the Gitea server")))?;
            let id = os(&p, "clientId").map(|i| i.trim().to_string()).filter(|i| !i.is_empty());
            let id = id.ok_or_else(|| Error::Invalid(msg!("enter the client ID of the OAuth app registered on {url}", url)))?;
            let b = oauth::Browser {
                site: "Gitea",
                authorize_url: format!("{url}/login/oauth/authorize"),
                token_url: format!("{url}/login/oauth/access_token"),
                server: url,
                key: "gitea",
                client_id: id,
                secret: None,
                port: 0,
            };
            to(json!({ "url": oauth::browser_start(b).await? }))
        }
        "bitbucket.signInFinish" | "gitea.signInFinish" => {
            let kind = if method.starts_with("gitea") { "gitea" } else { "bitbucket" };
            let (t, b) = oauth::browser_finish(kind).await?;
            let user = match kind {
                "gitea" => Gitea::new(RepoRef::default(), &b.server, t.header()).me().await,
                _ => Bitbucket::new(RepoRef::default(), t.header()).me().await,
            };
            let user = user.ok().filter(|u| !u.is_empty());
            host_connected(k, kind, (kind == "gitea").then_some(b.server), Some(b.client_id), user.clone())?;
            to(json!({ "user": user }))
        }
        m @ ("gitlab.repos" | "bitbucket.repos" | "gitea.repos") => to(k.host_repos(m.split('.').next().unwrap_or("")).await?),
        "integrations.disconnect" => {
            let kind = s(&p, "kind")?;
            if kind == "jira" {
                let conf = jira_conn(k, &p)?;
                secrets::delete(&conf.secret())?;
                k.store.write(|c| {
                    c.integrations.jira.retain(|j| j.id != conf.id);
                    Ok(())
                })?;
                drop_unused_atlassian_sign_in(k)?;
                return ok();
            }
            if matches!(kind.as_str(), "trello" | "asana" | "linear") {
                let id = os(&p, "id").unwrap_or_default();
                secrets::delete(&if id.is_empty() { kind.clone() } else { format!("{kind}.{id}") })?;
                k.store.write(|c| {
                    c.integrations.trello.retain(|t| kind != "trello" || t.id != id);
                    c.integrations.asana.retain(|a| kind != "asana" || a.id != id);
                    c.integrations.linear.retain(|l| kind != "linear" || l.id != id);
                    Ok(())
                })?;
                return ok();
            }
            secrets::delete(&kind)?;
            k.store.write(|c| {
                match kind.as_str() {
                    "github" => {
                        c.integrations.github_connected = false;
                        c.integrations.github_user = None;
                    }
                    "azure" => {
                        c.integrations.azure_connected = false;
                        c.integrations.azure_user = None;
                    }
                    other => {
                        // The server and OAuth app stay, to sign in again.
                        if let Some(h) = c.integrations.host_mut(other) {
                            h.connected = false;
                            h.user = None;
                        }
                    }
                }
                Ok(())
            })?;
            ok()
        }

        // ---- release notes ----
        "notes.refs" => k.notes_refs(&s(&p, "projectId")?).await,
        "notes.range" => k.notes_range(&s(&p, "projectId")?, &s(&p, "from")?, &s(&p, "to")?).await,
        "notes.generate" => {
            let inc: NotesInclude = serde_json::from_value(p.get("include").cloned().unwrap_or(json!({"feat":true,"fix":true,"internal":true,"tickets":true})))?;
            let (markdown, model) = k
                .generate_notes(&s(&p, "projectId")?, &s(&p, "from")?, &s(&p, "to")?, os(&p, "templateId").as_deref(), os(&p, "language").as_deref(), inc, &strings(&p, "exclude"))
                .await?;
            to(json!({ "markdown": markdown, "model": model }))
        }
        "notes.changelog" => to(json!({ "path": k.add_to_changelog(&s(&p, "projectId")?, &s(&p, "markdown")?)? })),
        "changelog.update" => to(json!({ "message": k.update_changelog(&s(&p, "projectId")?, &s(&p, "branch")?, "").await? })),
        "changelog.release" => to(json!({ "message": k.release_changelog(&s(&p, "projectId")?, &s(&p, "version")?).await? })),
        "changelog.latest" => to(json!({ "message": k.changelog_into_latest(&s(&p, "projectId")?, &s(&p, "branch")?).await? })),
        "notes.publish" => {
            let gh = k.pr_host(&s(&p, "projectId")?).await?;
            let url = gh.create_release(&s(&p, "tag")?, &s(&p, "target")?, &s(&p, "name")?, &s(&p, "body")?).await?;
            to(json!({ "url": url }))
        }

        // ---- analytics ----
        "analytics.get" => to(k.analytics(&project_ids(&p), p.get("days").and_then(Value::as_i64).unwrap_or(30), &strings(&p, "emails")).await?),
        "analytics.day" => {
            let date = chrono::NaiveDate::parse_from_str(&s(&p, "date")?, "%Y-%m-%d").map_err(|_| Error::Invalid(msg!("date must be YYYY-MM-DD")))?;
            to(k.analytics_day(&project_ids(&p), date, &strings(&p, "emails")).await)
        }
        "analytics.sprints" => {
            let count = p.get("count").and_then(Value::as_u64).unwrap_or(6).clamp(2, 12) as usize;
            let fresh = p.get("fresh").and_then(Value::as_bool).unwrap_or(false);
            to(k.sprint_report(&project_ids(&p), count, &strings(&p, "assignees"), fresh).await?)
        }
        "analytics.ask" => {
            let history: Vec<(String, String)> = p
                .get("history")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .map(|h| (h["question"].as_str().unwrap_or("").to_string(), h["answer"].as_str().unwrap_or("").to_string()))
                .collect();
            to(json!({ "answer": k.ask_tickets(&s(&p, "question")?, &os(&p, "data").unwrap_or_default(), &history).await? }))
        }
        "analytics.weekly" => {
            let weeks = p.get("weeks").and_then(Value::as_u64).unwrap_or(12).clamp(4, 52) as usize;
            to(k.weekly_report(&project_ids(&p), weeks).await?)
        }

        other => Err(Error::NotFound(msg!("method {other}", other))),
    }
}

/// AppleScript that runs `program` in a new Terminal window. The shell gets the path quoted: Claude Desktop's copy is under "Application Support".
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn terminal_script(words: &[&str]) -> String {
    // Each word on its own: one quote around them all made `<cli> auth login` the name of a program.
    let sh = words.iter().map(|w| crate::project_commands::shell_word(w)).collect::<Vec<_>>().join(" ");
    format!("tell application \"Terminal\" to do script \"{}\"\ntell application \"Terminal\" to activate", sh.replace('\\', r"\\").replace('"', "\\\""))
}

/// Open the user's terminal running the program and arguments `words` (used for CLI sign-in).
fn open_terminal(words: &[&str]) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("osascript").args(["-e", &terminal_script(words)]).spawn()?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    let cmd = &words.join(" ");
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd").args(["/C", "start", "cmd", "/K", cmd]).spawn()?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for term in ["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"] {
            if crate::shell::without_appimage(&mut std::process::Command::new(term)).args(["-e", cmd]).spawn().is_ok() {
                return Ok(());
            }
        }
        Err(Error::Unsupported(msg!("no terminal found; run the CLI yourself to sign in")))
    }
}

/// Paths copied or linked into new worktrees, joined to both checkouts: `..` or an absolute path would write outside the worktree.
/// Each type once (`feature` is feat), each a prefix a branch can have; Release stays, or the dialog could not open the release one.
fn branch_types(mut t: BranchTypes) -> Result<BranchTypes> {
    let mut list: Vec<BranchType> = Vec::new();
    for x in t.list {
        let id = match x.id.trim() {
            id if id.eq_ignore_ascii_case("release") => "release",
            id => crate::app::normalize_kind(id).or_else(|| crate::app::custom_type(id)).ok_or_else(|| Error::Invalid(msg!("“{id}” can't start a branch name", id)))?,
        };
        if !list.iter().any(|y| y.id.eq_ignore_ascii_case(id)) {
            list.push(BranchType { id: id.to_string(), ..x });
        }
    }
    if list.len() > 100 {
        return Err(Error::Invalid(msg!("at most 100 branch types")));
    }
    if !list.iter().any(|y| y.id == "release") {
        list.push(BranchType { id: "release".into(), ..Default::default() });
    }
    t.list = list;
    Ok(t)
}

fn worktree_files(v: &Value) -> Result<Vec<String>> {
    let files: Vec<String> = serde_json::from_value(v.clone())?;
    let inside = |f: &String| Path::new(f).components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
    match files.iter().find(|f| !inside(f)) {
        Some(bad) => Err(Error::Invalid(msg!("“{bad}” is not a path inside the project", bad))),
        None => Ok(files),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn terminal_script_quotes_the_path_for_the_shell() {
        let s = super::terminal_script(&["/Users/a/Library/Application Support/Claude/it's/claude"]);
        assert!(s.starts_with(r#"tell application "Terminal" to do script "'/Users/a/Library/Application Support/Claude/it'\\''s/claude'""#), "{s}");
        // The arguments as words of their own, not part of the program's name.
        let s = super::terminal_script(&["/Applications/My Tools/claude", "auth", "login"]);
        assert!(s.starts_with(r#"tell application "Terminal" to do script "'/Applications/My Tools/claude' auth login""#), "{s}");
    }

    #[tokio::test]
    async fn app_update_answers_the_version_the_desktop_installs() {
        let tmp = tempfile::tempdir().unwrap();
        let k = crate::Gitnetix::open(tmp.path()).unwrap();
        // The headless server and dev builds have no updater: the phone hears why.
        assert!(matches!(super::call(&k, "app.update", serde_json::Value::Null).await, Err(crate::error::Error::Unsupported(_))));
        assert_eq!(super::call(&k, "app.newer", serde_json::Value::Null).await.unwrap(), serde_json::Value::Null);
        // Only `app.update` installs: `app.newer` only looks.
        let _ = super::UPDATE.set(Box::new(|install| Box::pin(async move { Ok(Some(if install { "9.9.9" } else { "9.9.8" }.into())) })));
        assert_eq!(super::call(&k, "app.update", serde_json::Value::Null).await.unwrap(), serde_json::json!("9.9.9"));
        assert_eq!(super::call(&k, "app.newer", serde_json::Value::Null).await.unwrap(), serde_json::json!("9.9.8"));
    }

    #[tokio::test]
    async fn default_ai_takes_every_task() {
        let tmp = tempfile::tempdir().unwrap();
        let k = crate::Gitnetix::open(tmp.path()).unwrap();
        k.store.write(|c| Ok(c.ai.routing.entry("agent".into()).or_default().permission = Some("auto".into()))).unwrap();
        let pick = crate::store::Route { provider: Some("claude".into()), model: Some("claude-opus-5-5".into()), effort: Some("xhigh".into()), permission: Some("plan".into()), ultracode: Some(true), ..Default::default() };
        k.store.write(|c| Ok(c.projects.push(crate::store::Project { id: "p".into(), agent: pick, ..Default::default() }))).unwrap();
        // Mistral lists none of Claude's models (and no CLI is asked): every task runs its own model.
        super::call(&k, "ai.setDefault", serde_json::json!({ "id": "mistral" })).await.unwrap();
        let ai = k.store.read(|c| c.ai.clone());
        assert_eq!(ai.default_provider, "mistral");
        assert!(ai.routing.values().all(|r| r.provider.is_none() && r.model.is_none()), "{:?}", ai.routing);
        assert_eq!(ai.routing["agent"].permission.as_deref(), Some("auto"));
        // The project's last agent pick follows the default too; its permission and ultracode stay.
        let agent = k.store.read(|c| c.projects[0].agent.clone());
        assert_eq!(agent, crate::store::Route { permission: Some("plan".into()), ultracode: Some(true), ..Default::default() });
        // Back on Claude: its per-task models again.
        super::call(&k, "ai.setDefault", serde_json::json!({ "id": "claude" })).await.unwrap();
        let commit = k.store.read(|c| c.ai.routing["commit"].clone());
        assert_eq!((commit.provider.as_deref(), commit.model.as_deref()), (Some("claude"), Some("claude-haiku-5-5")));
    }
}
