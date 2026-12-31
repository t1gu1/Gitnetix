import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useAction, useConfig, useProjectPrefs } from "../api/hooks";
import { command, currentRelay, currentRemote, isLocal, isTauri, saveRemote } from "../api/transport";
import type { Config, DialogPrefs, Project, UserProfile } from "../api/types";
import { BranchTypesPage } from "../components/BranchTypes";
import { Icon } from "../components/Icon";
import { PageToolsSlot, SheetBox, SheetChoice, SheetLabel, SheetLink, SheetSwitch } from "../components/Sheet";
import { CheckAndUpdate, devVersion, updateComputer, useComputerNewer } from "../components/UpdatePrompt";
import { Avatar } from "../components/Avatar";
import { DeleteProfile, ProfileDialog, useProfiles } from "../components/Profiles";
import { useTermDefault } from "../components/Shell";
import { Busy, Confirm, Modal, orAsked, RELEASE_LANGS, WRITE_LANGS } from "../components/ui";
import { pick, t, tn, UI_LANGS, useLang } from "../i18n";
import { composing, DEFAULTS, SHORTCUTS, useKeys } from "../lib/keys";
import { animates, useAnimations } from "../lib/motion";
import { useNav } from "../lib/nav";
import { THEMES } from "../lib/themes";
import { useMapName } from "../lib/stored";
import { useNotify } from "../lib/useNews";
import { toast } from "../lib/toast";
import { trackScreen } from "../lib/usage";
import { AccountPage, AuditPage, EnterprisePage, PhoneCard, useAccount } from "./Account";
import { forgetComputer } from "./Pair";
import { AISetupPanes } from "./AISetup";
import { HooksPage } from "./Hooks";
import { LogsPane } from "./Logs";
import { Companion, GitProviders, Integrations } from "./Connections";
import { Animations, Appearance, DictationSection, Keys, Notifications, settingGroups, ShortcutsSection } from "./Settings";
import { TemplatesPanes } from "./Templates";
import { UsageStats } from "./UsageStats";
import { ProjectFilesPage, WorktreesSection } from "./WorktreePaths";

/** Titles of the pages opened in place inside the panel, by id: the settingGroups() sections, the project's pages and the logs. */
const titles = (): Record<string, string> => Object.fromEntries([...settingGroups().flatMap(([, items]) => items.map(([id, label]) => [id, label])), ["logs", t("Logs")], ["branchTypes", t("Branch types")], ["projectFiles", t("Worktree files")], ["hooks", t("Hooks")], ["account", t("Gitnetix account")], ["accountLog", t("Security log")], ["usage", t("Usage stats")]]);

