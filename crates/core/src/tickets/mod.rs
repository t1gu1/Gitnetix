//! Tickets from Jira, Trello, Asana, Linear and GitHub Issues, normalised to one shape.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use chrono::{DateTime, Duration, SecondsFormat, Utc};
use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{Error, Result};
use crate::msg;
use crate::net::client as http;
use crate::providers::github::GitHub;
use crate::store::{AsanaConf, Connection, JiraConf, LinearConf, TrelloConf};

pub mod jira_auth;
pub mod oauth;

/// The product name of a ticket `source` id, for messages: "jira" is Jira. Like the UI's TRACKERS.
pub fn name(source: &str) -> &str {
    match source {
        "jira" => "Jira",
        "trello" => "Trello",
        "asana" => "Asana",
        "linear" => "Linear",
        "github" => "GitHub",
        other => other,
    }
}

/// A connection whose tickets could not be read, by the id [`Ticket::conn`] gives it, and why.
#[derive(Debug, Clone, Serialize)]
pub struct Down {
    pub conn: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ticket {
    /// Jira key, `#` and a Trello card's short link (the id in its URL), `AS-` and an Asana task gid, Linear identifier (`ENG-123`), `#` and a GitHub issue number.
    pub key: String,
    /// The key a Trello card had before short links (`#idShort`, which repeats across boards), to move saved links from.
    #[serde(skip)]
    pub old_key: Option<String>,
    /// The tracker's own id, for changing it: Jira key, Trello card id, Asana task gid, Linear issue id, GitHub issue number.
    #[serde(default)]
    pub id: String,
    /// Id of the connection it comes from; `owner/repo` for a GitHub issue.
    #[serde(default)]
    pub conn: String,
    /// jira | trello | asana | linear | github
    pub source: String,
    pub title: String,
    /// Story, Bug, Task, Card…
    pub kind: String,
    /// todo | progress | review | ready | done
    pub status: String,
    pub status_label: String,
    pub assignee: String,
    /// The assignee's picture as set in the tracker, when they set one: shown before their Gravatar or initials.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub assignee_avatar: String,
    pub mine: bool,
    pub description: String,
    /// Jira's description as Atlassian Document Format, to show it formatted as in Jira.
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub doc: Value,
    pub criteria: Vec<Criterion>,
    pub comments: u32,
    /// When someone other than the user last commented, in UTC (`2026-12-01T09:00:00.000Z`), for news. None when nobody
    /// else has among the comments read, or the tracker's list doesn't say (Asana).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub others_comment_at: Option<String>,
    /// The user created it: its arrival in the list is not news. Trello's lists don't say.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub by_me: bool,
    pub url: String,
    pub where_label: String,
    /// The Jira project, Trello board, Asana project or GitHub repository it comes from, for switching between them.
    pub place: String,
    /// Jira, Linear and GitHub labels.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub labels: Vec<String>,
    /// Linear label colors ("#eb5757"), by label name.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub label_colors: BTreeMap<String, String>,
    /// Jira fix versions, as named there ("2.4.0", "v2.4.0"), or the GitHub milestone, to guess the release from.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fix_versions: Vec<String>,
    /// Priority name ("High"): Jira's or Linear's, Asana's Priority field, a GitHub board's Priority field, or a Trello or GitHub label naming one.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub priority: String,
    /// Jira time tracking as Jira writes it ("3h", "1d 2h"): time left and the original estimate.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub time_remaining: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub time_estimate: String,
    /// Jira parent (epic or story) key, title and page.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub parent_key: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub parent_title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub parent_url: String,
    /// The Jira sprint (the active one, else one to come) or Linear cycle it is in.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub sprint: String,
    /// Linear project name and page.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub project_name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub project_url: String,
}

/// A status a ticket can move to: a Jira transition, Trello list, Asana section or Linear workflow state.
#[derive(Debug, Clone, Serialize)]
pub struct StatusOption {
    pub id: String,
    pub name: String,
    pub status: &'static str,
}

/// What a ticket's priority, type and labels can be set to; a list stays empty when the tracker doesn't let it change.
/// `sprint`, `parent` and `estimate`: whether its sprint or cycle, parent and original estimate can change.
#[derive(Debug, Default, Serialize)]
pub struct FieldOptions {
    pub priorities: Vec<FieldOption>,
    pub types: Vec<FieldOption>,
    pub labels: Vec<FieldOption>,
    pub sprint: bool,
    pub parent: bool,
    pub estimate: bool,
}

/// A sprint, cycle or parent issue a ticket can go in or under. `key`: the parent's key; `note`: "Active", or when one to come starts.
#[derive(Debug, Serialize, PartialEq)]
pub struct Choice {
    pub id: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub key: String,
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub note: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FieldOption {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub color: String,
    /// The Linear label group it is in: one label per group.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub group: String,
}

/// A change to a ticket, by `FieldOptions` ids; None leaves that field as it is. `labels` replaces every label.
#[derive(Debug, Default, Deserialize)]
pub struct FieldEdit {
    pub priority: Option<String>,
    pub kind: Option<String>,
    pub labels: Option<Vec<String>>,
    /// A `Choice` id from the sprints or cycles; "" takes the ticket out of its sprint or cycle.
    pub sprint: Option<String>,
    /// A `Choice` id from the parents; "" removes the parent.
    pub parent: Option<String>,
    /// Jira original estimate as Jira writes it ("2d 4h").
    pub estimate: Option<String>,
}

/// A comment on a ticket and, for a thread's first comment, the replies under it, oldest first.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TicketComment {
    pub id: String,
    pub author: String,
    /// Markdown; plain text from Asana, and Jira's `doc` flattened.
    pub body: String,
    /// Jira's comment as Atlassian Document Format.
    #[serde(skip_serializing_if = "Value::is_null")]
    pub doc: Value,
    pub created_at: String,
    pub replies: Vec<TicketComment>,
    /// Emoji reactions, in the order they were first left.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub reactions: Vec<CommentReaction>,
}

/// An emoji reaction on a comment. `key` is the tracker's name for it (Linear's "+1", GitHub's THUMBS_UP, Trello's
/// shortName), what [`linear_react`] and the others take back; `emoji` the character, when the tracker gives it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommentReaction {
    pub key: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub emoji: String,
    pub count: u64,
    /// The user left one.
    pub mine: bool,
    /// Who left one, by name, when the tracker says; the user first when `mine`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub people: Vec<String>,
}

/// Reactions grouped by `key`, in the order each was first left, from (key, emoji, person, is it the user).
fn grouped<'a>(each: impl IntoIterator<Item = (&'a str, &'a str, &'a str, bool)>) -> Vec<CommentReaction> {
    let mut out: Vec<CommentReaction> = Vec::new();
    for (key, emoji, who, mine) in each {
        if key.is_empty() {
            continue;
        }
        let i = out.iter().position(|r| r.key == key).unwrap_or_else(|| {
            out.push(CommentReaction { key: key.into(), emoji: emoji.into(), count: 0, mine: false, people: Vec::new() });
            out.len() - 1
        });
        let r = &mut out[i];
        r.count += 1;
        r.mine |= mine;
        match (who.is_empty(), mine) {
            (true, _) => {}
            // The page names the user "You", first.
            (false, true) => r.people.insert(0, who.into()),
            (false, false) => r.people.push(who.into()),
        }
    }
    out
}

/// When a ticket was opened and by whom, and since when it has had its status; None or empty when the tracker doesn't say.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TicketActivity {
    pub created_at: Option<DateTime<Utc>>,
    pub created_by: String,
    pub status_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Criterion {
    pub text: String,
    pub done: bool,
}

async fn check(res: reqwest::Response, who: &str) -> Result<Value> {
    let status = res.status();
    let text = res.text().await.unwrap_or_default();
    parse(status, &text, who)
}

/// Checks an answer whose body doesn't matter: a delete or a post may send none.
async fn done(res: reqwest::Response, who: &str) -> Result<()> {
    let status = res.status();
    if status.is_success() {
        return Ok(());
    }
    parse(status, &res.text().await.unwrap_or_default(), who).map(|_| ())
}

fn parse(status: reqwest::StatusCode, text: &str, who: &str) -> Result<Value> {
    let v: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    if !status.is_success() {
        let text = text.trim();
        let msg = v["errorMessages"][0]
            .as_str()
            .or(v["message"].as_str())
            .or(v["errors"][0]["message"].as_str())
            .map(String::from)
            // Jira names the fields it refuses: {"errorMessages": [], "errors": {"summary": "You must specify a summary."}}.
            .or_else(|| Some(crate::providers::error_words(&v["errors"])).filter(|w| !w.is_empty()))
            // Jira answers a bad token with plain text, not JSON. An HTML page, such as a proxy's 504, says no more than the status.
            .or_else(|| (!text.is_empty() && !text.starts_with('<')).then(|| text.chars().take(200).collect()));
        return Err(Error::Http(match msg {
            Some(m) => format!("{who} {status}: {m}"),
            None if status.is_server_error() => format!("{who} {status}: the problem is on {who}'s side, try again in a few minutes"),
            None => format!("{who} {status}"),
        }));
    }
    // An HTML page (wrong site URL) would otherwise read as "no tickets".
    if v.is_null() {
        return Err(Error::Http(format!("{who}: unexpected response, check the site URL")));
    }
    Ok(v)
}

/// Status from a status / column / section name, in one of the app's languages. `category` is Jira's
/// status category; boards with free-form columns pass "" and fall back to
/// the name alone.
fn status_from_name(name: &str, category: &str) -> &'static str {
    // The tracker counts it as done, whatever the team calls it ("Merged", "Reviewed").
    if category == "done" {
        return "done";
    }
    let n = name.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| n.contains(w));
    // Latin words from their first letter: "Emergency" has no merge in it, nor "Already" anything ready.
    let words = || n.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty());
    let word = |starts: &[&str]| words().any(|w| starts.iter().any(|s| w.starts_with(s)));
    let first = |starts: &[&str]| words().next().is_some_and(|w| starts.iter().any(|s| w.starts_with(s)));
    let started = category == "indeterminate";
    if has(&["review", "révision", "revision", "revue", "relecture", "prüfung", "revisión", "レビュー", "评审", "审核", "审查"]) {
        "review"
    // Not "To be merged" nor "Prêt à être fusionné".
    } else if first(&["merged", "fusionné", "fusionad", "gemergt", "gemerged"]) || has(&["マージ済", "已合并"]) {
        if started { "progress" } else { "done" }
    } else if word(&["merg", "fusion", "gemerg"]) || has(&["マージ", "合并"]) {
        "ready"
    } else if word(&["ready", "prêt", "bereit"]) || has(&["listo para", "lista para", "就绪", "準備完了"]) {
        // "Ready" alone, as on GitHub's boards, or "Ready for dev" is ready to be picked up; ready for the rest, to go out.
        let alone = ["ready", "prêt", "bereit", "就绪", "已就绪", "准备就绪", "準備完了"].contains(&n.trim_matches(|c: char| !c.is_alphanumeric()));
        let pick = word(&["dev", "cod", "work", "start", "pick", "sprint", "plan", "estimat", "refine", "groom", "design", "implement", "dév", "démarr", "commenc", "entwickl", "umsetz", "desarroll", "empez", "comenz", "inici"])
            || has(&["not ready", "pas prêt", "nicht bereit", "開発", "着手", "开发"]);
        match (alone || pick, started) {
            (false, _) => "ready",
            (true, true) => "progress",
            (true, false) => "todo",
        }
    } else if started {
        "progress"
    // "未完了" and "未完成", not done yet, hold the words for done.
    } else if n.contains("未完") {
        "todo"
    // "Fait" and "Erledigt", never "À faire" nor "Zu erledigen"; Jira's Spanish "Listo" is done.
    } else if has(&["done", "termin", "fait", "complét", "fertig", "erledigt", "abgeschlossen", "hecho", "listo", "completad", "finaliz", "完了", "完成"]) {
        "done"
    } else if has(&["progress", "doing", "en cours", "développ", "in arbeit", "in bearbeitung", "entwicklung", "en curso", "progreso", "en proceso", "desarroll", "進行中", "作業中", "対応中", "処理中", "開発中", "进行中", "处理中", "开发中"]) {
        "progress"
    } else {
        "todo"
    }
}

/// Whether a card or task of a whole board is one of the user's: assigned to them, or to nobody yet. `me` is their id
/// there; empty when it could not be read, which leaves them every one.
fn takes(people: &[&str], me: &str) -> bool {
    me.is_empty() || people.is_empty() || people.contains(&me)
}

/// `v` with the user first among the people at `path`: a ticket shows one of them, and theirs must not read as someone else's.
fn user_first(mut v: Value, path: &str, id: &str, me: &str) -> Value {
    if let Some(people) = v.pointer_mut(path).and_then(Value::as_array_mut) {
        people.sort_by_key(|p| me.is_empty() || p[id] != me);
    }
    v
}

/// Whether a done ticket's status or resolution says it was dropped, not done ("Annulé", "Won't Do", "Duplicate").
fn dropped(status: &str, resolution: &str) -> bool {
    let words = [
        "annul", "cancel", "abandon", "rejet", "reject", "won't", "wont", "will not", "ne sera pas", "doublon", "duplicate", "obsol", // English, French
        "abgebrochen", "verworfen", "abgelehnt", "wird nicht", "duplikat", "descartad", "rechazad", "no se hará", "duplicad", // German, Spanish
        "キャンセル", "却下", "中止", "対応しない", "重複", "取消", "不予", "拒绝", "重复", "放弃", // Japanese, Chinese
    ];
    [status, resolution].iter().any(|s| {
        let s = s.to_lowercase();
        words.iter().any(|w| s.contains(w))
    })
}

/// The stage a status change moves a ticket to: `status_from_name`'s, or waiting for a status that says the work is
/// on hold ("En attente", "Bloqué", "Blocked").
fn stage_of(name: &str, category: &str) -> &'static str {
    let n = name.to_lowercase();
    // Not "Pendiente", which Spanish boards use for what is to do.
    let words = ["attente", "waiting", "pending", "hold", "bloqu", "blocked", "pause", "suspen", "parked", "warte", "blockiert", "pausiert", "zurückgestellt", "espera", "en pausa", "保留", "待ち", "ブロック", "等待", "阻塞", "挂起", "暂停", "搁置"];
    if category != "done" && words.iter().any(|w| n.contains(w)) {
        "waiting"
    } else {
        status_from_name(name, category)
    }
}

/// How urgent a priority name is, 0 the most and 4 the least; 5 without one, to list those last. Reads Jira
/// (Highest…Lowest, Blocker…Trivial), Linear (Urgent…Low), P0–P4 and the names of the app's languages; a name it
/// doesn't know counts as medium.
pub fn priority_rank(name: &str) -> u8 {
    let n = name.trim().to_lowercase();
    if n.is_empty() {
        return 5;
    }
    if let Some(p) = n.split(|c: char| !c.is_alphanumeric()).find_map(|w| w.strip_prefix('p')?.parse::<u8>().ok()) {
        return p.min(4);
    }
    let has = |words: &[&str]| words.iter().any(|w| n.contains(w));
    if has(&["urgent", "blocker", "critical", "highest", "critique", "bloquant", "très haute", "très élevée", "dringend", "kritisch", "höchste", "sehr hoch", "crítica", "más alta", "muy alta", "最高", "緊急", "紧急"]) {
        0
    } else if has(&["lowest", "trivial", "très basse", "très faible", "niedrigste", "sehr niedrig", "más baja", "muy baja", "最低"]) {
        4
    } else if has(&["high", "major", "haute", "élevée", "hoch", "alta", "高"]) {
        1
    } else if has(&["low", "minor", "basse", "faible", "mineur", "niedrig", "baja", "低"]) {
        3
    } else {
        2
    }
}

/// The most urgent of the labels that name a priority ("P1", "priority: high", "Urgent"), for trackers without a priority field.
fn priority_label<'a>(labels: impl IntoIterator<Item = &'a str>) -> String {
    const NAMES: &[&str] = &[
        "urgent", "critical", "blocker", "highest", "high", "medium", "normal", "low", "lowest", "haute", "moyenne", "basse", "dringend", "hoch", "mittel", "niedrig", "urgente", "alta", "media", "baja", "緊急", "紧急", "最高", "高", "中", "低",
        "最低",
    ];
    let names = |l: &str| {
        let n = l.trim().to_lowercase();
        // "Priorität: hoch", "Prioridad alta", "優先度: 高", "优先级：高"
        ["priorit", "priorid", "優先", "优先"].iter().any(|w| n.contains(w)) || NAMES.contains(&n.as_str()) || n.split(|c: char| !c.is_alphanumeric()).any(|w| w.len() == 2 && w.starts_with('p') && w[1..].parse::<u8>().is_ok())
    };
    labels.into_iter().filter(|l| names(l)).min_by_key(|l| priority_rank(l)).unwrap_or("").into()
}

// ---------- Jira ----------

/// Flatten Atlassian Document Format into text, pulling task items out as
/// acceptance criteria.
fn adf_text(node: &Value, out: &mut String, criteria: &mut Vec<Criterion>) {
    match node["type"].as_str() {
        Some("text") => out.push_str(node["text"].as_str().unwrap_or("")),
        Some("hardBreak") => out.push('\n'),
        Some("taskItem") => {
            let mut t = String::new();
            for c in node["content"].as_array().into_iter().flatten() {
                adf_text(c, &mut t, criteria);
            }
            criteria.push(Criterion { text: t.trim().into(), done: node["attrs"]["state"] == "DONE" });
        }
        _ => {
            for c in node["content"].as_array().into_iter().flatten() {
                adf_text(c, out, criteria);
            }
            if matches!(node["type"].as_str(), Some("paragraph" | "heading" | "listItem")) {
                out.push('\n');
            }
        }
    }
}

/// A Jira REST call: through api.atlassian.com with an OAuth token or a
/// scoped API token, or straight to the site with a classic API token.
fn jira_req(conf: &JiraConf, token: &str, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
    let gateway = |id: &str| format!("https://api.atlassian.com/ex/jira/{id}{path}");
    match (&conf.cloud_id, &conf.api_cloud_id) {
        (Some(id), _) => http().request(method, gateway(id)).bearer_auth(token),
        (None, Some(id)) => http().request(method, gateway(id)).basic_auth(&conf.email, Some(token)),
        (None, None) => http().request(method, format!("{}{path}", conf.base_url.trim_end_matches('/'))).basic_auth(&conf.email, Some(token)),
    }
}

/// `jira_me` for a new connection, picking the API token's route: the site
/// for a classic token, else api.atlassian.com, the only one a scoped token works on.
pub async fn jira_connect(conf: &mut JiraConf, token: &str) -> Result<Value> {
    conf.api_cloud_id = None;
    let site = jira_me(conf, token).await;
    if site.is_ok() || conf.cloud_id.is_some() {
        return site;
    }
    let tenant = http().get(format!("{}/_edge/tenant_info", conf.base_url.trim_end_matches('/'))).send().await;
    let Some(id) = (match tenant {
        Ok(res) => check(res, "Jira").await.ok().and_then(|v| v["cloudId"].as_str().map(String::from)),
        Err(_) => None,
    }) else {
        return site;
    };
    conf.api_cloud_id = Some(id);
    jira_me(conf, token).await
}

/// The signed-in Jira user. Checked first: with a bad token, search falls
/// back to anonymous and answers 200 with no issues.
pub async fn jira_me(conf: &JiraConf, token: &str) -> Result<Value> {
    let res = jira_req(conf, token, reqwest::Method::GET, "/rest/api/3/myself").send().await?;
    if res.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(Error::Http(if conf.cloud_id.is_some() {
            "Jira session expired or was revoked. Sign in with Atlassian again".into()
        } else {
            "Jira rejected the email and API token. Check the account email and that the token hasn't expired; a scoped token needs the read:jira-user and read:jira-work scopes, and write:jira-work to change a status".into()
        }));
    }
    check(res, "Jira").await
}

/// Most tickets fetched per Jira connection, so a broad JQL can't page on for ever.
const JIRA_CAP: usize = 1000;

/// `mine` adds `assignee = currentUser()`, so the cap can't hide the user's own tickets;
/// `sprint` keeps only tickets in an open sprint.
const JIRA_FIELDS: [&str; 13] = ["summary", "status", "issuetype", "assignee", "creator", "description", "comment", "project", "fixVersions", "priority", "timetracking", "parent", "labels"];

pub async fn jira(conf: &JiraConf, token: &str, mine: bool, sprint: bool) -> Result<Vec<Ticket>> {
    let (me, field) = tokio::join!(jira_me(conf, token), jira_sprint_field(conf, token));
    let my_id = me?["accountId"].as_str().unwrap_or("").to_string();
    // A site without Jira Software has no sprints to keep to, and refuses a search on them.
    let sprint = sprint && !matches!(field, Ok(None));
    // The whole sprint, done tickets included, not just the user's part of it: "Assigned to me" narrows that down.
    let jql = conf.jql.clone().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| {
        if sprint {
            "ORDER BY updated DESC".into()
        } else {
            "(assignee = currentUser() OR reporter = currentUser() OR assignee is EMPTY) AND statusCategory != Done ORDER BY updated DESC".into()
        }
    });
    let mut jql = scope_jql(&jql, &conf.projects);
    if mine {
        jql = and_jql(&jql, "assignee = currentUser()");
    }
    if sprint {
        jql = and_jql(&jql, "sprint in openSprints()");
    }
    let field = field.ok().flatten();
    let fields: Vec<&str> = JIRA_FIELDS.into_iter().chain(field.as_deref()).collect();
    let issues = jira_search(conf, token, &jql, &fields, 100, JIRA_CAP).await?;
    Ok(issues.iter().map(|i| jira_ticket(conf, i, &my_id)).collect())
}

/// The issues `jql` finds, with `fields`, read `page` at a time (Jira may send fewer) and at most `cap` of them.
async fn jira_search(conf: &JiraConf, token: &str, jql: &str, fields: &[&str], page: usize, cap: usize) -> Result<Vec<Value>> {
    let mut issues = Vec::new();
    let mut next: Option<String> = None;
    loop {
        let mut body = json!({ "jql": jql, "maxResults": page, "fields": fields });
        if let Some(t) = &next {
            body["nextPageToken"] = t.as_str().into();
        }
        let v = check(jira_req(conf, token, reqwest::Method::POST, "/rest/api/3/search/jql").json(&body).send().await?, "Jira").await?;
        issues.extend(v["issues"].as_array().cloned().unwrap_or_default());
        next = v["nextPageToken"].as_str().map(String::from);
        if next.is_none() || issues.len() >= cap {
            break;
        }
    }
    issues.truncate(cap);
    Ok(issues)
}

/// A Jira issue as returned by search or by `/issue/{key}`, as a `Ticket`.
/// A Jira user's picture. Atlassian's default is their Gravatar falling back to their initials: asked with no fallback
/// instead, so Gitnetix draws the initials itself when they have no Gravatar.
fn jira_avatar(user: &Value) -> String {
    match user["avatarUrls"]["48x48"].as_str() {
        Some(u) if u.starts_with("https://secure.gravatar.com/") => format!("{}?s=48&d=404", u.split('?').next().unwrap_or(u)),
        Some(u) if !u.contains("/initials/") => u.into(),
        _ => String::new(),
    }
}

fn jira_ticket(conf: &JiraConf, i: &Value, my_id: &str) -> Ticket {
    let base = conf.base_url.trim_end_matches('/');
    let f = &i["fields"];
    let key = i["key"].as_str().unwrap_or("").to_string();
    let mut desc = String::new();
    let mut criteria = Vec::new();
    adf_text(&f["description"], &mut desc, &mut criteria);
    let st_name = f["status"]["name"].as_str().unwrap_or("");
    let cat = f["status"]["statusCategory"]["key"].as_str().unwrap_or("new");
    Ticket {
        url: format!("{base}/browse/{key}"),
        where_label: format!("Jira · {}", f["project"]["name"].as_str().unwrap_or("")),
        place: format!("Jira · {}", f["project"]["name"].as_str().unwrap_or("")),
        id: key.clone(),
        conn: conf.id.clone(),
        key,
        old_key: None,
        source: "jira".into(),
        title: f["summary"].as_str().unwrap_or("").into(),
        kind: f["issuetype"]["name"].as_str().unwrap_or("Task").into(),
        status: status_from_name(st_name, cat).into(),
        status_label: st_name.into(),
        assignee: f["assignee"]["displayName"].as_str().unwrap_or("Unassigned").into(),
        assignee_avatar: jira_avatar(&f["assignee"]),
        mine: !my_id.is_empty() && f["assignee"]["accountId"].as_str() == Some(my_id),
        description: desc.trim().into(),
        doc: f["description"].clone(),
        criteria,
        comments: f["comment"]["total"].as_u64().unwrap_or(0) as u32,
        others_comment_at: latest(f["comment"]["comments"].as_array().into_iter().flatten().filter(|c| c["author"]["accountId"].as_str() != Some(my_id)).map(|c| &c["created"])),
        by_me: !my_id.is_empty() && f["creator"]["accountId"].as_str() == Some(my_id),
        fix_versions: f["fixVersions"].as_array().into_iter().flatten().filter_map(|v| v["name"].as_str().map(String::from)).collect(),
        labels: jira_labels(f),
        priority: f["priority"]["name"].as_str().unwrap_or("").into(),
        time_remaining: f["timetracking"]["remainingEstimate"].as_str().unwrap_or("").into(),
        time_estimate: f["timetracking"]["originalEstimate"].as_str().unwrap_or("").into(),
        parent_key: f["parent"]["key"].as_str().unwrap_or("").into(),
        parent_title: f["parent"]["fields"]["summary"].as_str().unwrap_or("").into(),
        parent_url: f["parent"]["key"].as_str().map(|k| format!("{base}/browse/{k}")).unwrap_or_default(),
        sprint: jira_open_sprint(f),
        project_name: String::new(),
        project_url: String::new(),
        label_colors: BTreeMap::new(),
    }
}

/// The Sprint field's id ("customfield_10020") on the connection's site, None without Jira Software. Read once: it doesn't change.
async fn jira_sprint_field(conf: &JiraConf, token: &str) -> Result<Option<String>> {
    static IDS: std::sync::Mutex<BTreeMap<String, Option<String>>> = std::sync::Mutex::new(BTreeMap::new());
    if let Some(id) = IDS.lock().unwrap().get(&conf.id) {
        return Ok(id.clone());
    }
    let res = jira_req(conf, token, reqwest::Method::GET, "/rest/api/3/field").send().await?;
    let id = sprint_fields(&check(res, "Jira").await?).map(|(sprint, _)| sprint);
    IDS.lock().unwrap().insert(conf.id.clone(), id.clone());
    Ok(id)
}

/// The name of the open sprint an issue is in, the active one before one to come, from whichever field holds its sprints.
fn jira_open_sprint(fields: &Value) -> String {
    let sprints = fields.as_object().into_iter().flatten().filter(|(_, v)| v[0].get("boardId").is_some()).flat_map(|(_, v)| field_sprints(v));
    sprints.filter(|s| s.state != "closed").min_by_key(|s| s.state != "active").map(|s| s.name).unwrap_or_default()
}

fn jira_labels(fields: &Value) -> Vec<String> {
    fields["labels"].as_array().into_iter().flatten().filter_map(|l| l.as_str().map(String::from)).collect()
}

/// One Jira ticket by key, whatever its status or assignee. None when Jira has no such issue: branch names hold key-like words (`fix/utf-8-…`).
pub async fn jira_issue(conf: &JiraConf, token: &str, key: &str) -> Result<Option<Ticket>> {
    if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(Error::Invalid(msg!("“{key}” is not a Jira key", key)));
    }
    let sprint = jira_sprint_field(conf, token).await.ok().flatten().map(|f| format!(",{f}")).unwrap_or_default();
    let path = format!("/rest/api/3/issue/{key}?fields={}{sprint}", JIRA_FIELDS.join(","));
    let (res, me) = tokio::join!(jira_req(conf, token, reqwest::Method::GET, &path).send(), jira_me(conf, token));
    let res = res?;
    if res.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let me = me.unwrap_or_default();
    Ok(Some(jira_ticket(conf, &check(res, "Jira").await?, me["accountId"].as_str().unwrap_or(""))))
}

/// Where Jira lets ticket `key` go from its current status.
pub async fn jira_statuses(conf: &JiraConf, token: &str, key: &str) -> Result<Vec<StatusOption>> {
    let v = check(jira_req(conf, token, reqwest::Method::GET, &format!("/rest/api/3/issue/{key}/transitions")).send().await?, "Jira").await?;
    Ok(v["transitions"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|t| {
            let name = t["to"]["name"].as_str().or(t["name"].as_str()).unwrap_or("");
            StatusOption { id: t["id"].as_str().unwrap_or("").into(), name: name.into(), status: status_from_name(name, t["to"]["statusCategory"]["key"].as_str().unwrap_or("")) }
        })
        .collect())
}

pub async fn jira_set_status(conf: &JiraConf, token: &str, key: &str, transition: &str) -> Result<()> {
    jira_write(jira_req(conf, token, reqwest::Method::POST, &format!("/rest/api/3/issue/{key}/transitions")).json(&json!({ "transition": { "id": transition } }))).await
}

/// The versions of ticket `key`'s project, unreleased first and archived last; archived ones
/// are kept so a ticket's current fix versions can be found by name.
pub async fn jira_versions(conf: &JiraConf, token: &str, key: &str) -> Result<Vec<Value>> {
    let project = key.split('-').next().unwrap_or(key);
    let v = check(jira_req(conf, token, reqwest::Method::GET, &format!("/rest/api/3/project/{project}/versions")).send().await?, "Jira").await?;
    let mut out: Vec<&Value> = v.as_array().into_iter().flatten().collect();
    out.sort_by_key(|v| (v["archived"] == true, v["released"] == true));
    Ok(out
        .into_iter()
        .map(|v| json!({ "id": v["id"], "name": v["name"], "released": v["released"] == true, "archived": v["archived"] == true }))
        .collect())
}

/// Sets the ticket's fix versions to exactly `versions` (ids); empty clears them.
pub async fn jira_set_fix_versions(conf: &JiraConf, token: &str, key: &str, versions: &[String]) -> Result<()> {
    let ids: Vec<Value> = versions.iter().map(|id| json!({ "id": id })).collect();
    jira_write(jira_req(conf, token, reqwest::Method::PUT, &format!("/rest/api/3/issue/{key}")).json(&json!({ "fields": { "fixVersions": ids } }))).await
}

/// The priorities and issue types Jira lets ticket `key` take; one missing from its edit screen stays empty.
pub async fn jira_fields(conf: &JiraConf, token: &str, key: &str) -> Result<FieldOptions> {
    let v = check(jira_req(conf, token, reqwest::Method::GET, &format!("/rest/api/3/issue/{key}/editmeta")).send().await?, "Jira").await?;
    Ok(jira_fields_from(&v))
}

