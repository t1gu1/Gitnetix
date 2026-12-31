//! Long-running AI agent sessions (Claude Code CLI and friends), one per
//! branch or worktree. They keep running when the UI switches project.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{broadcast, mpsc, oneshot};

use crate::ai::{self, Resolved};
use crate::error::{Error, Result};
use crate::msg;
use crate::events::Event;
use crate::git::Git;
use crate::limits::{self, Limit};
use crate::store::{now, ConnectMethod};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AgentStatus {
    Running,
    Waiting,
    Paused,
    Failed,
    Done,
    Stopped,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LogLine {
    /// cmd | ai | ok | dim | err | wait | run | files | limit | task | agent (a subagent's start, as JSON)
    pub kind: String,
    pub text: String,
    /// When it was logged, in ms since the Unix epoch. Lines from before timestamps have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<i64>,
    /// The subagent that logged it, by its CLI task id: the UI shows it under that subagent, not as the agent's own work.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
}

impl LogLine {
    pub fn new(kind: &str, text: impl Into<String>) -> Self {
        LogLine { kind: kind.into(), text: text.into(), at: Some(chrono::Utc::now().timestamp_millis()), agent: None }
    }

    /// This line, logged by subagent `agent`.
    fn by(self, agent: &str) -> Self {
        LogLine { agent: Some(agent.into()), ..self }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSession {
    pub id: String,
    pub project_id: String,
    pub branch: String,
    pub cwd: String,
    pub worktree: bool,
    pub status: AgentStatus,
    pub request: String,
    pub agent_label: String,
    pub lines: Vec<LogLine>,
    pub started_at: String,
    pub updated_at: String,
    /// The CLI's session id (`resumes`), used to resume the conversation.
    pub resume_id: Option<String>,
    /// What the session was started on; follow-ups reuse it.
    #[serde(default)]
    pub ai: Option<Resolved>,
    /// Messages sent while it works, in order; they go out together when its turn ends while background work goes on
    /// (`turn_over`), else when the run ends.
    #[serde(default)]
    pub queued: Vec<String>,
    /// The CLI's process while it works. Saved so another Gitnetix on this folder sees the run is still going.
    #[serde(default)]
    pub pid: Option<u32>,
    /// What its last run was asked, which Retry asks again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_prompt: Option<String>,
    /// The usage limit its last run stopped at: it waits, status `Waiting`, until the limit resets or you continue it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<Limit>,
    /// Actions its run waits on you to allow or refuse (Claude Code outside Bypass), oldest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub asks: Vec<Ask>,
    /// Work its run left going in the background (Claude Code), oldest first: the run waits for it before it ends.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tasks: Vec<SubTask>,
    /// A ticket study: where its ticket goes, and the throwaway checkouts it reads.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub study: Option<TicketStudy>,
/// The MCP servers its last run could not use until you sign in to them (Claude Code's `needs-auth`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sign_ins: Vec<String>,
    /// Its conversation in the API's prompt cache, from the last request its CLI made (Claude Code).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache: Option<PromptCache>,
    /// The CLI (claude, copilot, codex, agy) of a session you run yourself in a terminal (or an editor) in this checkout,
    /// not one Gitnetix runs: shown read-only from the files that CLI writes while the Gitnetix MCP server it loaded says
    /// it is open (`attach_terminal`). `resume_id` picks it up in that CLI.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal: Option<String>,
    /// What it keeps its branch rebased onto by itself (`Project::auto_rebase`): each of its runs starts with that rule.
    /// None with the option off, and on a branch others share.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rebase_onto: Option<String>,
}

/// What the API keeps of a conversation in its prompt cache: a message sent before `at` + `ttl` reads `tokens` back
/// cheaply; after, or on another model, the next request writes them all again.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptCache {
    /// When the last request's answer came, in ms since the Unix epoch; 0 once the model changed. The API counts from
    /// the request's start, a few seconds earlier.
    pub at: i64,
    /// What the last request sent.
    pub tokens: u64,
    /// How long the API keeps it, in ms: 1 h or 5 min, as the CLI's last cache write said.
    pub ttl: i64,
}

impl PromptCache {
    const HOUR: i64 = 3_600_000;

    /// The cache after a request whose `usage` the CLI reported, None without one. A request that only read keeps the
    /// lifetime of the write before it.
    fn after(usage: &Value, before: Option<PromptCache>, at: i64) -> Option<PromptCache> {
        let n = |k: &str| usage[k].as_u64().unwrap_or(0);
        let input = usage["input_tokens"].as_u64()?;
        let written = |k: &str| usage["cache_creation"][k].as_u64().unwrap_or(0) > 0;
        let ttl = if written("ephemeral_1h_input_tokens") {
            Self::HOUR
        } else if written("ephemeral_5m_input_tokens") {
            300_000
        } else {
            before.map_or(Self::HOUR, |b| b.ttl)
        };
        Some(PromptCache { at, tokens: input + n("cache_creation_input_tokens") + n("cache_read_input_tokens"), ttl })
    }
}

/// An agent writing a ticket after reading, and running when it helps, the code of throwaway checkouts of each
/// project's default branch. The checkouts go with the session, or once its ticket is created.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TicketStudy {
    /// The ticket template it writes with.
    pub template: String,
    /// Where the ticket goes, as `tickets.create` takes it: tracker, connection, place and kind.
    pub source: String,
    pub conn: String,
    pub place: String,
    pub kind: Option<String>,
    /// Its checkouts, the session's own first.
    pub checkouts: Vec<StudyCheckout>,
    /// With a key, it rewrites that ticket instead: `old_title` and `old_body` are the text it started from, which
    /// `tickets.setText` checks nobody changed since.
    pub key: String,
    pub old_title: String,
    pub old_body: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StudyCheckout {
    pub project_id: String,
    pub path: String,
}

/// A sub agent, workflow or command a Claude Code run started in the background (`background_tasks_changed`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubTask {
    /// The CLI's task id.
    pub id: String,
    /// agent | workflow | shell | other
    pub kind: String,
    pub description: String,
    /// When it started, in ms since the Unix epoch.
    pub at: i64,
    /// What it does now, from its last progress event.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub doing: String,
    /// A workflow's agents: [ended, started].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agents: Option<[u32; 2]>,
    /// A workflow's agents by index: whether each ended. Its progress events only send the rows that changed.
    #[serde(skip)]
    rows: HashMap<u64, bool>,
}

impl SubTask {
    /// "workflow \"Review\"", as the resume message names it.
    fn named(&self) -> String {
        let what = if self.kind == "workflow" { "workflow" } else { "subagent" };
        format!("{what} \"{}\"", self.description)
    }
}

/// What a CLI `task_type` is: agent | workflow | shell | other.
fn task_kind(task_type: &str) -> &'static str {
    match task_type {
        t if t.contains("workflow") => "workflow",
        t if t.contains("agent") || t.contains("teammate") => "agent",
        t if t.contains("bash") || t.contains("shell") || t.contains("monitor") => "shell",
        _ => "other",
    }
}

/// A tool call Claude Code asked Gitnetix to allow (`can_use_tool`), or an MCP server's question to you (`elicitation`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    /// The CLI's request id, which the answer names.
    pub id: String,
    /// The tool, or `elicitation` for an MCP server's question.
    pub tool: String,
    /// Its command or file; the MCP server asking.
    pub detail: String,
    /// What the CLI says it does, when it says; the MCP server's message.
    pub description: String,
    /// The subagent asking, by its CLI task id; None when the agent itself asks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// What it asks you to answer: AskUserQuestion's `questions`, or the MCP server's request (`mode`, `url`, `requested_schema`).
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub form: Value,
    /// Sent back with an allow. Kept out of the UI and the file: a Write's is the whole file.
    #[serde(skip)]
    input: Value,
}

/// The usage limit a run stopped on: what its CLI said, whether credits lift it, and when the CLI said it resets.
struct Hit {
    message: String,
    credits: bool,
    resets_at: Option<i64>,
}

/// What a session's current run said about usage limits.
#[derive(Default)]
struct Seen {
    hit: Option<Hit>,
    /// When the limit a Claude Code `rate_limit_event` refused requests at resets.
    told: Option<i64>,
    /// The turns its successful results counted, and the cost the last one said: logged once, when the run ends. Work
    /// left in the background brings a result for each turn it starts.
    done: Option<(u64, Option<f64>)>,
    /// The CLI said a task of the process before this one stopped: the empty result it sends next only reports that.
    cut_off: bool,
    /// Its CLI said `init`: what it reports after is this run's.
    started: bool,
    /// The calls that started a subagent in a worktree of its own (`isolation`), by tool use id: its start line says so.
    worktrees: HashSet<String>,
    /// The commands it started in the background, by tool use id, until their result names their task.
    bash: HashMap<String, String>,
    /// Those commands by task id, and the file their CLI writes their output to (`task_output`).
    outputs: HashMap<String, (TaskOutput, PathBuf)>,
}

/// A command an agent's run has going in the background, or had: what it runs, the end of what it printed, and how it ended.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskOutput {
    pub command: String,
    /// Its last 32 KB, from a line start. None once its CLI deleted the file.
    pub output: Option<String>,
    /// Whether it printed more than `output` holds.
    pub cut: bool,
    /// completed | failed | stopped, once it ended.
    pub status: Option<String>,
    /// What its CLI said when it ended, its exit code in it.
    pub summary: Option<String>,
}

/// Where a background command writes its output, from its call's result: "Command running in background with ID: <task>.
/// Output is being written to: <path>. …". Only a file named after its task.
fn bash_output(result: &str) -> Option<(String, PathBuf)> {
    let task = result.split_once("with ID: ")?.1.split(|c: char| c == '.' || c.is_whitespace()).next()?;
    let path = result.split_once("written to: ")?.1.split_once(".output")?.0;
    let path = PathBuf::from(format!("{path}.output"));
    (path.is_absolute() && path.file_name()? == format!("{task}.output").as_str()).then(|| (task.to_string(), path))
}

#[derive(Default)]
struct Inner {
    sessions: HashMap<String, AgentSession>,
    /// Each session's run: its number and what kills it. A run's task ends the turn only while it is still the one here.
    kills: HashMap<String, (u64, oneshot::Sender<()>)>,
    /// The last run's number.
    runs: u64,
    /// Sessions whose run Send now killed: its task sends their queue once the process is gone.
    send_now: HashSet<String>,
    /// Sessions Stop took the run of, until its process is gone: it may wait for a sign-in renewal (`sign_in_saved`), and
    /// what you send meanwhile waits for it, so two runs never share the session.
    stopping: HashSet<String>,
    /// Claude Code runs the last quit cut off, for `resume_interrupted`.
    interrupted: Vec<String>,
    /// Set by `shutdown`: nothing is saved after it.
    quitting: bool,
    /// Deleted here: `persist` must not keep them from the file.
    removed: HashSet<String>,
    /// What each session's current run said about usage limits, read when it ends.
    seen: HashMap<String, Seen>,
    /// The stdin of each session's run that reads one (Claude Code, Copilot ACP), by run number: answers and stops go in
    /// there. Dropped, it closes.
    answers: HashMap<String, (u64, mpsc::UnboundedSender<String>)>,
    /// Sessions whose turn gave its result while background work went on: true once one of those tasks ended by itself,
    /// which runs another turn. Stopping the last one by hand runs none: its stdin closes then (`tasks_listed`). What you
    /// send meanwhile goes in at once (`tell`).
    idle: HashMap<String, bool>,
    /// When each session's background tasks were last sent to the UI, in ms: progress goes out at most once a second.
    tasks_sent: HashMap<String, i64>,
    /// When the file `sync` last read was modified, and its size: a write within the same few ms keeps the time on some systems.
    synced: Option<(Option<std::time::SystemTime>, u64)>,
    /// The terminal sessions followed here (`attach_terminal`): when their MCP server last said they are open, in ms, and
    /// the number of the task that reads their transcript.
    terminals: HashMap<String, (i64, u64)>,
}

#[derive(Clone)]
pub struct AgentManager {
    inner: Arc<Mutex<Inner>>,
    events: broadcast::Sender<Event>,
    file: PathBuf,
    /// Serializes writes to `file` so concurrent persists cannot interleave.
    write_lock: Arc<Mutex<()>>,
    /// Held by `message`, `end_run` and `stop`: a message never queues after its run took the queue, nor a stop slips between them.
    turn: Arc<Mutex<()>>,
}

const MAX_LINES: usize = 2000;

/// Closes the messages sent while the agent worked: it reads them only after its last reply.
const QUEUED_NOTE: &str = "(I sent this while you were still working, before your last reply. If that reply asked me questions this does not answer, ask them again at the end of this reply, unless I told you not to ask questions.)";

/// Closes the messages sent with Send now: the agent was cut off to read them.
const SEND_NOW_NOTE: &str = "(I stopped you to send this. Take it into account and carry on with the task.)";

/// Closes what a Claude Code run that a usage limit stopped picks its conversation back up with.
const LIMIT_NOTE: &str = "(A usage limit stopped you before you finished. Continue the task where you left off, and start again the subagents it stopped that you still need.)";

/// Closes the task asked again of another agent, which can't pick that conversation up, after a usage limit stopped it.
const LIMIT_TASK_NOTE: &str = "(A usage limit stopped the agent working on this before it finished. Its changes so far are in the working tree: check them, then finish the task.)";

/// What Claude Code reads when you refuse an action, and Copilot as its next message. Its first line shows in the log.
const REFUSED: &str = "Not allowed: the user refused this action.\nLook for another way to do the task without it, and carry on if you can. If you can't go on without it, stop and say which part of the task is blocked for lack of permission.";

/// What a skipped AskUserQuestion tells the agent.
const SKIPPED: &str = "The user skipped these questions. Go on without the answers if you can; otherwise ask them in your reply.";

/// The log line for an action Copilot refused by itself: a deny rule, its organization's policy or its safety judge.
const COPILOT_DENIED: &str = "Not allowed by Copilot's permission rules.";

/// The ids of the requests Gitnetix sends Copilot's ACP server: the handshake, the session (new or loaded) and each prompt.
const ACP_INIT: u64 = 1;
const ACP_SESSION: u64 = 2;
const ACP_PROMPT: u64 = 3;

/// Whether `r` picks its conversation back up on a follow-up: Claude Code and Copilot do, whichever way Copilot runs
/// (`copilot_acp`), since both ways share its saved sessions.
fn resumes(r: &Resolved) -> bool {
    r.provider == "claude" || r.provider == "copilot"
}

/// Copilot at Accept edits or Use agent permissions runs as an ACP server, which asks Gitnetix before what needs approval
/// (`session/request_permission`). Bypass and Auto-approve stay `-p` runs: `--assisted-approval` refuses `--acp`.
fn copilot_acp(r: &Resolved) -> bool {
    r.provider == "copilot" && matches!(r.permission.as_str(), "acceptEdits" | "cli")
}

/// One JSON-RPC request to Copilot's ACP server, as a line.
fn acp_request(id: u64, method: &str, params: Value) -> String {
    format!("{}\n", json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))
}

/// What a Copilot ACP run opens with: the handshake, then its conversation, loaded when it has one (`resume`). Its
/// `sessionEvent`s are the events `-p` prints, so `copilot_event` reads both.
fn acp_open(cwd: &Path, resume: Option<&str>) -> String {
    let events = ["assistant.message", "tool.execution_start", "tool.execution_complete", "session.error"];
    let init = acp_request(ACP_INIT, "initialize", json!({ "protocolVersion": 1, "clientCapabilities": { "_meta": { "github.com/copilot": { "events": events } } } }));
    let session = match resume {
        Some(sid) => acp_request(ACP_SESSION, "session/load", json!({ "sessionId": sid, "cwd": cwd, "mcpServers": [] })),
        None => acp_request(ACP_SESSION, "session/new", json!({ "cwd": cwd, "mcpServers": [] })),
    };
    format!("{init}{session}")
}

/// The prompt Copilot's ACP server gets: the text, then the images in the attachments folder `dir` it lists.
fn acp_prompt(prompt: &str, dir: Option<&Path>) -> Value {
    use base64::Engine as _;
    let mut blocks = vec![json!({ "type": "text", "text": prompt })];
    for f in dir.map(|d| attached_images(prompt, d)).unwrap_or_default() {
        let Ok(bytes) = std::fs::read(&f) else { continue };
        let ext = f.extension().and_then(|e| e.to_str()).unwrap_or("png").to_ascii_lowercase();
        let mime = if ext == "jpg" { "image/jpeg".into() } else { format!("image/{ext}") };
        blocks.push(json!({ "type": "image", "mimeType": mime, "data": base64::engine::general_purpose::STANDARD.encode(bytes) }));
    }
    Value::Array(blocks)
}

/// Where a Copilot ACP run is: its prompt waits for the session, and an action you refused ends its turn, which then gets
/// `REFUSED` as its next message so it looks for another way, as Claude Code does.
struct AcpRun {
    prompt: Value,
    cwd: PathBuf,
    /// Asked to load its conversation: a new one is opened instead when that fails.
    loading: bool,
    session: Option<String>,
    refused: bool,
    /// Its error event came: the failed request saying it too is not shown twice.
    failed: bool,
}

/// Claude Code's `--permission-mode` for an agent's `permission`: None leaves its own settings in charge.
pub fn claude_permission(permission: &str) -> Result<Option<&str>> {
    match permission {
        "" => Ok(Some("bypassPermissions")),
        "cli" => Ok(None),
        m @ ("auto" | "acceptEdits") => Ok(Some(m)),
        other => Err(Error::Invalid(msg!("Unknown agent permission {other}", other))),
    }
}

/// Copilot CLI's flags for an agent's `permission`. At Accept edits and Use agent permissions, it asks Gitnetix about the
/// rest (`copilot_acp`); at Auto-approve, its judge refuses what it would not allow.
pub fn copilot_permission(permission: &str) -> Result<&'static [&'static str]> {
    match permission {
        // Files outside the working tree and URLs too, as the other CLIs get with their approvals off.
        "" => Ok(&["--allow-all-tools", "--allow-all-paths", "--allow-all-urls"]),
        // Copilot's safety judge decides, as Claude Code's auto mode does.
        "auto" => Ok(&["--assisted-approval"]),
        "acceptEdits" => Ok(&["--allow-tool=write"]),
        "cli" => Ok(&[]),
        other => Err(Error::Invalid(msg!("Unknown agent permission {other}", other))),
    }
}

/// The images in the checkout's attachments folder `dir` that `prompt` lists ("- <path>"), which Copilot gets with the
/// prompt instead of opening them. Other paths are left out, since a ticket's text is in the prompt too.
fn attached_images(prompt: &str, dir: &Path) -> Vec<PathBuf> {
    let Ok(dir) = dir.canonicalize() else { return vec![] };
    let image = |p: &Path| p.extension().and_then(|e| e.to_str()).is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp"));
    prompt
        .lines()
        .filter_map(|l| Path::new(l.strip_prefix("- ")?.trim()).canonicalize().ok())
        .filter(|f| image(f) && f.starts_with(&dir))
        .collect()
}

/// What a Claude Code run that a quit cut off picks its conversation back up with. Its sub agents and workflows died with
/// it: the CLI says so on resume, but the model may not start them again unless told to.
fn resume_prompt(cut: &[SubTask]) -> String {
    let named: Vec<String> = cut.iter().filter(|t| t.kind == "agent" || t.kind == "workflow").map(SubTask::named).collect();
    if named.is_empty() {
        return "Gitnetix quit while you were working. Continue the task where you left off.".into();
    }
    format!(
        "Gitnetix quit while you were working, which stopped your background work: {}. Start it again first (a workflow resumes from its run with resumeFromRunId, so the agents that finished come back from cache), then continue the task where you left off.",
        named.join(", ")
    )
}

/// A tool call's command or file, as its log line and its ask show it.
fn tool_detail(input: &Value) -> &str {
    input["command"].as_str().or(input["file_path"].as_str()).or(input["pattern"].as_str()).or(input["path"].as_str()).unwrap_or("")
}

/// Files a "files" line lists; it counts the rest.
const MAX_FILES: usize = 300;

/// The files in `cwd` as a tree in its object database, untracked ones too, staged into a copy of its index so the
/// user's own stays as it was. None when that fails.
// shortcut: big untracked files that aren't ignored get hashed each turn; skip them by size if a repo shows it.
async fn snapshot(cwd: &Path) -> Option<String> {
    let git = Git::new(cwd);
    let index = git.git_paths(&["index"]).await.ok()?.pop()?;
    // Outside the git dir: the watcher would refresh the UI on each write there.
    let copy = std::env::temp_dir().join(format!("gitnetix-turn-{}.index", crate::store::new_id()));
    // A repo where nothing was ever staged has no index: the copy starts empty.
    let _ = tokio::fs::copy(&index, &copy).await;
    let staged = git.with_index(&copy);
    // An unreadable file fails the add but not the others it stages.
    let _ = staged.run(&["add", "-A", "--ignore-errors"]).await;
    let tree = staged.run(&["write-tree"]).await.ok();
    let _ = tokio::fs::remove_file(&copy).await;
    tree.map(|t| t.trim().to_string())
}

/// What changed in `cwd` since snapshot `from`, as a "files" line: `{from, to, files: [[path, added, removed]], more}`,
/// the counts null for a binary file. None when nothing did.
async fn turn_files(cwd: &Path, from: &str) -> Option<LogLine> {
    let to = snapshot(cwd).await?;
    if to == from {
        return None;
    }
    let out = Git::new(cwd).run(&["diff", "--numstat", "-z", "--no-renames", from, &to]).await.ok()?;
    let files: Vec<Value> = out
        .split('\0')
        .filter_map(|r| {
            let mut f = r.splitn(3, '\t');
            let (add, del, path) = (f.next()?, f.next()?, f.next()?);
            Some(json!([path, add.parse::<u64>().ok(), del.parse::<u64>().ok()]))
        })
        .collect();
    if files.is_empty() {
        return None;
    }
    let more = files.len().saturating_sub(MAX_FILES);
    Some(LogLine::new("files", json!({ "from": from, "to": to, "files": &files[..files.len() - more], "more": more }).to_string()))
}

/// Where a turn's changes count from: its snapshot `from`, or, when its branch moved up on `onto` during the turn, that
/// snapshot as it would be there: what came from `onto` past commit `fork`, where the branch left it, is not the turn's work.
/// A conflict on the way shows as what the turn made of it. `from` when git can't tell (2.45 or later can).
// shortcut: a branch merged into `onto` during its own turn shows only what came after the merge; read HEAD's reflog if that bites.
async fn turn_start(cwd: &Path, from: String, onto: &str, fork: &str) -> String {
    let git = Git::new(cwd);
    let Some(now) = git.merge_base("HEAD", onto).await.ok().filter(|n| n != fork) else { return from };
    // On conflicts it fails, the tree with their markers printed all the same.
    let out = git.try_run(&["merge-tree", "--write-tree", "--no-messages", &format!("--merge-base={fork}"), &now, &from]).await;
    out.ok().and_then(|(_, out, _)| out.lines().next().map(String::from)).unwrap_or(from)
}

/// The sessions saved in `file`; none when it is missing or unreadable.
fn saved(file: &std::path::Path) -> Vec<AgentSession> {
    std::fs::read_to_string(file).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

/// A plain CLI's stdout line as reply text, None for a blank one. Blank lines go before the next line (`blanks` counts
/// them, None until the first text), so its paragraphs stay apart and its reply neither starts nor ends blank.
fn plain_line(blanks: &mut Option<usize>, line: &str) -> Option<String> {
    if line.trim().is_empty() {
        if let Some(n) = blanks {
            *n += 1;
        }
        return None;
    }
    let gap = "\n".repeat(blanks.replace(0).unwrap_or(0));
    Some(format!("{gap}{line}"))
}

/// A Copilot CLI tool by Claude Code's name for it, so the UI counts its steps the same: "Read 2 files and ran 3 commands".
fn copilot_tool(name: &str) -> &str {
    match name {
        "bash" | "powershell" => "Bash",
        "view" => "Read",
        "edit" | "apply_patch" => "Edit",
        "create" => "Write",
        "grep" => "Grep",
        "glob" => "Glob",
        "web_fetch" => "WebFetch",
        "task" => "Task",
        other => other,
    }
}

/// The line shown for a failed tool call. Claude Code starts a failed command's output with
/// "Exit code N" and puts the error under it, so that line is shown with the code after it.
fn tool_error_line(msg: &str) -> String {
    let mut lines = msg.lines().map(str::trim).filter(|l| !l.is_empty());
    let first = lines.next().unwrap_or("");
    let cut = |s: &str| s.chars().take(200).collect::<String>();
    match (first.strip_prefix("Exit code "), lines.next()) {
        (Some(code), Some(err)) => format!("{} (exit {code})", cut(err)),
        _ => cut(first),
    }
}

/// What `s`, which `limit` stopped, is asked when it continues on `ai`, and the conversation it picks up.
/// A CLI that `resumes` goes on in its conversation, after the messages queued meanwhile. Another CLI, which keeps none, is asked
/// its last prompt again, or the task once you picked another agent, then the messages.
fn carried<'a>(s: &'a AgentSession, ai: &Resolved, limit: &Limit) -> (String, Option<&'a str>) {
    let resume = s.resume_id.as_deref().filter(|_| resumes(ai));
    let said = s.queued.iter().map(String::as_str);
    let prompt: Vec<&str> = match (resume, &s.last_prompt) {
        (Some(_), _) => said.chain([LIMIT_NOTE]).collect(),
        (None, Some(p)) if ai.provider == limit.provider => [p.as_str()].into_iter().chain(said).collect(),
        _ => [s.request.as_str(), LIMIT_TASK_NOTE].into_iter().chain(said).collect(),
    };
    (prompt.join("\n\n"), resume)
}

fn agent_label(r: &Resolved) -> Result<String> {
    // Agents run the CLI only, so name it rather than "Antigravity / Gemini".
    let name = match ai::cli_path(&r.provider) {
        Ok(("agy", _)) => "Antigravity",
        Ok(("gemini", _)) => "Gemini",
        _ => ai::provider_info(&r.provider)?.name,
    };
    Ok(format!("{name} CLI · {}", r.label()))
}

pub struct StartArgs {
    pub project_id: String,
    pub branch: String,
    pub cwd: PathBuf,
    pub worktree: bool,
    /// What the user asked, shown in the list.
    pub request: String,
    /// Full prompt sent to the agent (template applied).
    pub prompt: String,
    pub ai: Resolved,
    /// Shown under the request line, e.g. what was added to the context.
    pub notes: Vec<LogLine>,
    pub study: Option<TicketStudy>,
    pub rebase_onto: Option<String>,
}

impl AgentManager {
    pub fn new(events: broadcast::Sender<Event>, dir: &std::path::Path) -> Self {
        let file = dir.join("agents.json");
        let mut sessions: HashMap<String, AgentSession> = saved(&file).into_iter().map(|s| (s.id.clone(), s)).collect();
        // Processes do not survive an app restart.
        let mut interrupted = Vec::new();
        for s in sessions.values_mut() {
            // Not ours to stop or resume: its MCP server takes it in again within 15 s if it is still open.
            if s.terminal.is_some() {
                if matches!(s.status, AgentStatus::Running | AgentStatus::Waiting) {
                    s.status = AgentStatus::Done;
                }
                continue;
            }
            // Still working in its checkout: another Gitnetix on this folder (a dev build next to the installed app) runs it,
            // so it is neither stopped nor resumed here, and its process is not ours to pause or kill.
            // shortcut: Linux only (/proc); elsewhere such a run still resumes twice, check the process another way if that shows up.
            if s.pid.take().is_some_and(|p| std::fs::read_link(format!("/proc/{p}/cwd")).is_ok_and(|d| d == std::path::Path::new(&s.cwd))) {
                continue;
            }
            // Only a CLI that `resumes` can pick its conversation back up; a paused run stays as the user left it.
            if s.status == AgentStatus::Running && s.resume_id.is_some() && s.ai.as_ref().is_some_and(resumes) {
                // Its background tasks died with it: kept until `resume_interrupted` names them in its message.
                interrupted.push(s.id.clone());
            } else {
                s.tasks.clear();
                if s.limit.is_none() {
                    // No run ends to send it: it would go out after your next message instead. A usage limit's continue sends it.
                    s.queued.clear();
                }
            }
            s.asks.clear();
            if matches!(s.status, AgentStatus::Running | AgentStatus::Paused) {
                s.status = AgentStatus::Stopped;
                s.lines.push(LogLine::new("dim", "  ■ Stopped when Gitnetix quit"));
            }
        }
        AgentManager { inner: Arc::new(Mutex::new(Inner { sessions, interrupted, ..Inner::default() })), events, file, write_lock: Arc::default(), turn: Arc::default() }
    }

