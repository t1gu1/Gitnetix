import { useEffect, useState } from "react";

import { queryClient, useOverview, useProjects, useTagV } from "../api/hooks";
import { rpc, RpcError } from "../api/transport";
import type { InProgress, Overview, RebaseResult, RebaseRun } from "../api/types";
import { Icon } from "../components/Icon";
import { ErrorBox, Modal, Route } from "../components/ui";
import { t, tn, tx } from "../i18n";
import { timeLeft } from "../lib/format";
import { useNav } from "../lib/nav";
import { dismiss, heard, retrying, runKey, setMin, shownRun, startedFromHere, useRuns, type ShownRun } from "../lib/rebaseRuns";
import { call } from "../lib/tasks";
import { forget, toast, type ToastAction } from "../lib/toast";
import { undoAction } from "../lib/undo";
import { askWorkspace, whereNow } from "../lib/workspaceAsk";
import { AbortModal } from "./AbortModal";

/** Toast for a finished or stopped rebase; none when the run's window tells it (AI could not resolve a file, aborted). `byHand`: the user resolved its conflicts. */
const rebaseMessage = (r: RebaseResult, byHand = false) => {
  // Already on origin: the rewritten commits only go up forced.
  const upstream = r.forcePushTo;
  return r.aborted || r.errors.length
    ? undefined
    : r.stashConflicts.length
      ? upstream
        ? tn(r.stashConflicts.length, "Rebased, but your uncommitted changes conflict in {n} file. They are also in the \"autostash\" stash. Force push to update {upstream}", "Rebased, but your uncommitted changes conflict in {n} files. They are also in the \"autostash\" stash. Force push to update {upstream}", { upstream })
        : tn(r.stashConflicts.length, "Rebased, but your uncommitted changes conflict in {n} file. They are also in the \"autostash\" stash", "Rebased, but your uncommitted changes conflict in {n} files. They are also in the \"autostash\" stash")
      : r.conflicts.length
        ? tn(r.conflicts.length, "The rebase stopped on conflicts in {n} file: resolve them, or abort", "The rebase stopped on conflicts in {n} files: resolve them, or abort")
        : r.resolved
          ? upstream
            ? tn(r.resolved, "Rebased, AI resolved {n} conflicted file. Force push to update {upstream}", "Rebased, AI resolved {n} conflicted files. Force push to update {upstream}", { upstream })
            : tn(r.resolved, "Rebased, AI resolved {n} conflicted file", "Rebased, AI resolved {n} conflicted files")
          : byHand
            ? upstream
              ? t("The rebase is done. Force push to update {upstream}", { upstream })
              : t("The rebase is done")
            : upstream
              ? t("Rebased, no conflicts. Force push to update {upstream}", { upstream })
              : t("Rebased, no conflicts");
};

/** The calls that carry on what a checkout is stopped in: its branch is busy meanwhile. */
export const CARRYING_ON = ["workspace.rebase", "workspace.rebaseContinue", "conflicts.continue"];

/** To the files the operation stopped on, from its toast. */
const toConflicts = (pid: string, branch: string) => ({ label: t("Resolve"), run: () => askWorkspace(pid, { show: "conflicts", branch }) });

/** What the toasts say of the operation `branch` is stopped in (an error, a stop, a file resolved): gone once it moves on. */
export const opToasts = (pid: string, branch: string) => `operation ${runKey(pid, branch)}`;

/** Uncommitted changes put back on `branch` clashed with it: `text` says so, with the way to the conflicts. */
export const clashToast = (pid: string, branch: string, text: string) => toast(text, "error", undefined, { action: toConflicts(pid, branch), of: opToasts(pid, branch) });

/**
 * The button of `e`, which turned `method` down for its conflicts: it runs again and stays stopped on them in
 * `branch`'s checkout, for the user to resolve. None for another error, or a branch checked out nowhere.
 */
export function byHand(e: Error, method: string, vars: Record<string, unknown>, pid: string, branch: string): ToastAction | undefined {
  if (!(e instanceof RpcError && e.code === "conflicts")) return undefined;
  if (!queryClient.getQueryData<Overview>(["overview", pid])?.branches.find((b) => b.name === branch)?.checkedOut) return undefined;
  const run = async () => {
    const from = whereNow();
    try {
      const n = (await call<{ conflicts?: string[] }>(method, { ...vars, byHand: true })).conflicts?.length;
      if (!n) toast(t("Done"), "ok");
      else if (whereNow() === from) askWorkspace(pid, { show: "conflicts", branch });
      else toast(tn(n, "Conflicts to resolve in {n} file of {branch}", "Conflicts to resolve in {n} files of {branch}", { branch }), "info", undefined, { action: toConflicts(pid, branch), of: opToasts(pid, branch) });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error", undefined, { of: opToasts(pid, branch) });
    } finally {
      refresh(pid);
    }
  };
  return { label: t("Resolve by hand"), run: () => void run() };
}

/**
 * Rebase `branch` onto `onto` (none: its target), or with `resume` carry its paused rebase on. AI resolves the
 * conflicts of every commit on the way, its progress in a window that opens once it starts. Toasts how it went;
 * undefined once it failed.
 */
