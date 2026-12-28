//! Your phone from anywhere. Phones paired with this computer reach it through the Gitnetix relay, and every call and
//! event between them is encrypted end to end (gitnetix-relay). The server introduces a phone of the same account
//! with a single-use code. The secret in the pairing QR code, which the server never sees, proves it is the phone
//! that scanned it, and from then on its own key does. The relay socket itself is live.rs's.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine as _};
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use gitnetix_relay::{self as relay, Channel, Id, Link};
use hkdf::Hkdf;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use tokio::sync::{broadcast, mpsc};

use crate::agents::{AgentSession, AgentStatus};
use crate::error::{Error, Result};
use crate::{msg, Msg};
use crate::events::Event;
use crate::{account, live, rpc, secrets, Gitnetix};

/// The keychain item holding this computer's Noise key pair, and by device id each paired phone's key and secret. The
/// computer's, not a profile's: a phone stays paired whatever profile is in use.
const PHONES: &str = "gitnetix.phones";

/// How long the secret of the QR code shown waits for its phone after it last showed. The server's code in it lasts
/// 2 minutes and is made again meanwhile; the secret stays, so a phone that scanned the previous one still pairs.
const PENDING_FOR: Duration = Duration::from_secs(10 * 60);

#[derive(Default, Serialize, Deserialize)]
struct Saved {
    secret: String,
    public: String,
    phones: BTreeMap<String, Pin>,
    /// The messages phones left on the server that this computer already ran (`inbox`), newest last.
    #[serde(default)]
    seen: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Pin {
    key: String,
    psk: String,
    /// The keys of the phone's notifications (its browser's push subscription), which the server never gets.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    push: Option<PushKeys>,
}

#[derive(Clone, Serialize, Deserialize)]
struct PushKeys {
    p256dh: String,
    auth: String,
}

fn saved() -> Result<Saved> {
    let key = account::item(PHONES);
    // Each profile kept its own before they were the computer's: the one in use hands its pairings over.
    let _ = secrets::adopt_from_profiles(&key);
    Ok(secrets::get(&key)?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default())
}

fn keep(s: &Saved) -> Result<()> {
    secrets::set(&account::item(PHONES), &serde_json::to_string(s)?)
}

/// A phone on the relay now, halfway through its handshake or with its channel open.
enum Peer {
    Shaking { hs: Box<relay::HandshakeState>, psk: [u8; 32], new: bool },
    Open(Arc<Open>),
}

struct Open {
    id: Id,
    channel: Mutex<Channel>,
    closed: AtomicBool,
    flow: relay::Flow,
}

impl Open {
    /// Seals one message for this phone and queues its pieces, in order. False once the phone or the socket left.
    fn send(&self, v: &Value) -> bool {
        serde_json::to_vec(v).is_ok_and(|bytes| self.send_bytes(&bytes))
    }

    fn send_bytes(&self, bytes: &[u8]) -> bool {
        // Held until every piece is queued, so a call's answer and an event never mix their pieces.
        let mut ch = self.channel.lock().unwrap();
        if self.closed.load(Ordering::SeqCst) {
            return false;
        }
        match ch.seal(bytes) {
            Ok(pieces) => pieces.iter().all(|p| out(relay::frame(&self.id, relay::DATA, p))),
            Err(_) => false,
        }
    }
}

static PEERS: Mutex<BTreeMap<Id, Peer>> = Mutex::new(BTreeMap::new());
/// The secret of the QR code shown, and when it last showed.
static PENDING: Mutex<Option<([u8; 32], Instant)>> = Mutex::new(None);
/// Frames for the relay socket, while it is open.
static OUT: Mutex<Option<mpsc::UnboundedSender<Vec<u8>>>> = Mutex::new(None);

fn out(frame: Vec<u8>) -> bool {
    OUT.lock().unwrap().as_ref().is_some_and(|tx| tx.send(frame).is_ok())
}

fn peer(id: &Id) -> Option<Arc<Open>> {
    match PEERS.lock().unwrap().get(id) {
        Some(Peer::Open(o)) => Some(o.clone()),
        _ => None,
    }
}

impl Open {
    fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        self.flow.end();
    }
}

fn close(id: &Id) {
    if let Some(Peer::Open(o)) = PEERS.lock().unwrap().remove(id) {
        o.close();
    }
}

fn close_all() {
    for (_, p) in std::mem::take(&mut *PEERS.lock().unwrap()) {
        if let Peer::Open(o) = p {
            o.close();
        }
    }
}

/// Called by the relay task before it sends a frame to a phone. A piece waits until that phone has room for it. False
/// when the phone left, and the frame is dropped.
pub(crate) async fn room(f: &[u8]) -> bool {
    match relay::split(f) {
        Some((_, kind, _)) if kind != relay::DATA => true,
        Some((to, _, data)) => match peer(&to) {
            Some(o) => o.flow.room(data.len()).await,
            None => false,
        },
        None => false,
    }
}

/// The relay socket opened, and phones' frames go out through it.
pub(crate) fn attach(tx: mpsc::UnboundedSender<Vec<u8>>) {
    *OUT.lock().unwrap() = Some(tx);
}

/// The socket closed. Every phone's channel ends with it, and each phone starts its handshake again.
pub(crate) fn detach() {
    *OUT.lock().unwrap() = None;
    close_all();
}