    /// On quit: save the sessions, then kill their processes, which a quit never drops (`kill_on_drop`), so a
    /// resumed run can't race one still going. Nothing is saved after: the next launch still finds the runs it cut off.
    pub fn shutdown(&self) {
        self.persist();
        let pids: Vec<(u32, bool)> = {
            let mut g = self.inner.lock().unwrap();
            g.quitting = true;
            // Only our runs: a session `sync` took in carries the pid of another Gitnetix's run. A stopped one may still
            // wait to be killed. Unknown CLI (no AI set): wait as for Claude Code.
            g.sessions
                .values()
                .filter(|s| g.kills.contains_key(&s.id) || g.stopping.contains(&s.id))
                .filter_map(|s| s.pid.map(|p| (p, s.ai.as_ref().is_none_or(|a| a.provider == "claude"))))
                .collect()
        };
        let claude = pids.iter().any(|(_, c)| *c);
        let pids: Vec<u32> = pids.into_iter().map(|(p, _)| p).collect();
        let t = std::time::Instant::now();
        while claude && !sign_in_saved(t) {
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        #[cfg(unix)]
        for pid in pids {
            signal_group(pid, libc::SIGKILL);
        }
        #[cfg(not(unix))]
        if !pids.is_empty() {
            let mut kill = std::process::Command::new("taskkill");
            crate::shell::without_appimage(&mut kill);
            // /T ends each CLI's children too (builds, tests, a .cmd shim's CLI).
            kill.arg("/T").arg("/F");
            for pid in pids {
                kill.args(["/PID", &pid.to_string()]);
            }
            let _ = kill.status();
        }
    }

    /// Resume the Claude Code runs the last quit cut off, and wait again for the usage limits sessions stopped at: one
    /// that reset meanwhile continues now. Needs a tokio runtime.
    pub fn resume_interrupted(&self) {
        let ids = std::mem::take(&mut self.inner.lock().unwrap().interrupted);
        for id in ids {
            let Some(ai) = self.get(&id).ok().and_then(|s| s.ai) else { continue };
            let cut = self.inner.lock().unwrap().sessions.get_mut(&id).map(|s| std::mem::take(&mut s.tasks)).unwrap_or_default();
            // A removed checkout errors before anything is logged: the session stays stopped.
            let _ = self.message(&id, &resume_prompt(&cut), &ai);
        }
        let held: Vec<(String, i64)> = self.inner.lock().unwrap().sessions.values().filter_map(|s| Some((s.id.clone(), s.limit.as_ref()?.continue_at?))).collect();
        for (id, at) in held {
            self.arm(&id, at);
        }
        // Another Gitnetix on this folder saves its sessions there too: their changes show without a page asking for the list.
        if let Ok(rt) = tokio::runtime::Handle::try_current() {
            let me = self.clone();
            rt.spawn(async move {
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    me.sync();
                }
            });
        }
    }

    /// Take in what another Gitnetix on this folder (a dev build next to the installed app) saved since the last look: the
    /// sessions it started, and its newer copies of the ones not running here. Reads the file only when it changed.
    fn sync(&self) {
        let at = std::fs::metadata(&self.file).ok().map(|m| (m.modified().ok(), m.len()));
        if self.inner.lock().unwrap().synced == at {
            return;
        }
        let file = saved(&self.file);
        let mut said = Vec::new();
        {
            let mut g = self.inner.lock().unwrap();
            g.synced = at;
            for s in file {
                if g.removed.contains(&s.id) || g.kills.contains_key(&s.id) {
                    continue;
                }
                let had = g.sessions.get(&s.id);
                if had.is_some_and(|m| s.updated_at <= m.updated_at) {
                    continue;
                }
                // A status event has the page load the list again: a new session, a new status, or lines it can't add up.
                let mut status = had.is_none_or(|m| m.status != s.status);
                if let Some(m) = had {
                    // The lines logged there since, after the last one here, sent as this app sends its own.
                    match m.lines.last().map(|l| s.lines.iter().rposition(|x| x == l)) {
                        Some(None) => status = true,
                        last => said.extend(s.lines[last.flatten().map_or(0, |i| i + 1)..].iter().map(|line| Event::AgentLine { session_id: s.id.clone(), line: line.clone() })),
                    }
                    if m.tasks != s.tasks {
                        said.push(Event::AgentTasks { session_id: s.id.clone(), tasks: s.tasks.clone() });
                    }
                }
                if status {
                    said.push(Event::AgentStatus { session_id: s.id.clone(), status: s.status });
                }
                g.sessions.insert(s.id.clone(), s);
            }
        }
        for e in said {
            let _ = self.events.send(e);
        }
    }

    pub fn list(&self) -> Vec<AgentSession> {
        self.sync();
        let g = self.inner.lock().unwrap();
        // A worktree removed outside Gitnetix takes its session with it.
        let mut v: Vec<AgentSession> = g.sessions.values().filter(|s| !s.worktree || std::path::Path::new(&s.cwd).exists()).cloned().collect();
        v.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        v
    }

    pub fn get(&self, id: &str) -> Result<AgentSession> {
        self.inner.lock().unwrap().sessions.get(id).cloned().ok_or_else(|| Error::NotFound(msg!("agent session {id}", id)))
    }

    /// Move the project's sessions on `from` over to its new name.
    pub fn rename_branch(&self, project_id: &str, from: &str, to: &str) {
        for s in self.inner.lock().unwrap().sessions.values_mut().filter(|s| s.project_id == project_id && s.branch == from) {
            s.branch = to.into();
        }
        self.persist();
    }

    fn persist(&self) {
        // Held from the snapshot to the rename, so a slower save never lands an older snapshot.
        let _guard = self.write_lock.lock().unwrap();
        // Snapshot under the session lock, serialize and write outside it so
        // log readers are not blocked. Order does not matter on disk: `new`
        // loads sessions into a map.
        let (mut snapshot, removed) = {
            let g = self.inner.lock().unwrap();
            if g.quitting {
                return;
            }
            (g.sessions.clone(), g.removed.clone())
        };
        // Another Gitnetix on this folder (a dev build next to the installed app) saves its sessions here too:
        // keep the ones only it holds, and its copy of a shared one when newer, so neither wipes the other's.
        // shortcut: a session deleted here comes back if the other one still holds it and saves after; save deletions in the file if that bites.
        for s in saved(&self.file) {
            if !removed.contains(&s.id) && snapshot.get(&s.id).is_none_or(|m| s.updated_at > m.updated_at) {
                snapshot.insert(s.id.clone(), s);
            }
        }
        let Ok(json) = serde_json::to_string(&snapshot.into_values().collect::<Vec<_>>()) else { return };
        // Write to a temp file and rename so a reader never sees a torn file.
        let tmp = self.file.with_extension("json.tmp");
        if crate::store::write_private(&tmp, json).is_ok() {
            let _ = std::fs::rename(&tmp, &self.file);
        }
    }

    fn push(&self, id: &str, line: LogLine) {
        {
            let mut g = self.inner.lock().unwrap();
            if let Some(s) = g.sessions.get_mut(id) {
                s.lines.push(line.clone());
                if s.lines.len() > MAX_LINES {
                    let cut = s.lines.len() - MAX_LINES;
                    s.lines.drain(..cut);
                }
                s.updated_at = now();
            }
        }
        let _ = self.events.send(Event::AgentLine { session_id: id.into(), line });
    }

    fn set_status(&self, id: &str, status: AgentStatus) {
        {
            let mut g = self.inner.lock().unwrap();
            if let Some(s) = g.sessions.get_mut(id) {
                s.status = status;
                s.updated_at = now();
                if status != AgentStatus::Running && status != AgentStatus::Paused {
                    s.pid = None;
                    // Its run is over: nothing waits on these anymore, and its process took its background tasks with it.
                    s.asks.clear();
                    s.tasks.clear();
                }
                // Working again: the limit it waited on is behind it.
                if status == AgentStatus::Running {
                    s.limit = None;
                }
            }
            if status != AgentStatus::Running && status != AgentStatus::Paused {
                g.answers.remove(id);
                g.idle.remove(id);
            }
        }
        let _ = self.events.send(Event::AgentStatus { session_id: id.into(), status });
        self.persist();
    }

    pub fn start(&self, args: StartArgs) -> Result<AgentSession> {
        if args.ai.method != ConnectMethod::Cli {
            return Err(Error::Unsupported(
                "Agents run through a local CLI (Claude Code, Codex, Antigravity…). Route “Free-form agent” to a CLI provider in AI setup.".into(),
            ));
        }
        let id = crate::store::new_id();
        let session = AgentSession {
            id: id.clone(),
            project_id: args.project_id,
            branch: args.branch,
            cwd: args.cwd.to_string_lossy().into(),
            worktree: args.worktree,
            status: AgentStatus::Running,
            request: args.request.clone(),
            agent_label: agent_label(&args.ai)?,
            lines: std::iter::once(LogLine::new("cmd", format!("$ {} · {}", args.ai.provider, args.request))).chain(args.notes).collect(),
            started_at: now(),
            updated_at: now(),
            resume_id: None,
            ai: Some(args.ai.clone()),
            queued: Vec::new(),
            pid: None,
            last_prompt: None,
            limit: None,
            asks: Vec::new(),
            tasks: Vec::new(),
            study: args.study,
sign_ins: Vec::new(),
            cache: None,
            terminal: None,
            rebase_onto: args.rebase_onto,
        };
        self.inner.lock().unwrap().sessions.insert(id.clone(), session.clone());
        self.spawn_or_fail(&id, &args.cwd, &args.ai, &args.prompt, None)?;
        Ok(session)
    }

    /// Change what the next follow-up runs on. A new provider cannot resume
    /// the old conversation, so it starts a fresh one in the same directory.
    pub fn set_ai(&self, id: &str, r: Resolved) -> Result<AgentSession> {
        if r.method != ConnectMethod::Cli {
            return Err(Error::Unsupported(msg!("{provider} is not set up as a local CLI, so it cannot run agents.", provider = r.provider)));
        }
        let label = agent_label(&r)?;
        let name = ai::provider_info(&r.provider)?.name;
        let switched = {
            let mut g = self.inner.lock().unwrap();
            let s = g.sessions.get_mut(id).ok_or_else(|| Error::NotFound(msg!("agent session {id}", id)))?;
            let switched = s.ai.as_ref().is_some_and(|old| old.provider != r.provider);
            // A running Claude turn would store its resume id after the switch.
            if switched && matches!(s.status, AgentStatus::Running | AgentStatus::Paused) {
                return Err(Error::Invalid(msg!("Wait for the agent to finish or stop it before switching provider.")));
            }
            if switched {
                s.resume_id = None;
                s.cache = None;
            }
            // The API caches per model: the next message writes the conversation again, however soon it goes.
            if s.ai.as_ref().is_some_and(|old| old.model != r.model) {
                if let Some(c) = &mut s.cache {
                    c.at = 0;
                }
            }
            s.agent_label = label;
            s.ai = Some(r);
            switched
        };
        if switched {
            self.push(id, LogLine::new("dim", format!("  ↻ Switched to {name} · starts without the earlier conversation")));
        }
        self.persist();
        self.get(id)
    }

    /// What session `id` keeps its branch rebased onto from its next run on (`AgentSession::rebase_onto`).
    pub fn set_rebase_onto(&self, id: &str, onto: Option<String>) {
        let _turn = self.turn.lock().unwrap();
        {
            let mut g = self.inner.lock().unwrap();
            let Some(s) = g.sessions.get_mut(id).filter(|s| s.rebase_onto != onto) else { return };
            // Off, or onto another branch now: the update still queued goes.
            if let Some(old) = std::mem::replace(&mut s.rebase_onto, onto) {
                let said = crate::templates::update_now(&old);
                s.queued.retain(|q| *q != said);
            }
            // The rule is in the system prompt: the next message writes the conversation to the cache again, however soon it goes.
            if let Some(c) = &mut s.cache {
                c.at = 0;
            }
        }
        self.asks_changed(id);
    }

    /// Send a follow-up message. A CLI that `resumes` goes on in the same conversation;
    /// other CLIs get a fresh run in the same directory. While the agent
    /// works, it waits for the run to end (`end_run`), or for its turn to end when work it left in the background goes on
    /// (`turn_over`). Once that turn is over, it goes in at once.
    pub fn message(&self, id: &str, text: &str, ai: &Resolved) -> Result<()> {
        let _turn = self.turn.lock().unwrap();
        let s = self.get(id)?;
        if s.terminal.is_some() {
            return Err(in_terminal());
        }
        // Stopped, but its process isn't gone yet: this goes out once it is (`end_run`).
        let mut g = self.inner.lock().unwrap();
        if g.stopping.contains(id) {
            if let Some(x) = g.sessions.get_mut(id) {
                x.queued.push(text.into());
            }
            drop(g);
            self.set_status(id, AgentStatus::Running);
            return Ok(());
        }
        drop(g);
        if s.status == AgentStatus::Running && self.tell(id, &[text], text) {
            return Ok(());
        }
        if s.status == AgentStatus::Running || s.status == AgentStatus::Paused {
            if let Some(s) = self.inner.lock().unwrap().sessions.get_mut(id) {
                s.queued.push(text.into());
            }
            self.persist();
            return Ok(());
        }
        if !std::path::Path::new(&s.cwd).exists() {
            return Err(Error::Invalid(msg!("{cwd} no longer exists. Start a new session.", cwd = s.cwd)));
        }
        // Stopped at a usage limit: this continues it now, with the messages queued for its continue.
        let held = if s.limit.is_some() { s.queued } else { Vec::new() };
        if !held.is_empty() {
            if let Some(x) = self.inner.lock().unwrap().sessions.get_mut(id) {
                x.queued.clear();
            }
        }
        let said: Vec<&str> = held.iter().map(String::as_str).chain([text]).collect();
        for t in &said {
            self.push(id, LogLine::new("cmd", format!("› {t}")));
        }
        self.set_status(id, AgentStatus::Running);
        self.spawn_or_fail(id, &PathBuf::from(&s.cwd), ai, &said.join("\n\n"), s.resume_id.as_deref())
    }

    /// Like `spawn`, but a session that never got a process is marked failed
    /// instead of being left `Running`.
    fn spawn_or_fail(&self, id: &str, cwd: &std::path::Path, r: &Resolved, prompt: &str, resume: Option<&str>) -> Result<()> {
        let res = self.spawn(id, cwd, r, prompt, resume);
        if let Err(e) = &res {
            self.push(id, LogLine::new("err", format!("✕ Could not start the agent: {e}")));
            self.set_status(id, AgentStatus::Failed);
        }
        res
    }

    /// After run `run` (on `r`): its changes (`files`) show, then the messages sent during it go out together as the
    /// next run and the session keeps running; without any, it waits for you. A run Stop took, or a newer run replaced,
    /// only shows its changes; one Send now killed sends the queue.
    fn end_run(&self, id: &str, run: u64, failed: bool, files: Option<LogLine>, r: &Resolved) {
        let _turn = self.turn.lock().unwrap();
        let (ours, now, mut seen, stopped) = {
            let mut g = self.inner.lock().unwrap();
            let ours = g.kills.get(id).is_some_and(|(n, _)| *n == run);
            if ours {
                g.kills.remove(id);
            }
            // What a newer run said is that run's.
            let seen = if ours { g.seen.remove(id) } else { None };
            (ours, g.send_now.remove(id), seen, g.stopping.remove(id))
        };
        let Ok(s) = self.get(id) else { return };
        // What you sent after Stop, while its process was still going.
        if stopped && !s.queued.is_empty() {
            if let Some(l) = files {
                self.push(id, l);
            }
            return self.send_queued(&s, r, "");
        }
        if !ours && !now {
            // shortcut: a message sent within ms of Stop starts a run before this, which would take them for its own, so they don't show; carry `files` into that run if it bites.
            if let Some(l) = files.filter(|_| s.status != AgentStatus::Running) {
                self.push(id, l);
                self.persist();
            }
            return;
        }
        // A usage limit stopped it, even when a subagent's end after it brought the CLI one more result, an empty success.
        let hit = seen.as_mut().and_then(|x| Some((x.hit.take()?, x.told)));
        // Its results, as one line: work left in the background sends one more for each turn it brings.
        if let (false, None, Some(Seen { done: Some((turns, cost)), .. })) = (failed, &hit, &seen) {
            let cost = cost.map(|c| format!(" · ${c:.2}")).unwrap_or_default();
            self.push(id, LogLine::new("ok", format!("✓ Finished · {turns} turns{cost}")));
        }
        if let Some(l) = files {
            self.push(id, l);
        }
        if now {
            // All taken back off the queue meanwhile (Edit, Remove): nothing to send, so it stays stopped.
            if s.queued.is_empty() {
                self.push(id, LogLine::new("dim", "  ■ Agent stopped"));
                return self.set_status(id, AgentStatus::Stopped);
            }
            self.push(id, LogLine::new("dim", "  ■ Stopped to send your message"));
            return self.send_queued(&s, r, SEND_NOW_NOTE);
        }
        if let Some((hit, told)) = hit {
            return self.hold(&s, r, hit, told);
        }
        if failed {
            self.push(id, LogLine::new("err", "✕ Agent run failed"));
        }
        // Quitting, nothing new starts: the saved queue goes out after the resumed run.
        if s.queued.is_empty() || self.inner.lock().unwrap().quitting {
            if !failed {
                self.push(id, LogLine::new("wait", "◆ Waiting for your review"));
            }
            self.set_status(id, if failed { AgentStatus::Failed } else { AgentStatus::Waiting });
            return;
        }
        self.send_queued(&s, r, QUEUED_NOTE);
    }

    /// The run on `r` stopped at usage limit `hit`: the session waits, its queue kept, for the limit to reset (`told`, when
    /// the CLI said it apart), then continues by itself (`arm`). With no reset ahead it waits for you. Hold `turn`.
    fn hold(&self, s: &AgentSession, r: &Resolved, hit: Hit, told: Option<i64>) {
        let since = chrono::Utc::now().timestamp_millis();
        let resets_at = hit.resets_at.or(told);
        let limit = Limit {
            message: hit.message,
            provider: s.ai.as_ref().unwrap_or(r).provider.clone(),
            credits: hit.credits,
            since,
            resets_at,
            // A reset already past that still refused it would only refuse it again, each minute.
            continue_at: resets_at.filter(|t| *t > since).map(|t| t + limits::MARGIN_MS),
        };
        self.push(&s.id, LogLine::new("limit", limit.message.clone()));
        let at = limit.continue_at;
        if let Some(x) = self.inner.lock().unwrap().sessions.get_mut(&s.id) {
            x.limit = Some(limit);
        }
        self.set_status(&s.id, AgentStatus::Waiting);
        if let Some(at) = at {
            self.arm(&s.id, at);
        }
    }

    /// Continue `id` at `at`, a minute after its limit resets, unless that wait is over by then (continued, cancelled).
    /// Checks every 30 s: tokio's timers stop while the computer sleeps, the wall clock does not.
    fn arm(&self, id: &str, at: i64) {
        // Tests end runs without a runtime: nothing to wait on.
        let Ok(rt) = tokio::runtime::Handle::try_current() else { return };
        let me = self.clone();
        let id = id.to_string();
        // Another Gitnetix on this folder (a dev build next to the installed app) waits for the same reset: seconds apart,
        // the later one finds the session moved on in the file (`wake`).
        let due = at + i64::from(std::process::id() % 8) * 1000;
        rt.spawn(async move {
            loop {
                if me.get(&id).ok().and_then(|s| s.limit?.continue_at) != Some(at) {
                    return;
                }
                let left = due - chrono::Utc::now().timestamp_millis();
                if left <= 0 {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(left.min(30_000) as u64)).await;
            }
            me.wake(&id, at);
        });
    }

    /// The limit `id` waited on reset (`at`): it continues, unless another Gitnetix on this folder saved it moving on
    /// since (continued there, or stopped), whose copy it takes instead.
    fn wake(&self, id: &str, at: i64) {
        let waits = |s: &AgentSession| s.limit.as_ref().and_then(|l| l.continue_at) == Some(at);
        let Ok(s) = self.get(id) else { return };
        if let Some(theirs) = saved(&self.file).into_iter().find(|x| x.id == id && x.updated_at > s.updated_at && !waits(x)) {
            let status = theirs.status;
            self.inner.lock().unwrap().sessions.insert(id.into(), theirs);
            let _ = self.events.send(Event::AgentStatus { session_id: id.into(), status });
            return;
        }
        // A session from before routing has no AI of its own: Continue (`carry_on`) routes it.
        let Some(r) = s.ai.clone() else { return };
        if let Err(e) = self.carry(id, &r, Some(at)) {
            // Still waiting: its checkout is gone. A CLI that fails to start already said so, and stopped the wait.
            if self.get(id).is_ok_and(|s| waits(&s)) {
                if let Some(x) = self.inner.lock().unwrap().sessions.get_mut(id) {
                    x.limit = None;
                }
                self.push(id, LogLine::new("err", format!("✕ Could not continue after the usage limit: {e}")));
                self.set_status(id, AgentStatus::Failed);
            }
        }
    }

    /// Continue `id` now after the usage limit its run stopped at, without waiting for the reset: credits were added, or
    /// another agent picked. `r`: when the session has no AI set.
    pub fn carry_on(&self, id: &str, r: &Resolved) -> Result<()> {
        self.carry(id, r, None)
    }

    /// Continue `id` after the usage limit it stopped at; `due`: only the wait for this continue time, from its timer.
    /// Claude Code picks its conversation back up. Another CLI is asked its last prompt again, or the task once you picked
    /// another agent, which can't pick that conversation up. What was queued goes with it.
    fn carry(&self, id: &str, r: &Resolved, due: Option<i64>) -> Result<()> {
        let _turn = self.turn.lock().unwrap();
        let s = self.get(id)?;
        let limit = s
            .limit
            .clone()
            .filter(|l| due.is_none_or(|d| l.continue_at == Some(d)))
            .ok_or_else(|| Error::Invalid(msg!("The agent is not waiting for a usage limit.")))?;
        if !Path::new(&s.cwd).exists() {
            return Err(Error::Invalid(msg!("{cwd} no longer exists. Start a new session.", cwd = s.cwd)));
        }
        let ai = s.ai.clone().unwrap_or_else(|| r.clone());
        let (prompt, resume) = carried(&s, &ai, &limit);
        if let Some(x) = self.inner.lock().unwrap().sessions.get_mut(id) {
            x.queued.clear();
        }
        self.push(id, LogLine::new("dim", "  ▶ Continuing after the usage limit"));
        for t in &s.queued {
            self.push(id, LogLine::new("cmd", format!("› {t}")));
        }
        self.set_status(id, AgentStatus::Running);
        self.spawn_or_fail(id, Path::new(&s.cwd), &ai, &prompt, resume)
    }

    /// The messages queued on `s` go out together as its next run, `note` (if any) after them. Hold `turn`.
    fn send_queued(&self, s: &AgentSession, r: &Resolved, note: &str) {
        if let Some(s) = self.inner.lock().unwrap().sessions.get_mut(&s.id) {
            s.queued.clear();
        }
        for t in &s.queued {
            self.push(&s.id, LogLine::new("cmd", format!("› {t}")));
        }
        // Already running: this saves the emptied queue and has the UI refetch it.
        self.set_status(&s.id, AgentStatus::Running);
        let mut prompt = s.queued.join("\n\n");
        if !note.is_empty() {
            prompt = format!("{prompt}\n\n{note}");
        }
        let _ = self.spawn_or_fail(&s.id, Path::new(&s.cwd), s.ai.as_ref().unwrap_or(r), &prompt, s.resume_id.as_deref());
    }

    /// Take queued message `index` off the queue before its run ends, when it is still `text`; returns it.
    pub fn unqueue(&self, id: &str, index: usize, text: &str) -> Result<String> {
        let _turn = self.turn.lock().unwrap();
        let (taken, status) = {
            let mut g = self.inner.lock().unwrap();
            // No run here: another Gitnetix on this folder runs it and sends its own copy of the queue. Waiting for a
            // usage limit to reset, nothing runs it: its continue sends the queue.
            if !g.kills.contains_key(id) && !g.stopping.contains(id) && g.sessions.get(id).is_none_or(|s| s.limit.is_none()) {
                return Err(Error::Invalid(msg!("Another Gitnetix runs this agent: change its queue from there.")));
            }
            let s = g.sessions.get_mut(id).ok_or_else(|| Error::NotFound(msg!("agent session {id}", id)))?;
            if s.queued.get(index).map(String::as_str) != Some(text) {
                return Err(Error::Invalid(msg!("That message went out already.")));
            }
            (s.queued.remove(index), s.status)
        };
        // Saves it, and has other screens (the phone) refetch the queue.
        self.set_status(id, status);
        Ok(taken)
    }

    /// Stop the run and send the queued messages now, instead of when it ends: its task sends them once the process is
    /// gone and its output is in, so the next run never works beside it.
    pub fn send_now(&self, id: &str) -> Result<()> {
        let _turn = self.turn.lock().unwrap();
        let s = self.get(id)?;
        if s.queued.is_empty() {
            return Ok(());
        }
        // Another CLI (or Claude before it named its session) starts over: the task would be lost.
        if s.resume_id.is_none() || s.ai.as_ref().is_none_or(|a| !resumes(a)) {
            return Err(Error::Invalid(msg!("This agent can't pick its task back up: your message goes out when its run ends.")));
        }
        let mut g = self.inner.lock().unwrap();
        // No handle: another Gitnetix on this folder runs it, and a second run would work beside that one.
        let Some((_, kill)) = g.kills.remove(id) else {
            return Err(Error::Invalid(msg!("Another Gitnetix runs this agent: send it from there.")));
        };
        g.send_now.insert(id.into());
        drop(g);
        let _ = kill.send(());
        Ok(())
    }

    /// Ask the last run's prompt again, after it failed (`r` when the session has no AI set).
    pub fn retry(&self, id: &str, r: &Resolved) -> Result<()> {
        let _turn = self.turn.lock().unwrap();
        let s = self.get(id)?;
        if s.terminal.is_some() {
            return Err(in_terminal());
        }
        if matches!(s.status, AgentStatus::Running | AgentStatus::Paused) {
            return Err(Error::Invalid(msg!("The agent is still working.")));
        }
        let prompt = s.last_prompt.ok_or_else(|| Error::Invalid(msg!("Nothing to try again: send your message once more.")))?;
        if !Path::new(&s.cwd).exists() {
            return Err(Error::Invalid(msg!("{cwd} no longer exists. Start a new session.", cwd = s.cwd)));
        }
        self.push(id, LogLine::new("dim", "  ▶ Trying again"));
        self.set_status(id, AgentStatus::Running);
        self.spawn_or_fail(id, Path::new(&s.cwd), s.ai.as_ref().unwrap_or(r), &prompt, s.resume_id.as_deref())
    }

    pub fn stop(&self, id: &str) -> Result<()> {
        let _turn = self.turn.lock().unwrap();
        if self.get(id)?.terminal.is_some() {
            return Err(in_terminal());
        }
        let (kill, held) = {
            let mut g = self.inner.lock().unwrap();
            // Dropped with the run it waited for; the UI puts it back in the prompt box. Stopping one that waits for a
            // usage limit cancels its continue.
            let held = g.sessions.get_mut(id).and_then(|s| {
                s.queued.clear();
                s.limit.take()
            });
            g.send_now.remove(id);
            let kill = g.kills.remove(id);
            if kill.is_some() {
                g.stopping.insert(id.into());
            }
            (kill, held)
        };
        if let Some((_, k)) = kill {
            let _ = k.send(());
        }
        let said = if held.is_some_and(|l| l.continue_at.is_some()) { "  ■ Auto-continue cancelled" } else { "  ■ Agent stopped" };
        self.push(id, LogLine::new("dim", said));
        self.set_status(id, AgentStatus::Stopped);
        Ok(())
    }