export function Menu({ onUnpair }: { onUnpair: () => void }) {
  const nav = useNav();
  const cfg = useConfig().data;
  const project = cfg?.projects.find((p) => p.id === nav.projectId);
  const [closing, setClosing] = useState(false);
  const computerNewer = useComputerNewer();
  // Pages opened in place inside the panel, newest last; empty shows the menu itself. Back pops one.
  const [views, setViews] = useState<string[]>(() => (nav.menuSection ? [nav.menuSection] : []));
  const view = views[views.length - 1];
  // Usage statistics: the page without what follows its colon (an enterprise's id, a template's).
  useEffect(() => trackScreen(view ? `settings/${view.split(":")[0]}` : "settings"), [view]);
  // A page under a page ("ai:claude", "templates:<id>") names itself when opened: its provider, its template.
  const [named, setNamed] = useState<Record<string, string>>({});
  // Opening the page already shown only renames it (a template renamed in its editor).
  const open = (id: string, title?: string) => {
    if (title) setNamed((n) => ({ ...n, [id]: title }));
    setViews((vs) => (vs[vs.length - 1] === id ? vs : [...vs, id]));
  };
  const closeBtn = useRef<HTMLButtonElement>(null);
  // The header spot a page fills with its own actions.
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  // The app's own version; a plain browser has no app to ask. A dev build shows the release tag it builds on.
  const [version, setVersion] = useState<string | null>(devVersion ?? null);
  useEffect(() => {
    if (!isTauri || devVersion) return;
    import("@tauri-apps/api/app").then(({ getVersion }) => getVersion()).then(setVersion, () => {});
  }, []);
  // Slide out before unmounting; skip the animation when it is off or the user prefers reduced motion.
  const close = useCallback(() => {
    if (!animates("menu")) nav.closeMenu();
    else setClosing(true);
  }, [nav.closeMenu]);
  // Opened on a page by a link: Back from it returns to where the link was, as it did from the page it replaced.
  const back = () => (views.length === 1 && nav.menuSection ? close() : setViews((vs) => vs.slice(0, -1)));

  useEffect(() => {
    closeBtn.current?.focus();
  }, [view]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A dialog over the menu (a confirmation) or an open value menu takes this Escape for itself.
      if (e.key === "Escape" && !document.querySelector(".modal, .ctx-menu")) (view ? back() : close());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, view]);

  return (
    <div className={`menu-overlay${closing ? " closing" : ""}`}>
      <div
        className="menu-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t("Settings")}
        onAnimationEnd={(e) => {
          if (closing && e.target === e.currentTarget) nav.closeMenu();
        }}
      >
        <header className="hdr">
          {!view ? (
            <button ref={closeBtn} className="hdr-icon" aria-label={t("Close menu")} onClick={close}>
              <Icon name="close" size={16} />
            </button>
          ) : (
            <button ref={closeBtn} className="hdr-icon" aria-label={t("Back")} onClick={back}>
              <Icon name="back" size={16} />
            </button>
          )}
          <div className="hdr-title">
            {view ? <strong>{titles()[view] ?? named[view]}</strong> : <h1 className="hdr-settings">{t("Settings")}</h1>}
            {!view && version && (
              <span className="mono faint hdr-version">
                v{version}
                {devVersion && " dev"}
              </span>
            )}
          </div>
          {view && <div className="hdr-tools" ref={setTools} />}
          {!view && (
            <div className="hdr-tools">
              {isLocal ? (
                <CheckAndUpdate />
              ) : (
                <button type="button" className="btn btn-ghost btn-sm" data-tip={computerNewer ? t("Gitnetix {version} is available. Updates Gitnetix on the computer this page is connected to. It restarts by itself.", { version: computerNewer }) : t("Updates Gitnetix on the computer this page is connected to. It restarts by itself.")} onClick={updateComputer}>
                  {computerNewer && <span className="update-dot" aria-hidden />}
                  {t("Update computer")}
                </button>
              )}
            </div>
          )}
        </header>
        <div className="menu-wrap">
          {view ? (
            // A page opened from the sheet sits on the same ground, in the same width, as the sheet.
            <main className="menu menu-home" key={view}>
              <div className="menu-sheet">
                <PageToolsSlot.Provider value={tools}>
                  <SettingsPage id={view} cfg={cfg} project={project} open={open} back={back} />
                </PageToolsSlot.Provider>
              </div>
            </main>
          ) : (
            <nav aria-label={t("Main menu")} className="menu menu-home">
              <div className="menu-sheet">
                <div className="menu-duo">
                  {cfg && <ProfileCard cfg={cfg} />}
                  <PhoneSlot open={open} onUnpair={onUnpair} />
                </div>
                <div className={`sheet${project ? "" : " solo"}`}>
                  {project && <ProjectSettings key={project.id} project={project} open={open} />}
                  <AppSettings cfg={cfg} open={open} />
                  <div className="sheet-foot">
                    {project && <RemoveProject key={project.id} project={project} />}
                    <button className="btn btn-sm btn-ghost sheet-logs" onClick={() => open("logs")}>
                      <Icon name="file" size={12} />
                      {t("Logs")}
                    </button>
                  </div>
                </div>
              </div>
            </nav>
          )}
        </div>
      </div>
      <div className="menu-scrim" onClick={close} aria-hidden="true" />
    </div>
  );
}

