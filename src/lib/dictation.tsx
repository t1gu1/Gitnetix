import { type CSSProperties, type Ref, type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { useConfig } from "../api/hooks";
import { base64, isLocal, rpc } from "../api/transport";
import { Icon } from "../components/Icon";
import { num, t } from "../i18n";
import { comboOf, showKeys, useKeys } from "./keys";
import { animates } from "./motion";
import { useNav } from "./nav";
import { toast, writeClipboard } from "./toast";

// Voice dictation into any text box: the shortcut (or the mic on phones) records here,
// the desktop turns the recording into text with its local speech model, the words land at the box's caret at once,
// and AI's rewrite with the project's context takes their place when that is on.

type Field = HTMLInputElement | HTMLTextAreaElement;
// The terminal's hidden textarea is left out: what it gets goes to the shell, not into a box. So are boxes marked data-no-mic (search bars).
const FIELD = "textarea:not(.xterm-helper-textarea), input:is(:not([type]), [type=text], [type=search], [type=url], [type=email]):not([data-no-mic])";
const asField = (el: Element | null) => (el?.matches(FIELD) && !(el as Field).readOnly && !(el as Field).disabled ? (el as Field) : null);

/** The desktop app records with its own microphone code (src-tauri/src/mic.rs): webview recorders depend on codecs each OS may lack.
 *  Insecure pages (a phone browser on the companion's plain-HTTP address) get no microphone. */
export const canDictate = isLocal || (typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia);
// Only what the desktop can decode (no Opus): PCM in WebM from Chromium-based browsers, AAC in mp4 from Safari and iOS.
// shortcut: Firefox records only Opus, so the companion page in Firefox can't dictate; decode Opus on the desktop if that matters.
const TYPE = canDictate && !isLocal ? ["audio/webm;codecs=pcm", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t)) : undefined;

type Phase = "idle" | "listening" | "transcribing" | "polishing";
/** Where dictations are spoken (the open project and branch), for AI's context. */
let at: { projectId?: string; branch?: string } = {};
let polishOn = true;
/** The speech model's first download, while it runs. */
let download: { done: number; total: number } | null = null;
interface Session {
  field: Field;
  ctx?: AudioContext;
  analyser?: AnalyserNode;
  stream?: MediaStream;
  rec?: MediaRecorder;
  chunks: Blob[];
  /** The desktop app's microphone: its start, and its loudness from 0 to 1. */
  mic?: Promise<unknown>;
  level: number;
}

