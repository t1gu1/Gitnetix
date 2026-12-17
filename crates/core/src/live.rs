//! Live updates: this computer stays on the Gitnetix relay, and webhooks for its projects on GitHub, GitLab, Bitbucket and
//! Gitea reach it there, so pull requests, checks and pushes show without waiting for the next poll. The server only
//! passes on "hook X fired event Y": Gitnetix reads what changed itself, with its own sign-in to the host. Paired phones reach this computer on the same
//! socket (phone.rs), since the server allows one per device.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{broadcast, Notify};
use tokio_tungstenite::tungstenite::{self, client::IntoClientRequest, Message};

use crate::error::{Error, Result};
use crate::msg;
use crate::events::Event;
use crate::providers::github::GitHub;
use crate::providers::{PrHost, RepoRef};
use crate::{account, secrets, Gitnetix};

/// Keychain item: this computer as a host of the account, `{id, token}`. The token opens the relay and nothing else.
/// The computer's, not a profile's: its phones paired with this id.
const DEVICE: &str = "gitnetix.device";

/// GitHub events that change what Gitnetix shows: pull requests, their reviews and comments, checks, pushes.
const EVENTS: &[&str] = &["pull_request", "pull_request_review", "pull_request_review_comment", "issue_comment", "check_run", "check_suite", "status", "workflow_run", "push"];

/// A project's webhook: the server's (`id`), and the host's on `repo` (owner/repo, the owner with any GitLab
/// subgroups). Or why it has none.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Hook {
    pub id: String,
    /// GitHub's id for it.
    pub github: u64,
    /// On another host: gitlab, bitbucket or gitea (see [`PrHost::provider`]), and that host's id for it.
    pub kind: String,
    pub host_id: String,
    pub repo: String,
    pub error: Option<String>,
}

/// What the relay task works from: it lives past the call that started it, so it can't hold the store.
struct Live {
    /// Live updates or phones want the socket.
    on: bool,
    connected: bool,
    /// Server hook id → project id.
    hooks: BTreeMap<String, String>,
}

static LIVE: Mutex<Live> = Mutex::new(Live { on: false, connected: false, hooks: BTreeMap::new() });
static RUNNING: AtomicBool = AtomicBool::new(false);
/// Wakes the relay task when the socket is no longer wanted, instead of at the next message.
static WAKE: Notify = Notify::const_new();
/// How a relay handshake answered 502, 503 or 504 starts: its server is down behind its proxy, as while a deploy restarts it.
const UNAVAILABLE: &str = "the relay is unavailable";
/// A deploy restarts the server within seconds: the relay unavailable for longer is an error in the log.
const RESTART: Duration = Duration::from_secs(60);

/// This computer as a host of the account: its device id and the token that opens the relay. An error when the keychain
/// can't answer, which isn't the same as no host.
fn read_host() -> Result<Option<(String, String)>> {
    let key = account::item(DEVICE);
    // Each profile kept its own before it was the computer's: the one in use hands it over.
    let _ = secrets::adopt_from_profiles(&key);
    let Some(s) = secrets::get(&key)? else { return Ok(None) };
    let v: Value = serde_json::from_str(&s).unwrap_or_default();
    Ok(v["id"].as_str().zip(v["token"].as_str()).map(|(id, token)| (id.into(), token.into())))
}

pub(crate) fn stored_host() -> Option<(String, String)> {
    read_host().ok().flatten()
}

/// This computer as a host of the account, made once.
pub(crate) async fn host() -> Result<String> {
    // A keychain that can't answer stops here: a second device would replace the one the phones paired with.
    if let Some((id, _)) = read_host()? {
        return Ok(id);
    }
    let body = json!({ "name": account::computer_name(), "platform": std::env::consts::OS, "publicKey": account::install()?.public() });
    let v = account::api(Method::POST, "/v1/devices/hosts", Some(body)).await?;
    let (Some(id), Some(token)) = (v["device"]["id"].as_str(), v["token"].as_str()) else { return Err(Error::Http("The Gitnetix server made no device".into())) };
    secrets::set(&account::item(DEVICE), &json!({ "id": id, "token": token }).to_string())?;
    Ok(id.into())
}

