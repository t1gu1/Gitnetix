//! Interactive terminals, numbered per checkout: the main checkout (shared by
//! every branch on it) and each worktree. Each runs the user's login shell
//! in a pseudo-terminal; the UI renders it with a terminal emulator. In
//! memory only; a worktree's terminal goes with it.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use base64::Engine as _;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tokio::sync::broadcast;

use crate::error::{Error, Result};
use crate::msg;
use crate::events::Event;

/// What a UI needs to show a terminal: its recent output, then `shellData` events past `end`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// Canonical checkout path, the terminal's key.
    pub cwd: String,
    /// Recent output, base64 (raw bytes: a chunk may split a UTF-8 character).
    pub data: String,
    /// Bytes output since the terminal was first opened; `data` ends there.
    pub end: u64,
}

struct Live {
    /// Which shell this is: a closed one's reader must leave a terminal reopened under the same number alone.
    run: u64,
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    /// The shell's process: on Windows, what it started dies with it ([`Shells::remove`]).
    #[cfg(windows)]
    pid: Option<u32>,
}

#[derive(Default)]
struct Term {
    backlog: Vec<u8>,
    end: u64,
    /// None once the shell exited; opening it again starts a new one.
    live: Option<Live>,
}

#[derive(Clone)]
pub struct Shells {
    /// By canonical checkout path and terminal number.
    terms: Arc<Mutex<HashMap<(String, u32), Term>>>,
    events: broadcast::Sender<Event>,
}

/// Output kept for a UI that opens the terminal later.
const BACKLOG: usize = 512 * 1024;

static RUNS: AtomicU64 = AtomicU64::new(0);

/// The same folder reached through a symlink or a trailing slash is one terminal. Also the shell's working folder:
/// on Windows it is `C:\…`, as cmd.exe starts in C:\Windows when given `\\?\C:\…`.
pub fn key(path: &str) -> String {
    dunce::canonicalize(path).map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|_| path.to_string())
}

/// AppImage's AppRun points LD_LIBRARY_PATH, GTK and GIO at bundled libs. Programs started
/// for the user (browser, terminal shell) inherit them and break, so give them the host's
/// environment back: each key is removed (None) or set (Some). None outside an AppImage.
pub fn appimage_env() -> Option<Vec<(&'static str, Option<std::ffi::OsString>)>> {
    let appdir = std::env::var_os("APPDIR").filter(|_| std::env::var_os("APPIMAGE").is_some())?;
    let mut env: Vec<_> = [
        "APPDIR", "APPIMAGE", "ARGV0", "OWD", "LD_LIBRARY_PATH", "GTK_DATA_PREFIX", "GTK_THEME", "GSETTINGS_SCHEMA_DIR", "GI_TYPELIB_PATH", "GIO_MODULE_DIR", "GTK_EXE_PREFIX", "GTK_PATH", "GTK_IM_MODULE_FILE", "GDK_PIXBUF_MODULE_FILE", "PYTHONHOME", "PYTHONPATH", "PERLLIB", "QT_PLUGIN_PATH", "GST_PLUGIN_SYSTEM_PATH", "GST_PLUGIN_SYSTEM_PATH_1_0",
        // Set by the bundled GStreamer's hook: the host's GStreamer would load the AppImage's old scanner and plugins.
        "GST_PLUGIN_PATH_1_0", "GST_PLUGIN_SCANNER_1_0", "GST_PTP_HELPER_1_0", "GST_REGISTRY_REUSE_PLUGIN_SCANNER",
    ]
    .into_iter()
    .map(|k| (k, None))
    .collect();
    // Keep the user's own entries, drop the ones pointing inside the AppImage.
    for k in ["PATH", "XDG_DATA_DIRS"] {
        if let Some(v) = std::env::var_os(k) {
            let kept: Vec<_> = std::env::split_paths(&v).filter(|p| !p.starts_with(&appdir)).collect();
            env.push((k, Some(std::env::join_paths(kept).unwrap_or_default())));
        }
    }
    Some(env)
}

