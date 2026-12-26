//! Azure DevOps REST: what the host knows that git does not, such as which pull request
//! took a commit in. A squash merge leaves no trace of the branch in git when its title
//! was edited, or the branch was rebased first.

use std::collections::HashMap;

use serde_json::{json, Value};

use super::github::{review_of, Check, Comment, LineAnchor, PrDetail, PrHint, PrSummary, Reaction, Reviewer, Thread};
use super::RepoRef;
use crate::error::{Error, Result};
use crate::msg;

/// organization/project/repository of an Azure DevOps remote.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AzureRepo {
    pub org: String,
    pub project: String,
    pub repo: String,
}

/// A completed pull request: where it went, and the commit it landed as there.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct MergedPr {
    pub id: u64,
    /// Branch it merged into (`release/9.0.0`).
    pub target: String,
    pub merge_commit: String,
}

/// Accepts `git@ssh.dev.azure.com:v3/org/project/repo`, `org@vs-ssh.visualstudio.com:v3/org/project/repo`,
/// `https://(org@)dev.azure.com/org/project/_git/repo` and `https://org.visualstudio.com/(DefaultCollection/)project/_git/repo`.
/// Azure leaves the project out of an https address when the repository has its name.
pub fn parse_remote(url: &str) -> Option<AzureRepo> {
    let url = url.trim().trim_end_matches('/');
    let repo = |org: &str, project: &str, repo: &str| {
        let repo = repo.trim_end_matches(".git");
        (!org.is_empty() && !project.is_empty() && !repo.is_empty()).then(|| AzureRepo { org: org.into(), project: project.into(), repo: repo.into() })
    };
    if let Some((_, path)) = url.split_once(":v3/") {
        let parts: Vec<&str> = path.split('/').collect();
        return match parts[..] {
            [org, project, name] => repo(org, project, name),
            _ => None,
        };
    }
    let rest = url.split_once("://")?.1;
    let rest = rest.split_once('@').map(|(_, r)| r).unwrap_or(rest);
    let (host, path) = rest.split_once('/')?;
    let parts: Vec<&str> = path.split('/').collect();
    if host == "dev.azure.com" {
        return match parts[..] {
            [org, project, "_git", name] => repo(org, project, name),
            [org, "_git", name] => repo(org, name.trim_end_matches(".git"), name),
            _ => None,
        };
    }
    let org = host.strip_suffix(".visualstudio.com")?;
    match parts[..] {
        ["DefaultCollection", "_git", name] | ["_git", name] => repo(org, name.trim_end_matches(".git"), name),
        ["DefaultCollection", project, "_git", name] | [project, "_git", name] => repo(org, project, name),
        _ => None,
    }
}

/// Azure DevOps pull requests, with the same methods as `GitHub` so `PrHost` can hand
/// either to the pull request screens. Thread ids are `pr/thread` and comment ids
/// `pr/thread/comment`, since Azure only addresses them under their pull request.
pub struct Azure {
    http: reqwest::Client,
    /// Where its API answers: https://dev.azure.com, or a test's server.
    api: String,
    auth: String,
    pub repo: AzureRepo,
}

/// Azure's only reaction is a like; it stands in for GitHub's thumbs up.
const LIKE: &str = "THUMBS_UP";

/// Policy type "Require a merge strategy".
const MERGE_STRATEGY_POLICY: &str = "fa4e907d-c16b-4a4c-9dfa-4916e5d171ab";

/// Policy types "Minimum number of reviewers" and "Required reviewers".
const REVIEW_POLICIES: [&str; 2] = ["fa4e907d-c16b-4a4c-9dfa-4906e5d171dd", "fd2167ab-b0be-447a-8ec8-39368250530e"];
/// Policy type "Comment requirements": conversations must be resolved.
const COMMENT_POLICY: &str = "c6a1889d-b943-4856-b76f-9e46bb6b0df2";
/// Policy type "Build".
const BUILD_POLICY: &str = "0609b952-1397-4640-95ec-e00a01b2c241";

/// How many seconds a merge asked for has to show as done.
const MERGE_WAIT: u32 = if cfg!(test) { 1 } else { 20 };

fn branch(r: &Value) -> String {
    let r = r.as_str().unwrap_or("");
    r.strip_prefix("refs/heads/").unwrap_or(r).into()
}

/// approve | changes | pending, from Azure's 10 / 5 / 0 / -5 / -10 votes.
fn vote(v: &Value) -> &'static str {
    match v["vote"].as_i64().unwrap_or(0) {
        n if n > 0 => "approve",
        n if n < 0 => "changes",
        _ => "pending",
    }
}

/// Where a pull request of the list stands. Its policies and statuses take requests of their own.
fn hint(p: &Value) -> PrHint {
    PrHint {
        review: review_of(p["reviewers"].as_array().into_iter().flatten().map(vote)),
        conflict: match p["mergeStatus"].as_str() {
            Some("conflicts") => Some(true),
            Some("succeeded") => Some(false),
            _ => None,
        },
        ..Default::default()
    }
}

/// Azure DevOps refuses a longer description, in words that don't say why.
fn fits(body: &str) -> Result<()> {
    match body.chars().count() {
        n if n > 4000 => Err(Error::Invalid(msg!("Azure DevOps takes descriptions of 4000 characters at most. This one has {n}.", n))),
        _ => Ok(()),
    }
}

fn split_id(id: &str) -> Result<Vec<u64>> {
    id.split('/').map(|p| p.parse().map_err(|_| Error::Invalid(msg!("bad Azure DevOps id {id}", id)))).collect()
}

