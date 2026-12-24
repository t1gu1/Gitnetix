//! AI writes each project's texts in that project's own language, whatever language the app shows: case CM-18 of
//! `list-of-test.md`. A fake `ollama` CLI on PATH stands in for the AI and keeps each prompt. Own test binary: PATH is
//! process-wide.
// The fake CLI is a `#!/bin/sh` script with an execute bit.
#![cfg(unix)]

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;

use gitnetix_core::{rpc, Gitnetix};
use serde_json::{json, Value};

fn sh(dir: &Path, args: &[&str]) {
    let ok = Command::new("git").current_dir(dir).args(args).status().unwrap().success();
    assert!(ok, "git {args:?}");
}

fn commit(repo: &Path, path: &str, body: &str, message: &str) {
    std::fs::write(repo.join(path), body).unwrap();
    sh(repo, &["add", "-A"]);
    sh(repo, &["commit", "-qm", message]);
}

/// A repo whose commits are `subjects`, with one staged change on top.
fn repo(dir: &Path, subjects: &[&str]) {
    std::fs::create_dir(dir).unwrap();
    for args in [&["init", "-q", "-b", "main"][..], &["config", "user.email", "t@example.com"], &["config", "user.name", "Test"], &["config", "commit.gpgsign", "false"]] {
        sh(dir, args);
    }
    for (i, s) in subjects.iter().enumerate() {
        commit(dir, &format!("f{i}.txt"), "x\n", s);
    }
    std::fs::write(dir.join("orders.txt"), "staged\n").unwrap();
    sh(dir, &["add", "-A"]);
}

async fn call(k: &Gitnetix, m: &str, p: Value) -> Value {
    match rpc::call(k, m, p).await {
        Ok(v) => v,
        Err(e) => panic!("{m}: {e}"),
    }
}

#[tokio::test]
async fn cm18_ai_writes_in_the_projects_language() {
    let tmp = tempfile::tempdir().unwrap();
    let (bin, prompts) = (tmp.path().join("bin"), tmp.path().join("prompts"));
    std::fs::create_dir(&bin).unwrap();
    std::fs::create_dir(&prompts).unwrap();
    // Swaps a conflict it is shown for one line, else answers with a commit message.
    let script = bin.join("ollama");
    std::fs::write(&script, format!("#!/bin/sh\n[ \"$1\" = list ] && exit 0\nprompt=$(cat)\nprintf '%s' \"$prompt\" > '{p}/'$(ls '{p}' | wc -l | tr -d ' ')\ncase \"$prompt\" in\n*'<<<<<<< '*) echo '[[FIND]]'; printf '%s\\n' \"$prompt\" | awk '/^<<<<<<< /{{f=1}} f{{print}} /^>>>>>>> /{{f=0}}'; printf '[[REPLACE]]\\nles deux\\n[[END]]\\n';;\n*) echo 'feat: message';;\nesac\n", p = prompts.display())).unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::env::set_var("PATH", format!("{}:{}", bin.display(), std::env::var("PATH").unwrap_or_default()));
    let last = || std::fs::read_to_string(prompts.join((std::fs::read_dir(&prompts).unwrap().count() - 1).to_string())).unwrap();
    let asked_in = |lang: &str| assert!(last().contains(&format!("Write the result in {lang}.")), "not {lang}: {}", last());

    let (atelier, shop) = (tmp.path().join("atelier"), tmp.path().join("shop"));
    repo(&atelier, &["chore: initialiser le projet", "feat(liste): trier les commandes par date dans la liste", "fix(liste): refuser les pages au-delà de la dernière"]);
    repo(&shop, &["chore: start the project", "feat(list): sort the orders by date in the list", "fix(list): refuse the pages after the last one"]);
    let k = Gitnetix::open(&tmp.path().join("home")).unwrap();
    call(&k, "ai.saveProvider", json!({ "id": "ollama", "method": "cli" })).await;
    for task in ["commit", "conflict", "pr"] {
        call(&k, "ai.setRoute", json!({ "task": task, "provider": "ollama" })).await;
    }
    call(&k, "ui.set", json!({ "language": "ja" })).await;
    let added = call(&k, "projects.add", json!({ "paths": [atelier.to_string_lossy(), shop.to_string_lossy()] })).await;
    let [fr, en] = [0, 1].map(|i| added[i]["id"].as_str().unwrap().to_string());
    let language = |pid: &str, kind: &str| call(&k, "projects.language", json!({ "projectId": pid, "kind": kind }));
    let write = |pid: &str| call(&k, "workspace.commitMessage", json!({ "projectId": pid, "branch": "main" }));

    // None picked yet: the window asks, each project's recent commits proposed. Text written without asking (an
    // agent's tools, the companion API) follows them too, not the Japanese interface.
    assert_eq!(language(&fr, "commit").await, json!({ "language": null, "suggested": "fr" }));
    assert_eq!(language(&en, "pr").await, json!({ "language": null, "suggested": "en" }));
    write(&fr).await;
    asked_in("French");
    write(&en).await;
    asked_in("English");

    // Picked for one kind of text of one project: nothing else moves.
    call(&k, "projects.setPrefs", json!({ "projectId": fr, "genLang": { "commit": "de" } })).await;
    assert_eq!(language(&fr, "commit").await["language"], "de");
    assert_eq!(language(&fr, "pr").await["language"], Value::Null);
    assert_eq!(language(&en, "commit").await["language"], Value::Null);
    write(&fr).await;
    asked_in("German");

    // The project's own template, until it is deleted: then the default one again.
    let short = "Write a one-line commit message";
    assert!(!last().contains(short), "{}", last());
    let mine = call(&k, "templates.save", json!({ "template": { "id": "", "kind": "commit", "name": "Mine", "scope": "all", "body": format!("{short} like ours.\n\n{{diff}}\n\nWrite the result in {{language}}.") } })).await;
    call(&k, "projects.setPrefs", json!({ "projectId": fr, "genTemplate": { "commit": mine["id"] } })).await;
    write(&fr).await;
    assert!(last().contains(short), "{}", last());
    asked_in("German");
    write(&en).await;
    assert!(!last().contains(short), "the other project's template changed: {}", last());
    call(&k, "templates.delete", json!({ "id": mine["id"] })).await;
    write(&fr).await;
    assert!(!last().contains(short), "{}", last());

    // A conflict's file keeps the language it is in, whatever the project's.
    sh(&atelier, &["commit", "-qm", "feat(commandes): ajouter les commandes"]);
    commit(&atelier, "aide.md", "Cliquez sur Exporter.\n", "docs: décrire l'export");
    sh(&atelier, &["switch", "-qc", "feat/x"]);
    commit(&atelier, "aide.md", "Cliquez sur Exporter en CSV.\n", "docs: préciser le format");
    sh(&atelier, &["switch", "-q", "main"]);
    commit(&atelier, "aide.md", "Appuyez sur Exporter.\n", "docs: changer le verbe");
    sh(&atelier, &["switch", "-q", "feat/x"]);
    call(&k, "workspace.rebase", json!({ "projectId": fr, "branch": "feat/x", "onto": "main", "resolve": true })).await;
    assert_eq!(std::fs::read_to_string(atelier.join("aide.md")).unwrap(), "les deux\n");
    assert!(last().contains("in the language each line of the file is already in, translating nothing"), "{}", last());
}
