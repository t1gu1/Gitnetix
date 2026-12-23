import { useAction, useConfig } from "../api/hooks";
import { t, tx } from "../i18n";
import { endForkAsk, useForkAsk, type ForkAsk } from "../lib/forkAsk";
import { useNav } from "../lib/nav";
import { DeviceSignIn } from "../screens/Connections";
import { Modal } from "./ui";

/** Offers a fork when GitHub refused a push to origin (a clone of someone else's project): forks it to the user's
 * account, pushes the branch there, then says a pull request can propose it to the original project. */
export function ForkPush() {
  const ask = useForkAsk();
  if (!ask) return null;
  return <ForkForm key={`${ask.projectId}:${ask.branch}`} {...ask} />;
}

function ForkForm({ projectId, branch, repo }: ForkAsk) {
  const nav = useNav();
  const signedIn = !!useConfig().data?.integrations.githubConnected;
  const fork = useAction<{ fork: string }>("workspace.pushToFork", { invalidate: [["overview", projectId], ["commits", projectId], ["prs", projectId]] });
  const close = () => !fork.isPending && endForkAsk();
  const done = fork.data?.fork;
  const b = <span className="mono">{branch}</span>;

  if (done) {
    return (
      <Modal
        title={t("Pushed to your fork")}
        sub={tx("{branch} is on {fork}", { branch: b, fork: <span className="mono">{done}</span> })}
        onClose={close}
        width={460}
        footer={
          <>
            <button className="btn btn-md" onClick={close}>{t("Close")}</button>
            {nav.projectId === projectId && (
              <button
                className="btn btn-md btn-primary"
                autoFocus
                onClick={() => {
                  endForkAsk();
                  nav.selectBranch(branch);
                  nav.go({ name: "prs" });
                }}
              >
                {t("Open a pull request")}
              </button>
            )}
          </>
        }
      >
        <p style={{ margin: 0, lineHeight: 1.55 }}>
          {tx("To propose your commits to {repo}, open a pull request from your fork, now or whenever you want. Later pushes of {branch} go to your fork.", { repo: <span className="mono">{repo}</span>, branch: b })}
        </p>
      </Modal>
    );
  }
  return (
    <Modal
      title={t("Fork {repo}?", { repo })}
      sub={t("GitHub refused the push: you can't push to this repository")}
      onClose={close}
      width={460}
      footer={
        <>
          <button className="btn btn-md btn-primary" autoFocus disabled={!signedIn || fork.isPending} onClick={() => fork.mutate({ projectId, branch })}>
            {fork.isPending && <span className="spinner" />}
            {fork.isPending ? t("Forking and pushing…") : t("Fork and push")}
          </button>
        </>
      }
    >
      <div className="col" style={{ gap: 12 }}>
        <p style={{ margin: 0, lineHeight: 1.55 }}>
          {tx("Gitnetix can fork {repo} to your GitHub account and push {branch} to your fork instead. A fork you already have is used as it is.", { repo: <span className="mono">{repo}</span>, branch: b })}
        </p>
        <p className="hint" style={{ margin: 0 }}>{t("After that, you can open a pull request to propose your commits to {repo}, if you want.", { repo })}</p>
        {!signedIn && (
          <>
            <span className="hint">{t("Forking needs your GitHub sign-in:")}</span>
            <DeviceSignIn method="github" name="GitHub" site="GitHub" />
          </>
        )}
      </div>
    </Modal>
  );
}