/// A relay notice that a phone left, or that a frame for it found it gone. On connect, and when a phone leaves a message
/// while this computer is on, the messages phones left are run.
pub(crate) fn notice(k: &Arc<Gitnetix>, text: &str) {
    let v: Value = serde_json::from_str(text).unwrap_or_default();
    if v["type"] == "ready" || v["type"] == "inbox" {
        tokio::spawn(inbox(k.clone()));
    }
    if v["type"] == "offline" || v["code"] == "peer_offline" {
        if let Some(id) = v["peer"].as_str().and_then(relay::unhex) {
            close(&id);
        }
    }
}

/// A binary frame from the relay, with a phone's handshake step, a piece of its message, or how much of ours it opened.
/// Returns the acknowledgment to send at once, outside the queue, since the phone may be waiting for it.
pub(crate) fn frame(k: &Arc<Gitnetix>, raw: &[u8]) -> Option<Vec<u8>> {
    let (from, kind, data) = relay::split(raw)?;
    // Turned off while live updates keep the socket open, so the phone hears its connection ended and tries later.
    if !k.store.phones() {
        if kind == relay::HELLO1 || kind == relay::DATA {
            out(relay::frame(&from, relay::RESET, &[]));
        }
        return None;
    }
    let done = match kind {
        relay::HELLO1 => hello(from, data).map(|_| None),
        relay::HELLO3 => welcome(k, from, data).map(|_| None),
        relay::DATA => piece(k, from, data),
        relay::ACK => {
            if let Some(o) = peer(&from) {
                o.flow.acked(data);
            }
            Ok(None)
        }
        _ => Ok(None),
    };
    match done {
        Ok(ack) => ack.map(|a| relay::frame(&from, relay::ACK, &a)),
        Err(refusal) => {
            if refusal == relay::BYE {
                crate::log::info(format!("Turned away a phone that isn't paired with this computer ({})", relay::hex(&from)));
            }
            out(relay::frame(&from, refusal, &[]));
            None
        }
    }
}

/// The phone's first handshake message. A paired phone's handshake uses its own secret, a new phone the secret of the
/// QR code shown; with neither, it isn't welcome here.
fn hello(from: Id, msg: &[u8]) -> std::result::Result<(), u8> {
    let s = saved().map_err(|_| relay::RESET)?;
    let pending = PENDING.lock().unwrap().filter(|(_, at)| at.elapsed() < PENDING_FOR).map(|(psk, _)| psk);
    let (psk, new) = match s.phones.get(&relay::hex(&from)).and_then(|p| relay::key(&p.psk)) {
        Some(psk) => (psk, false),
        None => (pending.ok_or(relay::BYE)?, true),
    };
    let secret = relay::key(&s.secret).ok_or(relay::BYE)?;
    let mut hs = relay::responder(&secret, &psk).map_err(|_| relay::RESET)?;
    relay::read(&mut hs, msg).map_err(|_| relay::RESET)?;
    let reply = relay::write(&mut hs).map_err(|_| relay::RESET)?;
    // A phone back after a drop ends its old channel.
    close(&from);
    PEERS.lock().unwrap().insert(from, Peer::Shaking { hs: Box::new(hs), psk, new });
    out(relay::frame(&from, relay::HELLO2, &reply));
    Ok(())
}

/// The phone's last handshake message, with its key proven by the secret. A new phone is paired from here on, its key
/// pinned; a paired phone must show the key it paired with.
fn welcome(k: &Arc<Gitnetix>, from: Id, msg: &[u8]) -> std::result::Result<(), u8> {
    let Some(Peer::Shaking { mut hs, psk, new }) = PEERS.lock().unwrap().remove(&from) else { return Err(relay::RESET) };
    // A wrong secret fails here, for example from a phone that scanned an older QR code.
    relay::read(&mut hs, msg).map_err(|_| relay::BYE)?;
    let key = relay::remote(&hs).ok_or(relay::BYE)?;
    let id = relay::hex(&from);
    let mut s = saved().map_err(|_| relay::RESET)?;
    if new {
        s.phones.insert(id, Pin { key: relay::b64(&key), psk: relay::b64(&psk), push: None });
        keep(&s).map_err(|_| relay::RESET)?;
        *PENDING.lock().unwrap() = None;
        crate::log::info("Paired a phone. It reaches this computer from anywhere now");
    } else if s.phones.get(&id).and_then(|p| relay::key(&p.key)) != Some(key) {
        return Err(relay::BYE);
    }
    let open = Arc::new(Open { id: from, channel: Mutex::new(Channel::new(*hs).map_err(|_| relay::RESET)?), closed: AtomicBool::new(false), flow: Default::default() });
    PEERS.lock().unwrap().insert(from, Peer::Open(open.clone()));
    let _ = k.events.send(Event::PhonesChanged {});
    open.send(&json!({ "welcome": account::computer_name() }));
    forward(k.subscribe(), open);
    Ok(())
}

#[derive(Deserialize)]
struct Req {
    id: u64,
    method: String,
    #[serde(default)]
    params: Value,
}

