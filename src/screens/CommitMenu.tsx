import { useState, type KeyboardEvent, type MouseEvent } from "react";

import { queryClient, useAction, useFiles, useOverview, useTagV } from "../api/hooks";
import type { Amended, BranchView, Commit, Overview } from "../api/types";
import { ContextMenu, type Entry, type MenuItem } from "../components/ContextMenu";
import { ErrorBox, Modal } from "../components/ui";
import { TextArea } from "../components/WriteBox";
import { t, tn, tx, withNodes } from "../i18n";
import { composing } from "../lib/keys";
import { useNav } from "../lib/nav";
import { copyToClipboard } from "../lib/toast";
import { byHand } from "./RebaseRun";

type ResetMode = "soft" | "mixed" | "hard";

/** Branch `b`'s last commit is on origin, whose host refuses any push that takes it off. */
export const tipLocked = (b?: BranchView) => !!b?.protected && !!b.upstream && !b.upstreamAhead;

/**
 * The right-click menu of a branch's commits, and the dialogs it opens: copy, a new branch from the commit, revert, cherry-pick
 * onto the main checkout's branch, a rebase of that branch onto the commit, the resets, tags. `list`: the branch's commits as shown, newest first, origin's unpulled
 * ones included; what a reset takes off the branch or brings back is counted from it. `base`: the base's name, for a reset to where the branch left it.
 * A shipped release's commits (`shipped`) reset the main checkout's branch instead, to try that release.
 * Render `el`; `open` on a commit's contextmenu event, `reset` from a button of its own.
 */
