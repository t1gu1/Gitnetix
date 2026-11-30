//! Team activity: who works on which branch. For each project on a Team enterprise's list, this Gitnetix tells the
//! enterprise which branches its agents work on now and where you last committed, encrypted with the enterprise key
//! (the back-end README's "Team activity"). The branch map shows what the other members' Gitnetix said ([`activity`]).

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::Notify;

use crate::agents::AgentStatus;
use crate::error::{Error, Result};
use crate::events::Event;
use crate::git::Git;
use crate::vault::DataKey;
use crate::{account, Gitnetix};

/// While an agent works, its row is posted again this often; a row older than `STALE` no longer counts as working,
/// so a member whose Gitnetix quit mid-run stops showing as working.
const HEARTBEAT: Duration = Duration::from_secs(120);
const STALE: u64 = 300;
/// Commits older than this aren't told.
const WEEK: i64 = 7 * 24 * 3600;
/// Branches told per project: those agents work on first, then the latest commits.
const MAX_BRANCHES: usize = 50;

/// A project on an enterprise's list, as `account::sync` found it: the enterprise, its current key, and the
/// repository's key on the list, the same for every member.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Team {
    pub enterprise: String,
    pub epoch: u64,
    pub key: Vec<u8>,
    pub repo: String,
}

/// The signed-in account, and by project id the enterprises whose list has the project. In memory only, like the
/// account key.
struct Teams {
    user: String,
    projects: HashMap<String, Vec<Team>>,
}

static TEAMS: Mutex<Option<Teams>> = Mutex::new(None);
static RUNNING: AtomicBool = AtomicBool::new(false);
/// The lists changed: the task tells every project again.
static WAKE: Notify = Notify::const_new();
/// Posting failed and the log said so: once per outage, not once per try.
static SAID: AtomicBool = AtomicBool::new(false);
/// Enterprises that refused a post (no Team any more, a new key, the project off their list): skipped until the next
/// sync, which brings their lists and keys again.
static REFUSED: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// One branch, as a member's Gitnetix tells it.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Branch {
    pub name: String,
    /// The agent working on it now, by its label; none while no agent works on it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// When its person last committed on it, Unix seconds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit_at: Option<i64>,
}

/// From each account sync: the account, and by project id the enterprises whose list has it. Starts the task that keeps
/// them told, or has it tell every project again when the lists changed.
pub(crate) fn set(k: &Gitnetix, user: &str, projects: HashMap<String, Vec<Team>>) {
    REFUSED.lock().unwrap().clear();
    let same = {
        let mut t = TEAMS.lock().unwrap();
        let same = t.as_ref().is_some_and(|t| t.user == user && t.projects == projects);
        let any = !projects.is_empty();
        *t = Some(Teams { user: user.into(), projects });
        if !any {
            return;
        }
        same
    };
    if !same {
        WAKE.notify_one();
    }
    start(k);
}

/// Signed out: nothing more is told or read, and the task ends.
pub(crate) fn forget() {
    *TEAMS.lock().unwrap() = None;
}

fn slot(enterprise: &str, repo: &str, user: &str) -> String {
    format!("{enterprise}/activity/{repo}/{user}")
}

/// What you work on in a project, as the team sees it: the branches its agents (`(branch, label)`) work on now and your
/// latest commit on each branch, from the last week. Only branches origin has: one never pushed stays your business.
/// `refs` is `git for-each-ref` of the branches and origin's, as [`REFS`] formats them.
fn report(refs: &str, me: &str, agents: &[(String, String)], now: i64) -> Vec<Branch> {
    let (mut on_origin, mut tips) = (HashSet::new(), Vec::new());
    for line in refs.lines() {
        let mut f = line.split('\0');
        let (Some(name), Some(email), Some(at)) = (f.next(), f.next(), f.next()) else { continue };
        if let Some(b) = name.strip_prefix("refs/remotes/origin/") {
            on_origin.insert(b);
        } else if let Some(b) = name.strip_prefix("refs/heads/") {
            tips.push((b, email.trim_matches(|c| c == '<' || c == '>'), at.parse::<i64>().unwrap_or(0)));
        }
    }
    let mut out: Vec<Branch> = tips
        .into_iter()
        .filter(|(b, email, at)| on_origin.contains(b) && !me.is_empty() && email.eq_ignore_ascii_case(me) && now - at < WEEK)
        .map(|(b, _, at)| Branch { name: b.into(), commit_at: Some(at), agent: None })
        .collect();
    for (b, label) in agents.iter().filter(|(b, _)| on_origin.contains(b.as_str())) {
        match out.iter_mut().find(|x| x.name == *b) {
            Some(x) => x.agent = Some(label.clone()),
            None => out.push(Branch { name: b.clone(), agent: Some(label.clone()), commit_at: None }),
        }
    }
    out.sort_by_key(|b| (b.agent.is_none(), std::cmp::Reverse(b.commit_at)));
    out.truncate(MAX_BRANCHES);
    out
}

