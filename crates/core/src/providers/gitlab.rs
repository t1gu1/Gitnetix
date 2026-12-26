//! GitLab merge requests, reviews, discussions and releases: REST for the merge requests,
//! GraphQL for the discussions, which brings each note's award emoji in the same call.
//! A thread id is `iid/discussion` and a comment id `iid/note`, since GitLab only
//! addresses them under their merge request.

use serde_json::{json, Value};

use super::github::{review_of, Check, Comment, DiffPos, LineAnchor, PrDetail, PrHint, PrSummary, Reaction, Reviewer, Thread, UserRepo, EMOJI, HINTS_WAIT};
use super::RepoRef;
use crate::error::{Error, Result};
use crate::msg;

/// Application ID of the Gitnetix OAuth app on gitlab.com: not confidential (a confidential app refuses
/// the device flow without its secret), "Device authorization grant" ticked, scope `api`. Public, not a secret.
pub const CLIENT_ID: &str = "0b40ff4215ccb85826d0c1f37f63d0f13c6a464842aee87e87cc6359f1542d78";

/// Merge requests, discussions, approvals and releases need the full API.
pub const SCOPE: &str = "api";

pub const CLOUD: &str = "https://gitlab.com";

pub struct GitLab {
    http: reqwest::Client,
    /// https://gitlab.com
    base: String,
    auth: String,
    pub repo: RepoRef,
}

/// The screens' reaction names (GitHub's) and GitLab's emoji names.
const REACTIONS: &[(&str, &str)] =
    &[("THUMBS_UP", "thumbsup"), ("THUMBS_DOWN", "thumbsdown"), ("LAUGH", "smile"), ("HOORAY", "tada"), ("CONFUSED", "confused"), ("HEART", "heart"), ("ROCKET", "rocket"), ("EYES", "eyes")];

/// Discussions of a merge request with their notes, a page at a time.
const DISCUSSIONS: &str = "query($p:ID!,$n:String!,$after:String){project(fullPath:$p){mergeRequest(iid:$n){discussions(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{id resolvable resolved notes(first:100){nodes{id body system createdAt author{username} position{newPath newLine oldLine diffRefs{headSha}} userPermissions{adminNote} awardEmoji{nodes{name user{username}}}}}}}}}}";

/// Open merge requests with what [`hint`] reads, a page at a time.
const HINTS: &str = "query($p:ID!,$after:String){project(fullPath:$p){mergeRequests(state:opened,sort:UPDATED_DESC,first:50,after:$after){pageInfo{hasNextPage endCursor} nodes{iid conflicts headPipeline{status} resolvableDiscussionsCount resolvedDiscussionsCount approvedBy{nodes{username}} reviewers{nodes{username mergeRequestInteraction{reviewState}}}}}}}";

/// The vote of a reviewer read with [`HINTS`].
fn hint_vote(r: &Value) -> &'static str {
    reviewer_vote(&r["mergeRequestInteraction"]["reviewState"].as_str().unwrap_or("").to_lowercase())
}

/// Where a merge request read with [`HINTS`] stands.
fn hint(n: &Value) -> PrHint {
    let nodes = |k: &str| n[k]["nodes"].as_array().into_iter().flatten();
    let checks = match n["headPipeline"]["status"].as_str().map(|s| check_status(&s.to_lowercase())) {
        None => "none",
        // Only manual jobs are left: they block nothing.
        Some(None) => "pass",
        Some(Some("wait")) => "run",
        Some(Some(s)) => s,
    };
    PrHint {
        checks: Some(checks.into()),
        review: review_of(nodes("approvedBy").map(|_| "approve").chain(nodes("reviewers").map(hint_vote))),
        conflict: n["conflicts"].as_bool(),
        unresolved: n["resolvableDiscussionsCount"].as_u64().zip(n["resolvedDiscussionsCount"].as_u64()).map(|(all, done)| all > done),
        // The list itself says it.
        blocked: None,
    }
}

/// Why GitLab won't merge yet, as [`PrDetail::blocked`] says it, from `detailed_merge_status`. Conflicts and drafts show
/// elsewhere.
fn blocked(status: &str) -> Option<&'static str> {
    match status {
        "need_rebase" => Some("behind"),
        // Both only where the project asks for a pipeline that passed.
        "ci_must_pass" | "ci_still_running" | "status_checks_must_pass" | "security_policy_pipeline_check" => Some("checks"),
        "not_approved" | "requested_changes" => Some("review"),
        "discussions_not_resolved" => Some("threads"),
        "merge_request_blocked" | "jira_association_missing" | "locked_paths" | "locked_lfs_files" | "security_policy_violations" | "title_regex" | "merge_time" | "commits_status" => Some("rules"),
        _ => None,
    }
}

/// The last part of a GraphQL global id, `gid://gitlab/DiffNote/12` → `12`.
fn gid(v: &Value) -> String {
    v.as_str().unwrap_or("").rsplit('/').next().unwrap_or("").into()
}

/// pass | fail | run | wait, or None for a manual job, which waits for someone to start it and blocks nothing.
fn check_status(s: &str) -> Option<&'static str> {
    match s {
        "success" | "skipped" => Some("pass"),
        "failed" | "canceled" | "canceling" => Some("fail"),
        "running" => Some("run"),
        "manual" => None,
        _ => Some("wait"),
    }
}

/// approve | changes | comment | pending, from a reviewer's state on `/reviewers`.
fn reviewer_vote(state: &str) -> &'static str {
    match state {
        "approved" => "approve",
        "requested_changes" => "changes",
        "reviewed" => "comment",
        _ => "pending",
    }
}

fn reactions(awards: &Value, me: &str) -> Vec<Reaction> {
    let mut out: Vec<Reaction> = Vec::new();
    for a in awards["nodes"].as_array().into_iter().flatten() {
        let name = a["name"].as_str().unwrap_or("");
        let content = REACTIONS.iter().find(|(_, g)| *g == name).map(|(c, _)| c.to_string()).unwrap_or_else(|| name.into());
        let mine = a["user"]["username"].as_str() == Some(me);
        match out.iter_mut().find(|x| x.content == content) {
            Some(x) => {
                x.count += 1;
                x.mine |= mine;
            }
            None => {
                let emoji = EMOJI.iter().find(|(c, _)| *c == content).map(|(_, e)| e.to_string()).unwrap_or_else(|| format!(":{name}:"));
                out.push(Reaction { content, emoji, count: 1, mine });
            }
        }
    }
    out
}