fn jira_fields_from(editmeta: &Value) -> FieldOptions {
    let allowed = |field: &str| -> Vec<FieldOption> {
        editmeta["fields"][field]["allowedValues"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|o| Some(FieldOption { id: o["id"].as_str()?.into(), name: o["name"].as_str()?.into(), color: String::new(), group: String::new() }))
            .collect()
    };
    let fields = &editmeta["fields"];
    FieldOptions {
        priorities: allowed("priority"),
        types: allowed("issuetype"),
        labels: Vec::new(),
        sprint: fields.as_object().is_some_and(|f| f.values().any(|v| v["schema"]["custom"] == "com.pyxis.greenhopper.jira:gh-sprint")),
        parent: fields["parent"].is_object(),
        estimate: fields["timetracking"].is_object(),
    }
}

pub async fn jira_set_fields(conf: &JiraConf, token: &str, key: &str, edit: &FieldEdit) -> Result<()> {
    let mut fields = serde_json::Map::new();
    if let Some(id) = &edit.priority {
        fields.insert("priority".into(), json!({ "id": id }));
    }
    if let Some(id) = &edit.kind {
        fields.insert("issuetype".into(), json!({ "id": id }));
    }
    if let Some(id) = &edit.sprint {
        let field = jira_sprint_field(conf, token).await?.ok_or_else(|| Error::Invalid(msg!("This Jira site has no sprints: they come with Jira Software")))?;
        let id = if id.is_empty() { Value::Null } else { json!(id.parse::<u64>().map_err(|_| Error::Invalid(msg!("“{id}” is not a Jira sprint", id)))?) };
        fields.insert(field, id);
    }
    if let Some(key) = &edit.parent {
        // An empty parent removes it, as Jira's docs for "Remove issues from epic" say.
        fields.insert("parent".into(), if key.is_empty() { json!({}) } else { json!({ "key": key }) });
    }
    if let Some(e) = edit.estimate.as_deref().map(str::trim) {
        if e.is_empty() {
            return Err(Error::Invalid(msg!("An estimate needs a time, like 2d 4h")));
        }
        fields.insert("timetracking".into(), json!({ "originalEstimate": e }));
    }
    if fields.is_empty() {
        return Ok(());
    }
    jira_write(jira_req(conf, token, reqwest::Method::PUT, &format!("/rest/api/3/issue/{key}")).json(&json!({ "fields": fields }))).await
}

/// Sets issue `key`'s summary to `title` and its description to Markdown `body`, over `old`, the description it was
/// written from: the blocks it leaves unchanged stay as they were (see [`adf_update`]).
pub async fn jira_set_text(conf: &JiraConf, token: &str, key: &str, title: &str, body: &str, old: &Value) -> Result<()> {
    let fields = json!({ "summary": title.trim(), "description": adf_update(body, old) });
    jira_write(jira_req(conf, token, reqwest::Method::PUT, &format!("/rest/api/3/issue/{}", path_id(key)?)).json(&json!({ "fields": fields }))).await
}

/// The open sprints of ticket `key`'s project, active ones first, then those to come: the ones its tickets are in, and
/// the empty ones to come of the same boards when the token reaches the boards API ("Sign in with Atlassian"'s doesn't).
pub async fn jira_sprint_choices(conf: &JiraConf, token: &str, key: &str) -> Result<Vec<Choice>> {
    let field = jira_sprint_field(conf, token).await?.ok_or_else(|| Error::Invalid(msg!("This Jira site has no sprints: they come with Jira Software")))?;
    let project = key.split('-').next().unwrap_or(key);
    let jql = format!("project = \"{project}\" AND (sprint in openSprints() OR sprint in futureSprints())");
    let mut seen: BTreeMap<u64, Sprint> = BTreeMap::new();
    for i in jira_search(conf, token, &jql, &[field.as_str()], 1000, SPRINT_CAP).await? {
        seen.extend(field_sprints(&i["fields"][field.as_str()]).into_iter().map(|s| (s.id, s)));
    }
    for b in seen.values().map(|s| s.board).filter(|b| *b != 0).collect::<BTreeSet<_>>() {
        if let Ok(res) = jira_req(conf, token, reqwest::Method::GET, &format!("/rest/agile/1.0/board/{b}/sprint?state=active,future")).send().await {
            if let Ok(v) = check(res, "Jira").await {
                seen.extend(field_sprints(&v["values"]).into_iter().map(|s| (s.id, s)));
            }
        }
    }
    Ok(sprint_choices(seen.into_values().collect()))
}

/// Open sprints as choices: the active ones, then those to come by start date, undated ones last in the order they were made.
fn sprint_choices(mut all: Vec<Sprint>) -> Vec<Choice> {
    all.retain(|s| s.state != "closed");
    all.sort_by_key(|s| (s.state != "active", s.start.is_none(), s.start, s.id));
    all.into_iter()
        .map(|s| Choice {
            id: s.id.to_string(),
            key: String::new(),
            note: if s.state == "active" { "Active".into() } else { s.start.map(|d| format!("Starts {}", d.format("%b %-d"))).unwrap_or_default() },
            name: s.name,
        })
        .collect()
}

/// The open issues of ticket `key`'s project one level above it: epics for a story, task or bug; those for a sub-task.
pub async fn jira_parent_choices(conf: &JiraConf, token: &str, key: &str) -> Result<Vec<Choice>> {
    let project = key.split('-').next().unwrap_or(key);
    let get = |path: String| async move { check(jira_req(conf, token, reqwest::Method::GET, &path).send().await?, "Jira").await };
    let (p, i) = tokio::join!(get(format!("/rest/api/3/project/{project}")), get(format!("/rest/api/3/issue/{key}?fields=issuetype")));
    let (p, i) = (p?, i?);
    let level = i["fields"]["issuetype"]["hierarchyLevel"].as_i64().unwrap_or(0) + 1;
    let types: Vec<&str> = p["issueTypes"].as_array().into_iter().flatten().filter(|t| t["hierarchyLevel"].as_i64() == Some(level)).filter_map(|t| t["id"].as_str()).collect();
    if types.is_empty() {
        return Ok(Vec::new());
    }
    // shortcut: the 200 last updated of its own project only; search Jira as the user types if a parent goes missing.
    let jql = format!("project = \"{project}\" AND issuetype in ({}) AND statusCategory != Done ORDER BY updated DESC", types.join(", "));
    let issues = jira_search(conf, token, &jql, &["summary"], 100, 200).await?;
    Ok(issues
        .iter()
        .filter(|i| i["key"] != key)
        .map(|i| {
            let key = i["key"].as_str().unwrap_or("").to_string();
            Choice { id: key.clone(), key, name: i["fields"]["summary"].as_str().unwrap_or("").into(), note: String::new() }
        })
        .collect())
}

async fn jira_write(req: reqwest::RequestBuilder) -> Result<()> {
    let res = req.send().await?;
    // Success is an empty 204, which `check` would read as a wrong site.
    if !res.status().is_success() {
        check(res, "Jira").await?;
    }
    Ok(())
}

/// `jql` limited to the given project keys, keeping its ORDER BY last.
fn scope_jql(jql: &str, projects: &[String]) -> String {
    if projects.is_empty() {
        return jql.into();
    }
    let keys = projects.iter().map(|k| format!("\"{}\"", k.replace('"', ""))).collect::<Vec<_>>().join(", ");
    and_jql(jql, &format!("project in ({keys})"))
}

/// `clause AND (jql)`, keeping jql's ORDER BY last.
fn and_jql(jql: &str, clause: &str) -> String {
    let at = jql.to_ascii_uppercase().rfind("ORDER BY").unwrap_or(jql.len());
    let (filter, order) = (jql[..at].trim(), &jql[at..]);
    let filter = if filter.is_empty() { String::new() } else { format!(" AND ({filter})") };
    format!("{clause}{filter} {order}").trim_end().into()
}

/// The Jira projects `token` can see, for picking which ones to show.
pub async fn jira_projects(conf: &JiraConf, token: &str) -> Result<Vec<Value>> {
    let mut out = Vec::new();
    loop {
        let path = format!("/rest/api/3/project/search?maxResults=100&orderBy=name&startAt={}", out.len());
        let v = check(jira_req(conf, token, reqwest::Method::GET, &path).send().await?, "Jira").await?;
        let page = v["values"].as_array().cloned().unwrap_or_default();
        let done = page.is_empty() || v["isLast"].as_bool().unwrap_or(true);
        out.extend(page.into_iter().map(|p| json!({ "key": p["key"], "name": p["name"] })));
        if done {
            return Ok(out);
        }
    }
}

// ---------- Jira sprints ----------

/// A sprint, as the Sprint field of an issue holds it.
#[derive(Debug, Clone)]
pub struct Sprint {
    pub id: u64,
    pub name: String,
    /// active | closed | future
    pub state: String,
    pub board: u64,
    pub goal: String,
    pub start: Option<DateTime<Utc>>,
    pub end: Option<DateTime<Utc>>,
    /// When it was closed.
    pub complete: Option<DateTime<Utc>>,
}

/// A move of a ticket to another status, from its Jira history.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StatusChange {
    pub at: DateTime<Utc>,
    /// todo | progress | review | ready | done, or waiting (on hold, blocked)
    pub to: &'static str,
}

/// A ticket of a sprint, as sprint charts read it. Sub-tasks are left out: their estimates count in their parent's.
#[derive(Debug, Clone, Default)]
pub struct SprintIssue {
    /// Jira's numeric id, which its history is asked by.
    pub id: String,
    pub key: String,
    pub title: String,
    pub url: String,
    /// Story, Bug, Task…
    pub kind: String,
    pub bug: bool,
    pub assignee: String,
    /// todo | progress | review | ready | done
    pub status: &'static str,
    pub status_label: String,
    /// In a status of Jira's done category.
    pub done: bool,
    /// Done by being dropped ("Annulé", resolution "Won't Do"): no work completed, the sprint's scope shrank.
    pub cancelled: bool,
    /// When it was resolved, else when it last moved to a done status.
    pub done_at: Option<DateTime<Utc>>,
    pub created: Option<DateTime<Utc>>,
    pub points: Option<f64>,
    /// Original and remaining estimate in hours, its sub-tasks' included.
    pub estimate: Option<f64>,
    pub remaining: Option<f64>,
    /// The sprints it has been in, oldest first: the last one is where it is now, or was completed.
    pub sprints: Vec<u64>,
    /// Its status changes, oldest first; empty when Jira did not give its history.
    pub history: Vec<StatusChange>,
}

/// A ticket finished in the span the weekly view covers.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DoneTicket {
    pub key: String,
    pub title: String,
    pub url: String,
    /// jira | trello | asana | linear | github
    pub source: String,
    /// The Jira project, Trello board, Asana project, Linear team or GitHub repository it comes from.
    pub place: String,
    pub kind: String,
    /// Jira and GitHub labels.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub labels: Vec<String>,
    pub assignee: String,
    pub done_at: DateTime<Utc>,
    pub created: Option<DateTime<Utc>>,
    pub points: Option<f64>,
}

/// Most issues read to find the sprints, then in them.
const SPRINT_CAP: usize = 3000;

/// The last `count` started sprints of each board holding tickets of the connection's projects, with
/// those tickets, and the names of the boards Jira tells (the boards API is out of a "Sign in with Atlassian" token's scopes).
pub async fn jira_sprints(conf: &JiraConf, token: &str, count: usize) -> Result<(Vec<Sprint>, Vec<SprintIssue>, HashMap<u64, String>)> {
    let fields = check(jira_req(conf, token, reqwest::Method::GET, "/rest/api/3/field").send().await?, "Jira").await?;
    let (sprint_field, point_fields) = sprint_fields(&fields).ok_or_else(|| Error::Invalid(msg!("This Jira site has no sprints: they come with Jira Software")))?;
    // A sprint lasts four weeks at most: this reaches `count` of them back, and a little more.
    let weeks = count as i64 * 4 + 2;
    let since = Utc::now() - Duration::weeks(weeks);
    // Only the Sprint field, to find the sprints: a done ticket was last updated in its sprint, so no sprint since then is missed.
    let jql = scope_jql(&format!("(sprint in openSprints() OR sprint in closedSprints()) AND updated >= -{weeks}w ORDER BY updated DESC"), &conf.projects);
    let mut seen: HashMap<u64, Sprint> = HashMap::new();
    for i in jira_search(conf, token, &jql, &[sprint_field.as_str()], 1000, SPRINT_CAP).await? {
        seen.extend(field_sprints(&i["fields"][sprint_field.as_str()]).into_iter().map(|s| (s.id, s)));
    }
    let sprints = pick_sprints(seen.into_values().collect(), count, since);
    if sprints.is_empty() {
        return Ok((sprints, Vec::new(), HashMap::new()));
    }
    let ids = sprints.iter().map(|s| s.id.to_string()).collect::<Vec<_>>().join(", ");
    let mut want = vec!["summary", "status", "issuetype", "assignee", "created", "resolution", "resolutiondate", "statuscategorychangedate", "aggregatetimeoriginalestimate", "aggregatetimeestimate", sprint_field.as_str()];
    want.extend(point_fields.iter().map(String::as_str));
    let jql = scope_jql(&format!("sprint in ({ids}) ORDER BY key ASC"), &conf.projects);
    let issues = jira_search(conf, token, &jql, &want, 100, SPRINT_CAP).await?;
    let mut issues: Vec<SprintIssue> = issues.iter().filter(|i| i["fields"]["issuetype"]["subtask"] != true).map(|i| sprint_issue(conf, i, &sprint_field, &point_fields)).collect();
    let mut history = jira_history(conf, token, &issues.iter().map(|i| i.id.clone()).collect::<Vec<_>>()).await;
    for i in &mut issues {
        i.history = history.remove(&i.id).unwrap_or_default();
    }
    let mut names = HashMap::new();
    for b in sprints.iter().map(|s| s.board).filter(|b| *b != 0).collect::<BTreeSet<_>>() {
        if let Ok(res) = jira_req(conf, token, reqwest::Method::GET, &format!("/rest/agile/1.0/board/{b}")).send().await {
            if let Some(name) = check(res, "Jira").await.ok().and_then(|v| v["name"].as_str().map(String::from)) {
                names.insert(b, name);
            }
        }
    }
    Ok((sprints, issues, names))
}

/// Ids of the Sprint field and of the story point ones, from `/field`.
fn sprint_fields(all: &Value) -> Option<(String, Vec<String>)> {
    let sprint = all.as_array()?.iter().find(|f| f["schema"]["custom"] == "com.pyxis.greenhopper.jira:gh-sprint")?["id"].as_str()?.to_string();
    Some((sprint, point_fields(all)))
}

/// Ids of the story point fields ("Story Points", "Story point estimate"), from `/field`.
fn point_fields(all: &Value) -> Vec<String> {
    all.as_array()
        .into_iter()
        .flatten()
        .filter(|f| f["schema"]["custom"] == "com.pyxis.greenhopper.jira:jsw-story-points" || (f["schema"]["type"] == "number" && f["name"].as_str().is_some_and(|n| n.to_lowercase().contains("story point"))))
        .filter_map(|f| f["id"].as_str().map(String::from))
        .collect()
}

/// Most issues whose history is read one by one, when Jira has no bulk history.
const HISTORY_CAP: usize = 500;

/// Status changes of the issues `ids` (Jira's numeric ids), oldest first, by id: read in bulk, else one issue at a time,
/// a few at once. An issue Jira won't give the history of has none.
async fn jira_history(conf: &JiraConf, token: &str, ids: &[String]) -> HashMap<String, Vec<StatusChange>> {
    if ids.is_empty() {
        return HashMap::new();
    }
    // Each status's name today and its category, by id: a history step names its status as it was then, maybe in
    // another language ("Pending" for « En attente »), and never its category.
    let categories: HashMap<String, (String, String)> = match jira_req(conf, token, reqwest::Method::GET, "/rest/api/3/status").send().await {
        Ok(res) => check(res, "Jira")
            .await
            .ok()
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default()
            .iter()
            .filter_map(|s| Some((s["id"].as_str()?.to_string(), (s["name"].as_str().unwrap_or("").to_string(), s["statusCategory"]["key"].as_str()?.to_string()))))
            .collect(),
        Err(_) => HashMap::new(),
    };
    if let Ok(found) = jira_bulk_history(conf, token, ids, &categories).await {
        return found;
    }
    // Eight at a time. A named async fn, not a stream of closures, keeps the request's future `Send`.
    let ids: Vec<&String> = ids.iter().take(HISTORY_CAP).collect();
    let mut out = HashMap::new();
    for batch in ids.chunks(8) {
        out.extend(join_all(batch.iter().map(|id| jira_issue_history(conf, token, id, &categories))).await);
    }
    out
}

/// One issue's status changes, from its own changelog (its first 100 changes).
async fn jira_issue_history(conf: &JiraConf, token: &str, id: &str, categories: &HashMap<String, (String, String)>) -> (String, Vec<StatusChange>) {
    let v = match jira_req(conf, token, reqwest::Method::GET, &format!("/rest/api/3/issue/{id}/changelog?maxResults=100")).send().await {
        Ok(res) => check(res, "Jira").await.ok(),
        Err(_) => None,
    };
    (id.to_string(), v.map(|v| status_changes(v["values"].as_array().map_or(&[][..], Vec::as_slice), categories)).unwrap_or_default())
}

/// `jira_history` through the bulk changelog API, status changes only.
async fn jira_bulk_history(conf: &JiraConf, token: &str, ids: &[String], categories: &HashMap<String, (String, String)>) -> Result<HashMap<String, Vec<StatusChange>>> {
    let mut out: HashMap<String, Vec<StatusChange>> = HashMap::new();
    for chunk in ids.chunks(1000) {
        let mut next: Option<String> = None;
        loop {
            let mut body = json!({ "issueIdsOrKeys": chunk, "fieldIds": ["status"], "maxResults": 1000 });
            if let Some(t) = &next {
                body["nextPageToken"] = t.as_str().into();
            }
            let v = check(jira_req(conf, token, reqwest::Method::POST, "/rest/api/3/changelog/bulkfetch").json(&body).send().await?, "Jira").await?;
            for log in v["issueChangeLogs"].as_array().into_iter().flatten() {
                let id = log["issueId"].as_str().map(String::from).or_else(|| log["issueId"].as_u64().map(|n| n.to_string())).unwrap_or_default();
                out.entry(id).or_default().extend(status_changes(log["changeHistories"].as_array().map_or(&[][..], Vec::as_slice), categories));
            }
            next = v["nextPageToken"].as_str().map(String::from);
            if next.is_none() {
                break;
            }
        }
    }
    for changes in out.values_mut() {
        changes.sort_by_key(|c| c.at);
    }
    Ok(out)
}

/// The status changes among Jira `histories` (each with its `created` time and changed `items`), oldest first.
/// `statuses`: each status's name today and category, by id.
fn status_changes(histories: &[Value], statuses: &HashMap<String, (String, String)>) -> Vec<StatusChange> {
    let mut out: Vec<StatusChange> = histories
        .iter()
        .filter_map(|h| Some((history_date(&h["created"])?, h)))
        .flat_map(|(at, h)| {
            h["items"].as_array().into_iter().flatten().filter(|it| it["fieldId"] == "status" || it["field"] == "status").map(move |it| {
                let then = it["toString"].as_str().unwrap_or("");
                let (name, category) = statuses.get(it["to"].as_str().unwrap_or("")).map_or((then, ""), |(n, c)| (if n.is_empty() { then } else { n.as_str() }, c.as_str()));
                StatusChange { at, to: stage_of(name, category) }
            })
        })
        .collect();
    out.sort_by_key(|c| c.at);
    out
}

/// A history's time: a date string, or milliseconds since 1970 in the bulk API (seconds in some answers).
fn history_date(v: &Value) -> Option<DateTime<Utc>> {
    match v.as_i64() {
        Some(n) => DateTime::from_timestamp_millis(if n < 100_000_000_000 { n * 1000 } else { n }),
        None => jira_date(v),
    }
}

/// Jira's dates: `2024-01-08T14:00:00.000Z` in sprints, `2024-01-15T10:23:45.123+0000` in issue fields.
fn jira_date(v: &Value) -> Option<DateTime<Utc>> {
    let s = v.as_str()?;
    DateTime::parse_from_rfc3339(s).or_else(|_| DateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.f%z")).ok().map(|d| d.with_timezone(&Utc))
}

/// The latest of `dates` in UTC, written the same way for every tracker so the app compares them as text.
fn latest<'a>(dates: impl IntoIterator<Item = &'a Value>) -> Option<String> {
    dates.into_iter().filter_map(jira_date).max().map(|d| d.to_rfc3339_opts(SecondsFormat::Millis, true))
}

/// The sprints in an issue's Sprint field.
fn field_sprints(v: &Value) -> Vec<Sprint> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| {
            Some(Sprint {
                id: s["id"].as_u64()?,
                name: s["name"].as_str().unwrap_or("").into(),
                state: s["state"].as_str().unwrap_or("").to_lowercase(),
                board: s["boardId"].as_u64().unwrap_or(0),
                goal: s["goal"].as_str().unwrap_or("").trim().into(),
                start: jira_date(&s["startDate"]),
                end: jira_date(&s["endDate"]),
                complete: jira_date(&s["completeDate"]),
            })
        })
        .collect()
}

/// Per board, its last `count` sprints started since `since`: active and closed ones, not those still to come.
fn pick_sprints(mut all: Vec<Sprint>, count: usize, since: DateTime<Utc>) -> Vec<Sprint> {
    all.retain(|s| s.state != "future" && s.start.is_some_and(|d| d >= since));
    let mut boards: BTreeMap<u64, Vec<Sprint>> = BTreeMap::new();
    for s in all {
        boards.entry(s.board).or_default().push(s);
    }
    boards
        .into_values()
        .flat_map(|mut list| {
            list.sort_by_key(|s| s.start);
            let skip = list.len().saturating_sub(count);
            list.into_iter().skip(skip)
        })
        .collect()
}

/// A Jira issue from a sprint search as a `SprintIssue`.
fn sprint_issue(conf: &JiraConf, i: &Value, sprint_field: &str, point_fields: &[String]) -> SprintIssue {
    let f = &i["fields"];
    let key = i["key"].as_str().unwrap_or("").to_string();
    let kind = f["issuetype"]["name"].as_str().unwrap_or("Task").to_string();
    let lower = kind.to_lowercase();
    let st = f["status"]["name"].as_str().unwrap_or("");
    let cat = f["status"]["statusCategory"]["key"].as_str().unwrap_or("new");
    let done = cat == "done";
    let mut sprints = field_sprints(&f[sprint_field]);
    // Sprints still to come have no start: they sort last.
    sprints.sort_by_key(|s| (s.start.is_none(), s.start));
    let hours = |field: &str| f[field].as_f64().map(|secs| secs / 3600.0);
    SprintIssue {
        id: i["id"].as_str().unwrap_or("").into(),
        url: format!("{}/browse/{key}", conf.base_url.trim_end_matches('/')),
        title: f["summary"].as_str().unwrap_or("").into(),
        // Each site names its types in its language: a bug is "Bogue" in French, "Fehler" in German, "Error" in Spanish.
        bug: ["bug", "bogue", "défaut", "defect", "fehler", "error", "バグ", "不具合", "缺陷", "故障"].iter().any(|b| lower.contains(b)),
        kind,
        assignee: f["assignee"]["displayName"].as_str().unwrap_or("Unassigned").into(),
        status: status_from_name(st, cat),
        status_label: st.into(),
        done,
        cancelled: done && dropped(st, f["resolution"]["name"].as_str().unwrap_or("")),
        done_at: if done { done_date(f) } else { None },
        created: jira_date(&f["created"]),
        points: point_fields.iter().find_map(|p| f[p.as_str()].as_f64()),
        estimate: hours("aggregatetimeoriginalestimate"),
        remaining: hours("aggregatetimeestimate"),
        sprints: sprints.into_iter().map(|s| s.id).collect(),
        history: Vec::new(),
        key,
    }
}

/// When a done issue got there: when it last moved into Jira's done category, else when it was resolved.
fn done_date(fields: &Value) -> Option<DateTime<Utc>> {
    jira_date(&fields["statuscategorychangedate"]).or_else(|| jira_date(&fields["resolutiondate"]))
}

/// Jira issues of the connection's projects moved into a done status since `since`, sub-tasks left out.
pub async fn jira_done(conf: &JiraConf, token: &str, since: DateTime<Utc>) -> Result<Vec<DoneTicket>> {
    let fields = check(jira_req(conf, token, reqwest::Method::GET, "/rest/api/3/field").send().await?, "Jira").await?;
    let points = point_fields(&fields);
    let jql = scope_jql(&format!("statusCategory = Done AND statusCategoryChangedDate >= \"{}\" ORDER BY statusCategoryChangedDate DESC", since.format("%Y-%m-%d %H:%M")), &conf.projects);
    let mut want = vec!["summary", "status", "issuetype", "assignee", "created", "resolution", "resolutiondate", "statuscategorychangedate", "project", "labels"];
    want.extend(points.iter().map(String::as_str));
    let base = conf.base_url.trim_end_matches('/');
    let issues = jira_search(conf, token, &jql, &want, 100, SPRINT_CAP).await?;
    Ok(issues
        .iter()
        .filter(|i| i["fields"]["issuetype"]["subtask"] != true)
        // Epics hold the tickets that are the work, which count on their own.
        .filter(|i| i["fields"]["issuetype"]["hierarchyLevel"].as_i64().unwrap_or(0) < 1)
        // Dropped tickets ("Annulé") are in the done category too, with no work done.
        .filter(|i| !dropped(i["fields"]["status"]["name"].as_str().unwrap_or(""), i["fields"]["resolution"]["name"].as_str().unwrap_or("")))
        .filter_map(|i| {
            let f = &i["fields"];
            let key = i["key"].as_str()?.to_string();
            Some(DoneTicket {
                url: format!("{base}/browse/{key}"),
                title: f["summary"].as_str().unwrap_or("").into(),
                source: "jira".into(),
                place: format!("Jira · {}", f["project"]["name"].as_str().unwrap_or("")),
                kind: f["issuetype"]["name"].as_str().unwrap_or("Task").into(),
                labels: jira_labels(f),
                assignee: f["assignee"]["displayName"].as_str().unwrap_or("Unassigned").into(),
                done_at: done_date(f)?,
                created: jira_date(&f["created"]),
                points: points.iter().find_map(|p| f[p.as_str()].as_f64()),
                key,
            })
        })
        .collect())
}

// ---------- Trello ----------

/// The token of a Trello connection, renewed first when it came from "Sign in with Trello".
pub async fn trello_token(conf: &TrelloConf) -> Result<String> {
    oauth::token(&oauth::TRELLO, &conf.secret(), conf.oauth).await
}

/// A Trello REST call: with the OAuth 2.0 token when signed in, else with the API key and its token.
/// Both go in a header, not in the URL, which request errors quote.
fn trello_req(conf: &TrelloConf, token: &str, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
    // A test's server, its address in place of the key.
    #[cfg(test)]
    if conf.api_key.starts_with("http://127.0.0.1") {
        return http().request(method, format!("{}{path}", conf.api_key));
    }
    if conf.oauth {
        // The host Trello's OAuth 2.0 guide calls with the bearer token.
        http().request(method, format!("https://trello.com/1{path}")).bearer_auth(token)
    } else {
        let auth = format!("OAuth oauth_consumer_key=\"{}\", oauth_token=\"{token}\"", conf.api_key);
        http().request(method, format!("https://api.trello.com/1{path}")).header(reqwest::header::AUTHORIZATION, auth)
    }
}

/// The member's name and open boards, by name. Also how a connection checks its token.
pub async fn trello_account(conf: &TrelloConf, token: &str) -> Result<Value> {
    let res = trello_req(conf, token, reqwest::Method::GET, "/members/me?fields=fullName,username&boards=open&board_fields=name").send().await?;
    if res.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(Error::Http(if conf.oauth {
            "Trello session expired or was revoked. Sign in with Trello again".into()
        } else {
            "Trello rejected the API key and token. Check both, and that the token was made for this API key".into()
        }));
    }
    let me = check(res, "Trello").await?;
    let mut boards: Vec<Value> = me["boards"].as_array().into_iter().flatten().map(|b| json!({ "id": b["id"], "name": b["name"] })).collect();
    boards.sort_by_key(|b| b["name"].as_str().unwrap_or("").to_lowercase());
    Ok(json!({ "user": me["fullName"].as_str().filter(|n| !n.is_empty()).or(me["username"].as_str()), "boards": boards }))
}

pub async fn trello(conf: &TrelloConf, token: &str) -> Result<Vec<Ticket>> {
    let get = |path: String| trello_req(conf, token, reqwest::Method::GET, &path).send();
    let cards = "cards?list=true&checklists=all&members=true&member_fields=fullName,avatarUrl";
    // Each picked board's cards, or the cards assigned to the user when none is picked.
    let mut lists = Vec::new();
    for b in conf.boards.iter().filter(|b| !b.is_empty()) {
        let board = check(get(format!("/boards/{b}?fields=name")).await?, "Trello").await;
        let name = board.ok().and_then(|v| v["name"].as_str().map(String::from)).unwrap_or_else(|| b.clone());
        lists.push((format!("/boards/{b}/{cards}"), format!("Trello · {name}")));
    }
    if lists.is_empty() {
        lists.push((format!("/members/me/{cards}"), "Trello · My cards".into()));
    }
    let me = trello_me(conf, token).await.unwrap_or_default();
    let mut out = Vec::new();
    let mut boards = BTreeSet::new();
    for (path, place) in lists {
        let v = check(get(path).await?, "Trello").await?;
        for c in v.as_array().into_iter().flatten().filter(|c| c["closed"] != true) {
            boards.extend(c["idBoard"].as_str().map(String::from));
            let people: Vec<&str> = c["members"].as_array().into_iter().flatten().filter_map(|m| m["id"].as_str()).collect();
            out.push(Ticket { mine: takes(&people, &me), ..trello_card(conf, &user_first(c.clone(), "/members", "id", &me), &place) });
        }
    }
    // When someone else last commented each card: the last 100 comments of its board. A card drops out of them only
    // for newer comments, so a date never comes back older. A request failing leaves its cards without one.
    if !me.is_empty() {
        for b in &boards {
            if let Ok(v) = trello_get(conf, token, &format!("/boards/{b}/actions?filter=commentCard&limit=100&fields=date,idMemberCreator,data&memberCreator=false")).await {
                trello_others(&v, &me, &mut out);
            }
        }
    }
    Ok(out)
}

async fn trello_get(conf: &TrelloConf, token: &str, path: &str) -> Result<Value> {
    check(trello_req(conf, token, reqwest::Method::GET, path).send().await?, "Trello").await
}

/// Sets `others_comment_at` of the cards of `out` from a board's comment actions, newest first, `me` left out.
fn trello_others(actions: &Value, me: &str, out: &mut [Ticket]) {
    for t in out.iter_mut() {
        let at = latest(actions.as_array().into_iter().flatten().filter(|a| a["data"]["card"]["id"] == t.id.as_str() && a["idMemberCreator"] != me).map(|a| &a["date"]));
        t.others_comment_at = t.others_comment_at.take().max(at);
    }
}

