import { Activity, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useMutationState, useQueryClient } from "@tanstack/react-query";

import { useAction, useAiCatalog, useConfig } from "../api/hooks";
import { openExternal, rpc } from "../api/transport";
import type { AiCatalog, Config, Project, ProviderConf, UserProfile } from "../api/types";
import { useGitIdentity } from "../components/Avatar";
import { Icon } from "../components/Icon";
import { locale, pick, t, tx, UI_LANGS, useLang } from "../i18n";
import { LogoBuild } from "../components/Logo";
import { useProfileForm, useProfiles } from "../components/Profiles";
import { SetupMap } from "../components/SetupMap";
import { LangCards, Loading } from "../components/ui";
import { morph } from "../lib/motion";
import { useNav } from "../lib/nav";
import { resumeAt, setupSteps, type SetupStep } from "../lib/setup";
import { saveView, useStored, useStoredFlag } from "../lib/stored";
import { resolveTheme } from "../lib/themes";
import { ThemeChoices } from "./Settings";
import { AddFolders, Offers, useAddProjects, useOffers } from "./Welcome";

/** How a step moves on; no `back` on the first one. `name`: the profile being set up, when not the first launch's. */
type Steps = { back?: () => void; next: () => void; name?: string };

const SCREENS: Record<Exclude<SetupStep, "project">, (s: Steps) => ReactNode> = { language: LanguageStep, theme: ThemeStep, agent: AgentStep, identity: ProfileStep };

/** Set when a setup ends: the first map lists what is worth doing next (GetStarted), until it is done or closed. */
export const GET_STARTED = "onboarding.next";

/**
 * First launch, and each fresh profile: language and film, theme, agent, then the first project, whose map takes the place of the
 * one drawn here (SetupMap). Git hosts and tickets wait on that map (GetStarted). The agent also shows alone at launch while none
 * has answered and it was not skipped (App's Shell).
 */
export function Onboarding() {
  const { list, active } = useProfiles();
  // Another profile exists: the New profile dialog made this one and already asked its name and identity, and the film was shown.
  const [added] = useState(() => list.length > 1);
  const cfg = useConfig().data!;
  const who = useGitIdentity();
  const steps = setupSteps(added, !who || !!(who.name && who.email));
  // Saved for a restart to come back to the same step. Read once: a config refetch started by a step's own save can land
  // after the new step was saved, with the one before.
  const [saved, save] = useStored<string | number>("onboarding.step", 0);
  const [step, go] = useState(() => resumeAt(saved, added, agentAnswered(cfg)));
  // Git was given its identity since: nothing left to ask there.
  const at = steps.includes(step) ? steps.indexOf(step) : steps.length - 1;
  const setStep = (s: SetupStep) => {
    go(s);
    save(s);
  };
  const [film, setFilm] = useState(true);
  // The project being opened: its name, once known. The setup's branch merges meanwhile.
  const [opening, setOpening] = useState<string>();
  // Read ahead: the last step then opens with them.
  useOffers();
  const back = (i: number) => (i ? () => setStep(steps[i - 1]) : undefined);
  const next = (i: number) => () => setStep(steps[i + 1]);
  const showsFilm = film && steps[at] === "language";
  return (
    <main className="ob">
      <div className="ob-side">
        <ol className="ob-path" role="img" aria-label={t("Step {n} of {total}", { n: at + 1, total: steps.length })}>
          {steps.map((s, i) => (
            <li key={s} data-done={i < at || undefined} data-on={i === at || undefined}>
              <i className="map-stn" data-on={i === at ? "" : i < at ? "via" : undefined} />
              <span>{stepName(s)}</span>
            </li>
          ))}
        </ol>
        {/* Kept while hidden: Back finds a step as it was left. */}
        {steps.map((s, i) => {
          const Screen = s === "project" ? undefined : SCREENS[s];
          return (
            <Activity key={s} mode={i === at ? "visible" : "hidden"}>
              {Screen ? <Screen back={back(i)} next={next(i)} name={added ? active?.name : undefined} /> : <ProjectStep back={back(i)!} onOpening={setOpening} />}
            </Activity>
          );
        })}
      </div>
      <aside className="ob-stage" data-film={showsFilm || undefined}>
        {!added && (
          <Activity mode={showsFilm ? "visible" : "hidden"}>
            {/* Another language is another film: it starts over, with its own voice. */}
            <Film key={locale()} onFail={() => setFilm(false)} />
          </Activity>
        )}
        {!showsFilm && <Stage step={steps[at]} added={added} opening={opening} />}
      </aside>
    </main>
  );
}

