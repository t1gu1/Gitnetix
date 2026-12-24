//! CM-17: git's hooks and signing program get the PATH of the user's login shell, which an app started from the Dock lacks.
//! Alone in its file: it moves HOME for the whole process, so the login shell reads the test's profile.
#![cfg(unix)]

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;

use gitnetix_core::{project_commands, rpc, Gitnetix};
use serde_json::json;

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git").current_dir(dir).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).unwrap().trim_end().to_string()
}

fn script(path: &Path, body: &str) {
    std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

#[tokio::test]
async fn cm17_publishing_runs_hooks_and_signing_from_the_login_path() {
    let tmp = tempfile::tempdir().unwrap();
    let (home, repo) = (tmp.path().join("user"), tmp.path().join("repo"));
    let bin = home.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::create_dir(&repo).unwrap();
    script(&bin.join("gnx-lint"), "exit 0");
    // What git reads from gpg: a signature on stdout, the status line on stderr.
    script(&bin.join("gnx-gpg"), "cat > /dev/null\nprintf '\\n[GNUPG:] SIG_CREATED \\n' >&2\necho gnx-signature");
    // Whichever login shell the machine has: zsh, bash, sh.
    for profile in [".zprofile", ".bash_profile", ".profile"] {
        std::fs::write(home.join(profile), "export PATH=\"$HOME/bin:$PATH\"\n").unwrap();
    }
    std::fs::create_dir_all(home.join(".config/fish")).unwrap();
    std::fs::write(home.join(".config/fish/config.fish"), "set -gx PATH $HOME/bin $PATH\n").unwrap();
    std::env::set_var("HOME", &home);
    std::env::remove_var("ZDOTDIR");
    std::env::remove_var("XDG_CONFIG_HOME");

    git(&repo, &["init", "-q", "-b", "main"]);
    for (k, v) in [("user.email", "t@example.com"), ("user.name", "Test"), ("commit.gpgsign", "false")] {
        git(&repo, &["config", k, v]);
    }
    std::fs::write(repo.join("CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- One thing\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-qm", "init"]);
    script(&repo.join(".git/hooks/pre-commit"), "gnx-lint");
    git(&repo, &["config", "tag.gpgsign", "true"]);
    git(&repo, &["config", "gpg.program", "gnx-gpg"]);

    // As the app does when it starts.
    assert!(project_commands::login_dirs().await.contains(&bin), "the login shell reads the test's profile");
    let k = Gitnetix::open(&tmp.path().join("home")).unwrap();
    let added = rpc::call(&k, "projects.add", json!({ "paths": [repo.to_string_lossy()] })).await.unwrap();
    let out = rpc::call(&k, "branches.publish", json!({ "projectId": added[0]["id"], "branch": "main", "version": "1.0.0", "v": false })).await.unwrap();

    assert_eq!(out["changelog"], true, "the changelog commit went through the pre-commit hook: {out}");
    assert_eq!(git(&repo, &["rev-parse", "1.0.0^{commit}"]), git(&repo, &["rev-parse", "main"]));
    assert!(git(&repo, &["cat-file", "tag", "1.0.0"]).contains("gnx-signature"), "the tag is signed");
}
