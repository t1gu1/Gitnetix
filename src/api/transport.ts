// Three ways to reach the engine, same RPC surface:
//  - local: inside the desktop Tauri app (invoke → Rust)
//  - remote: the mobile app or a plain browser talking to a desktop's
//    companion API over HTTP + Server-Sent Events.
//  - relay: the phone from anywhere, through the Gitnetix relay. The mobile
//    app's Rust side holds the encrypted channel (src-tauri/src/remote.rs), the
//    browser at the phone address its stand-in (relay.ts), behind the same
//    commands (`command`).

import { t } from "../i18n";
import { agentConsent } from "../lib/agentConsent";
import { askLanguage, writes, type TextKind } from "../lib/projectLanguage";
import type { GitnetixEvent } from "./types";

export class RpcError extends Error {
  code: string;
  /** `git_login`: the HTTPS host git couldn't sign in to. */
  host?: string;
  /** `no_push_access`: the GitHub repository (owner/repo) the user can't push to. */
  repo?: string;
  /** `not_repo`: the folder that holds no Git repository. */
  path?: string;
  constructor(code: string, message: string, host?: string, repo?: string, path?: string) {
    super(message);
    this.code = code;
    this.host = host;
    this.repo = repo;
    this.path = path;
  }
}

export interface Remote {
  url: string;
  token: string;
}

const REMOTE_KEY = "gitnetix.remote";
/** Paired through the relay, with the computer's name. */
const RELAY_KEY = "gitnetix.relay";

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const isMobileUA = typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

/** Desktop Tauri window: the engine is in-process. */
export const isLocal = isTauri && !isMobileUA;

/** The page built for the phone address (app.gitnetix.app), which reaches computers through the relay only. */
export const isPhoneApp = import.meta.env.VITE_PHONE_APP === "1";

/** A command of the app's Rust side; in a browser, the relay's own (relay.ts answers the same ones). */
export async function command<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  if (isTauri)
    return (await import("@tauri-apps/api/core")).invoke<T>(cmd, args).catch((e: { code?: string; message?: string } | string) => {
      // The phone app's relay (crates/relay/src/phone.rs) says relay.ts's texts in English: check:i18n keeps them in the catalogs.
      throw !isLocal && typeof e === "object" && e.message ? { ...e, message: t(e.message) } : e;
    });
  return (await (await import("./relay")).invoke(cmd, args)) as T;
}

function loadRemote(): Remote | null {
  try {
    const raw = localStorage.getItem(REMOTE_KEY);
    return raw ? (JSON.parse(raw) as Remote) : null;
  } catch {
    return null;
  }
}

export function saveRemote(r: Remote | null) {
  try {
    if (r) localStorage.setItem(REMOTE_KEY, JSON.stringify(r));
    else localStorage.removeItem(REMOTE_KEY);
    if (r) localStorage.removeItem(RELAY_KEY);
  } catch {
    /* storage unavailable: pairing lasts for this session only */
  }
  remote = r;
  if (r) relay = null;
}

let remote: Remote | null = isLocal ? null : loadRemote();
let relay: string | null = isLocal ? null : (() => {
  try {
    return localStorage.getItem(RELAY_KEY);
  } catch {
    return null;
  }
})();

/** Paired through the relay with the computer called `name`, or not any more (null). It replaces the network pairing, since there is one at a time. */
export function saveRelay(name: string | null) {
  try {
    if (name !== null) localStorage.setItem(RELAY_KEY, name);
    else localStorage.removeItem(RELAY_KEY);
    if (name !== null) localStorage.removeItem(REMOTE_KEY);
  } catch {
    /* storage unavailable: pairing lasts for this session only */
  }
  relay = name;
  if (name !== null) remote = null;
}

export function currentRelay() {
  return relay;
}

/** The companion's own page, opened with `#token=…`. */
export function remoteFromLink(link: URL | Location): Remote | null {
  const token = new URLSearchParams(link.hash.slice(1)).get("token");
  return token ? { url: link.origin, token } : null;
}

// Opened that way: pair with the server that served this page.
const linked = isLocal ? null : remoteFromLink(location);
if (linked) {
  history.replaceState(null, "", location.pathname + location.search); // keep the token out of history and screenshots
  saveRemote(linked);
}