/// A policy evaluation's check status. Azure reports "running" for any unmet policy,
/// so only a build policy with a current pipeline run is really running; the rest wait.
fn eval_status(e: &Value) -> Option<&'static str> {
    let ctx = &e["context"];
    match e["status"].as_str().unwrap_or("") {
        "queued" => Some("wait"),
        "running" => {
            let building = e["configuration"]["type"]["id"] == BUILD_POLICY
                && ctx["buildId"].is_u64()
                && ctx["isExpired"] != true
                && ctx["buildIsNotCurrent"] != true;
            Some(if building { "run" } else { "wait" })
        }
        s => check_status(s),
    }
}

/// A PR status as a check, or None when it does not apply. Like Azure's PR page, a status
/// tied to an earlier iteration (push) is dropped; one without an iteration is PR-wide.
fn status_check(st: &Value, latest: Option<u64>) -> Option<Check> {
    if let (Some(it), Some(latest)) = (st["iterationId"].as_u64(), latest) {
        if it != latest {
            return None;
        }
    }
    let status = check_status(st["state"].as_str().unwrap_or(""))?;
    let ctx = &st["context"];
    // Posted pending for each PR pipeline and settled only if it publishes coverage;
    // Azure's PR page leaves it out, the pipeline's own policy carries the result.
    if status == "run" && ctx["name"] == "codecoverage" {
        return None;
    }
    let name = match (ctx["genre"].as_str().filter(|g| !g.is_empty()), ctx["name"].as_str()) {
        (Some(genre), Some(name)) => format!("{genre}/{name}"),
        (_, Some(name)) => name.into(),
        _ => st["description"].as_str().unwrap_or("Status").into(),
    };
    let url = st["targetUrl"].as_str().filter(|u| u.starts_with("http")).map(Into::into);
    Some(Check { name, status: status.into(), url })
}

/// pass | fail | run, or None for a policy or status that does not apply.
fn check_status(s: &str) -> Option<&'static str> {
    match s {
        "approved" | "succeeded" => Some("pass"),
        "rejected" | "broken" | "failed" | "error" => Some("fail"),
        "queued" | "running" | "pending" => Some("run"),
        _ => None,
    }
}

/// The strategy to complete with: `wanted` when the target's policy allows it, else the first it allows.
fn merge_strategy(wanted: &str, policies: &Value) -> String {
    let wanted = match wanted {
        "squash" => "squash",
        "rebase" => "rebase",
        _ => "noFastForward",
    };
    let Some(s) = policies["value"].as_array().into_iter().flatten().find(|p| p["isEnabled"] != false).map(|p| &p["settings"]) else {
        return wanted.into();
    };
    let allowed = [("squash", "allowSquash"), ("noFastForward", "allowNoFastForward"), ("rebase", "allowRebase"), ("rebaseMerge", "allowRebaseMerge")];
    let ok: Vec<&str> = allowed.iter().filter(|(_, k)| s[*k] == true).map(|(m, _)| *m).collect();
    if ok.is_empty() || ok.contains(&wanted) { wanted.into() } else { ok[0].into() }
}

impl Azure {
    pub fn new(repo: AzureRepo, auth: String) -> Self {
        let http = crate::net::client();
        Azure { http, api: "https://dev.azure.com".into(), auth, repo }
    }

    /// owner = org/project, so screens can show it like a GitHub repo: with the spaces a remote's address escapes.
    pub fn repo_ref(&self) -> RepoRef {
        let plain = |s: &str| super::unpercent(s).unwrap_or_else(|| s.into());
        RepoRef { host: "dev.azure.com".into(), owner: format!("{}/{}", plain(&self.repo.org), plain(&self.repo.project)), repo: plain(&self.repo.repo), port: None }
    }

    /// A picture attached in Azure DevOps, as a data: URL: on dev.azure.com, or the organization's older visualstudio.com.
    pub async fn picture(&self, src: &str) -> Result<String> {
        let url = crate::net::resolve(src, "https://dev.azure.com")?;
        let legacy = format!("{}.visualstudio.com", self.repo.org);
        if !crate::net::same_origin(&url, "https://dev.azure.com") && !(url.scheme() == "https" && url.host_str() == Some(legacy.as_str())) {
            return Err(Error::Invalid(msg!("{src} is not on Azure DevOps", src)));
        }
        crate::net::picture(self.http.get(url).header("authorization", &self.auth)).await
    }

    fn git_url(&self, path: &str) -> String {
        let sep = if path.contains('?') { '&' } else { '?' };
        format!("{}/{}/{}/_apis/git/repositories/{}{path}{sep}api-version=7.1", self.api, self.repo.org, self.repo.project, self.repo.repo)
    }

    async fn req(&self, method: reqwest::Method, url: &str, body: Option<Value>) -> Result<Value> {
        let mut r = self.http.request(method, url).header("authorization", &self.auth).header("accept", "application/json");
        if let Some(b) = body {
            r = r.json(&b);
        }
        let res = r.send().await?;
        let status = res.status();
        let text = res.text().await?;
        let v: Value = if text.is_empty() { Value::Null } else { serde_json::from_str(&text).unwrap_or(Value::String(text)) };
        if !status.is_success() {
            return Err(super::http_error("Azure DevOps", status, &super::error_words(if v["message"].is_string() { &v["message"] } else { &v })));
        }
        Ok(v)
    }

    async fn get(&self, path: &str) -> Result<Value> {
        self.req(reqwest::Method::GET, &self.git_url(path), None).await
    }

    async fn send(&self, method: reqwest::Method, path: &str, body: Value) -> Result<Value> {
        self.req(method, &self.git_url(path), Some(body)).await
    }