/** A page of the panel, opened from a row of the sheet; `open` opens a page under it, like a provider of AI setup or a template. */
function SettingsPage({ id, cfg, project, open, back }: { id: string; cfg?: Config; project?: Project; open: (id: string, title?: string) => void; back: () => void }) {
  const [page, sub] = id.split(/:(.*)/);
  if (page === "ai") return <AISetupPanes sub={sub} open={open} />;
  if (page === "account") return <AccountPage open={open} />;
  if (page === "enterprise") return <EnterprisePage key={sub} id={sub} project={project} back={back} open={open} />;
  if (page === "accountLog") return <AuditPage />;
  if (page === "enterpriseLog") return <AuditPage key={sub} enterpriseId={sub} />;
  if (page === "templates") return <TemplatesPanes sub={sub} open={open} back={back} />;
  if (page === "logs") return <LogsPane />;
  if (page === "usage") return <UsageStats />;
  if (page === "appearance") return <Appearance />;
  if (page === "animations") return <Animations />;
  if (page === "notifications") return <Notifications />;
  if (page === "dictation") return <DictationSection open={open} />;
  if (page === "shortcuts") return <ShortcutsSection />;
  if (page === "branchTypes") return project ? <BranchTypesPage key={project.id} project={project} /> : null;
  if (page === "projectFiles") return project ? <ProjectFilesPage key={project.id} project={project} open={open} /> : null;
  if (page === "hooks") return project ? <HooksPage key={project.id} project={project} open={open} /> : null;
  if (!cfg) return null;
  if (page === "worktrees") return <WorktreesSection cfg={cfg} open={open} />;
  if (page === "git") return <GitProviders cfg={cfg} />;
  if (page === "tools") return <Integrations cfg={cfg} open={open} />;
  if (page === "companion") return <Companion cfg={cfg} />;
  return null;
}

/** The active profile, first of the settings, which are all its own: its actions beside its name, the other profiles to switch to, and new ones. */
function ProfileCard({ cfg }: { cfg: Config }) {
  const { list, active, switchTo } = useProfiles();
  const [dialog, setDialog] = useState<{ profile?: UserProfile; from?: string } | null>(null);
  const [deleting, setDeleting] = useState<UserProfile | null>(null);
  if (!active) return null;
  const i = cfg.integrations;
  const me = cfg.profiles[0];
  const who = [me?.name, me?.email && `<${me.email}>`].filter(Boolean).join(" ");
  const facts = [tn(cfg.projects.length, "{n} project", "{n} projects"), i.githubConnected && "GitHub", i.azureConnected && "Azure DevOps", i.gitlab.connected && "GitLab", i.bitbucket.connected && "Bitbucket", i.gitea.connected && "Gitea", i.jira.length && "Jira", i.trello.length && "Trello", i.asana.length && "Asana", i.linear.length && "Linear"];
  const others = list.filter((p) => p.id !== active.id);
  return (
    <>
      <section className="profile-card" aria-labelledby="menu-profile-name">
        <Avatar profile={active} size={64} />
        <div className="profile-card-id">
          <div className="profile-card-name">
            <h2 id="menu-profile-name" className="ellipsis">{active.name}</h2>
            <div className="profile-card-actions">
              <button className="btn btn-sm" onClick={() => setDialog({ profile: active })}>
                <Icon name="edit" size={12} />
                {t("Edit")}
              </button>
              <button className="btn btn-sm" onClick={() => setDialog({ from: active.id })}>
                <Icon name="copy" size={12} />
                {t("Duplicate")}
              </button>
              <button className="btn btn-sm btn-ghost btn-danger" disabled={!others.length} title={others.length ? undefined : t("The only profile stays")} onClick={() => setDeleting(active)}>
                <Icon name="trash" size={12} />
                {t("Delete")}
              </button>
            </div>
          </div>
          <span className="hint ellipsis" title={who || undefined}>
            {who ? (me?.sign ? t("Commits as {who}, signed", { who }) : t("Commits as {who}", { who })) : t("Commits with your Git config's name and email")}
          </span>
          <span className="hint">{facts.filter(Boolean).join(" · ")}</span>
        </div>
        <p className="hint profile-card-note">{t("The Git identity, projects, connections, AI setup and every setting below belong to this profile. Each profile keeps its own.")}</p>
        <div className="profile-others">
          {others.map((p) => (
            <div key={p.id} className="profile-chip">
              <button className="profile-chip-open" data-tip={t("Switch to {profile}", { profile: p.name })} onClick={() => void switchTo(p, true)}>
                <Avatar profile={p} size={22} />
                <span className="ellipsis">{p.name}</span>
              </button>
              <button className="act" aria-label={t("Delete {profile}", { profile: p.name })} data-tip={t("Delete {profile}", { profile: p.name })} onClick={() => setDeleting(p)}>
                <Icon name="trash" size={12} />
              </button>
            </div>
          ))}
          <button className="profile-chip profile-chip-new" onClick={() => setDialog({})}>
            <Icon name="plus" size={12} />
            {t("New profile")}
          </button>
        </div>
      </section>
      {dialog && <ProfileDialog {...dialog} menu onClose={() => setDialog(null)} />}
      {deleting && <DeleteProfile profile={deleting} onClose={() => setDeleting(null)} />}
    </>
  );
}