let phase: Phase = "idle";
let session: Session | null = null;
const listeners = new Set<() => void>();
const set = (p: Phase) => {
  phase = p;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function release(s: Session) {
  s.stream?.getTracks().forEach((t) => t.stop());
  if (s.ctx && s.ctx.state !== "closed") s.ctx.close();
}

/** Start listening for `field`, stop and transcribe when already listening, or cancel while the words are written out. */
export async function toggleDictation(field: Field | null) {
  if (phase === "listening") return finish();
  if (phase !== "idle") return cancelDictation();
  if (!canDictate) return toast(t("The microphone needs the Gitnetix app, or this page over https"), "error");
  if (!isLocal && !TYPE) return toast(t("This browser can't record in a format Gitnetix reads"), "error");
  if (!field) return toast(t("Click in a text box first"));
  if (isLocal) return listen(field);
  // Made inside the key press or tap: WebKit only lets audio start from one.
  const ctx = new AudioContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  const s: Session = { field, ctx, analyser, chunks: [], level: 0 };
  session = s;
  set("listening");
  try {
    // Mono: half the upload for the same words.
    s.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
    if (session !== s) return release(s); // stopped while the permission prompt was up
    ctx.createMediaStreamSource(s.stream).connect(analyser);
    s.rec = new MediaRecorder(s.stream, { mimeType: TYPE });
    s.rec.ondataavailable = (e) => s.chunks.push(e.data);
    s.rec.start();
    // No audio output (WebKitGTK without gst-plugins-good) keeps it suspended: the wave then swells on its own.
    ctx.resume().catch(() => {});
  } catch (e) {
    release(s);
    if (session !== s) return;
    session = null;
    set("idle");
    toast(t("No microphone: {error}", { error: e instanceof Error ? e.message : String(e) }), "error");
  }
}

/** The desktop app's microphone, for `field`. */
function listen(field: Field) {
  const s: Session = { field, chunks: [], level: 0 };
  // Set at once: a stop pressed meanwhile waits for the start rather than leave the microphone on.
  s.mic = import("@tauri-apps/api/core").then(({ invoke, Channel }) => invoke("dictation_start", { onLevel: new Channel<number>((v) => (s.level = v)) }));
  session = s;
  set("listening");
  s.mic.catch((e) => {
    if (session !== s || phase !== "listening") return; // finish() reports it
    session = null;
    set("idle");
    toast(t("No microphone: {error}", { error: String(e) }), "error");
  });
}

async function finish() {
  const s = session;
  if (!s || phase !== "listening") return;
  const rec = s.rec;
  if (!rec && !s.mic) {
    // Still at the permission prompt: nothing recorded.
    session = null;
    release(s);
    return set("idle");
  }
  set("transcribing");
  // Each step checks `session` again: cancelDictation() clears it.
  try {
    const heard = (s.mic ? await stopMic(s.mic) : await transcribe(s, rec!)).trim();
    if (session !== s) return;
    const el = s.field;
    const placed = put(el, heard);
    if (!placed || !polishOn) return;
    // The words are in already: AI's rewrite takes their place when it comes, unless the box changed meanwhile.
    const rewriting = polish(el, heard, placed.typed);
    // Read once the box's own onChange (a trim, say) has had its turn.
    await new Promise((ok) => setTimeout(ok));
    const after = el.value;
    const text = flat(el, await rewriting);
    if (session !== s || !el.isConnected || text === flat(el, heard)) return;
    if (el.value !== after) return toast(t("The text box changed meanwhile, so the words stay as heard"));
    write(el, placed.glue + text, placed.at, after.length - placed.tail);
  } catch (e) {
    if (session === s) toast(e instanceof Error ? e.message : String(e), "error");
  } finally {
    if (session === s) {
      session = null;
      download = null;
      set("idle");
    }
  }
}

// shortcut: a cancelled AI rewrite still runs to its end (30 s at most), its words dropped; stop the AI call too if that costs.
/** Stop listening without writing anything, or stop writing the words out. */
export function cancelDictation() {
  const s = session;
  if (!s) return;
  session = null;
  download = null;
  if (phase === "listening") {
    if (s.rec?.state === "recording") s.rec.stop();
    release(s);
    s.mic?.then(() => import("@tauri-apps/api/core").then(({ invoke }) => invoke("dictation_cancel"))).catch(() => {});
  } else if (phase === "transcribing") rpc("dictation.cancel").catch(() => {});
  set("idle");
}

async function stopMic(started: Promise<unknown>) {
  await started;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("dictation_stop");
}

/** What `el` is, for AI: "one-line field “Branch name”". */
function describe(el: Field) {
  const name = el.getAttribute("aria-label") || el.placeholder;
  return `${el.tagName === "INPUT" ? "one-line field" : "multi-line text box"}${name ? ` “${name}”` : ""}`;
}

/** `text` rewritten by AI for `el`, after `typed`; the words as heard when AI fails. */
async function polish(el: Field, text: string, typed: string) {
  set("polishing");
  try {
    const r = await rpc<{ text: string }>("dictation.polish", { ...at, text, field: describe(el), typed: typed.slice(-2000) });
    return r.text.trim() || text;
  } catch (e) {
    toast(t("AI couldn't rewrite it, so the words went in as heard: {error}", { error: e instanceof Error ? e.message : String(e) }), "error");
    return text;
  }
}

/** The page's recording, stopped, as text. */
async function transcribe(s: Session, rec: MediaRecorder) {
  const blob = await new Promise<Blob>((ok) => {
    const done = () => ok(new Blob(s.chunks, { type: rec.mimeType }));
    // Already stopped by itself when the microphone went away.
    if (rec.state === "inactive") return done();
    rec.onstop = done;
    rec.stop();
  });
  release(s);
  const { text } = await rpc<{ text: string }>("dictation.transcribe", { audio: await base64(blob), mime: blob.type });
  return text;
}

/** Progress of the speech model's first download, from the engine's events. */
export function dictationModel(done: number, total: number) {
  download = { done, total };
  set(phase);
}

/** `text` on one line in a one-line box. */
const flat = (el: Field, text: string) => (el.tagName === "INPUT" ? text.replace(/\s*\n\s*/g, " ") : text);

/** `text` in at `el`'s caret, and where it went: from `at`, with `glue` before it and `tail` characters after it. */
function put(el: Field, text: string) {
  if (!text) return void toast(t("No speech heard"));
  text = flat(el, text);
  // The box closed meanwhile (its dialog, say): keep the words rather than drop them.
  if (!el.isConnected) return void writeClipboard(text).then(() => toast(t("The text box closed, so the text was copied"), "ok"), () => toast(text, "info", 15000));
  el.focus();
  const at = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? at;
  const typed = el.value.slice(0, at);
  const glue = at > 0 && !/\s$/.test(typed) ? " " : "";
  const tail = el.value.length - end;
  write(el, glue + text, at, end);
  return { at, glue, tail, typed };
}

/** `text` over `from`…`to` of `el`, as typing puts it. execCommand keeps the box's undo (Ctrl+Z brings back the words as heard)
 *  and React's onChange, but works only in the focused box: setRangeText elsewhere, and where a browser dropped execCommand. */
function write(el: Field, text: string, from: number, to: number) {
  const focused = document.activeElement === el;
  if (focused) el.setSelectionRange(from, to);
  if (!focused || !document.execCommand("insertText", false, text)) {
    el.setRangeText(text, from, to, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

const BARS = 32;
/** How far a bar is from the middle of the wave: 0 for the two middle ones. */
const fromMiddle = (i: number) => Math.floor(Math.abs(i - (BARS - 1) / 2));

/** The Android app's screen switch (MainActivity.kt): its web view has no Screen Wake Lock API. */
const androidScreen = (window as unknown as { gitnetixScreen?: { keepScreenOn(on: boolean): void } }).gitnetixScreen;

/** The shortcut, anywhere in the app, and the centered card with the live wave while dictating. */
export function Dictation() {
  const p = useSyncExternalStore(subscribe, () => phase);
  const busy = p !== "idle";
  // A phone or tablet that sleeps mid-dictation stops the microphone and the page: the screen stays on until the words are in.
  useEffect(() => {
    if (!busy) return;
    androidScreen?.keepScreenOn(true);
    let lock: Promise<WakeLockSentinel | void> | undefined;
    // The browser lets go of the lock when the page is hidden: asked again on coming back.
    const hold = () => {
      if (document.visibilityState === "visible") lock = navigator.wakeLock?.request("screen").catch(() => {});
    };
    hold();
    document.addEventListener("visibilitychange", hold);
    return () => {
      document.removeEventListener("visibilitychange", hold);
      androidScreen?.keepScreenOn(false);
      lock?.then((l) => l?.release());
    };
  }, [busy]);
  const keys = useKeys().dictation;
  const nav = useNav();
  const polish = useConfig().data?.ui.dictationPolish;
  useEffect(() => {
    at = { projectId: nav.projectId, branch: nav.selectedBranch };
    polishOn = polish ?? true;
  }, [nav.projectId, nav.selectedBranch, polish]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Left alone in the terminal, where Ctrl+D ends input, and in the shortcut picker.
      if (comboOf(e) !== keys || (e.target as Element).closest?.(".xterm, [data-keys-input]")) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) toggleDictation(asField(document.activeElement));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [keys]);
  return (
    <>
      {p !== "idle" && <Wave listening={p === "listening"} polishing={p === "polishing"} keys={keys} />}
      {/* Touch screens show their mics even where the page can't record: a tap tells why. */}
      {coarse ? <BoxMics phase={p} /> : canDictate && <FieldMic phase={p} keys={showKeys(keys)} />}
    </>
  );
}

/** Touch screens, with no keyboard for the shortcut. */
const coarse = matchMedia("(pointer: coarse)").matches;

/** Fits mic `b` to `field`, with room made for it on the box's right; `place` puts it inside the box's right edge. */
function attach(field: Field, b: HTMLElement) {
  // What scrolls the box (a dialog's body, say) hides part of it: the mic stays in the part in view, not over the dialog's footer.
  // Not the body: CSS gives its overflow to the window, so it cuts nothing of its own.
  const clips: HTMLElement[] = [];
  for (let el = field.parentElement; el && el !== document.body; el = el.parentElement) if (getComputedStyle(el).overflowY !== "visible") clips.push(el);
  const one = field.tagName === "INPUT";
  const s = getComputedStyle(field);
  field.dataset.mic = ""; // room for it on the right, in the stylesheet
  const place = () => {
    // A one-line box under 30px tall shrinks the mic, keeping it 4px clear of its top and bottom (the stylesheet caps it at 22px).
    // Read each time: a box hidden when its mic came (another project's screen, say) has no height until shown.
    if (one) b.style.setProperty("--mic-fit", `${field.offsetHeight - 8}px`);
    const w = `${b.offsetWidth}px`;
    // Only on a change: touch screens re-place their mics when the page changes.
    if (field.style.getPropertyValue("--mic-w") !== w) field.style.setProperty("--mic-w", w);
    const r = field.getBoundingClientRect();
    let [lo, hi] = [-Infinity, Infinity];
    for (const c of clips) {
      const top = c.getBoundingClientRect().top + c.clientTop;
      lo = Math.max(lo, top);
      hi = Math.min(hi, top + c.clientHeight);
    }
    // The bottom of the page on screen: a phone's keyboard covers it without resizing the page, so the mic rises above the keyboard.
    // It only moves the mic, never cuts it: an installed iPhone app can report it wrong as the keyboard opens (WebKit bug 237851), which cut the mic away.
    const v = visualViewport;
    const bottom = Math.min(hi, v ? v.offsetTop + v.height : Infinity);
    // Centered in a one-line box; on the last line of a multi-line one (or of its part in view), so it keeps to the bottom corner as the box grows.
    // As far from the right edge as from the bottom. A multi-line box's last line, from its bottom edge: border, padding, then half a line less half the mic.
    // "normal" lines are about 1.2 times the font.
    const gap = one ? (r.height - b.offsetHeight) / 2 : parseFloat(s.borderBottomWidth) + parseFloat(s.paddingBottom) + ((parseFloat(s.lineHeight) || parseFloat(s.fontSize) * 1.2) - b.offsetHeight) / 2;
    // Never above the box's top corner (a sliver in view): the clip below cuts it there instead of it riding the box's border.
    const top = one ? r.top + gap : Math.max(r.top + gap, Math.min(r.bottom, bottom) - b.offsetHeight - gap);
    b.style.transform = `translate(${r.right - b.offsetWidth - gap}px, ${top}px)`;
    // Cut where the box is cut, clicks included.
    b.style.clipPath = `inset(${Math.max(0, lo - top)}px 0 ${Math.max(0, top + b.offsetHeight - hi)}px)`;
  };
  const detach = () => {
    delete field.dataset.mic;
    field.style.removeProperty("--mic-w");
    b.style.removeProperty("--mic-fit");
  };
  return { place, detach };
}

/** The mic for `field`; lit while dictating into that box. */
function Mic({ ref, field, phase, keys = "", disabled }: { ref?: Ref<HTMLButtonElement>; field: Field; phase: Phase; keys?: string; disabled?: boolean }) {
  return (
    <button
      ref={ref}
      className="field-mic"
      disabled={disabled}
      data-on={(phase === "listening" && session?.field === field) || undefined}
      aria-label={`${phase === "idle" ? t("Dictate") : phase === "listening" ? t("Stop dictating") : t("Cancel dictation")} ${keys}`.trim()}
      // Keeps the box focused, and the keyboard up (or down).
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => toggleDictation(field)}
    >
      <Icon name="mic" size={14} stroke={1.7} />
    </button>
  );
}

// shortcut: mics move for a second after each touch, scroll, animation or change to the page, not every frame (battery); a box moved by none of those keeps its mic behind until the next one.
/** Touch screens: a mic in every text box in view, without tapping the box first. */
function BoxMics({ phase }: { phase: Phase }) {
  const [fields, setFields] = useState<Field[]>([]);
  const mics = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    const placed = fields.map((f, i) => [f, mics.current[i]!, attach(f, mics.current[i]!)] as const);
    let raf = 0;
    let until = 0;
    const frame = () => {
      raf = 0;
      const now = [...document.querySelectorAll(FIELD)].flatMap((el) => floating(asField(el)) ?? []);
      if (now.length !== fields.length || now.some((f, i) => f !== fields[i])) return setFields(now);
      for (const [f, b, { place }] of placed) {
        place();
        // Only where the box is what's seen there: not under a dialog or menu, nor in a hidden screen or scrolled out of view.
        // The box being typed in keeps its mic: with the keyboard up, phone browsers may hit-test nothing there.
        const r = b.getBoundingClientRect();
        const seen = f.getClientRects().length > 0 && (f === document.activeElement || document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2).find((el) => !el.closest(".field-mic")) === f);
        b.style.visibility = seen ? "" : "hidden";
      }
      if (performance.now() < until) raf = requestAnimationFrame(frame);
    };
    const wake = () => {
      until = performance.now() + 1000;
      raf ||= requestAnimationFrame(frame);
    };
    // The mics' own moves don't count.
    const mo = new MutationObserver((rs) => rs.some((r) => !(r.target as Element).classList?.contains("field-mic")) && wake());
    mo.observe(document.body, { childList: true, subtree: true, attributes: true });
    const events = ["pointerdown", "scroll", "resize", "transitionrun", "transitionend", "animationstart", "animationend"];
    for (const e of events) window.addEventListener(e, wake, { capture: true, passive: true });
    // The keyboard opening or closing moves only the visual viewport, whose events don't reach window.
    for (const e of ["resize", "scroll"]) visualViewport?.addEventListener(e, wake, { passive: true });
    wake();
    return () => {
      cancelAnimationFrame(raf);
      mo.disconnect();
      for (const e of events) window.removeEventListener(e, wake, { capture: true });
      for (const e of ["resize", "scroll"]) visualViewport?.removeEventListener(e, wake);
      for (const [, , { detach }] of placed) detach();
    };
  }, [fields]);
  return fields.map((f, i) => <Mic key={i} ref={(b) => void (mics.current[i] = b)} field={f} phase={phase} />);
}

