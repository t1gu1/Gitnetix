//! "Auto-rebase" in an agent's chat: kept for the project, it has each agent rebase its branch onto its base by itself.
//! A fake `claude` CLI on PATH stands in for the agent. Own test binary: PATH is process-wide.
// The fake CLI is a `#!/bin/sh` script with an execute bit.
#![cfg(unix)]

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use gitnetix_core::agents::{AgentSession, AgentStatus};
use gitnetix_core::{rpc, Gitnetix};
use serde_json::{json, Value};

fn sh(dir: &Path, args: &[&str]) -> bool {
    Command::new("git").current_dir(dir).args(args).status().unwrap().success()
}

fn commit(repo: &Path, path: &str, message: &str) {
    std::fs::write(repo.join(path), format!("{message}\n")).unwrap();
    assert!(sh(repo, &["add", "."]) && sh(repo, &["commit", "-qm", message]));
}

async fn call(k: &Gitnetix, m: &str, p: Value) -> Value {
    match rpc::call(k, m, p).await {
        Ok(v) => v,
        Err(e) => panic!("{m}: {e}"),
    }
}

/// Agent `id` once its run is over.
async fn over(k: &Gitnetix, id: &str) -> AgentSession {
    for _ in 0..200 {
        let s = k.agents.get(id).unwrap();
        if s.status != AgentStatus::Running {
            assert_eq!(s.status, AgentStatus::Waiting, "{:?}", s.lines);
            return s;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("still running: {:?}", k.agents.get(id).unwrap().lines);
}

/// BR-29
#[tokio::test]
async fn br29_agents_rebase_their_branches_by_themselves_when_the_project_asks() {
    let tmp = tempfile::tempdir().unwrap();
    let (bin, runs, hold) = (tmp.path().join("bin"), tmp.path().join("runs"), tmp.path().join("hold"));
    std::fs::create_dir(&bin).unwrap();
    std::fs::create_dir(&runs).unwrap();
    // Each run saves its branch, its arguments and what it was told, works for as long as the `hold` file is there, rebases
    // when told to, then edits a file of its own. The model list read before the first run gets no answer.
    let script = bin.join("claude");
    let body = r#"#!/bin/sh
case " $* " in *" --setting-sources "*) exit 0;; esac
read -r said
branch=$(git branch --show-current)
printf '%s\n' "$branch" "$*" "$said" > "RUNS/$(ls 'RUNS' | wc -l | tr -d ' ')"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
while [ -e 'HOLD' ]; do sleep 0.05; done
case "$said" in *"rebase this branch onto main"*) git rebase -q --autostash main >/dev/null 2>&1; echo edit >> mine.txt;; esac
echo '{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"text","text":"Done."}]}}'
echo '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"result":"Done."}'
cat >/dev/null
"#;
    std::fs::write(&script, body.replace("RUNS", &runs.to_string_lossy()).replace("HOLD", &hold.to_string_lossy())).unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::env::set_var("PATH", format!("{}:{}", bin.display(), std::env::var("PATH").unwrap_or_default()));
    let started = || std::fs::read_dir(&runs).unwrap().count();
    let run = |n: usize| std::fs::read_to_string(runs.join(n.to_string())).unwrap();
    let rule = "Keep your branch up to date with main";
    let asks = "rebase this branch onto main if it is behind";

    // feat/a and feat/b, each a commit past main, which moves on.
    let repo = tmp.path().join("app");
    std::fs::create_dir_all(&repo).unwrap();
    for a in [&["init", "-q", "-b", "main"][..], &["config", "user.email", "t@example.com"], &["config", "user.name", "Test"], &["config", "commit.gpgsign", "false"]] {
        assert!(sh(&repo, a));
    }
    commit(&repo, "readme.txt", "init");
    for (b, f) in [("feat/a", "a.txt"), ("feat/b", "b.txt")] {
        assert!(sh(&repo, &["switch", "-qc", b, "main"]));
        commit(&repo, f, b);
    }
    assert!(sh(&repo, &["switch", "-q", "main"]));
    commit(&repo, "news.txt", "main moves on");
    let up_to_date = |b: &str| sh(&repo, &["merge-base", "--is-ancestor", "main", b]);

    let k = Gitnetix::open(&tmp.path().join("home")).unwrap();
    call(&k, "ai.saveProvider", json!({ "id": "claude", "method": "cli" })).await;
    call(&k, "ai.setDefault", json!({ "id": "claude" })).await;
    let added = call(&k, "projects.add", json!({ "paths": [repo.to_string_lossy()] })).await;
    let pid = added[0]["id"].as_str().unwrap().to_string();
    let mut ids = Vec::new();
    for b in ["feat/a", "feat/b"] {
        let s = call(&k, "agents.start", json!({ "projectId": pid, "branch": b, "request": "Go" })).await;
        ids.push(s["id"].as_str().unwrap().to_string());
        over(&k, &ids[ids.len() - 1]).await;
    }
    let (a, b) = (ids[0].as_str(), ids[1].as_str());
    assert_eq!(started(), 2);
    assert!(!run(0).contains(rule) && !run(1).contains(rule), "off until ticked");

    // Ticked in a's chat, which waits: a is asked at once. b waits too: left alone until its next message.
    call(&k, "projects.setPrefs", json!({ "projectId": pid, "autoRebase": true, "agentId": a })).await;
    let s = over(&k, a).await;
    assert_eq!(started(), 3);
    assert!(run(2).starts_with("feat/a\n") && run(2).contains(rule) && run(2).contains("git rebase --autostash main") && run(2).contains(asks), "{}", run(2));
    assert!(up_to_date("feat/a") && !up_to_date("feat/b"));
    let files = s.lines.iter().rfind(|l| l.kind == "files").expect("its changes");
    assert!(files.text.contains("mine.txt") && !files.text.contains("news.txt"), "what main brought is not its work: {}", files.text);
    let saved = call(&k, "config.get", json!({})).await;
    assert_eq!(saved["projects"][0]["autoRebase"], true);

    // From then on, every run of the project's agents has the rule.
    call(&k, "agents.message", json!({ "id": b, "text": "Go on" })).await;
    over(&k, b).await;
    assert!(run(3).starts_with("feat/b\n") && run(3).contains(rule) && !run(3).contains(asks), "{}", run(3));

    // Off: gone from the next run.
    call(&k, "projects.setPrefs", json!({ "projectId": pid, "autoRebase": false })).await;
    std::fs::write(&hold, "").unwrap();
    call(&k, "agents.message", json!({ "id": b, "text": "Something long" })).await;
    // Ticked while b works: asked once its run ends, unless unticked before that. a waits, and is up to date.
    for (on, queued) in [(true, 1), (false, 0), (true, 1)] {
        call(&k, "projects.setPrefs", json!({ "projectId": pid, "autoRebase": on, "agentId": a })).await;
        let q = k.agents.get(b).unwrap().queued;
        assert_eq!(q.iter().filter(|q| q.contains(asks)).count(), queued, "{on}: {q:?}");
    }
    assert!(!up_to_date("feat/b"));
    std::fs::remove_file(&hold).unwrap();
    over(&k, b).await;
    assert_eq!(started(), 6);
    assert!(run(4).contains("Something long") && !run(4).contains(rule), "{}", run(4));
    assert!(run(5).starts_with("feat/b\n") && run(5).contains(rule) && run(5).contains(asks), "{}", run(5));
    assert!(up_to_date("feat/b"));

    // Never a release: others share it.
    assert!(sh(&repo, &["branch", "release/1.0.0", "main~1"]));
    let s = call(&k, "agents.start", json!({ "projectId": pid, "branch": "release/1.0.0", "request": "Go" })).await;
    over(&k, s["id"].as_str().unwrap()).await;
    assert!(run(6).starts_with("release/1.0.0\n") && !run(6).contains("Keep your branch up to date"), "{}", run(6));
}
