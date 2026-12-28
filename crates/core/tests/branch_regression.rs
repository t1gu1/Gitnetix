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

// ---------------------------------------------------------------- Conflicts settled by hand

/// `files` committed on main, then changed by a commit on feat/x and by another on main. An empty text deletes the file.
/// feat/x is checked out.
fn diverge(e: &Env, files: &[(&str, &str, &str, &str)]) {
    let write = |pick: fn(&(&str, &str, &str, &str)) -> String, message: &str| {
        for f in files {
            let (path, body) = (e.repo.join(f.0), pick(f));
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            if body.is_empty() {
                let _ = std::fs::remove_file(path);
            } else {
                std::fs::write(path, body).unwrap();
            }
        }
        sh(&e.repo, &["add", "-A"]);
        sh(&e.repo, &["commit", "-qm", message]);
    };
    write(|f| f.1.into(), "base");
    sh(&e.repo, &["switch", "-qc", "feat/x"]);
    write(|f| f.2.into(), "feat side");
    sh(&e.repo, &["switch", "-q", "main"]);
    write(|f| f.3.into(), "main side");
    sh(&e.repo, &["switch", "-q", "feat/x"]);
}

impl Env {
    /// What the resolver shows of a conflicted file of feat/x.
    async fn conflict(&self, path: &str) -> Value {
        self.call("conflicts.get", json!({ "branch": "feat/x", "path": path })).await
    }

    /// A choice made on the file as it is now; whether it is settled.
    async fn choose(&self, path: &str, mut choice: Value) -> bool {
        choice["branch"] = json!("feat/x");
        choice["path"] = json!(path);
        choice["hash"] = self.conflict(path).await["hash"].clone();
        self.call("conflicts.resolve", choice).await["done"].as_bool().unwrap()
    }

    fn read(&self, path: &str) -> String {
        std::fs::read_to_string(self.repo.join(path)).unwrap()
    }
}

/// CF-01: with AI off, a rebase stops on conflicts of every kind. Each file's diff shows them, each choice lands in the
/// file, the last one stages it, and Continue finishes the rebase.
#[tokio::test]
async fn cf01_resolve_a_rebase_by_hand() {
    let e = env().await;
    diverge(
        &e,
        &[
            // Four lines between them: git takes changes any closer for one conflict.
            ("src/app.ts", "a\nb\n1\n2\n3\n4\nf\ng\n", "a\nB feat\n1\n2\n3\n4\nF feat\ng\n", "a\nB main\n1\n2\n3\n4\nF main\ng\n"),
            ("src/[id].tsx", "a\n", "feat\n", "main\n"),
            ("src/i.tsx", "a\n", "feat\n", "main\n"),
            ("deleted.txt", "a\nb\nc\n", "a\nb\nc\nmore\n", ""),
            ("dropped.txt", "a\nb\nc\n", "", "a\nb\nc\nmore\n"),
            ("both.txt", "", "feat\n", "main\n"),
        ],
    );
    let r = e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "main" })).await;
    let mut files = vec!["both.txt", "deleted.txt", "dropped.txt", "src/[id].tsx", "src/app.ts", "src/i.tsx"];
    assert_eq!(r["conflicts"], json!(files), "{r}");

    // The rebase replays feat/x: main is what the files hold now, feat/x's commit what comes in.
    let list = e.call("conflicts.list", json!({ "branch": "feat/x" })).await;
    assert_eq!((&list["op"], &list["files"], &list["resolved"]), (&json!("rebase"), &json!(files), &json!([])), "{list}");
    assert_eq!((&list["current"]["branch"], &list["incoming"]["branch"], &list["incoming"]["subject"]), (&json!("main"), &json!("feat/x"), &json!("feat side")), "{list}");

    // The plain diff used to come back empty.
    let diff = e.call("workspace.diff", json!({ "branch": "feat/x", "mode": "wip", "staged": false, "path": "src/app.ts" })).await;
    let added: Vec<&str> = diff[0]["lines"].as_array().unwrap().iter().filter(|l| l["kind"] == "+").map(|l| l["text"].as_str().unwrap()).collect();
    assert!(added.contains(&"B feat") && added.iter().any(|l| l.starts_with("<<<<<<<")), "{diff}");

    let c = e.conflict("src/app.ts").await;
    assert_eq!(c["kind"], "lines");
    assert_eq!(c["blocks"][0], json!({ "line": 2, "current": ["B main"], "incoming": ["B feat"], "before": ["a"], "after": ["1", "2", "3"] }));
    assert_eq!(c["blocks"][1]["before"], json!(["2", "3", "4"]));
    assert!(!e.choose("src/app.ts", json!({ "block": 1, "take": "text", "text": "F both" })).await, "one conflict left");
    assert_eq!(e.conflict("src/app.ts").await["blocks"].as_array().unwrap().len(), 1);
    assert!(e.choose("src/app.ts", json!({ "block": 0, "take": "both" })).await);
    assert_eq!(e.read("src/app.ts"), "a\nB main\nB feat\n1\n2\n3\n4\nF both\ng\n");
    assert!(e.conflict("src/app.ts").await.is_null(), "no longer in conflict");

    // The brackets of a name are no pattern: the file next to it keeps its conflict.
    assert!(e.choose("src/[id].tsx", json!({ "take": "incoming" })).await);
    assert!(e.read("src/i.tsx").contains("<<<<<<<"));
    assert!(e.choose("src/i.tsx", json!({ "take": "current" })).await);

    // Changed on one side, deleted on the other: what the change is, then keep or delete.
    let c = e.conflict("deleted.txt").await;
    assert_eq!((&c["kind"], &c["current"], &c["incoming"]), (&json!("presence"), &json!(null), &json!("")), "{c}");
    assert_eq!(c["hunks"][0]["lines"].as_array().unwrap().last().unwrap(), &json!({ "kind": "+", "text": "more" }));
    assert!(e.choose("deleted.txt", json!({ "take": "keep" })).await);
    assert!(e.choose("dropped.txt", json!({ "take": "delete" })).await);
    assert!(e.choose("both.txt", json!({ "block": 0, "take": "incoming" })).await);

    let list = e.call("conflicts.list", json!({ "branch": "feat/x" })).await;
    files.sort();
    assert_eq!((&list["files"], &list["resolved"]), (&json!([]), &json!(files)), "{list}");
    let v = e.view("feat/x").await;
    assert_eq!((&v["conflict"], &v["inProgress"]), (&json!(false), &json!("rebase")), "ready to continue: {v}");

    let r = e.call("conflicts.continue", json!({ "branch": "feat/x" })).await;
    assert_eq!(r["conflicts"], json!([]), "{r}");
    assert_eq!(e.head(&e.repo), "feat/x");
    assert_eq!(status(&e.repo), "");
    assert!(is_ancestor(&e.repo, "main", "feat/x"));
    assert_eq!(git_out(&e.repo, &["log", "--format=%s", "main..feat/x"]), "feat side");
    assert_eq!((e.read("src/[id].tsx").as_str(), e.read("src/i.tsx").as_str(), e.read("both.txt").as_str()), ("feat\n", "main\n", "feat\n"));
    assert_eq!(e.read("deleted.txt"), "a\nb\nc\nmore\n");
    assert!(!e.repo.join("dropped.txt").exists());
    assert_eq!(e.call("conflicts.list", json!({ "branch": "feat/x" })).await["op"], json!(null));
}

/// CF-02: a rebase of two commits that both conflict stops twice. Continue says which files the second one stopped on.
#[tokio::test]
async fn cf02_continue_stops_on_the_next_commit() {
    let e = env().await;
    diverge(&e, &[("one.txt", "a\n", "feat\n", "main\n"), ("two.txt", "a\n", "a\n", "main\n")]);
    commit_file(&e.repo, "two.txt", "feat\n");
    e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "main" })).await;
    let why = e.refused("conflicts.continue", json!({ "branch": "feat/x" })).await;
    assert!(why.contains("one.txt"), "{why}");
    // To what main has: the first commit has nothing left, git drops it.
    assert!(e.choose("one.txt", json!({ "take": "current" })).await);
    let r = e.call("conflicts.continue", json!({ "branch": "feat/x" })).await;
    assert_eq!(r["conflicts"], json!(["two.txt"]), "{r}");
    let list = e.call("conflicts.list", json!({ "branch": "feat/x" })).await;
    assert_eq!((&list["files"], &list["resolved"], &list["incoming"]["subject"]), (&json!(["two.txt"]), &json!([]), &json!("edit two.txt")), "one.txt belongs to the step before: {list}");
    let why = e.refused("conflicts.restore", json!({ "branch": "feat/x", "path": "one.txt" })).await;
    assert!(why.contains("one.txt"), "{why}");
    assert!(e.choose("two.txt", json!({ "take": "incoming" })).await);
    assert_eq!(e.call("conflicts.continue", json!({ "branch": "feat/x" })).await["conflicts"], json!([]));
    assert_eq!(git_out(&e.repo, &["log", "--format=%s", "main..feat/x"]), "edit two.txt");
    assert_eq!((e.read("one.txt").as_str(), e.read("two.txt").as_str()), ("main\n", "feat\n"));
    let why = e.refused("conflicts.continue", json!({ "branch": "feat/x" })).await;
    assert!(why.contains("not in the middle"), "{why}");
}

/// CF-03: a choice made on a file that changed since it was shown is refused, and so is one that does not fit: nothing
/// is written then.
#[tokio::test]
async fn cf03_a_choice_on_an_outdated_file_is_refused() {
    let e = env().await;
    diverge(&e, &[("a.txt", "a\nb\n", "a\nfeat\n", "a\nmain\n"), ("gone.txt", "a\n", "feat\n", "")]);
    e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "main" })).await;
    let c = e.conflict("a.txt").await;
    let choice = |more: Value| {
        let mut p = json!({ "branch": "feat/x", "path": "a.txt", "hash": c["hash"], "take": "current" });
        p.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        p
    };
    let before = e.read("a.txt");
    for (bad, says) in [
        (json!({ "block": 1 }), "choose again"),
        (json!({ "take": "keep" }), "does not fit"),
        (json!({ "take": "text", "text": "no block" }), "does not fit"),
        (json!({ "take": "text", "block": 0, "text": "x\n>>>>>>> feat\n" }), "markers"),
        (json!({ "take": "asIs" }), "markers are still in a.txt"),
        (json!({ "take": "mine" }), "unknown choice"),
        (json!({ "path": "README.md" }), "no longer in conflict"),
        (json!({ "path": "gone.txt", "hash": e.conflict("gone.txt").await["hash"], "take": "both" }), "does not fit"),
    ] {
        let why = e.refused("conflicts.resolve", choice(bad.clone())).await;
        assert!(why.contains(says), "{bad}: {why}");
    }
    assert_eq!(e.read("a.txt"), before);
    // Settled in an editor meanwhile, down to its last marker: the outdated choice would undo that.
    std::fs::write(e.repo.join("a.txt"), "a\nedited\n").unwrap();
    let why = e.refused("conflicts.resolve", choice(json!({ "block": 0 }))).await;
    assert!(why.contains("choose again"), "{why}");
    let c = e.conflict("a.txt").await;
    assert_eq!((&c["kind"], &c["blocks"]), (&json!("lines"), &json!([])), "{c}");
    assert!(e.choose("a.txt", json!({ "take": "asIs" })).await);
    assert_eq!((e.read("a.txt").as_str(), git_out(&e.repo, &["show", ":a.txt"]).as_str()), ("a\nedited\n", "a\nedited"));
}

/// CF-04: a conflict comes back as git left it, half settled, staged or its file deleted, until the rebase moves on.
#[tokio::test]
async fn cf04_start_a_conflict_over() {
    let e = env().await;
    diverge(&e, &[("a.txt", "b\n1\n2\n3\n4\nf\n", "feat\n1\n2\n3\n4\nF\n", "main\n1\n2\n3\n4\nM\n"), ("gone.txt", "a\n", "feat\n", ""), ("dropped.txt", "a\n", "", "main\n")]);
    e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "main" })).await;
    let restore = |path: &'static str| e.call("conflicts.restore", json!({ "branch": "feat/x", "path": path }));
    assert!(!e.choose("a.txt", json!({ "block": 0, "take": "current" })).await);
    restore("a.txt").await;
    assert_eq!(e.conflict("a.txt").await["blocks"].as_array().unwrap().len(), 2, "both conflicts are back");
    assert!(e.choose("a.txt", json!({ "take": "incoming" })).await);
    assert!(e.choose("gone.txt", json!({ "take": "delete" })).await);
    assert!(e.choose("dropped.txt", json!({ "take": "delete" })).await);
    for f in ["a.txt", "gone.txt", "dropped.txt"] {
        restore(f).await;
    }
    let list = e.call("conflicts.list", json!({ "branch": "feat/x" })).await;
    assert_eq!((&list["files"], &list["resolved"]), (&json!(["a.txt", "dropped.txt", "gone.txt"]), &json!([])), "{list}");
    assert_eq!(e.conflict("a.txt").await["blocks"][1]["incoming"], json!(["F"]));
    assert_eq!((e.read("gone.txt").as_str(), e.read("dropped.txt").as_str()), ("feat\n", "main\n"));

    for (f, take) in [("a.txt", "current"), ("gone.txt", "delete"), ("dropped.txt", "keep")] {
        assert!(e.choose(f, json!({ "take": take })).await, "{f}");
    }
    // Everything as main has it: the commit goes, and none of it can come back.
    e.call("conflicts.continue", json!({ "branch": "feat/x" })).await;
    assert_eq!(rev(&e.repo, "feat/x"), rev(&e.repo, "main"));
    let why = e.refused("conflicts.restore", json!({ "branch": "feat/x", "path": "a.txt" })).await;
    assert!(why.contains("no conflict to bring back"), "{why}");
    assert_eq!(status(&e.repo), "");
}