export function currentRemote() {
  return remote;
}

function normalise(url: string) {
  let u = url.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(u)) u = `http://${u}`;
  return u;
}

/** Check a companion address and token before saving them. */
export async function testRemote(url: string, token: string): Promise<Remote> {
  const r = { url: normalise(url), token: token.trim() };
  const health = await fetch(`${r.url}/health`).catch(() => null);
  if (!health || !health.ok) throw new RpcError("unreachable", t("No Gitnetix at {url}", { url: r.url }));
  const res = await fetch(`${r.url}/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${r.token}` },
    body: JSON.stringify({ method: "app.info", params: {} }),
  });
  if (res.status === 401) throw new RpcError("unauthorized", t("Wrong pairing token"));
  if (!res.ok) throw new RpcError("http", t("Companion answered {status}", { status: res.status }));
  return r;
}

/** Whether AI may write: a project's first text waits for its language, asked once. */
async function languageKnown(params: Record<string, unknown>, kind: TextKind) {
  const projectId = String(params.projectId);
  // No AI to write it, or an engine from before the question: the call itself tells.
  const r = await rpc<{ language: string | null; suggested: string | null }>("projects.language", { projectId, kind }).catch(() => null);
  return !r || !!r.language || askLanguage(projectId, r.suggested);
}

export async function rpc<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const text = writes(method, params);
  if (text && !(await languageKnown(params, text))) throw new RpcError("cancelled", t("Nothing written: no language picked"));
  // Agents run with their CLI's approvals off by default (Bypass): the first start waits for the user's yes, asked once.
  if ((method === "agents.start" || (method === "items.create" && params.startAgent === true)) && !(await agentConsent())) {
    throw new RpcError("cancelled", t("Agent not started"));
  }
  if (isLocal || relay !== null) {
    try {
      return await command<T>(isLocal ? "rpc" : "relay_rpc", { method, params });
    } catch (e) {
      const err = e as { code?: string; message?: string; host?: string; repo?: string; path?: string } | string;
      if (typeof err === "string") throw new RpcError("other", err);
      throw new RpcError(err.code ?? "other", err.message ?? String(e), err.host, err.repo, err.path);
    }
  }
  if (!remote) throw new RpcError("not_paired", t("Not connected to a Gitnetix desktop"));
  let res: Response;
  try {
    res = await fetch(`${remote.url}/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${remote.token}` },
      body: JSON.stringify({ method, params }),
    });
  } catch {
    throw new RpcError("unreachable", t("Cannot reach {url}", { url: remote.url }));
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new RpcError(body.code ?? "http", body.message ?? `HTTP ${res.status}`, body.host, body.repo, body.path);
  return body as T;
}

/** Subscribe to engine events. Returns an unsubscribe function. */
export function subscribe(onEvent: (e: GitnetixEvent) => void): () => void {
  if (relay !== null && !isTauri) {
    let stop: (() => void) | null = null;
    let cancelled = false;
    import("./relay").then((r) => {
      if (!cancelled) stop = r.onEvent((e) => onEvent(e as GitnetixEvent));
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }
  if (isLocal || relay !== null) {
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    import("@tauri-apps/api/event").then(({ listen }) =>
      listen<GitnetixEvent>("gitnetix://event", (e) => onEvent(e.payload)).then((u) => {
        if (cancelled) u();
        else unlisten = u;
      }),
    );
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }
  if (!remote) return () => {};
  const es = new EventSource(`${remote.url}/events?token=${encodeURIComponent(remote.token)}`);
  es.onmessage = (m) => {
    try {
      onEvent(JSON.parse(m.data));
    } catch {
      /* ignore malformed event */
    }
  };
  return () => es.close();
}

/** Put a file agent `id` was sent, or shows, on this computer's clipboard as the file itself (desktop only). */
export async function copyAgentFile(id: string, path: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<void>("agent_file_copy", { id, path });
}

/** Save a copy of that file in the Downloads folder (desktop only). Returns where it landed. */
export async function downloadAgentFile(id: string, path: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("agent_file_download", { id, path });
}

/** Show that file in the system file manager (desktop only). */
export async function revealAgentFile(id: string, path: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<void>("agent_file_reveal", { id, path });
}

/** Put a PNG the page holds as a data: URL on this computer's clipboard as an image (desktop only). */
export async function copyImage(data: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<void>("clipboard_set_image", { data });
}

/** Put `text` on this computer's clipboard (desktop only). */
export async function copyText(text: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<void>("clipboard_set_text", { text });
}

/** Save a file the page holds as a data: URL in the Downloads folder as `name` (desktop only). Returns where it landed. */
export async function downloadDataUrl(name: string, data: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("download_data_url", { name, data });
}

/** What this computer's clipboard holds, for a paste that brought the page nothing (WebKitGTK passes on no images or copied files): the files' paths, else the image as a PNG (desktop only). */
export async function clipboardFiles(): Promise<(File | string)[]> {
  const { invoke } = await import("@tauri-apps/api/core");
  const paths = await invoke<string[]>("clipboard_files");
  if (paths.length) return paths;
  const png = await invoke<ArrayBuffer>("clipboard_image");
  return png.byteLength ? [new File([png], "image.png", { type: "image/png" })] : [];
}

/** Opens claude.ai artifact `url` in its own window, where the user signs in to claude.ai (desktop only). */
export async function openArtifact(url: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<void>("artifact_open", { url, title: t("claude.ai artifact: sign in, then attach it from Gitnetix") });
}

/** Saves a picture of what the claude.ai window shows, closes it, and returns the picture's path (desktop only). */
export async function captureArtifact() {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("artifact_capture");
}

/** `f`'s bytes as base64. */
export function base64(f: Blob) {
  return new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(",")[1] ?? "");
    r.onerror = () => fail(r.error);
    r.readAsDataURL(f);
  });
}

