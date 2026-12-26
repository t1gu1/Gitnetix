import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { editedTicket, useAction } from "../api/hooks";
import { rpc } from "../api/transport";
import type { CriteriaCheck, Ticket, TicketRewrite } from "../api/types";
import { t, tn, tx } from "../i18n";
import { lineDiff } from "../lib/lineDiff";
import { Icon } from "./Icon";
import { ErrorBox, Markdown, Modal, Seg } from "./ui";
import { TextArea } from "./WriteBox";

/** What both dialogs need: the ticket, the project showing it, its tracker's name, and whether its branch has
 *  uncommitted changes, which AI doesn't read. */
type Props = { t: Ticket; projectId: string; tracker: string; wip: boolean; onClose: () => void };

/** Asked once per dialog: the answer stays while it is open, and opening it again asks AI again. */
const once = { staleTime: Infinity, gcTime: 0, retry: false, refetchOnWindowFocus: false } as const;

const wipHint = () => t("Uncommitted changes are not read: commit them first.");

function Waiting({ text }: { text: string }) {
  return (
    <div className="empty col" style={{ alignItems: "center", gap: 10 }}>
      <span className="spinner" />
      {text}
    </div>
  );
}

/** AI's update of ticket `t` from the work on its branch, to review and edit before it goes to the tracker. */
export function UpdateTicket({ t: tk, projectId, tracker, wip, onClose }: Props) {
  const ask = { projectId, key: tk.key, branch: tk.branch, branchProject: tk.branchProject };
  const q = useQuery({ queryKey: ["ticketRefine", ask], queryFn: () => rpc<TicketRewrite>("tickets.refine", ask), ...once });
  const draft = q.data;
  // What AI wrote, as edited since; a new answer starts over.
  const [edit, setEdit] = useState<{ at: number; title: string; body: string }>();
  const cur = draft && (edit?.at === q.dataUpdatedAt ? edit : { at: q.dataUpdatedAt, title: draft.title, body: draft.body });
  const set = (v: Partial<{ title: string; body: string }>) => cur && setEdit({ ...cur, ...v });
  const [view, setView] = useState<"changes" | "write" | "preview">("changes");
  const save = useAction<unknown, { projectId: string; key: string; title: string; body: string; oldTitle: string; oldBody: string }>("tickets.setText", {
    success: t("Saved in {tracker}", { tracker }),
    patch: (qc, v) => editedTicket(qc, projectId, tk, (x) => ({ ...x, title: v.title })),
  });
  const same = !!cur && !!draft && cur.title.trim() === draft.oldTitle.trim() && cur.body.trim() === draft.oldBody.trim();
  const busy = q.isFetching || save.isPending;
  const submit = () =>
    cur &&
    draft &&
    save.mutate(
      { projectId, key: tk.key, title: cur.title, body: cur.body, oldTitle: draft.oldTitle, oldBody: draft.oldBody },
      { onSuccess: onClose },
    );
  const close = () => !save.isPending && onClose();
  return (
    <Modal
      title={t("Update {key}", { key: tk.key })}
      sub={tx("AI brings it up to date with the work on {branch}. Check it before it goes to {tracker}", { branch: <span className="mono">{tk.branch}</span>, tracker })}
      width={720}
      focusSelf
      onClose={close}
      // An answer or edits would be lost: Escape and a click outside leave it open, the close button still closes.
      onDismiss={draft ? () => {} : close}
      hint={wip ? wipHint() : undefined}
      footer={
        <>
          <button className="btn btn-md" disabled={busy} onClick={() => q.refetch()}>
            {q.isFetching ? <span className="spinner" /> : <Icon name="sparkle" size={12} />}
            {t("Ask again")}
          </button>
          <button className="btn btn-md btn-primary" disabled={!cur?.title.trim() || same || busy} onClick={submit}>
            {save.isPending && <span className="spinner" />}
            {t("Save in {tracker}", { tracker })}
          </button>
        </>
      }
    >
      {!cur || !draft ? (
        q.error ? <ErrorBox error={q.error} /> : <Waiting text={t("AI reads {key} and the changes on {branch}…", { key: tk.key, branch: tk.branch ?? "" })} />
      ) : (
        <>
          <div className="field">
            <label htmlFor="ut-title">{t("Title")}</label>
            <input id="ut-title" className="input" value={cur.title} onChange={(e) => set({ title: e.target.value })} />
          </div>
          <div className="field">
            {/* The dialog's CSS stacks a field's first box as a column: this one stays a row, the tabs at its end. */}
            <div className="row" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <label htmlFor="ut-body">{t("Description")}</label>
              <Seg
                label={t("Description view")}
                value={view}
                onChange={setView}
                options={[
                  { value: "changes", label: t("Changes") },
                  { value: "write", label: t("Write") },
                  { value: "preview", label: t("Preview") },
                ]}
              />
            </div>
            {view === "write" ? (
              <TextArea id="ut-body" rows={16} value={cur.body} onChange={(e) => set({ body: e.target.value })} />
            ) : (
              <div className="nt-preview" data-changes={view === "changes" || undefined}>
                {cur.body.trim() ? <Markdown text={cur.body} diff={view === "changes" ? lineDiff(draft.oldBody, cur.body) : undefined} /> : <span className="faint">{t("No description.")}</span>}
              </div>
            )}
            <span className="hint">
              {same
                ? t("AI found nothing to change.")
                : view === "changes"
                  ? t("Green: new or reworded. A red mark: text taken out, shown on hover.")
                  : tk.source === "jira"
                    ? t("Markdown. Jira keeps each block you leave as it is, formatting included.")
                    : t("Markdown.")}
              {cur.body.includes("[[") && " " + t("Keep each {picture} and {files} line: it stands for what {tracker} holds there.", { picture: "[[Picture]]", files: "[[Files]]", tracker })}
            </span>
          </div>
        </>
      )}
    </Modal>
  );
}

