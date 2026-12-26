import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";

import { useAction } from "../api/hooks";
import { isLocal, openExternal, rpc } from "../api/transport";
import type { Config, JiraConn } from "../api/types";
import { MenuChoice } from "../components/AgentPicker";
import { Icon } from "../components/Icon";
import { SheetBox, SheetGrid, SheetKey, SheetLabel, SheetLink, SheetRow } from "../components/Sheet";
import { Confirm } from "../components/ui";
import { t, tn, tx } from "../i18n";
import { copyToClipboard, toast, writeClipboard } from "../lib/toast";

const JIRA_TOKENS = "https://id.atlassian.com/manage-profile/security/api-tokens";

/* Git providers, ticket trackers and the companion: the settings pages that connect Gitnetix to other services and devices. */

type DeviceCode = { deviceCode: string; userCode: string; verificationUri: string; interval: number; expiresIn: number };

/** "Sign in with GitHub / Azure DevOps / GitLab": show a code, open the provider's page to enter it, poll until it hands over a token.
 * `params`: a self-managed GitLab's server and OAuth app. `small`: a row's short Sign in, whose code then shows on a line of its own under the row. */
export function DeviceSignIn({ method, name, site, params, onDone, small }: { method: "github" | "azure" | "gitlab" | "account"; name: string; site: string; params?: Record<string, string>; onDone?: () => void; small?: boolean }) {
  const qc = useQueryClient();
  const [code, setCode] = useState<DeviceCode | null>(null);
  // The code reached the clipboard: by itself (a phone browser may refuse that), or by a click on it.
  const [copied, setCopied] = useState(false);
  const start = useAction<DeviceCode>(`${method}.signInStart`);
  // A ref: a new callback each render must not restart the polling.
  const done = useRef(onDone);
  done.current = onDone;
  // A string, so a new params object on each render doesn't restart the polling.
  const extra = JSON.stringify(params ?? {});
  useEffect(() => {
    if (!code) return;
    let interval = code.interval;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const deadline = Date.now() + code.expiresIn * 1000;
    const tick = async () => {
      try {
        const r = await rpc<{ status: string; interval?: number; user?: string | null }>(`${method}.signInPoll`, { ...JSON.parse(extra), deviceCode: code.deviceCode });
        if (stopped) return;
        if (r.status === "done") {
          setCode(null);
          qc.invalidateQueries({ queryKey: ["config"] });
          qc.invalidateQueries({ queryKey: ["prs"] });
          toast(r.user ? t("Signed in to {host} as {user}", { host: name, user: r.user }) : t("{host} connected", { host: name }), "ok");
          done.current?.();
          return;
        }
        if (r.interval) interval = r.interval;
        if (Date.now() > deadline) throw new Error(t("The sign-in code expired — start again"));
        timer = setTimeout(tick, interval * 1000);
      } catch (e) {
        if (stopped) return;
        setCode(null);
        toast((e as Error).message, "error");
      }
    };
    timer = setTimeout(tick, interval * 1000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [code, qc, method, name, extra]);

  if (!code)
    return (
      <div>
        <button
          type="button"
          className={small ? "btn btn-sm conn-go" : "btn btn-primary"}
          aria-label={small ? t("Sign in with {host}", { host: name }) : undefined}
          disabled={start.isPending}
          onClick={() =>
            start.mutate(JSON.parse(extra), {
              onSuccess: (c) => {
                setCode(c);
                setCopied(false);
                writeClipboard(c.userCode).then(() => setCopied(true), () => {});
                openExternal(c.verificationUri);
              },
            })
          }
        >
          {start.isPending ? t("Opening {site}…", { site }) : small ? t("Sign in") : t("Sign in with {host}", { host: name })}
        </button>
      </div>
    );
  return (
    <div className="col conn-wait" style={{ gap: 8 }}>
      <span className="hint">
        {copied ? t("Enter this code on {site} (copied to your clipboard), then authorize Gitnetix.", { site }) : t("Enter this code on {site} (click it to copy it), then authorize Gitnetix.", { site })}
        {method === "github" && ` ${t("For organization repos, click Grant or Request next to each organization.")}`} {t("Waiting…")}
      </span>
      <div className="row" style={{ gap: 8 }}>
        <button type="button" className="btn mono" style={{ fontSize: 18, letterSpacing: 2 }} title={t("Copy code")} onClick={() => copyToClipboard(code.userCode).then(setCopied)}>
          {code.userCode}
        </button>
        <button type="button" className="btn" onClick={() => openExternal(code.verificationUri)}>{t("Open {site}", { site })}</button>
        <button type="button" className="btn" onClick={() => setCode(null)}>{t("Cancel")}</button>
      </div>
    </div>
  );
}

/** A page's first line: what the page is for, and where its tokens go. */
function PageLead({ children }: { children: ReactNode }) {
  return (
    <div className="conn-lead">
      <p className="hint">{children}</p>
      <span className="hint conn-keychain">
        <Icon name="lock" size={12} />
        {t("Tokens stay in your OS keychain")}
      </span>
    </div>
  );
}

/** A connected account's head: its name, who is signed in, and Disconnect. Its facts follow as rows. */
function Account({ name, user, onDisconnect }: { name: string; user?: string | null; onDisconnect: () => void }) {
  return (
    <div className="conn-acct">
      <span className="col grow" style={{ gap: 2, minWidth: 0 }}>
        <strong>{name}</strong>
        <span className="c-add conn-who ellipsis">{user ? t("Signed in as {user}", { user }) : t("Connected · token in keychain")}</span>
      </span>
      <button className="btn btn-sm" onClick={onDisconnect}>{t("Disconnect")}</button>
    </div>
  );
}

/** A setting changed under its row: its value, then its editor while the row is open. */
function EditRow({ label, tip, value, none, mono, open, onToggle, children }: { label: string; tip?: string; value?: ReactNode; none?: boolean; mono?: boolean; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <>
      <button type="button" className="sheet-row sheet-link" data-tip={tip} aria-expanded={open} onClick={onToggle}>
        <SheetKey label={label} tip={tip} />
        {value != null && <span className={`sheet-v${mono ? " mono" : ""}${none ? " none" : ""}`}>{value}</span>}
        <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
      </button>
      {open && children}
    </>
  );
}

/** A form's last line: Cancel, then its one loud button. */
function Acts({ label, disabled, onCancel }: { label: string; disabled: boolean; onCancel?: () => void }) {
  return (
    <div className="conn-acts">
      {onCancel && (
        <button type="button" className="btn btn-sm" onClick={onCancel}>
          {t("Cancel")}
        </button>
      )}
      <button className="btn btn-primary" disabled={disabled}>
        {label}
      </button>
    </div>
  );
}

export function GitProviders({ cfg }: { cfg: Config }) {
  return (
    <>
      <PageLead>{t("Used to open PRs, read reviews and publish releases.")}</PageLead>
      <GitHosts cfg={cfg} />
      <p className="hint conn-note">{t("GitHub issues and project boards come through the GitHub account: no ticket tracker needed.")}</p>
    </>
  );
}

const HOST_KINDS = ["github", "azure", "gitlab", "bitbucket", "gitea"] as const;

/** Every git host in one box: the connected accounts with their facts, then the others with their sign-in. Also in the first-run setup. */
export function GitHosts({ cfg }: { cfg: Config }) {
  const i = cfg.integrations;
  const on = (k: (typeof HOST_KINDS)[number]) => (k === "github" ? i.githubConnected : k === "azure" ? i.azureConnected : i[k].connected);
  const connected = HOST_KINDS.filter(on);
  const others = HOST_KINDS.filter((k) => !on(k));
  const host = (k: (typeof HOST_KINDS)[number]) => (k === "github" ? <GitHubHost key={k} cfg={cfg} /> : k === "azure" ? <AzureHost key={k} cfg={cfg} /> : <HostRow key={k} kind={k} cfg={cfg} />);
  const col = (label: string, list: (typeof HOST_KINDS)[number][]) =>
    list.length > 0 && (
      <div className="sheet-col">
        <SheetLabel>{label}</SheetLabel>
        {list.map(host)}
      </div>
    );
  return (
    <SheetBox className="conn-box" title={t("Accounts")} sub={tn(connected.length, "{n} of {total} connected", "{n} of {total} connected", { total: HOST_KINDS.length })}>
      <div className={`sheet-cols${connected.length && others.length ? "" : " conn-solo"}`}>
        {col(t("accounts|Connected"), connected)}
        {col(t("accounts|Not connected"), others)}
      </div>
    </SheetBox>
  );
}

/** GitHub: signed in with a device code, or a personal access token (with a GitHub Enterprise server's API base). */
function GitHubHost({ cfg }: { cfg: Config }) {
  const i = cfg.integrations;
  const [token, setToken] = useState("");
  const [api, setApi] = useState(i.githubApi ?? "");
  const [open, setOpen] = useState(false);
  const save = useAction("integrations.save", { invalidate: [["config"], ["prs"]], success: t("{host} connected", { host: "GitHub" }) });
  const disc = useAction("integrations.disconnect", { invalidate: [["config"], ["prs"]], success: t("{host} disconnected", { host: "GitHub" }) });
  const on = i.githubConnected;
  const form = (
    <form
      className="conn-open conn-fields"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({ kind: "github", token, config: { apiBase: api } }, { onSuccess: () => { setToken(""); setOpen(false); } });
      }}
    >
      <div className="field">
        <label htmlFor="gh-token">{on ? t("Replace token") : t("Personal access token")}</label>
        <input id="gh-token" type="password" className="input mono" placeholder="github_pat_…" value={token} onChange={(e) => setToken(e.target.value)} />
        <span className="hint">{t("Fine-grained token with Pull requests, Contents, Commit statuses (read) and Issues permissions on your repos.")}</span>
      </div>
      <div className="field">
        <label htmlFor="gh-api">{t("API base")} <span className="faint" style={{ fontWeight: 400 }}>{t("GitHub Enterprise only")}</span></label>
        <input id="gh-api" className="input mono" placeholder="https://github.example.com/api/v3" value={api} onChange={(e) => setApi(e.target.value)} />
      </div>
      <Acts label={on ? t("Save") : t("Connect")} disabled={!token && !on} onCancel={() => setOpen(false)} />
    </form>
  );
  if (on)
    return (
      <>
        <Account name="GitHub" user={i.githubUser} onDisconnect={() => disc.mutate({ kind: "github" })} />
        <SheetRow label={t("API base")} tip={t("GitHub Enterprise only: the API address of your own server. Empty for github.com.")}>
          <span className={`sheet-v mono${i.githubApi ? "" : " none"}`}>{i.githubApi || "api.github.com"}</span>
        </SheetRow>
        {i.githubUser && (
          // The OAuth app's page on github.com (client ID from crates/core/src/providers/github_auth.rs), where each organization grants or requests access.
          <button type="button" className="sheet-row sheet-link" data-tip={t("Grant or request access to your organizations' repos")} onClick={() => openExternal("https://github.com/settings/connections/applications/Ov23liwKERI7iyaZzzMf")}>
            <SheetKey label={t("Organization access")} tip={t("Grant or request access to your organizations' repos")} />
            <span className="sheet-v">{t("On github.com")}</span>
            <Icon name="external" size={12} />
          </button>
        )}
        <EditRow label={t("Replace with a personal access token")} open={open} onToggle={() => setOpen(!open)}>
          {form}
        </EditRow>
      </>
    );
  return (
    <>
      <div className="sheet-row conn-row">
        <SheetKey label="GitHub" />
        <button type="button" className="btn btn-sm" aria-expanded={open} data-tip={t("Use a personal access token or GitHub Enterprise")} onClick={() => setOpen(!open)}>
          {t("Token or Enterprise")}
        </button>
        <DeviceSignIn small method="github" name="GitHub" site="GitHub" />
      </div>
      {open && form}
    </>
  );
}

