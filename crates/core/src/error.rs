use serde::Serialize;

use crate::{i18n::Msg, msg};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("git {cmd} failed: {stderr}")]
    Git { cmd: String, stderr: String },
    #[error("not found: {0}")]
    NotFound(Msg),
    #[error("invalid input: {0}")]
    Invalid(Msg),
    /// Git refused because origin moved (a force push over commits the branch never had): the user syncs first.
    /// Logged as info: nothing in the app went wrong. The window gets it as `invalid`.
    #[error("{0}")]
    Refused(Msg),
    #[error("not connected: {0}")]
    NotConnected(Msg),
    #[error("unsupported: {0}")]
    Unsupported(Msg),
    #[error("http error: {0}")]
    Http(String),
    #[error("ai error: {0}")]
    Ai(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    /// GitHub refused a push to origin: the user can't write to `repo` (owner/repo), which they can fork instead.
    #[error("You can't push to {repo} on GitHub. Fork it to push your commits to your own copy.")]
    NoPushAccess { repo: String },
    /// A folder added as a project that holds no Git repository (its path): the app offers to create one there.
    #[error("{0} is not a Git repository")]
    NotRepo(String),
    /// Uncommitted changes a checkout would overwrite: git refused to switch.
    #[error("{0}")]
    WouldOverwrite(Msg),
    /// Conflicts nobody resolved: what ran into them was taken back, and the app offers to resolve them by hand.
    #[error("{0}")]
    OnConflicts(Msg),
    /// The Gitnetix server wants a plan (Pro or Team) for this: the app offers to subscribe.
    #[error("{0}")]
    Upgrade(Msg),
    /// The Gitnetix server refused a write made on top of something that changed since (`code`: version_conflict, stale_key...).
    #[error("{message}")]
    Conflict { code: String, message: String },
    /// The system asks the user before the app reads its keychain: the read goes on once they answer, then `Event::KeychainOpen`.
    #[error("keychain: waiting for access, answer the system prompt")]
    KeychainWait,
    #[error("{0}")]
    Other(String),
}

impl From<reqwest::Error> for Error {
    fn from(e: reqwest::Error) -> Self {
        // reqwest's own text is only "error sending request for url (…)": the cause (DNS, refused, timed out) is in its sources.
        let mut msg = e.to_string();
        let mut cause = std::error::Error::source(&e);
        while let Some(c) = cause {
            let s = c.to_string();
            if !msg.contains(&s) {
                msg = format!("{msg}: {s}");
            }
            cause = c.source();
        }
        Error::Http(msg)
    }
}

impl From<anyhow::Error> for Error {
    fn from(e: anyhow::Error) -> Self {
        Error::Other(e.to_string())
    }
}

impl Error {
    pub fn code(&self) -> &'static str {
        match self {
            Error::Git { stderr, .. } if crate::git::login_host(stderr).is_some() => "git_login",
            Error::Git { .. } => "git",
            Error::NotFound(_) => "not_found",
            Error::Invalid(_) | Error::Refused(_) => "invalid",
            Error::NotConnected(_) => "not_connected",
            Error::Unsupported(_) => "unsupported",
            Error::Http(_) => "http",
            Error::Ai(_) => "ai",
            Error::Io(_) => "io",
            Error::Json(_) => "json",
            Error::NoPushAccess { .. } => "no_push_access",
            Error::NotRepo(_) => "not_repo",
            Error::WouldOverwrite(_) => "would_overwrite",
            Error::OnConflicts(_) => "conflicts",
            Error::Upgrade(_) => "upgrade",
            // The account's 5 computers on the relay: the app asks which one to remove (MakeRoom.tsx).
            Error::Conflict { code, .. } if code == "too_many_devices" => "too_many_devices",
            Error::Conflict { .. } => "conflict",
            Error::KeychainWait => "keychain_wait",
            Error::Other(_) => "other",
        }
    }
}

