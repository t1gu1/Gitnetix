import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { queryClient, useAction, useAiOn, useBlobs, useConflict, useConflicts, useDiff, useProjectPrefs, usePendingBranches, useTagV, useOverview } from "../api/hooks";
import type { ConflictBlock, Conflicts, ConflictSide, Hunk, InProgress } from "../api/types";
import { ContextMenu } from "../components/ContextMenu";
import { DiffView } from "../components/DiffView";
import { Icon } from "../components/Icon";
import { dataUrl, isImage } from "../components/ImageDiff";
import { Busy, Confirm, ErrorBox, Loading } from "../components/ui";
import { num, t, tn, tx, withNodes } from "../i18n";
import { blockKeys, retyped, settled, type Typed } from "../lib/conflicts";
import { useDraft } from "../lib/drafts";
import { code, useTokens } from "../lib/highlight";
import type { Token } from "../lib/highlight.worker";
import { composing } from "../lib/keys";
import { forget, toast } from "../lib/toast";
import { askWorkspace } from "../lib/workspaceAsk";
import { AbortModal } from "./AbortModal";
import { carryOn, CARRYING_ON, opToasts, startRebase } from "./RebaseRun";

type Take = "current" | "incoming" | "both" | "text" | "keep" | "delete" | "asIs";
type Which = "current" | "incoming";

/** Everything a choice changes: the conflicts, the files and their diffs, and the overview's count. */
const after = (pid: string) => [["conflicts", pid], ["files", pid], ["diff", pid], ["blobs", pid], ["overview", pid]];

/** A branch as the user reads it: a release branch as its version. */
function useBranchLabel(pid: string) {
  const branches = useOverview(pid).data?.branches;
  const { label } = useTagV(pid);
  return (b: string) => ((v) => (v?.role === "release" && v.release ? label(v.release) : b))(branches?.find((x) => x.name === b));
}

/** A side of the conflicts: its name, and the commit it comes from. */
function named(c: Conflicts, which: Which, label: (b: string) => string): { name: string; commit?: ReactNode } {
  const s: ConflictSide = c[which];
  const commit = s.sha && (
    <>
      <span className="mono">{s.sha}</span> {s.subject}
    </>
  );
  if (s.branch) return { name: label(s.branch), commit };
  // A stash put back, or what a rebase had set aside.
  if (!s.sha) return { name: t("Your uncommitted changes") };
  // A revert brings back the file as it was before the commit it takes out.
  return { name: c.op === "revert" ? t("Before {sha}", { sha: s.sha }) : s.sha, commit: s.subject };
}

/** Sides longer than this show their first lines, until asked for the rest. */
const SIDE_LINES = 200;

/**
 * Conflicted file `path` of `branch`'s checkout, resolved by hand: for each conflict the two sides beside each other, to
 * keep one, both, or lines typed instead. `onNext`: nothing is left to choose in it, to the next conflicted file; the user may
 * be looking at something else by then.
 */
