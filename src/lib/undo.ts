import { rpc } from "../api/transport";
import type { Undoable, Undone } from "../api/types";
import { t, tn } from "../i18n";
import { call, runTask } from "./tasks";
import { toast, type ToastAction } from "./toast";

/** What `undo.run` would take back, as the search lists it. */
export const undoLabel = ({ kind, branches }: Undoable) => {
  const [branch] = branches;
  if (kind === "delete") return branches.length === 1 ? t("Undo the deletion of {branch}", { branch }) : tn(branches.length, "Undo the deletion of {n} branch", "Undo the deletion of {n} branches");
  if (kind === "reset") return t("Undo the reset of {branch}", { branch });
  if (kind === "rebase") return t("Undo the rebase of {branch}", { branch });
  return t("Undo the edit of the last commit of {branch}", { branch });
};

/** What an undo put back. One whole sentence per case. */
const undone = ({ kind, branches, forcePushTo: upstream, stashed }: Undone) => {
  const [branch] = branches;
  if (kind === "delete") return branches.length === 1 ? t("{branch} is back", { branch }) : tn(branches.length, "{n} branch is back", "{n} branches are back");
  if (kind === "reset") return stashed ? t("The reset of {branch} is undone. The uncommitted changes it dropped are in the stashes", { branch }) : t("The reset of {branch} is undone", { branch });
  if (kind === "rebase") return upstream ? t("The rebase of {branch} is undone. Force push to update {upstream}", { branch, upstream }) : t("The rebase of {branch} is undone", { branch });
  if (stashed) return t("The last commit of {branch} is as it was. The changes added to it are in the stashes", { branch });
  return upstream ? t("The last commit of {branch} is as it was. Force push to update {upstream}", { branch, upstream }) : t("The last commit of {branch} is as it was", { branch });
};

/** Takes back operation `id` of project `pid`: a deletion, a reset, a rebase, a rewritten commit. */
export async function undo(pid: string, id: string) {
  const r = await runTask({
    label: t("Undoing…"),
    invalidate: [["overview", pid], ["files", pid], ["diff", pid], ["commits", pid], ["undo", pid]],
    run: () => call<Undone>("undo.run", { projectId: pid, id }),
    done: undone,
    // Refused for what is in the way, not because the branch moved on: once that is put away, the same button takes it back.
    retry: async () => ((await rpc<Undoable[]>("undo.list", { projectId: pid })).some((u) => u.id === id) ? undoAction(pid, id) : undefined),
  });
  const why = (list: Undone["skipped"]) => ({ reasons: list.map((s) => `${s.branch} (${s.reason})`).join("; ") });
  if (r?.skipped.length) toast(tn(r.skipped.length, "{n} branch did not come back: {reasons}", "{n} branches did not come back: {reasons}", why(r.skipped)), "error");
  if (r?.notPushed.length) toast(tn(r.notPushed.length, "{n} branch is back here, but not on origin: {reasons}", "{n} branches are back here, but not on origin: {reasons}", why(r.notPushed)), "error");
}

/** The button of an operation's toast; none when there is nothing to take back. `id`: the `undo` the engine answered. */
export const undoAction = (pid: string, id?: string | null): ToastAction | undefined => (id ? { label: t("Undo"), run: () => void undo(pid, id) } : undefined);
