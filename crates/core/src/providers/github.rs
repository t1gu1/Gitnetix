//! GitHub pull requests, reviews, conversations and releases (REST + GraphQL).

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::RepoRef;
use crate::error::{Error, Result};
use crate::msg;

pub struct GitHub {
    http: reqwest::Client,
    api: String,
    /// Swapped for a renewed one when GitHub turns it down.
    token: std::sync::Mutex<String>,
    pub repo: RepoRef,
    /// owner/repo of origin when the pull requests live elsewhere (origin is a fork of `repo`): a head branch there is
    /// one of ours, not a fork's.
    origin: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrSummary {
    pub number: u64,
    pub title: String,
    pub head: String,
    /// Its head branch lives in a fork, not in origin: a branch of the same name here is not it.
    #[serde(default)]
    pub fork: bool,
    pub base: String,
    /// open | draft | merged | closed
    pub state: String,
    pub author: String,
    /// The author's picture on the host, when it gives one: shown before their Gravatar or initials.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub author_avatar: String,
    pub mine: bool,
    pub review_requested: bool,
    pub updated_at: String,
    pub url: String,
    /// What the list tells of where an open one stands, so its row can say what it waits for before its details are read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<PrHint>,
}

/// Where a pull request stands, as far as its host's list says: a part it doesn't tell is left out.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PrHint {
    /// pass | fail | run | none (it has no checks)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checks: Option<String>,
    /// approve | changes | none (nobody voted yet)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub review: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflict: Option<bool>,
    /// A conversation about its code is still open.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unresolved: Option<bool>,
    /// See [`PrDetail::blocked`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked: Option<String>,
}

/// What reviewers' votes (see [`Reviewer::vote`]) say together, for [`PrHint::review`]: one that wants changes outweighs approvals.
pub(crate) fn review_of<'a>(votes: impl IntoIterator<Item = &'a str>) -> Option<String> {
    let said = votes.into_iter().fold("none", |said, v| match (said, v) {
        (_, "changes") | ("changes", _) => "changes",
        (_, "approve") | ("approve", _) => "approve",
        _ => "none",
    });
    Some(said.into())
}

/// The pages of pull requests last read, by address, each with its ETag. GitHub sends them uncompressed, 20 KB a pull
/// request, and nothing at all to who asks again with the ETag of a page that hasn't changed.
static PAGES: std::sync::Mutex<BTreeMap<String, (String, std::sync::Arc<str>)>> = std::sync::Mutex::new(BTreeMap::new());

/// How long the pull request list waits for [`PrHint`]s that take a request of their own: it goes without them after.
pub(crate) const HINTS_WAIT: std::time::Duration = std::time::Duration::from_secs(if cfg!(test) { 1 } else { 5 });

/// A repository the signed-in user can clone, as `/user/repos` lists it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct UserRepo {
    /// owner/repo
    pub full_name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub private: bool,
    pub clone_url: String,
    pub ssh_url: String,
    #[serde(default)]
    pub fork: bool,
    /// When it last changed, as the host writes it (ISO 8601), to sort by.
    #[serde(default)]
    pub updated_at: Option<String>,
}

/// What GitHub says of a repository: the one it was forked from, and whether the signed-in user can push to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepoInfo {
    /// owner/repo, as GitHub spells it.
    pub full_name: String,
    /// owner/repo of the repository it is a fork of.
    pub parent: Option<String>,
    pub can_push: bool,
}

impl RepoInfo {
    fn read(v: &Value) -> Self {
        let name = |v: &Value| v["full_name"].as_str().map(String::from);
        RepoInfo { full_name: name(v).unwrap_or_default(), parent: (v["fork"] == true).then(|| name(&v["parent"])).flatten(), can_push: v["permissions"]["push"] == true }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub name: String,
    /// pass | fail | run | wait
    pub status: String,
    /// Where the run's logs live, when the host gives one.
    #[serde(default)]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reviewer {
    pub login: String,
    /// approve | changes | comment | pending
    pub vote: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reaction {
    pub content: String,
    pub emoji: String,
    pub count: u64,
    pub mine: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub id: String,
    pub database_id: Option<u64>,
    pub author: String,
    pub body: String,
    pub created_at: String,
    pub reactions: Vec<Reaction>,
    /// The signed-in user wrote it.
    #[serde(default)]
    pub mine: bool,
    /// They may edit it: their own, and other people's too on a repository they can write to.
    pub can_edit: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub id: String,
    pub path: Option<String>,
    pub line: Option<u64>,
    /// `line` numbers the base, not the head: the comment is on a removed line.
    #[serde(default)]
    pub old: bool,
    /// The code it was written on has changed since: its line no longer matches the pull request's diff.
    #[serde(default)]
    pub outdated: bool,
    pub resolved: bool,
    /// Review threads can be resolved; plain PR comments cannot.
    pub resolvable: bool,
    pub snippet: Vec<String>,
    pub comments: Vec<Comment>,
    /// A review's summary text: approve | changes | comment.
    pub review: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrDetail {
    #[serde(flatten)]
    pub summary: PrSummary,
    pub body: String,
    pub conflict: bool,
    pub mergeable: Option<bool>,
    /// Why its host won't merge an open one yet, conflicts aside: behind (its branch lacks commits of the base) |
    /// checks | review | threads | rules (another rule of the branch or the project). None when nothing holds it, or
    /// the host doesn't say.
    #[serde(default)]
    pub blocked: Option<String>,
    pub checks: Vec<Check>,
    /// Some could not be read (a token without the right, a server in trouble): `checks` isn't all of them.
    #[serde(default)]
    pub checks_unread: bool,
    pub reviewers: Vec<Reviewer>,
    pub threads: Vec<Thread>,
    /// The commits its host diffs: the base's (its branch's tip, or where the head left it) and the head's.
    pub base_sha: String,
    pub head_sha: String,
}

/// A line of a pull request's diff: its kind and its number in each version, counted as the hunk goes (an added
/// line's `old` is the next base line's, a removed line's `new` the next head line's).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffPos {
    /// '+' added, '-' removed, ' ' unchanged.
    pub kind: char,
    pub old: u64,
    pub new: u64,
}

impl DiffPos {
    /// A removed line is only in the base: hosts number it there, on the old (left) side.
    pub fn removed(&self) -> bool {
        self.kind == '-'
    }

    /// Its number in the version it is in: the base for a removed line, the head otherwise.
    pub fn line(&self) -> u64 {
        if self.removed() { self.old } else { self.new }
    }
}

/// Where a comment on the code goes: lines `start..=end` of `path` in the pull request's diff from its merge base to
/// commit `head`, in diff order.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LineAnchor {
    pub path: String,
    /// The file's path in the base, when the pull request renamed it.
    #[serde(default)]
    pub from: Option<String>,
    /// The head commit the diff was drawn at.
    pub head: String,
    /// The first line of a range; none for one line.
    #[serde(default)]
    pub start: Option<DiffPos>,
    pub end: DiffPos,
    /// Length of the end line in UTF-16 units: Azure DevOps marks the lines up to its end.
    #[serde(default)]
    pub end_len: u64,
}

impl LineAnchor {
    /// The range's first line: `end` for one line.
    pub fn first(&self) -> DiffPos {
        self.start.unwrap_or(self.end)
    }

    pub fn multi(&self) -> bool {
        self.start.is_some_and(|s| s != self.end)
    }
}

pub const EMOJI: &[(&str, &str)] = &[
    ("THUMBS_UP", "👍"),
    ("THUMBS_DOWN", "👎"),
    ("LAUGH", "😄"),
    ("HOORAY", "🎉"),
    ("HEART", "❤️"),
    ("ROCKET", "🚀"),
    ("EYES", "👀"),
    ("CONFUSED", "😕"),
];

/// Fields of a comment, a review or a review thread's comment.
const COMMENT: &str = "id databaseId author{login} body createdAt viewerDidAuthor viewerCanUpdate reactionGroups{content viewerHasReacted reactors{totalCount}}";

/// Fields of an issue as tickets read them. `projectItems` needs the project scope, `issueType` a recent GitHub.
const ISSUE: &str = "number title body url state stateReason createdAt closedAt author{login} assignees(first:5){nodes{login name avatarUrl}} labels(first:20){nodes{name}} comments(last:10){totalCount nodes{createdAt author{login}}} milestone{title} issueType{name} projectItems(first:5){nodes{project{title} fieldValueByName(name:\"Status\"){... on ProjectV2ItemFieldSingleSelectValue{name}} priority:fieldValueByName(name:\"Priority\"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}";
/// [`ISSUE`] without what an older token or server can't read.
const ISSUE_LEAN: &str = "number title body url state stateReason createdAt closedAt author{login} assignees(first:5){nodes{login name avatarUrl}} labels(first:20){nodes{name}} comments(last:10){totalCount nodes{createdAt author{login}}} milestone{title}";

/// Open pull requests with what [`hint`] reads, a page at a time.
const HINTS: &str = "query($o:String!,$r:String!,$after:String){repository(owner:$o,name:$r){pullRequests(states:OPEN,first:50,after:$after,orderBy:{field:UPDATED_AT,direction:DESC}){pageInfo{hasNextPage endCursor} nodes{number mergeable mergeStateStatus reviewDecision statusCheckRollup{state} latestOpinionatedReviews(first:20){nodes{state author{login}}} reviewRequests(first:20){nodes{requestedReviewer{... on User{login}}}} reviewThreads(first:100){nodes{isResolved}}}}}}";

/// Why GitHub holds an open pull request back, as [`PrDetail::blocked`] says it: `state` is its `mergeStateStatus` (REST:
/// `mergeable_state`), which doesn't tell a review it requires from its other rules, and `decision` its `reviewDecision`.
fn blocked(state: &Value, decision: &Value) -> Option<String> {
    let why = match state.as_str()?.to_lowercase().as_str() {
        "behind" => "behind",
        "blocked" if *decision == "REVIEW_REQUIRED" => "review",
        "blocked" => "rules",
        _ => return None,
    };
    Some(why.into())
}

/// Where a pull request read with [`HINTS`] stands.
fn hint(n: &Value) -> PrHint {
    let nodes = |k: &str| n[k]["nodes"].as_array().into_iter().flatten();
    // Asked again since they voted: their vote is about older commits.
    let again: Vec<&str> = nodes("reviewRequests").filter_map(|r| r["requestedReviewer"]["login"].as_str()).collect();
    let votes = nodes("latestOpinionatedReviews").filter(|r| !r["author"]["login"].as_str().is_some_and(|l| again.contains(&l))).map(|r| match r["state"].as_str() {
        Some("APPROVED") => "approve",
        Some("CHANGES_REQUESTED") => "changes",
        _ => "comment",
    });
    let checks = match n.get("statusCheckRollup").map(|c| c["state"].as_str()) {
        Some(Some("SUCCESS")) => Some("pass"),
        Some(Some("FAILURE" | "ERROR")) => Some("fail"),
        Some(Some(_)) => Some("run"),
        Some(None) => Some("none"),
        // Not read: GitHub calls it clean only when none fails or runs.
        None => matches!(n["mergeStateStatus"].as_str(), Some("CLEAN" | "HAS_HOOKS")).then_some("pass"),
    };
    PrHint {
        checks: checks.map(Into::into),
        review: review_of(votes),
        conflict: match n["mergeable"].as_str() {
            Some("CONFLICTING") => Some(true),
            Some("MERGEABLE") => Some(false),
            _ => None,
        },
        unresolved: Some(nodes("reviewThreads").any(|t| t["isResolved"] == false)),
        blocked: blocked(&n["mergeStateStatus"], &n["reviewDecision"]),
    }
}

/// What GitHub's `errors` add to its message, often only "Validation Failed": their sentences ("A pull request already
/// exists for acme:feat/x."), or the field and what is wrong with it.
fn error_details(errors: &Value) -> String {
    let one = |e: &Value| match (e["message"].as_str(), e["field"].as_str(), e["code"].as_str()) {
        (Some(m), ..) => json!(m),
        (_, Some(field), Some(code)) => json!(format!("{field} {}", code.replace('_', " "))),
        _ => e.clone(),
    };
    super::error_words(&match errors {
        Value::Array(a) => a.iter().map(one).collect(),
        e => e.clone(),
    })
}

/// A check run's status: pass | fail | run | wait.
fn run_status(r: &Value) -> &'static str {
    match (r["status"].as_str(), r["conclusion"].as_str()) {
        (Some("completed"), Some("success" | "neutral" | "skipped")) => "pass",
        // It waits for someone to click something on its page.
        (Some("completed"), Some("action_required")) => "wait",
        (Some("completed"), _) => "fail",
        _ => "run",
    }
}