/// Wire shape of an error, shared by the Tauri command and the HTTP API.
#[derive(Debug, Serialize)]
pub struct ErrorBody {
    pub code: &'static str,
    pub message: String,
    /// `git_login`: the HTTPS host git couldn't sign in to, for the app to ask the user for a login.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    /// `no_push_access`: the GitHub repository (owner/repo) the user can't push to, for the app to offer a fork.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
    /// `not_repo`: the folder that holds no Git repository, for the app to offer to create one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

impl From<&Error> for ErrorBody {
    fn from(e: &Error) -> Self {
        ErrorBody::new(e, "en")
    }
}

impl ErrorBody {
    /// `e` for the window, its message in the interface language `lang` when the engine's catalog has it. Logs keep the English.
    pub fn new(e: &Error, lang: &str) -> Self {
        let host = match e {
            Error::Git { stderr, .. } => crate::git::login_host(stderr),
            _ => None,
        };
        let repo = match e {
            Error::NoPushAccess { repo } => Some(repo.clone()),
            _ => None,
        };
        let path = match e {
            Error::NotRepo(path) => Some(path.clone()),
            _ => None,
        };
        // The prefix that says what went wrong is translated even when the message after it isn't (a path, a server's text).
        let inner = |m: &Msg| m.in_lang(lang).unwrap_or_else(|| m.to_string());
        let own = match e {
            Error::Git { cmd, stderr } => msg!("git {cmd} failed: {stderr}", cmd, stderr).in_lang(lang),
            Error::NotFound(m) => msg!("not found: {what}", what = inner(m)).in_lang(lang),
            Error::NotConnected(m) => msg!("not connected: {what}", what = inner(m)).in_lang(lang),
            Error::Unsupported(m) => msg!("unsupported: {what}", what = inner(m)).in_lang(lang),
            // Alone: "invalid input: " adds nothing to a sentence that says what to do.
            Error::Invalid(m) | Error::Refused(m) | Error::WouldOverwrite(m) | Error::OnConflicts(m) | Error::Upgrade(m) => m.in_lang(lang),
            Error::NoPushAccess { repo } => msg!("You can't push to {repo} on GitHub. Fork it to push your commits to your own copy.", repo).in_lang(lang),
            Error::NotRepo(path) => msg!("{path} is not a Git repository", path).in_lang(lang),
            // A refusal of the Gitnetix server, when it is one of the texts the app knows.
            Error::Http(m) | Error::Conflict { message: m, .. } => crate::account::server_says(m).in_lang(lang),
            _ => None,
        };
        ErrorBody { code: e.code(), message: own.unwrap_or_else(|| e.to_string()), host, repo, path }
    }
}

pub type Result<T> = std::result::Result<T, Error>;

#[cfg(test)]
mod tests {
    use crate::msg;

    #[test]
    fn the_window_gets_the_message_in_its_language() {
        let e = super::Error::Invalid(msg!("{to} already exists", to = "main"));
        let fr = super::ErrorBody::new(&e, "fr").message;
        assert!(fr.contains("main") && !fr.contains("already exists") && !fr.starts_with("invalid input"), "{fr}");
        // A path from elsewhere keeps its text, after the translated prefix.
        let fr = super::ErrorBody::new(&super::Error::NotFound("/tmp/x".into()), "fr").message;
        assert!(fr.ends_with("/tmp/x") && !fr.starts_with("not found"), "{fr}");
        assert_eq!(e.to_string(), "invalid input: main already exists", "logs keep the English");
    }

    #[test]
    fn the_window_gets_english_when_a_catalog_lacks_the_message() {
        let e = super::Error::NotFound(msg!("{branch} not found", branch = "feat/x"));
        assert_eq!(super::ErrorBody::new(&e, "en").message, "not found: feat/x not found");
        assert_eq!(super::ErrorBody::from(&super::Error::Invalid("plain".into())).message, "invalid input: plain");
    }

    #[tokio::test]
    async fn http_error_keeps_its_cause() {
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let e = client.get("http://127.0.0.1:1").send().await.unwrap_err();
        let msg = super::Error::from(e).to_string();
        assert!(msg.contains("error sending request") && msg.contains("refused"), "{msg}");
    }
}
