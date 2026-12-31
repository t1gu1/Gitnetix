//! Persistent app state: projects, release metadata, profiles, AI setup,
//! templates and integration settings. One JSON file per user profile, written atomically.
//! Secrets never live here — see `secrets`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, RwLock};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::msg;
use crate::templates::{default_templates, Template, OLD_BODIES};

/// 2: conflicts left on the first default route moved to Sonnet 5.5 at medium effort (see `parse`).
pub const CONFIG_VERSION: u32 = 2;

/// Copied into every new worktree unless removed: ignored files a fresh checkout lacks.
/// A knowledge graph (graphify), Claude Code's local settings, local environment variables and their examples.
pub const DEFAULT_WORKTREE_FILES: &[&str] = &["graphify-out/", ".claude/settings.local.json", ".env", ".env.local", ".env.example", ".env.example.local"];

/// Keys this version doesn't know, saved by a newer one (a dev build next to the installed app, or before going back a
/// version): written back as they came, where dropping them would reset that version's settings.
pub type Newer = serde_json::Map<String, serde_json::Value>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    pub version: u32,
    pub projects: Vec<Project>,
    /// This profile's Git identity: Gitnetix commits with it in all its projects; none leaves it to the Git config.
    /// A list under its old name, so versions that kept several still read it: only the first counts.
    pub profiles: Vec<GitProfile>,
    pub ai: AiConfig,
    pub templates: Vec<Template>,
    pub integrations: Integrations,
    pub ui: UiPrefs,
    pub server: ServerConfig,
    /// Paths copied from the main checkout into each new worktree of every project, with the project's own.
    pub worktree_files: Vec<String>,
    /// Defaults already put in `worktree_files`: each is added once, so one removed stays removed.
    /// Empty in files saved before it, so those get every default.
    #[serde(default)]
    pub worktree_defaults_added: Vec<String>,
    /// Paths linked from the main checkout into each new worktree of every project, with the project's own.
    pub worktree_links: Vec<String>,
    /// What this install last synced with the Gitnetix account ([`crate::account::sync`]).
    pub account: crate::account::SyncState,
    /// This install's random id in usage statistics (usage.rs): tells a returning install from a new one, and nobody apart.
    pub usage_id: String,
    #[serde(flatten)]
    pub newer: Newer,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            version: CONFIG_VERSION,
            projects: Vec::new(),
            profiles: Vec::new(),
            ai: AiConfig::default(),
            templates: default_templates(),
            integrations: Integrations::default(),
            ui: UiPrefs::default(),
            server: ServerConfig::default(),
            worktree_files: DEFAULT_WORKTREE_FILES.iter().map(|f| f.to_string()).collect(),
            worktree_defaults_added: DEFAULT_WORKTREE_FILES.iter().map(|f| f.to_string()).collect(),
            worktree_links: Vec::new(),
            account: Default::default(),
            usage_id: String::new(),
            newer: Newer::new(),
        }
    }
}

impl Config {
    /// Clears the agent each project kept from its last pick, so its new agents follow the default AI. Its permission and ultracode stay.
    pub fn reset_agent_picks(&mut self) {
        for p in &mut self.projects {
            p.agent = Route { permission: p.agent.permission.take(), ultracode: p.agent.ultracode, ..Default::default() };
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub path: String,
    pub gen_lang: GenLangs,
    /// The template picked for this project, by kind ("commit" → its id). None: the enterprise's, then the profile's default.
    pub gen_template: BTreeMap<String, String>,
    pub releases: Vec<Release>,
    /// Branch name → what Gitnetix knows about it.
    pub branches: BTreeMap<String, BranchMeta>,
    /// Ticket key → release version it is planned for ("" = unplanned).
    pub ticket_releases: BTreeMap<String, String>,
    /// Commits whose message was written by AI (for analytics).
    pub ai_commits: Vec<String>,
    pub added_at: String,
    /// Closed from the project bar; still saved and listed on the welcome screen.
    pub hidden: bool,
    /// Versions forgotten with `releases.delete`; their branches are not re-imported.
    pub forgotten_releases: Vec<String>,
    /// Old branch name → what it was renamed to: stashes made before a rename still name the old one.
    pub renamed_branches: BTreeMap<String, String>,
    /// Merge dialog options, as last chosen.
    pub merge: MergePrefs,
    /// Commit button options.
    pub commit: CommitPrefs,
    /// What the other dialogs start with, set in the project's settings.
    pub dialogs: DialogPrefs,
    /// The agent last picked for this project. Empty = the profile's agent routing.
    pub agent: Route,
    /// Its agents keep their branches up to date by themselves (`templates::auto_rebase`), as ticked in the chat.
    pub auto_rebase: bool,
    /// Paths from the checkout root (ignored files git leaves out) copied from the main checkout into each new worktree.
    pub worktree_files: Vec<String>,
    /// Paths linked, not copied: the worktree reads and writes the main checkout's.
    pub worktree_links: Vec<String>,
    /// The types (branch prefixes) the new branch dialogs offer.
    pub branch_types: BranchTypes,
    /// Where pull requests go when origin is a GitHub fork, as last picked: unset reads them on origin.
    pub pr_repo: Option<PrRepo>,
    /// Terminal commands run at each moment (their ids in `hooks::label`), by moment id.
    pub hooks: BTreeMap<String, crate::hooks::Hook>,
    /// Ids of the projects that work with this one, each linking back: an agent here knows where they are and reads them when its work needs it.
    pub linked: Vec<String>,
    /// What this project holds, in one line, for the agents of the projects linked to it.
    pub description: String,
    #[serde(flatten)]
    pub newer: Newer,
}

/// Pull requests read and opened on `to` (origin's or the repository it was forked from) while origin is `origin`:
/// another origin since leaves them on origin. Both owner/repo.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PrRepo {
    pub origin: String,
    pub to: String,
    #[serde(flatten)]
    pub newer: Newer,
}

/// Two rows of six, Release in Build's slot, Build just past them. The UI's DEFAULT_TYPES: keep the two in step.
pub const DEFAULT_BRANCH_TYPES: &[&str] = &["feat", "fix", "refactor", "perf", "style", "test", "docs", "chore", "ci", "a11y", "poc", "release", "build"];

/// The new branch dialogs offer the first 12 of `list` (6 with `one_row`), in this order.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct BranchTypes {
    pub list: Vec<BranchType>,
    pub one_row: bool,
    /// Release tags start with "v" (`v2.4.0`); None follows the project's existing tags.
    pub tag_v: Option<bool>,
    #[serde(flatten)]
    pub newer: Newer,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct BranchType {
    /// The prefix (`feat`, `wip`), or `release` for the new release dialog.
    pub id: String,
    /// Keeps its place when a type is added.
    pub pinned: bool,
    #[serde(flatten)]
    pub newer: Newer,
}

impl Default for BranchTypes {
    fn default() -> Self {
        BranchTypes { list: DEFAULT_BRANCH_TYPES.iter().map(|id| BranchType { id: id.to_string(), ..Default::default() }).collect(), one_row: false, tag_v: None, newer: Newer::new() }
    }
}

impl BranchTypes {
    /// The type a new branch starts on: feat, or the first listed when it was removed. The UI's `firstType`.
    pub fn first(&self) -> String {
        match self.list.iter().find(|t| t.id == "feat").or_else(|| self.list.iter().find(|t| t.id != "release")) {
            Some(t) => t.id.clone(),
            None => "feat".into(),
        }
    }