const stepName = (s: SetupStep) => ({ language: t("Language"), theme: t("Theme"), agent: t("Agent"), identity: t("Git identity"), project: t("Project") })[s];

/** What the setup has done so far, as commits, and what the map it draws on means. */
function Stage({ step, added, opening }: { step: SetupStep; added: boolean; opening?: string }) {
  const nav = useNav();
  const cfg = useConfig().data!;
  const providers = useAiCatalog().data?.providers;
  const nameOf = (id?: string) => providers?.find((p) => p.info.id === id)?.info.name;
  // An agent answering its test is an agent at work.
  const testing = useMutationState({ filters: { mutationKey: ["ai.test"], status: "pending" }, select: (m) => (m.state.variables as { id?: string } | undefined)?.id })[0];
  const agent = nameOf(Object.entries(cfg.ai.providers).find(([id, c]) => cliOk(c) && id === cfg.ai.defaultProvider)?.[0] ?? Object.entries(cfg.ai.providers).find(([, c]) => cliOk(c))?.[0]);
  const commits = [
    agent && { id: "agent", subject: t("feat: {agent} joins the team", { agent }) },
    { id: "theme", subject: `style: ${resolveTheme(nav.themePref, nav.theme).name}` },
    !added && { id: "language", subject: t("feat: speak {language}", { language: new Intl.DisplayNames(locale(), { type: "language" }).of(locale()) ?? "" }) },
  ].filter((c) => !!c);
  return (
    // The first step only shows it without the film: nothing is chosen but the language yet.
    <SetupMap commits={step === "language" ? commits.slice(-1) : commits} working={nameOf(testing)} merged={opening !== undefined} opening={opening}>
      <p className="ob-say" key={step}>
        {step === "agent"
          ? t("An agent works on its own branch, in its own folder. Several can run at once while you keep coding.")
          : step === "project"
            ? t("Finished work merges back into main. Pick a project to see its own map here.")
            : t("This is your setup, drawn the way Gitnetix draws all work: a box is a branch, with its commits under it.")}
      </p>
    </SetupMap>
  );
}

/** One step: what it asks, over its buttons. The buttons keep their place from step to step. */
function Step({ title, lead, hero, children, foot }: { title: string; lead: ReactNode; hero?: ReactNode; children: ReactNode; foot: ReactNode }) {
  const id = useId();
  return (
    <section className="ob-step" aria-labelledby={id}>
      <div className="ob-body">
        <header className="ob-head">
          {hero}
          <h1 id={id}>{title}</h1>
          <p>{lead}</p>
        </header>
        {children}
      </div>
      <div className="ob-foot">{foot}</div>
    </section>
  );
}

/** Back, then what else the step offers, then its way on, focused as the step shows: Enter goes on. `busy`: pressed, and at work. */
function Foot({ back, main, onMain, busy, disabled, quiet, children }: { back?: () => void; main: string; onMain: () => void; busy?: boolean; disabled?: boolean; quiet?: boolean; children?: ReactNode }) {
  const button = useRef<HTMLButtonElement>(null);
  // Runs again each time its step shows (Activity). Never takes the focus from a field being typed in.
  useEffect(() => {
    if (!quiet && !(document.activeElement instanceof HTMLInputElement)) button.current?.focus({ preventScroll: true });
  }, [quiet]);
  return (
    <>
      {back && <button type="button" className="btn btn-md btn-ghost" onClick={back}>{t("Back")}</button>}
      <span className="grow" />
      {children}
      {/* Not `disabled` while busy: it would lose the focus Enter needs next. */}
      <button ref={button} type="button" className={`btn btn-md${quiet ? "" : " btn-primary"}`} aria-disabled={busy || undefined} disabled={disabled} onClick={() => !busy && onMain()}>
        {busy && <span className="spinner" />}
        {main}
      </button>
    </>
  );
}

function LanguageStep(s: Steps) {
  const lang = useLang();
  const setUi = useAction("ui.set", { invalidate: [["config"]] });
  // The name Git commits with: the first one, where names start with it.
  const name = useGitIdentity()?.name;
  const first = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(name ?? "") ? name : name?.split(" ")[0];
  return (
    <Step
      hero={<LogoBuild size={64} />}
      title={first ? t("Welcome, {name}", { name: first }) : t("Welcome to Gitnetix")}
      lead={t("Run your agents in parallel. See all their work in one place.")}
      foot={<Foot main={t("Continue")} onMain={s.next} />}
    >
      <section className="col" style={{ gap: 10 }}>
        <h2 className="label">{t("Language")}</h2>
        <LangCards value={lang} options={UI_LANGS} onChange={(v) => pick(v, (language) => setUi.mutate({ language }))} />
      </section>
    </Step>
  );
}