/// CF-05: a merge, a cherry-pick and a revert started in a terminal finish by hand too, each side named. Resolved to
/// what the branch had, a cherry-pick has nothing to commit: it is left out instead of staying stuck.
#[tokio::test]
async fn cf05_finish_a_merge_a_cherry_pick_and_a_revert_by_hand() {
    let e = env().await;
    diverge(&e, &[("a.txt", "a\n", "feat\n", "main\n")]);
    let git = |args: &[&str]| Command::new("git").current_dir(&e.repo).args(args).output().unwrap().status.success();
    let go = || e.call("conflicts.continue", json!({ "branch": "feat/x" }));

    assert!(!git(&["cherry-pick", "main"]));
    let list = e.call("conflicts.list", json!({ "branch": "feat/x" })).await;
    assert_eq!((&list["op"], &list["current"]["branch"], &list["incoming"]["subject"]), (&json!("cherry-pick"), &json!("feat/x"), &json!("main side")), "{list}");
    let tip = rev(&e.repo, "feat/x");
    assert!(e.choose("a.txt", json!({ "take": "current" })).await);
    assert_eq!(go().await["conflicts"], json!([]));
    assert_eq!((rev(&e.repo, "feat/x"), status(&e.repo)), (tip.clone(), String::new()), "nothing to copy");
    assert!(e.view("feat/x").await["inProgress"].is_null());

    assert!(!git(&["cherry-pick", "main"]));
    assert!(e.choose("a.txt", json!({ "take": "both" })).await);
    go().await;
    assert_eq!(git_out(&e.repo, &["log", "-1", "--format=%s"]), "main side");
    assert_eq!(e.read("a.txt"), "feat\nmain\n");

    // Reverting the first commit: what comes in is the file as it was before it.
    assert!(!git(&["revert", "--no-edit", &tip]));
    let list = e.call("conflicts.list", json!({ "branch": "feat/x" })).await;
    assert_eq!((&list["op"], &list["incoming"]["subject"]), (&json!("revert"), &json!("feat side")), "{list}");
    assert!(e.choose("a.txt", json!({ "block": 0, "take": "text", "text": "" })).await);
    go().await;
    assert_eq!((git_out(&e.repo, &["log", "-1", "--format=%s"]).as_str(), e.read("a.txt").as_str()), ("Revert \"feat side\"", ""));

    // On origin with a commit of someone else's: a merge is no reason to force push over it.
    sh(&e.repo, &["reset", "-q", "--hard", "main"]);
    sh(&e.repo, &["push", "-q", "-u", "origin", "feat/x"]);
    sh(&e.repo, &["reset", "-q", "--hard", &tip]);
    sh(&e.repo, &["update-ref", "refs/remotes/origin/feat/x", &git_out(&e.repo, &["commit-tree", "-p", "main", "-m", "theirs", "main^{tree}"])]);
    assert!(!git(&["merge", "main"]));
    let list = e.call("conflicts.list", json!({ "branch": "feat/x" })).await;
    assert_eq!((&list["op"], &list["current"]["branch"], &list["incoming"]["branch"]), (&json!("merge"), &json!("feat/x"), &json!("main")), "{list}");
    assert!(e.choose("a.txt", json!({ "take": "current" })).await);
    assert!(go().await["forcePushTo"].is_null());
    assert_eq!(git_out(&e.repo, &["log", "-1", "--format=%P"]), format!("{tip} {}", rev(&e.repo, "main")), "a merge is a merge, even when it changes nothing");
}

/// CF-06: a file staged with its markers ("Stage all") stops Continue, whatever its name and the user's diff settings.
/// A page that shows markers as text does not.
#[tokio::test]
async fn cf06_continue_refuses_markers_left_in_a_file() {
    let e = env().await;
    let page = "Git writes:\n<<<<<<< HEAD\nyours\n=======\ntheirs\n>>>>>>> feat\n";
    diverge(&e, &[("données/été.txt", "a\n", "feat\n", "main\n"), ("guide.md", "a\n", &format!("{page}feat\n"), "main\n")]);
    sh(&e.repo, &["config", "diff.mnemonicPrefix", "true"]);
    e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "main" })).await;
    e.call("workspace.stage", json!({ "branch": "feat/x" })).await;
    let why = e.refused("conflicts.continue", json!({ "branch": "feat/x" })).await;
    assert!(why.contains("données/été.txt"), "{why}");
    let list = e.call("conflicts.list", json!({ "branch": "feat/x" })).await;
    assert_eq!((&list["files"], &list["resolved"]), (&json!([]), &json!(["données/été.txt", "guide.md"])), "{list}");
    for f in ["données/été.txt", "guide.md"] {
        e.call("conflicts.restore", json!({ "branch": "feat/x", "path": f })).await;
    }
    let c = e.conflict("guide.md").await;
    assert_eq!((c["blocks"].as_array().unwrap().len(), &c["blocks"][0]["current"]), (1, &json!(["main"])), "{c}");
    assert!(e.choose("guide.md", json!({ "take": "incoming" })).await);
    assert_eq!(e.read("guide.md"), format!("{page}feat\n"));
    assert!(e.choose("données/été.txt", json!({ "take": "incoming" })).await);
    // Edited after it was staged: the rebase would refuse, with a message that says nothing of it.
    std::fs::write(e.repo.join("guide.md"), format!("{page}later\n")).unwrap();
    let why = e.refused("conflicts.continue", json!({ "branch": "feat/x" })).await;
    assert!(why.contains("guide.md") && why.contains("stage or discard"), "{why}");
    e.call("workspace.stage", json!({ "branch": "feat/x", "paths": ["guide.md"] })).await;
    assert_eq!(e.call("conflicts.continue", json!({ "branch": "feat/x" })).await["conflicts"], json!([]));
    assert_eq!(git_out(&e.repo, &["show", "feat/x:guide.md"]), format!("{page}later"));
}

/// CF-07: a binary file, a link and a submodule both sides changed: one side's version stays whole. The submodule's
/// clone follows, and both halves of a rename are kept or deleted.
#[cfg(unix)]
#[tokio::test]
async fn cf07_keep_one_side_of_what_has_no_lines() {
    let e = env().await;
    let lib = e.root.join("lib");
    std::fs::create_dir(&lib).unwrap();
    sh(&lib, &["init", "-q", "-b", "main"]);
    config(&lib, "t@example.com");
    for n in ["1", "2", "3"] {
        commit_file(&lib, "lib.txt", n);
    }
    let pin = |n: usize| rev(&lib, &format!("main~{}", 3 - n));
    let commit = |n: usize, link: &str, pic: &[u8], moved: &str, message: &str| {
        std::fs::write(e.repo.join("pic.bin"), pic).unwrap();
        let _ = std::fs::remove_file(e.repo.join("link"));
        std::os::unix::fs::symlink(link, e.repo.join("link")).unwrap();
        sh(&e.repo.join("lib"), &["checkout", "-q", &pin(n)]);
        if moved != "name.txt" {
            sh(&e.repo, &["mv", "name.txt", moved]);
        }
        sh(&e.repo, &["add", "-A"]);
        sh(&e.repo, &["commit", "-qm", message]);
    };
    sh(&e.repo, &["-c", "protocol.file.allow=always", "submodule", "--quiet", "add", lib.to_str().unwrap(), "lib"]);
    std::fs::write(e.repo.join("name.txt"), "a\nb\nc\nd\n").unwrap();
    commit(1, "a", b"\0one", "name.txt", "base");
    sh(&e.repo, &["switch", "-qc", "feat/x"]);
    commit(2, "feat", b"\0feat", "feat.txt", "feat side");
    sh(&e.repo, &["switch", "-q", "main"]);
    // Two commits the clone can't go to by moving forward: git merges pins only then.
    sh(&lib, &["checkout", "-q", "--orphan", "other"]);
    sh(&lib, &["commit", "-qm", "unrelated"]);
    let other = rev(&lib, "HEAD");
    sh(&lib, &["switch", "-q", "main"]);
    sh(&e.repo.join("lib"), &["fetch", "-q", "origin"]);
    commit(1, "main", b"\0main", "main.txt", "main side");
    sh(&e.repo.join("lib"), &["checkout", "-q", &other]);
    sh(&e.repo, &["commit", "-qam", "main's pin"]);
    e.call("workspace.switch", json!({ "branch": "feat/x" })).await;
    let r = e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "main" })).await;
    assert_eq!(r["conflicts"], json!(["feat.txt", "lib", "link", "main.txt", "name.txt", "pic.bin"]), "{r}");

    for (f, current, incoming) in [("pic.bin", "", ""), ("link", "main", "feat"), ("lib", &other[..7], &pin(2)[..7])] {
        let c = e.conflict(f).await;
        assert_eq!((&c["kind"], &c["current"], &c["incoming"]), (&json!("whole"), &json!(current), &json!(incoming)), "{f}: {c}");
        let why = e.refused("conflicts.resolve", json!({ "branch": "feat/x", "path": f, "hash": c["hash"], "take": "both" })).await;
        assert!(why.contains("does not fit"), "{why}");
        assert!(e.choose(f, json!({ "take": "incoming" })).await);
    }
    let blobs = e.call("workspace.blobs", json!({ "branch": "feat/x", "mode": "wip", "path": "feat.txt", "staged": false })).await;
    assert!(blobs["old"].is_null() && blobs["new"].is_string(), "main has no feat.txt: {blobs}");
    assert_eq!(std::fs::read(e.repo.join("pic.bin")).unwrap(), b"\0feat");
    assert_eq!(std::fs::read_link(e.repo.join("link")).unwrap(), Path::new("feat"));
    assert_eq!((git_out(&e.repo, &["rev-parse", ":lib"]), rev(&e.repo.join("lib"), "HEAD")), (pin(2), pin(2)), "the pin and its clone");
    // A link is put back a link, not a text with markers in it.
    e.call("conflicts.restore", json!({ "branch": "feat/x", "path": "link" })).await;
    assert_eq!(std::fs::read_link(e.repo.join("link")).unwrap(), Path::new("main"));
    assert!(e.choose("link", json!({ "take": "current" })).await);

    assert!(e.choose("main.txt", json!({ "take": "delete" })).await);
    assert!(e.choose("feat.txt", json!({ "take": "keep" })).await);
    assert!(e.choose("name.txt", json!({ "take": "delete" })).await);
    assert_eq!(e.call("conflicts.continue", json!({ "branch": "feat/x" })).await["conflicts"], json!([]));
    assert_eq!(git_out(&e.repo, &["diff", "--name-status", "main", "feat/x"]), "R100\tmain.txt\tfeat.txt\nM\tlib\nM\tpic.bin");
    assert_eq!(status(&e.repo), "");
}

/// CF-08: uncommitted changes put back with conflicts (a stash) have no rebase around them: resolved, they are ready to
/// commit. In a worktree, only its own files are touched.
#[tokio::test]
async fn cf08_resolve_a_stash_in_a_worktree() {
    let e = env().await;
    commit_file(&e.repo, "a.txt", "a\n");
    let wt = PathBuf::from(e.call("worktrees.create", json!({ "branch": "feat/x" })).await["path"].as_str().unwrap());
    std::fs::write(wt.join("a.txt"), "mine\n").unwrap();
    e.call("branches.stash", json!({ "branch": "feat/x" })).await;
    commit_file(&wt, "a.txt", "committed\n");
    let sha = e.call("stashes.list", json!({})).await[0]["sha"].as_str().unwrap().to_string();
    let r = e.call("stashes.apply", json!({ "branch": "feat/x", "sha": sha, "pop": true })).await;
    assert_eq!((&r["conflicts"], &r["dropped"]), (&json!(["a.txt"]), &json!(false)));
    let state = |v: Value| (v["conflict"].clone(), v["inProgress"].clone());
    assert_eq!(state(e.view("feat/x").await), (json!(true), json!(null)), "the map says it, with no operation under way");
    let list = e.call("conflicts.list", json!({ "branch": "feat/x" })).await;
    assert_eq!((&list["op"], &list["files"], &list["incoming"]["branch"], &list["incoming"]["sha"]), (&json!(null), &json!(["a.txt"]), &json!(null), &json!(null)), "{list}");
    assert_eq!(e.call("conflicts.list", json!({ "branch": "main" })).await["files"], json!([]), "the main checkout has none");
    assert!(e.choose("a.txt", json!({ "block": 0, "take": "both" })).await);
    assert_eq!(std::fs::read_to_string(wt.join("a.txt")).unwrap(), "committed\nmine\n");
    assert_eq!((status(&wt).as_str(), status(&e.repo).as_str(), e.read("a.txt").as_str()), ("M  a.txt", "", "a\n"));
    assert_eq!(state(e.view("feat/x").await), (json!(false), json!(null)));
    // The last conflict settled, it can still start over.
    e.call("conflicts.restore", json!({ "branch": "feat/x", "path": "a.txt" })).await;
    assert_eq!(status(&wt), "UU a.txt");
    assert!(e.choose("a.txt", json!({ "block": 0, "take": "both" })).await);
    e.call("workspace.commit", json!({ "branch": "feat/x", "message": "both" })).await;
    // Committed, its conflict is over: nothing brings the markers back.
    assert_eq!(e.call("conflicts.list", json!({ "branch": "feat/x" })).await["resolved"], json!([]));
    e.refused("conflicts.restore", json!({ "branch": "feat/x", "path": "a.txt" })).await;
    assert_eq!(e.call("conflicts.list", json!({ "branch": "nowhere" })).await["files"], json!([]));
}

