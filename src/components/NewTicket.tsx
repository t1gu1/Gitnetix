import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { editedTicket, useAction, useConfig, useFixVersions, useProjectPrefs, useTemplates } from "../api/hooks";
import { rpc } from "../api/transport";
import type { AgentSession, TicketPlace } from "../api/types";
import { t, tx } from "../i18n";
import { blocks } from "../lib/agentLog";
import { useNav } from "../lib/nav";
import { closeNewTicket, kindFor, openNewTicket, sortKinds, sortTemplates, templateFor, ticketDraft, TRACKERS, useTicketAsk, type TicketAsk } from "../lib/newTicket";
import { useStored } from "../lib/stored";
import { toast } from "../lib/toast";
import { markMade } from "../lib/useNews";
import { MenuChoice } from "./AgentPicker";
import { Icon } from "./Icon";
import { Confirm, ErrorBox, LANGS, Loading, Markdown, Modal, orAsked, Seg, WRITE_LANGS } from "./ui";

const placeKey = (p: { source: string; conn: string; id: string }) => `${p.source}|${p.conn}|${p.id}`;

/** Where a ticket of `projectId` can go, each with its kinds in the dialog's order. Kept a few minutes: every tracker is asked,
 *  some once per board or project. */
const useTicketPlaces = (projectId: string, enabled = true) =>
  useQuery({
    queryKey: ["ticketPlaces", projectId],
    queryFn: async () => {
      const r = await rpc<{ places: TicketPlace[]; errors: string[] }>("tickets.places", { projectId });
      return { ...r, places: r.places.map((p) => ({ ...p, kinds: sortKinds(p.kinds) })) };
    },
    staleTime: 5 * 60_000,
    enabled,
  });

/** The new ticket dialog, opened from a branch's menu, the Tickets screen or a ticket study's draft, and on an existing ticket
 *  to rewrite it (see `openNewTicket`). */
export function NewTicket() {
  const ask = useTicketAsk();
  if (!ask) return null;
  return <TicketForm key={`${ask.projectId}:${ask.branch ?? ""}:${ask.study?.id ?? ""}:${ask.edit?.key ?? ""}`} {...ask} />;
}

