//! Bitbucket Cloud pull requests, reviews and comments (REST 2.0). Bitbucket has no reactions
//! and no releases, and a declined pull request stays declined. A thread id is `pr/comment`
//! and so is a comment id, since Bitbucket only addresses them under their pull request.

use serde_json::{json, Value};

use super::github::{review_of, Check, Comment, LineAnchor, PrDetail, PrHint, PrSummary, Reviewer, Thread, UserRepo};
use super::RepoRef;
use crate::error::{Error, Result};
use crate::msg;

/// The Gitnetix OAuth consumer in a Bitbucket workspace, baked in at build time so the secret
/// stays out of the repo, as for Jira. Its callback URL must be exactly `REDIRECT`; permissions:
/// Account read, Repositories read, Pull requests write, Webhooks read and write (live updates).
const CLIENT_ID: Option<&str> = option_env!("GITNETIX_BITBUCKET_CLIENT_ID");
const CLIENT_SECRET: Option<&str> = option_env!("GITNETIX_BITBUCKET_CLIENT_SECRET");

/// Bitbucket checks the redirect against the consumer's callback URL, so the port is fixed.
pub const PORT: u16 = 47822;
pub const REDIRECT: &str = "http://127.0.0.1:47822/callback";
pub const AUTHORIZE_URL: &str = "https://bitbucket.org/site/oauth2/authorize";
pub const TOKEN_URL: &str = "https://bitbucket.org/site/oauth2/access_token";
const API: &str = "https://api.bitbucket.org/2.0";

pub fn client() -> Result<(&'static str, &'static str)> {
    match (CLIENT_ID, CLIENT_SECRET) {
        (Some(id), Some(secret)) if !id.is_empty() && !secret.is_empty() => Ok((id, secret)),
        _ => Err(Error::Unsupported(msg!("Bitbucket sign-in is not set up in this build; use an API token"))),
    }
}

pub struct Bitbucket {
    http: reqwest::Client,
    /// [`API`], or a test's.
    api: String,
    auth: String,
    pub repo: RepoRef,
}

/// The signed-in account: `uuid` tells their pull requests and comments apart, `name` is shown.
struct Me {
    uuid: String,
    name: String,
}

fn check_status(s: &str) -> &'static str {
    match s {
        "SUCCESSFUL" => "pass",
        "FAILED" | "STOPPED" => "fail",
        _ => "run",
    }
}

fn split_id(id: &str) -> Result<(u64, u64)> {
    id.split_once('/').and_then(|(a, b)| Some((a.parse().ok()?, b.parse().ok()?))).ok_or_else(|| Error::Invalid(msg!("bad Bitbucket id {id}", id)))
}

/// Whether `head` is still pull request `p`'s head commit, which Bitbucket gives 12 characters long.
fn same_commit(p: &Value, head: &str) -> bool {
    let now = p["source"]["commit"]["hash"].as_str().unwrap_or("");
    !now.is_empty() && !head.is_empty() && (head.starts_with(now) || now.starts_with(head))
}

/// The comment a reply chain starts from.
fn root_of(id: u64, parents: &std::collections::HashMap<u64, u64>) -> u64 {
    let mut at = id;
    // Bounded, in case the API ever answers with a loop.
    for _ in 0..1000 {
        match parents.get(&at) {
            Some(p) => at = *p,
            None => break,
        }
    }
    at
}

