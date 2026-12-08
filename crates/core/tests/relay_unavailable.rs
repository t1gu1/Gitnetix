//! A relay whose server restarts behind its proxy, as on each deploy: the handshake gets 502 Bad Gateway for a few
//! seconds. Before, the first 502 of each app run went to the log as an error, so every deploy came back as error
//! reports from the computers on the relay. Now it is an info line once per outage, and an error only past a minute.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use gitnetix_core::{live, secrets, Gitnetix};
use serde_json::json;
use tokio::io::AsyncWriteExt;

/// The relay: 502 twice, then a socket it closes at once, then 502 again. `tries` counts the handshakes.
async fn server(tries: Arc<AtomicUsize>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let api = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        loop {
            let (mut sock, _) = listener.accept().await.unwrap();
            if tries.fetch_add(1, Ordering::SeqCst) == 2 {
                let mut ws = tokio_tungstenite::accept_async(sock).await.unwrap();
                // The app's first ping goes out at once: closed before it, the app would send it after the close. Its pong
                // goes out before the close too.
                let _ = ws.next().await;
                let _ = ws.flush().await;
                let _ = ws.close(None).await;
                // Until the app answers the close, so it ends the session as a clean close.
                while let Some(Ok(_)) = ws.next().await {}
                continue;
            }
            // What Caddy answers while its upstream is down.
            let _ = sock.write_all(b"HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").await;
        }
    });
    api
}

#[tokio::test]
async fn a_restarting_relay_is_an_info_line_per_outage_not_an_error() {
    let tries = Arc::new(AtomicUsize::new(0));
    let api = server(tries.clone()).await;
    // This file is its own test process: nothing else reads the server's address meanwhile.
    std::env::set_var("GITNETIX_API_URL", &api);
    let dir = tempfile::tempdir().unwrap();
    let k = Gitnetix::open(dir.path()).unwrap();
    let far = chrono::Utc::now().timestamp() + 3600;
    secrets::set(&format!("gitnetix.account@{api}"), &json!({ "access": "gnxa_test", "refresh": "gnxr_test", "expires": far }).to_string()).unwrap();
    secrets::set(&format!("gitnetix.device@{api}"), &json!({ "id": "0123456789abcdef01234567", "token": "gnxd_test" }).to_string()).unwrap();
    k.store.set_relay(|r| r.live = true).unwrap();
    live::wake(&k);

    // Tries at about 0, 1, 3 (the socket) and 4 seconds.
    for _ in 0..100 {
        if tries.load(Ordering::SeqCst) >= 4 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(tries.load(Ordering::SeqCst) >= 4, "the app tried again after each 502");
    tokio::time::sleep(Duration::from_millis(300)).await;

    let log = std::fs::read_to_string(dir.path().join("logs").join("gitnetix.log")).unwrap_or_default();
    let live: Vec<&str> = log.lines().filter(|l| l.contains("Live updates")).collect();
    assert!(!live.iter().any(|l| l.contains("ERROR")), "no error for a relay back within seconds: {live:#?}");
    let said = live.iter().filter(|l| l.contains("the relay is unavailable: 502 Bad Gateway")).count();
    assert_eq!(said, 2, "an info line for each outage, the one before the socket and the one after: {live:#?}");
}