export function ConflictView({ pid, branch, path, locked, onNext }: { pid: string; branch: string; path: string; /** AI is at work on the branch: why nothing can be chosen. */ locked?: string; onNext: (path: string) => void }) {
  const file = useConflict(pid, branch, path);
  const list = useConflicts(pid, branch);
  const all = list.data;
  const label = useBranchLabel(pid);
  const c = file.data;
  const lines = c?.kind === "lines";
  // Edited by hand, no conflict left to pick from: what the file holds now shows instead.
  const plain = useDiff(pid, branch, "wip", lines && !c.blocks.length ? path : undefined, false);
  const pictures = isImage(path) && !!c && c.kind !== "lines";
  const blobs = useBlobs(pid, branch, "wip", path, false, undefined, undefined, pictures).data;
  const [anyway, setAnyway] = useState(false);
  const [asking, setAsking] = useState(false);
  // Typed instead of a conflict's lines and not used yet: it stays when the user looks at something else.
  const draft = useDraft<Typed>(`conflict:${pid}:${branch}:${path}`);

  const resolve = useAction<{ done: boolean }, { projectId: string; branch: string; path: string; hash: string; take: Take; block?: number; text?: string }>("conflicts.resolve", { invalidate: after(pid) });
  const restore = useAction<unknown, { projectId: string; branch: string; path: string }>("conflicts.restore", { invalidate: after(pid) });
  // When the file last changed from here: nothing is chosen on what was read before. By its time, not its hash: a file
  // started over comes back the same.
  const [changed, setChanged] = useState(0);
  const busy = !!locked || resolve.isPending || file.dataUpdatedAt <= changed;

  // The buttons pressed are gone once the choice is made: the focus goes to the conflict that takes their place, unless the
  // user put it elsewhere meanwhile (typing in another conflict).
  const root = useRef<HTMLDivElement>(null);
  const next = useRef<number>(undefined);
  useEffect(() => {
    setAnyway(false);
    next.current = undefined;
  }, [path]);
  useEffect(() => {
    const at = next.current;
    if (busy || at === undefined) return;
    next.current = undefined;
    const has = document.activeElement;
    if (!c?.blocks.length || (has && has !== document.body && !has.matches(":disabled"))) return;
    root.current?.querySelectorAll(".cf-block")[Math.min(at, c.blocks.length - 1)]?.querySelector<HTMLElement>(".cf-keep")?.focus();
  }, [c?.hash, busy]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (take: Take, block?: number, text?: string) => {
    if (!c) return;
    const left = all?.files.filter((f) => f !== path) ?? [];
    const key = block === undefined ? undefined : blockKeys(c.blocks)[block];
    next.current = block;
    resolve.mutateAsync({ projectId: pid, branch, path, hash: c.hash, take, block, text }).then(
      (r) => {
        setChanged(Date.now());
        draft.setForm((was) => (r.done || !key ? undefined : settled(was, key)));
        if (!r.done) return;
        // One at a time, or resolving file after file would pile them over the code.
        forget(opToasts(pid, branch));
        const back = () => void restore.mutateAsync({ projectId: pid, branch, path }).then(() => askWorkspace(pid, { show: "conflicts", branch, path }), () => {});
        toast(t("{path} is resolved", { path }), "ok", 6000, { of: opToasts(pid, branch), action: { label: t("Start over"), run: back } });
        if (left.length) onNext(left.find((f) => f > path) ?? left[0]);
      },
      // Refused, most often because the file changed: show it as it is now.
      () => void queryClient.invalidateQueries({ queryKey: ["conflicts", pid] }),
    );
  };

  const failed = file.error ?? (all ? null : list.error);
  if (failed)
    return (
      <div className="cf">
        <div className="col" style={{ gap: 10, alignItems: "flex-start" }}>
          <ErrorBox error={failed} />
          <button className="btn btn-sm" onClick={() => void Promise.all([file.refetch(), list.refetch()])}>
            <Busy on={file.isFetching || list.isFetching}>{t("Try again")}</Busy>
          </button>
        </div>
      </div>
    );
  if (!c || !all) return <div className="cf">{file.isLoading || !all ? <Loading /> : <div className="empty">{t("This file is no longer in conflict.")}</div>}</div>;

  const sides = { current: named(all, "current", label), incoming: named(all, "incoming", label) };
  // What the side that has the file did to it; or, once no conflict is left to pick from, what the file holds now.
  const shownHunks = !lines ? (pictures ? undefined : c.hunks) : c.blocks.length ? undefined : plain.data;
  const both = c.current != null && c.incoming != null;
  const none = c.current == null && c.incoming == null;
  const keepAll = (which: Which) => (
    <button key={which} className="btn btn-sm" disabled={busy} data-tip={locked} onClick={() => choose(which)}>
      <span className="ellipsis">{t("Keep all of “{side}”", { side: sides[which].name })}</span>
    </button>
  );
  /** What a side that has the file holds, both having it: the mode of a file they agree on but for that, what a link points to, a submodule's commit. */
  const held = (v: string) => ({ "100755": t("Executable"), "100644": t("Not executable") })[v] ?? <span className="mono">{v}</span>;
  /** The whole file on one side, when there are no lines to pick from. */
  const whole = (which: Which) => {
    const has = c[which] != null;
    const blob = which === "current" ? blobs?.old : blobs?.new;
    return (
      <Side key={which} which={which} {...sides[which]}
        act={
          both ? (
            <button className="btn btn-sm cf-keep" disabled={busy} data-tip={locked} aria-label={t("Keep “{side}”", { side: sides[which].name })} onClick={() => choose(which)}>{t("Keep")}</button>
          ) : has ? (
            <button className="btn btn-sm cf-keep" disabled={busy} data-tip={locked} onClick={() => choose("keep")}>{t("Keep the file")}</button>
          ) : (
            // One button is enough when both sides did away with it.
            !(none && which === "incoming") && <button className="btn btn-sm cf-keep" disabled={busy} data-tip={locked} onClick={() => choose("delete")}>{t("Delete the file")}</button>
          )
        }
      >
        <div className="cf-what">
          {has && blob && pictures ? (
            <img src={dataUrl(path, blob)} alt={t("{path} on “{side}”", { path, side: sides[which].name })} />
          ) : has ? (
            c[which] ? held(c[which]) : both && !c.hunks.length ? t("Binary file.") : c.base ? t("Changed here") : t("Added here")
          ) : none ? (
            t("Deleted or renamed here")
          ) : c.base ? (
            t("Deleted here")
          ) : (
            t("Not here")
          )}
        </div>
      </Side>
    );
  };

  return (
    <>
      <div className="cf-bar">
        <span>
          {!lines
            ? both
              ? c.edited
                ? t("This file was edited since the conflict: mark it as resolved to keep it as it is, or keep one side.")
                : t("Both sides changed this file, and it has no lines to pick from: keep one.")
              : none
                ? t("Both sides deleted or renamed this file.")
                : c.base
                  ? t("One side deleted this file, the other changed it.")
                  : t("Only one side has this file.")
            : c.blocks.length
              ? tn(c.blocks.length, "{n} conflict in this file", "{n} conflicts in this file")
              : t("No conflict is left to pick from. Check the file, then mark it as resolved.")}
        </span>
        <span className="grow" />
        {lines && c.blocks.length !== 1 && (["current", "incoming"] as const).map(keepAll)}
        {(lines ? !c.blocks.length : c.edited) && (
          <button className="btn btn-primary btn-sm" disabled={busy} data-tip={locked} onClick={() => choose("asIs")}>
            <Icon name="check" size={12} />
            {t("Mark as resolved")}
          </button>
        )}
        {lines && (
          <button className="btn btn-ghost btn-sm" disabled={busy} data-tip={t("Put the file back with all its conflicts")} onClick={() => setAsking(true)}>
            <Icon name="undo" size={12} />
            {t("Start over")}
          </button>
        )}
      </div>
      {(!lines || c.blocks.length > 0) && (
        <div key={path} className={shownHunks?.length ? "cf cf-fit" : "cf"} ref={root}>
          {lines ? (
            <Blocks path={path} blocks={c.blocks} typed={c.typed} drafts={draft.form} onDraft={(key, text) => draft.setForm((was) => retyped(was, key, text))} sides={sides} busy={busy} locked={locked} choose={choose} />
          ) : (
            <>
              <div className="cf-sides">{(["current", "incoming"] as const).map(whole)}</div>
              {both && !!shownHunks?.length && <p className="cf-from faint">{t("From “{first}” to “{second}”:", { first: sides.current.name, second: sides.incoming.name })}</p>}
            </>
          )}
        </div>
      )}
      {!!shownHunks?.length && (
        <div className="diff">
          <DiffView path={path} hunks={shownHunks} mode="unified" anyway={anyway} onAnyway={() => setAnyway(true)} />
        </div>
      )}
      {asking && <StartOver pid={pid} branch={branch} path={path} onClose={(back) => { setAsking(false); if (back) { setChanged(Date.now()); draft.setForm(undefined); } }} />}
    </>
  );
}

/** Asks before `path` goes back to all its conflicts. */
function StartOver({ pid, branch, path, onClose }: { pid: string; branch: string; path: string; onClose: (back: boolean) => void }) {
  const restore = useAction<unknown, { projectId: string; branch: string; path: string }>("conflicts.restore", { invalidate: after(pid) });
  return (
    <Confirm title={t("Start this file over?")} sub={<span className="mono">{path}</span>} action={t("Start over")} busy={restore.isPending} onBack={() => onClose(false)} onConfirm={() => restore.mutate({ projectId: pid, branch, path }, { onSuccess: () => { forget(opToasts(pid, branch)); onClose(true); }, onError: () => onClose(false) })}>
      {t("All its conflicts come back. The choices made in it and the lines typed in it since are lost.")}
    </Confirm>
  );
}

type Sides = Record<Which, { name: string; commit?: ReactNode }>;

/** One side: where it comes from, its button, and what it holds. */
function Side({ which, name, commit, act, children }: { which: Which; name: string; commit?: ReactNode; act?: ReactNode; children: ReactNode }) {
  return (
    <section className="cf-side" data-side={which} aria-label={name}>
      <header>
        <span className="cf-name mono ellipsis" data-tip={name} data-tip-overflow>{name}</span>
        <span className="cf-commit faint ellipsis">{commit}</span>
        {act}
      </header>
      {children}
    </section>
  );
}

const textOf = (h: Hunk) => h.lines.map((l) => l.text).join("\n");
const whichOf = { current: 0, incoming: 1 };

/** Every conflict of a file between lines, in its order. `typed`: lines can be. `drafts`: those typed and not used yet, by the conflict's key. */
function Blocks({ path, blocks, typed, drafts, onDraft, sides, busy, locked, choose }: { path: string; blocks: ConflictBlock[]; typed: boolean; drafts?: Typed; onDraft: (key: string, text?: string) => void; sides: Sides; busy: boolean; locked?: string; choose: (take: Take, block?: number, text?: string) => void }) {
  // Each side with the lines around it, so its colors come out right.
  const hunks = useMemo<Hunk[]>(
    () =>
      blocks.flatMap((b) =>
        [b.current, b.incoming].map((mine) => ({ header: "", oldStart: b.line, newStart: b.line, lines: [...b.before, ...mine.slice(0, SIDE_LINES), ...b.after].map((text) => ({ kind: " " as const, text })) })),
      ),
    [blocks],
  );
  // By their text: a choice changes the file, and the conflicts it leaves alone keep their colors meanwhile.
  const colored = useTokens(path, hunks);
  const tokens = useMemo(() => new Map(colored.tokens ? colored.hunks.map((h, i) => [textOf(h), colored.tokens![i]]) : []), [colored]);
  const keys = useMemo(() => blockKeys(blocks), [blocks]);
  // The one just asked to be typed in takes the focus. Not one left open, shown again: [ and ] go on to the next file.
  const opened = useRef<string>(undefined);
  return blocks.map((b, i) => {
    const text = drafts?.[keys[i]];
    const at = (which: Which) => tokens.get(textOf(hunks[i * 2 + whichOf[which]]));
    const after = b.before.length + Math.min(b.current.length, SIDE_LINES);
    const use = () => choose("text", i, text);
    return (
      <section key={keys[i]} className="cf-block" aria-label={t("Conflict {n} of {total}", { n: num(i + 1), total: num(blocks.length) })}>
        <div className="cf-head">
          <b>{t("Conflict {n} of {total}", { n: num(i + 1), total: num(blocks.length) })}</b>
          <span className="faint">{t("line {n}", { n: num(b.line) })}</span>
          <span className="grow" />
          {text === undefined && (
            <>
              <button className="btn btn-sm" disabled={busy} data-tip={locked ?? t("The lines of “{first}”, then those of “{second}”", { first: sides.current.name, second: sides.incoming.name })} onClick={() => choose("both", i)}>
                {t("Keep both")}
              </button>
              {typed && (
                <button className="btn btn-sm" disabled={!!locked} data-tip={locked} onClick={() => { opened.current = keys[i]; onDraft(keys[i], [...b.current, ...b.incoming].join("\n")); }}>
                  <Icon name="edit" size={12} />
                  {t("Edit by hand")}
                </button>
              )}
            </>
          )}
        </div>
        <Lines lines={b.before} tokens={at("current")?.slice(0, b.before.length)} />
        {text === undefined ? (
          <div className="cf-sides">
            {(["current", "incoming"] as const).map((which) => (
              <Side
                key={which}
                which={which}
                {...sides[which]}
                act={
                  <button className="btn btn-sm cf-keep" disabled={busy} data-tip={locked} aria-label={t("Keep “{side}”", { side: sides[which].name })} onClick={() => choose(which, i)}>
                    {t("Keep")}
                  </button>
                }
              >
                {b[which].length ? <Capped lines={b[which]} tokens={at(which)?.slice(b.before.length)} /> : <div className="cf-what">{t("No lines here")}</div>}
              </Side>
            ))}
          </div>
        ) : (
          <div className="cf-edit">
            <textarea
              className="textarea mono"
              aria-label={t("Lines to put instead of conflict {n}", { n: num(i + 1) })}
              autoFocus={opened.current === keys[i]}
              spellCheck={false}
              rows={Math.min(24, Math.max(4, text.split("\n").length + 1))}
              value={text}
              onChange={(e) => onDraft(keys[i], e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || composing(e) || busy) return;
                e.preventDefault();
                use();
              }}
            />
            <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
              <button className="btn btn-sm" onClick={() => onDraft(keys[i])}>{t("Cancel")}</button>
              <button className="btn btn-primary btn-sm" disabled={busy} data-tip={locked} onClick={use}>{t("Use these lines")}</button>
            </div>
          </div>
        )}
        <Lines lines={b.after} tokens={at("current")?.slice(after)} />
      </section>
    );
  });
}