/// Conversations from a pull request's comments: each starts at a comment without a parent and
/// holds every reply under it. `me`: the signed-in account's uuid.
fn threads(number: u64, comments: &[Value], me: &str) -> Vec<Thread> {
    let comments: Vec<&Value> = comments.iter().filter(|c| c["deleted"] != true).collect();
    let parents: std::collections::HashMap<u64, u64> = comments.iter().filter_map(|c| Some((c["id"].as_u64()?, c["parent"]["id"].as_u64()?))).collect();
    let comment = |c: &Value| Comment {
        id: format!("{number}/{}", c["id"]),
        database_id: c["id"].as_u64(),
        author: c["user"]["display_name"].as_str().unwrap_or("ghost").into(),
        body: c["content"]["raw"].as_str().unwrap_or("").into(),
        created_at: c["created_on"].as_str().unwrap_or("").into(),
        reactions: vec![],
        mine: c["user"]["uuid"].as_str() == Some(me),
        can_edit: c["user"]["uuid"].as_str() == Some(me),
    };
    let mut threads: Vec<Thread> = Vec::new();
    for c in comments.iter().filter(|c| c["parent"].is_null()) {
        let inline = &c["inline"];
        threads.push(Thread {
            id: format!("{number}/{}", c["id"]),
            path: inline["path"].as_str().map(String::from),
            line: inline["to"].as_u64().or(inline["from"].as_u64()),
            old: inline["to"].is_null() && inline["from"].is_u64(),
            outdated: inline["outdated"] == true,
            resolved: !c["resolution"].is_null(),
            resolvable: inline.is_object(),
            snippet: vec![],
            comments: vec![comment(c)],
            review: None,
        });
    }
    for c in comments.iter().filter(|c| !c["parent"].is_null()) {
        let root = format!("{number}/{}", root_of(c["id"].as_u64().unwrap_or(0), &parents));
        if let Some(t) = threads.iter_mut().find(|t| t.id == root) {
            t.comments.push(comment(c));
        }
    }
    for t in &mut threads {
        t.comments.sort_by(|a, b| a.created_at.cmp(&b.created_at));
    }
    threads.sort_by(|a, b| {
        let da = a.comments.first().map(|c| c.created_at.as_str()).unwrap_or("");
        let db = b.comments.first().map(|c| c.created_at.as_str()).unwrap_or("");
        da.cmp(db)
    });
    threads
}

/// A removed line goes by its number in the destination (`from`), any other by its number in the source (`to`).
fn line_comment_body(at: &LineAnchor, body: &str) -> Value {
    let inline = if at.end.removed() { json!({ "path": at.path, "from": at.end.old }) } else { json!({ "path": at.path, "to": at.end.new }) };
    json!({ "content": { "raw": body }, "inline": inline })
}

/// Votes from a pull request's participants: reviewers who have not voted wait, others count once they approve.
fn reviewers(pr: &Value) -> Vec<Reviewer> {
    pr["participants"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|x| {
            let vote = match (x["state"].as_str(), x["approved"] == true) {
                (Some("changes_requested"), _) => "changes",
                (_, true) => "approve",
                _ if x["role"] == "REVIEWER" => "pending",
                _ => return None,
            };
            Some(Reviewer { login: x["user"]["display_name"].as_str().unwrap_or("").into(), vote: vote.into() })
        })
        .collect()
}

impl Bitbucket {
    pub fn new(repo: RepoRef, auth: String) -> Self {
        Bitbucket { http: crate::net::client(), api: API.into(), auth, repo }
    }

