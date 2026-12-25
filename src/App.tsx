import { Activity, type ReactNode, useEffect, useRef, useState } from "react";

import { queryClient, useAction, useConfig, useEngineEvents, useProjects } from "./api/hooks";
import { currentRelay, currentRemote, isLocal, rpc, subscribe } from "./api/transport";
import { ContextMenu, type Entry, type MenuItem } from "./components/ContextMenu";
import { AgentConsent } from "./components/AgentConsent";
import { gitIdentityQuery } from "./components/Avatar";
import { ProjectLanguage } from "./components/ProjectLanguage";
import { ForkPush } from "./components/ForkPush";
import { NewTicket } from "./components/NewTicket";
import { GitLogin } from "./components/GitLogin";
import { Icon } from "./components/Icon";
import { ProfileSplash } from "./components/Profiles";
import { GitHubSignInPrompt, SignInPrompt } from "./components/SignInPrompt";
import { PageMenu } from "./components/PageMenu";
import { TooltipLayer } from "./components/Tooltip";
import { isPageRoute, TopBar } from "./components/TopBar";
import { UpdatePrompt, useComputerNewer } from "./components/UpdatePrompt";
import { Loading, useThumb } from "./components/ui";
import { browserLang, chosen, firstRunLang, setLang, t, useLang } from "./i18n";
import { Dictation } from "./lib/dictation";
import { useAppKeys } from "./lib/keys";
import { useApplyAnimations, usePauseWhenIdle } from "./lib/motion";
import { NavProvider, PAGES, ProjectView, useNav, useVisited, WORKTREES, type Route } from "./lib/nav";
import { newsPages } from "./lib/news";
import { useNews, useNotify, useUnread } from "./lib/useNews";
import { Toasts } from "./lib/toast";
import { trackScreen } from "./lib/usage";
import { useAsksOpen } from "./lib/workspaceAsk";
import { useZoomKeys } from "./lib/zoom";
import { Analytics } from "./screens/Analytics";
import { Menu, PushAsk } from "./screens/Menu";
import { NewItem } from "./screens/NewItem";
import { agentAnswered, AgentSetup, Onboarding } from "./screens/Onboarding";
import { openedWith, Pair, useComputerItems } from "./screens/Pair";
import { RebaseRuns } from "./screens/RebaseRun";
import { PullRequests } from "./screens/PullRequests";
import { ReleaseNotes } from "./screens/ReleaseNotes";
import { Search } from "./screens/Search";
import { Submodules } from "./screens/Submodules";
import { Tickets } from "./screens/Tickets";
import { Welcome } from "./screens/Welcome";
import { SHOW_MAP, Workspace } from "./screens/Workspace";
import { StartSession, Worktrees } from "./screens/Worktrees";
import { MakeRoom, useAccountSync } from "./screens/Account";

export function App() {
  // Opened from a QR code, it pairs with that computer, even when this page shows another one: Back returns to it.
  const [paired, setPaired] = useState((isLocal || !!currentRemote() || currentRelay() !== null) && !openedWith);
  // Before pairing, no computer's language is known: the browser's, when the app has it.
  const [langLoaded, setLangLoaded] = useState(paired);
  useEffect(() => {
    if (!paired) void setLang(chosen(browserLang())).catch(() => {}).finally(() => setLangLoaded(true));
  }, [paired]);
  useLang();
  if (!paired && !langLoaded) return <Loading />;
  if (!paired) return <Pair link={openedWith ?? undefined} onBack={openedWith && currentRelay() !== null ? () => setPaired(true) : undefined} onPaired={() => setPaired(true)} />;
  return <Engine onUnpair={() => setPaired(false)} />;
}

