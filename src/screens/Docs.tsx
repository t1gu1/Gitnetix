import { useEffect, useMemo, useRef, useState } from "react";

import { useBlobs, useDiff, useFiles } from "../api/hooks";
import { decodeText } from "../components/ImageDiff";
import { Icon } from "../components/Icon";
import { Empty, ErrorBox, Loading } from "../components/ui";
import { num, t, tn } from "../i18n";
import { docGroups, outline } from "../lib/docs";
import { useStored } from "../lib/stored";
import { copyToClipboard } from "../lib/toast";
import { MarkdownPreview, RevealFile, useCheckoutPath } from "./Workspace";

const ZOOM_MIN = 0.7;
const ZOOM_MAX = 2;
/** A saved text zoom, or 100% when it is not a number in range. */
const parseZoom = (s: string) => {
  const z = Number(s);
  return z >= ZOOM_MIN && z <= ZOOM_MAX ? z : 1;
};
/** A group's heading: the two named groups translated, a folder's path as it is. */
const groupName = (name: string) => (name === "READMEs" ? t("READMEs") : name === "Project" ? t("Project") : name);

/** Every Markdown file of `branch` as it is there (with the uncommitted changes when it is checked out): the list on the
 * left, READMEs first; the open file rendered in the middle; its headings and what the branch changed in it on the right. */