/** `target`: `onto` becomes its target too. `resolve`: AI resolves the conflicts even when the project leaves them to the user. `byHand`: carry it on with the conflicts the user resolved; AI takes the next commits' only when the project has it on. */
export async function startRebase(pid: string, branch: string, opts: { onto?: string; target?: boolean; resume?: boolean; resolve?: boolean; byHand?: boolean } = {}): Promise<RebaseResult | undefined> {
  const key = runKey(pid, branch);
  startedFromHere(key, true);
  retrying(key);
  forget(opToasts(pid, branch));
  try {
    // A step like a `useAction` of the method: the branch's row shows it busy.
    const r = await call<RebaseResult>(opts.byHand ? "conflicts.continue" : opts.resume ? "workspace.rebaseContinue" : "workspace.rebase", { projectId: pid, branch, onto: opts.onto, target: opts.target, resolve: opts.resolve });
    const msg = rebaseMessage(r, opts.byHand);
    const stopped = r.conflicts.length || r.stashConflicts.length;
    if (msg) toast(msg, stopped ? "info" : "ok", undefined, stopped ? { action: toConflicts(pid, branch), of: opToasts(pid, branch) } : { action: undoAction(pid, r.undo) });
    return r;
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), "error", undefined, { of: opToasts(pid, branch) });
    return undefined;
  } finally {
    startedFromHere(key, false);
    // Refused before it started, or done before AI had anything to do: its last news, if any, comes as an event.
    if (shownRun(key)?.run.state === "running") dismiss(key);
    refresh(pid);
  }
}

const refresh = (pid: string) => {
  for (const k of [["overview", pid], ["conflicts", pid], ["files", pid], ["diff", pid], ["commits", pid], ["worktrees"]]) queryClient.invalidateQueries({ queryKey: k });
};

/** Carries on `op`, which `branch`'s checkout is stopped in, once no conflict is left. Toasts how it went; undefined once it failed. */
export async function carryOn(pid: string, branch: string, op: InProgress): Promise<RebaseResult | undefined> {
  if (op === "rebase") return startRebase(pid, branch, { byHand: true });
  forget(opToasts(pid, branch));
  try {
    const r = await call<RebaseResult>("conflicts.continue", { projectId: pid, branch });
    // Several commits picked or reverted at once: it can stop on the next one.
    const n = r.conflicts.length;
    if (n) toast(op === "revert" ? tn(n, "The revert stopped on conflicts in {n} file.", "The revert stopped on conflicts in {n} files.") : tn(n, "The cherry-pick stopped on conflicts in {n} file.", "The cherry-pick stopped on conflicts in {n} files."), "info", undefined, { action: toConflicts(pid, branch), of: opToasts(pid, branch) });
    else toast({ merge: t("The merge is done"), "cherry-pick": t("The cherry-pick is done"), revert: t("The revert is done") }[op], "ok");
    return r;
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), "error", undefined, { of: opToasts(pid, branch) });
    return undefined;
  } finally {
    refresh(pid);
  }
}

/** Every rebase AI is carrying through: its window, or its chip once minimized. Mounted once, in the app shell. */
export function RebaseRuns() {
  const runs = useRuns();
  // Runs going on before this window opened (a reload, another device started them).
  useEffect(() => {
    rpc<RebaseRun[]>("workspace.rebaseRuns").then((l) => l.forEach(heard), () => undefined);
  }, []);
  return (
    <>
      {[...runs.entries()].map(([key, s]) => (
        <Run key={key} id={key} s={s} />
      ))}
    </>
  );
}

/** The time now, again every second. */
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** "4:05", "1:02:30". */
function duration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(s / 60) % 60);
  const ss = String(s % 60).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm.padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

/** How far along the run is, from 0 to 1: the commits done, and the share of this one's files answered for. */
const doneShare = (r: RebaseRun) => (r.steps ? Math.min(1, (Math.max(0, r.step - 1) + (r.files.length ? r.resolved / r.files.length : 0)) / r.steps) : 0);