/** Azure DevOps: signed in with a device code, or a personal access token and the organization. */
function AzureHost({ cfg }: { cfg: Config }) {
  const i = cfg.integrations;
  const [token, setToken] = useState("");
  const [org, setOrg] = useState("");
  const [open, setOpen] = useState(false);
  const save = useAction("integrations.save", { invalidate: [["config"]], success: t("{host} connected", { host: "Azure DevOps" }) });
  const disc = useAction("integrations.disconnect", { invalidate: [["config"]], success: t("{host} disconnected", { host: "Azure DevOps" }) });
  const on = i.azureConnected;
  const form = (
    <form
      className="conn-open conn-fields"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({ kind: "azure", token, config: { org } }, { onSuccess: () => { setToken(""); setOpen(false); } });
      }}
    >
      <div className="field">
        <label htmlFor="az-token">{on ? t("Replace token") : t("Personal access token")}</label>
        <input id="az-token" type="password" className="input mono" value={token} onChange={(e) => setToken(e.target.value)} />
        <span className="hint">{t("Token with the Code (Read & write) scope, to read and act on pull requests.")}</span>
      </div>
      <div className="field">
        <label htmlFor="az-org">{t("Organization")}</label>
        <input id="az-org" className="input mono" placeholder="https://dev.azure.com/your-org" value={org} onChange={(e) => setOrg(e.target.value)} />
      </div>
      <Acts label={on ? t("Save") : t("Connect")} disabled={!token || !org.trim() || save.isPending} onCancel={() => setOpen(false)} />
    </form>
  );
  if (on)
    return (
      <>
        <Account name="Azure DevOps" user={i.azureUser} onDisconnect={() => disc.mutate({ kind: "azure" })} />
        <EditRow label={t("Replace with a personal access token")} open={open} onToggle={() => setOpen(!open)}>
          {form}
        </EditRow>
      </>
    );
  return (
    <>
      <div className="sheet-row conn-row">
        <SheetKey label="Azure DevOps" />
        <button type="button" className="btn btn-sm" aria-expanded={open} data-tip={t("Use a personal access token")} onClick={() => setOpen(!open)}>
          {t("Token")}
        </button>
        <DeviceSignIn small method="azure" name="Azure DevOps" site="Microsoft" />
      </div>
      {open && form}
    </>
  );
}