    async fn req(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value> {
        let url = if path.starts_with("http") { path.to_string() } else { format!("{}{path}", self.api) };
        let mut r = self.http.request(method, url).header("authorization", &self.auth).header("accept", "application/json");
        if let Some(b) = body {
            r = r.json(&b);
        }
        let res = r.send().await?;
        let status = res.status();
        let text = res.text().await?;
        let v: Value = if text.is_empty() { Value::Null } else { serde_json::from_str(&text).unwrap_or(Value::String(text)) };
        if !status.is_success() {
            // The message can be only "Bad request": `fields` then says what is wrong, field by field.
            let (e, words) = (&v["error"], super::error_words);
            let said: Vec<String> = [words(&e["message"]), words(&e["fields"])].into_iter().filter(|w| !w.is_empty()).collect();
            return Err(super::http_error("Bitbucket", status, &if said.is_empty() { words(&v) } else { said.join(": ") }));
        }
        Ok(v)
    }

    async fn get(&self, path: &str) -> Result<Value> {
        self.req(reqwest::Method::GET, path, None).await
    }

    async fn send(&self, method: reqwest::Method, path: &str, body: Value) -> Result<()> {
        self.req(method, path, Some(body)).await.map(|_| ())
    }

    /// Every page of a list, following `next`, up to `max` pages.
    async fn all(&self, path: &str, max: usize) -> Result<Vec<Value>> {
        let mut out = Vec::new();
        let mut next = Some(path.to_string());
        for _ in 0..max {
            let Some(url) = next.take() else { break };
            let v = self.get(&url).await?;
            out.extend(v["values"].as_array().into_iter().flatten().cloned());
            next = v["next"].as_str().map(String::from);
        }
        Ok(out)
    }

    /// A picture uploaded to Bitbucket, as a data: URL.
    pub async fn picture(&self, src: &str) -> Result<String> {
        let url = crate::net::resolve(src, "https://bitbucket.org")?;
        if !crate::net::same_origin(&url, "https://bitbucket.org") {
            return Err(Error::Invalid(msg!("{src} is not on Bitbucket", src)));
        }
        crate::net::picture(self.http.get(url).header("authorization", &self.auth)).await
    }

    fn rp(&self) -> String {
        format!("/repositories/{}/{}", self.repo.owner, self.repo.repo)
    }

    fn pr(&self, id: u64) -> String {
        format!("{}/pullrequests/{id}", self.rp())
    }

    async fn whoami(&self) -> Result<Me> {
        let v = self.get("/user").await?;
        Ok(Me { uuid: v["uuid"].as_str().unwrap_or("").into(), name: v["display_name"].as_str().unwrap_or("").into() })
    }

    pub async fn me(&self) -> Result<String> {
        Ok(self.whoami().await?.name)
    }

    /// Changes an open pull request. An update must name its title, and clears the reviewers it leaves out: what is
    /// there goes with `change`.
    async fn edit(&self, number: u64, change: Value) -> Result<()> {
        let p = self.get(&self.pr(number)).await?;
        let mut b = serde_json::Map::new();
        for k in ["title", "description", "draft", "close_source_branch"] {
            if !p[k].is_null() {
                b.insert(k.into(), p[k].clone());
            }
        }
        b.insert("reviewers".into(), p["reviewers"].as_array().into_iter().flatten().map(|r| json!({ "uuid": r["uuid"] })).collect());
        b.extend(change.as_object().cloned().unwrap_or_default());
        self.send(reqwest::Method::PUT, &self.pr(number), Value::Object(b)).await
    }

    fn summary(v: &Value, me: &Me) -> PrSummary {
        let state = match v["state"].as_str().unwrap_or("") {
            "MERGED" => "merged",
            "DECLINED" | "SUPERSEDED" => "closed",
            _ if v["draft"] == true => "draft",
            _ => "open",
        };
        let is_me = |a: &Value| a["uuid"].as_str() == Some(me.uuid.as_str());
        let mine = is_me(&v["author"]);
        // A reviewer who has not voted. Without the participants, votes aren't known.
        let asked = match v["participants"].as_array().filter(|p| !p.is_empty()) {
            Some(p) => p.iter().any(|x| is_me(&x["user"]) && x["role"] == "REVIEWER" && x["approved"] != true && x["state"].is_null()),
            None => v["reviewers"].as_array().is_some_and(|a| a.iter().any(is_me)),
        };
        PrSummary {
            number: v["id"].as_u64().unwrap_or(0),
            title: v["title"].as_str().unwrap_or("").into(),
            head: v["source"]["branch"]["name"].as_str().unwrap_or("").into(),
            fork: v["source"]["repository"]["full_name"] != v["destination"]["repository"]["full_name"],
            base: v["destination"]["branch"]["name"].as_str().unwrap_or("").into(),
            state: state.into(),
            mine,
            author: v["author"]["display_name"].as_str().unwrap_or("ghost").into(),
            author_avatar: v["author"]["links"]["avatar"]["href"].as_str().unwrap_or("").into(),
            review_requested: !mine && asked,
            updated_at: v["updated_on"].as_str().unwrap_or("").into(),
            url: v["links"]["html"]["href"].as_str().unwrap_or("").into(),
            hint: None,
        }
    }

    pub async fn list(&self) -> Result<Vec<PrSummary>> {
        let list = format!("{}/pullrequests?pagelen=50&sort=-updated_on", self.rp());
        // Lists leave out the people unless asked for them.
        let (open, closed) = (format!("{list}&state=OPEN&fields=%2Bvalues.reviewers,%2Bvalues.participants"), format!("{list}&state=MERGED&state=DECLINED&state=SUPERSEDED"));
        // shortcut: the 500 open ones last updated, page further if a repository ever has more.
        let (me, open, closed) = futures_util::try_join!(self.whoami(), self.all(&open, 10), self.get(&closed))?;
        // Build statuses and conflicts take requests of their own for each pull request, so only votes come with the list.
        let hint = |p: &Value| p["participants"].is_array().then(|| PrHint { review: review_of(reviewers(p).iter().map(|r| r.vote.as_str())), ..Default::default() });
        let open = open.iter().map(|p| PrSummary { hint: hint(p), ..Self::summary(p, &me) }).collect();
        Ok(super::both_lists(open, closed["values"].as_array().into_iter().flatten().map(|p| Self::summary(p, &me)).collect()))
    }

    pub async fn detail(&self, number: u64) -> Result<PrDetail> {
        let me = self.whoami().await?;
        let p = self.get(&self.pr(number)).await?;
        let summary = Self::summary(&p, &me);
        let (statuses, comments, diffstat) = (
            format!("{}/statuses?pagelen=100", self.pr(number)),
            format!("{}/comments?pagelen=100", self.pr(number)),
            format!("{}/diffstat?pagelen=500", self.pr(number)),
        );
        let (statuses, comments, diffstat) = futures_util::try_join!(
            async { Ok::<_, Error>(self.all(&statuses, 3).await.ok()) },
            self.all(&comments, 20),
            async { Ok::<_, Error>(self.all(&diffstat, 2).await.ok()) },
        )?;
        let checks_unread = statuses.is_none();
        let checks = statuses
            .iter()
            .flatten()
            .map(|s| Check {
                name: s["name"].as_str().or(s["key"].as_str()).unwrap_or("").into(),
                status: check_status(s["state"].as_str().unwrap_or("")).into(),
                url: s["url"].as_str().map(Into::into),
            })
            .collect();

        let threads = threads(number, &comments, &me.uuid);
        let reviewers = reviewers(&p);
        let conflict = diffstat.as_ref().is_some_and(|d| d.iter().any(|f| f["status"].as_str().is_some_and(|s| s.contains("conflict"))));
        Ok(PrDetail {
            body: p["description"].as_str().unwrap_or("").into(),
            conflict,
            mergeable: diffstat.map(|_| !conflict),
            blocked: None,
            checks,
            checks_unread,
            reviewers,
            threads,
            summary,
            // Bitbucket gives them 12 characters long.
            base_sha: p["destination"]["commit"]["hash"].as_str().unwrap_or("").into(),
            head_sha: p["source"]["commit"]["hash"].as_str().unwrap_or("").into(),
        })
    }

    pub async fn create(&self, head: &str, base: &str, title: &str, body: &str, draft: bool) -> Result<PrSummary> {
        let me = self.whoami().await?;
        let v = self
            .req(
                reqwest::Method::POST,
                &format!("{}/pullrequests", self.rp()),
                Some(json!({ "title": title, "description": body, "source": { "branch": { "name": head } }, "destination": { "branch": { "name": base } }, "draft": draft })),
            )
            .await?;
        Ok(Self::summary(&v, &me))
    }

    pub async fn update(&self, number: u64, title: &str, body: &str) -> Result<()> {
        self.edit(number, json!({ "title": title, "description": body })).await
    }

    pub async fn set_ready(&self, number: u64) -> Result<()> {
        self.edit(number, json!({ "draft": false })).await
    }

    /// Changes the branch pull request `number` merges into.
    pub async fn set_base(&self, number: u64, base: &str) -> Result<()> {
        self.edit(number, json!({ "destination": { "branch": { "name": base } } })).await
    }

    /// method: merge | squash | rebase (a fast-forward on Bitbucket).
    pub async fn merge(&self, number: u64, method: &str, head: Option<&str>) -> Result<()> {
        let p = self.get(&format!("{}?fields=%2Bdestination.branch.merge_strategies,%2Bdestination.branch.default_merge_strategy", self.pr(number))).await?;
        if !head.is_none_or(|h| same_commit(&p, h)) {
            return Err(super::merge_moved());
        }
        let into = &p["destination"]["branch"];
        let mut allowed: Vec<&str> = into["merge_strategies"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        // The one the branch prefers first.
        allowed.sort_by_key(|s| into["default_merge_strategy"].as_str() != Some(s));
        let wanted = match method {
            "squash" => "squash",
            "rebase" => "fast_forward",
            _ => "merge_commit",
        };
        self.send(reqwest::Method::POST, &format!("{}/merge", self.pr(number)), json!({ "merge_strategy": super::merge_way(wanted, &allowed) })).await
    }

    /// A webhook posting pushes, build statuses, pull requests and their comments to `url`, and Bitbucket's id for it
    /// (a `{uuid}`). Needs admin rights on the repository, and a sign-in allowed to manage webhooks.
    pub async fn create_hook(&self, url: &str) -> Result<String> {
        let events = [
            "repo:push",
            "repo:commit_status_created",
            "repo:commit_status_updated",
            "pullrequest:created",
            "pullrequest:updated",
            "pullrequest:approved",
            "pullrequest:unapproved",
            "pullrequest:fulfilled",
            "pullrequest:rejected",
            "pullrequest:comment_created",
            "pullrequest:comment_updated",
            "pullrequest:comment_deleted",
        ];
        let body = json!({ "description": "Gitnetix live updates", "url": url, "active": true, "events": events });
        let v = self.req(reqwest::Method::POST, &format!("{}/hooks", self.rp()), Some(body)).await?;
        v["uuid"].as_str().map(String::from).ok_or_else(|| Error::Http("Bitbucket made no webhook".into()))
    }

    pub async fn delete_hook(&self, id: &str) -> Result<()> {
        self.req(reqwest::Method::DELETE, &format!("{}/hooks/{id}", self.rp()), None).await.map(|_| ())
    }

    pub async fn set_closed(&self, number: u64, closed: bool) -> Result<()> {
        if !closed {
            return Err(Error::Unsupported(msg!("Bitbucket can't reopen a declined pull request; open a new one")));
        }
        self.send(reqwest::Method::POST, &format!("{}/decline", self.pr(number)), json!({})).await
    }

    /// vote: approve | changes | comment; the text goes as a comment.
    pub async fn review(&self, number: u64, vote: &str, body: &str) -> Result<()> {
        match vote {
            "approve" => self.send(reqwest::Method::POST, &format!("{}/approve", self.pr(number)), json!({})).await?,
            "changes" => self.send(reqwest::Method::POST, &format!("{}/request-changes", self.pr(number)), json!({})).await?,
            _ => {}
        }
        if !body.trim().is_empty() {
            self.comment(number, body).await?;
        }
        Ok(())
    }

    pub async fn comment(&self, number: u64, body: &str) -> Result<()> {
        self.send(reqwest::Method::POST, &format!("{}/comments", self.pr(number)), json!({ "content": { "raw": body } })).await
    }

    /// A comment on one line of the diff. Bitbucket takes a line number in the pull request's current diff, and no
    /// commit: refused once the pull request moved on from the one the diff was drawn at.
    pub async fn line_comment(&self, number: u64, at: &LineAnchor, body: &str) -> Result<()> {
        if !same_commit(&self.get(&self.pr(number)).await?, &at.head) {
            return Err(Error::Invalid(super::MOVED.into()));
        }
        self.send(reqwest::Method::POST, &format!("{}/comments", self.pr(number)), line_comment_body(at, body)).await
    }

    /// `thread`: `pr/comment` of the conversation's first comment.
    pub async fn reply(&self, number: u64, thread: &str, body: &str) -> Result<()> {
        let (_, parent) = split_id(thread)?;
        self.send(reqwest::Method::POST, &format!("{}/comments", self.pr(number)), json!({ "content": { "raw": body }, "parent": { "id": parent } })).await
    }

    pub async fn edit_comment(&self, id: &str, body: &str) -> Result<()> {
        let (pr, c) = split_id(id)?;
        self.send(reqwest::Method::PUT, &format!("{}/comments/{c}", self.pr(pr)), json!({ "content": { "raw": body } })).await
    }

    pub async fn set_resolved(&self, thread_id: &str, resolved: bool) -> Result<()> {
        let (pr, c) = split_id(thread_id)?;
        let method = if resolved { reqwest::Method::POST } else { reqwest::Method::DELETE };
        self.req(method, &format!("{}/comments/{c}/resolve", self.pr(pr)), None).await.map(|_| ())
    }

    pub async fn react(&self, _subject_id: &str, _content: &str, _add: bool) -> Result<()> {
        Err(Error::Unsupported(msg!("Bitbucket comments take no reactions")))
    }

    /// Branches whose pushes are restricted, by exact name; patterns like `release/*` are left out.
    /// Bitbucket shows them to repository admins only.
    pub async fn protected_branches(&self) -> Result<Vec<String>> {
        let all = self.all(&format!("{}/branch-restrictions?kind=push&pagelen=100", self.rp()), 1).await?;
        Ok(all
            .iter()
            .filter(|r| r["branch_match_kind"] != "branching_model")
            .filter_map(|r| r["pattern"].as_str().filter(|p| !p.contains('*')).map(String::from))
            .collect())
    }

    /// Repositories the signed-in user is a member of, last updated first; the first 1000.
    pub async fn user_repos(&self) -> Result<Vec<UserRepo>> {
        let all = self.all("/repositories?role=member&sort=-updated_on&pagelen=100", 10).await?;
        let clone = |r: &Value, name: &str| {
            r["links"]["clone"].as_array().into_iter().flatten().find(|l| l["name"] == name).and_then(|l| l["href"].as_str()).unwrap_or("").to_string()
        };
        Ok(all
            .iter()
            .map(|r| UserRepo {
                full_name: r["full_name"].as_str().unwrap_or("").into(),
                description: r["description"].as_str().filter(|d| !d.is_empty()).map(String::from),
                private: r["is_private"] == true,
                clone_url: clone(r, "https"),
                ssh_url: clone(r, "ssh"),
                fork: r["parent"].is_object(),
                updated_at: r["updated_on"].as_str().map(String::from),
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_pull_request_states() {
        let me = Me { uuid: "{u1}".into(), name: "Me".into() };
        let pr = |extra: Value| {
            let mut v = json!({ "id": 9, "title": "T", "state": "OPEN", "author": { "uuid": "{u1}", "display_name": "Me" }, "source": { "branch": { "name": "feat" } }, "destination": { "branch": { "name": "main" } }, "reviewers": [{ "uuid": "{u1}" }], "links": { "html": { "href": "https://bitbucket.org/w/r/pull-requests/9" } } });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            Bitbucket::summary(&v, &me)
        };
        let s = pr(json!({}));
        // The author is never the one asked to review.
        assert_eq!((s.number, s.state.as_str(), s.mine, s.review_requested, s.head.as_str(), s.base.as_str()), (9, "open", true, false, "feat", "main"));
        assert_eq!(pr(json!({ "draft": true })).state, "draft");
        assert_eq!(pr(json!({ "state": "DECLINED" })).state, "closed");
        assert_eq!(pr(json!({ "state": "MERGED" })).state, "merged");
        // From a fork: its source branch lives in another repository.
        let repo = |source: &str| json!({ "source": { "branch": { "name": "feat" }, "repository": { "full_name": source } }, "destination": { "branch": { "name": "main" }, "repository": { "full_name": "w/r" } } });
        assert!(pr(repo("them/r")).fork);
        assert!(!pr(repo("w/r")).fork);
    }

    use super::super::{fake, PrHost};

    fn on(api: &str) -> Bitbucket {
        Bitbucket { api: api.into(), ..Bitbucket::new(RepoRef { host: "bitbucket.org".into(), owner: "acme".into(), repo: "web".into(), port: None }, "Bearer t".into()) }
    }

    fn pull(id: u64, extra: Value) -> Value {
        let mut v = json!({ "id": id, "title": "T", "state": "OPEN", "author": { "uuid": "{sofia}", "display_name": "Sofia" }, "source": { "branch": { "name": "feat" }, "commit": { "hash": "abcdef123456" } }, "destination": { "branch": { "name": "main" } }, "updated_on": format!("2026-12-{id:02}") });
        v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        v
    }

    #[tokio::test]
    async fn lists_open_pull_requests_with_their_votes() {
        let (api, _) = fake::serve(|line, _| {
            let reviewer = |uuid: &str, approved: bool, state: Value| json!({ "user": { "uuid": uuid, "display_name": uuid }, "role": "REVIEWER", "approved": approved, "state": state });
            let out = match line {
                "GET /user" => json!({ "uuid": "{me}", "display_name": "Me" }),
                l if l.contains("state=OPEN") => {
                    // Lists leave the people out unless asked for them.
                    assert!(l.contains("%2Bvalues.participants"), "{l}");
                    json!({ "values": [
                        pull(1, json!({ "participants": [reviewer("{me}", false, Value::Null), reviewer("{a}", true, json!("approved"))] })),
                        pull(2, json!({ "participants": [reviewer("{me}", true, json!("approved")), reviewer("{b}", false, json!("changes_requested"))] })),
                        pull(3, json!({ "draft": true, "author": { "uuid": "{me}" }, "participants": [] })),
                    ] })
                }
                _ => json!({ "values": [pull(4, json!({ "state": "DECLINED", "author": null })), pull(5, json!({ "state": "MERGED" }))] }),
            };
            (200, out)
        })
        .await;
        let got = on(&api).list().await.unwrap();
        let seen: Vec<(u64, &str, bool, Option<&str>)> = got.iter().map(|p| (p.number, p.state.as_str(), p.review_requested, p.hint.as_ref().and_then(|h| h.review.as_deref()))).collect();
        assert_eq!(seen, [(5, "merged", false, None), (4, "closed", false, None), (3, "draft", false, Some("none")), (2, "open", false, Some("changes")), (1, "open", true, Some("approve"))]);
        // The list tells nothing of the checks and conflicts: not that there are none.
        assert_eq!(got[4].hint.as_ref().map(|h| (h.checks.clone(), h.conflict)), Some((None, None)));
        assert_eq!((got[2].mine, got[1].author.as_str()), (true, "ghost"));
    }

    #[tokio::test]
    async fn an_edit_keeps_what_it_does_not_change() {
        let (api, mut rx) = fake::serve(|_, _| (200, pull(7, json!({ "title": "Old", "description": "Why", "draft": true, "reviewers": [{ "uuid": "{a}", "display_name": "A" }, { "uuid": "{b}" }] })))).await;
        let bb = on(&api);
        let people = json!([{ "uuid": "{a}" }, { "uuid": "{b}" }]);
        let sent = |rx: &mut fake::Asked| fake::asked(rx).pop().unwrap();
        bb.update(7, "New", "Because").await.unwrap();
        assert_eq!(sent(&mut rx), ("PUT /repositories/acme/web/pullrequests/7".into(), json!({ "title": "New", "description": "Because", "draft": true, "reviewers": people })));
        bb.set_base(7, "release/2").await.unwrap();
        assert_eq!(sent(&mut rx).1, json!({ "title": "Old", "description": "Why", "draft": true, "reviewers": people, "destination": { "branch": { "name": "release/2" } } }));
        bb.set_ready(7).await.unwrap();
        assert_eq!(sent(&mut rx).1["draft"], false);
    }

    #[tokio::test]
    async fn merges_what_was_read_a_way_the_branch_allows() {
        let (api, mut rx) = fake::serve(|line, _| {
            let into = json!({ "destination": { "branch": { "name": "main", "merge_strategies": ["merge_commit", "squash", "fast_forward"], "default_merge_strategy": "squash" } } });
            (200, match line.split('?').next().unwrap() {
                "GET /repositories/acme/web/pullrequests/7" => pull(7, into),
                "GET /repositories/acme/web/pullrequests/8" => pull(8, json!({ "destination": { "branch": { "merge_strategies": ["fast_forward", "squash"], "default_merge_strategy": "squash" } } })),
                _ => pull(9, json!({})),
            })
        })
        .await;
        let bb = PrHost::Bitbucket(on(&api));
        let sent = |rx: &mut fake::Asked| fake::asked(rx).pop().unwrap().1;
        // The app knows the full commit, Bitbucket its first 12 characters.
        bb.merge(7, "merge", Some("abcdef1234567890")).await.unwrap();
        assert_eq!(sent(&mut rx), json!({ "merge_strategy": "merge_commit" }));
        bb.merge(8, "merge", None).await.unwrap();
        assert_eq!(sent(&mut rx), json!({ "merge_strategy": "squash" }), "the branch's default");
        bb.merge(9, "rebase", None).await.unwrap();
        assert_eq!(sent(&mut rx), json!({ "merge_strategy": "fast_forward" }), "it didn't say");
        let e = bb.merge(7, "merge", Some("999999999999")).await.unwrap_err();
        assert!(matches!(e, Error::Refused(_)), "{e}");
        assert!(fake::asked(&mut rx).iter().all(|(l, _)| l.starts_with("GET")), "nothing merged");
    }

    #[tokio::test]
    async fn refusals_name_the_field() {
        let (api, _) = fake::serve(|line, _| match line {
            "GET /user" => (200, json!({ "uuid": "{me}" })),
            _ => (400, json!({ "type": "error", "error": { "message": "Bad request", "fields": { "source": ["branch not found: feat"] } } })),
        })
        .await;
        let e = on(&api).create("feat", "main", "T", "", false).await.unwrap_err().to_string();
        assert_eq!(e, "http error: Bitbucket 400 Bad Request: Bad request: source: branch not found: feat");
        assert!(on(&api).set_closed(7, false).await.is_err(), "a declined one stays declined");
    }

    #[test]
    fn groups_comments_into_conversations() {
        let comments = vec![
            json!({ "id": 1, "content": { "raw": "Rename this." }, "user": { "uuid": "{rev}", "display_name": "Rev" }, "created_on": "2026-01-01T10:00:00Z", "inline": { "path": "app.rs", "to": 12, "from": null } }),
            json!({ "id": 2, "content": { "raw": "Done." }, "user": { "uuid": "{me}", "display_name": "Me" }, "created_on": "2026-01-01T11:00:00Z", "parent": { "id": 1 }, "inline": { "path": "app.rs", "to": 12 } }),
            json!({ "id": 3, "content": { "raw": "Thanks!" }, "user": { "uuid": "{rev}", "display_name": "Rev" }, "created_on": "2026-01-01T12:00:00Z", "parent": { "id": 2 } }),
            json!({ "id": 4, "content": { "raw": "Looks good overall." }, "user": { "uuid": "{rev}", "display_name": "Rev" }, "created_on": "2026-01-01T09:00:00Z", "resolution": null }),
            json!({ "id": 5, "content": { "raw": "" }, "user": { "uuid": "{me}" }, "created_on": "2026-01-01T09:30:00Z", "deleted": true }),
            json!({ "id": 6, "content": { "raw": "Typo." }, "user": { "uuid": "{rev}", "display_name": "Rev" }, "created_on": "2026-01-01T13:00:00Z", "inline": { "path": "lib.rs", "from": 3, "to": null }, "resolution": { "type": "comment_resolution" } }),
        ];
        let t = threads(7, &comments, "{me}");
        let ids: Vec<&str> = t.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, ["7/4", "7/1", "7/6"], "oldest first, the deleted comment left out");
        assert_eq!((t[0].resolvable, t[0].path.as_deref()), (false, None));
        let line = &t[1];
        assert_eq!((line.path.as_deref(), line.line, line.resolvable, line.resolved), (Some("app.rs"), Some(12), true, false));
        assert_eq!(line.comments.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["7/1", "7/2", "7/3"], "a reply to a reply stays in its conversation");
        let own = |i: usize| (line.comments[i].mine, line.comments[i].can_edit);
        assert_eq!((own(1), own(0)), ((true, true), (false, false)));
        assert_eq!((t[2].line, t[2].resolved, t[2].old), (Some(3), true, true), "a comment on a removed line");
        assert!(!line.old);
    }

    #[test]
    fn line_comments_go_by_their_side() {
        use super::super::github::DiffPos;
        let mut at = LineAnchor { path: "app.rs".into(), from: None, head: "abc".into(), start: None, end: DiffPos { kind: ' ', old: 8, new: 10 }, end_len: 0 };
        assert_eq!(line_comment_body(&at, "Hm"), json!({ "content": { "raw": "Hm" }, "inline": { "path": "app.rs", "to": 10 } }));
        at.end.kind = '-';
        assert_eq!(line_comment_body(&at, "Hm")["inline"], json!({ "path": "app.rs", "from": 8 }));
    }

    #[test]
    fn reads_votes() {
        let pr = json!({ "participants": [
            { "user": { "display_name": "A" }, "role": "REVIEWER", "approved": true, "state": "approved" },
            { "user": { "display_name": "B" }, "role": "REVIEWER", "approved": false, "state": "changes_requested" },
            { "user": { "display_name": "C" }, "role": "REVIEWER", "approved": false, "state": null },
            { "user": { "display_name": "D" }, "role": "PARTICIPANT", "approved": false, "state": null },
            { "user": { "display_name": "E" }, "role": "PARTICIPANT", "approved": true, "state": "approved" },
        ] });
        let v: Vec<(String, String)> = reviewers(&pr).into_iter().map(|r| (r.login, r.vote)).collect();
        assert_eq!(v, [("A", "approve"), ("B", "changes"), ("C", "pending"), ("E", "approve")].map(|(a, b)| (a.to_string(), b.to_string())));
    }

    #[test]
    fn follows_reply_chains_to_their_first_comment() {
        let parents = [(2, 1), (3, 2)].into_iter().collect();
        assert_eq!(root_of(3, &parents), 1);
        assert_eq!(root_of(1, &parents), 1);
        assert_eq!(split_id("9/3").unwrap(), (9, 3));
        assert!(split_id("9").is_err());
    }
}
