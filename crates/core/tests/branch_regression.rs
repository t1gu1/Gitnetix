//! Branch regression suite: the branch, commit and worktree flows the branch map drives, through the RPC calls
//! the UI makes. Each test is a case of `list-of-test.md` at the repo root; its ID starts the name (BR-03 is
//! `br03_…`). One case: `cargo test -p gitnetix-core --test branch_regression br03`.
//!
//! Suggested actions (SA-*) are picked in the UI (`primary` in `src/screens/BranchMenu.tsx`) from the branch view's
//! flags. These tests check the flags each suggestion reads, and the call the suggestion makes.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use gitnetix_core::{rpc, Gitnetix};
use serde_json::{json, Value};

fn sh(dir: &Path, args: &[&str]) {
    let ok = Command::new("git").current_dir(dir).args(args).status().unwrap().success();
    assert!(ok, "git {args:?}");
}

fn git_out(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git").current_dir(dir).args(args).output().unwrap().stdout;
    String::from_utf8(out).unwrap().trim_end().to_string()
}

fn rev(dir: &Path, r: &str) -> String {
    git_out(dir, &["rev-parse", "--verify", "-q", r])
}

fn is_ancestor(dir: &Path, a: &str, b: &str) -> bool {
    Command::new("git").current_dir(dir).args(["merge-base", "--is-ancestor", a, b]).status().unwrap().success()
}

fn commit_file(dir: &Path, file: &str, body: &str) {
    std::fs::write(dir.join(file), body).unwrap();
    sh(dir, &["add", file]);
    sh(dir, &["commit", "-qm", &format!("edit {file}")]);
}

fn config(dir: &Path, email: &str) {
    for (k, v) in [("user.email", email), ("user.name", "Test"), ("commit.gpgsign", "false"), ("tag.gpgsign", "false"), ("core.autocrlf", "false"), ("core.longpaths", "true")] {
        sh(dir, &["config", k, v]);
    }
}

/// A repo on `main` (one commit) pushed to a bare origin, opened in a fresh Gitnetix home.
struct Env {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    repo: PathBuf,
    origin: PathBuf,
    k: Arc<Gitnetix>,
    pid: String,
}

async fn env() -> Env {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().to_path_buf();
    let origin = root.join("origin.git");
    sh(&root, &["init", "-q", "--bare", "-b", "main", origin.to_str().unwrap()]);
    let repo = root.join("repo");
    std::fs::create_dir(&repo).unwrap();
    sh(&repo, &["init", "-q", "-b", "main"]);
    config(&repo, "t@example.com");
    sh(&repo, &["remote", "add", "origin", origin.to_str().unwrap()]);
    commit_file(&repo, "README.md", "# repo\n");
    sh(&repo, &["push", "-q", "-u", "origin", "main"]);
    let k = Gitnetix::open(&root.join("home")).unwrap();
    let added = rpc::call(&k, "projects.add", json!({ "paths": [repo.to_string_lossy()] })).await.unwrap();
    let pid = added[0]["id"].as_str().unwrap().to_string();
    let e = Env { _tmp: tmp, root, repo, origin, k, pid };
    // Whatever AI the machine has stays out: conflicts are left to the test.
    e.call("projects.setPrefs", json!({ "merge": { "resolveConflicts": false } })).await;
    e
}

impl Env {
    fn params(&self, mut p: Value) -> Value {
        p["projectId"] = json!(self.pid);
        p
    }

    async fn call(&self, m: &str, p: Value) -> Value {
        match rpc::call(&self.k, m, self.params(p)).await {
            Ok(v) => v,
            Err(e) => panic!("{m}: {e}"),
        }
    }

    /// The error of a call that has to be refused.
    async fn refused(&self, m: &str, p: Value) -> String {
        match rpc::call(&self.k, m, self.params(p)).await {
            Ok(v) => panic!("{m} went through: {v}"),
            Err(e) => e.to_string(),
        }
    }

    /// The branch as the branch map gets it.
    async fn view(&self, branch: &str) -> Value {
        let ov = self.call("workspace.overview", json!({})).await;
        ov["branches"].as_array().unwrap().iter().find(|b| b["name"] == branch).cloned().unwrap_or_else(|| panic!("no {branch} in {ov:#}"))
    }

    /// A teammate's clone, checked out on `branch`.
    fn teammate(&self, branch: &str) -> PathBuf {
        let other = self.root.join("other");
        sh(&self.root, &["clone", "-q", "-b", branch, self.origin.to_str().unwrap(), other.to_str().unwrap()]);
        config(&other, "o@example.com");
        other
    }

    fn head(&self, dir: &Path) -> String {
        git_out(dir, &["symbolic-ref", "--short", "-q", "HEAD"])
    }
}

fn status(dir: &Path) -> String {
    git_out(dir, &["status", "--porcelain"])
}

// ---------------------------------------------------------------- Branches

/// BR-01: a new branch off main is checked out and filed under main. Deleting it is refused while it holds
/// commits main lacks, forced after; a merged one goes without force, on origin too.
#[tokio::test]
async fn br01_create_switch_and_delete_a_branch() {
    let e = env().await;
    let r = e.call("items.create", json!({ "from": "main", "kind": "feat", "description": "login", "branchName": "feat/login", "where": "switch" })).await;
    assert_eq!(r["branch"], "feat/login", "{r}");
    assert_eq!(e.head(&e.repo), "feat/login");
    let v = e.view("feat/login").await;
    assert_eq!((v["parent"].as_str(), v["checkedOut"].as_bool(), v["local"].as_bool()), (Some("main"), Some(true), Some(true)), "{v}");

    commit_file(&e.repo, "login.txt", "login\n");
    e.call("workspace.switch", json!({ "branch": "main" })).await;
    let why = e.refused("branches.delete", json!({ "branch": "feat/login" })).await;
    assert_eq!(rev(&e.repo, "refs/heads/feat/login").len(), 40, "refused ({why}): the branch stays");
    e.call("branches.delete", json!({ "branch": "feat/login", "force": true })).await;
    assert!(rev(&e.repo, "refs/heads/feat/login").is_empty());

    e.call("items.create", json!({ "from": "main", "kind": "feat", "description": "done", "branchName": "feat/done", "where": "switch" })).await;
    e.call("workspace.push", json!({ "branch": "feat/done" })).await;
    assert_eq!(rev(&e.origin, "refs/heads/feat/done").len(), 40);
    e.call("workspace.switch", json!({ "branch": "main" })).await;
    e.call("branches.delete", json!({ "branch": "feat/done", "remote": true })).await;
    assert!(rev(&e.repo, "refs/heads/feat/done").is_empty());
    assert!(rev(&e.origin, "refs/heads/feat/done").is_empty(), "gone on origin too");
}

/// BR-02: staging picks what the commit takes; Stage & commit takes everything. The first push publishes the
/// branch and sets its upstream; a later commit waits to be pushed, then goes.
#[tokio::test]
async fn br02_stage_commit_and_push_a_new_branch() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/x"]);
    std::fs::write(e.repo.join("a.txt"), "a\n").unwrap();
    std::fs::write(e.repo.join("b.txt"), "b\n").unwrap();
    assert_eq!(e.view("feat/x").await["wip"], 2);

    e.call("workspace.stage", json!({ "branch": "feat/x", "paths": ["a.txt"] })).await;
    e.call("workspace.commit", json!({ "branch": "feat/x", "message": "feat: a" })).await;
    assert_eq!(git_out(&e.repo, &["show", "--name-only", "--format=", "HEAD"]), "a.txt", "only the staged file");
    assert_eq!(git_out(&e.repo, &["log", "-1", "--format=%s"]), "feat: a");
    assert_eq!(status(&e.repo), "?? b.txt");

    e.call("workspace.commit", json!({ "branch": "feat/x", "message": "feat: b", "all": true })).await;
    assert_eq!(status(&e.repo), "", "Stage & commit leaves nothing behind");
    let v = e.view("feat/x").await;
    assert_eq!((v["ahead"].as_u64(), v["wip"].as_u64(), v["upstream"].is_null()), (Some(2), Some(0), true), "{v}");

    e.call("workspace.push", json!({ "branch": "feat/x" })).await;
    assert_eq!(rev(&e.origin, "feat/x"), rev(&e.repo, "feat/x"));
    let v = e.view("feat/x").await;
    assert_eq!((v["upstream"].as_str(), v["upstreamAhead"].as_u64()), (Some("origin/feat/x"), Some(0)), "{v}");

    commit_file(&e.repo, "c.txt", "c\n");
    assert_eq!(e.view("feat/x").await["upstreamAhead"], 1, "the map suggests Push");
    e.call("workspace.push", json!({ "branch": "feat/x" })).await;
    assert_eq!(rev(&e.origin, "feat/x"), rev(&e.repo, "feat/x"));
}