/// A piece of a phone's message, and the acknowledgment due. A whole call runs on its own task, like the companion
/// API's, and answers when done.
fn piece(k: &Arc<Gitnetix>, from: Id, data: &[u8]) -> std::result::Result<Option<[u8; 8]>, u8> {
    let open = peer(&from).ok_or(relay::RESET)?;
    let opened = open.channel.lock().unwrap().open(data);
    let ack = open.flow.opened(data.len());
    let msg = match opened {
        Ok(Some(m)) => m,
        Ok(None) => return Ok(ack),
        Err(_) => {
            close(&from);
            return Err(relay::RESET);
        }
    };
    let Ok(req) = serde_json::from_slice::<Req>(&msg) else { return Ok(ack) };
    // The phone's own notification keys: this call needs to know which phone makes it.
    if req.method == "phones.setPush" {
        open.send(&match set_push(&relay::hex(&from), &req.params) {
            Ok(()) => json!({ "id": req.id, "result": { "ok": true } }),
            Err(e) => json!({ "id": req.id, "error": rpc::error_body(k, &e) }),
        });
        return Ok(ack);
    }
    let k = k.clone();
    tokio::spawn(async move {
        let out = rpc::call(&k, &req.method, req.params).await;
        open.send_bytes(&answer(&k, req.id, out));
    });
    Ok(ack)
}

/// What the phone gets for its call `id`. On an answer over `LARGEST` it would end its channel, and every other call with
/// it: that call alone fails instead.
fn answer(k: &Gitnetix, id: u64, out: Result<Value>) -> Vec<u8> {
    let bytes = |out: Result<Value>| {
        let v = match out {
            Ok(v) => json!({ "id": id, "result": v }),
            Err(e) => json!({ "id": id, "error": rpc::error_body(k, &e) }),
        };
        v.to_string().into_bytes()
    };
    let whole = bytes(out);
    if whole.len() <= relay::LARGEST {
        return whole;
    }
    bytes(Err(Error::Invalid(msg!("This is too big to send to a phone"))))
}

/// The engine's events go to the phone as they happen, like the companion API's event stream.
fn forward(mut rx: broadcast::Receiver<Event>, open: Arc<Open>) {
    tokio::spawn(async move {
        loop {
            let ev = match rx.recv().await {
                Ok(ev) => ev,
                // Some went past while the phone was behind: one of them may have been a project's change.
                Err(broadcast::error::RecvError::Lagged(_)) => Event::Missed {},
                Err(_) => return,
            };
            if !open.send(&json!({ "event": ev })) {
                return;
            }
        }
    });
}

/// The Account page's box: whether phones may reach this computer, and the phones paired with it.
pub async fn status(k: &Gitnetix) -> Result<Value> {
    let on = k.store.phones();
    let mut list = Vec::new();
    if let Some((host, _)) = live::stored_host() {
        let pins = saved()?.phones;
        let open: Vec<String> = PEERS.lock().unwrap().iter().filter(|(_, p)| matches!(p, Peer::Open(_))).map(|(id, _)| relay::hex(id)).collect();
        for d in account::api(Method::GET, "/v1/devices", None).await?.as_array().into_iter().flatten() {
            let id = d["id"].as_str().unwrap_or_default();
            if d["kind"] == "client" && d["hostId"].as_str() == Some(host.as_str()) {
                list.push(json!({ "id": id, "name": d["name"], "platform": d["platform"], "paired": pins.contains_key(id), "connected": open.iter().any(|o| o == id), "lastSeenAt": d["lastSeenAt"] }));
            }
        }
    }
    Ok(json!({ "on": on, "connected": on && live::is_connected(), "phones": list }))
}

/// Phones on or off, for this computer whatever profile is in use. On makes this computer a host of the account and
/// opens the relay; off closes it unless live updates keep it. Paired phones stay paired, and reach it again once it is
/// back on.
pub async fn set(k: &Gitnetix, on: bool) -> Result<Value> {
    if on {
        live::host().await?;
    }
    k.store.set_relay(|r| r.phones = on)?;
    if !on {
        close_all();
    }
    live::wake(k);
    status(k).await
}

/// What the pairing QR code holds for one more phone: the server's single-use code and this computer's secret for
/// that phone, which the server never sees.
pub async fn pair(k: &Gitnetix) -> Result<Value> {
    if !k.store.phones() {
        set(k, true).await?;
    }
    let host = live::host().await?;
    let (_, token) = live::stored_host().ok_or_else(|| Error::NotConnected(msg!("this computer as a host")))?;
    let v = account::answer(crate::net::client().post(format!("{}/v1/pairing/codes", account::server())).bearer_auth(token).send().await?).await?;
    let mut s = saved()?;
    if relay::key(&s.public).is_none() {
        let keys = relay::keys().map_err(|e| Error::Other(e.message))?;
        (s.secret, s.public) = (relay::b64(&keys.secret), relay::b64(&keys.public));
        keep(&s)?;
    }
    let psk = {
        let mut p = PENDING.lock().unwrap();
        let psk = p.filter(|(_, at)| at.elapsed() < PENDING_FOR).map(|(psk, _)| psk).unwrap_or_else(relay::random32);
        *p = Some((psk, Instant::now()));
        psk
    };
    let link = Link { api: account::server(), host, name: account::computer_name(), code: v["code"].as_str().unwrap_or_default().into(), key: relay::key(&s.public).unwrap_or_default(), psk };
    Ok(json!({ "link": link.to_string(), "expiresIn": v["expiresIn"] }))
}

