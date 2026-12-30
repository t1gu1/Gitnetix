import { useState, type ReactNode } from "react";

import { useAiOn, useProjectPrefs, useProjectTemplates } from "../api/hooks";
import { t } from "../i18n";
import { useNav } from "../lib/nav";
import { ContextMenu, type Entry } from "./ContextMenu";
import { Icon } from "./Icon";
import { WRITE_LANGS } from "./ui";

/**
 * What AI writes a project's commit messages or pull requests with: a button showing the language's code ("fr"), opening
 * the templates and the languages as two columns of one menu. Each pick is kept for the project. `attached`: it is the
 * second half of the button (a `split-btn`) or of the picked segment (a `seg-split`) that has AI write. `leave`: closes
 * the dialog it is in, before the templates page opens.
 */
export function WriteOptions({ pid, kind, attached, leave }: { pid: string; kind: "commit" | "pr"; attached?: boolean; leave?: () => void }) {
  const nav = useNav();
  const aiOn = useAiOn(kind);
  const { genLang, setGenLang, setGenTemplate } = useProjectPrefs(pid);
  const { team, own, usual, template } = useProjectTemplates(kind, pid);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  if (!aiOn) return null;
  const picked = genLang[kind];
  const language = WRITE_LANGS.find((l) => l.value === picked)?.label;
  const summary = [template?.name, language].filter(Boolean).join(" · ");
  const row = (id: string, label: string, on: boolean, run: () => void): Entry => ({ id, label, icon: null, hint: on && <Icon name="check" size={13} />, keep: true, run });
  const head = (text: string): ReactNode => (
    <span className="ctx-head-row">
      <span className="grow ellipsis">{text}</span>
      <span className="faint">{t("this project")}</span>
    </span>
  );
  return (
    <>
      <button
        type="button"
        className={`btn btn-sm write-opts ${attached ? "split-more" : "btn-ghost"}`}
        aria-haspopup="menu"
        aria-label={t("AI writing options: {summary}", { summary })}
        data-tip={t("{summary} · kept for this project", { summary })}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: r.right, y: r.bottom + 2 });
        }}
      >
        {!attached && <Icon name="sparkle" size={12} />}
        {picked === "spoken" ? <Icon name="mic" size={12} /> : <span className="ellipsis">{picked?.split("-")[0] || t("Language")}</span>}
        <Icon name="chevronDown" size={10} />
      </button>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          alignRight
          columns
          label={t("AI writing options")}
          onClose={() => setMenu(null)}
          items={[
            { heading: head(t("Template")) },
            // The default one is saved as none: it follows a change of default.
            ...[...team, ...own].map((x) => row(x.id, x.name, x === template, () => setGenTemplate({ [kind]: x === usual ? "" : x.id }))),
            { id: "templates", label: t("Show AI templates"), icon: "sparkle", run: () => (leave?.(), nav.go({ name: "menu", section: "templates" })) },
            "sep",
            { heading: head(t("Language")) },
            ...WRITE_LANGS.map((l) => row(l.value, l.label, l.value === picked, () => setGenLang({ [kind]: l.value }))),
          ]}
        />
      )}
    </>
  );
}
