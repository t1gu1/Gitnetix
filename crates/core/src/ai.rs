//! AI providers. Each one is reached either through its local CLI (uses the
//! CLI's own sign-in, no key stored here) or its HTTP API with a key kept in
//! the OS keychain. Tasks are routed to a provider/model/effort in settings.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::collections::BTreeMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

use crate::error::{Error, Result};
use crate::msg;
use crate::events::Event;
use crate::secrets;
use crate::store::{AiConfig, ConnectMethod, ProviderConf, Route};

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub label: String,
    /// Effort levels the model takes, lowest first. Empty: it takes none.
    pub efforts: Vec<String>,
    /// The CLI runs this one when no model is passed. False for all when the CLI doesn't say (Copilot, Antigravity).
    pub is_default: bool,
    /// The effort the CLI runs it at when none is passed. Empty when the CLI doesn't say.
    pub default_effort: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub mono: &'static str,
    pub maker: &'static str,
    pub bin: Option<&'static str>,
    pub methods: Vec<&'static str>,
    /// Takes an effort level for any model. Without it, only models listed with levels take one (Gemini through agy).
    pub effort: bool,
    pub local: bool,
    pub needs_url: bool,
    /// Suggested models; providers without a fixed list take a free model id. Claude's, Copilot's, Codex's,
    /// Antigravity's and Ollama's come from their CLI when it is installed: see `models`.
    pub models: Vec<ModelInfo>,
}

/// The effort levels Claude Code's and agy's `--effort` take, lowest first.
const LEVELS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

fn m(id: &str, label: &str) -> ModelInfo {
    ModelInfo { id: id.into(), label: label.into(), efforts: LEVELS.map(String::from).to_vec(), ..Default::default() }
}

pub fn catalog() -> Vec<ProviderInfo> {
    vec![
        ProviderInfo {
            id: "claude", name: "Claude", mono: "CL", maker: "Anthropic", bin: Some("claude"),
            methods: vec!["cli", "api"], effort: true, local: false, needs_url: false,
            models: vec![
                m("claude-opus-5-6", "Claude Opus 5.6"),
                m("claude-opus-5-5", "Claude Opus 5.5"),
                m("claude-sonnet-5-6", "Claude Sonnet 5.6"),
                m("claude-sonnet-5-5", "Claude Sonnet 5.5"),
                m("claude-haiku-5-5", "Claude Haiku 5.5"),
                m("claude-fable-5-2", "Claude Fable 5.2"),
            ],
        },
        ProviderInfo {
            id: "codex", name: "Codex", mono: "CX", maker: "OpenAI", bin: Some("codex"),
            methods: vec!["cli", "api"], effort: true, local: false, needs_url: false, models: vec![],
        },
        // Antigravity CLI, which replaced Gemini CLI (cli_path falls back to `gemini`); the API key is a Gemini API key.
        ProviderInfo {
            id: "gemini", name: "Antigravity / Gemini", mono: "AG", maker: "Google", bin: Some("agy"),
            methods: vec!["cli", "api"], effort: false, local: false, needs_url: false, models: vec![],
        },
        ProviderInfo {
            id: "copilot", name: "GitHub Copilot", mono: "CP", maker: "GitHub", bin: Some("copilot"),
            methods: vec!["cli"], effort: true, local: false, needs_url: false, models: vec![],
        },
        ProviderInfo {
            id: "mistral", name: "Mistral", mono: "MI", maker: "Mistral AI", bin: None,
            methods: vec!["api"], effort: false, local: false, needs_url: false, models: vec![],
        },
        ProviderInfo {
            id: "ollama", name: "Ollama", mono: "OL", maker: "Local models", bin: Some("ollama"),
            methods: vec!["cli"], effort: false, local: true, needs_url: false, models: vec![],
        },
        ProviderInfo {
            id: "other", name: "Other", mono: "++", maker: "Any OpenAI-compatible endpoint", bin: None,
            methods: vec!["api"], effort: false, local: false, needs_url: true, models: vec![],
        },
    ]
}

pub fn provider_info(id: &str) -> Result<ProviderInfo> {
    catalog().into_iter().find(|p| p.id == id).ok_or_else(|| Error::NotFound(msg!("AI provider {id}", id)))
}

/// What a task actually runs on after routing.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Resolved {
    pub provider: String,
    pub method: ConnectMethod,
    pub model: String,
    pub effort: String,
    pub base_url: Option<String>,
    /// Agents only: how their actions get approved (`agents::claude_permission`, `agents::copilot_permission`). Empty = Bypass.
    #[serde(default)]
    pub permission: String,
    /// Claude agents only: run in Claude Code's ultracode.
    #[serde(default)]
    pub ultracode: bool,
}

impl Resolved {
    pub fn label(&self) -> String {
        let model = known_models(&self.provider)
            .into_iter()
            .find(|m| m.id == self.model)
            .map(|m| m.label)
            .unwrap_or_else(|| if self.model.is_empty() { "default model".into() } else { self.model.clone() });
        if self.effort.is_empty() { model } else { format!("{model} · {}", self.effort) }
    }
}

pub fn resolve(cfg: &AiConfig, task: &str, template_model: Option<&str>) -> Result<Resolved> {
    resolve_route(cfg, cfg.routing.get(task).cloned().unwrap_or_default(), template_model)
}

/// Like `resolve`, with an explicit route instead of the task's routing.
pub fn resolve_route(cfg: &AiConfig, route: Route, template_model: Option<&str>) -> Result<Resolved> {
    let provider = route.provider.clone().unwrap_or_else(|| cfg.default_provider.clone());
    // A CLI found on this computer works without setup: it uses its own sign-in.
    let detected = || cli_path(&provider).ok().map(|_| ProviderConf::default());
    let conf = cfg
        .providers
        .get(&provider)
        .cloned()
        .or_else(detected)
        .ok_or_else(|| Error::NotConnected(msg!("AI provider {provider} is not set up. Connect one in AI setup.", provider)))?;
    // A template's model comes from Claude's list: the provider's own name for it, or the route's model when it lacks it.
    // shortcut: kept as typed while the provider's list is unknown (not read yet, Mistral, Other); fit it there too if they break.
    let listed = known_models(&provider);
    let template_model = template_model.filter(|s| !s.is_empty()).and_then(|t| {
        if listed.is_empty() { Some(t.to_string()) } else { listed.iter().find(|m| same_model(&m.id, t)).map(|m| m.id.clone()) }
    });
    let model = template_model
        .or(route.model.filter(|s| !s.is_empty()))
        .unwrap_or(conf.model.clone());
    let effort = route.effort.filter(|s| !s.is_empty()).unwrap_or(conf.effort.clone());
    Ok(Resolved { provider, method: conf.method, model, effort, base_url: conf.base_url, permission: route.permission.unwrap_or_default(), ultracode: route.ultracode.unwrap_or(false) })
}

/// Each task's route as Gitnetix recommends it on `provider`: Claude's per-task models and efforts (`AiConfig::default`).
/// Another provider gets the same model when `models` lists it (Copilot's `claude-haiku-5.5` for `claude-haiku-5-5`),
/// with the effort if that model takes it. A task whose model it lacks has no route: it runs the provider's own model.
pub fn recommended(provider: &str, models: &[ModelInfo]) -> BTreeMap<String, Route> {
    let claude = AiConfig::default().routing;
    if provider == "claude" {
        return claude;
    }
    claude
        .into_iter()
        .filter_map(|(task, r)| {
            let want = r.model?;
            let m = models.iter().find(|m| same_model(&m.id, &want))?;
            let effort = r.effort.filter(|e| m.efforts.contains(e));
            Some((task, Route { provider: Some(provider.into()), model: Some(m.id.clone()), effort, ..Default::default() }))
        })
        .collect()
}

