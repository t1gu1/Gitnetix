//! Tauri shell. On desktop it hosts the engine and exposes one `rpc`
//! command plus an event stream. On iOS/Android it ships the same UI in
//! remote mode: the web layer talks to a desktop over the companion API,
//! or from anywhere through the Gitnetix relay (remote.rs).

use tauri::webview::{PermissionKind, PermissionResponse};

#[cfg(desktop)]
mod artifact;
#[cfg(target_os = "macos")]
mod banner;
#[cfg(desktop)]
mod mic;
// Built by desktop tests too, so a desktop build checks it compiles.
#[cfg(any(mobile, test))]
mod remote;

#[cfg(desktop)]
mod desktop {
    use std::sync::Arc;

    use gitnetix_core::{rpc, store::data_dir, ErrorBody, Event, Gitnetix};
    use serde_json::Value;
    use tauri::ipc::Channel;
    use tauri::{Emitter, Manager, State};

    use crate::mic::Recording;

    pub struct Engine(pub Arc<Gitnetix>);

    /// The microphone while dictating.
    #[derive(Default)]
    pub struct Mic(std::sync::Mutex<Option<Recording>>);

    /// Records the microphone for voice dictation; `on_level` gets its loudness meanwhile.
    /// A window command, not an RPC method: a paired phone must not turn on the desktop's microphone.
    #[tauri::command]
    pub async fn dictation_start(mic: State<'_, Mic>, on_level: Channel<f32>) -> Result<(), String> {
        let rec = Recording::start(move |l| {
            let _ = on_level.send(l);
        })?;
        // One left over from a reloaded page stops as it is dropped.
        *mic.0.lock().unwrap() = Some(rec);
        Ok(())
    }

    /// Stops the microphone and turns what it heard into text.
    #[tauri::command]
    pub async fn dictation_stop(engine: State<'_, Engine>, mic: State<'_, Mic>) -> Result<String, String> {
        let rec = mic.0.lock().unwrap().take().ok_or("Not dictating")?;
        let (samples, rate) = tokio::task::spawn_blocking(move || rec.finish()).await.map_err(|e| e.to_string())?;
        let k = engine.0.clone();
        let events = k.events.clone();
        let progress = move |done, total| {
            let _ = events.send(Event::DictationModel { done, total });
        };
        let audio = gitnetix_core::dictation::Audio::Mono { samples, rate };
        k.dictate(audio, progress).await.map_err(|e| e.to_string())
    }

    /// Stops the microphone and drops what it heard.
    #[tauri::command]
    pub fn dictation_cancel(mic: State<'_, Mic>) {
        mic.0.lock().unwrap().take();
    }

    /// The clipboard, opened on the first copy. Kept open: on Linux the app itself serves what it copied.
    #[derive(Default)]
    pub struct Clip(std::sync::Mutex<Option<arboard::Clipboard>>);

    impl Clip {
        fn with<T>(&self, f: impl FnOnce(&mut arboard::Clipboard) -> Result<T, arboard::Error>) -> Result<T, String> {
            let mut c = self.0.lock().unwrap();
            if c.is_none() {
                *c = Some(arboard::Clipboard::new().map_err(|e| e.to_string())?);
            }
            f(c.as_mut().unwrap()).map_err(|e| e.to_string())
        }
    }

    /// Puts a file an agent was sent, or shows, on the clipboard as the file itself, so it pastes whole (a GIF still moves) in file managers and chat apps.
    /// Window commands, not RPC methods: a paired phone must not reach the desktop's clipboard or Downloads folder.
    #[tauri::command]
    pub async fn agent_file_copy(engine: State<'_, Engine>, clip: State<'_, Clip>, id: String, path: String) -> Result<(), String> {
        let file = engine.0.agent_file_path(&id, &path).await.map_err(|e| e.to_string())?;
        clip.with(|c| c.set().file_list(&[file]))
    }