    /// Completed pull requests that took each of `commits` in, by commit. Commits no
    /// completed pull request took are left out.
    pub async fn merged_prs(&self, commits: &[String]) -> Result<HashMap<String, Vec<MergedPr>>> {
        // "commit": the pull requests that merged these commits. Batches side by side: the overview waits on them.
        let batches = commits.chunks(100).map(|chunk| self.send(reqwest::Method::POST, "/pullrequestquery", json!({ "queries": [{ "type": "commit", "items": chunk }] })));
        Ok(futures_util::future::try_join_all(batches).await?.iter().flat_map(read_query).collect())
    }

    /// Active pull requests from or into `branch`.
    pub async fn open_prs(&self, branch: &str) -> Result<Vec<u64>> {
        let r = urlencoding(&format!("refs/heads/{branch}"));
        let (source, target) = (
            format!("/pullrequests?searchCriteria.status=active&searchCriteria.sourceRefName={r}"),
            format!("/pullrequests?searchCriteria.status=active&searchCriteria.targetRefName={r}"),
        );
        let (from, into) = futures_util::try_join!(self.get(&source), self.get(&target))?;
        Ok([from, into].iter().flat_map(|v| v["value"].as_array().into_iter().flatten()).filter_map(|p| p["pullRequestId"].as_u64()).collect())
    }

    /// Id of the signed-in identity.
    pub async fn me(&self) -> Result<String> {
        let v = self.req(reqwest::Method::GET, &format!("{}/{}/_apis/connectionData", self.api, self.repo.org), None).await?;
        Ok(v["authenticatedUser"]["id"].as_str().unwrap_or("").into())
    }

    fn summary(&self, v: &Value, me: &str) -> PrSummary {
        let number = v["pullRequestId"].as_u64().unwrap_or(0);
        let state = match v["status"].as_str() {
            Some("completed") => "merged",
            Some("abandoned") => "closed",
            _ if v["isDraft"] == true => "draft",
            _ => "open",
        };
        let mut reviewers = v["reviewers"].as_array().into_iter().flatten();
        let mine = v["createdBy"]["id"].as_str() == Some(me);
        PrSummary {
            number,
            title: v["title"].as_str().unwrap_or("").into(),
            head: branch(&v["sourceRefName"]),
            fork: !v["forkSource"].is_null(),
            base: branch(&v["targetRefName"]),
            state: state.into(),
            author: v["createdBy"]["displayName"].as_str().unwrap_or("ghost").into(),
            // shortcut: Azure's `imageUrl` needs the token, which an <img> can't send, so initials; fetch it with the token if wanted.
            author_avatar: String::new(),
            mine,
            review_requested: !mine && reviewers.any(|r| r["id"].as_str() == Some(me) && vote(r) == "pending"),
            updated_at: v["closedDate"].as_str().or(v["creationDate"].as_str()).unwrap_or("").into(),
            url: format!("https://dev.azure.com/{}/{}/_git/{}/pullrequest/{number}", self.repo.org, self.repo.project, self.repo.repo),
            hint: None,
        }
    }

    pub async fn list(&self) -> Result<Vec<PrSummary>> {
        // shortcut: the 500 open ones opened last, page with $skip if a repository ever has more.
        let (me, open, recent) = futures_util::try_join!(self.me(), self.get("/pullrequests?searchCriteria.status=active&$top=500"), self.get("/pullrequests?searchCriteria.status=all&$top=60"))?;
        let all = |v: &Value| v["value"].as_array().cloned().unwrap_or_default();
        let open = all(&open).iter().map(|p| PrSummary { hint: Some(hint(p)), ..self.summary(p, &me) }).collect();
        Ok(super::both_lists(open, all(&recent).iter().map(|p| self.summary(p, &me)).collect()))
    }