/** Where a Gitea server sends the browser back after sign-in; any port is allowed on 127.0.0.1. */
const GITEA_REDIRECT = "http://127.0.0.1/callback";

/** What differs between the GitLab, Bitbucket and Gitea rows; `alt`: the button opening the token form, and its full sentence. */
// A function, not a constant: its text is translated while the page renders.
const hosts = () => ({
  gitlab: {
    alt: [t("Self-managed or token"), t("Use a self-managed GitLab or a personal access token")],
    name: "GitLab",
    server: "https://gitlab.example.com",
    token: t("Personal access token with the api scope."),
    app: t("Register it on your server under Edit profile › Applications: untick Confidential, tick Device authorization grant and the api scope (any redirect URI)."),
  },
  bitbucket: {
    alt: [t("API token"), t("Use an API token")],
    name: "Bitbucket",
    server: "",
    token: t("API token with the read:user, read:repository, read:pullrequest and write:pullrequest scopes."),
    app: "",
  },
  gitea: {
    alt: [t("Server and token"), t("Your own Gitea server, then sign in or paste a token")],
    name: "Gitea",
    server: "https://gitea.example.com",
    token: t("Access token with read and write on repository and read on user."),
    app: t("Register it on your server under Settings › Applications › OAuth2 applications, Confidential client unticked, with this redirect URI:"),
  },
});

/** A GitLab, Bitbucket or Gitea account: sign in, or paste a token. GitLab and Gitea also on your own server, Gitea always. */
function HostRow({ kind, cfg }: { kind: keyof ReturnType<typeof hosts>; cfg: Config }) {
  const h = cfg.integrations[kind];
  const meta = hosts()[kind];
  const [open, setOpen] = useState(false);
  const [server, setServer] = useState(h.url ?? "");
  const [clientId, setClientId] = useState(h.clientId ?? "");
  const [token, setToken] = useState("");
  const [email, setEmail] = useState("");
  const save = useAction("integrations.save", { invalidate: [["config"], ["prs"]], success: t("{host} connected", { host: meta.name }) });
  const disc = useAction("integrations.disconnect", { invalidate: [["config"], ["prs"]], success: t("{host} disconnected", { host: meta.name }) });
  const url = server.trim().replace(/\/+$/, "");
  const app = clientId.trim();
  // gitlab.com and bitbucket.org have built-in apps; a server of your own needs one registered there.
  const own = kind !== "bitbucket" && !!url;
  const site = url.replace(/^https?:\/\//, "");
  if (h.connected)
    return (
      <>
        <Account name={meta.name} user={h.user} onDisconnect={() => disc.mutate({ kind })} />
        {h.url && (
          <SheetRow label={t("Server")}>
            <span className="sheet-v mono">{h.url.replace(/^https?:\/\//, "")}</span>
          </SheetRow>
        )}
      </>
    );
  return (
    <>
      <div className="sheet-row conn-row">
        <SheetKey label={meta.name} />
        <button type="button" className="btn btn-sm" aria-expanded={open} data-tip={meta.alt[1]} onClick={() => setOpen(!open)}>
          {meta.alt[0]}
        </button>
        {kind === "gitlab" && !own && <DeviceSignIn small method="gitlab" name="GitLab" site="GitLab" />}
        {kind === "bitbucket" && <BrowserSignIn small method="bitbucket" label={t("Sign in with {host}", { host: "Bitbucket" })} name="Bitbucket" keys={["config", "prs"]} />}
      </div>
      {open && (
        <div className="conn-open conn-fields">
          {kind !== "bitbucket" && (
            <div className="field">
              <label htmlFor={`${kind}-server`}>
                {t("Server")} {kind === "gitlab" && <span className="faint" style={{ fontWeight: 400 }}>{t("self-managed only")}</span>}
              </label>
              <input id={`${kind}-server`} className="input mono" placeholder={meta.server} value={server} onChange={(e) => setServer(e.target.value)} />
            </div>
          )}
          {own && (
            <div className="field">
              <label htmlFor={`${kind}-app`}>{t("OAuth application ID")} <span className="faint" style={{ fontWeight: 400 }}>{t("to sign in")}</span></label>
              <input id={`${kind}-app`} className="input mono" value={clientId} onChange={(e) => setClientId(e.target.value)} />
              <span className="hint">
                {meta.app}
                {kind === "gitea" && (
                  <>
                    {" "}
                    <button type="button" className="btn btn-ghost btn-sm mono" data-tip={t("Copy")} onClick={() => copyToClipboard(GITEA_REDIRECT)}>{GITEA_REDIRECT}</button>
                  </>
                )}
              </span>
            </div>
          )}
          {own && app && (kind === "gitlab" ? (
            <DeviceSignIn method="gitlab" name="GitLab" site={site} params={{ url, clientId: app }} />
          ) : (
            <BrowserSignIn method="gitea" label={t("Sign in with {host}", { host: "Gitea" })} name="Gitea" keys={["config", "prs"]} params={{ url, clientId: app }} />
          ))}
          <form
            className="conn-fields"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate({ kind, token, config: { url, email } }, { onSuccess: () => setToken("") });
            }}
          >
            {kind === "bitbucket" && (
              <div className="field">
                <label htmlFor="bitbucket-email">{t("Atlassian account email")}</label>
                <input id="bitbucket-email" type="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} />
                <span className="hint">{t("Leave it empty for a workspace or repository access token.")}</span>
              </div>
            )}
            <div className="field">
              <label htmlFor={`${kind}-token`}>{kind === "bitbucket" ? t("API token") : t("Personal access token")}</label>
              <input id={`${kind}-token`} type="password" className="input mono" value={token} onChange={(e) => setToken(e.target.value)} />
              <span className="hint">{meta.token}</span>
            </div>
            <Acts label={t("Connect")} disabled={!token.trim() || (kind === "gitea" && !url) || save.isPending} onCancel={() => setOpen(false)} />
          </form>
        </div>
      )}
    </>
  );
}

/** Browser sign-in: the host (Atlassian, Trello, Asana, Linear, Bitbucket, Gitea) redirects back to a listener the app opens on this computer.
 * `keys`: queries to refetch once signed in; `params`: a Gitea server and OAuth app; `small`: a row's short Sign in. */
function BrowserSignIn({ method, label, name, keys, params, onDone, small }: { method: "jira" | "trello" | "asana" | "linear" | "bitbucket" | "gitea"; label: string; name: string; keys: string[]; params?: Record<string, string>; onDone?: () => void; small?: boolean }) {
  const qc = useQueryClient();
  const [waiting, setWaiting] = useState(false);
  const attempt = useRef(0);
  const signIn = async () => {
    const mine = ++attempt.current;
    setWaiting(true);
    try {
      const { url } = await rpc<{ url: string }>(`${method}.signInStart`, params);
      await openExternal(url);
      const r = await rpc<{ user?: string | null }>(`${method}.signInFinish`);
      if (mine !== attempt.current) return;
      for (const key of keys) qc.invalidateQueries({ queryKey: [key] });
      toast(r.user ? t("Signed in to {host} as {user}", { host: name, user: r.user }) : t("{host} connected", { host: name }), "ok");
      onDone?.();
    } catch (e) {
      if (mine === attempt.current) toast((e as Error).message, "error");
    } finally {
      if (mine === attempt.current) setWaiting(false);
    }
  };
  return waiting ? (
    <div className="row conn-wait" style={{ gap: 10 }}>
      <span className="spinner" />
      <span className="muted grow">{t("Finish signing in in your browser…")}</span>
      <button type="button" className="btn btn-sm" onClick={() => signIn()}>{t("Open again")}</button>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => {
          attempt.current++;
          setWaiting(false);
        }}
      >
        {t("Cancel")}
      </button>
    </div>
  ) : (
    <div>
      <button type="button" className={small ? "btn btn-sm conn-go" : "btn btn-primary"} aria-label={small ? label : undefined} onClick={() => signIn()}>{small ? t("Sign in") : label}</button>
    </div>
  );
}