/// The same model under two providers' names: Claude's `claude-haiku-5-5` is Copilot's `claude-haiku-5.5`.
fn same_model(a: &str, b: &str) -> bool {
    a.replace('.', "-") == b.replace('.', "-")
}

/// The effort to pass the CLI: one the model takes, else none, so the CLI uses the model's default.
/// A model missing from the list keeps it, unless the provider only takes effort for listed models (Gemini).
pub fn cli_effort(r: &Resolved) -> String {
    let any = provider_info(&r.provider).is_ok_and(|p| p.effort);
    fit_effort(&known_models(&r.provider), &r.model, &r.effort, any)
}

fn fit_effort(models: &[ModelInfo], model: &str, effort: &str, any: bool) -> String {
    let takes = match models.iter().find(|m| m.id == model) {
        Some(m) => m.efforts.iter().any(|e| e == effort),
        None => any,
    };
    if takes { effort.into() } else { String::new() }
}

/// Models read from a provider's CLI, with when. Only a successful read is kept: a signed-out CLI is asked again.
static LISTED: Mutex<BTreeMap<String, (Instant, Vec<ModelInfo>)>> = Mutex::new(BTreeMap::new());
/// How long a read list is used before the CLI is asked again, so new models show up without a restart.
const LIST_TTL: Duration = Duration::from_secs(60 * 60);

fn fresh_list(provider: &str) -> Option<Vec<ModelInfo>> {
    LISTED.lock().unwrap().get(provider).filter(|(at, _)| at.elapsed() < LIST_TTL).map(|(_, l)| l.clone())
}
/// When `warm` last asked each CLI, so a failing one is asked at most once a minute.
static ASKED: Mutex<BTreeMap<String, Instant>> = Mutex::new(BTreeMap::new());

/// The provider's models known without asking its CLI.
fn known_models(provider: &str) -> Vec<ModelInfo> {
    let listed = LISTED.lock().unwrap().get(provider).map(|(_, l)| l.clone());
    listed.unwrap_or_else(|| provider_info(provider).map(|p| p.models).unwrap_or_default())
}

/// The models the provider offers. They depend on the account and the CLI's version, so the CLI lists them.
/// Claude without its CLI gets the built-in list.
pub async fn models(provider: &str) -> Result<Vec<ModelInfo>> {
    let info = provider_info(provider)?;
    if let Some(list) = fresh_list(provider) {
        return Ok(list);
    }
    let read = match provider {
        "claude" if cli_path(provider).is_ok() => claude_models().await,
        "copilot" => copilot_models().await,
        "codex" => codex_models().await,
        // Gemini CLI, the fallback, has no list.
        "gemini" if cli_path(provider)?.0 == "agy" => agy_models().await,
        // Off or missing: no list, a model id is typed as before.
        "ollama" if cli_path(provider).is_ok() => ollama_models().await,
        _ => return Ok(info.models),
    };
    // Claude and Ollama work without a read list: Claude's built-in one, Ollama's free model id.
    let fallback = matches!(provider, "claude" | "ollama");
    let (list, at) = match read {
        Ok(list) if !list.is_empty() || !fallback => (list, Instant::now()),
        Err(e) if !fallback && !LISTED.lock().unwrap().contains_key(provider) => return Err(e),
        // A failed read keeps the last list (else the built-in one), and the CLI is asked again in a minute.
        _ => (known_models(provider), Instant::now().checked_sub(LIST_TTL - Duration::from_secs(60)).unwrap_or_else(Instant::now)),
    };
    LISTED.lock().unwrap().insert(provider.into(), (at, list.clone()));
    Ok(list)
}

/// Read the provider's models before a run, so `cli_effort` knows them. Skipped for a minute after a failed read.
pub async fn warm(provider: &str) {
    {
        let mut asked = ASKED.lock().unwrap();
        if fresh_list(provider).is_some() || asked.get(provider).is_some_and(|t| t.elapsed() < Duration::from_secs(60)) {
            return;
        }
        asked.insert(provider.into(), Instant::now());
    }
    let _ = models(provider).await;
}

