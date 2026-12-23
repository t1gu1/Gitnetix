//! The Gitnetix account: sign-in to the Gitnetix server, plan and billing, the account's encryption keys, encrypted
//! sync of the project list and settings, and enterprises. Everything the server stores is encrypted here first
//! (vault.rs); the server's side of the contract is the back-end README's "End-to-end encryption".

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use reqwest::Method;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, to_value, Value};
use sha2::{Digest, Sha256};

use crate::error::{Error, Result};
use crate::{msg, Msg};
use crate::git::Git;
use crate::providers::github_auth::{DeviceCode, Poll};
use crate::store::{new_id, Config, Project, ProfileSync, SyncedProfile, UserProfile, FIRST_PROFILE};
use crate::templates::Template;
use crate::vault::{self, DataKey, Keys};
use crate::{secrets, Gitnetix};

/// Keychain items: the session's tokens, this install's own key pair, and the account public key it trusts ([`item`] names the
/// first and last per server).
const TOKENS: &str = "gitnetix.account";
const INSTALL: &str = "gitnetix.install";
const PIN: &str = "gitnetix.account-pin";

/// A project's fields that belong to this computer or to the repository itself: they never sync.
const LOCAL_ONLY: &[&str] = &["id", "name", "path", "addedAt", "hidden", "releases", "branches", "ticketReleases", "aiCommits", "forgottenReleases", "renamedBranches"];

/// The Gitnetix server; `GITNETIX_API_URL` points the app at another one, such as a self-hosted server.
/// A dev build defaults to the back-end's local `docker compose` (127.0.0.1:3000), a release build to the production one.
pub fn server() -> String {
    let default = if cfg!(debug_assertions) { "http://127.0.0.1:3000" } else { prod_server() };
    std::env::var("GITNETIX_API_URL").unwrap_or_else(|_| default.into()).trim_end_matches('/').to_string()
}

/// The production server, read from `.env.prod.example` at build time: the one file that names it, for release builds
/// and `bun app prod`. Read here, not from the build's environment, where Bun may have loaded the dev `.env`.
fn prod_server() -> &'static str {
    include_str!("../../../.env.prod.example").lines().find_map(|l| l.trim().strip_prefix("GITNETIX_API_URL=")).map(|v| v.trim().trim_matches('"')).expect("GITNETIX_API_URL in .env.prod.example")
}

/// The keychain item `name` of the account on this server. A dev build on another server shares the keychain with the
/// installed app: under the same name it sent the installed app's tokens to its server, and on that server's 401
/// deleted them, which signed the installed app out and took this computer off its phones.
pub(crate) fn item(name: &str) -> String {
    item_on(name, &server())
}

fn item_on(name: &str, server: &str) -> String {
    if server == prod_server() { name.into() } else { format!("{name}@{server}") }
}

/// What this install last synced, to tell which side changed since: by repository key, and for the settings,
/// [this computer's hash, the account's hash] when the two were last in step.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncState {
    /// The account the hashes are with: another account starts over.
    pub user: String,
    pub projects: BTreeMap<String, [String; 2]>,
    pub settings: [String; 2],
    /// By project id: the policies of the enterprises whose list has the project. Enforced by the engine (app.rs).
    pub policies: BTreeMap<String, Policies>,
    /// By enterprise id: the templates it shares, for this computer's projects on its list.
    pub team_templates: BTreeMap<String, TeamTemplates>,
    /// By project id, the webhook Live updates made for it while this profile was in use (live.rs).
    pub hooks: BTreeMap<String, crate::live::Hook>,
    /// Daily backups turned off on this computer (backup.rs); on by default.
    pub backups_off: bool,
    /// When this computer last backed up (Unix seconds), and the hash of what it sent.
    pub backed_up_at: Option<i64>,
    pub backed_up_hash: String,
    /// When this computer's copy last changed, as syncs saw it, by repository key and "settings": its hash, then Unix
    /// seconds. Tells which side of a conflict is newer.
    pub changed: BTreeMap<String, (String, i64)>,
    /// "here" or "server": the side the next sync takes on every item that differs, kept by the user when this
    /// profile first paired with the account's (`settle_profiles`).
    pub prefer: String,
    #[serde(flatten)]
    pub newer: crate::store::Newer,
}

impl SyncState {
    /// The templates the enterprises whose list has `project` share, used before the user's own (`templates::find`).
    pub fn templates_for(&self, project: &str) -> Vec<Template> {
        self.team_templates.values().filter(|t| t.projects.iter().any(|p| p == project)).flat_map(|t| t.templates.iter().cloned()).collect()
    }
}

/// Templates an enterprise's admins share with its members, for the projects of its list.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct TeamTemplates {
    /// The enterprise's name, for the Templates page.
    pub by: String,
    /// This computer's projects on its list.
    pub projects: Vec<String>,
    pub templates: Vec<Template>,
}

/// What an enterprise asks of every computer working on a project of its list. All off until an admin turns one on.
/// Guardrails in Gitnetix: plain git in a terminal isn't stopped.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Policies {
    /// The enterprises that set them, for the messages: kept on this computer, never sent.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub by: String,
    /// No push straight to the default branch or a release branch: changes reach them through pull requests.
    pub protected_branches: bool,
    /// Every commit Gitnetix makes is signed: git refuses one without a signing key.
    pub signed_commits: bool,
    /// New branches of these types only; none = any.
    pub branch_types: Vec<String>,
    /// Agents of these providers only (claude, codex, agy, copilot, ollama); none = any, empty = no agents.
    pub agents: Option<Vec<String>>,
    /// No agent in Bypass: they ask before acting, or let their own safety check decide.
    pub agents_ask: bool,
}

impl Policies {
    pub fn any(&self) -> bool {
        self.protected_branches || self.signed_commits || !self.branch_types.is_empty() || self.agents.is_some() || self.agents_ask
    }

    /// Two enterprises listing one repository: the stricter of each rule.
    fn and(mut self, o: &Policies) -> Policies {
        self.by = [self.by.as_str(), o.by.as_str()].iter().filter(|b| !b.is_empty()).cloned().collect::<Vec<_>>().join(" and ");
        self.protected_branches |= o.protected_branches;
        self.signed_commits |= o.signed_commits;
        if self.branch_types.is_empty() {
            self.branch_types = o.branch_types.clone();
        } else if !o.branch_types.is_empty() {
            let both: Vec<String> = self.branch_types.iter().filter(|t| o.branch_types.contains(t)).cloned().collect();
            // Nothing in common would read as "any": the first enterprise's list stands.
            if !both.is_empty() {
                self.branch_types = both;
            }
        }
        self.agents = match (self.agents.take(), &o.agents) {
            (None, a) => a.clone(),
            (a, None) => a,
            (Some(a), Some(b)) => Some(a.into_iter().filter(|x| b.contains(x)).collect()),
        };
        self.agents_ask |= o.agents_ask;
        self
    }
}

/// Refuses a new branch of a type the project's enterprise doesn't allow (the release dialog's always passes).
pub fn check_branch_type(p: &Policies, kind: &str) -> Result<()> {
    if kind.is_empty() || kind == "release" || p.branch_types.is_empty() || p.branch_types.iter().any(|t| t == kind) {
        return Ok(());
    }
    Err(Error::Invalid(msg!("{by}'s policy: new branches are {branch_types}", by = p.by, branch_types = p.branch_types.join(", "))))
}

/// Refuses an agent the project's enterprise doesn't allow, or one in Bypass when it wants agents to ask.
pub fn check_agent(p: &Policies, provider: &str, permission: &str) -> Result<()> {
    if let Some(allowed) = &p.agents {
        if !allowed.iter().any(|a| a == provider) {
            if allowed.is_empty() {
                return Err(Error::Invalid(msg!("{by}'s policy: no agents on this project", by = p.by)));
            }
            return Err(Error::Invalid(msg!("{by}'s policy: agents on this project: {list}", by = p.by, list = allowed.join(", "))));
        }
    }
    // Only Claude Code and Copilot have modes that ask; the other CLIs always run in Bypass.
    if p.agents_ask && (!matches!(provider, "claude" | "copilot") || permission.is_empty()) {
        return Err(Error::Invalid(msg!("{by}'s policy: no agent in Bypass. Pick a mode that asks, with Claude Code or Copilot", by = p.by)));
    }
    Ok(())
}

/// The main checkout of the repository at `cwd`: a worktree's `.git` is a file naming `<main>/.git/worktrees/<name>`.
pub fn main_checkout(cwd: &Path) -> PathBuf {
    std::fs::read_to_string(cwd.join(".git"))
        .ok()
        .and_then(|s| s.strip_prefix("gitdir:").map(|g| g.trim().replace('\\', "/")))
        .and_then(|g| g.split_once("/.git/worktrees/").map(|(main, _)| PathBuf::from(main)))
        .unwrap_or_else(|| cwd.to_path_buf())
}

