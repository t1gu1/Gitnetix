//! Anonymous usage statistics, sent to the Gitnetix server (`POST /v1/usage`) to count who uses the app and how.
//! Each event is this install's random id (`Config::usage_id`), the OS, when, an action and where the user was (`view`).
//! With Usage statistics off (`UiPrefs::usage_stats`), only `open-app` still goes.

use crate::app::Gitnetix;
use crate::error::Result;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const OPEN: &str = "open-app";
pub const QUIT: &str = "quit-app";
/// Events kept while the server can't be reached; past this, the newest are dropped.
const MAX_QUEUE: usize = 500;
/// The most events the server takes in one request.
const BATCH: usize = 100;
const EVERY: Duration = Duration::from_secs(60);

/// Events waiting to be sent, oldest first.
#[derive(Default)]
pub struct Usage(Mutex<Vec<Value>>);

/// Queues one event. Every event but `open-app` waits for Usage statistics to be on.
pub fn track(k: &Gitnetix, action: &str, view: Option<&str>) {
    if action != OPEN && !k.store.read(|c| c.ui.usage_stats) {
        return;
    }
    let mut q = k.usage.0.lock().unwrap();
    if q.len() < MAX_QUEUE {
        q.push(json!({ "action": cut(action, 80), "view": view.map(|v| cut(v, 120)), "at": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true) }));
    }
}

/// Sends `open-app`, then what is queued every minute while the app runs. The desktop app starts it: tests and the
/// headless server never do, so they send nothing.
pub async fn run(k: Arc<Gitnetix>) {
    track(&k, OPEN, None);
    loop {
        send(&k).await;
        tokio::time::sleep(EVERY).await;
    }
}

/// `quit-app` and whatever is still queued, two seconds at most: the app is closing.
pub async fn quit(k: &Gitnetix) {
    track(k, QUIT, None);
    let _ = tokio::time::timeout(Duration::from_secs(2), send(k)).await;
}

/// This install's id, made on first use and kept in the config.
fn install_id(k: &Gitnetix) -> Result<String> {
    let id = k.store.read(|c| c.usage_id.clone());
    if !id.is_empty() {
        return Ok(id);
    }
    k.store.write(|c| {
        if c.usage_id.is_empty() {
            c.usage_id = uuid::Uuid::new_v4().to_string();
        }
        Ok(c.usage_id.clone())
    })
}

/// Sends the queue in batches. Events the server can't take now go back to the front, for the next try.
async fn send(k: &Gitnetix) {
    loop {
        let batch: Vec<Value> = {
            let mut q = k.usage.0.lock().unwrap();
            let n = q.len().min(BATCH);
            q.drain(..n).collect()
        };
        if batch.is_empty() {
            return;
        }
        let Ok(id) = install_id(k) else { return put_back(k, batch) };
        let body = json!({ "id": id, "os": std::env::consts::OS, "events": batch });
        let res = crate::net::client().post(format!("{}/v1/usage", crate::account::server())).timeout(Duration::from_secs(10)).json(&body).send().await;
        match res.map(|r| r.status()) {
            Ok(s) if s.is_success() => {}
            // Refused for good (malformed): the same batch would be refused again.
            Ok(s) if s.is_client_error() && s.as_u16() != 429 => {}
            _ => return put_back(k, batch),
        }
    }
}

fn put_back(k: &Gitnetix, batch: Vec<Value>) {
    let mut q = k.usage.0.lock().unwrap();
    q.splice(0..0, batch);
    q.truncate(MAX_QUEUE);
}

fn cut(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn actions(k: &Gitnetix) -> Vec<String> {
        k.usage.0.lock().unwrap().iter().map(|e| e["action"].as_str().unwrap().to_string()).collect()
    }

    #[test]
    fn only_open_app_goes_with_usage_statistics_off() {
        let dir = tempfile::tempdir().unwrap();
        let k = Gitnetix::open(dir.path()).unwrap();
        track(&k, OPEN, None);
        track(&k, "click: Commit", Some("workspace"));
        k.store.write(|c| Ok(c.ui.usage_stats = false)).unwrap();
        track(&k, "open-screen", Some("tickets"));
        track(&k, QUIT, None);
        track(&k, OPEN, None);
        assert_eq!(actions(&k), [OPEN, "click: Commit", OPEN]);
        let first = k.usage.0.lock().unwrap()[1].clone();
        assert_eq!(first["view"], "workspace");
        assert!(chrono::DateTime::parse_from_rfc3339(first["at"].as_str().unwrap()).is_ok());
    }

    #[test]
    fn the_queue_stays_bounded_and_failed_batches_go_back_first() {
        let dir = tempfile::tempdir().unwrap();
        let k = Gitnetix::open(dir.path()).unwrap();
        for i in 0..MAX_QUEUE + 10 {
            track(&k, &format!("a{i}"), None);
        }
        assert_eq!(actions(&k).len(), MAX_QUEUE);
        // A batch fails while a new event came in: the batch goes back first, and the newest event is dropped when full.
        let batch: Vec<Value> = k.usage.0.lock().unwrap().drain(..BATCH).collect();
        track(&k, "late", None);
        put_back(&k, batch);
        let a = actions(&k);
        assert_eq!((a.len(), a[0].as_str(), a[MAX_QUEUE - 1].as_str()), (MAX_QUEUE, "a0", "a499"));
    }

    #[test]
    fn the_install_id_is_made_once_and_kept() {
        let dir = tempfile::tempdir().unwrap();
        let id = install_id(&Gitnetix::open(dir.path()).unwrap()).unwrap();
        assert!(uuid::Uuid::parse_str(&id).is_ok());
        assert_eq!(install_id(&Gitnetix::open(dir.path()).unwrap()).unwrap(), id);
    }
}
