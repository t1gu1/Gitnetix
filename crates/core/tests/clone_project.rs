//! `projects.clone` clones into a new folder (making its missing parents) and adds it as a project; a clone of the same repository already in that folder is added as it is.

use std::path::Path;
use std::process::Command;

use gitnetix_core::{rpc, Gitnetix};
use serde_json::json;

fn sh(dir: &Path, args: &[&str]) {
    let out = Command::new("git").current_dir(dir).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

#[tokio::test]
async fn clones_and_adds_the_project() {
    let tmp = tempfile::tempdir().unwrap();
    let tmp = tmp.path();
    let (origin, seed) = (tmp.join("origin.git"), tmp.join("seed"));
    sh(tmp, &["init", "-q", "--bare", "-b", "main", origin.to_str().unwrap()]);
    sh(tmp, &["clone", "-q", "-c", "core.autocrlf=false", origin.to_str().unwrap(), seed.to_str().unwrap()]);
    std::fs::write(seed.join("README.md"), "hi\n").unwrap();
    sh(&seed, &["add", "README.md"]);
    sh(&seed, &["-c", "user.email=t@example.com", "-c", "user.name=Test", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init"]);
    sh(&seed, &["push", "-q", "origin", "main"]);

    let k = Gitnetix::open(&tmp.join("home")).unwrap();
    let dest = tmp.join("code").join("nested").join("app");
    let added = rpc::call(&k, "projects.clone", json!({ "url": origin.to_string_lossy(), "path": dest.to_string_lossy() })).await.unwrap();
    assert_eq!(added[0]["name"], "app");
    assert!(dest.join("README.md").exists(), "the files are checked out");
    let listed = rpc::call(&k, "projects.list", json!({})).await.unwrap();
    assert_eq!(listed.as_array().unwrap().len(), 1);

    // Cloned again into the same folder: that clone is the project, nothing is cloned over it.
    std::fs::write(dest.join("local.txt"), "mine\n").unwrap();
    let again = rpc::call(&k, "projects.clone", json!({ "url": origin.to_string_lossy(), "path": dest.to_string_lossy() })).await.unwrap();
    assert_eq!(again[0]["id"], added[0]["id"], "the project already listed");
    assert!(dest.join("local.txt").exists(), "the folder is left as it was");
    assert_eq!(rpc::call(&k, "projects.list", json!({})).await.unwrap().as_array().unwrap().len(), 1);

    // Removed from the list, then cloned again (Not on this computer, Clone): that clone comes back. Its URL as
    // written counts, not the one a url.*.insteadOf rule turns it into.
    rpc::call(&k, "projects.remove", json!({ "projectId": added[0]["id"] })).await.unwrap();
    let hosted = "https://example.invalid/acme/app.git";
    sh(&dest, &["remote", "set-url", "origin", hosted]);
    sh(&dest, &["config", &format!("url.{}.insteadOf", origin.to_string_lossy()), hosted]);
    let back = rpc::call(&k, "projects.clone", json!({ "url": "https://example.invalid/acme/app/", "path": dest.to_string_lossy() })).await.unwrap();
    assert_eq!(back[0]["name"], "app", "the clone already there is added back");
    let other = rpc::call(&k, "projects.clone", json!({ "url": seed.to_string_lossy(), "path": dest.to_string_lossy() })).await;
    assert!(other.unwrap_err().to_string().contains("already exists"), "another repository's clone is not taken for this one");
    let relative = rpc::call(&k, "projects.clone", json!({ "url": origin.to_string_lossy(), "path": "app" })).await;
    assert!(relative.is_err(), "a relative path is refused");
}