/** The phone page's notifications, for while the page is closed: an agent's question, its turn over, a failed run. */
function PhoneNotifications() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["phonePush"], queryFn: () => command<{ supported: boolean; on: boolean }>("relay_push_state") });
  const [busy, setBusy] = useState(false);
  if (!q.data) return null;
  if (!q.data.supported) return <span className="hint">{t("For notifications on an iPhone, add this page to the Home Screen and open it from there.")}</span>;
  const flip = async () => {
    setBusy(true);
    try {
      qc.setQueryData(["phonePush"], await command("relay_push", { on: !q.data.on }));
    } catch (e) {
      toast((e as { message?: string }).message ?? String(e), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <label className="row" style={{ gap: 8 }} data-tip={t("When an agent asks you something, waits for your review or fails while this page is closed")}>
      <span>{t("Notifications")}</span>
      <input type="checkbox" role="switch" className="switch" aria-label={t("Notifications")} checked={q.data.on} disabled={busy} onChange={flip} />
    </label>
  );
}

type PushState = { supported: boolean; on: boolean; ask: boolean };

/** At launch on the phone page, notifications from the computer in use start on: by themselves when the browser already
 * allows them, otherwise after a tap here, since iOS and Firefox show their permission prompt only on one. Asked once
 * per computer: Not now turns them off for it, and {@link PhoneNotifications} turns them back on. */
export function PushAsk() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["phonePush"], queryFn: () => command<PushState>("relay_push_state"), enabled: !isTauri && currentRelay() !== null });
  const [shown, setShown] = useState(true);
  const [busy, setBusy] = useState(false);
  const ask = !!q.data?.ask;
  const allowed = ask && Notification.permission === "granted";
  const set = (on: boolean) => command<PushState>("relay_push", { on }).then((s) => void qc.setQueryData(["phonePush"], s));
  // A computer offline now leaves `ask` on, so the next launch tries again.
  useEffect(() => void (allowed && set(true).catch(() => {})), [allowed]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ask || allowed || !shown) return null;
  const relay = currentRelay();
  const answer = (on: boolean) => {
    setBusy(true);
    set(on)
      .catch((e) => toast((e as { message?: string }).message ?? String(e), "error"))
      .finally(() => setShown(false));
  };
  return (
    <Modal
      title={t("Turn on notifications")}
      sub={relay ? t("From {computer}", { computer: relay }) : t("From your computer")}
      hint={t("Change it later with Notifications in the menu.")}
      onClose={() => !busy && answer(false)}
      width={420}
      footer={
        <>
          <button className="btn btn-md" disabled={busy} onClick={() => answer(false)}>{t("Not now")}</button>
          <button className="btn btn-md btn-primary" autoFocus disabled={busy} onClick={() => answer(true)}>
            {busy && <span className="spinner" />}
            {t("Turn on")}
          </button>
        </>
      }
    >
      <p style={{ margin: 0, lineHeight: 1.55 }}>{t("Get a notification when an agent asks you something, waits for your review or fails while this page is closed.")}</p>
    </Modal>
  );
}

/** Gitnetix on a phone beside the profile: Pro's pairing QR code on the computer, the desktop it is paired with on the phone, then that QR code. */
function PhoneSlot({ open, onUnpair }: { open: (id: string) => void; onUnpair: () => void }) {
  if (isLocal) return <PhoneCard open={open} />;
  const relay = currentRelay();
  return (
    <>
      <div className="phone-card">
        <span className="phone-icon">
          <Icon name="phone" size={18} />
        </span>
        <div className="col" style={{ gap: 4, minWidth: 0 }}>
          <strong className="phone-title">{relay ? t("Connected to {computer}", { computer: relay }) : t("Connected to your desktop")}</strong>
          <span className={relay !== null ? "hint ellipsis" : "mono hint ellipsis"}>{relay !== null ? t("From anywhere, through the Gitnetix relay") : currentRemote()?.url}</span>
        </div>
        <div className="phone-foot">
          {relay !== null && !isTauri && <PhoneNotifications />}
          <button
            className="btn btn-sm btn-ghost btn-danger"
            onClick={() => {
              // The next computer paired here takes its place.
              if (relay !== null) return forgetComputer();
              saveRemote(null);
              onUnpair();
            }}
          >
            {t("Disconnect from this desktop")}
          </button>
        </div>
      </div>
      <PhoneCard open={open} />
    </>
  );
}