/// BR-03 (+ SA-01, SA-04): main moved on, so the branch is behind its parent and the map suggests Rebase. The
/// rebase (the node line's update button) puts it on main. It was pushed before, so the map now suggests Force
/// push: a plain push is refused, a forced one replaces origin's copy.
#[tokio::test]
async fn br03_rebase_on_parent_from_the_node_button() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/a"]);
    commit_file(&e.repo, "a.txt", "a\n");
    e.call("workspace.push", json!({ "branch": "feat/a" })).await;
    sh(&e.repo, &["switch", "-q", "main"]);
    commit_file(&e.repo, "main.txt", "m\n");
    sh(&e.repo, &["switch", "-q", "feat/a"]);

    let v = e.view("feat/a").await;
    let flags = |v: &Value| (v["behind"].as_u64(), v["ahead"].as_u64(), v["upstreamBehind"].as_u64(), v["upstreamAhead"].as_u64(), v["wip"].as_u64());
    assert_eq!(flags(&v), (Some(1), Some(1), Some(0), Some(0), Some(0)), "SA-01, behind main only: {v}");

    let r = e.call("workspace.rebase", json!({ "branch": "feat/a" })).await;
    assert_eq!(r["conflicts"], json!([]), "{r}");
    assert!(is_ancestor(&e.repo, "main", "feat/a"));
    assert!(!r["forcePushTo"].is_null(), "already on origin: {r}");
    assert_eq!(e.head(&e.repo), "feat/a");

    let v = e.view("feat/a").await;
    assert_eq!((v["behind"].as_u64(), v["ahead"].as_u64(), v["rewritten"].as_bool()), (Some(0), Some(1), Some(true)), "SA-04: {v}");
    e.refused("workspace.push", json!({ "branch": "feat/a" })).await;
    e.call("workspace.push", json!({ "branch": "feat/a", "force": true })).await;
    assert_eq!(rev(&e.origin, "feat/a"), rev(&e.repo, "feat/a"));
}

/// BR-04: main → feat/a → feat/b → feat/c (each child made from its parent with New branch), and main moved
/// on. feat/a is rebased onto main, then the "Update the branches under it" dialog runs: pin each child to its
/// parent, rebase parents first. Every branch ends on its updated parent, each commit once, the checked-out one
/// too. A child made with a plain `git switch -c` has no declared parent: once it has a commit, the map files it under
/// the branch it was made from, found from history.
#[tokio::test]
async fn br04_group_update_rebases_each_child_onto_its_updated_parent() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/a"]);
    commit_file(&e.repo, "a.txt", "x\n");
    for (b, from) in [("feat/b", "feat/a"), ("feat/c", "feat/b")] {
        e.call("items.create", json!({ "from": from, "kind": "feat", "description": "", "branchName": b, "where": "switch" })).await;
        commit_file(&e.repo, &format!("{}.txt", &b[5..]), "x\n");
    }
    sh(&e.repo, &["switch", "-q", "main"]);
    commit_file(&e.repo, "main.txt", "m\n");
    // The deepest one is checked out: it rebases in place, the others in throwaway worktrees.
    sh(&e.repo, &["switch", "-q", "feat/c"]);
    assert_eq!(e.view("feat/b").await["parent"], "feat/a");
    assert_eq!(e.view("feat/c").await["parent"], "feat/b");

    let r = e.call("workspace.rebase", json!({ "branch": "feat/a" })).await;
    assert_eq!(r["conflicts"], json!([]), "{r}");
    // The dialog lists the children from the parents the map showed: rebasing feat/a must not move them elsewhere.
    assert_eq!(e.view("feat/b").await["parent"], "feat/a", "feat/b still under feat/a once it is rebased");

    for (b, parent) in [("feat/b", "feat/a"), ("feat/c", "feat/b")] {
        e.call("branches.setParent", json!({ "branch": b, "parent": parent })).await;
    }
    for b in ["feat/b", "feat/c"] {
        let r = e.call("workspace.rebase", json!({ "branch": b })).await;
        assert_eq!(r["conflicts"], json!([]), "{b}: {r}");
    }

    assert!(is_ancestor(&e.repo, "main", "feat/a"));
    assert!(is_ancestor(&e.repo, "feat/a", "feat/b"));
    assert!(is_ancestor(&e.repo, "feat/b", "feat/c"));
    assert_eq!(git_out(&e.repo, &["log", "--format=%s", "main..feat/c"]), "edit c.txt\nedit b.txt\nedit a.txt", "old copies dropped");
    for (b, parent) in [("feat/a", "main"), ("feat/b", "feat/a"), ("feat/c", "feat/b")] {
        let v = e.view(b).await;
        assert_eq!((v["parent"].as_str(), v["behind"].as_u64()), (Some(parent), Some(0)), "{b}: {v}");
    }
    assert_eq!(e.head(&e.repo), "feat/c");
    assert_eq!(status(&e.repo), "");

    sh(&e.repo, &["switch", "-qc", "feat/d"]);
    commit_file(&e.repo, "d.txt", "x\n");
    assert_eq!(e.view("feat/d").await["parent"], "feat/c");
}

/// BR-22: main ships to prod by merge commits, so prod is behind main and holds the release tag. The map starts from
/// prod with main under it; staging, level with main, stays under main, and so does a dev further behind than prod
/// (dev branches are ahead by design). Main's actions still treat it as the default branch: a merge has nowhere to go.
#[tokio::test]
async fn br22_least_advanced_trunk_is_the_root() {
    let e = env().await;
    sh(&e.repo, &["branch", "prod"]);
    sh(&e.repo, &["switch", "-qc", "dev"]);
    commit_file(&e.repo, "dev.txt", "d\n");
    sh(&e.repo, &["switch", "-q", "main"]);
    for f in ["a.txt", "b.txt", "c.txt"] {
        commit_file(&e.repo, f, "x\n");
    }
    sh(&e.repo, &["branch", "staging"]);
    sh(&e.repo, &["switch", "-q", "prod"]);
    sh(&e.repo, &["merge", "-q", "--no-ff", "-m", "Merge main into prod", "main~2"]);
    sh(&e.repo, &["tag", "v1.0.0"]);
    sh(&e.repo, &["switch", "-q", "main"]);
    sh(&e.repo, &["push", "-q", "origin", "main", "prod", "staging", "dev", "v1.0.0"]);

    let (prod, main) = (e.view("prod").await, e.view("main").await);
    assert_eq!((prod["parent"].as_str(), prod["role"].as_str(), prod["lastTag"].as_str()), (None, Some("trunk"), Some("v1.0.0")), "{prod}");
    assert_eq!((main["parent"].as_str(), main["role"].as_str()), (Some("prod"), Some("trunk")), "{main}");
    // b and c are not in prod yet; prod's merge commit is not in main.
    assert_eq!((main["ahead"].as_u64(), main["behind"].as_u64()), (Some(2), Some(1)), "{main}");
    assert_eq!(e.view("staging").await["parent"], "main");
    assert_eq!(e.view("dev").await["parent"], "main");

    let err = e.refused("branches.merge", json!({ "branch": "main" })).await;
    assert!(err.contains("no other branch to merge into"), "{err}");
    assert!(!is_ancestor(&e.repo, "main", "prod"), "main went into prod");

    // Level with main, prod still goes first: it is the one tagged.
    sh(&e.repo, &["switch", "-q", "prod"]);
    sh(&e.repo, &["merge", "-q", "--no-ff", "-m", "Merge main into prod", "main"]);
    sh(&e.repo, &["switch", "-q", "main"]);
    assert_eq!(e.view("prod").await["parent"], Value::Null);
    assert_eq!(e.view("main").await["parent"], "prod");
}

/// BR-23: an old branch with no commits of its own, then main moves on past a tag and a hotfix is cut from that tag.
/// The hotfix is closer to the old branch than main is, yet the old branch stays under main: it holds nothing of the
/// release, and rebasing the release must not offer to update it. A branch made on the hotfix's tip goes under it.
#[tokio::test]
async fn br23_a_hotfix_does_not_take_in_old_branches() {
    let e = env().await;
    sh(&e.repo, &["branch", "test/old"]);
    commit_file(&e.repo, "a.txt", "x\n");
    sh(&e.repo, &["tag", "v1.0.0"]);
    for f in ["b.txt", "c.txt"] {
        commit_file(&e.repo, f, "x\n");
    }
    e.call("releases.create", json!({ "version": "1.0.1", "kind": "hotfix" })).await;
    assert_eq!(rev(&e.repo, "release/1.0.1"), rev(&e.repo, "v1.0.0^{commit}"), "cut from the tag");
    sh(&e.repo, &["branch", "fix/fresh", "release/1.0.1"]);

    let old = e.view("test/old").await;
    assert_eq!((old["parent"].as_str(), old["ahead"].as_u64()), (Some("main"), Some(0)), "{old}");
    assert_eq!(e.view("fix/fresh").await["parent"], "release/1.0.1");
}

/// BR-24: rename a pushed branch on origin too, where origin refuses `git push --atomic` (Azure DevOps does).
/// The rename still goes through: the new name on origin, the old one gone, the local branch tracking the new one.
#[tokio::test]
async fn br24_rename_on_origin_without_atomic_push() {
    let e = env().await;
    sh(&e.origin, &["config", "receive.advertiseAtomic", "false"]);
    sh(&e.repo, &["switch", "-qc", "fix/MNC-7463_MNC-7473_migration"]);
    commit_file(&e.repo, "a.txt", "a\n");
    sh(&e.repo, &["push", "-q", "-u", "origin", "fix/MNC-7463_MNC-7473_migration"]);
    let tip = rev(&e.repo, "HEAD");

    e.call("branches.rename", json!({ "branch": "fix/MNC-7463_MNC-7473_migration", "name": "fix/MNC-7473_migration", "remote": true })).await;
    assert_eq!(rev(&e.origin, "refs/heads/fix/MNC-7473_migration"), tip);
    assert!(rev(&e.origin, "refs/heads/fix/MNC-7463_MNC-7473_migration").is_empty(), "the old name is gone from origin");
    assert_eq!(e.head(&e.repo), "fix/MNC-7473_migration");
    assert_eq!(git_out(&e.repo, &["rev-parse", "--abbrev-ref", "@{upstream}"]), "origin/fix/MNC-7473_migration");
}