/// [`appimage_env`] applied to a process about to start (tokio's through `as_std_mut`).
/// On Windows it also starts without a console window.
pub fn without_appimage(cmd: &mut std::process::Command) -> &mut std::process::Command {
    // A GUI app's console child (git.exe…) otherwise opens a console window per run.
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(cmd, 0x0800_0000); // CREATE_NO_WINDOW
    for (k, v) in appimage_env().into_iter().flatten() {
        match v {
            Some(v) => cmd.env(k, v),
            None => cmd.env_remove(k),
        };
    }
    cmd
}

/// Gives the command after it a systemd unit of its own, then becomes that command: same pid, input, output and exit code.
/// The description replaces the command line, prompt included, that systemd would write to the journal.
const SCOPE: [&str; 9] = ["systemd-run", "--user", "--scope", "--quiet", "--collect", "--expand-environment=no", "--description=Gitnetix command", "--property=OOMPolicy=continue", "--"];

/// The most memory an agent and all it starts may hold, in shares of this computer's RAM. Past it the kernel kills the
/// biggest of them, and the agent reads "exit 137" instead of the whole desktop running out.
pub const AGENT_MEMORY: [&str; 2] = ["--property=MemoryMax=75%", "--property=MemorySwapMax=25%"];

/// [`SCOPE`] where it works, else nothing.
/// shortcut: systemd before 254 lacks `--expand-environment`, so commands stay in the app's unit there; drop that flag for
/// those versions if their users report the app closing.
fn scope() -> &'static [&'static str] {
    static WORKS: OnceLock<bool> = OnceLock::new();
    let works = *WORKS.get_or_init(|| {
        let mut cmd = std::process::Command::new(SCOPE[0]);
        cmd.args(&SCOPE[1..]).arg("true").stdin(std::process::Stdio::null());
        cfg!(target_os = "linux") && without_appimage(&mut cmd).output().is_ok_and(|o| o.status.success())
    });
    if works { &SCOPE } else { &[] }
}

/// `program` in a systemd unit of its own on Linux, with `limits` on it. The desktop runs Gitnetix as one unit, and systemd
/// stops a whole unit when the kernel kills one of its processes for lack of memory: a runaway script of one agent closed
/// the app and every other agent.
pub fn own_unit(program: impl AsRef<std::ffi::OsStr>, limits: &[&str]) -> std::process::Command {
    let Some((run, args)) = scope().split_first() else { return std::process::Command::new(program) };
    let mut cmd = std::process::Command::new(run);
    cmd.args(limits).args(args).arg(program);
    cmd
}

/// Runs `cmd`, and all it starts (an agent's builds and tests), below the app's CPU priority: a build on every core
/// otherwise stretches each UI frame about 4 times.
pub fn below_app(cmd: &mut std::process::Command) -> &mut std::process::Command {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: nice() is a single syscall, allowed between fork and exec. It adds to the app's own niceness.
        unsafe {
            cmd.pre_exec(|| {
                libc::nice(10);
                Ok(())
            });
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // BELOW_NORMAL_PRIORITY_CLASS: processes the agent starts inherit it. creation_flags replaces earlier
        // flags, so CREATE_NO_WINDOW from without_appimage is set again, or each agent opens a console window.
        cmd.creation_flags(0x0800_0000 | 0x0000_4000);
    }
    cmd
}

/// Puts the login shell's PATH ([`crate::project_commands::login_dirs_now`]) ahead of the one `cmd` gets. A desktop app's
/// lacks what the user's profile adds, so an agent's hooks and commands (`graphify`, `cargo`, `node`…) are not found, and
/// Copilot CLI denies every tool call whose hook fails to run. Call it after [`without_appimage`], which may set that PATH.
pub fn with_login_path(cmd: &mut std::process::Command) -> &mut std::process::Command {
    let own = cmd.get_envs().find(|(k, _)| *k == "PATH").map_or_else(|| std::env::var_os("PATH"), |(_, v)| v.map(std::ffi::OsStr::to_os_string));
    if let Some(path) = login_first(crate::project_commands::login_dirs_now(), own) {
        cmd.env("PATH", path);
    }
    cmd
}

