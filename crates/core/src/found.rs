//! Repositories the user's other tools opened (coding agents, editors), read from those tools' own files on this
//! computer: what a profile without projects is offered first. Nothing leaves the computer.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

#[derive(Serialize, Debug, PartialEq)]
pub struct Found {
    pub name: String,
    pub path: String,
    /// When its checkout last moved (a commit, a switch, a pull). None: it sits in a folder macOS asks the user about
    /// before an app reads it, so nobody looked inside yet.
    pub date: Option<String>,
}

/// The repositories found, the ones worked in last first.
pub fn list() -> Vec<Found> {
    let (Some(home), Some(config)) = (dirs::home_dir().and_then(|h| dunce::canonicalize(h).ok()), dirs::config_dir()) else { return vec![] };
    list_in(&home, &config, |k| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from))
}

/// `home` with its links followed, like the repositories.
fn list_in(home: &Path, config: &Path, env: impl Fn(&str) -> Option<PathBuf>) -> Vec<Found> {
    let mut seen = HashSet::new();
    let mut all: Vec<Found> = opened(home, config, env).iter().filter_map(|dir| repo(dir, home)).filter(|f| seen.insert(f.path.clone())).collect();
    all.sort_by(|a, b| b.date.cmp(&a.date));
    all
}

/// The folders these tools remember, as they wrote them. A file that is missing or written otherwise gives none.
fn opened(home: &Path, config: &Path, env: impl Fn(&str) -> Option<PathBuf>) -> Vec<PathBuf> {
    let read = |p: PathBuf| std::fs::read_to_string(p).unwrap_or_default();
    let json = |p: PathBuf| serde_json::from_str::<Value>(&read(p)).unwrap_or_default();
    let entries = |dir: PathBuf| std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path());
    let mut out = Vec::new();
    // Claude Code: a `projects` key per folder it ran in.
    let claude = json(env("CLAUDE_CONFIG_DIR").unwrap_or_else(|| home.into()).join(".claude.json"));
    out.extend(claude["projects"].as_object().into_iter().flat_map(|m| m.keys().map(PathBuf::from)));
    // Codex: a `[projects."<folder>"]` table per folder the user trusted.
    let codex = read(env("CODEX_HOME").unwrap_or_else(|| home.join(".codex")).join("config.toml"));
    out.extend(codex.lines().filter_map(|l| {
        let key = l.trim().strip_prefix("[projects.")?.strip_suffix(']')?;
        // Between double quotes TOML escapes a Windows path's backslashes.
        Some(PathBuf::from(if key.starts_with('"') { key.trim_matches('"').replace("\\\\", "\\") } else { key.trim_matches('\'').into() }))
    }));
    // VS Code and the editors made from it: a folder per workspace, with the URL of what it opened.
    for editor in ["Code", "Code - Insiders", "Cursor", "Windsurf", "VSCodium", "Antigravity"] {
        for dir in entries(config.join(editor).join("User").join("workspaceStorage")) {
            let Some(url) = json(dir.join("workspace.json"))["folder"].as_str().and_then(|u| reqwest::Url::parse(u).ok()) else { continue };
            // Not a folder over SSH, in a container or on another machine's share.
            if url.scheme() == "file" && url.host().is_none() {
                out.extend(url.to_file_path().ok());
            }
        }
    }
    // JetBrains IDEs, one settings folder per version. Rider names a solution file, in its repository like the rest.
    for ide in entries(config.join("JetBrains")) {
        for file in ["recentProjects.xml", "recentSolutions.xml"] {
            let xml = read(ide.join("options").join(file));
            out.extend(xml.split("<entry key=\"").skip(1).filter_map(|e| e.split('"').next()).map(|p| PathBuf::from(p.replace("$USER_HOME$", &home.to_string_lossy()))));
        }
    }
    out
}

