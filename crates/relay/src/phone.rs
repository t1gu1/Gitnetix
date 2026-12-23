//! The phone's end. Pairing signs in to the account once, swaps the computer's single-use code for this phone's own
//! device token, and signs out again. From then on each call reaches the computer through the relay, encrypted end to
//! end, and the computer's events come back the same way. A phone pairs with each computer that way, with a device
//! of its own for each, and calls reach the one it switched to.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::{self, client::IntoClientRequest, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

use crate::{error, frame, hex, key, keys, split, unhex, Channel, Error, Flow, Id, Link, Pace, ACK, BYE, DATA, HELLO1, HELLO2, HELLO3, RESET};

/// What the phone keeps once paired: its own device on the account, and the computer it reaches, with that computer's
/// key from the QR code.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pairing {
    pub api: String,
    pub device: String,
    /// Opens the relay and nothing else.
    pub token: String,
    pub host: String,
    pub name: String,
    pub key: String,
    pub psk: String,
    /// This phone's own Noise key.
    pub secret: String,
}

type OnEvent = Arc<dyn Fn(Value) + Send + Sync>;
type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
/// The socket's sending half. The queue's pieces and the reader's acknowledgments both go out on it.
type Sink = Arc<tokio::sync::Mutex<SplitSink<Socket, Message>>>;

/// How long the computer has for each handshake step.
const STEP: Duration = Duration::from_secs(15);

fn lost() -> Error {
    error("unreachable", "The connection to your computer was lost. Try again")
}

fn unpaired() -> Error {
    error("not_paired", "Your computer no longer knows this phone. Pair it again")
}

/// Not "unreachable", so this phone doesn't connect back by itself and push the other device off, again and again.
fn replaced() -> Error {
    error("replaced", "Another device connected with this phone's pairing, so this one stepped back. Pair this phone again to use both")
}

fn offline(name: &str) -> Error {
    error("unreachable", format!("{} is offline. Open Gitnetix on it", if name.is_empty() { "Your computer" } else { name }))
}

/// The phone's state: the account session while pairing, the pairing once made (kept in `file`), and the connection.
pub struct Phone {
    file: PathBuf,
    on_event: OnEvent,
    /// While pairing: the server the scanned code is for, and the account session there once signed in.
    signing: Mutex<Option<(String, Option<String>)>>,
    client: Mutex<Option<Arc<Client>>>,
}

impl Phone {
    /// `dir`: the app's own folder. `on_event`: the computer's events, as its UI gets them.
    pub fn new(dir: &Path, on_event: impl Fn(Value) + Send + Sync + 'static) -> Phone {
        Phone { file: dir.join("relay.json"), on_event: Arc::new(on_event), signing: Mutex::new(None), client: Mutex::new(None) }
    }

