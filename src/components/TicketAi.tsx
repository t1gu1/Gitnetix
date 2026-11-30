import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { useAction } from "../api/hooks";
import { rpc } from "../api/transport";
import type { CriteriaCheck, Ticket, TicketRewrite } from "../api/types";
import { lineDiff } from "../lib/lineDiff";
import { Icon } from "./Icon";
import { ErrorBox, Markdown, Modal, Seg } from "./ui";

/** What both dialogs need: the ticket, the project showing it, its tracker's name, and whether its branch has
 *  uncommitted changes, which AI doesn't read. */
type Props = { t: Ticket; projectId: string; tracker: string; wip: boolean; onClose: () => void };

/** Asked once per dialog: the answer stays while it is open, and opening it again asks AI again. */
const once = { staleTime: Infinity, gcTime: 0, retry: false, refetchOnWindowFocus: false } as const;

const WIP_HINT = "Uncommitted changes are not read: commit them first.";

function Waiting({ text }: { text: string }) {
  return (
    <div className="empty col" style={{ alignItems: "center", gap: 10 }}>
      <span className="spinner" />
      {text}
    </div>
  );
}

/** AI's update of ticket `t` from the work on its branch, to review and edit before it goes to the tracker. */
export function UpdateTicket({ t, projectId, tracker, wip, onClose, onSaved }: Props & { onSaved: (title: string) => void }) {
  const ask = { projectId, key: t.key, branch: t.branch, branchProject: t.branchProject };
  const q = useQuery({ queryKey: ["ticketRefine", ask], queryFn: () => rpc<TicketRewrite>("tickets.refine", ask), ...once });
  const draft = q.data;
  // What AI wrote, as edited since; a new answer starts over.
  const [edit, setEdit] = useState<{ at: number; title: string; body: string }>();
  const cur = draft && (edit?.at === q.dataUpdatedAt ? edit : { at: q.dataUpdatedAt, title: draft.title, body: draft.body });
  const set = (v: Partial<{ title: string; body: string }>) => cur && setEdit({ ...cur, ...v });
  const [view, setView] = useState<"changes" | "write" | "preview">("changes");
  const save = useAction<unknown, { projectId: string; key: string; title: string; body: string; oldTitle: string; oldBody: string }>("tickets.setText", { success: `Saved in ${tracker}` });
  const same = !!cur && !!draft && cur.title.trim() === draft.oldTitle.trim() && cur.body.trim() === draft.oldBody.trim();
  const busy = q.isFetching || save.isPending;
  const submit = () =>
    cur &&
    draft &&
    save.mutate(
      { projectId, key: t.key, title: cur.title, body: cur.body, oldTitle: draft.oldTitle, oldBody: draft.oldBody },
      {
        onSuccess: () => {
          onSaved(cur.title);
          onClose();
        },
      },
    );
  const close = () => !save.isPending && onClose();
  return (
    <Modal
      title={`Update ${t.key}`}
      sub={
        <>
          AI brings it up to date with the work on <span className="mono">{t.branch}</span>. Check it before it goes to {tracker}
        </>
      }
      width={720}
      onClose={close}
      // An answer or edits would be lost: Escape and a click outside leave it open, the close button still closes.
      onDismiss={draft ? () => {} : close}
      hint={wip ? WIP_HINT : undefined}
      footer={
        <>
          <button className="btn btn-md" disabled={busy} onClick={() => q.refetch()}>
            {q.isFetching ? <span className="spinner" /> : <Icon name="sparkle" size={12} />}
            Ask again
          </button>
          <button className="btn btn-md btn-primary" disabled={!cur?.title.trim() || same || busy} onClick={submit}>
            {save.isPending && <span className="spinner" />}
            Save in {tracker}
          </button>
        </>
      }
    >
      {!cur || !draft ? (
        q.error ? <ErrorBox error={q.error} /> : <Waiting text={`AI reads ${t.key} and the changes on ${t.branch}…`} />
      ) : (
        <>
          <div className="field">
            <label htmlFor="ut-title">Title</label>
            <input id="ut-title" className="input" value={cur.title} onChange={(e) => set({ title: e.target.value })} />
          </div>
          <div className="field">
            {/* The dialog's CSS stacks a field's first box as a column: this one stays a row, the tabs at its end. */}
            <div className="row" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <label htmlFor="ut-body">Description</label>
              <Seg
                label="Description view"
                value={view}
                onChange={setView}
                options={[
                  { value: "changes", label: "Changes" },
                  { value: "write", label: "Write" },
                  { value: "preview", label: "Preview" },
                ]}
              />
            </div>
            {view === "write" ? (
              <textarea id="ut-body" className="textarea" rows={16} value={cur.body} onChange={(e) => set({ body: e.target.value })} />
            ) : (
              <div className="nt-preview" data-changes={view === "changes" || undefined}>
                {cur.body.trim() ? <Markdown text={cur.body} diff={view === "changes" ? lineDiff(draft.oldBody, cur.body) : undefined} /> : <span className="faint">No description.</span>}
              </div>
            )}
            <span className="hint">
              {same
                ? "AI found nothing to change."
                : view === "changes"
                  ? "Green: new or reworded. A red mark: text taken out, shown on hover."
                  : t.source === "jira"
                    ? "Markdown. Jira keeps each block you leave as it is, formatting included."
                    : "Markdown."}
              {cur.body.includes("[[") && ` Keep each [[Picture]] and [[Files]] line: it stands for what ${tracker} holds there.`}
            </span>
          </div>
        </>
      )}
    </Modal>
  );
}