/// The repository `dir` is in, when worth offering: not a linked worktree or a submodule (`.git` is a file there), nor in
/// a hidden, system or temporary folder, where tools keep their own.
fn repo(dir: &Path, home: &Path) -> Option<Found> {
    let found = |top: &Path, date| Some(Found { name: top.file_name()?.to_string_lossy().into(), path: top.to_string_lossy().into(), date });
    if cfg!(target_os = "macos") && (dir.starts_with("/Volumes") || ["Desktop", "Documents", "Downloads"].iter().any(|d| dir.starts_with(home.join(d)))) {
        return found(dir, None);
    }
    // Links followed, as Git names it and a project is saved, then looked at again: it may lead to a folder of another kind.
    let real = dunce::canonicalize(dir).ok()?;
    if real != dir {
        return repo(&real, home);
    }
    let top = match dir.strip_prefix(home) {
        Ok(inside) => {
            let mut parts = inside.components().map(|c| c.as_os_str().to_string_lossy());
            if inside.components().any(|c| c.as_os_str().to_string_lossy().starts_with('.')) {
                return None;
            }
            parts.next()?.into_owned()
        }
        Err(_) if !dir.is_absolute() || dir.starts_with(std::env::temp_dir()) || ["/tmp", "/private", "/var/tmp", "/var/folders"].iter().any(|t| dir.starts_with(t)) => return None,
        Err(_) => String::new(),
    };
    if matches!(&*top, "Library" | "AppData") {
        return None;
    }
    // Up to the home folder, never itself: some keep their settings files in a repository there.
    let root = dir.ancestors().take_while(|a| *a != home).find(|a| a.join(".git").exists())?;
    let git = root.join(".git");
    let moved = [git.join("logs").join("HEAD"), git.join("HEAD")].iter().find_map(|f| f.metadata().ok()?.modified().ok())?;
    found(root, Some(chrono::DateTime::<chrono::Utc>::from(moved).to_rfc3339_opts(chrono::SecondsFormat::Secs, true)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_the_repositories_other_tools_opened() {
        let tmp = tempfile::tempdir().unwrap();
        let home = dunce::canonicalize(tmp.path()).unwrap().join("home");
        let config = home.join(".config");
        let write = |p: &Path, text: &str| {
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        };
        // A repository whose last commit or switch was `ago` seconds ago.
        let repo_at = |rel: &str, ago: u64| {
            let head = home.join(rel).join(".git/logs/HEAD");
            write(&head, "");
            std::fs::File::options().write(true).open(head).unwrap().set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(ago)).unwrap();
        };
        let path = |rel: &str| home.join(rel).to_string_lossy().into_owned();
        repo_at("code/api", 300);
        repo_at("code/web", 100);
        repo_at("code/game", 200);
        repo_at("code/shop", 400);
        repo_at(".claude/plugins/theirs", 10);
        // The home folder's own repository of settings files: a plain folder in it is not a project.
        repo_at("", 5);
        std::fs::create_dir_all(home.join("notes")).unwrap();
        write(&home.join("code/api.feat-x/.git"), "gitdir: ../api/.git/worktrees/feat-x");
        // Another name for one of them.
        #[cfg(unix)]
        std::os::unix::fs::symlink(home.join("code/web"), home.join("code/site")).unwrap();
        let claude = [path("code/api"), path("code/site"), path("code/api.feat-x"), path("notes"), path("code/gone"), path(".claude/plugins/theirs"), path("")];
        write(&home.join(".claude.json"), &serde_json::json!({ "projects": claude.iter().map(|p| (p.clone(), Value::Null)).collect::<serde_json::Map<_, _>>() }).to_string());
        // The same one twice, once from a folder in it.
        let web = path("code/web").replace('\\', "\\\\");
        write(&home.join(".codex/config.toml"), &format!("model = \"x\"\n[projects.\"{web}\"]\ntrust_level = \"trusted\"\n"));
        std::fs::create_dir_all(home.join("code/web/app")).unwrap();
        let url = reqwest::Url::from_file_path(home.join("code/web/app")).unwrap();
        write(&config.join("Cursor/User/workspaceStorage/a1/workspace.json"), &format!("{{ \"folder\": \"{url}\" }}"));
        write(&config.join("Code/User/workspaceStorage/b2/workspace.json"), "{ \"folder\": \"vscode-remote://ssh-remote%2Bbox/srv/app\" }");
        write(&config.join("Code/User/workspaceStorage/c3/workspace.json"), "not json");
        write(&config.join("JetBrains/IntelliJIdea2026.2/options/recentProjects.xml"), "<map><entry key=\"$USER_HOME$/code/game\"><value/></entry></map>");
        write(&home.join("code/shop/Shop.sln"), "");
        write(&config.join("JetBrains/Rider2026.2/options/recentSolutions.xml"), "<map><entry key=\"$USER_HOME$/code/shop/Shop.sln\"><value/></entry></map>");

        let all = list_in(&home, &config, |_| None);
        assert_eq!(all.iter().map(|f| &*f.name).collect::<Vec<_>>(), ["web", "game", "api", "shop"]);
        assert_eq!(all[0].path, path("code/web"));
        assert!(all.iter().all(|f| f.date.is_some()));

        // Claude Code's settings folder moved by its own variable.
        let elsewhere = tmp.path().join("claude");
        write(&elsewhere.join(".claude.json"), &serde_json::json!({ "projects": { path("code/shop"): {} } }).to_string());
        let moved = list_in(&home, &tmp.path().join("none"), |k| (k == "CLAUDE_CONFIG_DIR").then(|| elsewhere.clone()));
        assert_eq!(moved.iter().map(|f| &*f.name).collect::<Vec<_>>(), ["web", "shop"]);
    }

    /// Reading one would have macOS ask the user, before they picked anything.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_folder_macos_guards_is_listed_unread() {
        let tmp = tempfile::tempdir().unwrap();
        let home = dunce::canonicalize(tmp.path()).unwrap();
        let there = home.join("Documents/GitHub/site");
        std::fs::create_dir_all(there.join(".git")).unwrap();
        // Also through a link that sits elsewhere.
        std::os::unix::fs::symlink(&there, home.join("site")).unwrap();
        for known in [&there, &home.join("site")] {
            std::fs::write(home.join(".claude.json"), serde_json::json!({ "projects": { known.to_string_lossy(): {} } }).to_string()).unwrap();
            assert_eq!(list_in(&home, &home.join("none"), |_| None), [Found { name: "site".into(), path: there.to_string_lossy().into(), date: None }]);
        }
    }
}