/// One project's webhook: the server makes the URL, the project's Git host gets it. On a refusal, the reason, and nothing
/// left behind.
async fn add(k: &Gitnetix, host: &str, project: &str) -> Hook {
    let failed = |e: Error| Hook { error: Some(e.to_string()), ..Default::default() };
    let on = match k.pr_host(project).await {
        Ok(PrHost::Azure(_)) => return failed(Error::Other("Live updates work with GitHub, GitLab, Bitbucket and Gitea, not Azure DevOps yet".into())),
        Ok(on) => on,
        Err(e) => return failed(e),
    };
    let made = match account::api(Method::POST, &format!("/v1/devices/{host}/webhooks"), None).await {
        Ok(v) => v,
        Err(e) => return failed(e),
    };
    let (id, url) = (made["id"].as_str().unwrap_or_default().to_string(), made["url"].as_str().unwrap_or_default());
    let res = match &on {
        PrHost::GitHub(gh) => gh.create_hook(url, EVENTS).await.map(|github| Hook { github, ..Default::default() }),
        other => other.create_hook(url).await.map(|host_id| Hook { kind: other.provider().into(), host_id, ..Default::default() }),
    };
    match res {
        Ok(h) => {
            let r = on.repo();
            Hook { id, repo: format!("{}/{}", r.owner, r.repo), ..h }
        }
        Err(e) => {
            let _ = account::api(Method::DELETE, &format!("/v1/devices/{host}/webhooks/{id}"), None).await;
            failed(refused(on.provider(), e))
        }
    }
}

/// Why a host refused a webhook, in words: hosts answer 404 rather than say the repository exists but isn't the user's
/// to change.
fn refused(kind: &str, e: Error) -> Error {
    let text = e.to_string();
    if kind == "bitbucket" && text.contains("scope") {
        return Error::Other("Your Bitbucket sign-in doesn't allow webhooks. Sign in to Bitbucket again in the menu, under Git providers".into());
    }
    if !text.contains(" 404") && !text.contains(" 403") {
        return e;
    }
    Error::Other(match kind {
        "gitlab" => "Needs the Maintainer role on the GitLab project".into(),
        "bitbucket" => "Needs admin rights on the Bitbucket repository".into(),
        "gitea" => "Needs admin rights on the Gitea repository".into(),
        _ => "Needs admin rights on the GitHub repository".into(),
    })
}

/// Deletes a webhook on its host and on the server; one already gone is fine.
async fn remove(k: &Gitnetix, host: &str, h: &Hook) {
    if let (true, Some((owner, repo))) = (h.github != 0, h.repo.split_once('/')) {
        let api = k.store.read(|c| c.integrations.github_api.clone()).filter(|s| !s.is_empty());
        if let Ok(token) = crate::providers::github_auth::token(None).await {
            let _ = GitHub::new(RepoRef { owner: owner.into(), repo: repo.into(), ..Default::default() }, token, api).delete_hook(h.github).await;
        }
    } else if let (false, Some((owner, repo))) = (h.host_id.is_empty(), h.repo.rsplit_once('/')) {
        let i = k.store.read(|c| c.integrations.clone());
        if let Ok(on) = crate::providers::connect(&h.kind, RepoRef { owner: owner.into(), repo: repo.into(), ..Default::default() }, &i).await {
            let _ = on.delete_hook(&h.host_id).await;
        }
    }
    if !h.id.is_empty() {
        let _ = account::api(Method::DELETE, &format!("/v1/devices/{host}/webhooks/{}", h.id), None).await;
    }
}

/// A webhook for each project that has none yet, none for projects removed since, and the relay task told which is which.
async fn reconcile(k: &Gitnetix, host: &str) -> Result<()> {
    let projects = k.store.read(|c| c.projects.clone());
    let before = k.store.read(|c| c.account.hooks.clone());
    let mut hooks = before.clone();
    for p in &projects {
        if !hooks.contains_key(&p.id) {
            hooks.insert(p.id.clone(), add(k, host, &p.id).await);
        }
    }
    for (project, h) in &before {
        if !projects.iter().any(|p| p.id == *project) {
            remove(k, host, h).await;
            hooks.remove(project);
        }
    }
    if hooks != before {
        k.store.write(|c| {
            c.account.hooks = hooks.clone();
            Ok(())
        })?;
    }
    LIVE.lock().unwrap().hooks = hooks.iter().filter(|(_, h)| !h.id.is_empty()).map(|(project, h)| (h.id.clone(), project.clone())).collect();
    Ok(())
}

