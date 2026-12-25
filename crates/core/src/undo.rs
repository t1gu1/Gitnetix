//! Undo for what drops commits: a deleted branch, a reset, a rebase, a rewritten commit. Each is written down as a commit
//! in the reflog of one ref: its parents are the commits dropped, which git then keeps, and its message says what to put
//! back. Git forgets both after 30 days (`gc.reflogExpireUnreachable`). The ref itself rests on the default branch, so
//! `git log --all` shows nothing of it.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::git::Git;
use crate::store::{now, BranchMeta, Project, Release};

const REF: &str = "refs/gitnetix/undo";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UndoKind {
    Delete,
    Reset,
    Rebase,
    Amend,
}

/// How to take an operation back.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Undo {
    /// The commit it is written in.
    #[serde(skip)]
    pub id: String,
    pub kind: UndoKind,
    pub at: String,
    pub branches: Vec<UndoBranch>,
    /// How the branch's checkout goes back ([`Git::reset`]): `soft` and `mixed` leave its files alone, `keep` takes them along.
    pub mode: String,
    /// The uncommitted changes dropped too, as a stash's commit.
    pub wip: Option<String>,
    pub settings: Settings,
}

/// One branch an operation deleted or moved.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct UndoBranch {
    pub name: String,
    /// Its commit before; none: it was only on origin.
    pub before: Option<String>,
    /// Its commit after; none: deleted, or a rebase that stopped on the way.
    pub after: Option<String>,
    /// The commit of origin's copy, deleted with it.
    pub origin: Option<String>,
    /// Its `branch.<name>.<key>` settings in the repository's config, which git deletes with it.
    pub config: Vec<(String, String)>,
}

/// Before and after an operation; none: not there.
type Change<T> = (Option<T>, Option<T>);

/// What an operation changed in the project's settings: its branches by name, its releases by version.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    branches: BTreeMap<String, Change<BranchMeta>>,
    releases: BTreeMap<String, Change<Release>>,
}

fn same<T: Serialize>(a: &T, b: &T) -> bool {
    serde_json::to_value(a).ok() == serde_json::to_value(b).ok()
}

fn changes<'a, T: Clone + Serialize + 'a>(was: impl Iterator<Item = (&'a String, &'a T)>, now: impl Iterator<Item = (&'a String, &'a T)>) -> BTreeMap<String, Change<T>> {
    let mut all: BTreeMap<String, Change<T>> = was.map(|(k, v)| (k.clone(), (Some(v.clone()), None))).collect();
    for (k, v) in now {
        all.entry(k.clone()).or_insert((None, None)).1 = Some(v.clone());
    }
    all.retain(|_, (was, now)| !same(was, now));
    all
}

impl Settings {
    pub fn between(was: &Project, now: &Project) -> Settings {
        fn releases(p: &Project) -> impl Iterator<Item = (&String, &Release)> {
            p.releases.iter().map(|r| (&r.version, r))
        }
        Settings { branches: changes(was.branches.iter(), now.branches.iter()), releases: changes(releases(was), releases(now)) }
    }

    /// Only what is about the branches `names`, and the ones filed `under` them: other work goes on during a long rebase
    /// or cleanup.
    pub fn only(mut self, names: &HashSet<&str>, under: bool) -> Settings {
        self.releases.retain(|_, (was, now)| was.iter().chain(now.iter()).any(|r| names.contains(r.branch.as_str())));
        let releases = &self.releases;
        let on = |m: &BranchMeta| m.parent.as_deref().is_some_and(|p| names.contains(p)) || m.release.as_ref().is_some_and(|v| releases.contains_key(v));
        self.branches.retain(|name, (was, _)| names.contains(name.as_str()) || (under && was.as_ref().is_some_and(on)));
        self
    }

    pub fn is_empty(&self) -> bool {
        self.branches.is_empty() && self.releases.is_empty()
    }

    /// Puts back in `p` what nothing changed since, but for the branches `leave` names; true when it changed anything.
    pub fn put_back(&self, p: &mut Project, leave: impl Fn(&str) -> bool) -> bool {
        let mut changed = false;
        for (name, (was, now)) in self.branches.iter().filter(|(name, _)| !leave(name)) {
            if same(&p.branches.get(name).cloned(), now) {
                match was {
                    Some(m) => p.branches.insert(name.clone(), m.clone()),
                    None => p.branches.remove(name),
                };
                changed = true;
            }
        }
        for (version, (was, now)) in self.releases.iter().filter(|(_, (was, _))| !was.as_ref().is_some_and(|r| leave(&r.branch))) {
            if same(&p.releases.iter().find(|r| &r.version == version).cloned(), now) {
                p.releases.retain(|r| &r.version != version);
                if let Some(r) = was {
                    p.releases.push(r.clone());
                    p.forgotten_releases.retain(|v| v != version);
                }
                changed = true;
            }
        }
        changed
    }
}