#[derive(Serialize, Deserialize)]
struct Tokens {
    access: String,
    refresh: String,
    expires: i64,
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn saved() -> Option<Tokens> {
    let read = || secrets::get(&item(TOKENS)).ok().flatten().and_then(|s| serde_json::from_str(&s).ok());
    read().or_else(|| {
        // Each profile signed in on its own before one sign-in held them all: the profile in use hands its own over,
        // with the install key the account key was sealed to.
        if !secrets::adopt(&item(TOKENS)).ok()? {
            return None;
        }
        let _ = secrets::adopt(&item(PIN));
        let _ = secrets::adopt(INSTALL);
        read()
    })
}

fn keep(v: &Value) -> Result<String> {
    let t = Tokens {
        access: v["accessToken"].as_str().unwrap_or_default().into(),
        refresh: v["refreshToken"].as_str().unwrap_or_default().into(),
        expires: now() + v["expiresIn"].as_i64().unwrap_or(900),
    };
    if t.access.is_empty() || t.refresh.is_empty() {
        return Err(Error::Http("The Gitnetix server sent no session".into()));
    }
    secrets::set(&item(TOKENS), &serde_json::to_string(&t)?)?;
    Ok(t.access)
}

fn signed_out() -> Error {
    Error::NotConnected(msg!("Gitnetix account"))
}

/// The server's fixed refusals that users meet, as messages the window shows in its language
/// (`gitnetix-back-end`, `new ApiError(…)`). Any other text stays the server's English.
pub(crate) fn server_says(text: &str) -> Msg {
    let known = [
        msg!("This member has the key already"),
        msg!("Another checkout started at the same time: finish that one"),
        msg!("This is the computer you are using. Sign out here instead"),
        msg!("Another project has this repository key"),
        msg!("Approve from an install that has the account key"),
        msg!("You cannot invite above your own role"),
        msg!("Your role cannot change this member"),
        msg!("Your role cannot remove this member"),
        msg!("Give a GitHub login or an email, one of the two"),
        msg!("Wrong or expired code: make a new one on the computer"),
        msg!("This account has keys: approve this install from another one, or use the recovery key"),
        msg!("Sign in again and send the public key of this install"),
        msg!("No seats left: buy the Team plan or add seats"),
        msg!("This enterprise has no seats left"),
        msg!("Billing is not configured on this server"),
        msg!("GitHub sign-in is not configured on this server"),
        msg!("The owner transfers ownership or deletes the enterprise instead"),
        msg!("Transfer or delete the enterprises you own first"),
        msg!("This server sends no notifications"),
        msg!("Too many requests, try again later"),
        msg!("Another admin is changing the key: fetch it again"),
        msg!("Encrypt with the current enterprise key"),
        msg!("The enterprise key changed: fetch it again"),
        msg!("Already subscribed: change plans in the billing portal"),
        msg!("Already subscribed: the plan shows in a moment"),
        msg!("This enterprise needs the Team plan"),
        msg!("This needs the Pro or Team plan"),
        msg!("Changed elsewhere: read it again, merge, and retry"),
        msg!("The Gitnetix server refused the request"),
    ];
    known.into_iter().find(|m| *m == *text).unwrap_or_else(|| text.into())
}

/// The server's answer, its refusals as the app's errors: 401 asks for a sign-in, 402 for a plan.
pub(crate) async fn answer(res: reqwest::Response) -> Result<Value> {
    let status = res.status().as_u16();
    let v: Value = res.json().await.unwrap_or(Value::Null);
    if status < 300 {
        return Ok(v);
    }
    let message = v["message"].as_str().unwrap_or("The Gitnetix server refused the request").to_string();
    Err(match status {
        401 => signed_out(),
        402 => Error::Upgrade(server_says(&message)),
        404 => Error::NotFound(server_says(&message)),
        409 => Error::Conflict { code: v["code"].as_str().unwrap_or("conflict").into(), message },
        _ => Error::Http(message),
    })
}

/// Renewals take turns: the server ends a session whose refresh token comes twice.
static RENEWING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// The other copies of the app on this computer (a dev build next to the installed one, the headless server) renew
/// from the same keychain item: they take turns on a file too, whatever `GITNETIX_HOME` each uses (a debug build on
/// its own keeps its tokens in a file there, and only waits its turn). None while the tokens only last the run (tests),
/// or when the file can't be locked: then this copy renews as before.
async fn other_copies_turn() -> Option<std::fs::File> {
    if !secrets::saved_for_good() {
        return None;
    }
    let dir = dirs::config_dir().unwrap_or_else(std::env::temp_dir).join("gitnetix");
    take_turn(&dir.join("account.lock"), std::time::Duration::from_secs(30)).await
}

/// `path` locked for this process until the file drops, waiting at most `max` for another process to let go.
async fn take_turn(path: &Path, max: std::time::Duration) -> Option<std::fs::File> {
    std::fs::create_dir_all(path.parent()?).ok()?;
    let file = std::fs::OpenOptions::new().create(true).write(true).truncate(false).open(path).ok()?;
    let end = tokio::time::Instant::now() + max;
    loop {
        match file.try_lock() {
            Ok(()) => return Some(file),
            Err(std::fs::TryLockError::WouldBlock) if tokio::time::Instant::now() < end => tokio::time::sleep(std::time::Duration::from_millis(100)).await,
            Err(_) => return None,
        }
    }
}

/// A live access token, renewed a minute before it runs out, or when the server just refused `stale`.
async fn access(stale: Option<&str>) -> Result<String> {
    let fresh = |t: &Tokens| stale != Some(t.access.as_str()) && t.expires > now() + 60;
    let t = saved().ok_or_else(signed_out)?;
    if fresh(&t) {
        return Ok(t.access);
    }
    let _turn = RENEWING.lock().await;
    let _theirs_too = other_copies_turn().await;
    // Renewed while this call waited, here or by another copy of the app: this run's copy of the keychain item still
    // holds the refresh token that renewal spent.
    let _ = secrets::reload();
    let t = saved().ok_or_else(signed_out)?;
    if fresh(&t) {
        return Ok(t.access);
    }
    let res = crate::net::client().post(format!("{}/v1/auth/refresh", server())).json(&json!({ "refreshToken": t.refresh })).send().await?;
    match answer(res).await {
        Ok(v) => keep(&v),
        Err(e @ Error::NotConnected(_)) => {
            forget_session();
            Err(e)
        }
        Err(e) => Err(e),
    }
}

/// Calls the server as the signed-in account, once more with a renewed token if it refused the first.
async fn call(method: Method, path: &str, body: Option<Value>) -> Result<Value> {
    let send = |token: &str| {
        let req = crate::net::client().request(method.clone(), format!("{}{path}", server())).bearer_auth(token);
        match &body {
            Some(b) => req.json(b).send(),
            None => req.send(),
        }
    };
    let token = access(None).await?;
    let mut res = send(&token).await?;
    if res.status() == 401 {
        res = send(&access(Some(&token)).await?).await?;
    }
    answer(res).await
}

/// Like `call`, with raw bytes both ways: a backup's upload and download.
pub(crate) async fn call_raw(method: Method, path: &str, body: Option<Vec<u8>>) -> Result<Vec<u8>> {
    let send = |token: &str| {
        let req = crate::net::client().request(method.clone(), format!("{}{path}", server())).bearer_auth(token);
        match &body {
            Some(b) => req.header("content-type", "application/octet-stream").body(b.clone()).send(),
            None => req.send(),
        }
    };
    let token = access(None).await?;
    let mut res = send(&token).await?;
    if res.status() == 401 {
        res = send(&access(Some(&token)).await?).await?;
    }
    if !res.status().is_success() {
        return answer(res).await.map(|_| Vec::new());
    }
    Ok(res.bytes().await?.to_vec())
}

/// The signed-in account's id, and its key opened on this install.
pub(crate) async fn account_key() -> Result<(String, Keys)> {
    unlocked().await
}

/// A route of the server, for the thin RPC methods that only pass a request on.
pub async fn api(method: Method, path: &str, body: Option<Value>) -> Result<Value> {
    call(method, path, body).await
}

/// This install's own key pair, made once and kept in the keychain.
pub(crate) fn install() -> Result<Keys> {
    if let Some(s) = secrets::get(INSTALL)?.filter(|s| !s.is_empty()) {
        return Keys::from_secret(&vault::unb64(&s)?);
    }
    let k = Keys::generate();
    secrets::set(INSTALL, &vault::b64(&k.secret()))?;
    Ok(k)
}

pub async fn sign_in_start() -> Result<DeviceCode> {
    let v = answer(crate::net::client().post(format!("{}/v1/auth/github/device", server())).send().await?).await?;
    let text = |k: &str| v[k].as_str().unwrap_or_default().to_string();
    Ok(DeviceCode {
        device_code: text("deviceCode"),
        user_code: text("userCode"),
        verification_uri: text("verificationUri"),
        interval: v["interval"].as_u64().unwrap_or(5),
        expires_in: v["expiresIn"].as_u64().unwrap_or(900),
    })
}

/// Polls the server while the person enters the code on GitHub. Signing in sends this install's public key, for
/// another install of the account to give it the account key.
pub async fn sign_in_poll(device_code: &str) -> Result<Poll> {
    let body = json!({ "deviceCode": device_code, "publicKey": install()?.public() });
    // The session's name in the account's list of installs, where another install approves this one.
    let name = format!("Gitnetix on {}", computer_name());
    let v = answer(crate::net::client().post(format!("{}/v1/auth/github/token", server())).header("user-agent", name).json(&body).send().await?).await?;
    Ok(match v["status"].as_str() {
        Some("ok") => {
            keep(&v)?;
            Poll::Token(String::new())
        }
        Some("slow_down") => Poll::SlowDown(v["interval"].as_u64().unwrap_or(10)),
        _ => Poll::Pending,
    })
}

/// The computer's name (Windows, Linux), else its system's.
pub(crate) fn computer_name() -> String {
    std::env::var("COMPUTERNAME").ok().or_else(|| std::fs::read_to_string("/etc/hostname").ok()).map(|n| n.trim().to_string()).filter(|n| !n.is_empty()).unwrap_or_else(|| std::env::consts::OS.to_string())
}

fn forget_session() {
    let _ = secrets::delete(&item(TOKENS));
    let _ = secrets::delete(&item(PIN));
    *UNLOCKED.lock().unwrap() = None;
}

/// Live updates off and this computer off the account first, while the session still opens the server. Then the
/// session, and every profile's account state: the next account starts from nothing, under no policy of this one.
pub async fn sign_out(k: &Gitnetix) -> Result<()> {
    crate::live::forget(k).await;
    crate::team::forget();
    if let Ok(token) = access(None).await {
        let _ = crate::net::client().post(format!("{}/v1/auth/logout", server())).bearer_auth(token).send().await;
    }
    forget_session();
    k.store.write(|c| {
        c.account = SyncState::default();
        Ok(())
    })?;
    k.store.update_others(|c| std::mem::take(&mut c.account) != SyncState::default())
}

/// The account key while this install holds it: in memory only, with the id of the account it opens.
static UNLOCKED: Mutex<Option<(String, [u8; 32])>> = Mutex::new(None);

fn remember(user: &str, account: &Keys) -> Result<()> {
    secrets::set(&item(PIN), &account.public())?;
    *UNLOCKED.lock().unwrap() = Some((user.into(), account.secret()));
    Ok(())
}

/// Where this install stands with the account key: none made yet, waiting for approval, unlocked, changed (the
/// account shows another key than the one this install first trusted: a reset elsewhere, or a server lying), or lost
/// (this install's own key is gone, its keychain cleared: only a new sign-in, approved again, helps).
fn unlock(user: &str, keys: &Value) -> Result<&'static str> {
    let Some(public) = keys["publicKey"].as_str() else { return Ok("none") };
    if secrets::get(&item(PIN))?.is_some_and(|pin| pin != public) {
        return Ok("changed");
    }
    if matches!(&*UNLOCKED.lock().unwrap(), Some((u, _)) if u == user) {
        return Ok("unlocked");
    }
    let Some(envelope) = keys["envelope"].as_str() else { return Ok("waiting") };
    let Ok(secret) = install()?.open(envelope) else { return Ok("lost") };
    let account = Keys::from_secret(&secret)?;
    // A server could hand over a key of its own: only the account's real secret matches its public key.
    if account.public() != public {
        return Err(Error::Invalid(msg!("The account key this install was given doesn't match the account")));
    }
    remember(user, &account)?;
    Ok("unlocked")
}

/// The signed-in account's id and key, on an install that holds it.
async fn unlocked() -> Result<(String, Keys)> {
    let user = call(Method::GET, "/v1/me", None).await?["id"].as_str().unwrap_or_default().to_string();
    if let Some((u, secret)) = UNLOCKED.lock().unwrap().clone() {
        if u == user {
            return Ok((u, Keys::from_secret(&secret)?));
        }
    }
    let keys = call(Method::GET, "/v1/me/keys", None).await?;
    if unlock(&user, &keys)? != "unlocked" {
        return Err(Error::NotConnected(msg!("the account key: approve this install from one already set up, or use the recovery key")));
    }
    let secret = UNLOCKED.lock().unwrap().clone().map(|(_, s)| s).ok_or_else(signed_out)?;
    Ok((user, Keys::from_secret(&secret)?))
}

/// Everything the Account page shows, in one call; unlocks the account key when this install was given it.
pub async fn status() -> Result<Value> {
    let out = json!({ "signedIn": false, "server": server() });
    if saved().is_none() {
        return Ok(out);
    }
    let me = match call(Method::GET, "/v1/me", None).await {
        Err(Error::NotConnected(_)) => return Ok(out),
        r => r?,
    };
    let keys = call(Method::GET, "/v1/me/keys", None).await?;
    let user = me["id"].as_str().unwrap_or_default();
    let state = unlock(user, &keys)?;
    let pending: Vec<Value> = match (state, keys["pending"].as_array()) {
        ("unlocked", Some(list)) => list
            .iter()
            .map(|s| json!({ "id": s["id"], "userAgent": s["userAgent"], "createdAt": s["createdAt"], "publicKey": s["publicKey"], "fingerprint": vault::fingerprint(s["publicKey"].as_str().unwrap_or_default()) }))
            .collect(),
        _ => Vec::new(),
    };
    Ok(json!({
        "signedIn": true,
        "server": server(),
        "user": { "id": me["id"], "login": me["login"], "name": me["name"], "avatarUrl": me["avatarUrl"] },
        "plan": me["plan"],
        // The app's creator reads its usage statistics (Settings, Usage stats): the server's CREATOR_GITHUB_IDS.
        "creator": me["creator"].as_bool().unwrap_or(false),
        "billing": me["billing"],
        "enterprises": me["enterprises"],
        "keys": state,
        // What this install shows while it waits: the approving install shows the same.
        "fingerprint": vault::fingerprint(&install()?.public()),
        "accountFingerprint": keys["publicKey"].as_str().map(vault::fingerprint),
        "pending": pending,
    }))
}

/// The account's first install: makes the account key and its recovery key. Returns the recovery key, shown once.
pub async fn setup() -> Result<String> {
    let user = call(Method::GET, "/v1/me", None).await?["id"].as_str().unwrap_or_default().to_string();
    let account = Keys::generate();
    let recovery = vault::new_recovery_key();
    let body = json!({
        "publicKey": account.public(),
        "recovery": vault::lock_with_recovery(&recovery, &account.secret()),
        "envelope": vault::seal(&install()?.public(), &account.secret())?,
    });
    call(Method::PUT, "/v1/me/keys", Some(body)).await?;
    remember(&user, &account)?;
    Ok(recovery)
}

