import { useEffect, useState, type MouseEvent } from "react";

import { queryClient, useAction } from "../api/hooks";
import { rpc } from "../api/transport";
import type { Stash, StashApplied } from "../api/types";
import { ContextMenu, type MenuItem } from "../components/ContextMenu";
import { Icon } from "../components/Icon";
import { Empty, ErrorBox, Modal } from "../components/ui";
import { t, tn, tx } from "../i18n";
import { ago, stashCount } from "../lib/format";
import { copyToClipboard, toast } from "../lib/toast";
import { stamp } from "./FileHistory";
import { clashToast } from "./RebaseRun";

/**
 * Stashes, in place of the focus view's timeline: one branch's, or every one. Picking a
 * stash opens it in place of the list, over its files; it can then be popped, applied or
 * dropped. Every stash's list can be cleaned up: drop the picked ones at once.
 */
export function StashList({
  active,
  pid,
  stashes,
  branch,
  total,
  selected,
  targetOf,
  exists,
  onPick,
  onShowAll,
  onBack,
}: {
  active: boolean;
  pid: string;
  /** Stashes to list, newest first. */
  stashes: Stash[];
  /** Branch they were made on; undefined = every stash. */
  branch?: string;
  /** Stashes of the whole project. */
  total: number;
  /** Picked stash's SHA. */
  selected?: string;
  /** Checked-out branch a stash goes back onto (its own when checked out); undefined = none. */
  targetOf: (s: Stash) => string | undefined;
  /** Whether a branch is still there, here or on origin. */
  exists: (branch: string) => boolean;
  onPick: (s?: Stash) => void;
  onShowAll: () => void;
  /** Out of the picked stash, else out of the list. */
  onBack: () => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number; alignRight: boolean; s: Stash } | null>(null);
  const [dropping, setDropping] = useState<Stash | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const inv = [["overview", pid], ["files", pid], ["diff", pid]];
  const apply = useAction<StashApplied, { projectId: string; branch: string; sha: string; pop: boolean }>("stashes.apply", { invalidate: inv });
  const current = stashes.find((s) => s.sha === selected);

  const run = (s: Stash, pop: boolean) => {
    const onto = targetOf(s);
    if (!onto) return;
    apply.mutate(
      { projectId: pid, branch: onto, sha: s.sha, pop },
      {
        onSuccess: (r) => {
          if (r.conflicts.length) {
            clashToast(pid, onto, tn(r.conflicts.length, "Applied onto {branch} with {n} conflict: resolve it in its WIP files. The stash is kept.", "Applied onto {branch} with {n} conflicts: resolve them in its WIP files. The stash is kept.", { branch: onto }));
            return;
          }
          toast(r.dropped ? t("Popped onto {branch}", { branch: onto }) : t("Applied onto {branch}, stash kept", { branch: onto }), "ok");
          if (r.dropped && s.sha === selected) onPick(undefined);
        },
      },
    );
  };

  const items = (s: Stash): MenuItem[] => {
    const onto = targetOf(s);
    const hint = onto ? undefined : t("nothing checked out");
    return [
      // Its own key: beside the hint, French, German and Spanish have no room for "apply and drop" in the row.
      { id: "pop", label: tx("menu|Pop onto {branch}", { branch: <span className="mono">{onto ?? "…"}</span> }), icon: "unstash", hint: hint ?? t("then drop it"), disabled: !onto, run: () => run(s, true) },
      { id: "apply", label: tx("Apply onto {branch}", { branch: <span className="mono">{onto ?? "…"}</span> }), icon: "unstash", hint: hint ?? t("keep it"), disabled: !onto, run: () => run(s, false) },
      "sep",
      { id: "copy", label: t("Copy SHA"), icon: "edit", hint: <span className="mono">{s.sha.slice(0, 7)}</span>, run: () => copyToClipboard(s.sha) },
      "sep",
      { id: "drop", label: t("Drop stash…"), icon: "trash", danger: true, run: () => setDropping(s) },
    ];
  };

  // Same anchoring as the branch menu: the pointer on right-click, under the button (or row, from the keyboard) otherwise.
  const openMenu = (s: Stash, e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (e.type !== "contextmenu") return setMenu({ x: r.right, y: r.bottom + 2, alignRight: true, s });
    // Keyboard-opened context menus report (0, 0): anchor to the row instead.
    const fromKey = e.clientX === 0 && e.clientY === 0;
    setMenu({ x: fromKey ? r.left : e.clientX, y: fromKey ? r.bottom + 2 : e.clientY, alignRight: false, s });
  };

  // Escape goes back, unless it is closing something else or typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || (e.target as HTMLElement).closest("input, textarea")) return;
      if (document.querySelector("[role=dialog], [role=menu]")) return;
      onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  const onto = current && targetOf(current);
  const applying = apply.isPending ? apply.variables?.sha : undefined;
  const meta = (s: Stash, named: boolean) => (
    <span className="commit-meta">
      {named && <span className="mono ellipsis" title={s.branch ?? undefined}>{s.branch ?? t("detached HEAD")}</span>}
      {s.untracked && <span title={t("Holds untracked files too")} style={{ whiteSpace: "nowrap" }}>{t("+ untracked")}</span>}
      <span title={stamp(s.date)} style={{ whiteSpace: "nowrap" }}>{ago(s.date)}</span>
    </span>
  );
  return (
    <section aria-label={branch ? t("Stashes of {branch}", { branch }) : t("Stashes")} className="ws-releases" style={current && { flex: "0 0 auto" }} data-pane data-active={active}>
      <div className="pane-head">
        <span className="row" style={{ gap: 6, minWidth: 0 }}>
          <button
            className="btn btn-sm btn-icon pane-back"
            aria-label={current ? t("Back to the stashes") : t("Back to the timeline")}
            data-tip={current ? t("Back to the stashes (Esc)") : t("Back to the timeline (Esc)")}
            onClick={onBack}
          >
            <Icon name="back" size={13} />
          </button>
          {current ? <span className="label">{t("noun|Stash")}</span> : branch ? <span className="mono ellipsis" style={{ fontSize: 12.5 }}>{branch}</span> : <span className="label">{t("Stashes")}</span>}
        </span>
        {current ? null : branch && total > stashes.length ? (
          <button className="btn btn-ghost btn-sm" data-tip={t("Every stash of the project")} onClick={onShowAll}>
            {tn(total, "stashes|All {n}", "stashes|All {n}")}
          </button>
        ) : (
          <span className="row" style={{ gap: 8 }}>
            <span className="faint" style={{ fontSize: 11.5, whiteSpace: "nowrap" }}>{stashCount(stashes.length)}</span>
            {!branch && stashes.length > 0 && (
              <button className="btn btn-sm" title={t("Pick which stashes to drop")} onClick={() => setCleaning(true)}>
                {t("Clean up")}
              </button>
            )}
          </span>
        )}
      </div>
      {/* Hidden, not gone, under an open stash: back finds it where it was scrolled. */}
      <div className="scroll commits" style={{ flex: "1 1 auto", display: current && "none" }}>
        {stashes.map((s) => {
          const to = targetOf(s);
          const pop = to ? t("Pop onto {branch}, then drop the stash", { branch: to }) : t("Check out a branch to pop it onto");
          const more = t("More actions for stash {sha}", { sha: s.sha.slice(0, 7) });
          return (
            <div key={s.sha} className="stash-row" onContextMenu={(e) => openMenu(s, e)}>
              <button className="commit-row" onClick={() => onPick(s)}>
                <span className="commit-subject">{s.message}</span>
                {meta(s, !branch)}
              </button>
              {/* Same split as a branch: the suggested action, then drop over "…". */}
              <span className="tree-acts">
                <span className="acts">
                  <button className="act act-main" disabled={!to || apply.isPending} aria-label={pop} data-tip={pop} onClick={() => run(s, true)}>
                    {applying === s.sha ? <span className="spinner" /> : <Icon name="unstash" size={16} />}
                  </button>
                  <span className="act-stack">
                    <button className="act btn-danger" aria-label={t("Drop stash")} data-tip={t("Drop stash")} onClick={() => setDropping(s)}>
                      <Icon name="trash" size={14} />
                    </button>
                    <button className="act" aria-label={more} data-tip={more} aria-haspopup="menu" onClick={(e) => openMenu(s, e)}>
                      <Icon name="more" size={14} />
                    </button>
                  </span>
                </span>
              </span>
            </div>
          );
        })}
        {stashes.length === 0 && <Empty>{branch ? tx("No stashes made on {branch}.", { branch: <span className="mono">{branch}</span> }) : t("No stashes.")}</Empty>}
      </div>
      {current && (
        <div className="col" style={{ gap: 12, padding: "14px 16px", borderBottom: "1px solid var(--line)" }}>
          <div className="col" style={{ gap: 3 }}>
            <span className="commit-subject">{current.message}</span>
            {meta(current, true)}
          </div>
          {current.auto && (
            <span className="hint">{t("Git set these changes aside for a rebase or a merge, and kept this copy because they didn't go back cleanly. Drop it once your branch has them.")}</span>
          )}
          {current.branch && !exists(current.branch) ? (
            <span className="hint">{tx("Made on {branch}, which no longer exists.", { branch: <span className="mono">{current.branch}</span> })}</span>
          ) : onto && current.branch && onto !== current.branch && (
            <span className="hint">
              {tx("Made on {branch}, which isn't checked out.", { branch: <span className="mono">{current.branch}</span> })}
            </span>
          )}
          {/* French, German and Spanish name both steps of a pop: too long for one line with the others. */}
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            <button
              className="btn btn-primary btn-md grow"
              disabled={!onto || apply.isPending}
              data-tip={onto ? t("Put these changes back on {branch}, then drop the stash", { branch: onto }) : t("Check out a branch to pop it onto")}
              onClick={() => run(current, true)}
            >
              {apply.isPending ? <span className="spinner" /> : <Icon name="unstash" size={13} />}
              <span className="ellipsis">{tx("Pop onto {branch}", { branch: <span className="mono">{onto ?? "…"}</span> })}</span>
            </button>
            <button className="btn btn-md" disabled={!onto || apply.isPending} data-tip={t("Apply and keep the stash")} onClick={() => run(current, false)}>
              {t("Apply")}
            </button>
            <button className="btn btn-md btn-icon" aria-label={t("Drop stash")} data-tip={t("Drop stash")} onClick={() => setDropping(current)}>
              <Icon name="trash" size={13} />
            </button>
          </div>
        </div>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} alignRight={menu.alignRight} label={t("Actions for stash {sha}", { sha: menu.s.sha.slice(0, 7) })} items={items(menu.s)} onClose={() => setMenu(null)} />}
      {dropping && <DropStashModal pid={pid} stash={dropping} onDone={() => dropping.sha === selected && onPick(undefined)} onClose={() => setDropping(null)} />}
      {cleaning && <StashCleanupModal pid={pid} stashes={stashes} onDropped={(gone) => selected && gone.includes(selected) && onPick(undefined)} onClose={() => setCleaning(false)} />}
    </section>
  );
}