/// Claude Code's SDK `initialize` request lists the models the signed-in account can pick. No prompt is sent.
async fn claude_models() -> Result<Vec<ModelInfo>> {
    let ask = |id: &str, subtype: &str| json!({ "type": "control_request", "request_id": id, "request": { "subtype": subtype } });
    let args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--setting-sources"];
    let (list, own) = ([ask("1", "initialize")], [ask("0", "initialize"), ask("1", "get_settings")]);
    // The user's settings can pick another model than the account's default; their hooks don't run for a question.
    // shortcut: a project's own .claude/settings.json isn't read; pass the project here if one that picks a model shows a wrong default.
    let (list_args, own_args) = ([&args[..], &[""]].concat(), [&args[..], &["user", "--settings", r#"{"disableAllHooks":true}"#]].concat());
    let (list, own) = tokio::join!(ask_cli("claude", &list_args, &list), ask_cli("claude", &own_args, &own));
    parse_claude_models(&list?, &own.unwrap_or_default())
}

/// `copilot --headless --stdio` is the JSON-RPC server Copilot's SDK talks to.
async fn copilot_models() -> Result<Vec<ModelInfo>> {
    let ask = json!({ "jsonrpc": "2.0", "id": 1, "method": "models.list", "params": {} });
    parse_copilot_models(&ask_cli("copilot", &["--headless", "--no-auto-update", "--stdio"], &[ask]).await?)
}

/// `codex app-server` is the JSON-RPC server Codex's IDE extension talks to. It wants `initialize` first.
async fn codex_models() -> Result<Vec<ModelInfo>> {
    let ask = |method: &str, params: Value| {
        [
            json!({ "id": 0, "method": "initialize", "params": { "clientInfo": { "name": "gitnetix", "version": env!("CARGO_PKG_VERSION") } } }),
            json!({ "method": "initialized" }),
            json!({ "id": 1, "method": method, "params": params }),
        ]
    };
    let (list, own) = (ask("model/list", json!({ "limit": 200 })), ask("config/read", json!({ "includeLayers": false })));
    let (list, own) = tokio::join!(ask_cli("codex", &["app-server"], &list), ask_cli("codex", &["app-server"], &own));
    parse_codex_models(&list?, &own.unwrap_or_default())
}

/// `agy models` prints one `id<TAB>label` line per model.
async fn agy_models() -> Result<Vec<ModelInfo>> {
    Ok(parse_agy_models(&cli_output("gemini", "models").await?))
}

/// `ollama list` prints a header, then one row per pulled model, its name first.
async fn ollama_models() -> Result<Vec<ModelInfo>> {
    Ok(parse_ollama_models(&cli_output("ollama", "list").await?))
}

/// What the provider's CLI prints for `arg`.
async fn cli_output(provider: &str, arg: &str) -> Result<String> {
    let (bin, path) = cli_path(provider)?;
    let mut cmd = Command::new(path);
    crate::shell::without_appimage(cmd.as_std_mut()).env(RUN_BY_APP, "1");
    // Outside any repository: agy opens its working dir as a workspace.
    cmd.arg(arg).current_dir(std::env::temp_dir()).stdin(Stdio::null()).kill_on_drop(true);
    let out = tokio::time::timeout(Duration::from_secs(20), cmd.output())
        .await
        .map_err(|_| Error::Ai(format!("{bin} took over 20 s to list its models")))??;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        flag_signed_out(provider, &err);
        return Err(Error::Ai(format!("{bin} {arg}: {}", err.trim())));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into())
}

/// Claude Code's saved sign-in: `{ loggedIn, expiresAt }`. It reads only the saved credentials, so an expired or revoked
/// sign-in still counts as signed in: a new sign-in shows as a new `expiresAt`.
pub async fn auth_status(provider: &str) -> Result<Value> {
    if provider != "claude" {
        return Err(Error::Invalid(msg!("{provider} can't say whether it is signed in", provider)));
    }
    let (bin, path) = cli_path(provider)?;
    let mut cmd = Command::new(path);
    crate::shell::without_appimage(cmd.as_std_mut()).env(RUN_BY_APP, "1");
    cmd.args(["auth", "status"]).current_dir(std::env::temp_dir()).stdin(Stdio::null()).kill_on_drop(true);
    let out = tokio::time::timeout(Duration::from_secs(20), cmd.output())
        .await
        .map_err(|_| Error::Ai(format!("{bin} took over 20 s to say whether it is signed in")))??;
    // Signed out, it may exit with an error and still print its status.
    let v: Value = serde_json::from_slice(&out.stdout).map_err(|_| Error::Ai(format!("{bin} auth status: {}", String::from_utf8_lossy(&out.stderr).trim())))?;
    Ok(json!({ "loggedIn": v["loggedIn"] == true, "expiresAt": v["loginExpiresAt"] }))
}

/// Send `msgs` to the provider's CLI started with `args`, and return its reply to id 1.
/// Copilot frames each message with a `Content-Length` header; Codex writes one per line.
async fn ask_cli(provider: &str, args: &[&str], msgs: &[Value]) -> Result<Value> {
    let (bin, path) = cli_path(provider)?;
    let framed = provider == "copilot";
    let mut cmd = Command::new(path);
    crate::shell::without_appimage(cmd.as_std_mut()).env(RUN_BY_APP, "1");
    cmd.args(args)
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = cmd.spawn()?;
    let mut stdin = child.stdin.take().expect("piped stdin");
    let mut out = BufReader::new(child.stdout.take().expect("piped stdout"));
    let ask = async {
        for m in msgs {
            let body = m.to_string();
            let wire = if framed { format!("Content-Length: {}\r\n\r\n{body}", body.len()) } else { format!("{body}\n") };
            stdin.write_all(wire.as_bytes()).await?;
        }
        stdin.flush().await?;
        loop {
            let msg = read_message(&mut out, framed).await.map_err(|e| Error::Ai(format!("{bin} stopped before listing its models: {e}")))?;
            // Claude Code answers with a `control_response` carrying the request id as a string.
            if msg["id"] == 1 || msg["response"]["request_id"] == "1" {
                return Ok::<_, Error>(msg);
            }
        }
    };
    let reply = tokio::time::timeout(Duration::from_secs(20), ask)
        .await
        .map_err(|_| Error::Ai(format!("{bin} took over 20 s to list its models")))?;
    let_exit(child, stdin, out);
    reply
}

/// Killed while it renews an expired sign-in, Claude Code loses the new tokens and asks to sign in again:
/// close its input and let it exit on its own, killing it only if it hangs.
fn let_exit(mut child: tokio::process::Child, stdin: tokio::process::ChildStdin, mut out: BufReader<tokio::process::ChildStdout>) {
    drop(stdin);
    tokio::spawn(async move {
        let _ = tokio::time::timeout(Duration::from_secs(30), async {
            let _ = tokio::io::copy(&mut out, &mut tokio::io::sink()).await;
            child.wait().await
        })
        .await;
    });
}

/// An MCP server sign-in Claude Code started (`mcp_sign_in`).
pub struct McpSignIn {
    /// The page to open in a browser; empty when the CLI was signed in already.
    pub url: String,
    /// The CLI waits for the browser to come back to it on localhost: this ends once the server is connected. None for a
    /// claude.ai connector, which you connect on claude.ai.
    pub wait: Option<tokio::task::JoinHandle<Result<()>>>,
}

/// How long a sign-in waits for you in the browser.
const SIGN_IN_WAIT: Duration = Duration::from_secs(600);

/// Sign Claude Code in to MCP server `server`, as `cwd` sets it up, the way its `/mcp` does. In a CLI process of its
/// own, so it works between an agent's runs: the CLI keeps the sign-in for the runs after.
pub async fn mcp_sign_in(cwd: &Path, server: &str) -> Result<McpSignIn> {
    let (bin, path) = cli_path("claude")?;
    let mut cmd = Command::new(path);
    // As an agent's run has it: the PATH its MCP servers start with.
    crate::shell::with_login_path(crate::shell::without_appimage(cmd.as_std_mut())).env(RUN_BY_APP, "1");
    cmd.args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"])
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = cmd.spawn()?;
    let mut stdin = child.stdin.take().expect("piped stdin");
    let mut out = BufReader::new(child.stdout.take().expect("piped stdout"));
    let started = async {
        control(&mut stdin, &mut out, "1", json!({ "subtype": "initialize" })).await?;
        control(&mut stdin, &mut out, "2", json!({ "subtype": "mcp_authenticate", "serverName": server })).await
    };
    let reply = tokio::time::timeout(Duration::from_secs(60), started).await.unwrap_or_else(|_| Err(Error::Ai(format!("{bin} took over a minute to start signing in"))));
    let url = match &reply {
        Ok(r) => r["authUrl"].as_str().unwrap_or_default().to_string(),
        Err(_) => String::new(),
    };
    if !reply.as_ref().is_ok_and(|r| r["callbackExpected"] == true && !url.is_empty()) {
        let_exit(child, stdin, out);
        return reply.map(|_| McpSignIn { url, wait: None });
    }
    let server = server.to_string();
    let wait = tokio::spawn(async move {
        let connected = async {
            let mut n = 0;
            loop {
                tokio::time::sleep(Duration::from_secs(2)).await;
                n += 1;
                let status = control(&mut stdin, &mut out, &format!("s{n}"), json!({ "subtype": "mcp_status" })).await?;
                let listed = status["mcpServers"].as_array().into_iter().flatten().find(|s| s["name"] == server.as_str());
                match listed.and_then(|s| s["status"].as_str()) {
                    Some("connected") => return Ok(()),
                    Some("failed") => return Err(Error::Ai(listed.and_then(|s| s["error"].as_str()).unwrap_or("it could not connect").into())),
                    _ => {}
                }
            }
        };
        let done = tokio::time::timeout(SIGN_IN_WAIT, connected).await.unwrap_or_else(|_| Err(Error::Ai("nobody signed in within 10 minutes".into())));
        let_exit(child, stdin, out);
        done
    });
    Ok(McpSignIn { url, wait: Some(wait) })
}

/// Send Claude Code the control request `request` as `id`, and return its answer.
async fn control(stdin: &mut tokio::process::ChildStdin, out: &mut BufReader<tokio::process::ChildStdout>, id: &str, request: Value) -> Result<Value> {
    let line = json!({ "type": "control_request", "request_id": id, "request": request });
    stdin.write_all(format!("{line}\n").as_bytes()).await?;
    stdin.flush().await?;
    loop {
        let msg = read_message(out, false).await.map_err(|e| Error::Ai(format!("claude stopped: {e}")))?;
        let r = &msg["response"];
        if msg["type"] == "control_response" && r["request_id"] == id {
            return match r["subtype"].as_str() {
                Some("error") => Err(Error::Ai(r["error"].as_str().unwrap_or("claude refused").into())),
                _ => Ok(r["response"].clone()),
            };
        }
    }
}

/// One JSON-RPC message: after `Content-Length` headers when `framed`, else one line.
async fn read_message(r: &mut (impl AsyncBufRead + Unpin), framed: bool) -> Result<Value> {
    let mut len = None;
    loop {
        let mut line = String::new();
        if r.read_line(&mut line).await? == 0 {
            return Err(Error::Ai("end of output".into()));
        }
        if !framed && !line.trim().is_empty() {
            return Ok(serde_json::from_str(&line)?);
        }
        let line = line.trim_end().to_ascii_lowercase();
        if let Some(n) = line.strip_prefix("content-length:") {
            len = Some(n.trim().parse().map_err(|_| Error::Ai(format!("bad header {line}")))?);
        } else if line.is_empty() && framed {
            if let Some(n) = len {
                let mut buf = vec![0; n];
                r.read_exact(&mut buf).await?;
                return Ok(serde_json::from_slice(&buf)?);
            }
        }
    }
}

fn rpc_error(provider: &str, msg: &Value) -> Result<()> {
    match msg["error"]["message"].as_str() {
        Some(e) => {
            flag_signed_out(provider, e);
            Err(Error::Ai(format!("{provider}: {e}")))
        }
        None => Ok(()),
    }
}

fn strs(v: &Value) -> Vec<String> {
    v.as_array().into_iter().flatten().filter_map(|x| x.as_str().map(String::from)).collect()
}

/// `initialize`'s reply: aliases (`opus`, `fable`) become the model they run, `default` is dropped as a repeat.
/// `own` is `get_settings`'s: the model and effort a run without `--model` and `--effort` gets. An older CLI has no such request.
fn parse_claude_models(msg: &Value, own: &Value) -> Result<Vec<ModelInfo>> {
    let res = &msg["response"];
    if res["subtype"] == "error" {
        let e = res["error"].as_str().unwrap_or("initialize failed");
        flag_signed_out("claude", e);
        return Err(Error::Ai(format!("claude: {e}")));
    }
    let mut list: Vec<ModelInfo> = Vec::new();
    for m in res["response"]["models"].as_array().into_iter().flatten().filter(|m| m["value"] != "default") {
        let Some(id) = m["resolvedModel"].as_str().or(m["value"].as_str()) else { continue };
        if list.iter().any(|l| l.id == id) {
            continue;
        }
        let name = m["displayName"].as_str().unwrap_or(id);
        let label = if name.starts_with("Claude") || name == id { name.to_string() } else { format!("Claude {name}") };
        list.push(ModelInfo { id: id.into(), label, efforts: strs(&m["supportedEffortLevels"]), ..Default::default() });
    }
    let applied = &own["response"]["response"]["applied"];
    if let Some(m) = list.iter_mut().find(|m| applied["model"] == m.id.as_str()) {
        m.is_default = true;
        m.default_effort = applied["effort"].as_str().unwrap_or_default().into();
    }
    Ok(list)
}

/// `models.list`'s reply, without the models a policy turned off.
fn parse_copilot_models(msg: &Value) -> Result<Vec<ModelInfo>> {
    rpc_error("copilot", msg)?;
    let list = msg["result"]["models"].as_array().into_iter().flatten().filter(|m| m["policy"]["state"] != "disabled");
    Ok(list
        .filter_map(|m| {
            let id = m["id"].as_str()?;
            Some(ModelInfo { id: id.into(), label: m["name"].as_str().unwrap_or(id).into(), efforts: strs(&m["supportedReasoningEfforts"]), ..Default::default() })
        })
        .collect())
}

/// `model/list`'s reply, without the models Codex hides from its own picker. `own` is `config/read`'s: the model and effort
/// of the user's `config.toml` go before Codex's defaults. Without that reply, no default is claimed.
fn parse_codex_models(msg: &Value, own: &Value) -> Result<Vec<ModelInfo>> {
    rpc_error("codex", msg)?;
    let own = &own["result"]["config"];
    let list = msg["result"]["data"].as_array().into_iter().flatten().filter(|m| m["hidden"] != true);
    Ok(list
        .filter_map(|m| {
            let id = m["model"].as_str().or(m["id"].as_str())?;
            let efforts = m["supportedReasoningEfforts"].as_array().into_iter().flatten().filter_map(|e| e["reasoningEffort"].as_str().map(String::from)).collect();
            let is_default = own.is_object() && own["model"].as_str().map_or(m["isDefault"] == true, |x| x == id);
            let default_effort = own["model_reasoning_effort"].as_str().or(m["defaultReasoningEffort"].as_str()).filter(|_| own.is_object()).unwrap_or_default().into();
            Some(ModelInfo { id: id.into(), label: m["displayName"].as_str().unwrap_or(id).into(), efforts, is_default, default_effort })
        })
        .collect())
}

/// `ollama list` rows: `NAME  ID  SIZE  MODIFIED` under a header.
fn parse_ollama_models(out: &str) -> Vec<ModelInfo> {
    out.lines()
        .skip(1)
        .filter_map(|l| l.split_whitespace().next())
        .map(|id| ModelInfo { id: id.into(), label: id.into(), efforts: vec![], ..Default::default() })
        .collect()
}

/// agy lists a model once per effort level, as `<base>-<level>` labelled `<name> (<Level>)`. Two or more of those
/// become one model, `<base>`, that agy runs at a level with `--effort`. A line without a tab is a label, which
/// `--model` takes too.
fn parse_agy_models(out: &str) -> Vec<ModelInfo> {
    let rows: Vec<(&str, &str)> = out.lines().map(str::trim).filter(|l| !l.is_empty()).map(|l| l.split_once('\t').unwrap_or((l, l))).collect();
    fn level(id: &str) -> Option<(&str, &str)> {
        id.rsplit_once('-').filter(|(_, lv)| LEVELS.contains(lv))
    }
    let mut list: Vec<ModelInfo> = Vec::new();
    for (id, label) in &rows {
        let Some((base, lv)) = level(id).filter(|(base, _)| rows.iter().filter(|(i, _)| level(i).is_some_and(|(b, _)| b == *base)).count() > 1) else {
            list.push(ModelInfo { id: id.to_string(), label: label.to_string(), efforts: vec![], ..Default::default() });
            continue;
        };
        if let Some(m) = list.iter_mut().find(|m| m.id == base) {
            m.efforts.push(lv.into());
        } else {
            let name = label.rsplit_once(" (").map_or(*label, |(n, _)| n);
            list.push(ModelInfo { id: base.into(), label: name.into(), efforts: vec![lv.into()], ..Default::default() });
        }
    }
    for m in &mut list {
        m.efforts.sort_by_key(|e| LEVELS.iter().position(|l| l == e));
    }
    list
}

/// Look a binary up on PATH, the login shell's PATH, plus the usual install dirs a GUI app's PATH
/// misses on macOS.
pub fn which(bin: &str) -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    // nvm, or the line Codex.app adds to ~/.zshrc: read once at startup, so empty until then.
    dirs.extend_from_slice(crate::project_commands::login_dirs_now());
    if let Some(home) = dirs::home_dir() {
        for d in [".local/bin", ".claude/local", ".npm-global/bin", ".bun/bin", ".cargo/bin", ".volta/bin"] {
            dirs.push(home.join(d));
        }
    }
    for d in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
        dirs.push(PathBuf::from(d));
    }
    // The native Claude Code installer on Windows puts claude.exe in ~/.local/bin, npm puts a claude.cmd shim on PATH.
    let names = if cfg!(windows) { vec![format!("{bin}.exe"), format!("{bin}.cmd")] } else { vec![bin.to_string()] };
    first_file(&dirs, &names)
}

