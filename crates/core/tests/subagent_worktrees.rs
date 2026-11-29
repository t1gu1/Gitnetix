//! A subagent in a worktree of its own: Claude Code makes it in the main checkout's `.claude/worktrees/agent-<task id>`,
//! on branch `worktree-agent-<task id>`, which the UI ties back to the agent and subagent by that id. A fake `claude` CLI
//! on PATH stands in for it, replaying the events Claude Code 2.1.332 sends and making the worktree as it does with
//! `worktree.baseRef` "head". Own test binary: PATH is process-wide.
// The fake CLI is a `#!/bin/sh` script with an execute bit.
#![cfg(unix)]

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use gitnetix_core::agents::AgentStatus;
use gitnetix_core::{rpc, Gitnetix};
use serde_json::{json, Value};

fn sh(dir: &Path, args: &[&str]) {
    let ok = Command::new("git").current_dir(dir).args(args).status().unwrap().success();
    assert!(ok, "git {args:?}");
}

fn git_out(repo: &Path, args: &[&str]) -> String {
    let out = Command::new("git").current_dir(repo).args(args).output().unwrap();
    String::from_utf8(out.stdout).unwrap().trim().to_string()
}

fn commit(repo: &Path, path: &str, body: &str, message: &str) {
    std::fs::write(repo.join(path), body).unwrap();
    sh(repo, &["add", "."]);
    sh(repo, &["commit", "-qm", message]);
}

async fn call(k: &Gitnetix, m: &str, p: Value) -> Value {
    match rpc::call(k, m, p).await {
        Ok(v) => v,
        Err(e) => panic!("{m}: {e}"),
    }
}

const TASK: &str = "a1b2c3d4e5f6a7b8c";

