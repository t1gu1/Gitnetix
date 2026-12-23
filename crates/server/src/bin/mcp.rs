//! MCP server (stdio) exposing every Gitnetix action as a tool.
//!
//! It forwards tool calls to the running app's companion API, so agents see
//! the same projects, releases and live agent sessions as the window.
//!
//! Claude Code: `claude mcp add gitnetix -- gitnetix-mcp`

use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::process::Stdio;

use gitnetix_core::rpc::METHODS;
use gitnetix_core::store::{active_config_path, data_dir, Config};
use serde_json::{json, Map, Value};

const INSTRUCTIONS: &str = "Gitnetix manages release-centric Git work: releases (release/x.y.z branches), features and fixes inside them, worktrees, AI agents, PRs, tickets, release notes and analytics. Call projects_list first to get a projectId.
- New work with its own agent: items_create with where \"worktree\" and startAgent true makes the branch, its worktree and the agent at once; agents_start does it on an existing branch. agents_wait waits for its reply, agents_message follows up.
- app_open shows the window on an agent's chat (agentId), a PR, a ticket or a page, and starts the app when it is closed.
- Claude Code, Copilot, Codex and Antigravity sessions run in a terminal with this server loaded show in Gitnetix as agents of their worktree.";

fn tool_name(method: &str) -> String {
    method.replace('.', "_")
}

fn method_name(tool: &str) -> Option<&'static str> {
    METHODS.iter().map(|(m, _, _)| *m).find(|m| tool_name(m) == tool)
}

/// The params a method lists (`"projectId, branch?, paths: string[]"`) as its tool's input schema: a property each, the
/// ones without `?` required; one of a few alternatives (`a or b`) is never required. Types stay open, but for `string[]`.
/// What follows a name is its description.
fn input_schema(params: &str) -> Value {
    let (mut props, mut required) = (Map::new(), Vec::new());
    // Split at the commas outside brackets: `git?: {name, email}` is one param.
    let (mut parts, mut depth, mut start) = (Vec::new(), 0i32, 0);
    for (i, c) in params.char_indices() {
        match c {
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => depth -= 1,
            ',' if depth == 0 => {
                parts.push(&params[start..i]);
                start = i + 1;
            }
            _ => {}
        }
    }
    parts.push(&params[start..]);
    for part in parts.iter().map(|p| p.trim()) {
        let name: String = part.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
        if name.is_empty() {
            continue;
        }
        let rest = part[name.len()..].trim_start();
        let optional = rest.starts_with('?') || rest.contains(" or ");
        let rest = rest.trim_start_matches('?').trim_start_matches(':').trim();
        let mut prop = Map::new();
        if rest.starts_with("string[]") {
            prop.insert("type".into(), json!("array"));
            prop.insert("items".into(), json!({ "type": "string" }));
        }
        if !rest.is_empty() {
            prop.insert("description".into(), json!(rest));
        }
        if !optional {
            required.push(name.clone());
        }
        props.insert(name, Value::Object(prop));
    }
    json!({ "type": "object", "properties": props, "required": required, "additionalProperties": true })
}

fn tools() -> Value {
    let list: Vec<Value> = METHODS
        .iter()
        .map(|(m, d, p)| {
            let desc = if p.is_empty() { d.to_string() } else { format!("{d}. Params: {p}") };
            json!({ "name": tool_name(m), "description": desc, "inputSchema": input_schema(p) })
        })
        .collect();
    json!({ "tools": list })
}

fn load_config() -> anyhow::Result<Config> {
    let raw = std::fs::read_to_string(active_config_path(&data_dir()))
        .map_err(|_| anyhow::anyhow!("Gitnetix config not found. Open the app once first."))?;
    Ok(serde_json::from_str(&raw)?)
}

async fn forward(http: &reqwest::Client, method: &str, params: Value) -> Result<Value, String> {
    let cfg = load_config().map_err(|e| e.to_string())?;
    let url = format!("http://127.0.0.1:{}/rpc", cfg.server.port);
    let res = http
        .post(url)
        .bearer_auth(&cfg.server.token)
        // The engine's errors in English for the agent, whatever the app's language.
        .header("x-gitnetix-lang", "en")
        .json(&json!({ "method": method, "params": params }))
        .send()
        .await
        .map_err(|_| "Gitnetix is not running (app_open starts it), or its companion API is off in the menu, under Companion & MCP.".to_string())?;
    let ok = res.status().is_success();
    let v: Value = res.json().await.map_err(|e| e.to_string())?;
    if ok {
        Ok(v)
    } else {
        Err(v["message"].as_str().unwrap_or("error").to_string())
    }
}