    /// Pairs with the computer whose QR code is `link`. Without an account session yet, answers `{signIn}` with
    /// GitHub's code to enter. Poll [`Phone::sign_in_poll`], then call this again. Paired, answers `{name}`. When the
    /// computer has its 5 phones, answers `{full: {name, phones}}`: call this again with `remove`, the one picked.
    pub async fn pair(&self, link: &str, name: &str, remove: Option<&str>) -> Result<Value, Error> {
        let l = Link::parse(link).ok_or_else(|| error("invalid", "This pairing code is incomplete or not a Gitnetix one"))?;
        let held = self.signing.lock().unwrap().clone().filter(|(api, _)| *api == l.api).and_then(|(_, access)| access);
        let Some(access) = held else { return self.sign_in(&l.api).await };
        let mine = keys()?;
        let body = json!({ "code": l.code, "name": name, "platform": std::env::consts::OS, "publicKey": crate::b64(&mine.public) });
        // Room made for this phone: the one picked goes first, with this sign-in. Gone already is as good.
        let made = match remove {
            Some(id) if unhex(id).is_none() => Err(error("invalid", "Not a phone of this computer")),
            Some(id) => match call(Method::DELETE, &l.api, &format!("/v1/devices/{id}"), Some(&access), None).await {
                Err(e) if e.code != "not_found" => Err(e),
                _ => Ok(()),
            },
            None => Ok(()),
        };
        let redeemed = match made {
            Ok(()) => call(Method::POST, &l.api, "/v1/pairing/redeem", Some(&access), Some(&body)).await,
            Err(e) => Err(e),
        };
        let v = match redeemed {
            // The session ran out after 15 minutes, so sign in again.
            Err(e) if e.code == "unauthorized" => return self.sign_in(&l.api).await,
            Err(e) if e.code == "too_many_devices" => return full(&l, &access).await,
            // The server doesn't say which. The account has this computer: its 2-minute code ran out while the phone
            // signed in to GitHub, so the sign-in stays and a fresh code pairs right away. Otherwise the next code signs in again.
            Err(e) if e.code == "invalid_code" => {
                if owns(&l, &access).await {
                    return Err(error("invalid_code", "This pairing code expired while you signed in. On your computer, copy or scan a new one. You're signed in now, so it pairs right away"));
                }
                *self.signing.lock().unwrap() = None;
                return Err(error("invalid_code", "This code expired, or your computer uses another GitHub account. Scan or paste the code again, and sign in with the account your computer uses"));
            }
            r => r?,
        };
        let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
        let device = text(&v["device"]["id"]);
        let pairing = Pairing { api: l.api.clone(), device: device.clone(), token: text(&v["token"]), host: l.host.clone(), name: l.name, key: crate::b64(&l.key), psk: crate::b64(&l.psk), secret: crate::b64(&mine.secret) };
        let client = Client::new(pairing.clone(), self.on_event.clone());
        // The server names the computer that made the code, and it must be the QR code's. Then connect now, so a
        // refused handshake shows on the pairing screen. A phone that couldn't pair leaves the account again.
        let ready = if text(&v["host"]["id"]) == l.host { client.call("app.info", json!({})).await } else { Err(error("invalid", "This code was made by another computer")) };
        if let Err(e) = ready {
            client.close();
            let _ = call(Method::DELETE, &l.api, &format!("/v1/devices/{device}"), Some(&access), None).await;
            return Err(e);
        }
        let _ = call(Method::POST, &l.api, "/v1/auth/logout", Some(&access), None).await;
        *self.signing.lock().unwrap() = None;
        add(&self.file, &pairing)?;
        if let Some(old) = self.client.lock().unwrap().replace(client) {
            old.close();
        }
        Ok(json!({ "name": pairing.name }))
    }

    /// The computers paired here, `[{host, name}]`, the one calls reach first.
    pub fn list(&self) -> Value {
        load(&self.file).iter().map(|p| json!({ "host": p.host, "name": p.name })).collect()
    }

    /// Calls reach the computer `host` from now on: `{name}`.
    pub fn switch(&self, host: &str) -> Result<Value, Error> {
        let mut all = load(&self.file);
        let i = all.iter().position(|p| p.host == host).ok_or_else(|| error("not_paired", "This phone isn't paired with that computer. Scan its QR code"))?;
        all[..=i].rotate_right(1);
        save(&self.file, &all)?;
        if let Some(old) = self.client.lock().unwrap().replace(Client::new(all[0].clone(), self.on_event.clone())) {
            old.close();
        }
        Ok(json!({ "name": all[0].name }))
    }

    async fn sign_in(&self, api: &str) -> Result<Value, Error> {
        let v = call(Method::POST, api, "/v1/auth/github/device", None, None).await?;
        *self.signing.lock().unwrap() = Some((api.into(), None));
        Ok(json!({ "signIn": v }))
    }

    /// Asks the server whether the person entered the code on GitHub: `{status: pending | slowDown | done}`.
    /// Signs in without an install key, so the phone never waits for approval among the account's installs.
    pub async fn sign_in_poll(&self, device_code: &str) -> Result<Value, Error> {
        let api = self.signing.lock().unwrap().clone().map(|(api, _)| api).ok_or_else(|| error("invalid", "Scan the pairing code first"))?;
        let v = call(Method::POST, &api, "/v1/auth/github/token", None, Some(&json!({ "deviceCode": device_code }))).await?;
        Ok(match v["status"].as_str() {
            Some("ok") => {
                let access = v["accessToken"].as_str().filter(|t| !t.is_empty()).ok_or_else(|| error("http", "The Gitnetix server sent no session"))?;
                *self.signing.lock().unwrap() = Some((api, Some(access.into())));
                json!({ "status": "done" })
            }
            Some("slow_down") => json!({ "status": "slowDown", "interval": v["interval"] }),
            _ => json!({ "status": "pending" }),
        })
    }

    /// One RPC call on the paired computer.
    pub async fn call(&self, method: &str, params: Value) -> Result<Value, Error> {
        let client = {
            let mut c = self.client.lock().unwrap();
            if c.is_none() {
                *c = load(&self.file).into_iter().next().map(|p| Client::new(p, self.on_event.clone()));
            }
            c.clone()
        };
        client.ok_or_else(|| error("not_paired", "Not connected to a Gitnetix desktop"))?.call(method, params).await
    }

