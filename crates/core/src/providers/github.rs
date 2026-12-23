//! GitHub pull requests, reviews, conversations and releases (REST + GraphQL).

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

#[derive(Debug, Clone, Serialize, Deserialize)]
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
}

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
    /// The signed-in user may edit it (usually: they wrote it).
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
    pub checks: Vec<Check>,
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
const COMMENT: &str = "id databaseId author{login} body createdAt viewerCanUpdate reactionGroups{content viewerHasReacted reactors{totalCount}}";

/// Fields of an issue as tickets read them. `projectItems` needs the project scope, `issueType` a recent GitHub.
const ISSUE: &str = "number title body url state stateReason createdAt closedAt author{login} assignees(first:5){nodes{login name avatarUrl}} labels(first:20){nodes{name}} comments(last:10){totalCount nodes{createdAt author{login}}} milestone{title} issueType{name} projectItems(first:5){nodes{project{title} fieldValueByName(name:\"Status\"){... on ProjectV2ItemFieldSingleSelectValue{name}} priority:fieldValueByName(name:\"Priority\"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}";
/// [`ISSUE`] without what an older token or server can't read.
const ISSUE_LEAN: &str = "number title body url state stateReason createdAt closedAt author{login} assignees(first:5){nodes{login name avatarUrl}} labels(first:20){nodes{name}} comments(last:10){totalCount nodes{createdAt author{login}}} milestone{title}";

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
        let text = res.text().await?;
        let v: Value = if text.is_empty() { Value::Null } else { serde_json::from_str(&text).unwrap_or(Value::String(text)) };
        if !status.is_success() {
            // Even renewed, the sign-in is turned down (removed on GitHub, or unused for 6 months): the UIs offer a new one.
            if status == reqwest::StatusCode::UNAUTHORIZED && github_com {
                crate::log::emit(crate::events::Event::GithubSignedOut);
            }
            let msg = v["message"].as_str().map(String::from).unwrap_or_else(|| v.to_string());
            return Err(Error::Http(format!("GitHub {status}: {}", explain(&msg))));
        }
        Ok(v)
    }

    async fn get(&self, path: &str) -> Result<Value> {
        self.req(reqwest::Method::GET, path, None).await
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
    async fn pages(&self, query: &str, mut vars: Value, path: &[&str], cap: usize) -> Result<Vec<Value>> {
        let mut out = Vec::new();
        loop {
            let d = self.gql(query, vars.clone()).await?;
            let conn = path.iter().fold(&d, |v, k| &v[*k]);
            out.extend(conn["nodes"].as_array().into_iter().flatten().cloned());
            if conn["pageInfo"]["hasNextPage"] != true || out.len() >= cap {
                out.truncate(cap);
                return Ok(out);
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
        let author = v["user"]["login"].as_str().unwrap_or("").to_string();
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
        }
    }

    pub async fn list(&self) -> Result<Vec<PrSummary>> {
        let me = self.me().await?;
        let v = self.get(&format!("{}/pulls?state=all&per_page=60&sort=updated&direction=desc", self.rp())).await?;
        Ok(v.as_array().into_iter().flatten().map(|p| Self::summary(p, &me, self.origin.as_deref())).collect())
    }

    pub async fn detail(&self, number: u64) -> Result<PrDetail> {
        let me = self.me().await?;
        let p = self.get(&format!("{}/pulls/{number}", self.rp())).await?;
        let summary = Self::summary(&p, &me, self.origin.as_deref());
        let sha = p["head"]["sha"].as_str().unwrap_or("").to_string();

        let checks = match self.get(&format!("{}/commits/{sha}/check-runs?per_page=50", self.rp())).await {
            Ok(c) => c["check_runs"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|r| Check {
                    name: r["name"].as_str().unwrap_or("").into(),
                    status: match (r["status"].as_str(), r["conclusion"].as_str()) {
                        (Some("completed"), Some("success" | "neutral" | "skipped")) => "pass",
                        (Some("completed"), _) => "fail",
                        _ => "run",
                    }
                    .into(),
                    url: r["html_url"].as_str().map(Into::into),
                })
                .collect(),
            Err(_) => Vec::new(),
        };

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
        let (mut thread_nodes, comment_nodes, review_nodes, request_nodes) = futures_util::try_join!(
            self.all_pages(&threads_q, vars.clone(), &["repository", "pullRequest", "reviewThreads"]),
            self.all_pages(&comments_q, vars.clone(), &["repository", "pullRequest", "comments"]),
            self.all_pages(&reviews_q, vars.clone(), &["repository", "pullRequest", "reviews"]),
            self.all_pages(&requests_q, vars.clone(), &["repository", "pullRequest", "reviewRequests"]),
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
            if !login.is_empty() && !reviewers.iter().any(|x| x.login == login) {
                reviewers.push(Reviewer { login, vote: "pending".into() });
            }
        }

        let mergeable = p["mergeable"].as_bool();
        Ok(PrDetail {
            body: p["body"].as_str().unwrap_or("").into(),
            conflict: p["mergeable_state"] == "dirty" || mergeable == Some(false),
            mergeable,
            checks,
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

    pub async fn merge(&self, number: u64, method: &str) -> Result<()> {
        self.req(reqwest::Method::PUT, &format!("{}/pulls/{number}/merge", self.rp()), Some(json!({ "merge_method": method })))
            .await
            .map(|_| ())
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