    pub fn pause(&self, id: &str) -> Result<()> {
        self.signal(id, true)?;
        self.push(id, LogLine::new("dim", "  ⏸ Paused by you"));
        self.set_status(id, AgentStatus::Paused);
        Ok(())
    }

    pub fn resume(&self, id: &str) -> Result<()> {
        self.signal(id, false)?;
        self.push(id, LogLine::new("dim", "  ▶ Resumed"));
        self.set_status(id, AgentStatus::Running);
        Ok(())
    }

    pub fn remove(&self, id: &str) -> Result<()> {
        let _ = self.stop(id);
        {
            let mut g = self.inner.lock().unwrap();
            g.sessions.remove(id);
            g.removed.insert(id.into());
        }
        self.persist();
        Ok(())
    }

    /// Stops (SIGSTOP) or continues (SIGCONT) a run: the CLI and all it started.
    fn signal(&self, id: &str, stop: bool) -> Result<()> {
        let pid = self.get(id)?.pid.ok_or_else(|| Error::Invalid(msg!("No running process")))?;
        #[cfg(unix)]
        {
            signal_group(pid, if stop { libc::SIGSTOP } else { libc::SIGCONT });
            Ok(())
        }
        #[cfg(not(unix))]
        {
            let _ = (pid, stop);
            Err(Error::Unsupported(msg!("pause/resume on Windows")))
        }
    }

    fn spawn(&self, id: &str, cwd: &std::path::Path, r: &Resolved, prompt: &str, resume: Option<&str>) -> Result<()> {
        let (bin, path) = ai::cli_path(&r.provider)?;
        let effort = ai::cli_effort(r);
        let mut cmd = Command::from(crate::shell::own_unit(path, &crate::shell::AGENT_MEMORY));
        // As in a terminal: the repo's hooks (a failing Copilot preToolUse hook denies the tool) and the agent's commands need it.
        crate::shell::below_app(crate::shell::with_login_path(crate::shell::without_appimage(cmd.as_std_mut())));
        // The run leads its own process group, so Stop, Pause and quit reach the builds and tests the CLI started.
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.as_std_mut().process_group(0);
        }
        cmd.current_dir(cwd);
        // Its MCP servers then know the run is Gitnetix's, not one in a terminal to show (bin/mcp.rs).
        cmd.env(ai::RUN_BY_APP, id);
        let structured = r.provider == "claude";
        // How to ask, on every run so a follow-up, a compacted conversation or a fresh CLI run keeps it: Claude Code takes it
        // as system prompt, above templates, skills and CLAUDE.md; the other CLIs have no such flag and get it after the prompt.
        let said = prompt;
        let onto = self.inner.lock().unwrap().sessions.get(id).and_then(|s| s.rebase_onto.clone());
        let keep = onto.as_deref().map(|b| format!("\n\n{}", crate::templates::auto_rebase(b))).unwrap_or_default();
        let with_format = format!("{prompt}\n\n{}{keep}", crate::templates::CHOICE_FORMAT);
        let prompt = if structured { said } else { with_format.as_str() };
        let copilot = r.provider == "copilot";
        let acp = copilot_acp(r);
        let mut stdin_prompt = true;
        // Outside Bypass, Claude Code asks Gitnetix before what needs approval (`control_request` on stdout), Copilot in ACP
        // (`session/request_permission`), and reads the answer on stdin, which stays open until its result.
        let mut asks = false;
        // Claude Code reads stdin in every mode: a background task's Stop goes in there too (`stop_task`).
        let mut input = false;
        // A Copilot ACP run's first requests, and where it is (`handle_copilot_acp`).
        let mut acp_run = None;
        match r.provider.as_str() {
            "claude" => {
                cmd.args(["-p", "--output-format", "stream-json", "--verbose"]);
                cmd.arg("--append-system-prompt").arg(format!("{}\n\n{}{keep}", crate::templates::CHOICE_FORMAT, crate::templates::SUBAGENT_WORKTREES));
                // It stays in the checkout it was started in, the one the app diffs, shows and merges: another branch is a
                // subagent's own worktree, which the app shows under it.
                cmd.args(["--disallowedTools", "EnterWorktree,ExitWorktree"]);
                // Its subagents never read its prompt: they get the rule against AI credit here (with `-p` only).
                cmd.arg("--append-subagent-system-prompt").arg(crate::templates::NO_AI_CREDIT);
                let mode = claude_permission(&r.permission)?;
                if let Some(m) = mode {
                    cmd.args(["--permission-mode", m]);
                }
                asks = mode != Some("bypassPermissions");
                input = true;
                cmd.args(["--input-format", "stream-json"]);
                if asks {
                    cmd.args(["--permission-prompt-tool", "stdio"]);
                }
                if !r.model.is_empty() {
                    cmd.args(["--model", &r.model]);
                }
                if !effort.is_empty() {
                    cmd.args(["--effort", &effort]);
                }
                // Off too: an `ultracode` left on in the user's Claude settings would otherwise turn it on. A subagent's own
                // worktree starts from the agent's branch (`head`), not from origin's default branch, so its work merges back.
                // No `attribution` lines: Claude Code asks for its Co-Authored-By and PR footer otherwise, which a subagent
                // follows over the rule against them.
                let ultracode = if r.ultracode { "true" } else { "false" };
                cmd.arg("--settings").arg(format!(r#"{{"ultracode":{ultracode},"worktree":{{"baseRef":"head"}},"attribution":{{"commit":"","pr":""}}}}"#));
                // `-p` stops the sub agents, workflows and commands still going 10 min after its last turn, then exits as if
                // done: the run would wait for your review with that work lost. 0 waits for them; Stop still ends the run.
                cmd.env("CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS", "0");
                if let Some(rid) = resume {
                    cmd.args(["--resume", rid]);
                }
            }
            "codex" => {
                cmd.args(["exec", "--dangerously-bypass-approvals-and-sandbox"]);
                if !r.model.is_empty() {
                    cmd.args(["-m", &r.model]);
                }
                if !effort.is_empty() {
                    cmd.args(["-c", &format!("model_reasoning_effort={effort}")]);
                }
                cmd.arg("-");
            }
            "gemini" if bin == "agy" => {
                if !r.model.is_empty() {
                    cmd.args(["--model", &r.model]);
                }
                if !effort.is_empty() {
                    cmd.args(["--effort", &effort]);
                }
                cmd.args(["--dangerously-skip-permissions", "-p", prompt]);
                stdin_prompt = false;
            }
            "gemini" => {
                if !r.model.is_empty() {
                    cmd.args(["-m", &r.model]);
                }
                cmd.args(["--yolo", "-p", prompt]);
                stdin_prompt = false;
            }
            "copilot" => {
                if !r.model.is_empty() {
                    cmd.args(["--model", &r.model]);
                }
                if !effort.is_empty() {
                    cmd.args(["--reasoning-effort", &effort]);
                }
                cmd.args(copilot_permission(&r.permission)?);
                // Files sent to the agent and the images it shows sit in the git dir: a worktree's is outside its folder,
                // where Copilot limits files to.
                let dir = Git::new(cwd).own_git_dir().map(|d| d.join(crate::app::ATTACH_DIR)).filter(|d| d.is_dir());
                if acp {
                    cmd.arg("--acp");
                    if let Some(d) = &dir {
                        cmd.arg("--add-dir").arg(d);
                    }
                    asks = true;
                    let run = AcpRun { prompt: acp_prompt(prompt, dir.as_deref()), cwd: cwd.to_path_buf(), loading: resume.is_some(), session: resume.map(Into::into), refused: false, failed: false };
                    acp_run = Some((acp_open(cwd, resume), run));
                } else {
                    for f in dir.iter().flat_map(|d| attached_images(prompt, d)) {
                        cmd.arg("--attachment").arg(f);
                    }
                    if let Some(rid) = resume {
                        cmd.args(["--resume", rid]);
                    }
                    // JSONL events, so its replies keep their Markdown and its tool calls show as steps (`copilot_event`).
                    cmd.args(["--output-format", "json", "-p", prompt]);
                    stdin_prompt = false;
                }
            }
            "ollama" => {
                let model = if r.model.is_empty() { "llama3.2" } else { r.model.as_str() };
                cmd.args(["run", model]);
            }
            other => return Err(Error::Unsupported(msg!("agent CLI {other}", other))),
        }
        cmd.stdin(if stdin_prompt { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = cmd.spawn()?;
        if let Some(pid) = child.id() {
            if let Some(s) = self.inner.lock().unwrap().sessions.get_mut(id) {
                s.pid = Some(pid);
            }
        }
        let (kill_tx, mut kill_rx) = oneshot::channel::<()>();
        let (answer_tx, answers) = if asks || input {
            let (tx, rx) = mpsc::unbounded_channel::<String>();
            (Some(tx), Some(rx))
        } else {
            (None, None)
        };
        let run = {
            let mut g = self.inner.lock().unwrap();
            g.runs += 1;
            let run = g.runs;
            g.kills.insert(id.to_string(), (run, kill_tx));
            if let Some(tx) = answer_tx {
                g.answers.insert(id.to_string(), (run, tx));
            }
            g.seen.remove(id);
            // Without the format: a retry sends it again through here.
            if let Some(s) = g.sessions.get_mut(id) {
                s.last_prompt = Some(said.to_string());
            }
            run
        };

        let stdin = child.stdin.take();
        let stdout = child.stdout.take().expect("stdout");
        let stderr = child.stderr.take().expect("stderr");
        let me = self.clone();
        let sid = id.to_string();
        let prompt = prompt.to_string();
        let r = r.clone();
        let cwd = cwd.to_path_buf();
        let (open, mut acp_state) = acp_run.map_or((None, None), |(open, st)| (Some(open), Some(st)));
        tokio::spawn(async move {
            // Before the prompt goes in, so the agent has changed nothing yet. The CLI is starting meanwhile (seconds for
            // Claude Code), so this rarely delays it; one given its prompt as an argument takes that long to edit anything.
            let base = snapshot(&cwd).await;
            let fork = match &onto {
                Some(o) => Git::new(&cwd).merge_base("HEAD", o).await.ok(),
                None => None,
            };
            if let Some(mut w) = stdin {
                let input = match (open, &answers) {
                    (Some(open), _) => open,
                    (None, Some(_)) => format!("{}\n", json!({ "type": "user", "message": { "role": "user", "content": prompt } })),
                    (None, None) => prompt,
                };
                let _ = w.write_all(input.as_bytes()).await;
                // Answers go in until the run's last result drops the sender (`close_input`), which closes stdin and ends the CLI.
                if let Some(mut rx) = answers {
                    tokio::spawn(async move {
                        while let Some(l) = rx.recv().await {
                            if w.write_all(l.as_bytes()).await.is_err() {
                                break;
                            }
                        }
                    });
                }
            }
            let out_me = me.clone();
            let out_id = sid.clone();
            let out_task = tokio::spawn(async move {
                let mut lines = BufReader::new(stdout).lines();
                let mut outcome = None;
                let mut blanks = None;
                while let Ok(Some(l)) = lines.next_line().await {
                    if structured {
                        if let Some(o) = out_me.handle_stream_json(&out_id, &l) {
                            outcome = Some(o);
                            out_me.turn_ended(&out_id, run);
                        }
                    } else if let Some(st) = acp_state.as_mut() {
                        if let Some(o) = out_me.handle_copilot_acp(&out_id, run, &l, st) {
                            outcome = Some(o);
                            out_me.close_input(&out_id, run);
                        }
                    } else if copilot {
                        if let Some(o) = out_me.handle_copilot_json(&out_id, &l) {
                            outcome = Some(o);
                        }
                    } else if let Some(text) = plain_line(&mut blanks, &l) {
                        out_me.push(&out_id, LogLine::new("ai", text));
                    }
                }
                outcome
            });
            let err_me = me.clone();
            let err_id = sid.clone();
            let provider = r.provider.clone();
            let err_task = tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(l)) = lines.next_line().await {
                    ai::flag_signed_out(&provider, &l);
                    // Plain CLIs say a usage limit stopped them only in words, here. Claude Code says it in its stream.
                    if let (false, Some(credits)) = (structured, limits::kind(&l)) {
                        let hit = Hit { message: l.trim().into(), credits, resets_at: limits::resets_at(&l, chrono::Local::now()) };
                        err_me.saw(&err_id, Some(hit), None);
                    }
                    if !l.trim().is_empty() {
                        err_me.push(&err_id, LogLine::new("dim", format!("  {l}")));
                    }
                }
            });
            let exit = tokio::select! {
                s = child.wait() => Some(s),
                _ = &mut kill_rx => {
                    // Only Claude Code renews under those locks: another CLI's kill would wait on a Claude run elsewhere.
                    let t = std::time::Instant::now();
                    while r.provider == "claude" && !sign_in_saved(t) {
                        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                    }
                    // A .cmd shim runs the CLI as a child of cmd.exe, which killing cmd.exe alone leaves working.
                    if let (true, Some(pid)) = (cfg!(windows), child.id()) {
                        let mut kill = Command::new("taskkill");
                        crate::shell::without_appimage(kill.as_std_mut());
                        let _ = kill.args(["/T", "/F", "/PID", &pid.to_string()]).status().await;
                    }
                    #[cfg(unix)]
                    if let Some(pid) = child.id() {
                        signal_group(pid, libc::SIGKILL);
                    }
                    let _ = child.kill().await;
                    None
                }
            };
            let outcome = out_task.await.ok().flatten();
            let _ = err_task.await;
            // The process is gone and all it printed is in: what the turn changed, its last edits included.
            let base = match (base, &onto, &fork) {
                (Some(b), Some(o), Some(f)) => Some(turn_start(&cwd, b, o, f).await),
                (b, ..) => b,
            };
            let files = match &base {
                Some(b) => turn_files(&cwd, b).await,
                None => None,
            };
            // Killed (Stop, Send now): not a failure.
            let failed = exit.is_some_and(|e| {
                let ok = e.map(|s| s.success()).unwrap_or(false);
                matches!((ok, outcome), (_, Some(false)) | (false, None))
            });
            me.end_run(&sid, run, failed, files, &r);
        });
        Ok(())
    }

    /// Turn one Claude Code `stream-json` event into log lines.
    /// Returns Some(success) on the final `result` event.
    fn handle_stream_json(&self, id: &str, raw: &str) -> Option<bool> {
        let Ok(v) = serde_json::from_str::<Value>(raw) else {
            ai::flag_signed_out("claude", raw);
            if !raw.trim().is_empty() {
                self.push(id, LogLine::new("dim", format!("  {raw}")));
            }
            return None;
        };
        match v["type"].as_str() {
            Some("system") if v["subtype"] == "init" => {
                self.inner.lock().unwrap().seen.entry(id.into()).or_default().started = true;
                let servers = v["mcp_servers"].as_array().into_iter().flatten();
                let sign_ins = servers.filter(|m| m["status"] == "needs-auth").filter_map(|m| m["name"].as_str().map(Into::into)).collect();
                if let Some(s) = self.inner.lock().unwrap().sessions.get_mut(id) {
                    s.sign_ins = sign_ins;
                }
                if let Some(sid) = v["session_id"].as_str() {
                    if let Some(s) = self.inner.lock().unwrap().sessions.get_mut(id) {
                        s.resume_id = Some(sid.to_string());
                    }
                    // Saved now so a quit mid-run can resume it.
                    self.persist();
                }
                None
            }
            Some("system") if v["subtype"] == "background_tasks_changed" => {
                self.tasks_listed(id, &v["tasks"]);
                None
            }
            Some("system") if v["subtype"] == "task_started" => {
                self.subagent_started(id, &v);
                None
            }
            Some("system") if v["subtype"] == "task_progress" => {
                self.task_progress(id, &v);
                None
            }
            Some("system") if v["subtype"] == "task_notification" => {
                self.task_ended(id, &v);
                None
            }
            Some("rate_limit_event") => {
                let info = &v["rate_limit_info"];
                if info["status"] == "rejected" {
                    self.saw(id, None, limits::info_resets_at(info));
                }
                None
            }
            // The API refused the request at a usage limit: the CLI says it as a reply, then in its result. The run's end
            // says it once (`hold`).
            Some("assistant") if limits::refusal(&v).is_some() => {
                let texts: Vec<&str> = v["message"]["content"].as_array().into_iter().flatten().filter_map(|b| b["text"].as_str()).collect();
                let message = texts.join("\n").trim().to_string();
                let credits = limits::refusal(&v) == Some(true) || limits::kind(&message) == Some(true);
                // Its words come last: the CLI's own numbers are exact, its words round to the minute and leave the date out.
                let told = self.inner.lock().unwrap().seen.get(id).and_then(|s| s.told);
                let resets_at = limits::info_resets_at(&v["api_error_params"]["rate_limit_info"])
                    .or(told)
                    .or_else(|| limits::resets_at(&message, chrono::Local::now()));
                self.saw(id, Some(Hit { message, credits, resets_at }), None);
                None
            }
            Some("assistant") => {
                let mut replied = false;
                // A sub agent's: its words are a step of the agent's work, not a reply to you.
                let sub = v["parent_tool_use_id"].is_string();
                // Which one: its lines show under it. A CLI that doesn't say has them show as the agent's steps.
                let by = v["agent_id"].as_str().filter(|_| sub);
                let tag = |l: LogLine| match by {
                    Some(a) => l.by(a),
                    None => l,
                };
                // The agent's own words: a turn runs again.
                if !sub {
                    let mut g = self.inner.lock().unwrap();
                    g.idle.remove(id);
                    if let Some(s) = g.sessions.get_mut(id) {
                        s.cache = PromptCache::after(&v["message"]["usage"], s.cache, chrono::Utc::now().timestamp_millis()).or(s.cache);
                    }
                }
                for block in v["message"]["content"].as_array().into_iter().flatten() {
                    match block["type"].as_str() {
                        Some("text") if sub && by.is_none() => {
                            let text = block["text"].as_str().unwrap_or("").trim();
                            if let Some(first) = text.lines().find(|l| !l.trim().is_empty()) {
                                self.push(id, LogLine::new("dim", format!("  Subagent {}", first.trim().chars().take(300).collect::<String>())));
                            }
                        }
                        Some("text") => {
                            // One line per reply, blank lines kept, so the UI can render it as Markdown.
                            let text = block["text"].as_str().unwrap_or("").trim();
                            if !text.is_empty() {
                                self.push(id, tag(LogLine::new("ai", format!("✦ {text}"))));
                                replied = true;
                            }
                        }
                        Some("tool_use") => {
                            let name = block["name"].as_str().unwrap_or("tool");
                            let input = &block["input"];
                            if let Some(tid) = block["id"].as_str() {
                                if input["isolation"] == "worktree" {
                                    self.inner.lock().unwrap().seen.entry(id.into()).or_default().worktrees.insert(tid.into());
                                }
                                if name == "Bash" && input["run_in_background"] == true {
                                    let command = input["command"].as_str().unwrap_or_default().into();
                                    self.inner.lock().unwrap().seen.entry(id.into()).or_default().bash.insert(tid.into(), command);
                                }
                            }
                            let kind = if name == "Bash" { "run" } else { "dim" };
                            self.push(id, tag(LogLine::new(kind, format!("  {name} {}", tool_detail(input)))));
                        }
                        _ => {}
                    }
                }
                // Each reply is saved, with the tool calls before it, so a crash or kill loses little.
                if replied {
                    self.persist();
                }
                None
            }
            Some("user") => {
                let sub = v["parent_tool_use_id"].is_string();
                let by = v["agent_id"].as_str().filter(|_| sub);
                for block in v["message"]["content"].as_array().into_iter().flatten() {
                    // A command it started in the background: the result names its task and output file. Only for such a
                    // call: a command's own output could say the same.
                    if let Some(tu) = block["tool_use_id"].as_str().filter(|_| block["type"] == "tool_result") {
                        let mut g = self.inner.lock().unwrap();
                        let seen = g.seen.entry(id.into()).or_default();
                        if let Some(command) = seen.bash.remove(tu) {
                            let text = match &block["content"] {
                                Value::String(s) => s.clone(),
                                other => other.as_array().into_iter().flatten().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n"),
                            };
                            if let Some((task, path)) = bash_output(&text) {
                                seen.outputs.insert(task, (TaskOutput { command, ..Default::default() }, path));
                            }
                        }
                    }
                    if block["type"] == "tool_result" && block["is_error"] == true {
                        let msg = match &block["content"] {
                            Value::String(s) => s.clone(),
                            other => other.to_string(),
                        };
                        let err = LogLine::new("err", format!("✕ {}", tool_error_line(&msg)));
                        // A sub agent deals with its own: an error of its work, not of the run.
                        let line = match by {
                            Some(a) => err.by(a),
                            None if sub => LogLine::new("dim", format!("  Subagent ✕ {}", tool_error_line(&msg))),
                            None => err,
                        };
                        self.push(id, line);
                    }
                }
                None
            }
            Some("control_request") if v["request"]["subtype"] == "can_use_tool" => {
                let q = &v["request"];
                let ask = Ask {
                    id: v["request_id"].as_str().unwrap_or_default().into(),
                    tool: q["display_name"].as_str().or(q["tool_name"].as_str()).unwrap_or("tool").into(),
                    detail: tool_detail(&q["input"]).into(),
                    description: q["description"].as_str().unwrap_or_default().into(),
                    agent: q["agent_id"].as_str().map(Into::into),
                    // Outside Bypass, skills can ask with AskUserQuestion: its questions come here, answered in `answer`.
                    form: if q["tool_name"] == "AskUserQuestion" { q["input"]["questions"].clone() } else { Value::Null },
                    input: q["input"].clone(),
                };
                if let Some(s) = self.inner.lock().unwrap().sessions.get_mut(id) {
                    s.asks.push(ask);
                }
                self.asks_changed(id);
                None
            }
            // An MCP server asks you to pick or fill something in, or to open a page; its tool call waits for the answer.
            Some("control_request") if v["request"]["subtype"] == "elicitation" => {
                let q = &v["request"];
                let ask = Ask {
                    id: v["request_id"].as_str().unwrap_or_default().into(),
                    tool: "elicitation".into(),
                    detail: q["mcp_server_name"].as_str().unwrap_or_default().into(),
                    description: q["message"].as_str().unwrap_or_default().into(),
                    agent: None,
                    form: q.clone(),
                    input: Value::Null,
                };
                if let Some(s) = self.inner.lock().unwrap().sessions.get_mut(id) {
                    s.asks.push(ask);
                }
                self.asks_changed(id);
                None
            }
            Some("result") => {
                let ok = v["is_error"] != true && v["subtype"] == "success";
                if ok {
                    let turns = v["num_turns"].as_u64().unwrap_or(0);
                    let mut g = self.inner.lock().unwrap();
                    let seen = g.seen.entry(id.into()).or_default();
                    // Only reports a task the process before this one left unfinished: no turn of this run, nor its end.
                    if turns == 0 && std::mem::take(&mut seen.cut_off) {
                        return None;
                    }
                    // A turn that worked: the limit it hit before is behind it (credits added, or its reset passed).
                    if turns > 0 {
                        seen.hit = None;
                    }
                    let n = seen.done.map_or(0, |d| d.0);
                    seen.done = Some((n + turns, v["total_cost_usd"].as_f64()));
                    g.idle.insert(id.into(), false);
                } else {
                    self.inner.lock().unwrap().idle.insert(id.into(), false);
                    let why = v["result"].as_str().unwrap_or("error");
                    ai::flag_signed_out("claude", why);
                    // A usage limit: the run's end says it, and waits for its reset.
                    if !self.saw_end(id, why) {
                        // Claude Desktop's copy of the CLI is signed in only inside Desktop, and is not on PATH to run /login by hand.
                        let hint = if why.contains("/login") { " · Settings › AI setup › Claude › Sign in with the CLI" } else { "" };
                        self.push(id, LogLine::new("err", format!("✕ {why}{hint}")));
                    }
                }
                Some(ok)
            }
            _ => None,
        }
    }

    /// Turn one Copilot CLI `--output-format json` event into log lines, shown as Claude Code's are.
    /// Returns Some(success) on the final `result` event.
    fn handle_copilot_json(&self, id: &str, raw: &str) -> Option<bool> {
        let Ok(v) = serde_json::from_str::<Value>(raw) else {
            if !raw.trim().is_empty() {
                self.push(id, LogLine::new("dim", format!("  {raw}")));
            }
            return None;
        };
        self.copilot_event(id, &v)
    }

    /// One Copilot event (`type`, `data`), from `-p` or an ACP run's `sessionEvent`, as log lines.
    fn copilot_event(&self, id: &str, v: &Value) -> Option<bool> {
        let d = &v["data"];
        match v["type"].as_str() {
            // A `-p` run's conversation, which the next one resumes.
            Some("session.start") => {
                if let (Some(sid), Some(s)) = (d["sessionId"].as_str(), self.inner.lock().unwrap().sessions.get_mut(id)) {
                    s.resume_id = Some(sid.into());
                }
                // Saved now so a quit mid-run can resume it.
                self.persist();
                None
            }
            Some("assistant.message") => {
                // One line per reply, blank lines kept, so the UI can render it as Markdown.
                let text = d["content"].as_str().unwrap_or("").trim();
                if !text.is_empty() {
                    self.push(id, LogLine::new("ai", format!("✦ {text}")));
                    self.persist();
                }
                None
            }
            Some("tool.execution_start") => {
                let name = copilot_tool(d["toolName"].as_str().unwrap_or("tool"));
                let detail = tool_detail(&d["arguments"]);
                let kind = if name == "Bash" { "run" } else { "dim" };
                self.push(id, LogLine::new(kind, format!("  {name} {detail}")));
                None
            }
            // Its own line says to retry in an interactive session, which a run here never is.
            Some("tool.execution_complete") if d["success"] == false && d["error"]["code"] == "denied" => {
                self.push(id, LogLine::new("err", format!("✕ {COPILOT_DENIED}")));
                None
            }
            Some("tool.execution_complete") if d["success"] == false => {
                let msg = d["error"]["message"].as_str().or(d["result"]["content"].as_str()).unwrap_or("Tool failed");
                self.push(id, LogLine::new("err", format!("✕ {}", tool_error_line(msg))));
                None
            }
            // A failed request (sign-in, usage limit, unknown model) says it here, not on stderr.
            Some("session.error") => {
                let msg = d["message"].as_str().unwrap_or("error").trim();
                ai::flag_signed_out("copilot", msg);
                match limits::kind(msg) {
                    // The run's end says it, and waits for its reset.
                    Some(credits) => {
                        let hit = Hit { message: msg.into(), credits, resets_at: limits::resets_at(msg, chrono::Local::now()) };
                        self.saw(id, Some(hit), None);
                    }
                    None => self.push(id, LogLine::new("err", format!("✕ {msg}"))),
                }
                None
            }
            Some("result") => Some(v["exitCode"] == 0),
            _ => None,
        }
    }

