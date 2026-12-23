import { to } from '../lib/pageLang';
import { t } from '../lib/t';

/** The home page's questions. Answers are HTML: the page shows them, and the FAQPage data has them without tags. */
export const faq = () => [
  {
    q: t("What is Gitnetix?"),
    a: t("Gitnetix is a release-centric Git client for macOS, Windows and Linux. Instead of a commit graph, it shows your branches on a map: <code>main</code>, then releases, then the features and fixes that belong to them, left to right. The card of the branch you pick opens its code full screen. It publishes a release from any branch, changelog and tag included, and can run an AI agent on every branch."),
  },
  {
    q: t("Is Gitnetix free?"),
    a: t("Yes. Gitnetix is free to download and use on macOS, Windows and Linux, and updates itself. AI features run through your own signed-in CLI (Claude Code, Codex, Antigravity, Copilot) or an API key, so any AI cost goes to your provider, and local models through Ollama cost nothing. The paid <a href=\"{pricing}\">Pro and Team plans</a> are optional. They add an account that syncs your projects and settings across computers, encrypted backups, live updates, and a shared project list for teams.", { pricing: to('pricing/') }),
  },
  {
    q: t("How is it different from other Git GUIs?"),
    a: t("Most Git clients are built around the commit graph, which shows what git stored. Gitnetix drops it and shows intent: which release a branch belongs to, what is still open, what shipped and what is falling behind. It works out each branch's real parent, even after a squash-merged pull request."),
  },
  {
    q: t("Is Gitnetix an alternative to GitKraken, Fork or Sourcetree?"),
    a: t("Yes. Like GitKraken, Fork, Sourcetree, Tower or GitHub Desktop, it is a desktop Git GUI for everyday branching, committing, merging and pull requests. The difference is the picture: those clients are built around the commit graph, while Gitnetix shows branches on a map of releases and the work inside them, with releases published from any branch and an AI agent per branch."),
  },
  {
    q: t("Which AI agents does it work with?"),
    a: t("Claude Code, Codex, Antigravity, Copilot and Ollama through their signed-in CLIs, or any provider with an API key. You pick the provider, model and effort for each agent session, and each one runs in its branch's own worktree."),
  },
  {
    q: t("Does it support GitLab or Bitbucket?"),
    a: t("Yes. Any git remote works for branches, commits and releases. Pull requests work on GitHub, GitLab, Bitbucket, Gitea and Azure DevOps. With Pro, live updates work on the GitHub, GitLab, Bitbucket and Gitea repositories you administer."),
  },
  {
    q: t("macOS says Gitnetix \"is damaged\". Is it safe?"),
    a: t("The app is fine. It isn't notarized yet, so macOS can't check who made it. After moving it to Applications, run <code>xattr -cr /Applications/Gitnetix.app</code> once. If that says \"Permission denied\", copy it to <code>~/Applications</code> and clear the flag there (commands on the Download page). Or choose Open Anyway in System Settings › Privacy &amp; Security. Updates from inside the app don't need this again."),
  },
  {
    q: t("Can I manage it from my phone?"),
    a: t("Yes, with Pro, on any network. Scan the QR code in Settings and Gitnetix opens in your phone's browser at app.gitnetix.app, no app store needed. From there you can drive releases, agents, worktrees, pull requests and tickets, and your phone says when an agent needs you."),
  },
];
