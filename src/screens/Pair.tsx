import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { command, isLocal, isPhoneApp, isTauri, saveRelay, saveRemote, testRemote } from "../api/transport";
import { queryClient } from "../api/hooks";
import { t, tn, tx } from "../i18n";
import type { Entry, MenuItem } from "../components/ContextMenu";
import { Icon } from "../components/Icon";
import { Logo } from "../components/Logo";
import { ago, Busy, ErrorBox } from "../components/ui";
import { updateComputer, useComputerNewer } from "../components/UpdatePrompt";
import { useNav } from "../lib/nav";
import { copyToClipboard, toast, Toasts, writeClipboard } from "../lib/toast";
import zxingWasm from "zxing-wasm/reader/zxing_reader.wasm?url";

// Serve the decoder from this app, not the library's default CDN: the companion may have no internet.
const zxingFiles = { locateFile: () => zxingWasm };

/** A computer's pairing QR code (gitnetix-relay's `Link`): the phone page's address with the link after `#pair&`, or
 * the older `gitnetix://pair#` form. */
const isPairLink = (s: string) => s.startsWith("gitnetix://pair#") || s.includes("#pair&");

/** The sign-in waiting for GitHub, and the computer's link it pairs with after. Saved for the 15 minutes GitHub's code
 * lasts: a phone's browser may reload this page while GitHub is in front, and it would then open on the computer it
 * paired with before, offline if that one is gone. The app's Rust side keeps no sign-in across a restart. */
const WAITING = "gitnetix.pairWaiting";
let waiting: { link: string; signIn: SignIn; at: number } | null = (() => {
  if (isTauri) return null;
  try {
    const w = JSON.parse(localStorage.getItem(WAITING) ?? "null");
    return w && Date.now() - w.at < 15 * 60_000 ? w : null;
  } catch {
    return null;
  }
})();

/** The phone page opened by the camera from the QR code: its link, kept out of history and screenshots. Or the link of
 * the sign-in it waited on before a reload. */
export const openedWith = !isTauri && location.hash.startsWith("#pair&") ? location.href : (waiting?.link ?? null);
if (openedWith) history.replaceState(null, "", location.pathname + location.search);

/** A browser on the computer itself (the companion's page, or `bun run dev`): it pairs with the companion's address and token. */
const onComputer = !isTauri && !isPhoneApp;

interface SignIn { userCode: string; verificationUri: string; deviceCode: string; interval: number }
/** The computer has as many phones as the server takes: the person picks the one to remove. */
interface Full { name: string; phones: { id: string; name: string; lastSeenAt?: string | null; online?: boolean }[] }

/** This phone as the computer lists it. */
const phoneName = () => (/iPad/.test(navigator.userAgent) ? "iPad" : /iPhone|iPod/.test(navigator.userAgent) ? "iPhone" : /Android/.test(navigator.userAgent) ? "Android phone" : /Mobi/.test(navigator.userAgent) ? "Phone" : "Browser");

/** GitHub's page in the phone's browser, where the person is signed in to GitHub. */
const openGitHub = (url: string) => import("@tauri-apps/plugin-opener").then((o) => o.openUrl(url)).catch(() => window.open(url, "_blank", "noopener"));

/** The relay's commands (the app's Rust side, or relay.ts at the phone address), their refusals as errors. */
async function relay<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  return command<T>(cmd, args).catch((e: { message?: string }) => {
    throw new Error(e?.message ?? String(e));
  });
}

/** A computer this phone paired with through the relay. */
export interface Computer {
  host: string;
  name: string;
}

/** The computers this phone paired with through the relay, the one in use first. Each paired with its own QR code. */
export const useComputers = () => useQuery({ queryKey: ["computers"], queryFn: () => relay<Computer[]>("relay_list"), enabled: !isLocal });

/** Calls go to the computer `host` paired here, and the page starts over on it. */
export function switchComputer(host: string) {
  relay<{ name: string }>("relay_switch", { host }).then(
    ({ name }) => {
      saveRelay(name);
      location.reload();
    },
    (e: Error) => toast(e.message, "error"),
  );
}