/// CF-09: with AI off, an update from the parent, a cherry-pick and a revert that conflict are refused, the branch as it
/// was. Run again by hand, each stays stopped on its files: aborted, or resolved and carried on. Uncommitted changes to
/// other files stay where they are.
#[tokio::test]
async fn cf09_an_update_a_cherry_pick_and_a_revert_by_hand() {
    let e = env().await;
    diverge(&e, &[("a.txt", "a\n", "feat\n", "main\n")]);
    commit_file(&e.repo, "a.txt", "feat again\n");
    std::fs::write(e.repo.join("README.md"), "# mine\n").unwrap();
    let (tip, main) = (rev(&e.repo, "feat/x"), rev(&e.repo, "main"));
    for (method, vars, op, theirs) in [
        ("branches.sync", json!({ "branch": "feat/x" }), "merge", "main\n"),
        ("commits.cherryPick", json!({ "onto": "feat/x", "sha": main }), "cherry-pick", "main\n"),
        ("commits.revert", json!({ "branch": "feat/x", "sha": rev(&e.repo, "feat/x~1") }), "revert", "a\n"),
    ] {
        let as_it_was = |when: &str| assert_eq!((rev(&e.repo, "feat/x"), e.read("a.txt").as_str(), status(&e.repo).as_str()), (tip.clone(), "feat again\n", " M README.md"), "{method} {when}");
        let err = rpc::call(&e.k, method, e.params(vars.clone())).await.unwrap_err();
        assert!(err.code() == "conflicts" && err.to_string().contains("a.txt"), "{method}: {err}");
        as_it_was("refused");
        assert!(e.view("feat/x").await["inProgress"].is_null(), "{method} refused");

        let mut by_hand = vars.clone();
        by_hand["byHand"] = json!(true);
        for resolve in [false, true] {
            let r = e.call(method, by_hand.clone()).await;
            assert_eq!((&r["conflicts"], &r["sha"]), (&json!(["a.txt"]), &json!(tip)), "{method}: {r}");
            let v = e.view("feat/x").await;
            assert_eq!((&v["inProgress"], &v["conflict"]), (&json!(op), &json!(true)), "{method}: {v}");
            if resolve {
                assert!(e.choose("a.txt", json!({ "take": "both" })).await);
                assert_eq!(e.call("conflicts.continue", json!({ "branch": "feat/x" })).await["conflicts"], json!([]));
                assert_eq!(rev(&e.repo, "feat/x~1"), tip, "{method}");
                assert_eq!((e.read("a.txt"), status(&e.repo).as_str()), (format!("feat again\n{theirs}"), " M README.md"), "{method}");
                sh(&e.repo, &["reset", "-q", "--keep", &tip]);
            } else {
                e.call("workspace.abort", json!({ "branch": "feat/x" })).await;
            }
            as_it_was("taken back");
        }
    }
}

/// CF-10: feat/x and origin's copy both moved on the same line. With AI off the pull is refused, the uncommitted changes
/// where they were. By hand, it stays stopped with origin's copy as the other side. Finished, the uncommitted changes are
/// back on top, or in the stash asked for, and the pull can be undone.
#[tokio::test]
async fn cf10_a_pull_by_hand() {
    let e = env().await;
    commit_file(&e.repo, "b.txt", "1\n2\n3\n4\n5\n6\n7\n8\n9\n");
    sh(&e.repo, &["switch", "-qc", "feat/x"]);
    commit_file(&e.repo, "a.txt", "a\n");
    sh(&e.repo, &["push", "-q", "-u", "origin", "feat/x"]);
    let other = e.teammate("feat/x");
    std::fs::write(other.join("a.txt"), "theirs\n").unwrap();
    commit_file(&other, "b.txt", "one\n2\n3\n4\n5\n6\n7\n8\n9\n");
    commit_file(&other, "a.txt", "theirs\n");
    sh(&other, &["push", "-q"]);
    commit_file(&e.repo, "a.txt", "mine\n");
    let tip = rev(&e.repo, "feat/x");
    let pull = |wip: Option<&str>, by_hand: bool| rpc::call(&e.k, "branches.pull", e.params(json!({ "branch": "feat/x", "wip": wip, "byHand": by_hand })));
    let resolve = || async {
        let list = e.call("conflicts.list", json!({ "branch": "feat/x" })).await;
        assert_eq!((&list["op"], &list["current"]["branch"], &list["incoming"]["branch"]), (&json!("rebase"), &json!("origin/feat/x"), &json!("feat/x")), "{list}");
        assert!(e.choose("a.txt", json!({ "take": "both" })).await);
        let r = e.call("conflicts.continue", json!({ "branch": "feat/x" })).await;
        assert_eq!((&r["conflicts"], &r["stashConflicts"], &r["forcePushTo"]), (&json!([]), &json!([]), &json!(null)), "{r}");
        assert_eq!((rev(&e.repo, "feat/x~1"), e.read("a.txt").as_str()), (rev(&e.repo, "origin/feat/x"), "theirs\nmine\n"));
        r
    };

    // Changes to a file origin's copy leaves alone: nothing to ask about them.
    std::fs::write(e.repo.join("README.md"), "# mine\n").unwrap();
    let err = pull(None, false).await.unwrap_err();
    assert_eq!((err.code(), rev(&e.repo, "feat/x"), status(&e.repo).as_str()), ("conflicts", tip.clone(), " M README.md"), "{err}");
    assert_eq!(pull(None, true).await.unwrap()["conflicts"], json!(["a.txt"]));
    let r = resolve().await;
    assert_eq!(status(&e.repo), " M README.md");
    sh(&e.repo, &["checkout", "-q", "README.md"]);
    e.undo(&r).await;
    assert_eq!((rev(&e.repo, "feat/x"), e.read("a.txt").as_str()), (tip.clone(), "mine\n"));

    // Changes to a file it changes too: they come along, or wait in a stash.
    let changed = "1\n2\n3\n4\n5\n6\n7\n8\nnine\n";
    for wip in ["carry", "stash"] {
        std::fs::write(e.repo.join("b.txt"), changed).unwrap();
        assert_eq!(pull(None, false).await.unwrap_err().code(), "would_overwrite");
        let err = pull(Some(wip), false).await.unwrap_err();
        assert_eq!((err.code(), rev(&e.repo, "feat/x"), e.read("b.txt").as_str()), ("conflicts", tip.clone(), changed), "{wip}: {err}");
        assert_eq!(git_out(&e.repo, &["stash", "list"]), "", "{wip}");
        assert_eq!(pull(Some(wip), true).await.unwrap()["conflicts"], json!(["a.txt"]), "{wip}");
        resolve().await;
        let (text, stashes) = if wip == "carry" { ("one\n2\n3\n4\n5\n6\n7\n8\nnine\n", 0) } else { ("one\n2\n3\n4\n5\n6\n7\n8\n9\n", 1) };
        assert_eq!((e.read("b.txt").as_str(), git_out(&e.repo, &["stash", "list"]).lines().count()), (text, stashes), "{wip}");
        sh(&e.repo, &["reset", "-q", "--hard", &tip]);
    }

    // Put back, they can conflict too: said, instead of a pull that looks clean.
    sh(&e.repo, &["stash", "drop", "-q"]);
    std::fs::write(e.repo.join("b.txt"), "mine\n2\n3\n4\n5\n6\n7\n8\n9\n").unwrap();
    assert_eq!(pull(Some("carry"), true).await.unwrap()["conflicts"], json!(["a.txt"]));
    assert!(e.choose("a.txt", json!({ "take": "both" })).await);
    let r = e.call("conflicts.continue", json!({ "branch": "feat/x" })).await;
    assert_eq!((&r["conflicts"], &r["stashConflicts"]), (&json!([]), &json!(["b.txt"])), "{r}");
}

/// CF-11: a branch with a merge of its own, in a worktree: by hand, its pull stays stopped on merging origin's copy there.
/// Checked out nowhere, it can't stay stopped: refused with what to do, and no folder is left behind.
#[tokio::test]
async fn cf11_a_pull_by_hand_of_a_branch_with_merges() {
    let e = env().await;
    diverge(&e, &[("a.txt", "a\n", "feat\n", "a\n"), ("m.txt", "m\n", "m\n", "main\n")]);
    sh(&e.repo, &["push", "-q", "-u", "origin", "feat/x"]);
    let other = e.teammate("feat/x");
    commit_file(&other, "a.txt", "theirs\n");
    sh(&other, &["push", "-q"]);
    commit_file(&e.repo, "a.txt", "mine\n");
    sh(&e.repo, &["merge", "-q", "--no-edit", "main"]);
    let tip = rev(&e.repo, "feat/x");
    sh(&e.repo, &["switch", "-q", "main"]);

    let err = rpc::call(&e.k, "branches.pull", e.params(json!({ "branch": "feat/x" }))).await.unwrap_err();
    assert_eq!(err.code(), "conflicts", "{err}");
    let why = e.refused("branches.pull", json!({ "branch": "feat/x", "byHand": true })).await;
    assert!(why.contains("feat/x is not checked out"), "{why}");
    let why = e.refused("branches.sync", json!({ "branch": "feat/x", "byHand": true })).await;
    assert!(why.contains("feat/x is not checked out"), "{why}");
    assert_eq!((rev(&e.repo, "feat/x"), git_out(&e.repo, &["worktree", "list"]).lines().count()), (tip.clone(), 1));

    let wt = PathBuf::from(e.call("worktrees.create", json!({ "branch": "feat/x" })).await["path"].as_str().unwrap());
    let r = e.call("branches.pull", json!({ "branch": "feat/x", "byHand": true })).await;
    assert_eq!(r["conflicts"], json!(["a.txt"]), "{r}");
    let list = e.call("conflicts.list", json!({ "branch": "feat/x" })).await;
    assert_eq!((&list["op"], &list["current"]["branch"], &list["incoming"]["branch"]), (&json!("merge"), &json!("feat/x"), &json!("origin/feat/x")), "{list}");
    assert!(e.choose("a.txt", json!({ "take": "incoming" })).await);
    assert_eq!(e.call("conflicts.continue", json!({ "branch": "feat/x" })).await["conflicts"], json!([]));
    assert_eq!(git_out(&wt, &["log", "-1", "--format=%P"]), format!("{tip} {}", rev(&e.repo, "origin/feat/x")));
    assert_eq!((std::fs::read_to_string(wt.join("a.txt")).unwrap().as_str(), status(&wt).as_str()), ("theirs\n", ""));
}

/// CF-12: while feat/x is stopped on something, whatever else would start there is refused, and what is resolved stays.
/// Git's refusal used to end in an abort: of the operation already under way, with the conflicts resolved in it.
#[tokio::test]
async fn cf12_nothing_gives_up_what_a_branch_is_stopped_in() {
    let e = env().await;
    diverge(&e, &[("a.txt", "a\n", "feat\n", "main\n"), ("b.txt", "b\n", "feat\n", "main\n")]);
    sh(&e.repo, &["branch", "feat/y", "feat/x"]);
    sh(&e.repo, &["switch", "-q", "feat/y"]);
    commit_file(&e.repo, "y.txt", "y\n");
    sh(&e.repo, &["switch", "-q", "feat/x"]);
    let (tip, y) = (rev(&e.repo, "feat/x"), rev(&e.repo, "feat/y"));
    for (method, vars, op) in [
        ("commits.cherryPick", json!({ "onto": "feat/x", "sha": rev(&e.repo, "main"), "byHand": true }), "cherry-pick"),
        ("branches.sync", json!({ "branch": "feat/x", "byHand": true }), "merge"),
    ] {
        assert_eq!(e.call(method, vars).await["conflicts"], json!(["a.txt", "b.txt"]));
        for path in ["a.txt", "b.txt"] {
            assert!(e.choose(path, json!({ "take": "both" })).await);
            for by_hand in [false, true] {
                for (method, vars) in [
                    ("commits.cherryPick", json!({ "onto": "feat/x", "sha": y, "byHand": by_hand })),
                    ("commits.revert", json!({ "branch": "feat/x", "sha": tip, "byHand": by_hand })),
                    ("branches.merge", json!({ "branch": "feat/y", "into": "feat/x", "deleteBranch": false })),
                ] {
                    let why = e.refused(method, vars).await;
                    assert!(why.contains(&format!("middle of a {op}")), "{method} during a {op}: {why}");
                }
            }
            assert_eq!((e.view("feat/x").await["inProgress"].as_str(), e.read(path).as_str()), (Some(op), "feat\nmain\n"), "{path}");
        }
        e.call("workspace.abort", json!({ "branch": "feat/x" })).await;
    }

    // A stash put back with conflicts: no operation to name, but its files are not the next one's.
    std::fs::write(e.repo.join("a.txt"), "wip\n").unwrap();
    sh(&e.repo, &["stash", "-q"]);
    commit_file(&e.repo, "a.txt", "later\n");
    assert!(!Command::new("git").current_dir(&e.repo).args(["stash", "apply", "-q"]).status().unwrap().success());
    let why = e.refused("commits.cherryPick", json!({ "onto": "feat/x", "sha": y, "byHand": true })).await;
    assert!(why.contains("still conflicts in a.txt"), "{why}");
    assert!(e.read("a.txt").contains("<<<<<<<"));
}

