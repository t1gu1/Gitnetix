//! A host's API that answers what a test says, and tells what it was asked.

use std::hash::{Hash, Hasher};

use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver};

/// Requests in the order they came: `GET /path?query` and the body (null without one), after `304 ` when the asker
/// already had the answer.
pub type Asked = UnboundedReceiver<(String, Value)>;

/// Serves `answer("GET /path?query", body)`, a status and its JSON, on a local port; a status of 0 leaves the request
/// without an answer. Returns the server's address.
pub async fn serve(answer: impl Fn(&str, &Value) -> (u16, Value) + Send + 'static) -> (String, Asked) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let (tx, rx) = unbounded_channel();
    tokio::spawn(async move {
        let mut unanswered = Vec::new();
        loop {
            let (mut sock, _) = listener.accept().await.unwrap();
            let (mut req, mut buf) = (Vec::new(), vec![0; 8192]);
            // Headers and body can come in separate reads.
            let (line, body, has) = loop {
                let n = sock.read(&mut buf).await.unwrap();
                req.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&req).to_string();
                let Some((head, body)) = text.split_once("\r\n\r\n") else {
                    if n == 0 {
                        break Default::default();
                    }
                    continue;
                };
                let header = |name: &str| head.lines().find_map(|l| l.to_lowercase().strip_prefix(name).map(|v| v.trim().to_string()));
                let len: usize = header("content-length:").map_or(0, |v| v.parse().unwrap());
                if n == 0 || body.len() >= len {
                    break (head.lines().next().unwrap_or("").rsplit_once(' ').map_or("", |(l, _)| l).to_string(), body.to_string(), header("if-none-match:"));
                }
            };
            let body = serde_json::from_str(&body).unwrap_or(Value::Null);
            let (status, out) = answer(&line, &body);
            let out = if out.is_null() { String::new() } else { out.to_string() };
            let mut hash = std::hash::DefaultHasher::new();
            out.hash(&mut hash);
            let etag = format!("\"{:x}\"", hash.finish());
            let same = status == 200 && has.as_ref() == Some(&etag);
            let _ = tx.send((if same { format!("304 {line}") } else { line }, body));
            if status == 0 {
                unanswered.push(sock);
                continue;
            }
            let (status, out) = if same { (304, String::new()) } else { (status, out) };
            let res = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\netag: {etag}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{out}", out.len());
            let _ = sock.write_all(res.as_bytes()).await;
        }
    });
    (url, rx)
}

/// What was asked so far.
pub fn asked(rx: &mut Asked) -> Vec<(String, Value)> {
    std::iter::from_fn(|| rx.try_recv().ok()).collect()
}