/// Removes a phone from the account and from this computer. The relay drops it within 30 s.
pub async fn remove(k: &Gitnetix, id: &str) -> Result<Value> {
    match account::api(Method::DELETE, &format!("/v1/devices/{}", account::hex_id(id)?), None).await {
        Ok(_) | Err(Error::NotFound(_)) => {}
        Err(e) => return Err(e),
    }
    let mut s = saved()?;
    if s.phones.remove(id).is_some() {
        keep(&s)?;
    }
    if let Some(id) = relay::unhex(id) {
        close(&id);
    }
    status(k).await
}

/// A phone's notification keys, sent by the phone itself over its channel; none turns its notifications off.
fn set_push(phone: &str, p: &Value) -> Result<()> {
    let key = |k: &str, len: usize| p[k].as_str().map(|v| v.trim_end_matches('=')).filter(|v| B64.decode(v).is_ok_and(|b| b.len() == len)).map(String::from);
    let keys = match (key("p256dh", 65), key("auth", 16)) {
        (Some(p256dh), Some(auth)) => Some(PushKeys { p256dh, auth }),
        _ if p["p256dh"].is_null() && p["auth"].is_null() => None,
        _ => return Err(Error::Invalid(msg!("p256dh and auth: the keys of a browser's push subscription"))),
    };
    let mut s = saved()?;
    s.phones.get_mut(phone).ok_or_else(|| Error::NotFound(msg!("this phone")))?.push = keys;
    keep(&s)
}

static WATCHING: AtomicBool = AtomicBool::new(false);

/// Tells the phones that aren't connected when an agent needs them: a question to answer, its turn over, a failed run.
/// Started once, with the relay task.
pub(crate) fn watch(k: &Arc<Gitnetix>) {
    if WATCHING.swap(true, Ordering::SeqCst) {
        return;
    }
    let k = k.clone();
    let mut rx = k.subscribe();
    // Where each session stands now: what it waited for before isn't news.
    let mut last: HashMap<String, (AgentStatus, usize)> = k.agents.list().into_iter().map(|s| (s.id, (s.status, s.asks.len()))).collect();
    tokio::spawn(async move {
        loop {
            let (id, status) = match rx.recv().await {
                Ok(Event::AgentStatus { session_id, status }) => (session_id, status),
                Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => return,
            };
            let Ok(s) = k.agents.get(&id) else { continue };
            // A session new since then started running, without a word.
            let (was, asked) = last.insert(id, (status, s.asks.len())).unwrap_or((AgentStatus::Running, 0));
            let news = if s.asks.len() > asked {
                s.asks.last().map(|a| match (a.form.is_null(), a.detail.is_empty()) {
                    (false, _) => msg!("Has a question for you"),
                    (true, true) => msg!("Asks to use {tool}", tool = a.tool),
                    (true, false) => msg!("Asks to use {tool}: {detail}", tool = a.tool, detail = a.detail),
                })
            } else if status != was {
                match status {
                    AgentStatus::Waiting => Some(msg!("Waits for your review")),
                    AgentStatus::Failed => Some(msg!("Its run failed")),
                    _ => None,
                }
            } else {
                None
            };
            if let (Some(news), true) = (news, k.store.phones()) {
                // On its own task, so a slow network never makes this loop miss events.
                let k = k.clone();
                tokio::spawn(async move { notify(&k, &s, &news).await });
            }
        }
    });
}

/// One notification to each paired phone that takes them and isn't connected now. A phone the server or its browser
/// says takes none any more gets none from then on.
async fn notify(k: &Gitnetix, s: &AgentSession, news: &Msg) {
    let (Some((_, token)), Ok(saved)) = (live::stored_host(), saved()) else { return };
    let open: Vec<String> = PEERS.lock().unwrap().iter().filter(|(_, p)| matches!(p, Peer::Open(_))).map(|(id, _)| relay::hex(id)).collect();
    let project = k.store.project(&s.project_id).map(|p| p.name).unwrap_or_default();
    let cut = |t: &str, n: usize| t.chars().take(n).collect::<String>();
    let text = json!({ "title": cut(&format!("{project} · {}", s.branch), 120), "body": cut(&news.shown(&k.lang()), 300), "tag": s.id }).to_string();
    for (id, keys) in saved.phones.iter().filter(|(id, _)| !open.contains(id)).filter_map(|(id, p)| Some((id, p.push.as_ref()?))) {
        let (Ok(p256dh), Ok(auth)) = (B64.decode(&keys.p256dh), B64.decode(&keys.auth)) else { continue };
        let Ok(body) = web_push(&p256dh, &auth, text.as_bytes()) else { continue };
        let sent = crate::net::client().post(format!("{}/v1/relay/push/{id}", account::server())).bearer_auth(&token).json(&json!({ "data": B64.encode(body) })).send().await;
        match sent.map(|r| r.status()) {
            Ok(st) if st == reqwest::StatusCode::GONE || st == reqwest::StatusCode::NOT_FOUND => {
                let _ = set_push(id, &Value::Null);
            }
            Ok(st) if !st.is_success() => crate::log::error(format!("A notification for a phone: the Gitnetix server answered {st}")),
            Err(e) => crate::log::error(format!("A notification for a phone: {e}")),
            Ok(_) => {}
        }
    }
}

