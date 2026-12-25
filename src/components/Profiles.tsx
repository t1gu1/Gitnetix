import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";

import { useAction, useConfig } from "../api/hooks";
import { rpc } from "../api/transport";
import type { GitProfile, UserProfile } from "../api/types";
import { arrival, arriveAt } from "../lib/arrive";
import { t, tn } from "../i18n";
import { showKeys, useKeys } from "../lib/keys";
import { useNav } from "../lib/nav";
import { otherMode, resolveTheme } from "../lib/themes";
import { saveView, useStoredFlag } from "../lib/stored";
import { toast } from "../lib/toast";
import { Avatar, GRAVATAR_KEY, useGitIdentity } from "./Avatar";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { Confirm, Modal } from "./ui";
import { useNewerRelease } from "./UpdatePrompt";


/** The avatar older versions saved as "gravatar:" and an email: that email fills an empty identity. */
const GRAVATAR = "gravatar:";
const EMAIL = /^\S+@\S+\.\S+$/;

/** The profiles, the active one, and moving the whole app over to another. */
export function useProfiles() {
  const qc = useQueryClient();
  const cfg = useConfig().data;
  const list = cfg?.userProfiles ?? [];
  const active = list.find((p) => p.id === cfg?.activeProfile);
  const arrive = (p: UserProfile, menu = false) => arriveAt(qc, p, menu);
  // Not a mutation: it goes on after the screens it started from are gone.
  const switchTo = async (p: UserProfile, menu = false) => {
    try {
      await rpc("userProfiles.switch", { id: p.id });
    } catch (e) {
      return toast((e as Error).message, "error");
    }
    await arrive(p, menu);
  };
  return { list, active, switchTo, arrive };
}

/** The active profile's avatar at the right end of the top bar. Its menu switches profiles, makes new ones and opens the settings. */
export function ProfileButton() {
  const nav = useNav();
  const keys = useKeys();
  const cfg = useConfig().data;
  const { list, active, switchTo } = useProfiles();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [creating, setCreating] = useState(false);
  const newer = useNewerRelease();
  if (!active) return null;
  const dark = nav.theme === "dark";
  const others = list.filter((p) => p.id !== active.id);
  const items: (MenuItem | { heading: ReactNode })[] = [
    {
      heading: (
        <span className="profile-head">
          <Avatar profile={active} size={34} />
          <span className="col" style={{ gap: 1, minWidth: 0 }}>
            <strong className="ellipsis">{active.name}</strong>
            <span>{tn(cfg?.projects.length ?? 0, "{n} project", "{n} projects")}</span>
          </span>
        </span>
      ),
    },
    "sep",
    ...(others.length ? [{ heading: t("Switch to") }] : []),
    ...others.map(
      (p): MenuItem => ({
        id: p.id,
        icon: null,
        text: p.name,
        label: (
          <span className="ctx-profile">
            <Avatar profile={p} size={18} />
            <span className="ellipsis">{p.name}</span>
          </span>
        ),
        run: () => void switchTo(p),
      }),
    ),
    { id: "new", label: t("New profile…"), icon: "plus", run: () => setCreating(true) },
    "sep",
    { id: "settings", label: <>{t("Settings")}{newer && <span className="update-dot" aria-hidden />}</>, text: t("Settings"), icon: "gear", hint: showKeys(keys.settings), run: () => nav.go({ name: "menu" }) },
    { id: "theme", label: dark ? t("Light mode") : t("Dark mode"), icon: dark ? "sun" : "moon", run: () => nav.setThemePref(otherMode(resolveTheme(nav.themePref, nav.theme))) },
  ];
  return (
    <>
      <button
        className="profile-btn"
        aria-haspopup="menu"
        aria-expanded={!!menu}
        aria-label={newer ? t("Profile {profile}, settings, update available", { profile: active.name }) : t("Profile {profile}, settings", { profile: active.name })}
        data-tip={menu ? undefined : active.name}
        onClick={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          setMenu({ x: b.right - 6, y: b.bottom + 4 });
        }}
      >
        <Avatar profile={active} size={26} />
        {newer && <span className="update-dot" aria-hidden />}
      </button>
      {menu && <ContextMenu {...menu} alignRight label={t("Profile")} items={items} onClose={() => setMenu(null)} />}
      {creating && <ProfileDialog onClose={() => setCreating(false)} />}
    </>
  );
}

/**
 * Name, Git identity and color fields, starting from `init`, and what they make. The avatar follows the identity.
 * `ready`: the email is complete. `touched`: something differs from `init`.
 * `authorGravatars`: given, a box beside the avatar to show commit authors' Gravatars, a setting of the profile in use.
 */