/// Gives a waiting install the account key, sealed to its own key, once the person saw the same fingerprint on both.
pub async fn approve(session: &str, public_key: &str) -> Result<()> {
    let (_, account) = unlocked().await?;
    call(Method::PUT, &format!("/v1/me/sessions/{}/envelope", hex_id(session)?), Some(json!({ "envelope": vault::seal(public_key, &account.secret())? }))).await?;
    Ok(())
}

/// Opens the account key with the recovery key, on an install nobody can approve.
pub async fn recover(recovery_key: &str) -> Result<()> {
    let me = call(Method::GET, "/v1/me", None).await?;
    let keys = call(Method::GET, "/v1/me/keys", None).await?;
    let locked = keys["recovery"].as_str().ok_or_else(|| Error::NotFound(msg!("This account has no keys yet")))?;
    let account = Keys::from_secret(&vault::open_with_recovery(recovery_key, locked)?)?;
    if keys["publicKey"].as_str() != Some(account.public().as_str()) {
        return Err(Error::Invalid(msg!("That recovery key doesn't match this account")));
    }
    let sessions = call(Method::GET, "/v1/me/sessions", None).await?;
    let mine = sessions.as_array().and_then(|l| l.iter().find(|s| s["current"] == true)).and_then(|s| s["id"].as_str()).ok_or_else(signed_out)?.to_string();
    // A key that changed since this install first trusted one: the recovery key proves the new one.
    secrets::delete(&item(PIN))?;
    let envelope = vault::seal(&install()?.public(), &account.secret())?;
    match call(Method::PUT, &format!("/v1/me/sessions/{mine}/envelope"), Some(json!({ "envelope": envelope }))).await {
        Ok(_) | Err(Error::NotFound(_)) => {}
        Err(e) => return Err(e),
    }
    remember(me["id"].as_str().unwrap_or_default(), &account)
}

/// Every install and the recovery key are lost: deletes what the old key encrypted and makes a new key.
pub async fn reset() -> Result<String> {
    call(Method::DELETE, "/v1/me/keys", None).await?;
    forget_key();
    setup().await
}

/// Trust the account key the server shows now, after a reset made on another install.
pub fn forget_key() {
    let _ = secrets::delete(&item(PIN));
    *UNLOCKED.lock().unwrap() = None;
}

/// A 24-hex id, before it goes into a path.
pub fn hex_id(id: &str) -> Result<&str> {
    if id.len() == 24 && id.bytes().all(|b| b.is_ascii_hexdigit()) { Ok(id) } else { Err(Error::Invalid(msg!("not an id: {id}", id))) }
}

fn hash(v: &Value) -> String {
    format!("{:x}", Sha256::digest(v.to_string().as_bytes()))
}

/// A project as the account keeps it: its name, its origin, the settings that mean the same on every computer, and
/// the account key of its profile, when not the first one's.
fn project_payload(p: &Project, remote: &str, pk: &str) -> Value {
    let mut settings = serde_json::to_value(p).unwrap_or_default();
    if let Value::Object(m) = &mut settings {
        for k in LOCAL_ONLY {
            m.remove(*k);
        }
    }
    let mut v = json!({ "name": p.name, "remote": vault::clean_remote(remote), "settings": settings });
    if pk != FIRST_KEY {
        v["profile"] = pk.into();
    }
    v
}

fn apply_project(p: &mut Project, settings: &Value) -> Result<()> {
    let mut v = serde_json::to_value(&*p)?;
    if let (Value::Object(mine), Value::Object(theirs)) = (&mut v, settings) {
        for (k, val) in theirs.iter().filter(|(k, _)| !LOCAL_ONLY.contains(&k.as_str())) {
            mine.insert(k.clone(), val.clone());
        }
    }
    *p = serde_json::from_value(v)?;
    Ok(())
}

/// A keyboard shortcut's id on the Shortcuts page, from its `ui.view` key (`src/lib/keys.ts` `storeKey`).
fn shortcut_id(view_key: &str) -> Option<&str> {
    if view_key == "gnx.dictation.keys" { Some("dictation") } else { view_key.strip_prefix("gnx.keys.") }
}

/// A shortcut with Ctrl and ⌘ (Meta) swapped, its modifiers in the order the app compares them in. The account holds
/// shortcuts as set on Windows and Linux, so a Mac swaps them going out and coming in: ⌘K there is Ctrl+K on the others.
fn swap_ctrl_meta(keys: &str) -> String {
    let mut parts: Vec<&str> = keys.split('+').collect();
    let code = parts.pop().unwrap_or_default();
    let has = |m: &str| parts.contains(&match m { "Ctrl" => "Meta", "Meta" => "Ctrl", m => m });
    let mut out: Vec<&str> = ["Ctrl", "Alt", "Shift", "Meta"].into_iter().filter(|m| has(m)).collect();
    out.push(code);
    out.join("+")
}

/// A shortcut as the account holds it, or back as this computer holds it.
fn shortcut_across(keys: &str) -> String {
    if cfg!(target_os = "macos") { swap_ctrl_meta(keys) } else { keys.into() }
}

/// The settings that follow the account: look, keyboard shortcuts, AI prompts and routing, worktree paths, the Git
/// identity. Not window sizes, not the companion's token, not connections, whose tokens stay in each computer's
/// keychain, not the signing key's path. Shortcuts left at their default stay out, so each computer keeps its own.
fn settings_payload(c: &Config) -> Value {
    let git = c.profiles.first().cloned().unwrap_or_default();
    let shortcuts: BTreeMap<&str, String> = c.ui.view.iter().filter(|(_, v)| !v.is_empty()).filter_map(|(k, v)| Some((shortcut_id(k)?, shortcut_across(v)))).collect();
    json!({
        "git": { "name": git.name, "email": git.email, "sign": git.sign },
        "shortcuts": shortcuts,
        "ui": { "language": c.ui.language, "theme": c.ui.theme, "animationsOff": c.ui.animations_off, "dictationPolish": c.ui.dictation_polish },
        "templates": c.templates,
        "ai": { "defaultProvider": c.ai.default_provider, "routing": c.ai.routing },
        "worktreeFiles": c.worktree_files,
        "worktreeLinks": c.worktree_links,
    })
}

fn apply_settings(c: &mut Config, v: &Value) -> Result<()> {
    fn take<T: serde::de::DeserializeOwned>(v: &Value, into: &mut T) -> Result<()> {
        if !v.is_null() {
            *into = serde_json::from_value(v.clone())?;
        }
        Ok(())
    }
    take(&v["ui"]["language"], &mut c.ui.language)?;
    take(&v["ui"]["theme"], &mut c.ui.theme)?;
    take(&v["ui"]["animationsOff"], &mut c.ui.animations_off)?;
    take(&v["ui"]["dictationPolish"], &mut c.ui.dictation_polish)?;
    take(&v["templates"], &mut c.templates)?;
    let default_ai = c.ai.default_provider.clone();
    take(&v["ai"]["defaultProvider"], &mut c.ai.default_provider)?;
    // Another computer changed the default AI: projects only this one has drop their agent pick too, as `ai.setDefault` does.
    if c.ai.default_provider != default_ai {
        c.reset_agent_picks();
    }
    take(&v["ai"]["routing"], &mut c.ai.routing)?;
    take(&v["worktreeFiles"], &mut c.worktree_files)?;
    take(&v["worktreeLinks"], &mut c.worktree_links)?;
    // Absent from older versions' copies: the shortcuts stay. Otherwise they become the account's, so a reset there resets here.
    if let Some(keys) = v["shortcuts"].as_object() {
        c.ui.view.retain(|k, _| shortcut_id(k).is_none());
        for (id, keys) in keys {
            let id = id.as_str();
            let view_key = if id == "dictation" { "gnx.dictation.keys".into() } else { format!("gnx.keys.{id}") };
            c.ui.view.insert(view_key, shortcut_across(keys.as_str().unwrap_or_default()));
        }
    }
    // Absent from older versions' copies: the identity stays.
    if v["git"].is_object() {
        let mut g = c.profiles.first().cloned().unwrap_or_default();
        (g.name, g.email, g.sign) = (v["git"]["name"].as_str().unwrap_or_default().into(), v["git"]["email"].as_str().unwrap_or_default().into(), v["git"]["sign"].as_bool().unwrap_or(false));
        // All empty leaves it to the Git config, as the profile dialog saves it.
        c.profiles = if g.name.is_empty() && g.email.is_empty() && !g.sign { Vec::new() } else { vec![g] };
    }
    Ok(())
}

/// Each project's origin, by project id: projects without one have nothing to sync.
async fn origins(projects: &[Project]) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for p in projects {
        if let Ok(Some(url)) = Git::new(&p.path).remote_url("origin").await {
            out.insert(p.id.clone(), url);
        }
    }
    out
}

/// What a sync does with a project's settings or the app's.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Step {
    Keep,
    Pull,
    Push,
    /// Changed here and on the account since the two were last in step: left alone until the user picks.
    Conflict,
}

/// The step for one item, from its hash here, the account's (none: not on the account yet), and the pair kept when
/// the two were last in step (none: first sync here).
fn step(here: &str, account: Option<&str>, last: Option<&[String; 2]>) -> Step {
    match (account, last) {
        (None, _) => Step::Push,
        (Some(a), Some([l, t])) if l == here && t == a => Step::Keep,
        // The first sync here, or only the account changed: the account's copy comes in, so a new computer takes your settings.
        (Some(_), None) => Step::Pull,
        (Some(_), Some([l, _])) if l == here => Step::Pull,
        (Some(a), Some([_, t])) if t == a => Step::Push,
        _ => Step::Conflict,
    }
}

/// When this computer's copy of `key` last changed: the time a sync first saw its hash.
// shortcut: a sync runs 5 s after each settings change, so its time stands for the change's; late by any time offline.
fn changed_at(state: &mut SyncState, key: &str, h: &str) -> i64 {
    let now = chrono::Utc::now().timestamp();
    let seen = state.changed.entry(key.into()).or_insert_with(|| (h.into(), now));
    if seen.0 != h {
        *seen = (h.into(), now);
    }
    seen.1
}