const tokensLink = (
  <a href={JIRA_TOKENS} onClick={(e) => { e.preventDefault(); openExternal(JIRA_TOKENS); }}>{JIRA_TOKENS}</a>
);

function input(id: string, label: string, value: string, set: (v: string) => void, opts: { type?: string; ph?: string; hint?: ReactNode } = {}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} className="input" type={opts.type ?? "text"} placeholder={opts.ph} value={value} onChange={(e) => set(e.target.value)} />
      {opts.hint && <span className="hint">{opts.hint}</span>}
    </div>
  );
}

const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

/** Ticks among `options`; none ticked means all of them. */
function Checks({ label, hint, options, value, onChange }: { label: string; hint: string; options: { value: string; label: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const shown = options.filter((o) => !term || o.label.toLowerCase().includes(term));
  return (
    <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend style={{ padding: 0, marginBottom: 6 }}>{label}</legend>
      <input className="input" type="search" data-no-mic aria-label={label} placeholder={t("Search")} value={search} onChange={(e) => setSearch(e.target.value)} style={{ marginBottom: 6 }} />
      <div className="col" style={{ gap: 2, maxHeight: 200, overflowY: "auto" }}>
        {shown.map((o) => (
          <label key={o.value} className="check">
            <input type="checkbox" checked={value.includes(o.value)} onChange={() => onChange(toggle(value, o.value))} />
            <span>{o.label}</span>
          </label>
        ))}
        {shown.length === 0 && <span className="faint" style={{ fontSize: 12 }}>{t("No match.")}</span>}
      </div>
      <span className="hint">{hint}</span>
    </fieldset>
  );
}

/** Which Gitnetix projects show a connection's tickets; nothing to pick before the first project. */
function RepoChecks({ cfg, value, onChange }: { cfg: Config; value: string[]; onChange: (v: string[]) => void }) {
  if (!cfg.projects.length) return null;
  return (
    <Checks
      label={t("Show in these projects")}
      hint={t("None ticked = every project.")}
      options={cfg.projects.map((p) => ({ value: p.id, label: p.name }))}
      value={value}
      onChange={onChange}
    />
  );
}

/** One Jira connection as a box of rows, each changed under it, or the box adding a new one when `conn` is missing. */
function JiraConnection({ cfg, conn, onDone }: { cfg: Config; conn?: JiraConn; onDone?: () => void }) {
  const save = useAction<{ user?: string | null }>("integrations.save", { invalidate: [["config"], ["tickets"], ["jiraAuth"], ["jiraProjects"]], success: (r) => (r.user ? t("Connected as {user}", { user: r.user }) : t("Saved")) });
  const disc = useAction("integrations.disconnect", { invalidate: [["config"], ["tickets"]] });
  // A saved config is not enough: the token may have expired or been revoked since.
  const auth = useQuery({
    queryKey: ["jiraAuth", conn?.id],
    queryFn: () => rpc<{ user?: string | null }>("integrations.checkJira", { id: conn!.id }),
    enabled: !!conn,
    retry: false,
    staleTime: 60_000,
  });
  const projects = useQuery({
    queryKey: ["jiraProjects", conn?.id],
    queryFn: () => rpc<{ key: string; name: string }[]>("jira.projects", { id: conn!.id }),
    enabled: auth.isSuccess,
    staleTime: 5 * 60_000,
  });
  const saved = () => ({ baseUrl: conn?.baseUrl ?? "", email: conn?.email ?? "", jql: conn?.jql ?? "", token: "", projects: conn?.projects ?? [], repos: conn?.repos ?? [] });
  const [f, setF] = useState(saved);
  const oauth = !!conn?.cloudId;
  const [tokenMode, setTokenMode] = useState(!!conn && !oauth);
  // The row being changed; opening another one drops what was left unsaved in this one.
  const [edit, setEdit] = useState<string | null>(null);
  const openEdit = (key: string) => {
    setF(saved());
    setEdit(edit === key ? null : key);
  };
  const tokens = tokenMode || edit === "token";
  const filters = { jql: f.jql || null, projects: f.projects, repos: f.repos };
  const submit = () =>
    save.mutate(
      tokens
        ? { kind: "jira", token: f.token, config: { id: conn?.id ?? null, baseUrl: f.baseUrl, email: f.email, ...filters } }
        : { kind: "jira", config: { id: conn!.id, baseUrl: conn!.baseUrl, cloudId: conn!.cloudId, ...filters } },
      { onSuccess: () => { setEdit(null); onDone?.(); } },
    );
  const canSave = tokens ? !!f.baseUrl && !!f.email && (!!f.token || (!!conn && !oauth)) : !!conn;
  const id = conn?.id ?? "new";
  const tokenFields = (
    <>
      {input(`jr-url-${id}`, t("Site"), f.baseUrl, (v) => setF({ ...f, baseUrl: v }), { ph: "https://yourteam.atlassian.net" })}
      {input(`jr-email-${id}`, t("Account email"), f.email, (v) => setF({ ...f, email: v }))}
      {input(`jr-token-${id}`, t("API token"), f.token, (v) => setF({ ...f, token: v }), { type: "password", hint: tx("Create one at {link} (scoped tokens need read:jira-user and read:jira-work)", { link: tokensLink }) })}
      {save.isError && (
        <span className="c-del" style={{ fontSize: 12 }}>
          {save.error.message} · {tx("Make sure you did create the API token here: {link}", { link: tokensLink })}
        </span>
      )}
    </>
  );
  const jql = input(`jr-jql-${id}`, t("JQL (optional)"), f.jql, (v) => setF({ ...f, jql: v }), { ph: "project = ATL AND statusCategory != Done" });
  const repos = <RepoChecks cfg={cfg} value={f.repos} onChange={(v) => setF({ ...f, repos: v })} />;
  const form = (children: ReactNode) => (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {children}
    </form>
  );
  if (!conn)
    return (
      <SheetBox className="conn-box" title="Jira" sub={t("Not connected")} aside={onDone && <button type="button" className="btn btn-sm" onClick={onDone}>{t("Cancel")}</button>}>
        {form(
          <div className="conn-new conn-fields">
            <p className="hint">{t("Issues from your Jira site: all of them, or a JQL query and the projects you pick.")}</p>
            {!tokenMode ? (
              <div className="conn-signin">
                <BrowserSignIn method="jira" label={t("Sign in with {host}", { host: "Atlassian" })} name="Jira" keys={["config", "tickets", "jiraAuth"]} onDone={onDone} />
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setTokenMode(true)}>{t("Use an API token instead")}</button>
              </div>
            ) : (
              <>
                {tokenFields}
                {jql}
                {repos}
                <Acts label={t("Connect")} disabled={!canSave || save.isPending} />
              </>
            )}
          </div>,
        )}
      </SheetBox>
    );
  const site = conn.baseUrl.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const acts = <Acts label={t("Save")} disabled={!canSave || save.isPending} onCancel={() => openEdit(edit!)} />;
  return (
    <SheetBox className="conn-box" title="Jira" sub={<ConnStatus auth={auth} />} aside={<button type="button" className="btn btn-sm" onClick={() => disc.mutate({ kind: "jira", id: conn.id })}>{t("Disconnect")}</button>}>
      {form(
        <div className="sheet-col conn-col">
          <SheetRow label={t("Site")}>
            <span className="sheet-v mono">{site}</span>
          </SheetRow>
          <SheetRow label={t("Signed in with")}>
            <span className="sheet-v">{oauth ? "Atlassian" : t("API token")}</span>
          </SheetRow>
          <EditRow label="JQL" tip={t("Optional Jira query that narrows the tickets")} value={conn.jql || t("None")} none={!conn.jql} mono={!!conn.jql} open={edit === "jql"} onToggle={() => openEdit("jql")}>
            <div className="conn-open conn-fields">
              {jql}
              {acts}
            </div>
          </EditRow>
          <EditRow label={t("Jira projects")} tip={t("None ticked = every project this account can see")} value={conn.projects.join(", ") || t("projects|All")} none={!conn.projects.length} open={edit === "projects"} onToggle={() => openEdit("projects")}>
            <div className="conn-open conn-fields">
              {projects.data ? (
                <Checks label={t("Jira projects")} hint={t("None ticked = every project this account can see.")} options={projects.data.map((p) => ({ value: p.key, label: `${p.name} (${p.key})` }))} value={f.projects} onChange={(v) => setF({ ...f, projects: v })} />
              ) : (
                <span className="faint" style={{ fontSize: 12 }}>{auth.isError ? t("Sign in again to pick Jira projects.") : t("Loading Jira projects…")}</span>
              )}
              {acts}
            </div>
          </EditRow>
          {cfg.projects.length > 0 && (
            <EditRow label={t("Show in")} tip={t("The Gitnetix projects whose Tickets show this site's issues")} value={shownIn(cfg, conn.repos)} none={!conn.repos.length} open={edit === "repos"} onToggle={() => openEdit("repos")}>
              <div className="conn-open conn-fields">
                {repos}
                {acts}
              </div>
            </EditRow>
          )}
          <EditRow label={oauth ? t("Replace with an API token") : t("Change the API token")} open={edit === "token"} onToggle={() => openEdit("token")}>
            <div className="conn-open conn-fields">
              {tokenFields}
              {acts}
            </div>
          </EditRow>
        </div>,
      )}
    </SheetBox>
  );
}

/** The Gitnetix projects a connection shows in, by name; none picked is every project. */
const shownIn = (cfg: Config, ids: string[]) => (ids.length ? ids.map((id) => cfg.projects.find((p) => p.id === id)?.name ?? id).join(", ") : t("Every project"));

/** A saved connection's state, from its check: the saved token may have expired or been revoked since. */
function ConnStatus({ auth }: { auth?: UseQueryResult<{ user?: string | null }> }) {
  const line = (cls: string, text: string) => <span className={cls} style={{ fontSize: 12 }}>{text}</span>;
  if (!auth) return line("faint", t("Not connected"));
  if (auth.isPending) return line("faint", t("Checking…"));
  if (auth.isError) return line("c-del", t("Not signed in · {error}", { error: auth.error.message }));
  return line("c-add", auth.data?.user ? t("Connected as {user}", { user: auth.data.user }) : t("Connected"));
}

type Place = { id: string; name: string };
/** A Trello, Asana or Linear connection's check: who is signed in, and the boards, workspaces or teams to pick from. */
type Account = { user?: string | null; boards?: Place[]; workspaces?: Place[]; teams?: Place[]; org?: string | null };
type TrackerConn = { id: string; repos: string[]; oauth?: boolean } & Record<string, unknown>;
type Field = { key: string; label: string; hint?: string };
type Kind = {
  kind: "trello" | "asana" | "linear";
  title: string;
  /** What its connection shows, in the box before signing in. */
  desc: string;
  /** Its browser sign-in; none = only the token. */
  signIn?: "trello" | "asana" | "linear";
  /** What signing in can be replaced with, and the sentences offering it, putting it in place of the sign-in and changing it. */
  tokenLabel: string;
  useToken: string;
  replace: string;
  change: string;
  token: string;
  tokenHint: string;
  /** Asked with the token. */
  fields: Field[];
  /** Config keys the pickers set once the account is known, with their empty values. */
  place: Record<string, string | string[]>;
  /** Places ticked among the account's (Trello boards, Linear teams); none = Asana's own pickers. `again`: shown when the account check fails. */
  pick?: { key: "boards" | "teams"; label: string; hint: string; again: string };
  /** Show in's tip. */
  showTip: string;
  name: (c: TrackerConn, a?: Account) => string;
};
// Functions, not constants: their text is translated while the page renders.
const trello = (): Kind => ({
  kind: "trello",
  title: "Trello",
  desc: t("Cards assigned to you, or from the boards you pick."),
  signIn: "trello",
  tokenLabel: t("API key and token"),
  useToken: t("Use an API key and token instead"),
  replace: t("Replace with an API key and token"),
  change: t("Change the API key and token"),
  token: t("Token"),
  tokenHint: t("From the Token link next to the API key"),
  fields: [{ key: "apiKey", label: t("API key"), hint: t("trello.com/power-ups/admin › your Power-Up › API key") }],
  place: { boards: [] },
  pick: { key: "boards", label: t("Trello boards"), hint: t("None ticked = the cards assigned to you, on every board."), again: t("Sign in again to pick Trello boards.") },
  showTip: t("The Gitnetix projects whose Tickets show these cards"),
  name: (c, a) => {
    const ids = (c.boards as string[] | undefined) ?? [];
    if (ids.length > 1) return tn(ids.length, "{n} board", "{n} boards");
    return ids.length ? (a?.boards?.find((b) => b.id === ids[0])?.name ?? tn(1, "{n} board", "{n} boards")) : t("My cards");
  },
});
const asana = (): Kind => ({
  kind: "asana",
  title: "Asana",
  desc: t("Tasks assigned to you in a workspace, or from the projects you pick."),
  signIn: "asana",
  tokenLabel: t("Personal access token"),
  useToken: t("Use a personal access token instead"),
  replace: t("Replace with a personal access token"),
  change: t("Change the personal access token"),
  token: t("Personal access token"),
  tokenHint: t("Create one at {url}", { url: "app.asana.com/0/my-apps" }),
  fields: [],
  place: { workspaceGid: "", projects: [] },
  showTip: t("The Gitnetix projects whose Tickets show these tasks"),
  name: (c, a) => a?.workspaces?.find((w) => w.id === c.workspaceGid)?.name ?? t("workspace {id}", { id: String(c.workspaceGid) }),
});
const linear = (): Kind => ({
  kind: "linear",
  title: "Linear",
  desc: t("Issues from every team, or from the teams you pick."),
  signIn: "linear",
  tokenLabel: t("Personal API key"),
  useToken: t("Use a personal API key instead"),
  replace: t("Replace with a personal API key"),
  change: t("Change the personal API key"),
  token: t("Personal API key"),
  tokenHint: t("Create one at {url}", { url: "linear.app/settings/account/security" }),
  fields: [],
  place: { teams: [] },
  pick: { key: "teams", label: t("Linear teams"), hint: t("None ticked = every team."), again: t("Sign in again to pick Linear teams.") },
  showTip: t("The Gitnetix projects whose Tickets show these issues"),
  name: (_, a) => a?.org ?? t("workspace"),
});

type Places = Record<string, string | string[]>;

/** The Asana workspace, then which of its projects to show tasks from. */
function AsanaPlaces({ conn, uid, workspaces, place, setPlace }: { conn: TrackerConn; uid: string; workspaces: Place[]; place: Places; setPlace: (p: Places) => void }) {
  const ws = place.workspaceGid as string;
  const projects = useQuery({
    queryKey: ["asanaProjects", conn.id, ws],
    queryFn: () => rpc<Place[]>("asana.projects", { id: conn.id, workspace: ws }),
    staleTime: 5 * 60_000,
  });
  return (
    <>
      <div className="field">
        <label htmlFor={`${uid}-ws`}>{t("Workspace")}</label>
        <MenuChoice id={`${uid}-ws`} className="select menu-select" label={t("Workspace")} value={ws} options={workspaces.map((w) => ({ value: w.id, label: w.name }))} onChange={(v) => setPlace({ ...place, workspaceGid: v, projects: [] })} />
      </div>
      {projects.data ? (
        <Checks
          label={t("Asana projects")}
          hint={t("None ticked = the tasks assigned to you in this workspace.")}
          options={projects.data.map((p) => ({ value: p.id, label: p.name }))}
          value={place.projects as string[]}
          onChange={(v) => setPlace({ ...place, projects: v })}
        />
      ) : projects.isError ? (
        <span className="c-del" style={{ fontSize: 12 }}>{projects.error.message}</span>
      ) : (
        <span className="faint" style={{ fontSize: 12 }}>{t("Loading Asana projects…")}</span>
      )}
    </>
  );
}

/** One Trello, Asana or Linear connection as a box of rows, each changed under it, or the box adding a new one when `conn` is missing: signed in in the browser like Jira, or with a token. */
function TrackerConnection({ cfg, k, conn, onDone }: { cfg: Config; k: Kind; conn?: TrackerConn; onDone?: () => void }) {
  const save = useAction<{ user?: string | null }>("integrations.save", { invalidate: [["config"], ["tickets"], [`${k.kind}Auth`]], success: (r) => (r.user ? t("Connected as {user}", { user: r.user }) : t("Saved")) });
  const disc = useAction("integrations.disconnect", { invalidate: [["config"], ["tickets"]] });
  const auth = useQuery({
    queryKey: [`${k.kind}Auth`, conn?.id],
    queryFn: () => rpc<Account>(`integrations.check${k.title}`, { id: conn!.id }),
    enabled: !!conn,
    retry: false,
    staleTime: 60_000,
  });
  const savedFields = () => Object.fromEntries(k.fields.map((x) => [x.key, String(conn?.[x.key] ?? "")]));
  const savedPlace = (): Places => Object.fromEntries(Object.entries(k.place).map(([key, empty]) => [key, (conn?.[key] as string | string[] | undefined) ?? empty]));
  const [f, setF] = useState<Record<string, string>>(savedFields);
  const [place, setPlace] = useState<Places>(savedPlace);
  const [token, setToken] = useState("");
  const [repos, setRepos] = useState(conn?.repos ?? []);
  const oauth = !!conn?.oauth;
  const [tokenMode, setTokenMode] = useState(!k.signIn || (!!conn && !oauth));
  // The row being changed; opening another one drops what was left unsaved in this one.
  const [edit, setEdit] = useState<string | null>(null);
  const openEdit = (key: string) => {
    setF(savedFields());
    setPlace(savedPlace());
    setRepos(conn?.repos ?? []);
    setToken("");
    setEdit(edit === key ? null : key);
  };
  const tokens = tokenMode || edit === "token";
  const uid = `${k.kind}-${conn?.id ?? "new"}`;
  const canSave = tokens ? k.fields.every((x) => f[x.key]) && (!!token || (!!conn && !oauth)) : !!conn;
  const tokenFields = (
    <>
      {k.fields.map((x) => (
        <Fragment key={x.key}>{input(`${uid}-${x.key}`, x.label, f[x.key], (v) => setF({ ...f, [x.key]: v }), { hint: x.hint })}</Fragment>
      ))}
      {input(`${uid}-token`, k.token, token, setToken, { type: "password", hint: conn && !oauth ? t("Empty = keep the saved one") : k.tokenHint })}
    </>
  );
  const repoChecks = <RepoChecks cfg={cfg} value={repos} onChange={setRepos} />;
  const form = (children: ReactNode) => (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        // No token keeps the saved one, or the sign-in.
        save.mutate({ kind: k.kind, token: tokens ? token : undefined, config: { id: conn?.id ?? null, repos, ...f, ...place } }, { onSuccess: () => { setEdit(null); onDone?.(); } });
      }}
    >
      {children}
    </form>
  );
  if (!conn)
    return (
      <SheetBox className="conn-box" title={k.title} sub={t("Not connected")} aside={onDone && <button type="button" className="btn btn-sm" onClick={onDone}>{t("Cancel")}</button>}>
        {form(
          <div className="conn-new conn-fields">
            <p className="hint">{k.desc}</p>
            {!tokenMode && k.signIn ? (
              <div className="conn-signin">
                <BrowserSignIn method={k.signIn} label={t("Sign in with {host}", { host: k.title })} name={k.title} keys={["config", "tickets", `${k.kind}Auth`]} onDone={onDone} />
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setTokenMode(true)}>{k.useToken}</button>
              </div>
            ) : (
              <>
                {tokenFields}
                {repoChecks}
                <Acts label={t("Connect")} disabled={!canSave || save.isPending} />
              </>
            )}
          </div>,
        )}
      </SheetBox>
    );
  const acts = <Acts label={t("Save")} disabled={!canSave || save.isPending} onCancel={() => openEdit(edit!)} />;
  const a = auth.data;
  const pickValue = k.pick && (k.pick.key === "boards" ? k.name(conn, a) : (conn.teams as string[]).length ? (conn.teams as string[]).map((id) => a?.teams?.find((t) => t.id === id)?.name ?? id).join(", ") : t("Every team"));
  const asanaCount = (conn.projects as string[] | undefined)?.length ?? 0;
  const asanaValue = k.kind === "asana" && (asanaCount ? `${k.name(conn, a)} · ${tn(asanaCount, "{n} project", "{n} projects")}` : k.name(conn, a));
  return (
    <SheetBox className="conn-box" title={k.title} sub={<ConnStatus auth={auth} />} aside={<button type="button" className="btn btn-sm" onClick={() => disc.mutate({ kind: k.kind, id: conn.id })}>{t("Disconnect")}</button>}>
      {form(
        <div className="sheet-col conn-col">
          {k.kind === "linear" && a?.org && (
            <SheetRow label={t("Workspace")}>
              <span className="sheet-v">{a.org}</span>
            </SheetRow>
          )}
          <SheetRow label={t("Signed in with")}>
            <span className="sheet-v">{oauth ? k.title : k.tokenLabel}</span>
          </SheetRow>
          {k.pick && (
            <EditRow label={k.pick.label} tip={k.pick.hint} value={pickValue} none={!(conn[k.pick.key] as string[]).length} open={edit === "pick"} onToggle={() => openEdit("pick")}>
              <div className="conn-open conn-fields">
                {a ? (
                  <Checks label={k.pick.label} hint={k.pick.hint} options={(a[k.pick.key] ?? []).map((b) => ({ value: b.id, label: b.name }))} value={place[k.pick.key] as string[]} onChange={(v) => setPlace({ ...place, [k.pick!.key]: v })} />
                ) : (
                  <span className="faint" style={{ fontSize: 12 }}>{auth.isError ? k.pick.again : t("Loading…")}</span>
                )}
                {acts}
              </div>
            </EditRow>
          )}
          {asanaValue && (
            <EditRow label={t("Tasks from")} tip={t("The Asana workspace, then which of its projects to show tasks from")} value={asanaValue} open={edit === "place"} onToggle={() => openEdit("place")}>
              <div className="conn-open conn-fields">
                {a ? <AsanaPlaces conn={conn} uid={uid} workspaces={a.workspaces ?? []} place={place} setPlace={setPlace} /> : <span className="faint" style={{ fontSize: 12 }}>{auth.isError ? t("Sign in again to pick a workspace.") : t("Loading…")}</span>}
                {acts}
              </div>
            </EditRow>
          )}
          {cfg.projects.length > 0 && (
            <EditRow label={t("Show in")} tip={k.showTip} value={shownIn(cfg, conn.repos)} none={!conn.repos.length} open={edit === "repos"} onToggle={() => openEdit("repos")}>
              <div className="conn-open conn-fields">
                {repoChecks}
                {acts}
              </div>
            </EditRow>
          )}
          <EditRow label={oauth ? k.replace : k.change} open={edit === "token"} onToggle={() => openEdit("token")}>
            <div className="conn-open conn-fields">
              {tokenFields}
              {acts}
            </div>
          </EditRow>
        </div>,
      )}
    </SheetBox>
  );
}