/// CF-13: "Stage all" takes files with their conflict markers. Continue finds them whatever the file is called, when the
/// other side renamed it, when an attribute hides its diffs or asks for longer markers. A renamed one can be started over,
/// and what is edited once it is settled is not left out unseen.
#[cfg(unix)]
#[tokio::test]
async fn cf13_continue_finds_the_markers_of_any_file() {
    let e = env().await;
    commit_file(&e.repo, ".gitattributes", "package-lock.json -diff\nlong.txt conflict-marker-size=9\n");
    let names = ["back\\slash.txt", "long.txt", "my file.txt", "package-lock.json", "tab\there.txt", "we\"ird.txt"];
    let mut files: Vec<(&str, &str, &str, &str)> = names.iter().map(|n| (*n, "a\n", "feat\n", "main\n")).collect();
    files.push(("old.txt", "1\n2\n3\n4\n5\n", "1\n2\n3\n4\nfeat\n", "1\n2\n3\n4\nmain\n"));
    diverge(&e, &files);
    sh(&e.repo, &["mv", "old.txt", "new.txt"]);
    sh(&e.repo, &["commit", "-q", "--amend", "--no-edit"]);
    let r = e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "main" })).await;
    assert_eq!(r["conflicts"].as_array().unwrap().len(), 7, "{r}");
    e.call("workspace.stage", json!({ "branch": "feat/x" })).await;
    let list = e.call("conflicts.list", json!({ "branch": "feat/x" })).await;
    let mut all: Vec<&str> = names.into_iter().chain(["new.txt"]).collect();
    all.sort();
    assert_eq!((&list["files"], &list["resolved"]), (&json!([]), &json!(all)), "{list}");
    let why = e.refused("conflicts.continue", json!({ "branch": "feat/x" })).await;
    assert!(all.iter().all(|f| why.contains(f)), "{why}");

    for f in all {
        e.call("conflicts.restore", json!({ "branch": "feat/x", "path": f })).await;
        assert_eq!(e.conflict(f).await["blocks"].as_array().unwrap().len(), 1, "{f}");
        assert!(e.choose(f, json!({ "take": "incoming" })).await, "{f}");
    }
    std::fs::write(e.repo.join("new.txt"), "edited since\n").unwrap();
    let why = e.refused("conflicts.continue", json!({ "branch": "feat/x" })).await;
    assert!(why.contains("new.txt changed since it was staged"), "{why}");
    sh(&e.repo, &["checkout", "-q", "new.txt"]);
    assert_eq!(e.call("conflicts.continue", json!({ "branch": "feat/x" })).await["conflicts"], json!([]));
    assert_eq!(git_out(&e.repo, &["show", "feat/x:new.txt"]), "1\n2\n3\n4\nfeat");
    assert_eq!(status(&e.repo), "");

    // The commit box too: a stash put back with conflicts, staged as it is.
    std::fs::write(e.repo.join("package-lock.json"), "wip\n").unwrap();
    std::fs::write(e.repo.join("my file.txt"), "wip\n").unwrap();
    sh(&e.repo, &["stash", "-q"]);
    std::fs::write(e.repo.join("package-lock.json"), "later\n").unwrap();
    commit_file(&e.repo, "my file.txt", "later\n");
    sh(&e.repo, &["commit", "-qam", "later"]);
    assert!(!Command::new("git").current_dir(&e.repo).args(["stash", "apply", "-q"]).status().unwrap().success());
    let why = e.refused("workspace.commit", json!({ "branch": "feat/x", "message": "fix: all", "all": true })).await;
    assert!(why.contains("still in my file.txt, package-lock.json: resolve them before committing"), "{why}");
}

/// CF-14: a file git merged no lines of (its attributes say so, or a filter keeps its text elsewhere) shows both sides
/// whole, with what differs, and never reads as resolved. The side kept comes out of its filters, with its mode; the user
/// can also put their own version in the folder.
#[cfg(unix)]
#[tokio::test]
async fn cf14_a_file_git_merged_no_lines_of() {
    use std::os::unix::fs::PermissionsExt;
    let e = env().await;
    // A filter like Git LFS': a pointer in the repository, the file itself in the folder. Not named `lfs`: where Git LFS is
    // installed (GitHub's runners), its own `filter.lfs.process` would run instead.
    let store = e.root.join("store");
    std::fs::create_dir(&store).unwrap();
    let script = |name: &str, body: String| {
        let f = e.root.join(name);
        std::fs::write(&f, format!("#!/bin/sh\nt=$(mktemp)\ncat > \"$t\"\n{body}\nrm \"$t\"\n")).unwrap();
        std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o755)).unwrap();
        f.to_string_lossy().into_owned()
    };
    let at = store.display();
    let clean = script("clean.sh", format!("if head -c 7 \"$t\" | grep -q '^version' && [ $(wc -l < \"$t\") -eq 3 ]; then cat \"$t\"; else o=$(git hash-object --no-filters \"$t\"); cp \"$t\" \"{at}/$o\"; printf 'version https://git-lfs.github.com/spec/v1\\noid sha256:%s\\nsize 9\\n' $o; fi"));
    let smudge = script("smudge.sh", format!("o=$(sed -n 's/^oid sha256://p' \"$t\"); if [ $(wc -l < \"$t\") -eq 3 ] && [ -e \"{at}/$o\" ]; then cat \"{at}/$o\"; else cat \"$t\"; fi"));
    sh(&e.repo, &["config", "filter.fake-lfs.clean", &clean]);
    sh(&e.repo, &["config", "filter.fake-lfs.smudge", &smudge]);
    commit_file(&e.repo, ".gitattributes", "yarn.lock merge=binary\nmine.lock merge=binary\n*.png filter=fake-lfs diff=lfs merge=lfs -text\n*.strings text working-tree-encoding=UTF-16LE-BOM\n");
    diverge(&e, &[("yarn.lock", "a\n", "a\nfeat\n", "a\nmain\n"), ("mine.lock", "a\n", "a\nfeat\n", "a\nmain\n"), ("logo.png", "base \0", "feat \0", "main \0"), ("both.sh", "", "feat\n", "main\n"), ("run.sh", "", "same\n", "same\n")]);
    let utf16 = |s: &str| [0xFFu8, 0xFE].into_iter().chain(s.encode_utf16().flat_map(u16::to_le_bytes)).collect::<Vec<u8>>();
    for (branch, text) in [("main", "main\n"), ("feat/x", "feat\n")] {
        sh(&e.repo, &["switch", "-q", branch]);
        std::fs::write(e.repo.join("a.strings"), utf16(text)).unwrap();
        if branch == "feat/x" {
            for f in ["both.sh", "run.sh"] {
                std::fs::set_permissions(e.repo.join(f), std::fs::Permissions::from_mode(0o755)).unwrap();
            }
        }
        sh(&e.repo, &["add", "-A"]);
        sh(&e.repo, &["commit", "-q", "--amend", "--no-edit"]);
    }
    let r = e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "main" })).await;
    assert_eq!(r["conflicts"], json!(["a.strings", "both.sh", "logo.png", "mine.lock", "run.sh", "yarn.lock"]), "{r}");
    let changed = |c: &Value| c["hunks"].as_array().unwrap().iter().flat_map(|h| h["lines"].as_array().unwrap()).filter(|l| l["kind"] != " ").map(|l| format!("{}{}", l["kind"].as_str().unwrap(), l["text"].as_str().unwrap())).collect::<Vec<_>>();
    let resolve = |path: &'static str, hash: Value, take: &'static str| json!({ "branch": "feat/x", "path": path, "hash": hash, "take": take });

    let c = e.conflict("yarn.lock").await;
    assert_eq!((&c["kind"], &c["edited"], changed(&c)), (&json!("whole"), &json!(false), vec!["-main".to_string(), "+feat".into()]), "{c}");
    assert!(e.choose("yarn.lock", json!({ "take": "incoming" })).await);
    assert_eq!(e.read("yarn.lock"), "a\nfeat\n");

    // The user's own version, made elsewhere.
    std::fs::write(e.repo.join("mine.lock"), "a\nmain\nfeat\n").unwrap();
    let c = e.conflict("mine.lock").await;
    assert_eq!((&c["kind"], &c["blocks"]), (&json!("lines"), &json!([])), "a text: its diff shows it. {c}");
    e.call("conflicts.resolve", resolve("mine.lock", c["hash"].clone(), "asIs")).await;
    assert_eq!(e.read("mine.lock"), "a\nmain\nfeat\n");

    let c = e.conflict("logo.png").await;
    assert_eq!((&c["kind"], &c["edited"], changed(&c)), (&json!("whole"), &json!(false), vec![]), "{c}");
    let why = e.refused("conflicts.resolve", resolve("logo.png", c["hash"].clone(), "asIs")).await;
    assert!(why.contains("Conflict markers are still in logo.png"), "{why}");
    assert!(e.choose("logo.png", json!({ "take": "incoming" })).await);
    assert_eq!((e.read("logo.png").as_str(), git_out(&e.repo, &["show", ":logo.png"]).starts_with("version ")), ("feat \0", true), "the picture, not its pointer");
    e.call("conflicts.restore", json!({ "branch": "feat/x", "path": "logo.png" })).await;
    std::fs::write(e.repo.join("logo.png"), "both \0").unwrap();
    let c = e.conflict("logo.png").await;
    assert_eq!((&c["kind"], &c["edited"]), (&json!("whole"), &json!(true)), "{c}");
    e.call("conflicts.resolve", resolve("logo.png", c["hash"].clone(), "asIs")).await;
    assert_eq!(e.read("logo.png"), "both \0");

    // Its markers are there, in an encoding that hides them.
    let c = e.conflict("a.strings").await;
    assert_eq!((&c["kind"], changed(&c)), (&json!("whole"), vec!["-main".to_string(), "+feat".into()]), "{c}");
    e.refused("conflicts.resolve", resolve("a.strings", c["hash"].clone(), "asIs")).await;
    assert!(e.choose("a.strings", json!({ "take": "incoming" })).await);
    assert_eq!(std::fs::read(e.repo.join("a.strings")).unwrap(), utf16("feat\n"));

    let c = e.conflict("run.sh").await;
    assert_eq!((&c["kind"], &c["current"], &c["incoming"]), (&json!("whole"), &json!("100644"), &json!("100755")), "{c}");
    assert!(e.choose("run.sh", json!({ "take": "incoming" })).await);
    assert!(e.choose("both.sh", json!({ "block": 0, "take": "incoming" })).await);
    assert_eq!(e.call("conflicts.continue", json!({ "branch": "feat/x" })).await["conflicts"], json!([]));
    let modes = git_out(&e.repo, &["ls-tree", "--format=%(objectmode) %(path)", "feat/x", "both.sh", "run.sh"]);
    assert_eq!((modes.as_str(), status(&e.repo).as_str()), ("100755 both.sh\n100755 run.sh", ""));
}

/// CF-15: a commit message with lines that start with `#` ("#42 fix login") stays whole through Continue, whatever is
/// under way, commits picked one after the other in a terminal too. Git takes such lines for comments: it dropped them, or
/// refused to go on.
#[tokio::test]
async fn cf15_continue_keeps_the_lines_of_a_message_that_start_with_a_hash() {
    let long = "#42 fix login\n\n# Why\nThe session expired too soon.";
    for (op, comment) in [("rebase", "#"), ("rebase", ";"), ("cherry-pick", "#"), ("merge", "#"), ("revert", "#")] {
        let e = env().await;
        sh(&e.repo, &["config", "core.commentChar", comment]);
        let message = long.replace('#', comment);
        diverge(&e, &[("a.txt", "a\n", "feat\n", "main\n"), ("b.txt", "b\n", "b\n", "b\n")]);
        let replayed = if op == "rebase" { "feat/x" } else { "main" };
        sh(&e.repo, &["switch", "-q", replayed]);
        sh(&e.repo, &["commit", "-q", "--amend", "--cleanup=verbatim", "-m", &message]);
        commit_file(&e.repo, "b.txt", &format!("{replayed}\n"));
        sh(&e.repo, &["switch", "-q", "feat/x"]);
        let git = |args: &[&str]| assert!(!Command::new("git").current_dir(&e.repo).args(args).output().unwrap().status.success(), "{args:?} went through");
        match op {
            "rebase" => _ = e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "main" })).await,
            "cherry-pick" => git(&["cherry-pick", "feat/x..main"]),
            "merge" => git(&["merge", "-m", &message, "main"]),
            _ => {
                // The message a revert is given is git's own: written here.
                commit_file(&e.repo, "a.txt", "later\n");
                git(&["revert", "--no-edit", "feat/x~1"]);
                std::fs::write(e.repo.join(".git/MERGE_MSG"), format!("{message}\n\n# Conflicts:\n#\ta.txt\n")).unwrap();
            }
        }
        assert!(e.choose("a.txt", json!({ "take": "both" })).await, "{op}");
        let r = e.call("conflicts.continue", json!({ "branch": "feat/x" })).await;
        assert_eq!((&r["conflicts"], &e.view("feat/x").await["inProgress"]), (&json!([]), &json!(null)), "{op}");
        // A rebase and the picks go on to the commit after it.
        let at = if matches!(op, "rebase" | "cherry-pick") { "feat/x~1" } else { "feat/x" };
        assert_eq!(git_out(&e.repo, &["log", "-1", "--format=%B", at]), message, "{op} with {comment}");
        assert_eq!(e.read("b.txt"), if op == "revert" { "b\n".into() } else { format!("{replayed}\n") }, "{op}");
    }
}

/// CF-16: with git's older way to rebase (`rebase.backend=apply`), a commit resolved to what the base has is left out and
/// the rebase goes on, as with the usual one.
#[tokio::test]
async fn cf16_a_commit_with_nothing_left_in_a_rebase_of_patches() {
    let e = env().await;
    sh(&e.repo, &["config", "rebase.backend", "apply"]);
    diverge(&e, &[("a.txt", "a\n", "feat\n", "main\n")]);
    commit_file(&e.repo, "later.txt", "later\n");
    e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "main" })).await;
    assert!(e.choose("a.txt", json!({ "take": "current" })).await);
    let r = e.call("conflicts.continue", json!({ "branch": "feat/x" })).await;
    assert_eq!((&r["conflicts"], r["undo"].is_string()), (&json!([]), true), "{r}");
    assert_eq!((git_out(&e.repo, &["log", "--format=%s", "main..feat/x"]), e.head(&e.repo)), ("edit later.txt".to_string(), "feat/x".to_string()));
}