/// The first of `names` found in any of `dirs`: a later dir's .exe wins over an earlier dir's .cmd.
fn first_file(dirs: &[PathBuf], names: &[String]) -> Option<PathBuf> {
    names.iter().find_map(|n| dirs.iter().map(|d| d.join(n)).find(|p| p.is_file()))
}

/// The newest copy of Claude Code that Claude Desktop downloads for its Code tab, in a `claude-code/<version>/` folder.
// shortcut: undocumented layout, seen in Windows Desktop 4.4212 (Store build); check a Mac install if Mac users can't find it.
fn desktop_claude() -> Option<PathBuf> {
    let mut roots = vec![dirs::config_dir()?.join("Claude").join("claude-code")];
    // The Store (MSIX) build keeps it in %LOCALAPPDATA%\Claude-Data\claude_<package id>\claude-code.
    if let Some(local) = dirs::data_local_dir() {
        roots.extend(std::fs::read_dir(local.join("Claude-Data")).into_iter().flatten().flatten().map(|e| e.path().join("claude-code")));
    }
    newest_version(&roots, if cfg!(windows) { "claude.exe" } else { "claude" })
}

/// `file` in the highest `<root>/<version>/` folder, or a few folders below it:
/// `<version>/<hash>/claude.exe` on Windows, `claude.app/Contents/MacOS/claude` in a Mac app bundle.
fn newest_version(roots: &[PathBuf], file: &str) -> Option<PathBuf> {
    let version = |e: &std::fs::DirEntry| -> Vec<u64> { e.file_name().to_string_lossy().split('.').map(|n| n.parse().unwrap_or(0)).collect() };
    roots
        .iter()
        .flat_map(|r| std::fs::read_dir(r).into_iter().flatten().flatten())
        .filter_map(|e| Some((version(&e), find_file(&e.path(), file, 4)?)))
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, p)| p)
}