/// Turns live updates on (webhooks on GitHub, this computer on the relay) or off (both gone), for every profile: the one
/// in use gets its webhooks now, each other one at its first sync once in use.
pub async fn set(k: &Gitnetix, on: bool) -> Result<Value> {
    if on {
        let host = host().await?;
        k.store.set_relay(|r| r.live = true)?;
        reconcile(k, &host).await?;
        start(k);
    } else {
        // Never made a device just to turn off.
        stop(k, &stored_host().map(|(id, _)| id).unwrap_or_default()).await?;
    }
    Ok(status(k))
}

/// The relay socket up while live updates or phones need it, down otherwise.
pub fn wake(k: &Gitnetix) {
    if k.store.phones() || k.store.live() {
        start(k);
    } else {
        LIVE.lock().unwrap().on = false;
        WAKE.notify_one();
    }
}

pub(crate) fn is_connected() -> bool {
    LIVE.lock().unwrap().connected
}

/// Every profile's webhooks: Live updates is one switch for all of them.
fn every_hook(k: &Gitnetix) -> Vec<Hook> {
    let active = k.store.active();
    let mut hooks: Vec<Hook> = k.store.read(|c| c.account.hooks.values().cloned().collect());
    for p in k.store.profiles().list.iter().filter(|p| p.id != active) {
        if let Ok(c) = k.store.profile_config(&p.id) {
            hooks.extend(c.account.hooks.into_values());
        }
    }
    hooks
}

/// Live updates off for every profile: each one's webhooks go. The hosts delete them with the sign-ins of the profile in
/// use, so one on a repository only another profile reaches stays there, its server side gone.
async fn stop(k: &Gitnetix, host: &str) -> Result<()> {
    for h in every_hook(k) {
        remove(k, host, &h).await;
    }
    k.store.set_relay(|r| r.live = false)?;
    k.store.write(|c| {
        c.account.hooks.clear();
        Ok(())
    })?;
    k.store.update_others(|c| !std::mem::take(&mut c.account.hooks).is_empty())?;
    wake(k);
    Ok(())
}

/// At sign-out, while the session still opens the server: every profile's webhooks gone from GitHub, this computer
/// gone from the account (the server drops its webhooks and phones with it), and the relay task stopped.
pub async fn forget(k: &Gitnetix) {
    if let Some((host, _)) = stored_host() {
        for h in &every_hook(k) {
            remove(k, &host, h).await;
        }
        let _ = account::api(Method::DELETE, &format!("/v1/devices/{host}"), None).await;
        let _ = secrets::delete(&account::item(DEVICE));
    }
    crate::phone::forget();
    let _ = k.store.set_relay(|r| (r.phones, r.live) = (false, false));
    // shortcut: an open relay socket lasts until the server's sweep drops the deleted device (30 s at most), so a sign-in
    // within that time waits for it; end the session here if that wait ever shows.
    let mut l = LIVE.lock().unwrap();
    l.on = false;
    l.hooks.clear();
    drop(l);
    WAKE.notify_one();
}

/// With each account sync: the relay socket up, and the webhooks of the profile in use in step with its project list.
pub async fn ensure(k: &Gitnetix) -> Result<()> {
    if k.store.live() {
        reconcile(k, &host().await?).await?;
    }
    wake(k);
    Ok(())
}

/// Whether the account no longer lists this computer. Only its list says so: no answer (offline, signed out, a
/// server that isn't the account's) keeps the device and the phones' pairings.
async fn removed() -> bool {
    let Some((id, _)) = stored_host() else { return false };
    account::api(Method::GET, "/v1/devices", None).await.is_ok_and(|v| !lists(&v, &id))
}

/// Whether the account's device list has `id`. Anything but a list counts as having it.
fn lists(devices: &Value, id: &str) -> bool {
    devices.as_array().is_none_or(|l| l.iter().any(|d| d["id"] == id))
}