/// BR-25: a folder with no repository, added as a project. It is refused with `not_repo` and its path until the user
/// asks for a repository there. The map then gets an unborn trunk, and the first branch takes the chosen name and a
/// first commit with the folder's files, minus the ignored ones. Not from `env()`: it starts with no repository.
#[tokio::test]
async fn br25_first_branch_of_a_new_repository() {
    let tmp = tempfile::tempdir().unwrap();
    let k = Gitnetix::open(&tmp.path().join("home")).unwrap();
    let site = tmp.path().join("site");
    for (f, body) in [("README.md", "# site\n"), ("src/main.ts", "x\n"), (".gitignore", "dist/\n"), ("dist/out.js", "x\n")] {
        std::fs::create_dir_all(site.join(f).parent().unwrap()).unwrap();
        std::fs::write(site.join(f), body).unwrap();
    }
    let path = site.to_string_lossy().into_owned();
    let refused = rpc::call(&k, "projects.add", json!({ "paths": [path] })).await.unwrap_err();
    assert_eq!(gitnetix_core::ErrorBody::from(&refused).path.as_deref(), Some(path.as_str()), "{refused}");
    assert!(!site.join(".git").exists(), "no repository without asking");

    let added = rpc::call(&k, "projects.add", json!({ "paths": [path], "init": true })).await.unwrap();
    let pid = added[0]["id"].as_str().unwrap().to_string();
    config(&site, "t@example.com");
    let call = |m: &'static str, mut p: Value| {
        p["projectId"] = json!(pid);
        rpc::call(&k, m, p)
    };
    let ov = call("workspace.overview", json!({})).await.unwrap();
    assert_eq!((ov["unborn"].as_bool(), ov["branches"].as_array().map(Vec::len)), (Some(true), Some(0)), "{ov}");

    assert!(call("workspace.firstBranch", json!({ "name": "two words", "files": true })).await.is_err());
    assert!(call("workspace.firstBranch", json!({ "name": "-main", "files": true })).await.is_err());
    assert_eq!(git_out(&site, &["status", "--porcelain"]).lines().count(), 3, "refused names leave the folder as it was");
    call("workspace.firstBranch", json!({ "name": "trunk", "files": true })).await.unwrap();
    assert_eq!(git_out(&site, &["symbolic-ref", "--short", "HEAD"]), "trunk");
    assert_eq!(git_out(&site, &["ls-tree", "-r", "--name-only", "HEAD"]), ".gitignore\nREADME.md\nsrc/main.ts");
    assert_eq!(git_out(&site, &["log", "--format=%s"]), "Initial commit");
    let ov = call("workspace.overview", json!({})).await.unwrap();
    assert_eq!((ov["unborn"].as_bool(), ov["defaultBranch"].as_str()), (Some(false), Some("trunk")), "{ov}");
    assert!(call("workspace.firstBranch", json!({ "name": "main" })).await.is_err(), "only before the first commit");

    // Without the files: an empty first commit, the files left as they were.
    let empty = tmp.path().join("empty");
    std::fs::create_dir(&empty).unwrap();
    std::fs::write(empty.join("a.txt"), "a\n").unwrap();
    let added = rpc::call(&k, "projects.add", json!({ "paths": [empty.to_string_lossy()], "init": true })).await.unwrap();
    config(&empty, "t@example.com");
    sh(&empty, &["add", "a.txt"]);
    rpc::call(&k, "workspace.firstBranch", json!({ "projectId": added[0]["id"], "name": "main" })).await.unwrap();
    assert_eq!(git_out(&empty, &["ls-tree", "-r", "--name-only", "HEAD"]), "", "even over a file staged by hand");
    assert_eq!(git_out(&empty, &["status", "--porcelain"]), "A  a.txt");
}

/// BR-26: a branch dragged onto the `dev` trunk on the map, confirmed with its target changed (the dialog's default).
/// The UI sends `branches.setParent`, then `workspace.rebase` onto the new target. Once with feat/b only in the
/// repo (rebased aside), once with feat/c checked out. Each ends on dev and targets it, where a plain rebase onto a
/// trunk keeps the old target (BR-05).
#[tokio::test]
async fn br26_drop_a_branch_on_another_rebases_and_retargets_it() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "dev"]);
    commit_file(&e.repo, "dev.txt", "dev\n");
    for b in ["feat/b", "feat/c"] {
        sh(&e.repo, &["switch", "-qc", b, "main"]);
        commit_file(&e.repo, &format!("{}.txt", &b[5..]), "x\n");
    }
    // feat/c stays checked out.

    for b in ["feat/b", "feat/c"] {
        assert_eq!(e.view(b).await["parent"], "main");
        e.call("branches.setParent", json!({ "branch": b, "parent": "dev" })).await;
        let r = e.call("workspace.rebase", json!({ "branch": b, "onto": "dev", "resolve": true })).await;
        assert_eq!(r["conflicts"], json!([]), "{b}: {r}");
        assert!(is_ancestor(&e.repo, "dev", b), "{b} sits on dev");
        let v = e.view(b).await;
        assert_eq!((v["parent"].as_str(), v["behind"].as_u64(), v["ahead"].as_u64()), (Some("dev"), Some(0), Some(1)), "{b}: {v}");
    }
    assert_eq!(e.head(&e.repo), "feat/c", "the checkout stays on its branch");
}

/// BR-27: feat/b is made from fix/a, which ships in release 6.0.0 (6.1.0 on the same commit). A pull
/// request squashes fix/a into release/6.0.0. feat/b then targets release/6.0.0 and nothing is left under fix/a, so the
/// map folds it into the merged line. Deleting fix/a keeps feat/b there.
#[tokio::test]
async fn br27_a_branch_built_on_a_merged_one_targets_its_parent() {
    let e = env().await;
    e.call("releases.create", json!({ "version": "6.0.0", "kind": "next" })).await;
    e.call("workspace.push", json!({ "branch": "release/6.0.0" })).await;
    e.call("releases.create", json!({ "version": "6.1.0", "kind": "next", "from": "release/6.0.0" })).await;
    e.call("items.create", json!({ "from": "release/6.0.0", "kind": "fix", "description": "", "branchName": "fix/a", "where": "switch" })).await;
    commit_file(&e.repo, "a1.txt", "x\n");
    commit_file(&e.repo, "a2.txt", "x\n");
    e.call("workspace.push", json!({ "branch": "fix/a" })).await;
    e.call("items.create", json!({ "from": "fix/a", "kind": "feat", "description": "", "branchName": "feat/b", "where": "switch" })).await;
    commit_file(&e.repo, "b.txt", "x\n");
    e.call("workspace.push", json!({ "branch": "feat/b" })).await;
    assert_eq!(e.view("feat/b").await["parent"], "fix/a");

    sh(&e.repo, &["switch", "-q", "release/6.0.0"]);
    sh(&e.repo, &["merge", "-q", "--squash", "fix/a"]);
    sh(&e.repo, &["commit", "-qm", "Merged PR 12: fix a"]);
    sh(&e.repo, &["push", "-q", "origin", "release/6.0.0"]);
    sh(&e.repo, &["switch", "-q", "feat/b"]);

    let a = e.view("fix/a").await;
    assert_eq!((a["parent"].as_str(), a["merged"].as_bool(), a["likelyMerged"].as_bool()), (Some("release/6.0.0"), Some(true), Some(false)), "{a}");
    let b = e.view("feat/b").await;
    assert_eq!((b["parent"].as_str(), b["merged"].as_bool()), (Some("release/6.0.0"), Some(false)), "{b}");

    e.call("branches.delete", json!({ "branch": "fix/a", "remote": true })).await;
    assert!(rev(&e.repo, "refs/heads/fix/a").is_empty());
    assert_eq!(e.view("feat/b").await["parent"], "release/6.0.0", "fix/a gone, feat/b keeps its target");
}