fn iso(t: i64) -> String {
    chrono::DateTime::from_timestamp(t, 0).unwrap_or_default().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// Keeps the latest of the server's `updatedAt` times, which share one ISO format.
fn later(saved: &mut String, at: &Value) {
    if let Some(t) = at.as_str().filter(|t| *t > saved.as_str()) {
        *saved = t.into();
    }
}

/// The account key of the profile that synced before profiles did: its settings keep the account's `settings` and its
/// projects their keys.
const FIRST_KEY: &str = "default";

/// The account's config key, and seal slot name, of the settings of the profile with account key `pk`.
fn settings_key(pk: &str) -> String {
    if pk == FIRST_KEY { "settings".into() } else { format!("settings.{pk}") }
}

/// A repository's key on the account within profile `pk`: the same repository in two profiles keeps two sets of settings.
fn profile_repo_key(dk: &DataKey, remote: &str, pk: &str) -> String {
    if pk == FIRST_KEY { dk.repo_key(remote) } else { dk.repo_key(&format!("{}#{pk}", vault::normalize_remote(remote))) }
}

/// The account key of the profile in use.
fn active_key(k: &Gitnetix) -> String {
    let p = k.store.profiles();
    p.sync.keys.get(&p.active).cloned().unwrap_or_else(|| FIRST_KEY.into())
}

/// `s`, or the side the user kept for every item when the profiles first paired (`settle_profiles`).
fn preferred(s: Step, prefer: &str, account_copy: bool) -> Step {
    match (prefer, s) {
        (_, Step::Keep) => Step::Keep,
        ("here", _) => Step::Push,
        ("server", _) if account_copy => Step::Pull,
        _ => s,
    }
}

fn meta(p: &UserProfile, key: &str) -> SyncedProfile {
    SyncedProfile { key: key.into(), name: p.name.clone(), avatar: p.avatar.clone(), hue: p.hue, ..Default::default() }
}

fn same_name(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

/// Profiles here and on the account with the same name, ignoring case: account key by profile id. Then the ids of
/// those only here, and the keys of those only on the account.
fn pair_by_name(here: &[UserProfile], account: &[SyncedProfile]) -> (BTreeMap<String, String>, Vec<String>, Vec<String>) {
    let mut keys = BTreeMap::new();
    let mut here_only = Vec::new();
    for p in here {
        match account.iter().find(|t| same_name(&t.name, &p.name) && !keys.values().any(|k| *k == t.key)) {
            Some(t) => {
                keys.insert(p.id.clone(), t.key.clone());
            }
            None => here_only.push(p.id.clone()),
        }
    }
    let account_only = account.iter().filter(|t| !keys.values().any(|k| *k == t.key)).map(|t| t.key.clone()).collect();
    (keys, here_only, account_only)
}

/// What a sync does with the profile list.
#[derive(Debug, Default, PartialEq)]
struct ProfilePlan {
    /// The list the account gets, when it changes.
    push: Option<Vec<SyncedProfile>>,
    /// Profiles made on another computer, to make here.
    create: Vec<SyncedProfile>,
    /// Ids of the profiles deleted on another computer, to delete here.
    delete: Vec<String>,
    /// Profiles here, by id, renamed or given another avatar or color on another computer.
    update: Vec<(String, SyncedProfile)>,
    /// Account keys of the profiles deleted here: the account drops their settings and projects.
    forget: Vec<String>,
    /// Account key by profile id, new profiles here given theirs.
    keys: BTreeMap<String, String>,
}

/// The profile list's sync, from the profiles here, their account keys, the account's list, and that list as the last
/// sync left it. The side that changed since wins; the profile in use is never deleted under the user, it goes back on
/// the account instead.
fn plan_profiles(here: &[UserProfile], active: &str, keys: &BTreeMap<String, String>, account: &[SyncedProfile], known: &[SyncedProfile], mut new_key: impl FnMut() -> String) -> ProfilePlan {
    let mut plan = ProfilePlan { keys: keys.iter().filter(|(id, _)| here.iter().any(|p| p.id == **id)).map(|(a, b)| (a.clone(), b.clone())).collect(), ..Default::default() };
    let known_of = |k: &str| known.iter().find(|x| x.key == k);
    let mut list = account.to_vec();
    let mut changed = false;
    for t in account {
        if plan.keys.values().any(|k| *k == t.key) {
            continue;
        }
        if known_of(&t.key).is_some() {
            plan.forget.push(t.key.clone());
            list.retain(|x| x.key != t.key);
            changed = true;
        } else {
            plan.create.push(t.clone());
        }
    }
    for p in here {
        let Some(k) = plan.keys.get(&p.id).cloned() else {
            let k = new_key();
            plan.keys.insert(p.id.clone(), k.clone());
            list.push(meta(p, &k));
            changed = true;
            continue;
        };
        let mine = meta(p, &k);
        match account.iter().find(|t| t.key == k) {
            Some(t) if *t == mine => {}
            Some(t) if known_of(&k) == Some(&mine) => plan.update.push((p.id.clone(), t.clone())),
            Some(_) => {
                if let Some(x) = list.iter_mut().find(|x| x.key == k) {
                    *x = mine;
                }
                changed = true;
            }
            None if known_of(&k).is_some() && p.id != active => plan.delete.push(p.id.clone()),
            None => {
                list.push(mine);
                changed = true;
            }
        }
    }
    for id in &plan.delete {
        plan.keys.remove(id);
    }
    plan.push = changed.then_some(list);
    plan
}

/// The account's profile list and its version (0: none yet). Empty when it can't be opened, as after a key reset.
fn account_profiles(user: &str, dk: &DataKey, cfg: &Value) -> (Vec<SyncedProfile>, u64) {
    let entry = &cfg["profiles"];
    let list = entry["data"]
        .as_str()
        .and_then(|d| dk.open(&format!("{user}/config/profiles"), d).ok())
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| serde_json::from_value(v["list"].clone()).ok())
        .unwrap_or_default();
    (list, entry["version"].as_u64().unwrap_or(0))
}

/// The profile whose settings take the account's `settings` on the account's first list: the one that synced before
/// profiles did, else the first profile.
fn first_synced(k: &Gitnetix, user: &str, here: &[UserProfile]) -> String {
    let synced = here.iter().find(|p| k.store.profile_config(&p.id).is_ok_and(|c| c.account.user == user));
    synced.or_else(|| here.iter().find(|p| p.id == FIRST_PROFILE)).or(here.first()).map(|p| p.id.clone()).unwrap_or_else(|| FIRST_PROFILE.into())
}

/// Drops a deleted profile's settings and projects from the account.
async fn forget_profile(pk: &str, theirs: &HashMap<String, (String, Value, Value)>) -> Result<()> {
    let gone = |r: Result<Value>| match r {
        Ok(_) | Err(Error::NotFound(_)) => Ok(()),
        Err(e) => Err(e),
    };
    gone(call(Method::DELETE, &format!("/v1/me/config/{}", settings_key(pk)), None).await)?;
    for (id, _, _) in theirs.values().filter(|(_, v, _)| v["profile"].as_str().unwrap_or(FIRST_KEY) == pk) {
        gone(call(Method::DELETE, &format!("/v1/me/projects/{}", hex_id(id)?), None).await)?;
    }
    Ok(())
}

/// What the profile list's sync did, or the question it waits on.
#[derive(Default)]
struct ProfilesSynced {
    /// The profiles here and on the account, when they differ on the first sync with this account.
    ask: Option<Value>,
    added: Vec<String>,
    removed: Vec<String>,
}

/// Two-way sync of the profile list. On the first sync with an account whose list has other names than the profiles
/// here, nothing happens until the user picks (`settle_profiles`).
async fn sync_profiles(k: &Gitnetix, user: &str, dk: &DataKey, cfg: &Value, theirs: &HashMap<String, (String, Value, Value)>) -> Result<ProfilesSynced> {
    let (account, version) = account_profiles(user, dk, cfg);
    let all = k.store.profiles();
    let mut st = all.sync.clone();
    let first = st.user != user;
    if first {
        st = if account.is_empty() {
            let first = first_synced(k, user, &all.list);
            ProfileSync { user: user.into(), keys: all.list.iter().map(|p| (p.id.clone(), if p.id == first { FIRST_KEY.into() } else { new_id() })).collect(), ..Default::default() }
        } else {
            let (keys, here_only, account_only) = pair_by_name(&all.list, &account);
            if !here_only.is_empty() || !account_only.is_empty() {
                let show = |p: &SyncedProfile| json!({ "name": p.name, "avatar": p.avatar, "hue": p.hue });
                let here: Vec<Value> = all.list.iter().map(|p| show(&meta(p, ""))).collect();
                return Ok(ProfilesSynced { ask: Some(json!({ "here": here, "account": account.iter().map(show).collect::<Vec<_>>() })), ..Default::default() });
            }
            // Known as they are here: where the names' case, avatars or colors differ, the account's come in.
            ProfileSync { user: user.into(), known: all.list.iter().filter_map(|p| Some(meta(p, keys.get(&p.id)?))).collect(), keys, ..Default::default() }
        };
    }
    let plan = plan_profiles(&all.list, &all.active, &st.keys, &account, &st.known, new_id);
    let mut out = ProfilesSynced::default();
    let mut keys = plan.keys;
    for t in &plan.create {
        let p = UserProfile { id: new_id(), name: t.name.clone(), avatar: t.avatar.clone(), hue: t.hue, ..Default::default() };
        k.store.add_profile(p.clone(), Config::default())?;
        keys.insert(p.id, t.key.clone());
        out.added.push(t.name.clone());
    }
    for (id, t) in &plan.update {
        k.store.update_profile(UserProfile { id: id.clone(), name: t.name.clone(), avatar: t.avatar.clone(), hue: t.hue, ..Default::default() })?;
    }
    for id in &plan.delete {
        out.removed.extend(all.list.iter().find(|p| p.id == *id).map(|p| p.name.clone()));
        k.delete_profile(id)?;
    }
    for pk in &plan.forget {
        forget_profile(pk, theirs).await?;
    }
    let mut known = account;
    if let Some(list) = plan.push {
        let body = json!({ "data": dk.seal(&format!("{user}/config/profiles"), json!({ "list": list }).to_string().as_bytes()), "version": version });
        match call(Method::PUT, "/v1/me/config/profiles", Some(body)).await {
            Ok(_) => known = list,
            // Another computer made the account's first list meanwhile: the next sync pairs with it by name.
            Err(Error::Conflict { .. }) if first => return Ok(out),
            // Another computer wrote in between: the next sync compares with theirs.
            Err(Error::Conflict { .. }) => {}
            Err(e) => return Err(e),
        }
    }
    k.store.write_profile_sync(|s| *s = ProfileSync { user: user.into(), keys, known, ..Default::default() })?;
    if !plan.create.is_empty() || !plan.update.is_empty() {
        k.config_changed();
    }
    Ok(out)
}

/// What syncing one profile's projects and settings did.
#[derive(Default)]
struct ProfileSynced {
    conflicts: Vec<Value>,
    missing: Vec<Value>,
    pushed: usize,
    pulled: usize,
    settings_pulled: bool,
    saved: String,
    remotes: HashMap<String, String>,
}

/// Two-way sync of profile `id`'s projects and settings, with account key `pk`. The side that changed since the last
/// sync wins; on a first sync the account wins, so a new computer takes your settings. When both sides changed, the item
/// stays as it is on each until the user picks (`settle`).
async fn sync_profile(k: &Gitnetix, id: &str, pk: &str, user: &str, key: &DataKey, cfg: &Value, theirs: &HashMap<String, (String, Value, Value)>) -> Result<ProfileSynced> {
    let here = k.store.profile_config(id)?;
    let mut state = here.account.clone();
    if state.user != user {
        state = SyncState { user: user.into(), ..Default::default() };
    }
    let before = state.clone();
    let prefer = std::mem::take(&mut state.prefer);
    let slot = |kind: &str, name: &str| format!("{user}/{kind}/{name}");
    let mut out = ProfileSynced { remotes: origins(&here.projects).await, ..Default::default() };

    let (mut mine, mut pulled) = (HashSet::new(), Vec::new());
    for p in &here.projects {
        let Some(remote) = out.remotes.get(&p.id) else { continue };
        let rk = profile_repo_key(key, remote, pk);
        mine.insert(rk.clone());
        let local = project_payload(p, remote, pk);
        let lh = hash(&local);
        let at = changed_at(&mut state, &rk, &lh);
        let account_copy = theirs.get(&rk);
        let mut s = preferred(step(&lh, account_copy.map(|(_, r, _)| hash(r)).as_deref(), state.projects.get(&rk)), &prefer, account_copy.is_some());
        // Both changed the same way: nothing to ask.
        if s == Step::Conflict && account_copy.is_some_and(|(_, r, _)| r["settings"] == local["settings"]) {
            s = Step::Pull;
        }
        match (s, account_copy) {
            (Step::Keep, _) => {}
            (Step::Pull, Some((_, r, _))) => {
                let mut updated = p.clone();
                apply_project(&mut updated, &r["settings"])?;
                state.projects.insert(rk, [hash(&project_payload(&updated, remote, pk)), hash(r)]);
                pulled.push(updated);
            }
            (Step::Conflict, Some((_, r, r_at))) => {
                out.conflicts.push(json!({ "key": p.id, "name": p.name, "here": local["settings"], "hereAt": iso(at), "server": r["settings"], "serverAt": r_at }));
            }
            _ => {
                let data = key.seal(&slot("project", &rk), local.to_string().as_bytes());
                later(&mut out.saved, &call(Method::POST, "/v1/me/projects", Some(json!({ "key": rk, "data": data }))).await?["updatedAt"]);
                state.projects.insert(rk, [lh.clone(), lh]);
                out.pushed += 1;
            }
        }
    }
    out.missing = theirs
        .iter()
        .filter(|(rk, (_, v, _))| !mine.contains(*rk) && v["profile"].as_str().unwrap_or(FIRST_KEY) == pk)
        .map(|(_, (id, v, _))| json!({ "id": id, "name": v["name"], "remote": v["remote"] }))
        .collect();

    let name = settings_key(pk);
    let entry = &cfg[&name];
    let remote_settings = entry["data"].as_str().and_then(|d| key.open(&slot("config", &name), d).ok()).and_then(|p| serde_json::from_slice::<Value>(&p).ok());
    let local = settings_payload(&here);
    let lh = hash(&local);
    let at = changed_at(&mut state, "settings", &lh);
    let last = (!state.settings[0].is_empty()).then(|| state.settings.clone());
    let mut s = preferred(step(&lh, remote_settings.as_ref().map(hash).as_deref(), last.as_ref()), &prefer, remote_settings.is_some());
    if s == Step::Conflict && remote_settings.as_ref() == Some(&local) {
        s = Step::Pull;
    }
    let mut settings_in = None;
    match (s, remote_settings) {
        (Step::Keep, _) => {}
        (Step::Pull, Some(r)) => settings_in = Some(r),
        (Step::Conflict, Some(r)) => {
            out.conflicts.push(json!({ "key": "settings", "name": "Gitnetix settings", "here": local, "hereAt": iso(at), "server": r, "serverAt": entry["updatedAt"] }));
        }
        _ => {
            let body = json!({ "data": key.seal(&slot("config", &name), local.to_string().as_bytes()), "version": entry["version"].as_u64().unwrap_or(0) });
            match call(Method::PUT, &format!("/v1/me/config/{name}"), Some(body)).await {
                Ok(v) => {
                    later(&mut out.saved, &v["updatedAt"]);
                    state.settings = [lh.clone(), lh];
                }
                // Another computer wrote in between: the next sync compares with theirs.
                Err(Error::Conflict { .. }) => {}
                Err(e) => return Err(e),
            }
        }
    }

    out.pulled = pulled.len();
    out.settings_pulled = settings_in.is_some();
    if !pulled.is_empty() || settings_in.is_some() || state != before || !prefer.is_empty() {
        k.store.write_profile(id, |c| {
            for updated in &pulled {
                if let Some(p) = c.projects.iter_mut().find(|p| p.id == updated.id) {
                    *p = updated.clone();
                }
            }
            if let Some(r) = &settings_in {
                apply_settings(c, r)?;
                state.settings = [hash(&settings_payload(c)), hash(r)];
            }
            if c.account.user != user {
                c.account = SyncState { user: user.into(), ..Default::default() };
            }
            c.account.projects = state.projects.clone();
            c.account.settings = state.settings.clone();
            c.account.changed = state.changed.clone();
            c.account.prefer.clear();
            Ok(())
        })?;
    }
    Ok(out)
}

/// Two-way sync of the profiles, and of each one's projects and settings, with the account. Returns, for the profile in
/// use, the account's projects that aren't on this computer, to clone, and the conflicts the user picks a side of;
/// the question on the profiles when they differ from the account's; and when the account's copy was last saved.
pub async fn sync(k: &Gitnetix) -> Result<Value> {
    let _turn = SYNCING.lock().await;
    sync_now(k).await
}

/// One sync, settle or profiles answer at a time: two at once would each make the profile the account added.
static SYNCING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn sync_now(k: &Gitnetix) -> Result<Value> {
    let (user, account) = unlocked().await?;
    let key = DataKey::derive(&account.secret());
    let slot = |kind: &str, name: &str| format!("{user}/{kind}/{name}");
    let mut saved = String::new();

    let mut theirs: HashMap<String, (String, Value, Value)> = HashMap::new();
    for r in call(Method::GET, "/v1/me/projects", None).await?.as_array().cloned().unwrap_or_default() {
        let (Some(id), Some(rk), Some(data)) = (r["id"].as_str(), r["key"].as_str(), r["data"].as_str()) else { continue };
        if let Some(v) = key.open(&slot("project", rk), data).ok().and_then(|p| serde_json::from_slice::<Value>(&p).ok()) {
            later(&mut saved, &r["updatedAt"]);
            theirs.insert(rk.into(), (id.into(), v, r["updatedAt"].clone()));
        }
    }
    let cfg = call(Method::GET, "/v1/me/config", None).await?;
    for entry in cfg.as_object().into_iter().flat_map(|m| m.values()) {
        later(&mut saved, &entry["updatedAt"]);
    }

    let profiles = sync_profiles(k, &user, &key, &cfg, &theirs).await?;
    let (mut conflicts, mut missing, mut pushed, mut pulled, mut settings_pulled, mut remotes) = (Vec::new(), Vec::new(), 0, 0, false, None);
    if profiles.ask.is_none() {
        let all = k.store.profiles();
        for p in &all.list {
            let Some(pk) = all.sync.keys.get(&p.id) else { continue };
            let r = sync_profile(k, &p.id, pk, &user, &key, &cfg, &theirs).await?;
            later(&mut saved, &json!(r.saved));
            (pushed, pulled) = (pushed + r.pushed, pulled + r.pulled);
            // Another profile's conflicts and projects to clone show once the user is in it.
            if p.id == all.active {
                (conflicts, missing, settings_pulled, remotes) = (r.conflicts, r.missing, r.settings_pulled, Some(r.remotes));
            }
        }
    }

    let mut state = k.store.read(|c| c.account.clone());
    if state.user != user {
        state = SyncState { user: user.clone(), ..Default::default() };
    }
    let before = state.clone();
    let projects = k.store.read(|c| c.projects.clone());
    let remotes = match remotes {
        Some(r) => r,
        None => origins(&projects).await,
    };

    // Each enterprise's policies, on the projects of its list that this computer has, and where their team activity goes.
    let mut rules: HashMap<String, Policies> = HashMap::new();
    let mut shared = BTreeMap::new();
    let mut teams: HashMap<String, Vec<crate::team::Team>> = HashMap::new();
    let me = call(Method::GET, "/v1/me", None).await?;
    for e in me["enterprises"].as_array().cloned().unwrap_or_default() {
        let (Some(id), Some(name)) = (e["id"].as_str(), e["name"].as_str()) else { continue };
        // An enterprise whose key this account doesn't hold yet sets nothing here: its list and rules can't be read.
        let Ok((epoch, keys, _)) = team_keys(id, &account).await else { continue };
        let listed = team_remotes(id, &keys).await.unwrap_or_default();
        if let Some(key) = keys.get(&epoch) {
            for (remote, repo) in &listed {
                teams.entry(remote.clone()).or_default().push(crate::team::Team { enterprise: id.into(), epoch, key: key.clone(), repo: repo.clone() });
            }
        }
        let Ok(cfg) = call(Method::GET, &format!("/v1/enterprises/{id}/config"), None).await else { continue };
        let templates: Vec<Template> = read_config(id, &keys, &cfg, "templates").unwrap_or_default();
        if !templates.is_empty() {
            let here = projects.iter().filter(|p| remotes.get(&p.id).is_some_and(|r| listed.iter().any(|(l, _)| *l == vault::normalize_remote(r)))).map(|p| p.id.clone()).collect();
            shared.insert(id.to_string(), TeamTemplates { by: name.into(), projects: here, templates });
        }
        let Ok(policies) = read_config::<Policies>(id, &keys, &cfg, "policies") else { continue };
        if !policies.any() {
            continue;
        }
        let policies = Policies { by: name.into(), ..policies };
        for (remote, _) in listed {
            let merged = match rules.remove(&remote) {
                Some(r) => r.and(&policies),
                None => policies.clone(),
            };
            rules.insert(remote, merged);
        }
    }
    state.policies = projects.iter().filter_map(|p| Some((p.id.clone(), rules.get(&vault::normalize_remote(remotes.get(&p.id)?))?.clone()))).collect();
    state.team_templates = shared;
    crate::team::set(k, &user, projects.iter().filter_map(|p| Some((p.id.clone(), teams.get(&vault::normalize_remote(remotes.get(&p.id)?))?.clone()))).collect());
    // A branch types policy is the project's list of types: the new branch dialogs offer those, and release.
    let typed: Vec<(String, Vec<String>)> = state
        .policies
        .iter()
        .filter(|(_, p)| !p.branch_types.is_empty())
        .map(|(id, p)| (id.clone(), p.branch_types.iter().cloned().chain((!p.branch_types.iter().any(|t| t == "release")).then(|| "release".to_string())).collect::<Vec<_>>()))
        .filter(|(id, types)| projects.iter().any(|p| p.id == *id && p.branch_types.list.iter().map(|t| &t.id).ne(types.iter())))
        .collect();

    if !typed.is_empty() || state != before {
        k.store.write(|c| {
            for (id, types) in &typed {
                if let Some(p) = c.projects.iter_mut().find(|p| p.id == *id) {
                    p.branch_types.list = types.iter().map(|t| crate::store::BranchType { id: t.clone(), ..Default::default() }).collect();
                }
            }
            // Only what this sync worked out: webhooks Live updates made meanwhile stay.
            if c.account.user != state.user {
                c.account = SyncState { user: state.user.clone(), ..Default::default() };
            }
            c.account.policies = state.policies.clone();
            c.account.team_templates = state.team_templates.clone();
            Ok(())
        })?;
    }
    // Live updates follow the project list, and the daily backup goes out; their trouble never fails the sync.
    if let Err(e) = crate::live::ensure(k).await {
        crate::log::error(format!("Live updates: {e}"));
    }
    if me["plan"]["id"].as_str().is_some_and(|p| p != "free") {
        if let Err(e) = crate::backup::daily(k).await {
            crate::log::error(format!("Daily backup: {e}"));
        }
    }
    Ok(json!({
        "missing": missing,
        "pushed": pushed,
        "pulled": pulled,
        "settingsPulled": settings_pulled,
        "conflicts": conflicts,
        "profiles": profiles.ask,
        "profilesAdded": profiles.added,
        "profilesRemoved": profiles.removed,
        "savedAt": (!saved.is_empty()).then_some(saved),
    }))
}

/// Ends a conflict `sync` left on `key`, "settings" or a project id: this computer's copy goes to the account
/// ("here"), the account's comes in ("server"), or `mixed`, made from both (`mix`), goes to both.
pub async fn settle(k: &Gitnetix, key: &str, keep: &str, mixed: Option<&Value>) -> Result<Value> {
    if !matches!(keep, "here" | "server" | "mixed") || (keep == "mixed") != mixed.is_some() {
        return Err(Error::Invalid(msg!("Keep what: {keep}", keep)));
    }
    let _turn = SYNCING.lock().await;
    let (user, account) = unlocked().await?;
    let dk = DataKey::derive(&account.secret());
    let slot = |kind: &str, name: &str| format!("{user}/{kind}/{name}");
    let gone = || Error::NotFound(msg!("The server's copy is gone: sync again"));
    let pk = active_key(k);
    let name = settings_key(&pk);

    if key == "settings" {
        let entry = call(Method::GET, "/v1/me/config", None).await?[&name].clone();
        if keep == "server" {
            let r = entry["data"].as_str().and_then(|d| dk.open(&slot("config", &name), d).ok()).and_then(|p| serde_json::from_slice::<Value>(&p).ok()).ok_or_else(gone)?;
            return k.store.write(|c| {
                apply_settings(c, &r)?;
                c.account.settings = [hash(&settings_payload(c)), hash(&r)];
                Ok(entry["updatedAt"].clone())
            });
        }
        if let Some(v) = mixed {
            k.store.write(|c| apply_settings(c, v))?;
        }
        let local = k.store.read(settings_payload);
        let body = json!({ "data": dk.seal(&slot("config", &name), local.to_string().as_bytes()), "version": entry["version"].as_u64().unwrap_or(0) });
        let saved = call(Method::PUT, &format!("/v1/me/config/{name}"), Some(body)).await?;
        let h = hash(&local);
        k.store.write(|c| {
            c.account.settings = [h.clone(), h];
            Ok(())
        })?;
        return Ok(saved["updatedAt"].clone());
    }

    let p = k.store.project(key)?;
    let remote = Git::new(&p.path).remote_url("origin").await?.ok_or_else(|| Error::Invalid(msg!("{name} has no origin to sync by", name = p.name)))?;
    let rk = profile_repo_key(&dk, &remote, &pk);
    if keep == "server" {
        let list = call(Method::GET, "/v1/me/projects", None).await?;
        let found = list.as_array().into_iter().flatten().find(|x| x["key"].as_str() == Some(rk.as_str())).ok_or_else(gone)?;
        let r = found["data"].as_str().and_then(|d| dk.open(&slot("project", &rk), d).ok()).and_then(|b| serde_json::from_slice::<Value>(&b).ok()).ok_or_else(gone)?;
        return k.store.write(|c| {
            let q = c.projects.iter_mut().find(|q| q.id == key).ok_or_else(|| Error::NotFound(msg!("project {key}", key)))?;
            apply_project(q, &r["settings"])?;
            let h = hash(&project_payload(q, &remote, &pk));
            c.account.projects.insert(rk.clone(), [h, hash(&r)]);
            Ok(found["updatedAt"].clone())
        });
    }
    if let Some(v) = mixed {
        k.store.write(|c| apply_project(c.projects.iter_mut().find(|q| q.id == key).ok_or_else(|| Error::NotFound(msg!("project {key}", key)))?, v))?;
    }
    let local = project_payload(&k.store.project(key)?, &remote, &pk);
    let data = dk.seal(&slot("project", &rk), local.to_string().as_bytes());
    let saved = call(Method::POST, "/v1/me/projects", Some(json!({ "key": rk, "data": data }))).await?;
    let h = hash(&local);
    k.store.write(|c| {
        c.account.projects.insert(rk.clone(), [h.clone(), h]);
        Ok(())
    })?;
    Ok(saved["updatedAt"].clone())
}

/// Answers the question `sync` asks when this computer's profiles and the account's have other names, then syncs.
/// Same-name profiles pair either way. "merge": every profile ends up on both, and the same-name ones take the
/// account's settings, as on any first sync. "server": the account's list wins: profiles only here are deleted with
/// their settings and saved tokens (their repositories stay on disk). "here": this computer's list wins: the account
/// and the other computers drop the profiles only they have. With either, the same-name profiles take that side's
/// settings and projects.
pub async fn settle_profiles(k: &Gitnetix, keep: &str) -> Result<Value> {
    if !matches!(keep, "merge" | "here" | "server") {
        return Err(Error::Invalid(msg!("Keep what: {keep}", keep)));
    }
    let _turn = SYNCING.lock().await;
    let (user, account) = unlocked().await?;
    let dk = DataKey::derive(&account.secret());
    let (list, _) = account_profiles(&user, &dk, &call(Method::GET, "/v1/me/config", None).await?);
    let all = k.store.profiles();
    let (mut keys, here_only, account_only) = pair_by_name(&all.list, &list);
    let paired: Vec<String> = keys.keys().cloned().collect();
    // Known as they are here, the account's names, avatars and colors come in; known as the account has them, this
    // computer's go out, and the account's other profiles read as deleted here.
    let mut known: Vec<SyncedProfile> = all.list.iter().filter_map(|p| Some(meta(p, keys.get(&p.id)?))).collect();
    if keep == "here" {
        known = list.clone();
    }
    if keep == "server" {
        for t in list.iter().filter(|t| account_only.contains(&t.key)) {
            let p = UserProfile { id: new_id(), name: t.name.clone(), avatar: t.avatar.clone(), hue: t.hue, ..Default::default() };
            k.store.add_profile(p.clone(), Config::default())?;
            keys.insert(p.id, t.key.clone());
        }
        if here_only.contains(&all.active) {
            let to = k.store.profiles().list.into_iter().find(|p| keys.contains_key(&p.id)).ok_or_else(|| Error::Invalid(msg!("The account has no profiles")))?;
            k.switch_profile(&to.id)?;
        }
        for id in &here_only {
            k.delete_profile(id)?;
        }
    }
    if keep != "merge" {
        for id in &paired {
            k.store.write_profile(id, |c| {
                if c.account.user != user {
                    c.account = SyncState { user: user.clone(), ..Default::default() };
                }
                c.account.prefer = keep.into();
                Ok(())
            })?;
        }
    }
    k.store.write_profile_sync(|s| *s = ProfileSync { user: user.clone(), keys, known, ..Default::default() })?;
    k.config_changed();
    let mut out = sync_now(k).await?;
    let active = k.store.profiles();
    out["active"] = to_value(active.list.into_iter().find(|p| p.id == active.active))?;
    Ok(out)
}

/// One copy made from both sides of a conflict `sync` found, by AI on the "conflict" route, for the user to look over
/// before `settle` keeps it.
pub async fn mix(k: &Gitnetix, c: &Value) -> Result<Value> {
    let settings = c["key"] == "settings";
    let what = if settings { "Gitnetix app settings".to_string() } else { format!("Gitnetix settings of the Git project {}", c["name"]) };
    let at = |v: &Value| v.as_str().unwrap_or("at an unknown time").to_string();
    let prompt = format!(
        "Two computers changed the same {what} since they last synced. Mix the two JSON copies into one: keep every change from either copy, and where both set one field differently, take the value of the newer copy.\nAnswer with the mixed JSON object only.\n\nThis computer's copy, changed {}:\n{}\n\nThe server's copy, saved {}:\n{}",
        at(&c["hereAt"]),
        c["here"],
        at(&c["serverAt"]),
        c["server"]
    );
    let r = k.store.read(|cfg| crate::ai::resolve(&cfg.ai, "conflict", None))?;
    crate::log::info(format!("Will attempt to ask AI to mix the sync conflict on {what}"));
    let out = crate::ai::complete(&r, &prompt, None).await?;
    let v: Value = match (out.find('{'), out.rfind('}')) {
        (Some(a), Some(b)) if a < b => serde_json::from_str(&out[a..=b]).map_err(|e| Error::Ai(format!("The mix isn't settings: {e}")))?,
        _ => return Err(Error::Ai("The AI answered without settings".into())),
    };
    // Tried the way `settle` applies it, so a mix that can't be kept is never offered.
    if settings {
        apply_settings(&mut Config::default(), &v)?;
    } else {
        apply_project(&mut Project::default(), &v)?;
    }
    Ok(v)
}

/// An enterprise's config value `name` from its config (the default when it set none), opened with the key of its epoch.
fn read_config<T: DeserializeOwned + Default>(enterprise: &str, keys: &BTreeMap<u64, Vec<u8>>, cfg: &Value, name: &str) -> Result<T> {
    let entry = &cfg[name];
    match (entry["epoch"].as_u64().and_then(|e| keys.get(&e)), entry["data"].as_str()) {
        (Some(root), Some(data)) => Ok(serde_json::from_slice(&DataKey::derive(root).open(&format!("{enterprise}/config/{name}"), data)?)?),
        _ => Ok(T::default()),
    }
}

/// The repositories on an enterprise's list, as `vault::normalize_remote` writes them, each with its key on the list.
async fn team_remotes(enterprise: &str, keys: &BTreeMap<u64, Vec<u8>>) -> Result<Vec<(String, String)>> {
    let list = call(Method::GET, &format!("/v1/enterprises/{enterprise}/projects"), None).await?;
    Ok(list
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| {
            let root = keys.get(&p["epoch"].as_u64()?)?;
            let rk = p["key"].as_str()?;
            let plain = DataKey::derive(root).open(&team_slot(enterprise, rk), p["data"].as_str()?).ok()?;
            Some((vault::normalize_remote(serde_json::from_slice::<Value>(&plain).ok()?["remote"].as_str()?), rk.to_string()))
        })
        .collect())
}