function Engine({ onUnpair }: { onUnpair: () => void }) {
  const cfg = useConfig();
  useEngineEvents();
  useApplyAnimations(cfg.data?.ui.animationsOff);
  usePauseWhenIdle();
  useZoomKeys();
  useAccountSync();
  // The interface language, loaded before the first screen. English stays if its catalog fails to load. A phone that
  // can't reach its computer shows the pairing screen in the browser's language.
  const language = cfg.error && !isLocal ? browserLang() : cfg.data?.ui.language;
  const [langLoaded, setLangLoaded] = useState(false);
  const setUi = useAction("ui.set", { invalidate: [["config"]] });
  useEffect(() => {
    if (cfg.isLoading) return;
    // A first run follows the OS language: saved, so the engine's messages and AI's first texts follow it too.
    const first = isLocal && cfg.data?.ui.onboarding && language === "en" ? firstRunLang() : undefined;
    if (first) setUi.mutate({ language: first });
    // A first run greets by the name Git commits with, and asks for one when there is none: read ahead, so its first
    // screen doesn't change once shown.
    const named = cfg.data?.ui.onboarding && queryClient.prefetchQuery(gitIdentityQuery);
    void Promise.all([setLang(chosen(first ?? language)), named]).catch(() => {}).finally(() => setLangLoaded(true));
  }, [cfg.isLoading, language]);
  useLang();
  if (cfg.isLoading || !langLoaded) return <Loading />;
  // Reload, not refetch: the event stream above is still open to the address that failed.
  if (cfg.error && !isLocal) return <Pair onPaired={() => location.reload()} error={cfg.error.message} />;
  const c = cfg.data;
  const open = c?.projects.filter((p) => !p.hidden) ?? [];
  const last = c?.ui.lastProject && open.some((p) => p.id === c.ui.lastProject) ? c.ui.lastProject : open[0]?.id;
  return (
    // Another profile is another set of projects and settings: everything starts over on it, as at launch.
    <NavProvider key={c?.activeProfile} initialProject={last ?? undefined} initialTheme={c?.ui.theme}>
      <Shell onUnpair={onUnpair} />
    </NavProvider>
  );
}

// Labels are getters: translated when a screen reads them, not when this module loads.
const MOBILE_TABS: { route: Route; label: string; icon: string }[] = [
  { route: { name: "workspace" }, get label() { return t("Branch map"); }, icon: "branch" },
  { route: { name: "worktrees" }, get label() { return t("Agents"); }, icon: "layers" },
  { route: { name: "prs" }, get label() { return t("PRs"); }, icon: "pr" },
  { route: { name: "tickets" }, get label() { return t("Tickets"); }, icon: "ticket" },
];
/** Pages without a bottom tab, listed under "More" since the page tabs are hidden on mobile. */
const MORE_PAGES = PAGES.filter((p) => !MOBILE_TABS.some((t) => t.route.name === p.route.name));

/** Where an MCP agent asked the window to go (`app.open`): taken at launch, then at each ask. The desktop window only: a
 * paired phone stays where it is. */
function useOpenRequests() {
  const nav = useNav();
  const ref = useRef(nav);
  ref.current = nav;
  useEffect(() => {
    if (!isLocal) return;
    const take = () =>
      rpc<{ projectId?: string; route?: Route; branch?: string } | null>("app.takeOpen")
        .then((o) => {
          const n = ref.current;
          // Worktrees & agents is a view of its own beside the projects.
          if (o?.projectId && o.route?.name !== "worktrees") n.setProject(o.projectId);
          if (o?.route) n.go(o.route);
          if (o?.branch) n.selectBranch(o.branch);
        })
        .catch(() => {});
    void take();
    return subscribe((e) => {
      if (e.type === "open") void take();
    });
  }, []);
}