/// `name` in `dir` or up to `depth` folders below it.
fn find_file(dir: &Path, name: &str, depth: u8) -> Option<PathBuf> {
    let here = dir.join(name);
    if here.is_file() {
        return Some(here);
    }
    if depth == 0 {
        return None;
    }
    // file_type() does not follow symlinks, so a link loop can't recurse forever.
    std::fs::read_dir(dir).ok()?.flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).find_map(|e| find_file(&e.path(), name, depth - 1))
}

/// `bin` in a Mac app's Resources folder, where the ChatGPT (Codex until July 2026) and Ollama apps keep their CLI.
// shortcut: paths from 2026 reports, not checked on a Mac; look inside the bundles if Mac users can't find them.
fn mac_app(app: &str, bin: &str) -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let rel = format!("Applications/{app}.app/Contents/Resources/{bin}");
    std::iter::once(PathBuf::from("/")).chain(dirs::home_dir()).map(|d| d.join(&rel)).find(|p| p.is_file())
}

/// codex.exe in the ChatGPT app from the Microsoft Store (package OpenAI.Codex, seen at 26.1029).
/// Its folder name holds the version and a limited user can't list WindowsApps, so the folder comes from the registry.
#[cfg(windows)]
fn store_codex() -> Option<PathBuf> {
    let packages = windows_registry::CURRENT_USER
        .open(r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages")
        .ok()?;
    // A local: as the tail expression, the key iterator would outlive `packages`.
    let found = packages
        .keys()
        .ok()?
        .filter(|k| k.starts_with("OpenAI.Codex_"))
        .filter_map(|k| packages.open(&k).ok()?.get_string("PackageRootFolder").ok())
        .map(|root| PathBuf::from(root).join(r"app\resources\codex.exe"))
        .find(|p| p.is_file());
    found
}

#[cfg(not(windows))]
fn store_codex() -> Option<PathBuf> {
    None
}

/// Where `gh copilot` downloads the Copilot CLI when `copilot` isn't on PATH: `copilot` in gh's data dir.
fn gh_copilot() -> Option<PathBuf> {
    let data = match std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
        Some(x) => PathBuf::from(x).join("gh"),
        None if cfg!(windows) => dirs::data_local_dir()?.join("GitHub CLI"),
        None => dirs::home_dir()?.join(".local").join("share").join("gh"),
    };
    Some(data.join("copilot").join(if cfg!(windows) { "copilot.exe" } else { "copilot" })).filter(|p| p.is_file())
}

/// Run a one-shot completion.
pub async fn complete(r: &Resolved, prompt: &str, cwd: Option<&Path>) -> Result<String> {
    let text = match r.method {
        ConnectMethod::Cli => {
            warm(&r.provider).await;
            complete_cli(r, prompt, cwd).await?
        }
        ConnectMethod::Api => complete_api(r, prompt).await?,
    };
    Ok(clean(&text))
}

/// The provider's CLI binary name and its location: on PATH, or the copy a desktop app or `gh copilot` keeps off it.
/// Set on every AI CLI the app runs, which passes it on to its MCP servers (but Codex): the Gitnetix MCP server then
/// knows the session is the app's own, not one you run in a terminal (bin/mcp.rs).
pub const RUN_BY_APP: &str = "GITNETIX_AGENT";

pub fn cli_path(provider: &str) -> Result<(&'static str, PathBuf)> {
    let info = provider_info(provider)?;
    let bin = info.bin.ok_or_else(|| Error::Unsupported(msg!("{name} has no CLI", name = info.name)))?;
    let found = which(bin).or_else(|| match bin {
        "claude" => desktop_claude(),
        "codex" => mac_app("ChatGPT", bin).or_else(|| mac_app("Codex", bin)).or_else(store_codex),
        "ollama" => mac_app("Ollama", bin),
        "copilot" => gh_copilot(),
        _ => None,
    });
    if let Some(path) = found {
        return Ok((bin, path));
    }
    // Gemini CLI stopped serving individual Google accounts on 2026-06-18; paid API keys still work with it.
    if let Some(path) = (bin == "agy").then(|| which("gemini")).flatten() {
        return Ok(("gemini", path));
    }
    Err(Error::NotConnected(msg!("`{bin}` not found on your PATH", bin)))
}

