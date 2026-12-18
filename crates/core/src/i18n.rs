//! The engine's messages in the interface language. A message users see is made with [`msg!`], which keeps its English
//! template and its values apart: `Display` writes the English, so logs stay English, and the window gets it in its
//! language from the catalogs `crates/core/i18n/<lang>.json`, keyed by the English template like the app's own
//! (`src/i18n`). How to translate: `.claude/skills/translate/SKILL.md`; `bun run check:i18n` checks both. A message that
//! counts is made with [`msgn!`], and its catalog entry holds one text per plural form, like the app's `tn()`.

use std::{collections::HashMap, fmt, ops::Deref, sync::OnceLock};

/// A message for users: the English text, and when [`msg!`] made it, its template and values to translate it.
/// Text from elsewhere (git, a server, a path) comes in through `From<String>` and stays as written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Msg {
    text: String,
    template: Option<&'static str>,
    args: Vec<(&'static str, String)>,
    /// For [`msgn!`]: the count, which also fills `{n}`.
    count: Option<u64>,
    /// Values that are messages too, translated with this one: [`Msg::with`].
    inner: Vec<(&'static str, Msg)>,
}

impl Msg {
    pub fn new(template: &'static str, args: Vec<(&'static str, String)>) -> Self {
        Msg { text: fill(template, &args), template: Some(template), args, count: None, inner: Vec::new() }
    }

    /// `one` or `other` for `n`, keyed by `other` in the catalogs.
    pub fn plural(n: u64, one: &'static str, other: &'static str, mut args: Vec<(&'static str, String)>) -> Self {
        args.push(("n", n.to_string()));
        Msg { text: fill(if n == 1 { one } else { other }, &args), template: Some(other), args, count: Some(n), inner: Vec::new() }
    }

    /// The message in `lang` ("fr", "zh-Hans"), when its catalog has it; English has no catalog.
    pub fn in_lang(&self, lang: &str) -> Option<String> {
        let own = match (self.template.and_then(|t| catalog(lang)?.get(t))?, self.count) {
            (Entry::Text(t), _) => t,
            (Entry::Forms(f), n) => f.get(form(lang, n.unwrap_or(0))).or_else(|| f.get("other"))?,
        };
        let inner = self.inner.iter().map(|(k, m)| (*k, m.shown(lang)));
        Some(fill(own, &self.args.iter().cloned().chain(inner).collect::<Vec<_>>()))
    }

    /// `{name}` filled with another message, so a word in it is translated too: "branch created" in "The {moment} hook
    /// failed". Only for a word or phrase whose grammar doesn't change the sentence; otherwise one template per case.
    pub fn with(mut self, name: &'static str, value: Msg) -> Self {
        self.text = fill(&self.text, &[(name, value.text.clone())]);
        self.inner.push((name, value));
        self
    }

    /// This text in `lang`, or as it is when it has no translation there.
    pub fn shown(&self, lang: &str) -> String {
        self.in_lang(lang).unwrap_or_else(|| self.text.clone())
    }
}

/// A catalog entry: one text, or one per plural form ("one", "other").
#[derive(serde::Deserialize)]
#[serde(untagged)]
enum Entry {
    Text(String),
    Forms(HashMap<String, String>),
}

/// The plural form of whole number `n` in `lang`, as `Intl.PluralRules` gives it for the app's languages.
fn form(lang: &str, n: u64) -> &'static str {
    match lang {
        "ja" | "zh-Hans" => "other",
        "fr" if n <= 1 => "one",
        _ if n == 1 => "one",
        _ => "other",
    }
}