function Shell({ onUnpair }: { onUnpair: () => void }) {
  const nav = useNav();
  const r = nav.route;
  useAppKeys();
  useOpenRequests();
  useAsksOpen();
  useNews();
  const projects = useProjects().data;
  const cfg = useConfig().data;
  // Asked at launch and on each profile (this remounts with it), not mid-session: a Settings change can't hide the app.
  // The first-run setup asks for the agent itself, after the theme.
  const [setup, setSetup] = useState(() => !!cfg && !cfg.ui.onboarding && !agentAnswered(cfg));
  // Every project opened this session keeps its screens mounted (hidden while another is open),
  // so coming back to it finds the same page, dialog, scroll and filters.
  const open = new Set(projects?.filter((p) => !p.hidden).map((p) => p.id));
  // The worktrees view too, once opened: its own tab beside the projects, kept as left like theirs.
  const keys = useVisited().filter((k) => k === WORKTREES || k === (nav.projectId ?? "") || open.has(k));
  const shown = nav.inWorktrees ? WORKTREES : (nav.projectId ?? "");
  // `on`: the dialogs stay with the open project, shown over the worktrees view too.
  const each = (render: () => ReactNode, on = shown) =>
    keys.map((k) => (
      <Activity key={k} mode={k === on ? "visible" : "hidden"}>
        <ProjectView projectKey={k}>{render()}</ProjectView>
      </Activity>
    ));
  const pairing = r.name === "pair";
  return (
    <>
      {/* Pairing takes the whole window, so the camera preview shows behind its see-through page; the app stays mounted, hidden. */}
      <Activity mode={pairing ? "hidden" : "visible"}>
        <div className="ag app">
          <div className="app-main">
            {setup ? (
              <AgentSetup onDone={() => setSetup(false)} />
            ) : (
              <>
                {nav.projectId && isPageRoute(r) && <TopBar />}
                {each(() => <Screen onUnpair={onUnpair} />)}
              </>
            )}
          </div>
          {!setup && nav.projectId && <MobileTabs />}
          {/* Minimized dialogs' chips stack in one corner instead of covering each other. */}
          <div className="start-chips">
            {/* Bottom up, so a new branch dialog minimized last lands on top without moving the chips already there. */}
            <StartSession />
            <RebaseRuns />
            {each(() => <NewItemDialogs />, nav.projectId ?? "")}
          </div>
          {!setup && <Search />}
          <UpdatePrompt />
          <GitLogin />
          <MakeRoom />
          <ForkPush />
          <NewTicket />
          <AgentConsent />
          <ProjectLanguage />
          <SignInPrompt />
          <GitHubSignInPrompt />
          <PushAsk />
          <ProfileSplash />
          <Toasts />
          <Dictation />
          <TooltipLayer />
          <PageMenu />
        </div>
      </Activity>
      {/* Another desktop, or the same one at a new address: reload so events and projects start over against it. */}
      {pairing && <Pair scan onBack={nav.back} onPaired={() => location.reload()} />}
    </>
  );
}