impl Undo {
    pub fn new(kind: UndoKind, branches: Vec<UndoBranch>) -> Undo {
        Undo { id: String::new(), kind, at: now(), branches, mode: "keep".into(), wip: None, settings: Settings::default() }
    }

    /// `name` moved from commit `before` to `after`.
    pub fn moved(kind: UndoKind, name: &str, before: &str, after: Option<&str>) -> Undo {
        Undo::new(kind, vec![UndoBranch { name: name.into(), before: Some(before.into()), after: after.map(Into::into), ..Default::default() }])
    }

    /// Whether it is what a rebase of `branch` that stopped on conflicts wrote down.
    pub fn stopped_on(&self, branch: &str) -> bool {
        self.kind == UndoKind::Rebase && matches!(&self.branches[..], [b] if b.name == branch && b.after.is_none())
    }

    /// Whether it can be taken back with the branches at `tips` (their commit, by full ref name): a branch deleted is still
    /// gone, one moved is still where the operation left it.
    pub fn stands(&self, tips: &HashMap<String, String>) -> bool {
        let local = |b: &UndoBranch| tips.get(&format!("refs/heads/{}", b.name));
        match self.kind {
            UndoKind::Delete => self.branches.iter().any(|b| match b.before {
                Some(_) => local(b).is_none(),
                None => !tips.contains_key(&format!("refs/remotes/origin/{}", b.name)),
            }),
            _ => self.branches.iter().all(|b| b.after.is_some() && local(b) == b.after.as_ref()),
        }
    }
}

impl Git {
    /// Writes `undo` down; its id.
    pub async fn keep_undo(&self, undo: &Undo) -> Result<String> {
        let tree = self.run_stdin(&["hash-object", "-t", "tree", "-w", "--stdin"], "").await?;
        let mut text = format!("tree {}\n", tree.trim());
        let dropped: BTreeSet<&String> = undo.branches.iter().flat_map(|b| [&b.before, &b.origin]).chain([&undo.wip]).flatten().collect();
        for sha in dropped {
            text += &format!("parent {sha}\n");
        }
        let who = format!("Gitnetix <undo> {} +0000", chrono::Utc::now().timestamp());
        text += &format!("author {who}\ncommitter {who}\n\n{}\n", serde_json::to_string(undo)?);
        // By hand, not `commit-tree`: a big cleanup has more parents than a command line holds on Windows.
        let id = self.run_stdin(&["hash-object", "-t", "commit", "-w", "--stdin"], text).await?.trim().to_string();
        self.note_undo("undo: kept", &id).await?;
        Ok(id)
    }

    /// Strikes `id` off [`Git::undos`]. Only needed when the branches do not tell (see [`Undo::stands`]).
    pub async fn drop_undo(&self, id: &str) -> Result<()> {
        self.note_undo("undo: done", id).await
    }

    /// Adds `id` to the ref's reflog under `what`, and puts the ref back to rest.
    async fn note_undo(&self, what: &str, id: &str) -> Result<()> {
        let default = self.default_branch().await?;
        let mut rest = "HEAD".to_string();
        for r in [format!("refs/heads/{default}"), format!("refs/remotes/origin/{default}")] {
            if self.ref_exists(&r).await? {
                rest = r;
                break;
            }
        }
        let rest = self.rev_parse(&rest).await?;
        self.run(&["update-ref", "--create-reflog", "-m", what, REF, id]).await?;
        self.run(&["update-ref", "-m", "at rest", REF, &rest]).await.map(|_| ())
    }

    /// What was written down and git has not forgotten, newest first.
    pub async fn undos(&self) -> Result<Vec<Undo>> {
        if !self.ref_exists(REF).await? {
            return Ok(Vec::new());
        }
        // Written in UTF-8, whatever `i18n.logOutputEncoding` says to print.
        let out = self.run(&["log", "-g", "--encoding=UTF-8", "--grep-reflog=^undo: ", "--format=%H%x1f%gs%x1f%B%x1e", REF, "--"]).await?;
        let mut done = HashSet::new();
        let mut all = Vec::new();
        for entry in out.split('\x1e') {
            let f: Vec<&str> = entry.trim().splitn(3, '\x1f').collect();
            let &[id, what, text] = &f[..] else { continue };
            if what == "undo: done" {
                done.insert(id);
            } else if let (false, Ok(u)) = (done.contains(id), serde_json::from_str::<Undo>(text.trim())) {
                all.push(Undo { id: id.into(), ..u });
            }
        }
        Ok(all)
    }