/// BR-28: a submodule pinned at another commit on each branch. Its clone takes each branch's pin on a switch, and the pin
/// a merge or a pull brings, so the project shows nothing to commit (left on the old pin, the clone showed as a change,
/// and Stage all & Commit put the old pin back). A clone with uncommitted work inside stays where it is.
#[tokio::test]
async fn br28_submodule_clones_follow_the_pins_a_switch_merge_or_pull_brings() {
    let e = env().await;
    // A local path as the submodule's URL: git refuses the file transport for submodules unless allowed.
    let file = ["-c", "protocol.file.allow=always"];
    let lib = e.root.join("lib");
    std::fs::create_dir(&lib).unwrap();
    sh(&lib, &["init", "-q", "-b", "main"]);
    config(&lib, "t@example.com");
    let mut kits = Vec::new();
    for n in ["1\n", "2\n", "3\n"] {
        commit_file(&lib, "kit.txt", n);
        kits.push(rev(&lib, "HEAD"));
    }
    let [one, two, three] = [&kits[0], &kits[1], &kits[2]];
    sh(&e.repo, &[&file[..], &["submodule", "add", "-q", lib.to_str().unwrap(), "libs/kit"]].concat());
    let kit = e.repo.join("libs/kit");
    // main pins one, feat/two pins two; plain git leaves the clone where it was.
    sh(&kit, &["switch", "-q", "--detach", one]);
    sh(&e.repo, &["commit", "-qam", "add kit"]);
    sh(&e.repo, &["switch", "-qc", "feat/two"]);
    sh(&kit, &["switch", "-q", "--detach", two]);
    sh(&e.repo, &["commit", "-qam", "kit two"]);
    sh(&e.repo, &["switch", "-q", "main"]);
    sh(&kit, &["switch", "-q", "--detach", one]);
    let follows = |sha: &str| (rev(&kit, "HEAD"), status(&e.repo)) == (sha.to_string(), String::new());

    e.call("workspace.switch", json!({ "branch": "feat/two" })).await;
    assert!(follows(two), "switched to feat/two: {}", status(&e.repo));
    e.call("workspace.switch", json!({ "branch": "main" })).await;
    assert!(follows(one), "back on main: {}", status(&e.repo));

    e.call("branches.merge", json!({ "branch": "feat/two", "into": "main" })).await;
    assert!(follows(two), "feat/two merged into main: {}", status(&e.repo));

    // A teammate moves main's pin to three; the clone already fetched it.
    sh(&e.repo, &["push", "-q", "origin", "main"]);
    let other = e.teammate("main");
    sh(&other, &["update-index", "--cacheinfo", &format!("160000,{three},libs/kit")]);
    sh(&other, &["commit", "-qm", "kit three"]);
    sh(&other, &["push", "-q", "origin", "main"]);
    sh(&kit, &["fetch", "-q", "origin"]);
    e.call("branches.pull", json!({ "branch": "main" })).await;
    assert!(follows(three), "pulled main: {}", status(&e.repo));

    std::fs::write(kit.join("kit.txt"), "mine\n").unwrap();
    e.call("workspace.switch", json!({ "branch": "feat/two" })).await;
    assert_eq!(rev(&kit, "HEAD"), *three, "uncommitted work inside: the clone stays");
    assert_eq!(std::fs::read_to_string(kit.join("kit.txt")).unwrap(), "mine\n");
}

// ---------------------------------------------------------------- Suggested actions

/// feat/x pushed with a.txt, then a teammate pushes `theirs` (file, body) on top, fetched here.
async fn teammate_pushed(e: &Env, theirs: (&str, &str)) {
    sh(&e.repo, &["switch", "-qc", "feat/x"]);
    commit_file(&e.repo, "a.txt", "a\n");
    e.call("workspace.push", json!({ "branch": "feat/x" })).await;
    let other = e.teammate("feat/x");
    commit_file(&other, theirs.0, theirs.1);
    sh(&other, &["push", "-q", "origin", "feat/x"]);
    e.call("branches.fetch", json!({})).await;
}

/// SA-02: a teammate pushed to the branch and it has nothing of its own, so the map suggests "Reset to origin".
/// The reset fast-forwards it.
#[tokio::test]
async fn sa02_origin_moved_on_offers_reset_to_origin() {
    let e = env().await;
    teammate_pushed(&e, ("t.txt", "t\n")).await;
    let v = e.view("feat/x").await;
    assert_eq!((v["upstreamBehind"].as_u64(), v["upstreamAhead"].as_u64(), v["wip"].as_u64()), (Some(1), Some(0), Some(0)), "{v}");

    let r = e.call("branches.reset", json!({ "branch": "feat/x", "safe": true })).await;
    assert_eq!(r["conflicts"], json!([]), "{r}");
    assert_eq!(rev(&e.repo, "feat/x"), rev(&e.origin, "feat/x"));
    assert!(e.repo.join("t.txt").exists());
    assert_eq!(e.view("feat/x").await["upstreamBehind"], 0);
}

/// SA-11: same as SA-02 with uncommitted changes: the map still suggests "Reset to origin". The changes (an edit
/// and a new file) are stashed, the branch reset, the changes put back on top, the stash dropped. When putting them
/// back conflicts with origin's copy, the files are left in conflict and the stash is kept.
#[tokio::test]
async fn sa11_reset_to_origin_puts_uncommitted_changes_back() {
    let e = env().await;
    teammate_pushed(&e, ("t.txt", "t\n")).await;
    std::fs::write(e.repo.join("a.txt"), "edited\n").unwrap();
    std::fs::write(e.repo.join("new.txt"), "new\n").unwrap();
    let v = e.view("feat/x").await;
    assert_eq!((v["upstreamBehind"].as_u64(), v["upstreamAhead"].as_u64(), v["wip"].as_u64()), (Some(1), Some(0), Some(2)), "{v}");

    let r = e.call("branches.reset", json!({ "branch": "feat/x", "safe": true })).await;
    assert_eq!(r["conflicts"], json!([]), "{r}");
    assert_eq!(rev(&e.repo, "feat/x"), rev(&e.origin, "feat/x"));
    assert!(e.repo.join("t.txt").exists());
    assert_eq!(std::fs::read_to_string(e.repo.join("a.txt")).unwrap(), "edited\n");
    assert_eq!(std::fs::read_to_string(e.repo.join("new.txt")).unwrap(), "new\n");
    assert_eq!(git_out(&e.repo, &["stash", "list"]), "", "stash dropped");

    // The teammate changed a.txt too: the edit put back conflicts with theirs.
    let e = env().await;
    teammate_pushed(&e, ("a.txt", "theirs\n")).await;
    std::fs::write(e.repo.join("a.txt"), "mine\n").unwrap();
    let r = e.call("branches.reset", json!({ "branch": "feat/x", "safe": true })).await;
    assert_eq!(r["conflicts"], json!(["a.txt"]), "{r}");
    assert_eq!(rev(&e.repo, "feat/x"), rev(&e.origin, "feat/x"));
    assert_eq!(git_out(&e.repo, &["stash", "list"]).lines().count(), 1, "stash kept");
    assert!(std::fs::read_to_string(e.repo.join("a.txt")).unwrap().contains("mine"), "the edit is in the conflict");
}

// ---------------------------------------------------------------- Commits

/// CM-02: reset to a commit keeps the dropped change staged (soft), unstaged (mixed), or drops it (hard).
#[tokio::test]
async fn cm02_reset_soft_mixed_hard() {
    let e = env().await;
    let base = rev(&e.repo, "HEAD");
    sh(&e.repo, &["switch", "-qc", "feat/r"]);
    commit_file(&e.repo, "README.md", "# changed\n");
    let reset = |mode: &'static str| e.call("commits.reset", json!({ "branch": "feat/r", "sha": base, "mode": mode }));

    reset("soft").await;
    assert_eq!((rev(&e.repo, "HEAD"), status(&e.repo)), (base.clone(), "M  README.md".into()), "soft: staged");
    sh(&e.repo, &["commit", "-qm", "again"]);
    reset("mixed").await;
    assert_eq!((rev(&e.repo, "HEAD"), status(&e.repo)), (base.clone(), " M README.md".into()), "mixed: unstaged");
    sh(&e.repo, &["commit", "-qam", "again"]);
    reset("hard").await;
    assert_eq!((rev(&e.repo, "HEAD"), status(&e.repo)), (base.clone(), String::new()), "hard: gone");
    assert_eq!(std::fs::read_to_string(e.repo.join("README.md")).unwrap(), "# repo\n");
}

/// CM-12: a branch reset onto a shipped release's commit, from that release's list on the trunk, is marked to start
/// there: the map gets the release that shipped the commit and keeps it unmerged. A branch made from a tag is too. A branch
/// at an old commit without the mark (merged long ago) is not, and a marked one reset past the latest tag stops being.
#[tokio::test]
async fn cm12_reset_onto_a_shipped_commit_starts_from_that_release() {
    let e = env().await;
    sh(&e.repo, &["tag", "-a", "v1.0.0", "-m", "v1.0.0"]);
    let v1 = rev(&e.repo, "HEAD");
    commit_file(&e.repo, "a.txt", "a\n");
    let inside = rev(&e.repo, "HEAD");
    commit_file(&e.repo, "b.txt", "b\n");
    sh(&e.repo, &["tag", "-a", "v1.1.0", "-m", "v1.1.0"]);
    commit_file(&e.repo, "c.txt", "c\n");
    sh(&e.repo, &["push", "-q", "--follow-tags", "origin", "main"]);
    sh(&e.repo, &["branch", "feat/old", &inside]);
    e.call("items.create", json!({ "from": "main", "kind": "feat", "description": "", "branchName": "feat/debug", "where": "switch" })).await;

    e.call("commits.reset", json!({ "branch": "feat/debug", "sha": inside, "mode": "hard", "shipped": true })).await;
    assert_eq!(rev(&e.repo, "HEAD"), inside);
    let v = e.view("feat/debug").await;
    assert_eq!(v["fork"], json!({ "tag": "v1.1.0", "sha": inside }), "{v}");
    assert_eq!((v["merged"].as_bool(), v["behind"].as_u64()), (Some(false), Some(2)), "{v}");
    assert_eq!(e.view("feat/old").await["fork"], Value::Null, "no mark, no line from the trunk");

    e.call("items.create", json!({ "from": "v1.0.0", "kind": "fix", "description": "", "branchName": "fix/at-tag", "where": "switch" })).await;
    let v = e.view("fix/at-tag").await;
    assert_eq!((v["fork"].clone(), v["merged"].as_bool()), (json!({ "tag": "v1.0.0", "sha": v1 }), Some(false)), "{v}");

    sh(&e.repo, &["switch", "-q", "feat/debug"]);
    e.call("commits.reset", json!({ "branch": "feat/debug", "sha": rev(&e.repo, "main"), "mode": "hard" })).await;
    assert_eq!(e.view("feat/debug").await["fork"], Value::Null, "back past the latest tag");
}