    /// One line from a Copilot ACP run (`copilot_acp`): its events show as `-p`'s do, what it asks becomes an `Ask`, and
    /// the answers to Gitnetix's requests move the run on. Returns Some(success) once its prompt is done.
    fn handle_copilot_acp(&self, id: &str, run: u64, raw: &str, st: &mut AcpRun) -> Option<bool> {
        let Ok(v) = serde_json::from_str::<Value>(raw) else { return self.handle_copilot_json(id, raw) };
        let p = &v["params"];
        match v["method"].as_str() {
            // Only once the prompt is out: loading a conversation replays it first.
            Some("github.com/copilot/sessionEvent") if st.session.is_some() && !st.loading => {
                if p["type"] == "tool.execution_complete" && p["data"]["error"]["code"] == "rejected" {
                    st.refused = true;
                }
                st.failed |= p["type"] == "session.error";
                self.copilot_event(id, p)
            }
            Some("session/request_permission") => {
                let call = &p["toolCall"];
                let title = call["title"].as_str().unwrap_or_default();
                let tool = match call["kind"].as_str() {
                    Some("execute") => "Bash",
                    Some("read") => "Read",
                    Some("edit") => "Edit",
                    Some("fetch") => "WebFetch",
                    _ => title,
                };
                let detail = Some(tool_detail(&call["rawInput"])).filter(|d| !d.is_empty()).unwrap_or(title);
                // The request's id and options: `answer` picks one.
                let ask = Ask { id: v["id"].to_string(), tool: tool.into(), detail: detail.into(), description: String::new(), agent: None, form: Value::Null, input: json!({ "id": v["id"], "options": p["options"] }) };
                if let Some(s) = self.inner.lock().unwrap().sessions.get_mut(id) {
                    s.asks.push(ask);
                }
                self.asks_changed(id);
                None
            }
            Some(_) => None,
            None => {
                if let Some(msg) = v["error"]["message"].as_str() {
                    // Its saved conversation is gone: a new one, which gets the prompt all the same.
                    if v["id"] == ACP_SESSION && std::mem::take(&mut st.loading) {
                        st.session = None;
                        self.send_input(id, run, acp_request(ACP_SESSION, "session/new", json!({ "cwd": st.cwd, "mcpServers": [] })));
                        return None;
                    }
                    // Sign-in, usage limit or unknown model: said as `-p` says it.
                    if !st.failed {
                        self.copilot_event(id, &json!({ "type": "session.error", "data": { "message": msg } }));
                    }
                    return Some(false);
                }
                match v["id"].as_u64() {
                    Some(ACP_SESSION) => {
                        st.loading = false;
                        if let Some(sid) = v["result"]["sessionId"].as_str() {
                            st.session = Some(sid.into());
                            if let Some(s) = self.inner.lock().unwrap().sessions.get_mut(id) {
                                s.resume_id = Some(sid.into());
                            }
                            // Saved now so a quit mid-run can resume it.
                            self.persist();
                        }
                        let prompt = std::mem::take(&mut st.prompt);
                        self.send_input(id, run, acp_request(ACP_PROMPT, "session/prompt", json!({ "sessionId": st.session, "prompt": prompt })));
                        None
                    }
                    // Refusing an action ends Copilot's turn: it goes on with the note, in the same conversation.
                    Some(ACP_PROMPT) if std::mem::take(&mut st.refused) => {
                        self.send_input(id, run, acp_request(ACP_PROMPT, "session/prompt", json!({ "sessionId": st.session, "prompt": [{ "type": "text", "text": REFUSED }] })));
                        None
                    }
                    Some(ACP_PROMPT) => Some(v["result"]["stopReason"] != "refusal"),
                    _ => None,
                }
            }
        }
    }

    /// Writes `line` to the stdin of run `run` of `id`, while it reads it.
    fn send_input(&self, id: &str, run: u64, line: String) {
        if let Some((_, tx)) = self.inner.lock().unwrap().answers.get(id).filter(|(n, _)| *n == run) {
            let _ = tx.send(line);
        }
    }

    /// Allow or refuse `ask`, an action the run of `id` waits on. A question (AskUserQuestion, an MCP server's) is
    /// answered with `reply`: the answer to each question by its text, or the MCP server's fields by name.
    pub fn answer(&self, id: &str, ask: &str, allow: bool, reply: &Value) -> Result<()> {
        {
            let mut g = self.inner.lock().unwrap();
            let tx = g.answers.get(id).map(|(_, tx)| tx.clone());
            let s = g.sessions.get_mut(id).ok_or_else(|| Error::NotFound(msg!("agent session {id}", id)))?;
            let i = s.asks.iter().position(|a| a.id == ask).ok_or_else(|| Error::Invalid(msg!("Already answered.")))?;
            // Another Gitnetix on this folder runs it: the answer goes in from there.
            let tx = tx.ok_or_else(|| Error::Invalid(msg!("This agent runs in another Gitnetix window: answer there.")))?;
            let question = s.asks[i].form.is_array();
            let elicitation = s.asks[i].tool == "elicitation";
            if allow && question && !reply.as_object().is_some_and(|o| !o.is_empty() && o.values().all(Value::is_string)) {
                return Err(Error::Invalid(msg!("Pick or type an answer first.")));
            }
            if allow && elicitation && !reply.is_null() && !reply.is_object() {
                return Err(Error::Invalid(msg!("The answer must be the fields the server asked for.")));
            }
            let a = s.asks.remove(i);
            // Copilot asks only in its ACP runs, whatever level was picked since.
            let line = if s.ai.as_ref().is_some_and(|r| r.provider == "copilot") {
                // Copilot's own option for it (`session/request_permission`).
                let kind = if allow { "allow_once" } else { "reject_once" };
                let option = a.input["options"].as_array().and_then(|o| o.iter().find(|o| o["kind"] == kind)).and_then(|o| o["optionId"].as_str()).unwrap_or(kind);
                json!({ "jsonrpc": "2.0", "id": a.input["id"], "result": { "outcome": { "outcome": "selected", "optionId": option } } })
            } else {
                let response = match (allow, elicitation, question) {
                    // A link (`url` mode) has nothing to send back: accept says you opened it.
                    (true, true, _) if reply.is_object() => json!({ "action": "accept", "content": reply }),
                    (true, true, _) => json!({ "action": "accept" }),
                    (false, true, _) => json!({ "action": "decline" }),
                    (true, _, true) => {
                        let mut input = a.input;
                        input["answers"] = reply.clone();
                        json!({ "behavior": "allow", "updatedInput": input })
                    }
                    (false, _, true) => json!({ "behavior": "deny", "message": SKIPPED }),
                    (true, ..) => json!({ "behavior": "allow", "updatedInput": a.input }),
                    (false, ..) => json!({ "behavior": "deny", "message": REFUSED }),
                };
                json!({ "type": "control_response", "response": { "subtype": "success", "request_id": a.id, "response": response } })
            };
            tx.send(format!("{line}\n")).map_err(|_| Error::Invalid(msg!("The agent's run has ended.")))?;
        }
        self.asks_changed(id);
        Ok(())
    }

    /// Sign the CLI of agent `id` in to `server`, an MCP server its last run could not use: the page to open in a browser,
    /// and whether Gitnetix waits for it. Once the CLI says the server is connected, the agent is told and goes on.
    pub async fn sign_in(&self, id: &str, server: &str) -> Result<Value> {
        let s = self.get(id)?;
        if !s.sign_ins.iter().any(|x| x == server) {
            return Err(Error::Invalid(msg!("{server} needs no sign-in.", server)));
        }
        let flow = ai::mcp_sign_in(Path::new(&s.cwd), server).await?;
        let waits = flow.wait.is_some();
        match flow.wait {
            Some(wait) => {
                let (me, id, server) = (self.clone(), id.to_string(), server.to_string());
                tokio::spawn(async move {
                    match wait.await {
                        Ok(Ok(())) => me.signed_in(&id, &server),
                        Ok(Err(e)) => me.push(&id, LogLine::new("err", format!("✕ Sign-in to {server} failed: {e}"))),
                        Err(_) => {}
                    }
                });
            }
            // Signed in already.
            None if flow.url.is_empty() => self.signed_in(id, server),
            None => {}
        }
        Ok(json!({ "url": flow.url, "waits": waits }))
    }

    /// `server` is connected now: the agent goes on with what needed it, as if you said so.
    fn signed_in(&self, id: &str, server: &str) {
        {
            let mut g = self.inner.lock().unwrap();
            if let Some(s) = g.sessions.get_mut(id) {
                s.sign_ins.retain(|x| x != server);
            }
            // A run still going connected without it: it connects again with the new sign-in.
            if let Some((_, tx)) = g.answers.get(id) {
                let _ = tx.send(format!("{}\n", json!({ "type": "control_request", "request_id": format!("reconnect-{server}"), "request": { "subtype": "mcp_reconnect", "serverName": server } })));
            }
        }
        // "plugin:stripe:stripe" is stripe to you; the agent gets its full name.
        let name = server.strip_prefix("claude.ai ").unwrap_or(server).rsplit(':').next().unwrap_or(server);
        self.push(id, LogLine::new("ok", format!("Signed in to {name}")));
        self.asks_changed(id);
        if let Some(r) = self.get(id).ok().and_then(|s| s.ai) {
            if let Err(e) = self.message(id, &format!("I signed in to the MCP server {server}. Go on with what needed it."), &r) {
                self.push(id, LogLine::new("err", format!("✕ {e}")));
            }
        }
    }

    /// Stop `task`, one thing the run of `id` has going in the background (Claude Code's `stop_task`). The agent is not
    /// told: once its turn ended and the last task is stopped, the run ends (`tasks_listed`).
    pub fn stop_task(&self, id: &str, task: &str) -> Result<()> {
        let g = self.inner.lock().unwrap();
        let s = g.sessions.get(id).ok_or_else(|| Error::NotFound(msg!("agent session {id}", id)))?;
        if !s.tasks.iter().any(|t| t.id == task) {
            return Err(Error::Invalid(msg!("That task has ended already.")));
        }
        // Another Gitnetix on this folder runs it: the stop goes in from there.
        let (_, tx) = g.answers.get(id).ok_or_else(|| Error::Invalid(msg!("This agent runs in another Gitnetix window: stop it there.")))?;
        let line = json!({ "type": "control_request", "request_id": format!("stop-{task}"), "request": { "subtype": "stop_task", "task_id": task } });
        tx.send(format!("{line}\n")).map_err(|_| Error::Invalid(msg!("The agent's run has ended.")))
    }

    /// What `task`, a command the current run of `id` started in the background, runs and printed so far, and how it ended.
    pub fn task_output(&self, id: &str, task: &str) -> Result<TaskOutput> {
        const TAIL: u64 = 32 * 1024;
        let (mut out, path) = self.inner.lock().unwrap().seen.get(id).and_then(|s| s.outputs.get(task)).cloned().ok_or_else(|| Error::NotFound(msg!("Its output is gone with the run that started it.")))?;
        let read = || -> std::io::Result<(String, bool)> {
            use std::io::{Read, Seek, SeekFrom};
            let mut f = std::fs::File::open(&path)?;
            let len = f.metadata()?.len();
            f.seek(SeekFrom::Start(len.saturating_sub(TAIL)))?;
            let mut buf = Vec::new();
            f.read_to_end(&mut buf)?;
            let text = String::from_utf8_lossy(&buf).into_owned();
            // Cut mid-line: from the next line on.
            Ok(match text.split_once('\n') {
                Some((_, rest)) if len > TAIL => (rest.to_string(), true),
                _ => (text, len > TAIL),
            })
        };
        if let Ok((text, cut)) = read() {
            out.output = Some(text);
            out.cut = cut;
        }
        Ok(out)
    }

    /// Run `run` of `id` gave a result. Work it left in the background runs another turn when it ends, which may ask too:
    /// its stdin stays open meanwhile, and its turn is over (`turn_over`). Without any, stdin closes and the CLI ends.
    fn turn_ended(&self, id: &str, run: u64) {
        if self.get(id).is_ok_and(|s| s.tasks.is_empty()) {
            self.close_input(id, run);
        } else {
            self.turn_over(id, run);
        }
    }

    /// The turn of run `run` of `id` is over while work it left in the background goes on: the messages queued during the
    /// turn go in now, as its next one, instead of after that work. Without any, it's your turn, and what you send goes in
    /// at once (`message`).
    fn turn_over(&self, id: &str, run: u64) {
        let _turn = self.turn.lock().unwrap();
        let queued = {
            let mut g = self.inner.lock().unwrap();
            // A newer run took over, or another Gitnetix runs it.
            if g.answers.get(id).is_none_or(|(n, _)| *n != run) {
                return;
            }
            g.sessions.get_mut(id).map(|s| std::mem::take(&mut s.queued)).unwrap_or_default()
        };
        if queued.is_empty() {
            self.push(id, LogLine::new("wait", "◆ Your turn · its background work goes on"));
            return self.persist();
        }
        let said: Vec<&str> = queued.iter().map(String::as_str).collect();
        if !self.tell(id, &said, &format!("{}\n\n{QUEUED_NOTE}", queued.join("\n\n"))) {
            if let Some(s) = self.inner.lock().unwrap().sessions.get_mut(id) {
                s.queued = queued;
            }
            return;
        }
        // Saves the emptied queue and has the UI refetch it.
        self.set_status(id, AgentStatus::Running);
    }

    /// Write `prompt` into the CLI of `id`'s run as your next message, logging `said` as yours, when its turn is over and
    /// only work it left in the background goes on. False mid-turn, once its stdin closed, or when another Gitnetix runs
    /// it. Hold `turn`.
    fn tell(&self, id: &str, said: &[&str], prompt: &str) -> bool {
        let tx = {
            let mut g = self.inner.lock().unwrap();
            let Some((_, tx)) = g.answers.get(id).filter(|_| g.idle.contains_key(id)) else { return false };
            let tx = tx.clone();
            // A turn runs again: stopping the last background task by hand must not close its stdin now.
            g.idle.remove(id);
            tx
        };
        let line = json!({ "type": "user", "message": { "role": "user", "content": prompt } });
        if tx.send(format!("{line}\n")).is_err() {
            return false;
        }
        for t in said {
            self.push(id, LogLine::new("cmd", format!("› {t}")));
        }
        self.persist();
        true
    }

    /// A subagent of `id`'s run started (`task_started`): its first line says what it was asked, and whether it works in
    /// a worktree of its own. Started again once its own background work ended, it keeps that line.
    fn subagent_started(&self, id: &str, v: &Value) {
        let Some(tid) = v["task_id"].as_str().filter(|_| task_kind(v["task_type"].as_str().unwrap_or_default()) == "agent") else { return };
        let worktree = {
            let g = self.inner.lock().unwrap();
            if g.sessions.get(id).is_none_or(|s| s.lines.iter().any(|l| l.kind == "agent" && l.agent.as_deref() == Some(tid))) {
                return;
            }
            v["tool_use_id"].as_str().is_some_and(|t| g.seen.get(id).is_some_and(|s| s.worktrees.contains(t)))
        };
        let info = json!({ "description": v["description"], "type": v["subagent_type"], "prompt": v["prompt"], "background": v["is_backgrounded"] == true, "worktree": worktree });
        self.push(id, LogLine::new("agent", info.to_string()).by(tid));
    }

    /// The run `run` of `id` gave its result: its stdin closes, so the CLI ends.
    fn close_input(&self, id: &str, run: u64) {
        let mut g = self.inner.lock().unwrap();
        if g.answers.get(id).is_some_and(|(n, _)| *n == run) {
            g.answers.remove(id);
        }
    }

    /// The CLI's list of what the run of `id` has going in the background (`background_tasks_changed`): new tasks join,
    /// ended ones leave.
    fn tasks_listed(&self, id: &str, list: &Value) {
        {
            let mut g = self.inner.lock().unwrap();
            let Some(s) = g.sessions.get_mut(id) else { return };
            let mut old = std::mem::take(&mut s.tasks);
            s.tasks = list
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|t| {
                    let tid = t["task_id"].as_str()?;
                    Some(match old.iter().position(|o| o.id == tid) {
                        Some(i) => old.swap_remove(i),
                        None => SubTask {
                            id: tid.into(),
                            kind: task_kind(t["task_type"].as_str().unwrap_or_default()).into(),
                            description: t["description"].as_str().unwrap_or_default().into(),
                            at: chrono::Utc::now().timestamp_millis(),
                            doing: String::new(),
                            agents: None,
                            rows: HashMap::new(),
                        },
                    })
                })
                .collect();
            // The last one stopped by hand after the turn: no turn follows, so its stdin closes and the run ends.
            if s.tasks.is_empty() && g.idle.get(id) == Some(&false) {
                g.answers.remove(id);
            }
        }
        self.tasks_changed(id, true);
    }

    /// A background task of `id`'s run moved on (`task_progress`): what it does now, and a workflow's agents.
    fn task_progress(&self, id: &str, v: &Value) {
        {
            let mut g = self.inner.lock().unwrap();
            let Some(t) = g.sessions.get_mut(id).and_then(|s| s.tasks.iter_mut().find(|t| v["task_id"] == t.id.as_str())) else { return };
            if let Some(d) = v["description"].as_str() {
                t.doing = d.into();
            }
            for r in v["workflow_progress"].as_array().into_iter().flatten().filter(|r| r["type"] == "workflow_agent") {
                if let Some(i) = r["index"].as_u64() {
                    t.rows.insert(i, matches!(r["state"].as_str(), Some("done" | "error")));
                }
            }
            if !t.rows.is_empty() {
                t.agents = Some([t.rows.values().filter(|d| **d).count() as u32, t.rows.len() as u32]);
            }
        }
        self.tasks_changed(id, false);
    }

    /// A task of `id`'s run ended (`task_notification`): a sub agent or workflow says how in the log. One the run did not
    /// start, reported before it started, is one the process before it left unfinished (`cut_off`). A subagent's lines
    /// end with its report and that line.
    fn task_ended(&self, id: &str, v: &Value) {
        let tid = v["task_id"].as_str().unwrap_or_default();
        let summary = v["summary"].as_str().unwrap_or_default().trim();
        let (t, report) = {
            let mut g = self.inner.lock().unwrap();
            let s = g.sessions.get(id);
            let own = s.and_then(|s| s.tasks.iter().find(|t| t.id == tid).cloned());
            // A subagent the agent waited for never went to the background: its start line names it.
            let started = s.and_then(|s| s.lines.iter().rev().find(|l| l.kind == "agent" && l.agent.as_deref() == Some(tid)));
            let named = started.and_then(|l| serde_json::from_str::<Value>(&l.text).ok()).map(|i| i["description"].as_str().unwrap_or_default().to_string());
            // Its report, unless its last words were it: one the agent waited for sends them only here. Stopped, it has none.
            let said = s.and_then(|s| s.lines.iter().rev().find(|l| l.kind == "ai" && l.agent.as_deref() == Some(tid)));
            let report = (started.is_some() && v["status"] != "stopped" && !summary.is_empty() && said.is_none_or(|l| l.text.trim_start_matches("✦ ") != summary)).then(|| format!("✦ {summary}"));
            // Ended by itself after the turn: the CLI runs another, which tells the agent.
            if v["status"] != "stopped" {
                if let Some(natural) = g.idle.get_mut(id) {
                    *natural = true;
                }
            }
            let seen = g.seen.entry(id.into()).or_default();
            if own.is_none() && !seen.started {
                seen.cut_off = true;
            }
            if let Some((o, _)) = seen.outputs.get_mut(tid) {
                o.status = v["status"].as_str().map(Into::into);
                o.summary = Some(summary.to_string()).filter(|s| !s.is_empty());
            }
            let t = own.or_else(|| Some(SubTask { id: tid.into(), kind: "agent".into(), description: named?, at: 0, doing: String::new(), agents: None, rows: HashMap::new() }));
            (t, report)
        };
        let Some(t) = t.filter(|t| t.kind == "agent" || t.kind == "workflow") else { return };
        let what = if t.kind == "workflow" { "Workflow" } else { "Subagent" };
        let agents = t.agents.map(|[_, n]| format!(" · {n} agents")).unwrap_or_default();
        let line = match v["status"].as_str() {
            Some("completed") => format!("✓ {what} done · {}{agents}", t.description),
            // Its run waits for the reset with the agent's (`agentLog.ts` reads the mark).
            Some("failed") if limits::kind(summary).is_some() => format!("◷ {what} stopped at the usage limit · {}", t.description),
            Some("failed") => format!("✕ {what} failed · {}", t.description),
            _ => format!("{what} stopped · {}", t.description),
        };
        if let Some(r) = report {
            self.push(id, LogLine::new("ai", r).by(tid));
        }
        let line = LogLine::new("task", line);
        self.push(id, if t.kind == "agent" { line.by(tid) } else { line });
    }

    /// The UI shows the background tasks of `id` again: at once when the list changed (`listed`, saved too), else at most
    /// once a second, since a workflow's agents report each step.
    fn tasks_changed(&self, id: &str, listed: bool) {
        let now = chrono::Utc::now().timestamp_millis();
        let tasks = {
            let mut g = self.inner.lock().unwrap();
            if !listed && g.tasks_sent.get(id).is_some_and(|t| now - t < 1000) {
                return;
            }
            g.tasks_sent.insert(id.into(), now);
            let Some(s) = g.sessions.get(id) else { return };
            s.tasks.clone()
        };
        let _ = self.events.send(Event::AgentTasks { session_id: id.into(), tasks });
        if listed {
            self.persist();
        }
    }

    /// The UI reads the session again: its status event does that.
    fn asks_changed(&self, id: &str) {
        if let Ok(s) = self.get(id) {
            let _ = self.events.send(Event::AgentStatus { session_id: id.into(), status: s.status });
        }
        self.persist();
    }

    /// Note what the current run of `id` said about usage limits: `hit`, one it stopped on (the last said is the one), or
    /// `told`, when one that refused its requests resets.
    fn saw(&self, id: &str, hit: Option<Hit>, told: Option<i64>) {
        let mut g = self.inner.lock().unwrap();
        let seen = g.seen.entry(id.into()).or_default();
        if hit.is_some() {
            seen.hit = hit;
        }
        seen.told = told.or(seen.told);
    }

    /// Note the error `why` a Claude Code run ended on, when it is a usage limit or a refusal at one came before it: true
    /// then. The refusal's words, when it had any, stay what it says: the result repeats them.
    fn saw_end(&self, id: &str, why: &str) -> bool {
        let mut g = self.inner.lock().unwrap();
        let seen = g.seen.entry(id.into()).or_default();
        let told = seen.told;
        let at = || told.or_else(|| limits::resets_at(why, chrono::Local::now()));
        if let Some(h) = seen.hit.as_mut() {
            if h.message.is_empty() {
                h.message = why.into();
            }
            h.resets_at = h.resets_at.or_else(at);
        } else if let Some(credits) = limits::kind(why) {
            seen.hit = Some(Hit { message: why.into(), credits, resets_at: at() });
        } else {
            return false;
        }
        true
    }
}

/// How long a terminal session stays open without word from the MCP server its CLI loaded, which says it every 15 s.
const TERMINAL_QUIET_MS: i64 = 45_000;

/// What a terminal session stands for until its first prompt names it.
const TERMINAL_REQUEST: &str = "In a terminal";

fn in_terminal() -> Error {
    Error::Invalid(msg!("This session runs in a terminal: carry on there."))
}

/// A CLI's name as the app shows it, by the id the MCP server gives it (`Terminal::cli`).
fn terminal_label(cli: &str) -> &'static str {
    match cli {
        "claude" => "Claude Code",
        "copilot" => "Copilot",
        "codex" => "Codex",
        "agy" => "Antigravity",
        _ => "CLI",
    }
}

/// A CLI session you run yourself in a terminal (or an editor), as the Gitnetix MCP server it loaded reports it.
#[derive(Debug, Clone)]
pub struct Terminal {
    /// claude | copilot | codex | agy
    pub cli: String,
    pub project_id: String,
    pub branch: String,
    /// The checkout's top folder: its row on the Worktrees page.
    pub cwd: String,
    pub worktree: bool,
    /// Where the CLI was started, as it writes it in its own files.
    pub launched: String,
    /// The CLI's settings folder: ~/.claude, ~/.copilot, ~/.codex or ~/.gemini/antigravity-cli.
    pub dir: PathBuf,
    /// When its MCP server started, in ms: what the CLI wrote before is another session's.
    pub since: i64,
}

/// Claude Code's transcript of session `id`: `<claude dir>/projects/<its folder as a slug>/<id>.jsonl`. Long paths get
/// another slug, so every project folder is looked in. None until its first prompt writes it.
fn transcript_of(claude_dir: &Path, id: &str) -> Option<PathBuf> {
    std::fs::read_dir(claude_dir.join("projects")).ok()?.flatten().map(|d| d.path().join(format!("{id}.jsonl"))).find(|f| f.is_file())
}

/// Codex's newest session file from this terminal: under `sessions/<local date>/`, started where `t` was, written since
/// its MCP server started, and not a `codex exec` run (Gitnetix's agents, whose MCP server Codex hides the mark from).
// shortcut: today's and yesterday's folders only, so `codex resume` of an older session is not followed; look further back if that bites.
fn codex_rollout(t: &Terminal) -> Option<PathBuf> {
    use std::io::BufRead;
    let today = chrono::Local::now().date_naive();
    let since = std::time::UNIX_EPOCH + std::time::Duration::from_millis(t.since.max(0) as u64);
    let modified = |f: &Path| f.metadata().and_then(|m| m.modified()).ok();
    let ours = |f: &Path| {
        let mut first = String::new();
        let _ = std::io::BufReader::new(std::fs::File::open(f).ok()?).read_line(&mut first);
        let meta: Value = serde_json::from_str(&first).ok()?;
        let p = &meta["payload"];
        (meta["type"] == "session_meta" && p["cwd"].as_str() == Some(&t.launched) && p["source"] != "exec").then_some(())
    };
    [Some(today), today.pred_opt()]
        .into_iter()
        .flatten()
        .flat_map(|d| std::fs::read_dir(t.dir.join("sessions").join(d.format("%Y/%m/%d").to_string())).into_iter().flatten().flatten())
        .map(|e| e.path())
        .filter(|f| modified(f).is_some_and(|m| m >= since) && ours(f).is_some())
        .max_by_key(|f| modified(f))
}

/// The file terminal session `id` is followed in, once its CLI wrote it: Claude Code's transcript, Copilot's events,
/// Codex's session file, or Antigravity's prompt history (its replies stay in a database of its own).
fn terminal_file(t: &Terminal, id: &str) -> Option<PathBuf> {
    match t.cli.as_str() {
        "claude" => transcript_of(&t.dir, id),
        "copilot" => Some(t.dir.join("session-state").join(id).join("events.jsonl")).filter(|f| f.is_file()),
        "codex" => codex_rollout(t),
        "agy" => Some(t.dir.join("history.jsonl")).filter(|f| f.is_file()),
        _ => None,
    }
}

/// An entry's time in ms, from an RFC 3339 date or a number of ms (as text or not).
fn entry_at(v: &Value) -> Option<i64> {
    v.as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|t| t.timestamp_millis()).or_else(|| v.as_i64()).or_else(|| v.as_str()?.parse().ok())
}

/// What one line of a terminal session's file adds to its log, shown as Gitnetix's own runs log, the status it leaves
/// (working after a prompt or a step, waiting for you after the last reply of a turn), and the id the CLI resumes it by
/// when the line says it.
fn terminal_entry(t: &Terminal, v: &Value) -> (Vec<LogLine>, Option<AgentStatus>, Option<String>) {
    match t.cli.as_str() {
        "claude" => {
            let (lines, status) = transcript_entry(v);
            (lines, status, None)
        }
        "copilot" => {
            let (lines, status) = copilot_entry(v);
            (lines, status, None)
        }
        "codex" => codex_entry(v),
        "agy" => {
            let at = entry_at(&v["timestamp"]);
            let text = v["display"].as_str().unwrap_or("").trim();
            if v["workspace"].as_str() != Some(&t.launched) || at.is_none_or(|a| a < t.since) || text.is_empty() {
                return (Vec::new(), None, None);
            }
            (vec![LogLine { at, ..LogLine::new("cmd", format!("› {text}")) }], Some(AgentStatus::Running), v["conversationId"].as_str().map(Into::into))
        }
        _ => (Vec::new(), None, None),
    }
}