export function useCommitMenu({
  pid,
  branch,
  base,
  checkedOut,
  upstream,
  current,
  currentView,
  list,
  shipped,
  onReset,
  onRebase,
}: {
  pid: string;
  branch: string;
  base: string;
  /** The branch has a checkout: needed to revert or reset. */
  checkedOut: boolean;
  /** The branch tracks one on origin: a reset can be force pushed there. */
  upstream: boolean;
  /** Branch of the main checkout, where cherry-picks land. */
  current?: string;
  /** Its view: what a reset onto a shipped commit loses. */
  currentView?: BranchView;
  list: Commit[];
  /** The tag of the shipped release `list` holds, not the branch's own commits: no reverts; resets move `current` there. */
  shipped?: string;
  onReset?: () => void;
  /** Ask to rebase `current` onto the commit: to ship a later branch's commits up to there in it. */
  onRebase?: (sha: string) => void;
}) {
  const nav = useNav();
  const [menu, setMenu] = useState<{ x: number; y: number; c: Commit } | null>(null);
  const [reset, setReset] = useState<{ c: Commit; mode: ResetMode } | null>(null);
  const [deletingTag, setDeletingTag] = useState<string | null>(null);
  const [tagging, setTagging] = useState<Commit | null>(null);
  const [amending, setAmending] = useState<Commit | null>(null);
  const inv = [["overview", pid], ["files", pid], ["diff", pid], ["commits", pid]];
  const revert = useAction<{ sha: string }>("commits.revert", { invalidate: inv, success: (r) => t("Reverted · {sha}", { sha: r.sha.slice(0, 7) }), onError: (e, v) => byHand(e, "commits.revert", v, pid, branch) });
  const pick = useAction<{ sha: string }>("commits.cherryPick", { invalidate: inv, success: (r) => t("Cherry-picked onto {branch} · {sha}", { branch: current ?? "", sha: r.sha.slice(0, 7) }), onError: (e, v) => byHand(e, "commits.cherryPick", v, pid, String(v.onto)) });
  // Commits of the local branch; origin's unpulled ones are listed too: they can't be reverted, only hard reset to.
  const local = list.filter((c) => !c.unpulled);
  const unpulled = list.filter((c) => c.unpulled);
  // Rows of the local branch a reset to `c` takes off it: those above it, or all of them at the base.
  const above = (c: Commit) => (c.base ? local.length : local.findIndex((l) => l.sha === c.sha));
  // Rows with the commits folded under their merge: a reset moves those too.
  const withFolds = (rows: Commit[]) => rows.flatMap((c) => [c, ...(c.merged ?? [])]);

  const open = (c: Commit, e: MouseEvent) => {
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    // Keyboard-opened context menus report (0, 0): anchor to the row instead.
    const fromKey = e.clientX === 0 && e.clientY === 0;
    setMenu({ x: fromKey ? r.left : e.clientX, y: fromKey ? r.bottom + 2 : e.clientY, c });
  };

  const items = (c: Commit): Entry[] => {
    const short = c.sha.slice(0, 7);
    const needCheckout = shipped ? (current ? undefined : t("nothing checked out")) : checkedOut ? undefined : t("check out first");
    // Origin's unpulled commits can't be reverted, and a soft or mixed reset forward onto one would
    // leave the commits it brings back as reversed changes: only a hard reset goes there.
    const needLocal = c.unpulled ? t("pull first") : needCheckout;
    const onto = !current ? t("nothing checked out") : current === branch ? t("already on it") : undefined;
    const resets: MenuItem[] = [
      { id: "soft", label: t("Reset here · soft"), icon: "back", hint: needLocal ?? t("keep staged"), disabled: !!needLocal, run: () => setReset({ c, mode: "soft" }) },
      { id: "mixed", label: t("Reset here · mixed"), icon: "back", hint: needLocal ?? t("keep unstaged"), disabled: !!needLocal, run: () => setReset({ c, mode: "mixed" }) },
      { id: "hard", label: t("Reset here · hard"), icon: "trash", hint: needCheckout ?? t("discard"), danger: true, disabled: !!needCheckout, run: () => setReset({ c, mode: "hard" }) },
    ];
    const copy: MenuItem = { id: "copy", label: t("Copy SHA"), icon: "edit", hint: <span className="mono">{short}</span>, run: () => copyToClipboard(c.sha) };
    // Every commit listed is in `branch`'s history (a shipped release's: the default branch's), so the new branch merges there.
    const branchFrom: MenuItem = {
      id: "branchFrom",
      label: t("Create a branch from that commit"),
      icon: "plus",
      run: () => nav.openNewItem({ from: branch, at: { sha: c.sha, subject: c.subject, shipped: !!shipped } }),
    };
    // The base's commit: only there to reset back past the whole branch.
    if (c.base) return [copy, branchFrom, "sep", ...resets];
    const tags: MenuItem[] = [
      { id: "tag", label: t("Create tag…"), icon: "tag", run: () => setTagging(c) },
      ...c.tags.map((tag): MenuItem => ({ id: `deleteTag:${tag}`, label: tx("Delete tag {tag}…", { tag: <span className="mono">{tag}</span> }), icon: "trash", danger: true, run: () => setDeletingTag(tag) })),
    ];
    const pickItem: MenuItem = {
      id: "pick",
      label: tx("Cherry-pick onto {branch}", { branch: <span className="mono">{current ?? "…"}</span> }),
      icon: "commit",
      hint: onto,
      disabled: !!onto,
      run: () => pick.mutate({ projectId: pid, onto: current, sha: c.sha }),
    };
    const rebaseItem: MenuItem[] = onRebase
      ? [{ id: "rebaseHere", label: tx("Rebase {branch} onto this commit…", { branch: <span className="mono">{current ?? "…"}</span> }), icon: "branch", hint: onto, disabled: !!onto, run: () => onRebase(c.sha) }]
      : [];
    const noEdit = needCheckout ?? (tipLocked(queryClient.getQueryData<Overview>(["overview", pid])?.branches.find((b) => b.name === branch)) ? t("protected") : undefined);
    const editItem: MenuItem[] = c.local ? [{ id: "amend", label: t("Edit the last commit…"), icon: "edit", hint: noEdit, disabled: !!noEdit, run: () => setAmending(c) }] : [];
    // A shipped commit's resets move the checked-out branch, not the list's own: named above them.
    if (shipped) return [copy, branchFrom, "sep", pickItem, "sep", ...(current ? [{ heading: tx("Resets move {branch}", { branch: <span className="mono">{current}</span> }) }] : []), ...resets, "sep", ...tags];
    return [
      copy,
      branchFrom,
      "sep",
      ...editItem,
      { id: "revert", label: t("Revert commit"), icon: "undo", hint: needLocal, disabled: !!needLocal, run: () => revert.mutate({ projectId: pid, branch, sha: c.sha }) },
      pickItem,
      ...rebaseItem,
      "sep",
      ...resets,
      "sep",
      ...tags,
    ];
  };

  const el = (
    <>
      {menu && <ContextMenu x={menu.x} y={menu.y} label={t("Actions for {sha}", { sha: menu.c.sha.slice(0, 7) })} items={items(menu.c)} onClose={() => setMenu(null)} />}
      {reset && shipped && current && (
        <ResetModal
          pid={pid}
          branch={current}
          commit={reset.c}
          dropped={0}
          restored={0}
          lost={[]}
          shipped={{ tag: shipped, unpushed: currentView ? unpushedOf(currentView) : 0, upstream: !!currentView?.upstream }}
          mode={reset.mode}
          upstream={false}
          onMode={(mode) => setReset({ ...reset, mode })}
          onDone={() => onReset?.()}
          onClose={() => setReset(null)}
        />
      )}
      {reset && !shipped && (
        <ResetModal
          pid={pid}
          branch={branch}
          commit={reset.c}
          fork={reset.c.base ? base : undefined}
          dropped={withFolds(local.slice(0, above(reset.c))).length}
          restored={reset.c.unpulled ? withFolds(unpulled.slice(unpulled.findIndex((c) => c.sha === reset.c.sha))).length : 0}
          // Going forward onto origin drops every unpushed commit; going back, the ones above the target.
          lost={withFolds(reset.c.unpulled ? local : local.slice(0, above(reset.c))).filter((c) => c.unpushed)}
          mode={reset.mode}
          upstream={upstream}
          onMode={(mode) => setReset({ ...reset, mode })}
          onDone={() => onReset?.()}
          onClose={() => setReset(null)}
        />
      )}
      {deletingTag && <DeleteTagModal pid={pid} tag={deletingTag} onClose={() => setDeletingTag(null)} />}
      {tagging && <TagModal pid={pid} commit={tagging} onClose={() => setTagging(null)} />}
      {amending && <AmendModal pid={pid} branch={branch} commit={amending} onClose={() => setAmending(null)} />}
    </>
  );
  return { open, reset: (c: Commit, mode: ResetMode) => setReset({ c, mode }), el };
}