/// CM-13: "Create a branch from that commit" in a commit list. The branch starts at the commit and merges into the list's
/// branch; from a shipped release's commit it is marked like a branch made from a tag. A bad commit id makes nothing.
#[tokio::test]
async fn cm13_create_a_branch_from_a_commit() {
    let e = env().await;
    commit_file(&e.repo, "a.txt", "a\n");
    let inside = rev(&e.repo, "HEAD");
    commit_file(&e.repo, "b.txt", "b\n");
    sh(&e.repo, &["tag", "-a", "v1.0.0", "-m", "v1.0.0"]);
    commit_file(&e.repo, "c.txt", "c\n");
    sh(&e.repo, &["push", "-q", "--follow-tags", "origin", "main"]);
    sh(&e.repo, &["switch", "-qc", "feat/a"]);
    commit_file(&e.repo, "d.txt", "d\n");
    let first = rev(&e.repo, "HEAD");
    commit_file(&e.repo, "e.txt", "e\n");

    e.call("items.create", json!({ "from": "feat/a", "at": first, "kind": "feat", "description": "", "branchName": "feat/b", "where": "switch" })).await;
    assert_eq!(rev(&e.repo, "HEAD"), first);
    let v = e.view("feat/b").await;
    assert_eq!((v["parent"].as_str(), v["checkedOut"].as_bool(), v["fork"].clone()), (Some("feat/a"), Some(true), Value::Null), "{v}");

    e.call("items.create", json!({ "from": "main", "at": inside, "shipped": true, "kind": "fix", "description": "", "branchName": "fix/old", "where": "switch" })).await;
    assert_eq!(rev(&e.repo, "HEAD"), inside);
    let v = e.view("fix/old").await;
    assert_eq!((v["parent"].as_str(), v["fork"].clone()), (Some("main"), json!({ "tag": "v1.0.0", "sha": inside })), "{v}");

    e.refused("items.create", json!({ "from": "main", "at": "not-a-sha", "kind": "fix", "description": "", "branchName": "fix/bad", "where": "switch" })).await;
    e.refused("items.create", json!({ "from": "main", "at": "deadbeef", "kind": "fix", "description": "", "branchName": "fix/gone", "where": "switch" })).await;
    assert_eq!(git_out(&e.repo, &["branch", "--list", "fix/bad", "fix/gone"]), "");
}

/// CM-14: release/4.1.0 cut from release/4.0.0 and targeting it, both pushed, 4.0.0 checked out. From 4.1.0's commit list, "Rebase
/// release/4.0.0 onto this commit" on its second commit of three: 4.0.0 ships those two commits, a fast-forward pushed
/// without force. 4.1.0 is kept, still under 4.0.0, ahead by its last commit only. 4.0.0 still targets main.
#[tokio::test]
async fn cm14_rebase_a_release_onto_a_commit_of_the_next_one() {
    let e = env().await;
    e.call("releases.create", json!({ "version": "4.0.0", "kind": "next" })).await;
    sh(&e.repo, &["switch", "-q", "release/4.0.0"]);
    commit_file(&e.repo, "a.txt", "a\n");
    e.call("workspace.push", json!({ "branch": "release/4.0.0" })).await;
    e.call("releases.create", json!({ "version": "4.1.0", "kind": "next", "from": "release/4.0.0" })).await;
    // Target release/4.0.0: a release otherwise sits under the default branch.
    e.call("branches.setParent", json!({ "branch": "release/4.1.0", "parent": "release/4.0.0" })).await;
    sh(&e.repo, &["switch", "-q", "release/4.1.0"]);
    let mut picked = Vec::new();
    for f in ["b.txt", "c.txt", "d.txt"] {
        commit_file(&e.repo, f, "x\n");
        picked.push(rev(&e.repo, "HEAD"));
    }
    e.call("workspace.push", json!({ "branch": "release/4.1.0" })).await;
    sh(&e.repo, &["switch", "-q", "release/4.0.0"]);
    assert_eq!(e.view("release/4.1.0").await["parent"], "release/4.0.0");

    let r = e.call("workspace.rebase", json!({ "branch": "release/4.0.0", "onto": picked[1], "resolve": true })).await;
    assert_eq!((r["conflicts"].clone(), r["forcePushTo"].clone()), (json!([]), Value::Null), "a fast-forward: {r}");
    assert_eq!(e.head(&e.repo), "release/4.0.0");
    assert_eq!(rev(&e.repo, "release/4.0.0"), picked[1]);
    e.call("workspace.push", json!({ "branch": "release/4.0.0" })).await;
    assert_eq!(rev(&e.origin, "release/4.0.0"), picked[1]);

    let v = e.view("release/4.0.0").await;
    assert_eq!((v["parent"].as_str(), v["ahead"].as_u64()), (Some("main"), Some(3)), "{v}");
    let v = e.view("release/4.1.0").await;
    assert_eq!((v["parent"].as_str(), v["ahead"].as_u64(), v["behind"].as_u64()), (Some("release/4.0.0"), Some(1), Some(0)), "{v}");
    assert_eq!(rev(&e.repo, "release/4.1.0"), picked[2]);
}

/// CM-03: a pushed branch reset back a commit from the commit list. The map suggests Force push: a plain push
/// is refused, a forced one moves origin back too.
#[tokio::test]
async fn cm03_reset_a_pushed_branch_then_force_push() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/r"]);
    commit_file(&e.repo, "a.txt", "a\n");
    commit_file(&e.repo, "b.txt", "b\n");
    e.call("workspace.push", json!({ "branch": "feat/r" })).await;
    let first = rev(&e.repo, "feat/r~1");

    e.call("commits.reset", json!({ "branch": "feat/r", "sha": first, "mode": "hard" })).await;
    let v = e.view("feat/r").await;
    assert_eq!((v["upstreamAhead"].as_u64(), v["upstreamBehind"].as_u64(), v["rewritten"].as_bool()), (Some(0), Some(1), Some(true)), "{v}");
    e.refused("workspace.push", json!({ "branch": "feat/r" })).await;
    e.call("workspace.push", json!({ "branch": "feat/r", "force": true })).await;
    assert_eq!(rev(&e.origin, "feat/r"), first);
}

/// CM-09: a branch pushed to the user's fork (Fork and open pull request on the Pull requests page tracks it there),
/// then pushed and force pushed from the branch map. Both go to the fork, never to origin; a branch made from
/// origin/main still gets its own copy on origin.
#[tokio::test]
async fn cm09_a_branch_tracking_a_fork_pushes_to_the_fork() {
    let e = env().await;
    let fork = e.root.join("fork.git");
    sh(&e.root, &["init", "-q", "--bare", "-b", "main", fork.to_str().unwrap()]);
    sh(&e.repo, &["remote", "add", "fork", fork.to_str().unwrap()]);
    sh(&e.repo, &["switch", "-qc", "feat/f"]);
    commit_file(&e.repo, "a.txt", "a\n");
    sh(&e.repo, &["push", "-q", "-u", "fork", "feat/f"]);

    commit_file(&e.repo, "b.txt", "b\n");
    e.call("workspace.push", json!({ "branch": "feat/f" })).await;
    assert_eq!(rev(&fork, "feat/f"), rev(&e.repo, "feat/f"));
    assert_eq!(rev(&e.origin, "feat/f"), "", "origin never gets it");
    assert_eq!(git_out(&e.repo, &["rev-parse", "--abbrev-ref", "feat/f@{upstream}"]), "fork/feat/f");

    let first = rev(&e.repo, "feat/f~1");
    e.call("commits.reset", json!({ "branch": "feat/f", "sha": first, "mode": "hard" })).await;
    e.call("workspace.push", json!({ "branch": "feat/f", "force": true })).await;
    assert_eq!(rev(&fork, "feat/f"), first);

    sh(&e.repo, &["switch", "-qc", "feat/o", "--track", "origin/main"]);
    commit_file(&e.repo, "c.txt", "c\n");
    e.call("workspace.push", json!({ "branch": "feat/o" })).await;
    assert_eq!(rev(&e.origin, "feat/o"), rev(&e.repo, "feat/o"));
    assert_eq!(git_out(&e.repo, &["rev-parse", "--abbrev-ref", "feat/o@{upstream}"]), "origin/feat/o");
}