/** An image file on this computer, dropped or pasted on the window, for its thumbnail, or a picture, sound or video an agent names outside its attachments folder (desktop only). */
export async function localImage(path: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  return new Blob([await invoke<ArrayBuffer>("local_image", { path })]);
}

/** The first MiB of a file on this computer, dropped or pasted on the window, and one byte more when it goes on: for its text preview (desktop only). */
export async function localHead(path: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<ArrayBuffer>("local_head", { path });
}

/** Native folder picker on desktop; null elsewhere. */
export async function pickFolders(title = t("Choose Git repositories"), multiple = true): Promise<string[] | null> {
  if (!isLocal) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const res = await open({ directory: true, multiple, title });
  if (!res) return [];
  return Array.isArray(res) ? res : [res];
}

const LOOPBACK = /^(localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1?\])$/;

/** Off the desktop, `localhost` is this device: send dev server links to the desktop, by the address the companion is reached at. */
function reachable(url: string) {
  if (!remote) return url;
  try {
    const u = new URL(url);
    if (!LOOPBACK.test(u.hostname)) return url;
    u.hostname = new URL(remote.url).hostname;
    return u.href;
  } catch {
    return url;
  }
}

export async function openExternal(url: string) {
  if (isLocal) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_url", { url });
  } else if (/^https?:\/\//i.test(url)) {
    // The desktop's open_url rule: links from hosts and trackers never reach the phone as other schemes.
    window.open(reachable(url), "_blank", "noopener");
  }
}

/** Show a file or folder in the system file manager (desktop only). */
export async function revealPath(path: string) {
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path);
}

type Point = { x: number; y: number };

/** File and folder drops onto the desktop window, with where they are (CSS pixels): the window takes them before the page can. */
export function onPathDrop(handler: (paths: string[], at: Point) => void, onHover?: (over: boolean, at?: Point) => void): () => void {
  if (!isLocal) return () => {};
  let un: (() => void) | null = null;
  let cancelled = false;
  import("@tauri-apps/api/webview").then(({ getCurrentWebview }) =>
    getCurrentWebview()
      .onDragDropEvent((e) => {
        const p = e.payload;
        const at = p.type === "leave" ? undefined : { x: p.position.x / devicePixelRatio, y: p.position.y / devicePixelRatio };
        if (p.type === "over" || p.type === "enter") onHover?.(true, at);
        else if (p.type === "leave") onHover?.(false);
        else if (p.type === "drop") {
          onHover?.(false);
          handler(p.paths, at!);
        }
      })
      .then((u) => {
        if (cancelled) u();
        else un = u;
      }),
  );
  return () => {
    cancelled = true;
    un?.();
  };
}