    /// Every `branch.<name>.<key>` setting of the repository's config, by branch.
    pub async fn branch_config(&self) -> Result<HashMap<String, Vec<(String, String)>>> {
        // Exits with 1 when there is none.
        let (_, out, _) = self.try_run(&["config", "--local", "-z", "--get-regexp", r"^branch\."]).await?;
        let mut all: HashMap<String, Vec<(String, String)>> = HashMap::new();
        for entry in out.split('\0') {
            let (key, value) = entry.split_once('\n').unwrap_or((entry, "true"));
            if let Some((name, key)) = key.strip_prefix("branch.").and_then(|k| k.rsplit_once('.')) {
                all.entry(name.into()).or_default().push((key.into(), value.into()));
            }
        }
        Ok(all)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta(parent: &str) -> BranchMeta {
        BranchMeta { parent: Some(parent.into()), ..Default::default() }
    }

    #[test]
    fn put_back_leaves_what_changed_since() {
        let project = |branches: &[(&str, &str)], releases: &[&str]| Project {
            branches: branches.iter().map(|(n, up)| (n.to_string(), meta(up))).collect(),
            releases: releases.iter().map(|v| Release { version: v.to_string(), branch: format!("release/{v}"), ..Default::default() }).collect(),
            ..Default::default()
        };
        let was = project(&[("feat/a", "main"), ("feat/b", "feat/a"), ("feat/c", "feat/a"), ("feat/d", "main")], &["1.0", "2.0"]);
        // `feat/a` and release 2.0 deleted: what was built on `feat/a` goes where it went.
        let mut now = project(&[("feat/b", "main"), ("feat/c", "main"), ("feat/d", "main")], &["1.0"]);
        now.forgotten_releases.push("2.0".into());
        let s = Settings::between(&was, &now);
        assert_eq!(s.branches.keys().collect::<Vec<_>>(), ["feat/a", "feat/b", "feat/c"]);

        // Someone moved `feat/c` since.
        now.branches.insert("feat/c".into(), meta("feat/d"));
        assert!(s.put_back(&mut now, |_| false));
        let up = |p: &Project, b: &str| p.branches.get(b).and_then(|m| m.parent.clone()).unwrap_or_default();
        assert_eq!(["feat/a", "feat/b", "feat/c", "feat/d"].map(|b| up(&now, b)), ["main", "feat/a", "feat/d", "main"]);
        assert_eq!(now.releases.iter().map(|r| r.version.as_str()).collect::<Vec<_>>(), ["1.0", "2.0"]);
        assert!(now.forgotten_releases.is_empty());

        assert!(!s.put_back(&mut now, |_| false), "nothing left to put back");
    }

    #[test]
    fn only_what_the_operation_is_about() {
        let on = |release: &str| BranchMeta { release: Some(release.into()), ..Default::default() };
        let release = |v: &str| Release { version: v.into(), branch: format!("release/{v}"), ..Default::default() };
        let was = Project { branches: [("feat/a".to_string(), meta("main")), ("feat/b".into(), meta("feat/a")), ("feat/c".into(), on("1.0")), ("feat/d".into(), meta("main"))].into(), releases: vec![release("1.0")], ..Default::default() };
        // `feat/a` and release 1.0 deleted while the user filed `feat/d` elsewhere and started `feat/new`.
        let now = Project { branches: [("feat/b".to_string(), meta("main")), ("feat/c".into(), BranchMeta::default()), ("feat/d".into(), meta("dev")), ("feat/new".into(), meta("main"))].into(), ..Default::default() };
        let kept = |names: &[&str], under| {
            let s = Settings::between(&was, &now).only(&names.iter().copied().collect(), under);
            (s.branches.into_keys().collect::<Vec<_>>(), s.releases.into_keys().collect::<Vec<_>>())
        };
        assert_eq!(kept(&["feat/a", "release/1.0"], true), (vec!["feat/a".into(), "feat/b".into(), "feat/c".into()], vec!["1.0".into()]));
        assert_eq!(kept(&["feat/a"], false), (vec!["feat/a".into()], vec![]));
        assert_eq!(kept(&["main"], false), (vec![], vec![]));
    }

    #[test]
    fn stands_until_the_branch_moves() {
        let tips = |list: &[(&str, &str)]| list.iter().map(|(r, sha)| (r.to_string(), sha.to_string())).collect::<HashMap<_, _>>();
        let moved = Undo::moved(UndoKind::Rebase, "a", "1", Some("2"));
        assert!(moved.stands(&tips(&[("refs/heads/a", "2")])));
        assert!(!moved.stands(&tips(&[("refs/heads/a", "3")])));
        assert!(!moved.stands(&tips(&[])));
        assert!(!Undo::moved(UndoKind::Rebase, "a", "1", None).stands(&tips(&[("refs/heads/a", "1")])), "it stopped on the way");

        let gone = |name: &str, before: Option<&str>| UndoBranch { name: name.into(), before: before.map(Into::into), ..Default::default() };
        let deleted = Undo::new(UndoKind::Delete, vec![gone("a", Some("1")), gone("b", None)]);
        let both = [("refs/heads/a", "9"), ("refs/remotes/origin/b", "1")];
        assert!(!deleted.stands(&tips(&both)), "both are there again");
        assert!(deleted.stands(&tips(&both[..1])) && deleted.stands(&tips(&both[1..])));
    }
}