function MobileTabs() {
  const nav = useNav();
  const r = nav.route;
  const bar = useRef<HTMLElement>(null);
  // Whether the last touch went down on a tab, which alone lets a drag switch tabs.
  const pressed = useRef(false);
  const [more, setMore] = useState<{ x: number; y: number } | null>(null);
  const inMore = MORE_PAGES.some((p) => p.route.name === r.name);
  const tab = inMore ? MOBILE_TABS.length : MOBILE_TABS.findIndex((t) => t.route.name === r.name);
  // Pages with something not opened yet, but the one shown: its rows have their own dots.
  const [{ tabs: tabDots }] = useNotify();
  const unread: string[] = newsPages(useUnread(nav.projectId)).filter((p) => tabDots && (nav.menuOpen || p !== r.name));
  // The bubble behind the current tab's icon, sliding from the previous one; none while the menu is open.
  const bubble = useThumb(bar, nav.menuOpen ? -1 : tab, MOBILE_TABS.length + 1, ":scope > button > span");
  const computerNewer = useComputerNewer();
  const computerItems = useComputerItems();
  const pair: Entry[] = isLocal ? [] : ["sep", ...computerItems];
  // Only these two pages get news (newsPages).
  const newsLabel: Record<string, string> = { prs: t("PRs, something new"), tickets: t("Tickets, something new") };
  return (
    <nav
      ref={bar}
      className="mobile-tabs"
      aria-label={t("Sections")}
      // Dragging across the bar opens the tab under the pointer, like Seg.
      onPointerDown={(e) => {
        const t = e.target as Element;
        pressed.current = !!t.closest(".mobile-tabs > button");
        // Touch captures the pressed button, whose click on release would undo the drag. A touch below the tabs keeps its
        // capture on the bar: that strip is the iOS home indicator, swiped up to leave or switch apps, which must open no
        // tab here nor change the switcher above.
        if (pressed.current) t.releasePointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!e.buttons || !pressed.current) return;
        const btn = document.elementFromPoint(e.clientX, e.clientY)?.closest(".mobile-tabs > button");
        const t = btn && MOBILE_TABS[[...e.currentTarget.querySelectorAll(":scope > button")].indexOf(btn)];
        if (t && (nav.menuOpen || r.name !== t.route.name)) nav.go(t.route);
      }}
    >
      {bubble && <span className="mobile-tabs-bubble" style={bubble} aria-hidden />}
      {MOBILE_TABS.map((t) => (
        <button
          key={t.label}
          aria-pressed={!nav.menuOpen && r.name === t.route.name}
          aria-label={unread.includes(t.route.name) ? newsLabel[t.route.name] : undefined}
          onClick={() => {
            // Tapped again while shown: back to the map from under the agent panel.
            if (!nav.menuOpen && r.name === "workspace" && t.route.name === "workspace") window.dispatchEvent(new Event(SHOW_MAP));
            nav.go(t.route);
          }}
        >
          <span>
            <Icon name={t.icon} size={18} />
            {unread.includes(t.route.name) && <span className="update-dot" aria-hidden />}
          </span>
          {t.label}
        </button>
      ))}
      <button
        aria-haspopup="menu"
        aria-pressed={!nav.menuOpen && inMore}
        aria-label={computerNewer ? t("More, Gitnetix {version} for the computer", { version: computerNewer }) : undefined}
        onClick={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          // Inset from the screen edge, which the menu would otherwise hug at its 8px minimum.
          setMore({ x: b.right - 16, y: b.top - 2 });
        }}
      >
        <span>
          <Icon name="more" size={18} />
          {computerNewer && <span className="update-dot" aria-hidden />}
        </span>
        {t("More")}
      </button>
      {more && (
        <ContextMenu
          {...more}
          alignRight
          label={t("More pages")}
          items={[...MORE_PAGES.map((p): MenuItem => ({ id: p.route.name, label: p.label, icon: p.icon, run: () => nav.go(p.route) })), ...pair]}
          onClose={() => setMore(null)}
        />
      )}
    </nav>
  );
}

function NewItemDialogs() {
  const nav = useNav();
  return nav.newItems.map((e) => (
    <NewItem key={e.id} draft={e.draft} min={e.min} onMinimize={(min) => nav.minimizeNewItem(e.id, min)} onClose={() => nav.closeNewItem(e.id)} />
  ));
}

/** The page of the project this sits under, with its menu when open. */
function Screen({ onUnpair }: { onUnpair: () => void }) {
  const nav = useNav();
  const r = nav.route;
  // Usage statistics: the menu's pages say which settings page shows (Menu.tsx).
  useEffect(() => {
    if (!nav.menuOpen) trackScreen(r.name);
  }, [r.name, nav.menuOpen]);
  // A first launch sets things up before the first project is added.
  const welcome = useConfig().data?.ui.onboarding ? <Onboarding /> : <Welcome />;
  let screen;
  switch (r.name) {
    case "home":
      screen = welcome;
      break;
    case "workspace":
      screen = nav.projectId ? <Workspace /> : welcome;
      break;
    case "notes":
      screen = <ReleaseNotes />;
      break;
    case "prs":
      screen = <PullRequests initial={r.number} />;
      break;
    case "tickets":
      screen = <Tickets initial={r.key} />;
      break;
    case "analytics":
      screen = <Analytics />;
      break;
    case "worktrees":
      screen = <Worktrees route={r} />;
      break;
    case "submodules":
      screen = nav.projectId ? <Submodules /> : welcome;
      break;
  }
  return (
    <>
      {screen}
      {nav.menuOpen && <Menu key={nav.menuAsks} onUnpair={onUnpair} />}
    </>
  );
}
