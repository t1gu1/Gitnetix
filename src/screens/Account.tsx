import { useEffect, useRef, useState, type ReactNode } from "react";
import { useInfiniteQuery, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { renderSVG } from "uqr";

import { useAction, useConfig, useTemplates } from "../api/hooks";
import { isLocal, openExternal, rpc } from "../api/transport";
import type { GitHubRepo, Project, Template, UserProfile } from "../api/types";
import { Icon } from "../components/Icon";
import { MenuChoice } from "../components/AgentPicker";
import { Avatar } from "../components/Avatar";
import { useProfiles } from "../components/Profiles";
import { day } from "../components/Charts";
import { SheetBox, SheetGrid, SheetKey, SheetLabel, SheetLink, SheetRow, SheetSwitch } from "../components/Sheet";
import { ago, Confirm, ErrorBox, Loading, Modal, Seg } from "../components/ui";
import { list, locale, num, t, tn, tx } from "../i18n";
import { bytes } from "../lib/format";
import { useIdle } from "../lib/motion";
import { remoteKey, shortRemote } from "../lib/remote";
import { endRoom, useRoomAsk } from "../lib/makeRoom";
import { copyToClipboard, toast } from "../lib/toast";
import { DeviceSignIn } from "./Connections";
import { CloneModal, SHOWN_REPOS, useLinkedHosts } from "./Welcome";

/* The Gitnetix account: sign-in, plan, the encryption key that keeps the server blind, sync, and enterprises.
   The engine does the work (crates/core/src/account.rs); these pages show where things stand and ask. */

type Role = "owner" | "admin" | "member" | "viewer";
export interface AccountStatus {
  signedIn: boolean;
  server: string;
  user?: { id: string; login: string; name: string | null; avatarUrl: string | null };
  plan?: { id: "free" | "pro" | "team" };
  /** The app's creator: reads its usage statistics (Settings, Usage stats). The server's CREATOR_GITHUB_IDS, not an enterprise owner. */
  creator?: boolean;
  billing?: { plan: string; status: string | null; seats: number | null; currentPeriodEnd: string | null };
  enterprises?: { id: string; name: string; role: Role }[];
  /** none: no key made yet; waiting: another install must approve this one; changed: the account shows a key this install never trusted. */
  keys?: "none" | "waiting" | "unlocked" | "changed" | "lost";
  fingerprint?: string;
  accountFingerprint?: string | null;
  pending?: { id: string; userAgent: string; createdAt: string; publicKey: string; fingerprint: string }[];
}
/** Pro or Team. The server's `plan: null` is free, as the engine reads it (account.rs). */
const paid = (s?: AccountStatus) => (s?.plan?.id ?? "free") !== "free";
/** Changed here and on the server since the last sync: sync leaves it on both until the user picks (crates/core/src/account.rs `settle`). */
interface SyncConflict { key: string; name: string; here: unknown; hereAt: string; server: unknown; serverAt: string | null }
export interface Synced {
  missing: { id: string; name: string; remote: string }[];
  conflicts: SyncConflict[];
  /** The profiles here and on the account, when their names differ on the first sync with the account: sync waits for the pick. */
  profiles: ProfilesAsk | null;
  /** Profile names made or deleted here by this sync, from another computer. */
  profilesAdded: string[];
  profilesRemoved: string[];
  savedAt: string | null;
}
type ProfileCard = Pick<UserProfile, "name" | "avatar">;
interface ProfilesAsk { here: ProfileCard[]; account: ProfileCard[] }
interface Invitation { id: string; enterpriseId: string; enterpriseName: string; role: Role }
interface Member { userId: string; login: string; name: string | null; role: Role; publicKey?: string }
/** What the enterprise asks of each member's Gitnetix on its projects (crates/core/src/account.rs `Policies`). All off by default. */
interface Policies {
  protectedBranches: boolean;
  signedCommits: boolean;
  /** None: any type. */
  branchTypes: string[];
  /** null: any agent; [] none. */
  agents: string[] | null;
  agentsAsk: boolean;
}
interface EnterpriseView {
  id: string;
  name: string;
  role: Role;
  members: Member[];
  invitations: { id: string; login?: string; email?: string; role: Role }[];
  projects: { id: string; name?: string; remote?: string; here?: boolean; locked?: boolean }[];
  /** The projects opened on this computer that are not on the list, one per repository: the ones to add. */
  local: { id: string; name: string; remote: string }[];
  waiting: { userId: string; login: string; publicKey: string; fingerprint: string; keysCreatedAt: string }[];
  policies: Policies;
  /** The templates it shares, used before each member's own on its projects. */
  templates: Template[];
  seats: number;
  billing: { plan: string; status: string | null };
  keyEpoch: number;
  rotateKey: boolean;
  hasKey: boolean;
}

// Not on focus: offline, each try would only log one more failure. Actions on the account refresh it, and so does coming back to its pages.
export const useAccount = () => useQuery({ queryKey: ["account"], queryFn: () => rpc<AccountStatus>("account.status"), staleTime: 30_000, retry: 1, refetchOnWindowFocus: false });

/** Back from Stripe's checkout or billing portal in the browser, the plan shows at once: the queries' own refetch only follows the page's visibility. */
function useRefreshOnFocus() {
  const qc = useQueryClient();
  useEffect(() => {
    const back = () => {
      void qc.invalidateQueries({ queryKey: ["account"] });
      void qc.invalidateQueries({ queryKey: ["enterprise"] });
    };
    addEventListener("focus", back);
    return () => removeEventListener("focus", back);
  }, [qc]);
}

/** Keeps this install in step with the account: on start, every 5 minutes, back on the window, and 5 s after a settings change. */
export function useAccountSync() {
  const qc = useQueryClient();
  const a = useAccount().data;
  const on = a?.keys === "unlocked" && paid(a);
  const cfg = useConfig().data;
  const q = useQuery({ queryKey: ["accountSync"], queryFn: () => rpc<Synced>("account.sync"), enabled: on, refetchInterval: 5 * 60_000, staleTime: 60_000, retry: 1 });
  useEffect(() => {
    if (!on) return;
    const t = setTimeout(() => qc.invalidateQueries({ queryKey: ["accountSync"] }), 5_000);
    return () => clearTimeout(t);
  }, [cfg, on, qc]);
  const conflicts = q.data?.conflicts;
  useEffect(() => {
    if (!conflicts) return;
    const fresh = conflicts.filter((c) => !told.has(c.key));
    if (fresh.length) toast(tn(fresh.length, "{names} changed here and on another computer. Pick the copy to keep in Settings, Gitnetix account, Sync.", "{names} changed here and on another computer. Pick the copy to keep in Settings, Gitnetix account, Sync.", { names: list(fresh.map(conflictName)) }), "info", 15_000);
    told = new Set(conflicts.map((c) => c.key));
  }, [conflicts]);
  const ask = !!q.data?.profiles;
  useEffect(() => {
    if (ask && !toldProfiles) toast(t("Your profiles here and on your account have other names. Merge them or keep one side in Settings, Gitnetix account, Sync."), "info", 15_000);
    toldProfiles = ask;
  }, [ask]);
  useEffect(() => {
    const d = q.data;
    if (!d || q.dataUpdatedAt <= toldAt) return;
    toldAt = q.dataUpdatedAt;
    if (d.profilesAdded?.length) toast(tn(d.profilesAdded.length, "{names} came from your account", "{names} came from your account", { names: list(d.profilesAdded) }));
    if (d.profilesRemoved?.length) toast(tn(d.profilesRemoved.length, "{names} was deleted on another computer", "{names} were deleted on another computer", { names: list(d.profilesRemoved) }));
  }, [q.data, q.dataUpdatedAt]);
  return q;
}
// What the app's and the Sync box's hooks already told: each sync finds a conflict or the profiles question again until the user picks.
let told = new Set<string>();
let toldProfiles = false;
let toldAt = 0;

/** The server's address without its scheme, as the row shows it. */
const host = (url: string) => url.replace(/^https?:\/\//, "");
/** A sync conflict's name: a project's, or the app's own settings (key "settings"), named in the interface language. */
const conflictName = (c: { key: string; name: string }) => (c.key === "settings" ? t("Gitnetix settings") : c.name);
let whens: [string, Intl.DateTimeFormat, Intl.DateTimeFormat] | undefined;
/** `iso` in the interface language, to the minute, or to the second with `seconds` (a log entry). */
function when(iso: string, seconds?: boolean) {
  const l = locale();
  // Made once per language: the backups and the security log show one per row.
  if (whens?.[0] !== l) whens = [l, new Intl.DateTimeFormat(l, { dateStyle: "medium", timeStyle: "short" }), new Intl.DateTimeFormat(l, { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })];
  return whens[seconds ? 2 : 1].format(new Date(iso));
}

export function AccountPage({ open }: { open: (id: string, title?: string) => void }) {
  const qc = useQueryClient();
  const a = useAccount();
  useRefreshOnFocus();
  if (a.isPending) return <Loading />;
  if (a.error) return <ErrorBox error={a.error} />;
  const s = a.data;
  if (!s.signedIn)
    return (
      <>
        <p className="hint conn-intro">
          {t("Gitnetix works without an account. With Pro, an account keeps your profiles, project lists and settings on every computer, backs up your data, and lets your phone reach this computer from anywhere. Team adds a shared project list for your company. Your lists, settings and backups are encrypted on your devices, so the Gitnetix server can't read them. A first subscription starts with 7 free days.")}
        </p>
        <DeviceSignIn method="account" name="GitHub" site="GitHub" onDone={() => qc.invalidateQueries({ queryKey: ["account"] })} />
        <p className="hint conn-intro">{tx("Server: {server}", { server: <span className="mono">{host(s.server)}</span> })}</p>
      </>
    );
  return (
    <SheetGrid>
      <AccountBox s={s} open={open} />
      {paid(s) && isLocal && <PhoneBox login={s.user?.login} />}
      {isLocal && <ComputersBox />}
      <KeysBox s={s} />
      {paid(s) && <SyncBox locked={s.keys !== "unlocked"} />}
      {paid(s) && <LiveBox />}
      {s.keys === "unlocked" && <BackupsBox paid={paid(s)} />}
      <EnterprisesBox s={s} open={open} />
    </SheetGrid>
  );
}

function AccountBox({ s, open }: { s: AccountStatus; open: (id: string, title?: string) => void }) {
  const signOut = useAction("account.signOut", { invalidate: [["account"], ["accountSync"], ["live"], ["backups"]] });
  const checkout = useAction<{ url: string }>("account.checkout");
  const portal = useAction<{ url: string }>("account.portal");
  const plan = s.plan?.id ?? "free";
  const own = s.billing?.plan && s.billing.plan !== "free";
  const end = s.billing?.currentPeriodEnd && day(s.billing.currentPeriodEnd, { month: "long", day: "numeric", year: "numeric" });
  // Only a subscription of your own has a trial: a free plan or an enterprise's Team doesn't.
  const trial = s.billing?.status === "trialing";
  const [team, setTeam] = useState(false);
  return (
    <SheetBox className="conn-box" title={t("Gitnetix account")} sub={`@${s.user?.login}`} aside={<button className="btn btn-sm" disabled={signOut.isPending} onClick={() => signOut.mutate({})}>{t("Sign out")}</button>}>
      <div className="sheet-col">
        <SheetRow label={t("Plan")} tip={t("Free is the app alone; Pro adds sync, backups and your phone from anywhere; Team is bought for an enterprise and covers its members")}>
          <span className="sheet-v">
            {plan === "free" ? t("plan|Free") : plan === "pro" ? (trial ? t("Pro, free trial") : "Pro") : own ? (trial ? t("Team, free trial") : "Team") : t("Team, through your enterprise")}
          </span>
        </SheetRow>
        {own && end && (
          <SheetRow label={trial ? t("Trial ends") : t("Renews")}>
            <span className="sheet-v">{end}</span>
          </SheetRow>
        )}
        {plan === "free" ? (
          <SheetRow label="Pro" tip={t("Sync, backups and your phone from anywhere. Your first subscription starts with 7 free days")}>
            <button className="btn btn-sm btn-primary" disabled={checkout.isPending} onClick={() => checkout.mutate({ plan: "pro" }, { onSuccess: (r) => openExternal(r.url) })}>
              {t("Subscribe")}
            </button>
          </SheetRow>
        ) : (
          own && (
            <SheetRow label={t("Billing")} tip={t("Card, invoices, plan changes and cancelling, on Stripe")}>
              <button className="btn btn-sm" disabled={portal.isPending} onClick={() => portal.mutate({}, { onSuccess: (r) => openExternal(r.url) })}>
                {t("Manage")}
                <Icon name="external" size={12} />
              </button>
            </SheetRow>
          )
        )}
        {plan !== "team" && (
          <SheetRow label="Team" tip={t("For a company: a shared project list, roles and policies, per seat. Members get the Pro features too")}>
            <button className="btn btn-sm btn-primary" disabled={s.keys !== "unlocked"} title={s.keys === "unlocked" ? undefined : t("Set up encryption first")} onClick={() => setTeam(true)}>
              {t("Subscribe")}
            </button>
          </SheetRow>
        )}
        <SheetRow label={t("Server")} tip={t("Where the account lives. GITNETIX_API_URL points Gitnetix at another one")}>
          <span className="sheet-v mono">{host(s.server)}</span>
        </SheetRow>
        <SheetLink label={t("Security log")} tip={t("Sign-ins, approved installs, devices and plan changes on this account")} value={t("Last 12 months")} onClick={() => open("accountLog")} />
      </div>
      {/* The Team row shows only without Team, so none of these has it: the server refuses one that does. */}
      {team && <NewEnterprise team mine={(s.enterprises ?? []).filter((e) => e.role === "owner" || e.role === "admin")} onClose={() => setTeam(false)} open={open} />}
    </SheetBox>
  );
}

/** The key every install of the account shares, never the server: made once, then given to each new install by one that has it. */
function KeysBox({ s }: { s: AccountStatus }) {
  const [shown, setShown] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [resetting, setResetting] = useState(false);
  const setup = useAction<{ recoveryKey: string }>("account.setup", { invalidate: [["account"]] });
  const reset = useAction<{ recoveryKey: string }>("account.reset", { invalidate: [["account"], ["accountSync"]] });
  const recover = useAction("account.recover", { invalidate: [["account"]], success: t("Unlocked with your recovery key") });
  const approve = useAction("account.approve", { invalidate: [["account"]], success: t("Approved: that install now opens your data") });
  const trust = useAction("account.trustNewKey", { invalidate: [["account"]] });
  return (
    <SheetBox className="conn-box" title={t("Encryption")} sub={s.keys === "unlocked" ? t("encryption|On") : s.keys === "none" ? t("Not set up") : t("Locked here")}>
      <div className="sheet-col">
        {s.keys === "none" && (
          <>
            <p className="hint">{t("Your project list, settings and backups are encrypted with a key only your devices hold. Set it up once; you get a recovery key to keep.")}</p>
            <SheetRow label={t("Key")} tip={t("Made on this computer and never sent in clear")}>
              <button className="btn btn-sm btn-primary" disabled={setup.isPending} onClick={() => setup.mutate({}, { onSuccess: (r) => setShown(r.recoveryKey) })}>
                {t("Set up encryption")}
              </button>
            </SheetRow>
          </>
        )}
        {s.keys === "waiting" && (
          <>
            <p className="hint">
              {tx("Approve this computer from one where you are signed in: Settings, Gitnetix account. Approve it only if that screen shows the same code: {code}", { code: <span className="mono">{s.fingerprint}</span> })}
            </p>
            <SheetLabel tip={t("If no other install can approve this one")}>{t("Or use your recovery key")}</SheetLabel>
            <form className="row" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); if (typed.trim()) recover.mutate({ recoveryKey: typed.trim() }, { onSuccess: () => setTyped("") }); }}>
              <input className="input mono" placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX" aria-label={t("Recovery key")} data-no-mic value={typed} onChange={(e) => setTyped(e.target.value)} />
              <button type="submit" className="btn btn-sm" disabled={!typed.trim() || recover.isPending}>{t("Unlock")}</button>
            </form>
            <SheetRow label={t("Lost them all")} tip={t("Every computer and the recovery key are gone: start over with a new key. What the old key encrypted can't be read again, so it is deleted")}>
              <button className="btn btn-sm btn-ghost" onClick={() => setResetting(true)}>{t("Start over")}</button>
            </SheetRow>
          </>
        )}
        {s.keys === "lost" && <p className="hint">{t("This computer lost its own key, so it can't open the account key it was given. Sign out, sign in again, and approve it from another computer.")}</p>}
        {s.keys === "changed" && (
          <>
            <p className="hint">
              {t("Your account shows a different key than the one this computer trusted. If you started over on another computer, trust the new key, then approve this computer from there. If you didn't, someone may be trying to read your data: don't.")}
            </p>
            <SheetRow label={t("New key")} tip={t("Its code, to compare with the computer that made it")}>
              <span className="sheet-v mono">{s.accountFingerprint}</span>
              <button className="btn btn-sm" onClick={() => trust.mutate({})}>{t("Trust it")}</button>
            </SheetRow>
          </>
        )}
        {s.keys === "unlocked" && (
          <>
            <SheetRow label={t("Account key")} tip={t("Its code: an enterprise's admin compares it before giving you that enterprise's key")}>
              <span className="sheet-v mono">{s.accountFingerprint}</span>
            </SheetRow>
            {!!s.pending?.length && <SheetLabel tip={t("Approve one only if its screen shows the same code")}>{t("Waiting for approval")}</SheetLabel>}
            {s.pending?.map((p) => (
              <SheetRow key={p.id} label={p.userAgent || t("Another install")} tip={t("Signed in {ago}", { ago: ago(p.createdAt) })}>
                <span className="sheet-v mono">{p.fingerprint}</span>
                <button className="btn btn-sm btn-primary" disabled={approve.isPending} onClick={() => approve.mutate({ sessionId: p.id, publicKey: p.publicKey })}>{t("Approve")}</button>
              </SheetRow>
            ))}
          </>
        )}
      </div>
      {shown && (
        <Modal
          title={t("Your recovery key")}
          sub={t("Shown once")}
          footer={<button className="btn btn-md btn-primary" onClick={() => setShown(null)}>{t("I saved it")}</button>}
        >
          <div className="col" style={{ gap: 12 }}>
            <p className="m-text">{t("Keep it in a password manager or on paper. If you lose every computer, it is the only way back to your encrypted data: Gitnetix can't recover it for you.")}</p>
            <div className="row" style={{ gap: 8 }}>
              <span className="mono" style={{ fontSize: 18, letterSpacing: 1 }}>{shown}</span>
              <button className="btn btn-sm" onClick={() => copyToClipboard(shown)}>
                <Icon name="copy" size={12} />
                {t("Copy")}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {resetting && (
        <Confirm
          title={t("Start over with a new key?")}
          action={t("Start over")}
          busy={reset.isPending}
          onBack={() => setResetting(false)}
          onConfirm={() => reset.mutate({}, { onSuccess: (r) => { setResetting(false); setShown(r.recoveryKey); } })}
        >
          {t("Your synced profiles, project lists and settings are deleted from the account, since nothing can open them any more. Your enterprises' admins give you their keys again. Projects on this computer stay.")}
        </Confirm>
      )}
    </SheetBox>
  );
}

/** Locked until this computer has the encryption key: shown anyway, so the account page says where sync is. */
function SyncBox({ locked }: { locked: boolean }) {
  const q = useAccountSync();
  const projects = useConfig().data?.projects ?? [];
  const [cloning, setCloning] = useState<string | null>(null);
  const [settling, setSettling] = useState<SyncConflict | null>(null);
  const [pairing, setPairing] = useState(false);
  const forget = useAction("account.forgetProject", { invalidate: [["accountSync"]] });
  const missing = q.data?.missing ?? [];
  const conflicts = q.data?.conflicts ?? [];
  const ask = q.data?.profiles;
  return (
    <SheetBox
      className="conn-box"
      title={t("Sync")}
      sub={locked ? t("Needs encryption") : q.isFetching ? t("Syncing…") : q.error ? t("Failed") : conflicts.length || ask ? t("Waiting for you") : t("sync|On")}
      aside={<button className="btn btn-sm" disabled={locked || q.isFetching} title={locked ? t("Turn on encryption first") : undefined} onClick={() => q.refetch()}>{t("Sync now")}</button>}
    >
      <div className="sheet-col">
        {locked && <p className="hint">{t("Sync keeps your projects' settings and your Gitnetix settings the same on each of your computers. It starts once encryption is on here.")}</p>}
        {q.error && <ErrorBox error={q.error} />}
        <SheetRow label={t("What syncs")} tip={t("Your profiles, and in each one its projects with an origin and their settings, the Git identity, theme and language, keyboard shortcuts, AI templates and routing, worktree paths. Never tokens: each computer signs in to its Git hosts itself")}>
          <span className="sheet-v">{t("Profiles, projects, settings")}</span>
        </SheetRow>
        {!locked && (
          <SheetRow label={t("Last saved")} tip={t("When the server's copy of your projects and settings last changed, from any of your computers")}>
            <span className="sheet-v">{q.data ? (q.data.savedAt ? when(q.data.savedAt) : t("Never")) : "…"}</span>
          </SheetRow>
        )}
        {ask && (
          <SheetRow label={t("Profiles")} tip={t("This computer's profiles and your account's have other names. Their sync waits until you merge them or keep one side")}>
            <button className="btn btn-sm btn-primary" onClick={() => setPairing(true)}>{t("Choose")}</button>
          </SheetRow>
        )}
        {!!conflicts.length && <SheetLabel tip={t("Changed here and on another computer since the last sync. Sync leaves both copies as they are until you pick")}>{t("Conflicts")}</SheetLabel>}
        {conflicts.map((c) => (
          <SheetRow key={c.key} label={conflictName(c)} tip={c.serverAt ? t("Here {here}, on the server {server}", { here: ago(c.hereAt), server: ago(c.serverAt) }) : t("Here {here}, on the server earlier", { here: ago(c.hereAt) })}>
            <button className="btn btn-sm btn-primary" onClick={() => setSettling(c)}>{t("Resolve")}</button>
          </SheetRow>
        ))}
        {!!missing.length && <SheetLabel tip={t("Projects on your other computers")}>{t("Not on this computer")}</SheetLabel>}
        {missing.map((m) => (
          <SheetRow key={m.id} label={m.name} tip={m.remote}>
            <button className="btn btn-sm" onClick={() => setCloning(m.remote)}>{t("Clone")}</button>
            <button className="btn btn-sm btn-ghost" title={t("Forget it on the account; a computer that has it adds it back")} disabled={forget.isPending} onClick={() => forget.mutate({ id: m.id })}>{t("Forget")}</button>
          </SheetRow>
        ))}
      </div>
      {cloning && <CloneModal base={projects[0]?.path.replace(/[\\/][^\\/]+$/, "") || "~"} url={cloning} onClose={() => setCloning(null)} onDone={() => { setCloning(null); q.refetch(); }} />}
      {settling && <ConflictModal c={settling} onClose={() => setSettling(null)} />}
      {pairing && ask && <ProfilesModal ask={ask} onClose={() => setPairing(false)} />}
    </SheetBox>
  );
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** This computer's profiles beside the account's, one row per name, and the pick: both, or one side whose list wins. */
function ProfilesModal({ ask, onClose }: { ask: ProfilesAsk; onClose: () => void }) {
  const { active, arrive } = useProfiles();
  const settle = useAction<{ active?: UserProfile }>("account.settleProfiles", { invalidate: [["accountSync"], ["config"]], success: t("Profiles: both sides now match") });
  const [sure, setSure] = useState<"here" | "server" | null>(null);
  const rows: [ProfileCard | undefined, ProfileCard | undefined][] = [
    ...ask.here.map((h): [ProfileCard, ProfileCard | undefined] => [h, ask.account.find((a) => sameName(a.name, h.name))]),
    ...ask.account.filter((a) => !ask.here.some((h) => sameName(h.name, a.name))).map((a): [undefined, ProfileCard] => [undefined, a]),
  ];
  const hereOnly = rows.filter(([h, a]) => h && !a).map(([h]) => h!.name);
  const accountOnly = rows.filter(([h, a]) => a && !h).map(([, a]) => a!.name);
  const keep = (keep: "merge" | "here" | "server") =>
    settle.mutate({ keep }, {
      onSuccess: (r) => {
        onClose();
        // Keeping the account's deleted the profile in use: the app moved to one of the account's.
        if (r.active && r.active.id !== active?.id) void arrive(r.active);
      },
    });
  const pick = (side: "here" | "server") => ((side === "server" ? hereOnly : accountOnly).length ? setSure(side) : keep(side));
  const card = (p?: ProfileCard) =>
    p ? (
      <span className="sync-prof">
        <Avatar profile={p} size={22} />
        {p.name}
      </span>
    ) : (
      <span className="sync-prof faint">{t("Not there")}</span>
    );
  if (sure)
    return (
      <Confirm
        title={sure === "server" ? tn(hereOnly.length, "Delete {names} from this computer?", "Delete {names} from this computer?", { names: list(hereOnly) }) : tn(accountOnly.length, "Delete {names} from your account?", "Delete {names} from your account?", { names: list(accountOnly) })}
        action={sure === "server" ? t("Delete and keep the account's") : t("Delete and keep this computer's")}
        busy={settle.isPending}
        onBack={() => setSure(null)}
        onConfirm={() => keep(sure)}
      >
        {sure === "server"
          ? tn(hereOnly.length, "Their settings and saved sign-ins are deleted here. Their repositories stay on disk. The profiles on both sides take the account's settings.", "Their settings and saved sign-ins are deleted here. Their repositories stay on disk. The profiles on both sides take the account's settings.")
          : tn(accountOnly.length, "Your other computers delete them too at their next sync, with their settings and saved sign-ins. Their repositories stay on disk. The profiles on both sides take this computer's settings.", "Your other computers delete them too at their next sync, with their settings and saved sign-ins. Their repositories stay on disk. The profiles on both sides take this computer's settings.")}
      </Confirm>
    );
  const busy = settle.isPending;
  return (
    <Modal
      title={t("Your profiles differ here and on your account")}
      sub={t("Their sync waits until you pick")}
      width={620}
      onClose={() => !busy && onClose()}
      footer={
        <>
          <button className="btn btn-md" disabled={busy} title={t("This computer gets the account's profiles. The ones only here are deleted")} onClick={() => pick("server")}>{t("Keep the account's")}</button>
          <button className="btn btn-md" disabled={busy} title={t("The account gets this computer's profiles. The ones only on the account are deleted there and on your other computers")} onClick={() => pick("here")}>{t("profiles|Keep this computer's")}</button>
          <button className="btn btn-md btn-primary" disabled={busy} title={t("Every profile on both sides. Profiles with the same name take the account's settings")} onClick={() => keep("merge")}>
            {busy && <span className="spinner" />}
            {t("profiles|Merge")}
          </button>
        </>
      }
    >
      <table className="table sync-diff">
        <thead>
          <tr>
            <th>{t("This computer")}</th>
            <th>{t("Your account")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([h, a]) => (
            <tr key={(h ?? a)!.name}>
              <td>{card(h)}</td>
              <td>{card(a)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint" style={{ marginTop: 12 }}>
        {t("Profiles with the same name pair up. Merge keeps every profile on both sides, and the paired ones take the account's settings.")}
      </p>
    </Modal>
  );
}

/** Each field where the copies differ, by dotted path; a list counts as one field. */
function differences(here: unknown, server: unknown, mixed: unknown) {
  const flat = (v: unknown, path = "", out = new Map<string, unknown>()) => {
    if (v && typeof v === "object" && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) flat(x, path ? `${path}.${k}` : k, out);
    else out.set(path, v);
    return out;
  };
  const [a, b, m] = [flat(here), flat(server), flat(mixed)];
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  const paths = new Set([...a.keys(), ...b.keys(), ...(mixed === undefined ? [] : m.keys())]);
  return [...paths].filter((p) => !same(a.get(p), b.get(p)) || (mixed !== undefined && !same(m.get(p), a.get(p)))).map((path) => ({ path, here: a.get(path), server: b.get(path), mixed: m.get(path) }));
}

function FieldValue({ v }: { v: unknown }) {
  if (v === undefined) return <span className="faint">{t("Not set")}</span>;
  const text = typeof v === "string" ? v : JSON.stringify(v);
  return <span title={typeof v === "string" ? v : JSON.stringify(v, null, 2)}>{text.length > 140 ? `${text.slice(0, 140)}…` : text}</span>;
}

/** A conflict's two copies side by side, field by field, and the pick: either copy, or one AI mixes from both. */
function ConflictModal({ c, onClose }: { c: SyncConflict; onClose: () => void }) {
  const settle = useAction("account.settleSync", { invalidate: [["accountSync"], ["config"]], success: t("{name}: both computers now match", { name: conflictName(c) }) });
  const mix = useAction<unknown>("account.mixSync");
  const [mixed, setMixed] = useState<unknown>(undefined);
  const serverNewer = !!c.serverAt && Date.parse(c.serverAt) > Date.parse(c.hereAt);
  const rows = differences(c.here, c.server, mixed);
  const busy = settle.isPending || mix.isPending;
  const keep = (keep: "here" | "server" | "mixed") => settle.mutate({ key: c.key, keep, value: keep === "mixed" ? mixed : undefined }, { onSuccess: onClose });
  const newest = <span className="tag">{t("Newest")}</span>;
  return (
    <Modal
      title={t("{name} changed on two computers", { name: conflictName(c) })}
      sub={t("Sync waits until you pick the copy to keep")}
      width={760}
      onClose={() => !busy && onClose()}
      footer={
        <>
          {mixed === undefined ? (
            <button className="btn btn-md" disabled={busy} title={t("AI makes one copy from both. You see it here before keeping it")} onClick={() => mix.mutate({ ...c }, { onSuccess: setMixed })}>
              {mix.isPending && <span className="spinner" />}
              {t("Mix with AI")}
            </button>
          ) : (
            <button className="btn btn-md" disabled={busy} onClick={() => keep("mixed")}>{t("Keep the mix")}</button>
          )}
          <button className={`btn btn-md${serverNewer ? " btn-primary" : ""}`} disabled={busy} onClick={() => keep("server")}>{t("Keep the server's")}</button>
          <button className={`btn btn-md${serverNewer ? "" : " btn-primary"}`} disabled={busy} onClick={() => keep("here")}>{t("Keep this computer's")}</button>
        </>
      }
    >
      <table className="table sync-diff">
        <thead>
          <tr>
            <th>{t("Setting")}</th>
            <th>{t("This computer")} {!serverNewer && newest}<small>{t("Changed {date}", { date: when(c.hereAt) })}</small></th>
            <th>{t("Server")} {serverNewer && newest}<small>{c.serverAt ? t("Saved {date}", { date: when(c.serverAt) }) : t("Saved earlier")}</small></th>
            {mixed !== undefined && <th>{t("noun|Mix")}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.path}>
              <td className="mono">{r.path}</td>
              <td><FieldValue v={r.here} /></td>
              <td><FieldValue v={r.server} /></td>
              {mixed !== undefined && <td><FieldValue v={r.mixed} /></td>}
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

function EnterprisesBox({ s, open }: { s: AccountStatus; open: (id: string, title?: string) => void }) {
  const invites = useQuery({ queryKey: ["invitations"], queryFn: () => rpc<Invitation[]>("account.invitations") });
  const accept = useAction("account.acceptInvite", { invalidate: [["invitations"], ["account"]], success: t("Joined") });
  const decline = useAction("account.declineInvite", { invalidate: [["invitations"]] });
  const [creating, setCreating] = useState(false);
  const unlocked = s.keys === "unlocked";
  return (
    <SheetBox
      className="conn-box"
      title={t("Enterprises")}
      sub={t("shared project lists")}
      aside={<button className="btn btn-sm" disabled={!unlocked} title={unlocked ? undefined : t("Set up encryption first")} onClick={() => setCreating(true)}>{t("enterprise|New")}</button>}
    >
      <div className="sheet-col">
        {invites.data?.map((i) => (
          <SheetRow key={i.id} label={i.enterpriseName} tip={invitesAs(i.role)}>
            <button className="btn btn-sm btn-primary" disabled={accept.isPending} onClick={() => accept.mutate({ id: i.id })}>{t("Join")}</button>
            <button className="btn btn-sm btn-ghost" disabled={decline.isPending} onClick={() => decline.mutate({ id: i.id })}>{t("Decline")}</button>
          </SheetRow>
        ))}
        {s.enterprises?.map((e) => <SheetLink key={e.id} label={e.name} value={roleName(e.role)} onClick={() => open(`enterprise:${e.id}`, e.name)} />)}
        {!s.enterprises?.length && !invites.data?.length && <p className="hint">{t("None yet. An enterprise shares a project list with your team; it needs the Team plan.")}</p>}
      </div>
      {creating && <NewEnterprise onClose={() => setCreating(false)} open={open} />}
    </SheetBox>
  );
}

/**
 * A new enterprise, its key made on this computer. With `team`, the seats too, then Stripe's checkout for them in the browser.
 * `mine`: enterprises you can subscribe already, picked first, so a checkout you left unpaid doesn't leave a second one beside it.
 */
function NewEnterprise({ team, mine = [], onClose, open }: { team?: boolean; mine?: { id: string; name: string }[]; onClose: () => void; open: (id: string, title?: string) => void }) {
  const create = useAction<{ id: string; name: string }>("account.createEnterprise", { invalidate: [["account"]] });
  const checkout = useAction<{ url: string }>("account.checkout");
  const [pick, setPick] = useState(mine[0]?.id ?? "");
  const [name, setName] = useState("");
  const [seats, setSeats] = useState(5);
  const busy = create.isPending || checkout.isPending;
  const ok = (!!pick || !!name.trim()) && (!team || (Number.isInteger(seats) && seats >= 1));
  // mutateAsync: mutate's callbacks are dropped once the modal closes. A failed checkout still lands on the enterprise's page, which offers Subscribe again.
  const submit = async () => {
    const e = mine.find((x) => x.id === pick) ?? (await create.mutateAsync({ name: name.trim() }));
    if (team) await checkout.mutateAsync({ plan: "team", enterpriseId: e.id, seats }).then((r) => openExternal(r.url), () => {});
    onClose();
    open(`enterprise:${e.id}`, e.name);
  };
  return (
    <Modal
      title={team ? t("Subscribe to Team") : t("New enterprise")}
      onClose={onClose}
      footer={
        <button type="submit" form="enterprise-form" className="btn btn-md btn-primary" disabled={!ok || busy}>
          {busy && <span className="spinner" />}
          {team ? t("Subscribe") : t("Create")}
        </button>
      }
    >
      <form id="enterprise-form" className="col" style={{ gap: 14 }} onSubmit={(e) => { e.preventDefault(); if (ok && !busy) submit().catch(() => {}); }}>
        {mine.length > 0 && (
          <div className="field">
            <span className="flabel">{t("Enterprise")}</span>
            <Seg grid label={t("Enterprise")} value={pick} options={[...mine.map((e) => ({ value: e.id, label: e.name })), { value: "", label: t("enterprise|New") }]} onChange={setPick} />
          </div>
        )}
        {!pick && (
          <div className="field">
            <label htmlFor="enterprise-name">{team ? t("Enterprise name") : t("Name")}</label>
            <input id="enterprise-name" className="input" autoFocus data-no-mic value={name} onChange={(e) => setName(e.target.value)} />
          </div>
        )}
        {team && (
          <div className="field">
            <label htmlFor="enterprise-seats">{t("Seats")}</label>
            <input id="enterprise-seats" className="input" type="number" min={1} value={seats} onChange={(e) => setSeats(Number(e.target.value))} />
          </div>
        )}
        <p className="hint">
          {team
            ? t("Each member or pending invitation takes a seat, billed monthly. Stripe's checkout opens in your browser. Your first subscription starts with 7 free days.")
            : t("You own it. Its own key is made on this computer, and the server can't read its project list.")}
        </p>
      </form>
    </Modal>
  );
}

const roles = () => [
  { value: "admin", label: t("Admin") },
  { value: "member", label: t("Member") },
  { value: "viewer", label: t("Viewer") },
];
const rank = (r: Role) => ({ viewer: 0, member: 1, admin: 2, owner: 3 })[r];
const roleName = (r: Role) => ({ owner: t("Owner"), admin: t("Admin"), member: t("Member"), viewer: t("Viewer") })[r];
const invitesAs = (r: Role) => ({ owner: t("Invites you as owner"), admin: t("Invites you as admin"), member: t("Invites you as member"), viewer: t("Invites you as viewer") })[r];

/** A project the team list can take. `key`: its repository whatever the remote's form, as the engine compares them. */
type Candidate = { key: string; name: string; remote: string; private?: boolean };

/**
 * Picks projects for the team list: the ones opened on this computer, then the repositories of each linked Git host,
 * less those on the list already. The open project starts picked.
 */
function AddTeamProjects({ id, e, project, onClose }: { id: string; e: EnterpriseView; project?: Project; onClose: () => void }) {
  const hosts = useLinkedHosts();
  // The clone dialog's queries: one list fetched serves both.
  const repos = useQueries({ queries: hosts.map(([h]) => ({ queryKey: [h, "repos"], queryFn: () => rpc<GitHubRepo[]>(`${h}.repos`), staleTime: 5 * 60_000, retry: false })) });
  const add = useAction<{ added: number }>("account.addTeamProjects", { invalidate: [["enterprise", id], ["account"]], success: (r) => tn(r.added, "Added {n} project", "Added {n} projects") });
  const local: Candidate[] = e.local.map((l) => ({ key: remoteKey(l.remote), name: l.name, remote: l.remote }));
  const [picked, setPicked] = useState<string[]>(() => e.local.filter((l) => l.id === project?.id).map((l) => remoteKey(l.remote)));
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  // A repository shows once: in the first group that has it, and not at all once listed.
  const taken = new Set([...e.projects.flatMap((p) => (p.remote ? [remoteKey(p.remote)] : [])), ...local.map((c) => c.key)]);
  const groups = [
    { label: t("On this computer"), rows: local },
    ...hosts.map(([, label], i) => ({
      label,
      q: repos[i],
      rows: (repos[i].data ?? []).map((r): Candidate => ({ key: remoteKey(r.cloneUrl), name: r.fullName.split("/").pop() ?? r.fullName, remote: r.cloneUrl, private: r.private })).filter((c) => !taken.has(c.key) && !!taken.add(c.key)),
    })),
  ];
  const all = groups.flatMap((g) => g.rows);
  const chosen = all.filter((c) => picked.includes(c.key));
  const toggle = (k: string) => setPicked((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));
  const submit = () => chosen.length && add.mutate({ enterpriseId: id, projects: chosen.map(({ name, remote }) => ({ name, remote })) }, { onSuccess: onClose });
  return (
    <Modal
      title={t("Add projects")}
      width={640}
      onClose={add.isPending ? undefined : onClose}
      footer={
        <button className="btn btn-md btn-primary" disabled={!chosen.length || add.isPending} onClick={submit}>
          {add.isPending && <span className="spinner" />}
          {chosen.length ? tn(chosen.length, "Add {n} project", "Add {n} projects") : t("Add")}
        </button>
      }
    >
      <div className="col" style={{ gap: 14 }}>
        <input className="input" type="search" placeholder={t("Search by name or remote")} aria-label={t("Search projects")} autoFocus data-no-mic value={search} onChange={(ev) => setSearch(ev.target.value)} />
        <div className="col" style={{ gap: 14, maxHeight: "min(480px, 55vh)", overflowY: "auto" }}>
          {groups.map((g) => {
            const shown = g.rows.filter((c) => !term || `${c.name} ${c.remote}`.toLowerCase().includes(term));
            return (
              <section key={g.label} className="col" style={{ gap: 6 }}>
                <h3 className="label">{g.label}</h3>
                <ul className="list">
                  {"q" in g && g.q.isPending && <li className="list-row muted"><span className="spinner" /> {t("Loading your repositories…")}</li>}
                  {(!("q" in g) || g.q.isSuccess) && !shown.length && <li className="list-row faint">{term ? t("No match.") : t("None left to add.")}</li>}
                  {shown.slice(0, SHOWN_REPOS).map((c) => (
                    <li key={c.key}>
                      <label className="check list-row list-link" style={{ minHeight: 44 }}>
                        <input type="checkbox" checked={picked.includes(c.key)} onChange={() => toggle(c.key)} />
                        <span className="col grow" style={{ gap: 2, minWidth: 0 }}>
                          <span className="ellipsis">{c.name}</span>
                          <span className="faint mono ellipsis" style={{ fontSize: 11.5 }}>{shortRemote(c.remote)}</span>
                        </span>
                        {c.private && <span className="pill faint">{t("repo|Private")}</span>}
                      </label>
                    </li>
                  ))}
                </ul>
                {shown.length > SHOWN_REPOS && <span className="hint">{tn(shown.length - SHOWN_REPOS, "{n} more. Search to narrow the list.", "{n} more. Search to narrow the list.")}</span>}
                {"q" in g && g.q.error && <ErrorBox error={g.q.error} />}
              </section>
            );
          })}
        </div>
        {!hosts.length && <p className="hint">{t("Link GitHub, GitLab, Bitbucket or Gitea under Git providers to pick from their repositories too.")}</p>}
      </div>
    </Modal>
  );
}

export function EnterprisePage({ id, project, back, open }: { id: string; project?: Project; back: () => void; open: (id: string, title?: string) => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["enterprise", id], queryFn: () => rpc<EnterpriseView>("account.enterprise", { id }) });
  useRefreshOnFocus();
  const me = useAccount().data?.user?.id;
  const refresh = { invalidate: [["enterprise", id], ["account"]] };
  const invite = useAction("account.invite", { ...refresh, success: t("Invited: they accept it from their Gitnetix account") });
  const revoke = useAction("account.revokeInvite", refresh);
  const setRole = useAction("account.setRole", refresh);
  const remove = useAction("account.removeMember", refresh);
  const share = useAction("account.shareKey", { ...refresh, success: t("Key given") });
  const rotate = useAction("account.rotateKey", { ...refresh, success: t("New key made; the list was encrypted again") });
  const drop = useAction("account.removeTeamProject", refresh);
  const checkout = useAction<{ url: string }>("account.checkout");
  const portal = useAction<{ url: string }>("account.portal");
  const del = useAction("account.deleteEnterprise", { invalidate: [["account"]] });
  const projects = useConfig().data?.projects ?? [];
  const [who, setWho] = useState("");
  const [role, setNewRole] = useState<Role>("member");
  const [giving, setGiving] = useState<EnterpriseView["waiting"][number] | null>(null);
  const [cloning, setCloning] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [seats, setSeats] = useState(5);
  if (q.isPending) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const e = q.data;
  const admin = rank(e.role) >= 2;
  const team = e.billing.plan === "team";
  const canAdd = e.hasKey && rank(e.role) >= 1 && team;
  const sendInvite = () => {
    const v = who.trim().replace(/^@/, "");
    if (v) invite.mutate({ enterpriseId: id, ...(v.includes("@") ? { email: v } : { login: v }), role }, { onSuccess: () => setWho("") });
  };
  return (
    <>
      <SheetGrid>
        <SheetBox
          className="conn-box"
          title={t("Team projects")}
          sub={e.hasKey ? num(e.projects.length) : t("projects|Locked")}
          aside={canAdd && <button className="btn btn-sm" onClick={() => setAdding(true)}>{t("Add projects")}</button>}
        >
          <div className="sheet-col">
            {!e.hasKey && <p className="hint">{t("An admin gives you this enterprise's key once they checked your account key's code. Until then its list stays locked.")}</p>}
            {admin && e.rotateKey && (
              <SheetRow label={t("Someone left")} tip={t("Make a new key so they can't open what is added from now on; the list is encrypted again with it")}>
                <button className="btn btn-sm btn-primary" disabled={rotate.isPending} onClick={() => rotate.mutate({ enterpriseId: id })}>{t("New key")}</button>
              </SheetRow>
            )}
            {e.projects.map((p) =>
              p.locked ? (
                <SheetRow key={p.id} label={t("Locked project")} tip={t("Encrypted with a key you don't have")} />
              ) : (
                <SheetRow key={p.id} label={p.name ?? ""} tip={p.remote}>
                  {p.here ? <span className="sheet-v">{t("On this computer")}</span> : <button className="btn btn-sm" onClick={() => setCloning(p.remote ?? "")}>{t("Clone")}</button>}
                  {rank(e.role) >= 1 && <button className="btn btn-sm btn-ghost" aria-label={t("Remove {name} from the team list", { name: p.name ?? "" })} onClick={() => drop.mutate({ enterpriseId: id, id: p.id })}><Icon name="trash" size={12} /></button>}
                </SheetRow>
              ),
            )}
            {e.hasKey && !e.projects.length && <p className="hint">{canAdd ? t("No projects yet. Add them from this computer or your Git host.") : t("No projects yet.")}</p>}
          </div>
        </SheetBox>

        <SheetBox className="conn-box" title={t("Members")} sub={t("{n} of {total}", { n: num(e.members.length), total: num(e.seats) })}>
          <div className="sheet-col">
            {e.members.map((m) =>
              admin && m.role !== "owner" && m.userId !== me && rank(e.role) > rank(m.role) ? (
                <SheetRow key={m.userId} label={`@${m.login}`}>
                  <MenuChoice className="sheet-val" alignRight label={t("Role of @{login}", { login: m.login })} value={m.role} options={roles().filter((r) => rank(r.value as Role) <= rank(e.role))} onChange={(v) => setRole.mutate({ enterpriseId: id, userId: m.userId, role: v })} />
                  <button className="btn btn-sm btn-ghost" aria-label={t("Remove {name}", { name: `@${m.login}` })} onClick={() => remove.mutate({ enterpriseId: id, userId: m.userId })}><Icon name="trash" size={12} /></button>
                </SheetRow>
              ) : (
                <SheetRow key={m.userId} label={`@${m.login}`}>
                  <span className="sheet-v">{roleName(m.role)}</span>
                  {m.userId === me && m.role !== "owner" && <button className="btn btn-sm btn-ghost" onClick={() => remove.mutate({ enterpriseId: id, userId: m.userId }, { onSuccess: back })}>{t("Leave")}</button>}
                </SheetRow>
              ),
            )}
            {admin && (
              <>
                <SheetLabel tip={t("By GitHub login or email; they accept it from their own Gitnetix account")}>{t("Invite")}</SheetLabel>
                <form className="row" style={{ gap: 8 }} onSubmit={(ev) => { ev.preventDefault(); sendInvite(); }}>
                  <input className="input grow" placeholder={t("GitHub login or email")} aria-label={t("GitHub login or email")} data-no-mic value={who} onChange={(ev) => setWho(ev.target.value)} />
                  <button type="submit" className="btn btn-sm" disabled={!who.trim() || invite.isPending}>{t("Invite")}</button>
                </form>
                <Seg label={t("Invited as")} value={role} options={roles().filter((r) => rank(r.value as Role) <= rank(e.role)) as { value: Role; label: string }[]} onChange={setNewRole} />
                {e.invitations.map((i) => (
                  <SheetRow key={i.id} label={i.login ? `@${i.login}` : (i.email ?? "")} tip={t("Invited, not joined yet")}>
                    <span className="sheet-v">{roleName(i.role)}</span>
                    <button className="btn btn-sm btn-ghost" onClick={() => revoke.mutate({ enterpriseId: id, id: i.id })}>{t("Cancel")}</button>
                  </SheetRow>
                ))}
              </>
            )}
          </div>
        </SheetBox>

        {e.hasKey && <PoliciesBox id={id} policies={e.policies} admin={admin} project={project} />}
        {e.hasKey && <TeamTemplatesBox id={id} shared={e.templates ?? []} admin={admin} />}

        {admin && !!e.waiting.length && (
          <SheetBox className="conn-box" title={t("Waiting for the key")} sub={num(e.waiting.length)}>
            <div className="sheet-col">
              {e.waiting.map((w) => (
                <SheetRow key={w.userId} label={`@${w.login}`} tip={t("Give the key once they read you the same code from their Gitnetix account")}>
                  <span className="sheet-v mono">{w.fingerprint}</span>
                  <button className="btn btn-sm btn-primary" onClick={() => setGiving(w)}>{t("Give key")}</button>
                </SheetRow>
              ))}
            </div>
          </SheetBox>
        )}

        <SheetBox className="conn-box" title={t("Plan")} sub={team ? tn(e.seats, "Team, {n} seat", "Team, {n} seats") : t("No plan")}>
          <div className="sheet-col">
            {!team && admin && (
              <SheetRow label="Team" tip={t("Per seat and month. Members get the Pro features too. Your first subscription starts with 7 free days")}>
                <input className="input" type="number" min={Math.max(1, e.members.length)} aria-label={t("Seats")} style={{ width: 70 }} value={seats} onChange={(ev) => setSeats(Number(ev.target.value))} />
                <button className="btn btn-sm btn-primary" disabled={checkout.isPending} onClick={() => checkout.mutate({ plan: "team", enterpriseId: id, seats }, { onSuccess: (r) => openExternal(r.url) })}>{t("Subscribe")}</button>
              </SheetRow>
            )}
            {team && admin && (
              <SheetRow label={t("Billing")} tip={t("Seats, card, invoices and cancelling, on Stripe")}>
                <button className="btn btn-sm" onClick={() => portal.mutate({ enterpriseId: id }, { onSuccess: (r) => openExternal(r.url) })}>
                  {t("Manage")}
                  <Icon name="external" size={12} />
                </button>
              </SheetRow>
            )}
            {!admin && <p className="hint">{team ? t("Paid by the enterprise.") : t("An admin subscribes the enterprise to Team.")}</p>}
            {admin && team && <SheetLink label={t("Log")} tip={t("Who did what in the enterprise: members, roles, keys, policies, projects")} value={t("Last 12 months")} onClick={() => open(`enterpriseLog:${id}`, t("{name} log", { name: e.name }))} />}
            {e.role === "owner" && (
              <SheetRow label={t("Delete")} tip={t("Deletes the enterprise, its list and its key for everyone, and ends its subscription")}>
                <button className="btn btn-sm btn-danger" onClick={() => setDeleting(true)}>{t("Delete enterprise")}</button>
              </SheetRow>
            )}
          </div>
        </SheetBox>
      </SheetGrid>
      {giving && (
        <Modal
          title={t("Give @{login} the key?", { login: giving.login })}
          onClose={() => setGiving(null)}
          footer={
            <>
              <button className="btn btn-md btn-primary" disabled={share.isPending} onClick={() => share.mutate({ enterpriseId: id, userId: giving.userId, publicKey: giving.publicKey }, { onSuccess: () => setGiving(null) })}>{t("Codes match, give it")}</button>
            </>
          }
        >
          <div className="col" style={{ gap: 12 }}>
            <p className="m-text">{t("Ask @{login} to read you the code of their account key, from Settings, Gitnetix account. Give the key only if it is this one:", { login: giving.login })}</p>
            <span className="mono" style={{ fontSize: 18, letterSpacing: 1 }}>{giving.fingerprint}</span>
            {Date.now() - Date.parse(giving.keysCreatedAt) < 7 * 86_400_000 && <p className="hint">{t("Their key is less than a week old: check it by voice, not by message.")}</p>}
          </div>
        </Modal>
      )}
      {adding && <AddTeamProjects id={id} e={e} project={project} onClose={() => setAdding(false)} />}
      {cloning !== null && <CloneModal base={projects[0]?.path.replace(/[\\/][^\\/]+$/, "") || "~"} url={cloning} onClose={() => setCloning(null)} onDone={() => { setCloning(null); qc.invalidateQueries({ queryKey: ["enterprise", id] }); }} />}
      {deleting && (
        <Confirm title={t("Delete {name}?", { name: e.name })} action={t("Delete enterprise")} busy={del.isPending} onBack={() => setDeleting(false)} onConfirm={() => del.mutate({ enterpriseId: id }, { onSuccess: back })}>
          {t("Its project list, its key and every membership go, for everyone, and its subscription ends. The repositories themselves stay where they are.")}
        </Confirm>
      )}
    </>
  );
}

const AGENTS = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "agy", label: "Antigravity" },
  { id: "copilot", label: "Copilot" },
  { id: "ollama", label: "Ollama" },
];

/** The enterprise's policies: admins turn them on, members see what applies. Each member's Gitnetix enforces them on the projects of the list. */
function PoliciesBox({ id, policies: p, admin, project }: { id: string; policies: Policies; admin: boolean; project?: Project }) {
  const save = useAction("account.setPolicies", { invalidate: [["enterprise", id], ["accountSync"]], success: t("Saved: each member's Gitnetix applies it at its next sync") });
  const set = (patch: Partial<Policies>) => save.mutate({ enterpriseId: id, policies: { ...p, ...patch } });
  const shown = p.branchTypes.join(" ");
  const [types, setTypes] = useState(shown);
  useEffect(() => setTypes(shown), [shown]);
  const saveTypes = () => {
    const list = types.split(/[\s,]+/).filter(Boolean);
    if (list.join(" ") !== shown) set({ branchTypes: list });
  };
  // Turned on, the list starts from the open project's own types.
  const firstTypes = project?.branchTypes.list.map((t) => t.id).filter((t) => t !== "release") ?? ["feat", "fix", "chore"];
  const on = [p.protectedBranches, p.signedCommits, p.branchTypes.length > 0, p.agents !== null, p.agentsAsk].filter(Boolean).length;
  const off = !admin || save.isPending;
  return (
    <SheetBox className="conn-box" title={t("Policies")} sub={on ? tn(on, "{n} on", "{n} on") : t("policies|None")}>
      <div className="sheet-col">
        <p className="hint">{admin ? t("Rules every member's Gitnetix follows on this list's projects. None is on until you turn it on.") : t("Rules every member's Gitnetix follows on this list's projects. Admins set them.")}</p>
        <SheetSwitch label={t("Protected branches")} tip={t("No push straight to the default branch or a release branch: changes reach them through pull requests")} on={p.protectedBranches} disabled={off} flip={() => set({ protectedBranches: !p.protectedBranches })} />
        <SheetSwitch label={t("Signed commits")} tip={t("Gitnetix signs every commit. Members without a signing key can't commit until they turn on Sign commits with my SSH key in their profile")} on={p.signedCommits} disabled={off} flip={() => set({ signedCommits: !p.signedCommits })} />
        <SheetSwitch label={t("Branch types")} tip={t("New branches of these types only: the new branch dialogs offer just these")} on={p.branchTypes.length > 0} disabled={off} flip={() => set({ branchTypes: p.branchTypes.length ? [] : firstTypes })} />
        {p.branchTypes.length > 0 && (
          <form className="sheet-row sub" onSubmit={(ev) => { ev.preventDefault(); saveTypes(); }}>
            <input className="input mono" style={{ flex: 1, marginLeft: 14 }} aria-label={t("Branch types, separated by spaces")} data-no-mic disabled={off} value={types} onChange={(ev) => setTypes(ev.target.value)} onBlur={saveTypes} />
          </form>
        )}
        <SheetSwitch label={t("Agents")} tip={t("Agents of the providers turned on below only")} on={p.agents !== null} disabled={off} flip={() => set({ agents: p.agents ? null : ["claude"] })} />
        {p.agents &&
          AGENTS.map((a) => (
            <SheetSwitch key={a.id} sub label={a.label} on={p.agents!.includes(a.id)} disabled={off} flip={() => set({ agents: p.agents!.includes(a.id) ? p.agents!.filter((x) => x !== a.id) : [...p.agents!, a.id] })} />
          ))}
        <SheetSwitch label={t("No Bypass")} tip={t("Agents ask before acting, or let their own safety check decide (Auto-approve). Only Claude Code and Copilot can, so other agents don't run")} on={p.agentsAsk} disabled={off} flip={() => set({ agentsAsk: !p.agentsAsk })} />
      </div>
    </SheetBox>
  );
}

/** The templates the enterprise shares: each member's Gitnetix uses them before their own on the list's projects. Admins share theirs. */
function TeamTemplatesBox({ id, shared, admin }: { id: string; shared: Template[]; admin: boolean }) {
  const q = useTemplates();
  const save = useAction("account.setTeamTemplates", { invalidate: [["enterprise", id], ["accountSync"]], success: t("Shared: each member's Gitnetix uses them from its next sync") });
  const own = q.data?.templates ?? [];
  const ids = shared.map((t) => t.id);
  const kind = (t: Template) => q.data?.kinds.find((k) => k.id === t.kind)?.label ?? t.kind;
  const share = (next: string[]) => save.mutate({ enterpriseId: id, ids: next });
  // Another admin's shared templates aren't on this computer: listed too, so they can be turned off.
  const rows = admin ? [...own, ...shared.filter((s) => !own.some((t) => t.id === s.id))] : shared;
  const edited = (s: Template) => {
    const t = own.find((o) => o.id === s.id);
    return !!t && (t.name !== s.name || t.body !== s.body || t.isDefault !== s.isDefault || (t.model ?? null) !== (s.model ?? null) || JSON.stringify(t.rules) !== JSON.stringify(s.rules));
  };
  const off = !admin || save.isPending;
  return (
    <SheetBox
      className="conn-box"
      title={t("Templates")}
      sub={ids.length ? tn(ids.length, "{n} shared", "{n} shared") : t("None")}
      aside={admin && shared.some(edited) && <button className="btn btn-sm" disabled={off} onClick={() => share(ids)}>{t("Share your edits")}</button>}
    >
      <div className="sheet-col">
        <p className="hint">{admin ? t("Each member's Gitnetix writes with these before their own templates on this list's projects. Turn on the templates of yours to share.") : t("Each member's Gitnetix writes with these before their own templates on this list's projects. Admins share them.")}</p>
        {rows.map((tp) =>
          admin ? (
            <label key={tp.id} className="sheet-row">
              <SheetKey label={tp.name} />
              <span className="sheet-v">{kind(tp)}</span>
              <input type="checkbox" role="switch" className="switch" aria-label={t("Share {name}", { name: tp.name })} checked={ids.includes(tp.id)} disabled={off} onChange={() => share(ids.includes(tp.id) ? ids.filter((x) => x !== tp.id) : [...ids, tp.id])} />
            </label>
          ) : (
            <SheetRow key={tp.id} label={tp.name}>
              <span className="sheet-v">{kind(tp)}</span>
            </SheetRow>
          ),
        )}
        {!rows.length && <p className="hint">{t("None shared.")}</p>}
      </div>
    </SheetBox>
  );
}

interface Live { on: boolean; connected: boolean; projects: { id: string; name: string; live: boolean; error: string | null }[] }

/** Live updates: webhooks on GitHub, GitLab, Bitbucket and Gitea for this computer's projects, brought by the relay. Off until turned on: it adds the webhooks. */
function LiveBox() {
  const q = useQuery({ queryKey: ["live"], queryFn: () => rpc<Live>("account.live") });
  const set = useAction<Live>("account.setLive", { invalidate: [["live"]], success: (r) => (r.on ? t("Live updates on") : t("Live updates off: the webhooks are removed")) });
  const l = q.data;
  return (
    <SheetBox className="conn-box" title={t("Live updates")} sub={!l?.on ? t("live|Off") : l.connected ? t("live|Connected") : t("Connecting…")}>
      <div className="sheet-col">
        <SheetSwitch
          label={t("Live updates")}
          tip={t("Pull requests, checks and pushes show as they happen, without waiting for the next check. One switch for every profile: Gitnetix adds a webhook to each GitHub, GitLab, Bitbucket and Gitea repository you administer in the profile in use, and removes every profile's when you turn this off")}
          on={!!l?.on}
          disabled={!l || set.isPending}
          flip={() => set.mutate({ on: !l?.on })}
        />
        {set.isPending && <p className="hint">{t("Adding webhooks…")}</p>}
        {l?.on &&
          l.projects.map((p) => (
            <SheetRow key={p.id} label={p.name} tip={p.error ?? t("A webhook brings its changes")}>
              <span className={`sheet-v${p.live ? "" : " none"}`}>{p.live ? t("Live") : t("Checked as before")}</span>
            </SheetRow>
          ))}
      </div>
    </SheetBox>
  );
}

interface Phones {
  on: boolean;
  connected: boolean;
  /** `paired` means it finished pairing here, not only redeemed the code on the server. */
  phones: { id: string; name: string; platform: string; paired: boolean; connected: boolean; lastSeenAt: string | null }[];
}

/** The web page phones open to reach this computer from anywhere (release.yml `phone-page`). */
const PHONE_PAGE = "https://app.gitnetix.app";

/** The phone page as a link that opens in the browser. */
const PhonePageLink = ({ className }: { className?: string }) => (
  <a className={className} href={PHONE_PAGE} onClick={(e) => { e.preventDefault(); openExternal(PHONE_PAGE); }}>app.gitnetix.app</a>
);

/**
 * Phones paired with this computer. While `watching` (a pairing code shows; unset: while From anywhere is on),
 * `onPaired` runs once a phone finishes pairing. No polling: each read asks the server, and the engine's
 * `phonesChanged` event says when a phone paired (hooks.ts).
 */
function usePhones(watching: boolean | undefined, onPaired: () => void) {
  const q = useQuery({ queryKey: ["phones"], queryFn: () => rpc<Phones>("phones.status") });
  const on = watching ?? !!q.data?.on;
  const paired = q.data?.phones.filter((ph) => ph.paired).length ?? 0;
  const before = useRef<number | null>(null);
  useEffect(() => {
    if (!on) before.current = null;
    else if (before.current === null) before.current = paired;
    else if (paired > before.current) {
      before.current = paired;
      onPaired();
      toast(t("Paired. Your phone reaches this computer from anywhere"), "ok");
    }
  }, [on, paired]);
  return q;
}

/** The link in the pairing QR code. The server's code in it lasts 2 minutes, so a new one comes before it runs out. */
const usePairLink = (enabled = true) =>
  useQuery({ queryKey: ["phonePair"], queryFn: () => rpc<{ link: string; expiresIn: number }>("phones.pair"), enabled, refetchInterval: 100_000, gcTime: 0, retry: false });

/** Copies a fresh pairing link, its code good for its full 2 minutes (the one on screen may have seconds left), and says so. */
const copyPairLink = (q: ReturnType<typeof usePairLink>) =>
  q.refetch().then((r) => r.data && copyToClipboard(r.data.link, t("Pairing link copied. Paste it within 2 minutes: it works once"), 8000));

const PhoneIcon = () => (
  <span className="phone-icon">
    <Icon name="phone" size={18} />
  </span>
);

const PhoneHead = ({ tag, children }: { tag: string; children: ReactNode }) => (
  <div className="col" style={{ gap: 4, minWidth: 0 }}>
    <div className="phone-title-row">
      <strong className="phone-title">{t("Gitnetix on your phone")}</strong>
      <span className="tag">{tag}</span>
    </div>
    <p className="hint" style={{ margin: 0 }}>{children}</p>
  </div>
);

/** What Pro gives a phone, under the card's head while it isn't on. */
const PhonePerks = () => (
  <ul className="phone-perks">
    <li><Icon name="check" size={12} />{t("Any network, 5G included")}</li>
    <li><Icon name="check" size={12} />{t("Nothing to install: it opens in the phone's browser")}</li>
    <li><Icon name="check" size={12} />{t("Encrypted end to end: the server can't read it")}</li>
  </ul>
);

/**
 * Gitnetix on a phone, beside the profile in Settings. Without Pro: what Pro unlocks. With Pro: the switch,
 * then the pairing QR code with the phone page to photograph it from.
 */
export function PhoneCard({ open }: { open: (id: string) => void }) {
  const s = useAccount().data;
  if (!s) return null;
  // On a paired phone too: its pairing code pairs another phone, or its Home Screen copy.
  if (s.signedIn && paid(s)) return <ProPhoneCard login={s.user?.login} open={open} />;
  if (!isLocal) return null;
  return (
    <div className="phone-card phone-pitch">
      <PhoneIcon />
      <PhoneHead tag="Pro">{t("Code and manage agents from your phone, wherever you are.")}</PhoneHead>
      <PhonePerks />
      <div className="phone-foot">
        <span className="hint">{t("Your first subscription starts with 7 free days.")}</span>
        <button className="btn btn-sm btn-primary" onClick={() => open("account")}>{t("Unlock Pro")}</button>
      </div>
    </div>
  );
}

function ProPhoneCard({ login, open }: { login?: string; open: (id: string) => void }) {
  const qc = useQueryClient();
  // A paired phone used up the code, so the next one shows.
  const q = usePhones(undefined, () => qc.invalidateQueries({ queryKey: ["phonePair"] }));
  const set = useAction<Phones>("phones.set", { invalidate: [["phones"]] });
  const p = q.data;
  // Not while idle: each code is one more on the server. Back, a fresh one comes at once.
  const idle = useIdle();
  const link = usePairLink(!!p?.on && !idle);
  if (q.error)
    return (
      <div className="phone-card">
        <PhoneIcon />
        <PhoneHead tag="Pro">{t("Gitnetix can't reach your account right now.")}</PhoneHead>
        <div className="phone-foot"><ErrorBox error={q.error} /></div>
      </div>
    );
  if (!p) return null;
  const paired = p.phones.filter((ph) => ph.paired).length;
  if (!p.on)
    return (
      <div className="phone-card phone-pitch">
        <PhoneIcon />
        <PhoneHead tag={t("phone|Off")}>{t("Code and manage agents from your phone, wherever you are. Turn it on to pair one.")}</PhoneHead>
        <PhonePerks />
        <div className="phone-foot">
          <span className="hint">{paired ? tn(paired, "{n} phone paired, waiting until you turn it on.", "{n} phones paired, waiting until you turn it on.") : t("No phone paired yet.")}</span>
          <button className="btn btn-sm btn-primary" disabled={set.isPending} onClick={() => set.mutate({ on: true })}>{t("Turn on")}</button>
        </div>
      </div>
    );
  return (
    <div className="phone-card phone-pair">
      {link.data ? (
        <div className="phone-qr" role="img" aria-label={t("QR code to pair your phone")} dangerouslySetInnerHTML={{ __html: renderSVG(link.data.link) }} />
      ) : (
        <div className="phone-qr phone-qr-wait">{link.error ? <Icon name="alert" size={18} /> : <Loading />}</div>
      )}
      <div className="col" style={{ gap: 12, minWidth: 0 }}>
        <PhoneHead tag={p.connected ? t("phone|On") : t("Connecting")}>
          {login
            ? t("Point a phone's camera at this code and open its link. The phone page pairs. Then sign in with GitHub as @{login}.", { login })
            : t("Point a phone's camera at this code and open its link. The phone page pairs. Then sign in with GitHub.")}
        </PhoneHead>
        <div className="phone-kv">
          <span>{t("Page")}</span>
          <PhonePageLink className="mono ellipsis" />
          <button className="btn btn-ghost btn-icon btn-sm" aria-label={t("Copy link")} data-tip={t("Copy link")} onClick={() => copyToClipboard(PHONE_PAGE)}>
            <Icon name="copy" size={13} />
          </button>
          <span>{t("Code")}</span>
          <span className="ellipsis">{t("Copy it to paste instead of scanning")}</span>
          <button className="btn btn-ghost btn-icon btn-sm" aria-label={t("Copy pairing link")} data-tip={t("Copy pairing link. Paste it on the phone page, on a phone or another computer. It works once, within 2 minutes")} disabled={!link.data} onClick={() => copyPairLink(link)}>
            <Icon name="copy" size={13} />
          </button>
          <span>{t("Phones")}</span>
          <span className="ellipsis">{paired ? tn(paired, "{n} paired", "{n} paired") : t("None yet")}</span>
          {/* The phone list is on the computer's Account page only. */}
          {isLocal ? (
            <button className="btn btn-ghost btn-icon btn-sm" aria-label={t("Manage phones")} data-tip={t("Manage phones")} onClick={() => open("account")}>
              <Icon name="chevronRight" size={13} />
            </button>
          ) : (
            <span />
          )}
        </div>
      </div>
      <div className="phone-foot">
        {link.error ? <ErrorBox error={link.error} /> : <p className="hint" style={{ margin: 0 }}>{t("Each code works once and renews by itself. A paired phone can do everything this window can, so remove a phone you lose.")}</p>}
      </div>
    </div>
  );
}

/** Phones paired here reach this computer through the Gitnetix relay, encrypted end to end (crates/core/src/phone.rs). */
function PhoneBox({ login }: { login?: string }) {
  const [pairing, setPairing] = useState(false);
  // While the code shows, the list says when the phone finished pairing.
  const q = usePhones(pairing, () => setPairing(false));
  const set = useAction<Phones>("phones.set", { invalidate: [["phones"]] });
  const remove = useAction("phones.remove", { invalidate: [["phones"]], success: t("Removed. That phone can't reach this computer any more") });
  const p = q.data;
  return (
    <SheetBox className="conn-box" title={t("Your phone from anywhere")} sub={!p?.on ? t("phone|Off") : p.connected ? t("phone|On") : t("Connecting…")}>
      <div className="sheet-col">
        {q.error && <ErrorBox error={q.error} />}
        <SheetSwitch
          label={t("From anywhere")}
          tip={t("Phones you pair here reach this computer through the Gitnetix relay, on any network, whatever profile is in use. What they send is encrypted on the phone and opened only here, so the server can't read it or send its own commands. Off, paired phones wait until you turn it back on")}
          on={!!p?.on}
          disabled={!p || set.isPending}
          flip={() => set.mutate({ on: !p?.on })}
        />
        {p?.on && (
          <>
            <SheetRow label={t("Phone page")} tip={t("Show QR code opens it on your phone and pairs. On iPhone, a copy on the home screen doesn't share the browser's pairing: pair that copy with its Take a photo of the QR code button")}>
              <PhonePageLink className="sheet-v mono" />
              <button className="btn btn-sm btn-ghost" aria-label={t("Copy link")} data-tip={t("Copy link")} onClick={() => copyToClipboard(PHONE_PAGE)}>
                <Icon name="copy" size={12} />
              </button>
            </SheetRow>
            <SheetRow label={t("Pair a phone")} tip={t("A QR code for your phone's camera")}>
              <button className="btn btn-sm btn-primary" onClick={() => setPairing(true)}>{t("Show QR code")}</button>
            </SheetRow>
          </>
        )}
        {!!p?.phones.length && <SheetLabel tip={t("Remove any phone you lose")}>{t("Phones")}</SheetLabel>}
        {p?.phones.map((ph) => (
          <SheetRow key={ph.id} label={ph.name} tip={ph.paired ? t("Paired with this computer") : t("Scanned the code but didn't finish pairing. Remove it and pair again")}>
            <span className={`sheet-v${ph.connected ? "" : " none"}`}>{!ph.paired ? t("Not finished") : ph.connected ? t("Connected") : ph.lastSeenAt ? t("Seen {ago}", { ago: ago(ph.lastSeenAt) }) : t("Not connected yet")}</span>
            <button className="btn btn-sm btn-ghost" aria-label={t("Remove {name}", { name: ph.name })} data-tip={t("Remove {name}", { name: ph.name })} disabled={remove.isPending} onClick={() => remove.mutate({ id: ph.id })}>
              <Icon name="trash" size={12} />
            </button>
          </SheetRow>
        ))}
      </div>
      {pairing && <PairPhone login={login} onClose={() => setPairing(false)} />}
    </SheetBox>
  );
}

/** A computer of the account: its sign-ins and its relay device, merged by the server, with the phones paired to it. A
 * sign-in without this app's key (a phone while it pairs) has the kind `signin`. */
interface AccountComputer {
  id: string;
  kind: "computer" | "signin";
  name: string;
  platform: string;
  current: boolean;
  signedIn: boolean;
  lastUsedAt: string | null;
  online: boolean;
  /** On the relay: one of the account's 5 computers there. */
  relay: boolean;
  phones: { id: string; name: string; platform: string; lastSeenAt: string | null; online: boolean }[];
}

/** The server's limit of computers on the relay (the back-end's src/routes/devices.ts). */
const MAX_COMPUTERS = 5;
const useComputers = () => useQuery({ queryKey: ["accountComputers"], queryFn: () => rpc<AccountComputer[]>("account.computers") });
const computerStatus = (c: AccountComputer) => (c.current ? t("This computer") : c.online ? t("Online") : !c.signedIn ? t("Signed out") : c.lastUsedAt ? t("Active {ago}", { ago: ago(c.lastUsedAt) }) : t("Signed in"));

/** The account has its 5 computers on the relay, so turning on your phone from anywhere or live updates here was
 * refused: asks which one to remove, then runs again what was refused (lib/makeRoom.ts). */
export function MakeRoom() {
  const ask = useRoomAsk();
  return ask && <RoomPicker />;
}

function RoomPicker() {
  const q = useComputers();
  const remove = useAction("account.removeComputer", { invalidate: [["accountComputers"], ["phones"]] });
  const counted = (q.data ?? []).filter((c) => c.relay && !c.current);
  const close = () => !remove.isPending && endRoom(false);
  return (
    <Modal title={t("Make room for this computer")} sub={tn(MAX_COMPUTERS, "{n} computer on the relay", "{n} computers on the relay")} onClose={close} width={500}>
      <div className="col" style={{ gap: 8 }}>
        <p className="hint" style={{ margin: 0 }}>
          {tn(MAX_COMPUTERS, "Your phone from anywhere and live updates reach {n} computer of your account at most. Remove one you no longer use: it is signed out, and its phones are removed. It signs in again to come back.", "Your phone from anywhere and live updates reach {n} computers of your account at most. Remove one you no longer use: it is signed out, and its phones are removed. It signs in again to come back.")}
        </p>
        {q.isPending && <Loading />}
        {q.error && <ErrorBox error={q.error} />}
        {counted.map((c) => (
          <div key={c.id} className="row pair-pc">
            <span className="grow ellipsis">{c.name || t("Computer")}</span>
            <span className="hint">{c.phones.length ? `${computerStatus(c)}, ${tn(c.phones.length, "{n} phone", "{n} phones")}` : computerStatus(c)}</span>
            <button className="btn btn-sm btn-danger" disabled={remove.isPending} onClick={() => remove.mutate({ id: c.id }, { onSuccess: () => endRoom(true) })}>
              {t("Remove")}
            </button>
          </div>
        ))}
      </div>
    </Modal>
  );
}

/** Every computer signed in to the account or still on its relay, with the phones paired to each. A computer removed
 * signs in again to come back, a phone pairs again. This one signs out with Sign out instead. */
function ComputersBox() {
  const q = useComputers();
  const done = { invalidate: [["accountComputers"], ["phones"]] };
  const removeComputer = useAction("account.removeComputer", { ...done, success: t("Removed. It signs in again to come back") });
  const removePhone = useAction("account.removePhone", { ...done, success: t("Removed. That phone pairs again to come back") });
  const [removing, setRemoving] = useState<AccountComputer | null>(null);
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const list = q.data ?? [];
  const row = (c: AccountComputer) => (
    <SheetRow
      key={c.id}
      label={c.name || t("Computer")}
      tip={c.kind === "signin" ? t("Signed in without the key Gitnetix keeps on each computer, such as a phone while it pairs") : !c.signedIn ? t("Signed out, but still on the relay for your phone from anywhere. Remove it to free its place") : c.platform || undefined}
    >
      <span className={`sheet-v${c.current || c.online ? "" : " none"}`}>{computerStatus(c)}</span>
      <span className="row-acts">
        {c.kind === "computer" && (
          <button className="btn btn-sm btn-ghost btn-icon" aria-label={c.name ? t("Rename {name}", { name: c.name }) : t("Rename computer")} data-tip={t("Rename")} onClick={() => setRenaming({ id: c.id, name: c.name })}>
            <Icon name="edit" size={12} />
          </button>
        )}
        {!c.current && (
          <button className="btn btn-sm btn-ghost btn-icon" aria-label={t("Remove {name}", { name: c.name })} data-tip={t("Remove {name}", { name: c.name })} onClick={() => setRemoving(c)}>
            <Icon name="trash" size={12} />
          </button>
        )}
      </span>
    </SheetRow>
  );
  return (
    <SheetBox className="conn-box" title={t("Computers and phones")} sub={t("on this account")}>
      <div className="sheet-col">
        {q.error && <ErrorBox error={q.error} />}
        {list.filter((c) => c.kind === "computer").map((c) => [
          row(c),
          ...c.phones.map((ph) => (
            <SheetRow key={ph.id} className="sub" label={ph.name} tip={t("A phone paired with {name}", { name: c.name })}>
              <span className={`sheet-v${ph.online ? "" : " none"}`}>{ph.online ? t("Connected") : ph.lastSeenAt ? t("Seen {ago}", { ago: ago(ph.lastSeenAt) }) : t("Not connected yet")}</span>
              <span className="row-acts">
                <button className="btn btn-sm btn-ghost btn-icon" aria-label={t("Rename {name}", { name: ph.name })} data-tip={t("Rename")} onClick={() => setRenaming({ id: ph.id, name: ph.name, phone: true })}>
                  <Icon name="edit" size={12} />
                </button>
                <button className="btn btn-sm btn-ghost btn-icon" aria-label={t("Remove {name}", { name: ph.name })} data-tip={t("Remove {name}", { name: ph.name })} disabled={removePhone.isPending} onClick={() => removePhone.mutate({ id: ph.id })}>
                  <Icon name="trash" size={12} />
                </button>
              </span>
            </SheetRow>
          )),
        ])}
        {list.some((c) => c.kind === "signin") && <SheetLabel tip={t("Sign-ins that aren't one of your computers")}>{t("Other sign-ins")}</SheetLabel>}
        {list.filter((c) => c.kind === "signin").map(row)}
      </div>
      {removing && (
        <Confirm
          title={t("Remove {name}?", { name: removing.name })}
          action={t("Remove")}
          busy={removeComputer.isPending}
          onBack={() => setRemoving(null)}
          onConfirm={() => removeComputer.mutate({ id: removing.id }, { onSuccess: () => setRemoving(null) })}
        >
          {removing.kind === "signin"
            ? t("It is signed out of your account.")
            : removing.phones.length
              ? tn(removing.phones.length, "It is signed out of your account and taken off the relay, with {n} phone paired with it. It signs in again to come back, and its phone pairs again. Its repositories stay on disk.", "It is signed out of your account and taken off the relay, with {n} phones paired with it. It signs in again to come back, and its phones pair again. Its repositories stay on disk.")
              : t("It is signed out of your account and taken off the relay. It signs in again to come back. Its repositories stay on disk.")}
        </Confirm>
      )}
      {renaming && <RenameDevice device={renaming} onClose={() => setRenaming(null)} />}
    </SheetBox>
  );
}

interface Renaming { id: string; name: string; phone?: boolean }

/** A new name for a computer or a phone of the account. A computer's phones show its new name too. */
function RenameDevice({ device, onClose }: { device: Renaming; onClose: () => void }) {
  const rename = useAction(device.phone ? "account.renamePhone" : "account.renameComputer", { invalidate: [["accountComputers"], ["phones"]], success: t("Renamed") });
  const [name, setName] = useState(device.name);
  const ok = !!name.trim() && name.trim() !== device.name;
  return (
    <Modal
      title={device.phone ? t("Rename the phone") : t("Rename the computer")}
      sub={device.name || undefined}
      onClose={() => !rename.isPending && onClose()}
      width={420}
      footer={
        <button type="submit" form="rename-device" className="btn btn-md btn-primary" disabled={!ok || rename.isPending}>
          {rename.isPending && <span className="spinner" />}
          {t("Rename")}
        </button>
      }
    >
      <form id="rename-device" className="col" style={{ gap: 14 }} onSubmit={(e) => { e.preventDefault(); if (ok && !rename.isPending) rename.mutate({ id: device.id, name: name.trim() }, { onSuccess: onClose }); }}>
        <div className="field">
          <label htmlFor="device-name">{t("Name")}</label>
          <input id="device-name" className="input" autoFocus data-no-mic maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <p className="hint">{device.phone ? t("Your computers list the phone by this name.") : t("Your account and the phones paired with it show the computer by this name.")}</p>
      </form>
    </Modal>
  );
}

/** The QR code the phone app scans. The server's code in it lasts 2 minutes, so a new one shows before it runs out. */
function PairPhone({ login, onClose }: { login?: string; onClose: () => void }) {
  const q = usePairLink();
  return (
    <Modal title={t("Pair a phone")} sub={t("from anywhere")} onClose={onClose} footer={<button className="btn btn-md" onClick={onClose}>{t("Close")}</button>}>
      <div className="col" style={{ gap: 16 }}>
        <div className="row" style={{ gap: 20, alignItems: "flex-start", flexWrap: "wrap" }}>
          {q.data ? (
            <div className="col" style={{ gap: 8, flex: "none" }}>
              <div className="phone-qr" style={{ width: 224 }} role="img" aria-label={t("QR code to pair your phone")} dangerouslySetInnerHTML={{ __html: renderSVG(q.data.link) }} />
              <button className="btn btn-sm" onClick={() => copyPairLink(q)}>
                <Icon name="copy" size={13} />
                <span>{t("Copy pairing link")}</span>
              </button>
            </div>
          ) : q.error ? (
            <ErrorBox error={q.error} />
          ) : (
            <Loading />
          )}
          <ol className="steps" style={{ flex: 1, minWidth: 200 }}>
            <li><span>{tx("Point your phone's camera at this code and open its link. {page} opens in the browser and pairs. No camera, or another computer? Copy the pairing link and paste it on that page.", { page: <PhonePageLink /> })}</span></li>
            <li><span>{tx("On an iPhone, a copy of the page on the Home Screen doesn't share the browser's pairing. Open that copy and press {button} (More, then Scan pairing QR code once it shows a computer).", { button: <b>{t("Take a photo of the QR code")}</b> })}</span></li>
            <li><span>{login ? t("Sign in with GitHub as @{login}, the account this computer uses.", { login }) : t("Sign in with GitHub, the account this computer uses.")}</span></li>
          </ol>
        </div>
        <p className="hint">{t("The code works once. A paired phone can do everything this window can, including Git commands, agents and the terminal, so remove a phone you lose. What it sends is encrypted with a key only it and this computer hold, and the Gitnetix server passes it on without reading it.")}</p>
      </div>
    </Modal>
  );
}

interface AuditEntry { at: string; type: string; actorLogin?: string; target?: string; ip?: string }

/** What each logged action reads as (the server's audit types). */
const auditLabels = (): Record<string, string> => ({
  signed_in: t("log|Signed in"),
  session_revoked: t("Signed out an install"),
  keys_created: t("Made the account key"),
  install_approved: t("Approved an install"),
  recovery_used: t("Used the recovery key"),
  keys_reset: t("Started over with a new key"),
  device_added: t("Added a computer"),
  device_paired: t("Paired a phone"),
  device_removed: t("Removed a device"),
  device_renamed: t("Renamed a device"),
  plan_changed: t("Plan changed"),
  enterprise_deleted: t("Deleted an enterprise"),
  enterprise_created: t("Created the enterprise"),
  enterprise_renamed: t("Renamed the enterprise"),
  member_invited: t("Invited someone"),
  invitation_revoked: t("Cancelled an invitation"),
  member_joined: t("log|Joined"),
  member_role_changed: t("Changed a role"),
  member_removed: t("Removed a member"),
  member_left: t("log|Left"),
  ownership_transferred: t("Gave ownership"),
  key_shared: t("Gave the key"),
  key_rotated: t("Made a new key"),
  member_keys_reset: t("Started over with new keys"),
  config_saved: t("Changed a setting"),
  config_removed: t("Removed a setting"),
  project_saved: t("Saved a project"),
  project_removed: t("Removed a project"),
});
/** An enterprise's settings each member's Gitnetix follows, by config key. */
const sharedLabels = (): Record<string, string> => ({ policies: t("Changed the policies"), templates: t("Changed the shared templates") });

/** A log, newest first, 100 at a time: the account's own (security), or an enterprise's for its admins. */
export function AuditPage({ enterpriseId }: { enterpriseId?: string }) {
  const q = useInfiniteQuery({
    queryKey: ["audit", enterpriseId ?? "me"],
    queryFn: ({ pageParam }) => rpc<AuditEntry[]>(enterpriseId ? "account.enterpriseAudit" : "account.audit", { enterpriseId, before: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.length === 100 ? last[last.length - 1].at : undefined),
  });
  // The server knows a team project by id only: its name comes from the list this account can open.
  const ent = useQuery({ queryKey: ["enterprise", enterpriseId], queryFn: () => rpc<EnterpriseView>("account.enterprise", { id: enterpriseId }), enabled: !!enterpriseId });
  if (q.isPending) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const names = new Map((ent.data?.projects ?? []).filter((p) => p.name).map((p) => [p.id, p.name!]));
  const labels = auditLabels();
  const settings = sharedLabels();
  const shared = (e: AuditEntry) => (e.type === "config_saved" ? settings[e.target ?? ""] : undefined);
  const what = (e: AuditEntry) => (shared(e) ? undefined : e.type.startsWith("project_") ? (names.get(e.target ?? "") ?? t("a project no longer listed")) : e.target);
  const all = q.data.pages.flat();
  return (
    <div className="conn-grid">
      <SheetBox className="conn-box" title={enterpriseId ? t("Log") : t("Security log")} sub={t("kept a year")}>
        <div className="sheet-col">
          {all.map((e, i) => (
            <SheetRow key={i} label={shared(e) ?? labels[e.type] ?? e.type} tip={when(e.at, true)}>
              <span className="sheet-v">{[enterpriseId && e.actorLogin && `@${e.actorLogin}`, what(e), e.ip, ago(e.at)].filter(Boolean).join(" · ")}</span>
            </SheetRow>
          ))}
          {!all.length && <p className="hint">{t("Nothing yet.")}</p>}
          {q.hasNextPage && (
            <button className="btn btn-sm" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
              {t("Older")}
            </button>
          )}
        </div>
      </SheetBox>
    </div>
  );
}

interface Backups { used: number; quota: number; maxBackups: number; daily: boolean; backups: { id: string; name: string; size: number; createdAt: string }[] }
type Backup = Backups["backups"][number];

/** Save points of this computer's Gitnetix data on the account, encrypted with the account key, and their restore. */
function BackupsBox({ paid }: { paid: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["backups"], queryFn: () => rpc<Backups>("account.backups") });
  const now = useAction("account.backupNow", { invalidate: [["backups"]], success: t("Backed up") });
  const daily = useAction("account.setDailyBackup", { invalidate: [["backups"]] });
  const del = useAction("account.deleteBackup", { invalidate: [["backups"]] });
  const restore = useAction<{ files: number; kept: string }>("account.restore");
  const [restoring, setRestoring] = useState<Backup | null>(null);
  const [deleting, setDeleting] = useState<Backup | null>(null);
  const b = q.data;
  return (
    <SheetBox
      className="conn-box"
      title={t("Backups")}
      sub={b ? t("{used} of {total}", { used: bytes(b.used), total: bytes(b.quota) }) : undefined}
      aside={<button className="btn btn-sm" disabled={!paid || now.isPending} title={paid ? undefined : t("Backing up needs the Pro or Team plan")} onClick={() => now.mutate({})}>{now.isPending ? t("Backing up…") : t("Back up now")}</button>}
    >
      <div className="sheet-col">
        {q.error && <ErrorBox error={q.error} />}
        {paid && <SheetSwitch label={t("Daily")} tip={tn(b?.maxBackups ?? 100, "Once a day while Gitnetix is open, when your data changed. The newest {n} is kept", "Once a day while Gitnetix is open, when your data changed. The newest {n} are kept")} on={!!b?.daily} disabled={!b || daily.isPending} flip={() => daily.mutate({ on: !b?.daily })} />}
        {b?.backups.map((x) => (
          <SheetRow key={x.id} label={x.name} tip={`${when(x.createdAt)}, ${bytes(x.size)}`}>
            <span className="sheet-v">{ago(x.createdAt)}</span>
            <button className="btn btn-sm" onClick={() => setRestoring(x)}>{t("backup|Restore")}</button>
            <button className="btn btn-sm btn-ghost" aria-label={t("Delete the backup from {name}, {date}", { name: x.name, date: when(x.createdAt) })} onClick={() => setDeleting(x)}><Icon name="trash" size={12} /></button>
          </SheetRow>
        ))}
        {b && !b.backups.length && <p className="hint">{t("None yet. A backup holds your settings, profiles, projects and agent sessions, encrypted with your account key. Never your tokens.")}</p>}
      </div>
      {restoring && (
        <Modal
          title={t("Restore the backup from {name}?", { name: restoring.name })}
          sub={when(restoring.createdAt)}
          onClose={() => !restore.isPending && setRestoring(null)}
          footer={
            <>
              <button
                className="btn btn-md btn-primary"
                disabled={restore.isPending}
                onClick={() =>
                  restore.mutate({ id: restoring.id }, {
                    onSuccess: (r) => {
                      setRestoring(null);
                      qc.invalidateQueries();
                      toast(t("Restored. Your previous files are in {path}. Restart Gitnetix to see every restored agent session.", { path: r.kept }), "ok", 12_000);
                    },
                  })
                }
              >
                {restore.isPending && <span className="spinner" />}
                {t("backup|Restore")}
              </button>
            </>
          }
        >
          <p className="m-text">
            {t("This computer's settings, profiles, projects and agent sessions are replaced by the backup's. The current ones are kept in a folder next to them, so you can go back. Tokens aren't in backups: sign in to your Git hosts and AI tools again if this computer never was.")}
          </p>
        </Modal>
      )}
      {deleting && (
        <Confirm title={t("Delete the backup from {name}?", { name: deleting.name })} sub={when(deleting.createdAt)} action={t("Delete backup")} busy={del.isPending} onBack={() => setDeleting(null)} onConfirm={() => del.mutate({ id: deleting.id }, { onSuccess: () => setDeleting(null) })}>
          {t("It is deleted from your account for good.")}
        </Confirm>
      )}
    </SheetBox>
  );
}
