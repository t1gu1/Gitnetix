import { Fragment, useRef, useState, type PointerEvent } from "react";

import { useProjectPrefs, useTagV } from "../api/hooks";
import type { BranchType, Project } from "../api/types";
import { t, tn, tx } from "../i18n";
import { kindOf, kindTexts } from "../lib/kinds";
import { Icon } from "./Icon";
import { SheetBox, SheetLabel } from "./Sheet";
import { moveTo } from "./TopBar";
import { Seg } from "./ui";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Can start a branch name (`wip`): the backend's `custom_type` checks it again. Release is the release dialog's. */
const validType = (id: string) => /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,39}$/.test(id) && !id.endsWith(".lock") && !id.includes("..") && !same(id, "release");

/** `feat` → Feature; a type of the user's own (`wip`) → Wip. */
export const typeLabel = (id: string) => (id === "release" ? t("branch type|Release") : kindTexts(id).label);

/** `list` with `id` in the first unpinned place: the unpinned ones from there move down one, past the pinned ones, which keep their places.
 * The backend's `BranchTypes::add`: keep the two in step. */
export function placed(list: BranchType[], id: string): BranchType[] {
  const free = [{ id, pinned: false }, ...list.filter((t) => !t.pinned)];
  return [...list.map((t) => (t.pinned ? t : free.shift()!)), ...free];
}

/** The type a branch name's prefix says (`feature/x` → feat, `WIP/x` → a listed `wip`, else `WIP`), or `picked` when it has none. */
export function typeOfName(list: BranchType[], name: string, picked: string) {
  const p = name.slice(0, Math.max(name.indexOf("/"), 0));
  if (!validType(p)) return picked;
  return kindOf(p) ?? list.find((t) => same(t.id, p))?.id ?? p;
}

/** The type a new branch starts on: Feature, or the first listed when Feature was removed. New types go first, so not simply the first. */
export const firstType = (list: BranchType[]) => (list.some((t) => t.id === "feat") ? "feat" : (list.find((t) => t.id !== "release")?.id ?? "feat"));

/** `name` with its prefix swapped for type `k` (`feat/x` → `fix/x`); a name without one stays as it is. */
export const withType = (name: string, k: string) => (name.indexOf("/") > 0 ? `${k}/${name.slice(name.indexOf("/") + 1)}` : name);

/** The project's first 12 branch types (6 on one row), and `value` in the first unpinned place when it is not among them.
 * Release always gets a place too: the last one neither picked nor pinned. One not saved yet, typed as a branch name's prefix, shines: creating the branch saves it. */
export function TypePicker({ pid, value, onChange, release = true, size }: { pid: string; value: string; onChange: (k: string) => void; release?: boolean; size?: "lg" }) {
  const { branchTypes: bt } = useProjectPrefs(pid);
  const list = release ? bt.list : bt.list.filter((x) => x.id !== "release");
  const max = bt.oneRow ? 6 : 12;
  let shown = list.slice(0, max);
  if (!shown.some((x) => x.id === value)) {
    shown = placed(shown, value).slice(0, max);
    // Every place pinned: it takes the last one.
    if (!shown.some((x) => x.id === value)) shown[max - 1] = { id: value, pinned: false };
  }
  // Release opens the new release dialog: listed further down, it still shows.
  const rel = release && list.find((x) => x.id === "release");
  if (rel && !shown.some((x) => x.id === "release")) {
    const last = (keep: (x: BranchType) => boolean) => shown.reduce((at, x, i) => (x.id !== value && keep(x) ? i : at), -1);
    const at = last((x) => !x.pinned);
    const i = at >= 0 ? at : last(() => true);
    if (i >= 0) shown[i] = rel;
  }
  const fresh = !list.some((x) => x.id === value);
  const options = shown.map((x) => ({
    value: x.id,
    label: fresh && x.id === value ? <span className="glow-working" data-tip={t("New: saved with the branch")}><span>{typeLabel(x.id)}</span></span> : typeLabel(x.id),
  }));
  return <Seg grid cols={6} size={size} label={t("Type")} value={value} onChange={onChange} options={options} />;
}

/** Order, pin, add and remove the project's branch types, and pick one row or two. Release opens the new release dialog: it moves but stays; its row also picks how version tags read.
 * `sheet`: the settings page's layout, the shown types in the dialog's rows, then the ones not shown and the field adding one, each in a box. */