/// WT-12
#[tokio::test]
async fn wt12_a_subagents_own_worktree_hangs_off_the_agents_branch_and_never_reads_as_new_files() {
    let tmp = tempfile::tempdir().unwrap();
    let bin = tmp.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    let args = tmp.path().join("args");
    // The model list read before the first run (`--setting-sources`) gets no answer. A run saves its arguments, starts a
    // subagent with isolation "worktree" that writes a note in its own worktree without committing it, replies, then waits
    // for stdin to close.
    let script = bin.join("claude");
    std::fs::write(
        &script,
        format!(
            r#"#!/bin/sh
case " $* " in *" --setting-sources "*) exit 0;; esac
printf '%s\n' "$@" > '{args}'
read -r line
root=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
wt="$root/.claude/worktrees/agent-{TASK}"
echo '{{"type":"system","subtype":"init","session_id":"s1"}}'
echo '{{"type":"assistant","parent_tool_use_id":null,"message":{{"content":[{{"type":"tool_use","id":"tu1","name":"Agent","input":{{"description":"Add note","prompt":"Write note.txt","isolation":"worktree","run_in_background":false}}}}]}}}}'
echo '{{"type":"system","subtype":"task_started","task_id":"{TASK}","tool_use_id":"tu1","description":"Add note","subagent_type":"general-purpose","task_type":"local_agent","is_backgrounded":false,"prompt":"Write note.txt"}}'
git worktree add -q "$wt" -b worktree-agent-{TASK} HEAD >/dev/null 2>&1
echo note > "$wt/note.txt"
echo '{{"type":"assistant","parent_tool_use_id":"tu1","agent_id":"{TASK}","message":{{"content":[{{"type":"text","text":"Added note.txt."}}]}}}}'
echo '{{"type":"system","subtype":"task_notification","task_id":"{TASK}","tool_use_id":"tu1","status":"completed","summary":"Added note.txt."}}'
echo '{{"type":"assistant","parent_tool_use_id":null,"message":{{"content":[{{"type":"text","text":"Done."}}]}}}}'
echo '{{"type":"result","subtype":"success","is_error":false,"num_turns":1,"result":"Done."}}'
cat >/dev/null
"#,
            args = args.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::env::set_var("PATH", format!("{}:{}", bin.display(), std::env::var("PATH").unwrap_or_default()));

    // main, and the agent's branch a commit past it: the subagent's branch starts there, and with no commit of its own it
    // is no child of the agent's branch to git.
    let repo = tmp.path().join("app");
    std::fs::create_dir_all(&repo).unwrap();
    for a in [&["init", "-q", "-b", "main"][..], &["config", "user.email", "t@example.com"], &["config", "user.name", "Test"], &["config", "commit.gpgsign", "false"]] {
        sh(&repo, a);
    }
    commit(&repo, "README.md", "# app\n", "init");
    sh(&repo, &["switch", "-qc", "feat/cards"]);
    commit(&repo, "cards.css", ".card {}\n", "feat: cards");
    sh(&repo, &["switch", "-q", "main"]);

    let k = Gitnetix::open(&tmp.path().join("home")).unwrap();
    call(&k, "ai.saveProvider", json!({ "id": "claude", "method": "cli" })).await;
    call(&k, "ai.setDefault", json!({ "id": "claude" })).await;
    let added = call(&k, "projects.add", json!({ "paths": [repo.to_string_lossy()] })).await;
    let pid = added[0]["id"].as_str().unwrap().to_string();
    let s = call(&k, "agents.start", json!({ "projectId": pid, "branch": "feat/cards", "request": "Add a note" })).await;
    let id = s["id"].as_str().unwrap().to_string();
    let mut waited = 0;
    while k.agents.get(&id).unwrap().status == AgentStatus::Running && waited < 100 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        waited += 1;
    }
    let session = k.agents.get(&id).unwrap();
    assert_eq!(session.status, AgentStatus::Waiting, "{:?}", session.lines);

    // The agent stays in its checkout; a subagent's worktree starts from its branch; the rules for those are in its system prompt.
    // Its subagents get the rule against AI credit, and Claude Code asks none of them for its attribution lines.
    let sent = std::fs::read_to_string(&args).unwrap();
    let rules = [
        "EnterWorktree,ExitWorktree",
        r#""worktree":{"baseRef":"head"}"#,
        "start a subagent with isolation \"worktree\"",
        "subagent-<number>/<short name",
        "--append-subagent-system-prompt\nNever mention Claude, AI",
        r#""attribution":{"commit":"","pr":""}"#,
    ];
    for part in rules {
        assert!(sent.contains(part), "missing {part:?} in {sent}");
    }

    // Its log names the subagent by the id its folder and branch carry.
    let child = repo.join(".claude/worktrees").join(format!("agent-{TASK}"));
    let branch = format!("worktree-agent-{TASK}");
    assert!(session.lines.iter().any(|l| l.kind == "agent" && l.agent.as_deref() == Some(TASK) && l.text.contains(r#""worktree":true"#)), "{:?}", session.lines);
    let listed = call(&k, "worktrees.list", json!({})).await;
    let w = listed.as_array().unwrap().iter().find(|w| Path::new(w["path"].as_str().unwrap()) == child).unwrap_or_else(|| panic!("{child:?} not in {listed}"));
    assert_eq!(w["branch"].as_str(), Some(branch.as_str()));
    assert_eq!(w["base"].as_str(), Some("feat/cards"), "its merge goes into the agent's branch");
    assert_eq!((w["ahead"].as_u64(), w["wip"].as_u64()), (Some(0), Some(1)));

    // Neither the main checkout nor the agent's own takes its folder for new files.
    assert!(std::fs::read_to_string(repo.join(".git/info/exclude")).unwrap().lines().any(|l| l == "/.claude/worktrees"));
    assert_eq!(git_out(&repo, &["status", "--porcelain"]), "");
    assert_eq!(git_out(Path::new(&session.cwd), &["status", "--porcelain"]), "");
    let ov = call(&k, "workspace.overview", json!({ "projectId": pid })).await;
    let view = ov["branches"].as_array().unwrap().iter().find(|b| b["name"] == branch.as_str()).unwrap_or_else(|| panic!("{branch} not on the map"));
    assert_eq!(view["parent"].as_str(), Some("feat/cards"));
    assert_eq!(view["worktree"].as_str().map(Path::new), Some(child.as_path()));
}