const RING: Record<CriteriaCheck["criteria"][number]["status"], string> = { met: "done", partial: "progress", missing: "missing", unclear: "unclear" };
const WORD: Record<CriteriaCheck["criteria"][number]["status"], string> = { met: "Met", partial: "Partly", missing: "Missing", unclear: "Can't tell" };

/** AI's quick read of whether ticket `t`'s branch meets its acceptance criteria, each with why. */
export function CheckCriteria({ t, projectId, wip, onClose }: Props) {
  const ask = { projectId, key: t.key, branch: t.branch, branchProject: t.branchProject };
  const q = useQuery({ queryKey: ["ticketCheck", ask], queryFn: () => rpc<CriteriaCheck>("tickets.check", ask), ...once });
  const c = q.data;
  const met = c?.criteria.filter((x) => x.status === "met").length ?? 0;
  const all = c?.criteria.length ?? 0;
  return (
    <Modal
      title="Acceptance criteria"
      sub={
        <>
          AI reads {t.key} and the changes on <span className="mono">{t.branch}</span>. A quick read: nothing runs
        </>
      }
      width={640}
      onClose={onClose}
      hint={wip ? WIP_HINT : undefined}
      footer={
        <>
          <button className="btn btn-md" disabled={q.isFetching} onClick={() => q.refetch()}>
            {q.isFetching ? <span className="spinner" /> : <Icon name="refresh" size={12} />}
            Check again
          </button>
          <button className="btn btn-md btn-primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      {!c ? (
        q.error ? <ErrorBox error={q.error} /> : <Waiting text={`AI compares ${t.key} with the changes on ${t.branch}…`} />
      ) : (
        <div className="col" style={{ gap: 12 }}>
          <div className="row tk-verdict">
            <span className="tk-ring" data-status={!all ? "unclear" : met === all ? "done" : met ? "progress" : "missing"} aria-hidden="true" />
            <strong>{!all ? "No acceptance criteria found" : met === all ? "Seems to meet every criterion" : `Seems to meet ${met} of ${all} criteria`}</strong>
          </div>
          {c.summary && <p className="muted" style={{ margin: 0, lineHeight: 1.55 }}>{c.summary}</p>}
          {all > 0 && (
            <ul className="tk-criteria tk-check">
              {c.criteria.map((x, i) => (
                <li key={i}>
                  <span className="tk-ring" data-status={RING[x.status]} aria-hidden="true" />
                  <span className="col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                    <span>{x.criterion}</span>
                    {x.note && <span className="muted tk-check-note">{x.note}</span>}
                  </span>
                  <span className="tk-check-word" data-status={x.status}>{WORD[x.status]}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
}