/** Boxes with a mic of their own in their layout (OwnMic): the floating mics leave them alone. */
const own = new Set<Field>();
const floating = (f: Field | null) => (f && !own.has(f) ? f : null);

/** `field`'s mic in the box's own layout, shown at all times, with the shortcut in its tooltip. */
export function OwnMic({ field, disabled }: { field: RefObject<Field | null>; disabled?: boolean }) {
  const p = useSyncExternalStore(subscribe, () => phase);
  const keys = useKeys().dictation;
  const [f, setF] = useState<Field | null>(null);
  useEffect(() => {
    const el = field.current!;
    own.add(el);
    setF(el);
    return () => void own.delete(el);
  }, [field]);
  return f && <Mic field={f} phase={p} keys={coarse ? "" : showKeys(keys)} disabled={disabled} />;
}

/** The mic inside the right edge of the text box being typed in, with the shortcut in its tooltip. */
function FieldMic({ phase, keys }: { phase: Phase; keys: string }) {
  const [field, setField] = useState<Field | null>(null);
  const mic = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Read once focus has settled: a webview that blurs the box when the mic is touched must not remove the mic before its click.
    const sync = () => setTimeout(() => setField(floating(asField(document.activeElement))));
    document.addEventListener("focusin", sync);
    document.addEventListener("focusout", sync);
    return () => {
      document.removeEventListener("focusin", sync);
      document.removeEventListener("focusout", sync);
    };
  }, []);
  // shortcut: reads the box's place every frame while it is focused, which follows scrolling, the keyboard and animations alike; use scroll and visualViewport listeners if battery matters.
  useEffect(() => {
    if (!field) return;
    const { place, detach } = attach(field, mic.current!);
    let raf = 0;
    const frame = () => {
      // A box removed while focused (a dialog closed by a click outside it) sends no focusout in WebKit.
      if (!field.isConnected) return setField(null);
      place();
      raf = requestAnimationFrame(frame);
    };
    frame();
    return () => {
      cancelAnimationFrame(raf);
      detach();
    };
  }, [field]);
  return field && <Mic ref={mic} field={field} phase={phase} keys={keys} />;
}