/** Everything set for the open project, in two columns: what the AI writes in, what the dialogs start with, worktree files. */
function ProjectSettings({ project: p, open }: { project: Project; open: (id: string) => void }) {
  const prefs = useProjectPrefs(p.id);
  const { genLang, merge, dialogs: d } = prefs;
  const lang = (k: "commit" | "pr" | "ticket" | "release", label: string, tip?: string) => (
    <SheetChoice label={label} tip={tip} value={genLang[k] ?? ""} options={orAsked(k === "release" ? RELEASE_LANGS : WRITE_LANGS, genLang[k])} onChange={(v) => prefs.setGenLang({ [k]: v })} />
  );
  const mergeSwitch = (k: "squash" | "deleteBranch" | "push" | "resolveConflicts", label: string, tip: string, restates?: boolean) => <SheetSwitch label={label} tip={tip} restates={restates} on={merge[k]} flip={() => prefs.setMerge({ [k]: !merge[k] })} />;
  const dialogSwitch = (k: Exclude<keyof DialogPrefs, "finish">, label: string, tip: string, restates?: boolean) => <SheetSwitch label={label} tip={tip} restates={restates} on={d[k]} flip={() => prefs.setDialogs({ [k]: !d[k] })} />;
  const types = prefs.branchTypes.list.map((t) => t.id);
  const paths = (l: string[]) => (l.length > 2 ? `${l.slice(0, 2).join(" ")} +${l.length - 2}` : l.join(" ") || t("None"));
  const hooked = Object.values(prefs.hooks).filter((h) => !h.off && h.commands.length).length;
  const all = useConfig().data?.projects ?? [];
  const setLinked = useAction("projects.setLinked", { invalidate: [["config"]] });
  const linked = p.linked ?? [];
  // A closed project stays listed while linked, so it can be unlinked.
  const linkable = all.filter((o) => o.id !== p.id && (!o.hidden || linked.includes(o.id)));
  const flipLink = (id: string) => setLinked.mutate({ projectId: p.id, linked: linked.includes(id) ? linked.filter((x) => x !== id) : [...linked, id] });
  return (
    <SheetBox className="sheet-project" title={p.name} sub={t("this project")} path={p.path}>
      <div className="sheet-cols">
        <div className="sheet-col">
          <SheetLabel tip={t("The language the AI writes in for this project. Spoken follows your last voice dictation. Template base writes release notes in each language the template asks for. Templates stay the same.")}>{t("AI writes in")}</SheetLabel>
          {lang("commit", t("Commits"), t("Commit summary & message"))}
          {lang("pr", t("Pull requests"), t("PR title & description"))}
          {lang("ticket", t("Tickets"))}
          {lang("release", t("Release notes"))}
          <SheetLabel tip={t("What the merge dialog starts with. Changing them there changes them here too.")}>{t("section|Merging")}</SheetLabel>
          <SheetChoice
            label={t("How to merge")}
            value={merge.rebase ? "rebase" : "merge"}
            onChange={(v) => prefs.setMerge({ rebase: v === "rebase" })}
            options={[{ value: "merge", label: t("Merge commit") }, { value: "rebase", label: t("Rebase & fast-forward") }]}
          />
          {mergeSwitch("squash", t("Squash first"), t("Squash the branch into one renamed commit first"))}
          {merge.squash && (
            <SheetChoice
              sub
              mono
              label={t("Squashed summary")}
              tip={t("Squashed commit summary")}
              restates
              value={merge.squashMessage}
              onChange={(v) => prefs.setMerge({ squashMessage: v as typeof merge.squashMessage })}
              options={[{ value: "branch", label: t("{squash} branch name", { squash: "squash |" }) }, { value: "ai", label: t("AI writes it") }]}
            />
          )}
          {mergeSwitch("deleteBranch", t("Delete the branch"), t("Delete the branch after merging"), true)}
          {mergeSwitch("push", t("Push the target branch"), t("Push the target branch to origin after merging"))}
          {mergeSwitch("resolveConflicts", t("Resolve conflicts with AI"), t("Resolve conflicts with AI and carry on (merge, rebase, cherry-pick, revert, stash)"))}
          <SheetLabel tip={t("Also in the menu next to the Commit button.")}>{t("section|Committing")}</SheetLabel>
          <SheetSwitch label={t("Push after each commit")} tip={t("Push the branch after each commit")} restates on={prefs.commit.autoPush} flip={() => prefs.setCommit({ autoPush: !prefs.commit.autoPush })} />
          <SheetLabel tip={t("Pictures load from the sites that host them, which see your IP address. HTML keeps to the tags GitHub allows, with no scripts or styles. Tickets from other trackers than GitHub show pictures only. Markdown files like README.md always show their HTML; their pictures wait for this setting too.")}>
            {t("Pictures & HTML")}
          </SheetLabel>
          {dialogSwitch("prMedia", t("In PRs, tickets and Markdown"), t("Show pictures and HTML in pull requests, tickets and Markdown files"), true)}
        </div>
        <div className="sheet-col">
          <SheetLabel tip={t("What their dialogs start with. The new branch dialog remembers where you worked and whether an agent started; the others apply a change to that time only.")}>{t("New branches & worktrees")}</SheetLabel>
          {dialogSwitch("newWorktree", t("Own worktree"), t("Give a new branch its own worktree instead of switching to it"))}
          {dialogSwitch("newAgent", t("Start an agent"), t("Start an AI agent on a new branch right away (always in a worktree)"))}
          <SheetChoice label={t("Finishing a session")} tip={t("Finishing a worktree session")} restates value={d.finish} onChange={(finish) => prefs.setDialogs({ finish: finish as DialogPrefs["finish"] })} options={[{ value: "continue", label: t("Continue on branch") }, { value: "merge", label: t("Merge it") }]} />
          {dialogSwitch("finishSwitch", t("Then switch to it"), t("Switch to where the worktree's code lands once it is closed"))}
          <SheetLabel>{t("Branch types")}</SheetLabel>
          <SheetLink label={t("Type buttons")} tip={t("What the new branch dialog's Type buttons offer, in this order")} value={types.length > 3 ? `${types.slice(0, 3).join(" ")} +${types.length - 3}` : types.join(" ")} mono onClick={() => open("branchTypes")} />
          <SheetLabel tip={t("Git leaves ignored files out of a new worktree. These are copied, or linked, from the main checkout into it.")}>{t("Worktree files")}</SheetLabel>
          <SheetLink label={t("worktree files|Copied")} tip={t("Copied from the main checkout into each new worktree")} value={paths(prefs.worktreeFiles)} mono={!!prefs.worktreeFiles.length} none={!prefs.worktreeFiles.length} onClick={() => open("projectFiles")} />
          <SheetLink label={t("worktree files|Linked")} tip={t("Linked to the main checkout's own, not copied")} value={paths(prefs.worktreeLinks)} mono={!!prefs.worktreeLinks.length} none={!prefs.worktreeLinks.length} onClick={() => open("projectFiles")} />
          <SheetLabel>{t("Releases & deleting")}</SheetLabel>
          {dialogSwitch("shipChangelog", t("Changelog before tagging"), t("Let AI add the branch's changes to the changelog before creating a version tag"))}
          {dialogSwitch("deleteOrigin", t("Delete on origin too"), t("Also delete a deleted branch on origin"), true)}
          {dialogSwitch("cleanupOrigin", t("Clean up on origin too"), t("Also delete cleaned-up behind branches on origin"))}
          <SheetLabel tip={t("Terminal commands this project runs when Gitnetix creates, switches, merges or deletes a branch, creates or removes a worktree, or creates or tags a release.")}>{t("Hooks")}</SheetLabel>
          <SheetLink label={t("Commands")} tip={t("Terminal commands run at each moment")} value={hooked ? tn(hooked, "{n} moment", "{n} moments") : t("None")} none={!hooked} onClick={() => open("hooks")} />
          <SheetLabel tip={t("Projects that often change together with this one, like its front end or back end. An agent started in either knows the other exists, where it is and what its line under the switch says, like a skill's description, and reads its code only when the work needs it. It never edits it. A link works both ways.")}>{t("Linked projects")}</SheetLabel>
          {linkable.length ? (
            linkable.map((o) => (
              <Fragment key={o.id}>
                <SheetSwitch label={o.name} tip={t("Link {other} to {project}", { other: o.name, project: p.name })} on={linked.includes(o.id)} disabled={setLinked.isPending} flip={() => flipLink(o.id)} />
                {linked.includes(o.id) && <LinkDescription project={o} />}
              </Fragment>
            ))
          ) : (
            <span className="hint">{t("Add another project to link it.")}</span>
          )}
        </div>
      </div>
    </SheetBox>
  );
}