/// A Trello card, as listed by `/cards` with its list, checklists and members, as a ticket of `place`.
fn trello_card(conf: &TrelloConf, c: &Value, place: &str) -> Ticket {
    let old_key = format!("#{}", c["idShort"].as_u64().unwrap_or(0));
    let list = c["list"]["name"].as_str().unwrap_or("");
    // A card marked complete stays in its list, whatever that one is; it no longer needs a due date for it.
    let status = if c["dueComplete"] == true { "done" } else { status_from_name(list, "") };
    let criteria = c["checklists"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|cl| cl["checkItems"].as_array().cloned().unwrap_or_default())
        .map(|it| Criterion { text: it["name"].as_str().unwrap_or("").into(), done: it["state"] == "complete" })
        .collect();
    Ticket {
        fix_versions: Vec::new(),
        labels: Vec::new(),
        // Trello has no priority field; boards name it with labels.
        priority: priority_label(c["labels"].as_array().into_iter().flatten().filter_map(|l| l["name"].as_str())),
        time_remaining: String::new(),
        time_estimate: String::new(),
        parent_key: String::new(),
        parent_title: String::new(),
        parent_url: String::new(),
        sprint: String::new(),
        project_name: String::new(),
        project_url: String::new(),
        label_colors: BTreeMap::new(),
        // The card number repeats on every board; the short link doesn't.
        key: c["shortLink"].as_str().filter(|l| !l.is_empty()).map_or_else(|| old_key.clone(), |l| format!("#{l}")),
        old_key: Some(old_key),
        id: c["id"].as_str().unwrap_or("").into(),
        conn: conf.id.clone(),
        source: "trello".into(),
        title: c["name"].as_str().unwrap_or("").into(),
        kind: "Card".into(),
        status: status.into(),
        status_label: list.into(),
        assignee: c["members"][0]["fullName"].as_str().unwrap_or("Unassigned").into(),
        // Trello gives the folder of a member's picture, in several sizes.
        assignee_avatar: c["members"][0]["avatarUrl"].as_str().map(|u| format!("{u}/50.png")).unwrap_or_default(),
        mine: true,
        description: c["desc"].as_str().unwrap_or("").into(),
        doc: Value::Null,
        criteria,
        comments: c["badges"]["comments"].as_u64().unwrap_or(0) as u32,
        others_comment_at: None,
        by_me: false,
        url: c["url"].as_str().unwrap_or("").into(),
        where_label: format!("Trello · {list}"),
        place: place.into(),
    }
}

/// The id of the card's board.
async fn trello_board(conf: &TrelloConf, token: &str, card: &str) -> Result<String> {
    let c = check(trello_req(conf, token, reqwest::Method::GET, &format!("/cards/{card}?fields=idBoard")).send().await?, "Trello").await?;
    Ok(c["idBoard"].as_str().unwrap_or("").into())
}

/// The open lists of the card's board.
pub async fn trello_statuses(conf: &TrelloConf, token: &str, card: &str) -> Result<Vec<StatusOption>> {
    let board = trello_board(conf, token, card).await?;
    let v = check(trello_req(conf, token, reqwest::Method::GET, &format!("/boards/{board}/lists?filter=open&fields=name")).send().await?, "Trello").await?;
    Ok(v.as_array()
        .into_iter()
        .flatten()
        .map(|l| {
            let name = l["name"].as_str().unwrap_or("");
            StatusOption { id: l["id"].as_str().unwrap_or("").into(), name: name.into(), status: status_from_name(name, "") }
        })
        .collect())
}

pub async fn trello_set_status(conf: &TrelloConf, token: &str, card: &str, list: &str) -> Result<()> {
    let set = |what: String| async move { check(trello_req(conf, token, reqwest::Method::PUT, &format!("/cards/{card}?{what}")).send().await?, "Trello").await };
    let c = set(format!("idList={list}")).await?;
    // Marked complete, it would still count as done in a list where work goes on.
    if c["dueComplete"] == true && status_from_name(trello_get(conf, token, &format!("/lists/{list}?fields=name")).await?["name"].as_str().unwrap_or(""), "") != "done" {
        set("dueComplete=false".into()).await?;
    }
    Ok(())
}

/// Sets card `card`'s name and description; its checklists stay as they are.
pub async fn trello_set_text(conf: &TrelloConf, token: &str, card: &str, title: &str, body: &str) -> Result<()> {
    check(trello_req(conf, token, reqwest::Method::PUT, &format!("/cards/{}", path_id(card)?)).json(&json!({ "name": title.trim(), "desc": body })).send().await?, "Trello").await?;
    Ok(())
}

/// Trello cards moved into a done list since `since`: on the picked boards, else the user's own moves.
pub async fn trello_done(conf: &TrelloConf, token: &str, since: DateTime<Utc>) -> Result<Vec<DoneTicket>> {
    let get = |path: String| trello_req(conf, token, reqwest::Method::GET, &path).send();
    let since = since.to_rfc3339_opts(SecondsFormat::Secs, true);
    let moves = |from: &str| format!("{from}/actions?filter=updateCard:idList&since={since}&limit=1000");
    let boards: Vec<&String> = conf.boards.iter().filter(|b| !b.is_empty()).collect();
    if boards.is_empty() {
        let me = check(get("/members/me?fields=fullName".into()).await?, "Trello").await?;
        let acts = check(get(moves("/members/me")).await?, "Trello").await?;
        return Ok(trello_moves(&acts, &HashMap::new(), "Trello · My cards", me["fullName"].as_str()));
    }
    let mut out = Vec::new();
    for b in boards {
        let board = check(get(format!("/boards/{b}?fields=name")).await?, "Trello").await?;
        let place = format!("Trello · {}", board["name"].as_str().unwrap_or(b));
        let cards = check(get(format!("/boards/{b}/cards/all?fields=name,shortLink,url&members=true&member_fields=fullName")).await?, "Trello").await?;
        let by_id: HashMap<&str, &Value> = cards.as_array().into_iter().flatten().filter_map(|c| Some((c["id"].as_str()?, c))).collect();
        let acts = check(get(moves(&format!("/boards/{b}"))).await?, "Trello").await?;
        out.extend(trello_moves(&acts, &by_id, &place, None));
    }
    Ok(out)
}

/// Each card's last move into a done list among Trello `actions`, as a done ticket of `place`. `me`: whose
/// moves these are, the assignee when the card's members are unknown.
fn trello_moves(actions: &Value, cards: &HashMap<&str, &Value>, place: &str, me: Option<&str>) -> Vec<DoneTicket> {
    let mut last: HashMap<String, DoneTicket> = HashMap::new();
    for a in actions.as_array().into_iter().flatten() {
        let d = &a["data"];
        let (Some(id), Some(at)) = (d["card"]["id"].as_str(), jira_date(&a["date"])) else { continue };
        if status_from_name(d["listAfter"]["name"].as_str().unwrap_or(""), "") != "done" || last.get(id).is_some_and(|t| t.done_at >= at) {
            continue;
        }
        let card = cards.get(id);
        let field = |k: &str| d["card"][k].as_str().or_else(|| card.and_then(|c| c[k].as_str())).unwrap_or("").to_string();
        let short = field("shortLink");
        let member = card.and_then(|c| c["members"][0]["fullName"].as_str()).or(me);
        last.insert(
            id.into(),
            DoneTicket {
                key: format!("#{short}"),
                title: field("name"),
                url: card.and_then(|c| c["url"].as_str()).map_or_else(|| format!("https://trello.com/c/{short}"), String::from),
                source: "trello".into(),
                place: place.into(),
                kind: "Card".into(),
                labels: Vec::new(),
                assignee: member.unwrap_or("Unassigned").into(),
                done_at: at,
                created: trello_id_date(id),
                points: None,
            },
        );
    }
    last.into_values().collect()
}

// ---------- Asana ----------

/// The option completing an Asana task, next to its project's sections.
const ASANA_DONE: &str = "completed";

/// The token of an Asana connection, renewed first when it came from "Sign in with Asana".
pub async fn asana_token(conf: &AsanaConf) -> Result<String> {
    oauth::token(&oauth::ASANA, &conf.secret(), conf.oauth).await
}

/// The user's name and workspaces. Also how a connection checks its token.
pub async fn asana_me(token: &str) -> Result<Value> {
    let res = http().get("https://app.asana.com/api/1.0/users/me?opt_fields=name,workspaces.name").bearer_auth(token).send().await?;
    if res.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(Error::Http("Asana rejected the token, or the session expired. Sign in with Asana again or paste a new personal access token".into()));
    }
    let v = check(res, "Asana").await?;
    let workspaces: Vec<Value> = v["data"]["workspaces"].as_array().into_iter().flatten().map(|w| json!({ "id": w["gid"], "name": w["name"] })).collect();
    Ok(json!({ "user": v["data"]["name"], "gid": v["data"]["gid"], "workspaces": workspaces }))
}

/// The workspace's active projects, by name, for picking one.
pub async fn asana_projects(token: &str, workspace: &str) -> Result<Vec<Value>> {
    let mut out = Vec::new();
    let mut offset: Option<String> = None;
    // shortcut: stops at 1000 projects, page further if someone's project is missing from the list.
    while out.len() < 1000 {
        let mut q = vec![("workspace", workspace), ("archived", "false"), ("opt_fields", "name"), ("limit", "100")];
        q.extend(offset.as_deref().map(|o| ("offset", o)));
        let v = check(http().get("https://app.asana.com/api/1.0/projects").query(&q).bearer_auth(token).send().await?, "Asana").await?;
        out.extend(v["data"].as_array().into_iter().flatten().map(|p| json!({ "id": p["gid"], "name": p["name"] })));
        offset = v["next_page"]["offset"].as_str().map(String::from);
        if offset.is_none() {
            break;
        }
    }
    out.sort_by_key(|p| p["name"].as_str().unwrap_or("").to_lowercase());
    Ok(out)
}

pub async fn asana(conf: &AsanaConf, token: &str) -> Result<Vec<Ticket>> {
    let api = "https://app.asana.com/api/1.0";
    let fields = "name,notes,completed,permalink_url,created_by.gid,assignee.name,assignee.photo.image_60x60,memberships.project.gid,memberships.section.name,custom_fields.name,custom_fields.display_value";
    // Each picked project's open tasks, or the user's own in the workspace when none is picked.
    let mut urls = Vec::new();
    for p in conf.projects.iter().filter(|p| !p.is_empty()) {
        let project = check(http().get(format!("{api}/projects/{p}?opt_fields=name")).bearer_auth(token).send().await?, "Asana").await;
        let name = project.ok().and_then(|v| v["data"]["name"].as_str().map(String::from)).unwrap_or_else(|| p.clone());
        urls.push((format!("{api}/projects/{p}/tasks?completed_since=now&opt_fields={fields}"), format!("Asana · {name}")));
    }
    if urls.is_empty() {
        urls.push((format!("{api}/tasks?assignee=me&workspace={}&completed_since=now&opt_fields={fields}", conf.workspace_gid), "Asana · My tasks".into()));
    }
    let mut lists = Vec::new();
    for (url, place) in urls {
        // shortcut: stops at 1000 tasks a list, page further if a project ever has more open ones.
        lists.push((json!({ "data": asana_tasks(&url, &[], token, 1000).await? }), place));
    }
    // Who the user is, to tell their own tasks; without it, every task arriving is news as before.
    let me = asana_me(token).await.ok().and_then(|v| v["gid"].as_str().map(String::from)).unwrap_or_default();
    Ok(asana_tickets(conf, &lists, &me))
}

/// The tasks of the list at `url`, asked with `query`, 100 at a time and about `cap` of them at most.
async fn asana_tasks(url: &str, query: &[(&str, String)], token: &str, cap: usize) -> Result<Vec<Value>> {
    let mut out = Vec::new();
    let mut offset: Option<String> = None;
    while out.len() < cap {
        let mut req = http().get(url).query(query).query(&[("limit", "100")]).bearer_auth(token);
        if let Some(o) = &offset {
            req = req.query(&[("offset", o)]);
        }
        let mut v = check(req.send().await?, "Asana").await?;
        out.extend(v["data"].as_array_mut().map(std::mem::take).unwrap_or_default());
        offset = v["next_page"]["offset"].as_str().map(String::from);
        if offset.is_none() {
            break;
        }
    }
    Ok(out)
}

/// Where task `t` sits, in the first of the picked projects that has it, else in its first project.
fn asana_place<'a>(conf: &AsanaConf, t: &'a Value) -> &'a Value {
    let places = || t["memberships"].as_array().into_iter().flatten();
    conf.projects.iter().find_map(|p| places().find(|m| m["project"]["gid"] == p.as_str())).or_else(|| places().next()).unwrap_or(&Value::Null)
}

/// Its section's name, none for the one Asana names itself in a project without sections.
fn asana_section(place: &Value) -> &str {
    place["section"]["name"].as_str().filter(|n| !["untitled section", "(no section)"].contains(&n.to_lowercase().as_str())).unwrap_or("")
}

/// Task lists from Asana, each with the place it was read from, as tickets. A task in several of
/// the picked projects is listed once, under the first.
fn asana_tickets(conf: &AsanaConf, lists: &[(Value, String)], me: &str) -> Vec<Ticket> {
    let mut out: Vec<Ticket> = Vec::new();
    for (v, place) in lists {
        for t in v["data"].as_array().into_iter().flatten() {
            if out.iter().any(|x| Some(x.id.as_str()) == t["gid"].as_str()) {
                continue;
            }
            let section = asana_section(asana_place(conf, t));
            let status = if t["completed"] == true { "done" } else { status_from_name(section, "") };
            out.push(Ticket {
                fix_versions: Vec::new(),
                labels: Vec::new(),
                // Asana's priority is a custom field, "Priority" in its templates.
                priority: t["custom_fields"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|f| f["name"].as_str().is_some_and(|n| ["priorit", "priorid", "優先", "优先"].iter().any(|w| n.to_lowercase().contains(w))))
                    .and_then(|f| f["display_value"].as_str())
                    .unwrap_or("")
                    .into(),
                time_remaining: String::new(),
                time_estimate: String::new(),
                parent_key: String::new(),
                parent_title: String::new(),
                parent_url: String::new(),
                sprint: String::new(),
        project_name: String::new(),
                project_url: String::new(),
                label_colors: BTreeMap::new(),
                // Full gid: a suffix collides across tasks, and the prefix
                // keeps it apart from Trello's `#` keys.
                key: format!("AS-{}", t["gid"].as_str().unwrap_or("")),
                old_key: None,
                id: t["gid"].as_str().unwrap_or("").into(),
                conn: conf.id.clone(),
                source: "asana".into(),
                title: t["name"].as_str().unwrap_or("").into(),
                kind: "Task".into(),
                status: status.into(),
                status_label: match section {
                    "" if status == "done" => "Completed".into(),
                    "" => "Open".into(),
                    s => s.into(),
                },
                assignee: t["assignee"]["name"].as_str().unwrap_or("Unassigned").into(),
                assignee_avatar: t["assignee"]["photo"]["image_60x60"].as_str().unwrap_or("").into(),
                mine: takes(&t["assignee"]["gid"].as_str().into_iter().collect::<Vec<_>>(), me),
                description: t["notes"].as_str().unwrap_or("").into(),
                doc: Value::Null,
                criteria: vec![],
                comments: 0,
                others_comment_at: None,
                by_me: !me.is_empty() && t["created_by"]["gid"].as_str() == Some(me),
                url: t["permalink_url"].as_str().unwrap_or("").into(),
                where_label: "Asana".into(),
                place: place.clone(),
            });
        }
    }
    out
}

/// The sections of the project the task's status is read from, and completing it.
pub async fn asana_statuses(conf: &AsanaConf, token: &str, task: &str) -> Result<Vec<StatusOption>> {
    let t = check(http().get(format!("https://app.asana.com/api/1.0/tasks/{task}?opt_fields=memberships.project.gid")).bearer_auth(token).send().await?, "Asana").await?;
    let mut out = Vec::new();
    if let Some(p) = asana_place(conf, &t["data"])["project"]["gid"].as_str() {
        let v = check(http().get(format!("https://app.asana.com/api/1.0/projects/{p}/sections?opt_fields=name")).bearer_auth(token).send().await?, "Asana").await?;
        out.extend(v["data"].as_array().into_iter().flatten().map(|s| {
            let name = s["name"].as_str().unwrap_or("");
            StatusOption { id: s["gid"].as_str().unwrap_or("").into(), name: name.into(), status: status_from_name(name, "") }
        }));
    }
    out.push(StatusOption { id: ASANA_DONE.into(), name: "Completed".into(), status: "done" });
    Ok(out)
}