/// `plain` encrypted for a browser's push subscription keys (RFC 8291): the `aes128gcm` body its push service takes.
fn web_push(p256dh: &[u8], auth: &[u8], plain: &[u8]) -> Result<Vec<u8>> {
    use ring::agreement::{agree_ephemeral, EphemeralPrivateKey, UnparsedPublicKey, ECDH_P256};
    use ring::rand::SecureRandom;
    let failed = |_: ring::error::Unspecified| Error::Invalid(msg!("the phone's notification keys"));
    let rng = ring::rand::SystemRandom::new();
    let mine = EphemeralPrivateKey::generate(&ECDH_P256, &rng).map_err(failed)?;
    let public = mine.compute_public_key().map_err(failed)?;
    let mut salt = [0u8; 16];
    rng.fill(&mut salt).map_err(failed)?;
    let secret = agree_ephemeral(mine, &UnparsedPublicKey::new(&ECDH_P256, p256dh), |s| s.to_vec()).map_err(failed)?;
    Ok(seal_push(&secret, public.as_ref(), p256dh, auth, &salt, plain))
}

/// RFC 8291 after the key agreement, apart so the RFC's example checks it: one record, then the header in front.
fn seal_push(ecdh: &[u8], ours: &[u8], theirs: &[u8], auth: &[u8], salt: &[u8; 16], plain: &[u8]) -> Vec<u8> {
    let derive = |salt: &[u8], ikm: &[u8], info: &[u8], out: &mut [u8]| Hkdf::<Sha256>::new(Some(salt), ikm).expand(info, out).expect("an HKDF length under 8 KB");
    let mut ikm = [0u8; 32];
    derive(auth, ecdh, &[b"WebPush: info\0".as_slice(), theirs, ours].concat(), &mut ikm);
    let (mut cek, mut nonce) = ([0u8; 16], [0u8; 12]);
    derive(salt, &ikm, b"Content-Encoding: aes128gcm\0", &mut cek);
    derive(salt, &ikm, b"Content-Encoding: nonce\0", &mut nonce);
    // The only record, so the last: the text, then the delimiter 2.
    let mut record = [plain, &[2]].concat();
    let key = ring::aead::LessSafeKey::new(ring::aead::UnboundKey::new(&ring::aead::AES_128_GCM, &cek).expect("a 16-byte key"));
    key.seal_in_place_append_tag(ring::aead::Nonce::assume_unique_for_key(nonce), ring::aead::Aad::empty(), &mut record).expect("a record under 64 GB");
    [salt.as_slice(), &4096u32.to_be_bytes(), &[ours.len() as u8], ours, &record].concat()
}

/// How long a phone's message may wait. An older one is refused, so a copy kept on the server can't come back later.
const INBOX_FOR: i64 = 7 * 24 * 3600 * 1000;
static INBOX: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// The messages phones left on the server while this computer was away (the back-end README's "Messages for a computer
/// that is away"), one run at a time.
async fn inbox(k: Arc<Gitnetix>) {
    let _one = INBOX.lock().await;
    if let Err(e) = run_inbox(&k).await {
        crate::log::error(format!("Messages from your phones: {e}"));
    }
}

/// Each message runs once, when a phone paired here sent it less than a week ago, then leaves the server.
async fn run_inbox(k: &Arc<Gitnetix>) -> Result<()> {
    let Some((_, token)) = live::stored_host() else { return Ok(()) };
    if !k.store.phones() {
        return Ok(());
    }
    let url = format!("{}/v1/relay/inbox", account::server());
    let list = account::answer(crate::net::client().get(&url).bearer_auth(&token).send().await?).await?;
    for m in list.as_array().into_iter().flatten() {
        let (Some(id), Some(from), Some(data)) = (m["id"].as_str(), m["from"].as_str(), m["data"].as_str()) else { continue };
        let mut s = saved()?;
        let opened = s.phones.get(from).and_then(|p| relay::key(&p.psk)).and_then(|psk| open_message(&psk, data));
        match opened {
            Some(v) if fresh(&v, chrono::Utc::now().timestamp_millis()) && !s.seen.iter().any(|x| v["id"] == x.as_str()) => {
                s.seen.push(v["id"].as_str().unwrap_or_default().into());
                let over = s.seen.len().saturating_sub(500);
                s.seen.drain(..over);
                // Kept before it runs: a crash midway must not run it twice.
                keep(&s)?;
                run_message(k, &v).await;
            }
            _ => crate::log::info("Dropped a message left for this computer: not from a phone paired here, already run, or over a week old"),
        }
        account::answer(crate::net::client().delete(format!("{url}/{id}")).bearer_auth(&token).send().await?).await?;
    }
    Ok(())
}

/// The key a phone and this computer make from their pairing secret for one use, which the server never sees.
fn derived(psk: &[u8], info: &[u8]) -> [u8; 32] {
    let mut key = [0u8; 32];
    Hkdf::<Sha256>::new(None, psk).expand(info, &mut key).expect("a 32-byte key");
    key
}