/// Whether the app's companion API answers.
async fn running(http: &reqwest::Client) -> bool {
    let Ok(cfg) = load_config() else { return false };
    http.get(format!("http://127.0.0.1:{}/health", cfg.server.port)).send().await.is_ok_and(|r| r.status().is_success())
}

/// Starts the app the user last opened (its path is saved in `app-path` at each start) and waits for its companion API.
async fn launch(http: &reqwest::Client) -> Result<(), String> {
    let path = std::fs::read_to_string(data_dir().join("app-path")).map_err(|_| "Gitnetix is not running. Open it once by hand: then app_open can start it.".to_string())?;
    let mut cmd = std::process::Command::new(path.trim());
    // Its output must not reach this server's stdout, which is the MCP channel.
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // Claude Code's variables would have the app's own agents refuse to start, as if inside another Claude Code session.
    for (k, _) in std::env::vars_os().filter(|(k, _)| k.to_string_lossy().starts_with("CLAUDE")) {
        cmd.env_remove(k);
    }
    // Out of the CLI's process group: a Ctrl+C there must not quit the app.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0000_0008 | 0x0000_0200); // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    cmd.spawn().map_err(|e| format!("Could not start Gitnetix ({}): {e}", path.trim()))?;
    for _ in 0..60 {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        if running(http).await {
            return Ok(());
        }
    }
    Err("Gitnetix started, but its companion API did not answer: turn it on in the menu, under Companion & MCP.".into())
}

/// The CLI session this server runs for, when you run it yourself in a terminal (or an editor): the app shows it as an
/// agent while this server says it is open. `client` is the name the CLI gave in `initialize`, which tells it apart: a
/// Claude Code variable inherited from a terminal Claude Code opened says nothing of the CLI this server runs under.
/// The AI CLIs the app runs carry its mark and are shown already; Codex hides it from its MCP servers, and the app leaves
/// its `codex exec` runs out instead.
fn terminal_session(client: &str) -> Option<Value> {
    if std::env::var_os(gitnetix_core::ai::RUN_BY_APP).is_some() {
        return None;
    }
    let var = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    let dir = |k: &str, default: &str| var(k).map(PathBuf::from).or_else(|| dirs::home_dir().map(|h| h.join(default)));
    // Codex and Antigravity name no session to their MCP servers: this server's own id stands for it.
    let own = gitnetix_core::store::new_id;
    let (cli, session, dir) = match client {
        "claude-code" if !var("CLAUDE_CODE_ENTRYPOINT").is_some_and(|e| e.starts_with("sdk")) => ("claude", var("CLAUDE_CODE_SESSION_ID")?, dir("CLAUDE_CONFIG_DIR", ".claude")?),
        "copilot-cli" => ("copilot", var("COPILOT_AGENT_SESSION_ID")?, dir("COPILOT_HOME", ".copilot")?),
        // Codex passes its MCP servers a few variables only: CODEX_HOME rarely comes through.
        "codex-mcp-client" => ("codex", own(), dir("CODEX_HOME", ".codex")?),
        "antigravity-client" => ("agy", own(), dirs::home_dir()?.join(".gemini/antigravity-cli")),
        _ => return None,
    };
    let cwd = var("CLAUDE_PROJECT_DIR").filter(|_| cli == "claude").map(PathBuf::from).or_else(|| std::env::current_dir().ok())?;
    let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64;
    Some(json!({ "cli": cli, "session": session, "cwd": cwd, "dir": dir, "since": since }))
}

async fn call_tool(http: &reqwest::Client, params: &Value) -> Result<Value, (i64, String)> {
    let name = params["name"].as_str().unwrap_or("");
    let m = method_name(name).ok_or_else(|| (-32602, format!("unknown tool {name}")))?;
    let started = if m == "app.open" && !running(http).await { launch(http).await } else { Ok(()) };
    let text = match started {
        Ok(()) => forward(http, m, params["arguments"].clone()).await.map(|v| serde_json::to_string_pretty(&v).unwrap_or_default()),
        Err(e) => Err(e),
    };
    Ok(match text {
        Ok(t) => json!({ "content": [{ "type": "text", "text": t }] }),
        Err(e) => json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
    })
}