function DropStashModal({ pid, stash, onDone, onClose }: { pid: string; stash: Stash; onDone: () => void; onClose: () => void }) {
  const drop = useAction("stashes.drop", { invalidate: [["overview", pid], ["files", pid], ["diff", pid]], success: t("Stash dropped") });
  return (
    <Modal
      title={t("Drop stash")}
      sub={stash.message}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-md" autoFocus onClick={onClose}>
            {t("Back")}
          </button>
          <button
            className="btn btn-md btn-danger"
            disabled={drop.isPending}
            onClick={() => drop.mutate({ projectId: pid, sha: stash.sha }, { onSuccess: () => { onDone(); onClose(); } })}
          >
            {drop.isPending && <span className="spinner" />}
            {t("stash|Drop")}
          </button>
        </>
      }
    >
      <p style={{ margin: 0, lineHeight: 1.55 }}>
        {stash.branch
          ? tx("Deletes this stash made on {branch} {when}. Its changes are lost unless they were applied somewhere.", { branch: <span className="mono">{stash.branch}</span>, when: ago(stash.date) })
          : t("Deletes this stash made {when}. Its changes are lost unless they were applied somewhere.", { when: ago(stash.date) })}
      </p>
      {drop.error && <ErrorBox error={drop.error} />}
    </Modal>
  );
}