export function Docs({ pid, branch, onClose }: { pid: string; branch: string; onClose: () => void }) {
  const files = useFiles(pid, branch, "project");
  // What the branch changed against its base, for the +/- counts.
  const changed = useFiles(pid, branch, "branch").data;
  const root = useCheckoutPath(pid, branch);
  const [find, setFind] = useState("");
  const all = useMemo(() => docGroups((files.data ?? []).filter((f) => f.status !== "D").map((f) => f.path)), [files.data]);
  const count = all.reduce((n, g) => n + g.paths.length, 0);
  const q = find.trim().toLowerCase();
  const groups = q ? all.map((g) => ({ ...g, paths: g.paths.filter((p) => p.toLowerCase().includes(q)) })).filter((g) => g.paths.length) : all;
  const [picked, setPicked] = useState<string>();
  const path = picked && all.some((g) => g.paths.includes(picked)) ? picked : all[0]?.paths[0];
  const blobs = useBlobs(pid, branch, "project", path);
  // The same version as the text: the project's diff, so its lines line up with the preview's.
  const hunks = useDiff(pid, branch, "project", path).data;
  const text = useMemo(() => decodeText(blobs.data?.new ?? blobs.data?.old), [blobs.data]);
  const heads = useMemo(() => (typeof text === "string" ? outline(text) : []), [text]);
  const lines = typeof text === "string" ? text.replace(/\n$/, "").split("\n").length : 0;
  const diffOf = (p: string) => changed?.find((f) => f.path === p && f.additions + f.deletions > 0);
  const diff = path ? diffOf(path) : undefined;
  const reader = useRef<HTMLElement>(null);
  // The text size of every project's docs: one app-wide value.
  const [zoom, setZoom] = useStored("gnx.docs.zoom", 1, parseZoom, String);
  const zoomBy = (d: number) => setZoom(Math.round((zoom + d) * 10) / 10);

  // Escape goes back to the map, as from a branch full screen; outside a field, a dialog or a menu.
  const back = useRef(onClose);
  back.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || (e.target as HTMLElement).closest("input, textarea, select, [contenteditable], .xterm")) return;
      if (document.querySelector("[role=dialog], [role=menu]")) return;
      e.preventDefault();
      back.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** Scrolls the reader to the rendered heading with these words. */
  const goTo = (words: string) => {
    const h = [...(reader.current?.querySelectorAll(".md :is(h2, h3)") ?? [])].find((el) => el.textContent?.replace(/\s+/g, " ").trim() === words);
    h?.scrollIntoView({ block: "start" });
  };

  return (
    <main className="ws docs">
      <div className="ws-head">
        <div className="focus-head">
          <button className="btn btn-sm focus-back" data-tip={t("Back to the branch map (Esc)")} onClick={onClose}>
            <Icon name="back" size={14} />
            <span className="hide-narrow">{t("Branch map")}</span>
            <kbd className="hide-narrow">{t("key|Esc")}</kbd>
          </button>
          <h2 className="map-title">{t("Docs")}</h2>
          <span className="docs-branch mono" data-tip={t("The files as they are on this branch")}>
            <Icon name="branch" size={12} />
            {branch}
          </span>
          <input
            className="input docs-find"
            type="search"
            placeholder={tn(count, "Filter {n} doc", "Filter {n} docs")}
            aria-label={t("Filter the docs by path")}
            value={find}
            onChange={(e) => setFind(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && find && (e.preventDefault(), setFind(""))}
          />
        </div>
      </div>
      <div className="ws-body docs-body">
        <nav className="docs-list" aria-label={t("Docs")}>
          {files.isLoading && <Loading />}
          <ErrorBox error={files.error} />
          {files.data && count === 0 && <Empty>{t("No Markdown files on {branch}.", { branch })}</Empty>}
          {count > 0 && groups.length === 0 && <Empty>{t("No doc path has \"{text}\".", { text: find.trim() })}</Empty>}
          {groups.map((g) => (
            <section key={g.name} aria-label={groupName(g.name)}>
              <h3 className={`docs-lab${g.name.endsWith("/") ? " mono" : ""}`}>
                {groupName(g.name)}
                <span className="mono">{g.paths.length}</span>
              </h3>
              {g.paths.map((p) => {
                const d = diffOf(p);
                const cut = p.lastIndexOf("/");
                return (
                  <button key={p} className="docs-item" aria-current={p === path || undefined} onClick={() => setPicked(p)}>
                    <Icon name="file" size={14} />
                    <span className="docs-item-name">
                      <span>{p.slice(cut + 1)}</span>
                      {cut > 0 && <span className="mono">{p.slice(0, cut + 1)}</span>}
                    </span>
                    {d && (
                      <span className="docs-nums mono" data-tip={t("Lines this branch added and removed")}>
                        <Nums f={d} />
                      </span>
                    )}
                  </button>
                );
              })}
            </section>
          ))}
        </nav>
        {/* Keyed: another file opens at its top. */}
        <section key={path} ref={reader} className="docs-read" aria-label={path ?? t("Doc")}>
          {path && (
            <div className="docs-crumb">
              <span className="mono">{path}</span>
              {typeof text === "string" && <span className="faint">{tn(lines, "{n} line", "{n} lines")}</span>}
              <span className="grow" />
              <div className="map-group map-zoom" role="group" aria-label={t("Text size")}>
                <button className="btn btn-ghost btn-sm btn-icon" aria-label={t("Smaller text")} data-tip={t("Smaller text")} disabled={zoom <= ZOOM_MIN} onClick={() => zoomBy(-0.1)}>
                  <Icon name="minus" size={13} />
                </button>
                <span aria-live="polite">{num(zoom, { style: "percent" })}</span>
                <button className="btn btn-ghost btn-sm btn-icon" aria-label={t("Larger text")} data-tip={t("Larger text")} disabled={zoom >= ZOOM_MAX} onClick={() => zoomBy(0.1)}>
                  <Icon name="plus" size={13} />
                </button>
              </div>
              <RevealFile root={root} path={path} />
              <button className="btn btn-sm btn-icon" aria-label={t("Copy path")} data-tip={t("Copy path")} onClick={() => copyToClipboard(path)}>
                <Icon name="copy" size={12} />
              </button>
            </div>
          )}
          {path && blobs.isLoading && <Loading />}
          <ErrorBox error={blobs.error} />
          {text === null && <Empty>{t("Not a text file.")}</Empty>}
          {path && typeof text === "string" && (
            <div style={{ zoom }}>
              <MarkdownPreview pid={pid} branch={branch} mode="project" path={path} text={text} hunks={hunks} />
            </div>
          )}
        </section>
        <aside className="docs-toc" aria-label={t("On this page")}>
          {heads.length > 0 && (
            <>
              <h3 className="docs-lab">{t("On this page")}</h3>
              {heads.map((h, i) => (
                <button key={i} className={h.depth === 3 ? "sub" : undefined} onClick={() => goTo(h.text)}>
                  {h.text}
                </button>
              ))}
            </>
          )}
          {diff && (
            <>
              <h3 className="docs-lab">{t("On this branch")}</h3>
              <div className="docs-kv">
                <span>{t("lines|Changed")}</span>
                <span className="mono">
                  <Nums f={diff} />
                </span>
              </div>
            </>
          )}
        </aside>
      </div>
    </main>
  );
}

/** A file's added and removed line counts, each only when there are some. */
function Nums({ f }: { f: { additions: number; deletions: number } }) {
  return (
    <>
      {f.additions > 0 && <span className="c-add">+{f.additions}</span>}
      {f.additions > 0 && f.deletions > 0 && " "}
      {f.deletions > 0 && <span className="c-del">−{f.deletions}</span>}
    </>
  );
}