/// Called when the server removed this computer elsewhere. Live updates and phones stop here, instead of this computer
/// making itself a new device.
async fn revoked(k: &Gitnetix) {
    crate::log::error("Live updates and phones: your Gitnetix account no longer lists this computer, so both turned off and its phones were forgotten. Turn them on again, then pair your phones again");
    let _ = secrets::delete(&account::item(DEVICE));
    let _ = k.store.set_relay(|r| r.phones = false);
    let _ = stop(k, "").await;
    crate::phone::forget();
    LIVE.lock().unwrap().on = false;
    let _ = k.events.send(Event::LiveChanged {});
}

pub fn status(k: &Gitnetix) -> Value {
    let on = k.store.live();
    let (hooks, projects) = k.store.read(|c| (c.account.hooks.clone(), c.projects.clone()));
    let list: Vec<Value> = projects.iter().filter_map(|p| hooks.get(&p.id).map(|h| json!({ "id": p.id, "name": p.name, "live": h.error.is_none(), "error": h.error }))).collect();
    json!({ "on": on, "connected": on && LIVE.lock().unwrap().connected, "projects": list })
}

fn connected(events: &broadcast::Sender<Event>, now: bool) {
    let mut l = LIVE.lock().unwrap();
    if l.connected != now {
        l.connected = now;
        let _ = events.send(Event::LiveChanged {});
    }
}

/// Keeps this computer on the relay while live updates or phones want it, coming back after a drop with waits up to a
/// minute.
fn start(k: &Gitnetix) {
    LIVE.lock().unwrap().on = true;
    let Some(k) = k.me.upgrade() else { return };
    crate::phone::watch(&k);
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    tokio::spawn(async move {
        let mut wait = 1;
        // This outage's error is in the log.
        let mut said = false;
        // Since when the relay answers it is unavailable.
        let mut down: Option<std::time::Instant> = None;
        while LIVE.lock().unwrap().on {
            let res = match read_host() {
                // No host on this server, such as a dev build beside the installed app: nothing to connect as, and nothing
                // to revoke, since turning phones off and webhooks out would reach the installed app through the config.
                Ok(None) => {
                    crate::log::info("Live updates: this computer isn't a host on this Gitnetix server, so it stays off the relay");
                    break;
                }
                Ok(Some((_, token))) => session(&k, &token).await,
                // The keychain can't answer yet (locked at login, a prompt waiting): tried again like a relay that didn't.
                Err(e) => Err(e),
            };
            // Connected this time: the next failure is a new outage.
            if LIVE.lock().unwrap().connected {
                (said, down) = (false, None);
            }
            connected(&k.events, false);
            match res {
                Ok(true) => wait = 1,
                // Two Gitnetix on this computer share its device, and each one's socket closes the other's. This one
                // steps back for 5 minutes instead of trading places every second.
                Ok(false) => {
                    crate::log::info("Live updates: another Gitnetix on this computer took over the relay, so this one tries again in 5 minutes");
                    wait = 300;
                }
                // The relay refused this computer's token. Gone for good only when the account's own list agrees: a
                // refusal on the way (a proxy, a server brought back from an older copy) must not cost the pairings.
                Err(Error::NotConnected(_)) if removed().await => {
                    revoked(&k).await;
                    break;
                }
                // The keychain waits for its prompt: not an outage, tried again without a word.
                Err(Error::KeychainWait) => {}
                // A deploy: an error only once it lasts longer than one would.
                Err(Error::Http(e)) if !said && e.starts_with(UNAVAILABLE) && down.is_none_or(|t| t.elapsed() < RESTART) => {
                    if down.is_none() {
                        crate::log::info(format!("Live updates: {e}, as while its server restarts, so this computer tries again"));
                        down = Some(std::time::Instant::now());
                    }
                }
                // Once per outage in the log, not once per try.
                Err(e) if !said => {
                    crate::log::error(format!("Live updates: {e}"));
                    said = true;
                }
                Err(_) => {}
            }
            tokio::time::sleep(Duration::from_secs(wait)).await;
            wait = (wait * 2).min(60);
        }
        RUNNING.store(false, Ordering::SeqCst);
    });
}

