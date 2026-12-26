//! Gitea (and Forgejo) pull requests, reviews, conversations and releases, through its REST
//! API, which follows GitHub's. It has no call to resolve a conversation or to reply in one:
//! a reply is a new review comment on the same line, which Gitea shows in that conversation.

use futures_util::{stream, StreamExt, TryStreamExt};
use serde_json::{json, Value};

use super::github::{Check, Comment, LineAnchor, PrDetail, PrHint, PrSummary, Reaction, Reviewer, Thread, UserRepo, EMOJI, HINTS_WAIT};
use super::RepoRef;
use crate::error::{Error, Result};
use crate::msg;

pub struct Gitea {
    http: reqwest::Client,
    /// https://gitea.example.com/api/v1
    api: String,
    auth: String,
    pub repo: RepoRef,
}

/// The screens' reaction names (GitHub's) and Gitea's.
const REACTIONS: &[(&str, &str)] =
    &[("THUMBS_UP", "+1"), ("THUMBS_DOWN", "-1"), ("LAUGH", "laugh"), ("HOORAY", "hooray"), ("CONFUSED", "confused"), ("HEART", "heart"), ("ROCKET", "rocket"), ("EYES", "eyes")];

/// How long Gitea gets to check a pull request for conflicts before it is asked again.
const CHECK_WAIT: std::time::Duration = std::time::Duration::from_millis(if cfg!(test) { 1 } else { 1000 });

/// Page size; Gitea caps it at 50 by default.
const PAGE: usize = 50;

fn check_status(s: &str) -> &'static str {
    match s {
        "success" | "warning" => "pass",
        "failure" | "error" => "fail",
        _ => "run",
    }
}

/// approve | changes | comment, or None for a review that casts no vote (pending, a review request).
fn vote(state: &str) -> Option<&'static str> {
    match state {
        "APPROVED" => Some("approve"),
        "REQUEST_CHANGES" => Some("changes"),
        "COMMENT" => Some("comment"),
        _ => None,
    }
}

/// Reactions to one comment, as Gitea lists them (one entry per user), grouped per kind.
fn reactions(list: &Value, me: &str) -> Vec<Reaction> {
    let mut out: Vec<Reaction> = Vec::new();
    for r in list.as_array().into_iter().flatten() {
        let gitea = r["content"].as_str().unwrap_or("");
        let content = REACTIONS.iter().find(|(_, g)| *g == gitea).map(|(c, _)| c.to_string()).unwrap_or_else(|| gitea.into());
        let mine = r["user"]["login"].as_str() == Some(me);
        match out.iter_mut().find(|x| x.content == content) {
            Some(x) => {
                x.count += 1;
                x.mine |= mine;
            }
            None => {
                let emoji = EMOJI.iter().find(|(c, _)| *c == content).map(|(_, e)| e.to_string()).unwrap_or_else(|| content.clone());
                out.push(Reaction { content, emoji, count: 1, mine });
            }
        }
    }
    out
}

/// A review holding one line comment: Gitea takes a removed line by its number in the base (`old_position`), any
/// other by its number in the head (`new_position`), the other one 0.
fn line_review(at: &LineAnchor, body: &str) -> Value {
    let (new, old) = if at.end.removed() { (0, at.end.old) } else { (at.end.new, 0) };
    let c = json!({ "path": at.path, "body": body, "new_position": new, "old_position": old });
    json!({ "event": "COMMENT", "body": "", "commit_id": at.head, "comments": [c] })
}

/// A line conversation's id: `new:old:path`, the position a reply goes to.
fn line_id(c: &Value) -> String {
    format!("{}:{}:{}", c["position"].as_u64().unwrap_or(0), c["original_position"].as_u64().unwrap_or(0), c["path"].as_str().unwrap_or(""))
}

impl Gitea {
    /// `base`: the server, https://gitea.example.com.
    pub fn new(repo: RepoRef, base: &str, auth: String) -> Self {
        Gitea { http: crate::net::client(), api: format!("{}/api/v1", base.trim_end_matches('/')), auth, repo }
    }