/// `login`'s dirs, then those of `own` it lacks. None until the login shell's PATH is read.
fn login_first(login: &[std::path::PathBuf], own: Option<std::ffi::OsString>) -> Option<std::ffi::OsString> {
    if login.is_empty() {
        return None;
    }
    let mut dirs = login.to_vec();
    for d in own.iter().flat_map(std::env::split_paths) {
        if !dirs.contains(&d) {
            dirs.push(d);
        }
    }
    std::env::join_paths(dirs).ok()
}

fn b64(b: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(b)
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows: rows.max(2), cols: cols.max(2), pixel_width: 0, pixel_height: 0 }
}

impl Shells {
    pub fn new(events: broadcast::Sender<Event>) -> Self {
        Shells { terms: Arc::default(), events }
    }

    /// Terminal `tab` of `path`, starting its shell if none runs.
    pub fn open(&self, path: &str, tab: u32, cols: u16, rows: u16) -> Result<Snapshot> {
        let cwd = key(path);
        let mut g = self.terms.lock().unwrap();
        let t = g.entry((cwd.clone(), tab)).or_default();
        match &t.live {
            Some(l) => {
                let _ = l.master.resize(size(cols, rows));
            }
            None => t.live = Some(self.spawn(&cwd, tab, cols, rows)?),
        }
        Ok(Snapshot { cwd, data: b64(&t.backlog), end: t.end })
    }