export function useProfileForm(init: { name: string; avatar: string; git?: GitProfile; authorGravatars?: boolean }) {
  const [name, setName] = useState(init.name);
  const [authorGravatars, setAuthorGravatars] = useState(init.authorGravatars);
  const old = init.avatar;
  // What Git already commits with fills an empty identity, so the fields show who the commits are by.
  const fromGit = useGitIdentity();
  // One email for commits and Gravatar: a Gravatar picked before identities were part of profiles fills it when empty.
  const start = {
    name: init.git?.name || fromGit?.name || "",
    email: init.git?.email || (old.startsWith(GRAVATAR) ? old.slice(GRAVATAR.length) : "") || fromGit?.email || "",
    sign: !!init.git?.sign,
    signingKey: init.git?.signingKey ?? "",
  };
  const [git, setGit] = useState(start);
  // Arrived after the form opened: fills only what is still empty.
  useEffect(() => {
    if (fromGit) setGit((g) => ({ ...g, name: g.name || fromGit.name, email: g.email || fromGit.email }));
  }, [fromGit]);
  const email = git.email.trim();
  const badEmail = !!email && !EMAIL.test(email);
  const identity = (
    <div className="field">
      <span className="flabel">{t("Git identity")}</span>
      <div className="profile-git">
        <input className="input" aria-label={t("Author name")} placeholder={t("Author name")} autoComplete="name" value={git.name} onChange={(e) => setGit({ ...git, name: e.target.value })} />
        <input className="input" type="email" aria-label={t("Email")} aria-invalid={badEmail || undefined} placeholder={t("Email")} autoComplete="email" value={git.email} onChange={(e) => setGit({ ...git, email: e.target.value })} />
      </div>
      {/* Wrapped: a label right under .field takes the field-label look. */}
      <div>
        <label className="check">
          <input type="checkbox" checked={git.sign} onChange={() => setGit({ ...git, sign: !git.sign })} />
          <span>{t("Sign commits with my SSH key")}</span>
        </label>
      </div>
      {git.sign && (
        <input
          className="input mono"
          aria-label={t("SSH public key")}
          // Left empty, the first of id_ed25519, id_ecdsa, id_rsa in ~/.ssh.
          placeholder="~/.ssh/id_ed25519.pub"
          value={git.signingKey}
          onChange={(e) => setGit({ ...git, signingKey: e.target.value })}
        />
      )}
      {/* Agents and the terminal run git themselves: their commits follow the Git config. */}
      <span className="hint">{badEmail ? t("Finish the email to save.") : t("On the commits Gitnetix makes in this profile's projects. Left empty, your Git config decides.")}</span>
    </div>
  );
  const fields = (
    <>
      <div className="profile-form-top">
        {/* An email still being typed would ask Gravatar about each keystroke. */}
        <Avatar profile={{ name, git: { name: git.name.trim(), email: EMAIL.test(email) ? email : "" } }} size={72} />
        <div className="field grow">
          <label htmlFor="profile-name">{t("Profile name")}</label>
          <input id="profile-name" className="input" autoFocus maxLength={40} placeholder={t("Work, Personal, a client…")} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
      </div>
      {identity}
      <div className="field">
        <span className="flabel">{t("Avatar")}</span>
        <span className="hint">{t("The picture set for the email above on gravatar.com, else the author name's initials.")}</span>
        {authorGravatars !== undefined && (
          // Wrapped: a label right under .field takes the field-label look.
          <div>
            <label className="check">
              <input type="checkbox" checked={authorGravatars} onChange={() => setAuthorGravatars(!authorGravatars)} />
              <span className="col" style={{ gap: 2 }}>
                <span>{t("Show authors' Gravatar pictures")}</span>
                <span className="hint">{t("On branches and commits, instead of their initials. Sends a hash of each author's email to gravatar.com.")}</span>
              </span>
            </label>
          </div>
        )}
      </div>
    </>
  );
  return {
    name: name.trim(),
    git: { name: git.name.trim(), email, sign: git.sign, signingKey: git.signingKey.trim() || null },
    authorGravatars,
    ready: !badEmail,
    touched: name !== init.name || authorGravatars !== init.authorGravatars || JSON.stringify(git) !== JSON.stringify(start),
    fields,
    /** Its Git identity alone, for the first-run setup. */
    identity,
  };
}

/**
 * Make a profile, fresh or a copy of profile `from`, then switch to it; or edit `profile`'s name and looks.
 * `menu`: opened from the settings, which open again on the new profile.
 */