/// GitHub's side of a diff line: LEFT for a removed one, numbered in the base; RIGHT for the others.
fn side(p: DiffPos) -> &'static str {
    if p.removed() { "LEFT" } else { "RIGHT" }
}

fn line_comment_body(at: &LineAnchor, body: &str) -> Value {
    let mut b = json!({ "body": body, "commit_id": at.head, "path": at.path, "line": at.end.line(), "side": side(at.end) });
    if at.multi() {
        b["start_line"] = json!(at.first().line());
        b["start_side"] = json!(side(at.first()));
    }
    b
}

fn emoji(content: &str) -> String {
    EMOJI.iter().find(|(c, _)| *c == content).map(|(_, e)| e.to_string()).unwrap_or_else(|| content.into())
}

/// A comment read with [`COMMENT`]'s fields, its reactions that someone left.
fn comment(c: &Value) -> Comment {
    Comment {
        id: c["id"].as_str().unwrap_or("").into(),
        database_id: c["databaseId"].as_u64(),
        author: c["author"]["login"].as_str().unwrap_or("ghost").into(),
        body: c["body"].as_str().unwrap_or("").into(),
        created_at: c["createdAt"].as_str().unwrap_or("").into(),
        mine: c["viewerDidAuthor"] == true,
        can_edit: c["viewerCanUpdate"] == true,
        reactions: c["reactionGroups"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|g| g["reactors"]["totalCount"].as_u64().unwrap_or(0) > 0)
            .map(|g| {
                let content = g["content"].as_str().unwrap_or("").to_string();
                Reaction { emoji: emoji(&content), content, count: g["reactors"]["totalCount"].as_u64().unwrap_or(0), mine: g["viewerHasReacted"] == true }
            })
            .collect(),
    }
}

/// GitHub's error message, or what to do when an organization has not approved
/// the Gitnetix OAuth app (GitHub names the organization between backticks).
fn explain(msg: &str) -> String {
    if msg == "Bad credentials" {
        return "GitHub no longer accepts the saved sign-in. Sign in to GitHub again under Git providers.".into();
    }
    if msg.contains("not been granted the required scopes") {
        return "GitHub needs a permission Gitnetix did not ask for when you signed in. Sign in to GitHub again under Git providers.".into();
    }
    if !msg.contains("OAuth App access restrictions") {
        return msg.into();
    }
    let org = msg.split('`').nth(1).map(|o| format!("The {o} organization")).unwrap_or_else(|| "This organization".into());
    format!("{org} has not approved Gitnetix yet. In Git providers, use Organization access to grant or request it.")
}

impl GitHub {
    pub fn new(repo: RepoRef, token: String, api: Option<String>) -> Self {
        let api = api.filter(|s| !s.is_empty()).unwrap_or_else(|| "https://api.github.com".into());
        let http = crate::net::client();
        GitHub { http, api: api.trim_end_matches('/').into(), token: std::sync::Mutex::new(token), repo, origin: None }
    }

    /// The same sign-in on `to`, the repository origin was forked from, whose pull requests a fork's branches go to.
    pub fn retarget(mut self, to: RepoRef) -> Self {
        self.origin = Some(format!("{}/{}", self.repo.owner, self.repo.repo));
        self.repo = to;
        self
    }

    /// Pull requests read on the repository origin was forked from, not on origin.
    pub fn retargeted(&self) -> bool {
        self.origin.is_some()
    }

    /// How a pull request names `branch` as its head: `owner:branch` when it lives in origin, a fork of this repository.
    pub fn head_of(&self, branch: &str) -> String {
        match self.origin.as_deref().and_then(|o| o.split_once('/')) {
            Some((owner, _)) => format!("{owner}:{branch}"),
            None => branch.to_string(),
        }
    }

    /// The repository's parent when it is a fork, and whether the user can push to it.
    pub async fn info(&self) -> Result<RepoInfo> {
        Ok(RepoInfo::read(&self.get(&self.rp()).await?))
    }

    /// Forks the repository to the signed-in user's account (its default branch only), or finds the fork made before:
    /// GitHub answers with that one. A new fork may still be copying when this returns.
    pub async fn fork(&self) -> Result<UserRepo> {
        let v = self.req(reqwest::Method::POST, &format!("{}/forks", self.rp()), Some(json!({ "default_branch_only": true }))).await?;
        Ok(serde_json::from_value(v)?)
    }

    /// A webhook on the repository, posting `events` to `url`. Needs admin rights on it; returns GitHub's id for it.
    pub async fn create_hook(&self, url: &str, events: &[&str]) -> Result<u64> {
        let body = json!({ "name": "web", "active": true, "events": events, "config": { "url": url, "content_type": "json", "insecure_ssl": "0" } });
        let v = self.req(reqwest::Method::POST, &format!("{}/hooks", self.rp()), Some(body)).await?;
        v["id"].as_u64().ok_or_else(|| Error::Http("GitHub made no webhook".into()))
    }

    pub async fn delete_hook(&self, id: u64) -> Result<()> {
        self.req(reqwest::Method::DELETE, &format!("{}/hooks/{id}", self.rp()), None).await.map(|_| ())
    }

    fn graphql_url(&self) -> String {
        if self.api.ends_with("/api/v3") {
            self.api.trim_end_matches("/v3").to_string() + "/graphql"
        } else {
            format!("{}/graphql", self.api)
        }
    }