    /// Forgets the computer calls reach now, which keeps listing this phone until removed there. The next one paired
    /// here takes its place. Answers the computers left, as [`Phone::list`] does.
    pub fn forget(&self) -> Result<Value, Error> {
        *self.signing.lock().unwrap() = None;
        let rest: Vec<Pairing> = load(&self.file).into_iter().skip(1).collect();
        save(&self.file, &rest)?;
        if let Some(c) = self.client.lock().unwrap().take() {
            c.close();
        }
        Ok(self.list())
    }
}

/// Whether `l`'s computer is on the account signed in with `access`.
async fn owns(l: &Link, access: &str) -> bool {
    call(Method::GET, &l.api, "/v1/me/computers", Some(access), None).await.is_ok_and(|v| v.as_array().is_some_and(|cs| cs.iter().any(|c| c["id"] == l.host.as_str())))
}

/// The phones of `l`'s computer when it has as many as the server takes, for the person to pick the one to remove:
/// `{full: {name, phones}}`. The code stays good meanwhile: the server checks before it uses it up.
async fn full(l: &Link, access: &str) -> Result<Value, Error> {
    let computers = call(Method::GET, &l.api, "/v1/me/computers", Some(access), None).await?;
    let pc = computers.as_array().into_iter().flatten().find(|c| c["id"] == l.host.as_str());
    let Some(pc) = pc.filter(|c| c["phones"].is_array()) else { return Err(error("too_many_devices", "Your computer has as many phones as it can take. Remove one in its Settings, under Gitnetix account")) };
    Ok(json!({ "full": { "name": pc["name"].as_str().filter(|n| !n.is_empty()).unwrap_or(&l.name), "phones": pc["phones"] } }))
}

fn http() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    // The name the server lists the sign-in under while it lasts.
    C.get_or_init(|| reqwest::Client::builder().user_agent("Gitnetix on a phone").timeout(Duration::from_secs(30)).build().expect("an HTTP client"))
}

/// A route of the Gitnetix server, its refusals as the app's errors.
async fn call(method: Method, api: &str, path: &str, token: Option<&str>, body: Option<&Value>) -> Result<Value, Error> {
    let mut req = http().request(method, format!("{api}{path}"));
    if let Some(t) = token {
        req = req.bearer_auth(t);
    }
    if let Some(b) = body {
        req = req.json(b);
    }
    let res = req.send().await.map_err(|e| error("unreachable", format!("Can't reach {api}: {e}")))?;
    let status = res.status().as_u16();
    let v: Value = res.json().await.unwrap_or(Value::Null);
    if status < 300 {
        return Ok(v);
    }
    let code = match status {
        401 => "unauthorized",
        402 => "upgrade",
        _ => v["code"].as_str().unwrap_or("http"),
    };
    Err(error(code, v["message"].as_str().unwrap_or("The Gitnetix server refused the request")))
}

fn save(file: &Path, p: &[Pairing]) -> Result<(), Error> {
    let failed = |e: std::io::Error| error("other", format!("Can't keep the pairing: {e}"));
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(failed)?;
    }
    let tmp = file.with_extension("tmp");
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create(true).truncate(true);
    // Its token and keys are for this app alone.
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
    std::io::Write::write_all(&mut o.open(&tmp).map_err(failed)?, &serde_json::to_vec(p).unwrap_or_default()).map_err(failed)?;
    std::fs::rename(&tmp, file).map_err(failed)?;
    #[cfg(target_os = "ios")]
    no_backup(file);
    Ok(())
}

/// iOS backs up the app's folder to iCloud and to computers, and a phone restored from that copy would reach the computer
/// as this one. Android keeps the whole app out of backups in its manifest instead.
#[cfg(target_os = "ios")]
fn no_backup(file: &Path) {
    use objc2_foundation::{NSNumber, NSString, NSURLIsExcludedFromBackupKey, NSURL};
    let url = NSURL::fileURLWithPath(&NSString::from_str(&file.to_string_lossy()));
    // Safety: this key takes an NSNumber holding a boolean. On a refusal the file stays as it was, and the pairing works.
    let _ = unsafe { url.setResourceValue_forKey_error(Some(&NSNumber::new_bool(true)), NSURLIsExcludedFromBackupKey) };
}

/// Every computer paired here, the one calls reach first. The file of a phone from before it kept several holds one.
fn load(file: &Path) -> Vec<Pairing> {
    let Ok(bytes) = std::fs::read(file) else { return Vec::new() };
    serde_json::from_slice::<Vec<Pairing>>(&bytes).or_else(|_| serde_json::from_slice::<Pairing>(&bytes).map(|p| vec![p])).unwrap_or_default()
}

