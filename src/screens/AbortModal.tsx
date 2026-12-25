import { useState } from "react";

import { useAction } from "../api/hooks";
import type { InProgress } from "../api/types";
import { Confirm } from "../components/ui";
import { t, tx } from "../i18n";
import { forget } from "../lib/toast";
import { opToasts } from "./RebaseRun";

/**
 * Confirms aborting the rebase, merge, cherry-pick or revert `branch`'s checkout is stopped in. `base`: where a rebase goes.
 * A rebase AI is carrying through stops first.
 */
export function AbortModal({ pid, branch, op: opened, base, onBack, onDone }: { pid: string; branch: string; op?: InProgress | null; base?: string; onBack: () => void; onDone: () => void }) {
  // The one it opened on: once aborted, the refreshed overview has none left before this closes.
  const [op] = useState(opened);
  const abort = useAction("workspace.abort", {
    invalidate: [["overview", pid], ["conflicts", pid], ["files", pid], ["diff", pid], ["commits", pid]],
    // One whole sentence per operation: the words around it change with it in other languages.
    success: op
      ? { rebase: t("Aborted the rebase of {branch}", { branch }), merge: t("Aborted the merge of {branch}", { branch }), "cherry-pick": t("Aborted the cherry-pick of {branch}", { branch }), revert: t("Aborted the revert of {branch}", { branch }) }[op]
      : undefined,
  });
  if (!op) return null;
  const title = { rebase: t("Abort rebase"), merge: t("Abort merge"), "cherry-pick": t("Abort cherry-pick"), revert: t("Abort revert") }[op];
  const name = <span className="mono">{branch}</span>;
  const back = {
    rebase: tx("{branch} goes back to where it was before the rebase, with the uncommitted changes it had then.", { branch: name }),
    merge: tx("{branch} goes back to where it was before the merge.", { branch: name }),
    "cherry-pick": tx("{branch} goes back to where it was before the cherry-pick.", { branch: name }),
    revert: tx("{branch} goes back to where it was before the revert.", { branch: name }),
  }[op];
  return (
    <Confirm
      title={title}
      sub={op === "rebase" && base ? tx("Rebasing {branch} onto {base}", { branch: name, base: <span className="mono">{base}</span> }) : name}
      action={title}
      busy={abort.isPending}
      onBack={onBack}
      onConfirm={() => {
        forget(opToasts(pid, branch));
        abort.mutate({ projectId: pid, branch }, { onSuccess: onDone });
      }}
    >
      {back} {t("Every conflict resolved so far is lost.")}
    </Confirm>
  );
}