/// CF-17: what comes in reads as the branch merged, not as another one on the same commit. A link where the other side has a
/// file, which git moves aside, can be started over like the rest.
#[cfg(unix)]
#[tokio::test]
async fn cf17_the_branch_merged_and_a_file_moved_aside() {
    let e = env().await;
    diverge(&e, &[("a.txt", "a\n", "feat\n", "main\n")]);
    std::os::unix::fs::symlink("README.md", e.repo.join("logo")).unwrap();
    sh(&e.repo, &["add", "-A"]);
    sh(&e.repo, &["commit", "-q", "--amend", "--no-edit"]);
    sh(&e.repo, &["switch", "-q", "main"]);
    commit_file(&e.repo, "logo", "a file\n");
    for twin in ["aaa", "zzz"] {
        sh(&e.repo, &["branch", twin, "main"]);
    }
    sh(&e.repo, &["switch", "-q", "feat/x"]);
    let r = e.call("branches.sync", json!({ "branch": "feat/x", "byHand": true })).await;
    assert_eq!(r["conflicts"], json!(["a.txt", "logo", "logo~main"]), "{r}");
    let list = e.call("conflicts.list", json!({ "branch": "feat/x" })).await;
    assert_eq!((&list["op"], &list["incoming"]["branch"]), (&json!("merge"), &json!("main")), "{list}");
    for f in ["logo", "logo~main"] {
        assert!(e.choose(f, json!({ "take": "keep" })).await);
        e.call("conflicts.restore", json!({ "branch": "feat/x", "path": f })).await;
        assert_eq!(e.conflict(f).await["kind"], "presence", "{f}");
    }
}

// ---------------------------------------------------------------- Undo

impl Env {
    /// What the project saved about `branch`.
    async fn saved(&self, branch: &str) -> Value {
        let config = self.call("config.get", json!({})).await;
        config["projects"].as_array().unwrap().iter().find(|p| p["id"] == self.pid.as_str()).unwrap()["branches"][branch].clone()
    }

    /// Takes back what a call that answered `r` did.
    async fn undo(&self, r: &Value) -> Value {
        assert!(r["undo"].is_string(), "nothing to undo: {r}");
        self.call("undo.run", json!({ "id": r["undo"] })).await
    }

    /// The kind and branches of each operation that can be taken back, newest first.
    async fn undoable(&self) -> Vec<(String, Vec<String>)> {
        let list = self.call("undo.list", json!({})).await;
        let names = |v: &Value| v.as_array().unwrap().iter().map(|b| b.as_str().unwrap().to_string()).collect();
        list.as_array().unwrap().iter().map(|u| (u["kind"].as_str().unwrap().to_string(), names(&u["branches"]))).collect()
    }

    /// Whether origin takes what is pushed to it.
    fn origin_takes(&self, yes: bool) {
        let hook = self.origin.join("hooks/pre-receive");
        std::fs::write(&hook, format!("#!/bin/sh\nexit {}\n", if yes { 0 } else { 1 })).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
}

fn undoable(kind: &str, branches: &[&str]) -> (String, Vec<String>) {
    (kind.into(), branches.iter().map(|b| b.to_string()).collect())
}

/// UN-01: a deleted branch nobody pushed comes back on its commit with its target, ticket and git settings, the branches
/// built on it under it again, even once git threw away what nothing holds. Taken back, it is off the list.
#[tokio::test]
async fn un01_undo_the_deletion_of_a_branch_never_pushed() {
    let e = env().await;
    e.call("items.create", json!({ "from": "main", "kind": "fix", "description": "cart", "branchName": "fix/SHOP-1_cart", "where": "switch", "ticket": "SHOP-1" })).await;
    commit_file(&e.repo, "cart.txt", "cart\n");
    e.call("items.create", json!({ "from": "fix/SHOP-1_cart", "kind": "feat", "description": "pay", "branchName": "feat/pay", "where": "switch" })).await;
    sh(&e.repo, &["switch", "-q", "fix/SHOP-1_cart"]);
    commit_file(&e.repo, "more.txt", "more\n");
    sh(&e.repo, &["config", "branch.fix/SHOP-1_cart.description", "The cart\non two lines"]);
    sh(&e.repo, &["switch", "-q", "main"]);
    let (tip, saved, child) = (rev(&e.repo, "fix/SHOP-1_cart"), e.saved("fix/SHOP-1_cart").await, e.saved("feat/pay").await);
    assert_eq!((&saved["ticket"], &saved["parent"], &child["parent"]), (&json!("SHOP-1"), &json!("main"), &json!("fix/SHOP-1_cart")));
    assert_eq!(e.undoable().await, []);

    let r = e.call("branches.delete", json!({ "branch": "fix/SHOP-1_cart", "force": true })).await;
    assert!(rev(&e.repo, "refs/heads/fix/SHOP-1_cart").is_empty());
    assert_eq!(e.saved("feat/pay").await["parent"], "main", "filed where the deleted one was");
    assert_eq!(e.undoable().await, [undoable("delete", &["fix/SHOP-1_cart"])]);
    assert!(!git_out(&e.repo, &["log", "--all", "--format=%H"]).contains(&tip), "it shows in no log");
    // Work goes on meanwhile.
    e.call("items.create", json!({ "from": "main", "kind": "feat", "description": "new", "branchName": "feat/new", "where": "worktree" })).await;
    sh(&e.repo, &["reflog", "expire", "--expire=now", "--expire-unreachable=now", "HEAD", "refs/heads/main", "refs/heads/feat/pay"]);
    sh(&e.repo, &["gc", "-q", "--prune=now"]);

    let back = e.undo(&r).await;
    assert_eq!((&back["kind"], &back["branches"], &back["skipped"], &back["notPushed"]), (&json!("delete"), &json!(["fix/SHOP-1_cart"]), &json!([]), &json!([])));
    assert_eq!(rev(&e.repo, "refs/heads/fix/SHOP-1_cart"), tip);
    assert_eq!((e.saved("fix/SHOP-1_cart").await, e.saved("feat/pay").await), (saved, child));
    assert_eq!(e.saved("feat/new").await["parent"], "main", "made since: left alone");
    assert_eq!(git_out(&e.repo, &["config", "branch.fix/SHOP-1_cart.description"]), "The cart\non two lines");
    assert_eq!(e.view("feat/pay").await["parent"], "fix/SHOP-1_cart");
    assert_eq!(e.undoable().await, []);

    // Its name taken again since, it is left alone.
    let r = e.call("branches.delete", json!({ "branch": "fix/SHOP-1_cart", "force": true })).await;
    sh(&e.repo, &["branch", "fix/SHOP-1_cart", "main"]);
    assert_eq!(e.undoable().await, []);
    e.refused("undo.run", json!({ "id": r["undo"] })).await;
    assert_eq!(rev(&e.repo, "fix/SHOP-1_cart"), rev(&e.repo, "main"));
    e.refused("undo.run", json!({ "id": tip })).await;
}

/// UN-02: deleted on origin too, a branch goes back there and follows its copy again. Refused by origin, it is back here
/// only, following nothing, or it would read as deleted there. A branch only origin had goes back there.
#[tokio::test]
async fn un02_undo_a_deletion_on_origin() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/a"]);
    commit_file(&e.repo, "a.txt", "a\n");
    sh(&e.repo, &["push", "-q", "-u", "origin", "feat/a"]);
    commit_file(&e.repo, "a.txt", "a\nnot pushed\n");
    sh(&e.repo, &["switch", "-q", "main"]);
    let (mine, theirs) = (rev(&e.repo, "feat/a"), rev(&e.origin, "feat/a"));

    let r = e.call("branches.delete", json!({ "branch": "feat/a", "force": true, "remote": true })).await;
    assert!(rev(&e.origin, "refs/heads/feat/a").is_empty());
    let back = e.undo(&r).await;
    assert_eq!((&back["branches"], &back["notPushed"]), (&json!(["feat/a"]), &json!([])));
    assert_eq!((rev(&e.repo, "refs/heads/feat/a"), rev(&e.origin, "refs/heads/feat/a")), (mine.clone(), theirs.clone()), "each where it was");
    let v = e.view("feat/a").await;
    assert_eq!((&v["upstream"], &v["upstreamAhead"], &v["remote"]), (&json!("origin/feat/a"), &json!(1), &json!(true)), "{v}");

    let r = e.call("branches.delete", json!({ "branch": "feat/a", "force": true, "remote": true })).await;
    e.origin_takes(false);
    let back = e.undo(&r).await;
    assert_eq!((&back["branches"], &back["notPushed"][0]["branch"]), (&json!(["feat/a"]), &json!("feat/a")), "{back}");
    assert_eq!((rev(&e.repo, "refs/heads/feat/a"), rev(&e.origin, "refs/heads/feat/a")), (mine, String::new()));
    let v = e.view("feat/a").await;
    assert_eq!((&v["upstream"], &v["remote"]), (&json!(null), &json!(false)), "{v}");
    e.call("branches.fetch", json!({})).await;
    assert_eq!(rev(&e.repo, "refs/heads/feat/a").len(), 40, "a fetch does not take it for deleted on origin");

    // Only on origin: nothing local to make, and refused it is not back at all.
    e.origin_takes(true);
    let other = e.teammate("main");
    sh(&other, &["switch", "-qc", "feat/theirs"]);
    commit_file(&other, "theirs.txt", "theirs\n");
    sh(&other, &["push", "-q", "-u", "origin", "feat/theirs"]);
    e.call("branches.fetch", json!({})).await;
    let r = e.call("branches.delete", json!({ "branch": "feat/theirs", "force": true, "remote": true })).await;
    e.origin_takes(false);
    e.refused("undo.run", json!({ "id": r["undo"] })).await;
    assert_eq!(e.undoable().await[0], undoable("delete", &["feat/theirs"]), "still to take back");
    e.origin_takes(true);
    e.undo(&r).await;
    assert_eq!(rev(&e.origin, "refs/heads/feat/theirs"), rev(&other, "feat/theirs"));
    assert!(rev(&e.repo, "refs/heads/feat/theirs").is_empty());
}

/// UN-03: one undo brings back all a cleanup deleted, a release with its version and the branches filed under it, but for
/// the one whose name was taken again.
#[tokio::test]
async fn un03_undo_a_cleanup() {
    let e = env().await;
    for b in ["feat/a", "feat/b", "feat/c"] {
        sh(&e.repo, &["switch", "-qc", b, "main"]);
        commit_file(&e.repo, &format!("{}.txt", &b[5..]), "x\n");
    }
    sh(&e.repo, &["switch", "-q", "main"]);
    e.call("releases.create", json!({ "version": "2.0.0", "kind": "next" })).await;
    e.call("branches.setParent", json!({ "branch": "feat/b", "parent": "release/2.0.0" })).await;
    let tips = ["feat/a", "feat/b", "release/2.0.0"].map(|b| (b, rev(&e.repo, b)));
    let (saved, releases) = (e.saved("feat/b").await, |v: Value| v["releases"].as_array().unwrap().iter().map(|r| r["version"].as_str().unwrap().to_string()).collect::<Vec<_>>());
    assert_eq!(saved["release"], "2.0.0");

    let r = e.call("branches.cleanup", json!({ "branches": ["feat/a", "feat/c", "release/2.0.0"], "force": true })).await;
    assert_eq!(r["deleted"], json!(["feat/a", "feat/c", "release/2.0.0"]), "{r}");
    assert_eq!(e.saved("feat/b").await["release"], json!(null));
    assert!(!releases(e.call("workspace.overview", json!({})).await).contains(&"2.0.0".to_string()));
    assert_eq!(e.undoable().await, [undoable("delete", &["feat/a", "feat/c", "release/2.0.0"])]);
    sh(&e.repo, &["branch", "feat/c", "main"]);

    let back = e.undo(&r).await;
    assert_eq!((&back["branches"], &back["skipped"][0]["branch"]), (&json!(["feat/a", "release/2.0.0"]), &json!("feat/c")), "{back}");
    for (b, tip) in tips {
        assert_eq!(rev(&e.repo, &format!("refs/heads/{b}")), tip, "{b}");
    }
    assert_eq!(rev(&e.repo, "feat/c"), rev(&e.repo, "main"), "taken again: left alone");
    assert_eq!(e.saved("feat/b").await, saved);
    assert!(releases(e.call("workspace.overview", json!({})).await).contains(&"2.0.0".to_string()));

    // Nothing to write down: none of them could go.
    let r = e.call("branches.cleanup", json!({ "branches": ["main"], "force": true })).await;
    assert_eq!((&r["deleted"], &r["undo"]), (&json!([]), &json!(null)));
}