/// `p` first, in place of the same computer paired before: by its id, or by its key once it joined the relay anew.
fn add(file: &Path, p: &Pairing) -> Result<(), Error> {
    let mut all = load(file);
    all.retain(|o| o.host != p.host && o.key != p.key);
    all.insert(0, p.clone());
    save(file, &all)
}

/// The connection to the paired computer, made on the first call and again after a drop.
pub struct Client {
    pairing: Pairing,
    on_event: OnEvent,
    conn: tokio::sync::Mutex<Option<Arc<Conn>>>,
    closed: AtomicBool,
    /// Set once connected, so the next connection tells the UI it may have missed changes meanwhile.
    was: AtomicBool,
}

struct Conn {
    host: Id,
    /// Frames for the socket; an empty one closes it.
    out: mpsc::UnboundedSender<Vec<u8>>,
    channel: Mutex<Channel>,
    calls: Mutex<HashMap<u64, oneshot::Sender<Result<Value, Error>>>>,
    next: AtomicU64,
    dead: AtomicBool,
    flow: Flow,
}

impl Conn {
    /// Seals one message and queues its pieces, in order.
    fn send(&self, v: &Value) -> Result<(), Error> {
        let bytes = serde_json::to_vec(v).map_err(|e| error("invalid", e.to_string()))?;
        let mut ch = self.channel.lock().unwrap();
        for piece in ch.seal(&bytes)? {
            self.out.send(frame(&self.host, DATA, &piece)).map_err(|_| lost())?;
        }
        Ok(())
    }

    /// Every call still waiting gets `why`.
    fn end(&self, why: &Error) {
        self.dead.store(true, Ordering::SeqCst);
        self.flow.end();
        let _ = self.out.send(Vec::new());
        for (_, tx) in self.calls.lock().unwrap().drain() {
            let _ = tx.send(Err(why.clone()));
        }
    }
}