async fn complete_cli(r: &Resolved, prompt: &str, cwd: Option<&Path>) -> Result<String> {
    let (bin, path) = cli_path(&r.provider)?;
    let effort = cli_effort(r);
    let mut cmd = Command::new(path);
    crate::shell::without_appimage(cmd.as_std_mut()).env(RUN_BY_APP, "1");
    // No working dir: a folder that always exists. The app's own can be a worktree deleted since (Claude Code then refuses to start).
    cmd.current_dir(cwd.map_or_else(std::env::temp_dir, Path::to_path_buf));
    // Prompt goes through stdin when the CLI supports it: diffs can be large.
    let via_stdin = match r.provider.as_str() {
        "claude" => {
            cmd.args(["-p", "--output-format", "text"]);
            if !r.model.is_empty() {
                cmd.args(["--model", &r.model]);
            }
            if !effort.is_empty() {
                cmd.args(["--effort", &effort]);
            }
            // No working dir = text in, text out: without tools, MCP, skills, hooks and Claude Code's own prompt, each call starts ~0.9 s sooner and sends ~30k fewer tokens.
            if cwd.is_none() {
                cmd.args(["--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--settings", r#"{"disableAllHooks":true}"#]);
                cmd.args(["--system-prompt", "Follow the user's instructions exactly."]);
            }
            true
        }
        "codex" => {
            cmd.args(["exec", "--skip-git-repo-check"]);
            if !r.model.is_empty() {
                cmd.args(["-m", &r.model]);
            }
            if !effort.is_empty() {
                cmd.args(["-c", &format!("model_reasoning_effort={effort}")]);
            }
            cmd.arg("-");
            true
        }
        "ollama" => {
            let model = if r.model.is_empty() { "llama3.2" } else { r.model.as_str() };
            cmd.args(["run", model]);
            true
        }
        "gemini" if bin == "agy" => {
            if !r.model.is_empty() {
                cmd.args(["--model", &r.model]);
            }
            if !effort.is_empty() {
                cmd.args(["--effort", &effort]);
            }
            cmd.args(["--disable-slash-commands", "-p", prompt]);
            false
        }
        "gemini" => {
            if !r.model.is_empty() {
                cmd.args(["-m", &r.model]);
            }
            cmd.args(["-p", prompt]);
            false
        }
        "copilot" => {
            if !r.model.is_empty() {
                cmd.args(["--model", &r.model]);
            }
            if !effort.is_empty() {
                cmd.args(["--reasoning-effort", &effort]);
            }
            // No working dir = text in, text out, as for claude. With tools, Copilot spent a whole extra answer searching for
            // the file the prompt already holds. A tool name that doesn't exist leaves no tools (an empty list leaves them all),
            // and `-s` keeps the notice Copilot prints about it out of the answer.
            // shortcut: relies on Copilot 1.0.109 warning, not failing, on an unknown tool name; use a no-tools flag if one comes.
            if cwd.is_none() {
                cmd.args(["-s", "--available-tools=none", "--disable-builtin-mcps", "--no-custom-instructions"]);
            }
            cmd.args(["-p", prompt]);
            false
        }
        other => return Err(Error::Unsupported(msg!("CLI for {other}", other))),
    };
    cmd.stdin(if via_stdin { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd.spawn()?;
    if via_stdin {
        let mut stdin = child.stdin.take().expect("piped stdin");
        stdin.write_all(prompt.as_bytes()).await?;
        drop(stdin);
    }
    let out = tokio::time::timeout(Duration::from_secs(600), child.wait_with_output())
        .await
        .map_err(|_| Error::Ai(format!("{bin} timed out after 10 minutes")))??;
    if !out.status.success() {
        let (said, err) = (String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        let msg = failure(&r.provider, &said, &err);
        flag_signed_out(&r.provider, msg);
        return Err(Error::Ai(format!("{bin}: {msg}")));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Why a one-shot run of `provider`'s CLI failed, from what it printed. Claude Code says it on stdout, and stderr may
/// hold only warnings, such as a sign-in about to end. The others say it on stderr.
fn failure<'a>(provider: &str, stdout: &'a str, stderr: &'a str) -> &'a str {
    let (first, second) = if provider == "claude" { (stdout, stderr) } else { (stderr, stdout) };
    if first.trim().is_empty() { second.trim() } else { first.trim() }
}

/// The CLI says its own sign-in expired or is missing: signing in again fixes it.
/// Claude Code prints "Failed to authenticate: ..." or "Not logged in · Please run /login",
/// Copilot "Not authenticated. Please authenticate first.".
fn signed_out(msg: &str) -> bool {
    let m = msg.to_lowercase();
    m.contains("failed to authenticate") || m.contains("please run /login") || m.contains("please authenticate first")
}

/// Ask the UIs to offer signing in again when `msg`, an error of `provider`'s CLI, says its sign-in expired.
pub fn flag_signed_out(provider: &str, msg: &str) {
    if signed_out(msg) {
        crate::log::emit(Event::AiSignedOut { provider: provider.into() });
    }
}

/// Model calls can run for minutes.
fn http(method: reqwest::Method, url: impl reqwest::IntoUrl) -> reqwest::RequestBuilder {
    crate::net::client().request(method, url).timeout(Duration::from_secs(600))
}

async fn complete_api(r: &Resolved, prompt: &str) -> Result<String> {
    let key = secrets::require(&secrets::ai_key(&r.provider), &format!("No API key saved for {}", r.provider))?;
    match r.provider.as_str() {
        "claude" => anthropic(&key, r, prompt).await,
        "codex" => openai_compat("https://api.openai.com/v1", &key, r, prompt).await,
        "gemini" => openai_compat("https://generativelanguage.googleapis.com/v1beta/openai", &key, r, prompt).await,
        "mistral" => openai_compat("https://api.mistral.ai/v1", &key, r, prompt).await,
        "other" => {
            let base = r.base_url.clone().filter(|s| !s.is_empty()).ok_or_else(|| Error::Invalid(msg!("Base URL is required")))?;
            openai_compat(base.trim_end_matches('/'), &key, r, prompt).await
        }
        other => Err(Error::Unsupported(msg!("API for {other}", other))),
    }
}

/// Claude Messages API over raw HTTP (no official Rust SDK).
async fn anthropic(key: &str, r: &Resolved, prompt: &str) -> Result<String> {
    let model = if r.model.is_empty() { "claude-opus-5-5" } else { r.model.as_str() };
    let mut body = json!({
        "model": model,
        "max_tokens": 16000,
        "messages": [{ "role": "user", "content": prompt }],
    });
    if !r.effort.is_empty() {
        body["output_config"] = json!({ "effort": r.effort });
    }
    let mut req = http(reqwest::Method::POST, "https://api.anthropic.com/v1/messages")
        .header("x-api-key", key)
        .header("anthropic-version", "2023-06-01")
        .header("content-type", "application/json");
    // Server-side fallback when a safety classifier declines the request.
    if matches!(model, "claude-opus-5-6" | "claude-opus-5-5" | "claude-sonnet-5-6" | "claude-sonnet-5-5" | "claude-fable-5-2" | "claude-fable-5-1") {
        body["fallbacks"] = json!("default");
        req = req.header("anthropic-beta", "server-side-fallback-2026-07-01");
    }
    let res = req.json(&body).send().await?;
    let status = res.status();
    let v: Value = res.json().await?;
    if !status.is_success() {
        let msg = v["error"]["message"].as_str().unwrap_or("request failed");
        return Err(Error::Ai(format!("Claude API {status}: {msg}")));
    }
    if v["stop_reason"] == "refusal" {
        let why = v["stop_details"]["explanation"].as_str().unwrap_or("declined");
        return Err(Error::Ai(format!("Claude declined the request: {why}")));
    }
    let text: String = v["content"]
        .as_array()
        .map(|blocks| blocks.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join(""))
        .unwrap_or_default();
    if text.trim().is_empty() {
        return Err(Error::Ai("Claude returned no text".into()));
    }
    Ok(text)
}

async fn openai_compat(base: &str, key: &str, r: &Resolved, prompt: &str) -> Result<String> {
    if r.model.is_empty() {
        return Err(Error::Invalid(msg!("Pick a model id for this provider in AI setup")));
    }
    let mut body = json!({ "model": r.model, "messages": [{ "role": "user", "content": prompt }] });
    // Only for providers with an effort setting: routing keeps the old effort when a task moves to another provider.
    if !r.effort.is_empty() && provider_info(&r.provider).is_ok_and(|p| p.effort) {
        body["reasoning_effort"] = json!(r.effort);
    }
    let res = http(reqwest::Method::POST, format!("{base}/chat/completions"))
        .bearer_auth(key)
        .json(&body)
        .send()
        .await?;
    let status = res.status();
    let v: Value = res.json().await?;
    if !status.is_success() {
        let msg = v["error"]["message"].as_str().map(String::from).unwrap_or_else(|| v.to_string());
        return Err(Error::Ai(format!("{} API {status}: {msg}", r.provider)));
    }
    v["choices"][0]["message"]["content"]
        .as_str()
        .map(String::from)
        .ok_or_else(|| Error::Ai("empty completion".into()))
}

/// Strip wrapping code fences and surrounding whitespace models sometimes add.
pub fn clean(s: &str) -> String {
    let t = s.trim();
    if let Some(rest) = t.strip_prefix("```") {
        let rest = rest.split_once('\n').map(|(_, b)| b).unwrap_or("");
        if let Some(inner) = rest.strip_suffix("```") {
            return inner.trim().to_string();
        }
    }
    t.to_string()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub id: String,
    /// connected | detected | none
    pub status: String,
    pub cli_path: Option<String>,
    /// The CLI found: `gemini` when Antigravity's `agy` is missing.
    pub cli_bin: Option<String>,
    pub has_key: bool,
}

pub fn status(cfg: &AiConfig, id: &str) -> Result<ProviderStatus> {
    provider_info(id)?;
    let conf = cfg.providers.get(id);
    let (cli_bin, cli_path) = cli_path(id).ok().map(|(b, p)| (b.to_string(), p.to_string_lossy().to_string())).unzip();
    let has_key = secrets::get(&secrets::ai_key(id)).ok().flatten().is_some_and(|k| !k.is_empty());
    let status = match conf {
        Some(c) if c.connected => "connected",
        Some(c) if c.method == ConnectMethod::Api && has_key => "connected",
        _ if cli_path.is_some() => "detected",
        _ => "none",
    };
    Ok(ProviderStatus { id: id.into(), status: status.into(), cli_path, cli_bin, has_key })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_models_from_initialize() {
        let msg = json!({ "type": "control_response", "response": { "subtype": "success", "request_id": "1", "response": { "models": [
            { "value": "default", "resolvedModel": "claude-opus-5-5", "displayName": "Default (recommended)", "supportedEffortLevels": ["low", "max"] },
            { "value": "opus", "resolvedModel": "claude-opus-5-5", "displayName": "Opus 5.5", "supportedEffortLevels": ["low", "max"] },
            { "value": "fable", "resolvedModel": "claude-fable-5-2", "displayName": "Fable 5.2", "supportedEffortLevels": ["low", "high"] },
            { "value": "claude-haiku-4-5-20251001", "resolvedModel": "claude-haiku-4-5-20251001", "displayName": "Haiku 4.5" },
        ] } } });
        let own = json!({ "type": "control_response", "response": { "subtype": "success", "request_id": "1", "response": { "applied": { "model": "claude-fable-5-2", "effort": "high" } } } });
        let list = parse_claude_models(&msg, &own).unwrap();
        // The model the user's settings pick, not the account's `default`.
        assert_eq!(list.iter().filter(|m| m.is_default).map(|m| (m.id.as_str(), m.default_effort.as_str())).collect::<Vec<_>>(), [("claude-fable-5-2", "high")]);
        // An older CLI answers `get_settings` with an error: no default is claimed.
        let old = json!({ "type": "control_response", "response": { "subtype": "error", "request_id": "1", "error": "Unsupported control request" } });
        assert!(!parse_claude_models(&msg, &old).unwrap().iter().any(|m| m.is_default));
        let got: Vec<_> = list.iter().map(|m| (m.id.as_str(), m.label.as_str(), m.efforts.join(","))).collect();
        assert_eq!(got, [
            ("claude-opus-5-5", "Claude Opus 5.5", "low,max".to_string()),
            ("claude-fable-5-2", "Claude Fable 5.2", "low,high".to_string()),
            ("claude-haiku-4-5-20251001", "Claude Haiku 4.5", String::new()),
        ]);
        let err = json!({ "type": "control_response", "response": { "subtype": "error", "request_id": "1", "error": "boom" } });
        assert!(parse_claude_models(&err, &Value::Null).is_err());
    }

    #[test]
    fn reads_ollama_list() {
        let out = "NAME                ID              SIZE      MODIFIED\nllama3.2:latest     a80c4f17acd5    2.0 GB    2 weeks ago\nqwen3-coder:30b     06c1097efce0    18 GB     3 days ago\n";
        let ids: Vec<_> = parse_ollama_models(out).into_iter().map(|m| m.id).collect();
        assert_eq!(ids, ["llama3.2:latest", "qwen3-coder:30b"]);
        assert!(parse_ollama_models("NAME    ID    SIZE    MODIFIED\n").is_empty());
    }

    #[test]
    fn strips_fences() {
        assert_eq!(clean("```text\nfeat: x\n```"), "feat: x");
        assert_eq!(clean("  feat: y \n"), "feat: y");
    }

    #[test]
    fn exe_beats_cmd_shim() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        std::fs::write(a.path().join("claude.cmd"), "").unwrap();
        std::fs::write(b.path().join("claude.exe"), "").unwrap();
        let dirs = [a.path().to_path_buf(), b.path().to_path_buf()];
        let names = ["claude.exe".to_string(), "claude.cmd".to_string()];
        assert_eq!(first_file(&dirs, &names), Some(b.path().join("claude.exe")));
        std::fs::remove_file(b.path().join("claude.exe")).unwrap();
        assert_eq!(first_file(&dirs, &names), Some(a.path().join("claude.cmd")));
    }

    #[test]
    fn picks_newest_desktop_copy() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let put = |p: PathBuf| {
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, "").unwrap();
            p
        };
        put(a.path().join("2.1.99").join("claude"));
        std::fs::create_dir(a.path().join("2.2.0-empty")).unwrap();
        // Windows Store Desktop: <version>/<hash>/claude.exe. Mac Desktop: claude.app/Contents/MacOS/claude.
        let hashed = put(b.path().join("2.1.309").join("9078b9c1d466").join("claude"));
        let roots = [a.path().to_path_buf(), b.path().to_path_buf(), a.path().join("missing")];
        assert_eq!(newest_version(&roots, "claude"), Some(hashed));
        let bundle = put(a.path().join("2.1.310").join("claude.app").join("Contents").join("MacOS").join("claude"));
        assert_eq!(newest_version(&roots, "claude"), Some(bundle));
        assert_eq!(newest_version(&roots[2..], "claude"), None);
    }

    #[test]
    fn routes_tasks() {
        let cfg = AiConfig::default();
        let r = resolve(&cfg, "commit", None).unwrap();
        assert_eq!(r.model, "claude-haiku-5-5");
        let r = resolve(&cfg, "commit", Some("claude-opus-5-5")).unwrap();
        assert_eq!(r.model, "claude-opus-5-5");
    }

    #[test]
    fn fits_a_templates_claude_model_to_the_provider() {
        // A release template kept Claude's `claude-haiku-5-5` after AI setup moved to Copilot.
        let mut cfg = AiConfig::default();
        cfg.default_provider = "copilot".into();
        cfg.providers.insert("copilot".into(), ProviderConf { model: "gpt-5.6-sol".into(), ..Default::default() });
        cfg.providers.insert("mistral".into(), ProviderConf::default());
        cfg.routing.insert("release".into(), Route { provider: Some("copilot".into()), model: Some("claude-sonnet-5.5".into()), ..Default::default() });
        // A provider whose list is unknown gets the model as typed.
        let mistral = Route { provider: Some("mistral".into()), ..Default::default() };
        assert_eq!(resolve_route(&cfg, mistral, Some("claude-haiku-5-5")).unwrap().model, "claude-haiku-5-5");
        let list = ["claude-haiku-5.5", "claude-sonnet-5.5"].map(|id| ModelInfo { id: id.into(), label: id.into(), efforts: vec![], ..Default::default() }).to_vec();
        LISTED.lock().unwrap().insert("copilot".into(), (Instant::now(), list));
        assert_eq!(resolve(&cfg, "release", Some("claude-haiku-5-5")).unwrap().model, "claude-haiku-5.5");
        // A model Copilot lacks: the route's, then the provider's.
        assert_eq!(resolve(&cfg, "release", Some("claude-fable-5-2")).unwrap().model, "claude-sonnet-5.5");
        cfg.routing.remove("release");
        assert_eq!(resolve(&cfg, "release", Some("claude-fable-5-2")).unwrap().model, "gpt-5.6-sol");
        // Claude's own list still takes its ids.
        assert_eq!(resolve(&AiConfig::default(), "release", Some("claude-haiku-5-5")).unwrap().model, "claude-haiku-5-5");
    }

    #[test]
    fn recommends_claudes_models_wherever_the_provider_has_them() {
        let claude = recommended("claude", &[]);
        assert_eq!(claude, AiConfig::default().routing);
        // Copilot names them with a dot, and its Haiku takes no effort.
        let copilot = [
            ModelInfo { id: "claude-haiku-5.5".into(), label: "Claude Haiku 5.5".into(), efforts: vec![], ..Default::default() },
            ModelInfo { id: "claude-opus-5.5".into(), label: "Claude Opus 5.5".into(), efforts: vec!["medium".into(), "xhigh".into()], ..Default::default() },
            ModelInfo { id: "gpt-5.6-sol".into(), label: "GPT-5.6 Sol".into(), efforts: vec!["xhigh".into()], ..Default::default() },
        ];
        let r = recommended("copilot", &copilot);
        let commit = Route { provider: Some("copilot".into()), model: Some("claude-haiku-5.5".into()), ..Default::default() };
        assert_eq!(r["commit"], commit);
        assert_eq!((r["agent"].model.as_deref(), r["agent"].effort.as_deref()), (Some("claude-opus-5.5"), Some("xhigh")));
        // No Sonnet: those tasks run Copilot's own model.
        assert!(!r.contains_key("pr") && !r.contains_key("conflict"), "{r:?}");
        assert!(recommended("codex", &copilot[2..]).is_empty());
    }

    #[test]
    fn reads_copilot_models() {
        // Trimmed from Copilot CLI 1.0.101's `models.list`.
        let msg = json!({ "jsonrpc": "2.0", "id": 1, "result": { "models": [
            { "id": "auto", "name": "Auto", "capabilities": {} },
            { "id": "gpt-5.6-sol", "name": "GPT-5.6 Sol", "policy": { "state": "enabled" }, "supportedReasoningEfforts": ["none", "low", "medium", "high", "xhigh", "max"] },
            { "id": "claude-haiku-4.5", "name": "Claude Haiku 4.5", "policy": { "state": "enabled" } },
            { "id": "grok-4.7", "name": "Grok 4.7", "supportedReasoningEfforts": ["low", "medium", "high", "xhigh"] },
            { "id": "gpt-old", "name": "GPT Old", "policy": { "state": "disabled" } },
        ] } });
        let list = parse_copilot_models(&msg).unwrap();
        let ids: Vec<_> = list.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["auto", "gpt-5.6-sol", "claude-haiku-4.5", "grok-4.7"]);
        assert_eq!(list[1].label, "GPT-5.6 Sol");
        assert_eq!(list[1].efforts[0], "none");
        assert!(list[2].efforts.is_empty());
        assert!(parse_copilot_models(&json!({ "id": 1, "error": { "code": -32603, "message": "Not authenticated" } })).is_err());

        assert_eq!(fit_effort(&list, "grok-4.7", "max", true), "");
        assert_eq!(fit_effort(&list, "grok-4.7", "xhigh", true), "xhigh");
        assert_eq!(fit_effort(&list, "claude-haiku-4.5", "medium", true), "");
        // A model it doesn't know keeps the effort asked, unless the provider only takes effort for listed models.
        assert_eq!(fit_effort(&list, "gpt-9", "max", true), "max");
        assert_eq!(fit_effort(&list, "gpt-9", "max", false), "");
    }

    #[test]
    fn reads_codex_models() {
        // Trimmed from Codex CLI 0.167's `model/list`.
        let msg = json!({ "id": 1, "result": { "nextCursor": null, "data": [
            { "id": "gpt-6.1-sol", "model": "gpt-6.1-sol", "displayName": "GPT-6.1-Sol", "hidden": false, "isDefault": true, "defaultReasoningEffort": "low",
              "supportedReasoningEfforts": [{ "reasoningEffort": "low", "description": "" }, { "reasoningEffort": "ultra", "description": "" }] },
            { "id": "gpt-5.5", "model": "gpt-5.5", "displayName": "GPT-5.5", "hidden": false, "isDefault": false, "defaultReasoningEffort": "medium", "supportedReasoningEfforts": [] },
            { "id": "internal", "model": "internal", "displayName": "Internal", "hidden": true, "isDefault": false, "defaultReasoningEffort": "medium", "supportedReasoningEfforts": [] },
        ] } });
        let list = parse_codex_models(&msg, &Value::Null).unwrap();
        assert_eq!(list.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["gpt-6.1-sol", "gpt-5.5"]);
        assert_eq!(list[0].label, "GPT-6.1-Sol");
        assert_eq!(list[0].efforts, ["low", "ultra"]);
        assert!(parse_codex_models(&json!({ "id": 1, "error": { "code": -32600, "message": "Not initialized" } }), &Value::Null).is_err());
        let defaults = |own: Value| parse_codex_models(&msg, &own).unwrap().into_iter().map(|m| (m.is_default, m.default_effort)).collect::<Vec<_>>();
        // Codex's own defaults, the ones of `config.toml` over them, and none claimed when it can't be read.
        assert_eq!(defaults(json!({ "id": 1, "result": { "config": { "model": null, "model_reasoning_effort": null } } })), [(true, "low".into()), (false, "medium".into())]);
        assert_eq!(defaults(json!({ "id": 1, "result": { "config": { "model": "gpt-5.5", "model_reasoning_effort": "high" } } })), [(false, "high".into()), (true, "high".into())]);
        assert_eq!(defaults(Value::Null), [(false, String::new()), (false, String::new())]);
    }

    #[test]
    fn groups_agy_effort_variants() {
        // `agy models` from Antigravity CLI 1.5.
        let out = "gemini-3.8-flash-high\tGemini 3.8 Flash (High)\ngemini-3.8-flash-medium\tGemini 3.8 Flash (Medium)\n\
                   gemini-3.8-flash-low\tGemini 3.8 Flash (Low)\nclaude-opus-4-6-thinking\tClaude Opus 4.6 (Thinking)\n\
                   gpt-oss-120b-medium\tGPT-OSS 120B (Medium)\n";
        let list = parse_agy_models(out);
        let rows: Vec<_> = list.iter().map(|m| (m.id.as_str(), m.label.as_str(), m.efforts.join(","))).collect();
        assert_eq!(rows, [
            ("gemini-3.8-flash", "Gemini 3.8 Flash", "low,medium,high".to_string()),
            ("claude-opus-4-6-thinking", "Claude Opus 4.6 (Thinking)", String::new()),
            // One level alone stays the model it names.
            ("gpt-oss-120b-medium", "GPT-OSS 120B (Medium)", String::new()),
        ]);
        // Signed out, agy prints labels only, which `--model` also takes.
        assert_eq!(parse_agy_models("Claude Sonnet 4.6 (Thinking)\n")[0].id, "Claude Sonnet 4.6 (Thinking)");
        // Gemini takes effort only for a model listed with it.
        assert_eq!(fit_effort(&list, "gemini-3.8-flash", "high", false), "high");
        assert_eq!(fit_effort(&list, "gemini-3.8-flash", "max", false), "");
        assert_eq!(fit_effort(&list, "claude-opus-4-6-thinking", "medium", false), "");
    }

    #[test]
    fn a_claude_warning_does_not_hide_why_it_failed() {
        let limit = "You've hit your 5-hour limit · resets 6:10am (America/Toronto)\n";
        let warning = "Warning: this sign-in ends between 2026-12-28 and 2026-12-31 (in 3 days at the earliest).\n";
        assert_eq!(failure("claude", limit, warning), limit.trim());
        // A bad option leaves stdout empty.
        assert_eq!(failure("claude", "\n", "error: unknown option '--nope'\n"), "error: unknown option '--nope'");
        assert_eq!(failure("codex", "partial answer", "ERROR: usage limit"), "ERROR: usage limit");
        assert_eq!(failure("codex", "said here", ""), "said here");
    }

    #[test]
    fn spots_an_expired_sign_in() {
        assert!(signed_out("Failed to authenticate: OAuth session expired and could not be refreshed"));
        assert!(signed_out("Not logged in · Please run /login"));
        assert!(signed_out("Request models.list failed with message: Not authenticated. Please authenticate first."));
        // A tool the agent ran that isn't signed in is not the CLI's own sign-in.
        assert!(!signed_out("You are not logged into any GitHub hosts. Run gh auth login to authenticate."));
        assert!(!signed_out("API Error: 529 overloaded"));
    }
}
