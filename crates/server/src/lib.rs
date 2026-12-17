//! Companion API: the same RPC surface as the desktop window, over HTTP on this computer.
//!
//! - `POST /rpc` `{ "method": "...", "params": {...} }` → result JSON
//! - `GET /events?token=…` → Server-Sent Events (agent logs, project changes)
//! - `GET /health` → `{ "ok": true }` (no auth, used for pairing)
//! - any other `GET` → the web UI's files, when the host provides them (no auth: the bundle holds no secrets)
//!
//! Every API call except `/health` needs `Authorization: Bearer <token>`. The
//! server listens on 127.0.0.1 only: phones reach this computer through the Gitnetix relay (gitnetix_core::live).

use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{DefaultBodyLimit, FromRequest, Query, Request, State};
use axum::http::{header, HeaderMap, StatusCode, Uri};
use axum::response::sse::{Event as SseEvent, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::Stream;
use gitnetix_core::{rpc, store::ServerConfig, ErrorBody, Gitnetix};
use hyper_util::rt::{TokioExecutor, TokioIo, TokioTimer};
use hyper_util::server::conn::auto::Builder;
use hyper_util::service::TowerToHyperService;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;
use tower_http::cors::{Any, CorsLayer};

/// Looks up a web UI file by URL path: bytes and MIME type. Lets a browser on this computer open the app from this server.
pub type Ui = Arc<dyn Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync>;

#[derive(Clone)]
struct AppState {
    k: Arc<Gitnetix>,
    ui: Option<Ui>,
}

#[derive(Deserialize)]
struct RpcReq {
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Deserialize)]
struct TokenQuery {
    token: Option<String>,
}

fn token_ok(k: &Gitnetix, given: Option<&str>) -> bool {
    let want = k.store.read(|c| c.server.token.clone());
    match given {
        // Constant-time enough for a 64-char random token compare.
        Some(g) => !want.is_empty() && g.len() == want.len() && g.bytes().zip(want.bytes()).fold(0u8, |a, (x, y)| a | (x ^ y)) == 0,
        None => false,
    }
}

fn bearer(h: &HeaderMap) -> Option<&str> {
    h.get("authorization")?.to_str().ok()?.strip_prefix("Bearer ")
}

fn unauthorized() -> Response {
    (StatusCode::UNAUTHORIZED, Json(json!({ "code": "unauthorized", "message": "Missing or wrong pairing token" }))).into_response()
}