/// Where to read Asana tasks from: the tasks URL, its extra query, and the place they show under.
type TaskList = (String, Vec<(&'static str, String)>, String);

/// Asana tasks completed since `since`: in the picked projects, else the user's own.
pub async fn asana_done(conf: &AsanaConf, token: &str, since: DateTime<Utc>) -> Result<Vec<DoneTicket>> {
    let api = "https://app.asana.com/api/1.0";
    let since_s = since.to_rfc3339_opts(SecondsFormat::Secs, true);
    let mut lists: Vec<TaskList> = Vec::new();
    for p in conf.projects.iter().filter(|p| !p.is_empty()) {
        let project = check(http().get(format!("{api}/projects/{p}?opt_fields=name")).bearer_auth(token).send().await?, "Asana").await;
        let name = project.ok().and_then(|v| v["data"]["name"].as_str().map(String::from)).unwrap_or_else(|| p.clone());
        lists.push((format!("{api}/projects/{p}/tasks"), Vec::new(), format!("Asana · {name}")));
    }
    if lists.is_empty() {
        lists.push((format!("{api}/tasks"), vec![("assignee", "me".into()), ("workspace", conf.workspace_gid.clone())], "Asana · My tasks".into()));
    }
    let mut out: Vec<DoneTicket> = Vec::new();
    for (url, extra, place) in lists {
        let mut q: Vec<(&str, String)> = vec![("completed_since", since_s.clone()), ("opt_fields", "name,completed,completed_at,created_at,permalink_url,assignee.name".into())];
        q.extend(extra);
        // shortcut: stops at 2000 tasks a list, page further if a busy project's weeks come out short.
        for t in asana_tasks(&url, &q, token, 2000).await? {
            let gid = t["gid"].as_str().unwrap_or("");
            let Some(at) = jira_date(&t["completed_at"]).filter(|at| t["completed"] == true && *at >= since) else { continue };
            if out.iter().any(|x| x.key.strip_prefix("AS-") == Some(gid)) {
                continue;
            }
            out.push(DoneTicket {
                key: format!("AS-{gid}"),
                title: t["name"].as_str().unwrap_or("").into(),
                url: t["permalink_url"].as_str().unwrap_or("").into(),
                source: "asana".into(),
                place: place.clone(),
                kind: "Task".into(),
                labels: Vec::new(),
                assignee: t["assignee"]["name"].as_str().unwrap_or("Unassigned").into(),
                done_at: at,
                created: jira_date(&t["created_at"]),
                points: None,
            });
        }
    }
    Ok(out)
}

/// Moves the task to section `to`, reopening it, or completes it.
pub async fn asana_set_status(token: &str, task: &str, to: &str) -> Result<()> {
    if to != ASANA_DONE {
        check(http().post(format!("https://app.asana.com/api/1.0/sections/{to}/addTask")).bearer_auth(token).json(&json!({ "data": { "task": task } })).send().await?, "Asana").await?;
    }
    check(http().put(format!("https://app.asana.com/api/1.0/tasks/{task}")).bearer_auth(token).json(&json!({ "data": { "completed": to == ASANA_DONE } })).send().await?, "Asana").await?;
    Ok(())
}

pub async fn asana_set_text(token: &str, task: &str, title: &str, body: &str) -> Result<()> {
    let data = json!({ "data": { "name": title.trim(), "notes": body } });
    check(http().put(format!("https://app.asana.com/api/1.0/tasks/{}", path_id(task)?)).bearer_auth(token).json(&data).send().await?, "Asana").await?;
    Ok(())
}

// ---------- Linear ----------

/// The Authorization header of a Linear connection: `Bearer` and the token of "Sign in with Linear", renewed first,
/// else the personal API key alone, which Linear takes without "Bearer".
pub async fn linear_token(conf: &LinearConf) -> Result<String> {
    let t = oauth::token(&oauth::LINEAR, &conf.secret(), conf.oauth).await?;
    Ok(if conf.oauth { format!("Bearer {t}") } else { t })
}

/// A Linear GraphQL call's `data`, `token` being the Authorization header. Linear answers a query it refuses with 200
/// and `errors`, so those fail too.
async fn linear_gql(token: &str, query: &str, variables: Value) -> Result<Value> {
    // Signed upload links: a picture from uploads.linear.app loads in the app with no token for an hour.
    let res = http().post("https://api.linear.app/graphql").header("Authorization", token).header("public-file-urls-expire-in", "3600").json(&json!({ "query": query, "variables": variables })).send().await?;
    let status = res.status();
    let text = res.text().await.unwrap_or_default();
    let mut v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if status == reqwest::StatusCode::UNAUTHORIZED || v["errors"][0]["extensions"]["code"] == "AUTHENTICATION_ERROR" {
        return Err(Error::Http("Linear rejected the API key, or the session expired. Sign in with Linear again or create a new key at linear.app/settings/account/security".into()));
    }
    if let Some(msg) = v["errors"][0]["message"].as_str() {
        return Err(Error::Http(format!("Linear: {msg}")));
    }
    parse(status, &text, "Linear")?;
    Ok(v["data"].take())
}

/// The user's name, the workspace's and its teams. Also how a connection checks its key.
pub async fn linear_me(token: &str) -> Result<Value> {
    let v = linear_gql(token, "{ viewer { name } organization { name } teams(first: 250) { nodes { key name } } }", json!({})).await?;
    let mut teams: Vec<Value> = v["teams"]["nodes"].as_array().into_iter().flatten().map(|t| json!({ "id": t["key"], "name": t["name"] })).collect();
    teams.sort_by_key(|t| t["name"].as_str().unwrap_or("").to_lowercase());
    Ok(json!({ "user": v["viewer"]["name"], "org": v["organization"]["name"], "teams": teams }))
}

/// The types of the workflow states an issue ends in.
const LINEAR_CLOSED: [&str; 3] = ["completed", "canceled", "duplicate"];

/// What a Linear issue is read with, for a `Ticket`.
const LINEAR_FIELDS: &str = "id identifier title description url priority priorityLabel state { name type } assignee { name isMe avatarUrl } creator { isMe } comments(last: 10) { nodes { createdAt user { isMe } } } team { name } labels(first: 10) { nodes { name color } } parent { identifier title url } project { name url } cycle { number name }";

/// The issues `filter` finds, last updated first, at most `cap` of them.
async fn linear_issues(token: &str, fields: &str, filter: Value, cap: usize) -> Result<Vec<Value>> {
    let query = format!("query($filter: IssueFilter, $after: String) {{ issues(filter: $filter, first: 100, after: $after, orderBy: updatedAt) {{ nodes {{ {fields} }} pageInfo {{ hasNextPage endCursor }} }} }}");
    let mut out = Vec::new();
    let mut after = Value::Null;
    loop {
        let mut v = linear_gql(token, &query, json!({ "filter": filter, "after": after })).await?;
        out.extend(v["issues"]["nodes"].as_array_mut().map(std::mem::take).unwrap_or_default());
        if v["issues"]["pageInfo"]["hasNextPage"] != true || out.len() >= cap {
            break;
        }
        after = v["issues"]["pageInfo"]["endCursor"].take();
    }
    out.truncate(cap);
    Ok(out)
}

/// `filters` together, in the connection's teams when it picked some.
fn linear_filter(conf: &LinearConf, mut filters: Vec<Value>) -> Value {
    if !conf.teams.is_empty() {
        filters.push(json!({ "team": { "key": { "in": conf.teams } } }));
    }
    json!({ "and": filters })
}

/// Open issues assigned to or created by the user, or unassigned, like Jira's default; `mine` = only assigned to the user.
/// `sprint`: the issues of the teams' active cycles instead, done ones included, like a Jira sprint.
pub async fn linear(conf: &LinearConf, token: &str, mine: bool, sprint: bool) -> Result<Vec<Ticket>> {
    let me = json!({ "assignee": { "isMe": { "eq": true } } });
    let mut filters = vec![if sprint { json!({ "cycle": { "isActive": { "eq": true } } }) } else { json!({ "state": { "type": { "nin": LINEAR_CLOSED } } }) }];
    if mine {
        filters.push(me);
    } else if !sprint {
        filters.push(json!({ "or": [me, { "creator": { "isMe": { "eq": true } } }, { "assignee": { "null": true } }] }));
    }
    let filter = linear_filter(conf, filters);
    Ok(linear_issues(token, LINEAR_FIELDS, filter, JIRA_CAP).await?.iter().map(|i| linear_ticket(conf, i)).collect())
}

/// Whether one of the connection's teams (every team when it picked none) has cycles turned on. Teams without them
/// have no sprint: "Active cycle" would show nothing of them.
pub async fn linear_cycles(conf: &LinearConf, token: &str) -> Result<bool> {
    let v = linear_gql(token, "{ teams(first: 250) { nodes { key cyclesEnabled } } }", json!({})).await?;
    Ok(linear_cycles_on(conf, &v["teams"]["nodes"]))
}

fn linear_cycles_on(conf: &LinearConf, teams: &Value) -> bool {
    teams.as_array().into_iter().flatten().any(|t| t["cyclesEnabled"] == true && (conf.teams.is_empty() || conf.teams.iter().any(|k| t["key"] == *k)))
}

/// One Linear issue by identifier (`ENG-123`), whatever its state or assignee; None when Linear has none.
pub async fn linear_issue(conf: &LinearConf, token: &str, key: &str) -> Result<Option<Ticket>> {
    let Some((team, number)) = key.split_once('-').and_then(|(t, n)| Some((t, n.parse::<u64>().ok()?))) else {
        return Ok(None);
    };
    let filter = linear_filter(conf, vec![json!({ "team": { "key": { "eqIgnoreCase": team } } }), json!({ "number": { "eq": number } })]);
    Ok(linear_issues(token, LINEAR_FIELDS, filter, 1).await?.first().map(|i| linear_ticket(conf, i)))
}

/// Jira's status category for a Linear workflow state type, for `status_from_name`.
fn linear_category(state_type: &str) -> &'static str {
    match state_type {
        t if LINEAR_CLOSED.contains(&t) => "done",
        "started" => "indeterminate",
        _ => "new",
    }
}

fn linear_ticket(conf: &LinearConf, i: &Value) -> Ticket {
    let state = i["state"]["name"].as_str().unwrap_or("");
    let team = format!("Linear · {}", i["team"]["name"].as_str().unwrap_or(""));
    Ticket {
        key: i["identifier"].as_str().unwrap_or("").into(),
        old_key: None,
        id: i["id"].as_str().unwrap_or("").into(),
        conn: conf.id.clone(),
        source: "linear".into(),
        title: i["title"].as_str().unwrap_or("").into(),
        kind: "Issue".into(),
        status: status_from_name(state, linear_category(i["state"]["type"].as_str().unwrap_or(""))).into(),
        status_label: state.into(),
        assignee: i["assignee"]["name"].as_str().unwrap_or("Unassigned").into(),
        assignee_avatar: i["assignee"]["avatarUrl"].as_str().unwrap_or("").into(),
        mine: i["assignee"]["isMe"] == true,
        description: i["description"].as_str().unwrap_or("").into(),
        doc: Value::Null,
        criteria: Vec::new(),
        comments: 0,
        // Bots and integrations have no user: someone else.
        others_comment_at: latest(i["comments"]["nodes"].as_array().into_iter().flatten().filter(|c| c["user"]["isMe"] != true).map(|c| &c["createdAt"])),
        by_me: i["creator"]["isMe"] == true,
        url: i["url"].as_str().unwrap_or("").into(),
        where_label: team.clone(),
        place: team,
        labels: linear_labels(i),
        fix_versions: Vec::new(),
        // 0 is "No priority".
        priority: if i["priority"].as_f64().unwrap_or(0.0) > 0.0 { i["priorityLabel"].as_str().unwrap_or("").into() } else { String::new() },
        time_remaining: String::new(),
        time_estimate: String::new(),
        parent_key: i["parent"]["identifier"].as_str().unwrap_or("").into(),
        parent_title: i["parent"]["title"].as_str().unwrap_or("").into(),
        parent_url: i["parent"]["url"].as_str().unwrap_or("").into(),
        sprint: i["cycle"]["name"].as_str().filter(|n| !n.is_empty()).map(String::from).or_else(|| i["cycle"]["number"].as_u64().map(|n| format!("Cycle {n}"))).unwrap_or_default(),
        project_name: i["project"]["name"].as_str().unwrap_or("").into(),
        project_url: i["project"]["url"].as_str().unwrap_or("").into(),
        label_colors: i["labels"]["nodes"].as_array().into_iter().flatten().filter_map(|l| Some((l["name"].as_str()?.into(), l["color"].as_str()?.into()))).collect(),
    }
}

fn linear_labels(i: &Value) -> Vec<String> {
    i["labels"]["nodes"].as_array().into_iter().flatten().filter_map(|l| l["name"].as_str().map(String::from)).collect()
}

/// The workflow states of the issue's team, in Linear's order.
pub async fn linear_statuses(token: &str, issue: &str) -> Result<Vec<StatusOption>> {
    let v = linear_gql(token, "query($id: String!) { issue(id: $id) { team { states { nodes { id name type position } } } } }", json!({ "id": issue })).await?;
    let order = ["triage", "backlog", "unstarted", "started", "completed", "canceled", "duplicate"];
    let rank = |s: &Value| order.iter().position(|t| s["type"] == *t).unwrap_or(order.len());
    let mut states: Vec<&Value> = v["issue"]["team"]["states"]["nodes"].as_array().into_iter().flatten().collect();
    states.sort_by(|a, b| rank(a).cmp(&rank(b)).then(a["position"].as_f64().unwrap_or(0.0).total_cmp(&b["position"].as_f64().unwrap_or(0.0))));
    Ok(states
        .into_iter()
        .map(|s| {
            let name = s["name"].as_str().unwrap_or("");
            StatusOption { id: s["id"].as_str().unwrap_or("").into(), name: name.into(), status: status_from_name(name, linear_category(s["type"].as_str().unwrap_or(""))) }
        })
        .collect())
}

pub async fn linear_set_status(token: &str, issue: &str, state: &str) -> Result<()> {
    let v = linear_gql(token, "mutation($id: String!, $state: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success } }", json!({ "id": issue, "state": state })).await?;
    if v["issueUpdate"]["success"] != true {
        return Err(Error::Http("Linear did not change the status".into()));
    }
    Ok(())
}

/// Linear's priorities, 0 being none, and the labels of the issue's team and workspace, groups first, one label per group.
pub async fn linear_fields(token: &str, issue: &str) -> Result<FieldOptions> {
    const LABEL: &str = "nodes { id name color isGroup parent { name } }";
    let query = format!("query($id: String!) {{ issue(id: $id) {{ team {{ cyclesEnabled labels(first: 250) {{ {LABEL} }} }} }} issueLabels(first: 250, filter: {{ team: {{ null: true }} }}) {{ {LABEL} }} }}");
    let v = linear_gql(token, &query, json!({ "id": issue })).await?;
    let priorities = ["None", "Urgent", "High", "Medium", "Low"].iter().enumerate();
    Ok(FieldOptions {
        priorities: priorities.map(|(i, n)| FieldOption { id: i.to_string(), name: (*n).into(), color: String::new(), group: String::new() }).collect(),
        types: Vec::new(),
        labels: linear_label_options(&[&v["issue"]["team"]["labels"]["nodes"], &v["issueLabels"]["nodes"]]),
        sprint: v["issue"]["team"]["cyclesEnabled"] == true,
        parent: true,
        estimate: false,
    })
}

/// Labels that can go on an issue (not the groups themselves), once each, ungrouped first, then by group and name.
fn linear_label_options(lists: &[&Value]) -> Vec<FieldOption> {
    let mut out: Vec<FieldOption> = Vec::new();
    for l in lists.iter().filter_map(|l| l.as_array()).flatten().filter(|l| l["isGroup"] != true) {
        let id = l["id"].as_str().unwrap_or("");
        if !id.is_empty() && !out.iter().any(|o| o.id == id) {
            let s = |v: &Value| v.as_str().unwrap_or("").to_string();
            out.push(FieldOption { id: id.into(), name: s(&l["name"]), color: s(&l["color"]), group: s(&l["parent"]["name"]) });
        }
    }
    out.sort_by_key(|o| (o.group.to_lowercase(), o.name.to_lowercase()));
    out
}

pub async fn linear_set_fields(token: &str, issue: &str, edit: &FieldEdit) -> Result<()> {
    let mut input = serde_json::Map::new();
    if let Some(p) = &edit.priority {
        let p: u8 = p.parse().map_err(|_| Error::Invalid(msg!("“{p}” is not a Linear priority", p)))?;
        input.insert("priority".into(), json!(p));
    }
    if let Some(ids) = &edit.labels {
        input.insert("labelIds".into(), json!(ids));
    }
    if let Some(c) = &edit.sprint {
        input.insert("cycleId".into(), id_or_null(c));
    }
    if let Some(p) = &edit.parent {
        input.insert("parentId".into(), id_or_null(p));
    }
    if input.is_empty() {
        return Ok(());
    }
    let v = linear_gql(token, "mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }", json!({ "id": issue, "input": input })).await?;
    if v["issueUpdate"]["success"] != true {
        return Err(Error::Http("Linear did not change the issue".into()));
    }
    Ok(())
}

pub async fn linear_set_text(token: &str, issue: &str, title: &str, body: &str) -> Result<()> {
    let input = json!({ "title": title.trim(), "description": body });
    let v = linear_gql(token, "mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }", json!({ "id": issue, "input": input })).await?;
    if v["issueUpdate"]["success"] != true {
        return Err(Error::Http("Linear did not change the issue".into()));
    }
    Ok(())
}

/// The cycles of the issue's team that haven't ended, in order, the active one marked.
pub async fn linear_cycle_choices(token: &str, issue: &str) -> Result<Vec<Choice>> {
    let q = "query($id: String!) { issue(id: $id) { team { cycles(first: 50, filter: { isPast: { eq: false } }) { nodes { id number name isActive startsAt } } } } }";
    let v = linear_gql(token, q, json!({ "id": issue })).await?;
    Ok(linear_cycles_from(&v["issue"]["team"]["cycles"]["nodes"]))
}

fn linear_cycles_from(nodes: &Value) -> Vec<Choice> {
    let mut cycles: Vec<&Value> = nodes.as_array().into_iter().flatten().collect();
    cycles.sort_by_key(|c| c["number"].as_u64());
    cycles
        .into_iter()
        .map(|c| Choice {
            id: c["id"].as_str().unwrap_or("").into(),
            key: String::new(),
            name: c["name"].as_str().filter(|n| !n.is_empty()).map(String::from).unwrap_or_else(|| format!("Cycle {}", c["number"].as_u64().unwrap_or(0))),
            note: if c["isActive"] == true { "Active".into() } else { jira_date(&c["startsAt"]).map(|d| format!("Starts {}", d.format("%b %-d"))).unwrap_or_default() },
        })
        .collect()
}

/// The open issues of the issue's team, last updated first, it left out.
pub async fn linear_parent_choices(token: &str, issue: &str) -> Result<Vec<Choice>> {
    // shortcut: the 250 last updated only; search Linear as the user types if a parent goes missing.
    let q = r#"query($id: String!) { issue(id: $id) { id team { issues(first: 250, orderBy: updatedAt, filter: { state: { type: { nin: ["completed", "canceled", "duplicate"] } } }) { nodes { id identifier title } } } } }"#;
    let v = linear_gql(token, q, json!({ "id": issue })).await?;
    let me = &v["issue"]["id"];
    Ok(v["issue"]["team"]["issues"]["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|i| i["id"] != *me)
        .map(|i| Choice { id: i["id"].as_str().unwrap_or("").into(), key: i["identifier"].as_str().unwrap_or("").into(), name: i["title"].as_str().unwrap_or("").into(), note: String::new() })
        .collect())
}

/// The issue's comment threads, oldest first: each top-level comment with its replies.
pub async fn linear_comments(token: &str, issue: &str) -> Result<Vec<TicketComment>> {
    const COMMENT: &str = "id body createdAt user { name } botActor { name } externalUser { name } reactions { emoji user { id name } externalUser { name } }";
    let query = format!("query($id: String!) {{ viewer {{ id }} issue(id: $id) {{ comments(first: 100, filter: {{ parent: {{ null: true }} }}) {{ nodes {{ {COMMENT} children(first: 50) {{ nodes {{ {COMMENT} }} }} }} }} }} }}");
    let v = linear_gql(token, &query, json!({ "id": issue })).await?;
    Ok(linear_threads(&v["issue"]["comments"]["nodes"], v["viewer"]["id"].as_str().unwrap_or("")))
}

/// When Linear issue `issue` was made and by whom (a person, an integration's user or a bot), and when it entered its state.
pub async fn linear_activity(token: &str, issue: &str) -> Result<TicketActivity> {
    let v = linear_gql(token, "query($id: String!) { issue(id: $id) { createdAt creator { name } externalUserCreator { name } botActor { name } stateHistory(first: 250) { nodes { startedAt endedAt } } } }", json!({ "id": issue })).await?;
    Ok(linear_activity_from(&v["issue"]))
}

fn linear_activity_from(i: &Value) -> TicketActivity {
    let created = jira_date(&i["createdAt"]);
    let spans: Vec<&Value> = i["stateHistory"]["nodes"].as_array().into_iter().flatten().collect();
    // The span still open is the state it is in; else the one that started last.
    let now = spans.iter().find(|s| s["endedAt"].is_null()).and_then(|s| jira_date(&s["startedAt"]));
    let name = [&i["creator"], &i["externalUserCreator"], &i["botActor"]].into_iter().find_map(|p| p["name"].as_str().filter(|n| !n.is_empty()));
    TicketActivity {
        created_at: created,
        created_by: name.unwrap_or("").into(),
        status_at: now.or_else(|| spans.iter().filter_map(|s| jira_date(&s["startedAt"])).max()).or(created),
    }
}

/// Posts `body` (Markdown) on the issue, as a reply under the thread that starts with `parent` when given.
pub async fn linear_add_comment(token: &str, issue: &str, body: &str, parent: Option<&str>) -> Result<()> {
    let input = json!({ "issueId": issue, "body": body, "parentId": parent });
    let v = linear_gql(token, "mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }", json!({ "input": input })).await?;
    if v["commentCreate"]["success"] != true {
        return Err(Error::Http("Linear did not post the comment".into()));
    }
    Ok(())
}

/// Leaves `emoji` (a character, or a name from [`CommentReaction::key`]) on comment `comment`, or takes the user's away.
pub async fn linear_react(token: &str, comment: &str, emoji: &str, add: bool) -> Result<()> {
    if add {
        let v = linear_gql(token, "mutation($input: ReactionCreateInput!) { reactionCreate(input: $input) { success } }", json!({ "input": { "commentId": comment, "emoji": emoji } })).await?;
        return if v["reactionCreate"]["success"] == true { Ok(()) } else { Err(Error::Http("Linear did not add the reaction".into())) };
    }
    // Linear stores the name ("+1"): the user's reactions under it, or under the character's name.
    let v = linear_gql(token, "query($id: String!) { viewer { id } comment(id: $id) { reactions { id emoji user { id } } } }", json!({ "id": comment })).await?;
    let me = &v["viewer"]["id"];
    let mine: Vec<&str> = v["comment"]["reactions"].as_array().into_iter().flatten().filter(|r| r["user"]["id"] == *me && r["emoji"] == emoji).filter_map(|r| r["id"].as_str()).collect();
    for id in mine {
        linear_gql(token, "mutation($id: String!) { reactionDelete(id: $id) { success } }", json!({ "id": id })).await?;
    }
    Ok(())
}

/// Uploads a file to Linear's storage for a comment to link, and returns its address there.
pub async fn linear_put_file(token: &str, name: &str, bytes: &[u8]) -> Result<String> {
    let mime = file_type(name, bytes);
    let q = "mutation($c: String!, $f: String!, $s: Int!) { fileUpload(contentType: $c, filename: $f, size: $s) { success uploadFile { uploadUrl assetUrl headers { key value } } } }";
    let v = linear_gql(token, q, json!({ "c": mime, "f": name, "s": bytes.len() })).await?;
    let f = &v["fileUpload"]["uploadFile"];
    let (Some(to), Some(asset)) = (f["uploadUrl"].as_str(), f["assetUrl"].as_str()) else {
        return Err(Error::Http(format!("Linear did not take {name}")));
    };
    // A signed storage link: Linear's headers sign it, the token stays home.
    let mut req = http().put(to).header("content-type", mime);
    for h in f["headers"].as_array().into_iter().flatten() {
        if let (Some(k), Some(val)) = (h["key"].as_str(), h["value"].as_str()) {
            req = req.header(k, val);
        }
    }
    let res = req.body(bytes.to_vec()).send().await?;
    if !res.status().is_success() {
        return Err(Error::Http(format!("Linear's storage refused {name} ({})", res.status())));
    }
    Ok(asset.into())
}

/// `me`: the viewer's id, whose reactions are the user's.
fn linear_threads(nodes: &Value, me: &str) -> Vec<TicketComment> {
    let mut out: Vec<TicketComment> = nodes
        .as_array()
        .into_iter()
        .flatten()
        .map(|c| {
            let s = |v: &Value| v.as_str().unwrap_or("").to_string();
            let author = [&c["user"]["name"], &c["botActor"]["name"], &c["externalUser"]["name"]].into_iter().find_map(|n| n.as_str()).unwrap_or("Unknown");
            // Linear names its emoji ("+1"); the page knows their characters.
            let reactions = grouped(c["reactions"].as_array().into_iter().flatten().map(|r| {
                let who = r["user"]["name"].as_str().or(r["externalUser"]["name"].as_str()).unwrap_or("");
                (r["emoji"].as_str().unwrap_or(""), "", who, !me.is_empty() && r["user"]["id"] == me)
            }));
            TicketComment { id: s(&c["id"]), author: author.into(), body: s(&c["body"]), doc: Value::Null, created_at: s(&c["createdAt"]), replies: linear_threads(&c["children"]["nodes"], me), reactions }
        })
        .collect();
    // Linear's dates are all ISO 8601 in UTC, so they sort as text.
    out.sort_by(|a, b| a.created_at.cmp(&b.created_at));
    out
}

/// Linear issues completed since `since`, in the picked teams, else every team. Canceled ones have no completion date.
pub async fn linear_done(conf: &LinearConf, token: &str, since: DateTime<Utc>) -> Result<Vec<DoneTicket>> {
    let filter = linear_filter(conf, vec![json!({ "completedAt": { "gte": since.to_rfc3339_opts(SecondsFormat::Secs, true) } })]);
    let fields = "identifier title url completedAt createdAt estimate assignee { name } team { name } labels(first: 10) { nodes { name } }";
    Ok(linear_issues(token, fields, filter, SPRINT_CAP)
        .await?
        .iter()
        .filter_map(|i| {
            Some(DoneTicket {
                key: i["identifier"].as_str()?.into(),
                title: i["title"].as_str().unwrap_or("").into(),
                url: i["url"].as_str().unwrap_or("").into(),
                source: "linear".into(),
                place: format!("Linear · {}", i["team"]["name"].as_str().unwrap_or("")),
                kind: "Issue".into(),
                labels: linear_labels(i),
                assignee: i["assignee"]["name"].as_str().unwrap_or("Unassigned").into(),
                done_at: jira_date(&i["completedAt"])?,
                created: jira_date(&i["createdAt"]),
                points: i["estimate"].as_f64(),
            })
        })
        .collect())
}

// ---------- GitHub Issues ----------

/// Most open issues listed per repository, last updated first.
const GITHUB_CAP: usize = 500;

/// `owner/repo`: a GitHub ticket's connection.
pub fn github_repo(gh: &GitHub) -> String {
    format!("{}/{}", gh.repo.owner, gh.repo.repo)
}

/// Owner and name of a GitHub ticket's connection (`owner/repo`), which comes from the UI: None unless both are plain
/// names, since `..` would climb out of /repos/ in the API URL.
pub fn github_conn(conn: &str) -> Option<(&str, &str)> {
    let ok = |s: &str| !matches!(s, "" | "." | "..") && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    conn.split_once('/').filter(|(o, r)| ok(o) && ok(r))
}

/// The repository's open issues, only those assigned to the user with `mine`.
pub async fn github(gh: &GitHub, mine: bool) -> Result<Vec<Ticket>> {
    let me = gh.me().await?;
    let mut filter = json!({ "states": ["OPEN"] });
    if mine {
        filter["assignee"] = me.as_str().into();
    }
    let repo = github_repo(gh);
    Ok(gh.issues(filter, GITHUB_CAP).await?.iter().map(|i| github_ticket(i, &repo, &me)).collect())
}

fn github_labels(issue: &Value) -> Vec<String> {
    issue["labels"]["nodes"].as_array().into_iter().flatten().filter_map(|l| l["name"].as_str().map(String::from)).collect()
}

/// The issue's type when the repository uses them, else Bug or Feature by its labels, else Issue.
fn github_kind(issue: &Value, labels: &[String]) -> String {
    if let Some(t) = issue["issueType"]["name"].as_str().filter(|t| !t.is_empty()) {
        return t.into();
    }
    let has = |words: &[&str]| labels.iter().any(|l| words.iter().any(|w| l.to_lowercase().contains(w)));
    if has(&["bug", "bogue", "defect", "regression", "fehler", "バグ", "不具合", "缺陷", "故障"]) {
        "Bug".into()
    } else if has(&["enhancement", "feat", "amélior", "fonctionnalit", "verbesserung", "mejora", "機能", "改善", "功能", "改进"]) {
        "Feature".into()
    } else {
        "Issue".into()
    }
}

fn github_assignee(issue: &Value) -> String {
    github_name(&issue["assignees"]["nodes"][0]).unwrap_or("Unassigned").into()
}

/// A GitHub user's name, else their login.
fn github_name(user: &Value) -> Option<&str> {
    user["name"].as_str().filter(|n| !n.is_empty()).or(user["login"].as_str())
}

/// A GitHub issue, as [`GitHub::issues`] reads them, as a ticket of `repo` (`owner/repo`). Its status is its column on
/// a project board, else open or closed.
pub fn github_ticket(i: &Value, repo: &str, me: &str) -> Ticket {
    let i = &user_first(i.clone(), "/assignees/nodes", "login", me);
    let number = i["number"].as_u64().unwrap_or(0);
    let labels = github_labels(i);
    let open = i["state"] != "CLOSED";
    let card = i["projectItems"]["nodes"].as_array().into_iter().flatten().find(|c| c["fieldValueByName"]["name"].is_string());
    let column = card.and_then(|c| c["fieldValueByName"]["name"].as_str());
    let (status, label) = match (open, column) {
        // Closed from its page, it can stay in the board's "In progress" column.
        (false, c) => ("done", c.filter(|c| status_from_name(c, "") == "done").unwrap_or("Closed")),
        (true, Some(c)) => (status_from_name(c, ""), c),
        (true, None) => ("todo", "Open"),
    };
    // The project board's Priority field, else a label that names one.
    let priority = i["projectItems"]["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .find_map(|c| c["priority"]["name"].as_str())
        .map_or_else(|| priority_label(labels.iter().map(String::as_str)), String::from);
    Ticket {
        key: format!("#{number}"),
        old_key: None,
        id: number.to_string(),
        conn: repo.into(),
        source: "github".into(),
        title: i["title"].as_str().unwrap_or("").into(),
        kind: github_kind(i, &labels),
        status: status.into(),
        status_label: label.into(),
        assignee: github_assignee(i),
        assignee_avatar: i["assignees"]["nodes"][0]["avatarUrl"].as_str().unwrap_or("").into(),
        mine: !me.is_empty() && i["assignees"]["nodes"].as_array().into_iter().flatten().any(|a| a["login"].as_str() == Some(me)),
        description: i["body"].as_str().unwrap_or("").into(),
        doc: Value::Null,
        criteria: Vec::new(),
        comments: i["comments"]["totalCount"].as_u64().unwrap_or(0) as u32,
        others_comment_at: latest(i["comments"]["nodes"].as_array().into_iter().flatten().filter(|c| me.is_empty() || c["author"]["login"].as_str() != Some(me)).map(|c| &c["createdAt"])),
        by_me: !me.is_empty() && i["author"]["login"].as_str() == Some(me),
        url: i["url"].as_str().unwrap_or("").into(),
        where_label: match card {
            Some(c) => format!("GitHub · {}", c["project"]["title"].as_str().unwrap_or(repo)),
            None => format!("GitHub · {repo}"),
        },
        place: format!("GitHub · {repo}"),
        labels,
        fix_versions: i["milestone"]["title"].as_str().map(String::from).into_iter().collect(),
        priority,
        time_remaining: String::new(),
        time_estimate: String::new(),
        parent_key: String::new(),
        parent_title: String::new(),
        parent_url: String::new(),
        sprint: String::new(),
        project_name: String::new(),
        project_url: String::new(),
        label_colors: BTreeMap::new(),
    }
}

/// The repository's issues closed as completed since `since`; those closed as not planned or duplicate did no work.
pub async fn github_done(gh: &GitHub, since: DateTime<Utc>) -> Result<Vec<DoneTicket>> {
    // `since` is when an issue was last updated, which closing it does.
    let filter = json!({ "states": ["CLOSED"], "since": since.to_rfc3339_opts(SecondsFormat::Secs, true) });
    let repo = github_repo(gh);
    Ok(gh.issues(filter, SPRINT_CAP).await?.iter().filter_map(|i| github_done_ticket(i, &repo, since)).collect())
}

fn github_done_ticket(i: &Value, repo: &str, since: DateTime<Utc>) -> Option<DoneTicket> {
    let done_at = jira_date(&i["closedAt"]).filter(|at| *at >= since)?;
    if matches!(i["stateReason"].as_str(), Some("NOT_PLANNED" | "DUPLICATE")) {
        return None;
    }
    let labels = github_labels(i);
    Some(DoneTicket {
        key: format!("#{}", i["number"].as_u64()?),
        title: i["title"].as_str().unwrap_or("").into(),
        url: i["url"].as_str().unwrap_or("").into(),
        source: "github".into(),
        place: format!("GitHub · {repo}"),
        kind: github_kind(i, &labels),
        labels,
        assignee: github_assignee(i),
        done_at,
        created: jira_date(&i["createdAt"]),
        points: None,
    })
}

/// The GitHub issue a branch is named after: `128-crash` (GitHub's "Create a branch"), `fix/128-crash`, or
/// `feat/128_crash` (a branch started from issue #128 here) → `#128`.
pub fn issue_key(branch: &str) -> Option<String> {
    let last = branch.rsplit('/').next()?;
    let digits = last.bytes().take_while(u8::is_ascii_digit).count();
    (digits > 0 && matches!(last.as_bytes().get(digits), Some(b'-' | b'_'))).then(|| format!("#{}", &last[..digits]))
}

/// Where GitHub issue `number` can go: the columns of the project boards it is on, and closed or open again.
pub async fn github_statuses(gh: &GitHub, number: u64) -> Result<Vec<StatusOption>> {
    let (open, cards) = gh.issue_cards(number).await?;
    let many = cards.len() > 1;
    let mut out: Vec<StatusOption> = Vec::new();
    for c in &cards {
        let p = &c["project"];
        for o in p["field"]["options"].as_array().into_iter().flatten() {
            let name = o["name"].as_str().unwrap_or("");
            let ids = [&p["id"], &c["id"], &p["field"]["id"], &o["id"]].map(|v| v.as_str().unwrap_or(""));
            out.push(StatusOption {
                id: ids.join("|"),
                name: if many { format!("{} · {name}", p["title"].as_str().unwrap_or("")) } else { name.into() },
                status: status_from_name(name, ""),
            });
        }
    }
    out.push(if open { StatusOption { id: "close".into(), name: "Closed".into(), status: "done" } } else { StatusOption { id: "reopen".into(), name: "Open".into(), status: "todo" } });
    Ok(out)
}

/// Moves GitHub issue `number` to `to`, one of [`github_statuses`].
pub async fn github_set_status(gh: &GitHub, number: u64, to: &str) -> Result<()> {
    if to == "close" || to == "reopen" {
        return gh.set_issue_open(number, to == "reopen").await;
    }
    match to.split('|').collect::<Vec<_>>()[..] {
        [project, item, field, option] => gh.set_card_field(project, item, field, option).await,
        _ => Err(Error::Invalid(msg!("unknown GitHub status {to}", to))),
    }
}

/// Ticket keys mentioned in text ("ATL-212", "Refs ATL-212").
pub fn extract_keys(text: &str) -> Vec<String> {
    // Branch names put an underscore after the key (`feat/ATL-212_login`), and `_` is a word character.
    let re = regex::Regex::new(r"\b([A-Z][A-Z0-9]{1,9}-\d+)(?:_|\b)").expect("regex");
    const NOT_TICKETS: &[&str] = &["UTF", "ISO", "SHA", "RFC", "HTTP", "TLS", "AES", "CVE", "MD", "X"];
    let mut v: Vec<String> = Vec::new();
    for c in re.captures_iter(text) {
        let k = &c[1];
        let prefix = k.split('-').next().unwrap_or("");
        if !NOT_TICKETS.contains(&prefix) && !v.iter().any(|x| x == k) {
            v.push(k.to_string());
        }
    }
    v
}

// ---------- Comments and pictures ----------

/// A file's type for an upload: a picture's from its first bytes, else from its extension.
fn file_type(name: &str, bytes: &[u8]) -> &'static str {
    if let Some(t) = crate::net::sniff(bytes) {
        return t;
    }
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "txt" | "log" => "text/plain",
        "md" => "text/markdown",
        "csv" => "text/csv",
        "json" | "har" => "application/json",
        "zip" => "application/zip",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        _ => "application/octet-stream",
    }
}

/// A multipart/form-data body: `fields`, then the file `bytes` named `name` as field `field`; with its Content-Type.
fn form(fields: &[(&str, &str)], field: &str, name: &str, bytes: &[u8]) -> (String, Vec<u8>) {
    let boundary = format!("gitnetix-{}-{}", crate::store::new_id(), bytes.len());
    let mut body = Vec::with_capacity(bytes.len() + 512);
    for (k, v) in fields {
        body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n").as_bytes());
    }
    // A quote or line break in the name would end the header early.
    let safe: String = name.chars().map(|c| if c == '"' || c.is_control() { '_' } else { c }).collect();
    body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"{safe}\"\r\nContent-Type: {}\r\n\r\n", file_type(name, bytes)).as_bytes());
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    (format!("multipart/form-data; boundary={boundary}"), body)
}

/// A comment with no replies, as GitHub, Jira, Trello and Asana have them.
fn flat_comment(id: &Value, author: &Value, body: String, created_at: String) -> TicketComment {
    let id = id.as_str().map(String::from).unwrap_or_else(|| id.to_string());
    TicketComment { id, author: author.as_str().unwrap_or("Unknown").into(), body, doc: Value::Null, created_at, replies: Vec::new(), reactions: Vec::new() }
}

/// The Jira issue's comments, oldest first, each with its ADF in `doc`.
// shortcut: the first 100 comments only, page with startAt if a ticket ever has more.
pub async fn jira_comments(conf: &JiraConf, token: &str, key: &str) -> Result<Vec<TicketComment>> {
    let res = jira_req(conf, token, reqwest::Method::GET, &format!("/rest/api/3/issue/{key}/comment?orderBy=created&maxResults=100")).send().await?;
    let v = check(res, "Jira").await?;
    Ok(v["comments"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|c| {
            let mut body = String::new();
            adf_text(&c["body"], &mut body, &mut Vec::new());
            let created = jira_date(&c["created"]).map(|d| d.to_rfc3339()).unwrap_or_default();
            TicketComment { doc: c["body"].clone(), ..flat_comment(&c["id"], &c["author"]["displayName"], body, created) }
        })
        .collect())
}

/// The Trello card's comments, oldest first.
pub async fn trello_comments(conf: &TrelloConf, token: &str, card: &str) -> Result<Vec<TicketComment>> {
    let card = path_id(card)?;
    // The card with its comments and their reactions in one request; who the user is, to mark theirs.
    let path = format!("/cards/{card}?fields=id&actions=commentCard&actions_limit=1000&action_reactions=true");
    let (v, me) = tokio::join!(async { check(trello_req(conf, token, reqwest::Method::GET, &path).send().await?, "Trello").await }, trello_me(conf, token));
    let me = me.unwrap_or_default();
    // Trello lists the newest first.
    let mut out: Vec<TicketComment> = v?["actions"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|a| {
            let rx = a["reactions"].as_array().into_iter().flatten().map(|r| {
                let e = &r["emoji"];
                (e["shortName"].as_str().or(e["native"].as_str()).unwrap_or(""), e["native"].as_str().unwrap_or(""), r["member"]["fullName"].as_str().unwrap_or(""), !me.is_empty() && r["idMember"] == me.as_str())
            });
            TicketComment { reactions: grouped(rx), ..flat_comment(&a["id"], &a["memberCreator"]["fullName"], a["data"]["text"].as_str().unwrap_or("").into(), a["date"].as_str().unwrap_or("").into()) }
        })
        .collect();
    out.reverse();
    Ok(out)
}

/// The signed-in Trello member's id.
async fn trello_me(conf: &TrelloConf, token: &str) -> Result<String> {
    let v = check(trello_req(conf, token, reqwest::Method::GET, "/members/me?fields=id").send().await?, "Trello").await?;
    Ok(v["id"].as_str().unwrap_or("").into())
}

/// Leaves `emoji` (a character, or Trello's short name from [`CommentReaction::key`]) on comment `action`, or takes the
/// user's away.
// shortcut: which of native, unified and shortName Trello needs alone isn't documented; untested against Trello itself.
pub async fn trello_react(conf: &TrelloConf, token: &str, action: &str, emoji: &str, add: bool) -> Result<()> {
    let path = format!("/actions/{}/reactions", path_id(action)?);
    if add {
        let named = emoji.chars().all(|c| c.is_ascii_alphanumeric() || "_+-".contains(c));
        let unified = emoji.chars().map(|c| format!("{:X}", c as u32)).collect::<Vec<_>>().join("-");
        let body = if named { json!({ "shortName": emoji }) } else { json!({ "native": emoji, "unified": unified }) };
        return done(trello_req(conf, token, reqwest::Method::POST, &path).json(&body).send().await?, "Trello").await;
    }
    let me = trello_me(conf, token).await?;
    let list = check(trello_req(conf, token, reqwest::Method::GET, &format!("{path}?member=false")).send().await?, "Trello").await?;
    let mine = list.as_array().into_iter().flatten().filter(|r| r["idMember"] == me.as_str() && (r["emoji"]["shortName"] == emoji || r["emoji"]["native"] == emoji));
    for id in mine.filter_map(|r| r["id"].as_str()) {
        done(trello_req(conf, token, reqwest::Method::DELETE, &format!("{path}/{}", path_id(id)?)).send().await?, "Trello").await?;
    }
    Ok(())
}

/// Attaches a file to card `card` and returns its address on Trello.
pub async fn trello_attach(conf: &TrelloConf, token: &str, card: &str, name: &str, bytes: &[u8]) -> Result<String> {
    let (kind, body) = form(&[("name", name)], "file", name, bytes);
    let res = trello_req(conf, token, reqwest::Method::POST, &format!("/cards/{}/attachments", path_id(card)?)).header(reqwest::header::CONTENT_TYPE, kind).body(body).send().await?;
    let v = check(res, "Trello").await?;
    // The attachment, or a list of one.
    let a = if v.is_array() { &v[0] } else { &v };
    a["url"].as_str().map(String::from).ok_or_else(|| Error::Http(format!("Trello did not take {name}")))
}

/// Posts `text` as a comment on card `card`.
pub async fn trello_add_comment(conf: &TrelloConf, token: &str, card: &str, text: &str) -> Result<()> {
    done(trello_req(conf, token, reqwest::Method::POST, &format!("/cards/{}/actions/comments", path_id(card)?)).query(&[("text", text)]).send().await?, "Trello").await
}