impl Client {
    pub fn new(pairing: Pairing, on_event: OnEvent) -> Arc<Client> {
        Arc::new(Client { pairing, on_event, conn: Default::default(), closed: AtomicBool::new(false), was: AtomicBool::new(false) })
    }

    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        if let Ok(mut c) = self.conn.try_lock() {
            if let Some(c) = c.take() {
                c.end(&lost());
            }
        }
    }

    pub async fn call(self: &Arc<Self>, method: &str, params: Value) -> Result<Value, Error> {
        let conn = self.conn().await?;
        let id = conn.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        conn.calls.lock().unwrap().insert(id, tx);
        if let Err(e) = conn.send(&json!({ "id": id, "method": method, "params": params })) {
            conn.calls.lock().unwrap().remove(&id);
            return Err(e);
        }
        rx.await.unwrap_or_else(|_| Err(lost()))
    }

    async fn conn(self: &Arc<Self>) -> Result<Arc<Conn>, Error> {
        if self.closed.load(Ordering::SeqCst) {
            return Err(unpaired());
        }
        let mut slot = self.conn.lock().await;
        if let Some(c) = slot.as_ref().filter(|c| !c.dead.load(Ordering::SeqCst)) {
            return Ok(c.clone());
        }
        let c = self.connect().await?;
        // The pairing was forgotten while this connected, so the connection ends here.
        if self.closed.load(Ordering::SeqCst) {
            c.end(&unpaired());
            return Err(unpaired());
        }
        *slot = Some(c.clone());
        if self.was.swap(true, Ordering::SeqCst) {
            (self.on_event)(json!({ "type": "missed" }));
        }
        Ok(c)
    }

    /// The socket, the handshake, and the computer's welcome.
    async fn connect(self: &Arc<Self>) -> Result<Arc<Conn>, Error> {
        let p = &self.pairing;
        let (Some(host), Some(secret), Some(psk), Some(pinned)) = (unhex(&p.host), key(&p.secret), key(&p.psk), key(&p.key)) else { return Err(unpaired()) };
        let url = format!("{}/v1/relay", p.api.replacen("http", "ws", 1));
        let mut req = url.into_client_request().map_err(|e| error("invalid", e.to_string()))?;
        req.headers_mut().insert("authorization", format!("Bearer {}", p.token).parse().map_err(|_| unpaired())?);
        // Every call waits behind this connect, which on a network that just went away hangs until TCP gives up.
        let opened = tokio::time::timeout(STEP, tokio_tungstenite::connect_async(req)).await.map_err(|_| error("unreachable", "Can't reach the Gitnetix relay. Check this phone's connection"))?;
        let (ws, _) = opened.map_err(|e| match e {
            tungstenite::Error::Http(r) if r.status() == 401 => error("not_paired", "This phone was removed from your account. Pair it again"),
            tungstenite::Error::Http(r) if r.status() == 402 => error("upgrade", "Reaching your computer from anywhere needs the Pro plan"),
            e => error("unreachable", format!("Can't reach the Gitnetix relay: {e}")),
        })?;
        let (mut sink, mut stream) = ws.split();
        let ready = timed(async {
            while let Some(m) = stream.next().await {
                if let Ok(Message::Text(t)) = m {
                    let v: Value = serde_json::from_str(t.as_str()).unwrap_or_default();
                    if v["type"] == "ready" {
                        return Ok(v);
                    }
                }
            }
            Err(lost())
        })
        .await?;
        if !ready["peers"].as_array().is_some_and(|l| l.iter().any(|d| d["id"] == p.host)) {
            return Err(offline(&p.name));
        }
        let mut hs = crate::initiator(&secret, &psk)?;
        send(&mut sink, frame(&host, HELLO1, &crate::write(&mut hs)?)).await?;
        crate::read(&mut hs, &from_host(&mut stream, host, HELLO2, &p.name).await?)?;
        // The computer must hold the key its QR code showed, or the relay put itself in the middle.
        if crate::remote(&hs) != Some(pinned) {
            return Err(error("not_paired", format!("{} answered with another key than its QR code showed. Pair it again", p.name)));
        }
        send(&mut sink, frame(&host, HELLO3, &crate::write(&mut hs)?)).await?;
        let mut channel = Channel::new(hs)?;
        if channel.open(&from_host(&mut stream, host, DATA, &p.name).await?)?.is_none() {
            return Err(lost());
        }
        let (out, rx) = mpsc::unbounded_channel();
        let conn = Arc::new(Conn { host, out, channel: Mutex::new(channel), calls: Default::default(), next: AtomicU64::new(1), dead: AtomicBool::new(false), flow: Flow::default() });
        let sink = Arc::new(tokio::sync::Mutex::new(sink));
        tokio::spawn(write_loop(sink.clone(), rx, conn.clone()));
        tokio::spawn(ping_loop(sink.clone(), conn.clone()));
        tokio::spawn(read_loop(stream, sink, conn.clone(), self.clone()));
        Ok(conn)
    }

    fn deliver(&self, conn: &Conn, msg: &[u8]) {
        let Ok(v) = serde_json::from_slice::<Value>(msg) else { return };
        if let Some(id) = v["id"].as_u64() {
            if let Some(tx) = conn.calls.lock().unwrap().remove(&id) {
                let _ = tx.send(match v.get("error") {
                    Some(e) => Err(serde_json::from_value(e.clone()).unwrap_or_else(|_| error("other", e.to_string()))),
                    None => Ok(v["result"].clone()),
                });
            }
        } else if let Some(ev) = v.get("event") {
            (self.on_event)(ev.clone());
        }
    }

    /// After a drop, connects again in the background so the computer's events come back, waiting longer each time it
    /// stays offline.
    fn revive(self: &Arc<Self>) {
        let me = Arc::downgrade(self);
        tokio::spawn(async move {
            let mut wait = 2;
            loop {
                tokio::time::sleep(Duration::from_secs(wait)).await;
                let Some(c) = me.upgrade().filter(|c| !c.closed.load(Ordering::SeqCst)) else { return };
                match c.conn().await {
                    Err(e) if e.code == "unreachable" => wait = (wait * 2).min(60),
                    _ => return,
                }
            }
        });
    }
}

async fn timed<T>(f: impl std::future::Future<Output = Result<T, Error>>) -> Result<T, Error> {
    tokio::time::timeout(STEP, f).await.unwrap_or_else(|_| Err(error("unreachable", "Your computer didn't answer")))
}

async fn send(sink: &mut SplitSink<Socket, Message>, f: Vec<u8>) -> Result<(), Error> {
    sink.send(Message::Binary(f.into())).await.map_err(|_| lost())
}

/// A notice that the computer left the relay.
fn gone(text: &str, host: &Id) -> bool {
    let v: Value = serde_json::from_str(text).unwrap_or_default();
    (v["type"] == "offline" || v["code"] == "peer_offline") && v["peer"] == hex(host)
}