    /// Adds `id` unless listed (in any case) in the first unpinned place: the unpinned ones from there move down one, past the
    /// pinned ones, which keep their places. The UI's `placed`: keep the two in step.
    pub fn add(&mut self, id: &str) {
        if self.list.iter().any(|t| t.id.eq_ignore_ascii_case(id)) {
            return;
        }
        let new = BranchType { id: id.to_string(), ..Default::default() };
        let mut free: std::collections::VecDeque<_> = std::iter::once(new).chain(self.list.iter().filter(|t| !t.pinned).cloned()).collect();
        let mut list: Vec<_> = self.list.iter().map(|t| if t.pinned { t.clone() } else { free.pop_front().unwrap() }).collect();
        list.extend(free);
        self.list = list;
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct MergePrefs {
    /// Squash the branch into one commit first.
    pub squash: bool,
    /// Who writes the squashed commit's message.
    pub squash_message: SquashMessage,
    /// Rebase and fast-forward instead of a merge commit.
    pub rebase: bool,
    pub delete_branch: bool,
    /// Push the target to origin after.
    pub push: bool,
    /// Let AI resolve the conflicts a merge, rebase, cherry-pick, revert or stash runs into, and carry on.
    pub resolve_conflicts: bool,
    /// For one call, never saved: what runs into conflicts stays stopped on them in the checkout, for the user to resolve.
    #[serde(skip)]
    pub by_hand: bool,
    #[serde(flatten)]
    pub newer: Newer,
}

impl Default for MergePrefs {
    fn default() -> Self {
        MergePrefs { squash: false, squash_message: SquashMessage::Branch, rebase: false, delete_branch: true, push: false, resolve_conflicts: true, by_hand: false, newer: Newer::new() }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum SquashMessage {
    /// "squash | <branch name>", then the squashed commits' subjects.
    #[default]
    Branch,
    /// Written by AI from the branch's changes, with the commit template.
    Ai,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct CommitPrefs {
    /// Push the branch after each commit.
    pub auto_push: bool,
    #[serde(flatten)]
    pub newer: Newer,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct DialogPrefs {
    /// How a worktree session ends: keep its branch to continue on, or merge it.
    pub finish: FinishWith,
    /// Switch to where the worktree's code lands once it is closed.
    pub finish_switch: bool,
    /// A new branch gets its own worktree instead of being switched to.
    pub new_worktree: bool,
    /// Start an AI agent on a new branch right away.
    pub new_agent: bool,
    /// Push the default branch and the tag when shipping a release.
    pub ship_push: bool,
    /// Let AI update the release's CHANGELOG.md before shipping it.
    pub ship_changelog: bool,
    /// Also delete a deleted branch on origin.
    pub delete_origin: bool,
    /// Also delete the cleaned-up behind branches on origin.
    pub cleanup_origin: bool,
    /// Show pictures and GitHub's HTML in pull requests, their comments and tickets (pictures only outside GitHub):
    /// pictures load from wherever they are hosted.
    pub pr_media: bool,
    #[serde(flatten)]
    pub newer: Newer,
}

impl Default for DialogPrefs {
    fn default() -> Self {
        DialogPrefs { finish: FinishWith::Merge, finish_switch: true, new_worktree: false, new_agent: false, ship_push: true, ship_changelog: true, delete_origin: false, cleanup_origin: true, pr_media: false, newer: Newer::new() }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum FinishWith {
    Continue,
    Merge,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct GenLangs {
    /// Whether the user picked any of them. 0.49 and older save English for all four, picked or not (see `parse`).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub picked: bool,
    /// Language codes ("fr"), or "spoken" for the language of the last dictation. Empty until picked: the app asks the
    /// first time AI writes for the project.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub commit: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub pr: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub release: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub ticket: String,
    #[serde(flatten)]
    pub newer: Newer,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ReleaseKind {
    #[default]
    Next,
    Hotfix,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Release {
    /// "2.4.0" (no leading v).
    pub version: String,
    pub kind: ReleaseKind,
    /// "release/2.4.0"
    pub branch: String,
    /// Branch it was cut from (usually main).
    pub base: String,
    pub created_at: String,
    pub shipped_at: Option<String>,
    pub tag: Option<String>,
    #[serde(flatten)]
    pub newer: Newer,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct BranchMeta {
    /// Branch type: "feat", "fix", "refactor", "perf", "style", "test", "docs", "chore", "ci", "a11y", "build" or "poc".
    pub kind: String,
    /// Release version this branch ships in.
    pub release: Option<String>,
    /// Branch it merges into when it is in no release (e.g. `dev`). Inferred from history when unset.
    pub parent: Option<String>,
    pub ticket: Option<String>,
    pub worktree: Option<String>,
    pub description: Option<String>,
    pub created_at: String,
    /// Reset onto a shipped release's commit, or made from a tag, to try an earlier release: the map keeps it in view,
    /// its line out of that release on the trunk, while it still sits there.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub from_shipped: bool,
    #[serde(flatten)]
    pub newer: Newer,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct GitProfile {
    pub name: String,
    pub email: String,
    pub sign: bool,
    /// Path to the SSH public key used for signing (`~/.ssh/id_ed25519.pub`).
    pub signing_key: Option<String>,
    #[serde(flatten)]
    pub newer: Newer,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ConnectMethod {
    #[default]
    Cli,
    Api,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct ProviderConf {
    pub method: ConnectMethod,
    pub model: String,
    pub effort: String,
    pub base_url: Option<String>,
    /// Set once a test call succeeded.
    pub connected: bool,
    #[serde(flatten)]
    pub newer: Newer,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Route {
    pub provider: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// Agents only: how their actions get approved (`agents::claude_permission`, `agents::copilot_permission`). None = Bypass.
    pub permission: Option<String>,
    /// Claude agents only: Claude Code's ultracode (standing workflow orchestration). None = off.
    pub ultracode: Option<bool>,
    #[serde(flatten)]
    pub newer: Newer,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AiConfig {
    pub default_provider: String,
    pub providers: BTreeMap<String, ProviderConf>,
    /// Task id (commit, branch, pr, ticket, release, conflict, agent, triage, dictation, analytics) → route.
    pub routing: BTreeMap<String, Route>,
    #[serde(flatten)]
    pub newer: Newer,
}

impl Default for AiConfig {
    fn default() -> Self {
        let mut providers = BTreeMap::new();
        providers.insert(
            "claude".into(),
            ProviderConf { method: ConnectMethod::Cli, model: "claude-sonnet-5-5".into(), effort: "medium".into(), ..Default::default() },
        );
        let mut routing = BTreeMap::new();
        let r = |m: &str, e: &str| Route { provider: Some("claude".into()), model: Some(m.into()), effort: Some(e.into()), ..Default::default() };
        routing.insert("commit".into(), r("claude-haiku-5-5", "low"));
        routing.insert("branch".into(), r("claude-haiku-5-5", "low"));
        routing.insert("pr".into(), r("claude-sonnet-5-5", "medium"));
        routing.insert("ticket".into(), r("claude-sonnet-5-5", "medium"));
        routing.insert("release".into(), r("claude-sonnet-5-5", "medium"));
        // As right as Opus 5.5 at high effort in the conflict benchmark (AI-13 to AI-21), and 23 to 41% faster.
        routing.insert("conflict".into(), r("claude-sonnet-5-5", "medium"));
        routing.insert("agent".into(), r("claude-opus-5-5", "xhigh"));
        routing.insert("triage".into(), r("claude-haiku-5-5", "low"));
        routing.insert("criteria".into(), r("claude-sonnet-5-5", "medium"));
        routing.insert("dictation".into(), r("claude-haiku-5-5", "low"));
        routing.insert("analytics".into(), r("claude-sonnet-5-5", "medium"));
        AiConfig { default_provider: "claude".into(), providers, routing, newer: Newer::new() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Integrations {
    /// GitHub API base, None = api.github.com. Token in keychain "github".
    pub github_api: Option<String>,
    pub github_connected: bool,
    /// Account signed in with "Sign in with GitHub"; None for a pasted token.
    pub github_user: Option<String>,
    /// Signed in with "Sign in with Azure DevOps". Tokens in keychain "azure".
    pub azure_connected: bool,
    pub azure_user: Option<String>,
    /// Tokens in keychain "gitlab", "bitbucket" and "gitea".
    pub gitlab: HostConf,
    pub bitbucket: HostConf,
    pub gitea: HostConf,
    /// One per Jira site or account. Older configs held a single object, for each tracker.
    #[serde(deserialize_with = "one_or_many")]
    pub jira: Vec<JiraConf>,
    #[serde(deserialize_with = "one_or_many")]
    pub trello: Vec<TrelloConf>,
    #[serde(deserialize_with = "one_or_many")]
    pub asana: Vec<AsanaConf>,
    pub linear: Vec<LinearConf>,
    #[serde(flatten)]
    pub newer: Newer,
}

impl Integrations {
    /// The `gitlab`, `bitbucket` or `gitea` connection.
    pub fn host_mut(&mut self, kind: &str) -> Option<&mut HostConf> {
        match kind {
            "gitlab" => Some(&mut self.gitlab),
            "bitbucket" => Some(&mut self.bitbucket),
            "gitea" => Some(&mut self.gitea),
            _ => None,
        }
    }
}

/// A GitLab, Bitbucket or Gitea connection.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct HostConf {
    /// The server, `https://gitlab.example.com`; None = gitlab.com or bitbucket.org. Gitea always has one.
    pub url: Option<String>,
    /// OAuth application registered on that server, to sign in there; also renews the tokens.
    pub client_id: Option<String>,
    pub connected: bool,
    pub user: Option<String>,
    #[serde(flatten)]
    pub newer: Newer,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct JiraConf {
    /// "" for the connection made before there could be several.
    pub id: String,
    /// https://yourteam.atlassian.net
    pub base_url: String,
    pub email: String,
    /// Optional JQL; defaults to open issues assigned to or reported by me.
    pub jql: Option<String>,
    /// Set when signed in with Atlassian (OAuth); `email` is unused then.
    pub cloud_id: Option<String>,
    /// Set for a scoped API token, which only works through api.atlassian.com.
    pub api_cloud_id: Option<String>,
    /// Jira project keys to show tickets from; empty = all.
    pub projects: Vec<String>,
    /// Gitnetix projects whose Tickets screen shows this connection; empty = all.
    pub repos: Vec<String>,
    #[serde(flatten)]
    pub newer: Newer,
}

/// A tracker connection; there can be several of each kind.
pub trait Connection {
    const KIND: &'static str;
    /// "" for the connection made before there could be several.
    fn id(&self) -> &str;
    /// Keychain key of this connection's token.
    fn secret(&self) -> String {
        if self.id().is_empty() { Self::KIND.into() } else { format!("{}.{}", Self::KIND, self.id()) }
    }
}

impl Connection for JiraConf {
    const KIND: &'static str = "jira";
    fn id(&self) -> &str {
        &self.id
    }
}

impl Connection for TrelloConf {
    const KIND: &'static str = "trello";
    fn id(&self) -> &str {
        &self.id
    }
}

impl Connection for AsanaConf {
    const KIND: &'static str = "asana";
    fn id(&self) -> &str {
        &self.id
    }
}

impl Connection for LinearConf {
    const KIND: &'static str = "linear";
    fn id(&self) -> &str {
        &self.id
    }
}

/// Replaces the connection with `item`'s id, or adds it.
pub fn upsert<T: Connection>(list: &mut Vec<T>, item: T) {
    match list.iter_mut().find(|x| x.id() == item.id()) {
        Some(x) => *x = item,
        None => list.push(item),
    }
}

/// Whether a connection limited to `repos` shows in project `id`.
pub fn shows_in(repos: &[String], id: &str) -> bool {
    repos.is_empty() || repos.iter().any(|r| r == id)
}

fn one_or_many<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(d: D) -> std::result::Result<Vec<T>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum OneOrMany<T> {
        Many(Vec<T>),
        One(Option<T>),
    }
    Ok(match OneOrMany::deserialize(d)? {
        OneOrMany::Many(v) => v,
        OneOrMany::One(o) => o.into_iter().collect(),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct TrelloConf {
    pub id: String,
    /// Unused when signed in with Trello.
    pub api_key: String,
    /// Boards to show the cards of; empty = the cards assigned to me. Older configs held one `boardId`.
    #[serde(alias = "boardId", deserialize_with = "one_or_many")]
    pub boards: Vec<String>,
    /// Signed in with Trello (OAuth): the keychain holds its tokens, not one pasted with `api_key`.
    pub oauth: bool,
    /// Gitnetix projects whose Tickets screen shows it; empty = all.
    pub repos: Vec<String>,
    #[serde(flatten)]
    pub newer: Newer,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AsanaConf {
    pub id: String,
    pub workspace_gid: String,
    /// Projects to show the tasks of; empty = the tasks assigned to me. Older configs held one `projectGid`.
    #[serde(alias = "projectGid", deserialize_with = "one_or_many")]
    pub projects: Vec<String>,
    /// Signed in with Asana (OAuth): the keychain holds its tokens, not a personal access token.
    pub oauth: bool,
    /// Gitnetix projects whose Tickets screen shows it; empty = all.
    pub repos: Vec<String>,
    #[serde(flatten)]
    pub newer: Newer,
}

/// A Linear workspace.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct LinearConf {
    pub id: String,
    /// Keys of the teams to show the issues of (`ENG`); empty = every team.
    pub teams: Vec<String>,
    /// Signed in with Linear (OAuth): the keychain holds its tokens, not a personal API key.
    pub oauth: bool,
    /// Gitnetix projects whose Tickets screen shows it; empty = all.
    pub repos: Vec<String>,
    #[serde(flatten)]
    pub newer: Newer,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct UiPrefs {
    pub language: String,
    pub theme: String,
    pub last_project: Option<String>,
    /// How the screens were left (pane widths, collapsed sections…), by key, as the UI wrote them.
    pub view: BTreeMap<String, String>,
    /// Animations the user turned off, by id (see the UI's list); every other one plays.
    pub animations_off: Vec<String>,
    /// The language the last dictation was mostly in: what the "spoken" generation language follows.
    pub spoken_language: Option<String>,
    /// AI rewrites each dictation into clear text, with the project's context, when a provider is set up.
    pub dictation_polish: bool,
    /// The first-run setup is still to show: set on a first launch only, so files from older versions read false.
    pub onboarding: bool,
    /// Usage statistics: the screens, dialogs and buttons used go to the Gitnetix server with `Config::usage_id`.
    /// Off, only `open-app` still goes (usage.rs).
    pub usage_stats: bool,
    #[serde(flatten)]
    pub newer: Newer,
}

impl Default for UiPrefs {
    fn default() -> Self {
        UiPrefs { language: "en".into(), theme: "gitnetix-bw".into(), last_project: None, view: BTreeMap::new(), animations_off: Vec::new(), spoken_language: None, dictation_polish: true, onboarding: false, usage_stats: true, newer: Newer::new() }
    }
}

/// The companion API on this computer (127.0.0.1), used by the MCP bridge and a browser on this computer.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ServerConfig {
    pub enabled: bool,
    pub port: u16,
    /// Bearer token required on every request.
    pub token: String,
    #[serde(flatten)]
    pub newer: Newer,
}

impl Default for ServerConfig {
    fn default() -> Self {
        ServerConfig { enabled: true, port: 7421, token: new_token(), newer: Newer::new() }
    }
}

pub fn new_token() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..12].to_string()
}

pub fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

/// Id of the profile made before there were profiles: its settings stay in config.json.
pub const FIRST_PROFILE: &str = "default";

/// The people or contexts sharing Gitnetix on this computer (work, personal…), each with its own
/// projects, connections, AI setup and settings file. In profiles.json, which older versions never
/// read: they keep using config.json, the first profile's settings.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Profiles {
    /// The profile Gitnetix opens on.
    pub active: String,
    pub list: Vec<UserProfile>,
    /// How the profiles pair with the Gitnetix account's ([`crate::account::sync`]).
    pub sync: ProfileSync,
    /// [`Relay`] by Gitnetix server: a dev build's on another server is its own, like the account's keychain items. A
    /// server missing takes it from the profiles, where 0.43 and older kept one each ([`Store::open`]).
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub relay: BTreeMap<String, Relay>,
    #[serde(flatten)]
    pub newer: Newer,
}

impl Default for Profiles {
    fn default() -> Self {
        Profiles { active: FIRST_PROFILE.into(), list: vec![UserProfile { id: FIRST_PROFILE.into(), name: "Default".into(), ..Default::default() }], sync: ProfileSync::default(), relay: BTreeMap::new(), newer: Newer::new() }
    }
}

/// What keeps this computer on a Gitnetix server's relay. The computer's switches, the same in every profile.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Relay {
    /// From anywhere: paired phones reach this computer (phone.rs).
    pub phones: bool,
    /// Live updates: the webhooks of the profile in use reach it (live.rs).
    pub live: bool,
    #[serde(flatten)]
    pub newer: Newer,
}

/// The profiles as the Gitnetix account keeps them, by the key each has there: its id differs on each computer.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct ProfileSync {
    /// The account these keys are with: another account pairs the profiles again.
    pub user: String,
    /// Account key by profile id.
    pub keys: BTreeMap<String, String>,
    /// The account's list after the last sync: tells a profile deleted here from one added on another computer.
    pub known: Vec<SyncedProfile>,
    #[serde(flatten)]
    pub newer: Newer,
}

/// A profile on the Gitnetix account: its key there, and what shows of it on every computer.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncedProfile {
    pub key: String,
    pub name: String,
    pub avatar: String,
    pub hue: Option<u16>,
    #[serde(flatten)]
    pub newer: Newer,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct UserProfile {
    pub id: String,
    pub name: String,
    /// An emoji, a photo as an image data URL, "gravatar:" and an email, or "" for the default avatar.
    pub avatar: String,
    /// Hue (0-359) of its color; none follows the theme's accent.
    pub hue: Option<u16>,
    #[serde(flatten)]
    pub newer: Newer,
}

/// Where profile `id`'s settings live.
fn profile_path(dir: &Path, id: &str) -> PathBuf {
    if id == FIRST_PROFILE { dir.join("config.json") } else { dir.join("profiles").join(format!("{id}.json")) }
}

fn load_profiles(dir: &Path) -> Profiles {
    std::fs::read_to_string(dir.join("profiles.json")).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

/// This computer on `server`'s relay as profiles.json has it. 0.43 and older kept each switch in each profile's account
/// state: on in one of them is on for the computer, saved then. Both off stay unsaved, so a fresh folder gets no
/// profiles.json.
fn relay_of(dir: &Path, server: &str) -> Result<Relay> {
    let mut profiles = load_profiles(dir);
    if let Some(r) = profiles.relay.get(server) {
        return Ok(r.clone());
    }
    let configs: Vec<Config> = profiles.list.iter().filter_map(|p| read_config(&profile_path(dir, &p.id)).ok()).collect();
    let was_on = |name: &str| configs.iter().any(|c| c.account.newer.get(name).and_then(|v| v.as_bool()) == Some(true));
    let r = Relay { phones: was_on("phones"), live: was_on("live"), ..Default::default() };
    if r.phones || r.live {
        profiles.relay.insert(server.into(), r.clone());
        save(&dir.join("profiles.json"), &profiles)?;
    }
    Ok(r)
}

/// The settings file of the profile Gitnetix opens on.
pub fn active_config_path(dir: &Path) -> PathBuf {
    profile_path(dir, &load_profiles(dir).active)
}

/// Where config, logs and (without keychain) secrets live.
pub fn data_dir() -> PathBuf {
    if let Ok(p) = std::env::var("GITNETIX_HOME") {
        return PathBuf::from(p);
    }
    dirs::config_dir().unwrap_or_else(|| PathBuf::from(".")).join("gitnetix")
}

/// Write a file only its owner can read: it holds the companion token, agent logs or secrets.
pub fn write_private(path: &Path, contents: impl AsRef<[u8]>) -> std::io::Result<()> {
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        opts.mode(0o600);
        // The mode applies on create only; a file left from an older version keeps its own.
        if path.exists() {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        }
    }
    std::io::Write::write_all(&mut opts.open(path)?, contents.as_ref())
}

pub struct Store {
    dir: PathBuf,
    /// The profile whose settings `data` holds.
    active: Mutex<String>,
    data: RwLock<Config>,
    /// The file as this process last read or wrote it. Another instance on the same folder (a dev
    /// build next to the installed app) writes it too: a different stamp means take theirs in first.
    seen: Mutex<Option<Stamp>>,
    /// `profiles.json` as [`Store::follow`] last looked at it.
    profiles_seen: Mutex<Option<Stamp>>,
    /// [`Profiles::relay`] for this app's server, kept here: every frame from a phone reads it.
    relay: Mutex<Relay>,
}

/// Modification time and size of a file.
type Stamp = (SystemTime, u64);

fn stamp(path: &Path) -> Option<Stamp> {
    let m = std::fs::metadata(path).ok()?;
    Some((m.modified().ok()?, m.len()))
}

/// Returns the stamp of what it wrote.
fn save(path: &Path, cfg: &impl Serialize) -> Result<Option<Stamp>> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    // One temp file per process: two instances saving at once would mix their writes in a shared one.
    let tmp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    write_private(&tmp, serde_json::to_string_pretty(cfg)?)?;
    // Before the rename: a save by another instance right after it then still reads as theirs.
    let saved = stamp(&tmp);
    std::fs::rename(&tmp, path)?;
    Ok(saved)
}

/// A config file, with templates and worktree files added since it was written and unedited default templates brought up to date.
fn parse(raw: &str) -> Result<Config> {
    let mut cfg: Config = serde_json::from_str(raw)?;
    // Kinds added since the config was written get their default templates, all of them, and
    // defaults never edited get the body this version ships.
    let kinds: Vec<String> = cfg.templates.iter().map(|x| x.kind.clone()).collect();
    for t in default_templates() {
        if let Some(x) = cfg.templates.iter_mut().find(|x| x.id == t.id && OLD_BODIES.contains(&(&*x.id, &*x.body))) {
            x.body = t.body.clone();
        }
        if !kinds.contains(&t.kind) {
            cfg.templates.push(t);
        }
    }
    for f in DEFAULT_WORKTREE_FILES.iter().map(|f| f.to_string()) {
        if !cfg.worktree_defaults_added.contains(&f) {
            if !cfg.worktree_files.contains(&f) {
                cfg.worktree_files.push(f.clone());
            }
            cfg.worktree_defaults_added.push(f);
        }
    }
    // The agent picks used to live in view state, one per project: move each into its project, once.
    let picks: Vec<String> = cfg.ui.view.keys().filter(|k| k.starts_with(AGENT_PICK_PREFIX)).cloned().collect();
    for key in picks {
        let raw = cfg.ui.view.remove(&key).unwrap_or_default();
        let id = &key[AGENT_PICK_PREFIX.len()..];
        if let (Ok(route), Some(p)) = (serde_json::from_str::<Route>(&raw), cfg.projects.iter_mut().find(|p| p.id == id)) {
            if p.agent == Route::default() {
                p.agent = route;
            }
        }
    }
    // The English 0.49 and older saved for every project is nobody's pick: the app asks for the project's language.
    for g in cfg.projects.iter_mut().map(|p| &mut p.gen_lang) {
        if !g.picked && [&g.commit, &g.pr, &g.release, &g.ticket].iter().all(|l| *l == "en") {
            *g = GenLangs { newer: std::mem::take(&mut g.newer), ..Default::default() };
        }
    }
    // Conflicts still on the first default route get today's, once: one picked again later stays.
    if cfg.version < 2 {
        let first = Route { provider: Some("claude".into()), model: Some("claude-opus-5-5".into()), effort: Some("high".into()), ..Default::default() };
        if cfg.ai.routing.get("conflict") == Some(&first) {
            cfg.ai.routing.insert("conflict".into(), AiConfig::default().routing["conflict"].clone());
        }
    }
    // Never lowered: a newer version's own upgrades must not run again.
    cfg.version = cfg.version.max(CONFIG_VERSION);
    Ok(cfg)
}

/// View-state key prefix of the agent picks kept before they moved to `Project::agent`.
const AGENT_PICK_PREFIX: &str = "gnx.agentPick.";

/// The settings at `path`; defaults when there is no file yet.
fn read_config(path: &Path) -> Result<Config> {
    if path.exists() { parse(&std::fs::read_to_string(path)?) } else { Ok(Config::default()) }
}

impl Store {
    pub fn open(dir: &Path) -> Result<Store> {
        std::fs::create_dir_all(dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            // Best effort: a GITNETIX_HOME owned by someone else must still open.
            let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
        }
        let active = load_profiles(dir).active;
        let path = profile_path(dir, &active);
        // Nothing saved yet, not even another profile: a first launch.
        let fresh = !path.exists() && !dir.join("profiles.json").exists();
        let mut data = read_config(&path)?;
        data.ui.onboarding |= fresh;
        let seen = save(&path, &data)?;
        crate::secrets::use_profile(&active);
        let relay = Mutex::new(relay_of(dir, &crate::account::server())?);
        let profiles_seen = Mutex::new(stamp(&dir.join("profiles.json")));
        Ok(Store { dir: dir.to_path_buf(), active: Mutex::new(active), data: RwLock::new(data), seen: Mutex::new(seen), profiles_seen, relay })
    }

    /// From anywhere on this app's server, for every profile ([`Relay`]).
    pub fn phones(&self) -> bool {
        self.relay.lock().unwrap().phones
    }

    /// Live updates on this app's server, for every profile ([`Relay`]).
    pub fn live(&self) -> bool {
        self.relay.lock().unwrap().live
    }

    /// Changes this computer's switches on this app's server, for every profile.
    pub fn set_relay(&self, f: impl FnOnce(&mut Relay)) -> Result<()> {
        // Under the lock: profile changes are read-modify-writes of profiles.json.
        let _g = self.data.write().expect("config lock");
        let mut profiles = load_profiles(&self.dir);
        let r = profiles.relay.entry(crate::account::server()).or_insert_with(|| self.relay.lock().unwrap().clone());
        f(r);
        let r = r.clone();
        save(&self.dir.join("profiles.json"), &profiles)?;
        *self.relay.lock().unwrap() = r;
        Ok(())
    }

    /// Move to the profile another instance on the same folder switched to: the profile is the app's, not a window's.
    /// Returns that profile when it moved.
    pub fn follow(&self) -> Option<UserProfile> {
        let path = self.dir.join("profiles.json");
        let now = stamp(&path);
        {
            let mut seen = self.profiles_seen.lock().unwrap();
            if now == *seen {
                return None;
            }
            *seen = now;
        }
        let mut g = self.data.write().expect("config lock");
        let profiles = load_profiles(&self.dir);
        if let Some(r) = profiles.relay.get(&crate::account::server()) {
            *self.relay.lock().unwrap() = r.clone();
        }
        if profiles.active == self.active() {
            return None;
        }
        let profile = profiles.list.into_iter().find(|p| p.id == profiles.active)?;
        let path = profile_path(&self.dir, &profile.id);
        let next = read_config(&path).ok()?;
        *self.seen.lock().unwrap() = stamp(&path);
        *self.active.lock().unwrap() = profile.id.clone();
        *g = next;
        crate::secrets::use_profile(&profile.id);
        Some(profile)
    }

    /// Change the settings of every profile but the active one, each saved when `f` says it changed them.
    pub fn update_others(&self, f: impl Fn(&mut Config) -> bool) -> Result<()> {
        // Under the lock, like every other profile change.
        let _g = self.data.write().expect("config lock");
        let active = self.active();
        for p in load_profiles(&self.dir).list.iter().filter(|p| p.id != active) {
            let path = profile_path(&self.dir, &p.id);
            // Unreadable: left as it is.
            let Ok(mut cfg) = read_config(&path) else { continue };
            if f(&mut cfg) {
                save(&path, &cfg)?;
            }
        }
        Ok(())
    }

    /// The active profile's settings file.
    fn path(&self) -> PathBuf {
        profile_path(&self.dir, &self.active.lock().unwrap())
    }

    pub fn active(&self) -> String {
        self.active.lock().unwrap().clone()
    }

    /// Every profile, the one in use here as the active one.
    pub fn profiles(&self) -> Profiles {
        Profiles { active: self.active(), ..load_profiles(&self.dir) }
    }

    /// Profile `id`'s settings.
    pub fn profile_config(&self, id: &str) -> Result<Config> {
        if id == self.active() {
            return Ok(self.snapshot());
        }
        if !load_profiles(&self.dir).list.iter().any(|p| p.id == id) {
            return Err(Error::NotFound(msg!("profile {id}", id)));
        }
        read_config(&profile_path(&self.dir, id))
    }

    /// Load profile `id`'s settings in place of the current ones, and open on it from now on.
    pub fn switch(&self, id: &str) -> Result<()> {
        // Under the lock: profile changes are read-modify-writes of profiles.json.
        let mut g = self.data.write().expect("config lock");
        if id == self.active() {
            return Ok(());
        }
        let mut profiles = load_profiles(&self.dir);
        if !profiles.list.iter().any(|p| p.id == id) {
            return Err(Error::NotFound(msg!("profile {id}", id)));
        }
        let path = profile_path(&self.dir, id);
        let mut next = read_config(&path)?;
        // The companion API belongs to the computer, not to a profile: the paired phone stays paired.
        next.server = g.server.clone();
        let seen = save(&path, &next)?;
        profiles.active = id.into();
        save(&self.dir.join("profiles.json"), &profiles)?;
        *self.active.lock().unwrap() = id.into();
        *self.seen.lock().unwrap() = seen;
        *g = next;
        crate::secrets::use_profile(id);
        Ok(())
    }

    /// Add profile `p` with settings `data`.
    pub fn add_profile(&self, p: UserProfile, mut data: Config) -> Result<()> {
        let g = self.data.write().expect("config lock");
        data.server = g.server.clone();
        save(&profile_path(&self.dir, &p.id), &data)?;
        let mut profiles = load_profiles(&self.dir);
        profiles.list.push(p);
        save(&self.dir.join("profiles.json"), &profiles)?;
        Ok(())
    }

    /// Rename profile `p.id` or change its avatar.
    pub fn update_profile(&self, p: UserProfile) -> Result<()> {
        let _g = self.data.write().expect("config lock");
        let mut profiles = load_profiles(&self.dir);
        let x = profiles.list.iter_mut().find(|x| x.id == p.id).ok_or_else(|| Error::NotFound(msg!("profile {id}", id = p.id)))?;
        *x = UserProfile { newer: std::mem::take(&mut x.newer), ..p };
        save(&self.dir.join("profiles.json"), &profiles)?;
        Ok(())
    }

    /// Forget profile `id`, which must not be the one in use, and delete its settings file. Returns what they were.
    pub fn remove_profile(&self, id: &str) -> Result<Config> {
        let _g = self.data.write().expect("config lock");
        if id == self.active() {
            return Err(Error::Invalid(msg!("Switch to another profile before deleting this one")));
        }
        let mut profiles = load_profiles(&self.dir);
        if !profiles.list.iter().any(|p| p.id == id) {
            return Err(Error::NotFound(msg!("profile {id}", id)));
        }
        profiles.list.retain(|p| p.id != id);
        if profiles.active == id {
            profiles.active = self.active();
        }
        let path = profile_path(&self.dir, id);
        // Unreadable settings still go: only the tokens they point to are lost track of.
        let data = read_config(&path).unwrap_or_default();
        save(&self.dir.join("profiles.json"), &profiles)?;
        let _ = std::fs::remove_file(&path);
        Ok(data)
    }

    pub fn read<R>(&self, f: impl FnOnce(&Config) -> R) -> R {
        if stamp(&self.path()) != *self.seen.lock().unwrap() {
            // Never waits: while anyone reads (this thread included) the next read takes it in.
            if let Ok(mut g) = self.data.try_write() {
                self.take_in(&mut g);
            }
        }
        f(&self.data.read().expect("config lock"))
    }

    /// Mutate and persist, on top of what another instance saved meanwhile. Saved under the lock: concurrent saves would share the temp file.
    pub fn write<R>(&self, f: impl FnOnce(&mut Config) -> Result<R>) -> Result<R> {
        let g = self.data.write().expect("config lock");
        self.write_active(g, f)
    }

    /// [`Store::write`] on profile `id`'s settings, loaded or not.
    pub fn write_profile<R>(&self, id: &str, f: impl FnOnce(&mut Config) -> Result<R>) -> Result<R> {
        let g = self.data.write().expect("config lock");
        if id == self.active() {
            return self.write_active(g, f);
        }
        if !load_profiles(&self.dir).list.iter().any(|p| p.id == id) {
            return Err(Error::NotFound(msg!("profile {id}", id)));
        }
        let path = profile_path(&self.dir, id);
        let mut cfg = read_config(&path)?;
        let r = f(&mut cfg)?;
        save(&path, &cfg)?;
        Ok(r)
    }

    /// Change how the profiles pair with the account.
    pub fn write_profile_sync(&self, f: impl FnOnce(&mut ProfileSync)) -> Result<()> {
        let _g = self.data.write().expect("config lock");
        let mut profiles = load_profiles(&self.dir);
        f(&mut profiles.sync);
        save(&self.dir.join("profiles.json"), &profiles)?;
        Ok(())
    }

    fn write_active<R>(&self, mut g: std::sync::RwLockWriteGuard<'_, Config>, f: impl FnOnce(&mut Config) -> Result<R>) -> Result<R> {
        self.take_in(&mut g);
        let r = f(&mut g)?;
        let saved = save(&self.path(), &*g)?;
        *self.seen.lock().unwrap() = saved;
        Ok(r)
    }

    /// Replace `cfg` (held under the write lock) with the file when another instance saved it since. Kept as is when unreadable.
    fn take_in(&self, cfg: &mut Config) {
        let path = self.path();
        let mut seen = self.seen.lock().unwrap();
        let now = stamp(&path);
        if now == *seen {
            return;
        }
        if let Some(theirs) = std::fs::read_to_string(&path).ok().and_then(|raw| parse(&raw).ok()) {
            *cfg = theirs;
            *seen = now;
        }
    }

    pub fn snapshot(&self) -> Config {
        self.read(|c| c.clone())
    }

    pub fn project(&self, id: &str) -> Result<Project> {
        self.read(|c| c.projects.iter().find(|p| p.id == id).cloned())
            .ok_or_else(|| Error::NotFound(msg!("project {id}", id)))
    }

    pub fn with_project<R>(&self, id: &str, f: impl FnOnce(&mut Project) -> Result<R>) -> Result<R> {
        self.write(|c| {
            let p = c
                .projects
                .iter_mut()
                .find(|p| p.id == id)
                .ok_or_else(|| Error::NotFound(msg!("project {id}", id)))?;
            f(p)
        })
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn write_private_is_owner_only_even_over_an_old_file() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("config.json");
        std::fs::write(&f, "old").unwrap();
        std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o644)).unwrap();
        super::write_private(&f, "new").unwrap();
        assert_eq!(std::fs::metadata(&f).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "new");
    }

    #[test]
    fn only_a_first_launch_gets_the_first_run_setup() {
        let onboarding = |dir: &std::path::Path| super::Store::open(dir).unwrap().read(|c| c.ui.onboarding);
        let fresh = tempfile::tempdir().unwrap();
        assert!(onboarding(fresh.path()));
        assert!(onboarding(fresh.path()), "shows again until it is finished");
        super::Store::open(fresh.path()).unwrap().write(|c| Ok(c.ui.onboarding = false)).unwrap();
        assert!(!onboarding(fresh.path()));
        // Saved by a version without the setup: the user already went through the app.
        let old = tempfile::tempdir().unwrap();
        std::fs::write(old.path().join("config.json"), r#"{"projects":[]}"#).unwrap();
        assert!(!onboarding(old.path()));
    }

    #[test]
    fn unedited_default_templates_get_todays_body() {
        let dir = tempfile::tempdir().unwrap();
        let open = |id: &str, body: &str| {
            let cfg = serde_json::json!({ "templates": [{ "id": id, "kind": id, "name": "Default", "isDefault": true, "body": body }] });
            std::fs::write(dir.path().join("config.json"), cfg.to_string()).unwrap();
            super::Store::open(dir.path()).unwrap().read(|c| c.templates.iter().find(|t| t.id == id).unwrap().body.clone())
        };
        let today = |id: &str| crate::templates::default_templates().into_iter().find(|t| t.id == id).unwrap().body;
        for &(id, old) in crate::templates::OLD_BODIES {
            assert_eq!(open(id, old), today(id));
        }
        assert_eq!(open("changelog", "Edited."), "Edited.");
    }

    #[test]
    fn configs_from_before_a_kind_get_all_its_default_templates() {
        let dir = tempfile::tempdir().unwrap();
        let mine = serde_json::json!({ "templates": [{ "id": "mine", "kind": "commit", "name": "Mine", "isDefault": true, "body": "Edited." }] });
        std::fs::write(dir.path().join("config.json"), mine.to_string()).unwrap();
        let tickets = super::Store::open(dir.path()).unwrap().read(|c| c.templates.iter().filter(|t| t.kind == "ticket").map(|t| t.id.clone()).collect::<Vec<_>>());
        assert_eq!(tickets, ["ticket-feature", "ticket-task", "ticket-bug"]);
        let commits = super::Store::open(dir.path()).unwrap().read(|c| c.templates.iter().filter(|t| t.kind == "commit").count());
        assert_eq!(commits, 1, "a kind the config has keeps its own templates only");
    }

    #[test]
    fn configs_from_before_global_skills_get_unslop_on() {
        let dir = tempfile::tempdir().unwrap();
        let globals = |templates: serde_json::Value| {
            std::fs::write(dir.path().join("config.json"), serde_json::json!({ "templates": templates }).to_string()).unwrap();
            super::Store::open(dir.path()).unwrap().read(|c| c.templates.iter().filter(|t| t.kind == "global").map(|t| (t.id.clone(), t.is_default)).collect::<Vec<_>>())
        };
        let old = serde_json::json!([{ "id": "commit-conv", "kind": "commit", "name": "Mine", "isDefault": true, "body": "Edited." }]);
        assert_eq!(globals(old), [("unslop".to_string(), true)]);
        let off = serde_json::json!([{ "id": "unslop", "kind": "global", "name": "Unslop", "isDefault": false, "body": "Edited." }]);
        assert_eq!(globals(off), [("unslop".to_string(), false)], "a skill turned off stays off");
    }

    #[test]
    fn default_worktree_files_are_added_once() {
        let dir = tempfile::tempdir().unwrap();
        let files = || super::Store::open(dir.path()).unwrap().read(|c| c.worktree_files.clone());
        // Saved before the defaults, with its own list: kept, defaults added after it.
        std::fs::write(dir.path().join("config.json"), r#"{"worktreeFiles":["data/", ".env"]}"#).unwrap();
        assert_eq!(files(), ["data/", ".env", "graphify-out/", ".claude/settings.local.json", ".env.local", ".env.example", ".env.example.local"]);
        // Removed ones stay removed.
        super::Store::open(dir.path()).unwrap().write(|c| Ok(c.worktree_files = vec!["data/".into()])).unwrap();
        assert_eq!(files(), ["data/"]);
        // A new profile starts with them, and removing them sticks too.
        let fresh = tempfile::tempdir().unwrap();
        let store = super::Store::open(fresh.path()).unwrap();
        assert_eq!(store.read(|c| c.worktree_files.clone()), super::DEFAULT_WORKTREE_FILES);
        store.write(|c| Ok(c.worktree_files.clear())).unwrap();
        assert!(super::Store::open(fresh.path()).unwrap().read(|c| c.worktree_files.is_empty()));
    }

    #[test]
    fn agent_picks_in_view_state_move_into_their_project_once() {
        let raw = serde_json::json!({
            "projects": [
                { "id": "p1", "name": "a", "path": "/a" },
                { "id": "p2", "name": "b", "path": "/b", "agent": { "provider": "claude" } }
            ],
            "ui": { "view": {
                "gnx.agentPick.p1": "{\"provider\":\"copilot\",\"model\":\"gpt-5\",\"ultracode\":false}",
                "gnx.agentPick.p2": "{\"provider\":\"copilot\"}",
                "gnx.tickets.mine": "true"
            } }
        });
        let cfg = super::parse(&raw.to_string()).unwrap();
        let p1 = &cfg.projects[0].agent;
        assert_eq!((p1.provider.as_deref(), p1.model.as_deref(), p1.ultracode), (Some("copilot"), Some("gpt-5"), Some(false)));
        assert_eq!(cfg.projects[1].agent.provider.as_deref(), Some("claude"), "a pick already on the project wins");
        assert!(!cfg.ui.view.keys().any(|k| k.starts_with("gnx.agentPick.")));
        assert_eq!(cfg.ui.view.get("gnx.tickets.mine").map(String::as_str), Some("true"));
    }

    #[test]
    fn languages_nobody_picked_are_left_to_ask_for() {
        let dir = tempfile::tempdir().unwrap();
        let langs = |saved: serde_json::Value| {
            let cfg = serde_json::json!({ "projects": [{ "id": "p1", "genLang": saved }] });
            std::fs::write(dir.path().join("config.json"), cfg.to_string()).unwrap();
            let g = super::Store::open(dir.path()).unwrap().read(|c| c.projects[0].gen_lang.clone());
            [g.commit, g.pr, g.release, g.ticket].join(" ")
        };
        let all = |l: &str| serde_json::json!({ "commit": l, "pr": l, "release": l, "ticket": l });
        assert_eq!(langs(all("en")).trim(), "", "the default of 0.49 and older");
        assert_eq!(langs(all("fr")), "fr fr fr fr");
        assert_eq!(langs(serde_json::json!({ "commit": "en", "pr": "en", "release": "en", "ticket": "fr" })), "en en en fr", "one of them picked by hand");
        assert_eq!(langs(serde_json::json!({ "picked": true, "commit": "en", "pr": "en", "release": "en", "ticket": "en" })), "en en en en", "English picked");
        let new = serde_json::to_value(super::Project::default()).unwrap();
        assert_eq!(new["genLang"], serde_json::json!({}), "none saved: older versions read their own default");
    }

    #[test]
    fn conflicts_left_on_the_first_default_route_move_to_todays_once() {
        let dir = tempfile::tempdir().unwrap();
        let conflict = || super::Store::open(dir.path()).unwrap().read(|c| c.ai.routing.get("conflict").map(|r| format!("{} {}", r.model.as_deref().unwrap_or(""), r.effort.as_deref().unwrap_or(""))));
        let saved = |version: u32, effort: &str| {
            let cfg = serde_json::json!({ "version": version, "ai": { "routing": { "conflict": { "provider": "claude", "model": "claude-opus-5-5", "effort": effort } } } });
            std::fs::write(dir.path().join("config.json"), cfg.to_string()).unwrap();
        };
        assert_eq!(conflict().as_deref(), Some("claude-sonnet-5-5 medium"), "a new config starts on today's route");
        saved(1, "high");
        assert_eq!(conflict().as_deref(), Some("claude-sonnet-5-5 medium"), "left on the first default: moved");
        // Picked again once moved: the file now says version 2, so it stays.
        let opus = super::Route { provider: Some("claude".into()), model: Some("claude-opus-5-5".into()), effort: Some("high".into()), ..Default::default() };
        super::Store::open(dir.path()).unwrap().write(|c| Ok(c.ai.routing.insert("conflict".into(), opus))).unwrap();
        assert_eq!(conflict().as_deref(), Some("claude-opus-5-5 high"));
        saved(1, "xhigh");
        assert_eq!(conflict().as_deref(), Some("claude-opus-5-5 xhigh"), "picked by hand before the move: kept");
        saved(9, "high");
        assert_eq!(super::Store::open(dir.path()).unwrap().read(|c| c.version), 9, "a newer version's number stays");
    }

    #[test]
    fn concurrent_writes_keep_the_file_whole() {
        let dir = tempfile::tempdir().unwrap();
        let store = super::Store::open(dir.path()).unwrap();
        std::thread::scope(|s| {
            for i in 0..16 {
                let store = &store;
                s.spawn(move || {
                    for j in 0..20 {
                        store.write(|c| Ok(c.ui.view.insert(format!("k{i}-{j}"), "x".repeat(i * j)))).unwrap();
                    }
                });
            }
        });
        let reopened = super::Store::open(dir.path()).unwrap();
        assert_eq!(reopened.read(|c| c.ui.view.len()), 16 * 20);
    }

    #[test]
    fn settings_a_newer_version_saved_outlive_this_ones_saves() {
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str| serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(dir.path().join(name)).unwrap()).unwrap();
        std::fs::write(dir.path().join("profiles.json"), r#"{"active": "default", "list": [{"id": "default", "name": "Default", "fromNewer": 3}]}"#).unwrap();
        std::fs::write(
            dir.path().join("config.json"),
            r#"{"version": 2, "fromNewer": 1, "ui": {"theme": "dark", "fromNewer": [1, 2]},
                "projects": [{"id": "p1", "name": "demo", "fromNewer": {"a": true}, "hooks": {"branchCreated": {"commands": ["ls"], "fromNewer": "x"}}}]}"#,
        )
        .unwrap();
        let store = super::Store::open(dir.path()).unwrap();
        store.write(|c| Ok(c.ui.theme = "light".into())).unwrap();
        store.update_profile(super::UserProfile { id: "default".into(), name: "Me".into(), ..Default::default() }).unwrap();

        let config = file("config.json");
        assert_eq!((config["ui"]["theme"].as_str(), &config["fromNewer"]), (Some("light"), &serde_json::json!(1)));
        assert_eq!(config["ui"]["fromNewer"], serde_json::json!([1, 2]));
        assert_eq!(config["projects"][0]["fromNewer"], serde_json::json!({ "a": true }));
        assert_eq!(config["projects"][0]["hooks"]["branchCreated"]["fromNewer"], "x");
        let profile = &file("profiles.json")["list"][0];
        assert_eq!((profile["name"].as_str(), &profile["fromNewer"]), (Some("Me"), &serde_json::json!(3)));
    }

    /// 0.43 and older kept From anywhere and Live updates in each profile's account state. On in any profile, each is on
    /// for the computer after the update, saved in profiles.json; off in all of them, nothing is written.
    #[test]
    fn the_relay_switches_move_from_the_profiles_to_the_computer() {
        let dir = tempfile::tempdir().unwrap();
        let write = |name: &str, json: &str| {
            let path = dir.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, json).unwrap();
        };
        // As 0.43 left them: From anywhere on in the profile not in use, Live updates in the one in use.
        write("profiles.json", r#"{"active":"default","list":[{"id":"default","name":"Default"},{"id":"w1","name":"Work"}]}"#);
        write("config.json", r#"{"account":{"phones":false,"live":true}}"#);
        write("profiles/w1.json", r#"{"account":{"user":"u1","phones":true,"live":false}}"#);
        let s = super::Store::open(dir.path()).unwrap();
        assert!(s.phones() && s.live());
        let saved = super::load_profiles(dir.path()).relay;
        assert_eq!(saved.get(&crate::account::server()).map(|r| (r.phones, r.live)), Some((true, true)), "saved: the profiles' own no longer count");

        let off = tempfile::tempdir().unwrap();
        std::fs::write(off.path().join("config.json"), r#"{"account":{"phones":false,"live":false}}"#).unwrap();
        let s = super::Store::open(off.path()).unwrap();
        assert!(!s.phones() && !s.live());
        let fresh = tempfile::tempdir().unwrap();
        assert!(!super::Store::open(fresh.path()).unwrap().phones());
        assert!(!fresh.path().join("profiles.json").exists(), "off is the default: nothing written");
    }

    /// One switch for every profile: set in one, the same in the others, and in the next run.
    #[test]
    fn the_relay_switches_are_the_same_in_every_profile() {
        use super::{Config, Store, UserProfile, FIRST_PROFILE};
        let _turn = crate::secrets::test_turn();
        let dir = tempfile::tempdir().unwrap();
        let s = Store::open(dir.path()).unwrap();
        s.set_relay(|r| r.live = true).unwrap();
        s.add_profile(UserProfile { id: "w1".into(), name: "Work".into(), ..Default::default() }, Config::default()).unwrap();
        s.switch("w1").unwrap();
        assert!(s.live());
        s.set_relay(|r| r.phones = true).unwrap();
        s.switch(FIRST_PROFILE).unwrap();
        assert!(s.phones() && s.live());
        assert!(Store::open(dir.path()).unwrap().phones(), "kept for the next run");
        crate::secrets::use_profile(FIRST_PROFILE);
    }

    /// A dev build on another server shares this folder: its switches are its own, and the installed app's stay.
    #[test]
    fn the_relay_switches_of_another_server_are_its_own() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("profiles.json"), r#"{"active":"default","list":[{"id":"default","name":"Default"}],"relay":{"https://elsewhere.example":{"phones":true,"live":true}}}"#).unwrap();
        let s = super::Store::open(dir.path()).unwrap();
        assert!(!s.phones() && !s.live(), "on for another server only");
        s.set_relay(|r| r.phones = true).unwrap();
        s.set_relay(|r| r.phones = false).unwrap();
        let saved = super::load_profiles(dir.path()).relay;
        assert_eq!(saved.get("https://elsewhere.example").map(|r| (r.phones, r.live)), Some((true, true)));
        assert_eq!(saved.get(&crate::account::server()).map(|r| r.phones), Some(false));
    }

    /// Two copies of the app on one server and one folder (the installed app and the headless server): one turns a switch
    /// off, the other follows at its next call.
    #[test]
    fn the_relay_switches_follow_another_instance_on_the_same_folder() {
        let dir = tempfile::tempdir().unwrap();
        let (mine, theirs) = (super::Store::open(dir.path()).unwrap(), super::Store::open(dir.path()).unwrap());
        mine.set_relay(|r| (r.phones, r.live) = (true, true)).unwrap();
        assert_eq!(theirs.follow(), None, "same profile in use");
        assert!(theirs.phones() && theirs.live());
        theirs.set_relay(|r| r.live = false).unwrap();
        mine.follow();
        assert!(mine.phones() && !mine.live());
    }

    #[test]
    fn another_instance_on_the_same_folder_is_seen_and_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let (mine, theirs) = (super::Store::open(dir.path()).unwrap(), super::Store::open(dir.path()).unwrap());
        let set = |s: &super::Store, k: &str| s.write(|c| Ok(c.ui.view.insert(k.into(), "1".into()))).unwrap();
        let keys = |s: &super::Store| s.read(|c| c.ui.view.keys().cloned().collect::<Vec<_>>());
        set(&theirs, "a");
        assert_eq!(keys(&mine), ["a"]);
        // Written without reading first: theirs is taken in, then saved with mine.
        set(&theirs, "b");
        set(&mine, "c");
        assert_eq!(keys(&super::Store::open(dir.path()).unwrap()), ["a", "b", "c"]);
        assert_eq!(keys(&theirs), ["a", "b", "c"]);
    }

    #[test]
    fn each_profile_keeps_its_own_settings_and_config_json_the_first_ones() {
        use super::{Config, Project, Store, UserProfile, FIRST_PROFILE};
        let _turn = crate::secrets::test_turn();
        let dir = tempfile::tempdir().unwrap();
        let names = |s: &Store| s.read(|c| c.projects.iter().map(|p| p.name.clone()).collect::<Vec<_>>());
        let add = |s: &Store, name: &str| {
            s.write(|c| {
                c.projects.push(Project { name: name.into(), ..Default::default() });
                Ok(())
            })
            .unwrap()
        };
        let store = Store::open(dir.path()).unwrap();
        add(&store, "home");
        store
            .write(|c| {
                c.server.port = 7500;
                Ok(())
            })
            .unwrap();
        store.add_profile(UserProfile { id: "w1".into(), name: "Work".into(), ..Default::default() }, Config::default()).unwrap();
        store.switch("w1").unwrap();
        assert!(names(&store).is_empty());
        assert_eq!(store.read(|c| c.server.port), 7500, "the companion API stays the computer's");
        add(&store, "job");
        // What an older version reads, and rewrites without knowing profiles: the first profile's settings.
        let first: Config = serde_json::from_str(&std::fs::read_to_string(dir.path().join("config.json")).unwrap()).unwrap();
        assert_eq!(first.projects[0].name, "home");

        let reopened = Store::open(dir.path()).unwrap();
        assert_eq!(names(&reopened), ["job"], "opens on the profile last switched to");
        assert_eq!(reopened.profiles().list.len(), 2);
        assert!(reopened.remove_profile("w1").is_err(), "the profile in use stays");
        reopened.switch(FIRST_PROFILE).unwrap();
        assert_eq!(names(&reopened), ["home"]);
        assert_eq!(reopened.remove_profile("w1").unwrap().projects[0].name, "job");
        assert!(!dir.path().join("profiles").join("w1.json").exists());
        assert_eq!(reopened.profiles().list.len(), 1);
    }

    #[test]
    fn reads_old_single_connections() {
        use super::Connection;
        let i: super::Integrations = serde_json::from_str(r#"{"trello":{"apiKey":"k"},"asana":null}"#).unwrap();
        assert_eq!(i.trello[0].secret(), "trello");
        assert!(i.asana.is_empty());
        // One board or project per connection, before there could be several.
        let i: super::Integrations = serde_json::from_str(r#"{"trello":[{"boardId":"b1"},{"boardId":null},{"boards":["b2","b3"]}],"asana":[{"projectGid":"p1"}]}"#).unwrap();
        assert_eq!(i.trello.iter().map(|t| t.boards.len()).collect::<Vec<_>>(), [1, 0, 2]);
        assert_eq!(i.asana[0].projects, ["p1"]);
        assert!(serde_json::to_string(&i.trello[0]).unwrap().contains(r#""boards":["b1"]"#));
        let i: super::Integrations = serde_json::from_str(r#"{"jira":{"baseUrl":"https://a.atlassian.net","email":"e"}}"#).unwrap();
        assert_eq!(i.jira.len(), 1);
        assert_eq!(i.jira[0].secret(), "jira");
        let i: super::Integrations = serde_json::from_str(r#"{"jira":null}"#).unwrap();
        assert!(i.jira.is_empty());
        let i: super::Integrations = serde_json::from_str(r#"{"jira":[{"id":"x"},{"id":"y"}]}"#).unwrap();
        assert_eq!(i.jira[1].secret(), "jira.y");
    }
}
