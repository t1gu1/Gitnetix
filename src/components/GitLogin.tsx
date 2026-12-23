import { useState } from "react";

import { useAction, useConfig } from "../api/hooks";
import { t } from "../i18n";
import { endGitLogin, useGitLoginAsk } from "../lib/gitLogin";
import { DeviceSignIn } from "../screens/Connections";
import { Modal } from "./ui";

/** Asks for the login git needs to sign in to an HTTPS host, keeps it in the keychain, then runs again what failed. */
export function GitLogin() {
  const ask = useGitLoginAsk();
  if (!ask) return null;
  return <LoginForm key={ask.host} host={ask.host} refused={ask.refused} />;
}

function LoginForm({ host, refused }: { host: string; refused: boolean }) {
  const cfg = useConfig().data;
  const [username, setUsername] = useState("");
  const [token, setToken] = useState("");
  const save = useAction("git.saveLogin");
  const github = host === "github.com";
  const close = () => !save.isPending && endGitLogin(false);
  return (
    <Modal
      title={t("Sign in to {name}", { name: host })}
      sub={refused ? t("{host} refused the login git gave it", { host }) : t("Git needs a login to reach it over HTTPS")}
      onClose={close}
      width={460}
      footer={
        <>
          <button className="btn btn-md btn-primary" type="submit" form="git-login" disabled={!username.trim() || !token.trim() || save.isPending}>
            {save.isPending && <span className="spinner" />}
            {t("Save and try again")}
          </button>
        </>
      }
    >
      <form
        id="git-login"
        className="col"
        style={{ gap: 12 }}
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ host, username, token }, { onSuccess: () => endGitLogin(true) });
        }}
      >
        {github && !cfg?.integrations.githubConnected && (
          <>
            <DeviceSignIn method="github" name="GitHub" site="GitHub" onDone={() => endGitLogin(true)} />
            <span className="hint">{t("Or use a personal access token:")}</span>
          </>
        )}
        <div className="field">
          <label htmlFor="git-login-user">{t("Username")}</label>
          <input id="git-login-user" className="input" autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="git-login-token">{github ? t("Personal access token") : t("Access token or password")}</label>
          <input id="git-login-token" type="password" className="input mono" autoComplete="current-password" placeholder={github ? "github_pat_…" : undefined} value={token} onChange={(e) => setToken(e.target.value)} />
          <span className="hint">
            {github
              ? t("A classic token with the repo scope, or a fine-grained one with Contents read and write. Kept in your OS keychain, for every repository on {host}.", { host })
              : t("GitLab and Bitbucket take an access token or an app password here. Kept in your OS keychain, for every repository on {host}.", { host })}
          </span>
        </div>
      </form>
    </Modal>
  );
}