/// The Asana task's comments, oldest first: its stories that are comments, not changes.
pub async fn asana_comments(token: &str, task: &str) -> Result<Vec<TicketComment>> {
    let url = format!("https://app.asana.com/api/1.0/tasks/{task}/stories?opt_fields=resource_subtype,text,created_by.name,created_at&limit=100");
    let v = check(http().get(url).bearer_auth(token).send().await?, "Asana").await?;
    Ok(v["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|s| s["resource_subtype"] == "comment_added")
        .map(|s| flat_comment(&s["gid"], &s["created_by"]["name"], s["text"].as_str().unwrap_or("").into(), s["created_at"].as_str().unwrap_or("").into()))
        .collect())
}

/// Attaches a file to task `task` and returns its lasting address (it opens for people signed in to Asana).
pub async fn asana_attach(token: &str, task: &str, name: &str, bytes: &[u8]) -> Result<String> {
    // Asana reads a name beyond ASCII percent-encoded.
    let encoded: String = name.bytes().map(|b| if b.is_ascii() && b != b'%' { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
    let (kind, body) = form(&[("parent", path_id(task)?)], "file", &encoded, bytes);
    let res = http().post("https://app.asana.com/api/1.0/attachments").bearer_auth(token).header(reqwest::header::CONTENT_TYPE, kind).body(body).send().await?;
    let v = check(res, "Asana").await?;
    v["data"]["permanent_url"].as_str().map(String::from).ok_or_else(|| Error::Http(format!("Asana did not take {name}")))
}

/// Posts `text` (plain text) as a comment on task `task`.
pub async fn asana_add_comment(token: &str, task: &str, text: &str) -> Result<()> {
    let url = format!("https://app.asana.com/api/1.0/tasks/{}/stories", path_id(task)?);
    done(http().post(url).bearer_auth(token).json(&json!({ "data": { "text": text } })).send().await?, "Asana").await
}

/// Attaches a file to issue `key` and returns its address on the site, which opens with the browser's Jira session.
pub async fn jira_attach(conf: &JiraConf, token: &str, key: &str, name: &str, bytes: &[u8]) -> Result<String> {
    let (kind, body) = form(&[], "file", name, bytes);
    let res = jira_req(conf, token, reqwest::Method::POST, &format!("/rest/api/3/issue/{}/attachments", path_id(key)?))
        // Jira refuses an upload without it (its cross-site request check).
        .header("X-Atlassian-Token", "no-check")
        .header(reqwest::header::CONTENT_TYPE, kind)
        .body(body)
        .send()
        .await?;
    let v = check(res, "Jira").await?;
    let id = v[0]["id"].as_str().ok_or_else(|| Error::Http(format!("Jira did not take {name}")))?;
    Ok(format!("{}/rest/api/3/attachment/content/{id}", conf.base_url.trim_end_matches('/')))
}

/// Posts `text` as a comment on issue `key`, its links as links.
pub async fn jira_add_comment(conf: &JiraConf, token: &str, key: &str, text: &str) -> Result<()> {
    let path = format!("/rest/api/3/issue/{}/comment", path_id(key)?);
    done(jira_req(conf, token, reqwest::Method::POST, &path).json(&json!({ "body": adf_doc(text) })).send().await?, "Jira").await
}

/// Text as Atlassian Document Format: a paragraph per block between blank lines, its line breaks kept, and its links
/// (Markdown's `[text](url)` and bare web addresses) as links.
fn adf_doc(text: &str) -> Value {
    let blocks = text.replace('\r', "");
    let paragraphs: Vec<Value> = blocks
        .split("\n\n")
        .filter(|b| !b.trim().is_empty())
        .map(|b| {
            let mut content = Vec::new();
            for (i, line) in b.trim_matches('\n').split('\n').enumerate() {
                if i > 0 {
                    content.push(json!({ "type": "hardBreak" }));
                }
                content.extend(adf_links(line, &[]));
            }
            json!({ "type": "paragraph", "content": content })
        })
        .collect();
    json!({ "type": "doc", "version": 1, "content": paragraphs })
}

/// `line` as ADF text nodes with `marks`, its links (Markdown's `[text](url)` and bare web addresses) as links.
fn adf_links(line: &str, marks: &[Value]) -> Vec<Value> {
    static LINK: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let link = LINK.get_or_init(|| regex::Regex::new(r"\[([^\]]+)\]\((https?://[^\s)]+)\)|https?://[^\s<>()\[\]]+").expect("regex"));
    let text_node = |t: &str, href: Option<&str>| {
        let mut m = marks.to_vec();
        m.extend(href.map(|h| json!({ "type": "link", "attrs": { "href": h } })));
        if m.is_empty() { json!({ "type": "text", "text": t }) } else { json!({ "type": "text", "text": t, "marks": m }) }
    };
    let mut content = Vec::new();
    let mut at = 0;
    for m in link.captures_iter(line) {
        let whole = m.get(0).expect("match");
        if whole.start() > at {
            content.push(text_node(&line[at..whole.start()], None));
        }
        match (m.get(1), m.get(2)) {
            (Some(t), Some(h)) => content.push(text_node(t.as_str(), Some(h.as_str()))),
            // A bare address leaves the sentence's punctuation out.
            _ => {
                let url = whole.as_str().trim_end_matches(['.', ',', ';', ':', '!', '?']);
                content.push(text_node(url, Some(url)));
                if url.len() < whole.len() {
                    content.push(text_node(&whole.as_str()[url.len()..], None));
                }
            }
        }
        at = whole.end();
    }
    if at < line.len() {
        content.push(text_node(&line[at..], None));
    }
    content
}

/// The GitHub issue's comments, oldest first.
pub async fn github_comments(gh: &GitHub, number: u64) -> Result<Vec<TicketComment>> {
    Ok(gh
        .issue_thread(number)
        .await?
        .into_iter()
        .map(|c| TicketComment {
            reactions: c.reactions.into_iter().map(|r| CommentReaction { key: r.content, emoji: r.emoji, count: r.count, mine: r.mine, people: Vec::new() }).collect(),
            ..flat_comment(&json!(c.id), &json!(c.author), c.body, c.created_at)
        })
        .collect())
}

/// Leaves `emoji` (one of GitHub's eight, as a character or its name) on issue comment `comment`, or takes the user's away.
pub async fn github_react(gh: &GitHub, comment: &str, emoji: &str, add: bool) -> Result<()> {
    let content = crate::providers::github::EMOJI.iter().find(|(c, e)| *c == emoji || *e == emoji).map(|(c, _)| *c);
    let content = content.ok_or_else(|| Error::Invalid(msg!("GitHub only takes {emoji}", emoji = crate::providers::github::EMOJI.iter().map(|(_, e)| *e).collect::<Vec<_>>().join(" "))))?;
    gh.react(comment, content, add).await
}

// ---------- Assignees ----------

/// People a ticket can be assigned to, from (id, name) pairs, by name; a pair missing either is left out.
fn people<'a>(list: impl Iterator<Item = (&'a str, &'a str)>) -> Vec<FieldOption> {
    let mut out: Vec<FieldOption> = list.filter(|(id, name)| !id.is_empty() && !name.is_empty()).map(|(id, name)| FieldOption { id: id.into(), name: name.into(), color: String::new(), group: String::new() }).collect();
    out.sort_by_key(|o| o.name.to_lowercase());
    out
}

/// `to` as a JSON id, null (nobody) when empty.
fn id_or_null(to: &str) -> Value {
    if to.is_empty() { Value::Null } else { to.into() }
}

/// The active people Jira lets ticket `key` be assigned to.
pub async fn jira_assignees(conf: &JiraConf, token: &str, key: &str) -> Result<Vec<FieldOption>> {
    // shortcut: Jira sends 1000 people at most, search by name as typed if a site ever has more who can be assigned.
    let req = jira_req(conf, token, reqwest::Method::GET, "/rest/api/3/user/assignable/search").query(&[("issueKey", path_id(key)?), ("maxResults", "1000")]);
    let v = check(req.send().await?, "Jira").await?;
    Ok(jira_people(&v))
}

fn jira_people(users: &Value) -> Vec<FieldOption> {
    people(users.as_array().into_iter().flatten().filter(|u| u["active"] != false).map(|u| (u["accountId"].as_str().unwrap_or(""), u["displayName"].as_str().unwrap_or(""))))
}

/// Assigns ticket `key` to account `to`, or to nobody when `to` is empty.
pub async fn jira_set_assignee(conf: &JiraConf, token: &str, key: &str, to: &str) -> Result<()> {
    let path = format!("/rest/api/3/issue/{}/assignee", path_id(key)?);
    jira_write(jira_req(conf, token, reqwest::Method::PUT, &path).json(&json!({ "accountId": id_or_null(to) }))).await
}

/// The members of the card's board.
pub async fn trello_assignees(conf: &TrelloConf, token: &str, card: &str) -> Result<Vec<FieldOption>> {
    let board = trello_board(conf, token, path_id(card)?).await?;
    let v = check(trello_req(conf, token, reqwest::Method::GET, &format!("/boards/{}/members?fields=fullName,username", path_id(&board)?)).send().await?, "Trello").await?;
    Ok(people(v.as_array().into_iter().flatten().map(|m| (m["id"].as_str().unwrap_or(""), m["fullName"].as_str().filter(|n| !n.is_empty()).or(m["username"].as_str()).unwrap_or("")))))
}

/// Makes member `to` the card's only member, or leaves it with none when `to` is empty.
pub async fn trello_set_assignee(conf: &TrelloConf, token: &str, card: &str, to: &str) -> Result<()> {
    check(trello_req(conf, token, reqwest::Method::PUT, &format!("/cards/{}", path_id(card)?)).query(&[("idMembers", to)]).send().await?, "Trello").await?;
    Ok(())
}

/// The users of the task's workspace.
pub async fn asana_assignees(token: &str, task: &str) -> Result<Vec<FieldOption>> {
    let api = "https://app.asana.com/api/1.0";
    let t = check(http().get(format!("{api}/tasks/{}?opt_fields=workspace", path_id(task)?)).bearer_auth(token).send().await?, "Asana").await?;
    let workspace = t["data"]["workspace"]["gid"].as_str().unwrap_or("");
    let mut users = Vec::new();
    let mut offset: Option<String> = None;
    // shortcut: stops at 1000 people, page further if a workspace ever has more.
    while users.len() < 1000 {
        let mut q = vec![("workspace", workspace), ("opt_fields", "name"), ("limit", "100")];
        q.extend(offset.as_deref().map(|o| ("offset", o)));
        let v = check(http().get(format!("{api}/users")).query(&q).bearer_auth(token).send().await?, "Asana").await?;
        users.extend(v["data"].as_array().cloned().unwrap_or_default());
        offset = v["next_page"]["offset"].as_str().map(String::from);
        if offset.is_none() {
            break;
        }
    }
    Ok(people(users.iter().map(|u| (u["gid"].as_str().unwrap_or(""), u["name"].as_str().unwrap_or("")))))
}

/// Assigns the task to user `to`, or to nobody when `to` is empty.
pub async fn asana_set_assignee(token: &str, task: &str, to: &str) -> Result<()> {
    let url = format!("https://app.asana.com/api/1.0/tasks/{}", path_id(task)?);
    check(http().put(url).bearer_auth(token).json(&json!({ "data": { "assignee": id_or_null(to) } })).send().await?, "Asana").await?;
    Ok(())
}

/// The active members of the issue's team.
pub async fn linear_assignees(token: &str, issue: &str) -> Result<Vec<FieldOption>> {
    // shortcut: the first 250 members, page further if a team ever has more.
    let v = linear_gql(token, "query($id: String!) { issue(id: $id) { team { members(first: 250) { nodes { id name active } } } } }", json!({ "id": issue })).await?;
    let members = v["issue"]["team"]["members"]["nodes"].as_array().cloned().unwrap_or_default();
    Ok(people(members.iter().filter(|m| m["active"] != false).map(|m| (m["id"].as_str().unwrap_or(""), m["name"].as_str().unwrap_or("")))))
}

/// Assigns the issue to user `to`, or to nobody when `to` is empty.
pub async fn linear_set_assignee(token: &str, issue: &str, to: &str) -> Result<()> {
    let v = linear_gql(token, "mutation($id: String!, $to: String) { issueUpdate(id: $id, input: { assigneeId: $to }) { success } }", json!({ "id": issue, "to": id_or_null(to) })).await?;
    if v["issueUpdate"]["success"] != true {
        return Err(Error::Http("Linear did not change the assignee".into()));
    }
    Ok(())
}

/// The people the repository's issues can be assigned to, by login.
pub async fn github_assignees(gh: &GitHub) -> Result<Vec<FieldOption>> {
    let users = gh.assignable_users().await?;
    Ok(people(users.iter().map(|u| (u["login"].as_str().unwrap_or(""), github_name(u).unwrap_or("")))))
}

/// A ticket id that goes into a tracker's URL path, from the UI: letters, digits and `-` only, so it can't reach
/// another endpoint with the user's sign-in.
fn path_id(id: &str) -> Result<&str> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(Error::Invalid(msg!("“{id}” is not a ticket id", id)));
    }
    Ok(id)
}

/// When a Trello id was made: it starts with that second, in hex.
fn trello_id_date(id: &str) -> Option<DateTime<Utc>> {
    id.get(..8).and_then(|h| i64::from_str_radix(h, 16).ok()).and_then(|secs| DateTime::from_timestamp(secs, 0))
}

/// When Jira issue `key` was opened, by its reporter (else its creator), and when it last changed status.
pub async fn jira_activity(conf: &JiraConf, token: &str, key: &str) -> Result<TicketActivity> {
    let key = path_id(key)?;
    let path = format!("/rest/api/3/issue/{key}?fields=created,reporter,creator,statuscategorychangedate");
    let issue = check(jira_req(conf, token, reqwest::Method::GET, &path).send().await?, "Jira").await?;
    // Status changes only: in bulk when the site has that API, else from the issue's own changelog.
    let none = HashMap::new();
    let changes = match jira_bulk_history(conf, token, &[key.to_string()], &none).await {
        Ok(found) => found.into_values().flatten().collect(),
        Err(_) => jira_issue_history(conf, token, key, &none).await.1,
    };
    Ok(jira_activity_from(&issue["fields"], &changes))
}

fn jira_activity_from(fields: &Value, changes: &[StatusChange]) -> TicketActivity {
    let created = jira_date(&fields["created"]);
    let who = |p: &Value| p["displayName"].as_str().filter(|n| !n.is_empty()).map(String::from);
    TicketActivity {
        created_at: created,
        created_by: who(&fields["reporter"]).or_else(|| who(&fields["creator"])).unwrap_or_default(),
        // No change read: when it last changed status category, which Jira keeps, else since it was opened.
        status_at: changes.iter().map(|c| c.at).max().or_else(|| jira_date(&fields["statuscategorychangedate"])).or(created),
    }
}

/// When Trello card `card` was made and by whom, and when it last moved to another list.
pub async fn trello_activity(conf: &TrelloConf, token: &str, card: &str) -> Result<TicketActivity> {
    let card = path_id(card)?;
    // Newest first: its moves between lists and boards, and how it came to be.
    let path = format!("/cards/{card}/actions?filter=createCard,copyCard,convertToCardFromCheckItem,moveCardToBoard,updateCard:idList&limit=50&memberCreator_fields=fullName");
    let actions = check(trello_req(conf, token, reqwest::Method::GET, &path).send().await?, "Trello").await?;
    Ok(trello_activity_from(card, &actions))
}

fn trello_activity_from(card: &str, actions: &Value) -> TicketActivity {
    let all: Vec<&Value> = actions.as_array().into_iter().flatten().collect();
    let made = all.iter().find(|a| matches!(a["type"].as_str(), Some("createCard" | "copyCard" | "convertToCardFromCheckItem")));
    let created = trello_id_date(card);
    TicketActivity {
        created_at: created,
        created_by: made.and_then(|a| a["memberCreator"]["fullName"].as_str()).unwrap_or("").into(),
        // Its status is its list: the newest of these put it there.
        status_at: all.first().and_then(|a| jira_date(&a["date"])).or(created),
    }
}

/// When Asana task `task` was made and by whom, and when it last moved section or was completed or reopened.
pub async fn asana_activity(token: &str, task: &str) -> Result<TicketActivity> {
    let api = "https://app.asana.com/api/1.0";
    let task = path_id(task)?;
    let t = check(http().get(format!("{api}/tasks/{task}?opt_fields=created_at,created_by.name,completed,completed_at")).bearer_auth(token).send().await?, "Asana").await?;
    // Its stories, oldest first, a page at a time.
    let mut stories = Vec::new();
    let mut offset: Option<String> = None;
    // shortcut: reads 1000 stories at most, page further if a task's move comes out missing.
    for _ in 0..10 {
        let mut q: Vec<(&str, String)> = vec![("opt_fields", "resource_subtype,created_at".into()), ("limit", "100".into())];
        q.extend(offset.take().map(|o| ("offset", o)));
        let v = check(http().get(format!("{api}/tasks/{task}/stories")).query(&q).bearer_auth(token).send().await?, "Asana").await?;
        stories.extend(v["data"].as_array().cloned().unwrap_or_default());
        offset = v["next_page"]["offset"].as_str().map(String::from);
        if offset.is_none() {
            break;
        }
    }
    Ok(asana_activity_from(&t["data"], &stories))
}

fn asana_activity_from(task: &Value, stories: &[Value]) -> TicketActivity {
    let created = jira_date(&task["created_at"]);
    // Its status is its section, or completed.
    let moved = stories
        .iter()
        .filter(|s| matches!(s["resource_subtype"].as_str(), Some("section_changed" | "marked_complete" | "marked_incomplete")))
        .filter_map(|s| jira_date(&s["created_at"]))
        .max();
    let done = if task["completed"] == true { jira_date(&task["completed_at"]) } else { None };
    TicketActivity { created_at: created, created_by: task["created_by"]["name"].as_str().unwrap_or("").into(), status_at: done.or(moved).or(created) }
}

/// When GitHub issue `number` was opened and by whom, and when it got its status: closed, its board's Status set, else reopened.
pub async fn github_activity(gh: &GitHub, number: u64) -> Result<TicketActivity> {
    Ok(github_activity_from(&gh.issue_activity(number).await?))
}

fn github_activity_from(i: &Value) -> TicketActivity {
    let created = jira_date(&i["createdAt"]);
    // As `github_ticket` reads the status: closed, else its column on a project board, else open.
    let column = i["projectItems"]["nodes"].as_array().into_iter().flatten().find(|c| c["fieldValueByName"]["name"].is_string());
    let status_at = if i["state"] == "CLOSED" {
        jira_date(&i["closedAt"])
    } else {
        column.and_then(|c| jira_date(&c["fieldValueByName"]["updatedAt"])).or_else(|| jira_date(&i["timelineItems"]["nodes"][0]["createdAt"]))
    };
    let a = &i["author"];
    TicketActivity {
        created_at: created,
        created_by: a["name"].as_str().filter(|n| !n.is_empty()).or(a["login"].as_str()).unwrap_or("").into(),
        status_at: status_at.or(created),
    }
}

/// A picture on the Jira site, as a data: URL: a link to the site, else the name of one of the issue's attachments, which
/// is all a picture in a description or comment (an ADF media node) says of its file.
// shortcut: two attachments with the same name show the first, match by media id if users hit it.
pub async fn jira_picture(conf: &JiraConf, token: &str, key: &str, src: &str) -> Result<String> {
    let site = conf.base_url.trim_end_matches('/');
    let path = match reqwest::Url::parse(src) {
        Ok(url) if crate::net::same_origin(&url, site) => url.query().map_or_else(|| url.path().to_string(), |q| format!("{}?{q}", url.path())),
        Ok(_) => return Err(Error::Invalid(msg!("{src} is not on {site}", src, site))),
        Err(_) => {
            let v = check(jira_req(conf, token, reqwest::Method::GET, &format!("/rest/api/3/issue/{key}?fields=attachment")).send().await?, "Jira").await?;
            let a = v["fields"]["attachment"].as_array().into_iter().flatten().find(|a| a["filename"] == src).ok_or_else(|| Error::Invalid(msg!("{key} has no attachment {src}", key, src)))?;
            format!("/rest/api/3/attachment/content/{}", a["id"].as_str().unwrap_or(""))
        }
    };
    crate::net::picture(jira_req(conf, token, reqwest::Method::GET, &path)).await
}

/// A picture attached to a Trello card, as a data: URL: its download link needs the sign-in.
pub async fn trello_picture(conf: &TrelloConf, token: &str, src: &str) -> Result<String> {
    crate::net::picture(trello_req(conf, token, reqwest::Method::GET, &trello_path(src)?)).await
}

/// The API path of a Trello attachment's download link (`https://trello.com/1/cards/…/download/a.png`).
fn trello_path(src: &str) -> Result<String> {
    let url = reqwest::Url::parse(src).map_err(|e| Error::Invalid(format!("{src}: {e}").into()))?;
    let path = url.path().strip_prefix("/1/").filter(|_| crate::net::same_origin(&url, "https://trello.com") || crate::net::same_origin(&url, "https://api.trello.com"));
    path.map(|p| format!("/{p}")).ok_or_else(|| Error::Invalid(msg!("{src} is not a Trello attachment", src)))
}

/// A picture uploaded to Linear, as a data: URL, for a link that came without its signature.
pub async fn linear_picture(token: &str, src: &str) -> Result<String> {
    crate::net::picture(http().get(linear_upload(src)?).header("Authorization", token)).await
}

fn linear_upload(src: &str) -> Result<reqwest::Url> {
    let url = reqwest::Url::parse(src).map_err(|e| Error::Invalid(format!("{src}: {e}").into()))?;
    if !crate::net::same_origin(&url, "https://uploads.linear.app") {
        return Err(Error::Invalid(msg!("{src} is not a Linear upload", src)));
    }
    Ok(url)
}

// ---------- Files ----------

/// A file attached to a ticket. `id` is what [`crate::app::Gitnetix::ticket_file`] reads it by: a Jira or Asana
/// attachment id, else its download link.
#[derive(Debug, Serialize, PartialEq)]
pub struct TicketFile {
    pub id: String,
    pub name: String,
    /// In bytes, when the tracker says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

/// The issue's attachments, pictures in its description and comments included.
pub async fn jira_files(conf: &JiraConf, token: &str, key: &str) -> Result<Vec<TicketFile>> {
    let v = check(jira_req(conf, token, reqwest::Method::GET, &format!("/rest/api/3/issue/{key}?fields=attachment")).send().await?, "Jira").await?;
    Ok(v["fields"]["attachment"].as_array().into_iter().flatten().map(|a| TicketFile { id: a["id"].as_str().unwrap_or("").into(), name: a["filename"].as_str().unwrap_or("").into(), size: a["size"].as_u64() }).collect())
}

/// Jira attachment `file` (its id), as a data: URL.
pub async fn jira_file(conf: &JiraConf, token: &str, file: &str) -> Result<String> {
    if file.is_empty() || !file.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Error::Invalid(msg!("“{file}” is not a Jira attachment id", file)));
    }
    crate::net::file(jira_req(conf, token, reqwest::Method::GET, &format!("/rest/api/3/attachment/content/{file}"))).await
}

/// The files uploaded to the card; attached links are not files.
pub async fn trello_files(conf: &TrelloConf, token: &str, card: &str) -> Result<Vec<TicketFile>> {
    let v = check(trello_req(conf, token, reqwest::Method::GET, &format!("/cards/{card}/attachments?fields=name,bytes,isUpload,url")).send().await?, "Trello").await?;
    Ok(v.as_array().into_iter().flatten().filter(|a| a["isUpload"] == true).map(|a| TicketFile { id: a["url"].as_str().unwrap_or("").into(), name: a["name"].as_str().unwrap_or("").into(), size: a["bytes"].as_u64() }).collect())
}

/// A file uploaded to card `card`, by its download link, as a data: URL.
pub async fn trello_file(conf: &TrelloConf, token: &str, card: &str, src: &str) -> Result<String> {
    let path = trello_path(src)?;
    if !path.starts_with(&format!("/cards/{card}/attachments/")) {
        return Err(Error::Invalid(msg!("{src} is not a file of this card", src)));
    }
    crate::net::file(trello_req(conf, token, reqwest::Method::GET, &path)).await
}

/// The files uploaded to the task; Dropbox, Google Drive and other links are not.
// shortcut: the first 100 attachments only, page with `offset` if a task ever has more.
pub async fn asana_files(token: &str, task: &str) -> Result<Vec<TicketFile>> {
    let url = format!("https://app.asana.com/api/1.0/attachments?parent={task}&opt_fields=name,size,host&limit=100");
    let v = check(http().get(url).bearer_auth(token).send().await?, "Asana").await?;
    Ok(v["data"].as_array().into_iter().flatten().filter(|a| a["host"] == "asana").map(|a| TicketFile { id: a["gid"].as_str().unwrap_or("").into(), name: a["name"].as_str().unwrap_or("").into(), size: a["size"].as_u64() }).collect())
}

/// Asana attachment `file` (its gid), as a data: URL: read from the short-lived signed link Asana gives for it.
pub async fn asana_file(token: &str, file: &str) -> Result<String> {
    if file.is_empty() || !file.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Error::Invalid(msg!("“{file}” is not an Asana attachment id", file)));
    }
    let v = check(http().get(format!("https://app.asana.com/api/1.0/attachments/{file}?opt_fields=download_url")).bearer_auth(token).send().await?, "Asana").await?;
    let url = v["data"]["download_url"].as_str().ok_or_else(|| Error::Invalid(msg!("Asana gives no download link for this file")))?;
    crate::net::file(http().get(url)).await
}

/// The files uploaded in the issue's description and comments, and attached as uploads.
pub async fn linear_files(token: &str, issue: &str) -> Result<Vec<TicketFile>> {
    let q = "query($id: String!) { issue(id: $id) { description attachments(first: 100) { nodes { title url } } comments(first: 100) { nodes { body } } } }";
    let v = linear_gql(token, q, json!({ "id": issue })).await?;
    let i = &v["issue"];
    let upload = |u: &reqwest::Url| crate::net::same_origin(u, "https://uploads.linear.app");
    let mut text = i["description"].as_str().unwrap_or("").to_string();
    for c in i["comments"]["nodes"].as_array().into_iter().flatten() {
        text.push('\n');
        text.push_str(c["body"].as_str().unwrap_or(""));
    }
    // An attachment link as Markdown, so it goes by its title.
    for a in i["attachments"]["nodes"].as_array().into_iter().flatten() {
        text.push_str(&format!("\n[{}]({})", a["title"].as_str().unwrap_or(""), a["url"].as_str().unwrap_or("")));
    }
    Ok(upload_links(&text, upload))
}

/// A file uploaded to Linear, as a data: URL.
pub async fn linear_file(token: &str, src: &str) -> Result<String> {
    crate::net::file(http().get(linear_upload(src)?).header("Authorization", token)).await
}

/// The files uploaded in the GitHub issue's body and comments.
pub async fn github_files(gh: &GitHub, number: u64) -> Result<Vec<TicketFile>> {
    let (issue, comments) = futures_util::future::try_join(gh.issue(number), gh.issue_comments(number)).await?;
    let mut text = issue.and_then(|i| i["body"].as_str().map(String::from)).unwrap_or_default();
    for c in &comments {
        text.push('\n');
        text.push_str(c["body"].as_str().unwrap_or(""));
    }
    Ok(upload_links(&text, |u| github_upload(u, gh.web())))
}

/// Whether `url` is a file uploaded to GitHub web host `web`: in a comment box (`/user-attachments/…`), or the older
/// way (`/owner/repo/files/…`, `/owner/repo/assets/…`).
pub fn github_upload(url: &reqwest::Url, web: &str) -> bool {
    let parts: Vec<&str> = url.path().trim_start_matches('/').split('/').collect();
    crate::net::same_origin(url, web) && (matches!(parts[..], ["user-attachments", "files" | "assets", _, ..]) || matches!(parts[..], [_, _, "files" | "assets", _, ..]))
}