/** What a linked project holds, in one line, for the agents of the projects linked to it: saved when the field is left,
 *  or written by AI from the project's files with the button in its right edge. */
function LinkDescription({ project: o }: { project: Project }) {
  const save = useAction("projects.setDescription", { invalidate: [["config"]] });
  const describe = useAction<{ text: string }>("projects.describe");
  const [text, setText] = useState(o.description ?? "");
  const keep = (raw: string) => {
    const line = raw.replace(/\s+/g, " ").trim();
    setText(line);
    if (line !== (o.description ?? "")) save.mutate({ projectId: o.id, description: line });
  };
  return (
    <div className="sheet-row sub field-ai">
      <input
        className="input"
        style={{ marginLeft: 14 }}
        data-no-mic
        aria-label={t("What {project} holds", { project: o.name })}
        placeholder={t("What it holds: Back end, Elysia API and MongoDB…")}
        value={text}
        disabled={describe.isPending}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => keep(text)}
        onKeyDown={(e) => e.key === "Enter" && !composing(e) && e.currentTarget.blur()}
      />
      <button
        type="button"
        aria-label={t("Write what {project} holds with AI", { project: o.name })}
        title={t("Write it with AI from the project's files")}
        disabled={describe.isPending}
        onClick={() => describe.mutate({ projectId: o.id }, { onSuccess: (r) => keep(r.text) })}
      >
        <Busy on={describe.isPending}><Icon name="sparkle" size={12} className="c-acc" /></Busy>
      </button>
    </div>
  );
}