function Run({ id, s }: { id: string; s: ShownRun }) {
  const { run, min } = s;
  const nav = useNav();
  const ov = useOverview(run.projectId).data;
  const project = useProjects().data?.find((p) => p.id === run.projectId)?.name;
  const [aborting, setAborting] = useState(false);
  const now = useNow();
  const failed = run.state === "failed";
  const elapsed = (s.endedAt ?? now) - (Date.parse(run.startedAt) || now);
  // A release branch reads as its version.
  const { label } = useTagV(run.projectId);
  const onto = ((b) => (b?.role === "release" && b.release ? label(b.release) : run.onto))(ov?.branches.find((b) => b.name === run.onto));
  const share = doneShare(run);
  // Rough: commits without conflicts go by in a blink, those with some take minutes.
  const left = !failed && share > 0.05 && elapsed > 20_000 ? timeLeft((elapsed / share - elapsed) / 1000) : undefined;
  const at = run.steps ? `${run.step}/${run.steps}` : undefined;
  const other = run.projectId !== nav.projectId && project;

  if (aborting)
    return (
      <AbortModal
        pid={run.projectId}
        branch={run.branch}
        op="rebase"
        base={onto}
        onBack={() => setAborting(false)}
        onDone={() => {
          setAborting(false);
          dismiss(id);
        }}
      />
    );
  if (min)
    return (
      <button className={`btn start-chip run-chip${failed ? " run-chip-failed" : ""}`} data-tip={failed ? t("The rebase stopped: see why") : t("AI is rebasing {branch} onto {onto}: show progress", { branch: run.branch, onto })} onClick={() => setMin(id, false)}>
        {failed ? <Icon name="alert" size={13} /> : <span className="spinner" />}
        <span className="mono ellipsis" style={{ maxWidth: 220 }}>{run.branch}</span>
        <span className="faint">{failed ? t("stopped") : [at, duration(elapsed)].filter(Boolean).join(" · ")}</span>
      </button>
    );
  return (
    <Modal
      title={failed ? t("Rebase stopped") : t("Resolving the rebase with AI")}
      sub={other || undefined}
      route={<Route from={run.branch} to={onto} label={t("rebase onto")} />}
      // Running, it only goes to the corner; stopped, the WIP panel still offers to try again or abort.
      minimize={!failed}
      onClose={failed ? () => dismiss(id) : () => setMin(id, true)}
      width={560}
      footer={
        <>
          <button className="btn btn-md btn-danger" onClick={() => setAborting(true)}>
            {t("Abort rebase")}
          </button>
          {failed && ov?.branches.find((b) => b.name === run.branch)?.conflict && (
            <button className="btn btn-md" onClick={() => { dismiss(id); askWorkspace(run.projectId, { show: "conflicts", branch: run.branch }); }}>
              {t("Resolve by hand")}
            </button>
          )}
          {failed ? (
            <button className="btn btn-md btn-primary" autoFocus onClick={() => void startRebase(run.projectId, run.branch, { resume: true })}>
              <Icon name="sparkle" size={13} />
              {t("Try again")}
            </button>
          ) : (
            <button className="btn btn-md btn-primary" autoFocus onClick={() => setMin(id, true)}>
              {t("Keep working")}
            </button>
          )}
        </>
      }
    >
      <div className="col" style={{ gap: 14 }}>
        {failed && <ErrorBox error={run.error ?? t("The rebase stopped.")} />}
        <div className="col" style={{ gap: 8 }}>
          <div className="row" style={{ justifyContent: "space-between", fontSize: 12.5 }}>
            <span>{run.steps ? tx("Commit {step} of {steps}", { step: <b>{run.step}</b>, steps: run.steps }) : t("Replaying commits")}</span>
            <span className="faint mono">
              {duration(elapsed)}
              {left && ` · ${left}`}
            </span>
          </div>
          {run.steps > 0 && run.steps <= 24 ? (
            // One station per commit: replayed ones ink, the one AI is on in the working colours, red where it stopped.
            <div className="run-stops" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} data-failed={failed || undefined}>
              {Array.from({ length: run.steps }, (_, i) => (
                <i key={i} data-at={i + 1 < run.step ? "done" : i + 1 === run.step ? "now" : undefined} />
              ))}
            </div>
          ) : (
            <div className="run-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} data-failed={failed || undefined}>
              <span style={{ width: `${Math.max(3, share * 100)}%` }} />
            </div>
          )}
          {run.subject && <span className="mono ellipsis faint" style={{ fontSize: 12 }} title={run.subject}>{run.subject}</span>}
        </div>
        {run.files.length > 0 && (
          <div className="col" style={{ gap: 6 }}>
            <span className="hint">
              {failed ? t("Conflicted files in this commit") : tn(run.files.length, "AI resolving {n} conflicted file", "AI resolving {n} conflicted files")} · {tn(run.resolved, "{n} done", "{n} done")}
              {run.resolvedTotal > run.resolved && ` · ${tn(run.resolvedTotal - run.resolved, "{n} resolved in earlier commits", "{n} resolved in earlier commits")}`}
            </span>
            <ul className="run-files">
              {run.files.map((f) => (
                <li key={f} className="row" title={f} style={{ gap: 8 }}>
                  <span className="mono ellipsis grow">{f}</span>
                  {run.secondPass.includes(f) && <span className="c-warn" style={{ flex: "none" }}>{t("second pass")}</span>}
                </li>
              ))}
            </ul>
            {!failed && run.secondPass.length > 0 && (
              <span className="hint">
                {tn(run.secondPass.length, "The first answer for this file could not be used: AI goes over it again and has to settle it.", "The first answers for these files could not be used: AI goes over them again and has to settle them.")}
              </span>
            )}
          </div>
        )}
        <p className="hint" style={{ margin: 0 }}>
          {failed
            ? tx("Nothing is lost: the commits rebased and the files resolved so far stay. Try again, resolve the rest by hand, or abort to put {branch} back as it was.", { branch: <span className="mono">{run.branch}</span> })
            : tx("Every commit goes through without you. Click outside to keep working: it carries on from the chip in the corner, and {branch} stays locked until it is done.", { branch: <span className="mono">{run.branch}</span> })}
        </p>
      </div>
    </Modal>
  );
}
