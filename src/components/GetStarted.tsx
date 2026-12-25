import { useAgents, useConfig } from "../api/hooks";
import { t } from "../i18n";
import { useNav } from "../lib/nav";
import { useStoredFlag } from "../lib/stored";
import { agentReady, GET_STARTED } from "../screens/Onboarding";
import { Icon } from "./Icon";

/** On the first map after the first-run setup: what is worth doing next, each a click away and ticked once done. Gone with the last one, or closed. */
export function GetStarted() {
  const nav = useNav();
  const cfg = useConfig().data;
  const [on, setOn] = useStoredFlag(GET_STARTED);
  const started = useAgents((list) => list.length > 0).data;
  if (!on || !cfg) return null;
  const i = cfg.integrations;
  const steps: { label: string; tip?: string; done: boolean; run?: () => void }[] = [
    { label: t("Open your first project"), done: true },
    agentReady(cfg)
      ? { label: t("Start an agent on its own branch"), done: !!started, run: () => nav.openNewItem() }
      : { label: t("Connect your agent"), done: false, run: () => nav.go({ name: "menu", section: "ai" }) },
    { label: t("Connect your Git provider"), tip: t("GitHub, Azure DevOps, GitLab, Bitbucket or Gitea, to open pull requests, read reviews and publish releases. Tokens go to your OS keychain."), done: i.githubConnected || i.azureConnected || i.gitlab.connected || i.bitbucket.connected || i.gitea.connected, run: () => nav.go({ name: "menu", section: "git" }) },
    { label: t("Connect Jira, Trello, Asana or Linear"), tip: t("Your tickets show in Tickets, linked to their branch and release."), done: i.jira.length + i.trello.length + i.asana.length + i.linear.length > 0, run: () => nav.go({ name: "menu", section: "tools" }) },
  ];
  const done = steps.filter((s) => s.done).length;
  if (done === steps.length) return null;
  return (
    <section className="get-started" aria-label={t("Get started")}>
      <header>
        <h2 className="label">{t("Get started")}</h2>
        <span className="mono faint">{done}/{steps.length}</span>
        <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={t("Close")} data-tip={t("Close")} onClick={() => setOn(false)}>
          <Icon name="close" size={12} />
        </button>
      </header>
      <ul>
        {steps.map((s) => (
          <li key={s.label} data-done={s.done || undefined}>
            <button type="button" disabled={s.done} data-tip={s.done ? undefined : s.tip} onClick={s.run}>
              <i>{s.done && <Icon name="check" size={10} />}</i>
              <span>{s.label}</span>
              {!s.done && <Icon name="chevronRight" size={12} />}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