function TicketForm({ projectId, branch, study, draft: kept, edit }: TicketAsk) {
  const nav = useNav();
  const cfg = useConfig().data;
  const project = cfg?.projects.find((p) => p.id === projectId);
  const others = (cfg?.projects ?? []).filter((p) => p.id !== projectId && !p.hidden);
  const templateList = useTemplates().data?.templates;
  const templates = sortTemplates((templateList ?? []).filter((t) => t.kind === "ticket" && (t.scope === "all" || t.scope === projectId)));
  // An existing ticket stays where it is.
  const places = useTicketPlaces(projectId, !edit);
  const tracker = edit ? TRACKERS[edit.source] : "";
  // Its text as the tracker has it now (as a study read it, for its draft): what AI rewrites, and what saving checks
  // nobody changed meanwhile.
  const old = useQuery({
    queryKey: ["ticketText", projectId, edit?.key],
    queryFn: () => rpc<{ title: string; body: string }>("tickets.text", { projectId, key: edit?.key }),
    enabled: !!edit && !study,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const base = edit && study ? { title: study.to.oldTitle ?? "", body: study.to.oldBody ?? "" } : old.data;
  const list = places.data?.places ?? [];
  const [lastPlace, setLastPlace] = useStored(`ticket.place.${projectId}`, "");
  const [template, setTemplate] = useState(study?.to.template ?? "");
  const [picked, setPicked] = useState(kept?.place ?? (study ? placeKey({ source: study.to.source, conn: study.to.conn, id: study.to.place }) : ""));
  const place = list.find((p) => placeKey(p) === (picked || lastPlace)) ?? list[0];
  // Null until picked by hand. Until one of the two is picked by hand, the kind follows the template, and after only the
  // kind is, the template follows it.
  const [kindPicked, setKind] = useState<string | null>(kept ? kept.kind : study ? (study.to.kind ?? "") : null);
  const tpl = templates.find((t) => t.id === template) ?? (kindPicked ? templateFor(kindPicked, place, templates) : undefined) ?? templates.find((t) => t.isDefault) ?? templates[0];
  const kind = kindPicked ?? kindFor(tpl?.name ?? "", place);
  const [request, setRequest] = useState("");
  const [studyOn, setStudyOn] = useState(true);
  const [more, setMore] = useState<string[]>([]);
  const { genLang, setGenLang } = useProjectPrefs(projectId);
  // An existing ticket keeps its own language unless another is picked, this once. A new one follows the project's: none
  // before AI's first text there, which asks for it.
  const [editLang, setEditLang] = useState("");
  const lang = edit ? editLang : (genLang.ticket ?? "");
  const [step, setStep] = useState<"form" | "draft">(study || kept ? "draft" : "form");
  const [title, setTitle] = useState(kept?.title ?? study?.title ?? "");
  const [body, setBody] = useState(kept?.body ?? study?.body ?? "");
  const [view, setView] = useState<"write" | "preview">("write");
  const draft = useAction<{ title: string; body: string }>("tickets.draft");
  const start = useAction<AgentSession>("tickets.study", { invalidate: [["agents"], ["worktrees"]] });
  // Runs after the dialog closed (the Tickets page shows it being created): a refused ticket opens the dialog back on it.
  const create = useAction<
    { key: string; id: string; url: string },
    { projectId: string; source: string; conn: string; place: string; kind: string; title: string; body: string; affectsVersion: string; branch?: string; study?: string }
  >("tickets.create", {
    invalidate: [["tickets", projectId], ["overview", projectId], ["agents"], ["worktrees"]],
    patch: (qc, _, r) => markMade(qc, r.key),
    success: (r, v) => (v.branch ? t("Created {key} and linked it to {branch}", { key: r.key, branch: v.branch }) : t("Created {key}", { key: r.key })),
    onError: (_, v) => {
      openNewTicket({ projectId, branch, study, draft: { title: v.title, body: v.body, place: placeKey({ source: v.source, conn: v.conn, id: v.place }), kind: v.kind, version: v.affectsVersion } });
      return false;
    },
  });
  const save = useAction<unknown, { projectId: string; key: string; title: string; body: string; oldTitle: string; oldBody: string; study?: string }>("tickets.setText", {
    invalidate: [["agents"], ["worktrees"]],
    patch: (qc, v) => editedTicket(qc, projectId, { key: v.key }, (x) => ({ ...x, title: v.title })),
    success: t("Saved in {tracker}", { tracker }),
  });
  // Jira only, at the review step: some workflows refuse a ticket without its Affects version.
  const [version, setVersion] = useState(kept?.version ?? "");
  const versions = (useFixVersions(step === "draft" && place?.source === "jira" ? { source: place.source, conn: place.conn, key: place.id } : undefined).data ?? []).filter((v) => !v.archived);
  const busy = draft.isPending || start.isPending || create.isPending || save.isPending;
  // A request typed in the dialog, for a new ticket or an existing one.
  const asking = !branch && !study;
  const fromText = asking && !edit;
  const studying = asking && studyOn;
  const placeOk = !!edit || (!!place && (!place.kindRequired || !!kind));
  const same = !!base && title.trim() === base.title.trim() && body.trim() === base.body.trim();
  const close = () => !busy && closeNewTicket();
  // Something typed would be lost: Escape and a click outside leave it open, the close button still closes.
  const typed = step === "draft" || !!request.trim();

  const pickPlace = (k: string) => {
    setPicked(k);
    setLastPlace(k);
    setKind(null);
    setVersion("");
  };
  const write = () =>
    draft.mutate(
      { projectId, template: tpl?.id, branch, request, language: lang || undefined, ...(base && { title: base.title, description: base.body }) },
      {
        onSuccess: (d) => {
          setTitle(d.title);
          setBody(d.body);
          setView("write");
          setStep("draft");
        },
      },
    );
  // An existing ticket stays in its tracker: the study gets its key and the text it rewrites instead of a place.
  const to = edit ? base && { source: edit.source, key: edit.key, title: base.title, description: base.body } : place && { source: place.source, conn: place.conn, place: place.id, kind };
  const startStudy = () =>
    to &&
    start.mutate(
      { projectId, request, template: tpl?.id, projects: more, language: lang || undefined, ...to },
      {
        onSuccess: (s) => {
          closeNewTicket();
          toast(t("Ticket study started. The ticket shows under the agent's reply once written"), "ok");
          nav.go({ name: "worktrees", key: s.cwd });
        },
      },
    );
  const byHand = () => {
    if (!base) return;
    setTitle(base.title);
    setBody(base.body);
    setView("write");
    setStep("draft");
  };
  // The Tickets page shows it being created, then opens it. An edit stays open until saved: a refused one keeps the text.
  const submit = () => {
    if (edit && base) {
      // From a study, the Tickets page then opens the ticket it rewrote, as it does a created one.
      const saved = () => {
        closeNewTicket();
        if (!study) return;
        if (nav.projectId !== projectId) nav.setProject(projectId);
        nav.go({ name: "tickets", key: edit.key });
      };
      return save.mutate({ projectId, key: edit.key, title, body, oldTitle: base.title, oldBody: base.body, study: study?.id }, { onSuccess: saved });
    }
    if (!place) return;
    create.mutate({ projectId, source: place.source, conn: place.conn, place: place.id, kind, title, body, affectsVersion: version, branch, study: study?.id });
    closeNewTicket();
    if (nav.projectId !== projectId) nav.setProject(projectId);
    nav.go({ name: "tickets" });
  };

  const heading = edit ? t("Edit {key}", { key: edit.key }) : study ? t("Review ticket") : branch ? t("New ticket from branch") : t("New ticket");
  const sub = edit ? (
    study ? t("Rewritten by the ticket study. Edit it, then save it") : step === "draft" ? t("Check it before it goes to {tracker}", { tracker }) : t("Say what it should ask for. AI rewrites the title, the description and the acceptance criteria from what the ticket says now")
  ) : study ? (
    t("Written by the ticket study. Edit it, then create it")
  ) : branch ? (
    tx("AI writes it from the work on {branch}, and the branch gets it", { branch: <span className="mono">{branch}</span> })
  ) : step === "draft" ? (
    t("Check what AI wrote before it goes to the tracker")
  ) : (
    t("Say what it should ask for. AI writes the title, the description and the acceptance criteria")
  );

  if (!templateList || (edit && !base)) {
    return (
      <Modal title={heading} sub={sub} width={640} onClose={close}>
        {old.error ? <ErrorBox error={old.error} /> : <Loading />}
      </Modal>
    );
  }
  if (!edit && places.data && !list.length) {
    return (
      <Modal
        title={heading}
        width={520}
        onClose={close}
        footer={
          <button
            className="btn btn-md btn-primary"
            onClick={() => {
              closeNewTicket();
              nav.go({ name: "menu", section: "tools" });
            }}
          >
            {t("Connect a tracker")}
          </button>
        }
      >
        <p style={{ margin: 0, lineHeight: 1.55 }}>
          {project ? t("No tracker takes tickets for {project} yet.", { project: project.name }) : t("No tracker takes tickets for this project yet.")}{" "}
          {t("Connect Jira, Linear, Trello or Asana, or sign in to GitHub for the issues of a GitHub repository.")}
        </p>
        {!!places.data?.errors.length && <span className="hint">{places.data.errors.join(" · ")}</span>}
      </Modal>
    );
  }

  const kindLabel = place?.source === "jira" || place?.kinds[0]?.id.startsWith("type:") ? t("Issue type") : t("Label");
  // Each tracker is asked, some once per board or project: the rest of the form can be filled meanwhile.
  const destination = places.isLoading ? (
    <div className="field">
      <span className="flabel">{t("Goes to")}</span>
      <div className="select menu-select faint" aria-busy="true">
        <span className="ellipsis">{t("Asking your trackers…")}</span>
        <span className="spinner" />
      </div>
    </div>
  ) : places.error ? (
    <div className="field">
      <span className="flabel">{t("Goes to")}</span>
      <ErrorBox error={places.error} />
      <button className="btn btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => places.refetch()}>
        {t("Retry")}
      </button>
    </div>
  ) : (
    <div className="col" style={{ gap: 6 }}>
      <div style={{ display: "grid", gridTemplateColumns: versions.length ? "minmax(0, 2fr) repeat(2, minmax(0, 1fr))" : place?.kinds.length ? "minmax(0, 3fr) minmax(0, 2fr)" : "minmax(0, 1fr)", gap: 12 }}>
        <div className="field">
          <label htmlFor="nt-place">{t("Goes to")}</label>
          <MenuChoice id="nt-place" className="select menu-select" label={t("Goes to")} value={place ? placeKey(place) : ""} options={list.map((p) => ({ value: placeKey(p), label: p.name }))} onChange={pickPlace} />
        </div>
        {!!place?.kinds.length && (
          <div className="field">
            <label htmlFor="nt-kind">{kindLabel}</label>
            <MenuChoice
              id="nt-kind"
              className="select menu-select"
              label={kindLabel}
              value={kind}
              options={[...(place.kindRequired ? [] : [{ value: "", label: t("None") }]), ...place.kinds.map((k) => ({ value: k.id, label: k.name }))]}
              onChange={setKind}
            />
          </div>
        )}
        {!!versions.length && (
          <div className="field">
            <label htmlFor="nt-version">{t("Affects version")}</label>
            <MenuChoice
              id="nt-version"
              className="select menu-select"
              label={t("Affects version")}
              value={version}
              options={[{ value: "", label: t("version|None") }, ...versions.map((v) => ({ value: v.id, label: v.name }))]}
              onChange={setVersion}
            />
          </div>
        )}
      </div>
      {!!places.data?.errors.length && <span className="hint">{t("Left out: {errors}", { errors: places.data.errors.join(" · ") })}</span>}
    </div>
  );

  const footer =
    step === "form" ? (
      <>
        {edit && (
          <button className="btn btn-md" disabled={busy} onClick={byHand}>
            {t("Edit by hand")}
          </button>
        )}
        <button className="btn btn-primary btn-md" disabled={!placeOk || !tpl || (fromText && !request.trim()) || busy} onClick={studying ? startStudy : write}>
          {busy ? <span className="spinner" /> : <Icon name="sparkle" size={12} />}
          {studying ? (start.isPending ? t("Starting study…") : t("Start study")) : draft.isPending ? t("Writing ticket…") : t("Write ticket")}
        </button>
      </>
    ) : (
      <>
        {!study && (
          <button className="btn btn-md" disabled={busy} onClick={() => setStep("form")}>
            {t("Back")}
          </button>
        )}
        <button className="btn btn-primary btn-md" disabled={!placeOk || !title.trim() || (edit && same) || busy} onClick={submit}>
          {save.isPending && <span className="spinner" />}
          {edit ? t("Save in {tracker}", { tracker }) : t("Create ticket")}
        </button>
      </>
    );

  return (
    <Modal title={heading} sub={sub} width={640} onClose={close} onDismiss={typed ? () => {} : close} footer={footer}>
      {step === "form" ? (
        <>
          <div className="field">
            <span className="flabel" id="nt-type">{t("Template used to write the ticket")}</span>
            <Seg grid label={t("Template")} value={tpl?.id ?? ""} onChange={setTemplate} options={templates.map((t) => ({ value: t.id, label: t.name }))} />
          </div>
          {!edit && destination}
          {branch ? (
            <div className="field">
              <label htmlFor="nt-request">
                <span>{t("Notes for AI")}</span>
                <span className="faint" style={{ fontWeight: 400 }}>{t("optional")}</span>
              </label>
              <textarea id="nt-request" className="textarea" rows={3} autoFocus placeholder={t("What the commits don't say: who asked for it, the goal, a link…")} value={request} onChange={(e) => setRequest(e.target.value)} />
            </div>
          ) : (
            <>
              <div className="field">
                <label htmlFor="nt-request">
                  <span>{t("What should the ticket ask for?")}</span>
                  {edit && <span className="faint" style={{ fontWeight: 400 }}>{t("optional")}</span>}
                </label>
                <textarea id="nt-request" className="textarea" rows={5} autoFocus placeholder={t("Let people export the monthly report as CSV from the Reports screen…")} value={request} onChange={(e) => setRequest(e.target.value)} />
              </div>
              <label className="check">
                <input type="checkbox" checked={studyOn} onChange={() => setStudyOn(!studyOn)} />
                <span>{t("Study the code before writing")}</span>
              </label>
              {studying && (
                <div className="field">
                  <span className="flabel">{t("Projects to study")}</span>
                  <div className="col" style={{ gap: 2 }}>
                    <label className="check">
                      <input type="checkbox" checked disabled />
                      <span>
                        {project?.name} <span className="faint">{t("this project")}</span>
                      </span>
                    </label>
                    {others.map((o) => (
                      <label key={o.id} className="check">
                        <input type="checkbox" checked={more.includes(o.id)} onChange={() => setMore((m) => (m.includes(o.id) ? m.filter((x) => x !== o.id) : [...m, o.id]))} />
                        <span>{o.name}</span>
                      </label>
                    ))}
                  </div>
                  <span className="hint">
                    {t("An agent reads a throwaway checkout of each project's default branch, runs the app or its tests when that helps, and asks you what is unclear.")}{" "}
                    {edit ? t("You review the ticket before it is saved.") : t("You review the ticket before it is created.")} {t("The checkouts are deleted after.")}
                  </span>
                </div>
              )}
            </>
          )}
          <div className="field">
            <label htmlFor="nt-lang">{t("Write in")}</label>
            <MenuChoice
              id="nt-lang"
              className="select menu-select"
              label={t("Write in")}
              value={lang}
              options={edit ? [{ value: "", label: t("Its own language") }, ...LANGS] : orAsked(WRITE_LANGS, lang)}
              onChange={edit ? setEditLang : (ticket) => setGenLang({ ticket })}
            />
          </div>
        </>
      ) : (
        <>
          {!edit && destination}
          <div className="field">
            <label htmlFor="nt-title">{t("Title")}</label>
            <input id="nt-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
          </div>
          <div className="field">
            {/* The dialog's CSS stacks a field's first box as a column: this one stays a row, the tabs at its end. */}
            <div className="row" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <label htmlFor="nt-body">{t("Description")}</label>
              <Seg label={t("Description view")} value={view} onChange={setView} options={[{ value: "write", label: t("Write") }, { value: "preview", label: t("Preview") }]} />
            </div>
            {view === "write" ? (
              <textarea id="nt-body" className="textarea" rows={14} value={body} onChange={(e) => setBody(e.target.value)} />
            ) : (
              <div className="nt-preview">{body.trim() ? <Markdown text={body} /> : <span className="faint">{t("No description.")}</span>}</div>
            )}
            <span className="hint">
              {edit ? (same ? t("Same as in {tracker}.", { tracker }) : t("Markdown.")) : place?.source === "trello" ? t("Markdown. Each \"- [ ]\" line becomes a checklist item.") : t("Markdown. Each \"- [ ]\" line becomes an acceptance criterion.")}
              {edit && body.includes("[[") && " " + t("Keep each {picture} and {files} line: it stands for what {tracker} holds there.", { picture: "[[Picture]]", files: "[[Files]]", tracker })}
            </span>
          </div>
        </>
      )}
    </Modal>
  );
}

/** Under a ticket study's log: where its ticket goes, then the draft the agent ended its reply with, to review and create. */
export function TicketStudyCard({ session: s }: { session: AgentSession }) {
  const st = s.study;
  const cfg = useConfig().data;
  const places = useTicketPlaces(s.projectId, !st?.key).data?.places;
  const remove = useAction("agents.remove", { invalidate: [["agents"], ["worktrees"]], success: t("Discarded the ticket study") });
  const [discarding, setDiscarding] = useState(false);
  const draft = useMemo(() => {
    const last = blocks(s.lines).filter((b) => b.kind === "ai").at(-1);
    return last?.kind === "ai" ? ticketDraft(last.text) : null;
  }, [s.lines]);
  if (!st) return null;
  const running = s.status === "running" || s.status === "paused";
  const where = places?.find((p) => p.source === st.source && p.conn === st.conn && p.id === st.place)?.name;
  const names = st.checkouts.map((c) => cfg?.projects.find((p) => p.id === c.projectId)?.name ?? c.projectId).join(", ");
  return (
    <div className="ag-finish">
      {draft && !running ? (
        <div className="col" style={{ gap: 4 }}>
          <span className="muted" style={{ fontSize: 12 }}>{st.key ? t("New version of {key} ready", { key: st.key }) : where ? t("Ticket ready for {place}", { place: where }) : t("Ticket ready")}</span>
          <strong style={{ fontWeight: 600, lineHeight: 1.4 }}>{draft.title}</strong>
        </div>
      ) : (
        <p className="muted" style={{ margin: 0, lineHeight: 1.55 }}>
          {running ? t("The agent is studying {projects}.", { projects: names }) : t("The last reply holds no ticket yet: answer the agent, or ask it to write the ticket.")}{" "}
          {where ? t("The ticket shows here once written, for {place}.", { place: where }) : t("The ticket shows here once written.")}
        </p>
      )}
      <div className="ag-finish-foot">
        <button className="btn btn-md btn-danger" disabled={remove.isPending} onClick={() => setDiscarding(true)}>
          {t("Discard study")}
        </button>
        <button
          className="btn btn-md btn-primary"
          disabled={!draft || running}
          onClick={() => draft && openNewTicket({ projectId: s.projectId, study: { id: s.id, to: st, ...draft }, ...(st.key && { edit: { key: st.key, source: st.source } }) })}
        >
          {st.key ? t("Review and save…") : t("Review and create…")}
        </button>
      </div>
      {discarding && (
        <Confirm title={t("Discard ticket study")} sub={names} action={t("Discard study")} busy={remove.isPending} onBack={() => setDiscarding(false)} onConfirm={() => remove.mutate({ id: s.id }, { onSuccess: () => setDiscarding(false) })}>
          {t("The agent stops, and its session and its checkouts of {projects} are deleted.", { projects: names })}
        </Confirm>
      )}
    </div>
  );
}