/// One relay connection as the device `token` opens, until it closes or isn't wanted: each webhook notice becomes an
/// event for the UIs, and phones' frames go to phone.rs, whose answers go out paced under the relay's limit. False when
/// another Gitnetix on this computer connected as it. `NotConnected` only when the relay refused the token.
async fn session(k: &std::sync::Arc<Gitnetix>, token: &str) -> Result<bool> {
    let url = format!("{}/v1/relay", account::server().replacen("http", "ws", 1));
    let mut req = url.into_client_request().map_err(|e| Error::Invalid(e.to_string().into()))?;
    req.headers_mut().insert("authorization", format!("Bearer {token}").parse().map_err(|_| Error::Invalid(msg!("device token")))?);
    let opened = tokio::time::timeout(Duration::from_secs(15), tokio_tungstenite::connect_async(req)).await.map_err(|_| Error::Http("the relay didn't answer".into()))?;
    let (ws, _) = match opened {
        Ok(c) => c,
        Err(tungstenite::Error::Http(r)) if r.status() == 401 => return Err(Error::NotConnected(msg!("the relay refused this computer's device token"))),
        Err(tungstenite::Error::Http(r)) if matches!(r.status().as_u16(), 502..=504) => return Err(Error::Http(format!("{UNAVAILABLE}: {}", r.status()))),
        Err(e) => return Err(Error::Http(format!("the relay: {e}"))),
    };
    connected(&k.events, true);
    let (sink, mut stream) = ws.split();
    let sink = std::sync::Arc::new(tokio::sync::Mutex::new(sink));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Vec<u8>>();
    crate::phone::attach(tx);
    // Phones' frames go out on their own task, under the relay's limit. A frame waiting for a slow phone to make room
    // then never stops this loop from reading, including the acknowledgments that make that room.
    let writer = {
        let sink = sink.clone();
        tokio::spawn(async move {
            let mut pace = gitnetix_relay::Pace::new();
            while let Some(f) = rx.recv().await {
                if !crate::phone::room(&f).await {
                    continue;
                }
                pace.wait(f.len()).await;
                if sink.lock().await.send(Message::Binary(f.into())).await.is_err() {
                    return;
                }
            }
        })
    };
    let failed = |e: tungstenite::Error| Error::Http(format!("the relay: {e}"));
    // The relay answers each ping, so a socket a network change left dead goes silent and this connects again.
    let mut ping = tokio::time::interval(gitnetix_relay::PING);
    let mut heard = tokio::time::Instant::now();
    let res = loop {
        tokio::select! {
            msg = tokio::time::timeout_at(heard + gitnetix_relay::SILENT, stream.next()) => {
                heard = tokio::time::Instant::now();
                match msg {
                    Err(_) => break Err(Error::Http(format!("the relay sent nothing for {} s", gitnetix_relay::SILENT.as_secs()))),
                    Ok(None) => break Ok(true),
                    Ok(Some(Err(e))) => break Err(failed(e)),
                    Ok(Some(Ok(Message::Close(Some(f))))) if u16::from(f.code) == gitnetix_relay::REPLACED => break Ok(false),
                    Ok(Some(Ok(Message::Text(text)))) => {
                        if let Some((project_id, event)) = notice(text.as_str()) {
                            let _ = k.events.send(Event::RemoteChanged { project_id, event });
                        }
                        crate::phone::notice(k, text.as_str());
                    }
                    Ok(Some(Ok(Message::Binary(b)))) => {
                        if let Some(ack) = crate::phone::frame(k, &b) {
                            if let Err(e) = sink.lock().await.send(Message::Binary(ack.into())).await {
                                break Err(failed(e));
                            }
                        }
                    }
                    Ok(Some(Ok(_))) => {}
                }
            }
            _ = ping.tick() => {
                if let Err(e) = sink.lock().await.send(Message::Ping(Default::default())).await {
                    break Err(failed(e));
                }
            }
            _ = WAKE.notified() => {}
        }
        if !LIVE.lock().unwrap().on {
            break Ok(true);
        }
    };
    writer.abort();
    crate::phone::detach();
    res
}