    /// Puts a picture the page shows on the clipboard as an image, from the PNG data: URL the page draws of it (WebKitGTK writes no images).
    #[tauri::command]
    pub async fn clipboard_set_image(clip: State<'_, Clip>, data: String) -> Result<(), String> {
        let img = rgba(&data)?;
        clip.with(|c| c.set_image(img))
    }

    /// Puts text on the clipboard. WebKitGTK's own write works only while a click is handled, so a copy made after the
    /// page waited (a sign-in code, dictated words) did nothing.
    #[tauri::command]
    pub async fn clipboard_set_text(clip: State<'_, Clip>, text: String) -> Result<(), String> {
        clip.with(|c| c.set_text(text))
    }

    /// The pixels of a PNG data: URL, as the clipboard takes them: RGBA, 8 bits each.
    fn rgba(data: &str) -> Result<arboard::ImageData<'static>, String> {
        use base64::Engine as _;
        let b64 = data.split_once(";base64,").ok_or("Not a data: URL")?.1;
        let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|e| e.to_string())?;
        let mut dec = png::Decoder::new(std::io::Cursor::new(bytes));
        dec.set_transformations(png::Transformations::normalize_to_color8() | png::Transformations::ALPHA);
        let mut r = dec.read_info().map_err(|e| e.to_string())?;
        let mut px = vec![0; r.output_buffer_size().ok_or("Picture too big")?];
        let info = r.next_frame(&mut px).map_err(|e| e.to_string())?;
        px.truncate(info.buffer_size());
        // With the alpha added, a grey picture comes as grey and alpha pairs.
        if info.color_type == png::ColorType::GrayscaleAlpha {
            px = px.chunks(2).flat_map(|p| [p[0], p[0], p[0], p[1]]).collect();
        }
        Ok(arboard::ImageData { width: info.width as usize, height: info.height as usize, bytes: px.into() })
    }

    #[test]
    fn png_data_urls_come_out_rgba() {
        use base64::Engine as _;
        // A 2×1 picture: grey without alpha (a canvas never writes one, a hand-made PNG can), then RGB.
        let png = |color: png::ColorType, px: &[u8]| {
            let mut out = Vec::new();
            let mut enc = png::Encoder::new(&mut out, 2, 1);
            enc.set_color(color);
            enc.set_depth(png::BitDepth::Eight);
            enc.write_header().unwrap().write_image_data(px).unwrap();
            format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(out))
        };
        let grey = rgba(&png(png::ColorType::Grayscale, &[10, 200])).unwrap();
        assert_eq!((grey.width, grey.height, &grey.bytes[..]), (2, 1, &[10, 10, 10, 255, 200, 200, 200, 255][..]));
        let rgb = rgba(&png(png::ColorType::Rgb, &[1, 2, 3, 4, 5, 6])).unwrap();
        assert_eq!(&rgb.bytes[..], &[1, 2, 3, 255, 4, 5, 6, 255]);
        assert!(rgba("not a picture").is_err());
    }

    /// Shows a file an agent was sent, or shows, in the system file manager.
    #[tauri::command]
    pub async fn agent_file_reveal(engine: State<'_, Engine>, id: String, path: String) -> Result<(), String> {
        let file = engine.0.agent_file_path(&id, &path).await.map_err(|e| e.to_string())?;
        tauri_plugin_opener::reveal_item_in_dir(file).map_err(|e| e.to_string())
    }

    /// The files on the clipboard (copied in a file manager, or with a chat image's Copy), none when it holds something else.
    /// The page asks when a paste brings it nothing: WebKitGTK hands it no copied files or images.
    #[tauri::command]
    pub async fn clipboard_files(clip: State<'_, Clip>) -> Result<Vec<std::path::PathBuf>, String> {
        clip.with(|c| Ok(c.get().file_list().unwrap_or_default()))
    }

    /// The image on the clipboard as a PNG, empty when there is none.
    #[tauri::command]
    pub async fn clipboard_image(clip: State<'_, Clip>) -> Result<tauri::ipc::Response, String> {
        let Some(img) = clip.with(|c| Ok(c.get_image().ok()))? else {
            return Ok(tauri::ipc::Response::new(Vec::new()));
        };
        let mut out = Vec::new();
        let mut enc = png::Encoder::new(&mut out, img.width as u32, img.height as u32);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut w = enc.write_header().map_err(|e| e.to_string())?;
        w.write_image_data(&img.bytes).map_err(|e| e.to_string())?;
        w.finish().map_err(|e| e.to_string())?;
        Ok(tauri::ipc::Response::new(out))
    }

    /// An image dropped or pasted on the window, by its path, for its thumbnail in a message box. Not SVG: an `<img>` needs its type to show it.
    /// Also a picture, a sound or a video an agent names outside its attachments folder (a subagent's in /tmp), to show or play in its log.
    #[tauri::command]
    pub async fn local_image(path: String) -> Result<tauri::ipc::Response, String> {
        let p = std::path::Path::new(&path);
        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();
        // Sounds and videos: the ones AudioPlayer.tsx and VideoPlayer.tsx play.
        let known = ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "wav", "mp3", "ogg", "oga", "opus", "flac", "m4a", "aac", "mp4", "m4v", "mov", "webm"];
        // The message box's upload cap (AgentLog.tsx): a bigger file is never sent.
        if !known.contains(&ext.as_str()) || p.metadata().map_err(|e| e.to_string())?.len() > 25 << 20 {
            return Err("Not an image, a sound or a video to preview".into());
        }
        std::fs::read(p).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
    }

    /// The first MiB of a file dropped or pasted on the window, and one byte more when it goes on, for its text preview in a message box.
    #[tauri::command]
    pub async fn local_head(path: String) -> Result<tauri::ipc::Response, String> {
        use std::io::Read;
        let mut out = Vec::new();
        std::fs::File::open(&path).and_then(|f| f.take((1 << 20) + 1).read_to_end(&mut out)).map_err(|e| e.to_string())?;
        Ok(tauri::ipc::Response::new(out))
    }

    /// Saves a copy of that file in the Downloads folder, numbered when its name is taken there, and returns where.
    #[tauri::command]
    pub async fn agent_file_download(app: tauri::AppHandle, engine: State<'_, Engine>, id: String, path: String) -> Result<String, String> {
        let file = engine.0.agent_file_path(&id, &path).await.map_err(|e| e.to_string())?;
        let (dir, dest) = in_downloads(&app, &file)?;
        std::fs::copy(&file, &dest).map_err(|e| format!("Could not save to {}: {e}", dir.display()))?;
        Ok(dest.display().to_string())
    }

    /// Saves a file the page holds as a data: URL (a ticket's file, a picture shown full screen) in the Downloads folder as `name`, numbered when
    /// that name is taken there, and returns where.
    #[tauri::command]
    pub async fn download_data_url(app: tauri::AppHandle, name: String, data: String) -> Result<String, String> {
        use base64::Engine as _;
        let b64 = data.split_once(";base64,").ok_or("Not a data: URL")?.1;
        let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|e| e.to_string())?;
        // Its file name only: a name from a tracker or a web page must not climb out of Downloads.
        let name = std::path::Path::new(&name).file_name().ok_or("No file name")?;
        let (dir, dest) = in_downloads(&app, std::path::Path::new(name))?;
        std::fs::write(&dest, bytes).map_err(|e| format!("Could not save to {}: {e}", dir.display()))?;
        Ok(dest.display().to_string())
    }

    /// The Downloads folder, and where a file named as `file` saves there: numbered when that name is taken.
    fn in_downloads(app: &tauri::AppHandle, file: &std::path::Path) -> Result<(std::path::PathBuf, std::path::PathBuf), String> {
        let dir = app.path().download_dir().map_err(|e| e.to_string())?;
        let stem = file.file_stem().unwrap_or_default().to_string_lossy();
        let ext = file.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
        let mut dest = dir.join(file.file_name().unwrap_or_default());
        let mut i = 0;
        while dest.exists() {
            i += 1;
            dest = dir.join(format!("{stem} ({i}){ext}"));
        }
        Ok((dir, dest))
    }

    /// Save the agent logs' latest lines and end their runs before quitting, so a resumed run keeps them and never runs twice.
    /// Then `quit-app` goes with the usage statistics still queued, two seconds at most.
    pub fn on_event(app: &tauri::AppHandle, ev: tauri::RunEvent) {
        if let tauri::RunEvent::Exit = ev {
            if let Some(e) = app.try_state::<Engine>() {
                e.0.agents.shutdown();
                tauri::async_runtime::block_on(gitnetix_core::usage::quit(&e.0));
            }
        }
    }

    #[tauri::command]
    pub async fn rpc(engine: State<'_, Engine>, method: String, params: Value) -> Result<Value, ErrorBody> {
        let k = engine.0.clone();
        rpc::call(&k, &method, params).await.map_err(|e| rpc::error_body(&k, &e))
    }

    /// The system browser fails to start with the AppImage's bundled libs, so launch it without them.
    #[tauri::command]
    pub fn open_url(url: String) -> Result<(), String> {
        // Links come from tickets and hosts; never hand other schemes (file:, custom handlers) to the OS.
        if !(url.starts_with("https://") || url.starts_with("http://")) {
            return Err(format!("Not a web link: {url}"));
        }
        #[cfg(target_os = "linux")]
        if gitnetix_core::shell::appimage_env().is_some() {
            let mut child = gitnetix_core::shell::without_appimage(&mut std::process::Command::new("xdg-open")).arg(url).spawn().map_err(|e| e.to_string())?;
            std::thread::spawn(move || child.wait());
            return Ok(());
        }
        tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string())
    }

    /// A system notification, while the window is in the background: in front, the window shows the same news itself.
    /// A window command, not an RPC method: a paired phone must not pop notifications on this computer.
    #[tauri::command]
    pub async fn notify(app: tauri::AppHandle, title: String, body: String) -> Result<(), String> {
        use tauri_plugin_notification::NotificationExt;
        if app.get_webview_window("main").is_some_and(|w| w.is_focused().unwrap_or(false)) {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        if crate::banner::show(&title, &body) {
            return Ok(());
        }
        app.notification().builder().title(title).body(body).show().map_err(|e| e.to_string())
    }

    /// A click on one of its notifications brings the window back.
    fn focus_on_click(app: &tauri::AppHandle) {
        use tauri_plugin_notification::NotificationExt;
        let handle = app.clone();
        let focus = move || {
            if let Some(w) = handle.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        };
        #[cfg(target_os = "macos")]
        crate::banner::on_click(focus.clone());
        let _ = app.notification().on_action(move |a| {
            if a.action_id() == "tap" {
                focus();
            }
        });
    }


    /// Dev builds load the UI from Vite and embed nothing, so serve the `bun run build` output instead.
    fn dev_asset(path: &str) -> Option<(Vec<u8>, String)> {
        if !cfg!(debug_assertions) {
            return None;
        }
        let dist = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist");
        let file = dist.join(in_dist(path)?);
        let file = if file.is_file() { file } else { dist.join("index.html") };
        let bytes = std::fs::read(&file).ok()?;
        let mime = tauri::utils::mime_type::MimeType::parse(&bytes, &file.to_string_lossy());
        Some((bytes, mime))
    }

    /// A URL path as a path under `dist`; none with `..`, a root or a drive letter (`C:`), which `join` would let out of it.
    fn in_dist(path: &str) -> Option<&std::path::Path> {
        let rel = std::path::Path::new(path.trim_start_matches('/'));
        rel.components().all(|c| matches!(c, std::path::Component::Normal(_))).then_some(rel)
    }

    #[test]
    fn dev_assets_stay_in_dist() {
        assert!(in_dist("/").is_some());
        assert!(in_dist("/assets/index.js").is_some());
        assert!(in_dist("/../config.json").is_none());
        assert!(in_dist("/assets/../../config.json").is_none());
        #[cfg(windows)]
        assert!(in_dist("/C:/Users/me/config.json").is_none());
    }

    /// Wayland compositors take the window icon from the installed `<app id>.desktop`, and an AppImage's own
    /// files stay inside its mount, so the title bar shows the generic Wayland logo. Install ours like
    /// AppImageLauncher would. Any failure (read-only home, odd distro layout) leaves things as they were.
    #[cfg(target_os = "linux")]
    pub fn appimage_integrate() -> Option<()> {
        let (image, appdir) = (std::env::var("APPIMAGE").ok()?, std::path::PathBuf::from(std::env::var_os("APPDIR")?));
        let data = std::env::var_os("XDG_DATA_HOME")
            .filter(|d| !d.is_empty())
            .map(std::path::PathBuf::from)
            .or_else(|| Some(std::path::PathBuf::from(std::env::var_os("HOME")?).join(".local/share")))?;
        let icon = data.join("icons/hicolor/128x128/apps/gitnetix.png");
        let png = std::fs::read(appdir.join("usr/share/icons/hicolor/128x128/apps/gitnetix.png")).ok()?;
        let entry = std::fs::read_to_string(appdir.join("usr/share/applications/Gitnetix.desktop")).ok()?;
        let entry = desktop_entry(&entry, &image, &icon.to_string_lossy());
        // Named after the Wayland app id (the binary name), which is how the compositor finds it.
        let desktop = data.join("applications/gitnetix.desktop");
        let write = |path: &std::path::Path, bytes: &[u8]| -> Option<()> {
            if std::fs::read(path).ok().as_deref() != Some(bytes) {
                std::fs::create_dir_all(path.parent()?).ok()?;
                std::fs::write(path, bytes).ok()?;
            }
            Some(())
        };
        write(&icon, &png)?;
        write(&desktop, entry.as_bytes())
    }

    /// The bundled entry with `Exec` on the AppImage and `Icon` on the installed picture.
    #[cfg(target_os = "linux")]
    fn desktop_entry(bundled: &str, image: &str, icon: &str) -> String {
        // Desktop entry quoting: double quotes, ", `, $ and \ backslash-escaped, % doubled. The file's own
        // string unescaping runs first, so each escaping backslash is written twice.
        let mut exec = String::from("\"");
        for c in image.chars() {
            match c {
                '\\' => exec.push_str(r"\\\\"),
                '"' | '`' | '$' => exec.extend(['\\', '\\', c]),
                '%' => exec.push_str("%%"),
                _ => exec.push(c),
            }
        }
        exec.push('"');
        bundled
            .lines()
            .map(|l| match l {
                _ if l.starts_with("Exec=") => format!("Exec={exec}"),
                _ if l.starts_with("TryExec=") => format!("TryExec={image}"),
                _ if l.starts_with("Icon=") => format!("Icon={icon}"),
                _ => l.to_string(),
            })
            .collect::<Vec<_>>()
            .join("\n")
            + "\n"
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn desktop_entry_points_at_the_appimage() {
        let e = desktop_entry("[Desktop Entry]\nExec=gitnetix\nIcon=gitnetix\nName=Gitnetix", r"/home/a b/G$1%\.AppImage", "/i.png");
        assert_eq!(e, "[Desktop Entry]\nExec=\"/home/a b/G\\\\$1%%\\\\\\\\.AppImage\"\nIcon=/i.png\nName=Gitnetix\n");
    }

    pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
        let k = Gitnetix::open(&data_dir())?;
        // What the MCP server starts when an agent opens the app while it is closed (app.open). Installed builds only: a
        // dev build next to them shares the settings folder, and is no app to start.
        if !cfg!(debug_assertions) {
            if let Some(exe) = std::env::var_os("APPIMAGE").map(std::path::PathBuf::from).or_else(|| std::env::current_exe().ok()) {
                let _ = std::fs::write(data_dir().join("app-path"), exe.to_string_lossy().as_bytes());
            }
        }
        let handle = app.handle().clone();
        let mut rx = k.subscribe();
        tauri::async_runtime::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(gitnetix_core::Event::Screenshot {}) => crate::artifact::save_window(&handle, data_dir().join("window.png")),
                    // An MCP agent asked for the window: to the front, then its page goes where it was asked.
                    Ok(ev @ gitnetix_core::Event::Open {}) => {
                        if let Some(w) = handle.get_webview_window("main") {
                            let _ = w.unminimize();
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                        let _ = handle.emit("gitnetix://event", ev);
                    }
                    Ok(ev) => {
                        let _ = handle.emit("gitnetix://event", ev);
                    }
                    // Some went past while the window was behind: one of them may have been a project's change.
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        let _ = handle.emit("gitnetix://event", gitnetix_core::Event::Missed {});
                    }
                    Err(_) => break,
                }
            }
        });
        // Anonymous usage statistics: `open-app` now, the rest every minute (gitnetix_core::usage).
        tauri::async_runtime::spawn(gitnetix_core::usage::run(k.clone()));
        let resume_k = k.clone();
        // The login shell's PATH first, which may hold the CLI the resumed runs use.
        tauri::async_runtime::spawn(async move {
            gitnetix_core::project_commands::login_dirs().await;
            resume_k.agents.resume_interrupted();
            // Live updates and phones from anywhere go back on the relay when on.
            gitnetix_core::live::wake(&resume_k);
        });
        let server_k = k.clone();
        let assets = app.asset_resolver();
        let ui: gitnetix_server::Ui = Arc::new(move |path| match assets.get(path.to_string()) {
            Some(a) => Some((a.bytes().to_vec(), a.mime_type().to_string())),
            None => dev_asset(path),
        });
        tauri::async_runtime::spawn(async move {
            if let Err(e) = gitnetix_server::spawn(server_k, Some(ui)).await {
                tracing::warn!("companion API not started: {e}");
            }
        });
        app.manage(Engine(k));
        // A paired phone's update (`app.update`), in release builds as the updater plugin: it installs in the background,
        // then the app restarts by itself, as nobody may be at this computer to open it again.
        #[cfg(not(debug_assertions))]
        {
            use std::sync::atomic::{AtomicBool, Ordering};
            static UPDATING: AtomicBool = AtomicBool::new(false);
            let h = app.handle().clone();
            let _ = gitnetix_core::rpc::UPDATE.set(Box::new(move |install| {
                let h = h.clone();
                Box::pin(async move {
                    use tauri_plugin_updater::UpdaterExt;
                    let Some(u) = h.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())? else { return Ok(None) };
                    let version = u.version.clone();
                    if !install {
                        return Ok(Some(version));
                    }
                    // A second ask while the first downloads would write the same app file at once.
                    if UPDATING.swap(true, Ordering::SeqCst) {
                        return Ok(Some(version));
                    }
                    gitnetix_core::log::info(format!("Will update to Gitnetix {version}, asked from a phone, then restart"));
                    tauri::async_runtime::spawn(async move {
                        match u.download_and_install(|_, _| {}, || {}).await {
                            Ok(()) => h.request_restart(),
                            Err(e) => {
                                UPDATING.store(false, Ordering::SeqCst);
                                gitnetix_core::log::error(format!("Could not update to Gitnetix {}: {e}", u.version));
                            }
                        }
                    });
                    Ok(Some(version))
                })
            }));
        }
        focus_on_click(app.handle());
        // Dev builds show which branch of the source tree they were started from.
        #[cfg(debug_assertions)]
        if let Some(win) = app.get_webview_window("main") {
            let branch = std::process::Command::new("git")
                .args(["rev-parse", "--abbrev-ref", "HEAD"])
                .current_dir(env!("CARGO_MANIFEST_DIR"))
                .output()
                .ok()
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .filter(|b| !b.is_empty())
                .unwrap_or_else(|| "unknown".into());
            // GITNETIX_TITLE: which of several instances this is (scripts/two-apps.mjs).
            let label = std::env::var("GITNETIX_TITLE").map(|t| format!(" | {t}")).unwrap_or_default();
            let _ = win.set_title(&format!("{} | dev - {branch}{label}", win.title().unwrap_or_default()));
        }
        Ok(())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Lets the page's player read an agent's video from disk (src/api/agentFile.ts, diskUrl). Before any thread starts: WebKit's processes inherit it.
    #[cfg(target_os = "linux")]
    std::env::set_var("WEBKIT_GST_ALLOWED_URI_PROTOCOLS", "splitfile");
    // Before anything async: Tauri runs its tasks there, kept until the app quits. The phone app keeps Tauri's own.
    #[cfg(desktop)]
    let rt = gitnetix_core::runtime().expect("async runtime");
    #[cfg(desktop)]
    tauri::async_runtime::set(rt.handle().clone());
    // Before the window opens: the compositor reads the desktop file when the window first shows.
    #[cfg(target_os = "linux")]
    desktop::appimage_integrate();
    let _ = tracing_subscriber::fmt().with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "info".into())).try_init();
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // The mobile app's voice dictation records in the page, and webviews refuse the microphone unless the app allows it.
        // Allowed for the main window only: it shows Gitnetix's own UI, links open in the browser. The claude.ai artifact window shows a web page.
        .on_permission_request(|w, kind| match kind {
            PermissionKind::Microphone if w.label() == "main" => PermissionResponse::Allow,
            _ => PermissionResponse::Default,
        });
    // WebKitGTK 2.50, the AppImage's, aborts the app when a page goes full screen, a video's button included. Off, the
    // button goes; VideoPlayer brings its own.
    #[cfg(target_os = "linux")]
    let builder = builder.on_page_load(|w, _| {
        let _ = w.with_webview(|w| {
            use webkit2gtk::{SettingsExt, WebViewExt};
            if let Some(s) = w.inner().settings() {
                s.set_enable_fullscreen(false);
            }
        });
    });

    // Release builds only: a debug build (scripts/two-apps.mjs builds one with its UI inside) must never offer to replace
    // itself with a release. Its update check then fails, which the prompt ignores.
    #[cfg(all(desktop, not(debug_assertions)))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_process::init())
        // Agents that wait for you or finish while the window is behind say so (`desktop::notify`).
        .plugin(tauri_plugin_notification::init())
        .manage(desktop::Mic::default())
        .manage(desktop::Clip::default())
        .setup(desktop::setup)
        .invoke_handler(tauri::generate_handler![desktop::rpc, desktop::open_url, desktop::notify, desktop::dictation_start, desktop::dictation_stop, desktop::dictation_cancel, desktop::agent_file_copy, desktop::agent_file_download, desktop::agent_file_reveal, desktop::clipboard_set_image, desktop::clipboard_set_text, desktop::download_data_url, desktop::clipboard_files, desktop::clipboard_image, desktop::local_image, desktop::local_head, artifact::artifact_open, artifact::artifact_capture]);

    // The pairing screen scans the desktop's QR code with the phone camera.
    #[cfg(mobile)]
    let builder = builder
        .plugin(tauri_plugin_barcode_scanner::init())
        .setup(remote::setup)
        .invoke_handler(tauri::generate_handler![remote::relay_pair, remote::relay_sign_in_poll, remote::relay_rpc, remote::relay_forget, remote::relay_list, remote::relay_switch]);

    let app = builder.build(tauri::generate_context!()).expect("error while running Gitnetix");
    #[cfg(desktop)]
    app.run(desktop::on_event);
    #[cfg(not(desktop))]
    app.run(|_, _| {});
}
