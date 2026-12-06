//! A relay that refuses this computer's device token. Phones from anywhere turn off and their pairings go only once the
//! account's own device list says this computer is gone: an account that can't answer, or one that still lists it,
//! keeps them. Before, a single 401 forgot every phone without a word in the log.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use gitnetix_core::{live, secrets, Gitnetix};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Notify;

/// What the fake account answers for its device list.
#[derive(Clone, Copy, PartialEq)]
enum Devices {
    Down,
    Listed,
    Gone,
}

const HOST: &str = "0123456789abcdef01234567";

fn http(status: &str, body: &str) -> String {
    format!("HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
}

/// The Gitnetix server: its relay refuses every token, its device list answers as `answer` says, and `asked` wakes on each.
async fn server(answer: Arc<Mutex<Devices>>, asked: Arc<Notify>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let api = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        loop {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0; 8192];
            let n = sock.read(&mut buf).await.unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let res = if req.starts_with("GET /v1/relay ") {
                http("401 Unauthorized", r#"{"code":"unauthorized","message":"Unknown or revoked device"}"#)
            } else if req.starts_with("GET /v1/devices ") {
                let a = *answer.lock().unwrap();
                asked.notify_one();
                match a {
                    Devices::Down => http("500 Internal Server Error", r#"{"code":"internal","message":"Something went wrong"}"#),
                    Devices::Listed => http("200 OK", &json!([{ "id": HOST, "kind": "host" }, { "id": "aaaaaaaaaaaaaaaaaaaaaaaa", "kind": "client", "hostId": HOST }]).to_string()),
                    Devices::Gone => http("200 OK", "[]"),
                }
            } else {
                http("404 Not Found", "{}")
            };
            let _ = sock.write_all(res.as_bytes()).await;
        }
    });
    api
}

#[tokio::test]
async fn a_refused_relay_forgets_the_phones_only_once_the_account_no_longer_lists_this_computer() {
    let answer = Arc::new(Mutex::new(Devices::Down));
    let asked = Arc::new(Notify::new());
    let api = server(answer.clone(), asked.clone()).await;
    // This file is its own test process: nothing else reads the server's address meanwhile.
    std::env::set_var("GITNETIX_API_URL", &api);
    let dir = tempfile::tempdir().unwrap();
    let k = Gitnetix::open(dir.path()).unwrap();
    // Signed in, this computer a host on that server with a phone's pairing, From anywhere and Live updates on.
    let far = chrono::Utc::now().timestamp() + 3600;
    secrets::set(&format!("gitnetix.account@{api}"), &json!({ "access": "gnxa_test", "refresh": "gnxr_test", "expires": far }).to_string()).unwrap();
    let (device, phones) = (format!("gitnetix.device@{api}"), format!("gitnetix.phones@{api}"));
    secrets::set(&device, &json!({ "id": HOST, "token": "gnxd_test" }).to_string()).unwrap();
    secrets::set(&phones, &json!({ "secret": "s", "public": "p", "phones": { "aaaaaaaaaaaaaaaaaaaaaaaa": { "key": "k", "psk": "x" } } }).to_string()).unwrap();
    k.store.set_relay(|r| (r.phones, r.live) = (true, true)).unwrap();
    live::wake(&k);

    let next_ask = || async {
        tokio::time::timeout(Duration::from_secs(20), asked.notified()).await.expect("the relay refused, so the account is asked");
        // Time for the app to act on the answer.
        tokio::time::sleep(Duration::from_millis(300)).await;
    };
    let kept = |why: &str| {
        assert!(secrets::get(&device).unwrap().is_some(), "{why}: the device stays");
        assert!(secrets::get(&phones).unwrap().is_some(), "{why}: the phones' pairings stay");
        assert!(k.store.phones() && k.store.live(), "{why}: From anywhere and Live updates stay on");
    };
    next_ask().await;
    kept("the account can't answer");
    *answer.lock().unwrap() = Devices::Listed;
    next_ask().await;
    kept("the account still lists this computer");

    // Removed from the account elsewhere, the website's device list for one.
    *answer.lock().unwrap() = Devices::Gone;
    next_ask().await;
    for _ in 0..50 {
        if secrets::get(&device).unwrap().is_none() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(secrets::get(&device).unwrap().is_none(), "the device is forgotten");
    assert!(secrets::get(&phones).unwrap().is_none(), "and its phones' pairings");
    assert!(!k.store.phones() && !k.store.live(), "From anywhere and Live updates are off");
    let log = std::fs::read_to_string(dir.path().join("logs").join("gitnetix.log")).unwrap_or_default();
    assert!(log.contains("no longer lists this computer"), "the log says why: {log}");
}