/// `template` with each `{name}` that `args` has replaced by its value; other braces stay.
fn fill(template: &str, args: &[(&'static str, String)]) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(i) = rest.find('{') {
        out.push_str(&rest[..i]);
        let tail = &rest[i..];
        let hole = tail.find('}').and_then(|j| args.iter().find(|(k, _)| *k == &tail[1..j]).map(|(_, v)| (j, v)));
        match hole {
            Some((j, v)) => {
                out.push_str(v);
                rest = &tail[j + 1..];
            }
            None => {
                out.push('{');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn catalog(lang: &str) -> Option<&'static HashMap<String, Entry>> {
    static CATALOGS: OnceLock<HashMap<&'static str, HashMap<String, Entry>>> = OnceLock::new();
    CATALOGS
        .get_or_init(|| {
            let files = [
                ("fr", include_str!("../i18n/fr.json")),
                ("de", include_str!("../i18n/de.json")),
                ("es", include_str!("../i18n/es.json")),
                ("ja", include_str!("../i18n/ja.json")),
                ("zh-Hans", include_str!("../i18n/zh-Hans.json")),
            ];
            files.into_iter().map(|(l, json)| (l, serde_json::from_str(json).expect("engine catalog"))).collect()
        })
        .get(lang)
}

impl From<String> for Msg {
    fn from(text: String) -> Self {
        Msg { text, template: None, args: Vec::new(), count: None, inner: Vec::new() }
    }
}

impl From<&str> for Msg {
    fn from(text: &str) -> Self {
        text.to_string().into()
    }
}

impl From<Msg> for String {
    fn from(m: Msg) -> Self {
        m.text
    }
}

impl Deref for Msg {
    type Target = str;
    fn deref(&self) -> &str {
        &self.text
    }
}

impl fmt::Display for Msg {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.text)
    }
}

impl PartialEq<str> for Msg {
    fn eq(&self, other: &str) -> bool {
        self.text == other
    }
}

impl PartialEq<&str> for Msg {
    fn eq(&self, other: &&str) -> bool {
        self.text == *other
    }
}

/// A message users see, translated in the window: `msg!("{branch} is checked out in {path}", branch, path = p.display())`.
/// Each `{name}` takes the value given as `name = value`, or the variable `name` itself. The template is a plain string
/// literal so `bun run check:i18n` can read it.
#[macro_export]
macro_rules! msg {
    (@v $k:ident) => { $k.to_string() };
    (@v $k:ident = $v:expr) => { ($v).to_string() };
    ($t:literal $(, $k:ident $(= $v:expr)?)* $(,)?) => {
        $crate::i18n::Msg::new($t, vec![$((stringify!($k), $crate::msg!(@v $k $(= $v)?))),*])
    };
}

/// [`msg!`] for a count, like the app's `tn()`: `msgn!(n, "{n} commit on {branch}", "{n} commits on {branch}", branch)`.
/// `{n}` is the count; catalogs key it by the second (plural) template.
#[macro_export]
macro_rules! msgn {
    ($n:expr, $one:literal, $other:literal $(, $k:ident $(= $v:expr)?)* $(,)?) => {
        $crate::i18n::Msg::plural(($n) as u64, $one, $other, vec![$((stringify!($k), $crate::msg!(@v $k $(= $v)?))),*])
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn english_in_logs_and_the_catalog_in_the_window() {
        let branch = "feat/login";
        let m = msg!("{branch} is checked out in {path}", branch, path = "/tmp/wt");
        assert_eq!(m.to_string(), "feat/login is checked out in /tmp/wt");
        assert_eq!(m.in_lang("en"), None);
        // Text from elsewhere has nothing to translate.
        assert_eq!(Msg::from("git said no").in_lang("fr"), None);
        assert_eq!(fill("{a} {b} {a}", &[("a", "x".into())]), "x {b} x");
    }

    #[test]
    fn a_count_takes_the_form_of_each_language() {
        let one = msgn!(1, "{n} commit", "{n} commits");
        assert_eq!(one.to_string(), "1 commit");
        assert_eq!(msgn!(0, "{n} commit", "{n} commits").to_string(), "0 commits");
        // French says "0 commit", German "0 Commits".
        assert_eq!((form("fr", 0), form("de", 0), form("es", 1), form("ja", 1)), ("one", "other", "one", "other"));
        assert_eq!(Msg::from("git said no").shown("fr"), "git said no");
    }

    #[test]
    fn a_message_inside_another_is_translated_with_it() {
        let m = msg!("not found: {what}").with("what", msg!("{to} already exists", to = "main"));
        assert_eq!(m.to_string(), "not found: main already exists");
        let fr = m.in_lang("fr").unwrap();
        assert!(fr.contains("main existe déjà") && !fr.contains("not found"), "{fr}");
    }

    #[test]
    fn every_catalog_parses() {
        for l in ["fr", "de", "es", "ja", "zh-Hans"] {
            assert!(catalog(l).is_some(), "{l}");
        }
    }
}