    fn spawn(&self, cwd: &str, tab: u32, cols: u16, rows: u16) -> Result<Live> {
        let pair = native_pty_system().openpty(size(cols, rows))?;
        // The user's login shell: a desktop app's PATH lacks what their profile adds.
        let mut cmd = CommandBuilder::new_default_prog();
        // An inherited $SHELL goes stale after `chsh` until re-login; without it the passwd entry decides.
        cmd.env_remove("SHELL");
        // Its own unit, as in `own_unit`. Only for shells known to take `-l`: the unit's command can't be named `-zsh`.
        let shell = cmd.get_shell();
        if !scope().is_empty() && ["bash", "zsh", "fish", "sh", "dash", "ksh"].iter().any(|s| shell.ends_with(&format!("/{s}"))) {
            cmd.get_argv_mut().extend(scope().iter().copied().chain([shell.as_str(), "-l"]).map(Into::into));
        }
        for (k, v) in appimage_env().into_iter().flatten() {
            match v {
                Some(v) => cmd.env(k, v),
                None => cmd.env_remove(k),
            }
        }
        cmd.cwd(cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "Gitnetix");
        // Apps started from the Dock get no locale, and shells then mangle non-ASCII input.
        if std::env::var_os("LANG").is_none() {
            cmd.env("LANG", "en_US.UTF-8");
        }
        let mut child = pair.slave.spawn_command(cmd)?;
        drop(pair.slave);
        let killer = child.clone_killer();
        #[cfg(windows)]
        let pid = child.process_id();
        let writer = Arc::new(Mutex::new(pair.master.take_writer()?));
        let mut reader = pair.master.try_clone_reader()?;

        let me = self.clone();
        let k = (cwd.to_string(), tab);
        let run = RUNS.fetch_add(1, Ordering::Relaxed);
        let ours = move |t: &Term| t.live.as_ref().is_some_and(|l| l.run == run);
        std::thread::spawn(move || {
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                let n = match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                let mut g = me.terms.lock().unwrap();
                let Some(t) = g.get_mut(&k).filter(|t| ours(t)) else { break };
                t.backlog.extend_from_slice(&buf[..n]);
                if t.backlog.len() > BACKLOG {
                    let drop = t.backlog.len() - BACKLOG;
                    t.backlog.drain(..drop);
                }
                t.end += n as u64;
                // Sent under the lock, so a snapshot and the events after it never overlap or leave a gap.
                let _ = me.events.send(Event::ShellData { cwd: k.0.clone(), tab, data: b64(&buf[..n]), end: t.end });
            }
            let _ = child.wait();
            // Closed: `remove` already told the UI.
            let mut g = me.terms.lock().unwrap();
            let Some(t) = g.get_mut(&k).filter(|t| ours(t)) else { return };
            t.live = None;
            let _ = me.events.send(Event::ShellExit { cwd: k.0, tab });
        });
        Ok(Live {
            run,
            master: pair.master,
            writer,
            killer,
            #[cfg(windows)]
            pid,
        })
    }

    /// Types `data` (keystrokes, a paste) into terminal `tab` of `path`.
    pub async fn write(&self, path: &str, tab: u32, data: &str) -> Result<()> {
        let w = {
            let g = self.terms.lock().unwrap();
            g.get(&(key(path), tab)).and_then(|t| t.live.as_ref()).map(|l| l.writer.clone()).ok_or_else(|| Error::NotFound(msg!("No shell runs in this checkout")))?
        };
        let data = data.as_bytes().to_vec();
        // A shell that does not read blocks a big paste; that must not stall the engine.
        tokio::task::spawn_blocking(move || w.lock().unwrap().write_all(&data)).await.map_err(|e| Error::Other(e.to_string()))??;
        Ok(())
    }

    pub fn resize(&self, path: &str, tab: u32, cols: u16, rows: u16) -> Result<()> {
        if let Some(l) = self.terms.lock().unwrap().get(&(key(path), tab)).and_then(|t| t.live.as_ref()) {
            l.master.resize(size(cols, rows))?;
        }
        Ok(())
    }

    /// Ends the shell and forgets terminal `tab` of `path`; every one of them when None (its worktree is going away).
    pub fn remove(&self, path: &str, tab: Option<u32>) {
        let cwd = key(path);
        let gone: Vec<_> = {
            let mut g = self.terms.lock().unwrap();
            let keys: Vec<_> = g.keys().filter(|(c, t)| *c == cwd && tab.is_none_or(|n| n == *t)).cloned().collect();
            keys.into_iter().filter_map(|k| g.remove(&k).map(|t| (k.1, t))).collect()
        };
        for (tab, t) in gone {
            if let Some(mut l) = t.live {
                // Windows kills the shell alone: a dev server or watcher it started would keep files open in the
                // folder, and deleting the worktree then fails with "Permission denied".
                #[cfg(windows)]
                if let Some(pid) = l.pid {
                    let mut kill = std::process::Command::new("taskkill");
                    let _ = without_appimage(&mut kill).args(["/T", "/F", "/PID", &pid.to_string()]).status();
                }
                let _ = l.killer.kill();
            }
            let _ = self.events.send(Event::ShellExit { cwd: cwd.clone(), tab });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn below_app_lowers_the_priority_by_ten() {
        let nice = |cmd: &mut std::process::Command| -> i32 {
            let out = cmd.args(["-c", "ps -o nice= -p $$"]).output().unwrap();
            String::from_utf8(out.stdout).unwrap().trim().parse().unwrap()
        };
        let ours = nice(&mut std::process::Command::new("sh"));
        assert_eq!(nice(below_app(&mut std::process::Command::new("sh"))), (ours + 10).min(19));
    }

    /// `tail` keeps the whole input, one endless line: 300 MB under a 64 MB cap.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_command_out_of_memory_dies_without_what_started_it() {
        // No systemd session here (a container, some CI): commands start as before.
        if scope().is_empty() {
            return;
        }
        let out = own_unit("sh", &["--property=MemoryMax=64M", "--property=MemorySwapMax=0"])
            .args(["-c", "head -c 300M /dev/zero | tail >/dev/null; echo \"$? $1\"; exit 7", "sh", "${HOME} $$"])
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout), "137 ${HOME} $$\n", "tail is killed, its shell goes on, and `$` in a prompt stays as typed");
        assert_eq!(out.status.code(), Some(7));
    }

    #[test]
    fn the_login_path_comes_first_without_repeats() {
        let login = ["/home/u/.local/bin", "/usr/bin"].map(std::path::PathBuf::from);
        let own = std::env::join_paths(["/usr/bin", "/bin"]).unwrap();
        let path = login_first(&login, Some(own.clone())).unwrap();
        assert_eq!(std::env::split_paths(&path).collect::<Vec<_>>(), ["/home/u/.local/bin", "/usr/bin", "/bin"].map(std::path::PathBuf::from));
        assert_eq!(login_first(&[], Some(own)), None, "before the login shell's PATH is read the child keeps the app's");
    }

    fn decode(s: &str) -> Vec<u8> {
        base64::engine::general_purpose::STANDARD.decode(s).unwrap()
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn runs_a_shell_in_the_checkout_and_forgets_it_on_remove() {
        let (tx, mut rx) = broadcast::channel(1024);
        let sh = Shells::new(tx);
        let path = std::env::temp_dir().to_string_lossy().to_string();
        let first = sh.open(&path, 0, 80, 24).unwrap();
        // A second terminal of the same checkout: its own shell, closed alone.
        sh.open(&path, 1, 80, 24).unwrap();
        sh.remove(&path, Some(1));
        assert!(sh.write(&path, 1, "x").await.is_err());
        // Opened again under its number, the closed shell's end leaves the new one running.
        sh.open(&path, 1, 80, 24).unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        sh.write(&path, 1, "").await.unwrap();
        sh.remove(&path, Some(1));
        // Any login shell (fish has no `$((…))`); the echoed input reads gnx-4''2, the output gnx-42.
        sh.write(&path, 0, "echo gnx-4''2; exit\n").await.unwrap();
        let mut out = decode(&first.data);
        let mut end = first.end;
        loop {
            match tokio::time::timeout(std::time::Duration::from_secs(10), rx.recv()).await.expect("shell output").unwrap() {
                Event::ShellData { data, end: e, tab: 0, .. } => {
                    let d = decode(&data);
                    // Answer the device-attributes query as the UI's emulator does; fish waits for it.
                    if String::from_utf8_lossy(&d).contains("\x1b[0c") {
                        sh.write(&path, 0, "\x1b[?62c").await.unwrap();
                    }
                    assert_eq!(e - d.len() as u64, end, "no gap between snapshot and events");
                    end = e;
                    out.extend(d);
                }
                Event::ShellExit { tab: 0, .. } => break,
                _ => {}
            }
        }
        assert!(String::from_utf8_lossy(&out).contains("gnx-42"));
        assert_eq!(sh.open(&path, 0, 80, 24).unwrap().end, end, "reopening keeps the output and starts a new shell");
        sh.remove(&path, None);
        assert!(sh.write(&path, 0, "x").await.is_err());
    }

    /// cmd.exe refuses a `\\?\C:\…` folder ("UNC paths are not supported") and starts in C:\Windows instead.
    #[cfg(windows)]
    #[tokio::test]
    async fn the_windows_shell_starts_in_the_checkout() {
        let dir = std::env::temp_dir().join("gnx-shell-cwd");
        std::fs::create_dir_all(&dir).unwrap();
        // As `git worktree list` names a worktree: C:/Users/…
        let path = dir.to_string_lossy().replace('\\', "/");
        let want = std::fs::canonicalize(&dir).unwrap().to_string_lossy().trim_start_matches(r"\\?\").to_string();
        let (tx, mut rx) = broadcast::channel(1024);
        let sh = Shells::new(tx);
        let first = sh.open(&path, 0, 200, 24).unwrap();
        let mut out = String::from_utf8_lossy(&decode(&first.data)).to_string();
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
        // cmd.exe's prompt names its folder.
        while !out.contains(&format!("{want}>")) {
            match tokio::time::timeout_at(deadline, rx.recv()).await {
                Ok(Ok(Event::ShellData { data, .. })) => {
                    let d = String::from_utf8_lossy(&decode(&data)).to_string();
                    // ConPTY waits for the cursor position, which the UI's emulator reports.
                    if d.contains("\x1b[6n") {
                        sh.write(&path, 0, "\x1b[1;1R").await.unwrap();
                    }
                    out.push_str(&d);
                }
                Ok(_) => {}
                Err(_) => panic!("no prompt in {want}: {out:?}"),
            }
        }
        sh.remove(&path, None);
    }
}
