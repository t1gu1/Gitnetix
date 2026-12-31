import type { AdfNode } from "../components/Adf";
// Mirrors the Rust types serialised by gitnetix-core (camelCase).

export type FileStatus = "A" | "M" | "D" | "R" | "C" | " ";

export interface FileChange {
  path: string;
  status: FileStatus;
  additions: number;
  deletions: number;
  /** WIP only: true = staged (in the index), false = unstaged. */
  staged?: boolean;
  /** Renamed, in a diff of two commits (a pull request's): the path it had before. */
  from?: string;
}

export interface DiffLine {
  kind: " " | "+" | "-";
  text: string;
}

export interface Hunk {
  header: string;
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

/** A changed line picked in a diff: a removal by its old line number, an addition by its new one, with its text. */
export interface LinePick {
  kind: "+" | "-";
  n: number;
  text: string;
}

/** Both versions of a file, base64; null when absent on that side. */
export interface Blobs {
  old: string | null;
  new: string | null;
}

export interface MergePrefs {
  /** Squash the branch into one commit first. */
  squash: boolean;
  /** Who writes the squashed commit's message: "squash | <branch>", or AI. */
  squashMessage: "branch" | "ai";
  /** Rebase and fast-forward instead of a merge commit. */
  rebase: boolean;
  deleteBranch: boolean;
  /** Push the target to origin after. */
  push: boolean;
  /** Let AI resolve the conflicts a merge, rebase, cherry-pick, revert or stash runs into, and carry on. */
  resolveConflicts: boolean;
}

export interface CommitPrefs {
  /** Push the branch after each commit. */
  autoPush: boolean;
}

/** What the other dialogs start with, set in the project's settings. */
export interface DialogPrefs {
  /** How a worktree session ends: keep its branch to continue on, or merge it. */
  finish: "continue" | "merge";
  /** Switch to where the worktree's code lands once it is closed. */
  finishSwitch: boolean;
  /** A new branch gets its own worktree instead of being switched to. */
  newWorktree: boolean;
  /** Start an AI agent on a new branch right away. */
  newAgent: boolean;
  /** Push the default branch and the tag when shipping a release (releases.ship only: Create tag & Update changelog always pushes). */
  shipPush: boolean;
  /** Let AI update CHANGELOG.md before Create tag & Update changelog dates it. */
  shipChangelog: boolean;
  /** Also delete a deleted branch on origin. */
  deleteOrigin: boolean;
  /** Also delete the cleaned-up behind branches on origin. */
  cleanupOrigin: boolean;
  /** Show pictures and GitHub's HTML in pull requests, their comments and GitHub issues: pictures load from wherever they are hosted. */
  prMedia: boolean;
}

/** The types (branch prefixes) the new branch dialogs offer: the first 12 of `list` (6 with `oneRow`), in this order. */
export interface BranchTypes {
  list: BranchType[];
  oneRow: boolean;
  /** Version tags start with "v"; null follows what the project's tags already do. */
  tagV?: boolean | null;
}

export interface BranchType {
  /** The prefix (`feat`, `wip`), or `release` for the new release dialog. */
  id: string;
  /** Keeps its place when a type is added. */
  pinned: boolean;
}

/** The language AI writes each kind of text in. Missing until picked: asked for the first time AI writes one (lib/projectLanguage.ts). */
export type GenLangs = Partial<Record<"commit" | "pr" | "ticket" | "release", string>>;

export interface Release {
  version: string;
  kind: "next" | "hotfix";
  branch: string;
  base: string;
  createdAt: string;
  shippedAt?: string | null;
  tag?: string | null;
}

export interface BranchMeta {
  kind: string;
  release?: string | null;
  ticket?: string | null;
  worktree?: string | null;
  description?: string | null;
  createdAt: string;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  genLang: GenLangs;
  /** The template picked for this project, by kind ("commit" → its id). Missing or empty: the default one. */
  genTemplate?: Record<string, string>;
  merge: MergePrefs;
  commit: CommitPrefs;
  dialogs: DialogPrefs;
  /** The agent last picked here. Empty = the profile's agent routing. */
  agent: Route;
  /** Its agents rebase their branch onto its base by themselves when it falls behind, resolving the conflicts. */
  autoRebase?: boolean;
  /** Paths from the checkout root copied from the main checkout into each new worktree. */
  worktreeFiles: string[];
  /** Paths linked instead: the worktree reads and writes the main checkout's. */
  worktreeLinks: string[];
  branchTypes: BranchTypes;
  /** Terminal commands run at each moment, by moment id (see MOMENTS in screens/Hooks.tsx). */
  hooks?: Record<string, Hook>;
  /** Ids of the projects linked to this one, each linking back: an agent here knows where they are and reads them when its work needs it. */
  linked: string[];
  /** What this project holds, in one line, for the agents of the projects linked to it. */
  description?: string;
  releases: Release[];
  branches: Record<string, BranchMeta>;
  ticketReleases: Record<string, string>;
  aiCommits: string[];
  addedAt: string;
  hidden?: boolean;
  forgottenReleases?: string[];
}

export interface ProjectSummary {
  id: string;
  name: string;
  path: string;
  exists: boolean;
  nextRelease?: string | null;
  /** Version tags start with "v": the project's saved choice, else what its tags do, else true. */
  tagV: boolean;
  runningAgents: number;
  hidden?: boolean;
}

/** A project saved in another profile, which this one can add back. */
export interface RecentProject {
  name: string;
  path: string;
  /** Name of the profile it comes from. */
  profile: string;
}

/** A repository the user's editors or coding agents opened on this computer, that no profile has. */
export interface FoundRepo {
  name: string;
  path: string;
  /** When its checkout last moved. Null: in a folder macOS guards, so nothing in it was read yet. */
  date: string | null;
}

/** What a checkout can be stopped in the middle of. */
export type InProgress = "rebase" | "merge" | "cherry-pick" | "revert";

/** A teammate on one branch, as their Gitnetix told the enterprise (Team plan, team.rs): their agent working on it now, and
 *  when they last committed on it, pushed or not. */
export interface TeamMate {
  branch: string;
  userId: string;
  login: string;
  name: string | null;
  avatarUrl: string | null;
  /** Their agent working on it now, by its label. */
  agent: string | null;
  commitAt: string | null;
}

export interface BranchView {
  name: string;
  kind: string;
  short: string;
  worktree?: string | null;
  checkedOut: boolean;
  running: boolean;
  /** An agent on it stopped and waits for the user. */
  waiting: boolean;
  /** Its checkout has files in conflict: a rebase, merge, cherry-pick or revert stopped on them, or a stash put back clashed (`inProgress` tells which). */
  conflict: boolean;
  /** The rebase, merge, cherry-pick or revert its checkout is stopped in the middle of. */
  inProgress?: InProgress | null;
  /** Files with uncommitted changes in its checkout (0 when not checked out). */
  wip: number;
  /** Stashes made on it. */
  stashes: number;
  ahead: number;
  behind: number;
  /** The default branch, which has no base: its commits since its latest tag, what the next release ships (all of them, up to 1000, with no tag). */
  unreleased?: number;
  /** The default branch: the latest tag in its history, which `unreleased` counts from. */
  lastTag?: string | null;
  /** Of the commits its list shows (`ahead`, else `unreleased`, and `upstreamBehind`), those a merge brought in: listed under their merge, not on rows of their own. */
  folded?: number;
  upstream?: string | null;
  upstreamAhead: number;
  upstreamBehind: number;
  /** Behind or diverged from its upstream only because it was rewritten (rebased, reset): origin's tip was once on the local branch. */
  rewritten: boolean;
  /** Diverged only because origin was force pushed after the branch's tip was on it: resetting to origin loses nothing. */
  upstreamRewritten: boolean;
  ticket?: string | null;
  /** Exists locally or on origin (false: tracked by Gitnetix but gone). */
  exists: boolean;
  /** All its commits are in the base: merged, nothing new since. */
  merged: boolean;
  /** `merged` by the look of it, not by proof: a pull request carrying its ticket key went into the base after its last commit. Never deleted as merged. */
  likelyMerged: boolean;
  /** Branch it merges into; null for the default branch. */
  parent?: string | null;
  role: "trunk" | "release" | "branch";
  /** Open release it ships in (a release branch: its own version). */
  release?: string | null;
  /** Version this release branch shipped as. */
  shipped?: string | null;
  /** Reset or made on a shipped release's commit, still based there: the first tag holding that commit, and the commit. Its line leaves the trunk there. */
  fork?: { tag: string; sha: string } | null;
  local: boolean;
  /** Exists on origin. */
  remote: boolean;
  /** The git host protects it (branch protection or a ruleset): changes reach it through a pull request, so the app doesn't delete it, push it or merge into it. */
  protected: boolean;
  /** Most likely renamed on origin by someone else (its upstream is gone, this origin branch sits at its tip): following renames it here too. */
  renamedTo?: string | null;
  /** Date of its last commit (ISO 8601). */
  date: string;
  /** Author of its last commit. */
  author: string;
  email: string;
}

export interface Commit {
  sha: string;
  author: string;
  email: string;
  /** Author date (ISO 8601). */
  date: string;
  subject: string;
  body: string;
  /** Tags pointing at it. */
  tags: string[];
  /** Tip of the branch's local copy (a branch's commit list only). */
  local?: boolean;
  /** Tip of the branch's copy on origin (a branch's commit list only). */
  origin?: boolean;
  /** On origin, not pulled into the local branch yet. */
  unpulled?: boolean;
  /** On the local branch, on no origin branch: a hard reset past it loses it. */
  unpushed?: boolean;
  /** Where the branch left its base, listed last below its own commits: a reset there drops them all (a branch's commit list only). */
  base?: boolean;
  /** A merge commit: the commits it brought in, newest first, listed under it rather than on rows of their own (a branch's commit list only). */
  merged?: Commit[];
}

/** Who last changed each line of a file. */
export interface Blame {
  lines: string[];
  /** Runs of lines last changed in one commit, in file order: its SHA and how many lines. */
  runs: [sha: string, lines: number][];
  /** Those commits. The all-zero SHA is uncommitted work. */
  commits: Commit[];
}

/** A commit in one file's history. */
export interface FileCommit extends Commit {
  /** The file's path in that commit: older commits may know it by another name. */
  path: string;
  /** Its path before, when this commit renamed it. */
  from?: string;
  status: FileStatus;
  additions: number;
  deletions: number;
}

export interface CleanupResult {
  deleted: string[];
  skipped: { branch: string; reason: string }[];
  /** Id for `undo.run`: it brings them all back. */
  undo?: string | null;
}

/** An operation `undo.run` can take back. */
export interface Undoable {
  id: string;
  kind: "delete" | "reset" | "rebase" | "amend";
  branches: string[];
  at: string;
}

/** What an undo put back. */
export interface Undone {
  kind: Undoable["kind"];
  branches: string[];
  /** Deleted branches still gone, and why. */
  skipped: { branch: string; reason: string }[];
  /** Back here, but not on origin where they were deleted too, and why. */
  notPushed: { branch: string; reason: string }[];
  /** Origin has the branch as the operation left it: only a force push takes that back too. */
  forcePushTo?: string | null;
  /** The uncommitted changes it took are in the stashes: the branch is not checked out, or files made since are where they go. */
  stashed: boolean;
}

/** The last commit, rewritten. */
export interface Amended {
  sha: string;
  /** Upstream that now needs a force push: the commit was on origin already. */
  forcePushTo?: string | null;
  undo?: string | null;
}

export interface MergeResult {
  into: string;
  sha: string;
  alreadyMerged: boolean;
  deleted: boolean;
  /** Why deleting the branch failed (the merge itself went through). */
  deleteError?: string | null;
  /** The main checkout moved to `into`. */
  switched: boolean;
  /** Why the main checkout didn't move to `into`. */
  stayed?: string | null;
  /** `into` was pushed to origin after the merge. */
  pushed: boolean;
  /** Why pushing `into` failed (the merge itself went through). */
  pushError?: string | null;
  /** Release tag moved to cover new commits: a shipped release merged again into the default branch and pushed. */
  retagged?: string | null;
  /** Why moving or pushing the tag failed (the merge itself went through). */
  tagError?: string | null;
  /** Files it stopped on, left in `into`'s checkout to resolve by hand. */
  conflicts?: string[];
}

export interface RenameResult {
  /** The open release's CHANGELOG.md section was moved to its new version (committed, not pushed). */
  changelog: boolean;
  /** Why committing that section failed; the rename itself went through. */
  changelogError?: string | null;
}

export interface PublishResult {
  /** The tag created on the branch's tip. */
  tag: string;
  /** The branch and the tag went to origin; false without an origin remote. */
  pushed: boolean;
  /** CHANGELOG.md's Unreleased section was dated and committed on the branch. */
  changelog: boolean;
}

export interface RebaseResult {
  /** Conflicted files where the rebase stopped (empty = done). */
  conflicts: string[];
  /** Upstream that now needs a force push: the branch was already pushed before the rebase. */
  forcePushTo?: string | null;
  /** The rebase finished, but the uncommitted changes it set aside conflict: these files hold conflict markers, and the changes are also in the "autostash" stash entry. */
  stashConflicts: string[];
  /** "path: why" for each file AI could not resolve, where it stopped. */
  errors: string[];
  /** Files AI resolved on the way. */
  resolved: number;
  /** Stopped by an abort: the branch is back where it was. */
  aborted: boolean;
  /** Id for `undo.run`, once it is done. */
  undo?: string | null;
}

/** Where one side of a conflict comes from. Nothing known: the user's uncommitted changes. */
export interface ConflictSide {
  /** Its branch, or the short SHA of what a rebase goes onto when no branch is there. */
  branch?: string | null;
  /** The commit brought in, shortened, and its subject. */
  sha?: string | null;
  subject?: string | null;
}

/** What is left to resolve in a branch's checkout. */
export interface Conflicts {
  /** What the checkout is stopped in; none for uncommitted changes put back (a stash). */
  op?: InProgress | null;
  current: ConflictSide;
  incoming: ConflictSide;
  files: string[];
  /** Files resolved since the operation stopped on them, which can still go back to their conflicts. */
  resolved: string[];
}

export interface ConflictBlock {
  /** Line of the file it starts on, from 1. */
  line: number;
  current: string[];
  incoming: string[];
  /** The lines around it, up to the next conflict. */
  before: string[];
  after: string[];
}

/** One conflicted file, to resolve by hand. */
export interface ConflictFile {
  /** `lines`: conflicts between lines, in `blocks` (none left once edited by hand). `whole`: git merged no lines (a binary file, one told to stay whole, a link, a submodule), one side's version stays. `presence`: at most one side has the file. */
  kind: "lines" | "whole" | "presence";
  /** `whole` only: the file in the folder is neither side's, the user's own to keep. */
  edited: boolean;
  /** Names what the file holds now: a choice is refused once that changed. */
  hash: string;
  blocks: ConflictBlock[];
  /** Lines can be typed in it (UTF-8). */
  typed: boolean;
  /** The sides that have the file, with what a link points to, the commit a submodule is on, or the mode of a file (`100755`) both have word for word. */
  current?: string | null;
  incoming?: string | null;
  /** The file was there before both sides changed it. */
  base: boolean;
  /** `presence`: what the side that has the file changed in it, or all of it when it is new there. `whole`: from the current text to the incoming one. */
  hunks: Hunk[];
}

/** A rebase AI carries through every commit of, as the engine last told. */
export interface RebaseRun {
  projectId: string;
  branch: string;
  onto: string;
  /** The commit it is on, from 1, of the `steps` it replays; 0 when git doesn't say. */
  step: number;
  steps: number;
  /** Subject of that commit. */
  subject: string;
  /** That commit's conflicted files, and how many of them AI has answered for. */
  files: string[];
  resolved: number;
  /** Files AI resolved since it started. */
  resolvedTotal: number;
  /** Files of this commit the first pass could not settle, AI going over them again. */
  secondPass: string[];
  startedAt: string;
  state: "running" | "done" | "failed" | "aborted";
  /** Why it stopped, once failed. */
  error?: string | null;
}

export interface ReleaseView {
  version: string;
  tag: "next" | "hotfix" | "released";
  branch: string;
  base: string;
  open: boolean;
  note: string;
  /** Git tag it shipped as (shipped releases only). */
  tagName?: string | null;
  /** HEAD is detached on its tag. */
  checkedOut: boolean;
}

/** A commit as the branch map's search reads it. */
export interface FoundCommit {
  sha: string;
  subject: string;
  tags: string[];
}

/** The commits the branch map lists, by tile (branch name) and by shipped tag, newest first. */
export interface MapCommits {
  branches: Record<string, FoundCommit[]>;
  tags: Record<string, FoundCommit[]>;
}

/** What a shipped tag holds: its commits past the tag before it, its own included. */
export interface ReleaseCount {
  /** The latest tag before it in its history; none for the first. */
  since?: string | null;
  commits: number;
}

/** What the overview carries of its project; the rest comes with the config. */
export type OverviewProject = Pick<Project, "id" | "name" | "path" | "releases">;

export interface Overview {
  project: OverviewProject;
  currentBranch?: string | null;
  defaultBranch: string;
  releases: ReleaseView[];
  /** Every branch (local, origin-only, open releases' not made yet), each with its parent: the only copy of each view. A release's
   *  branches are those whose `release` is its version. */
  branches: BranchView[];
  rebasing: boolean;
  /** Branch the main checkout's paused rebase replays onto (the commit when no branch is there). */
  rebaseOnto?: string | null;
  /** The rebase, merge, cherry-pick or revert the main checkout is stopped in the middle of. */
  inProgress?: InProgress | null;
  conflicts: string[];
  remote?: string | null;
  /** Every stash, newest first (shared by all worktrees). */
  stashes: Stash[];
  /** The checkout has a CHANGELOG.md at its root. */
  hasChangelog: boolean;
  /** Latest version heading of that CHANGELOG.md. */
  changelogVersion?: string | null;
  /** Most of the project's version tags start with "v" (true when it has none). */
  tagsUseV: boolean;
  /** HEAD's branch has no commit yet (a new repository): the map offers to name it and make the first commit. */
  unborn: boolean;
}

export interface Stash {
  /** Its identity: the stash@{n} position shifts as stashes come and go. */
  sha: string;
  /** Branch it was made on; null from a detached HEAD. */
  branch?: string | null;
  message: string;
  /** When it was made (ISO 8601). */
  date: string;
  /** Holds untracked files too. */
  untracked: boolean;
  /** Git made it by itself (`--autostash` of a rebase or a merge), and kept it as the changes did not go back cleanly. */
  auto: boolean;
}

export type SubmoduleState = "uninitialized" | "clean" | "moved" | "conflict" | "missing";

export interface Submodule {
  name: string;
  path: string;
  /** URL in .gitmodules. */
  url: string;
  /** URL the local clone actually uses; null until initialized. */
  localUrl?: string | null;
  /** The local clone fetches from elsewhere than .gitmodules says: a sync is due. */
  urlDrift: boolean;
  /** The repository's page on its host; null for a local or unknown remote. */
  webUrl?: string | null;
  /** Branch `update --remote` follows; null = the remote's default. */
  branch?: string | null;
  state: SubmoduleState;
  /** Commit the project pins. */
  recorded?: string | null;
  /** The pin in the index differs from HEAD's: waiting to be committed. */
  staged: boolean;
  /** Commit checked out in the submodule. */
  head?: string | null;
  /** Branch checked out inside; null = detached. */
  headBranch?: string | null;
  subject?: string | null;
  author?: string | null;
  date?: string | null;
  /** Uncommitted files inside. */
  dirty: number;
  /** Commits checked out that the pin lacks, and the reverse. */
  ahead: number;
  behind: number;
  /** Remote branch compared to, as of the last fetch. */
  upstream?: string | null;
  upstreamBehind: number;
  /** Commits on `upstream` the pin lacks; counted only off the pin. */
  pinUpstreamBehind: number;
  /** When the clone last fetched, so `upstreamBehind` reads "as of" then; null = never. */
  fetchedAt?: string | null;
}

export interface StashApplied {
  /** Files left conflicted; the stash is kept then. */
  conflicts: string[];
  /** The stash was dropped (popped cleanly). */
  dropped: boolean;
}

/** Who commits are by: the name, email and SSH signing set on a profile. */
export interface GitProfile {
  name: string;
  email: string;
  sign: boolean;
  signingKey?: string | null;
}

export type ConnectMethod = "cli" | "api";

export interface ProviderConf {
  method: ConnectMethod;
  model: string;
  effort: string;
  baseUrl?: string | null;
  connected: boolean;
}

export interface Route {
  provider?: string | null;
  model?: string | null;
  effort?: string | null;
  /** Agents only: how their actions get approved (`permissions()` in AgentPicker.tsx). Empty = Bypass. */
  permission?: string | null;
  /** Claude agents only: Claude Code's ultracode. */
  ultracode?: boolean | null;
}

export interface TemplateRule {
  key: string;
  label: string;
  kind: "check" | "number";
  value: boolean | number | string;
}

export interface Template {
  id: string;
  kind: string;
  name: string;
  scope: string;
  isDefault: boolean;
  body: string;
  rules: TemplateRule[];
  model?: string | null;
}

export interface JiraConn {
  /** "" for the connection made before there could be several. */
  id: string;
  baseUrl: string;
  email: string;
  jql?: string | null;
  /** Set when signed in with Atlassian. */
  cloudId?: string | null;
  /** Jira project keys to show; empty = all. */
  projects: string[];
  /** Ids of the projects whose Tickets screen shows it; empty = all. */
  repos: string[];
}

/** A GitLab, Bitbucket or Gitea connection. `url`: its server, none = gitlab.com or bitbucket.org; `clientId`: the OAuth app it signed in with. */
export interface HostConn {
  url?: string | null;
  clientId?: string | null;
  connected: boolean;
  user?: string | null;
}

export interface Config {
  version: number;
  projects: Project[];
  /** Paths copied from the main checkout into new worktrees of every project, with the project's own `worktreeFiles`. */
  worktreeFiles: string[];
  /** Paths linked from the main checkout into new worktrees of every project, with the project's own `worktreeLinks`. */
  worktreeLinks: string[];
  /** The profile's Git identity: Gitnetix commits with it in all its projects; empty, the Git config decides. Only the first counts. */
  profiles: GitProfile[];
  ai: { defaultProvider: string; providers: Record<string, ProviderConf>; routing: Record<string, Route> };
  templates: Template[];
  integrations: {
    githubApi?: string | null;
    githubConnected: boolean;
    githubUser?: string | null;
    azureConnected: boolean;
    azureUser?: string | null;
    gitlab: HostConn;
    bitbucket: HostConn;
    gitea: HostConn;
    jira: JiraConn[];
    /** `id` "" = the connection from before there could be several; `repos`: ids of the projects whose Tickets screen shows it, empty = all; `oauth`: signed in in the browser, not with a pasted token. */
    trello: { id: string; apiKey: string; boards: string[]; oauth?: boolean; repos: string[] }[];
    asana: { id: string; workspaceGid: string; projects: string[]; oauth?: boolean; repos: string[] }[];
    /** `teams`: keys of the teams to show the issues of, empty = all. */
    linear: { id: string; teams: string[]; oauth?: boolean; repos: string[] }[];
  };
  ui: {
    language: string;
    theme: string;
    lastProject?: string | null;
    /** How the screens were left (pane widths, collapsed sections…), by key. */
    view: Record<string, string>;
    /** Animations turned off, by id (see `ANIMATIONS`). */
    animationsOff: string[];
    /** The language the last dictation was mostly in. */
    spokenLanguage?: string | null;
    /** AI rewrites each dictation with the project's context, when a provider is set up. */
    dictationPolish: boolean;
    /** First launch: the first-run setup shows until it is finished. */
    onboarding: boolean;
    /** The desktop app tells Aptabase it started (version and OS, no user id). */
    usageStats: boolean;
  };
  server: { enabled: boolean; port: number; token: string };
  /** Everyone sharing Gitnetix here (work, personal…); every setting above is the active one's. */
  userProfiles: UserProfile[];
  activeProfile: string;
}

export interface UserProfile {
  id: string;
  name: string;
  /** What older versions show: an emoji, a photo, "gravatar:" and an email, or "". This one draws the avatar from `git`. */
  avatar: string;
  /** Its Git identity, all empty when left to the Git config; in config.get's list only. Its avatar shows this email's Gravatar, else this name's initials. */
  git?: { name: string; email: string };
}

export type AgentStatus = "running" | "waiting" | "paused" | "failed" | "done" | "stopped";

/** A line of the app's Logs page: what it tried and what failed. */
export interface LogEntry {
  at: string;
  error: boolean;
  text: string;
}

export interface LogLine {
  /** "files": what a turn changed, as JSON (`agents.rs` turn_files). "limit": the usage limit a run stopped at, in its CLI's words.
   * "agent": a subagent's start, as JSON (`agentLog.ts` SubInfo). "task": how a subagent or workflow ended. */
  kind: "cmd" | "ai" | "ok" | "dim" | "err" | "wait" | "run" | "files" | "limit" | "task" | "agent";
  text: string;
  /** When it was logged, ms since the epoch; lines from before timestamps have none. */
  at?: number;
  /** The subagent that logged it, by its CLI task id: shown under that subagent, not as the agent's own work. */
  agent?: string;
}

export interface AgentSession {
  id: string;
  projectId: string;
  branch: string;
  cwd: string;
  worktree: boolean;
  status: AgentStatus;
  request: string;
  agentLabel: string;
  lines: LogLine[];
  startedAt: string;
  updatedAt: string;
  resumeId?: string | null;
  /** What the session runs on; missing on sessions from before routing. */
  ai?: { provider: string; model: string; effort: string; permission?: string; ultracode?: boolean } | null;
  /** Messages sent while it works, in order; they go out together when its turn or run ends. */
  queued: string[];
  /** The usage limit its last run stopped at: it waits (status "waiting") for the reset, or for you. */
  limit?: AgentLimit | null;
  /** Actions its run waits on you to allow or refuse (Claude Code outside Bypass, Copilot at Accept edits or Use agent permissions), oldest first. */
  asks?: AgentAsk[];
  /** Work its run left going in the background (Claude Code), oldest first: the run waits for it before it ends. */
  tasks?: AgentTask[];
  /** A ticket study: where its ticket goes, and the throwaway checkouts it reads. */
  study?: TicketStudy | null;
  /** The MCP servers its last run could not use until you sign in to them (Claude Code). */
  signIns?: string[];
  /** Its conversation in the API's prompt cache, from the last request its CLI made (Claude Code). */
  cache?: PromptCache | null;
  /** The CLI (claude, copilot, codex, agy) of a session you run yourself in a terminal, shown read-only from the files it
   * writes; `resumeId` picks it up there. */
  terminal?: string | null;
}

/** What the API keeps of a conversation in its prompt cache: a message sent before `at` + `ttl` reads `tokens` back
 * cheaply; after, or on another model (`at` 0), the next request writes them all again. Times in ms. */
export interface PromptCache {
  at: number;
  tokens: number;
  ttl: number;
}

/** An agent writing a ticket after reading, and running when it helps, throwaway checkouts of each project's default branch. */
export interface TicketStudy {
  /** The ticket template it writes with. */
  template: string;
  /** Where the ticket goes, as `tickets.create` takes it. */
  source: Ticket["source"];
  conn: string;
  place: string;
  kind?: string | null;
  /** Its checkouts, the session's own first. */
  checkouts: { projectId: string; path: string }[];
  /** The ticket it rewrites instead of writing a new one, and the text it started from, for `tickets.setText`. */
  key?: string;
  oldTitle?: string;
  oldBody?: string;
}

/** Where a new ticket can go (`tickets.places`): a Jira project, Linear team, GitHub repository, Trello list or Asana project. */
export interface TicketPlace {
  source: Ticket["source"];
  /** The connection's id; `owner/repo` for GitHub. */
  conn: string;
  /** Jira project key, Linear team id, `owner/repo`, Trello list id, Asana project gid ("" for the user's own tasks). */
  id: string;
  name: string;
  /** What it can be filed as: Jira issue types, GitHub issue types or labels, Linear and Trello labels. */
  kinds: { id: string; name: string }[];
  /** Jira needs one of its issue types; a label is optional elsewhere. */
  kindRequired: boolean;
}

/** A sub agent, workflow or command an agent's run started in the background. */
export interface AgentTask {
  id: string;
  kind: "agent" | "workflow" | "shell" | "other";
  description: string;
  /** When it started, in ms since the Unix epoch. */
  at: number;
  /** What it does now, from its last progress. */
  doing?: string;
  /** A workflow's agents: [ended, started]. */
  agents?: [number, number] | null;
}

/** A command an agent's run has going in the background, or had (`agents.taskOutput`). */
export interface TaskOutput {
  command: string;
  /** Its last 32 KB, from a line start; null once its CLI deleted the file. */
  output: string | null;
  /** It printed more than `output` holds. */
  cut: boolean;
  /** completed | failed | stopped, once it ended, and what its CLI said then (its exit code in it). */
  status: string | null;
  summary: string | null;
}

/** An action Claude Code asks to run: its tool, its command or file, and what it says it does. Or a question: AskUserQuestion's,
 *  or an MCP server's (tool "elicitation", the server in `detail`, its message in `description`). */
export interface AgentAsk {
  id: string;
  tool: string;
  detail: string;
  description: string;
  /** The subagent asking, by its task id; none when the agent itself asks. */
  agent?: string;
  /** What it asks you to answer: AskUserQuestion's `questions`, or the MCP server's request (`mode`, `url`, `requested_schema`). */
  form?: unknown;
}

/** A usage limit an agent's run stopped at (`limits.rs`). Times are ms since the epoch. */
export interface AgentLimit {
  /** What its CLI said, e.g. "You've hit your 5-hour limit · resets 3pm (America/Toronto)". */
  message: string;
  provider: string;
  /** Out of credits or over a spend cap: adding credits lifts it before any reset. */
  credits: boolean;
  /** When it stopped the run. */
  since: number;
  /** When it resets; none when the CLI did not say. */
  resetsAt?: number | null;
  /** When the agent continues by itself, a minute after the reset; none: it waits for you. */
  continueAt?: number | null;
}

/** One project in the terminal's command menu (a package.json, a Cargo.toml, a compose file…): its title and each command with the command line that runs it from the checkout root. */
export interface Scripts {
  title: string;
  scripts: [string, string][];
}

/** A checkout's terminal: the main checkout's is shared by every branch on it, each worktree has its own. */
export interface ShellSnapshot {
  /** Canonical checkout path, the terminal's key. */
  cwd: string;
  /** Recent output, base64. */
  data: string;
  /** Bytes output so far; `shellData` events past it follow `data`. */
  end: number;
}

export interface WorktreeView {
  projectId: string;
  projectName: string;
  path: string;
  branch?: string | null;
  main: boolean;
  base?: string | null;
  ticket?: string | null;
  additions: number;
  deletions: number;
  /** Commits not in `base` yet: with `wip`, what a merge would carry. */
  ahead: number;
  /** Commits in `base` not in the branch yet. */
  behind: number;
  /** Files with uncommitted changes. */
  wip: number;
  agent?: AgentSession | null;
}

/** A skill or custom command of an agent CLI (`ai.skills`); `from` is "project", "personal" or its Claude Code plugin. */
export interface Skill {
  name: string;
  description: string;
  from: string;
}

export interface ModelInfo {
  id: string;
  label: string;
  /** Effort levels the model takes, lowest first. Empty: it takes none. */
  efforts: string[];
  /** The CLI runs this one when no model is passed. False for all when the CLI doesn't say. */
  isDefault: boolean;
  /** The effort the CLI runs it at when none is passed. Empty when the CLI doesn't say. */
  defaultEffort: string;
}

export interface ProviderInfo {
  id: string;
  name: string;
  mono: string;
  maker: string;
  bin?: string | null;
  methods: ConnectMethod[];
  effort: boolean;
  local: boolean;
  needsUrl: boolean;
  models: ModelInfo[];
}

export interface ProviderStatus {
  id: string;
  status: "connected" | "detected" | "none";
  cliPath?: string | null;
  /** The CLI found: `gemini` when Antigravity's `agy` is missing. */
  cliBin?: string | null;
  hasKey: boolean;
}

export interface AiCatalog {
  providers: { info: ProviderInfo; status: ProviderStatus | null; conf: ProviderConf | null }[];
  defaultProvider: string;
  routing: Record<string, Route>;
}

/** A repository of a linked GitHub, GitLab, Bitbucket or Gitea account, to clone. */
export interface GitHubRepo {
  fullName: string;
  description?: string | null;
  private: boolean;
  cloneUrl: string;
  sshUrl: string;
  fork: boolean;
  updatedAt?: string | null;
}

export interface PrSummary {
  number: number;
  title: string;
  head: string;
  /** Its head branch lives in a fork: a branch of the same name here is not it. */
  fork: boolean;
  base: string;
  state: "open" | "draft" | "merged" | "closed";
  author: string;
  /** The author's picture on the host, when it gives one. */
  authorAvatar?: string;
  mine: boolean;
  reviewRequested: boolean;
  updatedAt: string;
  url: string;
  /** Where it stands, as its host's list says it; missing when that list says nothing (closed ones, some hosts). */
  hint?: PrHint | null;
  /** `hint` is from the read before this one (`keepHints`). */
  hintKept?: boolean;
}

/** What a host's list says of an open pull request; each part missing when it doesn't tell. */
export interface PrHint {
  checks?: "pass" | "fail" | "run" | "none";
  review?: "approve" | "changes" | "none";
  conflict?: boolean;
  unresolved?: boolean;
  blocked?: PrDetail["blocked"];
}

/** A GitHub origin that is a fork, or that the user can't push to (`prs.list`). */
export interface PrFork {
  /** owner/repo of origin. */
  origin: string;
  /** owner/repo it was forked from. */
  parent?: string | null;
  canPush: boolean;
  /** Where its pull requests go, as picked (owner/repo); null until picked, which reads them on origin. */
  to?: string | null;
}

export interface Reaction {
  content: string;
  emoji: string;
  count: number;
  mine: boolean;
}

export interface PrComment {
  id: string;
  databaseId?: number | null;
  author: string;
  body: string;
  createdAt: string;
  reactions: Reaction[];
  /** The user wrote it. */
  mine: boolean;
  /** They may edit it: their own, and other people's too on some hosts. */
  canEdit: boolean;
}

export interface PrThread {
  id: string;
  path?: string | null;
  line?: number | null;
  /** `line` numbers the base, not the head: the comment is on a removed line. */
  old?: boolean;
  /** The code it was written on has changed since: its line no longer matches the diff. */
  outdated?: boolean;
  resolved: boolean;
  resolvable: boolean;
  snippet: string[];
  comments: PrComment[];
  /** A review's summary text, with the vote it came with. */
  review?: "approve" | "changes" | "comment" | null;
}

export interface PrDetail extends PrSummary {
  body: string;
  conflict: boolean;
  mergeable?: boolean | null;
  /** Why its host holds the merge back though it has no conflict; missing when it doesn't, or doesn't say. */
  blocked?: "behind" | "checks" | "review" | "threads" | "rules" | null;
  checks: { name: string; status: "pass" | "fail" | "run" | "wait"; url?: string | null }[];
  /** Some could not be read: `checks` isn't all of them. */
  checksUnread?: boolean;
  reviewers: { login: string; vote: "approve" | "changes" | "comment" | "pending" }[];
  threads: PrThread[];
  /** The commits its host diffs: the base's (its branch's tip, or where the head left it) and the head's. */
  baseSha: string;
  headSha: string;
}

export interface Ticket {
  key: string;
  /** The tracker's own id: Jira key, Trello card id, Asana task gid, Linear issue id, GitHub issue number. */
  id: string;
  /** Id of the connection it comes from; `owner/repo` for a GitHub issue. */
  conn: string;
  source: "jira" | "trello" | "asana" | "linear" | "github";
  title: string;
  kind: string;
  status: "todo" | "progress" | "review" | "ready" | "done";
  statusLabel: string;
  assignee: string;
  /** The assignee's picture as set in the tracker, when they set one. */
  assigneeAvatar?: string;
  mine: boolean;
  description: string;
  /** Jira's description as Atlassian Document Format. */
  doc?: AdfNode;
  criteria: { text: string; done: boolean }[];
  comments: number;
  /** When someone other than the user last commented, in UTC; missing when nobody else has or the tracker doesn't say (Asana). */
  othersCommentAt?: string;
  /** The user created it: its arrival is not news. Trello doesn't say. */
  byMe?: boolean;
  url: string;
  whereLabel: string;
  /** The Jira project, Trello board, Asana project, Linear team or GitHub repository it comes from. */
  place: string;
  /** Jira, Linear and GitHub labels. */
  labels?: string[];
  /** Linear label colors ("#eb5757"), by label name. */
  labelColors?: Record<string, string>;
  /** Jira fix versions ("Versions corrigées"), as named there, or the GitHub milestone. */
  fixVersions?: string[];
  /** Priority name: Jira's or Linear's, Asana's Priority field, a GitHub board's Priority field, or a Trello or GitHub label naming one. */
  priority?: string;
  /** Jira time left and original estimate, as Jira writes them ("3h", "1d 2h"). */
  timeRemaining?: string;
  timeEstimate?: string;
  /** Jira parent (epic or story). */
  parentKey?: string;
  parentTitle?: string;
  parentUrl?: string;
  /** The Jira sprint (the active one, else one to come) or Linear cycle it is in. */
  sprint?: string;
  /** Linear project name and page. */
  projectName?: string;
  projectUrl?: string;
  release: string;
  branch?: string | null;
  /** Project holding `branch` when it is another one linked to the same tracker. */
  branchProject?: string | null;
  /** How urgent `priority` is: 0 most, 4 least, 5 none. The list comes sorted by it. */
  priorityRank: number;
}

/** A status a ticket can move to: a Jira transition, Trello list, Asana section, Linear workflow state, GitHub project board column, or closing or reopening a GitHub issue. */
export interface StatusOption {
  id: string;
  name: string;
  status: Ticket["status"];
}

export interface Suggestion {
  key: string;
  kind: string;
  release: string;
  reason: string;
}

/** A ticket's title and description as AI rewrote them from its branch's work (Markdown; Jira's pictures and files as
 *  [[Picture]] and [[Files]] lines), and as AI read them, which saving checks the tracker still has. */
export interface TicketRewrite {
  title: string;
  body: string;
  oldTitle: string;
  oldBody: string;
}

/** AI's quick read of whether a branch meets its ticket's acceptance criteria, in the ticket's order. */
export interface CriteriaCheck {
  summary: string;
  criteria: { criterion: string; status: "met" | "partial" | "missing" | "unclear"; note: string }[];
}

export interface Analytics {
  rangeDays: number;
  /** Key figures as numbers. `value` null: no release in the range (lead time); `delta` null: none in the range before. */
  kpis: { id: "releases" | "leadTime" | "merges" | "commits"; value: number | null; delta: number | null }[];
  days: { date: string; weekend: boolean; total: number; authors: [string, number][]; subjects: string[] }[];
  releases: { project: string; version: string; shipped: string; features: number; fixes: number; leadDays: number; leadHours: number; aiPct: number; featureTitles: string[]; fixTitles: string[]; branches: string[] }[];
  /** Everyone who committed in the range and the one before, picked or not. `emails`: lowercased and sorted. */
  people: { name: string; emails: string[] }[];
}

export interface DayCommit {
  sha: string;
  author: string;
  subject: string;
  /** Empty when no branch holds it any more. */
  branch: string;
  project: string;
}

/** An amount of work, counted three ways; `hours` is the original estimate. */
export interface Work {
  tickets: number;
  points: number;
  hours: number;
}

/** A priority, issue type or label a ticket can be set to; `group`: the Linear label group, one label per group. */
export interface FieldOption {
  id: string;
  name: string;
  color?: string;
  group?: string;
}

/** What a Jira or Linear ticket's priority, type and labels can be set to; an empty list can't be changed here.
 * `sprint`, `parent`, `estimate`: whether its sprint or cycle, parent and original estimate can change. */
export interface TicketFields {
  priorities: FieldOption[];
  types: FieldOption[];
  labels: FieldOption[];
  sprint: boolean;
  parent: boolean;
  estimate: boolean;
}

/** A sprint, cycle or parent issue a ticket can go in or under. `key`: the parent's key; `note`: "Active", or when one to come starts. */
export interface Choice {
  id: string;
  key?: string;
  name: string;
  note?: string;
}

/** A ticket's comment; a Linear thread's first comment has its replies, oldest first. */
export interface TicketComment {
  id: string;
  author: string;
  /** Markdown; plain text from Asana. */
  body: string;
  /** Jira's comment as Atlassian Document Format. */
  doc?: AdfNode;
  createdAt: string;
  replies: TicketComment[];
  /** Emoji reactions, in the order first left; missing when none. */
  reactions?: CommentReaction[];
}

/** An emoji reaction on a ticket comment. `key`: the tracker's name for it ("+1", THUMBS_UP), what tickets.react takes
 *  back; `emoji`: the character, when the tracker gives it. */
export interface CommentReaction {
  key: string;
  emoji?: string;
  count: number;
  mine: boolean;
  /** Who left one, when the tracker says. */
  people?: string[];
}

/** A web link to lines of a file on origin's pages, from workspace.permalink. */
export interface Permalink {
  url: string;
  sha: string;
  /** The branch it took the commit from: the one asked, else the default branch. */
  branch: string;
}

/** The lines a link into origin points at, read from the clone (workspace.linkedLines). */
export interface LinkedLines {
  path: string;
  sha: string;
  start: number;
  end: number;
  lines: string[];
  /** Lines left out after the 40 shown. */
  more: number;
}

/** When a ticket was opened and by whom, and since when it has had its status; missing or empty when the tracker doesn't say. */
export interface TicketActivity {
  createdAt?: string | null;
  createdBy: string;
  statusAt?: string | null;
}

/** A file attached to a ticket; `id` is what `tickets.file` reads it by. */
export interface TicketFile {
  id: string;
  name: string;
  /** In bytes, when the tracker says. */
  size?: number;
}

export interface SprintTicket {
  key: string;
  title: string;
  url: string;
  kind: string;
  bug: boolean;
  assignee: string;
  status: Ticket["status"];
  statusLabel: string;
  /** Completed in this sprint. */
  completed: boolean;
  /** Dropped in this sprint ("Annulé"): out of its numbers. */
  cancelled: boolean;
  /** Came from an earlier sprint. */
  carried: boolean;
  /** Not completed and went on to a later sprint. */
  moved: boolean;
  /** Created after the sprint started. */
  added: boolean;
  points: number | null;
  estimate: number | null;
  remaining: number | null;
  /** Day it was completed, YYYY-MM-DD. */
  doneAt: string | null;
  /** First move to an in-progress, review or ready status (RFC 3339), from its Jira history. */
  startedAt: string | null;
  /** Hours from that start to done, when completed in this sprint; hours since it, while still open. */
  cycleHours: number | null;
  ageHours: number | null;
  /** Hours in each status after the start: progress, review, ready, waiting (on hold, blocked), and todo when sent back. */
  stages: Partial<Record<Stage, number>>;
  /** Commits and branches about it, in every project its Jira connection shows in. */
  code?: TicketCode;
}

/** Where a ticket's time after its start goes: its status bucket, or waiting while on hold or blocked. */
export type Stage = Ticket["status"] | "waiting";

export interface TicketCode {
  /** Newest first. */
  commits: { sha: string; date: string; author: string; subject: string; branch: string; project: string; projectId: string }[];
  /** `live`: still there; false for one deleted once merged. */
  branches: { name: string; project: string; projectId: string; live: boolean }[];
}

export interface SprintStat {
  id: number;
  name: string;
  state: "active" | "closed";
  goal: string;
  /** YYYY-MM-DD, UTC: start, planned end and the day it closed. */
  start: string;
  end: string;
  complete: string | null;
  /** Working days in it, and those begun so far. */
  workdays: number;
  workdaysDone: number;
  committed: Work;
  /** Its velocity. */
  completed: Work;
  scopeStart: Work;
  added: Work;
  carried: Work;
  /** Original and remaining estimate of the tickets not completed, in hours. */
  leftEstimate: number;
  leftRemaining: number;
  bugs: number;
  bugsFixed: number;
  /** Tickets dropped in it ("Annulé"), left out of its numbers. */
  cancelled: number;
  noPoints: number;
  noEstimate: number;
  unassigned: number;
  status: Partial<Record<Ticket["status"], number>>;
  /** Hours from start to done that half, and 85%, of its completed tickets took at most. */
  cycleMedian: number | null;
  cycleP85: number | null;
  people: { name: string; committed: Work; completed: Work; leftHours: number; bugsFixed: number }[];
  kinds: { name: string; committed: Work; completed: Work }[];
  /** `remaining` and `scope` at the end of each day, null on days still to come. */
  burndown: { date: string; weekend: boolean; remaining: Work | null; scope: Work | null; ideal: Work; done: string[] }[];
  tickets: SprintTicket[];
}

export interface SprintBoard {
  /** `<connection id>:<board id>`. */
  id: string;
  name: string;
  site: string;
  /** Oldest first. */
  sprints: SprintStat[];
}

/** A ticket done in the weeks the weekly view covers. */
export interface DoneTicket {
  key: string;
  title: string;
  url: string;
  source: "jira" | "trello" | "asana" | "linear" | "github";
  place: string;
  kind: string;
  /** Jira and GitHub labels. */
  labels?: string[];
  assignee: string;
  /** RFC 3339. */
  doneAt: string;
  created: string | null;
  points: number | null;
  /** Monday of its week, YYYY-MM-DD. */
  week: string;
  /** Hours from created to done. */
  leadHours: number | null;
}

export interface WeeklyReport {
  sources: string[];
  /** Oldest first; the last is this week, still running. `people`: (name, tickets done), most first. */
  weeks: { start: string; done: number; points: number; people: [string, number][] }[];
  /** Newest first. */
  tickets: DoneTicket[];
  points: boolean;
  errors: string[];
  syncedAt: string;
}

export interface SprintReport {
  /** Jira connections shown in the chosen projects. */
  connections: number;
  boards: SprintBoard[];
  /** Some ticket has story points; some has an estimate. */
  points: boolean;
  hours: boolean;
  /** Connections that failed while others answered. */
  errors: string[];
  syncedAt: string;
  /** Everyone tickets are assigned to, picked or not ("Unassigned" last). */
  assignees: string[];
}

/** A moment's terminal commands, run one after the other; `keepGoing`: the next still run after one fails. */
export interface Hook {
  commands: string[];
  keepGoing: boolean;
  off: boolean;
}

/** One command of a hook's run: what it printed (the end only) and its exit code; null when it could not start or ran too long. */
export interface HookStep {
  command: string;
  output: string;
  code: number | null;
}

/** A moment's last run since the app started. */
export interface HookRun {
  at: string;
  branch: string;
  ok: boolean;
  steps: HookStep[];
}

export type GitnetixEvent =
  | { type: "missed" }
  /** An MCP agent asked for the window (`app.open`): `app.takeOpen` says where to go. */
  | { type: "open" }
  | { type: "agentLine"; sessionId: string; line: LogLine }
  | { type: "agentStatus"; sessionId: string; status: AgentStatus }
  | { type: "agentTasks"; sessionId: string; tasks: AgentTask[] }
  | { type: "projectChanged"; projectId: string }
  | { type: "filesChanged"; projectId: string; branch: string | null }
  | { type: "configChanged" }
  | { type: "profileSwitched"; profile: UserProfile }
  | { type: "cleanupStep"; projectId: string; branch: string }
  | { type: "branchGone"; projectId: string; message: string }
  | { type: "conflictResolving"; projectId: string; files: string[] }
  | { type: "rebaseRun"; run: RebaseRun }
  | { type: "log"; entry: LogEntry }
  | { type: "hookRan"; projectId: string }
  | { type: "shellData"; cwd: string; tab: number; data: string; end: number }
  | { type: "shellExit"; cwd: string; tab: number }
  | { type: "dictationModel"; done: number; total: number }
  | { type: "overviewProgress"; projectId: string; done: number; total: number }
  | { type: "filesProgress"; projectId: string; done: number; total: number }
  | { type: "aiSignedOut"; provider: string }
  | { type: "githubSignedOut" }
  | { type: "remoteChanged"; projectId: string; event: string }
  | { type: "liveChanged" }
  | { type: "phonesChanged" }
  | { type: "keychainOpen" };