/** Off the desktop: the computers paired through the relay, to switch to another, updating the one in use, and pairing
 * another one, or again once the desktop's address or port changed. The More tab's menu on a phone, the header's computer
 * button on a wider screen. */
export function useComputerItems(): Entry[] {
  const nav = useNav();
  const computers = useComputers().data ?? [];
  const newer = useComputerNewer();
  const pcs: Entry[] = computers.length > 1 ? [{ heading: t("Computers") }, ...computers.map((c, i): MenuItem => ({ id: `pc-${c.host}`, label: c.name || t("Computer"), icon: i ? undefined : "check", run: () => { if (i) switchComputer(c.host); } }))] : [];
  return [...pcs, { id: "update", label: <>{t("Update computer")}{newer && <span className="update-dot" aria-hidden />}</>, text: t("Update computer"), icon: "download", run: updateComputer }, { id: "pair", label: t("Scan pairing QR code"), icon: "qr", run: () => nav.go({ name: "pair" }) }];
}

/** Forgets the computer in use. The page starts over on the next one paired here, or on pairing once none is left. */
export function forgetComputer() {
  relay<Computer[]>("relay_forget").then(
    (rest) => {
      saveRelay(rest[0]?.name ?? null);
      location.reload();
    },
    (e: Error) => toast(e.message, "error"),
  );
}