const RING: Record<CriteriaCheck["criteria"][number]["status"], string> = { met: "done", partial: "progress", missing: "missing", unclear: "unclear" };
const word = (): Record<CriteriaCheck["criteria"][number]["status"], string> => ({ met: t("criterion|Met"), partial: t("criterion|Partly"), missing: t("criterion|Missing"), unclear: t("criterion|Can't tell") });

/** AI's quick read of whether ticket `t`'s branch meets its acceptance criteria, each with why. */
export function CheckCriteria({ t: tk, projectId, wip, onClose }: Props) {
  const ask = { projectId, key: tk.key, branch: tk.branch, branchProject: tk.branchProject };
  const q = useQuery({ queryKey: ["ticketCheck", ask], queryFn: () => rpc<CriteriaCheck>("tickets.check", ask), ...once });
  const c = q.data;
  const met = c?.criteria.filter((x) => x.status === "met").length ?? 0;
  const all = c?.criteria.length ?? 0;
  return (
    <Modal
      title={t("Acceptance criteria")}
      sub={tx("AI reads {key} and the changes on {branch}. A quick read: nothing runs", { key: tk.key, branch: <span className="mono">{tk.branch}</span> })}
      width={640}
      focusSelf
      onClose={onClose}
      hint={wip ? wipHint() : undefined}
      footer={
        <>
          <button className="btn btn-md" disabled={q.isFetching} onClick={() => q.refetch()}>
            {q.isFetching ? <span className="spinner" /> : <Icon name="refresh" size={12} />}
            {t("Check again")}
          </button>
          <button className="btn btn-md btn-primary" onClick={onClose}>
            {t("Done")}
          </button>
        </>
      }
    >
      {!c ? (
        q.error ? <ErrorBox error={q.error} /> : <Waiting text={t("AI compares {key} with the changes on {branch}…", { key: tk.key, branch: tk.branch ?? "" })} />
      ) : (
        <div className="col" style={{ gap: 12 }}>
          <div className="row tk-verdict">
            <span className="tk-ring" data-status={!all ? "unclear" : met === all ? "done" : met ? "progress" : "missing"} aria-hidden="true" />
            <strong>{!all ? t("No acceptance criteria found") : met === all ? t("Seems to meet every criterion") : tn(all, "Seems to meet {met} of {n} criterion", "Seems to meet {met} of {n} criteria", { met })}</strong>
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
                  <span className="tk-check-word" data-status={x.status}>{word()[x.status]}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
}
