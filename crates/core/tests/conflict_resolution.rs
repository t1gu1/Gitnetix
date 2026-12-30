//! Conflicts get resolved by AI and the operation carries on. A fake `ollama` CLI on PATH stands
//! in for the AI. Own test binary: PATH is process-wide.
// The fake CLI is a `#!/bin/sh` script with an execute bit.
#![cfg(unix)]

use std::process::Command;

use gitnetix_core::{rpc, Gitnetix};
use serde_json::{json, Value};

fn sh(dir: &std::path::Path, args: &[&str]) {
    let ok = Command::new("git").current_dir(dir).args(args).status().unwrap().success();
    assert!(ok, "git {args:?}");
}

async fn call(k: &Gitnetix, m: &str, p: Value) -> Value {
    match rpc::call(k, m, p).await {
        Ok(v) => v,
        Err(e) => panic!("{m}: {e}"),
    }
}

fn git_out(repo: &std::path::Path, args: &[&str]) -> String {
    let out = Command::new("git").current_dir(repo).args(args).output().unwrap();
    String::from_utf8(out.stdout).unwrap()
}

fn rev(repo: &std::path::Path, r: &str) -> String {
    git_out(repo, &["rev-parse", "--verify", "-q", r]).trim().to_string()
}

fn commit_file(repo: &std::path::Path, path: &str, body: &str) {
    std::fs::write(repo.join(path), body).unwrap();
    sh(repo, &["add", "."]);
    sh(repo, &["commit", "-qm", &format!("edit {path}")]);
}