async fn rpc_handler(State(s): State<AppState>, req: Request) -> Response {
    // The token before the body: an unpaired caller (any website, via 127.0.0.1) must not get 48 MB read and parsed.
    if !token_ok(&s.k, bearer(req.headers())) {
        return unauthorized();
    }
    // The MCP bridge asks for English: AI agents read the engine's errors in English, like every text for AI.
    let lang = req.headers().get("x-gitnetix-lang").and_then(|v| v.to_str().ok()).map(String::from);
    let req = match Json::<RpcReq>::from_request(req, &s).await {
        Ok(Json(req)) => req,
        Err(e) => return e.into_response(),
    };
    // Spawned: when the client leaves mid-request (a phone locks, a page reloads), hyper drops this handler, which would
    // kill a running git write and leave index.lock behind. The call finishes on its own task.
    let k = s.k.clone();
    match tokio::spawn(async move { rpc::call(&k, &req.method, req.params).await }).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => {
            let body = match &lang {
                Some(l) => ErrorBody::new(&e, l),
                None => rpc::error_body(&s.k, &e),
            };
            (StatusCode::BAD_REQUEST, Json(body)).into_response()
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn events_handler(
    State(s): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Result<Sse<impl Stream<Item = Result<SseEvent, Infallible>>>, Response> {
    let given = bearer(&headers).map(String::from).or(q.token);
    if !token_ok(&s.k, given.as_deref()) {
        return Err(unauthorized());
    }
    let stream = BroadcastStream::new(s.k.subscribe()).filter_map(|ev| {
        // Some went past while this client was behind: one of them may have been a project's change.
        let ev = ev.unwrap_or(gitnetix_core::Event::Missed {});
        let data = serde_json::to_string(&ev).ok()?;
        Some(Ok(SseEvent::default().data(data)))
    });
    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

async fn methods_handler(State(s): State<AppState>, headers: HeaderMap) -> Response {
    if !token_ok(&s.k, bearer(&headers)) {
        return unauthorized();
    }
    let list: Vec<Value> = rpc::METHODS.iter().map(|(m, d, p)| json!({ "method": m, "description": d, "params": p })).collect();
    Json(list).into_response()
}

async fn ui_handler(State(s): State<AppState>, uri: Uri) -> Response {
    match s.ui.as_ref().and_then(|ui| ui(uri.path())) {
        Some((bytes, mime)) => ([(header::CONTENT_TYPE, mime)], bytes).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

pub fn router(k: Arc<Gitnetix>, ui: Option<Ui>) -> Router {
    let cors = CorsLayer::new().allow_origin(Any).allow_methods(Any).allow_headers(Any);
    Router::new()
        .route("/health", get(|| async { Json(json!({ "ok": true, "app": "gitnetix", "version": env!("CARGO_PKG_VERSION") })) }))
        // Agent messages carry their attachments in base64 (the UI caps them at 25 MB).
        .route("/rpc", post(rpc_handler).layer(DefaultBodyLimit::max(48 << 20)))
        .route("/methods", get(methods_handler))
        .route("/events", get(events_handler))
        .fallback(get(ui_handler))
        .layer(cors)
        .with_state(AppState { k, ui })
}

/// Where the companion listens with these settings: this computer only.
pub fn bind_addr(cfg: &ServerConfig) -> SocketAddr {
    // Two instances on one settings folder (scripts/two-apps.mjs) share its port: each is given its own.
    let port = std::env::var("GITNETIX_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(cfg.port);
    SocketAddr::from(([127, 0, 0, 1], port))
}

/// Bind and serve until the process exits. Returns the bound address.
pub async fn spawn(k: Arc<Gitnetix>, ui: Option<Ui>) -> anyhow::Result<Option<SocketAddr>> {
    let cfg = k.store.read(|c| c.server.clone());
    if !cfg.enabled {
        return Ok(None);
    }
    let listener = tokio::net::TcpListener::bind(bind_addr(&cfg)).await?;
    let bound = listener.local_addr()?;
    let app = router(k, ui);
    tokio::spawn(async move {
        loop {
            let tcp = match listener.accept().await {
                Ok((tcp, _)) => tcp,
                Err(e) => {
                    // Out of file descriptors, say: wait instead of spinning.
                    tracing::warn!("companion accept failed: {e}");
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    continue;
                }
            };
            let app = app.clone();
            // Each connection on its own task, so a slow handshake holds up no one else.
            tokio::spawn(async move {
                // A peer that stalls (silent socket, half a handshake, half the headers) must not hold a connection
                // forever: enough of them and the app runs out of file descriptors.
                const STALL: Duration = Duration::from_secs(10);
                let mut http = Builder::new(TokioExecutor::new());
                http.http1().timer(TokioTimer::new()).header_read_timeout(STALL);
                let svc = TowerToHyperService::new(app);
                // Dropped connections are routine: nothing to report.
                let _ = http.serve_connection_with_upgrades(TokioIo::new(tcp), svc).await;
            });
        }
    });
    tracing::info!("companion API on http://{bound}");
    Ok(Some(bound))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[tokio::test]
    async fn a_client_that_leaves_does_not_cut_a_git_write_short() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        std::fs::create_dir(&repo).unwrap();
        let git = |args: &[&str]| {
            let out = std::process::Command::new("git").current_dir(&repo).args(["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
            assert!(out.status.success(), "git {args:?}");
            String::from_utf8_lossy(&out.stdout).into_owned()
        };
        git(&["init", "-q", "-b", "main"]);
        // In the repo, not only on this helper's command line: the app's own commit needs them too (CI has no global identity).
        git(&["config", "user.name", "T"]);
        git(&["config", "user.email", "t@example.com"]);
        git(&["config", "commit.gpgsign", "false"]);
        std::fs::write(repo.join("a.txt"), "a\n").unwrap();
        git(&["add", "a.txt"]);
        git(&["commit", "-qm", "first"]);
        // A slow hook: the commit still runs when the client has left.
        let hook = repo.join(".git/hooks/pre-commit");
        std::fs::write(&hook, "#!/bin/sh\nsleep 1\n").unwrap();
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(repo.join("b.txt"), "b\n").unwrap();

        let k = Gitnetix::open(&dir.path().join("home")).unwrap();
        let token = k
            .store
            .write(|c| {
                c.server.port = 0;
                Ok(c.server.token.clone())
            })
            .unwrap();
        let added = rpc::call(&k, "projects.add", json!({ "paths": [repo.to_string_lossy()] })).await.unwrap();
        let pid = added[0]["id"].as_str().unwrap().to_string();
        let addr = spawn(k.clone(), None).await.unwrap().unwrap();
        let gone = reqwest::Client::builder().timeout(std::time::Duration::from_millis(200)).build().unwrap();
        let sent = gone
            .post(format!("http://{addr}/rpc"))
            .bearer_auth(&token)
            .json(&json!({ "method": "workspace.commit", "params": { "projectId": pid, "branch": "main", "message": "second", "all": true } }))
            .send()
            .await;
        assert!(sent.is_err(), "the client gave up before the commit ended");
        for _ in 0..50 {
            if git(&["log", "--format=%s"]).lines().count() == 2 {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        panic!("the commit was cut short: {}", git(&["log", "--format=%s"]));
    }

    #[tokio::test]
    async fn every_route_but_health_needs_the_token() {
        let dir = tempfile::tempdir().unwrap();
        let k = Gitnetix::open(dir.path()).unwrap();
        let token = k
            .store
            .write(|c| {
                c.server.port = 0;
                Ok(c.server.token.clone())
            })
            .unwrap();
        let ui: Ui = Arc::new(|p| (p == "/").then(|| (b"<html>".to_vec(), "text/html".into())));
        let addr = spawn(k.clone(), Some(ui)).await.unwrap().unwrap();
        let http = reqwest::Client::new();
        let rpc = |t: Option<&str>| {
            let r = http.post(format!("http://{addr}/rpc")).json(&json!({ "method": "app.info" }));
            match t {
                Some(t) => r.bearer_auth(t),
                None => r,
            }
            .send()
        };
        let get = |path: &str| http.get(format!("http://{addr}{path}")).send();
        let code = |r: reqwest::Result<reqwest::Response>| r.unwrap().status().as_u16();

        assert_eq!(code(rpc(None).await), 401);
        // The token comes before the body: one that isn't even JSON gets 401, not the parser's 415.
        assert_eq!(code(http.post(format!("http://{addr}/rpc")).body("not json").send().await), 401);
        assert_eq!(code(rpc(Some(&"0".repeat(token.len()))).await), 401);
        assert_eq!(code(rpc(Some(&token[..token.len() - 1])).await), 401);
        assert_eq!(code(rpc(Some(&token)).await), 200);
        assert_eq!(code(get("/methods").await), 401);
        assert_eq!(code(get("/events?token=nope").await), 401);
        assert_eq!(code(get("/health").await), 200);
        assert_eq!(code(get("/").await), 200);
        assert_eq!(code(get("/missing.js").await), 404);
        assert!(addr.ip().is_loopback(), "the companion never listens on the network");

        // No token configured lets nobody in, not even an empty bearer.
        k.store
            .write(|c| {
                c.server.token.clear();
                Ok(())
            })
            .unwrap();
        assert_eq!(code(rpc(Some("")).await), 401);
    }
}