/// A message from a phone, opened with its pairing secret: base64url of a 24-byte nonce, then XChaCha20-Poly1305.
fn open_message(psk: &[u8], data: &str) -> Option<Value> {
    let raw = B64.decode(data).ok()?;
    let (nonce, sealed) = raw.split_at_checked(24)?;
    let plain = XChaCha20Poly1305::new(&derived(psk, b"gitnetix inbox").into()).decrypt(XNonce::from_slice(nonce), sealed).ok()?;
    serde_json::from_slice(&plain).ok()
}

/// Under a week old, and not from the future past a day of clock difference.
fn fresh(v: &Value, now: i64) -> bool {
    v["id"].as_str().is_some_and(|id| !id.is_empty()) && v["at"].as_i64().is_some_and(|at| at > now - INBOX_FOR && at < now + 24 * 3600 * 1000)
}

/// A message to an agent, as if the phone had sent it then. Nothing else runs: a week later, another call could act on
/// what changed meanwhile.
async fn run_message(k: &Arc<Gitnetix>, v: &Value) {
    if v["method"] != "agents.message" {
        return crate::log::info(format!("Dropped a message left for this computer: {} isn't something a phone may leave", v["method"]));
    }
    match rpc::call(k, "agents.message", v["params"].clone()).await {
        Ok(_) => crate::log::info("A message your phone left while this computer was away reached its agent"),
        Err(e) => crate::log::error(format!("A message your phone left while this computer was away didn't reach its agent: {e}")),
    }
}