/// CM-10: a push to a GitHub origin the user can't write to (a clone of someone else's project). The push is refused
/// with `no_push_access` naming the repository, which the app answers with its offer to fork; a refusal on a host that is
/// not GitHub stays a plain git error. Origin's URL is GitHub's; `pushInsteadOf` sends the push to the bare origin, whose
/// hook answers as GitHub does.
#[tokio::test]
async fn cm10_a_push_github_refuses_asks_to_fork() {
    let e = env().await;
    let hook = e.origin.join("hooks/pre-receive");
    std::fs::write(&hook, "#!/bin/sh\necho 'ERROR: Permission to Swess/exe_launcher.git denied to t1gu1.' >&2\nexit 1\n").unwrap();
    #[cfg(unix)]
    std::fs::set_permissions(&hook, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    sh(&e.repo, &["remote", "set-url", "origin", "git@github.com:Swess/exe_launcher.git"]);
    sh(&e.repo, &["config", &format!("url.{}.pushInsteadOf", e.origin.display()), "git@github.com:Swess/exe_launcher.git"]);
    commit_file(&e.repo, "a.txt", "a\n");

    let err = rpc::call(&e.k, "workspace.push", e.params(json!({ "branch": "main" }))).await.unwrap_err();
    let body = gitnetix_core::ErrorBody::from(&err);
    assert_eq!((body.code, body.repo.as_deref()), ("no_push_access", Some("Swess/exe_launcher")), "{err}");

    sh(&e.repo, &["remote", "set-url", "origin", "git@git.example.com:Swess/exe_launcher.git"]);
    sh(&e.repo, &["config", &format!("url.{}.pushInsteadOf", e.origin.display()), "git@git.example.com:Swess/exe_launcher.git"]);
    let err = rpc::call(&e.k, "workspace.push", e.params(json!({ "branch": "main" }))).await.unwrap_err();
    assert_eq!(err.code(), "git", "{err}");
}

/// CM-04: the commit list flags the local tip and origin's tip, which the UI highlights. In step, one commit
/// holds both; reset back, origin's tip shows as not pulled; a new commit shows as not pushed.
#[tokio::test]
async fn cm04_commit_list_marks_the_local_and_origin_tips() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/h"]);
    for f in ["a.txt", "b.txt", "c.txt"] {
        commit_file(&e.repo, f, "x\n");
    }
    e.call("workspace.push", json!({ "branch": "feat/h" })).await;
    let flags = |list: &Value| -> Vec<(String, bool, bool, bool, bool)> {
        list.as_array()
            .unwrap()
            .iter()
            .filter(|c| c["base"] != true)
            .map(|c| (c["subject"].as_str().unwrap().to_string(), c["local"] == true, c["origin"] == true, c["unpulled"] == true, c["unpushed"] == true))
            .collect()
    };
    let list = || e.call("workspace.commits", json!({ "branch": "feat/h" }));
    let t = |s: &str, l, o, pl, ps| (s.to_string(), l, o, pl, ps);
    // Commits made in the same second come in either order.
    let sorted = |mut v: Vec<(String, bool, bool, bool, bool)>| {
        v.sort();
        v
    };

    assert_eq!(flags(&list().await), [t("edit c.txt", true, true, false, false), t("edit b.txt", false, false, false, false), t("edit a.txt", false, false, false, false)]);

    let b = rev(&e.repo, "feat/h~1");
    e.call("commits.reset", json!({ "branch": "feat/h", "sha": b, "mode": "hard" })).await;
    assert_eq!(flags(&list().await).len(), 3, "origin's tip is still listed");
    assert_eq!(sorted(flags(&list().await)), [t("edit a.txt", false, false, false, false), t("edit b.txt", true, false, false, false), t("edit c.txt", false, true, true, false)]);

    commit_file(&e.repo, "d.txt", "d\n");
    assert_eq!(
        sorted(flags(&list().await)),
        [t("edit a.txt", false, false, false, false), t("edit b.txt", false, false, false, false), t("edit c.txt", false, true, true, false), t("edit d.txt", true, false, false, true)]
    );
}

/// CM-09: a branch merged with a merge commit. The merge keeps its commit, so the target is 2 ahead of origin, but
/// its list has one row for the merge with the branch's commit folded under it, and the map counts one row. A branch
/// that merged its base in folds nothing: the base's commits are not in its list.
#[tokio::test]
async fn cm09_a_merge_commit_lists_what_it_brought_under_it() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "docs/readme"]);
    commit_file(&e.repo, "docs.md", "docs\n");
    sh(&e.repo, &["switch", "-q", "main"]);
    let merge = json!({ "branch": "docs/readme", "into": "main", "deleteBranch": true, "push": false, "rebase": false, "squash": false, "squashAi": false, "stay": false });
    e.call("branches.merge", merge).await;
    assert_eq!(git_out(&e.repo, &["rev-list", "--count", "origin/main..main"]), "2", "the merge commit and the branch's");

    let main = e.view("main").await;
    assert_eq!((main["upstreamAhead"].as_u64(), main["unreleased"].as_u64(), main["folded"].as_u64()), (Some(2), Some(3), Some(1)));
    let list = e.call("workspace.commits", json!({ "branch": "main", "unreleased": true })).await;
    let rows: Vec<(&str, Vec<(&str, bool)>)> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|c| (c["subject"].as_str().unwrap(), c["merged"].as_array().map_or(vec![], |m| m.iter().map(|m| (m["subject"].as_str().unwrap(), m["unpushed"] == true)).collect())))
        .collect();
    assert_eq!(rows, [("Merge branch 'docs/readme' into main", vec![("edit docs.md", true)]), ("edit README.md", vec![])]);

    // main merged into a branch: its commits are main's, none fold under the merge.
    sh(&e.repo, &["switch", "-qc", "feat/s", "main~1"]);
    commit_file(&e.repo, "s.txt", "s\n");
    e.call("branches.sync", json!({ "branch": "feat/s" })).await;
    let s = e.view("feat/s").await;
    assert_eq!((s["ahead"].as_u64(), s["folded"].as_u64()), (Some(2), Some(0)));
    let list = e.call("workspace.commits", json!({ "branch": "feat/s" })).await;
    assert!(list.as_array().unwrap().iter().all(|c| c.get("merged").is_none()), "{list:#}");
}

/// CM-15: a worktree's submodule changed inside only, its pin unmoved. Stage all & Commit is refused and names it. From
/// its diff, the files inside are listed and committed there, detached on a new branch named like the worktree's; the new
/// pin is staged and the project commits it. The next commit stays on that branch. Detached again at that branch's tip,
/// the commit goes back on it; detached elsewhere, it is refused and nothing moves.
#[tokio::test]
async fn cm15_commit_inside_a_submodule_from_its_diff() {
    let e = env().await;
    // A local path as the submodule's URL: git refuses the file transport for submodules unless allowed.
    let file = ["-c", "protocol.file.allow=always"];
    let lib = e.root.join("lib");
    std::fs::create_dir(&lib).unwrap();
    sh(&lib, &["init", "-q", "-b", "main"]);
    config(&lib, "t@example.com");
    commit_file(&lib, "kit.txt", "1\n");
    sh(&e.repo, &[&file[..], &["submodule", "add", "-q", lib.to_str().unwrap(), "libs/kit"]].concat());
    sh(&e.repo, &["commit", "-qm", "add kit"]);
    let wt = e.root.join("wt");
    sh(&e.repo, &["worktree", "add", "-q", "-b", "feat/kit", wt.to_str().unwrap()]);
    sh(&wt, &[&file[..], &["submodule", "update", "--init", "-q"]].concat());
    let kit = wt.join("libs/kit");
    config(&kit, "t@example.com");
    let pin = rev(&kit, "HEAD");
    std::fs::write(kit.join("kit.txt"), "2\n").unwrap();

    let err = e.refused("workspace.commit", json!({ "branch": "feat/kit", "message": "bump", "all": true })).await;
    assert!(err.contains("inside the submodule libs/kit"), "{err}");

    let inside = e.call("submodules.files", json!({ "branch": "feat/kit", "path": "libs/kit" })).await;
    assert_eq!(inside["branch"], Value::Null, "detached, as submodule update leaves it");
    assert_eq!((inside["files"][0]["path"].as_str(), inside["files"][0]["status"].as_str()), (Some("kit.txt"), Some("M")));

    let r = e.call("submodules.commit", json!({ "branch": "feat/kit", "path": "libs/kit", "message": "kit 2" })).await;
    let sha = rev(&kit, "HEAD");
    assert_eq!((r["branch"].as_str(), r["sha"].as_str()), (Some("feat/kit"), Some(sha.as_str())));
    assert_eq!(e.head(&kit), "feat/kit");
    assert_eq!(rev(&kit, "HEAD~1"), pin);
    assert_eq!(git_out(&wt, &["diff", "--cached", "--name-only"]), "libs/kit", "the new pin is staged");
    e.call("workspace.commit", json!({ "branch": "feat/kit", "message": "bump kit", "all": true })).await;
    assert_eq!(rev(&wt, "HEAD:libs/kit"), sha);
    assert_eq!(status(&wt), "");

    std::fs::write(kit.join("kit.txt"), "3\n").unwrap();
    assert_eq!(e.call("submodules.files", json!({ "branch": "feat/kit", "path": "libs/kit" })).await["branch"], "feat/kit");
    e.call("submodules.commit", json!({ "branch": "feat/kit", "path": "libs/kit", "message": "kit 3" })).await;
    assert_eq!(rev(&kit, "HEAD~1"), sha);

    // As a submodule update after the project's commit leaves it.
    sh(&kit, &["switch", "-q", "--detach", "feat/kit"]);
    std::fs::write(kit.join("kit.txt"), "4\n").unwrap();
    e.call("submodules.commit", json!({ "branch": "feat/kit", "path": "libs/kit", "message": "kit 4" })).await;
    assert_eq!(e.head(&kit), "feat/kit");

    sh(&kit, &["switch", "-q", "--detach", &pin]);
    std::fs::write(kit.join("kit.txt"), "5\n").unwrap();
    let tip = rev(&kit, "feat/kit");
    let err = e.refused("submodules.commit", json!({ "branch": "feat/kit", "path": "libs/kit", "message": "kit 5" })).await;
    assert!(err.contains("already has a branch feat/kit"), "{err}");
    assert_eq!(rev(&kit, "feat/kit"), tip);
    assert_eq!(git_out(&kit, &["diff", "--cached", "--name-only"]), "", "nothing staged by the refused commit");
}