/// What one entry of a Claude Code transcript adds to a terminal session's log, and the status it leaves. Subagents'
/// entries and the CLI's own notes add nothing.
fn transcript_entry(v: &Value) -> (Vec<LogLine>, Option<AgentStatus>) {
    let (mut lines, mut status) = (Vec::new(), None);
    if v["isSidechain"] == true || v["isMeta"] == true {
        return (lines, status);
    }
    let at = entry_at(&v["timestamp"]);
    let mut add = |kind: &str, text: String| lines.push(LogLine { at, ..LogLine::new(kind, text) });
    let content = &v["message"]["content"];
    match v["type"].as_str() {
        Some("user") => {
            let blocks = match content {
                Value::Array(a) => a.iter().collect(),
                other => vec![other],
            };
            for b in blocks {
                let text = b.as_str().or(b["text"].as_str().filter(|_| b["type"] == "text")).map(str::trim).unwrap_or("");
                if b["type"] == "tool_result" && b["is_error"] == true {
                    let msg = match &b["content"] {
                        Value::String(s) => s.clone(),
                        other => other.to_string(),
                    };
                    add("err", format!("✕ {}", tool_error_line(&msg)));
                } else if text.starts_with("[Request interrupted") {
                    add("dim", "  ■ Interrupted".into());
                    status = Some(AgentStatus::Waiting);
                } else if let Some(cmd) = text.split_once("<command-name>").and_then(|(_, r)| r.split_once("</command-name>")) {
                    add("cmd", format!("› {}", cmd.0));
                } else if !text.is_empty() && !text.starts_with('<') {
                    add("cmd", format!("› {text}"));
                    status = Some(AgentStatus::Running);
                }
            }
        }
        Some("assistant") => {
            for b in content.as_array().into_iter().flatten() {
                match b["type"].as_str() {
                    Some("text") => {
                        let text = b["text"].as_str().unwrap_or("").trim();
                        if !text.is_empty() {
                            add("ai", format!("✦ {text}"));
                        }
                    }
                    Some("tool_use") => {
                        let name = b["name"].as_str().unwrap_or("tool");
                        add(if name == "Bash" { "run" } else { "dim" }, format!("  {name} {}", tool_detail(&b["input"])));
                    }
                    _ => {}
                }
            }
            status = Some(if v["message"]["stop_reason"] == "end_turn" { AgentStatus::Waiting } else { AgentStatus::Running });
        }
        _ => {}
    }
    (lines, status)
}

/// One event of Copilot's `session-state/<id>/events.jsonl`, the events `copilot -p --output-format json` prints too
/// (`copilot_event`): a reply without tool calls ends its turn.
fn copilot_entry(v: &Value) -> (Vec<LogLine>, Option<AgentStatus>) {
    let (d, at) = (&v["data"], entry_at(&v["timestamp"]));
    let line = |kind: &str, text: String| vec![LogLine { at, ..LogLine::new(kind, text) }];
    match v["type"].as_str() {
        Some("user.message") => {
            let text = d["content"].as_str().unwrap_or("").trim();
            if text.is_empty() {
                return (Vec::new(), None);
            }
            (line("cmd", format!("› {text}")), Some(AgentStatus::Running))
        }
        Some("assistant.message") => {
            let text = d["content"].as_str().unwrap_or("").trim();
            let lines = if text.is_empty() { Vec::new() } else { line("ai", format!("✦ {text}")) };
            let more = d["toolRequests"].as_array().is_some_and(|t| !t.is_empty());
            (lines, Some(if more { AgentStatus::Running } else { AgentStatus::Waiting }))
        }
        Some("tool.execution_start") => {
            let name = copilot_tool(d["toolName"].as_str().unwrap_or("tool"));
            (line(if name == "Bash" { "run" } else { "dim" }, format!("  {name} {}", tool_detail(&d["arguments"]))), None)
        }
        Some("tool.execution_complete") if d["success"] == false => {
            let msg = if d["error"]["code"] == "denied" { COPILOT_DENIED } else { d["error"]["message"].as_str().or(d["result"]["content"].as_str()).unwrap_or("Tool failed") };
            (line("err", format!("✕ {}", tool_error_line(msg))), None)
        }
        Some("session.error") => (line("err", format!("✕ {}", d["message"].as_str().unwrap_or("error").trim())), Some(AgentStatus::Waiting)),
        _ => (Vec::new(), None),
    }
}

/// One line of a Codex session file (`{timestamp, type, payload}`): its prompts and replies come as response items, its
/// turns' start and end as events. Its own instructions and the folder's context come as user messages in tags.
fn codex_entry(v: &Value) -> (Vec<LogLine>, Option<AgentStatus>, Option<String>) {
    let (p, at) = (&v["payload"], entry_at(&v["timestamp"]));
    let line = |kind: &str, text: String| LogLine { at, ..LogLine::new(kind, text) };
    match (v["type"].as_str().unwrap_or(""), p["type"].as_str().unwrap_or("")) {
        ("session_meta", _) => (Vec::new(), None, p["id"].as_str().map(Into::into)),
        ("response_item", "message") => {
            let texts = p["content"].as_array().into_iter().flatten().filter_map(|c| c["text"].as_str()).map(str::trim);
            match p["role"].as_str() {
                Some("user") => {
                    let said: Vec<LogLine> = texts.filter(|t| !t.is_empty() && !t.starts_with('<')).map(|t| line("cmd", format!("› {t}"))).collect();
                    let status = (!said.is_empty()).then_some(AgentStatus::Running);
                    (said, status, None)
                }
                Some("assistant") => (texts.filter(|t| !t.is_empty()).map(|t| line("ai", format!("✦ {t}"))).collect(), None, None),
                _ => (Vec::new(), None, None),
            }
        }
        ("response_item", "function_call" | "custom_tool_call" | "local_shell_call") => {
            let args: Value = p["arguments"].as_str().and_then(|a| serde_json::from_str(a).ok()).unwrap_or_else(|| p["action"].clone());
            let command = args["cmd"].as_str().or(args["command"].as_str()).or_else(|| args["command"].as_array()?.last()?.as_str());
            let patched = p["input"].as_str().and_then(|i| {
                i.lines().find_map(|l| l.strip_prefix("*** Update File: ").or(l.strip_prefix("*** Add File: ")).or(l.strip_prefix("*** Delete File: ")))
            });
            let step = match (command, patched) {
                (Some(c), _) => line("run", format!("  Bash {c}")),
                (None, Some(f)) => line("dim", format!("  Edit {f}")),
                _ => line("dim", format!("  {} {}", p["name"].as_str().unwrap_or("tool"), tool_detail(&args))),
            };
            (vec![step], Some(AgentStatus::Running), None)
        }
        ("event_msg", "task_started" | "turn_started") => (Vec::new(), Some(AgentStatus::Running), None),
        ("event_msg", "task_complete" | "turn_complete") => {
            let err = p["error"]["message"].as_str().map(|m| line("err", format!("✕ {}", tool_error_line(m))));
            (err.into_iter().collect(), Some(AgentStatus::Waiting), None)
        }
        ("event_msg", "turn_aborted") => (vec![line("dim", "  ■ Interrupted".into())], Some(AgentStatus::Waiting), None),
        _ => (Vec::new(), None, None),
    }
}

/// Antigravity's conversation in `t`'s folder: the newest of its databases written since the session's MCP server started
/// that names the folder, as a `file://` URI after its length (protobuf), so a folder's name is not taken for a longer one's.
// shortcut: the URI as Linux and macOS paths give it; Windows paths would need `file:///C:/…`, convert if that shows up.
fn agy_conversation(t: &Terminal) -> Option<String> {
    let uri = format!("file://{}", t.launched);
    let mut needle = Vec::new();
    let mut n = uri.len();
    while n >= 0x80 {
        needle.push(n as u8 | 0x80);
        n >>= 7;
    }
    needle.push(n as u8);
    needle.extend(uri.as_bytes());
    let since = std::time::UNIX_EPOCH + std::time::Duration::from_millis(t.since.max(0) as u64);
    let files = |db: &Path| [db.to_path_buf(), db.with_extension("db-wal")];
    std::fs::read_dir(t.dir.join("conversations"))
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|f| f.extension().is_some_and(|x| x == "db"))
        .filter_map(|f| Some((files(&f).iter().filter_map(|x| x.metadata().ok()?.modified().ok()).max()?, f)))
        .filter(|(m, f)| *m >= since && files(f).iter().any(|x| std::fs::read(x).is_ok_and(|b| b.windows(needle.len()).any(|w| w == needle))))
        .max_by_key(|(m, _)| *m)
        .and_then(|(_, f)| Some(f.file_stem()?.to_string_lossy().into_owned()))
}

impl AgentManager {
    /// Says terminal session `id` is still open. False when it is not followed here: `attach_terminal` takes it in then.
    pub fn terminal_beat(&self, id: &str) -> bool {
        let mut g = self.inner.lock().unwrap();
        // Cleared while it runs: it stays out of the list.
        if g.removed.contains(id) {
            return true;
        }
        match g.terminals.get_mut(id) {
            Some(t) => {
                t.0 = chrono::Utc::now().timestamp_millis();
                true
            }
            None => false,
        }
    }

    /// Follows CLI session `id`, which you run in a terminal in `t.cwd`, in the files its CLI writes (`terminal_file`),
    /// until its MCP server stops saying it is open (`terminal_beat`, `detach_terminal`). It shows as an agent from its
    /// first prompt on. Taken in again (after a restart of the app), its log is read again. Needs a tokio runtime.
    pub fn attach_terminal(&self, id: &str, t: Terminal) {
        let run = {
            let mut g = self.inner.lock().unwrap();
            if g.removed.contains(id) || g.terminals.contains_key(id) {
                return;
            }
            g.runs += 1;
            let run = g.runs;
            g.terminals.insert(id.into(), (chrono::Utc::now().timestamp_millis(), run));
            if let Some(s) = g.sessions.get_mut(id) {
                s.lines.clear();
                s.status = AgentStatus::Running;
                s.branch.clone_from(&t.branch);
            }
            run
        };
        let (me, id) = (self.clone(), id.to_string());
        tokio::spawn(async move { me.follow_terminal(&id, run, &t).await });
    }

    /// Its CLI quit: terminal session `id` is done.
    pub fn detach_terminal(&self, id: &str) {
        self.inner.lock().unwrap().terminals.remove(id);
    }

    /// Reads terminal session `id`'s file once a second while task `run` follows it.
    async fn follow_terminal(&self, id: &str, run: u64, t: &Terminal) {
        let (mut file, mut read) = (None, 0);
        loop {
            let beat = match self.inner.lock().unwrap().terminals.get(id) {
                // A newer attach follows it.
                Some(&(_, r)) if r != run => return,
                t => t.map(|t| t.0),
            };
            if file.is_none() {
                file = terminal_file(t, id);
            }
            if let Some(f) = &file {
                read += self.terminal_read(id, t, f, read);
            }
            if t.cli == "agy" {
                self.agy_activity(id, t);
            }
            let gone = self.inner.lock().unwrap().removed.contains(id);
            if gone || beat.is_none_or(|b| chrono::Utc::now().timestamp_millis() - b > TERMINAL_QUIET_MS) {
                self.inner.lock().unwrap().terminals.remove(id);
                if !gone && self.get(id).is_ok() {
                    self.push(id, LogLine::new("dim", "  ■ Closed in the terminal"));
                    self.set_status(id, AgentStatus::Done);
                }
                return;
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    }

    /// Adds what `file` got past byte `from` to terminal session `id`, which starts with the first lines it adds: all at
    /// once with one status event then, else line by line as Gitnetix's own runs log. The bytes it read: whole lines only.
    fn terminal_read(&self, id: &str, t: &Terminal, file: &Path, from: u64) -> u64 {
        use std::io::{Read, Seek};
        let mut buf = Vec::new();
        let read = std::fs::File::open(file).and_then(|mut f| {
            f.seek(std::io::SeekFrom::Start(from))?;
            f.read_to_end(&mut buf)
        });
        let Some(end) = read.ok().and_then(|_| buf.iter().rposition(|&b| b == b'\n')) else { return 0 };
        let (mut lines, mut status, mut resume) = (Vec::new(), None, None);
        for raw in buf[..end].split(|&b| b == b'\n') {
            let Ok(v) = serde_json::from_slice::<Value>(raw) else { continue };
            let (l, s, r) = terminal_entry(t, &v);
            lines.extend(l);
            status = s.or(status);
            resume = r.or(resume);
        }
        let (was, quiet) = {
            let mut g = self.inner.lock().unwrap();
            let fresh = !g.sessions.contains_key(id);
            if g.removed.contains(id) || (fresh && lines.is_empty()) {
                return end as u64 + 1;
            }
            let s = g.sessions.entry(id.into()).or_insert_with(|| AgentSession {
                id: id.into(),
                project_id: t.project_id.clone(),
                branch: t.branch.clone(),
                cwd: t.cwd.clone(),
                worktree: t.worktree,
                status: AgentStatus::Running,
                request: TERMINAL_REQUEST.into(),
                agent_label: format!("{} (terminal)", terminal_label(&t.cli)),
                lines: Vec::new(),
                started_at: now(),
                updated_at: now(),
                resume_id: Some(id.into()),
                ai: None,
                queued: Vec::new(),
                pid: None,
                last_prompt: None,
                limit: None,
                asks: Vec::new(),
                tasks: Vec::new(),
                study: None,
                sign_ins: Vec::new(),
                cache: None,
                terminal: Some(t.cli.clone()),
                rebase_onto: None,
            });
            if resume.is_some() {
                s.resume_id = resume;
            }
            // Named after its first prompt, as Gitnetix's agents are after their task.
            if s.request == TERMINAL_REQUEST {
                if let Some(p) = lines.iter().find(|l| l.kind == "cmd" && !l.text.starts_with("› /")) {
                    s.request = p.text.trim_start_matches("› ").into();
                }
            }
            let quiet = fresh || from == 0;
            if quiet {
                s.lines = std::mem::take(&mut lines);
                let cut = s.lines.len().saturating_sub(MAX_LINES);
                s.lines.drain(..cut);
                s.updated_at = now();
            }
            (s.status, quiet)
        };
        for l in lines {
            self.push(id, l);
        }
        match status.filter(|s| *s != was) {
            Some(s) => self.set_status(id, s),
            None if quiet => {
                let _ = self.events.send(Event::AgentStatus { session_id: id.into(), status: was });
                self.persist();
            }
            None => {}
        }
        end as u64 + 1
    }

    /// Antigravity keeps its replies in a database of its own: its terminal session works while that database is
    /// written, and waits for you once it has been still for 3 s, 5 s after your last prompt.
    fn agy_activity(&self, id: &str, t: &Terminal) {
        let (conv, status, asked) = {
            let g = self.inner.lock().unwrap();
            let Some(s) = g.sessions.get(id) else { return };
            (s.resume_id.clone().filter(|c| c != id), s.status, s.lines.iter().rev().find(|l| l.kind == "cmd").and_then(|l| l.at))
        };
        let Some(asked) = asked else { return };
        // A new conversation's prompts don't name it: its database does.
        let conv = conv.or_else(|| {
            let c = agy_conversation(t)?;
            if let Some(s) = self.inner.lock().unwrap().sessions.get_mut(id) {
                s.resume_id = Some(c.clone());
            }
            Some(c)
        });
        let db = t.dir.join("conversations").join(format!("{}.db", conv.unwrap_or_default()));
        let written = [db.with_extension("db"), db.with_extension("db-wal")].iter().filter_map(|f| f.metadata().ok()?.modified().ok()).max();
        let still = written.is_none_or(|w| w.elapsed().is_ok_and(|e| e.as_secs() >= 3));
        let now = if still && chrono::Utc::now().timestamp_millis() - asked >= 5_000 { AgentStatus::Waiting } else { AgentStatus::Running };
        if now != status {
            if now == AgentStatus::Waiting {
                self.push(id, LogLine::new("dim", "  Answered in the terminal"));
            }
            self.set_status(id, now);
        }
    }
}

/// Whether a run can be killed now, `since` the kill was asked for. Claude Code renews its own sign-in and each MCP
/// server's under a lock in its config dir: killed meanwhile, even by SIGTERM, it loses the new tokens (the old ones are
/// spent) and the next run asks you to sign in again. So a kill waits while a lock is held, 10 s at most.
fn sign_in_saved(since: std::time::Instant) -> bool {
    let dir = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()).map(PathBuf::from).or_else(|| dirs::home_dir().map(|h| h.join(".claude")));
    since.elapsed() > std::time::Duration::from_secs(10) || !dir.is_some_and(|d| renewing_in(&d))
}

/// Whether Claude Code renews a sign-in in `dir`: a `.oauth_refresh.lock` or `mcp-refresh-<server>.lock.lock` it touched in
/// the last 10 s (it does every 5 s while it holds one; one a killed CLI left goes still).
fn renewing_in(dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else { return false };
    entries.flatten().any(|e| {
        let name = e.file_name().to_string_lossy().into_owned();
        let touched = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
        name.contains("refresh") && name.ends_with(".lock") && touched.is_some_and(|a| a < std::time::Duration::from_secs(10))
    })
}

/// Sends `sig` to a run's process group. The CLI runs each tool call as a child, which signalling the CLI alone
/// leaves going. `spawn` makes every run a group leader, so `-pid` reaches the CLI and all it started, nothing else.
#[cfg(unix)]
fn signal_group(pid: u32, sig: i32) {
    // Pid 0 would signal the app's own group.
    if pid == 0 {
        return;
    }
    // SAFETY: kill() is a single syscall. A run started by an older build leads no group of its own, so fall back to the CLI.
    unsafe {
        if libc::kill(-(pid as i32), sig) != 0 {
            libc::kill(pid as i32, sig);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn killing_a_run_reaches_what_the_cli_started() {
        use std::io::BufRead;
        use std::os::unix::process::CommandExt;
        // A shell that starts a background sleep, as the CLI starts a build: killing only the shell leaves the sleep.
        let mut sh = std::process::Command::new("sh");
        sh.args(["-c", "sleep 60 & echo $!; wait"]).stdout(Stdio::piped()).process_group(0);
        let mut child = sh.spawn().unwrap();
        let mut line = String::new();
        std::io::BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
        let sleeper: u32 = line.trim().parse().unwrap();
        signal_group(child.id(), libc::SIGKILL);
        child.wait().unwrap();
        // Gone, or a zombie its new parent has not reaped yet.
        let gone = || {
            let ps = std::process::Command::new("ps").args(["-o", "stat=", "-p", &sleeper.to_string()]).output().unwrap();
            let stat = String::from_utf8_lossy(&ps.stdout).trim().to_string();
            stat.is_empty() || stat.starts_with('Z')
        };
        for _ in 0..50 {
            if gone() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        unsafe { libc::kill(sleeper as i32, libc::SIGKILL) };
        panic!("the process the shell started kept running");
    }

    #[test]
    fn a_kill_waits_only_for_a_live_sign_in_renewal() {
        let dir = tempfile::tempdir().unwrap();
        let touch = |name: &str, age: u64| {
            let f = std::fs::File::create(dir.path().join(name)).unwrap();
            f.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(age)).unwrap();
        };
        // Files Claude Code keeps that are no lock being held.
        touch(".oauth_refresh.lock.owner", 0);
        touch("history.lock", 0);
        assert!(!renewing_in(dir.path()));
        // Left by a CLI killed a minute ago.
        touch("mcp-refresh-plugin_stripe_stripe_b6f5a41b.lock.lock", 60);
        assert!(!renewing_in(dir.path()));
        touch(".oauth_refresh.lock", 1);
        assert!(renewing_in(dir.path()));
    }

    fn cli(provider: &str) -> Resolved {
        Resolved { provider: provider.into(), method: ConnectMethod::Cli, model: String::new(), effort: String::new(), base_url: None, permission: String::new(), ultracode: false }
    }

    /// Session `id`'s run ends by itself: the run here gets run number 0 (spawn counts from 1), then its task ends it.
    fn ended(m: &AgentManager, id: &str, failed: bool, r: &Resolved) {
        m.inner.lock().unwrap().kills.insert(id.into(), (0, oneshot::channel().0));
        m.end_run(id, 0, failed, None, r);
    }

    #[test]
    fn failed_command_shows_its_error_and_exit_code() {
        let msg = "Exit code 1\ncat: illegal option -- A\nusage: cat [-belnstuv] [file ...]";
        assert_eq!(tool_error_line(msg), "cat: illegal option -- A (exit 1)");
        // No output: the code is all there is.
        assert_eq!(tool_error_line("Exit code 2\n"), "Exit code 2");
        // Other tool errors keep their first line.
        assert_eq!(tool_error_line("File does not exist.\nmore"), "File does not exist.");
    }

    #[test]
    fn switching_provider_drops_the_claude_conversation() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(8).0, dir.path());
        let s = AgentSession {
            id: "a".into(), project_id: "p".into(), branch: "b".into(), cwd: ".".into(), worktree: false,
            status: AgentStatus::Waiting, request: "r".into(), agent_label: String::new(), lines: vec![],
started_at: now(), updated_at: now(), resume_id: Some("rid".into()), ai: Some(cli("claude")), queued: vec![], pid: None, last_prompt: None, limit: None, asks: vec![], tasks: vec![], study: None, sign_ins: vec![], cache: None, terminal: None, rebase_onto: None,
        };
        m.inner.lock().unwrap().sessions.insert("a".into(), s);

        // Same provider: only the model changes, the conversation is kept.
        let mut r = cli("claude");
        r.model = "opus".into();
        assert_eq!(m.set_ai("a", r).unwrap().resume_id.as_deref(), Some("rid"));

        let s = m.set_ai("a", cli("gemini")).unwrap();
        assert_eq!(s.resume_id, None);
        assert!(s.lines.last().unwrap().text.contains("Switched to"));

        // Not while a turn runs: it would store a resume id after the switch.
        m.inner.lock().unwrap().sessions.get_mut("a").unwrap().status = AgentStatus::Running;
        assert!(m.set_ai("a", cli("claude")).is_err());
    }

    #[test]
    fn only_running_claude_sessions_resume_after_quit() {
        let dir = tempfile::tempdir().unwrap();
        let s = |id: &str, status, rid: Option<&str>, provider| AgentSession {
            id: id.into(), project_id: "p".into(), branch: "b".into(), cwd: "/gone".into(), worktree: false,
            status, request: "r".into(), agent_label: String::new(), lines: vec![],
started_at: now(), updated_at: now(), resume_id: rid.map(Into::into), ai: Some(cli(provider)), queued: vec!["q".into()], pid: None, last_prompt: None, limit: None, asks: vec![], tasks: vec![], study: None, sign_ins: vec![], cache: None, terminal: None, rebase_onto: None,
        };
        let saved = vec![
            s("run", AgentStatus::Running, Some("rid"), "claude"),
            s("norid", AgentStatus::Running, None, "claude"),
            s("paused", AgentStatus::Paused, Some("rid"), "claude"),
            s("gemini", AgentStatus::Running, Some("rid"), "gemini"),
            s("done", AgentStatus::Waiting, Some("rid"), "claude"),
        ];
        std::fs::write(dir.path().join("agents.json"), serde_json::to_string(&saved).unwrap()).unwrap();

        let m = AgentManager::new(broadcast::channel(8).0, dir.path());
        assert_eq!(m.inner.lock().unwrap().interrupted, vec!["run".to_string()]);
        assert!(saved.iter().take(4).all(|x| m.get(&x.id).unwrap().status == AgentStatus::Stopped));
        // What was queued goes out when the resumed run ends; the others never end.
        assert!(saved.iter().all(|x| m.get(&x.id).unwrap().queued.is_empty() == (x.id != "run")));

        // Its checkout is gone, so it stays stopped instead of spawning.
        m.resume_interrupted();
        assert!(m.inner.lock().unwrap().interrupted.is_empty());
        assert_eq!(m.get("run").unwrap().status, AgentStatus::Stopped);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_run_another_instance_still_works_on_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        // This test's own process stands in for the other instance's agent, working in its checkout.
        let cwd = std::env::current_dir().unwrap().to_string_lossy().to_string();
        let s = |id: &str, pid| AgentSession {
            id: id.into(), project_id: "p".into(), branch: "b".into(), cwd: cwd.clone(), worktree: false,
            status: AgentStatus::Running, request: "r".into(), agent_label: String::new(), lines: vec![],
started_at: now(), updated_at: now(), resume_id: Some("rid".into()), ai: Some(cli("claude")), queued: vec!["q".into()], pid: Some(pid), last_prompt: None, limit: None, asks: vec![], tasks: vec![], study: None, sign_ins: vec![], cache: None, terminal: None, rebase_onto: None,
        };
        let saved = vec![s("live", std::process::id()), s("killed", u32::MAX)];
        std::fs::write(dir.path().join("agents.json"), serde_json::to_string(&saved).unwrap()).unwrap();

        let m = AgentManager::new(broadcast::channel(8).0, dir.path());
        assert_eq!(m.inner.lock().unwrap().interrupted, vec!["killed".to_string()]);
        let live = m.get("live").unwrap();
        assert_eq!((live.status, live.queued.len(), live.pid), (AgentStatus::Running, 1, None));
        assert_eq!(m.get("killed").unwrap().status, AgentStatus::Stopped);
    }

    #[test]
    fn messages_sent_while_working_go_out_when_the_run_ends() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        // No such CLI: the follow-up fails to start instead of running anything.
        let r = cli("none");
        let s = AgentSession {
            id: "a".into(), project_id: "p".into(), branch: "b".into(), cwd: ".".into(), worktree: false,
            status: AgentStatus::Running, request: "r".into(), agent_label: String::new(), lines: vec![],
started_at: now(), updated_at: now(), resume_id: Some("rid".into()), ai: Some(r.clone()), queued: vec![], pid: None, last_prompt: None, limit: None, asks: vec![], tasks: vec![], study: None, sign_ins: vec![], cache: None, terminal: None, rebase_onto: None,
        };
        m.inner.lock().unwrap().sessions.insert("a".into(), s);
        let running = || m.inner.lock().unwrap().sessions.get_mut("a").unwrap().status = AgentStatus::Running;

        m.message("a", "also the tests", &r).unwrap();
        m.message("a", "and the docs", &r).unwrap();
        let s = m.get("a").unwrap();
        assert_eq!(s.queued, ["also the tests", "and the docs"]);
        assert!(s.lines.is_empty());

        // They go out together, without waiting for you in between.
        ended(&m, "a", false, &r);
        let s = m.get("a").unwrap();
        assert!(s.queued.is_empty());
        let said: Vec<&str> = s.lines.iter().filter(|l| l.kind == "cmd").map(|l| l.text.as_str()).collect();
        assert_eq!(said, ["› also the tests", "› and the docs"]);
        assert!(!s.lines.iter().any(|l| l.kind == "wait"));

        running();
        ended(&m, "a", false, &r);
        assert_eq!(m.get("a").unwrap().status, AgentStatus::Waiting);

        // Stopping drops what was queued.
        running();
        m.message("a", "never mind", &r).unwrap();
        m.stop("a").unwrap();
        assert!(m.get("a").unwrap().queued.is_empty());
    }