/// Admin: the enterprise's config value `name`, encrypted with its key. Members' apps take it in at their next sync.
async fn put_config(id: &str, name: &str, value: &impl Serialize) -> Result<()> {
    let (_, account) = unlocked().await?;
    let (epoch, keys, _) = team_keys(id, &account).await?;
    let key = DataKey::derive(keys.get(&epoch).ok_or_else(|| Error::NotConnected(msg!("this enterprise's key: another admin shares it with you first")))?);
    let data = key.seal(&format!("{id}/config/{name}"), serde_json::to_string(value)?.as_bytes());
    call(Method::PUT, &format!("/v1/enterprises/{id}/config/{name}"), Some(json!({ "data": data, "epoch": epoch }))).await?;
    Ok(())
}

/// Admin: the enterprise's policies.
pub async fn set_policies(enterprise: &str, policies: &Value) -> Result<()> {
    let mut p: Policies = serde_json::from_value(policies.clone())?;
    p.by.clear();
    put_config(hex_id(enterprise)?, "policies", &p).await
}

/// Admin: the templates `ids` shared with the enterprise's members, for the projects of its list; none stops sharing.
/// Each is this computer's copy when it has one, else the copy shared now (another admin's), so sharing again sends
/// your edits.
pub async fn set_team_templates(k: &Gitnetix, enterprise: &str, ids: &[String]) -> Result<()> {
    let id = hex_id(enterprise)?;
    let (_, account) = unlocked().await?;
    let (_, keys, _) = team_keys(id, &account).await?;
    let now: Vec<Template> = read_config(id, &keys, &call(Method::GET, &format!("/v1/enterprises/{id}/config"), None).await?, "templates")?;
    let own = k.store.read(|c| c.templates.clone());
    // On members' computers a template applies to the list's projects, which have other ids there.
    let shared: Vec<Template> = ids.iter().filter_map(|i| own.iter().chain(&now).find(|t| t.id == *i)).map(|t| Template { scope: "all".into(), ..t.clone() }).collect();
    put_config(id, "templates", &shared).await
}