/** Commits of `b` origin never got: with no upstream, its own (the default branch's: those past the latest tag). */
const unpushedOf = (b: BranchView) => (b.upstream ? b.upstreamAhead : b.parent ? b.ahead : (b.unreleased ?? 0));

const resetModes = (): { mode: ResetMode; label: string; hint: string }[] => [
  { mode: "soft", label: t("Soft"), hint: t("Their changes stay staged, ready to commit again") },
  { mode: "mixed", label: t("Mixed"), hint: t("Their changes stay in your files, unstaged") },
  { mode: "hard", label: t("Hard"), hint: t("Their changes and any uncommitted work are thrown away") },
];

function ResetModal({
  pid,
  branch,
  commit,
  fork,
  dropped,
  restored,
  lost,
  shipped,
  mode,
  upstream,
  onMode,
  onDone,
  onClose,
}: {
  pid: string;
  branch: string;
  commit: Commit;
  /** The base branch, when `commit` is where the branch left it: the reset drops all the branch's commits. */
  fork?: string;
  /** Newer commits that leave the branch on a reset back. */
  dropped: number;
  /** Origin's commits a reset forward brings onto the branch (0: a reset back). */
  restored: number;
  /** Never pushed commits that leave the branch: after a hard reset, only an undo brings them back. */
  lost: Commit[];
  /** `commit` is one shipped release `tag` holds: the branch moves there to try it, losing its `unpushed` commits on a hard reset. */
  shipped?: { tag: string; unpushed: number; upstream: boolean };
  mode: ResetMode;
  upstream: boolean;
  onMode: (m: ResetMode) => void;
  onDone: () => void;
  onClose: () => void;
}) {
  const short = commit.sha.slice(0, 7);
  const mono = <span className="mono">{branch}</span>;
  const reset = useAction("commits.reset", {
    invalidate: [["overview", pid], ["files", pid], ["diff", pid], ["commits", pid]],
    success: t("Reset {branch} to {sha} ({mode})", { branch, sha: short, mode }),
  });
  const [forcePush, setForcePush] = useState(false);
  // At origin's tip, the branch already matches origin: nothing to push.
  const canPush = upstream && !commit.origin;
  // The git host refuses any push to a branch it protects.
  const locked = !!queryClient.getQueryData<Overview>(["overview", pid])?.branches.find((b) => b.name === branch)?.protected;
  const pushAfter = forcePush && canPush && !locked;
  const push = useAction("workspace.push", { invalidate: [["overview", pid], ["commits", pid]], success: t("Force pushed {branch}", { branch }) });
  const done = () => { onDone(); onClose(); };
  const pending = reset.isPending || push.isPending;
  return (
    <Modal
      title={t("Reset {branch}", { branch })}
      sub={<><span className="mono">{short}</span> {commit.subject}</>}
      hint={t("You can undo it for 30 days.")}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-md" autoFocus={mode === "hard"} onClick={onClose}>
            {t("Back")}
          </button>
          <button
            className={`btn btn-md ${mode === "hard" ? "btn-danger" : "btn-primary"}`}
            disabled={pending}
            onClick={() =>
              reset.mutate(
                { projectId: pid, branch, sha: commit.sha, mode, shipped: !!shipped },
                // A failed push keeps the modal open on its error; the reset already happened.
                { onSuccess: () => (pushAfter ? push.mutate({ projectId: pid, branch, force: true }, { onSuccess: done }) : done()) },
              )
            }
          >
            {pending && <span className="spinner" />}
            {pushAfter ? t("Reset ({mode}) & force push", { mode }) : t("Reset ({mode})", { mode })}
          </button>
        </>
      }
    >
      {restored > 0 ? (
        <p style={{ margin: 0, lineHeight: 1.55 }}>
          {/* The plural leaves {branch} unfilled, for tx to put in code font. */}
          {withNodes(tn(restored, "Moves {branch} forward to this commit, bringing back {n} commit from origin. Uncommitted work is thrown away.", "Moves {branch} forward to this commit, bringing back {n} commits from origin. Uncommitted work is thrown away."), { branch: mono })}
        </p>
      ) : (
        <>
          {shipped ? (
            <p style={{ margin: 0, lineHeight: 1.55 }}>
              {shipped.upstream
                ? tx("Moves {branch} to this commit, shipped in {tag}, to try that release. Its newer commits leave the branch; Reset to origin brings them back. Nothing is pushed.", { branch: mono, tag: <span className="mono">{shipped.tag}</span> })
                : tx("Moves {branch} to this commit, shipped in {tag}, to try that release. Its newer commits leave the branch. Nothing is pushed.", { branch: mono, tag: <span className="mono">{shipped.tag}</span> })}
            </p>
          ) : fork ? (
            <p style={{ margin: 0, lineHeight: 1.55 }}>
              {withNodes(tn(dropped, "Moves {branch} back to where it left {base}. Its commit leaves the branch. If it was pushed, the next push must be forced.", "Moves {branch} back to where it left {base}. All {n} of its commits leave the branch. If they were pushed, the next push must be forced."), { branch: mono, base: <span className="mono">{fork}</span> })}
            </p>
          ) : (
            <p style={{ margin: 0, lineHeight: 1.55 }}>
              {dropped > 0
                ? withNodes(tn(dropped, "Moves {branch} back to this commit. The {n} newer commit leaves the branch. If it was pushed, the next push must be forced.", "Moves {branch} back to this commit. The {n} newer commits leave the branch. If they were pushed, the next push must be forced."), { branch: mono })
                : tx("Moves {branch} back to this commit. No commits leave the branch.", { branch: mono })}
            </p>
          )}
          <div role="radiogroup" aria-label={t("Reset mode")} className="col" style={{ gap: 6 }}>
            {resetModes().map((m) => (
              <button key={m.mode} className="radio-card" role="radio" aria-checked={mode === m.mode} onClick={() => onMode(m.mode)}>
                <span className="radio-dot" />
                <span className="col" style={{ gap: 2 }}>
                  <span style={{ fontWeight: 500 }} className={m.mode === "hard" ? "c-del" : undefined}>{m.label}</span>
                  <span className="hint">{m.hint}</span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}
      {shipped && mode === "hard" && shipped.unpushed > 0 && (
        <div className="err-box warn">
          {withNodes(tn(shipped.unpushed, "{n} commit on {branch} never pushed: only an undo brings it back.", "{n} commits on {branch} never pushed: only an undo brings them back."), { branch: mono })}
        </div>
      )}
      {mode === "hard" && lost.length > 0 && (
        <div className="err-box warn">
          {tn(lost.length, "This commit was never pushed: only an undo brings it back.", "These {n} commits were never pushed: only an undo brings them back.")}
          <ul className="lost-commits">
            {lost.map((c) => (
              <li key={c.sha} className="ellipsis">
                <span className="mono">{c.sha.slice(0, 7)}</span> {c.subject}
              </li>
            ))}
          </ul>
        </div>
      )}
      {canPush && (
        <label className="check" data-tip={locked ? t("{branch} is protected on the git host: changes reach it through a pull request", { branch }) : undefined}>
          <input type="checkbox" checked={forcePush && !locked} disabled={locked} onChange={() => setForcePush(!forcePush)} />
          <span className={locked ? "muted" : undefined}>{t("Force push to origin after the reset")}{locked && ` · ${t("protected")}`}</span>
        </label>
      )}
      {reset.error && <ErrorBox error={reset.error} />}
      {push.error && <ErrorBox error={push.error} />}
    </Modal>
  );
}

/** Rewrites `commit`, `branch`'s last one: its message, and with what is staged when asked. */
export function AmendModal({ pid, branch, commit, onClose }: { pid: string; branch: string; commit: Commit; onClose: () => void }) {
  const was = { summary: commit.subject, body: commit.body.trim() };
  const [summary, setSummary] = useState(was.summary);
  const [body, setBody] = useState(was.body);
  const [withStaged, setWithStaged] = useState(false);
  const staged = useFiles(pid, branch, "wip").data?.filter((f) => f.staged).length ?? 0;
  const upstream = useOverview(pid).data?.branches.find((b) => b.name === branch)?.upstream;
  const amend = useAction<Amended>("commits.amend", {
    invalidate: [["overview", pid], ["files", pid], ["diff", pid], ["commits", pid], ["undo", pid]],
    success: ({ forcePushTo }) => (forcePushTo ? t("Edited the last commit of {branch}. Force push to update {upstream}", { branch, upstream: forcePushTo }) : t("Edited the last commit of {branch}", { branch })),
  });
  const adds = withStaged && staged > 0;
  const same = summary.trim() === was.summary && body.trim() === was.body && !adds;
  const off = !summary.trim() || same || amend.isPending;
  const save = () => {
    if (!off) amend.mutate({ projectId: pid, branch, sha: commit.sha, message: [summary.trim(), body.trim()].filter(Boolean).join("\n\n"), staged: adds }, { onSuccess: onClose });
  };
  // A summary is one line: Enter has nothing else to do in it.
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || composing(e)) return;
    e.preventDefault();
    save();
  };
  return (
    <Modal
      title={t("Edit the last commit")}
      sub={<span className="mono">{commit.sha.slice(0, 7)} · {branch}</span>}
      hint={t("You can undo it for 30 days.")}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-md" onClick={onClose}>
            {t("Back")}
          </button>
          <button className="btn btn-md btn-primary" disabled={off} onClick={save}>
            {amend.isPending && <span className="spinner" />}
            {t("Save")}
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="amend-summary">{t("Summary")}</label>
        <input id="amend-summary" className="input" autoFocus value={summary} onChange={(e) => setSummary(e.target.value)} onKeyDown={onKey} />
      </div>
      <div className="field">
        <label htmlFor="amend-body">{t("Description (optional)")}</label>
        <TextArea id="amend-body" rows={6} value={body} onChange={(e) => setBody(e.target.value)} />
      </div>
      {staged > 0 && (
        <label className="check">
          <input type="checkbox" checked={withStaged} onChange={() => setWithStaged(!withStaged)} />
          <span>{tn(staged, "Add {n} staged file to it", "Add {n} staged files to it")}</span>
        </label>
      )}
      {(commit.origin || (upstream && !commit.unpushed)) && <p className="hint" style={{ margin: 0 }}>{t("This commit is on origin already: {branch} needs a force push after.", { branch })}</p>}
      {commit.tags.length > 0 && <p className="hint" style={{ margin: 0 }}>{t("Its tags stay on the commit as it was: {tags}", { tags: commit.tags.join(", ") })}</p>}
      {amend.error && <ErrorBox error={amend.error} />}
    </Modal>
  );
}

/** Tag one commit and push the tag. A branch tip is tagged through Create tag & Update changelog. */
export function TagModal({ pid, commit, onClose }: { pid: string; commit: Commit; onClose: () => void }) {
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const { label } = useTagV(pid);
  const what = commit.sha.slice(0, 7);
  const tag = useAction("commits.tag", { invalidate: [["overview", pid], ["commits", pid]], success: t("Tagged {sha} as {tag} and pushed it", { sha: what, tag: name.trim() }) });
  const submit = () => name.trim() && tag.mutate({ projectId: pid, sha: commit.sha, name: name.trim(), message }, { onSuccess: onClose });
  return (
    <Modal
      title={t("Create tag")}
      sub={<><span className="mono">{what}</span> {commit.subject}</>}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-md btn-primary" disabled={!name.trim() || tag.isPending} onClick={submit}>
            {tag.isPending && <span className="spinner" />}
            {t("Create and push")}
          </button>
        </>
      }
    >
      <form className="col" style={{ gap: 14 }} onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="field">
          <label htmlFor="tag-name">{t("Name")}</label>
          <input id="tag-name" className="input mono" placeholder={label("1.2.0")} autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="tag-msg">{t("Message")}</label>
          <input id="tag-msg" className="input" placeholder={t("Defaults to the name")} value={message} onChange={(e) => setMessage(e.target.value)} />
        </div>
      </form>
      {tag.error && <ErrorBox error={tag.error} />}
    </Modal>
  );
}

export function DeleteTagModal({ pid, tag, onClose }: { pid: string; tag: string; onClose: () => void }) {
  const del = useAction("tags.delete", { invalidate: [["overview", pid], ["commits", pid]], success: t("Deleted tag {tag}", { tag }) });
  return (
    <Modal
      title={t("Delete tag")}
      sub={<span className="mono">{tag}</span>}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-md" autoFocus onClick={onClose}>
            {t("Back")}
          </button>
          <button className="btn btn-md btn-danger" disabled={del.isPending} onClick={() => del.mutate({ projectId: pid, name: tag }, { onSuccess: onClose })}>
            {del.isPending && <span className="spinner" />}
            {t("Delete tag")}
          </button>
        </>
      }
    >
      <p style={{ margin: 0, lineHeight: 1.55 }}>
        {tx("Deletes {tag} locally and on origin, for everyone who uses it. The commits it points at stay.", { tag: <span className="mono">{tag}</span> })}
      </p>
      {del.error && <ErrorBox error={del.error} />}
    </Modal>
  );
}
