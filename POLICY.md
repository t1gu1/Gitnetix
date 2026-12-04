# Gitnetix use, privacy and liability policy

Last updated: December 4, 2026

This policy applies to everyone who downloads, installs, builds or uses Gitnetix, its website or its source code. It is part of the [Gitnetix license](LICENSE).

"We" and "us" mean Guillaume Huard Hughes, who owns Gitnetix, and everyone who contributed to it. "You" means you, and the company or team you use Gitnetix for.

By downloading, installing or using Gitnetix, you accept this policy. If you do not accept it, do not use Gitnetix.

## What Gitnetix does to your projects

Gitnetix acts on your projects with your own permissions. Among other things, it can:

- run Git commands that rewrite or remove work, such as rebase, reset, merge, force push and branch delete
- create, move and delete branches, worktrees, stashes and files
- start AI agents, such as Claude Code, Codex, Copilot, Antigravity or Ollama models, that read, edit and delete files and run commands on your computer
- sign in to Git hosts and ticket trackers, such as GitHub, GitLab, Jira or Linear, and create, change or close pull requests, tickets and releases there with your account
- open a remote access server so you can use Gitnetix from your phone

Any of these can lose work or cause harm if something goes wrong. The cause can be a bug in Gitnetix, a mistake by an AI agent, a wrong setting, or a problem in a tool or service Gitnetix uses.

## Your responsibility

You are responsible for:

- keeping backups of your repositories, files and data
- checking what Gitnetix and AI agents change before you commit, push, merge or release it
- the permissions you give AI agents, and the commands they run
- keeping your tokens, API keys and devices safe
- following the terms of the AI providers, Git hosts and other services you connect
- any cost those services bill you, including AI usage

## We are not responsible for damage

To the fullest extent the law allows, we are not responsible for any damage or loss that comes from using Gitnetix, or from not being able to use it, whatever the cause. This includes:

- lost, corrupted or overwritten code, commits, branches, stashes, files or data
- changes, deletions or commands made by AI agents or other tools that Gitnetix starts
- bugs, crashes, security problems and failed updates
- leaked tokens, keys, secrets or private code
- bills or charges from AI providers, Git hosts or other services
- damage to your products, projects, devices, systems or reputation
- lost revenue, profits, clients, contracts or time, missed deadlines and business interruption
- harm to you or to anyone else

This list is not complete. It applies to direct, indirect, incidental, special, consequential and punitive damage, under any legal theory, including contract, warranty, negligence and strict liability.

## No claims against us

You agree not to bring any claim, lawsuit or complaint against us for damage or loss covered by this policy.

If someone else makes a claim against us because of how you used Gitnetix, or because of what you built, changed or published with it, you agree to defend us and to pay the resulting damages, costs and reasonable lawyer fees.

## If the law does not allow all of this

Some places do not allow some of these exclusions. In those places, they apply as far as the law allows.

If a court still holds us liable, our total liability is limited to the amount you paid us for Gitnetix in the 12 months before the claim. Gitnetix is free, so for most people this amount is zero.

If a court finds that any part of this policy cannot be enforced, the rest still applies.

## No warranty

Gitnetix is provided "as is" and "as available", without warranty of any kind. We do not promise that it works without errors, keeps your data safe, fits your needs or stays available.

## Usage statistics and privacy

To improve Gitnetix, the desktop app sends anonymous usage statistics to the Gitnetix server, `api.gitnetix.app`. They are not linked to your name, your email or your Gitnetix account.

Gitnetix sends:

- a random ID, made when Gitnetix first starts and saved as `usageId` in its `config.json`
- the name of your operating system, such as macOS
- the version of Gitnetix
- when Gitnetix opens and closes
- the screens and dialogs you open, and the labels of the buttons, links and tabs you click, each with its time

Gitnetix does not send your repositories, branches, files, code, tickets or pull requests. Before it sends a label or a dialog title, it replaces names, branch names, paths and numbers with "…". The server receives your IP address, as with any internet request, but does not store it with the statistics.

We use these statistics only to count who uses Gitnetix and to learn what to fix and improve. Our legal basis is our legitimate interest in improving Gitnetix. Only the owner of Gitnetix reads them. We do not sell or share them, and we do not use them for ads. The server deletes each event within 25 months.

To stop sending them, turn off Usage statistics in the app settings, under Privacy. Gitnetix then sends only one event each time it starts, with the random ID and your operating system, so we can count installs.

To see or delete the statistics sent with your ID, or to object to them, open an issue at https://github.com/t1gu1/Gitnetix/issues with your `usageId`. Guillaume Huard Hughes is responsible for this data. You can also complain to the data protection authority where you live.

## Third-party services

Gitnetix connects to services we do not own or control, such as AI providers, Git hosts and ticket trackers. Their own terms and privacy policies apply to what you do there. We are not responsible for how they behave, whether they are available, what they cost, or how they change.

## Changes to this policy

We may change this policy. The date at the top shows the last change. If you keep using Gitnetix after a change, you accept the new version.

## Contact

For questions about this policy, open an issue at https://github.com/t1gu1/Gitnetix/issues.