/** Where the website serves its film (website/public/film): <language>.mp4, .vtt and .webp. Allowed in the CSP's media-src (src-tauri/tauri.conf.json). */
const FILM = "https://gitnetix.app/film/";

/** The website's film in the interface language, playing while its step shows. Streamed: the six weigh 90 MB. `onFail`: offline, or no player for it. */
function Film({ onFail }: { onFail: () => void }) {
  const lang = locale();
  const video = useRef<HTMLVideoElement>(null);
  const playing = useRef(true);
  // Asked first, as in VideoPlayer: WebKitGTK without the GStreamer plugins for the format crashes its web process on a <video>.
  const [plays] = useState(() => document.createElement("video").canPlayType("video/mp4") !== "");
  // Not `autoPlay`: a hidden step would talk too. A browser that refuses sound before a click leaves the poster and its controls.
  useLayoutEffect(() => {
    const v = video.current;
    if (!v) return onFail();
    if (playing.current) v.play().catch(() => {});
    return () => {
      playing.current = !v.paused;
      v.pause();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!plays) return null;
  return (
    <section className="ob-film">
      <video
        ref={video}
        src={`${FILM}${lang}.mp4`}
        poster={`${FILM}${lang}.webp`}
        crossOrigin="anonymous"
        controls
        playsInline
        preload="none"
        width={1920}
        height={1080}
        aria-label={t("Discover Gitnetix in about 2 minutes")}
        onError={onFail}
      >
        <track kind="captions" src={`${FILM}${lang}.vtt`} srcLang={lang} label={UI_LANGS.find((l) => l.value === lang)?.label} />
      </video>
      <h2>{t("Discover Gitnetix in about 2 minutes")}</h2>
    </section>
  );
}

function ThemeStep(s: Steps) {
  return (
    <Step title={s.name ? t("Set up {profile}", { profile: s.name }) : t("Pick your theme")} lead={t("Each one shows right away. Every choice here can change later in Settings.")} foot={<Foot back={s.back} main={t("Continue")} onMain={s.next} />}>
      <ThemeChoices />
    </Step>
  );
}

/** Asked only when Git has no name or email on this computer: commits need both. */
function ProfileStep(s: Steps) {
  const active = useProfiles().active!;
  // The identity saved here, when Back led to this step again.
  const mine = useConfig().data?.profiles[0];
  const f = useProfileForm({ name: active.name, avatar: active.avatar, git: mine });
  const save = useAction<UserProfile>("userProfiles.save", { invalidate: [["config"]] });
  const go = () => (f.touched ? save.mutate({ id: active.id, name: active.name, git: f.git }, { onSuccess: s.next }) : s.next());
  const form = useRef<HTMLFormElement>(null);
  // Runs again each time the step shows (Activity).
  useEffect(() => form.current?.querySelector("input")?.focus(), []);
  return (
    <Step
      title={t("Your name on your commits")}
      lead={t("Git writes a name and an email on every commit, and this computer has none yet.")}
      foot={<Foot back={s.back} main={f.touched ? t("Continue") : t("Skip")} onMain={go} quiet={!f.touched} disabled={f.touched && !f.ready} busy={save.isPending} />}
    >
      <form
        ref={form}
        onSubmit={(e) => {
          e.preventDefault();
          if (!f.touched || f.ready) go();
        }}
      >
        {f.identity}
        {/* Enter in a field goes on: without one, a form of two fields sends nothing. */}
        <button type="submit" hidden />
      </form>
    </Step>
  );
}

/** Where each agent CLI is installed from. */
const INSTALL: Record<string, string> = {
  claude: "https://code.claude.com/docs/en/quickstart",
  codex: "https://learn.chatgpt.com/docs/codex/cli",
  gemini: "https://antigravity.google/download",
  copilot: "https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli",
  ollama: "https://ollama.com/download",
};

/** A provider whose CLI answered a test: agents only run through a CLI. */
const cliOk = (c?: ProviderConf | null) => !!c?.connected && c.method === "cli";

/** Whether an agent CLI answered a test. */
export const agentReady = (cfg: Config) => Object.values(cfg.ai.providers).some(cliOk);

/** Set once the user goes on without an agent: Agent setup is not asked again. */
const AGENT_SKIPPED = "onboarding.agentSkipped";
/** Whether Agent setup has nothing left to ask: an agent answered, or the user goes on without one. Until then the app opens on it. */
export const agentAnswered = (cfg: Config) => agentReady(cfg) || cfg.ui.view?.[AGENT_SKIPPED] === "1";

/** Agent setup on its own, at launch, for a profile past its first-run setup without an agent. */
export function AgentSetup({ onDone }: { onDone: () => void }) {
  return (
    <main className="ob" data-alone="">
      <div className="ob-side">
        <AgentStep next={onDone} />
      </div>
    </main>
  );
}

/** An agent CLI that answers, or none for now. The main button connects the one picked, then goes on, answered or not. */
function AgentStep(s: Steps) {
  const ai = useAiCatalog();
  const cat = ai.data;
  const cfg = useConfig().data!;
  const inv = [["ai"], ["config"]];
  const setMain = useAction("ai.setDefault", { invalidate: inv });
  const setMethod = useAction("ai.saveProvider", { invalidate: inv });
  const test = useAction("ai.test", { invalidate: inv });
  const signIn = useAction("ai.signIn", { success: t("Opened a terminal: sign in there, then come back") });
  const [, setSkipped] = useStoredFlag(AGENT_SKIPPED);
  const clis = cat?.providers.filter((p) => p.info.bin) ?? [];
  const found = clis.filter((p) => p.status?.cliPath);
  const [picked, setPicked] = useState<string>();
  // The main one, else the first found (Claude is the main one until told otherwise, found or not).
  const p = found.find((x) => x.info.id === picked) ?? found.find((x) => x.info.id === cat?.defaultProvider) ?? found[0];
  const busy = test.isPending || setMethod.isPending;
  // What the last test said, ahead of the config: "Connect" would come back for the time that one takes to be read again.
  const tested = (test.variables as { id: string } | undefined)?.id;
  const isOk = (x?: AiCatalog["providers"][number]) => cliOk(x?.conf) || (test.isSuccess && x?.info.id === tested);
  const ready = test.isSuccess || agentReady(cfg);
  // Agents need the CLI: a provider set up with an API key moves to it before the test, and back if the CLI fails.
  // mutateAsync: mutate's callbacks are dropped once the step is hidden, and the user can go on before the test ends.
  const connect = async (x: AiCatalog["providers"][number]) => {
    const id = x.info.id;
    const api = x.conf?.method === "api";
    try {
      if (api) await setMethod.mutateAsync({ id, method: "cli" });
      await test.mutateAsync({ id });
      if (cat?.defaultProvider !== id) setMain.mutate({ id });
    } catch {
      if (api) setMethod.mutate({ id, method: "api" });
    }
  };
  // Back from installing or signing in, in another window: the query's own refetch only follows the page's visibility.
  // One it was told to sign in to is tested again, without another press.
  const signing = useRef<string | undefined>(undefined);
  const onFocus = useRef(() => {});
  onFocus.current = () => {
    void ai.refetch();
    const x = found.find((f) => f.info.id === signing.current);
    signing.current = undefined;
    if (x && !busy) connect(x);
  };
  useEffect(() => {
    const check = () => onFocus.current();
    addEventListener("focus", check);
    return () => removeEventListener("focus", check);
  }, []);
  const skip = () => {
    setSkipped(true);
    s.next();
  };
  const missing = clis.filter((x) => !x.status?.cliPath && INSTALL[x.info.id]);
  return (
    <Step
      title={t("Connect your agent")}
      lead={t("It builds features on their own branches, and writes your commits, pull requests and release notes.")}
      foot={
        p && !isOk(p) && !busy ? (
          <Foot back={s.back} main={t("Connect")} onMain={() => connect(p)}>
            <button type="button" className="btn btn-md btn-ghost" onClick={ready ? s.next : skip}>{ready ? t("Continue") : t("Later")}</button>
          </Foot>
        ) : (
          // Goes on while it connects too: nothing to wait for, and a CLI that hangs is only given up on after 10 minutes.
          <Foot back={s.back} main={ready || busy ? t("Continue") : t("Continue without an agent")} quiet={!ready && !busy} onMain={ready ? s.next : skip} />
        )
      }
    >
      {!cat ? (
        <Loading />
      ) : (
        <>
          {found.length > 0 && (
            <div role="radiogroup" aria-label={t("Main agent")} className="col">
              {found.map((x) => {
                const { id, name, mono, bin } = x.info;
                const on = id === p?.info.id;
                const failed = test.isError && id === tested;
                return (
                  <div key={id} className="ob-agent">
                    <button
                      type="button"
                      className="radio-card"
                      role="radio"
                      aria-checked={on}
                      disabled={busy && !on}
                      onClick={() => {
                        if (busy) return;
                        setPicked(id);
                        if (isOk(x) && cat.defaultProvider !== id) setMain.mutate({ id });
                      }}
                    >
                      <span className="radio-dot" />
                      <span className="mono-badge">{mono}</span>
                      <span className="col" style={{ gap: 2, minWidth: 0 }}>
                        <span style={{ fontWeight: 500 }}>{name}</span>
                        {busy && on ? (
                          <span className="ob-state hint"><span className="spinner" />{t("Connecting…")}</span>
                        ) : isOk(x) ? (
                          <span className="ob-state c-add"><Icon name="check" size={12} />{t("Connected")}</span>
                        ) : failed ? (
                          <span className="ob-state c-warn">{t("It could not answer. Sign in, or try again.")}</span>
                        ) : x.status?.cliBin !== bin ? (
                          <span className="hint">{tx("Found {found}, not {wanted}", { found: <span className="mono">{x.status?.cliBin}</span>, wanted: <span className="mono">{bin}</span> })}</span>
                        ) : (
                          <span className="hint">{t("Found on this computer")}</span>
                        )}
                      </span>
                    </button>
                    {failed && (
                      <button type="button" className="btn btn-md" onClick={() => signIn.mutate({ id }, { onSuccess: () => (signing.current = id) })}>{t("Sign in")}</button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {missing.length > 0 && (
            <section className="col" style={{ gap: 10 }}>
              <h2 className="label">{found.length ? t("Works with these too") : t("Install one of these")}</h2>
              <div className="row wrap" style={{ margin: 0, gap: 8 }}>
                {missing.map((x) => (
                  <button key={x.info.id} type="button" className="btn btn-sm" data-tip={INSTALL[x.info.id]} onClick={() => openExternal(INSTALL[x.info.id])}>
                    {x.info.name}
                    <Icon name="external" size={12} />
                  </button>
                ))}
              </div>
              {!found.length && <span className="hint">{t("Come back here once it is installed: it shows up by itself.")}</span>}
            </section>
          )}
          <span className="hint">{t("Without one, Gitnetix still does branches, commits, merges and conflicts. API keys and a model per task: Settings › AI setup.")}</span>
        </>
      )}
    </Step>
  );
}

/** The first project: one the user's tools know, or another folder. Its map takes the setup's place. */
function ProjectStep({ back, onOpening }: { back: () => void; onOpening: (name?: string) => void }) {
  const nav = useNav();
  const qc = useQueryClient();
  const { recent, found, ready } = useOffers();
  const end = useAction("ui.set", { invalidate: [["config"]] });
  const finish = () => {
    void saveView(qc, GET_STARTED, "1");
    end.mutate({ onboarding: false });
  };
  const [name, setName] = useState<string>();
  const open = async (r: Project[]) => {
    const p = r[0];
    if (!p) return;
    setName(p.name);
    // Its whole map for the first frame, while the setup's branch merges. A big repository opens on its branches alone, the rest coming in after.
    const read = (key: string, quick?: boolean) => qc.prefetchQuery({ queryKey: [key, p.id], queryFn: () => rpc("workspace.overview", { projectId: p.id, quick }) });
    await read("overviewQuick", true);
    await Promise.race([read("overview"), new Promise((ok) => setTimeout(ok, 1500))]);
    morph("arrive", () => {
      nav.setProject(p.id);
      nav.go({ name: "workspace" });
      // In here: before, the page for no project would show in between.
      finish();
    });
  };
  const add = useAddProjects(open);
  // Kept as it is once one is picked: an added project leaves the list, and this step stays until its map is read.
  const listed = useRef([...recent, ...found]);
  if (!add.busy && !name) listed.current = [...recent, ...found];
  const offers = listed.current;
  // The branch merges as soon as a project is on its way in, and comes back if it can't be added.
  useEffect(() => onOpening(name ?? (add.busy ? "" : undefined)), [name, add.busy]); // eslint-disable-line react-hooks/exhaustive-deps
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus({ preventScroll: true }), [ready]);
  return (
    <Step
      title={t("Open your first project")}
      lead={offers.length ? t("Pick up where you left off: these are the repositories your editors and agents opened last.") : t("Add a local Git repository, or clone one.")}
      foot={<Foot back={back} main={t("Later")} quiet onMain={finish} />}
    >
      {!ready ? <Loading /> : offers.length > 0 && <div className="col" style={{ gap: 12 }}><Offers rows={offers} busy={add.busy || !!name} onPick={(r) => add.addPaths([r.path])} first={first} /></div>}
      {ready && <AddFolders add={add} into="~" slim={offers.length > 0} />}
      {add.dialogs}
    </Step>
  );
}