export function BranchTypesEditor({ pid, sheet }: { pid: string; sheet?: boolean }) {
  const { branchTypes: bt, setBranchTypes } = useProjectPrefs(pid);
  const tagV = useTagV(pid);
  const [typed, setTyped] = useState("");
  const max = bt.oneRow ? 6 : 12;
  const save = (list: BranchType[]) => setBranchTypes({ list });
  const move = (i: number, by: number) => {
    const l = [...bt.list];
    [l[i], l[i + by]] = [l[i + by], l[i]];
    save(l);
  };
  // Dragged by its grip with pointer events, like the project tabs (HTML5 drag-and-drop clashes with the webview's folder drop).
  // The list holds the capture: the dragged row's DOM node moves as it is reordered, which would drop it.
  const [drag, setDrag] = useState<{ id: string; index: number } | null>(null);
  const rows = useRef(new Map<string, HTMLElement>());
  const shown = drag ? moveTo(bt.list, drag.id, drag.index) : bt.list;
  // Slot for the dragged row: how many other rows sit above the pointer.
  const indexAt = (id: string, y: number) =>
    bt.list.filter((x) => {
      const r = x.id !== id && rows.current.get(x.id)?.getBoundingClientRect();
      return r && r.top + r.height / 2 < y;
    }).length;
  // In the sheet the rows sit in columns and boxes: the slot is the row under the pointer.
  const slotAt = (e: PointerEvent, d: { id: string; index: number }) => {
    if (!sheet) return indexAt(d.id, e.clientY);
    const over = (document.elementFromPoint(e.clientX, e.clientY)?.closest("[data-type]") as HTMLElement | null)?.dataset.type;
    const i = shown.findIndex((x) => x.id === over);
    return i < 0 ? d.index : i;
  };
  const endDrag = () => {
    if (drag && shown.map((x) => x.id).join() !== bt.list.map((x) => x.id).join()) save(shown);
    setDrag(null);
  };
  // Spaces become dashes, as in a branch name; an alias is its type (`feature` is Feature).
  const id = kindOf(typed.trim()) ?? typed.trim().replace(/\s+/g, "-");
  const listed = bt.list.some((x) => same(x.id, id));
  const add = () => {
    if (!validType(id) || listed) return;
    save(placed(bt.list, id));
    setTyped("");
  };
  const dragging = {
    "data-dragging": drag ? "" : undefined,
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      if (!drag) return;
      // A release the page never got (focus lost, another window took the mouse): hand the capture back, which ends the drag.
      if (!(e.buttons & 1)) return e.currentTarget.hasPointerCapture(e.pointerId) ? e.currentTarget.releasePointerCapture(e.pointerId) : endDrag();
      const index = slotAt(e, drag);
      if (index !== drag.index) setDrag({ ...drag, index });
    },
    onLostPointerCapture: endDrag,
  };
  const row = (x: BranchType, i: number) => {
    const label = typeLabel(x.id);
    return (
      <li key={x.id} ref={(el) => void (el ? rows.current.set(x.id, el) : rows.current.delete(x.id))} className={`type-row${sheet ? " bty-row" : ""}`} data-type={x.id} data-hidden={i >= max || undefined} data-pinned={x.pinned || undefined} data-dragging={drag?.id === x.id || undefined}>
        <span
          className="type-grip faint"
          aria-hidden
          data-tip={t("Drag to reorder")}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            // The list (the sheet's boxes) holds the capture: the dragged row's DOM node moves as it is reordered, which would drop it.
            e.currentTarget.closest(sheet ? ".bty" : "ul")!.setPointerCapture(e.pointerId);
            setDrag({ id: x.id, index: i });
          }}
        >
          <Icon name="grip" />
        </span>
        {sheet && <span className="mono bty-n">{i + 1}</span>}
        <span className="grow ellipsis">
          {label} <span className="mono faint">{x.id === "release" ? "release/x.y.z" : `${x.id}/`}</span>
        </span>
        {/* Out of the label, which ellipsizes: the toggle never gets cut. Its text names it for screen readers. */}
        {x.id === "release" && (
          <button
            className="btn btn-ghost btn-sm type-tag"
            style={{ flexShrink: 0 }}
            data-tip={t("Version tags read {now}: click for {other}. Remembered for this project", { now: tagV.label("x.y.z"), other: tagV.v ? "x.y.z" : "vx.y.z" })}
            disabled={!!drag}
            onClick={() => tagV.setV(!tagV.v)}
          >
            {tx("tag {version}", { version: <span className="mono">{tagV.label("x.y.z")}</span> })}
          </button>
        )}
        <button
          className={`btn btn-ghost btn-icon btn-sm type-pin${x.pinned ? " c-acc" : ""}`}
          aria-pressed={x.pinned}
          aria-label={t("Pin {type}", { type: label })}
          data-tip={x.pinned ? t("Pinned: keeps its place when a type is added") : t("Pin: keep its place when a type is added")}
          onClick={() => save(bt.list.map((y, j) => (j === i ? { ...y, pinned: !y.pinned } : y)))}
        >
          <Icon name="pin" />
        </button>
        <button className="btn btn-ghost btn-icon btn-sm type-act" aria-label={t("Move {type} up", { type: label })} disabled={i === 0 || !!drag} onClick={() => move(i, -1)}>
          <Icon name="chevronUp" />
        </button>
        <button className="btn btn-ghost btn-icon btn-sm type-act" aria-label={t("Move {type} down", { type: label })} disabled={i === bt.list.length - 1 || !!drag} onClick={() => move(i, 1)}>
          <Icon name="chevronDown" />
        </button>
        <button
          className="btn btn-ghost btn-icon btn-sm type-act"
          aria-label={t("Remove {type}", { type: label })}
          data-tip={x.id === "release" ? t("Opens the new release dialog: it stays") : undefined}
          disabled={x.id === "release"}
          onClick={() => save(bt.list.filter((_, j) => j !== i))}
        >
          <Icon name="trash" />
        </button>
      </li>
    );
  };
  const adding = (
    <>
      <form
        className="row"
        style={{ gap: 8 }}
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input className="input mono grow" aria-label={t("New type")} placeholder={t("A prefix, like wip")} value={typed} onChange={(e) => setTyped(e.target.value)} />
        <button className={sheet ? "btn btn-sm" : "btn"} disabled={!validType(id) || listed}>
          <Icon name="plus" size={12} />
          {t("Add")}
        </button>
      </form>
      {typed.trim() && (listed ? <p className="hint">{t("{type} is in the list.", { type: typeLabel(id) })}</p> : !validType(id) && <p className="hint c-del">{t("A type is one part of a branch name: letters, digits, dots, dashes and underscores.")}</p>)}
    </>
  );
  const rowsSeg = <Seg grid={!sheet} label={t("Types shown")} value={bt.oneRow ? "one" : "two"} onChange={(v) => setBranchTypes({ oneRow: v === "one" })} options={[{ value: "two", label: t("Two rows · 12") }, { value: "one", label: t("One row · 6") }]} />;
  if (sheet) {
    // The shown types as the dialog lays them out: six to a row.
    const lines = bt.oneRow ? [shown.slice(0, 6)] : [shown.slice(0, 6), shown.slice(6, 12)];
    const hidden = shown.slice(max);
    const onShow = Math.min(max, shown.length);
    return (
      <div className="bty" {...dragging}>
        <SheetBox title={t("Type buttons")} sub={tn(onShow, "{n} shown", "{n} shown")} aside={rowsSeg}>
          <div className={`sheet-cols${bt.oneRow ? " bty-one" : ""}`}>
            {lines.map((line, r) => (
              <div key={r} className="sheet-col">
                <SheetLabel>{bt.oneRow ? t("The row") : t("Row {n}", { n: r + 1 })}</SheetLabel>
                <ul className="bty-list" aria-label={bt.oneRow ? t("Type buttons") : t("Type buttons, row {n}", { n: r + 1 })}>
                  {line.map((x, j) => row(x, r * 6 + j))}
                </ul>
              </div>
            ))}
          </div>
        </SheetBox>
        <div className="bty-under">
          <SheetBox title={t("Not shown")} sub={hidden.length ? String(hidden.length) : undefined}>
            <div className="sheet-col">
              {hidden.length > 0 && (
                <ul className="bty-list" aria-label={t("Types not shown")}>
                  {hidden.map((x, j) => row(x, max + j))}
                </ul>
              )}
              <p className="hint bty-note">{t("Offered when a branch name starts with one. Release always shows.")}</p>
            </div>
          </SheetBox>
          <SheetBox title={t("Add a type")}>
            <div className="sheet-col bty-add">
              {adding}
              <p className="hint">{t("It goes in the first place that is not pinned.")}</p>
            </div>
          </SheetBox>
        </div>
      </div>
    );
  }
  return (
    <div className="col" style={{ gap: 10 }}>
      {rowsSeg}
      <ul className="list type-list" aria-label={t("Branch types")} {...dragging}>
        {shown.map((x, i) => (
          <Fragment key={x.id}>
            {i === max && <li className="type-cut hint">{t("Not shown · offered when a branch name starts with one. Release always shows")}</li>}
            {row(x, i)}
          </Fragment>
        ))}
      </ul>
      {adding}
    </div>
  );
}

/** The open project's branch types, a page of the settings panel. */
export function BranchTypesPage({ project: p }: { project: Project }) {
  return (
    <>
      <p className="hint bty-lead">{t("For {project}. What the new branch dialog's Type buttons offer, in this order. A prefix typed in a branch name that is not listed joins them when the branch is created, after the pinned ones.", { project: p.name })}</p>
      <BranchTypesEditor pid={p.id} sheet />
    </>
  );
}