const REFS: &[&str] = &["for-each-ref", "--format=%(refname)%00%(authoremail)%00%(authordate:unix)", "refs/heads", "refs/remotes/origin"];

/// The project's branches and origin's, and the email your commits carry there: the profile's, else Git's.
async fn read_refs(k: &Gitnetix, pid: &str) -> Option<(String, String)> {
    let p = k.store.project(pid).ok()?;
    let git = Git::new(&p.path);
    let refs = git.run(REFS).await.ok()?;
    let mut me = k.store.read(|c| c.profiles.first().map(|g| g.email.clone())).unwrap_or_default();
    if me.is_empty() {
        me = git.run(&["config", "user.email"]).await.map(|s| s.trim().to_string()).unwrap_or_default();
    }
    Some((refs, me))
}

/// Tells each enterprise in `teams` what you work on in the project, but those in [`REFUSED`].
async fn post(user: &str, teams: &[Team], branches: &[Branch]) {
    let plain = json!({ "branches": branches }).to_string();
    for t in teams {
        if REFUSED.lock().unwrap().contains(&t.enterprise) {
            continue;
        }
        let data = DataKey::derive(&t.key).seal(&slot(&t.enterprise, &t.repo, user), plain.as_bytes());
        match account::api(Method::PUT, &format!("/v1/enterprises/{}/activity/{}", t.enterprise, t.repo), Some(json!({ "data": data, "epoch": t.epoch }))).await {
            Ok(_) => SAID.store(false, Ordering::Relaxed),
            Err(Error::Upgrade(_) | Error::NotFound(_) | Error::Conflict { .. }) => REFUSED.lock().unwrap().push(t.enterprise.clone()),
            // Offline: the next change or heartbeat tries again.
            Err(e) if !SAID.swap(true, Ordering::Relaxed) => crate::log::info(format!("Team activity: {e}")),
            Err(_) => {}
        }
    }
}

/// Keeps the team told while this computer has projects on a Team enterprise's list: when an agent starts or stops,
/// when a project's branches move, and every [`HEARTBEAT`] while an agent works. Reads git only when branches moved.
fn start(k: &Gitnetix) {
    let Some(k) = k.me.upgrade() else { return };
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    tokio::spawn(async move {
        let mut rx = k.subscribe();
        let mut tick = tokio::time::interval(Duration::from_secs(15));
        // What changed since the last tick: every project (at start, new lists, missed events), the agents, branches.
        let (mut all, mut agents_moved, mut moved) = (true, true, HashSet::<String>::new());
        let mut refs: HashMap<String, (String, String)> = HashMap::new();
        let mut told: HashMap<String, (Vec<Branch>, Instant)> = HashMap::new();
        loop {
            tokio::select! {
                ev = rx.recv() => match ev {
                    Ok(Event::AgentStatus { .. }) => agents_moved = true,
                    Ok(Event::ProjectChanged { project_id }) => {
                        moved.insert(project_id);
                    }
                    Err(RecvError::Lagged(_)) => all = true,
                    Err(RecvError::Closed) => break,
                    Ok(_) => {}
                },
                _ = WAKE.notified() => {
                    all = true;
                    told.clear();
                }
                _ = tick.tick() => {
                    let Some((user, projects)) = TEAMS.lock().unwrap().as_ref().map(|t| (t.user.clone(), t.projects.clone())) else { break };
                    let mut sessions = None;
                    for (pid, teams) in &projects {
                        let refs_moved = all || moved.remove(pid) || !refs.contains_key(pid);
                        let due = told.get(pid).is_some_and(|(b, at)| b.iter().any(|x| x.agent.is_some()) && at.elapsed() >= HEARTBEAT);
                        if !(refs_moved || agents_moved || due) {
                            continue;
                        }
                        // Unreadable (a folder gone) counts as no branches until they move: not read again every tick.
                        if refs_moved {
                            refs.insert(pid.clone(), read_refs(&k, pid).await.unwrap_or_default());
                        }
                        let Some((text, me)) = refs.get(pid) else { continue };
                        let agents: Vec<(String, String)> = sessions.get_or_insert_with(|| k.agents.list()).iter().filter(|s| s.project_id == *pid && s.status == AgentStatus::Running).map(|s| (s.branch.clone(), s.agent_label.clone())).collect();
                        let branches = report(text, me, &agents, chrono::Utc::now().timestamp());
                        let same = told.get(pid).is_some_and(|(b, _)| *b == branches);
                        // Nothing new, or nothing ever to say since this Gitnetix started.
                        if (same && !due) || (branches.is_empty() && !told.contains_key(pid)) {
                            continue;
                        }
                        post(&user, teams, &branches).await;
                        told.insert(pid.clone(), (branches, Instant::now()));
                    }
                    (all, agents_moved) = (false, false);
                    moved.retain(|p| projects.contains_key(p));
                }
            }
        }
        RUNNING.store(false, Ordering::SeqCst);
    });
}

