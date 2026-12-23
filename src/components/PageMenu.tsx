import { useEffect, useState } from "react";

import { t } from "../i18n";
import { copyToClipboard } from "../lib/toast";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { pictureMenu } from "./Picture";

/** Gitnetix's right-click menu on pictures and code blocks anywhere, in place of the web view's, whose picture items
 * do nothing in the app. What has a menu of its own (a branch, the code view) keeps it. */
export function PageMenu() {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[]; label: string } | null>(null);
  useEffect(() => {
    const open = (e: MouseEvent) => {
      if (e.defaultPrevented || !(e.target instanceof Element)) return;
      const img = e.target.closest("img");
      const pre = !img && e.target.closest("pre");
      if (!img && !pre) return;
      e.preventDefault();
      setMenu({ x: e.clientX, y: e.clientY, items: img ? pictureMenu(img) : codeMenu(pre as HTMLElement), label: img ? t("Picture") : t("Code") });
    };
    window.addEventListener("contextmenu", open);
    return () => window.removeEventListener("contextmenu", open);
  }, []);
  return menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />;
}

/** A code block's (a reply's, a file preview, a command's output): the text selected in it, and all of it. */
function codeMenu(pre: HTMLElement): MenuItem[] {
  const sel = window.getSelection();
  const picked = sel && !sel.isCollapsed && pre.contains(sel.anchorNode) ? sel.toString() : "";
  const items: MenuItem[] = [];
  if (picked) items.push({ id: "copy", label: t("Copy"), icon: "copy", run: () => copyToClipboard(picked) });
  items.push({ id: "all", label: t("Copy all"), icon: "fileCode", run: () => copyToClipboard(pre.textContent ?? "") });
  return items;
}