function Lines({ lines, tokens }: { lines: string[]; tokens?: (Token[] | null)[] }) {
  if (!lines.length) return null;
  return (
    <div className="cf-lines">
      {lines.map((l, i) => (
        <div key={i}>{code(l, tokens?.[i])}</div>
      ))}
    </div>
  );
}

/** A side's lines, the first ones of a long one until the rest is asked for. */
function Capped({ lines, tokens }: { lines: string[]; tokens?: (Token[] | null)[] }) {
  const [open, setOpen] = useState(false);
  const rest = lines.length - SIDE_LINES;
  return (
    <>
      <Lines lines={open ? lines : lines.slice(0, SIDE_LINES)} tokens={tokens?.slice(0, SIDE_LINES)} />
      {!open && rest > 0 && (
        <button className="btn btn-ghost btn-sm" style={{ margin: 6 }} onClick={() => setOpen(true)}>
          {tn(rest, "Show {n} more line", "Show {n} more lines")}
        </button>
      )}
    </>
  );
}

/** The words of the banner of `op`, paused in `branch`'s checkout: whole sentences per operation, which each language words its own way. `files`: how many are in conflict, none when not known yet. */
function pausedOp(op: InProgress, branch: string, files: number | undefined, conflicted: boolean, onto: ReactNode) {
  switch (op) {
    case "rebase":
      return {
        text: files
          ? withNodes(tn(files, "The rebase onto {base} stopped on conflicts in {n} file.", "The rebase onto {base} stopped on conflicts in {n} files."), { base: onto })
          : conflicted
            ? tx("The rebase onto {base} stopped on conflicts.", { base: onto })
            : tx("The rebase onto {base} is paused.", { base: onto }),
        tip: t("Put {branch} back to where it was before the rebase", { branch }),
        abort: t("Abort rebase"),
        go: t("Continue rebase"),
      };
    case "merge":
      return {
        text: files ? tn(files, "The merge stopped on conflicts in {n} file.", "The merge stopped on conflicts in {n} files.") : conflicted ? t("The merge stopped on conflicts.") : t("The merge is paused."),
        tip: t("Put {branch} back to where it was before the merge", { branch }),
        abort: t("Abort merge"),
        go: t("Finish merge"),
      };
    case "cherry-pick":
      return {
        text: files ? tn(files, "The cherry-pick stopped on conflicts in {n} file.", "The cherry-pick stopped on conflicts in {n} files.") : conflicted ? t("The cherry-pick stopped on conflicts.") : t("The cherry-pick is paused."),
        tip: t("Put {branch} back to where it was before the cherry-pick", { branch }),
        abort: t("Abort cherry-pick"),
        go: t("Continue cherry-pick"),
      };
    case "revert":
      return {
        text: files ? tn(files, "The revert stopped on conflicts in {n} file.", "The revert stopped on conflicts in {n} files.") : conflicted ? t("The revert stopped on conflicts.") : t("The revert is paused."),
        tip: t("Put {branch} back to where it was before the revert", { branch }),
        abort: t("Abort revert"),
        go: t("Continue revert"),
      };
  }
}