/// UN-04: a reset is taken back with what it dropped: the commits, and for a hard one the uncommitted changes, staged ones
/// staged. Several are taken back one after the other, the newest first.
#[tokio::test]
async fn un04_undo_a_reset() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/x"]);
    for n in ["one\n", "two\n", "three\n"] {
        commit_file(&e.repo, "a.txt", n);
    }
    commit_file(&e.repo, "gone.txt", "gone\n");
    let (tip, base) = (rev(&e.repo, "feat/x"), rev(&e.repo, "feat/x~3"));
    let reset = |mode: &'static str, sha: String| e.call("commits.reset", json!({ "branch": "feat/x", "sha": sha, "mode": mode }));

    // Soft and mixed: the files never moved.
    for (mode, after) in [("soft", "M  a.txt\nA  gone.txt"), ("mixed", " M a.txt\n?? gone.txt")] {
        let r = reset(mode, base.clone()).await;
        assert_eq!((rev(&e.repo, "feat/x"), status(&e.repo).trim_end()), (base.clone(), after.trim_end()), "{mode}");
        let back = e.undo(&r).await;
        assert_eq!((&back["kind"], &back["branches"]), (&json!("reset"), &json!(["feat/x"])));
        assert_eq!((rev(&e.repo, "feat/x"), status(&e.repo)), (tip.clone(), String::new()), "{mode}");
    }

    // Hard, with work in progress: some staged, some not, some untracked.
    std::fs::write(e.repo.join("README.md"), "staged\n").unwrap();
    sh(&e.repo, &["add", "README.md"]);
    std::fs::write(e.repo.join("a.txt"), "work\n").unwrap();
    std::fs::write(e.repo.join("note.txt"), "note\n").unwrap();
    let r = reset("hard", base.clone()).await;
    assert_eq!((status(&e.repo).as_str(), e.read("a.txt").as_str()), ("?? note.txt", "one\n"));
    assert!(git_out(&e.repo, &["stash", "list"]).is_empty());
    e.undo(&r).await;
    assert_eq!(rev(&e.repo, "feat/x"), tip);
    assert_eq!(status(&e.repo), "M  README.md\n M a.txt\n?? note.txt");
    assert_eq!((e.read("README.md").as_str(), e.read("a.txt").as_str(), e.read("gone.txt").as_str()), ("staged\n", "work\n", "gone\n"));

    // To its own commit, only the changes go: back, they are off the list though the branch never moved.
    let r = reset("hard", tip.clone()).await;
    assert_eq!(status(&e.repo), "?? note.txt");
    assert_eq!(e.undoable().await, [undoable("reset", &["feat/x"])]);
    e.undo(&r).await;
    assert_eq!(status(&e.repo), "M  README.md\n M a.txt\n?? note.txt");
    assert_eq!(e.undoable().await, []);
    e.refused("undo.run", json!({ "id": r["undo"] })).await;

    // Nothing dropped, nothing to take back.
    sh(&e.repo, &["reset", "-q", "--hard"]);
    assert_eq!(reset("hard", tip.clone()).await["undo"], json!(null));

    // Two in a row.
    let middle = rev(&e.repo, "feat/x~1");
    reset("hard", middle.clone()).await;
    let last = reset("hard", base).await;
    assert_eq!(e.undoable().await, [undoable("reset", &["feat/x"])], "the newest one of a branch");
    e.undo(&last).await;
    assert_eq!(rev(&e.repo, "feat/x"), middle);
    let list = e.call("undo.list", json!({})).await;
    e.call("undo.run", json!({ "id": list[0]["id"] })).await;
    assert_eq!((rev(&e.repo, "feat/x"), e.undoable().await), (tip, vec![]));
}

/// UN-05: an undo never takes later work: refused once the branch has a new commit, over changes made since to the files it
/// writes, over a new file in the way, and in the middle of a rebase. Those set aside, it goes through.
#[tokio::test]
async fn un05_an_undo_never_takes_later_work() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/x"]);
    commit_file(&e.repo, "a.txt", "one\n");
    commit_file(&e.repo, "a.txt", "two\n");
    commit_file(&e.repo, "new.txt", "new\n");
    let (tip, base) = (rev(&e.repo, "feat/x"), rev(&e.repo, "feat/x~2"));
    let hard = || e.call("commits.reset", json!({ "branch": "feat/x", "sha": base, "mode": "hard" }));

    let r = hard().await;
    let id = json!({ "id": r["undo"] });
    std::fs::write(e.repo.join("a.txt"), "since\n").unwrap();
    let why = e.refused("undo.run", id.clone()).await;
    assert_eq!((rev(&e.repo, "feat/x"), e.read("a.txt").as_str()), (base.clone(), "since\n"), "{why}");
    sh(&e.repo, &["checkout", "-q", "a.txt"]);
    std::fs::write(e.repo.join("new.txt"), "another\n").unwrap();
    let why = e.refused("undo.run", id.clone()).await;
    assert_eq!((rev(&e.repo, "feat/x"), e.read("new.txt").as_str()), (base.clone(), "another\n"));
    assert!(why.contains("overwrite untracked files: new.txt."), "{why}");
    // A change elsewhere is in nobody's way.
    std::fs::write(e.repo.join("README.md"), "mine\n").unwrap();
    std::fs::remove_file(e.repo.join("new.txt")).unwrap();
    e.undo(&r).await;
    assert_eq!((rev(&e.repo, "feat/x"), status(&e.repo).as_str()), (tip.clone(), " M README.md"));

    // The reset took changes: they only go back onto clean files.
    let r = hard().await;
    assert_eq!(status(&e.repo), "");
    std::fs::write(e.repo.join("README.md"), "since\n").unwrap();
    e.refused("undo.run", json!({ "id": r["undo"] })).await;
    e.call("branches.stash", json!({ "branch": "feat/x" })).await;
    e.undo(&r).await;
    assert_eq!((rev(&e.repo, "feat/x"), e.read("README.md").as_str()), (tip.clone(), "mine\n"));
    sh(&e.repo, &["reset", "-q", "--hard"]);

    // A commit since.
    let r = hard().await;
    commit_file(&e.repo, "later.txt", "later\n");
    let later = rev(&e.repo, "feat/x");
    assert_eq!(e.undoable().await, []);
    e.refused("undo.run", json!({ "id": r["undo"] })).await;
    assert_eq!(rev(&e.repo, "feat/x"), later);

    // A rebase stopped on the way.
    sh(&e.repo, &["reset", "-q", "--hard", &tip]);
    sh(&e.repo, &["switch", "-qc", "other", &base]);
    commit_file(&e.repo, "a.txt", "other\n");
    sh(&e.repo, &["switch", "-q", "feat/x"]);
    let r = e.call("commits.reset", json!({ "branch": "feat/x", "sha": rev(&e.repo, "feat/x~1"), "mode": "hard" })).await;
    e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "other" })).await;
    e.refused("undo.run", json!({ "id": r["undo"] })).await;
    e.call("workspace.abort", json!({ "branch": "feat/x" })).await;
    e.undo(&r).await;
    assert_eq!(rev(&e.repo, "feat/x"), tip);
}

/// UN-06: a hard reset gives back changes git's own stash can't take: a file in conflict, one added with `add -N`, and an
/// ignored file the commit reset to still had.
#[tokio::test]
async fn un06_undo_a_hard_reset_of_what_a_stash_can_not_take() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/x"]);
    commit_file(&e.repo, ".env", "KEY=example\n");
    commit_file(&e.repo, "a.txt", "one\n");
    let old = rev(&e.repo, "feat/x");
    sh(&e.repo, &["rm", "-q", "--cached", ".env"]);
    commit_file(&e.repo, ".gitignore", ".env\n");
    std::fs::write(e.repo.join(".env"), "KEY=mine\n").unwrap();
    let hard = |sha: String| e.call("commits.reset", json!({ "branch": "feat/x", "sha": sha, "mode": "hard" }));

    let r = hard(old.clone()).await;
    assert_eq!(e.read(".env"), "KEY=example\n");
    e.undo(&r).await;
    assert_eq!((e.read(".env").as_str(), status(&e.repo).as_str()), ("KEY=mine\n", ""), "the user's own, ignored again");

    // Together with a change, a file only announced to git, and one in conflict.
    std::fs::write(e.repo.join("a.txt"), "stashed\n").unwrap();
    e.call("branches.stash", json!({ "branch": "feat/x" })).await;
    commit_file(&e.repo, "a.txt", "two\n");
    let sha = e.call("stashes.list", json!({})).await[0]["sha"].clone();
    e.call("stashes.apply", json!({ "branch": "feat/x", "sha": sha })).await;
    let conflict = e.read("a.txt");
    assert!(conflict.contains("<<<<<<<"));
    std::fs::write(e.repo.join("README.md"), "changed\n").unwrap();
    std::fs::write(e.repo.join("announced.txt"), "announced\n").unwrap();
    sh(&e.repo, &["add", "-N", "announced.txt"]);
    let tip = rev(&e.repo, "feat/x");
    let r = hard(old).await;
    assert_eq!((status(&e.repo).as_str(), e.repo.join("announced.txt").exists()), ("", false));
    let back = e.undo(&r).await;
    assert_eq!((rev(&e.repo, "feat/x"), &back["stashed"]), (tip, &json!(false)));
    let read = ["a.txt", "README.md", "announced.txt", ".env"].map(|f| e.read(f));
    assert_eq!(read, [conflict, "changed\n".into(), "announced\n".into(), "KEY=mine\n".into()]);
}

/// UN-07: a reset to origin gives back the commits origin never had and the uncommitted changes, whether the branch is
/// checked out or not. After a safe one, the changes it carried over stay.
#[tokio::test]
async fn un07_undo_a_reset_to_origin() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/x"]);
    commit_file(&e.repo, "a.txt", "one\n");
    sh(&e.repo, &["push", "-q", "-u", "origin", "feat/x"]);
    commit_file(&e.repo, "a.txt", "two\n");
    let tip = rev(&e.repo, "feat/x");
    std::fs::write(e.repo.join("README.md"), "work\n").unwrap();

    let r = e.call("branches.reset", json!({ "branch": "feat/x" })).await;
    assert_eq!((rev(&e.repo, "feat/x"), status(&e.repo)), (rev(&e.origin, "feat/x"), String::new()));
    let back = e.undo(&r).await;
    assert_eq!((rev(&e.repo, "feat/x"), status(&e.repo).as_str()), (tip.clone(), " M README.md"));
    assert_eq!(back["forcePushTo"], json!(null), "a push takes it to origin");
    sh(&e.repo, &["checkout", "-q", "README.md"]);

    // Elsewhere: only the branch moves.
    sh(&e.repo, &["switch", "-q", "main"]);
    let r = e.call("branches.reset", json!({ "branch": "feat/x" })).await;
    assert_eq!(rev(&e.repo, "feat/x"), rev(&e.origin, "feat/x"));
    e.undo(&r).await;
    assert_eq!((rev(&e.repo, "feat/x"), e.head(&e.repo).as_str()), (tip.clone(), "main"));

    // Safe: a teammate rewrote the branch once it was pushed.
    sh(&e.repo, &["push", "-q", "origin", "feat/x"]);
    let other = e.teammate("feat/x");
    sh(&other, &["commit", "-q", "--amend", "-m", "reworded"]);
    sh(&other, &["push", "-qf", "origin", "feat/x"]);
    e.call("branches.fetch", json!({})).await;
    sh(&e.repo, &["switch", "-q", "feat/x"]);
    std::fs::write(e.repo.join("README.md"), "kept\n").unwrap();
    let r = e.call("branches.reset", json!({ "branch": "feat/x", "safe": true })).await;
    assert_eq!((rev(&e.repo, "feat/x"), e.read("README.md").as_str()), (rev(&other, "feat/x"), "kept\n"));
    e.undo(&r).await;
    assert_eq!((rev(&e.repo, "feat/x"), e.read("README.md").as_str(), status(&e.repo).as_str()), (tip, "kept\n", " M README.md"));
}

/// UN-08: a rebase is taken back wherever the branch is checked out, uncommitted changes kept, and its target too when the
/// rebase changed it. Pushed since, a force push takes that back on origin.
#[tokio::test]
async fn un08_undo_a_rebase() {
    let e = env().await;
    diverge(&e, &[("a.txt", "a\n", "a\n", "a main\n"), ("b.txt", "b\n", "b feat\n", "b\n"), ("c.txt", "c\n", "c\n", "c\n")]);
    sh(&e.repo, &["push", "-q", "-u", "origin", "feat/x"]);
    let tip = rev(&e.repo, "feat/x");
    std::fs::write(e.repo.join("c.txt"), "work\n").unwrap();
    let r = e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "main" })).await;
    assert!(is_ancestor(&e.repo, "main", "feat/x"));
    e.call("workspace.push", json!({ "branch": "feat/x", "force": true })).await;
    let back = e.undo(&r).await;
    assert_eq!((&back["kind"], &back["forcePushTo"]), (&json!("rebase"), &json!("origin/feat/x")), "{back}");
    assert_eq!((rev(&e.repo, "feat/x"), status(&e.repo).as_str(), e.read("a.txt").as_str()), (tip.clone(), " M c.txt", "a\n"));
    e.call("workspace.push", json!({ "branch": "feat/x", "force": true })).await;
    assert_eq!(rev(&e.origin, "feat/x"), tip);

    // Not checked out: the files here stay as they are. Never pushed since, origin has nothing to take back.
    sh(&e.repo, &["checkout", "-q", "c.txt"]);
    sh(&e.repo, &["switch", "-q", "main"]);
    let r = e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "main" })).await;
    assert_ne!(rev(&e.repo, "feat/x"), tip);
    assert_eq!(e.undo(&r).await["forcePushTo"], json!(null));
    assert_eq!((rev(&e.repo, "feat/x"), e.head(&e.repo).as_str(), status(&e.repo).as_str()), (tip.clone(), "main", ""));

    // In a worktree, onto another work branch: it is built on it now, and goes back under main.
    sh(&e.repo, &["branch", "feat/base", "main"]);
    let wt = PathBuf::from(e.call("worktrees.create", json!({ "branch": "feat/x" })).await["path"].as_str().unwrap());
    let before = e.view("feat/x").await["parent"].clone();
    let r = e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "feat/base" })).await;
    assert_eq!((&before, &e.view("feat/x").await["parent"]), (&json!("main"), &json!("feat/base")));
    e.undo(&r).await;
    assert_eq!((rev(&e.repo, "feat/x"), rev(&wt, "HEAD"), status(&wt)), (tip.clone(), tip.clone(), String::new()));
    assert_eq!(e.view("feat/x").await["parent"], "main");

    // Nothing to replay it on: it stays where it is, and there is nothing to take back.
    sh(&wt, &["rebase", "-q", "main"]);
    assert_eq!(e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "main" })).await["undo"], json!(null));

    // Asked to: a commit or a release becomes its target in the same go, and leaves with it.
    e.call("releases.create", json!({ "version": "3.0.0", "kind": "next", "from": "main" })).await;
    sh(&wt, &["reset", "-q", "--hard", &tip]);
    let was = e.saved("feat/x").await;
    let r = e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "release/3.0.0", "target": true })).await;
    assert_eq!(e.saved("feat/x").await["release"], "3.0.0");
    e.undo(&r).await;
    assert_eq!((e.saved("feat/x").await, rev(&e.repo, "feat/x")), (was, tip));
}