/// Called when this computer leaves the account. Its phones went with it, and their keys go too.
pub(crate) fn forget() {
    let _ = secrets::delete(&account::item(PHONES));
    *PENDING.lock().unwrap() = None;
    close_all();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_notification_is_encrypted_as_rfc_8291_says() {
        // RFC 8291, Appendix A.
        let b = |s: &str| B64.decode(s).unwrap();
        let salt: [u8; 16] = b("DGv6ra1nlYgDCS1FRnbzlw").try_into().unwrap();
        let ours = b("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
        let theirs = b("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4");
        let out = seal_push(&b("kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs"), &ours, &theirs, &b("BTBZMqHH6r4Tts7J_aSIgg"), &salt, b"When I grow up, I want to be a watermelon");
        assert_eq!(out[..86], b("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"));
        assert_eq!(out[86..], b("8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ"));
        // A key the browser would give: P-256 takes it, and the body fits a push service's 4096 bytes.
        assert!(web_push(&theirs, &b("BTBZMqHH6r4Tts7J_aSIgg"), &[b'x'; 3000]).unwrap().len() < 4096);
    }

    #[test]
    fn a_message_left_on_the_server_opens_with_its_phones_secret_only_and_for_a_week() {
        let psk = relay::random32();
        let now = 1_700_000_000_000;
        let leave = |psk: &[u8], v: &Value| {
            let nonce = relay::random32();
            let sealed = XChaCha20Poly1305::new(&derived(psk, b"gitnetix inbox").into()).encrypt(XNonce::from_slice(&nonce[..24]), v.to_string().as_bytes()).unwrap();
            B64.encode([&nonce[..24], &sealed].concat())
        };
        let msg = json!({ "id": "a1", "at": now, "method": "agents.message", "params": { "id": "s1", "text": "go on" } });
        let data = leave(&psk, &msg);
        assert_eq!(open_message(&psk, &data), Some(msg.clone()));
        assert_eq!(open_message(&relay::random32(), &data), None, "another phone's secret");
        let mut changed = B64.decode(&data).unwrap();
        *changed.last_mut().unwrap() ^= 1;
        assert_eq!(open_message(&psk, &B64.encode(changed)), None, "changed on the way");
        assert!(fresh(&msg, now + INBOX_FOR - 1));
        assert!(!fresh(&msg, now + INBOX_FOR + 1), "over a week old");
        assert!(!fresh(&json!({ "at": now }), now), "no id to tell a copy by");
    }

    #[test]
    fn an_answer_too_big_for_a_phone_fails_that_call_only() {
        let dir = tempfile::tempdir().unwrap();
        let k = Gitnetix::open(dir.path()).unwrap();
        let read = |out| serde_json::from_slice::<Value>(&answer(&k, 7, out)).unwrap();
        assert_eq!(read(Ok(json!("a picture"))), json!({ "id": 7, "result": "a picture" }));
        let v = read(Ok(json!("A".repeat(relay::LARGEST))));
        assert_eq!((&v["id"], v["error"]["message"].as_str().map(|m| m.contains("too big"))), (&json!(7), Some(true)), "{}", v["error"]);
    }

    /// A phone through the whole handshake and one call, frames passed by hand where the relay would.
    #[tokio::test]
    async fn a_phone_that_scanned_the_code_pairs_and_calls_and_others_are_turned_away() {
        // Secrets are kept by profile, and other tests switch the profile in use.
        let _turn = secrets::test_turn();
        let dir = tempfile::tempdir().unwrap();
        let k = Gitnetix::open(dir.path()).unwrap();
        k.store.set_relay(|r| r.phones = true).unwrap();
        let computer = relay::keys().unwrap();
        keep(&Saved { secret: relay::b64(&computer.secret), public: relay::b64(&computer.public), ..Default::default() }).unwrap();
        let psk = relay::random32();
        *PENDING.lock().unwrap() = Some((psk, Instant::now()));
        let (tx, mut rx) = mpsc::unbounded_channel();
        attach(tx);
        let phone_id: Id = [7; 12];
        // What the phone gets back, as the relay would hand it over: sender id, kind, bytes.
        let mut next = async || {
            let f = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.unwrap().unwrap();
            let (to, kind, data) = relay::split(&f).unwrap();
            assert_eq!(to, phone_id);
            (kind, data.to_vec())
        };
        let from_phone = |kind, data: &[u8]| {
            let mut f = phone_id.to_vec();
            f.push(kind);
            f.extend_from_slice(data);
            f
        };

        let phone = relay::keys().unwrap();
        let mut hs = relay::initiator(&phone.secret, &psk).unwrap();
        frame(&k, &from_phone(relay::HELLO1, &relay::write(&mut hs).unwrap()));
        let (kind, msg2) = next().await;
        assert_eq!(kind, relay::HELLO2);
        relay::read(&mut hs, &msg2).unwrap();
        assert_eq!(relay::remote(&hs), Some(computer.public), "the phone sees the key its QR code showed");
        frame(&k, &from_phone(relay::HELLO3, &relay::write(&mut hs).unwrap()));
        let mut ch = Channel::new(hs).unwrap();
        let (kind, welcome) = next().await;
        assert_eq!(kind, relay::DATA);
        assert!(serde_json::from_slice::<Value>(&ch.open(&welcome).unwrap().unwrap()).unwrap()["welcome"].is_string());
        assert!(PENDING.lock().unwrap().is_none(), "the code's secret pairs one phone only");
        assert_eq!(saved().unwrap().phones.get(&relay::hex(&phone_id)).map(|p| p.key.clone()), Some(relay::b64(&phone.public)));

        for piece in ch.seal(&serde_json::to_vec(&json!({ "id": 1, "method": "app.info" })).unwrap()).unwrap() {
            frame(&k, &from_phone(relay::DATA, &piece));
        }
        // Engine events may come first.
        let answer = loop {
            let (_, data) = next().await;
            let v: Value = serde_json::from_slice(&ch.open(&data).unwrap().unwrap()).unwrap();
            if v["id"] == 1 {
                break v;
            }
        };
        assert!(answer["result"]["version"].is_string(), "{answer}");

        // Another phone of the account, with no secret from a QR code, is turned away.
        let stranger: Id = [9; 12];
        let mut hs = relay::initiator(&relay::keys().unwrap().secret, &relay::random32()).unwrap();
        let mut f = stranger.to_vec();
        f.push(relay::HELLO1);
        f.extend_from_slice(&relay::write(&mut hs).unwrap());
        frame(&k, &f);
        let refused = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.unwrap().unwrap();
        assert_eq!(relay::split(&refused).map(|(to, kind, _)| (to, kind)), Some((stranger, relay::BYE)));
        detach();
        forget();
    }

    /// A phone `id` through the whole handshake with its own key and the secret of its pairing, frames passed by hand
    /// where the relay would. The computer's first answer: HELLO2 when it knows the phone (checked through to the
    /// welcome), BYE when it doesn't.
    async fn handshake(k: &Arc<Gitnetix>, rx: &mut mpsc::UnboundedReceiver<Vec<u8>>, id: Id, phone: &relay::Keys, psk: &[u8; 32]) -> u8 {
        // What a connection before this one left in the queue.
        while rx.try_recv().is_ok() {}
        let send = |kind, data: &[u8]| frame(k, &relay::frame(&id, kind, data));
        let mut next = async |want: &[u8]| loop {
            let f = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.unwrap().unwrap();
            match relay::split(&f) {
                Some((to, kind, data)) if to == id && want.contains(&kind) => return (kind, data.to_vec()),
                _ => continue,
            }
        };
        let mut hs = relay::initiator(&phone.secret, psk).unwrap();
        send(relay::HELLO1, &relay::write(&mut hs).unwrap());
        let (kind, msg2) = next(&[relay::HELLO2, relay::BYE, relay::RESET]).await;
        if kind != relay::HELLO2 {
            return kind;
        }
        relay::read(&mut hs, &msg2).unwrap();
        send(relay::HELLO3, &relay::write(&mut hs).unwrap());
        let mut ch = Channel::new(hs).unwrap();
        let (kind, welcome) = next(&[relay::DATA, relay::BYE, relay::RESET]).await;
        assert_eq!(kind, relay::DATA, "the computer took the phone's key");
        assert!(serde_json::from_slice::<Value>(&ch.open(&welcome).unwrap().unwrap()).unwrap()["welcome"].is_string());
        relay::HELLO2
    }

    /// This computer with From anywhere on, its Noise key made, and a QR code's secret waiting for a phone.
    fn computer(dir: &std::path::Path) -> (Arc<Gitnetix>, [u8; 32], mpsc::UnboundedReceiver<Vec<u8>>) {
        let k = Gitnetix::open(dir).unwrap();
        k.store.set_relay(|r| r.phones = true).unwrap();
        let keys = relay::keys().unwrap();
        keep(&Saved { secret: relay::b64(&keys.secret), public: relay::b64(&keys.public), ..Default::default() }).unwrap();
        let psk = relay::random32();
        *PENDING.lock().unwrap() = Some((psk, Instant::now()));
        let (tx, rx) = mpsc::unbounded_channel();
        attach(tx);
        (k, psk, rx)
    }

    fn profile(k: &Gitnetix, name: &str) -> String {
        k.create_profile(crate::store::UserProfile { name: name.into(), ..Default::default() }, None, None).unwrap().id
    }

    /// What broke pairings: paired in the first profile, then a new profile, a switch to it, and the first one
    /// deleted. The computer's key, the phone's pin and From anywhere were the profile's, so the phone was turned away
    /// and had to scan and sign in again.
    #[tokio::test]
    async fn a_paired_phone_still_reaches_the_computer_after_a_profile_switch_and_delete() {
        let _turn = secrets::test_turn();
        let dir = tempfile::tempdir().unwrap();
        let (k, psk, mut rx) = computer(dir.path());
        let (phone, id): (_, Id) = (relay::keys().unwrap(), [3; 12]);
        assert_eq!(handshake(&k, &mut rx, id, &phone, &psk).await, relay::HELLO2, "pairs");

        let t1gu1 = profile(&k, "T1Gu1");
        k.switch_profile(&t1gu1).unwrap();
        assert!(k.store.phones(), "From anywhere stays on in the new profile");
        assert_eq!(handshake(&k, &mut rx, id, &phone, &psk).await, relay::HELLO2, "known after the switch");
        k.delete_profile(crate::store::FIRST_PROFILE).unwrap();
        assert_eq!(handshake(&k, &mut rx, id, &phone, &psk).await, relay::HELLO2, "known after the first profile is gone");

        let stranger = relay::keys().unwrap();
        assert_eq!(handshake(&k, &mut rx, [4; 12], &stranger, &psk).await, relay::BYE, "the QR code's secret paired one phone only");
        detach();
        forget();
        secrets::use_profile(crate::store::FIRST_PROFILE);
    }

    /// Closing and opening the app keeps the pairing: the next run reads the same keys and From anywhere.
    #[tokio::test]
    async fn a_paired_phone_still_reaches_the_computer_after_a_restart() {
        let _turn = secrets::test_turn();
        let dir = tempfile::tempdir().unwrap();
        let (k, psk, mut rx) = computer(dir.path());
        let (phone, id): (_, Id) = (relay::keys().unwrap(), [5; 12]);
        assert_eq!(handshake(&k, &mut rx, id, &phone, &psk).await, relay::HELLO2);
        detach();
        drop(k);

        let k = Gitnetix::open(dir.path()).unwrap();
        assert!(k.store.phones(), "From anywhere is still on");
        let (tx, mut rx) = mpsc::unbounded_channel();
        attach(tx);
        assert_eq!(handshake(&k, &mut rx, id, &phone, &psk).await, relay::HELLO2);
        detach();
        forget();
    }

    /// Pairings a profile other than the first kept before they were the computer's (0.43 and older): the profile in
    /// use hands them over, so its phones keep reaching this computer after the update.
    #[tokio::test]
    async fn pairings_a_profile_kept_before_still_reach_the_computer() {
        let _turn = secrets::test_turn();
        let dir = tempfile::tempdir().unwrap();
        let (k, psk, mut rx) = computer(dir.path());
        let (phone, id): (_, Id) = (relay::keys().unwrap(), [6; 12]);
        assert_eq!(handshake(&k, &mut rx, id, &phone, &psk).await, relay::HELLO2);
        // Where 0.43 kept them: under the profile in use, here T1Gu1's, and nothing for the computer.
        let t1gu1 = profile(&k, "T1Gu1");
        let key = account::item(PHONES);
        secrets::copy(std::slice::from_ref(&key), crate::store::FIRST_PROFILE, &t1gu1, |_, _| true).unwrap();
        secrets::delete(&key).unwrap();
        k.switch_profile(&t1gu1).unwrap();

        assert_eq!(handshake(&k, &mut rx, id, &phone, &psk).await, relay::HELLO2);
        assert!(secrets::get(&key).unwrap().is_some(), "the computer's now");
        detach();
        forget();
        secrets::use_profile(crate::store::FIRST_PROFILE);
    }

    /// From anywhere is one switch for the computer: the same in every profile, a new one too, and in the next run.
    #[test]
    fn from_anywhere_is_one_switch_for_every_profile() {
        let _turn = secrets::test_turn();
        let dir = tempfile::tempdir().unwrap();
        let k = Gitnetix::open(dir.path()).unwrap();
        assert!(!k.store.phones(), "off until turned on");
        k.store.set_relay(|r| r.phones = true).unwrap();
        let work = profile(&k, "Work");
        k.switch_profile(&work).unwrap();
        assert!(k.store.phones(), "on in a new profile");
        k.store.set_relay(|r| r.phones = false).unwrap();
        k.switch_profile(crate::store::FIRST_PROFILE).unwrap();
        assert!(!k.store.phones(), "turned off in Work, off in the first profile too");
        k.store.set_relay(|r| r.phones = true).unwrap();
        k.delete_profile(&work).unwrap();
        drop(k);
        assert!(Gitnetix::open(dir.path()).unwrap().store.phones(), "kept for the next run");
        secrets::use_profile(crate::store::FIRST_PROFILE);
    }
}