/// CM-16: a commit inside a worktree's submodule, its pin committed, the branch squash merged into main with push from
/// the main checkout. The submodule's branch is pushed to its own origin first, from the worktree's clone (the main
/// checkout's lacks the commit), so origin's main pins a commit others can fetch, and the worktree then deletes without
/// force. Again with the submodule's origin unreachable: main is merged, but not pushed, and the error names the
/// submodule and its branch.
#[tokio::test]
async fn cm16_a_push_pushes_the_submodule_commits_it_pins_first() {
    let e = env().await;
    // A local path as the submodule's URL: git refuses the file transport for submodules unless allowed.
    let file = ["-c", "protocol.file.allow=always"];
    let lib = e.root.join("lib");
    std::fs::create_dir(&lib).unwrap();
    sh(&lib, &["init", "-q", "-b", "main"]);
    config(&lib, "t@example.com");
    commit_file(&lib, "kit.txt", "1\n");
    sh(&e.repo, &[&file[..], &["submodule", "add", "-q", lib.to_str().unwrap(), "libs/kit"]].concat());
    sh(&e.repo, &["commit", "-qm", "add kit"]);
    sh(&e.repo, &["push", "-q", "origin", "main"]);
    let merge = |branch: &str| json!({ "branch": branch, "into": "main", "deleteBranch": true, "squash": true, "squashAi": false, "rebase": true, "push": true, "stay": false });

    // The worktree, its submodule changed and committed from its diff, the new pin committed.
    let worktree = |name: &str, branch: &str, body: &str| {
        let wt = e.root.join(name);
        sh(&e.repo, &["worktree", "add", "-q", "-b", branch, wt.to_str().unwrap()]);
        sh(&wt, &[&file[..], &["submodule", "update", "--init", "-q"]].concat());
        config(&wt.join("libs/kit"), "t@example.com");
        std::fs::write(wt.join("libs/kit/kit.txt"), body).unwrap();
        wt
    };
    let wt = worktree("wt", "feat/kit", "2\n");
    e.call("submodules.commit", json!({ "branch": "feat/kit", "path": "libs/kit", "message": "kit 2" })).await;
    e.call("workspace.commit", json!({ "branch": "feat/kit", "message": "bump kit", "all": true })).await;
    let sha = rev(&wt.join("libs/kit"), "HEAD");
    assert_eq!(rev(&e.repo.join("libs/kit"), &format!("{sha}^{{commit}}")), "", "only the worktree's clone has it");

    let r = e.call("branches.merge", merge("feat/kit")).await;
    assert_eq!((r["pushed"].as_bool(), r["pushError"].as_str()), (Some(true), None), "{r:#}");
    assert_eq!(rev(&lib, "feat/kit"), sha, "the submodule's branch went to its origin");
    assert_eq!(git_out(&e.origin, &["rev-parse", "main:libs/kit"]), sha, "origin's main pins it");
    e.call("worktrees.remove", json!({ "branch": "feat/kit", "path": wt.to_string_lossy() })).await;
    assert!(!wt.exists());
    // The main checkout's clone followed the merged pin (BR-28), fetched from the worktree's: on no branch there, which
    // is why the push above went from the worktree's.
    assert_eq!((rev(&e.repo.join("libs/kit"), "HEAD"), status(&e.repo)), (sha.clone(), String::new()));

    let wt = worktree("wt2", "feat/kit2", "3\n");
    e.call("submodules.commit", json!({ "branch": "feat/kit2", "path": "libs/kit", "message": "kit 3" })).await;
    e.call("workspace.commit", json!({ "branch": "feat/kit2", "message": "bump kit again", "all": true })).await;
    sh(&wt.join("libs/kit"), &["remote", "set-url", "origin", e.root.join("gone").to_str().unwrap()]);
    let pushed = rev(&e.origin, "main");
    let r = e.call("branches.merge", merge("feat/kit2")).await;
    let err = r["pushError"].as_str().unwrap_or_default();
    assert!(r["pushed"] == false && err.contains("libs/kit's branch feat/kit2"), "{r:#}");
    assert_eq!(rev(&e.origin, "main"), pushed, "origin's main kept the pin others can fetch");
    assert_eq!(git_out(&e.repo, &["rev-parse", "main:libs/kit"]), rev(&wt.join("libs/kit"), "HEAD"), "merged all the same");
}

// ---------------------------------------------------------------- Worktrees

/// WT-01: a new branch opened in a worktree, committed to through the app, rebased in its worktree once main
/// moved, then squash merged with delete: one squash commit on main with all its files, branch and folder gone.
#[tokio::test]
async fn wt01_worktree_create_commit_rebase_and_squash_merge() {
    let e = env().await;
    let r = e.call("items.create", json!({ "from": "main", "kind": "feat", "description": "wt", "branchName": "feat/wt", "where": "worktree" })).await;
    let wt = PathBuf::from(r["worktree"].as_str().unwrap_or_else(|| panic!("no worktree: {r}")));
    assert_eq!(e.head(&wt), "feat/wt");
    assert_eq!(e.head(&e.repo), "main", "the main checkout stays where it was");
    assert!(e.view("feat/wt").await["worktree"].is_string());

    for (f, msg) in [("one.txt", "feat: one"), ("two.txt", "feat: two")] {
        std::fs::write(wt.join(f), "x\n").unwrap();
        e.call("workspace.commit", json!({ "branch": "feat/wt", "message": msg, "all": true })).await;
    }
    assert_eq!(status(&wt), "");
    assert_eq!(git_out(&e.repo, &["log", "--format=%s", "main..feat/wt"]), "feat: two\nfeat: one");

    commit_file(&e.repo, "main.txt", "m\n");
    assert_eq!(e.view("feat/wt").await["behind"], 1);
    let r = e.call("workspace.rebase", json!({ "branch": "feat/wt" })).await;
    assert_eq!(r["conflicts"], json!([]), "{r}");
    assert!(is_ancestor(&e.repo, "main", "feat/wt"));
    assert!(wt.join("main.txt").exists(), "rebased in its worktree");
    assert_eq!(status(&wt), "");

    // Squash without Rebase: the branch's commits collapse into one, merged into main by a merge commit.
    let before = rev(&e.repo, "main");
    let m = e.call("branches.merge", json!({ "branch": "feat/wt", "squash": true, "deleteBranch": true })).await;
    assert_eq!(m["deleted"], true, "{m}");
    assert_eq!(git_out(&e.repo, &["log", "--no-merges", "--format=%s", &format!("{before}..main")]).lines().next(), Some("squash | feat/wt"));
    assert_eq!(git_out(&e.repo, &["rev-list", "--no-merges", "--count", &format!("{before}..main")]), "1", "one squash commit");
    let files = git_out(&e.repo, &["ls-tree", "--name-only", "main"]);
    assert!(files.contains("one.txt") && files.contains("two.txt"), "{files}");
    assert!(rev(&e.repo, "refs/heads/feat/wt").is_empty());
    assert!(!wt.exists(), "worktree folder removed");
    assert_eq!(e.head(&e.repo), "main");
}

/// WT-11: a release whose branch only origin has (pushed from another clone, local copy gone). Starting an agent
/// on it brings the release branch down, tracking origin, and starts the worktree from it.
#[tokio::test]
async fn wt11_agent_on_a_release_only_origin_has() {
    let e = env().await;
    e.call("releases.create", json!({ "version": "1.0.1", "kind": "hotfix" })).await;
    commit_file(&e.repo, "fix.txt", "x\n");
    sh(&e.repo, &["switch", "-q", "-c", "tmp"]);
    sh(&e.repo, &["push", "-q", "origin", "tmp:release/1.0.1"]);
    sh(&e.repo, &["fetch", "-q", "origin"]);
    sh(&e.repo, &["switch", "-q", "main"]);
    sh(&e.repo, &["branch", "-qD", "release/1.0.1", "tmp"]);
    assert!(rev(&e.repo, "refs/heads/release/1.0.1").is_empty());

    let r = e.call("items.create", json!({ "release": "1.0.1", "kind": "fix", "description": "x", "branchName": "fix/x", "where": "worktree" })).await;
    let wt = PathBuf::from(r["worktree"].as_str().unwrap_or_else(|| panic!("no worktree: {r}")));
    assert_eq!(e.head(&wt), "fix/x");
    assert_eq!(rev(&e.repo, "fix/x"), rev(&e.repo, "origin/release/1.0.1"), "starts at origin's release");
    assert_eq!(rev(&e.repo, "release/1.0.1"), rev(&e.repo, "origin/release/1.0.1"));
    assert_eq!(git_out(&e.repo, &["rev-parse", "--abbrev-ref", "release/1.0.1@{u}"]), "origin/release/1.0.1");
    assert_eq!(e.head(&e.repo), "main", "the main checkout stays where it was");
    assert_eq!(e.view("fix/x").await["parent"], "release/1.0.1");
}