/// The enterprise key of each epoch this account holds, and what the server said about them.
async fn team_keys(enterprise: &str, account: &Keys) -> Result<(u64, BTreeMap<u64, Vec<u8>>, Value)> {
    let v = call(Method::GET, &format!("/v1/enterprises/{enterprise}/keys"), None).await?;
    let mut keys = BTreeMap::new();
    for e in v["envelopes"].as_array().into_iter().flatten() {
        if let (Some(epoch), Some(Ok(k))) = (e["epoch"].as_u64(), e["envelope"].as_str().map(|s| account.open(s))) {
            keys.insert(epoch, k);
        }
    }
    Ok((v["epoch"].as_u64().unwrap_or(1), keys, v))
}

fn team_slot(enterprise: &str, rk: &str) -> String {
    format!("{enterprise}/project/{rk}")
}

/// One enterprise for its page: members, invitations (admins), team projects opened with the enterprise key, and the
/// members waiting for that key, with the fingerprint to check before giving it.
pub async fn enterprise(k: &Gitnetix, id: &str) -> Result<Value> {
    let id = hex_id(id)?;
    let (_, account) = unlocked().await?;
    let mut info = call(Method::GET, &format!("/v1/enterprises/{id}"), None).await?;
    let admin = matches!(info["role"].as_str(), Some("owner" | "admin"));
    info["members"] = call(Method::GET, &format!("/v1/enterprises/{id}/members"), None).await?;
    info["invitations"] = if admin { call(Method::GET, &format!("/v1/enterprises/{id}/invitations"), None).await? } else { json!([]) };
    let (epoch, keys, kv) = team_keys(id, &account).await?;
    // Every project opened on this computer, in this profile (closed ones too) then the others: the ones to add come from them.
    let mine = k.store.read(|c| c.projects.clone());
    let others = k.recent_projects().into_iter().map(|r| Project { id: r.path.clone(), name: r.name, path: r.path, ..Default::default() });
    let all: Vec<Project> = mine.iter().cloned().chain(others).collect();
    let urls = origins(&all).await;
    let here: HashSet<String> = mine.iter().filter_map(|p| urls.get(&p.id)).map(|u| vault::normalize_remote(u)).collect();
    let mut projects = Vec::new();
    for p in call(Method::GET, &format!("/v1/enterprises/{id}/projects"), None).await?.as_array().cloned().unwrap_or_default() {
        let opened = p["epoch"].as_u64().and_then(|e| keys.get(&e)).and_then(|root| {
            let plain = DataKey::derive(root).open(&team_slot(id, p["key"].as_str()?), p["data"].as_str()?).ok()?;
            serde_json::from_slice::<Value>(&plain).ok()
        });
        projects.push(match opened {
            Some(v) => json!({ "id": p["id"], "name": v["name"], "remote": v["remote"], "here": here.contains(&vault::normalize_remote(v["remote"].as_str().unwrap_or_default())) }),
            None => json!({ "id": p["id"], "locked": true }),
        });
    }
    // This computer's projects not on the list yet, one per repository: the ones the page offers to add.
    let mut seen: HashSet<String> = projects.iter().filter_map(|p| p["remote"].as_str()).map(vault::normalize_remote).collect();
    info["local"] = json!(all
        .iter()
        .filter_map(|p| urls.get(&p.id).filter(|u| seen.insert(vault::normalize_remote(u))).map(|u| json!({ "id": p.id, "name": p.name, "remote": vault::clean_remote(u) })))
        .collect::<Vec<_>>());
    info["projects"] = json!(projects);
    info["hasKey"] = json!(keys.contains_key(&epoch));
    let cfg = call(Method::GET, &format!("/v1/enterprises/{id}/config"), None).await?;
    info["policies"] = to_value(read_config::<Policies>(id, &keys, &cfg, "policies").unwrap_or_default())?;
    info["templates"] = to_value(read_config::<Vec<Template>>(id, &keys, &cfg, "templates").unwrap_or_default())?;
    info["waiting"] = json!(kv["waiting"].as_array().into_iter().flatten().map(|w| {
        let mut w = w.clone();
        w["fingerprint"] = json!(vault::fingerprint(w["publicKey"].as_str().unwrap_or_default()));
        w
    }).collect::<Vec<_>>());
    Ok(info)
}