/// Answers request `id` (none: a notification, which gets no answer) on stdout, one line, whole.
fn reply(out: &std::sync::Mutex<std::io::Stdout>, id: Option<Value>, result: Result<Value, (i64, String)>) -> std::io::Result<()> {
    let Some(id) = id else { return Ok(()) };
    let line = match result {
        Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
        Err((code, message)) => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }),
    };
    let mut out = out.lock().unwrap();
    writeln!(out, "{line}")?;
    out.flush()
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let http = reqwest::Client::new();
    let mut terminal = None;
    let stdin = std::io::stdin();
    let out = std::sync::Arc::new(std::sync::Mutex::new(std::io::stdout()));
    for line in stdin.lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
        let id = msg.get("id").cloned();
        let method = msg["method"].as_str().unwrap_or("");
        let result: Result<Value, (i64, String)> = match method {
            "initialize" => {
                let first = terminal.is_none();
                terminal = terminal.or_else(|| terminal_session(msg["params"]["clientInfo"]["name"].as_str().unwrap_or("")));
                if let Some(t) = terminal.clone().filter(|_| first) {
                    let (client, beat) = (http.clone(), t.clone());
                    // Every 15 s: the app takes it for closed after 45 s without word (an app started meanwhile picks it up).
                    tokio::spawn(async move {
                        loop {
                            let _ = forward(&client, "agents.attach", beat.clone()).await;
                            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
                        }
                    });
                    // A closed terminal window hangs its CLI up, and this server with it: it says so first.
                    #[cfg(unix)]
                    {
                        use tokio::signal::unix::{signal, SignalKind};
                        let http = http.clone();
                        tokio::spawn(async move {
                            let (Ok(mut hup), Ok(mut term)) = (signal(SignalKind::hangup()), signal(SignalKind::terminate())) else { return };
                            tokio::select! { _ = hup.recv() => {}, _ = term.recv() => {} }
                            let _ = forward(&http, "agents.detach", t).await;
                            std::process::exit(0);
                        });
                    }
                }
                Ok(json!({
                "protocolVersion": msg["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "gitnetix", "version": env!("CARGO_PKG_VERSION") },
                "instructions": INSTRUCTIONS
                }))
            }
            "ping" => Ok(json!({})),
            "tools/list" => Ok(tools()),
            // Each in its own task: agents_wait can take minutes, and the client's other calls must not wait behind it.
            "tools/call" => {
                let (http, out) = (http.clone(), out.clone());
                tokio::spawn(async move {
                    let r = call_tool(&http, &msg["params"]).await;
                    let _ = reply(&out, id, r);
                });
                continue;
            }
            _ if id.is_none() => continue, // notifications
            other => Err((-32601, format!("method not found: {other}"))),
        };
        reply(&out, id, result)?;
    }
    // Its CLI quit (stdin closed): the session is done.
    if let Some(t) = terminal {
        let _ = forward(&http, "agents.detach", t).await;
    }
    Ok(())
}

#[test]
fn every_methods_params_read_as_a_schema() {
    let s = input_schema("projectId, branch?, paths: string[], git?: {name, email, sign}, projectIds (empty = all) or projectId, where: switch|worktree");
    let props = s["properties"].as_object().unwrap();
    let mut names: Vec<&String> = props.keys().collect();
    names.sort();
    assert_eq!(names, ["branch", "git", "paths", "projectId", "projectIds", "where"]);
    assert_eq!(s["required"], json!(["projectId", "paths", "where"]));
    assert_eq!(props["paths"]["type"], "array");
    assert_eq!(props["where"]["description"], "switch|worktree");
    assert_eq!(input_schema("")["properties"], json!({}));
    for (m, _, p) in METHODS {
        let s = input_schema(p);
        let names = s["properties"].as_object().unwrap();
        // Every name a param list starts its parts with comes out a property: none lost to a stray bracket.
        assert!(p.is_empty() || !names.is_empty(), "{m}: {p}");
        for r in s["required"].as_array().unwrap() {
            assert!(names.contains_key(r.as_str().unwrap()), "{m}");
        }
    }
}