    pub async fn detail(&self, number: u64) -> Result<PrDetail> {
        let (pr_path, threads_path) = (format!("/pullrequests/{number}"), format!("/pullRequests/{number}/threads"));
        let (me, p, t) = futures_util::try_join!(self.me(), self.get(&pr_path), self.get(&threads_path))?;
        let summary = self.summary(&p, &me);
        let project = p["repository"]["project"]["id"].as_str().unwrap_or("");
        let evals = format!(
            "{}/{}/{}/_apis/policy/evaluations?artifactId=vstfs:///CodeReview/CodeReviewId/{project}/{number}&api-version=7.1-preview.1",
            self.api, self.repo.org, self.repo.project
        );
        // Checks are a bonus: a token without the policy scope still shows the rest.
        let (statuses_path, iterations_path) = (format!("/pullRequests/{number}/statuses"), format!("/pullRequests/{number}/iterations"));
        let (evals, statuses, iterations) =
            futures_util::join!(self.req(reqwest::Method::GET, &evals, None), self.get(&statuses_path), self.get(&iterations_path));
        let checks_unread = evals.is_err() || statuses.is_err();
        let latest = iterations.ok().as_ref().and_then(|v| v["value"].as_array()).and_then(|v| v.iter().filter_map(|i| i["id"].as_u64()).max());
        let mut checks: Vec<Check> = Vec::new();
        let mut blocked: Option<&str> = None;
        for e in evals.ok().as_ref().and_then(|v| v["value"].as_array()).into_iter().flatten() {
            let c = &e["configuration"];
            // Only met on completion, and merge() picks an allowed strategy then.
            let kind = c["type"]["id"].as_str().unwrap_or("");
            if kind == MERGE_STRATEGY_POLICY {
                continue;
            }
            // Reviewers and conversations show for themselves: these only say that they hold the merge back.
            if REVIEW_POLICIES.contains(&kind) || kind == COMMENT_POLICY {
                if c["isBlocking"] != false && !matches!(eval_status(e), Some("pass") | None) && blocked != Some("review") {
                    blocked = Some(if kind == COMMENT_POLICY { "threads" } else { "review" });
                }
                continue;
            }
            let name = c["settings"]["displayName"].as_str().or(c["type"]["displayName"].as_str()).unwrap_or("Policy");
            if let Some(status) = eval_status(e) {
                // Build policies point at their pipeline run.
                let url = e["context"]["buildId"].as_u64().map(|id| format!("https://dev.azure.com/{}/{}/_build/results?buildId={id}", self.repo.org, self.repo.project));
                checks.push(Check { name: name.into(), status: status.into(), url });
            }
        }
        // Statuses are posted again on each push and run (pending, then succeeded); the newest
        // per name counts. The API does not list them oldest first, so order by id.
        let statuses = statuses.unwrap_or_default();
        let mut statuses: Vec<&Value> = statuses["value"].as_array().into_iter().flatten().collect();
        statuses.sort_by_key(|st| st["id"].as_u64().unwrap_or(0));
        for st in statuses {
            let Some(check) = status_check(st, latest) else { continue };
            let short = st["context"]["name"].as_str().unwrap_or("");
            checks.retain(|c| c.name != check.name && c.name != short);
            checks.push(check);
        }

        let reviewers = p["reviewers"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|r| Reviewer { login: r["displayName"].as_str().unwrap_or("").into(), vote: vote(r).into() })
            .collect();

        let sha = p["lastMergeSourceCommit"]["commitId"].as_str().unwrap_or("");
        let mut files: HashMap<String, Vec<String>> = HashMap::new();
        let mut threads = Vec::new();
        for t in t["value"].as_array().into_iter().flatten().filter(|t| t["isDeleted"] != true) {
            let tid = t["id"].as_u64().unwrap_or(0);
            let comments: Vec<Comment> = t["comments"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|c| c["commentType"] != "system" && c["isDeleted"] != true)
                .map(|c| {
                    let liked = c["usersLiked"].as_array().map(Vec::as_slice).unwrap_or_default();
                    let mine = c["author"]["id"].as_str() == Some(me.as_str());
                    Comment {
                        id: format!("{number}/{tid}/{}", c["id"].as_u64().unwrap_or(0)),
                        database_id: Some(tid),
                        author: c["author"]["displayName"].as_str().unwrap_or("").into(),
                        body: c["content"].as_str().unwrap_or("").into(),
                        created_at: c["publishedDate"].as_str().unwrap_or("").into(),
                        mine,
                        can_edit: mine,
                        reactions: if liked.is_empty() {
                            vec![]
                        } else {
                            vec![Reaction { content: LIKE.into(), emoji: "👍".into(), count: liked.len() as u64, mine: liked.iter().any(|u| u["id"].as_str() == Some(me.as_str())) }]
                        },
                    }
                })
                .collect();
            if comments.is_empty() {
                continue;
            }
            let ctx = &t["threadContext"];
            let path = ctx["filePath"].as_str().map(|f| f.trim_start_matches('/').to_string());
            // On the left: a removed line, numbered in the target.
            let (line, old) = match (ctx["rightFileEnd"]["line"].as_u64(), ctx["leftFileEnd"]["line"].as_u64()) {
                (Some(l), _) => (Some(l), false),
                (None, l) => (l, l.is_some()),
            };
            // Azure keeps no diff hunk with a thread: the lines it points at, read from the PR's head.
            let mut snippet = Vec::new();
            if let (Some(path), Some(line), false) = (&path, line, old) {
                if !files.contains_key(path) {
                    let url = format!("/items?path={}&versionDescriptor.versionType=commit&versionDescriptor.version={sha}&includeContent=true", urlencoding(path));
                    let text = self.get(&url).await.ok().and_then(|v| v["content"].as_str().map(String::from)).unwrap_or_default();
                    files.insert(path.clone(), text.lines().map(String::from).collect());
                }
                let lines = &files[path];
                let end = (line as usize).min(lines.len());
                snippet = lines[end.saturating_sub(3)..end].iter().map(|l| format!(" {l}")).collect();
            }
            let status = t["status"].as_str().unwrap_or("unknown");
            threads.push(Thread {
                id: format!("{number}/{tid}"),
                path,
                line,
                old,
                outdated: false,
                resolved: matches!(status, "fixed" | "wontFix" | "closed" | "byDesign"),
                resolvable: status != "unknown",
                snippet,
                comments,
                review: None,
            });
        }
        threads.sort_by(|a, b| a.comments[0].created_at.cmp(&b.comments[0].created_at));

        let merge_status = p["mergeStatus"].as_str();
        let mergeable = match merge_status {
            Some("succeeded") => Some(true),
            Some("conflicts" | "failure" | "rejectedByPolicy") => Some(false),
            _ => None,
        };
        Ok(PrDetail {
            body: p["description"].as_str().unwrap_or("").into(),
            conflict: merge_status == Some("conflicts"),
            mergeable,
            blocked: blocked.filter(|_| summary.state == "open").map(Into::into),
            checks,
            checks_unread,
            reviewers,
            threads,
            summary,
            base_sha: p["lastMergeTargetCommit"]["commitId"].as_str().unwrap_or("").into(),
            head_sha: sha.into(),
        })
    }

    pub async fn create(&self, head: &str, base: &str, title: &str, body: &str, draft: bool) -> Result<PrSummary> {
        fits(body)?;
        let b = json!({ "sourceRefName": format!("refs/heads/{head}"), "targetRefName": format!("refs/heads/{base}"), "title": title, "description": body, "isDraft": draft });
        let (me, v) = futures_util::try_join!(self.me(), self.send(reqwest::Method::POST, "/pullrequests", b))?;
        Ok(self.summary(&v, &me))
    }