/// UN-09: a rebase that stopped on conflicts, finished by hand, is taken back whole: the commits, and the target it had
/// before it started. Aborted, there is nothing to take back.
#[tokio::test]
async fn un09_undo_a_rebase_finished_by_hand() {
    let e = env().await;
    diverge(&e, &[("a.txt", "a\n", "a feat\n", "a main\n")]);
    sh(&e.repo, &["branch", "feat/base", "main"]);
    let (tip, was) = (rev(&e.repo, "feat/x"), e.saved("feat/x").await);
    assert_eq!(e.view("feat/x").await["parent"], "main");
    let start = || e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "feat/base" }));

    let r = start().await;
    assert_eq!((&r["conflicts"], &r["undo"]), (&json!(["a.txt"]), &json!(null)));
    assert_eq!(e.undoable().await, [], "still under way: abort does it");
    e.choose("a.txt", json!({ "block": 0, "take": "both" })).await;
    let r = e.call("conflicts.continue", json!({ "branch": "feat/x" })).await;
    assert_eq!((e.view("feat/x").await["parent"].as_str(), e.read("a.txt").as_str()), (Some("feat/base"), "a main\na feat\n"));
    assert_eq!(e.undoable().await, [undoable("rebase", &["feat/x"])]);
    e.undo(&r).await;
    assert_eq!((rev(&e.repo, "feat/x"), e.read("a.txt").as_str(), status(&e.repo).as_str()), (tip.clone(), "a feat\n", ""));
    assert_eq!((e.view("feat/x").await["parent"].as_str(), e.saved("feat/x").await), (Some("main"), was));

    start().await;
    e.call("workspace.abort", json!({ "branch": "feat/x" })).await;
    assert_eq!((rev(&e.repo, "feat/x"), e.undoable().await), (tip, vec![]));
}

/// UN-10: the last commit is reworded without what is staged, or taken with it. Taken back, the commit is as it was and
/// what was staged is staged. Already pushed, it says so. Refused on a commit that is no longer the last, on an empty
/// message, and in the middle of an operation.
#[tokio::test]
async fn un10_rewrite_the_last_commit_and_undo_it() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/x"]);
    std::fs::write(e.repo.join("a.txt"), "a\n").unwrap();
    sh(&e.repo, &["add", "a.txt"]);
    sh(&e.repo, &["-c", "user.name=Someone", "-c", "user.email=s@example.com", "commit", "-qm", "feat: tpyo", "--date=2020-01-02T03:04:05Z"]);
    let tip = rev(&e.repo, "feat/x");
    std::fs::write(e.repo.join("b.txt"), "b\n").unwrap();
    sh(&e.repo, &["add", "b.txt"]);
    std::fs::write(e.repo.join("a.txt"), "not staged\n").unwrap();
    let amend = |sha: String, message: &'static str, staged: bool| e.call("commits.amend", json!({ "branch": "feat/x", "sha": sha, "message": message, "staged": staged }));
    let files = |r: &str| git_out(&e.repo, &["show", "--name-only", "--format=", r]);

    let r = amend(tip.clone(), "feat: typo\n\n# Not a comment\n- one", false).await;
    assert_eq!((&r["sha"], &r["forcePushTo"]), (&json!(rev(&e.repo, "feat/x")), &json!(null)));
    assert_eq!(git_out(&e.repo, &["log", "-1", "--format=%an %as%n%B"]), "Someone 2020-01-02\nfeat: typo\n\n# Not a comment\n- one", "its author and date stay");
    assert_eq!((files("feat/x").as_str(), status(&e.repo).as_str()), ("a.txt", " M a.txt\nA  b.txt"));
    assert_eq!(rev(&e.repo, "feat/x~1"), rev(&e.repo, "main"), "no commit added");
    assert_eq!(e.undo(&r).await["kind"], "amend");
    assert_eq!((rev(&e.repo, "feat/x"), status(&e.repo).as_str()), (tip.clone(), " M a.txt\nA  b.txt"));

    let r = amend(tip.clone(), "feat: a and b", true).await;
    assert_eq!((files("feat/x").as_str(), status(&e.repo).as_str()), ("a.txt\nb.txt", " M a.txt"));
    e.undo(&r).await;
    assert_eq!((rev(&e.repo, "feat/x"), status(&e.repo).as_str()), (tip.clone(), " M a.txt\nA  b.txt"), "staged as it was");

    // On origin already.
    sh(&e.repo, &["push", "-q", "-u", "origin", "feat/x"]);
    let r = amend(tip.clone(), "feat: again", false).await;
    assert_eq!(r["forcePushTo"], "origin/feat/x");
    assert_eq!(e.undo(&r).await["forcePushTo"], json!(null), "origin never saw the new one");
    let r = amend(tip.clone(), "feat: again", false).await;
    e.call("workspace.push", json!({ "branch": "feat/x", "force": true })).await;
    assert_eq!(e.undo(&r).await["forcePushTo"], "origin/feat/x");

    e.refused("commits.amend", json!({ "branch": "feat/x", "sha": tip, "message": "  \n" })).await;
    e.refused("commits.amend", json!({ "branch": "main", "sha": rev(&e.repo, "main"), "message": "not here" })).await;
    sh(&e.repo, &["commit", "-qm", "feat: newer"]);
    e.refused("commits.amend", json!({ "branch": "feat/x", "sha": tip, "message": "late" })).await;
    assert_eq!(git_out(&e.repo, &["log", "-1", "--format=%s"]), "feat: newer");

    // A merge keeps both its parents.
    sh(&e.repo, &["checkout", "-q", "a.txt"]);
    sh(&e.repo, &["switch", "-qc", "side", "main"]);
    commit_file(&e.repo, "side.txt", "side\n");
    sh(&e.repo, &["switch", "-q", "feat/x"]);
    sh(&e.repo, &["merge", "-q", "--no-edit", "side"]);
    let merge = rev(&e.repo, "feat/x");
    amend(merge.clone(), "merge the side", false).await;
    assert_eq!([rev(&e.repo, "feat/x^1"), rev(&e.repo, "feat/x^2")], [rev(&e.repo, &format!("{merge}^1")), rev(&e.repo, "side")]);

    // In the middle of a rebase, HEAD is not the branch.
    sh(&e.repo, &["switch", "-qc", "clash", "main"]);
    commit_file(&e.repo, "a.txt", "clash\n");
    sh(&e.repo, &["switch", "-q", "feat/x"]);
    e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "clash" })).await;
    e.refused("commits.amend", json!({ "branch": "feat/x", "sha": rev(&e.repo, "HEAD"), "message": "now" })).await;
}

/// UN-11: undone from another branch, or once its worktree's folder is gone, a reset or an edited commit gives the branch
/// its commit back and puts the uncommitted work it took with the stashes: there is no checkout to put it in.
#[tokio::test]
async fn un11_undo_what_took_uncommitted_work_from_another_branch() {
    let stashed = |e: &Env| git_out(&e.repo, &["stash", "list", "--format=%gs"]);
    for same_commit in [false, true] {
        let e = env().await;
        sh(&e.repo, &["switch", "-qc", "feat/x"]);
        commit_file(&e.repo, "a.txt", "one\n");
        commit_file(&e.repo, "a.txt", "two\n");
        let tip = rev(&e.repo, "feat/x");
        std::fs::write(e.repo.join("a.txt"), "an hour of work\n").unwrap();
        let r = e.call("commits.reset", json!({ "branch": "feat/x", "sha": rev(&e.repo, if same_commit { "feat/x" } else { "feat/x~1" }), "mode": "hard" })).await;
        sh(&e.repo, &["switch", "-q", "main"]);
        assert_eq!(e.undo(&r).await["stashed"], true);
        assert_eq!((rev(&e.repo, "feat/x"), stashed(&e).as_str()), (tip, "On feat/x: dropped by a reset, then undone"));
        assert_eq!((e.undoable().await, e.head(&e.repo).as_str()), (vec![], "main"), "offered once");
        sh(&e.repo, &["switch", "-q", "feat/x"]);
        sh(&e.repo, &["stash", "pop", "-q"]);
        assert_eq!(e.read("a.txt"), "an hour of work\n");
    }

    // The last commit edited with what was staged, in a worktree whose folder is deleted since.
    let e = env().await;
    let wt = e.root.join("wt");
    sh(&e.repo, &["worktree", "add", "-q", "-b", "feat/x", wt.to_str().unwrap()]);
    commit_file(&wt, "a.txt", "one\n");
    let tip = rev(&e.repo, "feat/x");
    std::fs::write(wt.join("a.txt"), "staged\n").unwrap();
    sh(&wt, &["add", "a.txt"]);
    let r = e.call("commits.amend", json!({ "branch": "feat/x", "sha": tip, "message": "feat: one", "staged": true })).await;
    std::fs::remove_dir_all(&wt).unwrap();
    let back = e.undo(&r).await;
    assert_eq!((&back["kind"], &back["stashed"], rev(&e.repo, "feat/x")), (&json!("amend"), &json!(true), tip.clone()));
    assert_eq!((stashed(&e).as_str(), git_out(&e.repo, &["show", "stash@{0}:a.txt"]).as_str()), ("On feat/x: put in the last commit, then undone", "staged"));
    // Only reworded, it took nothing.
    let r = e.call("commits.reset", json!({ "branch": "main", "sha": rev(&e.repo, "main"), "mode": "soft" })).await;
    assert_eq!(r["undo"], json!(null));
}

/// UN-12: an undo never writes over a file git does not track, ignored ones included: git would, without a word. What was
/// staged since stays staged, in the files the undo leaves alone.
#[tokio::test]
async fn un12_an_undo_leaves_untracked_files_and_the_index_alone() {
    let e = env().await;
    commit_file(&e.repo, ".gitignore", ".env\nbuild\n");
    commit_file(&e.repo, "notes.txt", "1\n2\n3\n");
    sh(&e.repo, &["switch", "-qc", "feat/x"]);
    std::fs::create_dir(e.repo.join("build")).unwrap();
    std::fs::write(e.repo.join("build/out.txt"), "out\n").unwrap();
    std::fs::write(e.repo.join(".env"), "KEY=committed by mistake\n").unwrap();
    sh(&e.repo, &["add", "-f", ".env", "build"]);
    sh(&e.repo, &["commit", "-qm", "oops"]);
    commit_file(&e.repo, "x.txt", "x\n");
    let tip = rev(&e.repo, "feat/x");
    let r = e.call("commits.reset", json!({ "branch": "feat/x", "sha": rev(&e.repo, "feat/x~2"), "mode": "hard" })).await;
    std::fs::write(e.repo.join(".env"), "KEY=typed since\n").unwrap();
    // A file where the undo needs a folder.
    std::fs::write(e.repo.join("build"), "mine\n").unwrap();
    let why = e.refused("undo.run", json!({ "id": r["undo"] })).await;
    assert!(why.contains("overwrite untracked files: .env, build."), "{why}");
    assert_eq!((e.read(".env").as_str(), e.read("build").as_str()), ("KEY=typed since\n", "mine\n"));
    for f in [".env", "build"] {
        std::fs::rename(e.repo.join(f), e.root.join(f)).unwrap();
    }

    // Half of a file staged, a new one, and one taken out.
    std::fs::write(e.repo.join("notes.txt"), "1\nstaged\n3\n").unwrap();
    std::fs::write(e.repo.join("new.txt"), "new\n").unwrap();
    sh(&e.repo, &["add", "notes.txt", "new.txt"]);
    sh(&e.repo, &["rm", "-q", "--cached", "README.md"]);
    std::fs::write(e.repo.join("notes.txt"), "1\nstaged\nnot staged\n").unwrap();
    let was = status(&e.repo);
    assert_eq!(was, "D  README.md\nA  new.txt\nMM notes.txt\n?? README.md");
    e.undo(&r).await;
    assert_eq!((rev(&e.repo, "feat/x"), status(&e.repo), git_out(&e.repo, &["show", ":notes.txt"])), (tip.clone(), was, "1\nstaged\n3".to_string()));

    // A mixed one: what it had unstaged is committed again, a file staged elsewhere stays staged.
    sh(&e.repo, &["reset", "-q", "--hard"]);
    let r = e.call("commits.reset", json!({ "branch": "feat/x", "sha": rev(&e.repo, "feat/x~1"), "mode": "mixed" })).await;
    std::fs::write(e.repo.join("notes.txt"), "staged\n").unwrap();
    sh(&e.repo, &["add", "notes.txt", "x.txt"]);
    e.undo(&r).await;
    assert_eq!((rev(&e.repo, "feat/x"), status(&e.repo).as_str()), (tip, "M  notes.txt"));
}