/// A relay notice that a webhook fired: its project, and the host's event name. A push is `push` whatever the host
/// calls it, since the UIs fetch origin's branches on that one.
fn notice(text: &str) -> Option<(String, String)> {
    let v: Value = serde_json::from_str(text).ok()?;
    if v["type"] != "hook" {
        return None;
    }
    let project = LIVE.lock().unwrap().hooks.get(v["hook"].as_str()?).cloned()?;
    let event = match v["event"].as_str().unwrap_or_default() {
        "Push Hook" | "Tag Push Hook" | "repo:push" => "push",
        e => e,
    };
    Some((project, event.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A dev build on the dev server beside the installed app: same config with phones on, no host on this server. It
    /// stays off the relay, and phones stay on for the installed app (revoking would turn them off and drop the keys).
    #[tokio::test]
    async fn without_a_host_on_this_server_phones_stay_on() {
        let _turn = secrets::test_turn();
        let dir = tempfile::tempdir().unwrap();
        let k = Gitnetix::open(dir.path()).unwrap();
        k.store.set_relay(|r| r.phones = true).unwrap();
        wake(&k);
        for _ in 0..50 {
            if !RUNNING.load(Ordering::SeqCst) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(!RUNNING.load(Ordering::SeqCst), "the relay task stopped");
        assert!(k.store.phones());
    }

    /// Live updates is one switch for every profile: on in one, on in the next, which keeps its own webhooks. Off, every
    /// profile's go, not only the one in use.
    #[tokio::test]
    async fn live_updates_is_one_switch_and_off_drops_every_profiles_webhooks() {
        let _turn = secrets::test_turn();
        let dir = tempfile::tempdir().unwrap();
        let k = Gitnetix::open(dir.path()).unwrap();
        let hook = |id: &str| Hook { id: id.into(), repo: "o/r".into(), ..Default::default() };
        let add = |project: &str, id: &str| {
            k.store
                .write(|c| {
                    c.account.hooks.insert(project.into(), hook(id));
                    Ok(())
                })
                .unwrap()
        };
        k.store.set_relay(|r| r.live = true).unwrap();
        add("p1", "h1");
        let work = k.create_profile(crate::store::UserProfile { name: "Work".into(), ..Default::default() }, None, None).unwrap().id;
        k.switch_profile(&work).unwrap();
        assert!(k.store.live(), "on in the other profile");
        assert!(status(&k)["on"].as_bool().unwrap());
        add("p2", "h2");
        assert_eq!(every_hook(&k).len(), 2);

        // Offline here: the hosts and the server can't be told, and the webhooks still go from every profile.
        stop(&k, "").await.unwrap();
        assert!(!k.store.live());
        assert!(k.store.read(|c| c.account.hooks.is_empty()));
        assert!(k.store.profile_config(crate::store::FIRST_PROFILE).unwrap().account.hooks.is_empty(), "the first profile's too");
        secrets::use_profile(crate::store::FIRST_PROFILE);
    }

    /// A 401 from the relay wipes the phones' pairings only when the account's device list came back without this computer.
    #[test]
    fn only_a_device_list_without_this_computer_counts_as_removed() {
        let id = "0123456789abcdef01234567";
        assert!(lists(&json!([{ "id": "aaaaaaaaaaaaaaaaaaaaaaaa", "kind": "client" }, { "id": id, "kind": "host" }]), id));
        assert!(!lists(&json!([{ "id": "aaaaaaaaaaaaaaaaaaaaaaaa", "kind": "host" }]), id), "another computer only");
        assert!(!lists(&json!([]), id), "no device left");
        assert!(lists(&Value::Null, id), "an answer that isn't a list says nothing");
        assert!(lists(&json!({ "code": "internal" }), id));
    }

    /// The relay device is the computer's: a profile switch, and deleting the profile it was made in, keep it. Before,
    /// each profile had its own, and the next "From anywhere" made a second device the paired phone never knew.
    #[test]
    fn the_relay_device_survives_a_profile_switch_and_delete() {
        let _turn = secrets::test_turn();
        let dir = tempfile::tempdir().unwrap();
        let k = Gitnetix::open(dir.path()).unwrap();
        let device = json!({ "id": "0123456789abcdef01234567", "token": "gnxd_test" }).to_string();
        secrets::set(&account::item(DEVICE), &device).unwrap();
        let work = k.create_profile(crate::store::UserProfile { name: "Work".into(), ..Default::default() }, None, None).unwrap();
        k.switch_profile(&work.id).unwrap();
        assert_eq!(stored_host(), Some(("0123456789abcdef01234567".into(), "gnxd_test".into())));
        k.delete_profile(crate::store::FIRST_PROFILE).unwrap();
        assert_eq!(stored_host().map(|(id, _)| id).as_deref(), Some("0123456789abcdef01234567"));
        secrets::delete(&account::item(DEVICE)).unwrap();
        secrets::use_profile(crate::store::FIRST_PROFILE);
    }

    /// From 0.43: the device a profile other than the first one made, under that profile. The profile in use hands it
    /// over at the first read, so the phones paired with it keep reaching this computer after the update.
    #[test]
    fn a_device_a_profile_made_before_moves_to_the_computer() {
        let _turn = secrets::test_turn();
        let key = account::item(DEVICE);
        secrets::use_profile(crate::store::FIRST_PROFILE);
        // The keychain 0.43 left after a switch from the first profile: the device made in the profile in use under its
        // name, the first profile's older one without a prefix.
        secrets::set(&key, &json!({ "id": "000000000000000000000002", "token": "gnxd_in_use" }).to_string()).unwrap();
        secrets::copy(std::slice::from_ref(&key), crate::store::FIRST_PROFILE, "t1gu1", |_, _| true).unwrap();
        secrets::set(&key, &json!({ "id": "000000000000000000000001", "token": "gnxd_old" }).to_string()).unwrap();
        secrets::use_profile("t1gu1");
        assert_eq!(stored_host().map(|(id, _)| id).as_deref(), Some("000000000000000000000002"), "the device its phones paired with");
        secrets::use_profile(crate::store::FIRST_PROFILE);
        assert_eq!(stored_host().map(|(id, _)| id).as_deref(), Some("000000000000000000000002"), "and it stays, whatever profile is in use");
        secrets::delete(&key).unwrap();
    }

    #[test]
    fn a_notice_names_the_project_of_its_hook_and_nothing_else_does() {
        LIVE.lock().unwrap().hooks = BTreeMap::from([("hook1".to_string(), "project1".to_string())]);
        assert_eq!(notice(r#"{"type":"hook","hook":"hook1","event":"pull_request"}"#), Some(("project1".into(), "pull_request".into())));
        assert_eq!(notice(r#"{"type":"hook","hook":"unknown","event":"push"}"#), None);
        // GitLab's and Bitbucket's pushes, Gitea's already named push.
        assert_eq!(notice(r#"{"type":"hook","hook":"hook1","event":"Push Hook"}"#), Some(("project1".into(), "push".into())));
        assert_eq!(notice(r#"{"type":"hook","hook":"hook1","event":"Tag Push Hook"}"#), Some(("project1".into(), "push".into())));
        assert_eq!(notice(r#"{"type":"hook","hook":"hook1","event":"repo:push"}"#), Some(("project1".into(), "push".into())));
        assert_eq!(notice(r#"{"type":"hook","hook":"hook1","event":"Merge Request Hook"}"#), Some(("project1".into(), "Merge Request Hook".into())));
        assert_eq!(notice(r#"{"type":"online","peer":{}}"#), None);
        assert_eq!(notice("not json"), None);
    }

    #[test]
    fn a_refusal_says_what_the_host_wants() {
        let said = |kind: &str, text: &str| refused(kind, Error::Http(text.into())).to_string();
        assert_eq!(said("gitlab", "GitLab 403 Forbidden: 403 Forbidden"), "Needs the Maintainer role on the GitLab project");
        assert_eq!(said("gitea", "Gitea 404 Not Found: not found"), "Needs admin rights on the Gitea repository");
        assert!(said("bitbucket", "Bitbucket 403 Forbidden: Your credentials lack one or more required privilege scopes.").contains("Sign in to Bitbucket again"));
        assert_eq!(said("github", "GitHub 404: Not Found"), "Needs admin rights on the GitHub repository");
        assert_eq!(said("gitlab", "GitLab 422: Invalid url given"), "http error: GitLab 422: Invalid url given");
    }
}