    async fn req(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value> {
        let mut r = self.http.request(method, format!("{}{path}", self.api)).header("authorization", &self.auth).header("accept", "application/json");
        if let Some(b) = body {
            r = r.json(&b);
        }
        let res = r.send().await?;
        let status = res.status();
        let text = res.text().await?;
        let v: Value = if text.is_empty() { Value::Null } else { serde_json::from_str(&text).unwrap_or(Value::String(text)) };
        if !status.is_success() {
            return Err(super::http_error("Gitea", status, &super::error_words(if v["message"].is_string() { &v["message"] } else { &v })));
        }
        Ok(v)
    }

    async fn get(&self, path: &str) -> Result<Value> {
        self.req(reqwest::Method::GET, path, None).await
    }

    /// Every page of a list, up to `max` pages.
    async fn all(&self, path: &str, max: usize) -> Result<Vec<Value>> {
        let sep = if path.contains('?') { '&' } else { '?' };
        let mut out = Vec::new();
        for page in 1..=max {
            let batch = self.get(&format!("{path}{sep}limit={PAGE}&page={page}")).await?;
            let batch = batch.as_array().cloned().unwrap_or_default();
            let last = batch.len() < PAGE;
            out.extend(batch);
            if last {
                break;
            }
        }
        Ok(out)
    }

    /// A picture uploaded to this Gitea (`/attachments/<uuid>`), as a data: URL. Gitea takes the OAuth token there.
    pub async fn picture(&self, src: &str) -> Result<String> {
        let base = self.api.trim_end_matches("/api/v1");
        let url = crate::net::resolve(src, base)?;
        if !crate::net::same_origin(&url, base) {
            return Err(Error::Invalid(msg!("{src} is not on {base}", src, base)));
        }
        crate::net::picture(self.http.get(url).header("authorization", &self.auth)).await
    }

    fn rp(&self) -> String {
        format!("/repos/{}/{}", self.repo.owner, self.repo.repo)
    }

    pub async fn me(&self) -> Result<String> {
        Ok(self.get("/user").await?["login"].as_str().unwrap_or("").into())
    }

    fn summary(v: &Value, me: &str) -> PrSummary {
        let author = v["user"]["login"].as_str().unwrap_or("ghost").to_string();
        let title = v["title"].as_str().unwrap_or("");
        let head = v["head"]["ref"].as_str().unwrap_or("");
        let state = if v["merged"] == true {
            "merged"
        } else if v["state"] == "closed" {
            "closed"
        } else if v["draft"] == true {
            "draft"
        } else {
            "open"
        };
        PrSummary {
            number: v["number"].as_u64().unwrap_or(0),
            title: if v["draft"] == true { super::split_draft(title).1 } else { title }.into(),
            // Its branch deleted, `ref` becomes `refs/pull/<n>/head`; `label` keeps the name.
            head: v["head"]["label"].as_str().filter(|_| head.starts_with("refs/")).unwrap_or(head).into(),
            fork: v["head"]["repo"]["full_name"] != v["base"]["repo"]["full_name"],
            base: v["base"]["ref"].as_str().unwrap_or("").into(),
            state: state.into(),
            // Gitea names the reviewers who already reviewed here too: `list` settles it with their reviews.
            review_requested: author != me && v["requested_reviewers"].as_array().is_some_and(|a| a.iter().any(|r| r["login"].as_str() == Some(me))),
            mine: author == me,
            author,
            author_avatar: v["user"]["avatar_url"].as_str().unwrap_or("").into(),
            updated_at: v["updated_at"].as_str().unwrap_or("").into(),
            url: v["html_url"].as_str().unwrap_or("").into(),
            hint: None,
        }
    }

    pub async fn list(&self) -> Result<Vec<PrSummary>> {
        let pulls = format!("{}/pulls?sort=recentupdate", self.rp());
        let (open, closed) = (format!("{pulls}&state=open"), format!("{pulls}&state=closed&limit={PAGE}"));
        // shortcut: the 500 open ones last updated, page further if a repository ever has more.
        let (me, open, closed) = futures_util::try_join!(self.me(), self.all(&open, 10), self.get(&closed))?;
        // It calls unmergeable a draft too, and one it still has to check: for long when it has been quiet for days, as it
        // waits for someone to open it. Votes and statuses take requests of their own.
        let hint = |p: &Value| (p["mergeable"] == true).then(|| PrHint { conflict: Some(false), ..Default::default() });
        let mut open: Vec<PrSummary> = open.iter().map(|p| PrSummary { hint: hint(p), ..Self::summary(p, &me) }).collect();
        // A request to review is a review of its own, gone once they reviewed.
        let asked = stream::iter(open.iter().filter(|p| p.review_requested).map(|p| p.number).collect::<Vec<_>>())
            .map(|n| async move { (n, self.all(&format!("{}/pulls/{n}/reviews", self.rp()), 5).await) })
            .buffer_unordered(6)
            .take_until(tokio::time::sleep(HINTS_WAIT))
            .collect::<Vec<_>>();
        for (n, reviews) in asked.await {
            let (Ok(reviews), Some(p)) = (reviews, open.iter_mut().find(|p| p.number == n)) else { continue };
            p.review_requested = reviews.iter().any(|r| r["state"] == "REQUEST_REVIEW" && r["user"]["login"].as_str() == Some(me.as_str()));
        }
        Ok(super::both_lists(open, closed.as_array().into_iter().flatten().map(|p| Self::summary(p, &me)).collect()))
    }

    /// Whether open pull request `number`, `said` unmergeable, has conflicts: Gitea says so too while it still checks,
    /// which it may only start now that it is read.
    async fn mergeable(&self, number: u64, said: Option<bool>) -> Result<Option<bool>> {
        for _ in 0..2 {
            tokio::time::sleep(CHECK_WAIT).await;
            let now = self.get(&format!("{}/pulls/{number}", self.rp())).await?["mergeable"].as_bool();
            if now != said {
                return Ok(now);
            }
        }
        Ok(said)
    }

    pub async fn detail(&self, number: u64) -> Result<PrDetail> {
        let me = self.me().await?;
        let p = self.get(&format!("{}/pulls/{number}", self.rp())).await?;
        let summary = Self::summary(&p, &me);
        let mergeable = async {
            let said = p["mergeable"].as_bool();
            if summary.state == "open" && said == Some(false) { self.mergeable(number, said).await } else { Ok(said) }
        };
        let sha = p["head"]["sha"].as_str().unwrap_or("");
        let (status, reviews, notes) =
            (format!("{}/commits/{sha}/status", self.rp()), format!("{}/pulls/{number}/reviews", self.rp()), format!("{}/issues/{number}/comments", self.rp()));
        let (status, reviews, notes, mergeable) = futures_util::try_join!(
            async { Ok::<_, Error>(self.get(&status).await.ok()) },
            self.all(&reviews, 20),
            self.all(&notes, 20),
            mergeable,
        )?;
        let checks_unread = status.is_none();
        let checks = status
            .iter()
            .flat_map(|s| s["statuses"].as_array())
            .flatten()
            .map(|s| Check {
                name: s["context"].as_str().unwrap_or("").into(),
                status: check_status(s["status"].as_str().unwrap_or("")).into(),
                url: s["target_url"].as_str().filter(|u| u.starts_with("http")).map(Into::into),
            })
            .collect();

        // Line comments come per review.
        let paths: Vec<String> =
            reviews.iter().filter(|r| r["comments_count"].as_u64().unwrap_or(0) > 0).map(|r| format!("{}/pulls/{number}/reviews/{}/comments", self.rp(), r["id"])).collect();
        let line_comments: Vec<Value> = stream::iter(paths).map(|path| self.get_list(path)).buffered(6).try_concat().await?;
        // Reactions come per comment.
        let ids: Vec<u64> = notes.iter().chain(&line_comments).filter_map(|c| c["id"].as_u64()).collect();
        let mut reacted = std::collections::HashMap::new();
        let mut each = stream::iter(ids).map(|id| async move { (id, self.get(&format!("{}/issues/comments/{id}/reactions", self.rp())).await) }).buffer_unordered(8);
        while let Some((id, r)) = each.next().await {
            reacted.insert(id, reactions(&r.unwrap_or(Value::Null), &me));
        }

        let comment = |c: &Value, editable: bool| {
            let author = c["user"]["login"].as_str().unwrap_or("ghost").to_string();
            Comment {
                id: c["id"].to_string(),
                database_id: c["id"].as_u64(),
                mine: author == me,
                can_edit: editable && author == me,
                reactions: c["id"].as_u64().and_then(|id| reacted.get(&id).cloned()).unwrap_or_default(),
                author,
                body: c["body"].as_str().unwrap_or("").into(),
                created_at: c["created_at"].as_str().or(c["submitted_at"].as_str()).unwrap_or("").into(),
            }
        };

        let mut threads: Vec<Thread> = Vec::new();
        for c in &line_comments {
            let id = line_id(c);
            match threads.iter_mut().find(|t| t.id == id) {
                Some(t) => {
                    t.resolved |= !c["resolver"].is_null();
                    t.comments.push(comment(c, true));
                }
                None => {
                    let hunk = c["diff_hunk"].as_str().unwrap_or("");
                    let snippet = hunk.lines().rev().take(3).collect::<Vec<_>>().into_iter().rev().map(String::from).collect();
                    let new_line = c["position"].as_u64().filter(|l| *l > 0);
                    threads.push(Thread {
                        id,
                        path: c["path"].as_str().map(String::from),
                        line: new_line.or(c["original_position"].as_u64()),
                        // `original_position` numbers a removed line, in the base.
                        old: new_line.is_none() && c["original_position"].as_u64().is_some_and(|l| l > 0),
                        outdated: false,
                        resolved: !c["resolver"].is_null(),
                        resolvable: true,
                        snippet,
                        comments: vec![comment(c, true)],
                        review: None,
                    });
                }
            }
        }
        for t in &mut threads {
            t.comments.sort_by(|a, b| a.created_at.cmp(&b.created_at));
        }
        let plain = |cm: Comment, review: Option<String>| Thread { id: cm.id.clone(), path: None, line: None, old: false, outdated: false, resolved: false, resolvable: false, snippet: vec![], comments: vec![cm], review };
        for c in &notes {
            threads.push(plain(comment(c, true), None));
        }
        // A review's summary text: Gitea's API can't edit it or react to it, and its ids are not comment ids.
        for r in reviews.iter().filter(|r| !r["body"].as_str().unwrap_or("").trim().is_empty()) {
            if let Some(v) = vote(r["state"].as_str().unwrap_or("")) {
                let mut cm = comment(r, false);
                cm.id = format!("review/{}", r["id"]);
                cm.database_id = None;
                threads.push(plain(cm, Some(v.into())));
            }
        }
        threads.sort_by(|a, b| {
            let da = a.comments.first().map(|c| c.created_at.as_str()).unwrap_or("");
            let db = b.comments.first().map(|c| c.created_at.as_str()).unwrap_or("");
            da.cmp(db)
        });

        // Latest vote per reviewer, plus pending requests.
        let mut reviewers: Vec<Reviewer> = Vec::new();
        for r in reviews.iter().filter(|r| r["dismissed"] != true) {
            let login = r["user"]["login"].as_str().unwrap_or("").to_string();
            let Some(v) = vote(r["state"].as_str().unwrap_or("")) else { continue };
            if login == summary.author && v == "comment" {
                continue;
            }
            match reviewers.iter_mut().find(|x| x.login == login) {
                Some(x) if v != "comment" || x.vote == "comment" => x.vote = v.into(),
                Some(_) => {}
                None => reviewers.push(Reviewer { login, vote: v.into() }),
            }
        }
        // A request is a review of its own, gone once they reviewed; `requested_reviewers` holds everyone who reviewed.
        for r in reviews.iter().filter(|r| r["state"] == "REQUEST_REVIEW") {
            let login = r["user"]["login"].as_str().unwrap_or("").to_string();
            match reviewers.iter_mut().find(|x| x.login == login) {
                // Asked again since they voted: the pull request waits for them.
                Some(x) => x.vote = "pending".into(),
                None if !login.is_empty() => reviewers.push(Reviewer { login, vote: "pending".into() }),
                None => {}
            }
        }

        Ok(PrDetail {
            body: p["body"].as_str().unwrap_or("").into(),
            conflict: summary.state == "open" && mergeable == Some(false),
            mergeable,
            blocked: None,
            checks,
            checks_unread,
            reviewers,
            threads,
            summary,
            base_sha: p["merge_base"].as_str().or(p["base"]["sha"].as_str()).unwrap_or("").into(),
            head_sha: sha.into(),
        })
    }

    async fn get_list(&self, path: String) -> Result<Vec<Value>> {
        Ok(self.get(&path).await?.as_array().cloned().unwrap_or_default())
    }

    pub async fn create(&self, head: &str, base: &str, title: &str, body: &str, draft: bool) -> Result<PrSummary> {
        let me = self.me().await?;
        // Gitea keeps a pull request as a draft while its title starts with "WIP:".
        let title = if draft { format!("WIP: {title}") } else { title.into() };
        let v = self.req(reqwest::Method::POST, &format!("{}/pulls", self.rp()), Some(json!({ "head": head, "base": base, "title": title, "body": body }))).await?;
        Ok(Self::summary(&v, &me))
    }

    pub async fn update(&self, number: u64, title: &str, body: &str) -> Result<()> {
        let pr = format!("{}/pulls/{number}", self.rp());
        let p = self.get(&pr).await?;
        let title = if p["draft"] == true { super::keep_draft(p["title"].as_str().unwrap_or(""), title) } else { title.into() };
        self.req(reqwest::Method::PATCH, &pr, Some(json!({ "title": title, "body": body }))).await.map(|_| ())
    }

    pub async fn set_ready(&self, number: u64) -> Result<()> {
        let pr = format!("{}/pulls/{number}", self.rp());
        let p = self.get(&pr).await?;
        self.req(reqwest::Method::PATCH, &pr, Some(json!({ "title": super::split_draft(p["title"].as_str().unwrap_or("")).1 }))).await.map(|_| ())
    }

    /// Changes the branch pull request `number` merges into.
    pub async fn set_base(&self, number: u64, base: &str) -> Result<()> {
        self.req(reqwest::Method::PATCH, &format!("{}/pulls/{number}", self.rp()), Some(json!({ "base": base }))).await.map(|_| ())
    }

    /// method: merge | squash | rebase
    pub async fn merge(&self, number: u64, method: &str, head: Option<&str>) -> Result<()> {
        let repo = self.get(&self.rp()).await.unwrap_or(Value::Null);
        let ways = [("squash", "allow_squash_merge"), ("merge", "allow_merge_commits"), ("rebase", "allow_rebase"), ("rebase-merge", "allow_rebase_explicit"), ("fast-forward-only", "allow_fast_forward_only_merge")];
        let mut allowed: Vec<&str> = ways.iter().filter(|(_, k)| repo[*k] == true).map(|(w, _)| *w).collect();
        // The one the repository prefers first.
        allowed.sort_by_key(|w| repo["default_merge_style"].as_str() != Some(w));
        let mut b = json!({ "Do": super::merge_way(if matches!(method, "squash" | "rebase") { method } else { "merge" }, &allowed) });
        if let Some(sha) = head {
            b["head_commit_id"] = json!(sha);
        }
        self.req(reqwest::Method::POST, &format!("{}/pulls/{number}/merge", self.rp()), Some(b)).await.map(|_| ())
    }

    /// A webhook posting pushes, pull requests and commit statuses to `url`, and Gitea's id for it. Needs admin rights
    /// on the repository. Forgejo takes it the same way.
    pub async fn create_hook(&self, url: &str) -> Result<String> {
        // `pull_request` turns on every pull request event: new commits, reviews, comments.
        let body = json!({ "type": "gitea", "active": true, "events": ["push", "pull_request", "status"], "config": { "url": url, "content_type": "json" } });
        let v = self.req(reqwest::Method::POST, &format!("{}/hooks", self.rp()), Some(body)).await?;
        v["id"].as_u64().map(|id| id.to_string()).ok_or_else(|| Error::Http("Gitea made no webhook".into()))
    }

    pub async fn delete_hook(&self, id: &str) -> Result<()> {
        self.req(reqwest::Method::DELETE, &format!("{}/hooks/{id}", self.rp()), None).await.map(|_| ())
    }

    pub async fn set_closed(&self, number: u64, closed: bool) -> Result<()> {
        let state = if closed { "closed" } else { "open" };
        self.req(reqwest::Method::PATCH, &format!("{}/pulls/{number}", self.rp()), Some(json!({ "state": state }))).await.map(|_| ())
    }

    /// vote: approve | changes | comment
    pub async fn review(&self, number: u64, vote: &str, body: &str) -> Result<()> {
        let event = match vote {
            "approve" => "APPROVED",
            "changes" => "REQUEST_CHANGES",
            _ => "COMMENT",
        };
        self.req(reqwest::Method::POST, &format!("{}/pulls/{number}/reviews", self.rp()), Some(json!({ "event": event, "body": body }))).await.map(|_| ())
    }

    pub async fn comment(&self, number: u64, body: &str) -> Result<()> {
        self.req(reqwest::Method::POST, &format!("{}/issues/{number}/comments", self.rp()), Some(json!({ "body": body }))).await.map(|_| ())
    }

    /// `thread`: a line conversation's id, `new:old:path`.
    pub async fn reply(&self, number: u64, thread: &str, body: &str) -> Result<()> {
        let mut parts = thread.splitn(3, ':');
        let (Some(new), Some(old), Some(path)) = (parts.next(), parts.next(), parts.next()) else {
            return Err(Error::Invalid(msg!("bad Gitea conversation id {thread}", thread)));
        };
        let at = |n: &str| n.parse::<u64>().unwrap_or(0);
        let c = json!({ "path": path, "body": body, "new_position": at(new), "old_position": at(old) });
        self.req(reqwest::Method::POST, &format!("{}/pulls/{number}/reviews", self.rp()), Some(json!({ "event": "COMMENT", "body": "", "comments": [c] })))
            .await
            .map(|_| ())
    }

    /// A comment on one line of the diff, as a review of its own pinned to the commit the diff was drawn at.
    pub async fn line_comment(&self, number: u64, at: &LineAnchor, body: &str) -> Result<()> {
        self.req(reqwest::Method::POST, &format!("{}/pulls/{number}/reviews", self.rp()), Some(line_review(at, body))).await.map(|_| ())
    }

    pub async fn edit_comment(&self, id: &str, body: &str) -> Result<()> {
        self.req(reqwest::Method::PATCH, &format!("{}/issues/comments/{id}", self.rp()), Some(json!({ "body": body }))).await.map(|_| ())
    }

    pub async fn set_resolved(&self, _thread_id: &str, _resolved: bool) -> Result<()> {
        Err(Error::Unsupported(msg!("Gitea's API can't resolve conversations; resolve it on Gitea")))
    }

    pub async fn react(&self, subject_id: &str, content: &str, add: bool) -> Result<()> {
        if subject_id.starts_with("review/") {
            return Err(Error::Unsupported(msg!("Gitea takes no reactions on a review's summary")));
        }
        let gitea = REACTIONS.iter().find(|(c, _)| *c == content).map(|(_, g)| *g).ok_or_else(|| Error::Invalid(msg!("reaction {content}", content)))?;
        let method = if add { reqwest::Method::POST } else { reqwest::Method::DELETE };
        self.req(method, &format!("{}/issues/comments/{subject_id}/reactions", self.rp()), Some(json!({ "content": gitea }))).await.map(|_| ())
    }

    /// Protected branches among the first 100.
    pub async fn protected_branches(&self) -> Result<Vec<String>> {
        let all = self.all(&format!("{}/branches", self.rp()), 2).await?;
        Ok(all.iter().filter(|b| b["protected"] == true).filter_map(|b| b["name"].as_str().map(String::from)).collect())
    }

    pub async fn create_release(&self, tag: &str, target: &str, name: &str, body: &str) -> Result<String> {
        let v = self
            .req(reqwest::Method::POST, &format!("{}/releases", self.rp()), Some(json!({ "tag_name": tag, "target_commitish": target, "name": name, "body": body })))
            .await?;
        Ok(v["html_url"].as_str().unwrap_or("").into())
    }

    /// Repositories the signed-in user owns or reaches as a member, the first 1000.
    pub async fn user_repos(&self) -> Result<Vec<UserRepo>> {
        Ok(serde_json::from_value(Value::Array(self.all("/user/repos", 20).await?))?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_reactions_per_kind() {
        let list = json!([
            { "user": { "login": "rev" }, "content": "+1" },
            { "user": { "login": "me" }, "content": "+1" },
            { "user": { "login": "rev" }, "content": "heart" },
        ]);
        let r = reactions(&list, "me");
        assert_eq!((r[0].content.as_str(), r[0].emoji.as_str(), r[0].count, r[0].mine), ("THUMBS_UP", "👍", 2, true));
        assert_eq!((r[1].content.as_str(), r[1].count, r[1].mine), ("HEART", 1, false));
        assert!(reactions(&Value::Null, "me").is_empty());
    }

    use super::super::{fake, PrHost};

    fn on(base: &str) -> Gitea {
        Gitea::new(RepoRef { host: "git.acme.io".into(), owner: "acme".into(), repo: "web".into(), port: None }, base, "Bearer t".into())
    }

    fn pull(n: u64, extra: Value) -> Value {
        let repo = json!({ "full_name": "acme/web" });
        let mut v = json!({ "number": n, "title": "T", "head": { "ref": "feat", "label": "feat", "repo": repo }, "base": { "ref": "main", "repo": repo }, "user": { "login": "sofia" }, "state": "open", "mergeable": true, "updated_at": format!("2026-12-{n:02}") });
        v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        v
    }

    #[tokio::test]
    async fn lists_open_pull_requests_still_to_review() {
        let (base, _) = fake::serve(|line, _| {
            let me = json!([{ "login": "me" }]);
            let out = match line {
                "GET /api/v1/user" => json!({ "login": "me" }),
                // Gitea names the user in both; only #1 still asks for their review.
                "GET /api/v1/repos/acme/web/pulls/1/reviews?limit=50&page=1" => json!([{ "state": "APPROVED", "user": { "login": "a" } }, { "state": "REQUEST_REVIEW", "user": { "login": "me" } }]),
                "GET /api/v1/repos/acme/web/pulls/2/reviews?limit=50&page=1" => json!([{ "state": "COMMENT", "user": { "login": "me" } }]),
                l if l.contains("state=open") => json!([
                    pull(1, json!({ "requested_reviewers": me })),
                    pull(2, json!({ "requested_reviewers": me, "mergeable": false })),
                    pull(3, json!({ "draft": true, "title": "WIP: Add search", "mergeable": false })),
                ]),
                // Merged, its branch deleted: `ref` is Gitea's own, `label` the branch.
                l if l.contains("state=closed") => json!([pull(4, json!({ "merged": true, "state": "closed", "user": null, "head": { "ref": "refs/pull/4/head", "label": "feat/old", "repo": null } }))]),
                l => panic!("{l}"),
            };
            (200, out)
        })
        .await;
        let got = on(&base).list().await.unwrap();
        let seen: Vec<(u64, &str, &str, bool, Option<bool>)> = got.iter().map(|p| (p.number, p.state.as_str(), p.head.as_str(), p.review_requested, p.hint.as_ref().and_then(|h| h.conflict))).collect();
        // Not mergeable is no word of a conflict: a draft never is, nor one Gitea still has to check.
        assert_eq!(seen, [(4, "merged", "feat/old", false, None), (3, "draft", "feat", false, None), (2, "open", "feat", false, None), (1, "open", "feat", true, Some(false))]);
        assert_eq!((got[1].title.as_str(), got[0].author.as_str()), ("Add search", "ghost"));
    }

    #[tokio::test]
    async fn one_still_being_checked_has_no_conflict_yet() {
        // `after`: how many reads say it can't be merged.
        let conflict = |after: usize| async move {
            let reads = std::sync::atomic::AtomicUsize::new(0);
            let (base, _) = fake::serve(move |line, _| {
                (200, match line {
                    "GET /api/v1/user" => json!({ "login": "me" }),
                    "GET /api/v1/repos/acme/web/pulls/1" => pull(1, json!({ "mergeable": reads.fetch_add(1, std::sync::atomic::Ordering::Relaxed) >= after })),
                    l if l.contains("/status") => json!({ "statuses": [] }),
                    _ => json!([]),
                })
            })
            .await;
            let d = on(&base).detail(1).await.unwrap();
            (d.conflict, d.mergeable)
        };
        assert_eq!(conflict(0).await, (false, Some(true)));
        assert_eq!(conflict(2).await, (false, Some(true)), "checked once it was read");
        assert_eq!(conflict(9).await, (true, Some(false)));
    }

    #[tokio::test]
    async fn drafts_stay_drafts_until_marked_ready() {
        let (base, mut rx) = fake::serve(|_, _| (200, pull(3, json!({ "draft": true, "title": "WIP: Add search" })))).await;
        let g = on(&base);
        let sent = |rx: &mut fake::Asked| fake::asked(rx).pop().unwrap().1;
        g.update(3, "Add fast search", "Why").await.unwrap();
        assert_eq!(sent(&mut rx), json!({ "title": "WIP: Add fast search", "body": "Why" }));
        g.set_ready(3).await.unwrap();
        assert_eq!(sent(&mut rx), json!({ "title": "Add search" }));
    }

    #[tokio::test]
    async fn merges_what_was_read_the_repositorys_way() {
        let (base, mut rx) = fake::serve(|line, body| match line {
            "GET /api/v1/repos/acme/web" => (200, json!({ "allow_merge_commits": false, "allow_squash_merge": true, "allow_rebase": true, "default_merge_style": "rebase" })),
            _ if body["head_commit_id"] == "old" => (409, json!({ "message": "head out of date" })),
            _ => (200, Value::Null),
        })
        .await;
        let g = PrHost::Gitea(on(&base));
        g.merge(3, "merge", Some("h1")).await.unwrap();
        assert_eq!(fake::asked(&mut rx).pop().unwrap(), ("POST /api/v1/repos/acme/web/pulls/3/merge".into(), json!({ "Do": "rebase", "head_commit_id": "h1" })));
        g.merge(3, "squash", None).await.unwrap();
        assert_eq!(fake::asked(&mut rx).pop().unwrap().1, json!({ "Do": "squash" }));
        assert!(matches!(g.merge(3, "merge", Some("old")).await, Err(Error::Refused(_))));
    }

    #[tokio::test]
    async fn a_new_request_outdates_the_vote() {
        let (base, _) = fake::serve(|line, _| {
            let review = |login: &str, state: &str| json!({ "id": 1, "state": state, "user": { "login": login }, "body": "" });
            (200, match line {
                "GET /api/v1/user" => json!({ "login": "me" }),
                l if l.contains("/pulls/1/reviews") => json!([review("a", "REQUEST_CHANGES"), review("b", "APPROVED"), review("a", "REQUEST_REVIEW")]),
                "GET /api/v1/repos/acme/web/pulls/1" => pull(1, json!({ "mergeable": false })),
                _ => json!([]),
            })
        })
        .await;
        let d = on(&base).detail(1).await.unwrap();
        assert_eq!(d.reviewers.iter().map(|r| (r.login.as_str(), r.vote.as_str())).collect::<Vec<_>>(), [("a", "pending"), ("b", "approve")]);
        assert!(d.conflict);
    }

    #[test]
    fn line_comments_are_reviews_on_the_drawn_commit() {
        use super::super::github::DiffPos;
        let mut at = LineAnchor { path: "a.go".into(), from: None, head: "abc".into(), start: None, end: DiffPos { kind: '+', old: 3, new: 4 }, end_len: 0 };
        let r = line_review(&at, "Hm");
        assert_eq!((&r["event"], &r["commit_id"]), (&json!("COMMENT"), &json!("abc")));
        assert_eq!(r["comments"], json!([{ "path": "a.go", "body": "Hm", "new_position": 4, "old_position": 0 }]));
        at.end.kind = '-';
        assert_eq!(line_review(&at, "Hm")["comments"][0]["old_position"], 3);
        assert_eq!(line_review(&at, "Hm")["comments"][0]["new_position"], 0);
    }

    #[test]
    fn reads_pr_states() {
        let pr = |extra: Value| {
            let mut v = json!({ "number": 3, "title": "T", "head": { "ref": "feat" }, "base": { "ref": "main" }, "user": { "login": "me" }, "state": "open", "requested_reviewers": [{ "login": "me" }] });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            Gitea::summary(&v, "me")
        };
        let s = pr(json!({}));
        assert_eq!((s.state.as_str(), s.mine, s.review_requested, s.head.as_str()), ("open", true, false, "feat"));
        assert!(pr(json!({ "user": { "login": "other" } })).review_requested);
        assert_eq!(pr(json!({ "draft": true })).state, "draft");
        assert_eq!(pr(json!({ "state": "closed", "merged": true })).state, "merged");
        assert_eq!(pr(json!({ "state": "closed" })).state, "closed");
        // From a fork: its head branch lives in another repository.
        let repo = |head: &str| json!({ "head": { "ref": "feat", "repo": { "full_name": head } }, "base": { "ref": "main", "repo": { "full_name": "us/r" } } });
        assert!(pr(repo("them/r")).fork);
        assert!(!pr(repo("us/r")).fork);
    }
}