    async fn req(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value> {
        let url = if path.starts_with("http") { path.to_string() } else { format!("{}{}", self.api, path) };
        // The lists `list` reads, over and over.
        let is_page = path.contains("/pulls?sort=");
        let page = PAGES.lock().unwrap().get(&url).cloned();
        let send = |token: &str| {
            let mut r = self
                .http
                .request(method.clone(), url.as_str())
                .bearer_auth(token)
                .header("accept", "application/vnd.github+json")
                .header("x-github-api-version", "2022-11-28");
            if let Some(b) = &body {
                r = r.json(b);
            }
            if let Some((etag, _)) = &page {
                r = r.header("if-none-match", etag);
            }
            r.send()
        };
        let github_com = self.api == "https://api.github.com";
        let token = self.token.lock().unwrap().clone();
        let mut res = send(&token).await?;
        // A sign-in lasts 8 hours, and a renewal, here or by another copy of the app, voids the token it replaces.
        if res.status() == reqwest::StatusCode::UNAUTHORIZED && github_com {
            if let Some(renewed) = super::github_auth::token(Some(&token)).await.ok().filter(|t| *t != token) {
                res = send(&renewed).await?;
                *self.token.lock().unwrap() = renewed;
            }
        }
        let status = res.status();
        if let (reqwest::StatusCode::NOT_MODIFIED, Some((_, text))) = (status, &page) {
            return Ok(serde_json::from_str(text)?);
        }
        let etag = res.headers().get("etag").and_then(|v| v.to_str().ok()).map(String::from);
        let text = res.text().await?;
        if let Some(etag) = etag.filter(|_| is_page && status.is_success()) {
            PAGES.lock().unwrap().insert(url, (etag, text.as_str().into()));
        }
        let v: Value = if text.is_empty() { Value::Null } else { serde_json::from_str(&text).unwrap_or(Value::String(text)) };
        if !status.is_success() {
            // Even renewed, the sign-in is turned down (removed on GitHub, or unused for 6 months): the UIs offer a new one.
            if status == reqwest::StatusCode::UNAUTHORIZED && github_com {
                crate::log::emit(crate::events::Event::GithubSignedOut);
            }
            let msg = v["message"].as_str().map_or_else(|| super::error_words(&v), String::from);
            let words = match error_details(&v["errors"]) {
                d if d.is_empty() => explain(&msg),
                d => format!("{}: {d}", explain(&msg)),
            };
            return Err(super::http_error("GitHub", status, &words));
        }
        Ok(v)
    }

    async fn get(&self, path: &str) -> Result<Value> {
        self.req(reqwest::Method::GET, path, None).await
    }

    /// Every page of a REST list, up to `max` pages of 100; `key` is where the answer holds it ("": it is the answer).
    async fn all(&self, path: &str, key: &str, max: usize) -> Result<Vec<Value>> {
        let sep = if path.contains('?') { '&' } else { '?' };
        let mut out = Vec::new();
        for page in 1..=max {
            let v = self.get(&format!("{path}{sep}per_page=100&page={page}")).await?;
            let batch = if key.is_empty() { &v } else { &v[key] }.as_array().cloned().unwrap_or_default();
            let last = batch.len() < 100;
            out.extend(batch);
            if last {
                break;
            }
        }
        Ok(out)
    }

    async fn gql(&self, query: &str, vars: Value) -> Result<Value> {
        let v = self.req(reqwest::Method::POST, &self.graphql_url(), Some(json!({ "query": query, "variables": vars }))).await?;
        if let Some(errs) = v["errors"].as_array() {
            if !errs.is_empty() {
                return Err(Error::Http(format!("GitHub GraphQL: {}", explain(errs[0]["message"].as_str().unwrap_or("error")))));
            }
        }
        Ok(v["data"].clone())
    }

    /// Nodes of a paginated connection found at `path` in the query's data,
    /// following `$after` until the last page.
    async fn all_pages(&self, query: &str, vars: Value, path: &[&str]) -> Result<Vec<Value>> {
        self.pages(query, vars, path, usize::MAX).await
    }

    /// `all_pages`, stopping once it has `cap` nodes.
    async fn pages(&self, query: &str, vars: Value, path: &[&str], cap: usize) -> Result<Vec<Value>> {
        let mut out = Vec::new();
        self.pages_to(&mut out, query, vars, path, cap).await?;
        Ok(out)
    }

    /// `pages` into `out`, where the ones read stay when it is stopped on the way.
    async fn pages_to(&self, out: &mut Vec<Value>, query: &str, mut vars: Value, path: &[&str], cap: usize) -> Result<()> {
        loop {
            let d = self.gql(query, vars.clone()).await?;
            let conn = path.iter().fold(&d, |v, k| &v[*k]);
            out.extend(conn["nodes"].as_array().into_iter().flatten().cloned());
            if conn["pageInfo"]["hasNextPage"] != true || out.len() >= cap {
                out.truncate(cap);
                return Ok(());
            }
            vars["after"] = conn["pageInfo"]["endCursor"].clone();
        }
    }

    /// A picture uploaded to this GitHub, as a data: URL: a private repository's need the sign-in.
    pub async fn picture(&self, src: &str) -> Result<String> {
        let web = self.web();
        let url = crate::net::resolve(src, web)?;
        if !crate::net::same_origin(&url, web) {
            return Err(Error::Invalid(msg!("{src} is not on {web}", src, web)));
        }
        let token = self.token.lock().unwrap().clone();
        crate::net::picture(self.http.get(url).bearer_auth(token)).await
    }

    /// A file uploaded to this GitHub (see [`crate::tickets::github_upload`]), as a data: URL.
    pub async fn file(&self, src: &str) -> Result<String> {
        let url = reqwest::Url::parse(src).map_err(|e| Error::Invalid(format!("{src}: {e}").into()))?;
        if !crate::tickets::github_upload(&url, self.web()) {
            return Err(Error::Invalid(msg!("{src} is not a file uploaded to {web}", src, web = self.web())));
        }
        let token = self.token.lock().unwrap().clone();
        crate::net::file(self.http.get(url).bearer_auth(token)).await
    }

    /// The web pages' host: github.com, or a GitHub Enterprise server's.
    pub fn web(&self) -> &str {
        if self.api == "https://api.github.com" { "https://github.com" } else { self.api.trim_end_matches("/api/v3") }
    }

    fn rp(&self) -> String {
        format!("/repos/{}/{}", self.repo.owner, self.repo.repo)
    }

    /// The repository's issues, last updated first, at most `cap`: `filter` is GitHub's `IssueFilters` (states, since,
    /// assignee…). With their project board's Status and their issue type, else without them: the token can't read
    /// projects (signed in before Gitnetix asked for that) or the server has no issue types.
    pub async fn issues(&self, filter: Value, cap: usize) -> Result<Vec<Value>> {
        let q = |fields: &str| {
            format!("query($o:String!,$r:String!,$f:IssueFilters,$after:String){{repository(owner:$o,name:$r){{issues(first:50,after:$after,filterBy:$f,orderBy:{{field:UPDATED_AT,direction:DESC}}){{nodes{{{fields}}} pageInfo{{hasNextPage endCursor}}}}}}}}")
        };
        let vars = json!({ "o": self.repo.owner, "r": self.repo.repo, "f": filter });
        match self.pages(&q(ISSUE), vars.clone(), &["repository", "issues"], cap).await {
            Err(_) => self.pages(&q(ISSUE_LEAN), vars, &["repository", "issues"], cap).await,
            got => got,
        }
    }

    /// Issue `number`, as [`Self::issues`] reads them; None when the repository has no such issue (a pull request's number).
    pub async fn issue(&self, number: u64) -> Result<Option<Value>> {
        let q = |fields: &str| format!("query($o:String!,$r:String!,$n:Int!){{repository(owner:$o,name:$r){{issue(number:$n){{{fields}}}}}}}");
        let vars = json!({ "o": self.repo.owner, "r": self.repo.repo, "n": number });
        let got = match self.gql(&q(ISSUE), vars.clone()).await {
            Err(_) => self.gql(&q(ISSUE_LEAN), vars).await,
            got => got,
        };
        match got {
            Ok(d) => Ok(Some(d["repository"]["issue"].clone()).filter(|i| !i.is_null())),
            Err(e) if e.to_string().contains("Could not resolve") => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// When issue `number` was opened and by whom, closed, last reopened, and when its board's Status was last set
    /// (without boards when the token can't read projects). Null for a pull request's number.
    pub async fn issue_activity(&self, number: u64) -> Result<Value> {
        let q = |cards: &str| {
            format!("query($o:String!,$r:String!,$n:Int!){{repository(owner:$o,name:$r){{issue(number:$n){{createdAt closedAt state author{{login ... on User{{name}}}} timelineItems(last:1,itemTypes:[REOPENED_EVENT]){{nodes{{... on ReopenedEvent{{createdAt}}}}}}{cards}}}}}}}")
        };
        let cards = " projectItems(first:5){nodes{fieldValueByName(name:\"Status\"){... on ProjectV2ItemFieldSingleSelectValue{name updatedAt}}}}";
        let vars = json!({ "o": self.repo.owner, "r": self.repo.repo, "n": number });
        let got = match self.gql(&q(cards), vars.clone()).await {
            Err(_) => self.gql(&q(""), vars).await,
            got => got,
        };
        Ok(got?["repository"]["issue"].clone())
    }

    /// Whether issue `number` is open, and the cards it has on project boards with a Status field: each card's id,
    /// its project's id and title, the field's id and its options (id, name). No cards when the token can't read projects.
    pub async fn issue_cards(&self, number: u64) -> Result<(bool, Vec<Value>)> {
        let cards = "projectItems(first:5){nodes{id project{id title field(name:\"Status\"){... on ProjectV2SingleSelectField{id options{id name}}}}}}";
        let q = |more: &str| format!("query($o:String!,$r:String!,$n:Int!){{repository(owner:$o,name:$r){{issue(number:$n){{state {more}}}}}}}");
        let vars = json!({ "o": self.repo.owner, "r": self.repo.repo, "n": number });
        let d = match self.gql(&q(cards), vars.clone()).await {
            Err(_) => self.gql(&q(""), vars).await?,
            Ok(d) => d,
        };
        let i = &d["repository"]["issue"];
        let cards = i["projectItems"]["nodes"].as_array().into_iter().flatten().filter(|c| c["project"]["field"]["id"].is_string()).cloned().collect();
        Ok((i["state"] == "OPEN", cards))
    }

    /// Issue `number`'s comments, oldest first.
    // shortcut: the first 100 only, follow the Link header if a ticket ever has more.
    pub async fn issue_comments(&self, number: u64) -> Result<Vec<Value>> {
        Ok(self.get(&format!("{}/issues/{number}/comments?per_page=100", self.rp())).await?.as_array().cloned().unwrap_or_default())
    }

    /// Issue `number`'s comments, oldest first, with their reactions: what a ticket shows and reacts to.
    // shortcut: the first 100 only, page with `after` if a ticket ever has more.
    pub async fn issue_thread(&self, number: u64) -> Result<Vec<Comment>> {
        let q = format!("query($o:String!,$r:String!,$n:Int!){{repository(owner:$o,name:$r){{issue(number:$n){{comments(first:100){{nodes{{{COMMENT}}}}}}}}}}}");
        let d = self.gql(&q, json!({ "o": self.repo.owner, "r": self.repo.repo, "n": number })).await?;
        Ok(d["repository"]["issue"]["comments"]["nodes"].as_array().into_iter().flatten().map(comment).collect())
    }

    /// The issue types the repository's issues can have, by name; none when its owner has none (a user's repository)
    /// or the server doesn't know them.
    pub async fn issue_types(&self) -> Vec<String> {
        let q = "query($o:String!,$r:String!){repository(owner:$o,name:$r){issueTypes(first:25){nodes{name}}}}";
        let Ok(d) = self.gql(q, json!({ "o": self.repo.owner, "r": self.repo.repo })).await else { return Vec::new() };
        d["repository"]["issueTypes"]["nodes"].as_array().into_iter().flatten().filter_map(|t| t["name"].as_str().map(String::from)).collect()
    }

    /// The repository's labels.
    // shortcut: the first 100 only, follow the Link header if a repository ever has more.
    pub async fn labels(&self) -> Result<Vec<Value>> {
        Ok(self.get(&format!("{}/labels?per_page=100", self.rp())).await?.as_array().cloned().unwrap_or_default())
    }

    /// Opens an issue, with `label` and of issue type `kind` (by name) when given.
    pub async fn create_issue(&self, title: &str, body: &str, label: Option<&str>, kind: Option<&str>) -> Result<Value> {
        let mut issue = json!({ "title": title, "body": body });
        if let Some(l) = label {
            issue["labels"] = json!([l]);
        }
        if let Some(k) = kind {
            issue["type"] = json!(k);
        }
        self.req(reqwest::Method::POST, &format!("{}/issues", self.rp()), Some(issue)).await
    }

    /// Closes issue `number` as completed, or reopens it.
    pub async fn set_issue_open(&self, number: u64, open: bool) -> Result<()> {
        let body = if open { json!({ "state": "open" }) } else { json!({ "state": "closed", "state_reason": "completed" }) };
        self.req(reqwest::Method::PATCH, &format!("{}/issues/{number}", self.rp()), Some(body)).await.map(|_| ())
    }

    /// The people the repository's issues can be assigned to: their login and name.
    pub async fn assignable_users(&self) -> Result<Vec<Value>> {
        let q = "query($o:String!,$r:String!,$after:String){repository(owner:$o,name:$r){assignableUsers(first:100,after:$after){nodes{login name}pageInfo{hasNextPage endCursor}}}}";
        // shortcut: stops at 1000 people, page further if a repository ever has more.
        self.pages(q, json!({ "o": self.repo.owner, "r": self.repo.repo }), &["repository", "assignableUsers"], 1000).await
    }

    /// Makes `login` issue `number`'s only assignee, or leaves it with none when `login` is empty.
    pub async fn set_issue_assignee(&self, number: u64, login: &str) -> Result<()> {
        let assignees: Vec<&str> = [login].into_iter().filter(|l| !l.is_empty()).collect();
        self.req(reqwest::Method::PATCH, &format!("{}/issues/{number}", self.rp()), Some(json!({ "assignees": assignees }))).await.map(|_| ())
    }

    /// Sets issue `number`'s title and body.
    pub async fn set_issue_text(&self, number: u64, title: &str, body: &str) -> Result<()> {
        self.req(reqwest::Method::PATCH, &format!("{}/issues/{number}", self.rp()), Some(json!({ "title": title.trim(), "body": body }))).await.map(|_| ())
    }

    /// Moves card `item` of `project` to `option` of its single-select `field` (a board column).
    pub async fn set_card_field(&self, project: &str, item: &str, field: &str, option: &str) -> Result<()> {
        let m = "mutation($p:ID!,$i:ID!,$f:ID!,$o:String!){updateProjectV2ItemFieldValue(input:{projectId:$p,itemId:$i,fieldId:$f,value:{singleSelectOptionId:$o}}){projectV2Item{id}}}";
        self.gql(m, json!({ "p": project, "i": item, "f": field, "o": option })).await.map(|_| ())
    }

    /// Branches protected by branch protection rules or rulesets (the first 100).
    pub async fn protected_branches(&self) -> Result<Vec<String>> {
        let v = self.get(&format!("{}/branches?protected=true&per_page=100", self.rp())).await?;
        Ok(v.as_array().map(|a| a.iter().filter_map(|b| b["name"].as_str().map(String::from)).collect()).unwrap_or_default())
    }

    /// Rename a branch on GitHub: its open pull requests, protection rules and links follow it.
    /// GitHub finishes in the background.
    pub async fn rename_branch(&self, from: &str, to: &str) -> Result<()> {
        let name: String = from.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
        self.req(reqwest::Method::POST, &format!("{}/branches/{name}/rename", self.rp()), Some(json!({ "new_name": to }))).await.map(|_| ())
    }

    /// Every repository the signed-in user owns, collaborates on or reaches through an organization, last pushed
    /// first. GitHub leaves out those of organizations that have not approved the OAuth app.
    pub async fn user_repos(&self) -> Result<Vec<UserRepo>> {
        let mut out = Vec::new();
        // shortcut: stops at 1000 repositories (10 pages), page further if an account ever needs more.
        for page in 1..=10 {
            let v = self.get(&format!("/user/repos?per_page=100&page={page}&sort=pushed&affiliation=owner,collaborator,organization_member")).await?;
            let batch: Vec<UserRepo> = serde_json::from_value(v)?;
            let last = batch.len() < 100;
            out.extend(batch);
            if last {
                break;
            }
        }
        Ok(out)
    }

    pub async fn me(&self) -> Result<String> {
        Ok(self.get("/user").await?["login"].as_str().unwrap_or("").to_string())
    }

    /// `origin`: see [`GitHub::origin`].
    fn summary(v: &Value, me: &str, origin: Option<&str>) -> PrSummary {
        // GitHub gives a deleted account as null, and shows it as "ghost".
        let author = v["user"]["login"].as_str().unwrap_or("ghost").to_string();
        let state = if !v["merged_at"].is_null() {
            "merged"
        } else if v["state"] == "closed" {
            "closed"
        } else if v["draft"] == true {
            "draft"
        } else {
            "open"
        };
        let review_requested = v["requested_reviewers"]
            .as_array()
            .map(|a| a.iter().any(|r| r["login"].as_str() == Some(me)))
            .unwrap_or(false);
        PrSummary {
            number: v["number"].as_u64().unwrap_or(0),
            title: v["title"].as_str().unwrap_or("").into(),
            head: v["head"]["ref"].as_str().unwrap_or("").into(),
            // A deleted fork leaves `head.repo` null: a fork still.
            fork: match origin {
                Some(o) => !v["head"]["repo"]["full_name"].as_str().is_some_and(|h| h.eq_ignore_ascii_case(o)),
                None => v["head"]["repo"]["full_name"] != v["base"]["repo"]["full_name"],
            },
            base: v["base"]["ref"].as_str().unwrap_or("").into(),
            state: state.into(),
            mine: author == me,
            author,
            author_avatar: v["user"]["avatar_url"].as_str().unwrap_or("").into(),
            review_requested,
            updated_at: v["updated_at"].as_str().unwrap_or("").into(),
            url: v["html_url"].as_str().unwrap_or("").into(),
            hint: None,
        }
    }

    pub async fn list(&self) -> Result<Vec<PrSummary>> {
        let pulls = format!("{}/pulls?sort=updated&direction=desc", self.rp());
        let (open, closed) = (format!("{pulls}&state=open"), format!("{pulls}&state=closed&per_page=60"));
        let vars = json!({ "o": self.repo.owner, "r": self.repo.repo });
        // Requests made to a team of the user's too, which only the search knows.
        let asked = json!({ "q": format!("repo:{}/{} is:pr is:open review-requested:@me", self.repo.owner, self.repo.repo) });
        let hints = async {
            let (at, mut got) = (&["repository", "pullRequests"], Vec::new());
            let read = async {
                // Refused whole when the token can't read the checks (a fine-grained one): the rest without them.
                if self.pages_to(&mut got, HINTS, vars.clone(), at, 100).await.is_err() && got.is_empty() {
                    let _ = self.pages_to(&mut got, &HINTS.replace("statusCheckRollup{state} ", ""), vars, at, 100).await;
                }
            };
            let _ = tokio::time::timeout(HINTS_WAIT, read).await;
            got
        };
        let asked = self.pages("query($q:String!,$after:String){search(query:$q,type:ISSUE,first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{... on PullRequest{number}}}}", asked, &["search"], 100);
        // Each its own time: a slow one must not take the other's answer with it.
        let asked = tokio::time::timeout(HINTS_WAIT, asked);
        // shortcut: the 500 open ones last updated, page further if a repository ever has more.
        let (me, open, closed, hints, asked) = futures_util::join!(self.me(), self.all(&open, "", 5), self.get(&closed), hints, asked);
        let (me, closed) = (me?, closed?);
        let read = |p: &Value| Self::summary(p, &me, self.origin.as_deref());
        let mut open: Vec<PrSummary> = open?.iter().map(read).collect();
        let asked = asked.ok().and_then(Result::ok).unwrap_or_default();
        let mut hints: HashMap<u64, PrHint> = hints.iter().filter_map(|n| Some((n["number"].as_u64()?, hint(n)))).collect();
        let asked: Vec<u64> = asked.iter().filter_map(|n| n["number"].as_u64()).collect();
        for p in &mut open {
            p.hint = hints.remove(&p.number);
            p.review_requested |= !p.mine && asked.contains(&p.number);
        }
        Ok(super::both_lists(open, closed.as_array().into_iter().flatten().map(read).collect()))
    }

    pub async fn detail(&self, number: u64) -> Result<PrDetail> {
        let me = self.me().await?;
        let p = self.get(&format!("{}/pulls/{number}", self.rp())).await?;
        let summary = Self::summary(&p, &me, self.origin.as_deref());
        let sha = p["head"]["sha"].as_str().unwrap_or("").to_string();

        // GitHub Actions and apps make check runs; other CI servers still post commit statuses.
        let (runs, statuses) = (format!("{}/commits/{sha}/check-runs", self.rp()), format!("{}/commits/{sha}/status", self.rp()));
        let (runs, statuses) = futures_util::join!(self.all(&runs, "check_runs", 3), self.all(&statuses, "statuses", 3));
        let run = |r: &Value| Check { name: r["name"].as_str().unwrap_or("").into(), status: run_status(r).into(), url: r["html_url"].as_str().map(Into::into) };
        let status = |s: &Value| Check {
            name: s["context"].as_str().unwrap_or("").into(),
            status: match s["state"].as_str() {
                Some("success") => "pass",
                Some("failure" | "error") => "fail",
                _ => "run",
            }
            .into(),
            url: s["target_url"].as_str().filter(|u| u.starts_with("http")).map(Into::into),
        };
        // GitHub calls it clean when no check fails or runs: one that couldn't be read holds nothing back then.
        let checks_unread = (runs.is_err() || statuses.is_err()) && !matches!(p["mergeable_state"].as_str(), Some("clean" | "has_hooks"));
        let checks = runs.unwrap_or_default().iter().map(run).chain(statuses.unwrap_or_default().iter().map(status)).collect();

        // Every connection is read to the end, a page of 100 at a time.
        let vars = json!({ "o": self.repo.owner, "r": self.repo.repo, "n": number });
        let pr_conn = |conn: &str, fields: &str| {
            format!(
                "query($o:String!,$r:String!,$n:Int!,$after:String){{repository(owner:$o,name:$r){{pullRequest(number:$n){{{conn}(first:100,after:$after){{pageInfo{{hasNextPage endCursor}} nodes{{{fields}}}}}}}}}}}"
            )
        };
        let threads_q = pr_conn("reviewThreads", &format!("id isResolved isOutdated path line diffSide comments(first:100){{pageInfo{{hasNextPage endCursor}} nodes{{{COMMENT} diffHunk}}}}"));
        let comments_q = pr_conn("comments", COMMENT);
        let reviews_q = pr_conn("reviews", &format!("{COMMENT} state"));
        let requests_q = pr_conn("reviewRequests", "requestedReviewer{... on User{login} ... on Team{name}}");
        // The REST API says it is blocked, not whether it is for want of a review.
        let is_blocked = summary.state == "open" && p["mergeable_state"] == "blocked";
        let decision = async {
            let q = "query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewDecision}}}";
            Ok(if is_blocked { self.gql(q, vars.clone()).await.unwrap_or(Value::Null) } else { Value::Null })
        };
        let (mut thread_nodes, comment_nodes, review_nodes, request_nodes, decision) = futures_util::try_join!(
            self.all_pages(&threads_q, vars.clone(), &["repository", "pullRequest", "reviewThreads"]),
            self.all_pages(&comments_q, vars.clone(), &["repository", "pullRequest", "comments"]),
            self.all_pages(&reviews_q, vars.clone(), &["repository", "pullRequest", "reviews"]),
            self.all_pages(&requests_q, vars.clone(), &["repository", "pullRequest", "reviewRequests"]),
            decision,
        )?;
        let more_q = format!(
            "query($id:ID!,$after:String){{node(id:$id){{... on PullRequestReviewThread{{comments(first:100,after:$after){{pageInfo{{hasNextPage endCursor}} nodes{{{COMMENT} diffHunk}}}}}}}}}}"
        );
        for t in thread_nodes.iter_mut().filter(|t| t["comments"]["pageInfo"]["hasNextPage"] == true) {
            let mut rest = self
                .all_pages(&more_q, json!({ "id": t["id"], "after": t["comments"]["pageInfo"]["endCursor"] }), &["node", "comments"])
                .await?;
            if let Some(nodes) = t["comments"]["nodes"].as_array_mut() {
                nodes.append(&mut rest);
            }
        }

        let mut threads: Vec<Thread> = thread_nodes
            .iter()
            .map(|t| {
                let comments: Vec<Comment> = t["comments"]["nodes"].as_array().into_iter().flatten().map(comment).collect();
                let hunk = t["comments"]["nodes"][0]["diffHunk"].as_str().unwrap_or("");
                let snippet: Vec<String> = hunk.lines().rev().take(3).collect::<Vec<_>>().into_iter().rev().map(String::from).collect();
                Thread {
                    id: t["id"].as_str().unwrap_or("").into(),
                    path: t["path"].as_str().map(String::from),
                    line: t["line"].as_u64(),
                    old: t["diffSide"] == "LEFT",
                    outdated: t["isOutdated"] == true,
                    resolved: t["isResolved"] == true,
                    resolvable: true,
                    snippet,
                    comments,
                    review: None,
                }
            })
            .collect();
        let plain = |cm: Comment, review: Option<String>| Thread { id: cm.id.clone(), path: None, line: None, old: false, outdated: false, resolved: false, resolvable: false, snippet: vec![], comments: vec![cm], review };
        for c in &comment_nodes {
            threads.push(plain(comment(c), None));
        }
        // The text a reviewer submits with their vote; inline comments are already in their threads.
        for r in review_nodes.iter().filter(|r| !r["body"].as_str().unwrap_or("").trim().is_empty()) {
            let vote = match r["state"].as_str() {
                Some("APPROVED") => "approve",
                Some("CHANGES_REQUESTED") => "changes",
                _ => "comment",
            };
            threads.push(plain(comment(r), Some(vote.into())));
        }
        threads.sort_by(|a, b| {
            let da = a.comments.first().map(|c| c.created_at.as_str()).unwrap_or("");
            let db = b.comments.first().map(|c| c.created_at.as_str()).unwrap_or("");
            da.cmp(db)
        });

        // Latest meaningful review per reviewer, plus pending requests.
        let mut reviewers: Vec<Reviewer> = Vec::new();
        for r in &review_nodes {
            let login = r["author"]["login"].as_str().unwrap_or("").to_string();
            let vote = match r["state"].as_str() {
                Some("APPROVED") => "approve",
                Some("CHANGES_REQUESTED") => "changes",
                Some("COMMENTED") => "comment",
                _ => continue,
            };
            if login == summary.author && vote == "comment" {
                continue;
            }
            match reviewers.iter_mut().find(|x| x.login == login) {
                Some(x) if vote != "comment" || x.vote == "comment" => x.vote = vote.into(),
                Some(_) => {}
                None => reviewers.push(Reviewer { login, vote: vote.into() }),
            }
        }
        for rr in &request_nodes {
            let rv = &rr["requestedReviewer"];
            let login = rv["login"].as_str().or(rv["name"].as_str()).unwrap_or("").to_string();
            match reviewers.iter_mut().find(|x| x.login == login) {
                // Asked again since they voted: the pull request waits for them.
                Some(x) => x.vote = "pending".into(),
                None if !login.is_empty() => reviewers.push(Reviewer { login, vote: "pending".into() }),
                None => {}
            }
        }

        let mergeable = p["mergeable"].as_bool();
        let blocked = blocked(&p["mergeable_state"], &decision["repository"]["pullRequest"]["reviewDecision"]).filter(|_| summary.state == "open");
        Ok(PrDetail {
            body: p["body"].as_str().unwrap_or("").into(),
            conflict: p["mergeable_state"] == "dirty" || mergeable == Some(false),
            mergeable,
            blocked,
            checks,
            checks_unread,
            reviewers,
            threads,
            summary,
            base_sha: p["base"]["sha"].as_str().unwrap_or("").into(),
            head_sha: sha,
        })
    }

    pub async fn create(&self, head: &str, base: &str, title: &str, body: &str, draft: bool) -> Result<PrSummary> {
        let me = self.me().await?;
        let v = self
            .req(
                reqwest::Method::POST,
                &format!("{}/pulls", self.rp()),
                Some(json!({ "head": head, "base": base, "title": title, "body": body, "draft": draft })),
            )
            .await?;
        Ok(Self::summary(&v, &me, self.origin.as_deref()))
    }

    pub async fn update(&self, number: u64, title: &str, body: &str) -> Result<()> {
        self.req(reqwest::Method::PATCH, &format!("{}/pulls/{number}", self.rp()), Some(json!({ "title": title, "body": body })))
            .await
            .map(|_| ())
    }
    /// Changes the branch pull request `number` merges into.
    pub async fn set_base(&self, number: u64, base: &str) -> Result<()> {
        self.req(reqwest::Method::PATCH, &format!("{}/pulls/{number}", self.rp()), Some(json!({ "base": base }))).await.map(|_| ())
    }

    pub async fn merge(&self, number: u64, method: &str, head: Option<&str>) -> Result<()> {
        // GitHub refuses a way the repository doesn't allow. It tells which ones it does to who can push, so who can merge.
        let repo = self.get(&self.rp()).await.unwrap_or(Value::Null);
        let ways = [("squash", "allow_squash_merge"), ("merge", "allow_merge_commit"), ("rebase", "allow_rebase_merge")];
        let allowed: Vec<&str> = ways.iter().filter(|(_, k)| repo[*k] == true).map(|(w, _)| *w).collect();
        let mut b = json!({ "merge_method": super::merge_way(method, &allowed) });
        if let Some(sha) = head {
            b["sha"] = json!(sha);
        }
        self.req(reqwest::Method::PUT, &format!("{}/pulls/{number}/merge", self.rp()), Some(b)).await.map(|_| ())
    }

    pub async fn set_ready(&self, number: u64) -> Result<()> {
        // The REST API can't.
        let p = self.get(&format!("{}/pulls/{number}", self.rp())).await?;
        self.gql("mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{id}}}", json!({ "id": p["node_id"] })).await.map(|_| ())
    }

    /// Closes (abandons) a PR without merging, or reopens a closed one.
    pub async fn set_closed(&self, number: u64, closed: bool) -> Result<()> {
        let state = if closed { "closed" } else { "open" };
        self.req(reqwest::Method::PATCH, &format!("{}/pulls/{number}", self.rp()), Some(json!({ "state": state })))
            .await
            .map(|_| ())
    }

    /// vote: approve | changes | comment
    pub async fn review(&self, number: u64, vote: &str, body: &str) -> Result<()> {
        let event = match vote {
            "approve" => "APPROVE",
            "changes" => "REQUEST_CHANGES",
            _ => "COMMENT",
        };
        let mut b = json!({ "event": event });
        if !body.is_empty() {
            b["body"] = json!(body);
        }
        self.req(reqwest::Method::POST, &format!("{}/pulls/{number}/reviews", self.rp()), Some(b)).await.map(|_| ())
    }

    pub async fn comment(&self, number: u64, body: &str) -> Result<()> {
        self.req(reqwest::Method::POST, &format!("{}/issues/{number}/comments", self.rp()), Some(json!({ "body": body })))
            .await
            .map(|_| ())
    }

    /// A comment on lines of the diff, pinned to the commit they were read at: GitHub keeps it there (outdated once
    /// they change) when the pull request moves on.
    pub async fn line_comment(&self, number: u64, at: &LineAnchor, body: &str) -> Result<()> {
        self.req(reqwest::Method::POST, &format!("{}/pulls/{number}/comments", self.rp()), Some(line_comment_body(at, body))).await.map(|_| ())
    }

    pub async fn reply(&self, number: u64, comment_db_id: u64, body: &str) -> Result<()> {
        self.req(
            reqwest::Method::POST,
            &format!("{}/pulls/{number}/comments/{comment_db_id}/replies", self.rp()),
            Some(json!({ "body": body })),
        )
        .await
        .map(|_| ())
    }

    /// Replace the text of a PR comment, review thread comment or review summary.
    pub async fn edit_comment(&self, id: &str, body: &str) -> Result<()> {
        let kind = self.gql("query($id:ID!){node(id:$id){__typename}}", json!({ "id": id })).await?;
        let m = match kind["node"]["__typename"].as_str() {
            Some("IssueComment") => "mutation($id:ID!,$b:String!){updateIssueComment(input:{id:$id,body:$b}){issueComment{id}}}",
            Some("PullRequestReviewComment") => {
                "mutation($id:ID!,$b:String!){updatePullRequestReviewComment(input:{pullRequestReviewCommentId:$id,body:$b}){pullRequestReviewComment{id}}}"
            }
            Some("PullRequestReview") => "mutation($id:ID!,$b:String!){updatePullRequestReview(input:{pullRequestReviewId:$id,body:$b}){pullRequestReview{id}}}",
            _ => return Err(Error::NotFound(msg!("comment"))),
        };
        self.gql(m, json!({ "id": id, "b": body })).await.map(|_| ())
    }

    pub async fn set_resolved(&self, thread_id: &str, resolved: bool) -> Result<()> {
        let m = if resolved {
            "mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{id}}}"
        } else {
            "mutation($id:ID!){unresolveReviewThread(input:{threadId:$id}){thread{id}}}"
        };
        self.gql(m, json!({ "id": thread_id })).await.map(|_| ())
    }

    pub async fn react(&self, subject_id: &str, content: &str, add: bool) -> Result<()> {
        let m = if add {
            "mutation($id:ID!,$c:ReactionContent!){addReaction(input:{subjectId:$id,content:$c}){reaction{content}}}"
        } else {
            "mutation($id:ID!,$c:ReactionContent!){removeReaction(input:{subjectId:$id,content:$c}){reaction{content}}}"
        };
        self.gql(m, json!({ "id": subject_id, "c": content })).await.map(|_| ())
    }

    pub async fn create_release(&self, tag: &str, target: &str, name: &str, body: &str) -> Result<String> {
        let v = self
            .req(
                reqwest::Method::POST,
                &format!("{}/releases", self.rp()),
                Some(json!({ "tag_name": tag, "target_commitish": target, "name": name, "body": body })),
            )
            .await?;
        Ok(v["html_url"].as_str().unwrap_or("").into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_a_pull_request_from_a_fork() {
        let on = |head: Value, origin| GitHub::summary(&json!({ "number": 1, "title": "T", "head": { "ref": "release/2.5", "repo": head }, "base": { "ref": "main", "repo": { "full_name": "us/r" } }, "user": { "login": "x", "avatar_url": "https://avatars.example/x" }, "state": "open" }), "me", origin);
        let pr = |head| on(head, None);
        assert_eq!(pr(Value::Null).author_avatar, "https://avatars.example/x");
        assert!(!pr(json!({ "full_name": "us/r" })).fork);
        assert!(pr(json!({ "full_name": "them/r" })).fork);
        // Its fork deleted since: still not origin's branch.
        assert!(pr(Value::Null).fork);
        // Pull requests read on the repository origin was forked from: a head in origin is ours, any other a fork's.
        assert!(!on(json!({ "full_name": "Me/R" }), Some("me/r")).fork);
        assert!(on(json!({ "full_name": "us/r" }), Some("me/r")).fork);
        assert!(on(Value::Null, Some("me/r")).fork);
    }

    #[test]
    fn reads_a_forks_parent_and_push_access() {
        let fork = RepoInfo::read(&json!({ "full_name": "me/r", "fork": true, "parent": { "full_name": "us/r" }, "permissions": { "push": true } }));
        assert_eq!(fork, RepoInfo { full_name: "me/r".into(), parent: Some("us/r".into()), can_push: true });
        // Someone else's repository: not a fork, and read only.
        let theirs = RepoInfo::read(&json!({ "full_name": "us/r", "fork": false, "permissions": { "push": false, "pull": true } }));
        assert_eq!((theirs.parent, theirs.can_push), (None, false));
    }

    /// A fake API serving `/user/repos` pages of 100, 100 and 1 repositories.
    #[tokio::test]
    async fn lists_every_page_of_the_users_repos() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let api = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            loop {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = vec![0; 4096];
                let n = sock.read(&mut buf).await.unwrap();
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let page: usize = req.split("page=").nth(2).and_then(|s| s.split('&').next()).and_then(|s| s.parse().ok()).unwrap();
                let count = [100, 100, 1][page - 1];
                let repos: Vec<Value> = (0..count)
                    .map(|i| json!({ "full_name": format!("o/r{page}-{i}"), "description": null, "private": true, "clone_url": "https://x/o/r.git", "ssh_url": "git@x:o/r.git", "id": 1, "fork": i == 0, "updated_at": "2026-01-02T03:04:05Z" }))
                    .collect();
                let body = Value::Array(repos).to_string();
                let res = format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                sock.write_all(res.as_bytes()).await.unwrap();
            }
        });
        let gh = GitHub::new(RepoRef::default(), "t".into(), Some(api));
        let repos = gh.user_repos().await.unwrap();
        assert_eq!(repos.len(), 201);
        assert_eq!(repos[200].full_name, "o/r3-0");
        assert_eq!(serde_json::to_value(&repos[0]).unwrap()["sshUrl"], "git@x:o/r.git");
        assert!(repos[0].fork && !repos[1].fork);
        assert_eq!(serde_json::to_value(&repos[0]).unwrap()["updatedAt"], "2026-01-02T03:04:05Z");
    }

    /// A fake GraphQL API refusing project fields (a token from before the project scope) and serving issues 50 a page.
    #[tokio::test]
    async fn issues_go_without_project_boards_when_the_token_cant_read_them() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let api = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            loop {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut req = Vec::new();
                let mut buf = vec![0; 8192];
                // Headers and body can come in separate reads.
                let body = loop {
                    let n = sock.read(&mut buf).await.unwrap();
                    req.extend_from_slice(&buf[..n]);
                    let text = String::from_utf8_lossy(&req).to_string();
                    let Some((head, body)) = text.split_once("\r\n\r\n") else { continue };
                    let len: usize = head.lines().find_map(|l| l.to_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse().unwrap())).unwrap_or(0);
                    if n == 0 || body.len() >= len {
                        break body.to_string();
                    }
                };
                let q: Value = serde_json::from_str(&body).unwrap();
                let out = if q["query"].as_str().unwrap().contains("projectItems") {
                    json!({ "errors": [{ "type": "INSUFFICIENT_SCOPES", "message": "Your token has not been granted the required scopes to execute this query." }] })
                } else {
                    let page = if q["variables"]["after"].is_null() { 0 } else { 1 };
                    let nodes: Vec<Value> = (0..50).map(|i| json!({ "number": page * 50 + i, "state": "OPEN" })).collect();
                    json!({ "data": { "repository": { "issues": { "nodes": nodes, "pageInfo": { "hasNextPage": true, "endCursor": "c" } } } } })
                };
                let body = out.to_string();
                let res = format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                sock.write_all(res.as_bytes()).await.unwrap();
            }
        });
        let gh = GitHub::new(RepoRef { owner: "o".into(), repo: "r".into(), ..Default::default() }, "t".into(), Some(api));
        let got = gh.issues(json!({ "states": ["OPEN"] }), 60).await.unwrap();
        assert_eq!((got.len(), got[59]["number"].as_u64()), (60, Some(59)));
        assert!(explain("Your token has not been granted the required scopes to execute this query.").contains("Sign in to GitHub again"));
    }

    /// A fake API: forking answers with the user's fork, and a pull request opened on the repository origin was forked
    /// from names its head `owner:branch` and reads as ours, not a fork's.
    #[tokio::test]
    async fn opens_a_forks_pull_request_on_its_parent() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let api = format!("http://{}", listener.local_addr().unwrap());
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        tokio::spawn(async move {
            loop {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut req = Vec::new();
                let mut buf = vec![0; 8192];
                let (line, body) = loop {
                    let n = sock.read(&mut buf).await.unwrap();
                    req.extend_from_slice(&buf[..n]);
                    let text = String::from_utf8_lossy(&req).to_string();
                    let Some((head, body)) = text.split_once("\r\n\r\n") else { continue };
                    let len: usize = head.lines().find_map(|l| l.to_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse().unwrap())).unwrap_or(0);
                    if n == 0 || body.len() >= len {
                        break (head.lines().next().unwrap().to_string(), body.to_string());
                    }
                };
                let out = match line.split(' ').take(2).collect::<Vec<_>>()[..] {
                    ["GET", "/user"] => json!({ "login": "me" }),
                    ["POST", "/repos/us/app/forks"] => json!({ "full_name": "me/app", "private": false, "clone_url": "https://github.com/me/app.git", "ssh_url": "git@github.com:me/app.git", "description": null }),
                    ["POST", "/repos/us/app/pulls"] => {
                        let b: Value = serde_json::from_str(&body).unwrap();
                        json!({ "number": 7, "title": b["title"], "head": { "ref": "feat/x", "repo": { "full_name": "me/app" } }, "base": { "ref": "main", "repo": { "full_name": "us/app" } }, "user": { "login": "me" }, "state": "open" })
                    }
                    ["PATCH", "/repos/us/app/pulls/7"] => json!({ "number": 7 }),
                    _ => json!({ "message": "Not Found" }),
                };
                tx.send((line, body)).unwrap();
                let res = format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{out}", out.to_string().len());
                sock.write_all(res.as_bytes()).await.unwrap();
            }
        });
        let repo = |owner: &str| RepoRef { host: "github.com".into(), owner: owner.into(), repo: "app".into(), port: None };

        let fork = GitHub::new(repo("us"), "t".into(), Some(api.clone())).fork().await.unwrap();
        assert_eq!((fork.full_name.as_str(), fork.ssh_url.as_str()), ("me/app", "git@github.com:me/app.git"));
        assert!(rx.recv().await.unwrap().1.contains("default_branch_only"));

        assert!(!GitHub::new(repo("us"), "t".into(), None).retargeted());
        let gh = GitHub::new(repo("me"), "t".into(), Some(api)).retarget(repo("us"));
        assert!(gh.retargeted());
        assert_eq!(gh.head_of("feat/x"), "me:feat/x");
        let pr = gh.create(&gh.head_of("feat/x"), "main", "T", "", false).await.unwrap();
        assert!(!pr.fork, "its head lives in origin");
        rx.recv().await.unwrap();
        let (line, body) = rx.recv().await.unwrap();
        assert!(line.starts_with("POST /repos/us/app/pulls"), "{line}");
        assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["head"], "me:feat/x");

        // Its target changed afterwards: only the base goes, on the repository it is on.
        gh.set_base(7, "release/2").await.unwrap();
        let (line, body) = rx.recv().await.unwrap();
        assert!(line.starts_with("PATCH /repos/us/app/pulls/7"), "{line}");
        assert_eq!(serde_json::from_str::<Value>(&body).unwrap(), json!({ "base": "release/2" }));
    }

    use super::super::{fake, PrHost};

    fn on(api: &str) -> GitHub {
        GitHub::new(RepoRef { host: "github.com".into(), owner: "acme".into(), repo: "web".into(), port: None }, "t".into(), Some(api.into()))
    }

    fn pull(number: u64, author: Value, extra: Value) -> Value {
        let repo = json!({ "full_name": "acme/web" });
        let mut v = json!({ "number": number, "node_id": format!("PR_{number}"), "title": "T", "head": { "ref": format!("feat/{number}"), "sha": "h1", "repo": repo }, "base": { "ref": "main", "sha": "b1", "repo": repo }, "user": author, "state": "open", "updated_at": format!("2026-12-{:02}", number % 28 + 1) });
        v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        v
    }

    #[tokio::test]
    async fn lists_every_open_pull_request_and_where_it_stands() {
        let (api, _) = fake::serve(|line, body| {
            let user = |l: &str| json!({ "login": l });
            let out = match line {
                "GET /user" => user("me"),
                l if l.contains("state=open") && l.ends_with("page=1") => (101..=200).map(|n| pull(n, user(if n == 101 { "me" } else { "sofia" }), json!({}))).collect(),
                // Opened long ago: not among the last updated ones.
                l if l.contains("state=open") => json!([pull(3, Value::Null, json!({ "updated_at": "2024-01-01" }))]),
                l if l.contains("state=closed") => json!([pull(90, user("me"), json!({ "state": "closed", "merged_at": "2026-12-30", "updated_at": "2026-12-30" }))]),
                "POST /graphql" if body["query"].as_str().unwrap().contains("search(") => {
                    assert_eq!(body["variables"]["q"], "repo:acme/web is:pr is:open review-requested:@me");
                    json!({ "data": { "search": { "nodes": [{ "number": 101 }, { "number": 102 }] } } })
                }
                _ => json!({ "data": { "repository": { "pullRequests": { "nodes": [
                    { "number": 101, "mergeable": "MERGEABLE", "statusCheckRollup": { "state": "SUCCESS" }, "latestOpinionatedReviews": { "nodes": [{ "state": "APPROVED", "author": { "login": "sofia" } }] }, "reviewThreads": { "nodes": [{ "isResolved": true }] } },
                    // Asked again since they wanted changes: nobody's vote stands.
                    { "number": 102, "mergeable": "CONFLICTING", "statusCheckRollup": { "state": "FAILURE" }, "latestOpinionatedReviews": { "nodes": [{ "state": "CHANGES_REQUESTED", "author": { "login": "malik" } }] }, "reviewRequests": { "nodes": [{ "requestedReviewer": { "login": "malik" } }] }, "reviewThreads": { "nodes": [{ "isResolved": true }, { "isResolved": false }] } },
                    { "number": 103, "mergeable": "UNKNOWN", "statusCheckRollup": null, "latestOpinionatedReviews": { "nodes": [{ "state": "APPROVED", "author": { "login": "sofia" } }, { "state": "CHANGES_REQUESTED", "author": null }] }, "reviewThreads": { "nodes": [] } },
                    // One approval, and its base branch wants two.
                    { "number": 105, "mergeable": "MERGEABLE", "mergeStateStatus": "BLOCKED", "reviewDecision": "REVIEW_REQUIRED", "statusCheckRollup": { "state": "SUCCESS" }, "latestOpinionatedReviews": { "nodes": [{ "state": "APPROVED", "author": { "login": "sofia" } }] } },
                ] } } } }),
            };
            (200, out)
        })
        .await;
        let got = on(&api).list().await.unwrap();
        assert_eq!((got.len(), got[0].number, got[101].number), (102, 90, 3), "the merged one was updated last, the oldest open one is there");
        assert_eq!((got[0].state.as_str(), got[101].author.as_str()), ("merged", "ghost"));
        let pr = |n: u64| got.iter().find(|p| p.number == n).unwrap();
        let hint = |checks: &str, review: &str, conflict, unresolved| Some(PrHint { checks: Some(checks.into()), review: Some(review.into()), conflict, unresolved: Some(unresolved), blocked: None });
        assert_eq!(pr(101).hint, hint("pass", "approve", Some(false), false));
        assert_eq!(pr(102).hint, hint("fail", "none", Some(true), true));
        assert_eq!(pr(103).hint, hint("none", "changes", None, false), "GitHub still works out its conflicts");
        assert_eq!(pr(104).hint, None);
        assert_eq!(pr(105).hint, Some(PrHint { blocked: Some("review".into()), ..hint("pass", "approve", Some(false), false).unwrap() }));
        // Asked of a team of the user's; never of the author.
        assert!(pr(102).review_requested && !pr(101).review_requested);
    }

    #[tokio::test]
    async fn the_list_goes_without_hints_when_graphql_refuses() {
        let (api, _) = fake::serve(|line, _| match line {
            "GET /user" => (200, json!({ "login": "me" })),
            "POST /graphql" => (502, json!("<html>Bad gateway</html>")),
            l if l.contains("state=open") => (200, json!([pull(1, json!({ "login": "sofia" }), json!({ "requested_reviewers": [{ "login": "me" }] }))])),
            _ => (200, json!([])),
        })
        .await;
        let got = on(&api).list().await.unwrap();
        assert!(got.len() == 1 && got[0].hint.is_none() && got[0].review_requested);
    }

    #[tokio::test]
    async fn a_token_that_cannot_read_checks_gets_the_other_hints() {
        let (api, _) = fake::serve(|line, body| {
            (200, match line {
                "GET /user" => json!({ "login": "me" }),
                "POST /graphql" if body["query"].as_str().unwrap().contains("statusCheckRollup") => json!({ "data": { "repository": null }, "errors": [{ "message": "Resource not accessible by personal access token" }] }),
                "POST /graphql" => json!({ "data": { "repository": { "pullRequests": { "nodes": [{ "number": 1, "mergeable": "MERGEABLE", "mergeStateStatus": "UNSTABLE" }, { "number": 2, "mergeStateStatus": "CLEAN" }] } } } }),
                l if l.contains("state=open") => json!([pull(1, json!({ "login": "sofia" }), json!({})), pull(2, json!({ "login": "sofia" }), json!({}))]),
                _ => json!([]),
            })
        })
        .await;
        let got = on(&api).list().await.unwrap();
        let hint = |n: u64| got.iter().find(|p| p.number == n).unwrap().hint.clone().unwrap();
        assert_eq!(hint(1), PrHint { review: Some("none".into()), conflict: Some(false), unresolved: Some(false), ..Default::default() });
        assert_eq!(hint(2).checks.as_deref(), Some("pass"), "GitHub says none fails or runs");
    }

    #[tokio::test]
    async fn a_list_that_has_not_changed_is_not_sent_again() {
        let title = std::sync::Arc::new(std::sync::Mutex::new("Add search"));
        let now = title.clone();
        let (api, mut rx) = fake::serve(move |line, _| match line {
            "GET /user" => (200, json!({ "login": "me" })),
            "POST /graphql" => (502, Value::Null),
            l if l.contains("state=open") => (200, json!([pull(1, json!({ "login": "me" }), json!({ "title": *now.lock().unwrap() }))])),
            _ => (200, json!([])),
        })
        .await;
        let gh = on(&api);
        let titles = || async { gh.list().await.unwrap().into_iter().map(|p| p.title).collect::<Vec<_>>() };
        let mut unchanged = || fake::asked(&mut rx).iter().filter(|(l, _)| l.starts_with("304 GET /repos/acme/web/pulls?")).count();
        assert_eq!((titles().await, unchanged()), (vec!["Add search".to_string()], 0));
        assert_eq!((titles().await, unchanged()), (vec!["Add search".to_string()], 2), "open ones, then closed ones");
        *title.lock().unwrap() = "Add fast search";
        assert_eq!((titles().await, unchanged()), (vec!["Add fast search".to_string()], 1));
    }

    #[tokio::test]
    async fn slow_hints_leave_what_came_by_then() {
        let (api, _) = fake::serve(|line, body| match line {
            "GET /user" => (200, json!({ "login": "me" })),
            "POST /graphql" if body["query"].as_str().unwrap().contains("search(") => (200, json!({ "data": { "search": { "nodes": [{ "number": 1 }] } } })),
            "POST /graphql" if body["variables"]["after"].is_null() => {
                (200, json!({ "data": { "repository": { "pullRequests": { "pageInfo": { "hasNextPage": true, "endCursor": "c1" }, "nodes": [{ "number": 2, "mergeable": "CONFLICTING" }] } } } }))
            }
            "POST /graphql" => (0, Value::Null),
            l if l.contains("state=open") => (200, json!([pull(2, json!({ "login": "sofia" }), json!({})), pull(1, json!({ "login": "sofia" }), json!({}))])),
            _ => (200, json!([])),
        })
        .await;
        let got = on(&api).list().await.unwrap();
        let of = |n: u64| got.iter().find(|p| p.number == n).unwrap();
        assert_eq!(of(2).hint.as_ref().and_then(|h| h.conflict), Some(true));
        assert!(of(1).hint.is_none() && of(1).review_requested, "a review asked of a team of the user's");
    }

    #[tokio::test]
    async fn details_read_statuses_and_who_was_asked_again() {
        let (api, _) = fake::serve(|line, body| {
            let q = body["query"].as_str().unwrap_or("");
            let conn = |k: &str, nodes: Value| json!({ "data": { "repository": { "pullRequest": { k: { "nodes": nodes } } } } });
            let out = match line {
                "GET /user" => json!({ "login": "me" }),
                "GET /repos/acme/web/pulls/7" => pull(7, json!({ "login": "me" }), json!({ "mergeable": true, "mergeable_state": "blocked", "body": null })),
                l if l.contains("/check-runs") => json!({ "check_runs": [
                    { "name": "build", "status": "completed", "conclusion": "success", "html_url": "https://github.com/x" },
                    { "name": "deploy", "status": "completed", "conclusion": "action_required" },
                ] }),
                // An outside CI server: a status, not a check run.
                l if l.contains("/commits/h1/status") => json!({ "statuses": [{ "context": "ci/jenkins", "state": "failure", "target_url": "https://ci.acme.io/7" }, { "context": "lint", "state": "pending", "target_url": "" }] }),
                _ if q.contains("reviewThreads(") => conn("reviewThreads", json!([])),
                _ if q.contains("reviewRequests(") => conn("reviewRequests", json!([{ "requestedReviewer": { "login": "malik" } }, { "requestedReviewer": { "name": "Design" } }])),
                _ if q.contains("reviewDecision") => json!({ "data": { "repository": { "pullRequest": { "reviewDecision": "REVIEW_REQUIRED" } } } }),
                _ if q.contains("reviews(") => conn("reviews", json!([{ "author": { "login": "malik" }, "state": "CHANGES_REQUESTED", "body": "" }, { "author": { "login": "sofia" }, "state": "APPROVED", "body": "" }])),
                // The user can edit both, as anyone who can write to the repository.
                _ => conn("comments", json!([{ "id": "c1", "viewerDidAuthor": false, "viewerCanUpdate": true }, { "id": "c2", "viewerDidAuthor": true, "viewerCanUpdate": true }])),
            };
            (200, out)
        })
        .await;
        let d = on(&api).detail(7).await.unwrap();
        let said: Vec<(bool, bool)> = d.threads.iter().map(|t| (t.comments[0].mine, t.comments[0].can_edit)).collect();
        assert_eq!(said, [(false, true), (true, true)], "someone else's stays theirs");
        let checks: Vec<(&str, &str, Option<&str>)> = d.checks.iter().map(|c| (c.name.as_str(), c.status.as_str(), c.url.as_deref())).collect();
        assert_eq!(checks, [("build", "pass", Some("https://github.com/x")), ("deploy", "wait", None), ("ci/jenkins", "fail", Some("https://ci.acme.io/7")), ("lint", "run", None)]);
        let votes: Vec<(&str, &str)> = d.reviewers.iter().map(|r| (r.login.as_str(), r.vote.as_str())).collect();
        assert_eq!(votes, [("malik", "pending"), ("sofia", "approve"), ("Design", "pending")]);
        assert_eq!((d.blocked.as_deref(), d.conflict), (Some("review"), false));
        let why = |state: &str, decision: Value| blocked(&json!(state), &decision);
        assert_eq!(why("blocked", json!("APPROVED")).as_deref(), Some("rules"), "approved: another rule holds it");
        assert_eq!((why("behind", Value::Null).as_deref(), why("clean", Value::Null)), (Some("behind"), None));
    }

    #[tokio::test]
    async fn checks_it_could_not_read_are_not_taken_for_none() {
        let unread = |state: &'static str| async move {
            let (api, _) = fake::serve(move |line, _| match line {
                "GET /user" => (200, json!({ "login": "me" })),
                "GET /repos/acme/web/pulls/7" => (200, pull(7, json!({ "login": "me" }), json!({ "mergeable": true, "mergeable_state": state }))),
                // A fine-grained token has no right to read check runs.
                l if l.contains("/check-runs") => (403, json!({ "message": "Resource not accessible by personal access token" })),
                l if l.contains("/commits/h1/status") => (200, json!({ "statuses": [] })),
                _ => (200, json!({ "data": {} })),
            })
            .await;
            on(&api).detail(7).await.unwrap().checks_unread
        };
        assert!(unread("unstable").await);
        assert!(!unread("clean").await, "GitHub says none fails or runs");
    }

    #[tokio::test]
    async fn merges_what_was_read_a_way_the_repository_allows() {
        let (api, mut rx) = fake::serve(|line, body| match line {
            "GET /repos/acme/web" => (200, json!({ "allow_squash_merge": true, "allow_merge_commit": false, "allow_rebase_merge": true })),
            "PUT /repos/acme/web/pulls/7/merge" if body["sha"] == "old" => (409, json!({ "message": "Head branch was modified. Review and try the merge again." })),
            _ => (200, json!({ "merged": true })),
        })
        .await;
        let gh = PrHost::GitHub(on(&api));
        gh.merge(7, "merge", Some("h1")).await.unwrap();
        assert_eq!(fake::asked(&mut rx)[1].1, json!({ "merge_method": "squash", "sha": "h1" }));
        gh.merge(7, "rebase", None).await.unwrap();
        assert_eq!(fake::asked(&mut rx)[1].1, json!({ "merge_method": "rebase" }));
        let e = gh.merge(7, "merge", Some("old")).await.unwrap_err();
        assert!(matches!(e, Error::Refused(_)) && e.to_string().starts_with("It got new commits"), "{e}");
    }

    #[tokio::test]
    async fn a_draft_is_marked_ready_by_its_id() {
        let (api, mut rx) = fake::serve(|line, _| (200, if line.starts_with("GET") { pull(7, json!({ "login": "me" }), json!({ "draft": true })) } else { json!({ "data": {} }) })).await;
        on(&api).set_ready(7).await.unwrap();
        let (line, body) = fake::asked(&mut rx).pop().unwrap();
        assert!(line == "POST /graphql" && body["query"].as_str().unwrap().contains("markPullRequestReadyForReview"));
        assert_eq!(body["variables"]["id"], "PR_7");
    }

    #[tokio::test]
    async fn refusals_say_what_is_wrong() {
        let (api, _) = fake::serve(|line, _| match line {
            "GET /user" => (200, json!({ "login": "me" })),
            "POST /repos/acme/web/pulls" => (422, json!({ "message": "Validation Failed", "errors": [{ "resource": "PullRequest", "code": "custom", "message": "A pull request already exists for acme:feat/x." }, { "resource": "PullRequest", "field": "base", "code": "invalid" }] })),
            _ => (503, json!("<html>Unicorn!</html>")),
        })
        .await;
        let gh = on(&api);
        let e = gh.create("feat/x", "nope", "T", "", false).await.unwrap_err().to_string();
        assert_eq!(e, "http error: GitHub 422 Unprocessable Entity: Validation Failed: A pull request already exists for acme:feat/x., base invalid");
        assert_eq!(gh.detail(1).await.unwrap_err().to_string(), "http error: GitHub 503 Service Unavailable", "no web page in a message");
    }

    #[test]
    fn line_comments_name_the_side_and_the_commit() {
        let pos = |kind, old, new| DiffPos { kind, old, new };
        let mut at = LineAnchor { path: "src/a.rs".into(), from: None, head: "abc123".into(), start: None, end: pos('+', 9, 12), end_len: 4 };
        assert_eq!(line_comment_body(&at, "Nit"), json!({ "body": "Nit", "commit_id": "abc123", "path": "src/a.rs", "line": 12, "side": "RIGHT" }));
        // From a removed line to an added one: each numbered in its own version.
        at.start = Some(pos('-', 7, 11));
        let b = line_comment_body(&at, "Nit");
        assert_eq!((&b["start_line"], &b["start_side"], &b["line"], &b["side"]), (&json!(7), &json!("LEFT"), &json!(12), &json!("RIGHT")));
        // A range of one line is one line.
        at.start = Some(at.end);
        assert!(line_comment_body(&at, "Nit").get("start_line").is_none());
        at.end = pos(' ', 20, 23);
        assert_eq!(line_comment_body(&at, "Nit")["line"], 23);
    }

    #[test]
    fn reads_the_anchor_the_files_view_sends() {
        let sent = json!({ "projectId": "p", "number": 42, "path": "src/a.rs", "head": "cf06", "start": { "kind": "+", "old": 113, "new": 166 }, "end": { "kind": " ", "old": 114, "new": 176 }, "endLen": 9, "body": "Hm" });
        let at: LineAnchor = serde_json::from_value(sent).unwrap();
        assert_eq!((at.first().line(), at.end.line(), at.end_len, at.multi(), at.from), (166, 176, 9, true, None));
    }

    #[test]
    fn explains_org_oauth_restrictions() {
        let gh = "Although you appear to have the correct authorization credentials, the `acme` organization has enabled OAuth App access restrictions, meaning that data access to third-parties is limited.";
        assert_eq!(explain(gh), "The acme organization has not approved Gitnetix yet. In Git providers, use Organization access to grant or request it.");
        assert!(explain("the organization has enabled OAuth App access restrictions").starts_with("This organization "));
        assert_eq!(explain("Not Found"), "Not Found");
        assert!(explain("Bad credentials").contains("Sign in to GitHub again"));
    }
}