/// A teammate on one branch: who, what their agent does there now, and when they last committed on it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Mate {
    pub branch: String,
    pub user_id: String,
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
    pub agent: Option<String>,
    pub commit_at: Option<String>,
}

/// One server row opened: its person and what it says, unless it's this account's own, or can't be opened.
fn opened(t: &Team, user: &str, r: &Value) -> Option<(Value, Vec<Branch>, u64)> {
    let uid = r["userId"].as_str()?;
    if uid == user || r["epoch"].as_u64() != Some(t.epoch) {
        return None;
    }
    let plain = DataKey::derive(&t.key).open(&slot(&t.enterprise, &t.repo, uid), r["data"].as_str()?).ok()?;
    let v: Value = serde_json::from_slice(&plain).ok()?;
    Some((r.clone(), serde_json::from_value(v["branches"].clone()).ok()?, r["age"].as_u64().unwrap_or(u64::MAX)))
}

/// One row per teammate and branch, from every install's row: an agent at work from a row newer than [`STALE`], the
/// latest commit from any.
fn merge(rows: Vec<(Value, Vec<Branch>, u64)>) -> Vec<Mate> {
    let mut out: Vec<Mate> = Vec::new();
    let mut at: HashMap<(String, String), i64> = HashMap::new();
    for (r, branches, age) in rows {
        let uid = r["userId"].as_str().unwrap_or_default().to_string();
        for b in branches {
            let agent = b.agent.filter(|_| age <= STALE);
            if agent.is_none() && b.commit_at.is_none() {
                continue;
            }
            let i = match out.iter().position(|m| m.user_id == uid && m.branch == b.name) {
                Some(i) => i,
                None => {
                    out.push(Mate {
                        branch: b.name.clone(),
                        user_id: uid.clone(),
                        login: r["login"].as_str().unwrap_or_default().into(),
                        name: r["name"].as_str().map(String::from),
                        avatar_url: r["avatarUrl"].as_str().map(String::from),
                        agent: None,
                        commit_at: None,
                    });
                    out.len() - 1
                }
            };
            let m = &mut out[i];
            m.agent = m.agent.take().or(agent);
            let latest = at.entry((uid.clone(), b.name.clone())).or_insert(i64::MIN);
            if let Some(c) = b.commit_at.filter(|c| c > latest) {
                *latest = c;
                m.commit_at = chrono::DateTime::from_timestamp(c, 0).map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, true));
            }
        }
    }
    out
}

