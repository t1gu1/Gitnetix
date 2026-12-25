import { isValidElement, type ReactNode } from "react";
import { isLocal, rpc, subscribe } from "../api/transport";

/**
 * Anonymous usage statistics (crates/core/src/usage.rs): screens, dialogs and buttons used, and errors met, each with
 * where the user was. The engine drops them while Usage statistics is off. Desktop window only: a phone or a browser
 * would count as this computer.
 */
export function track(action: string, view: string | null = here(), error?: string) {
  if (isLocal) rpc("usage.track", { action, view, error }).catch(() => {});
}

/** The screen or settings page on show, and the titles of the dialogs open over it. */
let screen = "";
const dialogs: string[] = [];
const here = () => [screen, ...dialogs].filter(Boolean).join(" / ") || null;

export function trackScreen(name: string) {
  if (name === screen) return;
  screen = name;
  track("open-screen", name);
}

/** A dialog opened, titled `title`; returns what to call when it closes. */
export function trackDialog(title: ReactNode) {
  const t = scrub(textOf(title)) || "…";
  dialogs.push(t);
  track("open-modal", here());
  return () => {
    const i = dialogs.lastIndexOf(t);
    if (i >= 0) dialogs.splice(i, 1);
  };
}

/** Each click on a button, a link, a menu item or a tab, by its label, or by its `data-track` where the label is the
 * user's data. Called once, at start. */
export function trackClicks() {
  if (!isLocal) return;
  const PICK = "button, a[href], [role=button], [role=menuitem], [role=tab], [role=option]";
  document.addEventListener("click", (e) => {
    const el = e.target instanceof Element ? e.target.closest(PICK) : null;
    if (el) track(`click: ${scrub(el.getAttribute("data-track") || el.getAttribute("aria-label") || el.textContent || el.getAttribute("data-tip") || "") || "…"}`);
  }, true);
}

/** Each error the user meets: the engine's (those the Logs page shows: every failed action, every background task that
 * failed), the window's own, and a window that could not draw (components/Crash.tsx). Called once, at start. */
export function trackErrors() {
  if (!isLocal) return;
  window.addEventListener("error", (e) => trackError(e.error ?? e.message));
  window.addEventListener("unhandledrejection", (e) => trackError(e.reason));
  subscribe((e) => {
    if (e.type === "log" && e.entry.error) trackError(e.entry.text);
  });
}

const told = new Set<string>();

/** Sends error `e`, scrubbed, with where the user is. Once a run per place and message: a check failing every minute
 * would fill the queue. Its numbers don't count there: a failed action's message has how long it took. */
export function trackError(e: unknown) {
  const error = scrubError(e instanceof Error ? e.message : String(e));
  const view = here();
  const key = `${view}\n${error.replace(/\d+/g, "")}`;
  if (told.has(key)) return;
  told.add(key);
  track("error", view, error);
}

/**
 * An error message without the user's data: quoted text (git quotes branches and paths), paths, URLs, emails, @logins,
 * #numbers and hashes become "…". Kept: the words, the app's own names (an action like `branches.checkout`, a status).
 */
export function scrubError(text: string) {
  return text
    .replace(/(?<!\w)(['"`‘“])[^\n]*?[’”'"`](?!\w)/g, "…")
    .split(/\s+/)
    .map((w) => (/[/\\@#]|^\W*[0-9a-f]{7,}\W*$/i.test(w) ? "…" : w))
    .join(" ")
    .replace(/…[\s…]*…/g, "…")
    .trim()
    .slice(0, 300);
}

/** The app's own names, kept inside a label; any other capitalized word may be a person's or a project's. */
const NAMES = new Set(["GitHub", "GitLab", "Gitea", "Forgejo", "Bitbucket", "Azure", "DevOps", "Git", "Gitnetix", "AI", "MCP", "PR", "PRs", "Pro", "Team", "Jira", "Trello", "Asana", "Linear", "Claude", "Codex", "Copilot", "Ollama", "Gemini", "Antigravity", "OK"]);

/**
 * A label or a title without the user's data: branches, paths, repositories, numbers, @logins and names all become "…".
 * Kept: lowercase words, a capitalized first word ("Create tag"), and the app's own names.
 */
export function scrub(text: string) {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const kept = words.map((w, i) => {
    const bare = w.replace(/[?!.,:;…]+$/, "");
    return NAMES.has(bare) || /^[a-z']+$/.test(bare) || (i === 0 && /^[A-Z][a-z']*$/.test(bare)) ? w : "…";
  });
  return kept.join(" ").replace(/…( …)+/g, "…").slice(0, 60);
}

/** The text of a title given as elements (`<>Remove <span>{path}</span></>`). */
function textOf(n: ReactNode): string {
  if (typeof n === "string" || typeof n === "number") return String(n);
  if (Array.isArray(n)) return n.map(textOf).join("");
  if (isValidElement(n)) return textOf((n.props as { children?: ReactNode }).children);
  return "";
}