function Wave({ listening, polishing, keys }: { listening: boolean; polishing: boolean; keys: string }) {
  const wave = useRef<HTMLDivElement>(null);
  const got = useSyncExternalStore(subscribe, () => download);
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    if (!listening) return;
    const t = setInterval(() => setSecs((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [listening]);
  useEffect(() => {
    const s = session;
    if (!listening || !s || !animates("wave")) return;
    const a = s.analyser;
    const data = new Uint8Array(a?.frequencyBinCount ?? 0);
    // Bars follow the voice: the middle ones the low frequencies, the outer ones the higher.
    // The desktop app's microphone gives only its loudness: the middle bars rise the most.
    const bar = a ? (i: number) => Math.max(0, data[1 + fromMiddle(i)] - 60) / 195 : (i: number) => s.level * (1 - fromMiddle(i) / BARS);
    let raf = 0;
    const draw = () => {
      const live = !a || a.context.state === "running";
      wave.current?.toggleAttribute("data-idle", !live);
      if (live) {
        a?.getByteFrequencyData(data);
        wave.current?.querySelectorAll("span").forEach((b, i) => (b.style.height = `${16 + 84 * bar(i)}%`));
      }
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [listening]);
  return (
    <div className="dictation" role="status" aria-live="polite">
      <div className="dictation-head">
        <span className="dictation-mic" data-on={listening || undefined}>
          <Icon name="mic" size={14} stroke={1.7} />
        </span>
        <span className="grow">
          {listening
            ? t("Listening")
            : polishing
              ? t("Rewriting with AI…")
              : got && got.done < got.total
                ? t("Downloading the speech model · {percent}", { percent: num(Math.floor((got.done / got.total) * 100) / 100, { style: "percent" }) })
                : t("Transcribing…")}
        </span>
        {listening && (
          <span className="mono faint" aria-hidden>
            {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")}
          </span>
        )}
      </div>
      <div ref={wave} className="dictation-wave" data-busy={!listening || undefined} aria-hidden>
        {Array.from({ length: BARS }, (_, i) => (
          <span key={i} style={{ "--d": fromMiddle(i) } as CSSProperties} />
        ))}
      </div>
      <div className="dictation-foot">
        <span className="hint dictation-keys grow">{listening ? t("{keys} again to finish", { keys: showKeys(keys) }) : t("{keys} again to cancel", { keys: showKeys(keys) })}</span>
        <button className="btn btn-sm" onPointerDown={(e) => e.preventDefault()} onClick={cancelDictation}>
          {t("Cancel")}
        </button>
        {/* No focus change on press: the text goes back into the box being typed in. */}
        <button className="btn btn-primary btn-sm" disabled={!listening} onPointerDown={(e) => e.preventDefault()} onClick={finish}>
          <Icon name="stop" size={11} stroke={2} />
          {t("Stop")}
        </button>
      </div>
    </div>
  );
}