/// What the other members' Gitnetix said about a project's branches. Empty off any Team enterprise's list.
pub async fn activity(pid: &str) -> Result<Value> {
    let Some((user, teams)) = TEAMS.lock().unwrap().as_ref().map(|t| (t.user.clone(), t.projects.get(pid).cloned().unwrap_or_default())) else { return Ok(json!([])) };
    let mut rows = Vec::new();
    for t in &teams {
        let list = account::api(Method::GET, &format!("/v1/enterprises/{}/activity/{}", t.enterprise, t.repo), None).await?;
        rows.extend(list.as_array().into_iter().flatten().filter_map(|r| opened(t, &user, r)));
    }
    Ok(serde_json::to_value(merge(rows))?)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000;

    fn refs(lines: &[(&str, &str, i64)]) -> String {
        lines.iter().map(|(r, e, t)| format!("{r}\0<{e}>\0{t}\n")).collect()
    }

    #[test]
    fn tells_agents_at_work_and_your_latest_commits_on_branches_origin_has() {
        let text = refs(&[
            ("refs/heads/main", "ann@acme.com", NOW - 3600),
            ("refs/heads/feat/old", "Ann@Acme.com", NOW - WEEK - 1),
            ("refs/heads/feat/bobs", "bob@acme.com", NOW - 60),
            ("refs/heads/feat/never-pushed", "ann@acme.com", NOW - 60),
            ("refs/heads/fix/agent", "bob@acme.com", NOW - 7200),
            ("refs/heads/feat/agent-only-here", "ann@acme.com", NOW),
            ("refs/remotes/origin/HEAD", "ann@acme.com", NOW - 3600),
            ("refs/remotes/origin/main", "ann@acme.com", NOW - 3600),
            ("refs/remotes/origin/feat/old", "ann@acme.com", NOW - WEEK - 1),
            ("refs/remotes/origin/feat/bobs", "bob@acme.com", NOW - 60),
            ("refs/remotes/origin/fix/agent", "bob@acme.com", NOW - 7200),
        ]);
        let agents = [("fix/agent".to_string(), "Claude Code CLI · Opus".to_string()), ("feat/agent-only-here".to_string(), "Codex CLI".to_string())];
        let r = report(&text, "ann@acme.com", &agents, NOW);
        // The agent's branch first; Bob's tip, an old commit and branches origin lacks stay out.
        assert_eq!(
            r,
            vec![
                Branch { name: "fix/agent".into(), agent: Some("Claude Code CLI · Opus".into()), commit_at: None },
                Branch { name: "main".into(), agent: None, commit_at: Some(NOW - 3600) },
            ]
        );
        assert!(report(&text, "", &[], NOW).is_empty(), "no email, no commits of yours");
    }

    #[test]
    fn rows_open_only_in_their_place_and_merge_per_teammate_and_branch() {
        let t = Team { enterprise: "e1".into(), epoch: 2, key: vec![7; 32], repo: "repoKey".into() };
        let row = |uid: &str, branches: Value, age: u64, slot_uid: &str| {
            let data = DataKey::derive(&t.key).seal(&slot("e1", "repoKey", slot_uid), json!({ "branches": branches }).to_string().as_bytes());
            json!({ "userId": uid, "login": format!("{uid}-login"), "name": "Bob Stone", "avatarUrl": null, "data": data, "epoch": 2, "age": age })
        };
        // A server passing Bob's row off as Cy's: it no longer opens.
        assert!(opened(&t, "me", &row("cy", json!([]), 0, "bob")).is_none());
        // This account's own rows, and rows of another epoch, aren't read.
        assert!(opened(&t, "me", &row("me", json!([]), 0, "me")).is_none());
        let mut old = row("bob", json!([]), 0, "bob");
        old["epoch"] = json!(1);
        assert!(opened(&t, "me", &old).is_none());

        let laptop = row("bob", json!([{ "name": "feat/x", "agent": "Claude Code CLI · Opus", "commitAt": NOW - 600 }, { "name": "main", "agent": "Codex CLI" }]), STALE + 1, "bob");
        let desktop = row("bob", json!([{ "name": "feat/x", "commitAt": NOW - 60 }]), 10, "bob");
        let rows: Vec<_> = [laptop, desktop].iter().filter_map(|r| opened(&t, "me", r)).collect();
        let m = merge(rows);
        assert_eq!(m.len(), 1, "main had only an agent, from a row too old to still be working: {m:?}");
        assert_eq!(m[0].branch, "feat/x");
        assert_eq!(m[0].login, "bob-login");
        assert_eq!(m[0].agent, None, "the laptop's agent row is stale");
        assert_eq!(m[0].commit_at, chrono::DateTime::from_timestamp(NOW - 60, 0).map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)));

        let fresh = opened(&t, "me", &row("bob", json!([{ "name": "main", "agent": "Codex CLI" }]), 30, "bob")).unwrap();
        assert_eq!(merge(vec![fresh])[0].agent.as_deref(), Some("Codex CLI"));
    }
}
