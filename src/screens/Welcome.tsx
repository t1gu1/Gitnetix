import { type Ref, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { useAction, useConfig, useProjects, withV } from "../api/hooks";
import { isLocal, onPathDrop, pickFolders, rpc, RpcError } from "../api/transport";
import type { FoundRepo, GitHubRepo, Project, RecentProject } from "../api/types";
import { Icon } from "../components/Icon";
import { dataUrl } from "../components/ImageDiff";
import { Logo } from "../components/Logo";
import { ProfileButton } from "../components/Profiles";
import { tilde } from "../components/Sheet";
import { Busy, EnterHint, ErrorBox, initials, Modal, Seg } from "../components/ui";
import { list as listOf, t, tn, tx } from "../i18n";
import { ago } from "../lib/format";
import { useNav } from "../lib/nav";
import { repoFolder, shortRemote } from "../lib/remote";
import { useStored } from "../lib/stored";
import { composing } from "../lib/keys";
import { type Synced, useAccountSync } from "./Account";
import { DeviceSignIn } from "./Connections";

type Missing = Synced["missing"][number];

/** The linked Git hosts that list the account's repositories: [rpc prefix, name]. */
export function useLinkedHosts() {
  const i = useConfig().data?.integrations;
  return i ? ([["github", "GitHub", i.githubConnected], ["gitlab", "GitLab", i.gitlab.connected], ["bitbucket", "Bitbucket", i.bitbucket.connected], ["gitea", "Gitea", i.gitea.connected]] as const).filter((h) => h[2]) : [];
}

/** Adds projects by path, with the dialogs that takes (`dialogs`): a folder without a repository, a clone. `onAdded`: what came in. */
export function useAddProjects(onAdded: (r: Project[]) => void) {
  // A folder that holds no repository: the user chooses whether to create one there (`paths`: the whole list it came in).
  const [noRepo, setNoRepo] = useState<{ path: string; paths: string[] } | null>(null);
  const [over, setOver] = useState(false);
  // Where clones go, while the dialog is open.
  const [cloning, setCloning] = useState<string>();
  const add = useAction<Project[], { paths: string[]; init?: boolean }>("projects.add", {
    invalidate: [["projects"], ["config"]],
    success: (r) => (r.length ? tn(r.length, "Added {projects}", "Added {projects}", { projects: listOf(r.map((p) => p.name)) }) : undefined),
    onError: (e, vars) => {
      if (!(e instanceof RpcError) || e.code !== "not_repo" || !e.path) return false;
      setNoRepo({ path: e.path, paths: vars.paths });
      return true;
    },
  });
  // A drop comes in through the first render's `addPaths`.
  const added = useRef(onAdded);
  added.current = onAdded;
  const addPaths = (paths: string[]) => {
    if (paths.length) add.mutate({ paths }, { onSuccess: (r) => added.current(r) });
  };
  useEffect(() => onPathDrop(addPaths, setOver), []); // eslint-disable-line react-hooks/exhaustive-deps
  const dialogs = (
    <>
      {noRepo && (
        <Modal
          title={t("Create a Git repository here?")}
          sub={<span className="mono">{noRepo.path}</span>}
          onClose={() => setNoRepo(null)}
          hint={<EnterHint verb={t("create")} />}
          footer={
            <>
              <button
                className="btn btn-primary btn-md"
                autoFocus
                disabled={add.isPending}
                onClick={() =>
                  add.mutate(
                    { paths: [noRepo.path], init: true },
                    {
                      onSuccess: (r) => {
                        setNoRepo(null);
                        // Dropped with others: those go in after it, each folder without a repository asked about in turn.
                        if (noRepo.paths.length > 1) addPaths(noRepo.paths);
                        else onAdded(r);
                      },
                    },
                  )
                }
              >
                <Busy on={add.isPending}><Icon name="plus" /></Busy>
                {t("Create repository")}
              </button>
            </>
          }
        >
          <p className="m-text">
            {tx("This folder is not a Git repository yet. Creating one adds a hidden {git} folder and leaves your files as they are. You name the first branch next.", { git: <span className="mono">.git</span> })}
          </p>
        </Modal>
      )}
      {cloning && (
        <CloneModal
          base={cloning}
          onClose={() => setCloning(undefined)}
          onDone={(r) => {
            setCloning(undefined);
            onAdded(r);
          }}
        />
      )}
    </>
  );
  return { addPaths, busy: add.isPending, over, clone: setCloning, dialogs };
}

/** Where projects come in: folders dropped on the window or chosen, a clone into `into`, or from a browser a path on the computer. */
export function AddFolders({ add, into, slim }: { add: ReturnType<typeof useAddProjects>; into: string; slim?: boolean }) {
  const [manual, setManual] = useState("");
  const cloneButton = (
    <button type="button" className="btn btn-md" onClick={() => add.clone(into)}>
      <Icon name="download" />
      <span>{t("Git clone…")}</span>
    </button>
  );
  return (
    <div className="dropzone" data-over={add.over || undefined} data-slim={slim || undefined}>
      <span className="dropzone-icon" aria-hidden="true">
        <Icon name="folder" size={26} stroke={1.3} />
      </span>
      {isLocal ? (
        <>
          <div className="col dropzone-text">
            <span style={{ fontSize: 15, fontWeight: 500 }}>{add.over ? t("Release to add these folders") : t("Drag project folders here")}</span>
            <span className="muted" style={{ fontSize: 12.5 }}>{t("Drop several at once to add them all")}</span>
          </div>
          <div className="row wrap" style={{ justifyContent: slim ? undefined : "center" }}>
            <button className={`btn btn-md${slim ? "" : " btn-primary"}`} disabled={add.busy} onClick={async () => add.addPaths((await pickFolders()) ?? [])}>
              <Busy on={add.busy}><Icon name="folder" /></Busy>
              <span>{t("Choose folders…")}</span>
            </button>
            {cloneButton}
          </div>
        </>
      ) : (
        <form
          className="row wrap"
          style={{ width: "100%", maxWidth: 480, justifyContent: "center" }}
          onSubmit={(e) => {
            e.preventDefault();
            add.addPaths([manual]);
          }}
        >
          <label htmlFor="add-path" className="sr-only">{t("Path on the computer")}</label>
          <input id="add-path" className="input mono grow" placeholder={t("~/code/my-repo (path on the computer)")} value={manual} onChange={(e) => setManual(e.target.value)} />
          <button className={`btn btn-md${slim ? "" : " btn-primary"}`} disabled={!manual || add.busy}>{t("Add")}</button>
          {cloneButton}
        </form>
      )}
    </div>
  );
}

/** Repositories to add in one click: the other profiles' projects, then those the user's editors and agents opened on this computer. */
export function useOffers() {
  const recent = useQuery({ queryKey: ["projects", "recent"], queryFn: () => rpc<RecentProject[]>("projects.recent") });
  const found = useQuery({ queryKey: ["projects", "found"], queryFn: () => rpc<FoundRepo[]>("projects.found"), retry: false });
  // Also ready when one failed: a phone or browser can reach an older engine, and folders can be added without them.
  return { recent: recent.data ?? [], found: found.data ?? [], ready: !recent.isPending && !found.isPending };
}

/** Enough to find today's project at a glance. */
const SHOWN_OFFERS = 5;

/** `rows` (see useOffers) to add in one click, the first ones, then all. `first`: the first row's button. */
export function Offers({ rows, busy, onPick, first }: { rows: (RecentProject | FoundRepo)[]; busy: boolean; onPick: (r: RecentProject | FoundRepo) => void; first?: Ref<HTMLButtonElement> }) {
  const [all, setAll] = useState(false);
  const [picked, setPicked] = useState<string>();
  return (
    <>
      <ul className="list">
        {(all ? rows : rows.slice(0, SHOWN_OFFERS)).map((r, i) => (
          <li key={r.path} className="row project-row" style={{ margin: 0 }}>
            <button
              ref={i ? undefined : first}
              className="row grow list-link"
              style={{ gap: 14, minHeight: 60, padding: "0 16px", textAlign: "left", minWidth: 0 }}
              aria-label={"profile" in r ? t("Add {project} from {profile}", { project: r.name, profile: r.profile }) : undefined}
              data-track="Add offered project"
              disabled={busy && picked !== r.path}
              onClick={() => {
                if (busy) return;
                setPicked(r.path);
                onPick(r);
              }}
            >
              {/* Without a date nobody read it: asking for its icon would have macOS ask about its folder. */}
              {"profile" in r || r.date ? <ProjectBadge name={r.name} path={r.path} /> : <span className="mono-badge project-badge" aria-hidden="true">{initials(r.name)}</span>}
              <span className="col" style={{ gap: 3, minWidth: 0 }}>
                <span style={{ fontWeight: 500 }}>{r.name}</span>
                <span className="mono faint ellipsis" style={{ fontSize: 11.5 }}>{tilde(r.path)}</span>
              </span>
              <span className="grow" />
              <span className="muted" style={{ fontSize: 12, whiteSpace: "nowrap" }}>{"profile" in r ? r.profile : r.date && ago(r.date)}</span>
              <Busy on={busy && picked === r.path}><Icon name="plus" size={12} stroke={1.6} /></Busy>
            </button>
          </li>
        ))}
      </ul>
      {!all && rows.length > SHOWN_OFFERS && <button type="button" className="link-btn muted" style={{ alignSelf: "flex-start" }} onClick={() => setAll(true)}>{tn(rows.length, "Show all {n}", "Show all {n}")}</button>}
    </>
  );
}

export function Welcome() {
  const nav = useNav();
  const projects = useProjects();
  // To add in one click: in place of an empty list, else only the other profiles' projects, under it.
  const { recent, found } = useOffers();
  const remove = useAction("projects.remove", { invalidate: [["projects"], ["config"]] });
  const reopen = useAction("projects.setHidden", { invalidate: [["projects"], ["config"]] });

  const openFirst = (r: Project[]) => {
    if (r[0]) {
      nav.setProject(r[0].id);
      nav.go({ name: "workspace" });
    }
  };
  const add = useAddProjects(openFirst);

  const list = projects.data ?? [];
  // Where clones go: next to the first project by default, where this user keeps their repositories.
  const [into, setInto] = useState<string>();
  const parent = (into ?? (list[0]?.path.replace(/[\\/][^\\/]+$/, "") || "~")).replace(/[\\/]+$/, "");
  // The projects on the account's other computers, cloned one at a time (a host may ask for a sign-in): the first of `queue` is cloning.
  const missing = useAccountSync().data?.missing ?? [];
  const [queue, setQueue] = useState<Missing[]>([]);
  // The one to open once cloned: a project clicked alone, never one of several.
  const opening = useRef<string | undefined>(undefined);
  const cloneSynced = useAction<Project[], { url: string; path: string }>("projects.clone", {
    invalidate: [["projects"], ["config"], ["accountSync"]],
    success: (r) => r[0] && t("Cloned {project}", { project: r[0].name }),
  });
  const forget = useAction("account.forgetProject", { invalidate: [["accountSync"]] });
  const destOf = (m: Missing) => `${parent}/${repoFolder(m.remote)}`;
  const head = queue[0];
  useEffect(() => {
    if (!head) return;
    cloneSynced.mutate(
      { url: head.remote, path: destOf(head) },
      {
        onSuccess: (r) => opening.current === head.id && openFirst(r),
        onSettled: () => setQueue((q) => q.filter((m) => m.id !== head.id)),
      },
    );
  }, [head?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const enqueue = (ms: Missing[]) => {
    opening.current = !queue.length && ms.length === 1 ? ms[0].id : undefined;
    setQueue((q) => [...q, ...ms.filter((m) => !q.some((x) => x.id === m.id))]);
  };
  const firstOpen = list.find((p) => !p.hidden);
  // Back to the page "+" was pressed on, or to an open project when none is selected (one was just removed).
  const leave = firstOpen && (() => (nav.projectId ? nav.back() : nav.setProject(firstOpen.id)));
  useEffect(() => {
    if (!leave) return;
    const onKey = (e: KeyboardEvent) => {
      // A dialog (clone, settings…) or a menu open over this page takes Escape for itself.
      if (e.key === "Escape" && !document.querySelector("[role=dialog], [role=menu]")) leave();
    };
    // Captured, to run before a dialog's own Escape closes it and this would no longer see it.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });
  const offers = list.length ? [] : [...recent, ...found];
  const add1 = (r: { path: string }) => add.addPaths([r.path]);
  return (
    <>
      <header className="hdr">
        {leave && (
          <button className="hdr-icon" aria-label={t("Close")} data-tip={t("Close (Esc)")} onClick={leave}>
            <Icon name="close" size={16} />
          </button>
        )}
        <div className="hdr-title muted">{t("No project open")}</div>
        <div className="hdr-tools">
          <ProfileButton />
        </div>
      </header>
      <main className="scroll" style={{ flex: 1, display: "flex", justifyContent: "center", padding: "72px 24px 48px" }}>
        <div className={`col welcome-col${missing.length ? " split" : ""}`}>
          <div className="welcome-hero">
            <Logo size={56} />
            <div className="col" style={{ gap: 8 }}>
              <h1>{list.length ? t("Open a project") : t("Add your first project")}</h1>
              <p className="muted">{t("Add one or more local Git repositories, or clone one. They stay in your project bar until you remove them.")}</p>
            </div>
          </div>

          <AddFolders add={add} into={parent} />
          {add.dialogs}

          <div className="welcome-lists">
            <div className="col" style={{ gap: 40, minWidth: 0 }}>
              <section aria-label={offers.length ? t("Recent projects") : t("Your projects")} className="col">
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <h2 className="label">{offers.length ? t("Recent projects") : missing.length ? t("On this computer") : t("Your projects")}</h2>
                  <span className="faint" style={{ fontSize: 12 }}>{!offers.length ? tn(list.length, "{n} saved", "{n} saved") : recent.length ? t("From your other profiles") : t("repos|Found on this computer")}</span>
                </div>
                {offers.length > 0 ? <Offers rows={offers} busy={add.busy} onPick={add1} /> : list.length === 0 ? (
                  <div className="empty card">{t("Nothing here yet.")}</div>
                ) : (
                  <ul className="list">
                    {list.map((p) => (
                      <li key={p.id} className="row project-row" style={{ alignItems: "stretch", gap: 0, margin: 0 }}>
                        <button
                          className="row grow list-link"
                          style={{ gap: 14, minHeight: 60, padding: "0 16px", textAlign: "left", minWidth: 0 }}
                          onClick={() => {
                            if (p.hidden) reopen.mutate({ projectId: p.id, hidden: false });
                            nav.setProject(p.id);
                            nav.go({ name: "workspace" });
                          }}
                        >
                          <ProjectBadge name={p.name} path={p.path} />
                          <span className="col" style={{ gap: 3, minWidth: 0 }}>
                            <span style={{ fontWeight: 500 }}>{p.name}</span>
                            <span className="mono faint ellipsis" style={{ fontSize: 11.5 }}>{p.path}</span>
                          </span>
                          <span className="grow" />
                          {!p.exists && <span className="pill c-del">{t("project|Missing")}</span>}
                          {p.hidden && <span className="pill faint">{t("project|Closed")}</span>}
                          <span className="muted" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
                            {p.nextRelease ? t("Next: {version}", { version: withV(p.tagV, p.nextRelease) }) : t("No open release")}
                          </span>
                        </button>
                        <button className="btn btn-ghost project-remove" aria-label={t("Remove {project} from list", { project: p.name })} onClick={() => remove.mutate({ projectId: p.id })}>
                          <Icon name="close" size={12} stroke={1.6} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {list.length > 0 && recent.length > 0 && (
                <section aria-label={t("From your other profiles")} className="col">
                  <h2 className="label">{t("From your other profiles")}</h2>
                  <Offers rows={recent} busy={add.busy} onPick={add1} />
                </section>
              )}
            </div>

            {missing.length > 0 && (
              <section aria-label={t("On your other computers")} className="col" style={{ minWidth: 0 }}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <h2 className="label">{t("On your other computers")}</h2>
                  <span className="faint" style={{ fontSize: 12 }}>{tn(missing.length, "{n} not here", "{n} not here")}</span>
                </div>
                <div>
                  <div className="remote-dest">
                    <Icon name="folder" />
                    <span style={{ whiteSpace: "nowrap" }}>{t("Clone into")}</span>
                    <span className="mono ellipsis" data-tip={parent}>{tilde(parent)}</span>
                    {isLocal && (
                      <button
                        type="button"
                        className="link-btn"
                        onClick={async () => {
                          const [dir] = (await pickFolders(t("Choose where to clone"), false)) ?? [];
                          if (dir) setInto(dir);
                        }}
                      >
                        {t("verb|Change")}
                      </button>
                    )}
                    <span className="grow" />
                    {missing.length > 1 && (
                      <button type="button" className="btn btn-sm" disabled={missing.every((m) => queue.some((q) => q.id === m.id))} onClick={() => enqueue(missing)}>
                        <Busy on={queue.length > 1}><Icon name="download" size={12} /></Busy>
                        {tn(missing.length, "Clone all {n}", "Clone all {n}")}
                      </button>
                    )}
                  </div>
                  <ul className="list remote-list">
                    {missing.map((m) => {
                      const at = queue.findIndex((q) => q.id === m.id);
                      const dest = destOf(m);
                      return (
                        <li key={m.id} className="row project-row" data-busy={at === 0 || undefined} style={{ alignItems: "stretch", gap: 0, margin: 0 }}>
                          <button
                            className="row grow list-link"
                            style={{ gap: 14, minHeight: 56, padding: "0 16px", textAlign: "left", minWidth: 0 }}
                            disabled={at >= 0}
                            aria-label={t("Clone {project} into {path}", { project: m.name, path: dest })}
                            data-tip={`${m.remote}\n${t("Clones into {path}", { path: dest })}`}
                            onClick={() => enqueue([m])}
                          >
                            <span className="mono-badge project-badge" aria-hidden="true">{initials(m.name)}</span>
                            <span className="col" style={{ gap: 3, minWidth: 0 }}>
                              <span style={{ fontWeight: 500 }}>{m.name}</span>
                              <span className="remote-route">
                                <span className="ellipsis">{shortRemote(m.remote)}</span>
                                <Icon name="arrowRight" size={11} />
                                <span className="ellipsis">{tilde(dest)}</span>
                              </span>
                            </span>
                            <span className="grow" />
                            {at === 0 ? (
                              <span className="remote-state"><span className="spinner" />{t("Cloning…")}</span>
                            ) : at > 0 ? (
                              <span className="remote-state faint">{t("Waiting")}</span>
                            ) : (
                              <span className="btn btn-sm"><Icon name="download" size={12} />{t("Clone")}</span>
                            )}
                          </button>
                          <button
                            className="btn btn-ghost project-remove"
                            aria-label={t("Forget {project}", { project: m.name })}
                            data-tip={t("Forget it on the account; a computer that has it adds it back")}
                            disabled={at >= 0 || forget.isPending}
                            onClick={() => forget.mutate({ id: m.id })}
                          >
                            <Icon name="close" size={12} stroke={1.6} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </section>
            )}
          </div>
        </div>
      </main>
    </>
  );
}

/** Rows shown at once: enough to scroll, few enough to stay light with a thousand repositories. */
export const SHOWN_REPOS = 50;

const repoFilters = () => [{ value: "all", label: t("repos|All") }, { value: "public", label: t("repos|Public") }, { value: "private", label: t("repos|Private") }, { value: "fork", label: t("repos|Forks") }] as const;
type RepoFilter = ReturnType<typeof repoFilters>[number]["value"];
const repoSorts = () => [{ value: "recent", label: t("sort|Recent") }, { value: "name", label: t("sort|Name") }, { value: "owner", label: t("sort|Owner") }] as const;
type RepoSort = ReturnType<typeof repoSorts>[number]["value"];
const repoName = (r: GitHubRepo) => r.fullName.split("/").pop() ?? r.fullName;
const BY: Record<RepoSort, (a: GitHubRepo, b: GitHubRepo) => number> = {
  recent: (a, b) => (Date.parse(b.updatedAt ?? "") || 0) - (Date.parse(a.updatedAt ?? "") || 0),
  name: (a, b) => repoName(a).localeCompare(repoName(b)),
  owner: (a, b) => a.fullName.localeCompare(b.fullName),
};

/** Clone a repository into a new folder named after it, then open it like an added one.
 * With GitHub, GitLab, Bitbucket or Gitea linked, its repositories are listed to pick from. */
export function CloneModal({ base, url: start = "", onClose, onDone }: { base: string; url?: string; onClose: () => void; onDone: (r: Project[]) => void }) {
  const [url, setUrl] = useState(start);
  const [parent, setParent] = useState(base);
  const hosts = useLinkedHosts();
  const [hostPick, setHostPick] = useState<string>();
  const host = hosts.find((h) => h[0] === hostPick) ?? hosts[0];
  const linked = !!host;
  const repos = useQuery({ queryKey: [host?.[0], "repos"], queryFn: () => rpc<GitHubRepo[]>(`${host![0]}.repos`), enabled: linked, staleTime: 5 * 60_000, retry: false });
  const [proto, setProto] = useStored<"https" | "ssh">("gnx.clone.protocol", "ssh", (s) => (s === "https" ? "https" : "ssh"), String);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<RepoFilter>("all");
  const [sort, setSort] = useStored<RepoSort>("gnx.clone.sort", "recent", (s) => (s === "name" || s === "owner" ? s : "recent"), String);
  const [picked, setPicked] = useState<GitHubRepo | null>(null);
  const nav = useNav();
  const urlOf = (r: GitHubRepo, p = proto) => (p === "ssh" ? r.sshUrl : r.cloneUrl);
  const pick = (r: GitHubRepo) => {
    setPicked(r);
    setUrl(urlOf(r));
  };
  const term = search.trim().toLowerCase();
  const matches = (repos.data ?? [])
    .filter((r) => !term || r.fullName.toLowerCase().includes(term) || r.description?.toLowerCase().includes(term))
    .filter((r) => filter === "all" || (filter === "fork" ? r.fork : r.private === (filter === "private")))
    .sort(BY[sort]);
  const name = repoFolder(url);
  const path = `${parent.trim().replace(/[\\/]+$/, "")}/${name}`;
  const clone = useAction<Project[], { url: string; path: string }>("projects.clone", {
    invalidate: [["projects"], ["config"]],
    success: (r) => r[0] && t("Cloned {project}", { project: r[0].name }),
    onError: () => true, // shown in the dialog, not again as a toast
  });
  const ready = !!name && !!parent.trim() && !clone.isPending;
  const submit = () => ready && clone.mutate({ url: url.trim(), path }, { onSuccess: onDone });
  return (
    <Modal
      title={t("Clone a repository")}
      width={960}
      onClose={clone.isPending ? undefined : onClose}
      footer={
        // Tied to the form: Enter in either field clones.
        <button type="submit" form="clone-form" className="btn btn-md btn-primary" disabled={!ready}>
          {clone.isPending && <span className="spinner" />}
          {t("Clone")}
        </button>
      }
    >
      <form id="clone-form" className="col" style={{ gap: 14 }} onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {!linked && (
          <div className="field">
            <label>{t("Your repositories")}</label>
            <div className="col" style={{ alignItems: "flex-start", gap: 10 }}>
              <span className="muted">{t("Sign in to pick from your repositories instead of pasting a URL.")}</span>
              <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
                <DeviceSignIn method="github" name="GitHub" site="GitHub" />
                <button type="button" className="btn" onClick={() => { onClose(); nav.go({ name: "menu", section: "git" }); }}>{t("GitLab, Bitbucket or Gitea…")}</button>
              </div>
            </div>
          </div>
        )}
        {linked && (
          <div className="field">
            {hosts.length > 1 && <Seg label={t("Repositories from")} value={host[0]} options={hosts.map(([value, label]) => ({ value, label }))} onChange={(h) => setHostPick(h)} />}
            <div className="row" style={{ justifyContent: "space-between" }}>
              <label htmlFor="clone-search">{t("Your {host} repositories", { host: host[1] })}</label>
              <Seg
                label={t("Clone with")}
                value={proto}
                options={[{ value: "https", label: "HTTPS" }, { value: "ssh", label: "SSH" }]}
                onChange={(p) => {
                  setProto(p);
                  if (picked && url === urlOf(picked)) setUrl(urlOf(picked, p));
                }}
              />
            </div>
            <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
              <input
                id="clone-search"
                className="input grow"
                style={{ minWidth: 220 }}
                type="search"
                placeholder={t("Search by name or description")}
                autoFocus
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                // Enter takes the first match instead of cloning whatever the URL field holds.
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || composing(e)) return;
                  e.preventDefault();
                  if (matches[0]) pick(matches[0]);
                }}
              />
              <Seg label={t("Show")} value={filter} options={[...repoFilters()]} onChange={setFilter} />
              <Seg label={t("Sort by")} value={sort} options={[...repoSorts()]} onChange={setSort} />
            </div>
            <ul className="list" style={{ maxHeight: "min(560px, 40vh)", overflowY: "auto" }}>
              {repos.isPending && <li className="list-row muted"><span className="spinner" /> {t("Loading your repositories…")}</li>}
              {repos.isSuccess && !matches.length && <li className="list-row faint">{term || filter !== "all" ? t("No match.") : t("No repositories on this account.")}</li>}
              {matches.slice(0, SHOWN_REPOS).map((r) => (
                <li key={r.fullName}>
                  <button type="button" className="list-link list-row" style={{ minHeight: 44 }} aria-pressed={picked?.fullName === r.fullName && url === urlOf(r)} onClick={() => pick(r)}>
                    <span className="col grow" style={{ gap: 2, minWidth: 0 }}>
                      <span className="mono ellipsis" style={{ fontSize: 12.5 }}>{r.fullName}</span>
                      {r.description && <span className="faint ellipsis" style={{ fontSize: 11.5 }}>{r.description}</span>}
                    </span>
                    {r.fork && <span className="pill faint">{t("repo|Fork")}</span>}
                    {r.private && <span className="pill faint">{t("repo|Private")}</span>}
                    {r.updatedAt && <span className="faint" style={{ fontSize: 11.5, minWidth: 72, textAlign: "right" }}>{ago(r.updatedAt)}</span>}
                  </button>
                </li>
              ))}
            </ul>
            {matches.length > SHOWN_REPOS && <span className="hint">{tn(matches.length - SHOWN_REPOS, "{n} more. Search or filter to narrow the list.", "{n} more. Search or filter to narrow the list.")}</span>}
            {repos.error && <ErrorBox error={repos.error} />}
          </div>
        )}
        <div className="field">
          <label htmlFor="clone-url">{t("Repository URL")}</label>
          <input id="clone-url" className="input mono" placeholder="https://github.com/owner/repo.git" autoFocus={!linked} value={url} onChange={(e) => setUrl(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="clone-parent">{t("Clone into")}</label>
          <div className="row">
            <input id="clone-parent" className="input mono grow" placeholder="~/code" value={parent} onChange={(e) => setParent(e.target.value)} />
            {isLocal && (
              <button
                type="button"
                className="btn btn-md"
                onClick={async () => {
                  const [dir] = (await pickFolders(t("Choose where to clone"), false)) ?? [];
                  if (dir) setParent(dir);
                }}
              >
                {t("Choose…")}
              </button>
            )}
          </div>
        </div>
        {name && <span className="muted" style={{ fontSize: 12.5 }}>{tx("Creates {path}", { path: <span className="mono">{path}</span> })}</span>}
      </form>
      {clone.error && <ErrorBox error={clone.error} />}
    </Modal>
  );
}

/** The repo's own icon (favicon, app icon, logo) when it has one, else its initials. */
function ProjectBadge({ name, path }: { name: string; path: string }) {
  const icon = useQuery({
    queryKey: ["projectIcon", path],
    queryFn: () => rpc<{ path: string; data: string } | null>("projects.icon", { path }),
    staleTime: Infinity,
    retry: false,
  }).data;
  return (
    <span className="mono-badge project-badge" aria-hidden="true">
      {icon ? <img src={dataUrl(icon.path, icon.data)} alt="" /> : initials(name)}
    </span>
  );
}