/** Whether AI takes on a rebase's conflicts in project `pid`: one is set up, and the project has it on. */
export function useAiResolves(pid: string) {
  const ai = useAiOn("conflict");
  const { merge } = useProjectPrefs(pid);
  return { ai, auto: ai && merge.resolveConflicts };
}

/**
 * What `branch`'s checkout is stopped in the middle of, and the ways out: abort, let AI resolve a rebase, or carry on once
 * no conflict is left. `onNext`: to a conflicted file, picked here or of the next commit it stops on. `onDone`: nothing is left
 * to do. Both can come once the user is looking at something else. `away`: no conflict is on screen.
 */
export function PausedBanner({ pid, branch, op, away, onNext, onDone }: { pid: string; branch: string; op: InProgress; away: boolean; onNext: (path: string) => void; onDone?: () => void }) {
  const c = useConflicts(pid, branch).data;
  const view = useOverview(pid).data?.branches.find((b) => b.name === branch);
  // Until the list comes, the overview's word for it: a rebase goes onto the target most of the time.
  const onto = useBranchLabel(pid)(c?.current.branch ?? view?.parent ?? "");
  const going = usePendingBranches(CARRYING_ON, pid).includes(branch);
  const { ai, auto } = useAiResolves(pid);
  const [aborting, setAborting] = useState(false);
  // The files resolved so far, to take a choice back.
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [reopening, setReopening] = useState<string>();
  const files = c?.files.length;
  const stopped = files === undefined ? !!view?.conflict : files > 0;
  const w = pausedOp(op, branch, files, stopped, <span className="mono">{onto}</span>);
  const run = async (how: Promise<{ conflicts: string[]; aborted: boolean } | undefined>) => {
    const r = await how;
    if (!r || r.aborted) return;
    if (r.conflicts.length) onNext(r.conflicts[0]);
    else onDone?.();
  };
  return (
    <div className={`code-banner ${stopped ? "c-del" : "c-warn"}`}>
      <Icon name={stopped ? "alert" : "pause"} size={13} />
      <span className="grow">
        {!stopped && !!c?.resolved.length && <>{t("Every conflict is resolved.")} </>}
        {w.text}
      </span>
      {!!c?.resolved.length && (
        <button className="btn btn-ghost btn-sm" aria-haspopup="menu" aria-expanded={!!menu} disabled={going} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 2 }); }}>
          <Icon name="check" size={12} />
          {tn(c.resolved.length, "{n} file resolved", "{n} files resolved")}
          <Icon name="chevronDown" size={11} />
        </button>
      )}
      <button className="btn btn-sm" disabled={going} data-tip={w.tip} onClick={() => setAborting(true)}>
        <Icon name="undo" size={12} />
        {w.abort}
      </button>
      {away && !!files && (
        <button className="btn btn-sm" disabled={going} onClick={() => onNext(c!.files[0])}>
          <Icon name="edit" size={12} />
          {t("Resolve by hand")}
        </button>
      )}
      {stopped
        ? op === "rebase" &&
          ai && (
            <button className={`btn btn-sm${auto ? " btn-primary" : ""}`} disabled={going} data-tip={t("AI resolves every conflict and carries the rebase through every commit")} onClick={() => void run(startRebase(pid, branch, { resume: true }))}>
              {going ? <span className="spinner" /> : <Icon name="sparkle" size={12} />}
              {t("Resolve with AI")}
            </button>
          )
        : (
            <button className="btn btn-primary btn-sm" disabled={going || !c} onClick={() => void run(carryOn(pid, branch, op))}>
              {going ? <span className="spinner" /> : <Icon name="play" size={12} />}
              {w.go}
            </button>
          )}
      {menu && c && <ContextMenu {...menu} label={t("Resolved files, to start one over")} items={c.resolved.map((f) => ({ id: f, label: <span className="mono">{f}</span>, text: f, icon: "undo", hint: t("start over"), run: () => setReopening(f) }))} onClose={() => setMenu(null)} />}
      {reopening && <StartOver pid={pid} branch={branch} path={reopening} onClose={(back) => { setReopening(undefined); if (back) onNext(reopening); }} />}
      {aborting && <AbortModal pid={pid} branch={branch} op={op} base={onto} onBack={() => setAborting(false)} onDone={() => { setAborting(false); onDone?.(); }} />}
    </div>
  );
}