/// A new enterprise with its first key, sealed to this account's own public key.
pub async fn create_enterprise(name: &str) -> Result<Value> {
    let (_, account) = unlocked().await?;
    let envelope = vault::seal(&account.public(), &vault::random32())?;
    call(Method::POST, "/v1/enterprises", Some(json!({ "name": name, "envelope": envelope }))).await
}

/// Admin: gives a member the current enterprise key, sealed to their account key, once the admin checked its fingerprint.
pub async fn share_key(enterprise: &str, member: &str, public_key: &str) -> Result<()> {
    let (enterprise, member) = (hex_id(enterprise)?, hex_id(member)?);
    let (_, account) = unlocked().await?;
    let (epoch, keys, _) = team_keys(enterprise, &account).await?;
    let key = keys.get(&epoch).ok_or_else(|| Error::NotConnected(msg!("this enterprise's key: another admin shares it with you first")))?;
    call(Method::PUT, &format!("/v1/enterprises/{enterprise}/keys/{member}"), Some(json!({ "epoch": epoch, "envelope": vault::seal(public_key, key)? }))).await?;
    Ok(())
}

/// Admin, after someone left: a new enterprise key for every member with account keys, then every team project
/// encrypted again with it, so the one who left can't open anything written from now on.
pub async fn rotate_key(enterprise: &str) -> Result<()> {
    let id = hex_id(enterprise)?;
    let (user, account) = unlocked().await?;
    let (epoch, keys, _) = team_keys(id, &account).await?;
    let fresh = vault::random32();
    let mut envelopes = vec![json!({ "userId": user, "envelope": vault::seal(&account.public(), &fresh)? })];
    for m in call(Method::GET, &format!("/v1/enterprises/{id}/members"), None).await?.as_array().cloned().unwrap_or_default() {
        if let (Some(uid), Some(pk)) = (m["userId"].as_str(), m["publicKey"].as_str()) {
            if uid != user {
                envelopes.push(json!({ "userId": uid, "envelope": vault::seal(pk, &fresh)? }));
            }
        }
    }
    call(Method::POST, &format!("/v1/enterprises/{id}/keys/rotate"), Some(json!({ "epoch": epoch + 1, "envelopes": envelopes }))).await?;
    let new = DataKey::derive(&fresh);
    for p in call(Method::GET, &format!("/v1/enterprises/{id}/projects"), None).await?.as_array().cloned().unwrap_or_default() {
        let Some(old) = p["epoch"].as_u64().and_then(|e| keys.get(&e)).map(|root| DataKey::derive(root)) else { continue };
        let (Some(pid), Some(rk), Some(data)) = (p["id"].as_str(), p["key"].as_str(), p["data"].as_str()) else { continue };
        let Ok(plain) = old.open(&team_slot(id, rk), data) else { continue };
        let v: Value = serde_json::from_slice(&plain)?;
        let nk = new.repo_key(v["remote"].as_str().unwrap_or_default());
        let body = json!({ "key": nk, "data": new.seal(&team_slot(id, &nk), &plain), "epoch": epoch + 1 });
        call(Method::PATCH, &format!("/v1/enterprises/{id}/projects/{pid}"), Some(body)).await?;
    }
    // The config (its policies) moves to the new key too.
    for (name, entry) in call(Method::GET, &format!("/v1/enterprises/{id}/config"), None).await?.as_object().cloned().unwrap_or_default() {
        let slot = format!("{id}/config/{name}");
        let Some(old) = entry["epoch"].as_u64().and_then(|e| keys.get(&e)).map(|root| DataKey::derive(root)) else { continue };
        let Some(Ok(plain)) = entry["data"].as_str().map(|d| old.open(&slot, d)) else { continue };
        let body = json!({ "data": new.seal(&slot, &plain), "epoch": epoch + 1, "version": entry["version"] });
        call(Method::PUT, &format!("/v1/enterprises/{id}/config/{name}"), Some(body)).await?;
    }
    Ok(())
}

/// Puts projects on the enterprise's list, from this computer or a Git host: each one's name and remote, nothing else,
/// so no member sets what runs on another's computer. One already on the list is skipped. Gives how many were added.
pub async fn add_team_projects(enterprise: &str, projects: &[TeamProject]) -> Result<usize> {
    let id = hex_id(enterprise)?;
    if projects.iter().any(|p| p.name.trim().is_empty() || p.remote.trim().is_empty()) {
        return Err(Error::Invalid(msg!("a team project needs a name and a remote")));
    }
    let (_, account) = unlocked().await?;
    let (epoch, keys, _) = team_keys(id, &account).await?;
    let key = DataKey::derive(keys.get(&epoch).ok_or_else(|| Error::NotConnected(msg!("this enterprise's key: an admin shares it with you first")))?);
    let list = call(Method::GET, &format!("/v1/enterprises/{id}/projects"), None).await?;
    let mut listed: HashSet<String> = list.as_array().into_iter().flatten().filter_map(|p| p["key"].as_str().map(String::from)).collect();
    let mut added = 0;
    for p in projects {
        let rk = key.repo_key(&p.remote);
        if !listed.insert(rk.clone()) {
            continue;
        }
        let plain = json!({ "name": p.name.trim(), "remote": vault::clean_remote(&p.remote) }).to_string();
        call(Method::POST, &format!("/v1/enterprises/{id}/projects"), Some(json!({ "key": rk, "data": key.seal(&team_slot(id, &rk), plain.as_bytes()), "epoch": epoch }))).await?;
        added += 1;
    }
    Ok(added)
}