/// The links in Markdown or HTML `text` that `upload` says are files, once each, in order: named by their link's
/// text, else by their last part.
fn upload_links(text: &str, upload: impl Fn(&reqwest::Url) -> bool) -> Vec<TicketFile> {
    static MD: std::sync::OnceLock<(regex::Regex, regex::Regex)> = std::sync::OnceLock::new();
    let (md, bare) = MD.get_or_init(|| (regex::Regex::new(r"\[([^\]]*)\]\(\s*<?(https://[^\s<>)]+)").expect("regex"), regex::Regex::new(r#"https://[^\s<>"'()\[\]]+"#).expect("regex")));
    let titles: HashMap<&str, &str> = md.captures_iter(text).map(|c| (c.get(2).unwrap().as_str(), c.get(1).unwrap().as_str().trim())).collect();
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for m in bare.find_iter(text) {
        let link = m.as_str().trim_end_matches(['.', ',', ';', ':', '!', '?']);
        let Ok(url) = reqwest::Url::parse(link) else { continue };
        // The same file again, maybe with another signature.
        if !upload(&url) || !seen.insert(format!("{}{}", url.origin().ascii_serialization(), url.path())) {
            continue;
        }
        // shortcut: a last part stays percent-encoded (`a%20b.pdf`); uploads mostly come with their name as the link's text.
        let last = url.path_segments().and_then(|mut s| s.next_back()).unwrap_or("file");
        let name = titles.get(link).filter(|t| !t.is_empty()).unwrap_or(&last).to_string();
        out.push(TicketFile { id: link.into(), name, size: None });
    }
    out
}

// ---------- New tickets ----------

/// Where a new ticket can go: a Jira project, a Linear team, a GitHub repository, the first list of a Trello board, or
/// an Asana project (or the user's own tasks).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    /// jira | linear | github | trello | asana
    pub source: String,
    /// The connection's id; `owner/repo` for GitHub.
    pub conn: String,
    /// What the tracker files it under: Jira project key, Linear team id, `owner/repo`, Trello list id, Asana project
    /// gid ("" for the user's own tasks).
    pub id: String,
    /// "Jira · Atlas (ATL)", "Trello · Roadmap · To do".
    pub name: String,
    /// What it can be filed as: Jira's issue types, GitHub's issue types when the repository has them, else labels.
    pub kinds: Vec<FieldOption>,
    /// Jira needs one of its issue types; a label is optional elsewhere.
    pub kind_required: bool,
}

/// A ticket to create in a [`Place`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewTicket {
    pub source: String,
    pub conn: String,
    pub place: String,
    /// One of the place's kinds, by id; none when None or "".
    #[serde(default)]
    pub kind: Option<String>,
    pub title: String,
    /// Markdown.
    #[serde(default)]
    pub body: String,
    /// Jira's Affects version, by id: some workflows refuse a ticket without one.
    #[serde(default)]
    pub affects_version: Option<String>,
}

impl NewTicket {
    fn kind(&self) -> Option<&str> {
        self.kind.as_deref().filter(|k| !k.is_empty())
    }
}

/// A ticket just created: its key as the Tickets screen keys it, the tracker's own id, and its page.
#[derive(Debug, Clone, Serialize)]
pub struct Created {
    pub key: String,
    pub id: String,
    pub url: String,
}

fn place(source: &str, conn: &str, id: &str, name: String, kinds: Vec<FieldOption>, kind_required: bool) -> Place {
    Place { source: source.into(), conn: conn.into(), id: id.into(), name, kinds, kind_required }
}

fn kind_option(id: &str, name: &str) -> FieldOption {
    FieldOption { id: id.into(), name: name.into(), color: String::new(), group: String::new() }
}

/// The connection's Jira projects (the picked ones, else every one it sees), with the issue types a ticket can be
/// created as. Sub-tasks are left out: they need a parent.
pub async fn jira_places(conf: &JiraConf, token: &str) -> Result<Vec<Place>> {
    let mut out = Vec::new();
    let mut start = 0;
    loop {
        let path = format!("/rest/api/3/project/search?maxResults=100&orderBy=name&expand=issueTypes&startAt={start}");
        let v = check(jira_req(conf, token, reqwest::Method::GET, &path).send().await?, "Jira").await?;
        let page = v["values"].as_array().cloned().unwrap_or_default();
        start += page.len();
        out.extend(page.iter().filter_map(|p| jira_place(conf, p)));
        if page.is_empty() || v["isLast"].as_bool().unwrap_or(true) {
            return Ok(out);
        }
    }
}

fn jira_place(conf: &JiraConf, project: &Value) -> Option<Place> {
    let key = project["key"].as_str()?;
    if !conf.projects.is_empty() && !conf.projects.iter().any(|k| k.eq_ignore_ascii_case(key)) {
        return None;
    }
    let types = project["issueTypes"].as_array().into_iter().flatten().filter(|t| t["subtask"] != true);
    let kinds = types.filter_map(|t| Some(kind_option(t["id"].as_str()?, t["name"].as_str()?))).collect();
    Some(place("jira", &conf.id, key, format!("Jira · {} ({key})", project["name"].as_str().unwrap_or(key)), kinds, true))
}

/// The connection's Linear teams (the picked ones, else every one), with the labels an issue of each can take.
pub async fn linear_places(conf: &LinearConf, token: &str) -> Result<Vec<Place>> {
    const LABEL: &str = "nodes { id name color isGroup parent { name } }";
    let query = format!("{{ teams(first: 250) {{ nodes {{ id key name labels(first: 250) {{ {LABEL} }} }} }} issueLabels(first: 250, filter: {{ team: {{ null: true }} }}) {{ {LABEL} }} }}");
    Ok(linear_places_from(conf, &linear_gql(token, &query, json!({})).await?))
}

fn linear_places_from(conf: &LinearConf, v: &Value) -> Vec<Place> {
    let picked = |t: &&Value| conf.teams.is_empty() || t["key"].as_str().is_some_and(|k| conf.teams.iter().any(|x| x.eq_ignore_ascii_case(k)));
    v["teams"]["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(picked)
        .filter_map(|t| {
            let kinds = linear_label_options(&[&t["labels"]["nodes"], &v["issueLabels"]["nodes"]]);
            Some(place("linear", &conf.id, t["id"].as_str()?, format!("Linear · {}", t["name"].as_str().unwrap_or("")), kinds, false))
        })
        .collect()
}

/// The repository, with its issue types when its owner has them, else its labels.
pub async fn github_place(gh: &GitHub) -> Result<Place> {
    let repo = github_repo(gh);
    let types = gh.issue_types().await;
    let kinds = if types.is_empty() {
        gh.labels().await?.iter().filter_map(|l| l["name"].as_str()).map(|n| kind_option(&format!("label:{n}"), n)).collect()
    } else {
        types.iter().map(|t| kind_option(&format!("type:{t}"), t)).collect()
    };
    Ok(place("github", &repo, &repo, format!("GitHub · {repo}"), kinds, false))
}

/// The first open list of each of the connection's boards (the picked ones, else every open board of the user), with
/// the board's labels: a new card goes to the end of that list, To do most often.
pub async fn trello_places(conf: &TrelloConf, token: &str) -> Result<Vec<Place>> {
    let mut boards: Vec<String> = conf.boards.iter().filter(|b| !b.is_empty()).cloned().collect();
    if boards.is_empty() {
        let me = trello_account(conf, token).await?;
        boards = me["boards"].as_array().into_iter().flatten().filter_map(|b| b["id"].as_str().map(String::from)).collect();
    }
    let ask = |b: &str| trello_req(conf, token, reqwest::Method::GET, &format!("/boards/{b}?fields=name&lists=open&list_fields=name&labels=all&label_fields=name,color")).send();
    let answers = join_all(boards.iter().map(|b| {
        let sent = ask(b);
        async move { check(sent.await?, "Trello").await }
    }))
    .await;
    let mut out = Vec::new();
    for board in answers {
        out.extend(trello_place(conf, &board?));
    }
    Ok(out)
}

fn trello_place(conf: &TrelloConf, board: &Value) -> Option<Place> {
    let list = board["lists"].as_array()?.first()?;
    // A label can have a color and no name.
    let kinds = board["labels"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|l| Some(kind_option(l["id"].as_str()?, l["name"].as_str().filter(|n| !n.is_empty()).or(l["color"].as_str())?)))
        .collect();
    let name = format!("Trello · {} · {}", board["name"].as_str().unwrap_or(""), list["name"].as_str().unwrap_or(""));
    Some(place("trello", &conf.id, list["id"].as_str()?, name, kinds, false))
}

/// The connection's Asana projects, else the user's own tasks in its workspace. Asana has no ticket types.
pub async fn asana_places(conf: &AsanaConf, token: &str) -> Result<Vec<Place>> {
    let picked: Vec<&String> = conf.projects.iter().filter(|p| !p.is_empty()).collect();
    if picked.is_empty() {
        return Ok(vec![place("asana", &conf.id, "", "Asana · My tasks".into(), Vec::new(), false)]);
    }
    let names = join_all(picked.iter().map(|p| async move {
        let v = check(http().get(format!("https://app.asana.com/api/1.0/projects/{p}?opt_fields=name")).bearer_auth(token).send().await?, "Asana").await?;
        Ok::<_, Error>(v["data"]["name"].as_str().unwrap_or(p).to_string())
    }))
    .await;
    picked.iter().zip(names).map(|(p, name)| Ok(place("asana", &conf.id, p, format!("Asana · {}", name?), Vec::new(), false))).collect()
}

/// Creates `t` in Jira: in project `place`, as issue type `kind`, its description as ADF so its task items show as
/// acceptance criteria.
pub async fn jira_create(conf: &JiraConf, token: &str, t: &NewTicket) -> Result<Created> {
    let kind = t.kind().ok_or_else(|| Error::Invalid(msg!("Pick an issue type for the Jira ticket")))?;
    let mut fields = json!({ "project": { "key": t.place }, "summary": t.title.trim(), "issuetype": { "id": kind } });
    if !t.body.trim().is_empty() {
        fields["description"] = adf_markdown(&t.body);
    }
    if let Some(v) = t.affects_version.as_deref().filter(|v| !v.is_empty()) {
        fields["versions"] = json!([{ "id": v }]);
    }
    let v = check(jira_req(conf, token, reqwest::Method::POST, "/rest/api/3/issue").json(&json!({ "fields": fields })).send().await?, "Jira").await?;
    let key = v["key"].as_str().ok_or_else(|| Error::Http("Jira created no issue".into()))?;
    Ok(Created { key: key.into(), id: key.into(), url: format!("{}/browse/{key}", conf.base_url.trim_end_matches('/')) })
}

/// Creates `t` in Linear: in team `place`, with label `kind`.
pub async fn linear_create(token: &str, t: &NewTicket) -> Result<Created> {
    let mut input = json!({ "teamId": t.place, "title": t.title.trim(), "description": t.body });
    if let Some(k) = t.kind() {
        input["labelIds"] = json!([k]);
    }
    let v = linear_gql(token, "mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url } } }", json!({ "input": input })).await?;
    let i = &v["issueCreate"]["issue"];
    match (i["identifier"].as_str(), i["id"].as_str()) {
        (Some(key), Some(id)) if v["issueCreate"]["success"] == true => Ok(Created { key: key.into(), id: id.into(), url: i["url"].as_str().unwrap_or("").into() }),
        _ => Err(Error::Http("Linear created no issue".into())),
    }
}

/// Creates `t` as an issue of the repository, of issue type `kind` ("type:Bug") or with label `kind` ("label:bug").
pub async fn github_create(gh: &GitHub, t: &NewTicket) -> Result<Created> {
    let kind = t.kind();
    let v = gh.create_issue(t.title.trim(), &t.body, kind.and_then(|k| k.strip_prefix("label:")), kind.and_then(|k| k.strip_prefix("type:"))).await?;
    let n = v["number"].as_u64().ok_or_else(|| Error::Http("GitHub created no issue".into()))?;
    Ok(Created { key: format!("#{n}"), id: n.to_string(), url: v["html_url"].as_str().unwrap_or("").into() })
}

/// Creates `t` as a card at the end of Trello list `place`, with label `kind`. Its task items go into checklists, which
/// Trello and the Tickets screen show as acceptance criteria; a checklist that fails is logged, the card stays.
pub async fn trello_create(conf: &TrelloConf, token: &str, t: &NewTicket) -> Result<Created> {
    let (desc, lists) = task_lists(&t.body);
    let mut card = json!({ "idList": t.place, "name": t.title.trim(), "desc": desc });
    if let Some(k) = t.kind() {
        card["idLabels"] = json!([k]);
    }
    let c = check(trello_req(conf, token, reqwest::Method::POST, "/cards").json(&card).send().await?, "Trello").await?;
    let (Some(id), Some(link)) = (c["id"].as_str(), c["shortLink"].as_str()) else { return Err(Error::Http("Trello created no card".into())) };
    for (name, items) in &lists {
        if let Err(e) = trello_checklist(conf, token, id, name, items).await {
            crate::log::error(format!("Could not add the “{name}” checklist to Trello card {link}: {e}"));
        }
    }
    Ok(Created { key: format!("#{link}"), id: id.into(), url: c["url"].as_str().unwrap_or("").into() })
}

async fn trello_checklist(conf: &TrelloConf, token: &str, card: &str, name: &str, items: &[Criterion]) -> Result<()> {
    let list = check(trello_req(conf, token, reqwest::Method::POST, "/checklists").json(&json!({ "idCard": card, "name": name })).send().await?, "Trello").await?;
    let id = path_id(list["id"].as_str().unwrap_or(""))?;
    for it in items {
        done(trello_req(conf, token, reqwest::Method::POST, &format!("/checklists/{id}/checkItems")).json(&json!({ "name": it.text, "checked": it.done })).send().await?, "Trello").await?;
    }
    Ok(())
}

/// Creates `t` as a task of Asana project `place`, else of the user's own tasks in the workspace.
pub async fn asana_create(conf: &AsanaConf, token: &str, t: &NewTicket) -> Result<Created> {
    let mut data = json!({ "name": t.title.trim(), "notes": t.body });
    if t.place.is_empty() {
        data["workspace"] = json!(conf.workspace_gid);
        data["assignee"] = json!("me");
    } else {
        data["projects"] = json!([t.place]);
    }
    let v = check(http().post("https://app.asana.com/api/1.0/tasks?opt_fields=permalink_url").bearer_auth(token).json(&json!({ "data": data })).send().await?, "Asana").await?;
    let gid = v["data"]["gid"].as_str().ok_or_else(|| Error::Http("Asana created no task".into()))?;
    Ok(Created { key: format!("AS-{gid}"), id: gid.into(), url: v["data"]["permalink_url"].as_str().unwrap_or("").into() })
}

/// A Markdown line's task list item: whether it is checked, and its text.
fn task_item(line: &str) -> Option<(bool, &str)> {
    let rest = bullet_item(line)?;
    let done = match rest.get(..3)? {
        "[ ]" => false,
        "[x]" | "[X]" => true,
        _ => return None,
    };
    Some((done, rest[3..].trim()))
}

/// A Markdown line's bullet list item.
fn bullet_item(line: &str) -> Option<&str> {
    line.trim_start().strip_prefix(['-', '*', '+'])?.strip_prefix(' ').map(str::trim)
}

/// A Markdown line's numbered list item, "1. text" or "1) text".
fn numbered_item(line: &str) -> Option<&str> {
    let t = line.trim_start();
    let digits = t.find(|c: char| !c.is_ascii_digit()).filter(|n| *n > 0)?;
    t[digits..].strip_prefix(['.', ')'])?.strip_prefix(' ').map(str::trim)
}

/// A Markdown heading's level and text.
fn heading_item(line: &str) -> Option<(usize, &str)> {
    let t = line.trim_start();
    let level = t.bytes().take_while(|b| *b == b'#').count();
    if !(1..=6).contains(&level) {
        return None;
    }
    t[level..].strip_prefix(' ').map(|h| (level, h.trim().trim_end_matches('#').trim()))
}

/// `text` cut at each `mark`, each part with whether it sits inside a pair of them; an unpaired last mark stays text.
fn spans<'a>(text: &'a str, mark: &str) -> Vec<(bool, &'a str)> {
    let at: Vec<usize> = text.match_indices(mark).map(|(i, _)| i).collect();
    let mut out = Vec::new();
    let mut from = 0;
    for pair in at.chunks_exact(2) {
        out.push((false, &text[from..pair[0]]));
        out.push((true, &text[pair[0] + mark.len()..pair[1]]));
        from = pair[1] + mark.len();
    }
    out.push((false, &text[from..]));
    out.retain(|(_, s)| !s.is_empty());
    out
}

/// Markdown inline text as ADF text nodes: `code` spans, **bold** and links.
fn adf_inline(text: &str) -> Vec<Value> {
    let strong = [json!({ "type": "strong" })];
    let mut out = Vec::new();
    for (code, part) in spans(text, "`") {
        if code {
            out.push(json!({ "type": "text", "text": part, "marks": [{ "type": "code" }] }));
            continue;
        }
        for (bold, part) in spans(part, "**") {
            out.extend(adf_links(part, if bold { &strong } else { &[] }));
        }
    }
    out
}

/// Lines as one ADF paragraph, their line breaks kept.
fn adf_paragraph(lines: &[&str]) -> Value {
    let mut content = Vec::new();
    for (i, l) in lines.iter().enumerate() {
        if i > 0 {
            content.push(json!({ "type": "hardBreak" }));
        }
        content.extend(adf_inline(l.trim()));
    }
    json!({ "type": "paragraph", "content": content })
}

/// Markdown as Atlassian Document Format: headings, bullet, numbered and task lists (Jira and the Tickets screen show
/// task items as acceptance criteria) with the ones nested in them, tables, quotes, code blocks, rules and paragraphs,
/// with links, bold and inline code.
fn adf_markdown(md: &str) -> Value {
    json!({ "type": "doc", "version": 1, "content": adf_blocks(md).into_iter().map(|(b, _)| b).collect::<Vec<_>>() })
}

/// [`adf_markdown`]'s blocks, each with the Markdown lines it was read from.
fn adf_blocks(md: &str) -> Vec<(Value, String)> {
    let text = md.replace('\r', "");
    let lines: Vec<&str> = text.lines().collect();
    // A "|" row starts a table only with a "|---|" row under it, as the Markdown preview reads it.
    let table_at = |i: usize| lines[i].trim().starts_with('|') && lines.get(i + 1).is_some_and(|l| table_rule(l));
    let starts_block = |i: usize| {
        let t = lines[i].trim();
        t.starts_with("```") || t.starts_with('>') || table_at(i) || matches!(t, "---" | "***" | "___") || heading_item(t).is_some() || list_kind(t).is_some()
    };
    let mut out = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let t = lines[i].trim();
        let start = i;
        let block = if t.is_empty() {
            i += 1;
            continue;
        } else if let Some(language) = t.strip_prefix("```") {
            let end = lines[i + 1..].iter().position(|l| l.trim_start().starts_with("```")).map_or(lines.len(), |j| i + 1 + j);
            let code = lines[i + 1..end].join("\n");
            i = (end + 1).min(lines.len());
            let mut block = json!({ "type": "codeBlock", "attrs": { "language": language.trim() }, "content": [] });
            if !code.is_empty() {
                block["content"] = json!([{ "type": "text", "text": code }]);
            }
            block
        } else if t.starts_with('>') {
            let mut inner = Vec::new();
            while let Some(q) = lines.get(i).and_then(|l| l.trim_start().strip_prefix('>')) {
                inner.push(q.strip_prefix(' ').unwrap_or(q));
                i += 1;
            }
            let content: Vec<Value> = adf_blocks(&inner.join("\n")).into_iter().map(quotable).collect();
            if content.is_empty() {
                continue;
            }
            json!({ "type": "blockquote", "content": content })
        } else if table_at(i) {
            let mut rows = Vec::new();
            while let Some(l) = lines.get(i).filter(|l| l.trim().starts_with('|')) {
                if !table_rule(l) {
                    rows.push(table_cells(l));
                }
                i += 1;
            }
            // Every row as wide as the widest: Jira draws a table cell by cell.
            let width = rows.iter().map(Vec::len).max().unwrap_or(0);
            let rows: Vec<Value> = rows
                .iter()
                .enumerate()
                .map(|(r, cells)| {
                    let kind = if r == 0 { "tableHeader" } else { "tableCell" };
                    let cells: Vec<Value> = (0..width).map(|c| json!({ "type": kind, "content": [adf_paragraph(&[cells.get(c).map_or("", String::as_str)])] })).collect();
                    json!({ "type": "tableRow", "content": cells })
                })
                .collect();
            json!({ "type": "table", "content": rows })
        } else if matches!(t, "---" | "***" | "___") {
            i += 1;
            json!({ "type": "rule" })
        } else if let Some((level, h)) = heading_item(t) {
            i += 1;
            if h.is_empty() {
                continue;
            }
            json!({ "type": "heading", "attrs": { "level": level }, "content": adf_inline(h) })
        } else if list_kind(t).is_some() {
            adf_list(&lines, &mut i)
        } else {
            while i < lines.len() && !lines[i].trim().is_empty() && (i == start || !starts_block(i)) {
                i += 1;
            }
            adf_paragraph(&lines[start..i])
        };
        out.push((block, lines[start..i].join("\n")));
    }
    out
}

/// A block as a Jira quote may hold it: a heading as a paragraph; a task list, table, rule or quote as its Markdown text.
fn quotable((block, md): (Value, String)) -> Value {
    match block["type"].as_str() {
        Some("paragraph" | "bulletList" | "orderedList" | "codeBlock") => block,
        Some("heading") => json!({ "type": "paragraph", "content": block["content"] }),
        _ => adf_paragraph(&md.lines().collect::<Vec<_>>()),
    }
}

/// A Markdown table's "|---|---|" row, under its header.
fn table_rule(line: &str) -> bool {
    let t = line.trim();
    t.starts_with('|') && t.contains('-') && t.chars().all(|c| matches!(c, '|' | '-' | ':' | ' '))
}

/// A Markdown table row's cells, "\|" as "|".
fn table_cells(line: &str) -> Vec<String> {
    let row = line.trim().replace("\\|", "\u{0}");
    let inner = row.strip_prefix('|').unwrap_or(&row);
    let inner = inner.strip_suffix('|').unwrap_or(inner);
    inner.split('|').map(|c| c.trim().replace('\u{0}', "|")).collect()
}

#[derive(Clone, Copy, PartialEq)]
enum ListKind {
    Bullet,
    Ordered,
    Task,
}

/// The kind of list a Markdown line is an item of.
fn list_kind(line: &str) -> Option<ListKind> {
    if task_item(line).is_some() {
        Some(ListKind::Task)
    } else if bullet_item(line).is_some() {
        Some(ListKind::Bullet)
    } else {
        numbered_item(line).map(|_| ListKind::Ordered)
    }
}

/// How far a Markdown line is indented, a tab as 4 spaces.
fn indent_of(line: &str) -> usize {
    line.chars().take_while(|c| c.is_whitespace()).map(|c| if c == '\t' { 4 } else { 1 }).sum()
}

/// The list whose first item is `lines[*i]`, with the items indented under its items as lists nested in them; `*i` ends
/// past it. ADF lets a task list hold only task lists, after the item they fall under, and the other lists hold no task
/// list: an indented item that can't nest, an item of another kind, one further left or any other line ends the list.
fn adf_list(lines: &[&str], i: &mut usize) -> Value {
    let kind = list_kind(lines[*i]).expect("a list item");
    let base = indent_of(lines[*i]);
    let mut items: Vec<Value> = Vec::new();
    while let Some(&l) = lines.get(*i) {
        let Some(k) = list_kind(l) else { break };
        let depth = indent_of(l);
        if depth > base && !items.is_empty() && (k == ListKind::Task) == (kind == ListKind::Task) {
            let nested = adf_list(lines, i);
            match items.last_mut() {
                Some(item) if kind != ListKind::Task => item["content"].as_array_mut().expect("a list item's content").push(nested),
                _ => items.push(nested),
            }
            continue;
        }
        if depth != base || k != kind {
            break;
        }
        items.push(match kind {
            ListKind::Task => {
                let (done, text) = task_item(l).expect("a task item");
                json!({ "type": "taskItem", "attrs": { "localId": crate::store::new_id(), "state": if done { "DONE" } else { "TODO" } }, "content": adf_inline(text) })
            }
            ListKind::Bullet => json!({ "type": "listItem", "content": [adf_paragraph(&[bullet_item(l).expect("a bullet item")])] }),
            ListKind::Ordered => json!({ "type": "listItem", "content": [adf_paragraph(&[numbered_item(l).expect("a numbered item")])] }),
        });
        *i += 1;
    }
    match kind {
        ListKind::Task => json!({ "type": "taskList", "attrs": { "localId": crate::store::new_id() }, "content": items }),
        ListKind::Bullet => json!({ "type": "bulletList", "content": items }),
        ListKind::Ordered => json!({ "type": "orderedList", "content": items }),
    }
}

/// Jira's description as Markdown, in the shape [`adf_markdown`] reads back: headings, paragraphs, lists (nested ones
/// indented), task items as "- [ ]", tables, code blocks, rules, and quotes, panels and expands as "> " lines, with bold,
/// inline code and links. A picture is a `[[Picture]]` line and attached files a `[[Files]]` one; italic, underline and
/// colors drop. [`adf_update`] keeps each block whose Markdown is unchanged as Jira had it, with all of that.
pub fn adf_md(doc: &Value) -> String {
    let blocks: Vec<String> = doc["content"].as_array().into_iter().flatten().map(adf_block_md).filter(|b| !b.trim().is_empty()).collect();
    blocks.join("\n\n")
}

/// One block of a Jira description as Markdown, see [`adf_md`].
fn adf_block_md(n: &Value) -> String {
    let kids = || n["content"].as_array().into_iter().flatten();
    match n["type"].as_str().unwrap_or("") {
        "paragraph" => adf_inline_md(n),
        "heading" => format!("{} {}", "#".repeat(n["attrs"]["level"].as_u64().unwrap_or(1).clamp(1, 6) as usize), adf_inline_md(n).replace('\n', " ")),
        "bulletList" | "orderedList" | "taskList" => adf_list_md(n, 0),
        "codeBlock" => format!("```{}\n{}\n```", n["attrs"]["language"].as_str().unwrap_or(""), adf_inline_md(n)),
        "rule" => "---".into(),
        "mediaSingle" => "[[Picture]]".into(),
        "mediaGroup" => "[[Files]]".into(),
        "table" => adf_table_md(n),
        "blockCard" | "embedCard" => n["attrs"]["url"].as_str().unwrap_or("").into(),
        // A block of text, like a decision.
        _ if kids().any(|c| c["type"] == "text") => adf_inline_md(n),
        // A quote, panel or expand: its title and blocks, each line behind "> ".
        _ => {
            let title = n["attrs"]["title"].as_str().filter(|t| !t.trim().is_empty()).map(|t| format!("**{}**", t.trim()));
            let inner: Vec<String> = title.into_iter().chain(kids().map(adf_block_md)).filter(|b| !b.trim().is_empty()).collect();
            inner.join("\n\n").lines().map(|l| if l.is_empty() { ">".to_string() } else { format!("> {l}") }).collect::<Vec<_>>().join("\n")
        }
    }
}

/// A list as Markdown lines indented by `indent`, the lists nested in it further in.
fn adf_list_md(n: &Value, indent: usize) -> String {
    let pad = " ".repeat(indent);
    let first = n["attrs"]["order"].as_u64().unwrap_or(1);
    let mut lines: Vec<String> = Vec::new();
    for (k, item) in n["content"].as_array().into_iter().flatten().enumerate() {
        match item["type"].as_str().unwrap_or("") {
            // Jira puts a nested task list in its parent's list, after the item it falls under.
            "taskList" => lines.push(adf_list_md(item, indent + 2)),
            "taskItem" => lines.push(format!("{pad}- [{}] {}", if item["attrs"]["state"] == "DONE" { "x" } else { " " }, adf_inline_md(item).replace('\n', " "))),
            _ => {
                let marker = if n["type"] == "orderedList" { format!("{}. ", first + k as u64) } else { "- ".into() };
                let (mut text, mut nested) = (Vec::new(), Vec::new());
                for c in item["content"].as_array().into_iter().flatten() {
                    match c["type"].as_str() {
                        Some("bulletList" | "orderedList" | "taskList") => nested.push(adf_list_md(c, indent + marker.len())),
                        _ => text.push(adf_block_md(c).replace('\n', " ")),
                    }
                }
                lines.push(format!("{pad}{marker}{}", text.join(" ")));
                lines.extend(nested);
            }
        }
    }
    lines.join("\n")
}

/// A table as Markdown rows, the first one its header; a cell's blocks on one line.
fn adf_table_md(n: &Value) -> String {
    let mut rows: Vec<String> = Vec::new();
    for (r, row) in n["content"].as_array().into_iter().flatten().enumerate() {
        let cells: Vec<String> = row["content"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|c| c["content"].as_array().into_iter().flatten().map(adf_block_md).collect::<Vec<_>>().join(" ").replace('\n', " ").replace('|', "\\|"))
            .collect();
        rows.push(format!("| {} |", cells.join(" | ")));
        if r == 0 {
            rows.push(format!("|{}", " --- |".repeat(cells.len())));
        }
    }
    rows.join("\n")
}

/// The inline content of `n` as Markdown: bold, inline code and links kept, line breaks as new lines, mentions, emoji,
/// dates and statuses as their text.
fn adf_inline_md(n: &Value) -> String {
    let mut out = String::new();
    for c in n["content"].as_array().into_iter().flatten() {
        let a = &c["attrs"];
        match c["type"].as_str().unwrap_or("") {
            "text" => {
                let text = c["text"].as_str().unwrap_or("");
                let marks: Vec<&Value> = c["marks"].as_array().into_iter().flatten().collect();
                let has = |m: &str| marks.iter().any(|x| x["type"] == m);
                let href = marks.iter().find(|x| x["type"] == "link").and_then(|x| x["attrs"]["href"].as_str());
                // A link in a code span would come back as text.
                let mut s = match href {
                    _ if has("code") => format!("`{text}`"),
                    Some(h) if h != text => format!("[{text}]({h})"),
                    _ => text.to_string(),
                };
                // Bold code would come back as "**" around it: `adf_inline` reads code spans first.
                if has("strong") && !has("code") && !text.trim().is_empty() {
                    // Markdown's bold holds no space at its ends.
                    let lead = s.len() - s.trim_start().len();
                    let end = s.trim_end().len();
                    s = format!("{}**{}**{}", &s[..lead], &s[lead..end], &s[end..]);
                }
                out.push_str(&s);
            }
            "hardBreak" => out.push('\n'),
            "mention" | "status" => out.push_str(a["text"].as_str().unwrap_or("")),
            "emoji" => out.push_str(a["text"].as_str().or(a["shortName"].as_str()).unwrap_or("")),
            "inlineCard" => out.push_str(a["url"].as_str().unwrap_or("")),
            "date" => out.push_str(&a["timestamp"].as_str().and_then(|t| t.parse().ok()).and_then(DateTime::from_timestamp_millis).map(|d| d.format("%Y-%m-%d").to_string()).unwrap_or_default()),
            _ => out.push_str(&adf_inline_md(c)),
        }
    }
    out
}

/// `md` as the ADF of a description that was `old`: a block whose Markdown is that of one of `old`'s ([`adf_md`]) stays
/// as it was, with what Markdown can't hold (pictures, tables' layout, underline, colors, mentions); the others are new.
pub fn adf_update(md: &str, old: &Value) -> Value {
    let norm = |s: &str| s.lines().map(str::trim_end).collect::<Vec<_>>().join("\n").trim().to_string();
    let mut was: Vec<(String, &Value)> = old["content"].as_array().into_iter().flatten().map(|n| (norm(&adf_block_md(n)), n)).collect();
    let content: Vec<Value> = adf_blocks(md)
        .into_iter()
        .map(|(block, src)| match was.iter().position(|(m, _)| *m == norm(&src)) {
            Some(k) => was.remove(k).1.clone(),
            None => block,
        })
        .collect();
    json!({ "type": "doc", "version": 1, "content": content })
}

