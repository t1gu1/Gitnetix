/** The folder `git clone` makes: `git@host:owner/app.git`, `https://host/owner/app/` → `app`. */
export const repoFolder = (url: string) => url.trim().replace(/[\\/]+$/, "").replace(/\.git$/, "").split(/[\\/:]/).pop() ?? "";
/** A remote as a row shows it: `https://github.com/owner/app.git` → `github.com/owner/app`, `git@host:owner/app.git` → `host:owner/app`. */
export const shortRemote = (url: string) => url.replace(/^[a-z+]+:\/\//i, "").replace(/^[^@/]+@/, "").replace(/\.git$/, "");
/**
 * One repository whatever the remote's form, as the engine's `normalize_remote` gives it: `git@github.com:Org/Repo.git`,
 * `ssh://git@github.com:22/org/repo` and `https://github.com/org/repo/` all give `github.com/org/repo`.
 */
export const remoteKey = (url: string) =>
  url
    .trim()
    .toLowerCase()
    .replace(/^[a-z0-9+.-]+:\/\//, "")
    .replace(/^[^/@]*@/, "")
    .replace(/^([^/:]*):(\d+\/)?/, "$1/")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