/// UN-13: a hard reset is taken back with all it took: a file where the commit has a folder, a folder in place of a tracked
/// file, edits git was told not to look at, a name that differs by its capitals only. Work in a submodule stays there, with
/// `submodule.recurse` on too.
#[tokio::test]
async fn un13_undo_a_hard_reset_gives_back_all_it_took() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/x"]);
    std::fs::create_dir(e.repo.join("data")).unwrap();
    commit_file(&e.repo, "data/x.txt", "x\n");
    commit_file(&e.repo, "Todo.md", "old\n");
    let old = rev(&e.repo, "feat/x");
    sh(&e.repo, &["rm", "-rq", "data", "Todo.md"]);
    sh(&e.repo, &["commit", "-qm", "drop them"]);
    commit_file(&e.repo, "notes", "old notes\n");
    commit_file(&e.repo, "conf.txt", "default\n");
    let tip = rev(&e.repo, "feat/x");
    std::fs::write(e.repo.join("data"), "a file of mine\n").unwrap();
    std::fs::write(e.repo.join("TODO.md"), "my own list\n").unwrap();
    std::fs::remove_file(e.repo.join("notes")).unwrap();
    std::fs::create_dir(e.repo.join("notes")).unwrap();
    std::fs::write(e.repo.join("notes/today.md"), "an hour of notes\n").unwrap();
    sh(&e.repo, &["update-index", "--assume-unchanged", "conf.txt"]);
    std::fs::write(e.repo.join("conf.txt"), "my settings\n").unwrap();
    for to in [&tip, &old] {
        let r = e.call("commits.reset", json!({ "branch": "feat/x", "sha": to, "mode": "hard" })).await;
        assert_eq!((e.repo.join("notes/today.md").exists(), e.repo.join("data").is_dir()), (to == &old, to == &old), "what git does");
        if to == &old {
            // `notes` was not in that commit: its folder stayed, where the undo has a file to put back.
            let why = e.refused("undo.run", json!({ "id": r["undo"] })).await;
            assert!(why.contains("notes/today.md"), "{why}");
            std::fs::rename(e.repo.join("notes"), e.root.join("notes")).unwrap();
        }
        assert_eq!(e.undo(&r).await["stashed"], false);
        assert_eq!((rev(&e.repo, "feat/x"), e.read("data").as_str(), e.read("TODO.md").as_str(), e.read("conf.txt").as_str()), (tip.clone(), "a file of mine\n", "my own list\n", "my settings\n"));
        if to == &tip {
            assert_eq!(e.read("notes/today.md"), "an hour of notes\n");
        }
    }

    let e = env().await;
    let sub = e.root.join("lib-src");
    std::fs::create_dir(&sub).unwrap();
    sh(&sub, &["init", "-q", "-b", "main"]);
    config(&sub, "s@example.com");
    commit_file(&sub, "lib.txt", "lib\n");
    sh(&e.repo, &["switch", "-qc", "feat/x"]);
    commit_file(&e.repo, "a.txt", "a\n");
    sh(&e.repo, &["-c", "protocol.file.allow=always", "submodule", "add", "-q", sub.to_str().unwrap(), "lib"]);
    sh(&e.repo, &["commit", "-qam", "lib"]);
    commit_file(&e.repo, "b.txt", "b\n");
    sh(&e.repo, &["config", "submodule.recurse", "true"]);
    std::fs::write(e.repo.join("lib/lib.txt"), "work in the submodule\n").unwrap();
    let tip = rev(&e.repo, "feat/x");
    // Past the commit that added it: its folder stays, which is in nobody's way.
    for to in ["feat/x~1", "feat/x~2"] {
        let r = e.call("commits.reset", json!({ "branch": "feat/x", "sha": rev(&e.repo, to), "mode": "hard" })).await;
        assert_eq!(e.read("lib/lib.txt"), "work in the submodule\n", "{to}");
        e.undo(&r).await;
        assert_eq!((rev(&e.repo, "feat/x"), e.read("lib/lib.txt").as_str()), (tip.clone(), "work in the submodule\n"), "{to}");
    }
}

/// UN-14: the undo of a rebase gives the target the branch had right before it, whatever an earlier one that was given up
/// had changed.
#[tokio::test]
async fn un14_undo_a_rebase_after_one_given_up() {
    for set_back in [false, true] {
        let e = env().await;
        diverge(&e, &[("a.txt", "a\n", "a feat\n", "a main\n")]);
        sh(&e.repo, &["branch", "feat/clash", "main"]);
        sh(&e.repo, &["branch", "-f", "main", "main~1"]);
        sh(&e.repo, &["switch", "-qc", "feat/clean", "main"]);
        commit_file(&e.repo, "clean.txt", "clean\n");
        sh(&e.repo, &["switch", "-q", "feat/x"]);
        e.call("branches.setParent", json!({ "branch": "feat/x", "parent": "main" })).await;
        let tip = rev(&e.repo, "feat/x");
        let onto = |b: &'static str| e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": b }));
        assert_eq!(onto("feat/clash").await["conflicts"], json!(["a.txt"]));
        e.call("workspace.abort", json!({ "branch": "feat/x" })).await;
        if set_back {
            e.call("branches.setParent", json!({ "branch": "feat/x", "parent": "main" })).await;
        }
        let was = e.saved("feat/x").await;
        assert_eq!(was["parent"], if set_back { "main" } else { "feat/clash" });
        let r = onto("feat/clean").await;
        assert_eq!(e.saved("feat/x").await["parent"], "feat/clean");
        e.undo(&r).await;
        assert_eq!((e.saved("feat/x").await, rev(&e.repo, "feat/x")), (was, tip));
    }
}

/// UN-15: with `rebase.updateRefs` on, git moves the branches a rebase goes past: the undo takes them back too, and leaves
/// one that got a commit since, with all the rest.
#[tokio::test]
async fn un15_undo_a_rebase_that_moved_a_stack() {
    let e = env().await;
    sh(&e.repo, &["config", "rebase.updateRefs", "true"]);
    for b in ["feat/low", "feat/mid", "feat/x"] {
        sh(&e.repo, &["switch", "-qc", b]);
        commit_file(&e.repo, &format!("{}.txt", &b[5..]), "x\n");
    }
    sh(&e.repo, &["switch", "-q", "main"]);
    commit_file(&e.repo, "m.txt", "m\n");
    sh(&e.repo, &["switch", "-q", "feat/x"]);
    let tips = || ["feat/low", "feat/mid", "feat/x"].map(|b| rev(&e.repo, b));
    let was = tips();
    let rebase = || e.call("workspace.rebase", json!({ "branch": "feat/x", "onto": "main" }));
    let r = rebase().await;
    let now = tips();
    assert!(was.iter().zip(&now).all(|(a, b)| a != b));
    assert_eq!(e.undoable().await, [undoable("rebase", &["feat/x", "feat/low", "feat/mid"])]);
    let back = e.undo(&r).await;
    assert_eq!((tips(), &back["branches"], &back["skipped"]), (was.clone(), &json!(["feat/x", "feat/low", "feat/mid"]), &json!([])));
    assert_eq!(status(&e.repo), "");

    // One checked out in a worktree since, with a change in the way: the others go back, and it says why.
    let r = rebase().await;
    let wt = e.root.join("wt");
    sh(&e.repo, &["worktree", "add", "-q", wt.to_str().unwrap(), "feat/mid"]);
    std::fs::write(wt.join("m.txt"), "mine\n").unwrap();
    let back = e.undo(&r).await;
    assert_eq!((&back["branches"], &back["skipped"][0]["branch"]), (&json!(["feat/x", "feat/low"]), &json!("feat/mid")), "{back}");
    assert_eq!((rev(&e.repo, "feat/x"), std::fs::read_to_string(wt.join("m.txt")).unwrap().as_str()), (was[2].clone(), "mine\n"));

    sh(&wt, &["checkout", "-q", "m.txt"]);
    sh(&e.repo, &["reset", "-q", "--hard", "main"]);
    commit_file(&wt, "later.txt", "later\n");
    assert_eq!(e.undoable().await, [], "a commit made since is never lost");
}

/// UN-16: a deletion that git stops halfway can still be taken back on origin. One origin had already dropped is not
/// published again, and a cleanup taken back is not offered again when one of its branches is deleted later.
#[tokio::test]
async fn un16_undo_a_deletion_origin_did_half_of() {
    let on_origin = |e: &Env| git_out(&e.origin, &["for-each-ref", "--format=%(refname:short)", "refs/heads"]).replace('\n', " ");
    let pushed = |e: &Env, b: &str| {
        sh(&e.repo, &["switch", "-qc", b, "main"]);
        commit_file(&e.repo, &format!("{}.txt", &b[5..]), "x\n");
        sh(&e.repo, &["push", "-q", "-u", "origin", b]);
        sh(&e.repo, &["switch", "-q", "main"]);
    };
    let ways = |b: &str| [("branches.delete", json!({ "branch": b, "force": true, "remote": true })), ("branches.cleanup", json!({ "branches": [b], "force": true, "remote": true }))];
    for (how, params) in ways("feat/a") {
        // Another git process holds the local branch.
        let e = env().await;
        pushed(&e, "feat/a");
        let tip = rev(&e.repo, "feat/a");
        let lock = e.repo.join(".git/refs/heads/feat/a.lock");
        std::fs::write(&lock, "").unwrap();
        match rpc::call(&e.k, how, e.params(params.clone())).await {
            Ok(r) => assert_eq!((&r["deleted"], &r["skipped"][0]["branch"], r["undo"].is_string()), (&json!([]), &json!("feat/a"), true), "{r}"),
            Err(why) => assert!(how == "branches.delete", "{why}"),
        }
        assert_eq!((on_origin(&e).as_str(), rev(&e.repo, "feat/a")), ("main", tip.clone()));
        std::fs::remove_file(&lock).unwrap();
        assert_eq!(e.undoable().await, [undoable("delete", &["feat/a"])], "{how}");
        let id = e.call("undo.list", json!({})).await[0]["id"].clone();
        e.call("undo.run", json!({ "id": id })).await;
        assert_eq!((on_origin(&e).as_str(), rev(&e.origin, "feat/a"), e.undoable().await), ("feat/a main", tip, vec![]), "{how}");

        // The host dropped it with its merged pull request; nothing fetched since.
        let e = env().await;
        pushed(&e, "feat/a");
        sh(&e.origin, &["branch", "-D", "-q", "feat/a"]);
        let r = e.call(how, params).await;
        let back = e.undo(&r).await;
        assert_eq!((&back["branches"], &back["notPushed"], on_origin(&e).as_str()), (&json!(["feat/a"]), &json!([]), "main"), "{how}");
        assert_eq!(git_out(&e.repo, &["for-each-ref", "--format=%(refname:short)%(upstream)", "refs/heads/feat"]), "feat/a", "follows nothing");
    }

    let e = env().await;
    pushed(&e, "feat/a");
    pushed(&e, "feat/b");
    let r = e.call("branches.cleanup", json!({ "branches": ["feat/a", "feat/b"], "force": true })).await;
    e.undo(&r).await;
    e.call("branches.delete", json!({ "branch": "feat/b", "force": true })).await;
    assert_eq!(e.undoable().await, [undoable("delete", &["feat/b"])]);
}

/// UN-17: a commit made while the last one is being rewritten is not taken for it.
#[cfg(unix)]
#[tokio::test]
async fn un17_a_commit_made_during_an_edit_of_the_last_one() {
    use std::os::unix::fs::PermissionsExt;
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/x"]);
    commit_file(&e.repo, "a.bin", "one\n");
    let was = rev(&e.repo, "feat/x");
    // Git runs this to read the staged file, before the edit: an agent commits right then.
    let script = e.root.join("agent.sh");
    std::fs::write(&script, format!("#!/bin/sh\ncd '{}' && git commit -qm 'by the agent' > /dev/null 2>&1\ncat \"$1\"\n", e.repo.display())).unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::write(e.repo.join(".git/info/attributes"), "*.bin diff=agent\n").unwrap();
    sh(&e.repo, &["config", "diff.agent.textconv", script.to_str().unwrap()]);
    std::fs::write(e.repo.join("a.bin"), "two\n").unwrap();
    sh(&e.repo, &["add", "a.bin"]);
    let why = e.refused("commits.amend", json!({ "branch": "feat/x", "sha": was, "message": "reworded", "staged": true })).await;
    assert!(why.contains("newer commit"), "{why}");
    assert_eq!(git_out(&e.repo, &["log", "--format=%s", "main..feat/x"]), "by the agent\nedit a.bin");
}

/// UN-18: a hard reset keeps the changes whose line endings `core.safecrlf` refuses in a commit. It is refused, and nothing
/// moves, when git can't set some aside, as with a filter that isn't installed. A submodule git can't read stops nothing.
#[tokio::test]
async fn un18_a_hard_reset_never_takes_what_it_could_not_keep() {
    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/x"]);
    commit_file(&e.repo, "a.txt", "1\n2\n");
    commit_file(&e.repo, "x.bin", "x\n");
    let tip = rev(&e.repo, "feat/x");
    let hard = json!({ "branch": "feat/x", "sha": rev(&e.repo, "feat/x~1"), "mode": "hard" });
    let set = |k: &str, v: &str| sh(&e.repo, &["config", k, v]);
    set("core.autocrlf", "input");
    set("core.safecrlf", "true");
    std::fs::write(e.repo.join("a.txt"), "1\r\nmine\r\n2\r\n").unwrap();
    let r = e.call("commits.reset", hard.clone()).await;
    assert_eq!(e.read("a.txt"), "1\n2\n");
    e.undo(&r).await;
    assert_eq!((rev(&e.repo, "feat/x"), e.read("a.txt").as_str()), (tip.clone(), "1\nmine\n2\n"));

    std::fs::write(e.repo.join(".git/info/attributes"), "*.bin filter=gone\n").unwrap();
    set("filter.gone.clean", "false");
    set("filter.gone.required", "true");
    std::fs::write(e.repo.join("x.bin"), "mine\n").unwrap();
    let why = e.refused("commits.reset", hard.clone()).await;
    assert!(why.contains("Nothing was reset") && why.contains("x.bin"), "{why}");
    assert_eq!((rev(&e.repo, "feat/x"), e.read("a.txt").as_str(), e.read("x.bin").as_str()), (tip.clone(), "1\nmine\n2\n", "mine\n"));

    let e = env().await;
    sh(&e.repo, &["switch", "-qc", "feat/x"]);
    let main = rev(&e.repo, "main");
    sh(&e.repo, &["update-index", "--add", "--cacheinfo", &format!("160000,{main},lib")]);
    sh(&e.repo, &["commit", "-qm", "lib"]);
    std::fs::create_dir(e.repo.join("lib")).unwrap();
    std::fs::write(e.repo.join("lib/.git"), "gitdir: ../gone\n").unwrap();
    e.call("commits.reset", json!({ "branch": "feat/x", "sha": main, "mode": "hard" })).await;
    assert_eq!(rev(&e.repo, "feat/x"), main);
}