#[tokio::test]
async fn ai_resolves_conflicts_and_the_operation_goes_through() {
    let tmp = tempfile::tempdir().unwrap();
    // Answers with an edit swapping the conflict it's shown for a line that differs each time ("resolved 1",
    // "resolved 2"…), so no resolution leaves a commit empty.
    let bin = tmp.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    let counter = tmp.path().join("answers");
    let script = bin.join("ollama");
    // `ollama list`, the model list read before the first run, is not a conflict to answer.
    std::fs::write(&script, format!("#!/bin/sh\n[ \"$1\" = list ] && exit 0\nprompt=$(cat)\nn=$(($(cat '{0}' 2>/dev/null || echo 0) + 1))\necho $n > '{0}'\necho '[[FIND]]'\nprintf '%s\\n' \"$prompt\" | awk '/^<<<<<<< /{{f=1}} f{{print}} /^>>>>>>> /{{f=0}}'\nprintf '[[REPLACE]]\\nresolved %s\\n[[END]]\\n' \"$n\"\n", counter.display())).unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::env::set_var("PATH", format!("{}:{}", bin.display(), std::env::var("PATH").unwrap_or_default()));

    let repo = tmp.path().join("atlas-api");
    std::fs::create_dir(&repo).unwrap();
    for args in [&["init", "-q", "-b", "main"][..], &["config", "user.email", "t@example.com"], &["config", "user.name", "Test"], &["config", "commit.gpgsign", "false"]] {
        sh(&repo, args);
    }
    commit_file(&repo, "README.md", "# atlas\n");
    let k = Gitnetix::open(&tmp.path().join("home")).unwrap();
    call(&k, "ai.saveProvider", json!({ "id": "ollama", "method": "cli" })).await;
    call(&k, "ai.setDefault", json!({ "id": "ollama" })).await;
    call(&k, "ai.setRoute", json!({ "task": "conflict", "provider": "ollama" })).await;
    let added = call(&k, "projects.add", json!({ "paths": [repo.to_string_lossy()] })).await;
    let pid = added[0]["id"].as_str().unwrap().to_string();
    let readme = || std::fs::read_to_string(repo.join("README.md")).unwrap();

    // Merge into the checked-out branch: a merge commit with the resolved file.
    sh(&repo, &["switch", "-qc", "feat/b"]);
    commit_file(&repo, "README.md", "# b\n");
    sh(&repo, &["switch", "-q", "main"]);
    commit_file(&repo, "README.md", "# main\n");
    let b = rev(&repo, "feat/b");
    call(&k, "branches.merge", json!({ "projectId": pid, "branch": "feat/b", "into": "main", "deleteBranch": false })).await;
    assert_eq!(readme(), "resolved 1\n");
    assert_eq!(rev(&repo, "main^2"), b);
    assert!(git_out(&repo, &["status", "--porcelain"]).is_empty());

    // Merge into a branch checked out nowhere: done in a throwaway worktree, then gone.
    sh(&repo, &["switch", "-qc", "feat/t"]);
    commit_file(&repo, "README.md", "# t\n");
    sh(&repo, &["switch", "-qc", "feat/c", "main"]);
    commit_file(&repo, "README.md", "# c\n");
    sh(&repo, &["switch", "-q", "main"]);
    call(&k, "branches.merge", json!({ "projectId": pid, "branch": "feat/c", "into": "feat/t", "deleteBranch": false, "stay": true })).await;
    assert_eq!(git_out(&repo, &["show", "feat/t:README.md"]), "resolved 2\n");
    assert_eq!(rev(&repo, "feat/t^2"), rev(&repo, "feat/c"));
    assert_eq!(git_out(&repo, &["worktree", "list"]).lines().count(), 1);

    // Rebase onto the base: goes all the way through.
    sh(&repo, &["switch", "-qc", "feat/r", "main~1"]);
    commit_file(&repo, "README.md", "# r\n");
    let r = call(&k, "workspace.rebase", json!({ "projectId": pid, "branch": "feat/r" })).await;
    assert_eq!(r["conflicts"], json!([]), "{r}");
    assert_eq!(rev(&repo, "feat/r~1"), rev(&repo, "main"));
    assert_eq!(readme(), "resolved 3\n");

    // Cherry-pick onto the checked-out branch.
    sh(&repo, &["switch", "-qc", "feat/p", "main~1"]);
    commit_file(&repo, "README.md", "# p\n");
    let p = rev(&repo, "feat/p");
    sh(&repo, &["switch", "-q", "main"]);
    let before = rev(&repo, "main");
    call(&k, "commits.cherryPick", json!({ "projectId": pid, "onto": "main", "sha": p })).await;
    assert_eq!(rev(&repo, "main~1"), before);
    assert_eq!(readme(), "resolved 4\n");

    // Stash pop: resolved and staged, the stash kept in case AI got it wrong.
    std::fs::write(repo.join("README.md"), "# stashed\n").unwrap();
    call(&k, "branches.stash", json!({ "projectId": pid, "branch": "main" })).await;
    commit_file(&repo, "README.md", "# other\n");
    let sha = call(&k, "stashes.list", json!({ "projectId": pid })).await[0]["sha"].as_str().unwrap().to_string();
    let r = call(&k, "stashes.apply", json!({ "projectId": pid, "branch": "main", "sha": sha, "pop": true })).await;
    assert_eq!(r["conflicts"], json!([]), "{r}");
    assert_eq!(r["dropped"], false);
    assert_eq!(readme(), "resolved 5\n");
    sh(&repo, &["commit", "-qm", "resolved stash"]);

    // Rebase whose autostash comes back with conflicts: AI resolves them too, the "autostash" entry kept.
    sh(&repo, &["switch", "-qc", "feat/s", "main~1"]);
    commit_file(&repo, "S.md", "s\n");
    std::fs::write(repo.join("README.md"), "# mine\n").unwrap();
    let r = call(&k, "workspace.rebase", json!({ "projectId": pid, "branch": "feat/s" })).await;
    assert_eq!(r["stashConflicts"], json!([]), "{r}");
    assert_eq!(rev(&repo, "feat/s~1"), rev(&repo, "main"));
    assert_eq!(readme(), "resolved 6\n");
    assert!(git_out(&repo, &["diff", "--name-only", "--diff-filter=U"]).is_empty());
    assert!(git_out(&repo, &["stash", "list"]).contains("autostash"));
    // Git lists it as "autostash" alone: the app still says which branch it comes from, and that git made it.
    let kept = &call(&k, "stashes.list", json!({ "projectId": pid })).await[0];
    assert_eq!((&kept["branch"], &kept["message"], &kept["auto"]), (&json!("feat/s"), &json!("autostash"), &json!(true)), "{kept}");

    // Markers already staged (a stash conflict `git add -A` took): the commit has AI resolve them, then goes through.
    std::fs::write(repo.join("README.md"), "<<<<<<< Updated upstream\nresolved 6\n=======\n# again\n>>>>>>> Stashed changes\n").unwrap();
    sh(&repo, &["add", "README.md"]);
    call(&k, "workspace.commit", json!({ "projectId": pid, "branch": "feat/s", "message": "x", "all": true })).await;
    assert_eq!(git_out(&repo, &["show", "feat/s:README.md"]), "resolved 7\n");
    assert!(git_out(&repo, &["status", "--porcelain"]).is_empty());
    sh(&repo, &["switch", "-q", "main"]);

    // AI failing: the merge is aborted, nothing changed, and the error says why.
    std::fs::write(&script, "#!/bin/sh\necho 'model not found' >&2\nexit 1\n").unwrap();
    sh(&repo, &["switch", "-qc", "feat/x", "main~1"]);
    commit_file(&repo, "README.md", "# x\n");
    sh(&repo, &["switch", "-q", "main"]);
    let before = rev(&repo, "main");
    let err = rpc::call(&k, "branches.merge", json!({ "projectId": pid, "branch": "feat/x", "into": "main", "deleteBranch": false })).await.unwrap_err();
    assert!(err.to_string().contains("AI could not resolve README.md"), "{err}");
    assert_eq!(rev(&repo, "main"), before);
    assert!(git_out(&repo, &["status", "--porcelain"]).is_empty());
    assert!(rev(&repo, "MERGE_HEAD").is_empty());

    // Changed on one side, deleted on the other: AI keeps the file or deletes it, told which side did what.
    let prompt = tmp.path().join("prompt");
    let answer = |word: &str| std::fs::write(&script, format!("#!/bin/sh\ncat > '{}'\necho {word}\n", prompt.display())).unwrap();
    let asked = || std::fs::read_to_string(&prompt).unwrap();
    commit_file(&repo, "NOTES.md", "notes\n");
    sh(&repo, &["switch", "-qc", "feat/d"]);
    std::fs::write(repo.join("OTHER.md"), "other\n").unwrap();
    commit_file(&repo, "NOTES.md", "notes d\n");
    sh(&repo, &["switch", "-q", "main"]);
    sh(&repo, &["rm", "-q", "NOTES.md"]);
    sh(&repo, &["commit", "-qm", "drop notes"]);
    sh(&repo, &["switch", "-q", "feat/d"]);
    answer("delete");
    let r = call(&k, "workspace.rebase", json!({ "projectId": pid, "branch": "feat/d" })).await;
    assert_eq!(r["conflicts"], json!([]), "{r}");
    assert_eq!(rev(&repo, "feat/d~1"), rev(&repo, "main"));
    assert!(!repo.join("NOTES.md").exists());
    assert!(asked().contains("NOTES.md was changed by feat/d and deleted by main"), "{}", asked());

    sh(&repo, &["switch", "-q", "main"]);
    commit_file(&repo, "KEEP.md", "k\n");
    sh(&repo, &["switch", "-qc", "feat/k"]);
    sh(&repo, &["rm", "-q", "KEEP.md"]);
    commit_file(&repo, "MORE.md", "more\n");
    sh(&repo, &["switch", "-q", "main"]);
    commit_file(&repo, "KEEP.md", "k main\n");
    sh(&repo, &["switch", "-q", "feat/k"]);
    answer("Keep.");
    let r = call(&k, "workspace.rebase", json!({ "projectId": pid, "branch": "feat/k" })).await;
    assert_eq!(r["conflicts"], json!([]), "{r}");
    assert_eq!(rev(&repo, "feat/k~1"), rev(&repo, "main"));
    assert_eq!(std::fs::read_to_string(repo.join("KEEP.md")).unwrap(), "k main\n");
    assert!(asked().contains("KEEP.md was changed by main and deleted by feat/k"), "{}", asked());

    // A throwaway checkout that won't go (locked from the AI step): the merge, or the rebase and its
    // fast-forward, still land and report done; the leftover folder is only logged.
    // AI runs outside the repo: the script finds the throwaway checkout among the repo's worktrees.
    std::fs::write(&script, format!("#!/bin/sh\ncat >/dev/null\ngit -C '{0}' worktree list --porcelain | sed -n 's/^worktree //p' | grep gitnetix- | while read -r w; do git -C '{0}' worktree lock \"$w\"; done 2>/dev/null\necho resolved locked\n", repo.display())).unwrap();
    sh(&repo, &["switch", "-q", "main"]);
    for (into, from, rebase) in [("feat/lz", "feat/ly", false), ("feat/rz", "feat/ry", true)] {
        sh(&repo, &["switch", "-qc", into, "main"]);
        commit_file(&repo, "README.md", &format!("# {into}\n"));
        sh(&repo, &["switch", "-qc", from, "main"]);
        commit_file(&repo, "README.md", &format!("# {from}\n"));
        sh(&repo, &["switch", "-q", "main"]);
        call(&k, "branches.merge", json!({ "projectId": pid, "branch": from, "into": into, "deleteBranch": false, "stay": true, "rebase": rebase })).await;
        assert_eq!(git_out(&repo, &["show", &format!("{into}:README.md")]), "resolved locked\n");
        let landed = if rebase { into.to_string() } else { format!("{into}^2") };
        assert_eq!(rev(&repo, &landed), rev(&repo, from));
        let left: Vec<String> = git_out(&repo, &["worktree", "list", "--porcelain"]).lines().filter_map(|l| l.strip_prefix("worktree ")).filter(|p| p.contains("gitnetix-")).map(String::from).collect();
        assert_eq!(left.len(), 1, "the throwaway checkout should have stayed locked");
        sh(&repo, &["worktree", "unlock", &left[0]]);
        sh(&repo, &["worktree", "remove", "--force", &left[0]]);
    }
    let log = call(&k, "log.get", json!({})).await;
    let logged = log.as_array().unwrap().iter().filter(|e| e["error"] == true && e["text"].as_str().unwrap().contains("Could not remove the temporary checkout")).count();
    assert_eq!(logged, 2, "{log}");
}