/// WT-02: an existing branch opened in a worktree and closed again. Closing is refused while the worktree holds
/// uncommitted work, unless forced. The branch stays either way.
#[tokio::test]
async fn wt02_open_an_existing_branch_in_a_worktree_and_remove_it() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/e"]);
    commit_file(&e.repo, "e.txt", "e\n");
    sh(&e.repo, &["switch", "-q", "main"]);

    let path = e.call("worktrees.create", json!({ "branch": "feat/e" })).await["path"].as_str().unwrap().to_string();
    let wt = PathBuf::from(&path);
    assert_eq!(e.head(&wt), "feat/e");
    assert!(wt.join("e.txt").exists());
    assert!(e.view("feat/e").await["worktree"].is_string());

    std::fs::write(wt.join("scratch.txt"), "wip\n").unwrap();
    e.refused("worktrees.remove", json!({ "path": path })).await;
    assert!(wt.join("scratch.txt").exists(), "refused: the work stays");
    e.call("worktrees.remove", json!({ "path": path, "force": true })).await;
    assert!(!wt.exists());
    assert_eq!(rev(&e.repo, "refs/heads/feat/e").len(), 40, "the branch stays");
    assert!(e.view("feat/e").await["worktree"].is_null());
}

/// WT-13: a worktree folder that lost its `.git` (deleted halfway outside the app, as when a locked file on Windows
/// stops the rest). Git still lists it and holds its branch, but cannot read or remove it. The map reads it without
/// running git in it (each refresh used to log "git rev-parse --git-path … failed: not a git repository"). Its WIP
/// reads as empty, and Delete drops git's record and the files left, which frees the branch.
#[tokio::test]
async fn wt13_remove_a_worktree_whose_git_file_is_gone() {
    let e = env().await;
    let path = e.call("worktrees.create", json!({ "branch": "feat/half" })).await["path"].as_str().unwrap().to_string();
    let wt = PathBuf::from(&path);
    std::fs::write(wt.join("left.txt"), "left\n").unwrap();
    std::fs::remove_file(wt.join(".git")).unwrap();

    assert!(e.view("feat/half").await["worktree"].is_string(), "git still lists it");
    assert_eq!(e.call("workspace.files", json!({ "branch": "feat/half", "mode": "wip" })).await, json!([]));
    e.call("worktrees.remove", json!({ "branch": "feat/half", "path": path })).await;
    assert!(!wt.exists(), "the files left go too");
    assert!(!git_out(&e.repo, &["worktree", "list"]).contains("feat/half"));
    assert_eq!(rev(&e.repo, "refs/heads/feat/half").len(), 40, "the branch stays");
    sh(&e.repo, &["switch", "-q", "feat/half"]);
    // The log is shared by the tests running alongside: only what ran in the worktree (in_progress, wip_count).
    let ran_there = |t: &str| t.contains("not a git repository") && (t.contains("--git-path") || t.starts_with("git status"));
    let failed: Vec<_> = gitnetix_core::log::all().into_iter().filter(|l| l.error && ran_there(&l.text)).map(|l| l.text).collect();
    assert!(failed.is_empty(), "{failed:#?}");
}

/// WT-08: Continue on a branch open in a worktree sends `worktrees.remove`, then `workspace.switch` (`continueOn` in
/// BranchMenu.tsx). The map keeps reading WIP meanwhile, as the watcher's refreshes do: it must never get the files git
/// is halfway through deleting or rewriting (they flashed on the map as hundreds of changed files).
#[tokio::test]
async fn wt08_continue_on_a_worktree_branch_checks_it_out_here() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/c"]);
    // Enough files for git to take a while over both steps.
    for i in 0..1500 {
        std::fs::write(e.repo.join(format!("f{i}.txt")), format!("{i}\n")).unwrap();
    }
    sh(&e.repo, &["add", "-A"]);
    sh(&e.repo, &["commit", "-qm", "many files"]);
    sh(&e.repo, &["switch", "-q", "main"]);
    let path = e.call("worktrees.create", json!({ "branch": "feat/c" })).await["path"].as_str().unwrap().to_string();
    let wt = PathBuf::from(&path);

    std::fs::write(wt.join("scratch.txt"), "wip\n").unwrap();
    e.refused("worktrees.remove", json!({ "branch": "feat/c", "path": path })).await;
    assert!(wt.join("scratch.txt").exists(), "refused: the work stays");
    std::fs::remove_file(wt.join("scratch.txt")).unwrap();

    let done = std::sync::atomic::AtomicBool::new(false);
    let act = async {
        e.call("worktrees.remove", json!({ "branch": "feat/c", "path": path })).await;
        e.call("workspace.switch", json!({ "branch": "feat/c" })).await;
        done.store(true, std::sync::atomic::Ordering::SeqCst);
    };
    let read = async {
        let mut seen = Vec::new();
        while !done.load(std::sync::atomic::Ordering::SeqCst) {
            for b in ["main", "feat/c"] {
                let n = e.call("workspace.files", json!({ "branch": b, "mode": "wip" })).await.as_array().unwrap().len();
                if n > 0 {
                    seen.push(format!("{b}: {n} WIP files"));
                }
            }
            let ov = e.call("workspace.overview", json!({})).await;
            seen.extend(ov["branches"].as_array().unwrap().iter().filter(|b| b["wip"] != 0).map(|b| format!("map: {} WIP {}", b["name"], b["wip"])));
        }
        seen
    };
    let ((), seen) = tokio::join!(act, read);
    assert!(seen.is_empty(), "WIP read while git rewrote the checkouts: {seen:?}");

    assert!(!wt.exists());
    assert_eq!(e.head(&e.repo), "feat/c");
    assert_eq!(status(&e.repo), "");
    let v = e.view("feat/c").await;
    assert!(v["worktree"].is_null() && v["checkedOut"] == true && v["wip"] == 0, "{v:#}");
}

/// The project's worktrees as the Worktrees & agents page lists them (`worktrees.list`), main checkout left out.
async fn listed_worktrees(e: &Env) -> Vec<(String, String)> {
    let list = e.call("worktrees.list", json!({})).await;
    let mut out: Vec<(String, String)> = list
        .as_array()
        .unwrap()
        .iter()
        .filter(|w| w["projectId"] == e.pid.as_str() && w["main"] == false)
        .map(|w| (w["branch"].as_str().unwrap().to_string(), w["path"].as_str().unwrap().to_string()))
        .collect();
    out.sort();
    out
}

/// The project's branches the map gets with a worktree, and its path.
async fn mapped_worktrees(e: &Env) -> Vec<(String, String)> {
    let ov = e.call("workspace.overview", json!({})).await;
    let mut out: Vec<(String, String)> = ov["branches"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|b| Some((b["name"].as_str()?.to_string(), b["worktree"].as_str()?.to_string())))
        .collect();
    out.sort();
    out
}

#[tokio::test]
async fn wt09_worktrees_page_and_map_list_the_same_worktrees() {
    // WT-09: an open worktree, one whose branch is merged into main with nothing of its own left, then one removed.
    let e = env().await;
    let open = e.call("worktrees.create", json!({ "branch": "feat/open" })).await["path"].as_str().unwrap().to_string();
    commit_file(Path::new(&open), "open.txt", "open\n");
    let done = e.call("worktrees.create", json!({ "branch": "feat/done" })).await["path"].as_str().unwrap().to_string();
    commit_file(Path::new(&done), "done.txt", "done\n");
    sh(&e.repo, &["merge", "-q", "--no-ff", "feat/done", "-m", "Merge feat/done"]);
    commit_file(&e.repo, "later.txt", "main moved on\n");

    let listed = listed_worktrees(&e).await;
    assert_eq!(listed.len(), 2, "{listed:?}");
    assert_eq!(mapped_worktrees(&e).await, listed, "the map gets every worktree the page lists, at the same path");
    let merged = e.view("feat/done").await;
    assert_eq!(merged["merged"], true, "feat/done is merged into main: {merged:#}");
    assert_eq!(merged["worktree"], json!(done), "and still flagged with its worktree, which keeps it a tile on the map");

    e.call("worktrees.remove", json!({ "path": done })).await;
    let listed = listed_worktrees(&e).await;
    assert_eq!(listed, vec![("feat/open".to_string(), open)]);
    assert_eq!(mapped_worktrees(&e).await, listed, "a removed worktree leaves both");
}