export function ProfileDialog({ profile, from, menu, onClose }: { profile?: UserProfile; from?: string; menu?: boolean; onClose: () => void }) {
  const cfg = useConfig().data;
  const { list, switchTo } = useProfiles();
  const source = list.find((p) => p.id === from);
  const qc = useQueryClient();
  const [authorGravatars] = useStoredFlag(GRAVATAR_KEY);
  const f = useProfileForm({
    name: profile?.name ?? (source ? `${source.name} copy` : ""),
    avatar: profile?.avatar ?? "",
    // Editing or copying the profile in use: its identity, the only one loaded. A new profile starts without.
    git: (profile?.id ?? from) === cfg?.activeProfile ? cfg?.profiles[0] : undefined,
    // Only edited for the profile in use, whose settings these are: a new one keeps those it starts with.
    authorGravatars: profile ? authorGravatars : undefined,
  });
  const [start, setStart] = useState(from ?? "");
  const save = useAction<UserProfile>("userProfiles.save", { invalidate: [["config"]] });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!f.name || !f.ready) return;
    save.mutate(
      { id: profile?.id, name: f.name, git: f.git, from: profile ? undefined : start || undefined },
      {
        onSuccess: (p) => {
          // The config refetched for the profile is already on its way without it: refetch once it is stored.
          if (f.authorGravatars !== undefined && f.authorGravatars !== authorGravatars)
            void saveView(qc, GRAVATAR_KEY, f.authorGravatars ? "1" : "0").then(() => qc.invalidateQueries({ queryKey: ["config"] }));
          onClose();
          // A fresh one opens on its setup, not over it in the settings.
          if (!profile) void switchTo(p, menu && !!start);
        },
      },
    );
  };
  return (
    <Modal
      title={profile ? t("Edit profile") : t("New profile")}
      sub={profile ? undefined : t("Its own Git identity, projects, connections, AI setup and settings")}
      onClose={onClose}
      width={500}
      footer={
        <>
          <button type="submit" form="profile-form" className="btn btn-md btn-primary" disabled={!f.name || !f.ready || save.isPending}>
            {save.isPending && <span className="spinner" />}
            {profile ? t("Save") : t("Create and switch")}
          </button>
        </>
      }
    >
      <form id="profile-form" className="profile-form" onSubmit={submit}>
        {f.fields}
        {!profile && (
          <div className="field">
            <span className="flabel" id="profile-start">{t("Start with")}</span>
            <div role="radiogroup" aria-labelledby="profile-start" className="col" style={{ gap: 6 }}>
              {[undefined, ...list].map((p) => (
                <button key={p?.id ?? ""} type="button" className="radio-card" role="radio" aria-checked={start === (p?.id ?? "")} style={{ alignItems: "center" }} onClick={() => setStart(p?.id ?? "")}>
                  <span className="radio-dot" />
                  {p && <Avatar profile={p} size={22} />}
                  <span className="col" style={{ gap: 2, minWidth: 0 }}>
                    <span className="ellipsis" style={{ fontWeight: 500 }}>{p ? t("A copy of {name}", { name: p.name }) : t("A fresh start")}</span>
                    <span className="hint">{p ? t("Its projects, connections and tokens, AI setup and settings") : t("No projects or connections yet, a short setup follows")}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </form>
    </Modal>
  );
}

/** Asks before deleting `profile`. The active one hands over to another, and the settings open again there. */
export function DeleteProfile({ profile, onClose }: { profile: UserProfile; onClose: () => void }) {
  const qc = useQueryClient();
  const { list, active, arrive } = useProfiles();
  const del = useAction("userProfiles.delete");
  const next = profile.id === active?.id ? list.find((p) => p.id !== profile.id) : undefined;
  return (
    <Confirm
      title={t("Delete profile")}
      sub={profile.name}
      action={t("Delete profile")}
      busy={del.isPending}
      onBack={onClose}
      onConfirm={() =>
        del.mutate(
          { id: profile.id },
          {
            onSuccess: () => {
              if (next) return void arrive(next, true);
              qc.invalidateQueries({ queryKey: ["config"] });
              onClose();
            },
          },
        )
      }
    >
      {next
        ? t("Gitnetix forgets its project list, connections and saved tokens, AI setup and settings. The repositories stay on disk. You go on with {name}.", { name: next.name })
        : t("Gitnetix forgets its project list, connections and saved tokens, AI setup and settings. The repositories stay on disk.")}
    </Confirm>
  );
}

/** Right after a switch: the profile's avatar and name, a moment, over the app it opened on. */
export function ProfileSplash() {
  const nav = useNav();
  const [shown] = useState(() => arrival.next);
  const [on, setOn] = useState(!!shown);
  const list = useConfig().data?.userProfiles;
  useEffect(() => {
    arrival.next = null;
    if (!shown) return;
    if (shown.menu) nav.go({ name: "menu" });
    const timer = setTimeout(() => setOn(false), 1400);
    return () => clearTimeout(timer);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!on || !shown) return null;
  // As listed, with the Git identity its avatar shows: a switch from another window sends the profile without it.
  const p = list?.find((x) => x.id === shown.profile.id) ?? shown.profile;
  return createPortal(
    <div className="profile-splash" role="status">
      <Avatar profile={p} size={88} />
      <strong>{p.name}</strong>
      <span>{t("Profile switched")}</span>
    </div>,
    document.body,
  );
}