/// The computer's next handshake step of kind `want`, or why none comes.
async fn from_host(stream: &mut SplitStream<Socket>, host: Id, want: u8, name: &str) -> Result<Vec<u8>, Error> {
    timed(async {
        while let Some(m) = stream.next().await {
            match m.map_err(|_| lost())? {
                Message::Binary(b) => match split(&b) {
                    Some((from, kind, data)) if from == host && kind == want => return Ok(data.to_vec()),
                    Some((from, BYE, _)) if from == host => return Err(unpaired()),
                    Some((from, RESET, _)) if from == host => return Err(lost()),
                    _ => {}
                },
                Message::Text(t) if gone(t.as_str(), &host) => return Err(offline(name)),
                Message::Close(_) => break,
                _ => {}
            }
        }
        Err(lost())
    })
    .await
}

/// Sends the queue's frames in order, each piece once the computer has room for it, all under the relay's limit.
async fn write_loop(sink: Sink, mut rx: mpsc::UnboundedReceiver<Vec<u8>>, conn: Arc<Conn>) {
    let mut pace = Pace::new();
    while let Some(f) = rx.recv().await {
        if f.is_empty() {
            let _ = sink.lock().await.send(Message::Close(None)).await;
            return;
        }
        if f.get(12) == Some(&DATA) && !conn.flow.room(f.len() - 13).await {
            return;
        }
        pace.wait(f.len()).await;
        if sink.lock().await.send(Message::Binary(f.into())).await.is_err() {
            conn.end(&lost());
            return;
        }
    }
}

/// Keeps traffic on the socket: the relay's answers to these pings show it alive in `read_loop`, and the server drops a
/// socket after 60 s without any.
async fn ping_loop(sink: Sink, conn: Arc<Conn>) {
    let mut every = tokio::time::interval(crate::PING);
    loop {
        every.tick().await;
        if conn.dead.load(Ordering::SeqCst) || sink.lock().await.send(Message::Ping(Default::default())).await.is_err() {
            return;
        }
    }
}