/** Forget the open project, after a confirmation; the repository stays on disk. */
function RemoveProject({ project: p }: { project: Project }) {
  const nav = useNav();
  const remove = useAction("projects.remove", { invalidate: [["config"], ["projects"]] });
  const [removing, setRemoving] = useState(false);
  return (
    <>
      <button className="btn btn-sm btn-ghost btn-danger" onClick={() => setRemoving(true)}>
        <Icon name="trash" size={12} />
        {t("Remove {project} from Gitnetix", { project: p.name })}
      </button>
      <span className="hint">{t("The repository and its files stay on disk.")}</span>
      {removing && (
        <Confirm
          title={t("Remove project")}
          sub={p.name}
          action={t("Remove project")}
          busy={remove.isPending}
          onBack={() => setRemoving(false)}
          onConfirm={() =>
            remove.mutate(
              { projectId: p.id },
              {
                onSuccess: () => {
                  nav.setProject(undefined);
                  nav.go({ name: "home" });
                },
              },
            )
          }
        >
          {t("Gitnetix forgets its releases, tracked branches and settings. The repository and its files stay on disk, and it can be added again.")}
        </Confirm>
      )}
    </>
  );
}

/** Every app setting, in a box for the app and one for AI and connections: a value picked in place, or a row opening its page. */
function AppSettings({ cfg, open }: { cfg?: Config; open: (id: string) => void }) {
  const lang = useLang();
  const nav = useNav();
  const setUi = useAction("ui.set", { invalidate: [["config"]] });
  const keys = useKeys();
  const changedKeys = SHORTCUTS.filter((s) => keys[s.id] !== DEFAULTS[s.id]).length;
  const { off } = useAnimations();
  const notifyOff = Object.values(useNotify()[0]).filter((v) => !v).length;
  const [mapName, setMapName] = useMapName();
  const [term, setTerm] = useTermDefault();
  const i = cfg?.integrations;
  const s = cfg?.server;
  const files = cfg ? [cfg.worktreeFiles.length && tn(cfg.worktreeFiles.length, "{n} copied", "{n} copied"), cfg.worktreeLinks.length && tn(cfg.worktreeLinks.length, "{n} linked", "{n} linked")].filter(Boolean).join(", ") : "";
  const git = i ? [i.githubConnected && "GitHub", i.azureConnected && "Azure DevOps", i.gitlab.connected && "GitLab", i.bitbucket.connected && "Bitbucket", i.gitea.connected && "Gitea"].filter(Boolean).join(", ") : "";
  const trackers = i ? [i.jira.length && "Jira", i.trello.length && "Trello", i.asana.length && "Asana", i.linear.length && "Linear"].filter(Boolean).join(", ") : "";
  const companion = !isLocal ? t("Set on the computer") : s ? (s.enabled ? t("On, this computer") : t("Off")) : "";
  const account = useAccount().data;
  return (
    <div className="sheet-stack">
      <SheetBox title={t("App")} sub={t("every project")}>
        <div className="sheet-col">
          <SheetLabel>{t("Look & feel")}</SheetLabel>
          <SheetChoice label={t("Language")} value={lang === "pseudo" ? lang : (cfg?.ui.language ?? "en")} options={UI_LANGS} onChange={(v) => pick(v, (language) => setUi.mutate({ language }))} />
          <SheetLink label={t("Theme")} value={THEMES.find((th) => th.id === nav.themePref)?.name ?? t("theme|System")} onClick={() => open("appearance")} />
          <SheetSwitch label={t("Project name on the map")} tip={t("Shows the project's name in the background of the branch map")} on={mapName} flip={() => setMapName(!mapName)} />
          <SheetLink label={t("Animations")} value={off.length ? tn(off.length, "{n} off", "{n} off") : t("All on")} onClick={() => open("animations")} />
          <SheetLink label={t("Notifications")} tip={t("Red dots, system notifications and update prompts")} value={notifyOff ? tn(notifyOff, "{n} off", "{n} off") : t("All on")} onClick={() => open("notifications")} />
          <SheetLabel>{t("Work")}</SheetLabel>
          <SheetChoice label={t("Terminal opens on")} tip={t("What a branch's terminal opens on until a tab is picked there")} value={term} options={[{ value: "agent", label: t("Agent") }, { value: "shell", label: t("Shell") }]} onChange={(v) => setTerm(v as typeof term)} />
          <SheetLink label={t("Worktree files")} tip={t("Copied or linked into new worktrees, for every project")} value={files || t("None")} none={!files} onClick={() => open("worktrees")} />
          <SheetLink label={t("Voice dictation")} value={<Keys keys={keys.dictation} />} onClick={() => open("dictation")} />
          <SheetLink label={t("Shortcuts")} value={changedKeys ? tn(changedKeys, "{n} changed", "{n} changed") : t("Defaults")} onClick={() => open("shortcuts")} />
          <SheetLabel>{t("Privacy")}</SheetLabel>
          <SheetSwitch
            label={t("Usage statistics")}
            tip={t("Sends the screens, dialogs and buttons you use, and the errors you meet, to the Gitnetix server, with a random ID, your OS and the Gitnetix version: never a name, a branch, a file or code. Off, Gitnetix only says when it starts")}
            on={cfg?.ui.usageStats ?? true}
            flip={() => setUi.mutate({ usageStats: !(cfg?.ui.usageStats ?? true) })}
          />
          {account?.creator && <SheetLink label={t("Usage stats")} tip={t("Who uses Gitnetix, and how: for the app's creator only")} value={t("Creator")} onClick={() => open("usage")} />}
        </div>
      </SheetBox>
      <SheetBox title={t("AI & connections")}>
        <div className="sheet-col">
          <SheetLink label={t("Gitnetix account")} tip={t("Sync, encrypted backups, teams, and your phone from anywhere")} value={account?.signedIn ? `@${account.user?.login}` : t("Not signed in")} none={!account?.signedIn} onClick={() => open("account")} />
          <SheetLink label={t("AI setup")} tip={t("Providers, models and task routing")} restates value={t("Providers & models")} onClick={() => open("ai")} />
          <SheetLink label={t("Templates")} tip={t("Prompts for commits, PRs and release notes")} value={t("Prompts")} onClick={() => open("templates")} />
          <SheetLink label={t("Git providers")} value={git || t("None")} none={!git} onClick={() => open("git")} />
          <SheetLink label={t("Ticket trackers")} tip="Jira, Trello, Asana, Linear" value={trackers || t("None")} none={!trackers} onClick={() => open("tools")} />
          <SheetLink label={t("Companion & MCP")} value={companion} none={isLocal && s?.enabled === false} onClick={() => open("companion")} />
        </div>
      </SheetBox>
    </div>
  );
}