/** Pick stashes to drop at once. Nothing is picked up front: each holds work kept nowhere else. */
function StashCleanupModal({ pid, stashes, onDropped, onClose }: { pid: string; stashes: Stash[]; onDropped: (shas: string[]) => void; onClose: () => void }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const flip = (sha: string) => {
    const next = new Set(picked);
    if (next.has(sha)) next.delete(sha);
    else next.add(sha);
    setPicked(next);
  };
  const all = picked.size === stashes.length;
  // One at a time: dropping shifts the stash@{n} positions the others sit at.
  const drop = async () => {
    setBusy(true);
    const gone: string[] = [];
    try {
      for (const sha of picked) {
        await rpc("stashes.drop", { projectId: pid, sha });
        gone.push(sha);
      }
    } catch (e) {
      toast((e as Error).message, "error");
    }
    for (const k of [["overview", pid], ["files", pid], ["diff", pid]]) queryClient.invalidateQueries({ queryKey: k });
    if (gone.length) toast(tn(gone.length, "Dropped {n} stash", "Dropped {n} stashes"), "ok");
    onDropped(gone);
    onClose();
  };
  return (
    <Modal
      title={t("Clean up stashes")}
      sub={stashCount(stashes.length)}
      onClose={busy ? () => {} : onClose}
      footer={
        <>
          <button className="btn btn-md" disabled={busy} onClick={onClose}>
            {t("Back")}
          </button>
          <button className="btn btn-md btn-danger" disabled={!picked.size || busy} onClick={drop}>
            {busy && <span className="spinner" />}
            {tn(picked.size, "Drop {n} stash", "Drop {n} stashes")}
          </button>
        </>
      }
    >
      <p style={{ margin: 0, lineHeight: 1.55 }}>{t("Their changes are lost unless they were applied somewhere. Pick the ones you no longer need.")}</p>
      <label className="check">
        <input type="checkbox" checked={all} disabled={busy} onChange={() => setPicked(all ? new Set() : new Set(stashes.map((s) => s.sha)))} />
        <span>{tn(stashes.length, "stashes|All {n}", "stashes|All {n}")}</span>
      </label>
      <ul className="col" style={{ margin: 0, padding: 0, listStyle: "none", gap: 4 }}>
        {stashes.map((s) => (
          <li key={s.sha}>
            <label className="check">
              <input type="checkbox" checked={picked.has(s.sha)} disabled={busy} onChange={() => flip(s.sha)} />
              <span className="ellipsis">{s.message}</span>
              <span className="mono faint ellipsis">{s.branch ?? t("detached HEAD")}</span>
              <span className="faint" style={{ whiteSpace: "nowrap" }}>{ago(s.date)}</span>
            </label>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
