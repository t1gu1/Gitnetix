import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, type MouseEvent, createContext, useContext, useState } from "react";
import { copyAgentFile, copyImage, downloadAgentFile, downloadDataUrl, isLocal, revealAgentFile, revealPath } from "../api/transport";
import { t } from "../i18n";
import { copyToClipboard, toast } from "../lib/toast";
import type { MenuItem } from "./ContextMenu";
import { Zoom } from "./Zoom";

/** Where pictures that need a sign-in load from: the screen's Git host or tracker, through the app. `key` tells apart
 * two screens' pictures of the same name (Jira attachments go by name). */
export const PictureSource = createContext<{ key: string; load: (src: string) => Promise<string>; hidden?: boolean } | null>(null);

/** Inside a link: its pictures open the link, not full screen (a README's badges). */
export const Linked = createContext(false);

/** A picture from the web: an https one loads straight, with no referrer. One that fails (a private repository's, an
 * Azure DevOps attachment), a relative link (GitLab and Gitea uploads) or a Jira attachment's name then loads through
 * the app with the sign-in, where the screen gives a `PictureSource`. Else its alt text shows. A `hidden` source
 * keeps every picture as its alt text until the project allows them.
 * Out of a link, a click or Enter opens it full screen to zoom into, as an agent's images; ←/→ step through the other
 * pictures of the same text, and Download saves the one shown. */
export function Picture({ src, alt, ...rest }: { src: string; alt?: string; [attr: string]: unknown }) {
  const source = useContext(PictureSource);
  const linked = useContext(Linked);
  const direct = /^https:\/\//i.test(src);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState<{ pics: HTMLImageElement[]; at: number } | null>(null);
  const viaApp = !!source && !source.hidden && (!direct || failed);
  const q = useQuery({
    queryKey: ["picture", source?.key, src],
    queryFn: () => source!.load(src),
    enabled: viaApp,
    staleTime: Infinity,
    retry: false,
  });
  if (!(viaApp && q.data) && (viaApp || !direct || source?.hidden)) return <>{alt || null}</>;
  const open = (e: MouseEvent<HTMLImageElement> | KeyboardEvent<HTMLImageElement>) => {
    // Not also a click on what holds the text.
    e.stopPropagation();
    const img = e.currentTarget;
    // The text's other pictures, as they show now (one loaded through the app is a data: URL).
    const pics = [...(img.closest(".md")?.querySelectorAll<HTMLImageElement>("img.zoomable") ?? [])];
    setZoom(pics.includes(img) ? { pics, at: pics.indexOf(img) } : { pics: [img], at: 0 });
  };
  const zoomable = !linked && {
    className: "zoomable",
    role: "button",
    tabIndex: 0,
    "aria-label": alt ? t("Zoom into {name}", { name: alt }) : t("Zoom into the picture"),
    onClick: open,
    onKeyDown: (e: KeyboardEvent<HTMLImageElement>) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), open(e)),
  };
  const shown = zoom && zoom.pics[zoom.at];
  // Its right-click menu loads it as Download does.
  const loader = (el: HTMLImageElement | null) => {
    if (el && source) loaders.set(el, source.load);
  };
  return (
    <>
      {viaApp ? <img {...rest} {...zoomable} ref={loader} data-src={src} alt={alt} src={q.data} /> : <img {...rest} {...zoomable} ref={loader} data-src={src} alt={alt} src={src} referrerPolicy="no-referrer" onError={() => setFailed(true)} />}
      {shown && (
        <Zoom
          name={shown.alt || t("Picture")}
          onStep={zoom.pics.length > 1 ? (d) => setZoom({ ...zoom, at: (zoom.at + d + zoom.pics.length) % zoom.pics.length }) : undefined}
          onDownload={() => save(shown, source?.load)}
          onClose={() => {
            setZoom(null);
            shown.focus();
          }}
        >
          <img ref={loader} src={shown.currentSrc || shown.src} data-src={shown.dataset.src} alt={shown.alt} referrerPolicy="no-referrer" />
        </Zoom>
      )}
    </>
  );
}

/** The picture's contents as a data: URL: as shown, else through the screen's sign-in, else straight from its host
 * (which must allow it). */
async function contents(url: string, load?: (src: string) => Promise<string>) {
  if (url.startsWith("data:")) return url;
  if (load) {
    try {
      return await load(url);
    } catch {
      // Not the screen's host: its own.
    }
  }
  const r = await fetch(url, { referrerPolicy: "no-referrer" });
  if (!r.ok) throw new Error(t("its host answered {status}", { status: r.status }));
  const blob = await r.blob();
  return new Promise<string>((ok, no) => {
    const f = new FileReader();
    f.onload = () => ok(f.result as string);
    f.onerror = () => no(f.error);
    f.readAsDataURL(blob);
  });
}