/// A project to put on a team list.
#[derive(Debug, Deserialize)]
pub struct TeamProject {
    pub name: String,
    pub remote: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_second_copy_of_the_app_renews_once_the_first_is_done() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("account.lock");
        let first = take_turn(&path, std::time::Duration::ZERO).await.expect("nobody holds it");
        assert!(take_turn(&path, std::time::Duration::from_millis(200)).await.is_none(), "gives up past its wait");
        let done = tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            drop(first);
        });
        assert!(take_turn(&path, std::time::Duration::from_secs(10)).await.is_some(), "its turn once the first let go");
        done.await.unwrap();
    }

    #[test]
    fn keychain_items_of_another_server_never_share_the_installed_apps() {
        assert_eq!(item_on(TOKENS, prod_server()), "gitnetix.account");
        assert_eq!(item_on("gitnetix.device", "https://dev-api.gitnetix.app"), "gitnetix.device@https://dev-api.gitnetix.app");
        assert_ne!(item_on(PIN, "http://127.0.0.1:3000"), item_on(PIN, prod_server()));
    }

    #[test]
    fn release_builds_take_the_server_from_the_prod_env_file() {
        let url = prod_server();
        assert!(url.starts_with("https://") && !url.contains(|c: char| c.is_whitespace() || c == '"'), "{url}");
    }

    #[test]
    fn a_default_ai_changed_on_another_computer_resets_the_agent_picks() {
        use crate::store::Route;
        let pick = Route { provider: Some("copilot".into()), model: Some("claude-opus-5.5".into()), effort: Some("xhigh".into()), permission: Some("auto".into()), ultracode: Some(true), ..Default::default() };
        let mut c = Config::default();
        c.projects.push(Project { id: "only-here".into(), agent: pick.clone(), ..Default::default() });
        let mut v = settings_payload(&c);
        // The same default: the pick stays.
        apply_settings(&mut c, &v).unwrap();
        assert_eq!(c.projects[0].agent, pick);
        v["ai"]["defaultProvider"] = json!("codex");
        apply_settings(&mut c, &v).unwrap();
        assert_eq!(c.ai.default_provider, "codex");
        assert_eq!(c.projects[0].agent, Route { permission: Some("auto".into()), ultracode: Some(true), ..Default::default() });
    }

    #[test]
    fn policies_are_off_until_set_and_the_stricter_rule_wins() {
        assert!(!Policies::default().any());
        let a = Policies { by: "Acme".into(), branch_types: vec!["feat".into(), "fix".into()], agents: Some(vec!["claude".into(), "codex".into()]), ..Default::default() };
        let b = Policies { by: "Studio".into(), protected_branches: true, branch_types: vec!["fix".into(), "chore".into()], agents: Some(vec!["claude".into()]), ..Default::default() };
        let both = a.clone().and(&b);
        assert_eq!(both.by, "Acme and Studio");
        assert!(both.protected_branches && !both.signed_commits);
        assert_eq!(both.branch_types, ["fix"]);
        assert_eq!(both.agents, Some(vec!["claude".to_string()]));
        let disjoint = a.clone().and(&Policies { branch_types: vec!["docs".into()], ..Default::default() });
        assert_eq!(disjoint.branch_types, ["feat", "fix"]);
        assert_eq!(Policies::default().and(&a).agents, a.agents);
    }

    #[test]
    fn the_checks_refuse_what_the_policies_rule_out_and_name_who_asked() {
        let p = Policies { by: "Acme".into(), branch_types: vec!["feat".into(), "fix".into()], agents: Some(vec!["claude".into(), "copilot".into()]), agents_ask: true, ..Default::default() };
        assert!(check_branch_type(&p, "feat").is_ok() && check_branch_type(&p, "release").is_ok() && check_branch_type(&p, "").is_ok());
        assert!(check_branch_type(&p, "poc").unwrap_err().to_string().contains("Acme's policy: new branches are feat, fix"));
        assert!(check_agent(&p, "codex", "acceptEdits").unwrap_err().to_string().contains("agents on this project: claude, copilot"));
        assert!(check_agent(&p, "claude", "").is_err(), "Bypass");
        assert!(check_agent(&p, "claude", "acceptEdits").is_ok() && check_agent(&p, "copilot", "auto").is_ok());
        let none = Policies { agents: Some(vec![]), ..Default::default() };
        assert!(check_agent(&none, "claude", "cli").unwrap_err().to_string().contains("no agents on this project"));
        assert!(check_agent(&Policies::default(), "ollama", "").is_ok());
        let ask_only = Policies { agents_ask: true, ..Default::default() };
        assert!(check_agent(&ask_only, "ollama", "cli").is_err(), "the other CLIs can't ask");
    }

    #[test]
    fn a_worktree_belongs_to_its_main_checkout() {
        let dir = std::env::temp_dir().join(format!("gnx-main-checkout-{}", std::process::id()));
        let (main, wt) = (dir.join("repo"), dir.join("repo.feat-x"));
        std::fs::create_dir_all(main.join(".git")).unwrap();
        std::fs::create_dir_all(&wt).unwrap();
        std::fs::write(wt.join(".git"), format!("gitdir: {}/.git/worktrees/repo.feat-x\n", main.display())).unwrap();
        assert_eq!(main_checkout(&wt), main);
        assert_eq!(main_checkout(&main), main);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_server_never_gets_who_set_the_policies() {
        let p = Policies { by: "Acme".into(), protected_branches: true, ..Default::default() };
        let mut cleared = p.clone();
        cleared.by.clear();
        assert!(!serde_json::to_string(&cleared).unwrap().contains("by"));
        assert!(serde_json::to_string(&p).unwrap().contains("\"by\":\"Acme\""));
    }

    #[test]
    fn only_portable_project_settings_travel() {
        let p = Project { id: "local-id".into(), name: "api".into(), path: "/home/me/api".into(), hidden: true, ..Default::default() };
        let v = project_payload(&p, "https://x:ghp_token@github.com/acme/api.git", FIRST_KEY);
        assert!(v.get("profile").is_none(), "the first profile's projects keep their payload");
        assert_eq!(project_payload(&p, "git@github.com:acme/api.git", "w1")["profile"], "w1");
        assert_eq!(v["remote"], "https://github.com/acme/api.git");
        assert_eq!(v["name"], "api");
        for k in LOCAL_ONLY {
            assert!(v["settings"].get(*k).is_none(), "{k} must stay on this computer");
        }
        assert!(v["settings"].get("branchTypes").is_some());

        let mut here = Project { id: "mine".into(), name: "my-api".into(), path: "/work/api".into(), ..Default::default() };
        let mut theirs = v["settings"].clone();
        theirs["commit"]["autoPush"] = json!(true);
        theirs["path"] = json!("/somewhere/else");
        apply_project(&mut here, &theirs).unwrap();
        assert!(here.commit.auto_push);
        assert_eq!((here.id.as_str(), here.name.as_str(), here.path.as_str()), ("mine", "my-api", "/work/api"));
    }

    #[test]
    fn sync_takes_the_side_that_changed_and_asks_when_both_did() {
        let pair = |l: &str, t: &str| [l.to_string(), t.to_string()];
        assert_eq!(step("h1", None, None), Step::Push, "not on the account yet");
        assert_eq!(step("h1", None, Some(&pair("h0", "a0"))), Step::Push, "forgotten on the account");
        assert_eq!(step("h1", Some("a1"), None), Step::Pull, "first sync here: the account's comes in");
        assert_eq!(step("h1", Some("a1"), Some(&pair("h1", "a1"))), Step::Keep);
        assert_eq!(step("h1", Some("a2"), Some(&pair("h1", "a1"))), Step::Pull, "only the account changed");
        assert_eq!(step("h2", Some("a1"), Some(&pair("h1", "a1"))), Step::Push, "only this computer changed");
        assert_eq!(step("h2", Some("a2"), Some(&pair("h1", "a1"))), Step::Conflict, "both changed");

        let mut state = SyncState::default();
        let first = changed_at(&mut state, "settings", "h1");
        state.changed.get_mut("settings").unwrap().1 = first - 60;
        assert_eq!(changed_at(&mut state, "settings", "h1"), first - 60, "same hash, same time");
        assert!(changed_at(&mut state, "settings", "h2") >= first, "a new hash is a new change");
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        let mut saved = String::new();
        for at in [json!("2026-11-28T10:00:00.000Z"), json!(null), json!("2026-11-29T09:00:00.000Z"), json!("2026-11-27T00:00:00.000Z")] {
            later(&mut saved, &at);
        }
        assert_eq!(saved, "2026-11-29T09:00:00.000Z");
    }

    #[test]
    fn settings_carry_look_and_ai_routing_but_not_this_computers_state_or_secrets() {
        let mut c = Config::default();
        c.ui.theme = "nord".into();
        c.ui.last_project = Some("local".into());
        c.server.token = "pairing-secret".into();
        let v = settings_payload(&c);
        assert_eq!(v["ui"]["theme"], "nord");
        let text = v.to_string();
        assert!(!text.contains("pairing-secret") && !text.contains("lastProject"));

        let mut other = Config::default();
        other.ui.last_project = Some("theirs".into());
        apply_settings(&mut other, &v).unwrap();
        assert_eq!(other.ui.theme, "nord");
        assert_eq!(other.ui.last_project.as_deref(), Some("theirs"));
    }

    fn prof(id: &str, name: &str) -> UserProfile {
        UserProfile { id: id.into(), name: name.into(), ..Default::default() }
    }

    fn synced(key: &str, name: &str) -> SyncedProfile {
        SyncedProfile { key: key.into(), name: name.into(), ..Default::default() }
    }

    #[test]
    fn profiles_pair_by_name_whatever_the_case() {
        let here = [prof("default", "Personal"), prof("a1", " work "), prof("a2", "Side")];
        let account = [synced("default", "personal"), synced("k1", "Work"), synced("k2", "Job")];
        let (keys, here_only, account_only) = pair_by_name(&here, &account);
        assert_eq!(keys, BTreeMap::from([("default".to_string(), "default".to_string()), ("a1".into(), "k1".into())]));
        assert_eq!((here_only, account_only), (vec!["a2".to_string()], vec!["k2".to_string()]));
        // Two profiles of one name pair one each.
        let (keys, here_only, _) = pair_by_name(&[prof("x", "Work"), prof("y", "Work")], &[synced("k1", "Work")]);
        assert_eq!((keys.len(), here_only), (1, vec!["y".to_string()]));
    }

    #[test]
    fn the_profile_list_takes_the_side_that_changed() {
        let keys = BTreeMap::from([("default".to_string(), "default".to_string()), ("w".into(), "k1".into()), ("s".into(), "k2".into())]);
        let known = [synced("default", "Personal"), synced("k1", "Work"), synced("k2", "Side")];
        let here = [prof("default", "Personal"), prof("w", "Work"), prof("s", "Side")];
        let none = || -> String { panic!("no new profile") };
        assert_eq!(plan_profiles(&here, "default", &keys, &known, &known, none), ProfilePlan { keys: keys.clone(), ..Default::default() }, "nothing changed");

        // Renamed on another computer: renamed here. Renamed here: the account gets it.
        let account = [synced("default", "Personal"), synced("k1", "Job"), synced("k2", "Side")];
        let plan = plan_profiles(&here, "default", &keys, &account, &known, none);
        assert_eq!((plan.update, plan.push), (vec![("w".to_string(), synced("k1", "Job"))], None));
        let renamed = [prof("default", "Personal"), prof("w", "Office"), prof("s", "Side")];
        let plan = plan_profiles(&renamed, "default", &keys, &known, &known, none);
        assert_eq!(plan.push.unwrap()[1], synced("k1", "Office"));

        // Made on another computer: made here. Made here: the account gets it with a new key.
        let account = [synced("default", "Personal"), synced("k1", "Work"), synced("k2", "Side"), synced("k3", "Club")];
        let plan = plan_profiles(&here, "default", &keys, &account, &known, none);
        assert_eq!((plan.create, plan.push), (vec![synced("k3", "Club")], None));
        let more = [prof("default", "Personal"), prof("w", "Work"), prof("s", "Side"), prof("n", "New")];
        let plan = plan_profiles(&more, "default", &keys, &known, &known, || "k9".into());
        assert_eq!((plan.keys["n"].as_str(), plan.push.unwrap().last().unwrap()), ("k9", &synced("k9", "New")));

        // Deleted here: the account forgets it. Deleted on another computer: deleted here, unless it's in use here.
        let plan = plan_profiles(&here[..2], "default", &keys, &known, &known, none);
        assert_eq!((plan.forget, plan.push.unwrap().len()), (vec!["k2".to_string()], 2));
        let plan = plan_profiles(&here, "default", &keys, &known[..2], &known, none);
        assert_eq!((plan.delete, plan.push, plan.keys.contains_key("s")), (vec!["s".to_string()], None, false));
        let plan = plan_profiles(&here, "s", &keys, &known[..2], &known, none);
        assert_eq!((plan.delete.len(), plan.push.unwrap().len()), (0, 3), "in use here: back on the account");
    }

    #[test]
    fn a_kept_side_wins_every_item_that_differs() {
        assert_eq!(preferred(Step::Conflict, "here", true), Step::Push);
        assert_eq!(preferred(Step::Pull, "here", true), Step::Push);
        assert_eq!(preferred(Step::Push, "server", true), Step::Pull);
        assert_eq!(preferred(Step::Push, "server", false), Step::Push, "nothing on the account to take");
        assert_eq!(preferred(Step::Keep, "here", true), Step::Keep);
        assert_eq!(preferred(Step::Conflict, "", true), Step::Conflict);
    }

    #[test]
    fn each_profile_keeps_its_own_settings_and_projects_on_the_account() {
        assert_eq!((settings_key(FIRST_KEY), settings_key("k1")), ("settings".to_string(), "settings.k1".to_string()));
        let dk = DataKey::derive(&[7; 32]);
        let remote = "git@github.com:acme/api.git";
        assert_eq!(profile_repo_key(&dk, remote, FIRST_KEY), dk.repo_key(remote), "the first profile keeps its keys");
        assert_ne!(profile_repo_key(&dk, remote, "k1"), profile_repo_key(&dk, remote, FIRST_KEY));
        assert_eq!(profile_repo_key(&dk, remote, "k1"), profile_repo_key(&dk, "https://github.com/acme/api", "k1"));
    }

    #[test]
    fn the_git_identity_travels_without_the_signing_keys_path() {
        let mut c = Config::default();
        c.profiles = vec![crate::store::GitProfile { name: "Ann".into(), email: "ann@work.com".into(), sign: true, signing_key: Some("/home/ann/.ssh/id.pub".into()), ..Default::default() }];
        let v = settings_payload(&c);
        assert!(!v.to_string().contains("id.pub"));
        let mut other = Config::default();
        other.profiles = vec![crate::store::GitProfile { signing_key: Some("C:/keys/me.pub".into()), ..Default::default() }];
        apply_settings(&mut other, &v).unwrap();
        assert_eq!((other.profiles[0].email.as_str(), other.profiles[0].sign, other.profiles[0].signing_key.as_deref()), ("ann@work.com", true, Some("C:/keys/me.pub")));
        apply_settings(&mut other, &settings_payload(&Config::default())).unwrap();
        assert!(other.profiles.is_empty(), "none set there: the Git config decides here too");
        let mut older = settings_payload(&c);
        older.as_object_mut().unwrap().remove("git");
        apply_settings(&mut c, &older).unwrap();
        assert_eq!(c.profiles[0].name, "Ann", "an older version's copy leaves it");
    }

    #[test]
    fn shortcuts_travel_by_id_with_ctrl_and_cmd_swapped_on_a_mac() {
        assert_eq!(swap_ctrl_meta("Meta+KeyK"), "Ctrl+KeyK");
        assert_eq!(swap_ctrl_meta("Ctrl+Shift+ArrowRight"), "Shift+Meta+ArrowRight", "modifiers kept in the app's order");
        assert_eq!(swap_ctrl_meta("Alt+Shift+Meta+ArrowLeft"), "Ctrl+Alt+Shift+ArrowLeft");
        assert_eq!(swap_ctrl_meta("Ctrl+Meta+Equal"), "Ctrl+Meta+Equal");
        for k in ["Alt+Meta+ArrowRight", "Ctrl+KeyW", "Ctrl+Alt+Shift+Meta+Digit1"] {
            assert_eq!(swap_ctrl_meta(&swap_ctrl_meta(k)), k);
        }

        let view = |pairs: &[(&str, &str)]| pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect::<BTreeMap<_, _>>();
        let mut c = Config::default();
        c.ui.view = view(&[("gnx.keys.newBranch", "Ctrl+Alt+KeyB"), ("gnx.dictation.keys", "Ctrl+KeyM"), ("gnx.keys.find", ""), ("pane.width", "300")]);
        let v = settings_payload(&c);
        assert_eq!(v["shortcuts"], json!({ "newBranch": shortcut_across("Ctrl+Alt+KeyB"), "dictation": shortcut_across("Ctrl+KeyM") }), "defaults and screen state stay out");

        let mut other = Config::default();
        other.ui.view = view(&[("gnx.keys.zoomIn", "Ctrl+KeyI"), ("pane.width", "500")]);
        apply_settings(&mut other, &v).unwrap();
        assert_eq!(other.ui.view, view(&[("gnx.keys.newBranch", "Ctrl+Alt+KeyB"), ("gnx.dictation.keys", "Ctrl+KeyM"), ("pane.width", "500")]), "reset there resets here, screen state stays");
        assert_eq!(settings_payload(&other), v);

        let mut older = v.clone();
        older.as_object_mut().unwrap().remove("shortcuts");
        apply_settings(&mut other, &older).unwrap();
        assert_eq!(other.ui.view["gnx.keys.newBranch"], "Ctrl+Alt+KeyB", "an older version's copy leaves them");
    }

}