/// Markdown's task list items taken out into checklists, each named after the heading above its items ("Checklist"
/// without one), and the text left, without the headings it emptied: Trello keeps checks in checklists.
fn task_lists(md: &str) -> (String, Vec<(String, Vec<Criterion>)>) {
    let mut lists: Vec<(String, Vec<Criterion>)> = Vec::new();
    let mut under = "Checklist".to_string();
    let mut kept: Vec<&str> = Vec::new();
    for line in md.lines() {
        if let Some((_, h)) = heading_item(line) {
            under = h.to_string();
        } else if let Some((done, text)) = task_item(line) {
            let c = Criterion { text: text.into(), done };
            match lists.last_mut() {
                Some((name, items)) if *name == under => items.push(c),
                _ => lists.push((under.clone(), vec![c])),
            }
            continue;
        }
        kept.push(line);
    }
    let mut out: Vec<&str> = Vec::new();
    for (i, line) in kept.iter().enumerate() {
        let emptied = heading_item(line).is_some() && kept[i + 1..].iter().take_while(|l| heading_item(l).is_none()).all(|l| l.trim().is_empty());
        let blank_again = line.trim().is_empty() && out.last().is_none_or(|l| l.trim().is_empty());
        if !emptied && !blank_again {
            out.push(line);
        }
    }
    (out.join("\n").trim().to_string(), lists)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::fake;

    #[test]
    fn jira_pictures_leave_the_initials_to_gitnetix() {
        let user = |u: &str| json!({ "avatarUrls": { "48x48": u } });
        let photo = "https://avatar-management--avatars.us-west-2.prod.public.atl-paas.net/5b10/0f1c/48";
        assert_eq!(jira_avatar(&user(photo)), photo);
        let default = "https://secure.gravatar.com/avatar/ab12?d=https%3A%2F%2Favatar-management--avatars.us-west-2.prod.public.atl-paas.net%2Finitials%2FGH-4.png";
        assert_eq!(jira_avatar(&user(default)), "https://secure.gravatar.com/avatar/ab12?s=48&d=404", "their Gravatar or nothing");
        assert_eq!(jira_avatar(&user("https://avatar-management--avatars.us-west-2.prod.public.atl-paas.net/initials/GH-4.png")), "");
        assert_eq!(jira_avatar(&Value::Null), "", "unassigned");
    }

    #[test]
    fn finds_uploaded_files_in_text() {
        let linear = |u: &reqwest::Url| crate::net::same_origin(u, "https://uploads.linear.app");
        let text = "See ![shot.png](https://uploads.linear.app/o/a/b?signature=1) and [report.pdf](<https://uploads.linear.app/o/c/d>).\n\
                    Again https://uploads.linear.app/o/a/b?signature=2, not [site](https://linear.app/o/a/b) nor https://uploads.linear.app.evil.test/x";
        let got: Vec<(String, String)> = upload_links(text, linear).into_iter().map(|f| (f.name, f.id)).collect();
        assert_eq!(got, [("shot.png".into(), "https://uploads.linear.app/o/a/b?signature=1".into()), ("report.pdf".into(), "https://uploads.linear.app/o/c/d".into())]);

        let gh = |u: &reqwest::Url| github_upload(u, "https://github.com");
        let text = r#"<img alt="x" src="https://github.com/user-attachments/assets/123-abc" /> [log.txt](https://github.com/user-attachments/files/9/log.txt) https://github.com/o/r/files/7/old.zip https://github.com/o/r/issues/1 https://github.com/user-attachments"#;
        let names: Vec<String> = upload_links(text, gh).into_iter().map(|f| f.name).collect();
        assert_eq!(names, ["123-abc", "log.txt", "old.zip"]);
    }

    #[test]
    fn scopes_jql_to_projects() {
        let p = vec!["ATL".to_string(), "WEB".to_string()];
        assert_eq!(scope_jql("a = 1 ORDER BY updated DESC", &[]), "a = 1 ORDER BY updated DESC");
        assert_eq!(scope_jql("a = 1 order by updated DESC", &p), r#"project in ("ATL", "WEB") AND (a = 1) order by updated DESC"#);
        assert_eq!(scope_jql("a = 1", &p), r#"project in ("ATL", "WEB") AND (a = 1)"#);
        assert_eq!(scope_jql("ORDER BY rank", &p[..1]), r#"project in ("ATL") ORDER BY rank"#);
        assert_eq!(and_jql("a = 1 ORDER BY rank", "b = 2"), "b = 2 AND (a = 1) ORDER BY rank");
    }

    #[test]
    fn finds_keys() {
        assert_eq!(extract_keys("feat: x\n\nRefs ATL-212, see UTF-8"), vec!["ATL-212"]);
        assert_eq!(extract_keys("Merge branch 'feat/ATL-212_login'"), vec!["ATL-212"]);
    }

    #[test]
    fn column_statuses() {
        assert_eq!(status_from_name("Ready to merge", ""), "ready");
        assert_eq!(status_from_name("Done", ""), "done");
        assert_eq!(status_from_name("Doing", ""), "progress");
        assert_eq!(status_from_name("Code review", ""), "review");
        assert_eq!(status_from_name("Backlog", ""), "todo");
        assert_eq!(status_from_name("In Progress", "indeterminate"), "progress");
        assert!(dropped("Annulé", "") && dropped("Done", "Won't Do") && dropped("Terminé", "Doublon") && !dropped("Complété", "Terminé"));
        assert_eq!((stage_of("En attente", "indeterminate"), stage_of("Bloqué", ""), stage_of("En cours", "indeterminate")), ("waiting", "waiting", "progress"));
        // French workflows.
        for (name, cat, want) in [("En révision", "indeterminate", "review"), ("Revue de code", "", "review"), ("Prêt à fusionner", "indeterminate", "ready"), ("À fusionner", "", "ready"), ("Terminé", "", "done"), ("Fait", "", "done"), ("En cours", "", "progress"), ("En développement", "", "progress"), ("À faire", "", "todo"), ("Terminé", "done", "done")] {
            assert_eq!(status_from_name(name, cat), want, "{name}");
        }
        // German, Spanish, Japanese and Chinese boards, and Jira's and Trello's own names for their first columns.
        for (names, want) in [
            (&["Zu erledigen", "Offen", "Por hacer", "Tareas por hacer", "Pendiente", "未着手", "未対応", "未完了", "待办", "未完成"][..], "todo"),
            (&["In Arbeit", "In Bearbeitung", "En curso", "En progreso", "En proceso", "進行中", "作業中", "进行中", "处理中"], "progress"),
            (&["Im Review", "In Prüfung", "En revisión", "レビュー中", "评审中", "代码审查"], "review"),
            (&["Bereit zum Mergen", "Listo para fusionar", "マージ可能", "待合并"], "ready"),
            (&["Fertig", "Erledigt", "Abgeschlossen", "Hecho", "Listo", "Finalizada", "Completado", "完了", "完成", "已完成"], "done"),
        ] {
            for name in names {
                assert_eq!(status_from_name(name, ""), want, "{name}");
            }
        }
        for (name, resolution) in [("Wird nicht erledigt", ""), ("Fertig", "Duplikat"), ("Hecho", "No se hará"), ("完了", "対応しない"), ("已取消", "")] {
            assert!(dropped(name, resolution), "{name} {resolution}");
        }
        for name in ["Wartet auf Kunde", "En espera", "保留", "挂起"] {
            assert_eq!(stage_of(name, "indeterminate"), "waiting", "{name}");
        }
    }

    #[test]
    fn statuses_that_only_look_ready() {
        for (name, category, want) in [
            // "Ready" on a GitHub or Trello board is ready to be picked up.
            ("Ready", "", "todo"),
            ("Ready for dev", "", "todo"),
            ("Ready for development", "new", "todo"),
            ("Prêt", "", "todo"),
            ("🟢 Ready", "", "todo"),
            ("Ready for sprint", "", "todo"),
            ("Prêt à développer", "", "todo"),
            ("開発準備完了", "", "todo"),
            ("已就绪", "", "todo"),
            ("Not ready yet", "", "todo"),
            ("Ready", "indeterminate", "progress"),
            // Ready to go out.
            ("Ready for release", "", "ready"),
            ("Ready to deploy", "indeterminate", "ready"),
            ("Ready for QA", "", "ready"),
            ("Prêt pour la mise en production", "", "ready"),
            ("Listo para desplegar", "", "ready"),
            ("リリース準備完了", "", "ready"),
            ("To merge", "", "ready"),
            ("Ready for UAT", "", "ready"),
            ("Ready for staging", "indeterminate", "ready"),
            ("Ready for acceptance", "new", "ready"),
            ("To be merged", "", "ready"),
            ("Not merged", "", "ready"),
            ("Prêt à être fusionné", "", "ready"),
            ("Listo para ser fusionado", "", "ready"),
            ("Kann gemergt werden", "", "ready"),
            // The words inside other words.
            ("Emergency", "", "todo"),
            ("Already triaged", "", "todo"),
            ("Emergency fixes", "indeterminate", "progress"),
            // Merged is over, unless the tracker says work goes on.
            ("Merged", "", "done"),
            ("✅ Merged to main", "", "done"),
            ("Fusionné", "", "done"),
            ("已合并", "", "done"),
            ("Merged", "indeterminate", "progress"),
            // The tracker's own word for done wins over the name.
            ("Ready for release", "done", "done"),
            ("Reviewed", "done", "done"),
            ("", "", "todo"),
        ] {
            assert_eq!(status_from_name(name, category), want, "{name} ({category})");
        }
    }

    #[test]
    fn parse_bodies() {
        use reqwest::StatusCode;
        let e = parse(StatusCode::UNAUTHORIZED, "Client must be authenticated to access this resource.", "Jira").unwrap_err();
        assert!(e.to_string().contains("Client must be authenticated"));
        // Linear's load balancer answers a timeout with an HTML page: the message keeps the status, not the page.
        let e = parse(StatusCode::GATEWAY_TIMEOUT, "<!DOCTYPE html>\n<html><head><meta name=\"robots\" content=\"noindex\"></head></html>", "Linear").unwrap_err();
        assert_eq!(e.to_string(), "http error: Linear 504 Gateway Timeout: the problem is on Linear's side, try again in a few minutes");
        assert_eq!(parse(StatusCode::NOT_FOUND, "<html>Not found</html>", "Jira").unwrap_err().to_string(), "http error: Jira 404 Not Found");
        assert!(parse(StatusCode::OK, "<html></html>", "Jira").is_err());
        assert_eq!(parse(StatusCode::OK, r#"{"issues":[]}"#, "Jira").unwrap()["issues"], json!([]));
        // Jira names the fields it refuses, and leaves the list of messages empty.
        let e = parse(StatusCode::BAD_REQUEST, r#"{"errorMessages":[],"errors":{"summary":"You must specify a summary of the issue."}}"#, "Jira").unwrap_err();
        assert_eq!(e.to_string(), "http error: Jira 400 Bad Request: summary: You must specify a summary of the issue.");
    }

    #[test]
    fn jira_issue_as_ticket() {
        let conf: JiraConf = serde_json::from_value(json!({ "id": "c1", "baseUrl": "https://x.atlassian.net/", "email": "a@b.c" })).unwrap();
        let issue = json!({ "key": "ATL-212", "fields": {
            "summary": "Login", "issuetype": { "name": "Story" }, "project": { "name": "Atlas" },
            "status": { "name": "Done", "statusCategory": { "key": "done" } },
            "assignee": { "accountId": "me", "displayName": "Ana" },
            "description": { "type": "doc", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "Users sign in." }] }] },
            "parent": { "key": "ATL-1", "fields": { "summary": "Auth" } }
        }});
        let t = jira_ticket(&conf, &issue, "me");
        assert_eq!((t.key.as_str(), t.id.as_str(), t.conn.as_str()), ("ATL-212", "ATL-212", "c1"));
        assert_eq!(t.url, "https://x.atlassian.net/browse/ATL-212");
        assert_eq!((t.status.as_str(), t.description.as_str(), t.parent_title.as_str()), ("done", "Users sign in.", "Auth"));
        assert!(t.mine);
        assert!(!jira_ticket(&conf, &issue, "").mine);
    }

    #[test]
    fn finds_sprint_and_story_point_fields() {
        let fields = json!([
            { "id": "summary", "name": "Summary", "schema": { "type": "string", "system": "summary" } },
            { "id": "customfield_10020", "name": "Sprint", "schema": { "type": "array", "custom": "com.pyxis.greenhopper.jira:gh-sprint" } },
            { "id": "customfield_10016", "name": "Story point estimate", "schema": { "type": "number", "custom": "com.pyxis.greenhopper.jira:jsw-story-points" } },
            { "id": "customfield_10026", "name": "Story Points", "schema": { "type": "number", "custom": "com.atlassian.jira.plugin.system.customfieldtypes:float" } },
            { "id": "customfield_10030", "name": "Story", "schema": { "type": "string" } }
        ]);
        assert_eq!(sprint_fields(&fields), Some(("customfield_10020".into(), vec!["customfield_10016".into(), "customfield_10026".into()])));
        // Jira Work Management alone: no sprints.
        assert_eq!(sprint_fields(&json!([{ "id": "summary", "schema": {} }])), None);
    }

    #[test]
    fn sprint_issue_from_search() {
        let conf: JiraConf = serde_json::from_value(json!({ "baseUrl": "https://x.atlassian.net/" })).unwrap();
        let issue = json!({ "key": "MNC-7", "fields": {
            "summary": "Fix login", "issuetype": { "name": "Bogue", "subtask": false },
            "status": { "name": "Terminé", "statusCategory": { "key": "done" } },
            "assignee": { "displayName": "Ana" },
            "created": "2026-10-01T09:00:00.000-0400",
            "resolutiondate": "2026-10-08T15:30:00.000+0000",
            "aggregatetimeoriginalestimate": 28800, "aggregatetimeestimate": 0,
            "customfield_10026": 3.0,
            "customfield_10020": [
                { "id": 12, "name": "MNC Sprint 12", "state": "active", "boardId": 4, "startDate": "2026-10-06T13:00:00.000Z", "endDate": "2026-10-20T13:00:00.000Z" },
                { "id": 11, "name": "MNC Sprint 11", "state": "closed", "boardId": 4, "goal": " Ship it ", "startDate": "2026-09-22T13:00:00.000Z", "endDate": "2026-10-06T13:00:00.000Z", "completeDate": "2026-10-06T14:00:00.000Z" }
            ]
        }});
        let t = sprint_issue(&conf, &issue, "customfield_10020", &["customfield_10016".into(), "customfield_10026".into()]);
        assert_eq!((t.key.as_str(), t.url.as_str(), t.kind.as_str(), t.assignee.as_str()), ("MNC-7", "https://x.atlassian.net/browse/MNC-7", "Bogue", "Ana"));
        assert!(t.bug && t.done);
        assert_eq!((t.status, t.points, t.estimate, t.remaining), ("done", Some(3.0), Some(8.0), Some(0.0)));
        // Oldest sprint first, whatever order Jira lists them in.
        assert_eq!(t.sprints, [11, 12]);
        assert_eq!(t.done_at.unwrap().to_rfc3339(), "2026-10-08T15:30:00+00:00");
        assert_eq!(t.created.unwrap().to_rfc3339(), "2026-10-01T13:00:00+00:00");
        let s = &field_sprints(&issue["fields"]["customfield_10020"])[1];
        assert_eq!((s.goal.as_str(), s.state.as_str(), s.board), ("Ship it", "closed", 4));
        assert!(s.complete.is_some());
    }

    #[test]
    fn picks_the_last_started_sprints_of_each_board() {
        let ago = |d: i64| Some(Utc::now() - Duration::days(d));
        let s = |id: u64, board: u64, state: &str, start: Option<DateTime<Utc>>| Sprint { id, name: String::new(), state: state.into(), board, goal: String::new(), start, end: None, complete: None };
        let all = vec![s(4, 1, "active", ago(4)), s(1, 1, "closed", ago(60)), s(3, 1, "closed", ago(32)), s(2, 1, "closed", ago(46)), s(5, 1, "future", None), s(6, 2, "closed", ago(10)), s(7, 2, "closed", ago(400))];
        let ids: Vec<u64> = pick_sprints(all, 3, Utc::now() - Duration::days(100)).iter().map(|s| s.id).collect();
        assert_eq!(ids, [2, 3, 4, 6]);
    }

    #[test]
    fn ticket_activity_from_each_tracker() {
        let at = |t: &TicketActivity| (t.created_at.map(|d| d.to_rfc3339()), t.created_by.clone(), t.status_at.map(|d| d.to_rfc3339()));
        let some = |s: &str| Some(s.to_string());
        // Jira: the last status change; with none read, the category change, then the creation.
        let f = json!({ "created": "2026-11-01T10:00:00.000+0000", "reporter": { "displayName": "Maya Ortiz" }, "creator": { "displayName": "Bot" }, "statuscategorychangedate": "2026-11-05T10:00:00.000+0000" });
        let moves = [StatusChange { at: "2026-11-03T10:00:00Z".parse().unwrap(), to: "progress" }, StatusChange { at: "2026-11-07T10:00:00Z".parse().unwrap(), to: "review" }];
        assert_eq!(at(&jira_activity_from(&f, &moves)), (some("2026-11-01T10:00:00+00:00"), "Maya Ortiz".into(), some("2026-11-07T10:00:00+00:00")));
        assert_eq!(at(&jira_activity_from(&f, &[])).2, some("2026-11-05T10:00:00+00:00"));
        assert_eq!(jira_activity_from(&json!({ "creator": { "displayName": "Bot" } }), &[]).created_by, "Bot");
        // Trello: made at its id's second, by the createCard action's member; its status since the newest move.
        let acts = json!([
            { "type": "updateCard", "date": "2026-11-09T08:00:00.000Z", "memberCreator": { "fullName": "Jon" } },
            { "type": "createCard", "date": "2020-07-11T19:09:52.000Z", "memberCreator": { "fullName": "Ana" } }
        ]);
        assert_eq!(at(&trello_activity_from("5f0a0e80aaaaaaaaaaaaaaaa", &acts)), (some("2020-07-11T19:09:52+00:00"), "Ana".into(), some("2026-11-09T08:00:00+00:00")));
        assert_eq!(at(&trello_activity_from("5f0a0e80aaaaaaaaaaaaaaaa", &json!([]))).2, some("2020-07-11T19:09:52+00:00"));
        // Asana: completed wins; else the last section move; comments don't count.
        let task = json!({ "created_at": "2026-10-01T09:00:00.000Z", "created_by": { "name": "Ana" }, "completed": false });
        let stories = [json!({ "resource_subtype": "section_changed", "created_at": "2026-10-04T09:00:00.000Z" }), json!({ "resource_subtype": "comment_added", "created_at": "2026-10-09T09:00:00.000Z" })];
        assert_eq!(at(&asana_activity_from(&task, &stories)), (some("2026-10-01T09:00:00+00:00"), "Ana".into(), some("2026-10-04T09:00:00+00:00")));
        let done = json!({ "created_at": "2026-10-01T09:00:00.000Z", "completed": true, "completed_at": "2026-10-12T09:00:00.000Z" });
        assert_eq!(at(&asana_activity_from(&done, &stories)), (some("2026-10-01T09:00:00+00:00"), String::new(), some("2026-10-12T09:00:00+00:00")));
        // Linear: the open span, whatever the order; a bot made it.
        let issue = json!({ "createdAt": "2026-11-02T12:00:00.000Z", "creator": null, "botActor": { "name": "GitHub" }, "stateHistory": { "nodes": [
            { "startedAt": "2026-11-06T12:00:00.000Z", "endedAt": null },
            { "startedAt": "2026-11-02T12:00:00.000Z", "endedAt": "2026-11-06T12:00:00.000Z" }
        ] } });
        assert_eq!(at(&linear_activity_from(&issue)), (some("2026-11-02T12:00:00+00:00"), "GitHub".into(), some("2026-11-06T12:00:00+00:00")));
        // GitHub: closed → closedAt; open on a board → when its Status was set; open → last reopened, else opened.
        let open = |extra: Value| {
            let mut i = json!({ "createdAt": "2026-09-30T10:00:00Z", "closedAt": null, "state": "OPEN", "author": { "login": "ana", "name": "" } });
            i.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            i
        };
        let board = open(json!({ "projectItems": { "nodes": [{ "fieldValueByName": { "name": "In review", "updatedAt": "2026-10-04T10:00:00Z" } }] } }));
        assert_eq!(at(&github_activity_from(&board)), (some("2026-09-30T10:00:00+00:00"), "ana".into(), some("2026-10-04T10:00:00+00:00")));
        let reopened = open(json!({ "timelineItems": { "nodes": [{ "createdAt": "2026-10-02T10:00:00Z" }] } }));
        assert_eq!(at(&github_activity_from(&reopened)).2, some("2026-10-02T10:00:00+00:00"));
        assert_eq!(at(&github_activity_from(&open(json!({})))).2, some("2026-09-30T10:00:00+00:00"));
        let closed = open(json!({ "state": "CLOSED", "closedAt": "2026-10-08T10:00:00Z", "author": { "login": "ana", "name": "Ana B" } }));
        assert_eq!(at(&github_activity_from(&closed)), (some("2026-09-30T10:00:00+00:00"), "Ana B".into(), some("2026-10-08T10:00:00+00:00")));
        // A pull request's number has no issue: nothing known.
        assert_eq!(at(&github_activity_from(&Value::Null)), (None, String::new(), None));
        assert!(path_id("WEB-482").is_ok() && path_id("../../myself").is_err() && path_id("").is_err());
    }

    #[test]
    fn status_history_from_both_apis() {
        let cats = HashMap::from([("3".to_string(), ("En cours".to_string(), "indeterminate".to_string())), ("10001".to_string(), ("Terminé".to_string(), "done".to_string())), ("10200".to_string(), ("En attente".to_string(), "new".to_string()))]);
        // Bulk changelog: times in milliseconds, newest first; the other fields' changes are skipped.
        let bulk = json!([
            { "created": 1_791_000_000_000_i64, "items": [{ "fieldId": "status", "to": "10001", "toString": "Terminé" }] },
            { "created": 1_790_900_000_000_i64, "items": [{ "fieldId": "assignee", "to": "x" }, { "fieldId": "status", "to": "3", "toString": "En cours" }] }
        ]);
        let got = status_changes(bulk.as_array().unwrap(), &cats);
        assert_eq!(got.iter().map(|c| c.to).collect::<Vec<_>>(), ["progress", "done"]);
        // Named in another language back then: today's name says it waits.
        let then = json!([{ "created": 1_791_000_000_000_i64, "items": [{ "fieldId": "status", "to": "10200", "toString": "Old name" }] }]);
        assert_eq!(status_changes(then.as_array().unwrap(), &cats)[0].to, "waiting");
        assert_eq!(got[0].at.timestamp_millis(), 1_790_900_000_000);
        // One issue's changelog: dates as Jira writes them, statuses known by name only.
        let one = json!([{ "created": "2026-10-06T09:00:00.000-0400", "items": [{ "field": "status", "to": "7", "toString": "Code Review" }] }]);
        let got = status_changes(one.as_array().unwrap(), &HashMap::new());
        assert_eq!((got[0].to, got[0].at.to_rfc3339().as_str()), ("review", "2026-10-06T13:00:00+00:00"));
    }

    #[test]
    fn trello_done_is_the_last_move_into_a_done_list() {
        // 5f0a0e80 is 2020-07-11T19:09:52Z, when the card was made.
        let card = json!({ "id": "5f0a0e80aaaaaaaaaaaaaaaa", "shortLink": "aB3dE9fG", "url": "https://trello.com/c/aB3dE9fG/12-login", "members": [{ "fullName": "Ana" }] });
        let cards = HashMap::from([("5f0a0e80aaaaaaaaaaaaaaaa", &card)]);
        let acts = json!([
            { "date": "2026-10-08T10:00:00.000Z", "data": { "card": { "id": "5f0a0e80aaaaaaaaaaaaaaaa", "name": "Login" }, "listAfter": { "name": "Done" } } },
            { "date": "2026-10-02T10:00:00.000Z", "data": { "card": { "id": "5f0a0e80aaaaaaaaaaaaaaaa", "name": "Login" }, "listAfter": { "name": "Done" } } },
            { "date": "2026-10-01T10:00:00.000Z", "data": { "card": { "id": "5f0a0e80aaaaaaaaaaaaaaaa", "name": "Login" }, "listAfter": { "name": "Doing" } } },
            { "date": "2026-10-03T10:00:00.000Z", "data": { "card": { "id": "6a0000000000000000000000", "name": "Other", "shortLink": "zz" }, "listAfter": { "name": "Done" } } }
        ]);
        let mut got = trello_moves(&acts, &cards, "Trello · Web", Some("Me"));
        got.sort_by(|a, b| a.key.cmp(&b.key));
        let row: Vec<(&str, &str, &str, String)> = got.iter().map(|t| (t.key.as_str(), t.title.as_str(), t.assignee.as_str(), t.done_at.to_rfc3339())).collect();
        assert_eq!(row, [("#aB3dE9fG", "Login", "Ana", "2026-10-08T10:00:00+00:00".to_string()), ("#zz", "Other", "Me", "2026-10-03T10:00:00+00:00".to_string())]);
        assert_eq!(got[0].created.unwrap().to_rfc3339(), "2020-07-11T19:09:52+00:00");
        assert_eq!(got[0].url, "https://trello.com/c/aB3dE9fG/12-login");
    }

    #[test]
    fn trello_cards_are_keyed_by_short_link() {
        let conf = TrelloConf { id: "c1".into(), ..Default::default() };
        let card = json!({ "id": "5f0a", "idShort": 12, "shortLink": "aB3dE9fG", "name": "Login", "list": { "name": "Doing" }, "url": "https://trello.com/c/aB3dE9fG/12-login" });
        let t = trello_card(&conf, &card, "Trello · Web");
        assert_eq!((t.key.as_str(), t.old_key.as_deref(), t.status.as_str(), t.place.as_str()), ("#aB3dE9fG", Some("#12"), "progress", "Trello · Web"));
        // Without a short link, the number stays the key: nothing to move.
        let t = trello_card(&conf, &json!({ "idShort": 3 }), "Trello · Web");
        assert_eq!((t.key.as_str(), t.old_key.as_deref()), ("#3", Some("#3")));
        // Marked complete, it is done while its list still says otherwise.
        let t = trello_card(&conf, &json!({ "idShort": 4, "dueComplete": true, "list": { "name": "Doing" } }), "Trello · Web");
        assert_eq!((t.status.as_str(), t.status_label.as_str()), ("done", "Doing"));
    }

    #[tokio::test]
    async fn a_completed_card_reopens_where_work_goes_on() {
        let sent = |list: &'static str| async move {
            let (api, mut rx) = fake::serve(move |line, _| (200, if line.starts_with("GET /lists/l2") { json!({ "name": list }) } else { json!({ "dueComplete": true }) })).await;
            trello_set_status(&TrelloConf { api_key: api, ..Default::default() }, "t", "c1", "l2").await.unwrap();
            fake::asked(&mut rx).into_iter().map(|(l, _)| l).filter(|l| l.starts_with("PUT")).collect::<Vec<_>>()
        };
        assert_eq!(sent("Doing").await, ["PUT /cards/c1?idList=l2", "PUT /cards/c1?dueComplete=false"]);
        assert_eq!(sent("Done").await, ["PUT /cards/c1?idList=l2"]);
    }

    #[test]
    fn a_boards_cards_are_the_users_when_theirs_or_nobodys() {
        assert!(takes(&["bob", "me"], "me") && takes(&[], "me"));
        assert!(!takes(&["bob"], "me"));
        // Who the user is could not be read: better all of them than none.
        assert!(takes(&["bob"], ""));
        let task = |gid: &str, who: Value| json!({ "gid": gid, "assignee": who });
        let list = json!({ "data": [task("1", json!({ "gid": "7", "name": "Bob" })), task("2", json!({ "gid": "42", "name": "Ana" })), task("3", Value::Null)] });
        let mine = asana_tickets(&AsanaConf::default(), &[(list, "A".into())], "42").iter().map(|t| t.mine).collect::<Vec<_>>();
        assert_eq!(mine, [false, true, true]);
        // One of several people: the ticket shows the user, not whoever comes first.
        let two = json!({ "number": 1, "assignees": { "nodes": [{ "login": "bob", "name": "Bob" }, { "login": "ana", "name": "Ana" }] } });
        assert_eq!((github_ticket(&two, "o/r", "ana").assignee, github_ticket(&two, "o/r", "").assignee), ("Ana".to_string(), "Bob".to_string()));
        let card = json!({ "members": [{ "id": "b", "fullName": "Bob" }, { "id": "a", "fullName": "Ana" }] });
        assert_eq!(trello_card(&TrelloConf::default(), &user_first(card, "/members", "id", "a"), "T").assignee, "Ana");
    }

    #[test]
    fn asana_task_in_two_projects_is_listed_once() {
        let conf = AsanaConf { id: "c1".into(), ..Default::default() };
        let web = json!({ "data": [{ "gid": "1", "name": "Login" }, { "gid": "2", "name": "Logout", "completed": true }] });
        let mobile = json!({ "data": [{ "gid": "1", "name": "Login" }, { "gid": "3", "name": "Sign up" }] });
        let t = asana_tickets(&conf, &[(web, "Asana · Web".into()), (mobile, "Asana · Mobile".into())], "");
        let got: Vec<_> = t.iter().map(|t| (t.key.as_str(), t.place.as_str(), t.status.as_str())).collect();
        assert_eq!(got, [("AS-1", "Asana · Web", "todo"), ("AS-2", "Asana · Web", "done"), ("AS-3", "Asana · Mobile", "todo")]);
    }

    #[test]
    fn asana_status_comes_from_the_picked_project() {
        let conf = AsanaConf { projects: vec!["web".into()], ..Default::default() };
        let place = |project: &str, section: &str| json!({ "project": { "gid": project }, "section": { "name": section } });
        let list = json!({ "data": [
            // Also in a project that isn't picked, listed first by Asana.
            { "gid": "1", "memberships": [place("mobile", "Done"), place("web", "In progress")] },
            // A project without sections has one all the same.
            { "gid": "2", "memberships": [place("web", "Untitled section")] },
            { "gid": "3", "memberships": [place("web", "(no section)")], "completed": true },
            { "gid": "4", "memberships": [] },
        ] });
        let t = asana_tickets(&conf, &[(list, "Asana · Web".into())], "");
        let got: Vec<_> = t.iter().map(|t| (t.status.as_str(), t.status_label.as_str())).collect();
        assert_eq!(got, [("progress", "In progress"), ("todo", "Open"), ("done", "Completed"), ("todo", "Open")]);
        // "Mine": no project picked, the task's first one.
        let task = json!({ "memberships": [place("mobile", "Doing"), place("web", "Done")] });
        assert_eq!(asana_section(asana_place(&AsanaConf::default(), &task)), "Doing");
    }

    #[tokio::test]
    async fn asana_reads_every_page_of_a_list() {
        let (api, mut rx) = fake::serve(|line, _| {
            (200, if line.contains("offset=o2") { json!({ "data": [{ "gid": "3" }], "next_page": null }) } else { json!({ "data": [{ "gid": "1" }, { "gid": "2" }], "next_page": { "offset": "o2" } }) })
        })
        .await;
        let url = format!("{api}/tasks?assignee=me");
        let got = asana_tasks(&url, &[], "t", 1000).await.unwrap();
        assert_eq!(got.iter().map(|t| t["gid"].as_str().unwrap()).collect::<Vec<_>>(), ["1", "2", "3"]);
        assert_eq!(fake::asked(&mut rx).into_iter().map(|(l, _)| l).collect::<Vec<_>>(), ["GET /tasks?assignee=me&limit=100", "GET /tasks?assignee=me&limit=100&offset=o2"]);
        // It stops at the cap, even with more pages to come.
        assert_eq!(asana_tasks(&url, &[], "t", 2).await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn a_jira_site_without_sprints_is_not_asked_for_them() {
        let searched = |conn: &'static str, fields: u16| async move {
            let (site, mut rx) = fake::serve(move |line, _| match line {
                "GET /rest/api/3/myself" => (200, json!({ "accountId": "me" })),
                "GET /rest/api/3/field" => (fields, json!([{ "id": "summary", "name": "Summary", "schema": { "type": "string" } }])),
                _ => (200, json!({ "issues": [] })),
            })
            .await;
            jira(&JiraConf { id: conn.into(), base_url: site, ..Default::default() }, "t", true, true).await.unwrap();
            fake::asked(&mut rx).pop().unwrap().1["jql"].as_str().unwrap().to_string()
        };
        assert!(!searched("no-sprints", 200).await.contains("sprint"));
        // Whether it has some could not be read: Jira says so itself if it doesn't.
        assert!(searched("unread-fields", 503).await.contains("sprint in openSprints()"));
    }

    #[tokio::test]
    async fn a_jira_issue_read_alone_still_says_whose_it_is() {
        let issue = json!({ "key": "A-1", "fields": { "summary": "Login", "assignee": { "accountId": "me", "displayName": "Ana" }, "creator": { "accountId": "me" } } });
        let (site, _rx) = fake::serve(move |line, _| match line {
            "GET /rest/api/3/myself" => (200, json!({ "accountId": "me" })),
            l if l.starts_with("GET /rest/api/3/issue/A-1?") => (200, issue.clone()),
            l if l.starts_with("GET /rest/api/3/issue/") => (404, json!({ "errorMessages": ["Issue does not exist"] })),
            _ => (200, json!([])),
        })
        .await;
        let conf = JiraConf { id: "whose".into(), base_url: site, ..Default::default() };
        let t = jira_issue(&conf, "t", "A-1").await.unwrap().unwrap();
        assert!(t.mine && t.by_me);
        assert!(jira_issue(&conf, "t", "UTF-8").await.unwrap().is_none());
    }

    #[test]
    fn linear_issue_reads_state_type_and_priority() {
        let conf = LinearConf { id: "c1".into(), ..Default::default() };
        let issue = |state: &str, kind: &str, priority: u8| {
            json!({ "identifier": "ENG-7", "state": { "name": state, "type": kind }, "priority": priority, "priorityLabel": "High", "assignee": { "name": "Ana", "isMe": true }, "team": { "name": "Web" } })
        };
        let got: Vec<_> = [issue("In Review", "started", 0), issue("Building", "started", 2), issue("Backlog", "backlog", 0), issue("Shipped", "completed", 0), issue("Duplicate", "canceled", 0)]
            .iter()
            .map(|i| linear_ticket(&conf, i))
            .map(|t| (t.status, t.priority))
            .collect();
        let want = [("review", ""), ("progress", "High"), ("todo", ""), ("done", ""), ("done", "")];
        assert_eq!(got, want.map(|(s, p)| (s.to_string(), p.to_string())));
        let t = linear_ticket(&conf, &issue("Todo", "unstarted", 0));
        assert_eq!((t.key.as_str(), t.place.as_str(), t.mine), ("ENG-7", "Linear · Web", true));
        // Marked as a duplicate: closed, whatever its state is called.
        assert_eq!(linear_ticket(&conf, &issue("Double", "duplicate", 0)).status, "done");
        let mut i = issue("Todo", "unstarted", 0);
        i["cycle"] = json!({ "number": 12, "name": null });
        assert_eq!(linear_ticket(&conf, &i).sprint, "Cycle 12");
    }

    #[test]
    fn linear_cycles_count_only_the_picked_teams() {
        let teams = json!([{ "key": "ENG", "cyclesEnabled": false }, { "key": "OPS", "cyclesEnabled": true }]);
        let conf = |teams: &[&str]| LinearConf { teams: teams.iter().map(|t| t.to_string()).collect(), ..Default::default() };
        assert!(linear_cycles_on(&conf(&[]), &teams), "no team picked: every team counts");
        assert!(!linear_cycles_on(&conf(&["ENG"]), &teams));
        assert!(linear_cycles_on(&conf(&["ENG", "OPS"]), &teams));
        assert!(!linear_cycles_on(&conf(&[]), &json!([])));
    }

    #[test]
    fn jira_comments_keep_paragraphs_breaks_and_links() {
        let doc = adf_doc("See [retry.ts:42](https://github.com/a/b/blob/1234567/retry.ts#L42) now\nand https://x.test/a.\n\n\nDone");
        let p = &doc["content"];
        assert_eq!(p.as_array().unwrap().len(), 2);
        let line = &p[0]["content"];
        assert_eq!(line[0], json!({ "type": "text", "text": "See " }));
        assert_eq!(line[1]["text"], "retry.ts:42");
        assert_eq!(line[1]["marks"][0]["attrs"]["href"], "https://github.com/a/b/blob/1234567/retry.ts#L42");
        assert_eq!(line[2], json!({ "type": "text", "text": " now" }));
        assert_eq!(line[3], json!({ "type": "hardBreak" }));
        assert_eq!(line[5]["marks"][0]["attrs"]["href"], "https://x.test/a");
        assert_eq!(line[6], json!({ "type": "text", "text": "." }));
        assert_eq!(p[1]["content"][0]["text"], "Done");
    }

    #[test]
    fn linear_comments_keep_replies_under_their_thread_oldest_first() {
        let nodes = json!([
            { "id": "b", "body": "Second", "createdAt": "2026-11-14T10:00:00.000Z", "botActor": { "name": "GitHub" }, "children": { "nodes": [] } },
            { "id": "a", "body": "First", "createdAt": "2026-11-13T10:00:00.000Z", "user": { "name": "Ana" }, "reactions": [
                { "emoji": "+1", "user": { "id": "u2", "name": "Cy" } },
                { "emoji": "heart", "user": null, "externalUser": { "name": "Bo" } },
                { "emoji": "+1", "user": { "id": "me", "name": "Ana" } },
            ], "children": { "nodes": [
                { "id": "a2", "body": "Later reply", "createdAt": "2026-11-13T12:00:00.000Z", "user": { "name": "Ana" } },
                { "id": "a1", "body": "Reply", "createdAt": "2026-11-13T11:00:00.000Z", "user": null, "externalUser": { "name": "Bo" } },
            ] } },
        ]);
        let t = linear_threads(&nodes, "me");
        let ids = |l: &[TicketComment]| l.iter().map(|c| c.id.clone()).collect::<Vec<_>>();
        assert_eq!(ids(&t), ["a", "b"]);
        assert_eq!(ids(&t[0].replies), ["a1", "a2"]);
        assert_eq!((t[0].replies[0].author.as_str(), t[1].author.as_str()), ("Bo", "GitHub"));
        // Grouped by name in the order first left, the viewer's marked and named first, external users named.
        let r = |key: &str, count, mine, people: &[&str]| CommentReaction { key: key.into(), emoji: String::new(), count, mine, people: people.iter().map(|p| p.to_string()).collect() };
        assert_eq!(t[0].reactions, [r("+1", 2, true, &["Ana", "Cy"]), r("heart", 1, false, &["Bo"])]);
        assert!(t[1].reactions.is_empty());
    }

    #[test]
    fn linear_labels_skip_groups_and_repeats() {
        let team = json!([
            { "id": "g", "name": "Type", "isGroup": true },
            { "id": "b", "name": "Bug", "color": "#eb5757", "parent": { "name": "Type" } },
            { "id": "w", "name": "web", "color": "#000" },
        ]);
        let workspace = json!([{ "id": "w", "name": "web", "color": "#000" }, { "id": "a", "name": "Area", "color": "#fff" }]);
        let got: Vec<_> = linear_label_options(&[&team, &workspace]).into_iter().map(|o| (o.id, o.group)).collect();
        assert_eq!(got, [("a".into(), String::new()), ("w".into(), String::new()), ("b".into(), "Type".into())]);
    }

    #[test]
    fn jira_assignees_by_name_skip_inactive() {
        let users = json!([
            { "accountId": "b1", "displayName": "bea Roy", "active": true },
            { "accountId": "x9", "displayName": "Gone Person", "active": false },
            { "accountId": "a1", "displayName": "Al Martin", "active": true },
            { "accountId": "", "displayName": "No id" },
        ]);
        let got: Vec<_> = jira_people(&users).into_iter().map(|o| (o.id, o.name)).collect();
        assert_eq!(got, [("a1".into(), "Al Martin".into()), ("b1".into(), "bea Roy".into())]);
        assert_eq!(id_or_null(""), Value::Null, "empty means nobody");
    }

    #[test]
    fn jira_editmeta_gives_priorities_and_types() {
        let meta = json!({ "fields": { "priority": { "allowedValues": [{ "id": "2", "name": "High" }, { "id": "3", "name": "Medium" }] }, "issuetype": { "allowedValues": [{ "id": "10001", "name": "Bug" }] } } });
        let f = jira_fields_from(&meta);
        assert_eq!(f.priorities.iter().map(|o| o.name.as_str()).collect::<Vec<_>>(), ["High", "Medium"]);
        assert_eq!((f.types[0].id.as_str(), f.types[0].name.as_str()), ("10001", "Bug"));
        assert!(jira_fields_from(&json!({ "fields": {} })).priorities.is_empty(), "no priority on the edit screen");
        assert!(!f.sprint && !f.parent && !f.estimate, "none on the edit screen");
        let meta = json!({ "fields": { "parent": {}, "timetracking": {}, "customfield_11004": { "schema": { "custom": "com.pyxis.greenhopper.jira:gh-sprint" } } } });
        let f = jira_fields_from(&meta);
        assert!(f.sprint && f.parent && f.estimate);
    }

    #[test]
    fn open_sprint_and_sprint_choices() {
        let sprint = |id: u64, state: &str, start: Option<&str>| json!({ "id": id, "name": format!("S{id}"), "state": state, "boardId": 3, "startDate": start });
        let fields = json!({ "summary": "x", "labels": ["a"], "customfield_11004": [sprint(1, "closed", None), sprint(4, "future", None), sprint(2, "active", None)] });
        assert_eq!(jira_open_sprint(&fields), "S2", "the active one before one to come");
        assert_eq!(jira_open_sprint(&json!({ "customfield_11004": [sprint(1, "closed", None)] })), "", "only closed sprints");
        let all = field_sprints(&json!([sprint(1, "closed", None), sprint(9, "future", None), sprint(7, "future", Some("2026-12-14T09:00:00.000Z")), sprint(5, "active", None)]));
        let got: Vec<_> = sprint_choices(all).into_iter().map(|c| (c.id, c.note)).collect();
        assert_eq!(got, [("5".into(), "Active".into()), ("7".into(), "Starts Dec 14".into()), ("9".into(), String::new())]);
        let cycles = linear_cycles_from(&json!([{ "id": "b", "number": 8, "name": "", "isActive": false }, { "id": "a", "number": 7, "name": "Polish", "isActive": true }]));
        assert_eq!(cycles.iter().map(|c| (c.name.as_str(), c.note.as_str())).collect::<Vec<_>>(), [("Polish", "Active"), ("Cycle 8", "")]);
    }

    #[test]
    fn trello_auth_stays_out_of_urls() {
        let mut conf = TrelloConf { api_key: "k1".into(), ..Default::default() };
        let r = trello_req(&conf, "t1", reqwest::Method::GET, "/members/me?fields=fullName").build().unwrap();
        assert_eq!(r.url().as_str(), "https://api.trello.com/1/members/me?fields=fullName");
        assert_eq!(r.headers()["authorization"], r#"OAuth oauth_consumer_key="k1", oauth_token="t1""#);
        conf.oauth = true;
        let r = trello_req(&conf, "t2", reqwest::Method::GET, "/members/me").build().unwrap();
        assert_eq!(r.url().as_str(), "https://trello.com/1/members/me");
        assert_eq!(r.headers()["authorization"], "Bearer t2");
    }

    #[tokio::test]
    async fn jira_issue_refuses_odd_keys() {
        let conf: JiraConf = serde_json::from_value(json!({ "baseUrl": "https://x.atlassian.net", "email": "a@b.c" })).unwrap();
        assert!(matches!(jira_issue(&conf, "t", "ATL-1/../../x").await, Err(Error::Invalid(_))));
    }

    #[test]
    fn github_issue_as_ticket() {
        let issue = json!({
            "number": 42, "title": "Crash on save", "body": "Steps…", "url": "https://github.com/o/r/issues/42", "state": "OPEN",
            "assignees": { "nodes": [{ "login": "ana", "name": "" }] },
            "labels": { "nodes": [{ "name": "type: bug" }, { "name": "ui" }] },
            "comments": { "totalCount": 3 }, "milestone": { "title": "v2.4.0" },
            "projectItems": { "nodes": [{ "project": { "title": "Roadmap" }, "fieldValueByName": null }, { "project": { "title": "Sprint board" }, "fieldValueByName": { "name": "In review" } }] }
        });
        let t = github_ticket(&issue, "o/r", "ana");
        assert_eq!((t.key.as_str(), t.id.as_str(), t.conn.as_str(), t.source.as_str()), ("#42", "42", "o/r", "github"));
        assert_eq!((t.status.as_str(), t.status_label.as_str(), t.where_label.as_str(), t.place.as_str()), ("review", "In review", "GitHub · Sprint board", "GitHub · o/r"));
        assert_eq!((t.kind.as_str(), t.assignee.as_str(), t.comments), ("Bug", "ana", 3));
        assert_eq!((t.labels, t.fix_versions), (vec!["type: bug".to_string(), "ui".into()], vec!["v2.4.0".to_string()]));
        assert!(t.mine && !github_ticket(&issue, "o/r", "bob").mine);
        // Without a board: open or closed; the issue type wins over labels.
        let plain = json!({ "number": 7, "state": "OPEN", "issueType": { "name": "Task" }, "labels": { "nodes": [{ "name": "enhancement" }] } });
        let t = github_ticket(&plain, "o/r", "");
        assert_eq!((t.status.as_str(), t.status_label.as_str(), t.kind.as_str(), t.assignee.as_str()), ("todo", "Open", "Task", "Unassigned"));
        assert_eq!(github_kind(&json!({}), &["Enhancement".into()]), "Feature");
        // Closed from its page while its card still sits in a working column.
        let closed = |column: &str| json!({ "number": 8, "state": "CLOSED", "projectItems": { "nodes": [{ "fieldValueByName": { "name": column } }] } });
        let got = ["In progress", "Done"].map(|c| github_ticket(&closed(c), "o/r", "")).map(|t| (t.status, t.status_label));
        assert_eq!(got, [("done".to_string(), "Closed".to_string()), ("done".into(), "Done".into())]);
    }

    #[test]
    fn tickets_tell_who_created_them_and_when_someone_else_last_commented() {
        // Jira: its creator, and comments in its own date form, read in UTC.
        let conf = JiraConf::default();
        let c = |who: &str, at: &str| json!({ "author": { "accountId": who }, "created": at });
        let issue = json!({ "key": "A-1", "fields": { "creator": { "accountId": "me" }, "comment": { "total": 3, "comments": [c("bob", "2026-12-01T10:00:00.000+0100"), c("ana", "2026-12-01T08:30:00.000-0100"), c("me", "2026-12-02T10:00:00.000+0000")] } } });
        let t = jira_ticket(&conf, &issue, "me");
        assert!(t.by_me && !jira_ticket(&conf, &issue, "bob").by_me);
        assert_eq!(t.others_comment_at.as_deref(), Some("2026-12-01T09:30:00.000Z"));
        assert_eq!(jira_ticket(&conf, &json!({ "key": "A-2", "fields": {} }), "me").others_comment_at, None);
        // Linear: bots have no user.
        let lin = LinearConf::default();
        let i = json!({ "creator": { "isMe": true }, "comments": { "nodes": [{ "createdAt": "2026-12-01T09:00:00.000Z", "user": null }, { "createdAt": "2026-12-02T09:00:00.000Z", "user": { "isMe": true } }] } });
        let t = linear_ticket(&lin, &i);
        assert!(t.by_me);
        assert_eq!(t.others_comment_at.as_deref(), Some("2026-12-01T09:00:00.000Z"));
        // GitHub: the issue's author and its last comments.
        let issue = json!({ "number": 1, "author": { "login": "ana" }, "comments": { "nodes": [{ "createdAt": "2026-12-01T09:00:00Z", "author": { "login": "bob" } }, { "createdAt": "2026-12-03T09:00:00Z", "author": { "login": "ana" } }] } });
        let t = github_ticket(&issue, "o/r", "ana");
        assert!(t.by_me && !github_ticket(&issue, "o/r", "bob").by_me);
        assert_eq!(t.others_comment_at.as_deref(), Some("2026-12-01T09:00:00.000Z"));
        // Trello: from the board's comments, the user's own left out, the latest of several boards kept.
        let mut cards = vec![trello_card(&TrelloConf::default(), &json!({ "id": "c1", "idShort": 1 }), "T"), trello_card(&TrelloConf::default(), &json!({ "id": "c2", "idShort": 2 }), "T")];
        let a = |card: &str, who: &str, at: &str| json!({ "idMemberCreator": who, "date": at, "data": { "card": { "id": card } } });
        trello_others(&json!([a("c1", "me", "2026-12-03T09:00:00.000Z"), a("c1", "bob", "2026-12-02T09:00:00.000Z")]), "me", &mut cards);
        trello_others(&json!([a("c1", "ana", "2026-12-01T09:00:00.000Z")]), "me", &mut cards);
        assert_eq!(cards.iter().map(|t| t.others_comment_at.as_deref()).collect::<Vec<_>>(), [Some("2026-12-02T09:00:00.000Z"), None]);
        assert!(!cards[0].by_me);
        // Asana: the task's creator.
        let task = json!({ "data": [{ "gid": "1", "created_by": { "gid": "42" } }, { "gid": "2", "created_by": { "gid": "7" } }] });
        let by = asana_tickets(&AsanaConf::default(), &[(task, "A".into())], "42").iter().map(|t| t.by_me).collect::<Vec<_>>();
        assert_eq!(by, [true, false]);
    }

    #[test]
    fn priorities_rank_across_trackers() {
        let ranks = |names: &[&str]| names.iter().map(|n| priority_rank(n)).collect::<Vec<_>>();
        assert_eq!(ranks(&["Highest", "High", "Medium", "Low", "Lowest", ""]), [0, 1, 2, 3, 4, 5]);
        assert_eq!(ranks(&["Urgent", "Blocker", "Critical", "Major", "Minor", "Trivial"]), [0, 0, 0, 1, 3, 4]);
        assert_eq!(ranks(&["P0", "P1 - High", "priority/p3", "Très haute", "Basse", "Whatever"]), [0, 1, 3, 0, 3, 2]);
        // Only labels that name a priority count, the most urgent wins.
        assert_eq!(priority_label(["bug", "Low", "priority: high", "ui"]), "priority: high");
        assert_eq!(priority_label(["bug", "highlight", "P2"]), "P2");
        assert_eq!(priority_label(["bug", "frontend"]), "");
        // Trello labels, Asana's Priority field, GitHub's board field over its labels.
        let conf = TrelloConf::default();
        assert_eq!(trello_card(&conf, &json!({ "labels": [{ "name": "Design" }, { "name": "Urgent" }] }), "T").priority, "Urgent");
        let asana = AsanaConf::default();
        let task = json!({ "data": [{ "gid": "1", "custom_fields": [{ "name": "Effort", "display_value": "S" }, { "name": "Priority", "display_value": "High" }] }] });
        assert_eq!(asana_tickets(&asana, &[(task, "A".into())], "")[0].priority, "High");
        let issue = json!({ "labels": { "nodes": [{ "name": "P3" }] }, "projectItems": { "nodes": [{ "priority": { "name": "P1" } }] } });
        assert_eq!(github_ticket(&issue, "o/r", "").priority, "P1");
        assert_eq!(github_ticket(&json!({ "labels": { "nodes": [{ "name": "P3" }] } }), "o/r", "").priority, "P3");
    }

    #[test]
    fn github_conn_takes_plain_names_only() {
        assert_eq!(github_conn("acme/.github"), Some(("acme", ".github")));
        for bad in ["../x", "acme/..", "acme", "acme/r/x", "acme/r?x", "/r", "acme/"] {
            assert_eq!(github_conn(bad), None, "{bad}");
        }
    }

    #[test]
    fn branches_named_after_github_issues() {
        let got: Vec<_> = ["128-checkout-crash", "fix/128-gift-card", "feat/128_gift-card", "release/0.19.1", "feat/2fa-login", "main", "fix/128"].iter().map(|b| issue_key(b)).collect();
        assert_eq!(got, [Some("#128".to_string()), Some("#128".into()), Some("#128".into()), None, None, None, None]);
    }

    #[test]
    fn github_done_skips_dropped_and_old_issues() {
        let since = DateTime::parse_from_rfc3339("2026-10-01T00:00:00Z").unwrap().with_timezone(&Utc);
        let issue = |closed: &str, reason: &str| json!({ "number": 9, "title": "Login", "url": "u", "state": "CLOSED", "stateReason": reason, "createdAt": "2026-09-30T10:00:00Z", "closedAt": closed, "labels": { "nodes": [{ "name": "bug" }] }, "assignees": { "nodes": [{ "login": "ana", "name": "Ana B" }] } });
        let t = github_done_ticket(&issue("2026-10-02T10:00:00Z", "COMPLETED"), "o/r", since).unwrap();
        assert_eq!((t.key.as_str(), t.kind.as_str(), t.assignee.as_str(), t.place.as_str()), ("#9", "Bug", "Ana B", "GitHub · o/r"));
        assert_eq!(t.labels, ["bug"]);
        assert!(github_done_ticket(&issue("2026-10-02T10:00:00Z", "NOT_PLANNED"), "o/r", since).is_none());
        assert!(github_done_ticket(&issue("2026-09-30T12:00:00Z", "COMPLETED"), "o/r", since).is_none());
    }

    #[test]
    fn adf_flatten() {
        let doc = json!({"type":"doc","content":[
            {"type":"paragraph","content":[{"type":"text","text":"Hello"}]},
            {"type":"taskList","content":[{"type":"taskItem","attrs":{"state":"DONE"},"content":[{"type":"text","text":"A"}]}]}
        ]});
        let mut s = String::new();
        let mut c = Vec::new();
        adf_text(&doc, &mut s, &mut c);
        assert_eq!(s.trim(), "Hello");
        assert_eq!(c.len(), 1);
        assert!(c[0].done);
    }

    #[test]
    fn jira_descriptions_go_to_markdown_and_back_keeping_what_did_not_change() {
        let p = |text: &str| json!({ "type": "paragraph", "content": [{ "type": "text", "text": text }] });
        let item = |text: &str| json!({ "type": "listItem", "content": [p(text)] });
        let doc = json!({ "type": "doc", "version": 1, "content": [
            { "type": "heading", "attrs": { "level": 2 }, "content": [{ "type": "text", "text": "Contexte", "marks": [{ "type": "underline" }, { "type": "strong" }] }] },
            { "type": "paragraph", "content": [
                { "type": "text", "text": "Show the " }, { "type": "text", "text": "L1 ", "marks": [{ "type": "strong" }] },
                { "type": "text", "text": "only. See " }, { "type": "text", "text": "the doc", "marks": [{ "type": "link", "attrs": { "href": "https://x.test/doc" } }] },
                { "type": "hardBreak" }, { "type": "text", "text": "Asked by " }, { "type": "mention", "attrs": { "id": "1", "text": "@Ana" } }
            ] },
            { "type": "bulletList", "content": [item("No two L1"), { "type": "listItem", "content": [p("Trim the migrations"), { "type": "bulletList", "content": [item("Feedback"), item("Questions")] }] }] },
            { "type": "orderedList", "attrs": { "order": 1 }, "content": [item("Plan a demo")] },
            { "type": "taskList", "attrs": { "localId": "t" }, "content": [
                { "type": "taskItem", "attrs": { "localId": "a", "state": "DONE" }, "content": [{ "type": "text", "text": "Checked" }] },
                { "type": "taskList", "attrs": { "localId": "u" }, "content": [{ "type": "taskItem", "attrs": { "localId": "b", "state": "TODO" }, "content": [{ "type": "text", "text": "Sub-task" }] }] }
            ] },
            { "type": "mediaSingle", "attrs": { "layout": "center" }, "content": [{ "type": "media", "attrs": { "id": "m1", "type": "file", "collection": "c" } }] },
            { "type": "table", "attrs": { "isNumberColumnEnabled": false, "layout": "default" }, "content": [
                { "type": "tableRow", "content": [{ "type": "tableHeader", "attrs": {}, "content": [p("Query")] }, { "type": "tableHeader", "attrs": {}, "content": [p("Expected")] }] },
                { "type": "tableRow", "content": [{ "type": "tableCell", "attrs": {}, "content": [p("a|b")] }, { "type": "tableCell", "attrs": {}, "content": [p("ok")] }] }
            ] },
            { "type": "panel", "attrs": { "panelType": "info" }, "content": [p("Note"), p("More")] },
            { "type": "codeBlock", "attrs": { "language": "graphql" }, "content": [{ "type": "text", "text": "query {\n  a\n}" }] },
            { "type": "rule" },
            { "type": "paragraph", "content": [] }
        ] });
        let md = adf_md(&doc);
        assert_eq!(
            md,
            "## **Contexte**\n\nShow the **L1** only. See [the doc](https://x.test/doc)\nAsked by @Ana\n\n- No two L1\n- Trim the migrations\n  - Feedback\n  - Questions\n\n1. Plan a demo\n\n- [x] Checked\n  - [ ] Sub-task\n\n[[Picture]]\n\n| Query | Expected |\n| --- | --- |\n| a\\|b | ok |\n\n> Note\n>\n> More\n\n```graphql\nquery {\n  a\n}\n```\n\n---"
        );
        // Unchanged, every block comes back as Jira had it; the empty paragraph goes.
        let blocks = doc["content"].as_array().unwrap();
        assert_eq!(adf_update(&md, &doc)["content"].as_array().unwrap(), &blocks[..blocks.len() - 1]);

        // A changed block is read anew, nested items in their item; the others stay, the picture where the text moved it.
        let edited = md.replace("  - Questions", "  - Questions\n  - Answers").replace("1. Plan a demo", "1. Demo given on Dec 2").replace("[[Picture]]\n\n", "") + "\n\n[[Picture]]";
        let got = adf_update(&edited, &doc);
        let c = got["content"].as_array().unwrap();
        assert_eq!((c[0].clone(), c[1].clone(), c[4].clone(), c[5].clone(), c[9].clone()), (blocks[0].clone(), blocks[1].clone(), blocks[4].clone(), blocks[6].clone(), blocks[5].clone()));
        let nested = &c[2]["content"][1]["content"][1];
        assert_eq!(nested["type"], "bulletList", "{}", c[2]);
        assert_eq!(nested["content"][2]["content"][0]["content"][0]["text"], "Answers");
        assert_eq!(c[3]["content"][0]["content"][0]["content"][0]["text"], "Demo given on Dec 2");
    }

    #[test]
    fn markdown_nests_lists_only_where_jira_allows_and_reads_tables_and_quotes() {
        let doc = adf_markdown("- a\n  1. a1\n  - [ ] not under a bullet\n- [ ] t\n  - [x] t1\n\n| A | B |\n|---|:-:|\n| c |\n\n> ## Heads up\n> - one");
        let types: Vec<&str> = doc["content"].as_array().unwrap().iter().map(|n| n["type"].as_str().unwrap()).collect();
        assert_eq!(types, ["bulletList", "taskList", "taskList", "table", "blockquote"]);
        assert_eq!(doc["content"][0]["content"][0]["content"][1]["type"], "orderedList");
        assert_eq!(doc["content"][2]["content"][1]["type"], "taskList", "a task list nests in its parent list");
        let rows = &doc["content"][3]["content"];
        assert_eq!((rows[0]["content"][1]["type"].as_str(), rows[1]["content"].as_array().unwrap().len()), (Some("tableHeader"), 2), "{rows}");
        assert_eq!(rows[1]["content"][1]["content"][0]["content"], json!([]), "a missing cell is an empty one");
        let quote = &doc["content"][4]["content"];
        assert_eq!((quote[0]["type"].as_str(), quote[0]["content"][0]["text"].as_str(), quote[1]["type"].as_str()), (Some("paragraph"), Some("Heads up"), Some("bulletList")));
    }

    #[test]
    fn markdown_tickets_become_adf_with_their_checks_as_criteria() {
        let md = "## Context\nTeams copy rows **by hand**,\none at a time. See https://atlas.test/report.\n\n## Steps\n1. Add `export()`\n2) Wire the button\n\n## Acceptance criteria\n- [ ] A CSV downloads\n- [x] Old exports still open\n- Plain bullet\n\n```ts\nexport();\n```\n---\nDone.";
        let doc = adf_markdown(md);
        let types: Vec<&str> = doc["content"].as_array().unwrap().iter().map(|n| n["type"].as_str().unwrap()).collect();
        assert_eq!(types, ["heading", "paragraph", "heading", "orderedList", "heading", "taskList", "bulletList", "codeBlock", "rule", "paragraph"]);
        let p = &doc["content"][1]["content"];
        assert_eq!(p[0], json!({ "type": "text", "text": "Teams copy rows " }));
        assert_eq!(p[1], json!({ "type": "text", "text": "by hand", "marks": [{ "type": "strong" }] }));
        assert_eq!(p[3]["type"], "hardBreak");
        assert_eq!(p[5]["marks"][0]["attrs"]["href"], "https://atlas.test/report", "{p}");
        assert_eq!(doc["content"][3]["content"][0]["content"][0]["content"][1], json!({ "type": "text", "text": "export()", "marks": [{ "type": "code" }] }));
        assert_eq!(doc["content"][3]["content"].as_array().unwrap().len(), 2, "both numbered styles");
        assert_eq!(doc["content"][7]["attrs"]["language"], "ts");
        assert_eq!(doc["content"][7]["content"][0]["text"], "export();");
        let item = &doc["content"][5]["content"][1];
        assert!(item["attrs"]["localId"].as_str().is_some_and(|id| !id.is_empty()) && item["attrs"]["state"] == "DONE", "{item}");
        // As the Tickets screen reads a Jira description back.
        let (mut text, mut criteria) = (String::new(), Vec::new());
        adf_text(&doc, &mut text, &mut criteria);
        let got: Vec<(&str, bool)> = criteria.iter().map(|c| (c.text.as_str(), c.done)).collect();
        assert_eq!(got, [("A CSV downloads", false), ("Old exports still open", true)]);
        assert!(text.contains("Plain bullet") && text.contains("Context"), "{text}");
    }

    #[test]
    fn unpaired_marks_stay_text() {
        assert_eq!(spans("a **b** c **d", "**"), [(false, "a "), (true, "b"), (false, " c **d")]);
        assert_eq!(spans("`x`", "`"), [(true, "x")]);
        assert_eq!(adf_inline("2 * 3 = 6"), [json!({ "type": "text", "text": "2 * 3 = 6" })]);
        assert!(bullet_item("---").is_none() && bullet_item("**bold**").is_none() && numbered_item("2026 was").is_none());
        assert_eq!(heading_item("### Notes ##"), Some((3, "Notes")));
        assert_eq!(heading_item("#hashtag"), None);
    }

    #[test]
    fn trello_cards_keep_their_checks_in_checklists() {
        let md = "## Context\nWhy.\n\n## Acceptance criteria\n- [ ] A CSV downloads\n- [x] Old exports open\n\n## Done when\n- [ ] Docs updated\n\n## Notes\nSee the report.";
        let (desc, lists) = task_lists(md);
        assert_eq!(desc, "## Context\nWhy.\n\n## Notes\nSee the report.");
        let got: Vec<(&str, Vec<(&str, bool)>)> = lists.iter().map(|(n, items)| (n.as_str(), items.iter().map(|c| (c.text.as_str(), c.done)).collect())).collect();
        assert_eq!(got, [("Acceptance criteria", vec![("A CSV downloads", false), ("Old exports open", true)]), ("Done when", vec![("Docs updated", false)])]);
        let (desc, lists) = task_lists("- [ ] Only a check");
        assert_eq!((desc.as_str(), lists[0].0.as_str()), ("", "Checklist"));
    }

    #[test]
    fn places_from_each_tracker() {
        let jira = JiraConf { id: "j1".into(), base_url: "https://atlas.test".into(), projects: vec!["ATL".into()], ..Default::default() };
        let project = |key: &str| json!({ "key": key, "name": "Atlas", "issueTypes": [{ "id": "1", "name": "Story" }, { "id": "2", "name": "Sub-task", "subtask": true }, { "id": "3", "name": "Bug" }] });
        let p = jira_place(&jira, &project("atl")).unwrap();
        assert_eq!((p.id.as_str(), p.name.as_str(), p.kind_required), ("atl", "Jira · Atlas (atl)", true));
        assert_eq!(p.kinds.iter().map(|k| (k.id.as_str(), k.name.as_str())).collect::<Vec<_>>(), [("1", "Story"), ("3", "Bug")], "no sub-tasks");
        assert!(jira_place(&jira, &project("MNC")).is_none(), "only the picked projects");

        let linear = LinearConf { id: "l1".into(), teams: vec!["ENG".into()], ..Default::default() };
        let v = json!({
            "teams": { "nodes": [
                { "id": "t-eng", "key": "ENG", "name": "Engineering", "labels": { "nodes": [{ "id": "bug", "name": "Bug" }, { "id": "g", "name": "Area", "isGroup": true }] } },
                { "id": "t-ops", "key": "OPS", "name": "Ops", "labels": { "nodes": [] } }
            ] },
            "issueLabels": { "nodes": [{ "id": "feat", "name": "Feature" }] }
        });
        let places = linear_places_from(&linear, &v);
        assert_eq!(places.len(), 1);
        assert_eq!((places[0].id.as_str(), places[0].name.as_str()), ("t-eng", "Linear · Engineering"));
        assert_eq!(places[0].kinds.iter().map(|k| k.name.as_str()).collect::<Vec<_>>(), ["Bug", "Feature"], "team and workspace labels, no groups");

        let trello = TrelloConf { id: "t1".into(), ..Default::default() };
        let board = json!({ "name": "Roadmap", "lists": [{ "id": "l-todo", "name": "To do" }, { "id": "l-done", "name": "Done" }], "labels": [{ "id": "a", "name": "Bug", "color": "red" }, { "id": "b", "name": "", "color": "green" }] });
        let p = trello_place(&trello, &board).unwrap();
        assert_eq!((p.id.as_str(), p.name.as_str()), ("l-todo", "Trello · Roadmap · To do"));
        assert_eq!(p.kinds.iter().map(|k| k.name.as_str()).collect::<Vec<_>>(), ["Bug", "green"], "a nameless label goes by its color");
        assert!(trello_place(&trello, &json!({ "name": "Empty", "lists": [] })).is_none());
    }
}