async fn read_loop(mut stream: SplitStream<Socket>, sink: Sink, conn: Arc<Conn>, client: Arc<Client>) {
    let why = loop {
        let Ok(next) = tokio::time::timeout(crate::SILENT, stream.next()).await else { break lost() };
        let Some(m) = next else { break lost() };
        match m {
            Ok(Message::Binary(b)) => {
                let Some((_, kind, data)) = split(&b).filter(|(from, _, _)| *from == conn.host) else { continue };
                match kind {
                    DATA => {
                        let opened = conn.channel.lock().unwrap().open(data);
                        match opened {
                            Ok(Some(msg)) => client.deliver(&conn, &msg),
                            Ok(None) => {}
                            Err(e) => break e,
                        }
                        // Straight out, not behind the queue, since the computer may be waiting for it to send more.
                        if let Some(ack) = conn.flow.opened(data.len()) {
                            let _ = sink.lock().await.send(Message::Binary(frame(&conn.host, ACK, &ack).into())).await;
                        }
                    }
                    ACK => conn.flow.acked(data),
                    BYE => break unpaired(),
                    RESET => break lost(),
                    _ => {}
                }
            }
            Ok(Message::Text(t)) if gone(t.as_str(), &conn.host) => break offline(&client.pairing.name),
            Ok(Message::Close(f)) => match f.map(|f| u16::from(f.code)) {
                Some(crate::REVOKED) => break unpaired(),
                Some(crate::REPLACED) => break replaced(),
                _ => break lost(),
            },
            Err(_) => break lost(),
            _ => {}
        }
    };
    conn.end(&why);
    if why.code == "unreachable" {
        client.revive();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of the test's own, gone after it.
    struct Dir(PathBuf);

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn dir() -> Dir {
        let r = crate::random32();
        Dir(std::env::temp_dir().join(format!("gitnetix-relay-{}", hex(&r[..12].try_into().unwrap()))))
    }

    /// What a computer's QR code gave this phone, with a relay that isn't there.
    fn pairing() -> Pairing {
        let k = || crate::b64(&crate::random32());
        Pairing { api: "http://127.0.0.1:9".into(), device: "d1".into(), token: "gnxd_test".into(), host: "0123456789abcdef01234567".into(), name: "PC".into(), key: k(), psk: k(), secret: k() }
    }

    async fn calls(p: &Phone) -> String {
        p.call("app.info", json!({})).await.unwrap_err().code
    }

    /// The phone app keeps its pairing in its own folder: the next run reads it back and goes for the relay instead of
    /// asking to pair again. Only Forget drops it.
    #[tokio::test]
    async fn the_pairing_outlives_the_app_and_only_forget_drops_it() {
        let d = dir();
        assert_eq!(calls(&Phone::new(&d.0, |_| {})).await, "not_paired", "never paired");
        save(&d.0.join("relay.json"), &[pairing()]).unwrap();
        #[cfg(unix)]
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(d.0.join("relay.json")).unwrap().permissions()) & 0o777, 0o600, "its token is this app's alone");
        let next = Phone::new(&d.0, |_| {});
        assert_eq!(calls(&next).await, "unreachable", "paired: it tries the relay");
        assert_eq!(calls(&next).await, "unreachable", "and again on the next call, still paired");
        next.forget().unwrap();
        assert_eq!(calls(&Phone::new(&d.0, |_| {})).await, "not_paired");
    }

    /// A computer with its 5 phones: pairing answers them to pick from, then removes the one picked with the pairing
    /// sign-in and redeems the same code. A stand-in for the server answers the way the real one does.
    #[tokio::test]
    async fn a_full_computer_offers_its_phones_and_pairs_once_one_goes() {
        use axum::{extract::{Path as Id, State}, http::StatusCode, routing::{delete, get, post}, Json, Router};
        type Log = Arc<Mutex<Vec<String>>>;
        let seen: Log = Default::default();
        let app = Router::new()
            .route("/v1/auth/github/device", post(|| async { Json(json!({ "deviceCode": "dc" })) }))
            .route("/v1/auth/github/token", post(|| async { Json(json!({ "status": "ok", "accessToken": "acc" })) }))
            .route(
                "/v1/pairing/redeem",
                post(|State(s): State<Log>| async move {
                    let full = !s.lock().unwrap().iter().any(|r| r.starts_with("DELETE"));
                    s.lock().unwrap().push("redeem".into());
                    // Paired the second time, as a computer other than the QR code's, so pairing stops before the relay.
                    if full { (StatusCode::CONFLICT, Json(json!({ "code": "too_many_devices", "message": "full" }))) } else { (StatusCode::OK, Json(json!({ "device": { "id": "bbbbbbbbbbbbbbbbbbbbbbb2" }, "token": "t", "host": { "id": "other" } }))) }
                }),
            )
            .route(
                "/v1/me/computers",
                get(|State(s): State<Log>| async move {
                    s.lock().unwrap().push("computers".into());
                    Json(json!([{ "id": "0123456789abcdef01234567", "name": "Office PC", "phones": [{ "id": "aaaaaaaaaaaaaaaaaaaaaaa1", "name": "Old iPhone" }] }]))
                }),
            )
            .route(
                "/v1/devices/{id}",
                delete(|State(s): State<Log>, Id(id): Id<String>| async move {
                    s.lock().unwrap().push(format!("DELETE {id}"));
                    Json(json!({ "ok": true }))
                }),
            )
            .with_state(seen.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let api = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let link = Link { api, host: "0123456789abcdef01234567".into(), name: "PC".into(), code: "CODE2345".into(), key: crate::random32(), psk: crate::random32() }.to_string();
        let d = dir();
        let p = Phone::new(&d.0, |_| {});
        assert!(p.pair(&link, "Pixel", None).await.unwrap()["signIn"].is_object());
        assert_eq!(p.sign_in_poll("dc").await.unwrap()["status"], "done");
        let full = p.pair(&link, "Pixel", None).await.unwrap();
        assert_eq!(full, json!({ "full": { "name": "Office PC", "phones": [{ "id": "aaaaaaaaaaaaaaaaaaaaaaa1", "name": "Old iPhone" }] } }));
        assert_eq!(p.pair(&link, "Pixel", Some("../me")).await.unwrap_err().code, "invalid", "only an id goes in the path");
        assert_eq!(p.pair(&link, "Pixel", Some("aaaaaaaaaaaaaaaaaaaaaaa1")).await.unwrap_err().code, "invalid");
        // The one picked goes before the same code is redeemed again; the stand-in's wrong computer then leaves again.
        assert_eq!(*seen.lock().unwrap(), ["redeem", "computers", "DELETE aaaaaaaaaaaaaaaaaaaaaaa1", "redeem", "DELETE bbbbbbbbbbbbbbbbbbbbbbb2"]);
    }

    /// A code that ran out while the phone signed in to GitHub keeps the sign-in, so a fresh code pairs without GitHub.
    /// Signed in to another account, the next code signs in again.
    #[tokio::test]
    async fn a_code_that_ran_out_during_sign_in_keeps_the_sign_in() {
        use axum::{extract::State, http::StatusCode, routing::{get, post}, Json, Router};
        type Mine = Arc<Mutex<bool>>;
        let mine: Mine = Arc::new(Mutex::new(true));
        let app = Router::new()
            .route("/v1/auth/github/device", post(|| async { Json(json!({ "deviceCode": "dc" })) }))
            .route("/v1/auth/github/token", post(|| async { Json(json!({ "status": "ok", "accessToken": "acc" })) }))
            .route(
                "/v1/pairing/redeem",
                // The old code ran out; the new one pairs as a computer other than the link's, so pairing stops before the relay.
                post(|Json(b): Json<Value>| async move {
                    if b["code"] == "OLD2345" { (StatusCode::BAD_REQUEST, Json(json!({ "code": "invalid_code", "message": "expired" }))) } else { (StatusCode::OK, Json(json!({ "device": { "id": "bbbbbbbbbbbbbbbbbbbbbbb2" }, "token": "t", "host": { "id": "other" } }))) }
                }),
            )
            .route("/v1/me/computers", get(|State(m): State<Mine>| async move { Json(if *m.lock().unwrap() { json!([{ "id": "0123456789abcdef01234567" }]) } else { json!([]) }) }))
            .route("/v1/devices/{id}", axum::routing::delete(|| async { Json(json!({ "ok": true })) }))
            .with_state(mine.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let api = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let link = |code: &str| Link { api: api.clone(), host: "0123456789abcdef01234567".into(), name: "PC".into(), code: code.into(), key: crate::random32(), psk: crate::random32() }.to_string();
        let d = dir();
        let p = Phone::new(&d.0, |_| {});
        assert!(p.pair(&link("OLD2345"), "iPad", None).await.unwrap()["signIn"].is_object());
        assert_eq!(p.sign_in_poll("dc").await.unwrap()["status"], "done");
        assert!(p.pair(&link("OLD2345"), "iPad", None).await.unwrap_err().message.contains("expired while you signed in"));
        assert_eq!(p.pair(&link("NEW2345"), "iPad", None).await.unwrap_err().code, "invalid", "the fresh code goes straight to the server");
        *mine.lock().unwrap() = false;
        assert!(p.pair(&link("OLD2345"), "iPad", None).await.unwrap_err().message.contains("another GitHub account"));
        assert!(p.pair(&link("NEW2345"), "iPad", None).await.unwrap()["signIn"].is_object(), "another account signs in again");
    }

    /// A phone paired with two computers of the account keeps both. Switching makes calls reach the other one, pairing
    /// a computer again keeps it once, and Forget drops only the one in use.
    #[tokio::test]
    async fn a_phone_keeps_each_computer_and_switches_between_them() {
        let d = dir();
        let file = d.0.join("relay.json");
        let p = Phone::new(&d.0, |_| {});
        let names = |p: &Phone| p.list().as_array().unwrap().iter().map(|c| c["name"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        let reaching = |p: &Phone| p.client.lock().unwrap().as_ref().map(|c| c.pairing.name.clone());
        // A phone from before kept its one computer as the whole file.
        let office = Pairing { name: "Office".into(), ..pairing() };
        std::fs::create_dir_all(&d.0).unwrap();
        std::fs::write(&file, serde_json::to_vec(&office).unwrap()).unwrap();
        assert_eq!(p.list(), json!([{ "host": office.host, "name": "Office" }]));
        let home = Pairing { host: "00000000000000000000000b".into(), name: "Home".into(), ..pairing() };
        add(&file, &home).unwrap();
        assert_eq!(names(&p), ["Home", "Office"], "the new one is in use");
        assert_eq!(p.switch(&office.host).unwrap(), json!({ "name": "Office" }));
        assert_eq!(names(&p), ["Office", "Home"]);
        assert_eq!(reaching(&p).as_deref(), Some("Office"));
        assert_eq!(p.switch("00000000000000000000000c").unwrap_err().code, "not_paired");
        // Home again: by its id, or by its key with the new id the relay gave it.
        add(&file, &Pairing { name: "Home PC".into(), ..home.clone() }).unwrap();
        add(&file, &Pairing { host: "00000000000000000000000d".into(), ..home.clone() }).unwrap();
        assert_eq!(names(&p), ["Home", "Office"]);
        assert_eq!(p.forget().unwrap(), json!([{ "host": office.host, "name": "Office" }]));
        assert_eq!(calls(&p).await, "unreachable", "the next one takes its place");
        assert_eq!(reaching(&p).as_deref(), Some("Office"));
        assert_eq!(p.forget().unwrap(), json!([]));
        assert_eq!(calls(&p).await, "not_paired");
    }
}