/** A file name for picture `src` (a link, or a Jira attachment's name) with contents `data`: the link's last part, else
 * its alt text, with an extension from its type when it has none. No character a file name can't hold on Windows. */
function fileName(src: string, alt: string, data: string) {
  let base = src.split(/[?#]/)[0].split("/").pop() ?? "";
  try {
    base = decodeURIComponent(base);
  } catch {
    // Kept as written.
  }
  base = (base.trim() || alt.trim() || "picture").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_");
  const ext = /^data:image\/(\w+)/.exec(data)?.[1].replace("jpeg", "jpg");
  return /\.\w{2,5}$/.test(base) || !ext ? base : `${base}.${ext}`;
}

/** Saves picture `img` in Downloads on the desktop, else lets the browser download it. */
async function save(img: HTMLImageElement, load?: (src: string) => Promise<string>) {
  const src = img.dataset.src ?? img.src;
  try {
    const data = await contents(img.currentSrc || img.src, load);
    const name = fileName(src, img.alt, data);
    if (isLocal) return toast(t("Saved to {path}", { path: await downloadDataUrl(name, data) }), "ok");
    const a = document.createElement("a");
    a.href = data;
    a.download = name;
    a.click();
  } catch (e) {
    const vars = { name: img.alt, error: e instanceof Error ? e.message : String(e) };
    toast(img.alt ? t("Could not download {name}: {error}", vars) : t("Could not download the picture: {error}", vars), "error");
  }
}

/** The sign-in loaders of the pictures `Picture` shows, for their right-click menu. */
const loaders = new WeakMap<HTMLImageElement, (src: string) => Promise<string>>();

/** Picture `img` on the clipboard as an image: a PNG drawn from its contents (a canvas can't read a picture shown
 * straight from another site). */
async function copyPicture(img: HTMLImageElement) {
  const png = contents(img.currentSrc || img.src, loaders.get(img)).then(async (data) => {
    const pic = new Image();
    pic.src = data;
    await pic.decode();
    const c = document.createElement("canvas");
    c.width = pic.naturalWidth || img.width;
    c.height = pic.naturalHeight || img.height;
    c.getContext("2d")!.drawImage(pic, 0, 0, c.width, c.height);
    return c.toDataURL("image/png");
  });
  if (isLocal) return copyImage(await png);
  // Safari takes a write only while the click is handled: the picture comes after.
  return navigator.clipboard.write([new ClipboardItem({ "image/png": png.then((d) => fetch(d)).then((r) => r.blob()) })]);
}

/** The right-click menu of picture `img`, wherever it shows. `data-src` is where it comes from: a link, or the file of
 * agent session `data-agent`, which Copy file, Download and Open in file explorer take as is. `data-path`: it is that
 * file on this computer. */
export function pictureMenu(img: HTMLImageElement): MenuItem[] {
  const { src, agent, path } = img.dataset;
  const name = img.alt;
  const fail = (what: "copy" | "save" | "show") => (e: unknown) => {
    const vars = { name, error: e instanceof Error ? e.message : String(e) };
    const said = name
      ? { copy: t("Could not copy {name}: {error}", vars), save: t("Could not save {name}: {error}", vars), show: t("Could not show {name}: {error}", vars) }
      : { copy: t("Could not copy the picture: {error}", vars), save: t("Could not save the picture: {error}", vars), show: t("Could not show the picture: {error}", vars) };
    toast(said[what], "error");
  };
  const file = isLocal && agent ? src : undefined;
  // A click opens it full screen: itself, or the button it sits in.
  const opener = img.closest<HTMLElement>(".zoomable, .ag-shot-open");
  const items: MenuItem[] = [{ id: "copy", label: t("Copy image"), icon: "copy", run: () => copyPicture(img).then(() => toast(t("Copied"), "ok"), fail("copy")) }];
  if (file) items.push({ id: "file", label: t("Copy file"), icon: "file", run: () => copyAgentFile(agent!, file).then(() => toast(t("Copied"), "ok"), fail("copy")) });
  if (src && /^https?:\/\//i.test(src)) items.push({ id: "link", label: t("Copy image link"), icon: "link", run: () => copyToClipboard(src) });
  items.push({
    id: "download",
    label: t("Download"),
    icon: "download",
    run: () => (file ? downloadAgentFile(agent!, file).then((to) => toast(t("Saved to {path}", { path: to }), "ok"), fail("save")) : save(img, loaders.get(img))),
  });
  if (file || (isLocal && path)) items.push({ id: "reveal", label: t("Open in file explorer"), icon: "folder", run: () => (file ? revealAgentFile(agent!, file) : revealPath(path!)).catch(fail("show")) });
  if (opener) items.push("sep", { id: "zoom", label: t("Open full screen"), icon: "maximize", run: () => opener.click() });
  return items;
}