/** What "Another …" adds beside a tracker's connections. */
const another = () => ({ jira: t("Another Jira site"), trello: t("Another Trello connection"), asana: t("Another Asana workspace"), linear: t("Another Linear workspace") });
type Tracker = keyof ReturnType<typeof another>;

/** The Jira, Trello, Asana and Linear connections, a box each, a box to sign in to a tracker with none, then buttons adding another. Also a step of the first-run setup. */
export function TicketConnections({ cfg }: { cfg: Config }) {
  const i = cfg.integrations;
  const [adding, setAdding] = useState<string | null>(null);
  // An array, not a fragment: SheetGrid puts each box in a column.
  const list = <T extends { id: string }>(kind: Tracker, items: T[], box: (c?: T, onDone?: () => void) => ReactNode) => [
    ...items.map((c) => <Fragment key={c.id}>{box(c)}</Fragment>),
    (adding === kind || items.length === 0) && <Fragment key="new">{box(undefined, items.length ? () => setAdding(null) : undefined)}</Fragment>,
  ];
  const labels = another();
  const more = (Object.keys(labels) as Tracker[]).filter((kind) => i[kind].length > 0 && adding !== kind);
  return (
    <>
      <SheetGrid>
        {list("jira", i.jira, (c, onDone) => <JiraConnection cfg={cfg} conn={c} onDone={onDone} />)}
        {list("trello", i.trello, (c, onDone) => <TrackerConnection cfg={cfg} k={trello()} conn={c} onDone={onDone} />)}
        {list("asana", i.asana, (c, onDone) => <TrackerConnection cfg={cfg} k={asana()} conn={c} onDone={onDone} />)}
        {list("linear", i.linear, (c, onDone) => <TrackerConnection cfg={cfg} k={linear()} conn={c} onDone={onDone} />)}
      </SheetGrid>
      {more.length > 0 && (
        <div className="conn-adds">
          {more.map((kind) => (
            <button key={kind} className="btn btn-sm" onClick={() => setAdding(kind)}>
              <Icon name="plus" size={12} />
              {labels[kind]}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** `open`: opens Git providers, where the GitHub account behind GitHub issues is. */
export function Integrations({ cfg, open }: { cfg: Config; open: (id: string) => void }) {
  const i = cfg.integrations;
  return (
    <>
      <PageLead>{t("Tickets show in Tickets, linked to their branch and release.")}</PageLead>
      <TicketConnections cfg={cfg} />
      <div className="sheet-box conn-gh">
        <SheetLink label={t("GitHub issues")} tip={t("GitHub issues need no connection here: a project whose origin is on GitHub shows its issues, with their project board column and labels, through the GitHub account under Git providers.")} value={i.githubConnected ? (i.githubUser ? t("Through {user}", { user: i.githubUser }) : t("Through your GitHub account")) : t("Through Git providers")} none={!i.githubConnected} onClick={() => open("git")} />
      </div>
    </>
  );
}

/** The companion API's switch and pairing token, then the MCP server: read only from a browser paired with this computer. */
export function Companion({ cfg }: { cfg: Config }) {
  const [regenerating, setRegenerating] = useState(false);
  const set = useAction<{ restartRequired: boolean }>("server.set", { invalidate: [["config"]], success: t("Saved — restart Gitnetix to apply") });
  const s = cfg.server;
  const mcp = "claude mcp add gitnetix -- gitnetix-mcp";
  return (
    <>
      <p className="hint conn-intro">{t("The companion API exposes every Gitnetix action over HTTP, on this computer only. The MCP server uses it so AI agents can drive Gitnetix, and a browser on this computer can open Gitnetix with the pairing token. Phones connect from anywhere instead, with Gitnetix on your phone in Settings.")}</p>
      {!isLocal && <div className="note-box">{t("You are connected remotely. Change these on the computer.")}</div>}
      <div className="conn-grid">
        <SheetBox className="conn-box" title={t("Companion API")} sub={s.enabled ? t("On, this computer only") : t("Off")}>
          <div className="sheet-col">
            <SheetLabel>{t("Access")}</SheetLabel>
            <label className="sheet-row" data-tip={t("The MCP server and a browser on this computer reach Gitnetix through it")}>
              <SheetKey label="API" tip={t("The MCP server and a browser on this computer reach Gitnetix through it")} />
              <span className="sheet-v mono">{t("port {port}", { port: s.port })}</span>
              <input type="checkbox" role="switch" className="switch" aria-label={t("Companion API on port {port}", { port: s.port })} checked={s.enabled} disabled={!isLocal} onChange={() => set.mutate({ enabled: !s.enabled })} />
            </label>
            {isLocal && (
              <>
                <SheetLabel>{t("Pairing token")}</SheetLabel>
                <SheetRow label={t("Token")} tip={t("Pairs a script or a browser on this computer with Gitnetix")}>
                  <span className="sheet-v mono">{s.token.slice(0, 6)}…</span>
                  <button className="btn btn-sm" onClick={() => copyToClipboard(s.token)}>
                    <Icon name="copy" size={12} />
                    {t("Copy")}
                  </button>
                </SheetRow>
                <SheetRow label={t("Paired devices")} tip={t("A new token disconnects every paired device once Gitnetix restarts")}>
                  <button className="btn btn-sm btn-danger" onClick={() => setRegenerating(true)}>{t("New token (unpairs devices)")}</button>
                </SheetRow>
              </>
            )}
          </div>
        </SheetBox>
      </div>
      <SheetBox className="conn-box" title={t("MCP server")} sub={t("Needs the app running")}>
        <div className="sheet-col">
          <div className="conn-code">
            <span className="faint">$</span>
            <span className="mono ellipsis grow">{mcp}</span>
            <button className="btn btn-ghost btn-icon btn-sm" aria-label={t("Copy the command")} data-tip={t("Copy the command")} onClick={() => copyToClipboard(mcp)}>
              <Icon name="copy" size={13} />
            </button>
          </div>
          <SheetRow label={t("Binary")} tip={t("Built next to the app, it speaks MCP over stdio and forwards to the companion API")}>
            <span className="hint conn-aside">{t("built next to the app, speaks MCP over stdio")}</span>
            <span className="sheet-v mono">gitnetix-mcp</span>
          </SheetRow>
          <SheetRow label={t("Tools")} tip={t("Each RPC becomes a tool")}>
            <span className="sheet-v mono">projects_list, workspace_overview, items_create, agents_start, prs_review…</span>
          </SheetRow>
        </div>
      </SheetBox>
      {regenerating && (
        <Confirm
          title={t("New pairing token")}
          action={t("New token")}
          busy={set.isPending}
          onBack={() => setRegenerating(false)}
          onConfirm={() => set.mutate({ regenerateToken: true }, { onSuccess: () => setRegenerating(false) })}
        >
          {t("Once Gitnetix restarts, every paired device is disconnected and must pair again with the new token.")}
        </Confirm>
      )}
    </>
  );
}