/** The computers paired here, for when the one in use can't be reached: switch to another one, or forget it. */
function Computers() {
  const list = useComputers().data ?? [];
  if (!list.length) return null;
  return (
    <div className="col" style={{ gap: 8 }}>
      <h2 className="label">{t("Your computers")}</h2>
      {list.map((c, i) => (
        <div key={c.host} className="row pair-pc">
          <span className="grow ellipsis">{c.name || t("Computer")}</span>
          {i === 0 ? (
            <>
              <span className="hint">{t("In use")}</span>
              <button type="button" className="btn btn-sm btn-ghost btn-danger" onClick={forgetComputer}>{t("Forget")}</button>
            </>
          ) : (
            <button type="button" className="btn btn-sm" onClick={() => switchComputer(c.host)}>{t("Switch")}</button>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Mobile / browser: connect to a desktop running Gitnetix.
 * `scan`: open the camera right away (Scan pairing QR code, in More or the header's computer menu). `link`: pair with it right away (`openedWith`).
 * `onBack`: opened over the app, which it can return to.
 */
export function Pair({ onPaired, error, scan, link, onBack }: { onPaired: () => void; error?: string; scan?: boolean; link?: string; onBack?: () => void }) {
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  // The pairing link copied on the computer, pasted instead of scanning its QR code.
  const [pasted, setPasted] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>(error);
  const [scanning, setScanning] = useState(false);
  // From anywhere, GitHub's code while the phone signs in, and the computer's code it signs in for. Back to it after a reload.
  const resumed = link && link === waiting?.link ? waiting.signIn : null;
  const [signIn, setSignIn] = useState<SignIn | null>(resumed);
  const [full, setFull] = useState<Full | null>(null);
  // The code reached the clipboard: by itself (iOS refuses that), or by a click on it.
  const [copied, setCopied] = useState(false);
  const scanned = useRef(link ?? "");
  const cancelled = useRef(false);
  const photo = useRef<HTMLInputElement>(null);

  // The camera preview sits behind the web view, so the page goes see-through while scanning.
  useEffect(() => {
    document.documentElement.classList.toggle("scanning", scanning);
    return () => document.documentElement.classList.remove("scanning");
  }, [scanning]);

  /** GitHub's code on screen, saved with the link so a reload goes on with it; none clears both. */
  const wait = (s: SignIn | null) => {
    setSignIn(s);
    try {
      if (s) localStorage.setItem(WAITING, JSON.stringify({ link: scanned.current, signIn: s, at: Date.now() }));
      else {
        waiting = null;
        localStorage.removeItem(WAITING);
      }
    } catch {
      /* storage unavailable: the sign-in lasts while this page does */
    }
  };

  const connect = async (u = url, t = token) => {
    setBusy(true);
    setErr(undefined);
    try {
      const r = await testRemote(u, t);
      saveRemote(r);
      queryClient.clear();
      onPaired();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** Pairs through the relay. The first time, the phone signs in with GitHub to the computer's account, then pairs.
   * `remove`: the phone picked to make room on a computer that has as many as it takes. */
  const pairAnywhere = async (link: string, remove?: string) => {
    setBusy(true);
    try {
      const r = await relay<{ name?: string; signIn?: SignIn; full?: Full }>("relay_pair", { link, name: phoneName(), ...(remove && { remove }) });
      setFull(r.full ?? null);
      if (r.full) {
        scanned.current = link;
        return;
      }
      if (r.signIn) {
        scanned.current = link;
        wait(r.signIn);
        setCopied(false);
        writeClipboard(r.signIn.userCode).then(() => setCopied(true), () => {});
        openGitHub(r.signIn.verificationUri);
        return;
      }
      saveRelay(r.name ?? "");
      queryClient.clear();
      onPaired();
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!signIn) return;
    let interval = signIn.interval;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const tick = async () => {
      // Only while this page is in front: a phone's browser freezes the page behind GitHub's, and an answer that came
      // then is lost with the sign-in it carried.
      if (document.hidden) return void (timer = setTimeout(tick, 1000));
      try {
        const r = await relay<{ status: string; interval?: number }>("relay_sign_in_poll", { deviceCode: signIn.deviceCode });
        if (stopped) return;
        if (r.status === "done") {
          wait(null);
          // Its own catch: clearing the sign-in just set `stopped`, and the catch below would drop the pairing's error.
          return void pairAnywhere(scanned.current).catch((e: Error) => setErr(e.message));
        }
        if (r.interval) interval = r.interval;
        timer = setTimeout(tick, interval * 1000);
      } catch (e) {
        if (stopped) return;
        wait(null);
        setErr((e as Error).message);
      }
    };
    timer = setTimeout(tick, interval * 1000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [signIn]);

  const pairFromQr = async (content: string) => {
    if (!isPairLink(content)) throw new Error(t("This is not a Gitnetix pairing code. On your computer, open Settings and scan or copy the code under Gitnetix on your phone."));
    await pairAnywhere(content);
  };

  const scanQr = async () => {
    setErr(undefined);
    cancelled.current = false;
    const qr = await import("@tauri-apps/plugin-barcode-scanner");
    try {
      if ((await qr.requestPermissions()) !== "granted") throw new Error(t("Camera access is off. Allow it for Gitnetix in the phone's Settings."));
      setScanning(true);
      // Windowed: the full-screen scanner has no way back to the app on iOS, so this page draws the Cancel button.
      const { content } = await qr.scan({ windowed: true, formats: [qr.Format.QRCode] });
      setScanning(false);
      await pairFromQr(content);
    } catch (e) {
      setScanning(false);
      if (!cancelled.current) setErr(e instanceof Error ? e.message : String(e));
    }
  };

  // Browser and home screen app: the page is plain HTTP, where live camera access is off, but a photo input still opens the camera.
  // The phone's Camera app can't pair a home screen app: the link it opens lands in the browser, which keeps its own storage.
  const scanPhoto = async (file: File) => {
    setErr(undefined);
    setBusy(true);
    try {
      // ZXing, not jsQR: jsQR misses photos of a screen (moiré, glare, tilt).
      const zxing = await import("zxing-wasm/reader");
      zxing.prepareZXingModule({ overrides: zxingFiles });
      const [code] = (await zxing.readBarcodes(file, { formats: ["QRCode"] })).filter((r) => r.isValid);
      if (!code) throw new Error(t("No QR code found in the photo. Fill the frame with the QR code and keep it sharp."));
      await pairFromQr(code.text);
    } catch (e) {
      setBusy(false);
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  // Only the app scans without a tap: a browser opens the photo picker from the button's own click.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    if (link && !resumed) pairFromQr(link).catch((e) => setErr(e instanceof Error ? e.message : String(e)));
    else if (scan && isTauri) scanQr();
    started.current = true; // StrictMode runs this twice in dev: one scanner, one pairing only
  }, []);

  const stopScan = () => {
    cancelled.current = true;
    import("@tauri-apps/plugin-barcode-scanner").then((qr) => qr.cancel());
  };

  if (full)
    return (
      <div className="ag app">
        <main className="scroll" style={{ flex: 1, display: "flex", justifyContent: "center", padding: "48px 16px" }}>
          <div className="col" style={{ width: "100%", maxWidth: 460, gap: 24 }}>
            <div className="welcome-hero">
              <Logo size={56} />
              <div className="col" style={{ gap: 8 }}>
                <h1>{t("Make room for this phone")}</h1>
                <p className="muted">{tn(full.phones.length, "{name} has {n} phone, as many as it takes. Remove one you no longer use to pair this one. The phone you remove pairs again to come back.", "{name} has {n} phones, as many as it takes. Remove one you no longer use to pair this one. The phone you remove pairs again to come back.", { name: full.name })}</p>
              </div>
            </div>
            <div className="col" style={{ gap: 8 }}>
              {full.phones.map((ph) => (
                <div key={ph.id} className="row pair-pc">
                  <span className="grow ellipsis">{ph.name}</span>
                  <span className="hint">{ph.online ? t("Connected") : ph.lastSeenAt ? t("Seen {ago}", { ago: ago(ph.lastSeenAt) }) : t("Not connected yet")}</span>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    disabled={busy}
                    onClick={() =>
                      pairAnywhere(scanned.current, ph.id).catch((e: Error) => {
                        setFull(null);
                        setErr(e.message);
                      })
                    }
                  >
                    {t("Remove")}
                  </button>
                </div>
              ))}
            </div>
            <button type="button" className="btn" disabled={busy} onClick={() => setFull(null)}>{t("Cancel")}</button>
          </div>
        </main>
      </div>
    );

  if (signIn)
    return (
      <div className="ag app">
        <main className="scroll" style={{ flex: 1, display: "flex", justifyContent: "center", padding: "48px 16px" }}>
          <div className="col" style={{ width: "100%", maxWidth: 460, gap: 24 }}>
            <div className="welcome-hero">
              <Logo size={56} />
              <div className="col" style={{ gap: 8 }}>
                <h1>{t("Sign in with GitHub")}</h1>
                <p className="muted">{t("Use the GitHub account your computer is signed in to Gitnetix with. This phone pairs once you authorize it.")}</p>
              </div>
            </div>
            <div className="col conn-wait" style={{ gap: 8 }}>
              <span className="hint">{copied ? t("Enter this code on GitHub (copied to your clipboard), then authorize Gitnetix. Waiting…") : t("Enter this code on GitHub (tap it to copy it), then authorize Gitnetix. Waiting…")}</span>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <button type="button" className="btn mono" style={{ fontSize: 18, letterSpacing: 2 }} title={t("Copy code")} onClick={() => copyToClipboard(signIn.userCode).then(setCopied)}>
                  {signIn.userCode}
                </button>
                <button type="button" className="btn" onClick={() => openGitHub(signIn.verificationUri)}>{t("Open GitHub")}</button>
                <button type="button" className="btn" onClick={() => wait(null)}>{t("Cancel")}</button>
              </div>
            </div>
          </div>
        </main>
      </div>
    );

  if (scanning)
    return (
      <div className="scan-view">
        <p>{t("Point the camera at the QR code on the Gitnetix on your phone card, in Settings on your computer.")}</p>
        <button type="button" className="btn btn-lg" onClick={stopScan}>{t("Cancel")}</button>
      </div>
    );

  return (
    <div className="ag app">
      <header className="hdr">
        {onBack && (
          <button className="hdr-icon" aria-label={t("Back")} onClick={onBack}>
            <Icon name="back" size={16} />
          </button>
        )}
        <div className="hdr-title">
          <strong>Gitnetix</strong>
          <span className="faint">·</span>
          <span className="muted">{t("Connect to your desktop")}</span>
        </div>
      </header>
      <main className="scroll" style={{ flex: 1, display: "flex", justifyContent: "center", padding: "48px 16px" }}>
        <form
          className="col"
          style={{ width: "100%", maxWidth: 460, gap: 24 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (onComputer) return void connect();
            setErr(undefined);
            pairFromQr(pasted.trim()).catch((e: Error) => setErr(e.message));
          }}
        >
          <div className="welcome-hero">
            <Logo size={56} />
            <div className="col" style={{ gap: 8 }}>
              <h1>{t("Pair with Gitnetix")}</h1>
              <p className="muted">{t("Your repositories stay on the computer; from here you manage releases, agents, PRs and tickets remotely.")}</p>
            </div>
          </div>
          {onComputer ? (
            <>
              <p className="hint">{t("Type the companion's address, 127.0.0.1 and its port, then its pairing token. The port and the token are in Settings, Companion & MCP, on this computer.")}</p>
              <div className="field">
                <label htmlFor="pair-url">{t("Address")}</label>
                <input id="pair-url" className="input mono" inputMode="url" autoCapitalize="off" autoCorrect="off" placeholder="127.0.0.1:7421" value={url} onChange={(e) => setUrl(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="pair-token">{t("Pairing token")}</label>
                <input id="pair-token" className="input mono" autoCapitalize="off" autoCorrect="off" value={token} onChange={(e) => setToken(e.target.value)} />
              </div>
            </>
          ) : (
            <ol className="steps">
              <li><span>{tx("On your computer, open Settings. Under {card}, press Turn on if it's off. It needs the Pro plan.", { card: <b>{t("Gitnetix on your phone")}</b> })}</span></li>
              <li><span>{isTauri ? t("Scan the QR code it shows from here. Or copy its pairing link there and paste it below.") : t("Take a photo of the QR code it shows from here. Or copy its pairing link there and paste it below.")}</span></li>
              <li><span>{t("Sign in with the GitHub account your computer uses.")}</span></li>
            </ol>
          )}
          {err && <ErrorBox error={err} />}
          {onComputer ? (
            <button type="submit" className="btn btn-primary btn-lg" disabled={busy || !url || !token}>
              <Busy on={busy}><Icon name="phone" /></Busy>
              <span>{t("Connect")}</span>
            </button>
          ) : (
            <button type="button" className="btn btn-primary btn-lg" disabled={busy} onClick={isTauri ? scanQr : () => photo.current?.click()}>
              <Busy on={busy}><Icon name="qr" /></Busy>
              <span>{isTauri ? t("Connect by scanning QR code") : t("Take a photo of the QR code")}</span>
            </button>
          )}
          <input
            ref={photo}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = ""; // same photo picked twice still fires change
              if (file) scanPhoto(file);
            }}
          />
          {!onComputer && (
            <div className="field">
              <label htmlFor="pair-link">{t("Or paste the pairing link")}</label>
              <div className="row" style={{ gap: 8 }}>
                <input id="pair-link" className="input mono grow" data-no-mic autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="https://app.gitnetix.app/#pair&…" value={pasted} onChange={(e) => setPasted(e.target.value)} />
                <button type="submit" className="btn" disabled={busy || !pasted.trim()}>{t("Pair")}</button>
              </div>
            </div>
          )}
          {!onComputer && <p className="hint">{t("It goes through the Gitnetix relay, encrypted end to end with a key only this phone and your computer hold.")}</p>}
          {!onComputer && <Computers />}
        </form>
      </main>
      {/* Before pairing, the app and its toasts are not there yet: errors show here. */}
      <Toasts />
    </div>
  );
}