    #[test]
    fn shutdown_keeps_runs_resumable() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(8).0, dir.path());
        let s = AgentSession {
            id: "a".into(), project_id: "p".into(), branch: "b".into(), cwd: ".".into(), worktree: false,
            status: AgentStatus::Running, request: "r".into(), agent_label: String::new(), lines: vec![],
started_at: now(), updated_at: now(), resume_id: Some("rid".into()), ai: Some(cli("claude")), queued: vec![], pid: None, last_prompt: None, limit: None, asks: vec![], tasks: vec![], study: None, sign_ins: vec![], cache: None, terminal: None, rebase_onto: None,
        };
        // No such CLI for "q": a follow-up started by mistake fails instead of running anything.
        let q = AgentSession { id: "q".into(), ai: Some(cli("none")), queued: vec!["later".into()], ..s.clone() };
        m.inner.lock().unwrap().sessions.insert("a".into(), s);
        m.inner.lock().unwrap().sessions.insert("q".into(), q);
        m.shutdown();
        // Its killed process ending the run after: not saved, so the next launch resumes it.
        m.set_status("a", AgentStatus::Failed);
        let next = AgentManager::new(broadcast::channel(8).0, dir.path());
        assert_eq!(next.inner.lock().unwrap().interrupted, vec!["a".to_string()]);
        // A killed run with messages queued starts nothing on quit; they stay for the resumed run.
        ended(&m, "q", true, &cli("none"));
        let q = m.get("q").unwrap();
        assert_eq!(q.queued, ["later"]);
        assert!(!q.lines.iter().any(|l| l.kind == "cmd"));
    }

    /// A Claude Code session `id` that works now.
    fn running(m: &AgentManager, id: &str) {
        let s = AgentSession {
            id: id.into(), project_id: "p".into(), branch: "b".into(), cwd: ".".into(), worktree: false,
            status: AgentStatus::Running, request: "r".into(), agent_label: String::new(), lines: vec![],
started_at: now(), updated_at: now(), resume_id: Some("rid".into()), ai: Some(cli("claude")), queued: vec![], pid: None, last_prompt: None, limit: None, asks: vec![], tasks: vec![], study: None, sign_ins: vec![], cache: None, terminal: None, rebase_onto: None,
        };
        m.inner.lock().unwrap().sessions.insert(id.into(), s);
    }

    // Usage shapes from Claude Code 2.1.332's stream-json.
    #[test]
    fn the_prompt_cache_follows_the_agents_own_requests() {
        let dir = tempfile::tempdir().unwrap();
        let (tx, _rx) = broadcast::channel(64);
        let m = AgentManager::new(tx, dir.path());
        running(&m, "a");
        let cache = |m: &AgentManager| m.get("a").unwrap().cache.unwrap();
        m.handle_stream_json("a", r#"{"type":"assistant","message":{"content":[],"usage":{"input_tokens":2,"cache_creation_input_tokens":34066,"cache_read_input_tokens":13921,"cache_creation":{"ephemeral_1h_input_tokens":34066,"ephemeral_5m_input_tokens":0}}}}"#);
        let first = cache(&m);
        assert_eq!((first.tokens, first.ttl), (47989, 3_600_000));
        assert!(first.at > 0);
        // A read alone keeps the lifetime; a subagent's request and an event without usage leave it.
        m.handle_stream_json("a", r#"{"type":"assistant","message":{"content":[],"usage":{"input_tokens":3,"cache_creation_input_tokens":0,"cache_read_input_tokens":50000,"cache_creation":{"ephemeral_1h_input_tokens":0,"ephemeral_5m_input_tokens":0}}}}"#);
        assert_eq!((cache(&m).tokens, cache(&m).ttl), (50003, 3_600_000));
        m.handle_stream_json("a", r#"{"type":"assistant","parent_tool_use_id":"t1","message":{"content":[],"usage":{"input_tokens":9,"cache_creation_input_tokens":900,"cache_read_input_tokens":0}}}"#);
        m.handle_stream_json("a", r#"{"type":"assistant","message":{"content":[]}}"#);
        assert_eq!(cache(&m).tokens, 50003);
        m.handle_stream_json("a", r#"{"type":"assistant","message":{"content":[],"usage":{"input_tokens":1,"cache_creation_input_tokens":10,"cache_read_input_tokens":50003,"cache_creation":{"ephemeral_5m_input_tokens":10}}}}"#);
        assert_eq!(cache(&m).ttl, 300_000);
        // Another model starts cold.
        m.inner.lock().unwrap().sessions.get_mut("a").unwrap().status = AgentStatus::Done;
        let r = Resolved { model: "haiku".into(), ..cli("claude") };
        assert_eq!(m.set_ai("a", r).unwrap().cache.unwrap().at, 0);
    }

    // Event shapes from Claude Code 2.1.325's stream-json (`-p --verbose`).
    #[test]
    fn background_work_shows_while_it_runs_and_says_how_it_ended() {
        let dir = tempfile::tempdir().unwrap();
        let (tx, mut rx) = broadcast::channel(64);
        let m = AgentManager::new(tx, dir.path());
        running(&m, "a");
        let tasks = |m: &AgentManager| m.get("a").unwrap().tasks;
        m.handle_stream_json("a", r#"{"type":"system","subtype":"init","session_id":"rid"}"#);
        m.handle_stream_json("a", r#"{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"w1","task_type":"local_workflow","description":"Review"},{"task_id":"a1","task_type":"local_agent","subagent_type":"general-purpose","description":"Check docs"}]}"#);
        let t = tasks(&m);
        assert_eq!(t.iter().map(|t| (t.id.as_str(), t.kind.as_str())).collect::<Vec<_>>(), [("w1", "workflow"), ("a1", "agent")]);

        // A workflow's progress only sends the agents that changed: its counts add them up.
        m.handle_stream_json("a", r#"{"type":"system","subtype":"task_progress","task_id":"w1","description":"Find bugs in git.rs","workflow_progress":[{"type":"workflow_agent","index":1,"state":"start"},{"type":"workflow_agent","index":2,"state":"start"}]}"#);
        // The UI got the list at once; progress within the same second waits.
        let sent = |rx: &mut broadcast::Receiver<Event>| std::iter::from_fn(|| rx.try_recv().ok()).filter(|e| matches!(e, Event::AgentTasks { .. })).count();
        assert_eq!(sent(&mut rx), 1);
        m.inner.lock().unwrap().tasks_sent.insert("a".into(), 0);
        m.handle_stream_json("a", r#"{"type":"system","subtype":"task_progress","task_id":"w1","description":"Find bugs in git.rs","workflow_progress":[{"type":"workflow_phase","index":1},{"type":"workflow_agent","index":1,"state":"done"}]}"#);
        assert_eq!(sent(&mut rx), 1);
        let w = tasks(&m).into_iter().find(|t| t.id == "w1").unwrap();
        assert_eq!((w.agents, w.doing.as_str()), (Some([1, 2]), "Find bugs in git.rs"));

        // Ended: said in the log, gone from the list. A sub agent that failed says so.
        m.handle_stream_json("a", r#"{"type":"system","subtype":"task_notification","task_id":"w1","status":"completed","summary":"done"}"#);
        m.handle_stream_json("a", r#"{"type":"system","subtype":"task_notification","task_id":"a1","status":"failed","summary":"x"}"#);
        m.handle_stream_json("a", r#"{"type":"system","subtype":"background_tasks_changed","tasks":[]}"#);
        assert!(tasks(&m).is_empty());
        let lines: Vec<(String, String)> = m.get("a").unwrap().lines.into_iter().map(|l| (l.kind, l.text)).collect();
        assert_eq!(lines, [("task".into(), "✓ Workflow done · Review · 2 agents".into()), ("task".into(), "✕ Subagent failed · Check docs".into())]);

        // The run's end takes what is left with it.
        m.handle_stream_json("a", r#"{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"b1","task_type":"local_bash","description":"pnpm dev"}]}"#);
        ended(&m, "a", false, &cli("none"));
        assert!(tasks(&m).is_empty());
    }

    // Shapes from Claude Code 2.1.332: `stop_task` answers with the task `stopped`, an empty list, and no turn after it.
    #[test]
    fn a_stopped_background_task_ends_a_run_whose_turn_is_over() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        running(&m, "a");
        let (tx, mut rx) = mpsc::unbounded_channel();
        m.inner.lock().unwrap().answers.insert("a".into(), (1, tx));
        let open = |m: &AgentManager| m.inner.lock().unwrap().answers.contains_key("a");
        let tasks = |ids: &[&str]| {
            let list: Vec<Value> = ids.iter().map(|i| json!({ "task_id": i, "task_type": "local_bash", "description": i })).collect();
            json!({ "type": "system", "subtype": "background_tasks_changed", "tasks": list }).to_string()
        };
        let ended = |tid: &str, status: &str| json!({ "type": "system", "subtype": "task_notification", "task_id": tid, "status": status }).to_string();
        let result = r#"{"type":"result","subtype":"success","is_error":false,"num_turns":1,"result":"ok"}"#;
        let reply = r#"{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"text","text":"On it."}]}}"#;

        m.handle_stream_json("a", &tasks(&["b1", "b2"]));
        assert!(m.stop_task("a", "zz").is_err(), "not one of its tasks");
        m.stop_task("a", "b1").unwrap();
        let sent: Value = serde_json::from_str(&rx.try_recv().unwrap()).unwrap();
        assert_eq!((sent["type"].as_str(), &sent["request"]), (Some("control_request"), &json!({ "subtype": "stop_task", "task_id": "b1" })));
        // Mid-turn: the agent goes on.
        m.handle_stream_json("a", &ended("b1", "stopped"));
        m.handle_stream_json("a", &tasks(&["b2"]));
        assert!(open(&m));
        // Its turn over, b2 ends by itself: the CLI runs a turn about it, which may ask, so stdin stays open.
        m.handle_stream_json("a", result);
        m.handle_stream_json("a", &ended("b2", "completed"));
        m.handle_stream_json("a", &tasks(&[]));
        assert!(open(&m), "a turn follows");
        // That turn leaves b3 going; stopped by hand after it, no turn follows: stdin closes, so the run ends.
        m.handle_stream_json("a", reply);
        m.handle_stream_json("a", &tasks(&["b3"]));
        m.handle_stream_json("a", result);
        m.stop_task("a", "b3").unwrap();
        m.handle_stream_json("a", &ended("b3", "stopped"));
        m.handle_stream_json("a", &tasks(&[]));
        assert!(!open(&m));
        assert!(m.stop_task("a", "b3").is_err(), "ended already");
    }

    #[test]
    fn a_sub_agents_words_are_steps_not_replies() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(8).0, dir.path());
        running(&m, "a");
        m.handle_stream_json("a", r#"{"type":"assistant","parent_tool_use_id":"toolu_1","message":{"content":[{"type":"text","text":"\nLooking at git.rs now.\nMore."},{"type":"tool_use","name":"Read","input":{"file_path":"git.rs"}}]}}"#);
        m.handle_stream_json("a", r#"{"type":"user","parent_tool_use_id":"toolu_1","message":{"content":[{"type":"tool_result","is_error":true,"content":"File does not exist."}]}}"#);
        m.handle_stream_json("a", r#"{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"text","text":"Launched."}]}}"#);
        let lines: Vec<(String, String)> = m.get("a").unwrap().lines.into_iter().map(|l| (l.kind, l.text)).collect();
        assert_eq!(
            lines,
            [
                ("dim".into(), "  Subagent Looking at git.rs now.".into()),
                ("dim".into(), "  Read git.rs".into()),
                ("dim".into(), "  Subagent ✕ File does not exist.".into()),
                ("ai".into(), "✦ Launched.".into()),
            ]
        );
    }

    // Shapes from Claude Code 2.1.332 (`-p --verbose`): a subagent's messages and asks carry its `agent_id`, its task id.
    #[test]
    fn a_subagents_work_shows_under_it() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        running(&m, "a");
        let feed = |l: &str| assert_eq!(m.handle_stream_json("a", l), None);
        // One in a worktree of its own, in the background.
        feed(r#"{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"tool_use","id":"tu1","name":"Agent","input":{"description":"Add note","prompt":"Write note.txt","isolation":"worktree","run_in_background":true}}]}}"#);
        feed(r#"{"type":"system","subtype":"task_started","task_id":"s1","tool_use_id":"tu1","description":"Add note","subagent_type":"general-purpose","task_type":"local_agent","is_backgrounded":true,"prompt":"Write note.txt"}"#);
        feed(r#"{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"s1","task_type":"local_agent","subagent_type":"general-purpose","description":"Add note"}]}"#);
        feed(r#"{"type":"assistant","parent_tool_use_id":"tu1","agent_id":"s1","message":{"content":[{"type":"tool_use","id":"x1","name":"Bash","input":{"command":"echo hi > note.txt"}}]}}"#);
        feed(r#"{"type":"control_request","request_id":"r1","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"echo hi > note.txt"},"agent_id":"s1"}}"#);
        feed(r#"{"type":"user","parent_tool_use_id":"tu1","agent_id":"s1","message":{"content":[{"type":"tool_result","is_error":true,"content":"Exit code 1"}]}}"#);
        feed(r#"{"type":"assistant","parent_tool_use_id":"tu1","agent_id":"s1","message":{"content":[{"type":"text","text":"Wrote it.\n\nDone."}]}}"#);
        // Started again once its own background work ended: still one subagent.
        feed(r#"{"type":"system","subtype":"task_started","task_id":"s1","tool_use_id":"tu1","description":"Add note","task_type":"local_agent","is_backgrounded":true}"#);
        feed(r#"{"type":"system","subtype":"task_notification","task_id":"s1","status":"completed","summary":"Wrote it.\n\nDone."}"#);
        // One the agent waits for: its last words come only in its notification.
        feed(r#"{"type":"system","subtype":"task_started","task_id":"s2","tool_use_id":"tu2","description":"List repo","subagent_type":"Explore","task_type":"local_agent","is_backgrounded":false,"prompt":"Run ls"}"#);
        feed(r#"{"type":"system","subtype":"task_notification","task_id":"s2","status":"failed","summary":"No ls here."}"#);
        // Stopped: no report.
        feed(r#"{"type":"system","subtype":"task_started","task_id":"s3","tool_use_id":"tu4","description":"Lint","task_type":"local_agent","is_backgrounded":false}"#);
        feed(r#"{"type":"system","subtype":"task_notification","task_id":"s3","status":"stopped","summary":"Stopped"}"#);
        // A command is no subagent.
        feed(r#"{"type":"system","subtype":"task_started","task_id":"b1","tool_use_id":"tu3","description":"Build","task_type":"local_bash","is_backgrounded":true}"#);

        let s = m.get("a").unwrap();
        assert_eq!(s.asks[0].agent.as_deref(), Some("s1"));
        let info = |i: usize| serde_json::from_str::<Value>(&s.lines[i].text).unwrap();
        assert_eq!((info(1)["description"].as_str(), info(1)["prompt"].as_str(), info(1)["worktree"].as_bool(), info(1)["background"].as_bool()), (Some("Add note"), Some("Write note.txt"), Some(true), Some(true)));
        assert_eq!((info(6)["description"].as_str(), info(6)["worktree"].as_bool(), info(6)["background"].as_bool()), (Some("List repo"), Some(false), Some(false)));
        let shown: Vec<(&str, Option<&str>, &str)> = s.lines.iter().map(|l| (l.kind.as_str(), l.agent.as_deref(), if l.kind == "agent" { "" } else { l.text.as_str() })).collect();
        assert_eq!(
            shown,
            [
                ("dim", None, "  Agent "),
                ("agent", Some("s1"), ""),
                ("run", Some("s1"), "  Bash echo hi > note.txt"),
                ("err", Some("s1"), "✕ Exit code 1"),
                ("ai", Some("s1"), "✦ Wrote it.\n\nDone."),
                ("task", Some("s1"), "✓ Subagent done · Add note"),
                ("agent", Some("s2"), ""),
                ("ai", Some("s2"), "✦ No ls here."),
                ("task", Some("s2"), "✕ Subagent failed · List repo"),
                ("agent", Some("s3"), ""),
                ("task", Some("s3"), "Subagent stopped · Lint"),
            ]
        );
    }

    // Shapes from Claude Code 2.1.332: a background Bash call's result names its task and the file its output goes to.
    #[test]
    fn a_background_commands_output_can_be_read() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        running(&m, "a");
        let out = dir.path().join("tasks/b1.output");
        std::fs::create_dir_all(out.parent().unwrap()).unwrap();
        std::fs::write(&out, "Compiling gitnetix\n").unwrap();
        let feed = |l: String| assert_eq!(m.handle_stream_json("a", &l), None);
        let result = |tu: &str, text: &str| json!({ "type": "user", "parent_tool_use_id": null, "message": { "content": [{ "type": "tool_result", "tool_use_id": tu, "content": text }] } }).to_string();
        let said = |task: &str| format!("Command running in background with ID: {task}. Output is being written to: {}. You will be notified when it completes.", out.parent().unwrap().join(format!("{task}.output")).display());
        feed(json!({ "type": "assistant", "parent_tool_use_id": null, "message": { "content": [{ "type": "tool_use", "id": "tu1", "name": "Bash", "input": { "command": "cargo build", "run_in_background": true } }] } }).to_string());
        feed(result("tu1", &said("b1")));
        // A foreground command printing the same: not a task.
        feed(json!({ "type": "assistant", "parent_tool_use_id": null, "message": { "content": [{ "type": "tool_use", "id": "tu2", "name": "Bash", "input": { "command": "cat notes" } }] } }).to_string());
        feed(result("tu2", &said("b2")));
        assert!(m.task_output("a", "b2").is_err());
        let o = m.task_output("a", "b1").unwrap();
        assert_eq!((o.command.as_str(), o.output.as_deref(), o.cut, o.status), ("cargo build", Some("Compiling gitnetix\n"), false, None));
        // Past 32 KB: its end, from a line start.
        std::fs::write(&out, format!("{}\nerror: linker failed\n", "x".repeat(40_000))).unwrap();
        feed(json!({ "type": "system", "subtype": "task_notification", "task_id": "b1", "status": "failed", "summary": "Background command \"Build\" failed (exit code 1)" }).to_string());
        let o = m.task_output("a", "b1").unwrap();
        assert_eq!((o.output.as_deref(), o.cut, o.status.as_deref(), o.summary.as_deref()), (Some("error: linker failed\n"), true, Some("failed"), Some("Background command \"Build\" failed (exit code 1)")));
        // A file not named after its task is not read.
        assert_eq!(bash_output("Command running in background with ID: b3. Output is being written to: /home/me/.ssh/id_rsa.output."), None);
    }

    #[test]
    fn you_can_reply_while_only_background_work_goes_on() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        running(&m, "a");
        let (tx, mut rx) = mpsc::unbounded_channel();
        m.inner.lock().unwrap().answers.insert("a".into(), (1, tx));
        let open = |m: &AgentManager| m.inner.lock().unwrap().answers.contains_key("a");
        let turn_ends = |m: &AgentManager| {
            assert_eq!(m.handle_stream_json("a", r#"{"type":"result","subtype":"success","is_error":false,"num_turns":1,"result":"ok"}"#), Some(true));
            m.turn_ended("a", 1);
        };
        let tasks = |ids: &[&str]| {
            let list: Vec<Value> = ids.iter().map(|i| json!({ "task_id": i, "task_type": "local_agent", "description": i })).collect();
            json!({ "type": "system", "subtype": "background_tasks_changed", "tasks": list }).to_string()
        };
        m.handle_stream_json("a", &tasks(&["s1"]));
        // Sent mid-turn: it waits for the turn to end, not for the work in the background.
        m.message("a", "first", &cli("claude")).unwrap();
        assert_eq!(m.get("a").unwrap().queued, ["first"]);
        assert!(rx.try_recv().is_err());
        turn_ends(&m);
        let p = sent(&mut rx);
        assert_eq!(p["type"], "user");
        assert!(p["message"]["content"].as_str().unwrap().starts_with(&format!("first\n\n{QUEUED_NOTE}")));
        let s = m.get("a").unwrap();
        assert!(s.queued.is_empty());
        assert_eq!(s.lines.last().map(|l| l.text.as_str()), Some("› first"));
        // Its answer asks you: your turn, while s1 works on.
        m.handle_stream_json("a", r#"{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"text","text":"A. Which one?\n1. Red\n2. Blue"}]}}"#);
        turn_ends(&m);
        assert_eq!(m.get("a").unwrap().lines.last().map(|l| l.kind.as_str()), Some("wait"));
        assert!(open(&m));
        // Your answer goes in at once.
        m.message("a", "2", &cli("claude")).unwrap();
        assert_eq!(sent(&mut rx)["message"]["content"], "2");
        let s = m.get("a").unwrap();
        assert!(s.queued.is_empty());
        assert_eq!(s.lines.last().map(|l| l.text.as_str()), Some("› 2"));
        // Mid-turn again: it waits. Stopping the last task by hand doesn't close stdin before that turn's result.
        m.message("a", "3", &cli("claude")).unwrap();
        assert_eq!(m.get("a").unwrap().queued, ["3"]);
        m.handle_stream_json("a", &tasks(&[]));
        assert!(open(&m));
        // Nothing left in the background: the result closes stdin, so the run ends, and its end sends the queue.
        turn_ends(&m);
        assert!(!open(&m));
        assert_eq!(m.get("a").unwrap().queued, ["3"]);
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn a_plain_clis_reply_keeps_its_blank_lines_inside_only() {
        let out = "\n\n## Plan\n\nFirst **step**.\n\n```sh\na\n\n\nb\n```\n\n";
        let mut blanks = None;
        let lines: Vec<String> = out.lines().filter_map(|l| plain_line(&mut blanks, l)).collect();
        // The UI joins a reply's lines with "\n" (agentLog.ts `blocks`).
        assert_eq!(lines.join("\n"), out.trim());
    }

    #[test]
    fn copilot_replies_keep_their_paragraphs_and_its_tools_are_steps() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(8).0, dir.path());
        running(&m, "a");
        let events = [
            r#"{"type":"session.start","data":{"sessionId":"s1"}}"#,
            r#"{"type":"assistant.message_delta","data":{"deltaContent":"Step"}}"#,
            r#"{"type":"assistant.message","data":{"content":"","toolRequests":[{"name":"view"}]}}"#,
            r#"{"type":"tool.execution_start","data":{"toolName":"view","arguments":{"path":"/r/notes.txt"}}}"#,
            r#"{"type":"tool.execution_complete","data":{"success":false,"error":{"message":"Path does not exist","code":"failure"}}}"#,
            r#"{"type":"tool.execution_start","data":{"toolName":"bash","arguments":{"command":"wc -l notes.txt","description":"Count"}}}"#,
            r#"{"type":"tool.execution_complete","data":{"success":true,"result":{"content":"2 notes.txt"}}}"#,
            r#"{"type":"tool.execution_start","data":{"toolName":"bash","arguments":{"command":"ls ..","description":"List"}}}"#,
            r#"{"type":"tool.execution_complete","data":{"success":false,"error":{"message":"Permission denied because no interactive user response was available.","code":"denied"}}}"#,
            r###"{"type":"assistant.message","data":{"content":"## What it does\n\nFirst **paragraph**.\n\nSecond one.\n\n- a\n- b\n"}}"###,
            r#"{"type":"session.error","data":{"errorType":"query","message":"Execution failed: Model \"x\" is not available."}}"#,
        ];
        for e in events {
            assert_eq!(m.handle_copilot_json("a", e), None);
        }
        // Its next run resumes that conversation.
        assert_eq!(m.get("a").unwrap().resume_id.as_deref(), Some("s1"));
        assert_eq!(m.handle_copilot_json("a", r#"{"type":"result","exitCode":0}"#), Some(true));
        assert_eq!(m.handle_copilot_json("a", r#"{"type":"result","exitCode":1}"#), Some(false));
        let lines: Vec<(String, String)> = m.get("a").unwrap().lines.into_iter().map(|l| (l.kind, l.text)).collect();
        assert_eq!(
            lines,
            [
                ("dim".into(), "  Read /r/notes.txt".into()),
                ("err".into(), "✕ Path does not exist".into()),
                ("run".into(), "  Bash wc -l notes.txt".into()),
                ("run".into(), "  Bash ls ..".into()),
                ("err".into(), format!("✕ {COPILOT_DENIED}")),
                ("ai".into(), "✦ ## What it does\n\nFirst **paragraph**.\n\nSecond one.\n\n- a\n- b".into()),
                ("err".into(), "✕ Execution failed: Model \"x\" is not available.".into()),
            ]
        );
    }

    #[test]
    fn a_run_says_it_finished_once_and_not_for_a_resume_report() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        running(&m, "a");
        // Resumed: the CLI says the workflow the last process ran is cut off, then sends an empty result for it.
        m.handle_stream_json("a", r#"{"type":"system","subtype":"task_notification","task_id":"w0","status":"stopped","summary":"Background workflow didn't finish before the previous session ended"}"#);
        m.handle_stream_json("a", r#"{"type":"system","subtype":"init","session_id":"rid"}"#);
        assert_eq!(m.handle_stream_json("a", r#"{"type":"result","subtype":"success","is_error":false,"num_turns":0,"total_cost_usd":32.96}"#), None);
        // Work left in the background: a result for the turn that started it, one for the turn its end brings.
        assert_eq!(m.handle_stream_json("a", r#"{"type":"result","subtype":"success","is_error":false,"num_turns":2,"total_cost_usd":33.5}"#), Some(true));
        assert_eq!(m.handle_stream_json("a", r#"{"type":"result","subtype":"success","is_error":false,"num_turns":1,"total_cost_usd":34.0}"#), Some(true));
        assert!(m.get("a").unwrap().lines.is_empty());
        ended(&m, "a", false, &cli("none"));
        let ok: Vec<String> = m.get("a").unwrap().lines.into_iter().filter(|l| l.kind == "ok").map(|l| l.text).collect();
        assert_eq!(ok, ["✓ Finished · 3 turns · $34.00"]);
    }

    #[test]
    fn a_quit_names_the_background_work_it_cut_off_in_the_resume() {
        let task = |id: &str, kind: &str, description: &str| SubTask { id: id.into(), kind: kind.into(), description: description.into(), at: 0, doing: String::new(), agents: None, rows: HashMap::new() };
        assert_eq!(resume_prompt(&[]), "Gitnetix quit while you were working. Continue the task where you left off.");
        let p = resume_prompt(&[task("w", "workflow", "Review"), task("a", "agent", "Docs"), task("b", "shell", "pnpm dev")]);
        assert!(p.contains(r#"workflow "Review", subagent "Docs". Start it again first"#) && !p.contains("pnpm"), "{p}");

        // Kept for the resume on a run it cuts off, dropped elsewhere.
        let dir = tempfile::tempdir().unwrap();
        let s = |id: &str, status| AgentSession {
            id: id.into(), project_id: "p".into(), branch: "b".into(), cwd: "/gone".into(), worktree: false,
            status, request: "r".into(), agent_label: String::new(), lines: vec![],
started_at: now(), updated_at: now(), resume_id: Some("rid".into()), ai: Some(cli("claude")), queued: vec![], pid: None, last_prompt: None, limit: None, asks: vec![], tasks: vec![task("w", "workflow", "Review")], study: None, sign_ins: vec![], cache: None, terminal: None, rebase_onto: None,
        };
        std::fs::write(dir.path().join("agents.json"), serde_json::to_string(&[s("run", AgentStatus::Running), s("done", AgentStatus::Waiting)]).unwrap()).unwrap();
        let m = AgentManager::new(broadcast::channel(8).0, dir.path());
        assert_eq!((m.get("run").unwrap().tasks.len(), m.get("done").unwrap().tasks.len()), (1, 0));
        // Its checkout is gone, so it stays stopped: the tasks went with the try.
        m.resume_interrupted();
        assert!(m.get("run").unwrap().tasks.is_empty());
    }

    #[test]
    fn resume_id_and_replies_are_saved_mid_run() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(8).0, dir.path());
        let s = AgentSession {
            id: "a".into(), project_id: "p".into(), branch: "b".into(), cwd: ".".into(), worktree: false,
            status: AgentStatus::Running, request: "r".into(), agent_label: String::new(), lines: vec![],
started_at: now(), updated_at: now(), resume_id: None, ai: Some(cli("claude")), queued: vec![], pid: None, last_prompt: None, limit: None, asks: vec![], tasks: vec![], study: None, sign_ins: vec![], cache: None, terminal: None, rebase_onto: None,
        };
        m.inner.lock().unwrap().sessions.insert("a".into(), s);
        let saved = || std::fs::read_to_string(dir.path().join("agents.json")).unwrap_or_default();

        m.handle_stream_json("a", r#"{"type":"system","subtype":"init","session_id":"rid"}"#);
        assert!(saved().contains(r#""resumeId":"rid""#));
        m.handle_stream_json("a", r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"x.rs"}}]}}"#);
        assert!(!saved().contains("x.rs"));
        m.handle_stream_json("a", r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Done reading"}]}}"#);
        assert!(saved().contains("x.rs") && saved().contains("Done reading"));
        m.handle_stream_json("a", r#"{"type":"result","subtype":"success","is_error":true,"result":"Not logged in · Please run /login"}"#);
        let last = m.inner.lock().unwrap().sessions["a"].lines.last().unwrap().text.clone();
        assert!(last.ends_with("Sign in with the CLI"), "{last}");
    }

    #[test]
    fn a_terminal_transcript_reads_as_an_agents_log() {
        let entry = |v: Value| transcript_entry(&v);
        let (l, st) = entry(json!({ "type": "user", "message": { "content": "fix the login" } }));
        assert_eq!((l[0].kind.as_str(), l[0].text.as_str(), st), ("cmd", "› fix the login", Some(AgentStatus::Running)));
        let (l, st) = entry(json!({ "type": "assistant", "message": { "stop_reason": "tool_use", "content": [{ "type": "tool_use", "name": "Bash", "input": { "command": "cargo test" } }] } }));
        assert_eq!((l[0].kind.as_str(), l[0].text.as_str(), st), ("run", "  Bash cargo test", Some(AgentStatus::Running)));
        let (l, st) = entry(json!({ "type": "user", "message": { "content": [{ "type": "tool_result", "is_error": true, "content": "Exit code 1\nboom" }] } }));
        assert_eq!((l[0].text.as_str(), st), ("✕ boom (exit 1)", None));
        let (l, st) = entry(json!({ "type": "assistant", "message": { "stop_reason": "end_turn", "content": [{ "type": "text", "text": "Fixed." }] } }));
        assert_eq!((l[0].text.as_str(), st), ("✦ Fixed.", Some(AgentStatus::Waiting)));
        let (l, _) = entry(json!({ "type": "user", "message": { "content": "<command-name>/model</command-name><command-args></command-args>" } }));
        assert_eq!(l[0].text, "› /model");
        let (l, st) = entry(json!({ "type": "user", "message": { "content": [{ "type": "text", "text": "[Request interrupted by user]" }] } }));
        assert_eq!((l[0].text.as_str(), st), ("  ■ Interrupted", Some(AgentStatus::Waiting)));
        // A subagent's work, the CLI's own notes and system reminders add nothing.
        assert!(entry(json!({ "type": "assistant", "isSidechain": true, "message": { "content": [{ "type": "text", "text": "x" }] } })).0.is_empty());
        assert!(entry(json!({ "type": "user", "isMeta": true, "message": { "content": "Caveat" } })).0.is_empty());
        assert!(entry(json!({ "type": "user", "message": { "content": "<local-command-stdout>ok</local-command-stdout>" } })).0.is_empty());
        assert!(entry(json!({ "type": "ai-title", "aiTitle": "Login" })).0.is_empty());
    }

    fn term(cli: &str, dir: &Path) -> Terminal {
        Terminal {
            cli: cli.into(),
            project_id: "p".into(),
            branch: "feat/x".into(),
            cwd: "/r.feat-x".into(),
            worktree: true,
            launched: "/r.feat-x".into(),
            dir: dir.into(),
            since: chrono::Utc::now().timestamp_millis() - 60_000,
        }
    }

    #[test]
    fn copilot_codex_and_antigravity_files_read_as_an_agents_log() {
        let dir = Path::new("/c");
        let texts = |l: &[LogLine]| l.iter().map(|l| l.text.clone()).collect::<Vec<_>>();
        let copilot = |v: Value| terminal_entry(&term("copilot", dir), &v);
        let (l, st, _) = copilot(json!({ "type": "user.message", "data": { "content": "add a test" } }));
        assert_eq!((texts(&l), st), (vec!["› add a test".to_string()], Some(AgentStatus::Running)));
        let (l, st, _) = copilot(json!({ "type": "tool.execution_start", "data": { "toolName": "bash", "arguments": { "command": "cargo test" } } }));
        assert_eq!((texts(&l), st), (vec!["  Bash cargo test".to_string()], None));
        let (_, st, _) = copilot(json!({ "type": "assistant.message", "data": { "content": "", "toolRequests": [{ "name": "bash" }] } }));
        assert_eq!(st, Some(AgentStatus::Running), "more tool calls to come");
        let (l, st, _) = copilot(json!({ "type": "assistant.message", "data": { "content": "Done.", "toolRequests": [] } }));
        assert_eq!((texts(&l), st), (vec!["✦ Done.".to_string()], Some(AgentStatus::Waiting)));

        let codex = |v: Value| terminal_entry(&term("codex", dir), &v);
        assert_eq!(codex(json!({ "type": "session_meta", "payload": { "id": "01a2", "source": "cli" } })).2.as_deref(), Some("01a2"));
        let (l, st, _) = codex(json!({ "type": "response_item", "payload": { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "<environment_context>…" }, { "type": "input_text", "text": "fix the build" }] } }));
        assert_eq!((texts(&l), st), (vec!["› fix the build".to_string()], Some(AgentStatus::Running)), "its own context in tags stays out");
        let (l, _, _) = codex(json!({ "type": "response_item", "payload": { "type": "function_call", "name": "exec_command", "arguments": "{\"cmd\":\"cargo build\"}" } }));
        assert_eq!(texts(&l), ["  Bash cargo build"]);
        let (l, _, _) = codex(json!({ "type": "response_item", "payload": { "type": "custom_tool_call", "name": "apply_patch", "input": "*** Begin Patch\n*** Update File: src/a.rs\n@@" } }));
        assert_eq!(texts(&l), ["  Edit src/a.rs"]);
        let (l, _, _) = codex(json!({ "type": "response_item", "payload": { "type": "message", "role": "assistant", "content": [{ "type": "output_text", "text": "Built." }] } }));
        assert_eq!(texts(&l), ["✦ Built."]);
        let (l, st, _) = codex(json!({ "type": "event_msg", "payload": { "type": "task_complete", "error": { "message": "unexpected status 401 Unauthorized" } } }));
        assert_eq!((texts(&l), st), (vec!["✕ unexpected status 401 Unauthorized".to_string()], Some(AgentStatus::Waiting)));
        assert_eq!(codex(json!({ "type": "event_msg", "payload": { "type": "turn_aborted" } })).1, Some(AgentStatus::Waiting));

        // Antigravity's prompt history: this session's folder and time only.
        let t = term("agy", dir);
        let now = chrono::Utc::now().timestamp_millis().to_string();
        let (l, st, conv) = terminal_entry(&t, &json!({ "display": "explain this", "timestamp": now, "workspace": "/r.feat-x", "conversationId": "c7b9" }));
        assert_eq!((texts(&l), st, conv.as_deref()), (vec!["› explain this".to_string()], Some(AgentStatus::Running), Some("c7b9")));
        assert!(terminal_entry(&t, &json!({ "display": "x", "timestamp": now, "workspace": "/elsewhere" })).0.is_empty());
        assert!(terminal_entry(&t, &json!({ "display": "x", "timestamp": "1000", "workspace": "/r.feat-x" })).0.is_empty(), "before it started");
    }

    #[tokio::test]
    async fn a_cli_session_open_in_a_terminal_shows_as_an_agent_until_it_quits() {
        let (dir, claude) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        let id = "0dad623c-dbcd-4d5f-b4de-20df04f186a3";
        assert!(!m.terminal_beat(id), "not followed yet");
        m.attach_terminal(id, term("claude", claude.path()));
        assert!(m.terminal_beat(id));
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert!(m.get(id).is_err(), "no agent before its first prompt");
        // Its first prompt writes the transcript, in a folder named after the checkout.
        let folder = claude.path().join("projects/-r-feat-x");
        std::fs::create_dir_all(&folder).unwrap();
        let prompt = json!({ "type": "user", "message": { "content": "add a test" } });
        let reply = json!({ "type": "assistant", "message": { "stop_reason": "end_turn", "content": [{ "type": "text", "text": "Added." }] } });
        std::fs::write(folder.join(format!("{id}.jsonl")), format!("{prompt}\n{reply}\n{{\"type\":\"user\"")).unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        let s = m.get(id).unwrap();
        assert_eq!(s.lines.iter().map(|l| l.text.as_str()).collect::<Vec<_>>(), ["› add a test", "✦ Added."], "a line still being written waits");
        assert_eq!((s.status, s.request.as_str(), s.terminal.as_deref(), s.worktree), (AgentStatus::Waiting, "add a test", Some("claude"), true));
        assert_eq!((s.agent_label.as_str(), s.resume_id.as_deref()), ("Claude Code (terminal)", Some(id)));
        assert!(m.message(id, "hi", &cli("claude")).is_err() && m.stop(id).is_err(), "typed in its terminal, not here");
        // Its CLI quits: done, and the MCP server's next word does not bring it back.
        m.detach_terminal(id);
        tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
        let s = m.get(id).unwrap();
        assert_eq!((s.status, s.lines.last().unwrap().text.as_str()), (AgentStatus::Done, "  ■ Closed in the terminal"));
        // Cleared by the user: its heartbeat keeps it out.
        m.remove(id).unwrap();
        assert!(m.terminal_beat(id));
        m.attach_terminal(id, term("claude", claude.path()));
        assert!(m.get(id).is_err());
    }

    #[tokio::test]
    async fn codex_and_antigravity_sessions_are_found_by_folder_and_time() {
        let (dir, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        // Codex: a `codex exec` run of the app in the same folder, then the terminal's own session.
        let day = home.path().join("sessions").join(chrono::Local::now().format("%Y/%m/%d").to_string());
        std::fs::create_dir_all(&day).unwrap();
        let rollout = |id: &str, source: &str, prompt: &str| {
            let meta = json!({ "type": "session_meta", "payload": { "id": id, "cwd": "/r.feat-x", "source": source } });
            let said = json!({ "type": "response_item", "payload": { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": prompt }] } });
            std::fs::write(day.join(format!("rollout-x-{id}.jsonl")), format!("{meta}\n{said}\n")).unwrap();
        };
        rollout("exec1", "exec", "the app's own task");
        rollout("cli1", "cli", "fix the build");
        m.attach_terminal("t-codex", term("codex", home.path()));
        // Antigravity: prompts of other folders and of before it started stay out; no reply database written for 10 s.
        let agy = home.path().join("agy");
        std::fs::create_dir_all(&agy).unwrap();
        let ms = chrono::Utc::now().timestamp_millis();
        let entry = |text: &str, at: i64, ws: &str| json!({ "display": text, "timestamp": at.to_string(), "workspace": ws, "conversationId": "c1" }).to_string();
        let history = [entry("old", ms - 120_000, "/r.feat-x"), entry("elsewhere", ms, "/other"), entry("explain this", ms - 10_000, "/r.feat-x")].join("\n");
        std::fs::write(agy.join("history.jsonl"), history + "\n").unwrap();
        // Its new conversation is found by the folder its database names, not one of a longer folder name.
        std::fs::create_dir_all(agy.join("conversations")).unwrap();
        let db = |name: &str, folder: &str| {
            let uri = format!("file://{folder}");
            std::fs::write(agy.join("conversations").join(name), [b"\x0a\xb7\x01\x0a".as_slice(), &[uri.len() as u8], uri.as_bytes()].concat()).unwrap();
        };
        db("longer.db", "/r.feat-x2");
        db("conv-1.db", "/r.feat-x");
        m.attach_terminal("t-agy", term("agy", &agy));
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        let s = m.get("t-codex").unwrap();
        assert_eq!((s.request.as_str(), s.resume_id.as_deref(), s.agent_label.as_str()), ("fix the build", Some("cli1"), "Codex (terminal)"));
        let s = m.get("t-agy").unwrap();
        assert_eq!(s.lines.iter().map(|l| l.text.as_str()).collect::<Vec<_>>(), ["› explain this", "  Answered in the terminal"]);
        assert_eq!((s.status, s.resume_id.as_deref()), (AgentStatus::Waiting, Some("c1")), "named by a continued conversation's prompt");
        let new_conversation = json!({ "display": "explain this", "timestamp": ms - 10_000, "workspace": "/r.feat-x" });
        std::fs::write(agy.join("history.jsonl"), format!("{new_conversation}\n")).unwrap();
        let mut fresh = term("agy", &agy);
        fresh.since = ms - 30_000;
        m.attach_terminal("t-agy2", fresh);
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        assert_eq!(m.get("t-agy2").unwrap().resume_id.as_deref(), Some("conv-1"));
    }

    #[test]
    fn another_instance_on_the_folder_keeps_our_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let s = |id: &str| AgentSession {
            id: id.into(), project_id: "p".into(), branch: "b".into(), cwd: ".".into(), worktree: false,
            status: AgentStatus::Waiting, request: "r".into(), agent_label: String::new(), lines: vec![],
started_at: now(), updated_at: "2000-01-01T00:00:00+00:00".into(), resume_id: None, ai: None, queued: vec![], pid: None, last_prompt: None, limit: None, asks: vec![], tasks: vec![], study: None, sign_ins: vec![], cache: None, terminal: None, rebase_onto: None,
        };
        std::fs::write(dir.path().join("agents.json"), serde_json::to_string(&[s("shared")]).unwrap()).unwrap();
        // The installed app and a dev build, both opened before either started a session.
        let app = AgentManager::new(broadcast::channel(8).0, dir.path());
        let dev = AgentManager::new(broadcast::channel(8).0, dir.path());
        app.inner.lock().unwrap().sessions.insert("mine".into(), s("mine"));
        app.persist();
        dev.inner.lock().unwrap().sessions.insert("gone".into(), s("gone"));
        dev.push("shared", LogLine::new("ai", "newer"));
        dev.persist();
        // Its older copy of "shared" and its lack of "mine" undo nothing.
        app.persist();
        let next = AgentManager::new(broadcast::channel(8).0, dir.path());
        assert!(next.get("mine").is_ok() && next.get("gone").is_ok());
        assert_eq!(next.get("shared").unwrap().lines.len(), 1);

        // A deleted session does not come back from the file.
        dev.remove("gone").unwrap();
        app.persist();
        assert!(AgentManager::new(broadcast::channel(8).0, dir.path()).get("gone").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_session_another_instance_starts_later_shows_here() {
        let dir = tempfile::tempdir().unwrap();
        // Both open first, then the dev build starts an agent.
        let (tx, mut rx) = broadcast::channel(8);
        let app = AgentManager::new(tx, dir.path());
        let dev = AgentManager::new(broadcast::channel(8).0, dir.path());
        assert!(app.list().is_empty());
        let mut cli_run = std::process::Command::new("sleep").arg("30").spawn().unwrap();
        dev.inner.lock().unwrap().sessions.insert("theirs".into(), AgentSession { pid: Some(cli_run.id()), ..working("theirs", &cli("claude")) });
        dev.persist();
        assert_eq!(app.list()[0].status, AgentStatus::Running);
        assert!(matches!(rx.try_recv(), Ok(Event::AgentStatus { status: AgentStatus::Running, .. })));

        // What it logs there shows here line by line, as this app's own runs do, without loading the list again.
        dev.push("theirs", LogLine::new("ai", "one"));
        dev.persist();
        app.list();
        dev.push("theirs", LogLine::new("ai", "two"));
        dev.push("theirs", LogLine::new("ai", "three"));
        dev.persist();
        app.list();
        let said: Vec<String> = std::iter::from_fn(|| rx.try_recv().ok())
            .map(|e| match e {
                Event::AgentLine { line, .. } => line.text,
                other => format!("{other:?}"),
            })
            .collect();
        assert_eq!(said, ["one", "two", "three"]);

        // Its run ends there: the new status shows here too.
        dev.set_status("theirs", AgentStatus::Waiting);
        assert_eq!(app.list()[0].status, AgentStatus::Waiting);

        // Quitting here leaves the other's run alone.
        if let Some(s) = dev.inner.lock().unwrap().sessions.get_mut("theirs") {
            (s.status, s.pid) = (AgentStatus::Running, Some(cli_run.id()));
        }
        dev.push("theirs", LogLine::new("ai", "again"));
        dev.persist();
        assert_eq!(app.list()[0].pid, Some(cli_run.id()));
        app.shutdown();
        // A kill takes a moment to end the process.
        std::thread::sleep(std::time::Duration::from_millis(200));
        assert!(cli_run.try_wait().unwrap().is_none());
        cli_run.kill().unwrap();
    }

    #[tokio::test]
    async fn a_turn_lists_the_files_it_changed_and_leaves_the_index_alone() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        let git = |args: &[&str]| assert!(std::process::Command::new("git").args(args).current_dir(repo).output().unwrap().status.success());
        git(&["init", "-q"]);
        std::fs::write(repo.join("a.txt"), "one\ntwo\n").unwrap();
        std::fs::write(repo.join("keep.txt"), "same\n").unwrap();
        git(&["add", "."]);
        git(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);
        let index = std::fs::read(repo.join(".git/index")).unwrap();

        let base = snapshot(repo).await.unwrap();
        // Nothing changed: no line.
        assert!(turn_files(repo, &base).await.is_none());
        std::fs::write(repo.join("a.txt"), "one\n2\nthree\n").unwrap();
        std::fs::write(repo.join("new.txt"), "x\n").unwrap();
        let line = turn_files(repo, &base).await.unwrap();
        assert_eq!(line.kind, "files");
        let v: Value = serde_json::from_str(&line.text).unwrap();
        assert_eq!(v["files"], json!([["a.txt", 2, 1], ["new.txt", 1, 0]]));
        assert_eq!(v["from"], base.as_str());
        // The user's index is as it was: the new file is still untracked.
        assert_eq!(std::fs::read(repo.join(".git/index")).unwrap(), index);
        let diff = Git::new(repo).file_diff("a.txt", Some(&format!("{base}..{}", v["to"].as_str().unwrap())), false).await.unwrap();
        assert_eq!(diff.len(), 1);
        // Image previews read both sides from the same snapshots (trees, not commits).
        use crate::git::Side;
        let blobs = Git::new(repo).blobs(Side::Rev(&base), Side::Rev(v["to"].as_str().unwrap()), "new.txt").await.unwrap();
        assert_eq!((blobs.old, blobs.new.as_deref()), (None, Some("eAo=")));
    }

    #[tokio::test]
    async fn a_turn_that_rebased_its_branch_lists_its_own_changes_only() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        let git = |args: &[&str]| std::process::Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.editor=true"]).args(args).current_dir(repo).output().unwrap().status.success();
        let commit = |files: &[(&str, &str)]| {
            for (path, body) in files {
                std::fs::write(repo.join(path), body).unwrap();
            }
            assert!(git(&["add", "."]) && git(&["commit", "-qm", "c"]));
        };
        assert!(git(&["init", "-q", "-b", "main"]));
        commit(&[("both.txt", "one\ntwo\nthree\n")]);
        assert!(git(&["switch", "-qc", "feat"]));
        commit(&[("both.txt", "one\nours\nthree\n")]);
        assert!(git(&["switch", "-q", "main"]));
        commit(&[("both.txt", "one\ntheirs\nthree\n"), ("news.txt", "from main\n")]);
        assert!(git(&["switch", "-q", "feat"]));

        let from = snapshot(repo).await.unwrap();
        let fork = Git::new(repo).merge_base("HEAD", "main").await.unwrap();
        std::fs::write(repo.join("mine.txt"), "x\n").unwrap();
        assert_eq!(turn_start(repo, from.clone(), "main", &fork).await, from, "still where it was");
        assert!(!git(&["rebase", "--autostash", "main"]), "stops on both.txt");
        std::fs::write(repo.join("both.txt"), "one\nours, theirs\nthree\n").unwrap();
        assert!(git(&["add", "both.txt"]) && git(&["rebase", "--continue"]));

        // Not news.txt, which came from main. The conflict it resolved is its work.
        let start = turn_start(repo, from, "main", &fork).await;
        let v: Value = serde_json::from_str(&turn_files(repo, &start).await.unwrap().text).unwrap();
        assert_eq!(v["files"].as_array().unwrap().iter().map(|f| &f[0]).collect::<Vec<_>>(), ["both.txt", "mine.txt"]);
    }

    #[test]
    fn a_queued_message_comes_off_only_while_still_queued() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(8).0, dir.path());
        let s = AgentSession {
            id: "a".into(), project_id: "p".into(), branch: "b".into(), cwd: ".".into(), worktree: false,
            status: AgentStatus::Running, request: "r".into(), agent_label: String::new(), lines: vec![],
started_at: now(), updated_at: now(), resume_id: None, ai: Some(cli("claude")), queued: vec!["one".into(), "two".into()], pid: None, last_prompt: None, limit: None, asks: vec![], tasks: vec![], study: None, sign_ins: vec![], cache: None, terminal: None, rebase_onto: None,
        };
        m.inner.lock().unwrap().sessions.insert("a".into(), s);
        // Another Gitnetix runs it (no run here): its queue is that one's to change.
        assert!(m.unqueue("a", 1, "two").is_err());
        m.inner.lock().unwrap().kills.insert("a".into(), (1, oneshot::channel().0));
        // The index moved (another device took "one" off): refused.
        assert!(m.unqueue("a", 0, "two").is_err());
        assert_eq!(m.unqueue("a", 1, "two").unwrap(), "two");
        assert!(m.unqueue("a", 1, "two").is_err());
        assert_eq!(m.get("a").unwrap().queued, vec!["one".to_string()]);
    }

    #[test]
    fn a_message_after_stop_waits_for_the_stopped_process() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        let s = AgentSession {
            id: "a".into(), project_id: "p".into(), branch: "b".into(), cwd: ".".into(), worktree: false,
            status: AgentStatus::Running, request: "r".into(), agent_label: String::new(), lines: vec![],
started_at: now(), updated_at: now(), resume_id: Some("rid".into()), ai: Some(cli("none")), queued: vec![], pid: None, last_prompt: None, limit: None, asks: vec![], tasks: vec![], study: None, sign_ins: vec![], cache: None, terminal: None, rebase_onto: None,
        };
        m.inner.lock().unwrap().sessions.insert("a".into(), s);
        m.inner.lock().unwrap().kills.insert("a".into(), (3, oneshot::channel().0));
        m.stop("a").unwrap();
        // Its process still saves a sign-in: no second run starts beside it, the message waits.
        m.message("a", "next", &cli("none")).unwrap();
        let s = m.get("a").unwrap();
        assert_eq!(s.queued, ["next"]);
        assert_eq!(s.status, AgentStatus::Running);
        assert!(!s.lines.iter().any(|l| l.kind == "cmd"));
        // Gone: the message goes out as the next run (no such CLI here, so it fails to start).
        m.end_run("a", 3, false, None, &cli("none"));
        let s = m.get("a").unwrap();
        assert!(s.queued.is_empty());
        assert!(s.lines.iter().any(|l| l.kind == "cmd" && l.text.contains("next")));
        assert!(!m.inner.lock().unwrap().stopping.contains("a"));
    }

    #[test]
    fn send_now_hands_the_queue_to_the_run_it_stops() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        let s = AgentSession {
            id: "a".into(), project_id: "p".into(), branch: "b".into(), cwd: ".".into(), worktree: false,
            status: AgentStatus::Running, request: "r".into(), agent_label: String::new(), lines: vec![],
started_at: now(), updated_at: now(), resume_id: None, ai: Some(cli("claude")), queued: vec!["now".into()], pid: None, last_prompt: None, limit: None, asks: vec![], tasks: vec![], study: None, sign_ins: vec![], cache: None, terminal: None, rebase_onto: None,
        };
        m.inner.lock().unwrap().sessions.insert("a".into(), s);
        let (kill, mut killed) = oneshot::channel();
        m.inner.lock().unwrap().kills.insert("a".into(), (3, kill));
        // Claude before it named its session can't pick the task back up.
        assert!(m.send_now("a").is_err());
        m.inner.lock().unwrap().sessions.get_mut("a").unwrap().resume_id = Some("rid".into());
        m.send_now("a").unwrap();
        // Killed, but nothing sent yet: that waits for the run's task, once its process is gone.
        assert!(killed.try_recv().is_ok());
        assert_eq!(m.get("a").unwrap().queued, ["now"]);
        // No such CLI from here on: the next run fails to start instead of running the real claude.
        m.inner.lock().unwrap().sessions.get_mut("a").unwrap().ai = Some(cli("none"));
        // A newer run's handle is not the old task's to take.
        m.inner.lock().unwrap().kills.insert("a".into(), (4, oneshot::channel().0));
        m.end_run("a", 3, false, Some(LogLine::new("files", "{}")), &cli("none"));
        let s = m.get("a").unwrap();
        assert!(m.inner.lock().unwrap().kills.get("a").is_some_and(|(n, _)| *n == 4));
        let kinds: Vec<&str> = s.lines.iter().map(|l| l.kind.as_str()).collect();
        // Its changes first, then the note, then your message.
        assert_eq!(kinds[..3], ["files", "dim", "cmd"]);
        assert!(s.queued.is_empty());

        // Another CLI can't resume: Send now refuses, the queue waits for the run's end.
        m.inner.lock().unwrap().sessions.get_mut("a").unwrap().ai = Some(cli("codex"));
        m.inner.lock().unwrap().sessions.get_mut("a").unwrap().queued = vec!["later".into()];
        assert!(m.send_now("a").is_err());
        // Not our run to stop (no kill handle): Send now leaves it and its queue alone.
        m.inner.lock().unwrap().sessions.get_mut("a").unwrap().ai = Some(cli("claude"));
        m.inner.lock().unwrap().kills.clear();
        assert!(m.send_now("a").is_err());
        assert_eq!(m.get("a").unwrap().queued, ["later"]);
    }

    #[test]
    fn a_stopped_run_shows_its_changes_and_does_not_wait_for_review() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        let s = AgentSession {
            id: "a".into(), project_id: "p".into(), branch: "b".into(), cwd: ".".into(), worktree: false,
            status: AgentStatus::Running, request: "r".into(), agent_label: String::new(), lines: vec![],
started_at: now(), updated_at: now(), resume_id: Some("rid".into()), ai: Some(cli("claude")), queued: vec![], pid: None, last_prompt: None, limit: None, asks: vec![], tasks: vec![], study: None, sign_ins: vec![], cache: None, terminal: None, rebase_onto: None,
        };
        m.inner.lock().unwrap().sessions.insert("a".into(), s);
        m.inner.lock().unwrap().kills.insert("a".into(), (7, oneshot::channel().0));
        // Stop lands while the task still reads the last output (or takes the snapshot): Stop wins.
        m.stop("a").unwrap();
        m.end_run("a", 7, false, Some(LogLine::new("files", "{}")), &cli("none"));
        let s = m.get("a").unwrap();
        assert_eq!(s.status, AgentStatus::Stopped);
        assert_eq!(s.lines.last().unwrap().kind, "files");
        assert!(!s.lines.iter().any(|l| l.kind == "wait"));
    }

    #[test]
    fn copilot_permissions_map_to_its_flags() {
        assert_eq!(copilot_permission("").unwrap(), ["--allow-all-tools", "--allow-all-paths", "--allow-all-urls"]);
        assert_eq!(copilot_permission("auto").unwrap(), ["--assisted-approval"]);
        assert_eq!(copilot_permission("acceptEdits").unwrap(), ["--allow-tool=write"]);
        assert!(copilot_permission("cli").unwrap().is_empty());
        assert!(copilot_permission("--allow-all").is_err());
    }

    /// Session `id` on Copilot at Accept edits, its run reading what Gitnetix writes to `rx`.
    fn copilot_acp_run(m: &AgentManager, id: &str, loading: Option<&str>) -> (mpsc::UnboundedReceiver<String>, AcpRun) {
        running(m, id);
        let mut g = m.inner.lock().unwrap();
        let s = g.sessions.get_mut(id).unwrap();
        s.resume_id = loading.map(Into::into);
        s.ai = Some(Resolved { permission: "acceptEdits".into(), ..cli("copilot") });
        let (tx, rx) = mpsc::unbounded_channel();
        g.answers.insert(id.into(), (1, tx));
        let st = AcpRun { prompt: acp_prompt("do it", None), cwd: "/w".into(), loading: loading.is_some(), session: loading.map(Into::into), refused: false, failed: false };
        (rx, st)
    }

    /// The next request Gitnetix wrote to the run, parsed.
    fn sent(rx: &mut mpsc::UnboundedReceiver<String>) -> Value {
        serde_json::from_str(&rx.try_recv().expect("a request")).unwrap()
    }

    #[test]
    fn copilot_asks_in_the_chat_and_a_refusal_has_it_look_for_another_way() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        let (mut rx, mut st) = copilot_acp_run(&m, "a", None);
        let mut feed = |l: &str| m.handle_copilot_acp("a", 1, l, &mut st);
        // As Copilot 1.0.109 sent them, trimmed.
        assert_eq!(feed(r#"{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s1","models":{}}}"#), None);
        let p = sent(&mut rx);
        assert_eq!((p["id"].as_u64(), p["method"].as_str(), p["params"]["sessionId"].as_str()), (Some(ACP_PROMPT), Some("session/prompt"), Some("s1")));
        assert_eq!(p["params"]["prompt"][0]["text"], "do it");
        assert_eq!(m.get("a").unwrap().resume_id.as_deref(), Some("s1"));
        let ask = |n: u32, cmd: &str| format!(r#"{{"jsonrpc":"2.0","id":{n},"method":"session/request_permission","params":{{"sessionId":"s1","toolCall":{{"toolCallId":"t{n}","title":"{cmd}","kind":"execute","status":"pending","rawInput":{{"command":"{cmd}","commands":["touch"]}}}},"options":[{{"optionId":"allow_once","kind":"allow_once","name":"Allow once"}},{{"optionId":"allow_always","kind":"allow_always","name":"Always allow"}},{{"optionId":"reject_once","kind":"reject_once","name":"Deny"}}]}}}}"#);
        for l in [
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"I need"}}}}"#,
            r#"{"jsonrpc":"2.0","method":"github.com/copilot/sessionEvent","params":{"sessionId":"s1","type":"tool.execution_start","data":{"toolCallId":"t0","toolName":"bash","arguments":{"command":"touch a.txt","description":"Create a.txt"}}}}"#,
            &ask(0, "touch a.txt"),
        ] {
            assert_eq!(feed(l), None);
        }
        let asks = m.get("a").unwrap().asks;
        assert_eq!((asks[0].id.as_str(), asks[0].tool.as_str(), asks[0].detail.as_str()), ("0", "Bash", "touch a.txt"));
        m.answer("a", "0", true, &Value::Null).unwrap();
        assert_eq!(sent(&mut rx), json!({ "jsonrpc": "2.0", "id": 0, "result": { "outcome": { "outcome": "selected", "optionId": "allow_once" } } }));
        let mut feed = |l: &str| m.handle_copilot_acp("a", 1, l, &mut st);
        assert_eq!(feed(&ask(1, "touch b.txt")), None);
        m.answer("a", "1", false, &Value::Null).unwrap();
        assert_eq!(sent(&mut rx)["result"]["outcome"]["optionId"], "reject_once");
        let mut feed = |l: &str| m.handle_copilot_acp("a", 1, l, &mut st);
        assert_eq!(feed(r#"{"jsonrpc":"2.0","method":"github.com/copilot/sessionEvent","params":{"sessionId":"s1","type":"tool.execution_complete","data":{"toolCallId":"t1","success":false,"error":{"message":"The user rejected this tool call.","code":"rejected"}}}}"#), None);
        // Copilot ends its turn on a refusal: it gets the note as its next message instead of the run ending.
        assert_eq!(feed(r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}"#), None);
        let p = sent(&mut rx);
        assert_eq!((p["params"]["sessionId"].as_str(), p["params"]["prompt"][0]["text"].as_str()), (Some("s1"), Some(REFUSED)));
        assert_eq!(feed(r#"{"jsonrpc":"2.0","method":"github.com/copilot/sessionEvent","params":{"sessionId":"s1","type":"assistant.message","data":{"content":"Ran touch a.txt only."}}}"#), None);
        assert_eq!(feed(r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}"#), Some(true));
        let lines: Vec<(String, String)> = m.get("a").unwrap().lines.into_iter().map(|l| (l.kind, l.text)).collect();
        assert_eq!(
            lines,
            [
                ("run".into(), "  Bash touch a.txt".into()),
                ("err".into(), "✕ The user rejected this tool call.".into()),
                ("ai".into(), "✦ Ran touch a.txt only.".into()),
            ]
        );
    }

    #[test]
    fn a_copilot_follow_up_loads_its_conversation_or_opens_a_new_one() {
        let open = |resume| acp_open(Path::new("/w"), resume).lines().map(|l| serde_json::from_str::<Value>(l).unwrap()).collect::<Vec<_>>();
        let load = &open(Some("s1"))[1];
        assert_eq!((load["method"].as_str(), load["params"]["sessionId"].as_str(), load["params"]["cwd"].as_str()), (Some("session/load"), Some("s1"), Some("/w")));
        assert_eq!(open(None)[1]["method"], "session/new");
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        let (mut rx, mut st) = copilot_acp_run(&m, "a", Some("gone"));
        let mut feed = |l: &str| m.handle_copilot_acp("a", 1, l, &mut st);
        // What loading replays is not shown again.
        assert_eq!(feed(r#"{"jsonrpc":"2.0","method":"github.com/copilot/sessionEvent","params":{"sessionId":"gone","type":"assistant.message","data":{"content":"old reply"}}}"#), None);
        assert_eq!(feed(r#"{"jsonrpc":"2.0","id":2,"error":{"code":-32002,"message":"Session not found"}}"#), None);
        assert_eq!(sent(&mut rx)["method"], "session/new");
        assert_eq!(feed(r#"{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s2"}}"#), None);
        assert_eq!(sent(&mut rx)["params"]["sessionId"], "s2");
        assert_eq!(feed(r#"{"jsonrpc":"2.0","id":3,"error":{"code":-32603,"message":"Execution failed: Model \"x\" is not available."}}"#), Some(false));
        let lines: Vec<String> = m.get("a").unwrap().lines.into_iter().map(|l| l.text).collect();
        assert_eq!(lines, ["✕ Execution failed: Model \"x\" is not available."]);
        assert!(resumes(&cli("copilot")) && resumes(&cli("claude")) && !resumes(&cli("codex")));
    }

    #[test]
    fn copilot_gets_the_attached_images_only() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join(crate::app::ATTACH_DIR);
        std::fs::create_dir_all(dir.join("ab12")).unwrap();
        for f in ["ab12/image.png", "ab12/Shot.JPG", "ab12/notes.txt"] {
            std::fs::write(dir.join(f), "x").unwrap();
        }
        let outside = tmp.path().join("secret.png");
        std::fs::write(&outside, "x").unwrap();
        let at = |f: &str| dir.join(f).display().to_string();
        let prompt = format!(
            "look\n\nAttached files:\n- {}\n- {}\n- {}\n- {}\n- {}",
            at("ab12/image.png"),
            at("ab12/Shot.JPG"),
            at("ab12/notes.txt"),
            at("ab12/missing.png"),
            outside.display()
        );
        let got: Vec<PathBuf> = attached_images(&prompt, &dir).into_iter().map(|p| p.strip_prefix(dir.canonicalize().unwrap()).unwrap().to_path_buf()).collect();
        assert_eq!(got, [PathBuf::from("ab12/image.png"), PathBuf::from("ab12/Shot.JPG")]);
    }

    #[test]
    fn an_action_claude_asks_about_waits_for_your_answer() {
        assert_eq!(claude_permission("").unwrap(), Some("bypassPermissions"));
        assert_eq!(claude_permission("cli").unwrap(), None);
        assert!(claude_permission("--dangerously-skip-permissions").is_err());
        let (tx, _) = broadcast::channel(16);
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(tx, dir.path());
        m.inner.lock().unwrap().sessions.insert("a".into(), working("a", &cli("claude")));
        let (atx, mut arx) = mpsc::unbounded_channel();
        m.inner.lock().unwrap().answers.insert("a".into(), (1, atx));
        let ask = |rid: &str| format!(r#"{{"type":"control_request","request_id":"{rid}","request":{{"subtype":"can_use_tool","tool_name":"Bash","input":{{"command":"rm -rf build"}},"description":"Clean"}}}}"#);
        m.handle_stream_json("a", &ask("r1"));
        m.handle_stream_json("a", &ask("r2"));
        let asks = m.get("a").unwrap().asks;
        assert_eq!((asks.len(), asks[0].tool.as_str(), asks[0].detail.as_str()), (2, "Bash", "rm -rf build"));
        m.answer("a", "r1", true, &Value::Null).unwrap();
        let sent: Value = serde_json::from_str(&arx.try_recv().unwrap()).unwrap();
        assert_eq!(sent["response"]["request_id"], "r1");
        assert_eq!(sent["response"]["response"], json!({ "behavior": "allow", "updatedInput": { "command": "rm -rf build" } }));
        assert!(m.answer("a", "r1", true, &Value::Null).is_err(), "answered once");
        m.answer("a", "r2", false, &Value::Null).unwrap();
        let sent: Value = serde_json::from_str(&arx.try_recv().unwrap()).unwrap();
        assert_eq!(sent["response"]["response"]["behavior"], "deny");
        // The run ends: what it still asked is moot, and its stdin closes.
        m.handle_stream_json("a", &ask("r3"));
        m.set_status("a", AgentStatus::Waiting);
        assert!(m.get("a").unwrap().asks.is_empty());
        assert!(m.inner.lock().unwrap().answers.is_empty());
    }

    // Shapes from Claude Code 2.1.332 (`-p --verbose`): AskUserQuestion outside Bypass, and an MCP server's `elicitation`, which
    // comes in Bypass too and leaves its tool call waiting until answered.
    #[test]
    fn questions_from_skills_and_mcp_servers_get_your_answers() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(16).0, dir.path());
        m.inner.lock().unwrap().sessions.insert("a".into(), working("a", &cli("claude")));
        let (atx, mut arx) = mpsc::unbounded_channel();
        m.inner.lock().unwrap().answers.insert("a".into(), (1, atx));
        let mut sent = || serde_json::from_str::<Value>(&arx.try_recv().unwrap()).unwrap()["response"]["response"].clone();
        let question = |rid: &str| format!(r#"{{"type":"control_request","request_id":"{rid}","request":{{"subtype":"can_use_tool","tool_name":"AskUserQuestion","display_name":"AskUserQuestion","input":{{"questions":[{{"question":"Which mode?","header":"Mode","options":[{{"label":"Test","description":"sk_test keys"}},{{"label":"Live","description":"Real charges"}}],"multiSelect":false}}]}},"tool_use_id":"t1","requires_user_interaction":true}}}}"#);
        m.handle_stream_json("a", &question("q1"));
        m.handle_stream_json("a", &question("q2"));
        let ask = &m.get("a").unwrap().asks[0];
        assert_eq!((ask.tool.as_str(), ask.form[0]["options"][1]["label"].as_str()), ("AskUserQuestion", Some("Live")));
        // No answer picked: refused, and it still waits.
        assert!(m.answer("a", "q1", true, &json!({})).is_err());
        assert!(m.answer("a", "q1", true, &json!({ "Which mode?": 2 })).is_err());
        m.answer("a", "q1", true, &json!({ "Which mode?": "Test" })).unwrap();
        assert_eq!(sent()["updatedInput"]["answers"], json!({ "Which mode?": "Test" }));
        m.answer("a", "q2", false, &Value::Null).unwrap();
        assert_eq!(sent(), json!({ "behavior": "deny", "message": SKIPPED }));

        let form = r#"{"type":"control_request","request_id":"e1","request":{"subtype":"elicitation","mcp_server_name":"shop","message":"Which plan?","mode":"form","requested_schema":{"type":"object","properties":{"plan":{"type":"string","enum":["free","pro"]}},"required":["plan"]},"property_order":["plan"]}}"#;
        let link = r#"{"type":"control_request","request_id":"e2","request":{"subtype":"elicitation","mcp_server_name":"shop","message":"Connect your account","mode":"url","url":"https://example.com/connect","elicitation_id":"el-1"}}"#;
        for l in [form, link, &form.replace("e1", "e3")] {
            assert_eq!(m.handle_stream_json("a", l), None);
        }
        let asks = m.get("a").unwrap().asks;
        assert_eq!((asks[0].tool.as_str(), asks[0].detail.as_str(), asks[0].description.as_str()), ("elicitation", "shop", "Which plan?"));
        assert_eq!(asks[1].form["url"], "https://example.com/connect");
        assert!(m.answer("a", "e1", true, &json!("pro")).is_err());
        m.answer("a", "e1", true, &json!({ "plan": "pro" })).unwrap();
        assert_eq!(sent(), json!({ "action": "accept", "content": { "plan": "pro" } }));
        m.answer("a", "e2", true, &Value::Null).unwrap();
        assert_eq!(sent(), json!({ "action": "accept" }));
        m.answer("a", "e3", false, &Value::Null).unwrap();
        assert_eq!(sent(), json!({ "action": "decline" }));
        assert!(m.get("a").unwrap().asks.is_empty());
    }

    #[test]
    fn mcp_servers_that_need_a_sign_in_are_listed_until_signed_in() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(16).0, dir.path());
        running(&m, "a");
        m.handle_stream_json("a", r#"{"type":"system","subtype":"init","session_id":"rid","mcp_servers":[{"name":"plugin:stripe:stripe","status":"needs-auth","source":"plugin"},{"name":"gitwand","status":"connected","source":"user"},{"name":"claude.ai Google Drive","status":"needs-auth","source":"claudeai"}]}"#);
        assert_eq!(m.get("a").unwrap().sign_ins, ["plugin:stripe:stripe", "claude.ai Google Drive"]);
        let (atx, mut arx) = mpsc::unbounded_channel();
        m.inner.lock().unwrap().answers.insert("a".into(), (1, atx));
        // Signed in while the run still goes: it connects again, and the agent is told once its turn is over.
        m.signed_in("a", "plugin:stripe:stripe");
        let s = m.get("a").unwrap();
        assert_eq!(s.sign_ins, ["claude.ai Google Drive"]);
        assert_eq!(serde_json::from_str::<Value>(&arx.try_recv().unwrap()).unwrap()["request"], json!({ "subtype": "mcp_reconnect", "serverName": "plugin:stripe:stripe" }));
        assert_eq!((s.lines.last().unwrap().kind.as_str(), s.lines.last().unwrap().text.as_str()), ("ok", "Signed in to stripe"));
        assert_eq!(s.queued, ["I signed in to the MCP server plugin:stripe:stripe. Go on with what needed it."]);
        // A server it did not list starts no sign-in.
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        assert!(rt.block_on(m.sign_in("a", "plugin:stripe:stripe")).is_err());
        // The next run's list replaces it.
        m.handle_stream_json("a", r#"{"type":"system","subtype":"init","session_id":"rid","mcp_servers":[]}"#);
        assert!(m.get("a").unwrap().sign_ins.is_empty());
    }

    #[test]
    fn retry_asks_the_last_prompt_again() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        let s = AgentSession {
            id: "a".into(), project_id: "p".into(), branch: "b".into(), cwd: ".".into(), worktree: false,
            status: AgentStatus::Failed, request: "r".into(), agent_label: String::new(), lines: vec![],
started_at: now(), updated_at: now(), resume_id: None, ai: Some(cli("none")), queued: vec![], pid: None, last_prompt: None, limit: None, asks: vec![], tasks: vec![], study: None, sign_ins: vec![], cache: None, terminal: None, rebase_onto: None,
        };
        m.inner.lock().unwrap().sessions.insert("a".into(), s);
        // A session from before saved prompts: nothing to ask again.
        assert!(m.retry("a", &cli("none")).is_err());
        // Every run saves what it was asked, even one whose CLI then fails to start.
        assert!(m.spawn_or_fail("a", Path::new("."), &cli("none"), "the full prompt", None).is_err());
        assert_eq!(m.get("a").unwrap().last_prompt, None, "never started");
        m.inner.lock().unwrap().sessions.get_mut("a").unwrap().last_prompt = Some("the full prompt".into());
        // No such CLI: it fails to start, after saying it tries again.
        assert!(m.retry("a", &cli("none")).is_err());
        let s = m.get("a").unwrap();
        assert!(s.lines.iter().any(|l| l.text.contains("Trying again")));
        assert_eq!(s.status, AgentStatus::Failed);
        // Not while it works.
        m.inner.lock().unwrap().sessions.get_mut("a").unwrap().status = AgentStatus::Running;
        assert!(m.retry("a", &cli("none")).is_err());
    }

    #[test]
    fn lines_saved_before_timestamps_still_load() {
        let l: LogLine = serde_json::from_str(r#"{"kind":"ai","text":"hi"}"#).unwrap();
        assert_eq!(l.at, None);
        assert!(serde_json::to_string(&l).unwrap().ends_with(r#""text":"hi"}"#));
        assert!(LogLine::new("ai", "hi").at.is_some());
    }

    /// Session `id`, running on `r` in this checkout, asked "the task".
    fn working(id: &str, r: &Resolved) -> AgentSession {
        AgentSession {
            id: id.into(), project_id: "p".into(), branch: "b".into(), cwd: ".".into(), worktree: false,
            status: AgentStatus::Running, request: "the task".into(), agent_label: String::new(), lines: vec![],
            started_at: now(), updated_at: now(), resume_id: None, ai: Some(r.clone()), queued: vec![], pid: None,
last_prompt: Some("the full task".into()), limit: None, asks: vec![], tasks: vec![], study: None, sign_ins: vec![], cache: None, terminal: None, rebase_onto: None,
        }
    }

    #[test]
    fn a_run_stopped_at_a_usage_limit_waits_for_its_reset_with_its_queue() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        // No such CLI: the continue fails to start instead of running anything.
        let r = cli("none");
        m.inner.lock().unwrap().sessions.insert("a".into(), AgentSession { queued: vec!["also the docs".into()], ..working("a", &r) });
        let reset = chrono::Utc::now().timestamp() + 3 * 3600;
        // Claude Code: told the reset, then refused, then the result.
        m.handle_stream_json("a", &format!(r#"{{"type":"rate_limit_event","rate_limit_info":{{"status":"rejected","resetsAt":{reset},"rateLimitType":"five_hour"}}}}"#));
        m.handle_stream_json("a", r#"{"type":"assistant","is_api_error_message":true,"error":"rate_limit","api_error":"usage_limit_reached","message":{"content":[{"type":"text","text":"You've hit your 5-hour limit · resets 3pm"}]}}"#);
        m.handle_stream_json("a", r#"{"type":"result","subtype":"success","is_error":true,"result":"You've hit your 5-hour limit · resets 3pm"}"#);
        // Said once, at the run's end.
        assert!(m.get("a").unwrap().lines.is_empty());
        ended(&m, "a", true, &r);
        let s = m.get("a").unwrap();
        assert_eq!(s.status, AgentStatus::Waiting);
        let kinds: Vec<&str> = s.lines.iter().map(|l| l.kind.as_str()).collect();
        assert_eq!(kinds, ["limit"]);
        assert_eq!(s.lines[0].text, "You've hit your 5-hour limit · resets 3pm");
        let l = s.limit.clone().unwrap();
        assert_eq!((l.resets_at, l.continue_at, l.credits, l.provider.as_str()), (Some(reset * 1000), Some(reset * 1000 + limits::MARGIN_MS), false, "none"));
        // Its queue waits for the continue, and can change meanwhile: nothing runs it.
        assert_eq!(s.queued, ["also the docs"]);
        m.message("a", "and the tests", &r).unwrap_err();
        let s = m.get("a").unwrap();
        // A message continues it at once, with what was queued: that run failed to start here.
        let said: Vec<&str> = s.lines.iter().filter(|l| l.kind == "cmd").map(|l| l.text.as_str()).collect();
        assert_eq!(said, ["› also the docs", "› and the tests"]);
        assert!(s.queued.is_empty() && s.limit.is_none());
        assert_eq!(s.status, AgentStatus::Failed);
    }

    #[test]
    fn a_limit_still_holds_the_run_when_a_subagent_end_brings_one_more_empty_result() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        let r = cli("none");
        let art = SubTask { id: "t1".into(), kind: "agent".into(), description: "Art".into(), at: 0, doing: String::new(), agents: None, rows: HashMap::new() };
        m.inner.lock().unwrap().sessions.insert("a".into(), AgentSession { tasks: vec![art], ..working("a", &r) });
        let reset = chrono::Utc::now().timestamp() + 3 * 3600;
        let limit = "You've hit your 5-hour limit · resets 4:20am (America/Toronto) · out of usage credits";
        m.handle_stream_json("a", &format!(r#"{{"type":"assistant","is_api_error_message":true,"error":"rate_limit","api_error":"usage_limit_reached","api_error_params":{{"rate_limit_info":{{"status":"rejected","resetsAt":{reset}}}}},"message":{{"content":[{{"type":"text","text":"{limit}"}}]}}}}"#));
        m.handle_stream_json("a", &format!(r#"{{"type":"result","subtype":"success","is_error":true,"result":"{limit}"}}"#));
        // Its subagent stopped on the same limit; the CLI's turn on that news costs nothing and ends well.
        let summary = format!("Agent \"Art\" failed: Agent terminated early due to an API error: {limit}");
        m.handle_stream_json("a", &serde_json::json!({ "type": "system", "subtype": "task_notification", "task_id": "t1", "status": "failed", "summary": summary }).to_string());
        assert_eq!(m.handle_stream_json("a", r#"{"type":"result","subtype":"success","is_error":false,"num_turns":0,"total_cost_usd":42.03}"#), Some(true));
        ended(&m, "a", false, &r);
        let s = m.get("a").unwrap();
        assert_eq!((s.status, s.limit.as_ref().and_then(|l| l.resets_at)), (AgentStatus::Waiting, Some(reset * 1000)));
        let lines: Vec<(&str, &str)> = s.lines.iter().map(|l| (l.kind.as_str(), l.text.as_str())).collect();
        assert_eq!(lines, [("task", "◷ Subagent stopped at the usage limit · Art"), ("limit", limit)]);

        // A turn that worked after the refusal: the limit is behind it, the run ends as usual.
        m.inner.lock().unwrap().sessions.insert("b".into(), working("b", &r));
        m.handle_stream_json("b", &format!(r#"{{"type":"result","subtype":"success","is_error":true,"result":"{limit}"}}"#));
        m.handle_stream_json("b", r#"{"type":"result","subtype":"success","is_error":false,"num_turns":2}"#);
        ended(&m, "b", false, &r);
        let s = m.get("b").unwrap();
        assert_eq!((s.status, s.limit.is_none(), s.lines[0].text.as_str()), (AgentStatus::Waiting, true, "✓ Finished · 2 turns"));
    }

    #[test]
    fn a_limit_without_a_reset_waits_for_you_and_stop_cancels_a_wait() {
        let dir = tempfile::tempdir().unwrap();
        let m = AgentManager::new(broadcast::channel(64).0, dir.path());
        let r = cli("none");
        m.inner.lock().unwrap().sessions.insert("a".into(), working("a", &r));
        m.handle_stream_json("a", r#"{"type":"result","subtype":"success","is_error":true,"result":"Credit balance is too low"}"#);
        ended(&m, "a", true, &r);
        let l = m.get("a").unwrap().limit.unwrap();
        assert!(l.credits && l.resets_at.is_none() && l.continue_at.is_none());

        // A plain CLI says it on stderr, with a reset already past: it would only be refused again.
        m.inner.lock().unwrap().sessions.insert("b".into(), working("b", &r));
        let past = chrono::Utc::now().timestamp_millis() - 60_000;
        m.saw("b", Some(Hit { message: "You've hit your usage limit.".into(), credits: false, resets_at: Some(past) }), None);
        ended(&m, "b", true, &r);
        assert_eq!(m.get("b").unwrap().limit.unwrap().continue_at, None);

        // Stop cancels the continue, and drops the queue back to the prompt box.
        let ahead = chrono::Utc::now().timestamp_millis() + 3_600_000;
        m.inner.lock().unwrap().sessions.insert("c".into(), AgentSession { queued: vec!["q".into()], ..working("c", &r) });
        m.saw("c", Some(Hit { message: "You've hit your usage limit.".into(), credits: false, resets_at: Some(ahead) }), None);
        ended(&m, "c", true, &r);
        m.stop("c").unwrap();
        let s = m.get("c").unwrap();
        assert!(s.limit.is_none() && s.queued.is_empty());
        assert_eq!(s.status, AgentStatus::Stopped);
        assert_eq!(s.lines.last().unwrap().text, "  ■ Auto-continue cancelled");

        // Another failure is still one.
        m.inner.lock().unwrap().sessions.insert("d".into(), working("d", &r));
        m.handle_stream_json("d", r#"{"type":"result","subtype":"success","is_error":true,"result":"Context limit reached · /compact or /clear to continue"}"#);
        ended(&m, "d", true, &r);
        let s = m.get("d").unwrap();
        assert_eq!((s.status, s.limit.is_none()), (AgentStatus::Failed, true));
        assert_eq!(s.lines.iter().filter(|l| l.kind == "err").count(), 2);
    }

    #[test]
    fn a_continue_picks_the_conversation_up_or_asks_again() {
        let limit = |provider: &str| Limit { message: String::new(), provider: provider.into(), credits: false, since: 0, resets_at: None, continue_at: None };
        let mut s = AgentSession { queued: vec!["also the docs".into()], resume_id: Some("rid".into()), ..working("a", &cli("claude")) };
        // Claude Code goes on in its conversation.
        let (prompt, resume) = carried(&s, &cli("claude"), &limit("claude"));
        assert_eq!((prompt, resume), (format!("also the docs\n\n{LIMIT_NOTE}"), Some("rid")));
        // Another CLI is asked its last prompt again.
        s.resume_id = None;
        assert_eq!(carried(&s, &cli("codex"), &limit("codex")).0, "the full task\n\nalso the docs");
        // Picked after another one stopped: the task, and where that one left it.
        assert_eq!(carried(&s, &cli("codex"), &limit("claude")).0, format!("the task\n\n{LIMIT_TASK_NOTE}\n\nalso the docs"));
    }

    #[test]
    fn a_wait_survives_a_restart_and_another_instance_can_take_it() {
        let dir = tempfile::tempdir().unwrap();
        let ahead = chrono::Utc::now().timestamp_millis() + 3_600_000;
        let l = Limit { message: "m".into(), provider: "none".into(), credits: false, since: 0, resets_at: Some(ahead), continue_at: Some(ahead) };
        let held = AgentSession { status: AgentStatus::Waiting, queued: vec!["q".into()], limit: Some(l), ..working("a", &cli("none")) };
        let other = AgentSession { id: "b".into(), ..held.clone() };
        std::fs::write(dir.path().join("agents.json"), serde_json::to_string(&[held.clone(), other]).unwrap()).unwrap();
        let m = AgentManager::new(broadcast::channel(8).0, dir.path());
        let s = m.get("a").unwrap();
        assert_eq!((s.status, s.queued.len(), s.limit.is_some()), (AgentStatus::Waiting, 1, true));

        // The installed app continued it first: its copy is the one to show, and nothing runs here.
        let theirs = AgentSession { status: AgentStatus::Running, limit: None, updated_at: "9999".into(), ..held };
        std::fs::write(dir.path().join("agents.json"), serde_json::to_string(&[theirs]).unwrap()).unwrap();
        m.wake("a", ahead);
        let s = m.get("a").unwrap();
        assert_eq!((s.status, s.limit.is_none()), (AgentStatus::Running, true));
        assert!(!s.lines.iter().any(|l| l.text.contains("Continuing")));

        // The timer of another wait leaves this one alone; its own continues it, queue and all (no such CLI here: it fails to start).
        assert!(m.carry("b", &cli("none"), Some(ahead + 1)).is_err());
        assert!(m.get("b").unwrap().limit.is_some());
        m.wake("b", ahead);
        let s = m.get("b").unwrap();
        let said: Vec<&str> = s.lines.iter().map(|l| l.text.as_str()).collect();
        assert_eq!(said[..2], ["  ▶ Continuing after the usage limit", "› q"]);
        assert_eq!((s.status, s.limit.is_none(), s.queued.is_empty()), (AgentStatus::Failed, true, true));

        // Its checkout gone meanwhile: it says so and stops waiting, instead of counting down to nothing.
        let gone = AgentSession { id: "c".into(), cwd: "/gone".into(), status: AgentStatus::Waiting, limit: held_limit(ahead), ..working("c", &cli("none")) };
        m.inner.lock().unwrap().sessions.insert("c".into(), gone);
        m.wake("c", ahead);
        let s = m.get("c").unwrap();
        assert_eq!((s.status, s.limit.is_none()), (AgentStatus::Failed, true));
        assert!(s.lines.last().unwrap().text.starts_with("✕ Could not continue after the usage limit"));
    }

    fn held_limit(at: i64) -> Option<Limit> {
        Some(Limit { message: "m".into(), provider: "none".into(), credits: false, since: 0, resets_at: Some(at), continue_at: Some(at) })
    }
}