/// Where a comment on the code goes in merge request version `v`: a line by its number in the base (`old_line`,
/// unless added) and in the head (`new_line`, unless removed); a range also names its ends by line code, the SHA-1 of
/// the file's path and both numbers as the hunk counts them.
fn position(at: &LineAnchor, v: &Value) -> Value {
    let numbers = |p: DiffPos, e: &mut Value| {
        if p.kind != '+' {
            e["old_line"] = json!(p.old);
        }
        if p.kind != '-' {
            e["new_line"] = json!(p.new);
        }
    };
    let mut pos = json!({
        "position_type": "text",
        "base_sha": v["base_commit_sha"],
        "start_sha": v["start_commit_sha"],
        "head_sha": v["head_commit_sha"],
        "old_path": at.from.as_deref().unwrap_or(&at.path),
        "new_path": at.path,
    });
    numbers(at.end, &mut pos);
    if at.multi() {
        use sha1::Digest;
        let file: String = sha1::Sha1::digest(at.path.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
        let end = |p: DiffPos| {
            let mut e = json!({ "line_code": format!("{file}_{}_{}", p.old, p.new) });
            if p.kind != ' ' {
                e["type"] = json!(if p.removed() { "old" } else { "new" });
            }
            numbers(p, &mut e);
            e
        };
        pos["line_range"] = json!({ "start": end(at.first()), "end": end(at.end) });
    }
    pos
}

/// `work_in_progress` on servers before GitLab 14.
fn is_draft(v: &Value) -> bool {
    v["draft"] == true || v["work_in_progress"] == true
}

/// `iid/rest` → (iid, rest).
fn split_id(id: &str) -> Result<(u64, &str)> {
    id.split_once('/').and_then(|(n, rest)| Some((n.parse().ok()?, rest))).ok_or_else(|| Error::Invalid(msg!("bad GitLab id {id}", id)))
}

impl GitLab {
    /// `base`: the server, https://gitlab.com.
    pub fn new(repo: RepoRef, base: &str, auth: String) -> Self {
        GitLab { http: crate::net::client(), base: base.trim_end_matches('/').into(), auth, repo }
    }

    async fn req(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value> {
        let url = if path.starts_with("http") { path.to_string() } else { format!("{}/api/v4{path}", self.base) };
        let mut r = self.http.request(method, url).header("authorization", &self.auth).header("accept", "application/json");
        if let Some(b) = body {
            r = r.json(&b);
        }
        let res = r.send().await?;
        let status = res.status();
        let text = res.text().await?;
        let v: Value = if text.is_empty() { Value::Null } else { serde_json::from_str(&text).unwrap_or(Value::String(text)) };
        if !status.is_success() {
            let words = ["message", "error"].iter().map(|k| super::error_words(&v[*k])).find(|w| !w.is_empty()).unwrap_or_else(|| super::error_words(&v));
            return Err(super::http_error("GitLab", status, &words));
        }
        Ok(v)
    }

    async fn get(&self, path: &str) -> Result<Value> {
        self.req(reqwest::Method::GET, path, None).await
    }

    async fn send(&self, method: reqwest::Method, path: &str, body: Value) -> Result<()> {
        self.req(method, path, Some(body)).await.map(|_| ())
    }

    async fn gql(&self, query: &str, vars: Value) -> Result<Value> {
        let v = self.req(reqwest::Method::POST, &format!("{}/api/graphql", self.base), Some(json!({ "query": query, "variables": vars }))).await?;
        if let Some(e) = v["errors"].as_array().and_then(|e| e.first()) {
            return Err(Error::Http(format!("GitLab GraphQL: {}", e["message"].as_str().unwrap_or("error"))));
        }
        Ok(v["data"].clone())
    }

    /// Every page of a REST list, up to `max` pages of 100.
    async fn all(&self, path: &str, max: usize) -> Result<Vec<Value>> {
        let sep = if path.contains('?') { '&' } else { '?' };
        let mut out = Vec::new();
        for page in 1..=max {
            let batch = self.get(&format!("{path}{sep}per_page=100&page={page}")).await?.as_array().cloned().unwrap_or_default();
            let last = batch.len() < 100;
            out.extend(batch);
            if last {
                break;
            }
        }
        Ok(out)
    }

    /// owner/repo, owner holding any subgroups.
    /// A picture uploaded to this GitLab, as a data: URL. Markdown links an upload as `/uploads/<secret>/<file>`, under
    /// the project; GitLab's web page serves it to a browser session only, its API (17.4 and later) to the token.
    pub async fn picture(&self, src: &str) -> Result<String> {
        crate::net::picture(self.http.get(self.picture_url(src)?).header("authorization", &self.auth)).await
    }

    fn picture_url(&self, src: &str) -> Result<String> {
        let page = format!("{}/{}/", self.base, self.path());
        let url = crate::net::resolve(src.strip_prefix('/').filter(|s| s.starts_with("uploads/")).unwrap_or(src), &page)?;
        if !crate::net::same_origin(&url, &self.base) {
            return Err(Error::Invalid(msg!("{src} is not on {base}", src, base = self.base)));
        }
        // Newer links name the project by id: /-/project/<id>/uploads/<secret>/<file>.
        let by_id = url.path().strip_prefix("/-/project/").and_then(|p| p.split_once("/uploads/")).filter(|(id, _)| id.bytes().all(|b| b.is_ascii_digit()));
        Ok(match (url.as_str().strip_prefix(&format!("{page}uploads/")), by_id) {
            (Some(rest), _) => format!("{}/api/v4{}/uploads/{rest}", self.base, self.rp()),
            (None, Some((id, rest))) => format!("{}/api/v4/projects/{id}/uploads/{rest}", self.base),
            (None, None) => url.to_string(),
        })
    }

    fn path(&self) -> String {
        format!("{}/{}", self.repo.owner, self.repo.repo)
    }

    fn rp(&self) -> String {
        format!("/projects/{}", self.path().replace('/', "%2F"))
    }

    fn mr(&self, iid: u64) -> String {
        format!("{}/merge_requests/{iid}", self.rp())
    }

    pub async fn me(&self) -> Result<String> {
        Ok(self.get("/user").await?["username"].as_str().unwrap_or("").into())
    }

    fn summary(v: &Value, me: &str) -> PrSummary {
        let author = v["author"]["username"].as_str().unwrap_or("ghost").to_string();
        let (draft, title) = (is_draft(v), v["title"].as_str().unwrap_or(""));
        let state = match v["state"].as_str().unwrap_or("") {
            "merged" => "merged",
            "closed" => "closed",
            _ if draft => "draft",
            _ => "open",
        };
        PrSummary {
            number: v["iid"].as_u64().unwrap_or(0),
            title: if draft { super::split_draft(title).1 } else { title }.into(),
            head: v["source_branch"].as_str().unwrap_or("").into(),
            fork: v["source_project_id"] != v["target_project_id"],
            base: v["target_branch"].as_str().unwrap_or("").into(),
            state: state.into(),
            // Stays true for a reviewer who voted: `list` settles it with the votes.
            review_requested: author != me && v["reviewers"].as_array().is_some_and(|a| a.iter().any(|r| r["username"].as_str() == Some(me))),
            mine: author == me,
            author,
            author_avatar: v["author"]["avatar_url"].as_str().unwrap_or("").into(),
            updated_at: v["updated_at"].as_str().unwrap_or("").into(),
            url: v["web_url"].as_str().unwrap_or("").into(),
            hint: None,
        }
    }

    pub async fn list(&self) -> Result<Vec<PrSummary>> {
        let list = format!("{}/merge_requests?order_by=updated_at&sort=desc", self.rp());
        let (open, recent) = (format!("{list}&state=opened"), format!("{list}&state=all&per_page=60"));
        let hints = async {
            let mut got = Vec::new();
            // A server too old for a field of the query has none.
            let _ = tokio::time::timeout(HINTS_WAIT, self.pages_to(&mut got, HINTS, json!({ "p": self.path() }), &["project", "mergeRequests"], 100)).await;
            got
        };
        // shortcut: the 500 open ones last updated, page further if a project ever has more.
        let (me, open, recent, hints) = futures_util::join!(self.me(), self.all(&open, 5), self.get(&recent), hints);
        let (me, recent) = (me?, recent?);
        let held = |m: &Value| m["detailed_merge_status"].as_str().and_then(blocked).map(|b| PrHint { blocked: Some(b.into()), ..Default::default() });
        let mut open: Vec<PrSummary> = open?.iter().map(|m| PrSummary { hint: held(m), ..Self::summary(m, &me) }).collect();
        for n in hints {
            let iid = n["iid"].as_str().and_then(|i| i.parse().ok());
            let Some(p) = open.iter_mut().find(|p| Some(p.number) == iid) else { continue };
            if let Some(r) = n["reviewers"]["nodes"].as_array().into_iter().flatten().find(|r| r["username"].as_str() == Some(me.as_str())) {
                p.review_requested &= hint_vote(r) == "pending";
            }
            p.hint = Some(PrHint { blocked: p.hint.take().and_then(|h| h.blocked), ..hint(&n) });
        }
        Ok(super::both_lists(open, recent.as_array().into_iter().flatten().map(|m| Self::summary(m, &me)).collect()))
    }

    /// Nodes of a paginated connection found at `path` in the query's data, following `$after` until it has `cap`.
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
                return Ok(());
            }
            vars["after"] = conn["pageInfo"]["endCursor"].clone();
        }
    }

    pub async fn detail(&self, number: u64) -> Result<PrDetail> {
        let me = self.me().await?;
        let m = self.get(&self.mr(number)).await?;
        let summary = Self::summary(&m, &me);
        let sha = m["diff_refs"]["head_sha"].as_str().or(m["sha"].as_str()).unwrap_or("");
        // A fork's pipeline runs in the fork, and a merged results one on a commit of its own. Any other commit is an
        // older push's: not every push starts a pipeline.
        let ours = |ci: &Value| ci["sha"] == sha || ci["ref"].as_str().is_some_and(|r| r.starts_with("refs/merge-requests/") && !r.ends_with("/head"));
        let ci = Some(&m["head_pipeline"]).filter(|ci| ours(ci)).unwrap_or(&Value::Null);
        let jobs = ci["project_id"].as_u64().map_or_else(|| self.rp(), |id| format!("/projects/{id}"));
        let (statuses, reviewers, approvals) = (
            format!("{jobs}/repository/commits/{}/statuses", ci["sha"].as_str().unwrap_or(sha)),
            format!("{}/reviewers", self.mr(number)),
            format!("{}/approvals", self.mr(number)),
        );
        let (statuses, reviewers, approvals, discussions) = futures_util::try_join!(
            async { Ok::<_, Error>(self.all(&statuses, 3).await.unwrap_or_default()) },
            self.get(&reviewers),
            async { Ok::<_, Error>(self.get(&approvals).await.unwrap_or(Value::Null)) },
            self.pages(DISCUSSIONS, json!({ "p": self.path(), "n": number.to_string() }), &["project", "mergeRequest", "discussions"], usize::MAX),
        )?;

        let mut checks: Vec<Check> = statuses
            .iter()
            .filter_map(|s| {
                let status = check_status(s["status"].as_str().unwrap_or(""))?;
                // A job allowed to fail does not hold the merge request back.
                let status = if status == "fail" && s["allow_failure"] == true { "pass" } else { status };
                Some(Check { name: s["name"].as_str().unwrap_or("").into(), status: status.into(), url: s["target_url"].as_str().map(Into::into) })
            })
            .collect();
        // Its jobs can't be read (a fork the user is not in): the pipeline as a whole.
        if statuses.is_empty() {
            checks.extend(ci["status"].as_str().and_then(check_status).map(|s| Check { name: "Pipeline".into(), status: s.into(), url: ci["web_url"].as_str().map(Into::into) }));
        }

        let mut people: Vec<Reviewer> = reviewers
            .as_array()
            .into_iter()
            .flatten()
            .map(|r| Reviewer { login: r["user"]["username"].as_str().unwrap_or("").into(), vote: reviewer_vote(r["state"].as_str().unwrap_or("")).into() })
            .collect();
        // Approvals by people not asked to review.
        for a in approvals["approved_by"].as_array().into_iter().flatten() {
            let login = a["user"]["username"].as_str().unwrap_or("").to_string();
            match people.iter_mut().find(|r| r.login == login) {
                Some(r) => r.vote = "approve".into(),
                None => people.push(Reviewer { login, vote: "approve".into() }),
            }
        }

        let mut threads: Vec<Thread> = discussions
            .iter()
            .filter_map(|d| {
                let notes: Vec<&Value> = d["notes"]["nodes"].as_array()?.iter().filter(|n| n["system"] != true).collect();
                let first = *notes.first()?;
                let comments = notes
                    .iter()
                    .map(|n| Comment {
                        id: format!("{number}/{}", gid(&n["id"])),
                        database_id: gid(&n["id"]).parse().ok(),
                        author: n["author"]["username"].as_str().unwrap_or("ghost").into(),
                        body: n["body"].as_str().unwrap_or("").into(),
                        created_at: n["createdAt"].as_str().unwrap_or("").into(),
                        reactions: reactions(&n["awardEmoji"], &me),
                        mine: n["author"]["username"].as_str() == Some(me.as_str()),
                        can_edit: n["userPermissions"]["adminNote"] == true,
                    })
                    .collect();
                let pos = &first["position"];
                Some(Thread {
                    id: format!("{number}/{}", gid(&d["id"])),
                    path: pos["newPath"].as_str().map(String::from),
                    line: pos["newLine"].as_u64().or(pos["oldLine"].as_u64()),
                    old: pos["newLine"].is_null() && pos["oldLine"].is_u64(),
                    // GitLab carries a note to each new push while its line stays; one left on an older push is outdated.
                    outdated: pos["diffRefs"]["headSha"].as_str().is_some_and(|h| h != sha),
                    resolved: d["resolved"] == true,
                    resolvable: d["resolvable"] == true,
                    // shortcut: GitLab's API gives no diff hunk with a note, so line threads show no code; read the file at the MR's head if missed.
                    snippet: vec![],
                    comments,
                    review: None,
                })
            })
            .collect();
        threads.sort_by(|a, b| {
            let da = a.comments.first().map(|c| c.created_at.as_str()).unwrap_or("");
            let db = b.comments.first().map(|c| c.created_at.as_str()).unwrap_or("");
            da.cmp(db)
        });

        let checking = matches!(m["detailed_merge_status"].as_str(), Some("checking" | "unchecked" | "preparing" | "approvals_syncing"));
        let conflict = m["has_conflicts"] == true;
        let base = m["diff_refs"]["base_sha"].as_str().or(m["diff_refs"]["start_sha"].as_str()).unwrap_or("");
        Ok(PrDetail {
            body: m["description"].as_str().unwrap_or("").into(),
            conflict,
            mergeable: (!checking).then_some(!conflict),
            blocked: m["detailed_merge_status"].as_str().filter(|_| summary.state == "open").and_then(blocked).map(Into::into),
            checks,
            // Its pipeline as a whole stands for the ones that can't be read.
            checks_unread: false,
            reviewers: people,
            threads,
            summary,
            base_sha: base.into(),
            head_sha: sha.into(),
        })
    }

    pub async fn create(&self, head: &str, base: &str, title: &str, body: &str, draft: bool) -> Result<PrSummary> {
        let me = self.me().await?;
        let title = if draft { format!("Draft: {title}") } else { title.into() };
        let v = self
            .req(
                reqwest::Method::POST,
                &format!("{}/merge_requests", self.rp()),
                Some(json!({ "source_branch": head, "target_branch": base, "title": title, "description": body, "remove_source_branch": false })),
            )
            .await?;
        Ok(Self::summary(&v, &me))
    }

    pub async fn update(&self, number: u64, title: &str, body: &str) -> Result<()> {
        let m = self.get(&self.mr(number)).await?;
        let title = if is_draft(&m) { super::keep_draft(m["title"].as_str().unwrap_or(""), title) } else { title.into() };
        self.send(reqwest::Method::PUT, &self.mr(number), json!({ "title": title, "description": body })).await
    }

    /// GitLab keeps a merge request as a draft while its title starts with "Draft:".
    pub async fn set_ready(&self, number: u64) -> Result<()> {
        let m = self.get(&self.mr(number)).await?;
        self.send(reqwest::Method::PUT, &self.mr(number), json!({ "title": super::split_draft(m["title"].as_str().unwrap_or("")).1 })).await
    }

    /// Changes the branch merge request `number` merges into.
    pub async fn set_base(&self, number: u64, base: &str) -> Result<()> {
        self.send(reqwest::Method::PUT, &self.mr(number), json!({ "target_branch": base })).await
    }

    /// method: merge | squash; GitLab rebases, or squashes, when the project merges that way.
    pub async fn merge(&self, number: u64, method: &str, head: Option<&str>) -> Result<()> {
        let mut b = json!({ "squash": method == "squash" });
        if let Some(sha) = head {
            b["sha"] = json!(sha);
        }
        let Err(e) = self.send(reqwest::Method::PUT, &format!("{}/merge", self.mr(number)), b).await else { return Ok(()) };
        // "405 Method Not Allowed" is all it says of a merge request its rules hold back.
        let m = self.get(&self.mr(number)).await.unwrap_or(Value::Null);
        Err(Error::Refused(match m["detailed_merge_status"].as_str().and_then(blocked) {
            Some("behind") => msg!("GitLab won't merge it yet: rebase its branch first."),
            Some("checks") => msg!("GitLab won't merge it yet: its pipeline must pass first."),
            Some("review") => msg!("GitLab won't merge it yet: it needs an approval."),
            Some("threads") => msg!("GitLab won't merge it yet: its conversations must be resolved first."),
            Some(_) => msg!("GitLab won't merge it yet: a rule of the project isn't met. Open it on GitLab to see which one."),
            None => return Err(e),
        }))
    }

    /// A webhook posting pushes, tags, merge requests, their comments and pipelines to `url`, and GitLab's id for it.
    /// Needs the Maintainer role on the project.
    pub async fn create_hook(&self, url: &str) -> Result<String> {
        let body = json!({ "url": url, "push_events": true, "tag_push_events": true, "merge_requests_events": true, "note_events": true, "pipeline_events": true, "enable_ssl_verification": true });
        let v = self.req(reqwest::Method::POST, &format!("{}/hooks", self.rp()), Some(body)).await?;
        v["id"].as_u64().map(|id| id.to_string()).ok_or_else(|| Error::Http("GitLab made no webhook".into()))
    }

    pub async fn delete_hook(&self, id: &str) -> Result<()> {
        self.req(reqwest::Method::DELETE, &format!("{}/hooks/{id}", self.rp()), None).await.map(|_| ())
    }

    pub async fn set_closed(&self, number: u64, closed: bool) -> Result<()> {
        let event = if closed { "close" } else { "reopen" };
        self.send(reqwest::Method::PUT, &self.mr(number), json!({ "state_event": event })).await
    }

    /// vote: approve | changes | comment. The text goes as a comment; "changes" sets the reviewer state
    /// where the server knows it (GitLab 18 and later, for an assigned reviewer).
    pub async fn review(&self, number: u64, vote: &str, body: &str) -> Result<()> {
        // The vote first: when it fails, nothing is posted, so trying again posts the comment once.
        match vote {
            "approve" => self.send(reqwest::Method::POST, &format!("{}/approve", self.mr(number)), json!({})).await?,
            "changes" => {
                self.join_reviewers(number).await?;
                self.send(reqwest::Method::POST, &format!("{}/draft_notes/bulk_publish", self.mr(number)), json!({ "reviewer_state": "requested_changes" })).await?
            }
            _ => {}
        }
        if !body.trim().is_empty() {
            self.comment(number, body).await?;
        }
        Ok(())
    }

    /// Makes the user a reviewer unless they are one: GitLab drops anyone else's "requested changes" without a word.
    async fn join_reviewers(&self, number: u64) -> Result<()> {
        let mr = self.mr(number);
        let (me, m) = futures_util::try_join!(self.get("/user"), self.get(&mr))?;
        let asks = |m: &Value| m["reviewers"].as_array().is_some_and(|a| a.iter().any(|r| r["id"] == me["id"]));
        if asks(&m) {
            return Ok(());
        }
        // Where a merge request takes one reviewer only (GitLab Free), the first of the list stays.
        let ids: Vec<&Value> = m["reviewers"].as_array().into_iter().flatten().map(|r| &r["id"]).chain([&me["id"]]).collect();
        let m = self.req(reqwest::Method::PUT, &mr, Some(json!({ "reviewer_ids": ids }))).await?;
        if asks(&m) { Ok(()) } else { Err(Error::Refused(msg!("GitLab takes requested changes from a reviewer only, and this merge request has one already. Send your review as a comment."))) }
    }

    pub async fn comment(&self, number: u64, body: &str) -> Result<()> {
        self.send(reqwest::Method::POST, &format!("{}/notes", self.mr(number)), json!({ "body": body })).await
    }

    /// A comment on lines of the diff, in a new thread placed in the merge request's version (push) the diff was
    /// drawn at: GitLab carries it to later pushes while its lines stay.
    pub async fn line_comment(&self, number: u64, at: &LineAnchor, body: &str) -> Result<()> {
        let versions = self.get(&format!("{}/versions", self.mr(number))).await?;
        let version = versions.as_array().into_iter().flatten().find(|v| v["head_commit_sha"] == at.head.as_str()).ok_or_else(|| Error::Invalid(super::MOVED.into()))?;
        self.send(reqwest::Method::POST, &format!("{}/discussions", self.mr(number)), json!({ "body": body, "position": position(at, version) })).await
    }

    /// `thread`: `iid/discussion`.
    pub async fn reply(&self, number: u64, thread: &str, body: &str) -> Result<()> {
        let (_, discussion) = split_id(thread)?;
        self.send(reqwest::Method::POST, &format!("{}/discussions/{discussion}/notes", self.mr(number)), json!({ "body": body })).await
    }

    pub async fn edit_comment(&self, id: &str, body: &str) -> Result<()> {
        let (iid, note) = split_id(id)?;
        self.send(reqwest::Method::PUT, &format!("{}/notes/{note}", self.mr(iid)), json!({ "body": body })).await
    }

    pub async fn set_resolved(&self, thread_id: &str, resolved: bool) -> Result<()> {
        let (iid, discussion) = split_id(thread_id)?;
        self.send(reqwest::Method::PUT, &format!("{}/discussions/{discussion}", self.mr(iid)), json!({ "resolved": resolved })).await
    }

    pub async fn react(&self, subject_id: &str, content: &str, add: bool) -> Result<()> {
        let (iid, note) = split_id(subject_id)?;
        let name = REACTIONS.iter().find(|(c, _)| *c == content).map(|(_, g)| *g).ok_or_else(|| Error::Invalid(msg!("reaction {content}", content)))?;
        let awards = format!("{}/notes/{note}/award_emoji", self.mr(iid));
        if add {
            return self.send(reqwest::Method::POST, &awards, json!({ "name": name })).await;
        }
        let me = self.me().await?;
        let list = self.get(&awards).await?;
        let mine = list.as_array().into_iter().flatten().find(|a| a["name"] == name && a["user"]["username"].as_str() == Some(me.as_str()));
        match mine.and_then(|a| a["id"].as_u64()) {
            Some(id) => self.req(reqwest::Method::DELETE, &format!("{awards}/{id}"), None).await.map(|_| ()),
            None => Ok(()),
        }
    }

    /// Protected branches among the first 100.
    pub async fn protected_branches(&self) -> Result<Vec<String>> {
        let v = self.get(&format!("{}/repository/branches?per_page=100", self.rp())).await?;
        Ok(v.as_array().into_iter().flatten().filter(|b| b["protected"] == true).filter_map(|b| b["name"].as_str().map(String::from)).collect())
    }

    pub async fn create_release(&self, tag: &str, target: &str, name: &str, body: &str) -> Result<String> {
        let v = self
            .req(reqwest::Method::POST, &format!("{}/releases", self.rp()), Some(json!({ "tag_name": tag, "ref": target, "name": name, "description": body })))
            .await?;
        Ok(v["_links"]["self"].as_str().unwrap_or("").into())
    }

    /// Projects the signed-in user is a member of, last active first; the first 1000.
    /// Not `simple=true`: that leaves out `visibility` and `forked_from_project`.
    pub async fn user_repos(&self) -> Result<Vec<UserRepo>> {
        let all = self.all("/projects?membership=true&order_by=last_activity_at&sort=desc", 10).await?;
        Ok(all
            .iter()
            .map(|p| UserRepo {
                full_name: p["path_with_namespace"].as_str().unwrap_or("").into(),
                description: p["description"].as_str().filter(|d| !d.is_empty()).map(String::from),
                private: p["visibility"] != "public",
                clone_url: p["http_url_to_repo"].as_str().unwrap_or("").into(),
                ssh_url: p["ssh_url_to_repo"].as_str().unwrap_or("").into(),
                fork: p["forked_from_project"].is_object(),
                updated_at: p["last_activity_at"].as_str().map(String::from),
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_a_merge_request_from_a_fork() {
        let mr = |source: u64| GitLab::summary(&json!({ "iid": 1, "title": "T", "source_branch": "feat", "target_branch": "main", "author": { "username": "x" }, "state": "opened", "source_project_id": source, "target_project_id": 7 }), "me");
        assert!(!mr(7).fork);
        assert!(mr(8).fork);
    }

    #[test]
    fn pictures_go_to_the_uploads_api_and_never_off_the_host() {
        let g = GitLab::new(RepoRef { owner: "acme/web".into(), repo: "app".into(), ..Default::default() }, "https://git.acme.test/", "Bearer t".into());
        let api = "https://git.acme.test/api/v4/projects/acme%2Fweb%2Fapp/uploads/0a1b/shot.png";
        assert_eq!(g.picture_url("/uploads/0a1b/shot.png").unwrap(), api);
        assert_eq!(g.picture_url("https://git.acme.test/acme/web/app/uploads/0a1b/shot.png").unwrap(), api);
        assert_eq!(g.picture_url("/-/project/7/uploads/0a1b/shot.png").unwrap(), "https://git.acme.test/api/v4/projects/7/uploads/0a1b/shot.png");
        assert_eq!(g.picture_url("/acme/web/app/-/raw/main/logo.png").unwrap(), "https://git.acme.test/acme/web/app/-/raw/main/logo.png");
        for off in ["https://evil.test/uploads/x/y.png", "http://git.acme.test/uploads/x/y.png", "//evil.test/a.png", "https://git.acme.test:8443/a.png"] {
            assert!(g.picture_url(off).is_err(), "{off}");
        }
    }

    #[test]
    fn reads_merge_request_states() {
        let mr = |extra: Value| {
            let mut v = json!({ "iid": 4, "title": "T", "source_branch": "feat", "target_branch": "main", "author": { "username": "me" }, "state": "opened", "reviewers": [{ "username": "me" }] });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            GitLab::summary(&v, "me")
        };
        let s = mr(json!({}));
        // A review the author asked of themselves is not one to do.
        assert_eq!((s.number, s.state.as_str(), s.mine, s.review_requested, s.head.as_str(), s.base.as_str()), (4, "open", true, false, "feat", "main"));
        assert!(mr(json!({ "author": { "username": "other" } })).review_requested);
        assert_eq!(mr(json!({ "draft": true })).state, "draft");
        assert_eq!(mr(json!({ "state": "merged", "draft": true })).state, "merged");
        assert_eq!(mr(json!({ "state": "closed" })).state, "closed");
    }

    #[test]
    fn diff_positions_name_both_numbers_of_an_unchanged_line() {
        let pos = |kind, old, new| DiffPos { kind, old, new };
        let v = json!({ "base_commit_sha": "b", "start_commit_sha": "s", "head_commit_sha": "h" });
        let mut at = LineAnchor { path: "lib/a.rb".into(), from: Some("lib/old.rb".into()), head: "h".into(), start: None, end: pos('+', 4, 5), end_len: 0 };
        let p = position(&at, &v);
        assert_eq!(p, json!({ "position_type": "text", "base_sha": "b", "start_sha": "s", "head_sha": "h", "old_path": "lib/old.rb", "new_path": "lib/a.rb", "new_line": 5 }));
        at.end = pos('-', 4, 5);
        assert_eq!((position(&at, &v)["old_line"].as_u64(), position(&at, &v).get("new_line")), (Some(4), None));
        at.end = pos(' ', 7, 9);
        let p = position(&at, &v);
        assert_eq!((p["old_line"].as_u64(), p["new_line"].as_u64()), (Some(7), Some(9)));
        // A range: line codes from the SHA-1 of the path, `type` left out for an unchanged line.
        at.start = Some(pos('-', 4, 5));
        let r = &position(&at, &v)["line_range"];
        // `printf lib/a.rb | shasum`
        let file = "82159df5eac2037318d0e00bb37bde7aa2143832";
        assert_eq!(r["start"], json!({ "line_code": format!("{file}_4_5"), "type": "old", "old_line": 4 }));
        assert_eq!(r["end"], json!({ "line_code": format!("{file}_7_9"), "old_line": 7, "new_line": 9 }));
    }

    use super::super::{fake, PrHost};

    fn on(base: &str) -> GitLab {
        GitLab::new(RepoRef { owner: "acme/web".into(), repo: "app".into(), ..Default::default() }, base, "Bearer t".into())
    }

    fn mr(iid: u64, extra: Value) -> Value {
        let mut v = json!({ "iid": iid, "title": "T", "source_branch": "feat", "target_branch": "main", "author": { "username": "sofia" }, "state": "opened", "source_project_id": 7, "target_project_id": 7, "sha": "h1", "updated_at": format!("2026-12-{iid:02}") });
        v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        v
    }

    const MR: &str = "/api/v4/projects/acme%2Fweb%2Fapp/merge_requests";

    #[tokio::test]
    async fn lists_open_merge_requests_and_where_they_stand() {
        let me = json!([{ "username": "me" }]);
        let hints = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let known = hints.clone();
        let (base, _) = fake::serve(move |line, _| {
            let reviewer = |state: &str| json!({ "nodes": [{ "username": "me", "mergeRequestInteraction": { "reviewState": state } }] });
            let out = match line {
                "GET /api/v4/user" => json!({ "username": "me" }),
                "POST /api/graphql" if !known.load(std::sync::atomic::Ordering::Relaxed) => json!({ "errors": [{ "message": "Field 'resolvableDiscussionsCount' doesn't exist on type 'MergeRequest'" }] }),
                "POST /api/graphql" => json!({ "data": { "project": { "mergeRequests": { "nodes": [
                    { "iid": "4", "conflicts": false, "headPipeline": { "status": "SUCCESS" }, "resolvableDiscussionsCount": 2, "resolvedDiscussionsCount": 1, "approvedBy": { "nodes": [{ "username": "me" }] }, "reviewers": reviewer("APPROVED") },
                    { "iid": "5", "conflicts": true, "headPipeline": { "status": "CANCELED" }, "resolvableDiscussionsCount": 0, "resolvedDiscussionsCount": 0, "approvedBy": { "nodes": [] }, "reviewers": reviewer("UNREVIEWED") },
                    { "iid": "6", "conflicts": false, "headPipeline": null, "approvedBy": { "nodes": [{ "username": "a" }] }, "reviewers": { "nodes": [{ "username": "b", "mergeRequestInteraction": { "reviewState": "REQUESTED_CHANGES" } }] } },
                ] } } } }),
                l if l.contains("state=opened") => json!([mr(4, json!({ "reviewers": me, "detailed_merge_status": "not_approved" })), mr(5, json!({ "reviewers": me })), mr(6, json!({ "draft": true, "title": "Draft: Add search" }))]),
                _ => json!([mr(6, json!({ "draft": true })), mr(9, json!({ "state": "merged", "draft": true, "title": "Draft: Done" }))]),
            };
            (200, out)
        })
        .await;
        let got = on(&base).list().await.unwrap();
        let seen: Vec<(u64, &str, &str, bool)> = got.iter().map(|p| (p.number, p.state.as_str(), p.title.as_str(), p.review_requested)).collect();
        // Already approved by the user: no review to do on !4.
        assert_eq!(seen, [(9, "merged", "Done", false), (6, "draft", "Add search", false), (5, "open", "T", true), (4, "open", "T", false)]);
        let hint = |checks: &str, review: &str, conflict, unresolved| Some(PrHint { checks: Some(checks.into()), review: Some(review.into()), conflict: Some(conflict), unresolved, blocked: None });
        // Approved once, and GitLab waits for another.
        let held = Some("review".to_string());
        assert_eq!(got[3].hint, Some(PrHint { blocked: held.clone(), ..hint("pass", "approve", false, Some(true)).unwrap() }));
        assert_eq!(got[2].hint, hint("fail", "none", true, Some(false)));
        assert_eq!(got[1].hint, hint("none", "changes", false, None));
        assert_eq!(got[0].hint, None);
        // A server too old for the query: the list all the same, its reviews still asked for.
        hints.store(false, std::sync::atomic::Ordering::Relaxed);
        let got = on(&base).list().await.unwrap();
        assert!(got.len() == 4 && got[..3].iter().all(|p| p.hint.is_none()) && got[3].review_requested);
        assert_eq!(got[3].hint, Some(PrHint { blocked: held, ..Default::default() }));
    }

    #[tokio::test]
    async fn a_forks_checks_are_read_where_they_ran() {
        let detail = |jobs: Value| async move {
            let (base, _) = fake::serve(move |line, _| {
                (200, match line {
                    "GET /api/v4/user" => json!({ "username": "me" }),
                    "GET /api/v4/projects/12/repository/commits/m1/statuses?per_page=100&page=1" => jobs.clone(),
                    // A maintainer can edit everyone's notes.
                    "POST /api/graphql" => json!({ "data": { "project": { "mergeRequest": { "discussions": { "nodes": [{ "id": "gid://gitlab/Discussion/a", "notes": { "nodes": [
                        { "id": "gid://gitlab/Note/1", "author": { "username": "sofia" }, "userPermissions": { "adminNote": true } },
                        { "id": "gid://gitlab/Note/2", "author": { "username": "me" }, "userPermissions": { "adminNote": true } },
                    ] } }] } } } } }),
                    l if l.ends_with("/reviewers") => json!([]),
                    l if l.ends_with("/approvals") => json!({}),
                    l if l.ends_with("/merge_requests/5") => mr(5, json!({ "source_project_id": 12, "detailed_merge_status": "not_approved", "head_pipeline": { "project_id": 12, "sha": "m1", "ref": "refs/merge-requests/5/merge", "status": "failed", "web_url": "https://gitlab.com/p/1" } })),
                    l => panic!("{l}"),
                })
            })
            .await;
            on(&base).detail(5).await.unwrap()
        };
        let checks = |d: &PrDetail| d.checks.iter().map(|c| (c.name.clone(), c.status.clone())).collect::<Vec<_>>();
        let d = detail(json!([{ "name": "rspec", "status": "success" }, { "name": "danger", "status": "failed", "allow_failure": true }])).await;
        assert_eq!(checks(&d), [("rspec".to_string(), "pass".to_string()), ("danger".into(), "pass".into())]);
        assert_eq!((d.blocked.as_deref(), d.summary.fork), (Some("review"), true));
        assert_eq!(d.threads[0].comments.iter().map(|c| (c.mine, c.can_edit)).collect::<Vec<_>>(), [(false, true), (true, true)]);
        // The user can't read the fork's jobs: its pipeline as a whole.
        let d = detail(json!([])).await;
        assert_eq!(checks(&d), [("Pipeline".to_string(), "fail".to_string())]);
        assert_eq!(d.checks[0].url.as_deref(), Some("https://gitlab.com/p/1"));
    }

    #[tokio::test]
    async fn an_older_pushs_pipeline_says_nothing_of_the_head() {
        let detail = |pipeline: Value| async move {
            let (base, _) = fake::serve(move |line, _| {
                (200, match line {
                    "GET /api/v4/user" => json!({ "username": "me" }),
                    "POST /api/graphql" => json!({ "data": {} }),
                    l if l.contains("/commits/h1/statuses") => json!([]),
                    l if l.contains("/statuses") => json!([{ "name": "rspec", "status": "success" }]),
                    l if l.ends_with("/merge_requests/5") => mr(5, json!({ "head_pipeline": pipeline })),
                    _ => json!([]),
                })
            })
            .await;
            on(&base).detail(5).await.unwrap().checks.len()
        };
        // The last push started no pipeline: the one before it passed on another commit.
        assert_eq!(detail(json!({ "project_id": 7, "sha": "h0", "ref": "feat/merge", "status": "success" })).await, 0);
        // A merged results pipeline has a commit of its own.
        assert_eq!(detail(json!({ "project_id": 7, "sha": "m1", "ref": "refs/merge-requests/5/merge", "status": "success" })).await, 1);
    }

    #[tokio::test]
    async fn a_new_title_keeps_a_draft_a_draft() {
        let (base, mut rx) = fake::serve(|line, _| (200, if line.ends_with("/4") { mr(4, json!({ "draft": true, "title": "[Draft] Add search" })) } else { mr(5, json!({ "title": "Draft ideas" })) })).await;
        let gl = on(&base);
        let sent = |rx: &mut fake::Asked| fake::asked(rx).pop().unwrap().1;
        gl.update(4, "Add fast search", "Why").await.unwrap();
        assert_eq!(sent(&mut rx), json!({ "title": "[Draft] Add fast search", "description": "Why" }));
        gl.set_ready(4).await.unwrap();
        assert_eq!(sent(&mut rx), json!({ "title": "Add search" }));
        gl.update(5, "Ideas", "").await.unwrap();
        assert_eq!(sent(&mut rx)["title"], "Ideas");
    }

    #[tokio::test]
    async fn a_refused_merge_says_why() {
        let refused = |status: u16, words: &'static str, now: &'static str| async move {
            let (base, mut rx) = fake::serve(move |line, _| if line.starts_with("PUT") { (status, json!({ "message": words })) } else { (200, mr(4, json!({ "detailed_merge_status": now }))) }).await;
            let e = PrHost::GitLab(on(&base)).merge(4, "merge", Some("h1")).await.unwrap_err().to_string();
            assert_eq!(fake::asked(&mut rx)[0], (format!("PUT {MR}/4/merge"), json!({ "squash": false, "sha": "h1" })));
            e
        };
        assert_eq!(refused(405, "405 Method Not Allowed", "discussions_not_resolved").await, "GitLab won't merge it yet: its conversations must be resolved first.");
        assert_eq!(refused(405, "405 Method Not Allowed", "not_approved").await, "GitLab won't merge it yet: it needs an approval.");
        assert_eq!(refused(405, "405 Method Not Allowed", "ci_still_running").await, "GitLab won't merge it yet: its pipeline must pass first.");
        assert!(refused(409, "SHA does not match HEAD of source branch", "mergeable").await.starts_with("It got new commits"));
        // Nothing to add: GitLab's own words, once.
        assert_eq!(refused(405, "405 Method Not Allowed", "mergeable").await, "http error: GitLab 405 Method Not Allowed");
    }

    #[tokio::test]
    async fn asking_for_changes_takes_a_reviewer() {
        // `takes`: how many reviewers the project lets a merge request have.
        let ask = |there: Vec<u64>, takes: usize| async move {
            let (base, mut rx) = fake::serve(move |line, body| {
                let people = |ids: &[u64]| mr(4, json!({ "reviewers": ids.iter().map(|id| json!({ "id": id })).collect::<Vec<_>>() }));
                (200, match line {
                    "GET /api/v4/user" => json!({ "id": 1 }),
                    l if l.starts_with("PUT") => people(&body["reviewer_ids"].as_array().unwrap().iter().filter_map(|i| i.as_u64()).take(takes).collect::<Vec<_>>()),
                    _ => people(&there),
                })
            })
            .await;
            let r = on(&base).review(4, "changes", "Rename it").await;
            (r, fake::asked(&mut rx).into_iter().map(|(l, _)| l).filter(|l| !l.starts_with("GET")).collect::<Vec<_>>())
        };
        let (publish, note, put) = (format!("POST {MR}/4/draft_notes/bulk_publish"), format!("POST {MR}/4/notes"), format!("PUT {MR}/4"));
        let (r, sent) = ask(vec![1], 1).await;
        assert!(r.is_ok() && sent == [publish.clone(), note.clone()], "already one");
        let (r, sent) = ask(vec![], 1).await;
        assert!(r.is_ok() && sent == [put.clone(), publish.clone(), note.clone()], "joined");
        let (r, sent) = ask(vec![2], 1).await;
        assert!(r.unwrap_err().to_string().contains("from a reviewer only") && sent == [put], "nothing posted: trying again as a comment posts it once");
    }

    #[tokio::test]
    async fn refusals_read_as_sentences() {
        let (base, _) = fake::serve(|line, _| match line {
            "GET /api/v4/user" => (200, json!({ "username": "me" })),
            _ => (409, json!({ "message": ["Another open merge request already exists for this source branch: !5"] })),
        })
        .await;
        let e = on(&base).create("feat", "main", "T", "", false).await.unwrap_err().to_string();
        assert_eq!(e, "http error: GitLab 409 Conflict: Another open merge request already exists for this source branch: !5");
    }

    #[test]
    fn maps_jobs_votes_and_ids() {
        assert_eq!(check_status("manual"), None);
        assert_eq!(check_status("pending"), Some("wait"));
        assert_eq!(check_status("skipped"), Some("pass"));
        assert_eq!(reviewer_vote("requested_changes"), "changes");
        assert_eq!(reviewer_vote("unreviewed"), "pending");
        assert_eq!(gid(&json!("gid://gitlab/DiffNote/12")), "12");
        assert_eq!(split_id("7/abc").unwrap(), (7, "abc"));
        assert!(split_id("abc").is_err());
        let r = reactions(&json!({ "nodes": [{ "name": "thumbsup", "user": { "username": "me" } }, { "name": "thumbsup", "user": { "username": "x" } }] }), "me");
        assert_eq!((r[0].content.as_str(), r[0].count, r[0].mine), ("THUMBS_UP", 2, true));
    }
}