    pub async fn update(&self, number: u64, title: &str, body: &str) -> Result<()> {
        fits(body)?;
        self.send(reqwest::Method::PATCH, &format!("/pullrequests/{number}"), json!({ "title": title, "description": body })).await.map(|_| ())
    }

    pub async fn set_ready(&self, number: u64) -> Result<()> {
        self.send(reqwest::Method::PATCH, &format!("/pullrequests/{number}"), json!({ "isDraft": false })).await.map(|_| ())
    }

    /// Changes the branch pull request `number` merges into (Azure DevOps' "Change target branch").
    pub async fn set_base(&self, number: u64, base: &str) -> Result<()> {
        self.send(reqwest::Method::PATCH, &format!("/pullrequests/{number}"), json!({ "targetRefName": format!("refs/heads/{base}") })).await.map(|_| ())
    }

    /// method: merge | squash | rebase, swapped for one the target branch's policy allows.
    pub async fn merge(&self, number: u64, method: &str, head: Option<&str>) -> Result<()> {
        let p = self.get(&format!("/pullrequests/{number}")).await?;
        if head.is_some_and(|h| p["lastMergeSourceCommit"]["commitId"] != h) {
            return Err(super::merge_moved());
        }
        let policies = format!(
            "{}/{}/{}/_apis/git/policy/configurations?repositoryId={}&refName={}&policyType={MERGE_STRATEGY_POLICY}&api-version=7.1",
            self.api,
            self.repo.org,
            self.repo.project,
            p["repository"]["id"].as_str().unwrap_or(""),
            p["targetRefName"].as_str().unwrap_or("")
        );
        let policies = self.req(reqwest::Method::GET, &policies, None).await.unwrap_or(Value::Null);
        let b = json!({
            "status": "completed",
            "lastMergeSourceCommit": p["lastMergeSourceCommit"],
            "completionOptions": { "mergeStrategy": merge_strategy(method, &policies) },
        });
        self.send(reqwest::Method::PATCH, &format!("/pullrequests/{number}"), b).await?;
        // Azure DevOps completes it in the background: wait until it has (or says why not), so a refresh right after shows it merged.
        for _ in 0..MERGE_WAIT {
            let p = self.get(&format!("/pullrequests/{number}")).await?;
            if p["status"] == "completed" {
                return Ok(());
            }
            if let Some(why @ ("conflicts" | "failure" | "rejectedByPolicy")) = p["mergeStatus"].as_str() {
                let msg = p["mergeFailureMessage"].as_str().unwrap_or(why);
                return Err(Error::Http(format!("Azure DevOps couldn't merge #{number}: {msg}")));
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        // A policy not met yet leaves it active, without a word.
        Err(Error::Refused(msg!("Azure DevOps hasn't merged it yet. Open it there to see what it waits for.")))
    }

    /// Abandons a PR, or reactivates an abandoned one.
    pub async fn set_closed(&self, number: u64, closed: bool) -> Result<()> {
        let status = if closed { "abandoned" } else { "active" };
        self.send(reqwest::Method::PATCH, &format!("/pullrequests/{number}"), json!({ "status": status })).await.map(|_| ())
    }

    /// vote: approve | changes | comment; the text goes in a new comment thread.
    pub async fn review(&self, number: u64, vote: &str, body: &str) -> Result<()> {
        let v = match vote {
            "approve" => 10,
            "changes" => -5,
            _ => 0,
        };
        if v != 0 {
            let me = self.me().await?;
            self.send(reqwest::Method::PUT, &format!("/pullRequests/{number}/reviewers/{me}"), json!({ "id": me, "vote": v })).await?;
        }
        if !body.trim().is_empty() {
            self.comment(number, body).await?;
        }
        Ok(())
    }

    pub async fn comment(&self, number: u64, body: &str) -> Result<()> {
        let b = json!({ "comments": [{ "parentCommentId": 0, "content": body, "commentType": "text" }], "status": "active" });
        self.send(reqwest::Method::POST, &format!("/pullRequests/{number}/threads"), b).await.map(|_| ())
    }

    /// A comment on lines of the diff, in a new thread tied to the push (iteration) the diff was drawn at, so Azure
    /// follows the lines through later pushes.
    pub async fn line_comment(&self, number: u64, at: &LineAnchor, body: &str) -> Result<()> {
        let iterations = self.get(&format!("/pullRequests/{number}/iterations")).await?;
        let pushed = iterations["value"].as_array().into_iter().flatten().filter(|i| i["sourceRefCommit"]["commitId"] == at.head.as_str());
        let iteration = pushed.filter_map(|i| i["id"].as_u64()).max().ok_or_else(|| Error::Invalid(super::MOVED.into()))?;
        // The file's change in that push, against the merge base (iteration 0); 2000 is the most Azure lists at once.
        let changes = self.get(&format!("/pullRequests/{number}/iterations/{iteration}/changes?$top=2000")).await?;
        let path = format!("/{}", at.path);
        let tracking = changes["changeEntries"].as_array().into_iter().flatten().find(|c| c["item"]["path"] == path.as_str()).and_then(|c| c["changeTrackingId"].as_u64());
        self.send(reqwest::Method::POST, &format!("/pullRequests/{number}/threads"), line_thread(at, body, iteration, tracking)).await.map(|_| ())
    }

    /// `thread` is the thread's number, handed out as each comment's `database_id`.
    pub async fn reply(&self, number: u64, thread: u64, body: &str) -> Result<()> {
        let b = json!({ "parentCommentId": 1, "content": body, "commentType": "text" });
        self.send(reqwest::Method::POST, &format!("/pullRequests/{number}/threads/{thread}/comments"), b).await.map(|_| ())
    }

    pub async fn edit_comment(&self, id: &str, body: &str) -> Result<()> {
        let [pr, t, c] = split_id(id)?[..] else { return Err(Error::NotFound(msg!("comment"))) };
        self.send(reqwest::Method::PATCH, &format!("/pullRequests/{pr}/threads/{t}/comments/{c}"), json!({ "content": body })).await.map(|_| ())
    }

    pub async fn set_resolved(&self, thread_id: &str, resolved: bool) -> Result<()> {
        let [pr, t] = split_id(thread_id)?[..] else { return Err(Error::NotFound(msg!("thread"))) };
        let status = if resolved { "fixed" } else { "active" };
        self.send(reqwest::Method::PATCH, &format!("/pullRequests/{pr}/threads/{t}"), json!({ "status": status })).await.map(|_| ())
    }

    pub async fn react(&self, subject_id: &str, content: &str, add: bool) -> Result<()> {
        if content != LIKE {
            return Err(Error::Unsupported(msg!("Azure DevOps only has likes (👍)")));
        }
        let [pr, t, c] = split_id(subject_id)?[..] else { return Err(Error::NotFound(msg!("comment"))) };
        let method = if add { reqwest::Method::POST } else { reqwest::Method::DELETE };
        self.req(method, &self.git_url(&format!("/pullRequests/{pr}/threads/{t}/comments/{c}/likes")), None).await.map(|_| ())
    }
}

/// A new thread on lines of the diff. Its range sits on one side, the end line's: the right (the source) unless
/// that line was removed; a start on the other side is taken at its number on this one. Equal comparing iterations
/// mean the left side is the merge base, as in the diff.
fn line_thread(at: &LineAnchor, body: &str, iteration: u64, tracking: Option<u64>) -> Value {
    let left = at.end.removed();
    let line = |p: super::github::DiffPos| if left { p.old } else { p.new };
    let (start, end) = (json!({ "line": line(at.first()), "offset": 1 }), json!({ "line": line(at.end), "offset": at.end_len + 1 }));
    let mut ctx = json!({ "filePath": format!("/{}", at.path) });
    let side = if left { "left" } else { "right" };
    ctx[format!("{side}FileStart")] = start;
    ctx[format!("{side}FileEnd")] = end;
    let mut pr = json!({ "iterationContext": { "firstComparingIteration": iteration, "secondComparingIteration": iteration } });
    if let Some(id) = tracking {
        pr["changeTrackingId"] = json!(id);
    }
    json!({
        "comments": [{ "parentCommentId": 0, "content": body, "commentType": "text" }],
        "status": "active",
        "threadContext": ctx,
        "pullRequestThreadContext": pr,
    })
}

fn urlencoding(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn read_query(v: &Value) -> HashMap<String, Vec<MergedPr>> {
    let mut out: HashMap<String, Vec<MergedPr>> = HashMap::new();
    let results = v["results"].as_array().into_iter().flatten().filter_map(Value::as_object);
    for (commit, prs) in results.flatten() {
        for pr in prs.as_array().into_iter().flatten().filter(|pr| pr["status"] == "completed") {
            let (Some(id), Some(target), Some(merge_commit)) =
                (pr["pullRequestId"].as_u64(), pr["targetRefName"].as_str(), pr["lastMergeCommit"]["commitId"].as_str())
            else {
                continue;
            };
            let target = target.strip_prefix("refs/heads/").unwrap_or(target).to_string();
            out.entry(commit.clone()).or_default().push(MergedPr { id, target, merge_commit: merge_commit.into() });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_remotes() {
        let want = Some(AzureRepo { org: "rcmn".into(), project: "Mauril".into(), repo: "mauril-expo".into() });
        for u in [
            "git@ssh.dev.azure.com:v3/rcmn/Mauril/mauril-expo",
            "rcmn@vs-ssh.visualstudio.com:v3/rcmn/Mauril/mauril-expo",
            "https://rcmn@dev.azure.com/rcmn/Mauril/_git/mauril-expo",
            "https://dev.azure.com/rcmn/Mauril/_git/mauril-expo/",
            "https://rcmn.visualstudio.com/Mauril/_git/mauril-expo",
            "https://rcmn.visualstudio.com/DefaultCollection/Mauril/_git/mauril-expo",
        ] {
            assert_eq!(parse_remote(u), want, "{u}");
        }
        // The project is left out when the repository has its name.
        let same = Some(AzureRepo { org: "rcmn".into(), project: "Mauril".into(), repo: "Mauril".into() });
        for u in ["https://rcmn@dev.azure.com/rcmn/_git/Mauril", "https://rcmn.visualstudio.com/_git/Mauril", "https://rcmn.visualstudio.com/DefaultCollection/_git/Mauril.git"] {
            assert_eq!(parse_remote(u), same, "{u}");
        }
        // Escaped for its address, plain on screen.
        let spaced = Azure::new(parse_remote("https://dev.azure.com/rcmn/My%20App/_git/web%20site").unwrap(), String::new());
        assert_eq!((spaced.repo_ref().owner.as_str(), spaced.repo_ref().repo.as_str()), ("rcmn/My App", "web site"));
        assert!(spaced.git_url("/x").contains("/My%20App/_apis/git/repositories/web%20site/x"));
        assert_eq!(parse_remote("git@github.com:acme/atlas-api.git"), None);
        assert_eq!(parse_remote("https://github.com/acme/atlas-api"), None);
    }

    #[test]
    fn line_threads_sit_on_one_side() {
        use super::super::github::DiffPos;
        let pos = |kind, old, new| DiffPos { kind, old, new };
        let mut at = LineAnchor { path: "src/app.ts".into(), from: None, head: "h".into(), start: Some(pos('-', 4, 6)), end: pos('+', 5, 8), end_len: 12 };
        let t = line_thread(&at, "Why?", 3, Some(7));
        assert_eq!(t["threadContext"], json!({ "filePath": "/src/app.ts", "rightFileStart": { "line": 6, "offset": 1 }, "rightFileEnd": { "line": 8, "offset": 13 } }));
        assert_eq!(t["pullRequestThreadContext"], json!({ "changeTrackingId": 7, "iterationContext": { "firstComparingIteration": 3, "secondComparingIteration": 3 } }));
        assert_eq!(t["comments"][0]["content"], "Why?");
        at.start = None;
        at.end = pos('-', 5, 8);
        let t = line_thread(&at, "Why?", 3, None);
        assert_eq!(t["threadContext"]["leftFileStart"], json!({ "line": 5, "offset": 1 }));
        assert!(t["threadContext"].get("rightFileEnd").is_none());
        assert!(t["pullRequestThreadContext"].get("changeTrackingId").is_none());
    }

    use super::super::{fake, PrHost};

    fn on(api: &str) -> Azure {
        Azure { api: api.into(), ..Azure::new(AzureRepo { org: "acme".into(), project: "My%20App".into(), repo: "web".into() }, "Bearer t".into()) }
    }

    fn pull(id: u64, extra: Value) -> Value {
        let mut v = json!({ "pullRequestId": id, "title": "T", "status": "active", "sourceRefName": "refs/heads/feat", "targetRefName": "refs/heads/main", "createdBy": { "id": "sofia", "displayName": "Sofia" }, "creationDate": format!("2026-12-{id:02}"), "lastMergeSourceCommit": { "commitId": "h1" } });
        v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        v
    }

    #[tokio::test]
    async fn lists_active_pull_requests_with_votes_and_conflicts() {
        let (api, _) = fake::serve(|line, _| {
            let vote = |id: &str, v: i64| json!({ "id": id, "displayName": id, "vote": v });
            let out = match line {
                "GET /acme/_apis/connectionData" => json!({ "authenticatedUser": { "id": "me" } }),
                l if l.contains("searchCriteria.status=active") => json!({ "value": [
                    pull(1, json!({ "mergeStatus": "succeeded", "reviewers": [vote("me", 0), vote("a", 5)] })),
                    pull(2, json!({ "mergeStatus": "conflicts", "reviewers": [vote("me", 10), vote("a", -5)] })),
                    pull(3, json!({ "mergeStatus": "queued", "isDraft": true, "createdBy": { "id": "me" }, "reviewers": [vote("me", 0)] })),
                ] }),
                _ => json!({ "value": [pull(3, json!({ "isDraft": true })), pull(4, json!({ "status": "abandoned" }))] }),
            };
            (200, out)
        })
        .await;
        let got = on(&api).list().await.unwrap();
        let seen: Vec<(u64, &str, bool)> = got.iter().map(|p| (p.number, p.state.as_str(), p.review_requested)).collect();
        assert_eq!(seen, [(4, "closed", false), (3, "draft", false), (2, "open", false), (1, "open", true)]);
        let hint = |review: &str, conflict| Some(PrHint { review: Some(review.into()), conflict, ..Default::default() });
        assert_eq!((&got[3].hint, &got[2].hint, &got[1].hint), (&hint("approve", Some(false)), &hint("changes", Some(true)), &hint("none", None)));
        assert!(got[1].mine);
    }

    #[tokio::test]
    async fn policies_on_people_are_no_checks() {
        let detail = |policies: Value| async move {
            let (api, _) = fake::serve(move |line, _| {
                (200, match line {
                    "GET /acme/_apis/connectionData" => json!({ "authenticatedUser": { "id": "me" } }),
                    l if l.contains("/_apis/policy/evaluations") => json!({ "value": policies }),
                    l if l.contains("/pullrequests/1?") => pull(1, json!({ "mergeStatus": "succeeded" })),
                    _ => json!({ "value": [] }),
                })
            })
            .await;
            let d = on(&api).detail(1).await.unwrap();
            (d.blocked, d.checks.iter().map(|c| (c.name.clone(), c.status.clone())).collect::<Vec<_>>())
        };
        let policy = |kind: &str, status: &str, blocking: bool| json!({ "status": status, "configuration": { "isBlocking": blocking, "type": { "id": kind, "displayName": "P" }, "settings": {} } });
        let build = policy(BUILD_POLICY, "approved", true);
        let passed = vec![("P".to_string(), "pass".to_string())];
        // Azure calls an unmet one "running": no check runs, it waits for an approval.
        assert_eq!(detail(json!([build, policy(REVIEW_POLICIES[0], "running", true), policy(COMMENT_POLICY, "running", true)])).await, (Some("review".into()), passed.clone()));
        assert_eq!(detail(json!([build, policy(REVIEW_POLICIES[1], "approved", true), policy(COMMENT_POLICY, "running", true)])).await, (Some("threads".into()), passed.clone()));
        assert_eq!(detail(json!([build, policy(REVIEW_POLICIES[0], "running", false)])).await, (None, passed), "optional: it holds nothing back");
    }

    #[tokio::test]
    async fn merges_only_the_commit_that_was_read() {
        let (api, mut rx) = fake::serve(|line, _| (200, if line.contains("/policy/") { json!({ "value": [] }) } else { pull(1, json!({ "status": "completed", "repository": { "id": "r" } })) })).await;
        let az = PrHost::Azure(on(&api));
        assert!(matches!(az.merge(1, "merge", Some("old")).await, Err(Error::Refused(_))));
        assert!(fake::asked(&mut rx).iter().all(|(l, _)| l.starts_with("GET")), "nothing merged");
        az.merge(1, "merge", Some("h1")).await.unwrap();
        let sent = fake::asked(&mut rx).into_iter().find(|(l, _)| l.starts_with("PATCH")).unwrap().1;
        assert_eq!((&sent["status"], &sent["completionOptions"]["mergeStrategy"]), (&json!("completed"), &json!("noFastForward")));
        az.set_ready(1).await.unwrap();
        let (line, body) = fake::asked(&mut rx).pop().unwrap();
        assert_eq!((line.as_str(), body), ("PATCH /acme/My%20App/_apis/git/repositories/web/pullrequests/1?api-version=7.1", json!({ "isDraft": false })));
    }

    #[tokio::test]
    async fn a_merge_azure_holds_back_is_not_called_merged() {
        // A required policy isn't met: the update is taken, and the pull request stays active.
        let (api, _) = fake::serve(|_, _| (200, pull(1, json!({ "mergeStatus": "succeeded", "repository": { "id": "r" } })))).await;
        let e = on(&api).merge(1, "merge", None).await.unwrap_err().to_string();
        assert!(e.starts_with("Azure DevOps hasn't merged it yet."), "{e}");
    }

    #[tokio::test]
    async fn a_description_too_long_is_refused_before_it_is_sent() {
        let (api, mut rx) = fake::serve(|_, _| (200, json!({}))).await;
        let az = on(&api);
        let e = az.update(1, "T", &"é".repeat(4001)).await.unwrap_err().to_string();
        assert!(e.contains("4000 characters at most. This one has 4001."), "{e}");
        assert!(az.create("feat", "main", "T", &"x".repeat(4001), false).await.is_err());
        assert!(fake::asked(&mut rx).is_empty());
        az.update(1, "T", &"é".repeat(4000)).await.unwrap();
    }

    #[test]
    fn picks_an_allowed_merge_strategy() {
        assert_eq!(merge_strategy("merge", &Value::Null), "noFastForward");
        let squash_only = json!({ "value": [{ "isEnabled": true, "settings": { "allowSquash": true } }] });
        assert_eq!(merge_strategy("merge", &squash_only), "squash");
        assert_eq!(merge_strategy("squash", &squash_only), "squash");
        assert_eq!(split_id("7/42/3").unwrap(), vec![7, 42, 3]);
        assert!(split_id("PRRT_x").is_err());
    }

    #[test]
    fn tells_waiting_policies_from_running_builds() {
        let build = |ctx: Value| json!({ "status": "running", "configuration": { "type": { "id": BUILD_POLICY } }, "context": ctx });
        assert_eq!(eval_status(&build(json!({ "buildId": 12 }))), Some("run"));
        assert_eq!(eval_status(&build(json!({ "buildId": 12, "isExpired": true }))), Some("wait"));
        assert_eq!(eval_status(&build(json!({}))), Some("wait"));
        let reviewers = json!({ "status": "running", "configuration": { "type": { "id": "fa6a7e74-0000" } } });
        assert_eq!(eval_status(&reviewers), Some("wait"));
        assert_eq!(eval_status(&json!({ "status": "queued" })), Some("wait"));
        assert_eq!(eval_status(&json!({ "status": "approved" })), Some("pass"));
        assert_eq!(eval_status(&json!({ "status": "notApplicable" })), None);
    }

    #[test]
    fn keeps_statuses_of_the_latest_iteration() {
        let st = |it: Value| json!({ "state": "pending", "iterationId": it, "context": { "genre": "codecoverage", "name": "coverage" } });
        assert_eq!(status_check(&st(json!(3)), Some(3)).unwrap().name, "codecoverage/coverage");
        let coverage = |state: &str| json!({ "state": state, "context": { "genre": "check-mauril-api", "name": "codecoverage" } });
        assert!(status_check(&coverage("pending"), None).is_none());
        assert_eq!(status_check(&coverage("succeeded"), None).unwrap().name, "check-mauril-api/codecoverage");
        assert!(status_check(&st(json!(2)), Some(3)).is_none());
        assert!(status_check(&st(Value::Null), Some(3)).is_some());
        assert!(status_check(&st(json!(2)), None).is_some());
        let bare = json!({ "state": "succeeded", "context": { "name": "lint" } });
        assert_eq!(status_check(&bare, None).unwrap().name, "lint");
    }

    #[test]
    fn reads_completed_pull_requests_only() {
        let v = json!({ "results": [{
            "aaa": [
                { "pullRequestId": 120480, "status": "completed", "targetRefName": "refs/heads/release/9.0.0", "lastMergeCommit": { "commitId": "d98" } },
                { "pullRequestId": 120481, "status": "abandoned", "targetRefName": "refs/heads/main", "lastMergeCommit": { "commitId": "e00" } }
            ],
            "bbb": [{ "pullRequestId": 7, "status": "active", "targetRefName": "refs/heads/main", "lastMergeCommit": { "commitId": "f00" } }]
        }] });
        let got = read_query(&v);
        assert_eq!(got.len(), 1);
        assert_eq!(got["aaa"], vec![MergedPr { id: 120480, target: "release/9.0.0".into(), merge_commit: "d98".into() }]);
    }
}
