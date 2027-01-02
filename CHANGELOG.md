# Changelog

All notable changes to Gitnetix are listed here, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/).

Add entries under `Unreleased` as you go. **Create tag & Update changelog…** in Gitnetix renames that section to
`## [x.y.z] - YYYY-MM-DD`, commits it, tags that commit and pushes the branch and the tag.
The release workflow only builds a tag whose commit is on `main`, so for this project merge the
release branch into `main`, then run it on `main` with the release's version. A tag created on a
release branch is skipped until `main` contains it and the workflow is re-run. The workflow copies
the version's section (or `Unreleased`, for a tag pushed by hand) into the GitHub release notes and
the in-app update prompt.

## [Unreleased]

## [0.55.1] - 2027-01-02

### Fixed (App)

- On Linux, dragging a file across Gitnetix to drop it in another app no longer leaves the panel stuck on "Drop to attach".

## [0.55.0] - 2026-12-31

### Fixed (App)

- After a branch is rebased, changes that came from its base branch are no longer listed as the branch's own work.

## [0.54.2] - 2026-12-31

### Fixed (App)

- The branch map's background now fades evenly from top to bottom. On Linux, it no longer turns lighter again about two thirds of the way down.

### Added (App)

- "Auto-rebase", next to the model under an agent's message box, has your agents keep their branches up to date. Each agent checks now and then whether its branch is behind, rebases it when the moment is right and resolves the conflicts. Tick it any time, even while the agent works. It is kept for the project and counts for all its agents. They don't force push: the agent tells you when the branch needs it. In a narrow panel it shows as a branch icon.

## [0.54.1] - 2026-12-31

### Changed (App)

- In dark themes, the project's name in the branch map's background is fainter.

### Fixed (App)

- In dark themes, the project's name in the branch map's background no longer makes the background gradient look uneven.
- On Linux, the branch map's background gradient is smooth instead of showing horizontal bands.

## [0.54.0] - 2026-12-30

### Added (App)

- The branch map shows the project's name in its background, repeated and barely darker than it, as a reminder of which project you are on. It moves and zooms with the map. "Project name on the map", in the app settings, turns it off.

### Changed (App)

- Opening a stash now shows it in place of the list, with its files using the full height. Back, Esc or a swipe returns to the list, where you left it.
- "Default model" and "Default effort" now say what they run, such as "Default model (Sonnet 5.5)" and "Default effort (Medium)", in the agent settings and in AI setup. "Default AI" there names its AI, model and effort, such as "Default AI (Claude · Sonnet 5.5 · medium)", and a template's "Use AI setup default" names the model. When AI setup leaves the choice to the CLI, Claude Code and Codex tell Gitnetix theirs. Copilot and Antigravity don't, so theirs stay without a name.

### Fixed (App)

- On Linux, a command that uses up the computer's memory no longer closes Gitnetix and stops every agent. Each agent, terminal and hook now runs in its own systemd unit, so only that command is killed, and the agent that ran it sees it fail and goes on. An agent and all it starts can use at most 75% of the RAM, plus a quarter of the RAM's size in swap. This needs systemd 254 or newer.
- An "autostash" now names the branch it comes from instead of "detached HEAD". Opened, it says why git kept it, and a stash whose branch is gone says so too.
- In French, German and Spanish, an open stash's Apply and Drop buttons no longer run off the edge.

## [0.53.0] - 2026-12-29

### Added (App)

- Sounds and videos named in a chat now play in the chat log and the turn diff, in the desktop app and on paired phones.
- An image among the changed files opens full screen when you click or tap it, and you can zoom into it by pinching or double tapping on a phone, or scrolling or double clicking on a computer. In Side by side, the left and right arrow keys or a swipe go from Before to After. Swipe, Onion skin and Difference have a button that opens the comparison full screen.
- Ctrl+Z and Ctrl+Shift+Z (⌘Z and ⌘⇧Z on macOS) undo and redo in the message box, including typing, recalled past messages and sends. A message you were writing comes back after the up arrow put a past one in its place, and so does one you just sent. Each branch keeps its own history until you quit the app.

### Fixed (App)

- On Linux, a video over about 50 MB showed "Can't play". The player now reads videos from disk, whatever their size, so they also start faster.

## [0.52.5] - 2026-12-28

### Fixed (App)

- The check for leftover conflict markers is now stricter on files that go through a Git filter.

## [0.52.4] - 2026-12-28

### Changed (App)

- On a phone, an agent's video plays while it loads, instead of after the whole file came. Pictures and sounds come in pieces, so opening one no longer holds up the rest of the app. This needs the new version on your computer too.
- A phone back from its lock screen or another app reaches your computer again in about 3 seconds, instead of up to 28.

### Fixed (App)

- On a phone, a video over about 35 MB never loaded, and cut the connection to your computer each time it was tried. An answer too big for a phone now fails on its own, with a message.

## [0.52.3] - 2026-12-28

### Added (App)

- On a phone or tablet, the Shell has a paste button at its top right. Where the page can't read the clipboard, it opens a box to touch and hold, and what you paste there goes to the terminal.

## [0.52.2] - 2026-12-26

### Added (App)

- Large text boxes have a dictation mic in a bar under the text, so it stays in reach when a dialog or a phone keyboard cuts off the box. One-line fields have no mic, but the dictation shortcut still works in them.

## [0.52.1] - 2026-12-26

### Added (App)

- The pull requests list says what each one waits for: failing checks, changes requested, conflicts, open conversations, checks still running, an approval, or nothing once it is ready to merge. It is grouped by that: Ready to merge, Needs work, Waiting and Draft. For everyone's pull requests, GitHub and GitLab say all of it, Azure DevOps the reviews and conflicts, Bitbucket the reviews, Gitea the conflicts.
- "Ready for review" marks a draft pull request as ready, on every Git host.
- A pull request says why GitHub or GitLab won't merge it yet: its branch is behind its target, a check, an approval or a conversation is still missing, or another rule holds it back.
- The pull request on screen reads its checks, reviews and conflicts again by itself.
- A ticket's line opens the pull request of its branch, then says what it waits for. A pull request shows its ticket.
- "Accept all" takes every release AI suggested for your tickets. The suggestions show in the list, and stay when you open another page.
- Grouped by release, the tickets that already went out have a group of their own, Shipped.

### Changed (App)

- Pull requests and tickets share one layout. At the top, what it is, where it stands and the next thing to do. Below, its text and its conversation. Beside them, its way to the merge or the release.
- Pull requests are filtered by Mine, To review or Everyone, then Open or Closed. Everyone replaces Others and All.
- You can merge while checks still run: Gitnetix asks first. The button used to stay off, even for a check that never ends.
- What you type in a comment, a reply, a review or a pull request's text is kept until you send or cancel it, even after a restart.
- AI triage suggests a release for the tickets on screen, not for the whole project. A ticket's release is picked on its line.
- "Mine" also applies to Trello cards and Asana tasks: it shows yours and the ones nobody has.
- A tracker's column named only "Ready" counts as To do, and "Merged" as Done. Both used to show under Ready to merge.
- The buttons that need AI are hidden when no AI is set up.
- Gitnetix downloads less: Git hosts and ticket trackers send their answers compressed, and GitHub doesn't send a pull requests list again when nothing changed.
- In a narrow window, a list takes half the width at most and the toolbars fit on two rows. On a phone, the button for a new ticket or pull request is in the header.

### Fixed (App)

- Every open pull request is in the list. It held the 60 changed last, closed ones included, so older ones were missing.
- Merging works on GitHub, Bitbucket and Gitea repositories that don't allow merge commits: it uses a way they allow.
- A merge is refused when the pull request got new commits since you opened it.
- A pull request its host holds back, or whose checks can't be read, is no longer announced as ready to merge.
- Picking the other repository of a fork no longer announces its pull requests as new.
- A comment, a reply or a review can't be sent twice when you leave the page and come back while it is being sent.
- A reply or a review written by AI no longer replaces what you typed in the meantime.
- GitHub: checks from other CI servers show with the rest, reviews asked of your team are in To review, and a reviewer asked again shows as awaited. The settings name the permissions a token needs: they asked for Checks, which GitHub doesn't offer.
- GitLab: a draft stays a draft when you edit its title, a refused merge says why, a fork's pipeline shows, and you can request changes without being a reviewer first.
- Bitbucket: changing a pull request's title, description or target no longer removes its reviewers.
- Azure DevOps: a merge that a policy holds back is no longer announced as done, and the policies on reviewers and comments no longer show among the checks. A repository with the same name as its project is recognized. A description over 4000 characters is refused with the reason.
- Gitea: a review you already did no longer shows as asked, a draft no longer shows as in conflict, and a merged pull request keeps the name of its deleted branch.
- When a ticket tracker can't be read, the list says why and keeps the tickets it had from it. They used to leave the list without a word. When none can be read, the filters stay on the page.
- A Jira site without sprints no longer gives an error while Active sprint is on.
- Ticket trackers are read at the same time instead of one after the other.
- Trello cards marked complete count as done, Linear issues closed as duplicates leave the list, and Asana tasks are read page by page, up to 1000, as a long list could come back cut.
- A title, a description or a comment changed here no longer goes back to the old one for a few seconds.
- With the keyboard, closing a menu or a dialog takes you back to where you were, not to the top of the window.
- A refresh no longer replaces the ticket or the pull request you are reading with another one. A link to one far down the list scrolls to it.
- Errors from Git hosts and ticket trackers read as sentences instead of raw data.

### Fixed (Website)

- The demo on the home page follows the app's new Pull requests and Tickets pages, and its Files changed view works again.
- On the demo's phone, dialogs open on its screen instead of in the middle of the page.

## [0.52.0] - 2026-12-25

### Added (App)

- Open your first project in one click: the setup, and the page with no project, list the repositories your tools opened last (VS Code, Cursor, Windsurf, JetBrains IDEs, Claude Code, Codex and others). Gitnetix reads the list from those tools' files, on your computer only.
- A "Get started" list on your first map: start an agent on its own branch, connect your Git provider, connect Jira, Trello, Asana or Linear. Each line opens the right page and is ticked once done. You can close the list.

### Changed (App)

- The first-run setup goes from seven steps to four: language, theme, agent, first project. Beside them, it is drawn as a branch on a map: each choice lands on it as a commit. Opening a project merges that branch, and the drawing becomes the project's own map.
- One button connects the agent found on your computer, and you can go on while it connects. If it isn't signed in, sign in from the same place: Gitnetix tests it again when you come back.
- The setup asks for your commit name and email only when Git has none on your computer. The Git provider and the ticket trackers moved to the "Get started" list. The dictation shortcut stays in Settings › Voice dictation.
- "Page fade" in Settings › Animations also turns off the setup's animations.

## [0.51.0] - 2026-12-25

### Added (App)

- Resolve conflicts by hand. A branch stopped on conflicts opens its files with both sides next to each other, each under its branch's name: keep one, keep both, or write the lines yourself, then continue. It covers rebases, merges, cherry-picks, reverts and uncommitted changes put back with conflicts, in a worktree and on a phone too. Images, binary files, submodules and files one side deleted have their own choice. "Start over" brings a file's conflicts back.
- A pull, an update from the parent, a cherry-pick or a revert refused for its conflicts has a "Resolve by hand" button on its error. It used to be a dead end without AI.
- Undo a deleted branch, a cleanup, a reset, a rebase or an edited commit, from the message that says it is done, or from the search for 30 days. A deleted branch comes back with its target and its ticket, on origin too. After a hard reset, the uncommitted changes come back as well; the reset is refused when git can't set them aside. An undo that would lose later work is refused.
- Search everywhere with ⌘K (Ctrl+K on Windows and Linux) or the search button: branches, files, pages, settings and actions, in every project. It finds the branches the map's filters hide, says which filter hides them, and shows them on the map. The map's own search says how many it hides.
- "Edit the last commit…" in the last commit's menu changes its message, and adds what is staged if you want.
- Agent setup can be skipped: Gitnetix works without an AI agent, and says what one adds.

### Changed (App)

- Errors stay on screen until you close them or try again, and their text can be selected and copied. Several identical errors show once.
- Without AI set up, a pull request takes its title and description from its commits, and the app no longer says AI will write or resolve something it can't.
- The checked-out branch is always on the map, whatever the filters.

### Fixed (App)

- Show why Claude Code failed, such as a usage limit and when it resets, instead of its warning about a sign-in that ends soon.
- A file in conflict shows its conflicts instead of an empty diff.
- Lines of a commit message that start with `#`, such as "#42 fix login", are kept when a rebase, a merge, a cherry-pick or a revert goes on after its conflicts. Git takes them for comments and dropped them.
- A cherry-pick, a revert or a merge started on a branch already stopped in one is refused. It used to give up the first one, with the conflicts already resolved in it.
- On a phone, picking a branch from another screen scrolls the map to it, a file an agent names opens full screen, errors no longer cover the tabs, and the map's search field keeps its width.

## [0.50.2] - 2026-12-24

### Changed (App)
- Show the squash summary in the merge modal as one segmented control, with the write options attached to the selected segment instead of below the control.

### Fixed (App)
- Keep the release notes language chosen for each project after you leave the screen.

## [0.50.1] - 2026-12-24

### Fixed (Website)
- Reduce the hero headline text size on screens wider than 760px, and show the dimmed part of the headline on its own line in every language.

## [0.50.0] - 2026-12-24

### Added (App)

- Gitnetix speaks five new languages. French, and German, Spanish, Japanese and Simplified Chinese in beta until people who speak them have reviewed the texts. Menu › App › Language sets the interface language, and the app's error messages, notifications and phone notifications follow it. On a first run, the app picks the computer's language when it has it.
- The macOS microphone prompt and the Windows installer come in French, German, Spanish, Japanese and Simplified Chinese.
- The first time AI writes a commit message, a pull request, a ticket or release notes in a project, Gitnetix asks which language to write that project in, and proposes the one of its recent commits. It doesn't have to be the interface's: the app can be in Japanese and the project in English. Projects left on the default English are asked once too.
- A menu beside the buttons that have AI write a commit message or a pull request picks the template and the language, kept for each project.
- The first screen of a new install lists the interface languages, with the video that presents Gitnetix playing below, in the language picked. The video streams from gitnetix.app: without a connection, only the languages show.

### Added (Website)

- The website speaks French, and German, Spanish, Japanese and Simplified Chinese in beta until people who speak them have reviewed the texts. The language menu in the header, and in the footer on phones, switches the page, its demo and the account page. Release notes stay in English.
- The home page has a video of about 2 minutes under its headline, with a voice and captions in each of the six languages: what agents and AI do in Gitnetix, how you keep control of them, and what is free.

### Fixed (App)

- Gitnetix finds Git hooks and signing programs on the PATH of your login shell, so commits made in the app run them as in a terminal.
- Agents write commit messages, pull requests and tickets in the project's language, whatever language you write to them in.
- Pull requests and tickets AI writes in another language than English have their headings in that language too. The template's English ones stayed.
- AI no longer translates a file into English when it resolves a conflict, and adds to a changelog in the language it is written in.
- A ticket AI rewrites keeps its own language, and the replies and reviews it drafts on a pull request follow the conversation's.
- Clearer texts in French, German, Spanish, Japanese and Simplified Chinese, with the Git words developers use in each language. In French, German and Spanish, the dialog that deletes the checked out branch no longer reads as if its parent were deleted.
- An agent's question in Japanese that ends with 「か。」 instead of a question mark now shows its question card.
- Ticket statuses, priorities and bugs named in German, Spanish, Japanese or Chinese are recognized, as they were in English and French.
- A branch named without AI from a text with accents keeps its letters: `creer-une-page`, not `cr-er-une-page`.
- In Japanese, the branch map's Clean up button stays on one line, and the phone's last tab no longer runs off the screen. In sprint and weekly statistics, the avatar of tickets nobody has shows "Unassigned" in the interface language.
- The new ticket dialog lists every language AI can write in. The last ones were cut off.
- On a phone, the version in the settings' header no longer touches the button beside it, and the profile's buttons stay inside their card, in the languages with longer words.

## [0.49.2] - 2026-12-22

### Added (App)

- Claude Opus 5.6 and Claude Sonnet 5.6 are in the built-in Claude model list, shown when the Claude CLI is missing or can't list its models. With an API key, requests to them fall back to another model when Claude declines, as Opus 5.5 and Sonnet 5.5 already do.

### Fixed (App)

- On a phone or tablet, Enter on the touch keyboard starts a new line in the chat boxes instead of sending the message. The Send button sends it, or Ctrl/⌘+Enter on a physical keyboard.

## [0.49.1] - 2026-12-19

### Fixed (App)
- Videos play in the release build on Linux again. The content security policy now allows `data:` media, so the player no longer shows "Can't play".

## [0.49.0] - 2026-12-19

### Added (App)

- Add a download button to the audio and video players. The video player also shows it when the video cannot be played, so you can still save the file.
- Add a copy link button next to the open in tracker button on tickets.

### Fixed (App)

- Fix grey frames after seeking in videos on Linux (WebKitGTK).

## [0.48.1] - 2026-12-17

### Fixed (App)
- The update children action no longer pushes the root branch when it has no parent. The default branch, even when filed under prod on the map, is only pulled, so there is nothing to push. The "Push" checkbox label and the protected-root notice follow the same rule.

## [0.48.0] - 2026-12-16

### Added (App)
- Protected branches show hatching and a lock note in the map card. The app no longer deletes, pushes, rebases or merges into them, and menus and dialogs disable those actions with a reason.
- The update children modal remembers the push choice for each project.

## [0.47.4] - 2026-12-15

### Fixed (App)
- Template models now map to the model name the selected provider lists, and fall back to the route's model when the provider lacks it.
- Jira image attachments no longer fail with a 406 error, because requests now include a wildcard fallback in the Accept header.

## [0.47.3] - 2026-12-14

### Fixed (App)
- Fixed a bug in dev mode when testing the app.

## [0.47.2] - 2026-12-12

### Fixed (App)

- Switch, merge and pull now move submodule clones to the pins the change brings.
- Push first sends submodule commits that a pin points at and no remote has, so the remote never gets a pin nobody can fetch.
- Deleting a worktree now names the submodule whose copy holds unpushed commits.

## [0.47.1] - 2026-12-12

### Added (App)

- Commit changes inside a submodule from the submodule's diff, which lists its changed files and offers a commit there. A detached submodule gets a new branch named like the worktree's, and the new pin is staged in the project. Stage all & Commit now names the submodule and refuses instead of blocking the project commit with no way forward.

## [0.47.0] - 2026-12-11

### Added (App)
- A linked project's description box in project settings has an AI button in place of the dictation mic. It writes the line from the project's top-level files, README and manifest (package.json, Cargo.toml and the like) and saves it.
- Review threads on open pull requests have two new buttons. One sends the conversation to the session working on the branch. The other opens a new session on the branch with the conversation as its request.
- The `projects.describe` RPC method was added.

### Changed (App)
- The default ticket templates (Feature, Task and Bug) now end with "Write the result in English with the ## titles too. Every word should be in English, except some technical words.", in the project's ticket language. Ticket templates you never edited get the new ending.

### Fixed (App)
- A window now checks the engine's active profile after config changes and missed events. If the profile differs, it reloads its projects and config before reading pull requests, so stale project ids no longer cause "project not found" errors.

## [0.46.1] - 2026-12-10

### Changed (Website)
- The home page leads with agents: the headline is "Run your agents in parallel. See all their work in one place.", and the agents section comes right after the demo. Next comes a new section on pull requests, tickets and analytics that says what AI does in each, in place of "Fits your stack". The page title, search description and header links follow the same order.
- On phones, the header takes two short rows instead of three. The logo, theme, GitHub and Download sit on the first, and the links scroll sideways on the second, with the current page's link in view. The release note above the headline stays on one line, the headline gives each sentence two lines, and the download buttons span the width.

## [0.46.0] - 2026-12-10

### Added (App)

- Related projects, such as a front end and its back end, can now be linked in a Linked projects section in project settings. Work started in a linked project gets each linked project's folder and description in its prompt. It may read those folders but must not edit them, and it reports any change they would need. Links are stored on both projects and cleared when a project is removed.
- The changed files list in pull requests can now be resized.
- The `projects.setLinked` and `projects.setDescription` RPC methods were added.

### Changed (App)

- The new ticket dialog now sorts Jira kinds and ticket templates as Story/Feature, Bug, Task, then the rest, with epics last. Picking a kind selects the matching template, and picking a template selects its kind.

### Fixed (App)

- A worktree whose folder lost its `.git` file outside the app (a folder deleted halfway, as when a locked file on Windows stops the rest) can now be deleted. Delete removes git's record of it and the files left, so its branch can be checked out again. Before, Delete failed with "not a git repository", and the Logs page and UI showed that error each time the app read the worktree's files.
- On Windows, removing a worktree now reports a leftover folder and stops the shell process trees running in it.

## [0.45.3] - 2026-12-09

### Added (App)

- A pull request's changed files have the code view's modes. Full shows the whole file with the changes in place, a Markdown file has Preview, and a picture shows as a picture with its comparison modes. In Full you can comment on lines near a change, the ones the host's diff shows.

### Fixed (App)

- When Jira, Trello, Asana or Linear answers with an error page, such as Linear's "504 Gateway Timeout", the Tickets page no longer shows the page's HTML code. It shows the status and, for a server error, that the problem is on the tracker's side and to try again in a few minutes.
- A force push that origin refuses because it has commits the branch never had now shows an error that says so. The Logs page records the refusal as info instead of an error.
- A Gitnetix server restart no longer logs "Live updates: … 502 Bad Gateway" as an error. A relay that answers 502, 503 or 504 gets one info line in the Logs page, and an error only if it lasts more than a minute. Live updates already came back by themselves within seconds.
- Each relay outage now gets its own line in the Logs page. Before, only the first outage after the app started did.
- A project whose pull requests or tickets need an account you haven't connected (GitHub, GitLab, Jira...) or a remote it doesn't have no longer logs "not connected" as an error every 10 minutes. It is now an info line in the Logs page, and the Pull requests page still says what to connect.
- A branch that was never pushed no longer logs a rev-parse error in the Logs page.
- Push and fetch errors no longer start with the `** ` lines that OpenSSH prints.
- The ticket type field now says it is the template the ticket uses.

## [0.45.2] - 2026-12-07

### Added (App)

- On a tablet or desktop, the header has a computer menu to switch computer, update, and pair.

### Fixed (App)

- On a phone or tablet, the screen no longer turns off while you dictate. It stays on from the tap on the mic until the words are in the text box, in the Android app and in the phone's browser.
- The dictation mic stays above the keyboard and is no longer cut off, including in the installed iPhone app.

## [0.45.1] - 2026-12-07

### Added (App)

- On a paired phone or browser, a red dot shows on Update computer, in Settings and in the phone's More menu (and on the More tab), when the computer has a newer Gitnetix to install. The phone asks the computer every 15 minutes. Settings > Notifications > Gitnetix updates turns the dot off. Computers on an older version show no dot until they update once.

### Fixed (App)

- The Update computer button now shows in the menu on a paired phone or browser, not only on the desktop.

## [0.45.0] - 2026-12-07

### Added (App)

- Comment notifications: someone else commenting a ticket of your Tickets list or one of your pull requests puts a red dot on it and pops a notification, also on tickets and pull requests you created. Your own comments tell nothing. Settings > Notifications > Comments turns them off. Asana tickets don't tell.
- A paired phone can update the desktop app. The phone menu has an Update computer entry that shows the version it found, and the desktop installs it in the background and restarts. Headless servers and dev builds report that this is unsupported.
- Settings, Gitnetix account, Computers and phones now has a Rename button on each computer and phone, this computer included. A computer's paired phones show its new name, and the name stays when that computer later turns on your phone from anywhere or live updates. Needs the Gitnetix server with `PATCH /v1/me/computers/:id`.
- On phones, a long press opens the context menu while your finger is still down.
- On phones, you can fold the agent panel to show the file.

### Changed (App)

- Opening a new ticket, or Mark all as seen on the Tickets page, also takes the red dot off that ticket in the other projects that show it from the same tracker connection.
- A ticket you created, in Gitnetix or in Jira, Linear, Asana or GitHub, is no longer told as a new ticket. Trello doesn't say who made a card, so only the cards created from Gitnetix stay quiet there.
- The first phone tab is now called Branch map and uses the branch icon. Tapping it while an agent panel is open folds the panel to show the map.
- The resizer handle is wider on touch screens.
- The headline numbers in the map card are smaller, sit beside their labels and wrap to a second row only when needed.

### Fixed (App)

- Pinching on the branch map no longer scrolls the page.
- Truncated picker buttons now show the full value on hover, including sprint, parent, agent and multi-select fields.

## [0.44.1] - 2026-12-07

### Added (App)
- On a paired phone or tablet, Settings now shows the pairing QR code under the computer it is connected to, with the phone page and the Copy pairing link button. Another phone can scan it, or the iPhone Home Screen copy can paste the link. On a phone, the QR code sits above its rows, so the page and the code show whole with their buttons.
- Touch-holding a branch tile opens its menu on release and selects nothing. A tap still selects.
- After a merge on a phone, the agent panel collapses under the map.

### Changed (App)
- On the phone page, notifications from each computer you pair start on. At launch, the page turns them on by itself when the browser already allows them. Otherwise it asks once, with Turn on notifications, and the browser then asks for its permission. Not now keeps them off for that computer, and Notifications in the menu turns them on later.
- Modal footers no longer have a Back button. The X in the header closes the dialog, and a footer's only remaining button fills the row.

### Fixed (App)
- Pairing a phone or tablet that still had to sign in to GitHub no longer drops back to the pairing screen without a word. A pairing code lasts 2 minutes, and signing in to GitHub can take longer. The pairing screen now says why pairing failed after the sign-in. When the code ran out, the phone stays signed in, so a new code pairs right away. Copy pairing link also copies a new code with its full 2 minutes, and its message says to paste it within 2 minutes.
- The new-item and uncommitted-changes modals no longer focus their text field on open. The dialog itself takes focus, so Ctrl/⌘+Enter and Tab work and Enter no longer presses the button behind it.
- A touch on the iOS home indicator strip below the tabs no longer opens a tab or changes the switcher. Only a press on a tab enables drag-to-switch.
- On a phone, the agent panel now folds when its worktree is deleted.

## [0.44.0] - 2026-12-06

### Added (App)
- Your phone stays paired with each computer of your account you pair it with, and switches between them under More, in the bottom bar. Pair each computer once with its own QR code. When the computer in use is offline, the pairing screen lists the others to switch to. On the phone page, you turn notifications on for each computer.
- Copy the phone pairing code as a link, beside its QR code in Settings and in Pair a phone, and paste it under Or paste the pairing link on the phone page or in the phone app. A phone without a camera, or another computer's browser at app.gitnetix.app, pairs this way. The link works once, within 2 minutes. A computer's browser shows as Browser in your list of phones.
- The clone dialog is wider and its repository list taller. Filter the list to public, private or forked repositories, and sort it by last update, name or owner. Each row shows when the repository last changed and whether it is a fork.
- With no Git host linked, the clone dialog offers Sign in with GitHub, and a way to GitLab, Bitbucket and Gitea under Git providers, so your repositories show up to pick from instead of pasting a URL.
- Settings, Gitnetix account, lists your account's computers and the phones paired with each under Computers and phones, and removes any of them. A computer you remove is signed out and taken off the relay with its phones: it signs in again to come back, and its phones pair again. A computer that left without signing out, such as one reinstalled, can be removed there to free its place.
- When your account already has its 5 computers on the relay, turning on your phone from anywhere or live updates asks which computer to remove, then turns it on. When a computer already has its 5 phones, pairing a phone asks which phone to remove, then pairs with the same QR code.
- When a version of Gitnetix stops working, the update prompt can require the update. It opens at launch or within 15 minutes, even with Gitnetix updates off in Settings > Notifications, and has no close button: update and restart to keep using Gitnetix.

### Fixed (App)
- On Linux, full screen on a video in an agent's reply no longer closes the app. The WebKitGTK the app ships with (2.50) aborts as soon as a page goes full screen, so the app turns that off and the player has its own full screen button. It shows the video over the whole window and makes the window full screen. Escape or the button brings both back.
- GitLab repositories in the clone dialog no longer all show as Private.
- The copy button on a log entry no longer covers the message text.

### Removed (App)
- Check and update on the phone page (app.gitnetix.app), under Pair and in Settings. The desktop app keeps its button.

## [0.43.4] - 2026-12-06

### Changed (App)
- Live updates is one switch for every profile too, on after the update if it was on in any of them. The profile in use gets webhooks for its projects, another profile gets its own once you switch to it, and turning Live updates off removes every profile's.

### Fixed (App)
- A paired phone no longer loses this computer when you switch profiles or delete one. This computer's place on the relay, its phones' pairings and the From anywhere switch belonged to the profile in use, so another profile turned From anywhere off, and turning it back on made a new computer the phone had never paired with. They now belong to the computer: From anywhere is one switch for every profile, on after the update if it was on in any of them, and the profile in use when you update hands its pairings over, so the phone paired last keeps working.
- A relay that refuses this computer no longer forgets its phones on the spot. They go only when your account's device list no longer has this computer, and the Logs say so. A keychain that is slow to open at login no longer registers this computer a second time.
- The phone page asks its browser to keep its storage, so clearing space on the phone doesn't drop the pairing.

## [0.43.3] - 2026-12-05

### Fixed (App)
- Stop `useConfig` from refetching on mount. A failed read on the Pair screen no longer mounts more readers that refetch, show the spinner over the Pair screen, and loop.

## [0.43.2] - 2026-12-05

### Added (App)
- Open in file explorer option in the file context menu

## [0.43.1] - 2026-12-04

### Added (App)

- The Markdown preview in the docs now shows the project's diff hunks.

### Fixed (App)

- On Windows, a hook no longer runs when a branch, release or tag name holds `&`, `|`, `<`, `>`, `^`, `"`, `(`, `)` or `%`. cmd.exe reads them as part of the command, so a branch someone pushed could run a command of theirs on your computer. The Hooks page and the Logs say why it didn't run.
- Settings saved by a newer Gitnetix now stay when an older one runs on the same computer (a dev build next to the installed app, or going back a version). Before, the older one saved its settings file without them.
- Two copies of Gitnetix on one computer no longer sign each other out of the Gitnetix account: the second reads the session the first just renewed, and they take turns renewing it.
- A keychain read that waits for you to answer the system prompt no longer logs as a failure. Pull requests and tickets that failed to load during the wait now load once you allow access.

## [0.43.0] - 2026-12-04

### Added (App)

- Add a Docs screen that reads Markdown files, with zoom controls in the toolbar. The text size is saved for the whole app, between 70% and 200%, and the reader column is wider (1100px).
- Preview MP4, MOV and WebM videos in the log. The AppImage bundles the GStreamer plugins that decode H.264, VP8 and VP9.
- Search on the branch map accepts a commit SHA and highlights the branch that holds that commit, including commits that were merged into another branch.

### Changed (App)

- Show what is new where it is: a red dot on each new pull request and ticket in the list, and on every tab, filter and menu you click to get there (the project tab, the Pull requests or Tickets tab, Open / To review / Closed, Mine / Others / All, the tracker menu). A dot stays until you open its pull request or ticket, or until it is closed or leaves the list; **Mark all as seen** in the toolbar clears a page's dots at once. The update dot is red too.
- Choose what Gitnetix notifies you about in Settings, Notifications: new pull requests, your pull requests ready to merge, new tickets, agents and Gitnetix updates, each on or off. You can also keep the red dots off the project and page tabs (they then show only inside Pull requests and Tickets), and turn system notifications off.
- A window that fails to draw now shows the error and offers the newest Gitnetix, instead of staying blank with no way to update.

### Fixed (App)

- Gitnetix 0.42.0 and older no longer crash while drawing the tabs after a newer version has saved the red dots.
- Gitnetix now offers to create tickets that are missing from a tracker.

## [0.42.0] - 2026-12-03

### Added (App)

- Show a dot on the Pull requests and Tickets tabs when something new comes in, and pop a system notification while the window is in the background. That means a new pull request by someone else, one of your pull requests becoming ready to merge (approved, checks passed, no conflict), or a new ticket in your Tickets list. Gitnetix checks every open project once a minute, and the dot goes away when you open the page.

### Changed (App)

- Toasts show at the bottom center of the window instead of the bottom right.

### Fixed (App)

- Show "Agent on … is done" and the other agent notifications on macOS 26. They now go through Apple's current notification API, show the Gitnetix icon and ask once for permission, and a click on one brings the window back.

## [0.41.0] - 2026-12-02

### Added (App)

- Group pull requests by person with a new Group by control. By status stays the default, and each author heading shows their avatar and pull request count. Provider avatars show on pull request rows and in the detail header, except for Azure, which falls back to initials.
- Edit existing tickets from the ticket detail view. The Edit button opens the ticket dialog, where you can rewrite the title and description and save them to the tracker. The save is refused if the tracker text changed after it was read.
- Add a group-by-person view to the ticket list.

### Changed (App)

- Show one avatar for everyone, using the person's Gravatar when available and their initials otherwise. Profile avatars use the profile's Git identity, and ticket assignees show the picture set in their tracker.
- Move the fetch and search buttons in the branch map toolbar next to the title, and move the stashes button into the filter group. Thin separators now divide the toolbar groups.
- Remove the author name from pull request rows, since the group heading already shows it.
- Increase the row height and vertical padding in sheets.
- Make the worktree and pull request labels on branch map tiles non-clickable.

### Fixed (App)

- Keep the last pull request list and detail on screen when a refresh fails, and retry network errors once. Error messages now include the cause, such as DNS, refused connection or timeout.
- Align the done-state check icon on the ring.
- Align the top-right corner heading and the key legend.
- Stop the horizontal scrollbar in the context menu. Long rows are truncated instead.
- Align the timeline stop connector with the stop rows in the mini ticket view.
- Center the initials in the avatar.

## [0.40.6] - 2026-12-02

### Added (App)
- Sound files that a log entry references outside its attachments folder now play in an audio player in the log.

## [0.40.5] - 2026-12-02

### Added (App)
- Files named in a reply or a step can now open in the viewer, including from a subagent's view. Images outside the attachments folder, such as files in /tmp, load from disk on the desktop.

### Fixed (App)
- A usage limit that stops a subagent now shows as "Limit hit" instead of "Failed", and the run waits for the reset like any other limit.
- A turn that works after a refused request now clears the held limit, so the run ends as usual.

## [0.40.4] - 2026-12-01

### Added (App)
- Profiles sync with the Gitnetix account. Each profile keeps its own projects and settings on the account, and the profile list syncs across computers.
- Tickets and pull requests appear in their list as "Creating" or "Opening" rows while the request runs, and the new item opens when the tracker returns it. A ticket the tracker refuses reopens the New ticket dialog with the draft kept.
- Branches with a running git action, such as push, merge or switch, show a locked veil with the action name on the map, and the branch menu empties until the action ends.
- Keyboard shortcuts sync across computers, and a Mac swaps Ctrl and Cmd so ⌘K and Ctrl+K stay the same action.

### Changed (App)
- One account sign-in now serves every profile, and sign-ins saved under the old per-profile keychain entries move over on first use.
- The compact map card layout is tighter on mobile.

### Fixed (App)
- Modal footers have more vertical padding.

## [0.40.3] - 2026-12-01

### Changed (App)
- A worktree agent chat no longer shows the finish options under the agent's last reply. A Done button beside Send opens them when you choose, and turns green when the agent is done and it is a good time to merge. On a phone the dialog opens as a bottom sheet.
- Changing the default provider now puts every task on the model and effort Gitnetix recommends for it, instead of clearing routing on non-Claude providers. The routing reset button does the same.
- Subagent branches to merge now show in the close dialog.

### Fixed (App)
- Copilot's "Not authenticated" message now triggers the sign-in prompt.
- The model picker shows why the model list failed to load instead of an empty model field.
- The merge button label in the modal footer stays on one line and truncates with an ellipsis instead of wrapping.

## [0.40.2] - 2026-12-01

### Fixed (App)
- Rebasing a branch now targets the parent branch when it has been merged, instead of a stale ancestor.

## [0.40.1] - 2026-12-01

### Added (App)
- Claude Code, Copilot, Codex and Antigravity sessions you run yourself in a terminal show in Gitnetix as agents of their worktree, when the CLI has the Gitnetix MCP server. From your first prompt you see what you asked and whether it works or waits for you, and you get the same notifications as for Gitnetix's own agents. Claude Code, Copilot and Codex sessions also show their steps and replies. Antigravity keeps its replies to itself, so those stay in the terminal. You still type in the terminal, and the prompt box says how to pick the session up again (`claude --resume`, `copilot --resume`, `codex resume`, `agy --conversation`). Once the CLI quits or its terminal closes, the session shows as done.
- Add several projects to an enterprise's Team projects at once. On the enterprise page, Add projects lists every project opened on this computer, closed ones and other profiles' too, then the repositories of your linked GitHub, GitLab, Bitbucket or Gitea account. Check the ones you want and add them in one go. A repository already on the list is left out, whether its remote is written as SSH or HTTPS.
- New MCP tools for agents. `app_open` brings the Gitnetix window to the front on an agent's chat, a worktree, a pull request, a ticket or a page, and starts Gitnetix when it is closed. `agents_wait` waits until an agent finishes or asks something, then gives its last reply. Every tool now lists its parameters by name for the agent.

### Fixed (App)
- Pairing a phone from the phone page no longer ends on "… is offline. Open Gitnetix on it" after you sign in with GitHub. When the phone's browser reloaded the page while GitHub was in front, the page lost the sign-in and opened the computer it had paired with before. It now goes on with the sign-in after a reload, and asks GitHub only while the page is in front.
- A dev build that uses another Gitnetix server no longer signs the installed app out or takes the computer off its paired phones. It shared the installed app's account sign-in and relay key, and deleted them when its server refused them. Each server now has its own.

## [0.40.0] - 2026-12-01

### Added (App)
- System notifications on Windows, macOS and Linux. While the Gitnetix window is behind another app or minimized, your computer says when an agent asks you something (a question, or a permission to use a tool) and when its turn ends: it waits for you, it is done, it hit a usage limit, or its run failed. Each notification names the branch and the project. Clicking one brings Gitnetix back.
- Notifications on your phone. On the phone page (app.gitnetix.app), turn on Notifications on the card of the computer you paired. While the page is closed, your phone then says when an agent asks you something, waits for your review, or its run failed, with the project and branch. Your computer encrypts each notification for your phone, so the Gitnetix server can neither read one nor make one up. On an iPhone, add the page to the Home Screen first.
- Live updates work on GitLab, Bitbucket and Gitea (and Forgejo) repositories too, not only GitHub. Gitnetix adds a webhook to each repository you administer (the Maintainer role on GitLab), so pull requests, checks and pushes show within seconds. Azure DevOps repositories are still checked as before. If Gitnetix says your Bitbucket sign-in doesn't allow webhooks, sign in to Bitbucket again once.
- With Team, admins share their AI templates with the enterprise: commit messages, pull requests, release notes, global skills and the rest. On the enterprise page, the Templates box turns each of your templates on or off for the team, and Share your edits sends the changes you made since. Each member's Gitnetix uses the shared templates before their own on the projects of the enterprise's list, and their Templates page shows them under "From" the enterprise. A template a member picks by name stays theirs. The templates are encrypted with the enterprise key, like the policies, and the enterprise's log says who changed them.
- Messages to an agent sent from your phone while your computer is offline wait for it. The phone encrypts the message with a key only it and your computer hold, and leaves it on the Gitnetix server. When your computer comes back, Gitnetix sends it to the agent and the Logs page says so. A message waits a week at most, runs once, and a message with files still needs your computer on.
- Pair a phone with its camera. The QR code in Settings is now a link to app.gitnetix.app: point the camera at it, open the link, and the page pairs, then you sign in with GitHub. The link keeps the pairing secret after `#`, which the browser never sends to any server, and the page removes it from the address bar. On an iPhone, a copy of the page on the Home Screen doesn't share the browser's pairing: open that copy and press Take a photo of the QR code, as before.
- Check and update on the phone page (app.gitnetix.app), in Settings and under Take a photo of the QR code. A page added to the Home Screen has no reload button and can stay open for days on an older version. The button asks the site for its newest version and reloads onto it, or says Gitnetix is up to date.

### Changed (App)
- Project tabs glow when a session from another project works in one of their worktrees, not only when their own sessions run. A branch with no session of its own shows the work happening there and disables the input, so two sessions don't edit the same files.

### Changed (Website)
- The pricing and home pages say "your Git host" instead of GitHub, list GitLab, Bitbucket, Gitea and Forgejo in the FAQ, and add Linear to the tickets list. Paid plan items with recent changes show a "New" note, and "Ticket triage" is now "Ticket refinement".

## [0.39.0] - 2026-11-30

### Fixed (App)
- The map and the branch cards follow work done in a worktree from its own checkout, and read the branch from the worktree's current checkout instead of the branch it started on

## [0.38.0] - 2026-11-30

### Added (App)
- On the branch map, drag a branch box onto another branch to rebase it there. While dragged, its label hangs from the pointer by a grip handle. A dialog asks first. By default the branch also targets the branch it was dropped on, and a checkbox keeps its current target instead.
- With Team, the branch map shows what your teammates do on each branch, in the box's info row and on the card: "Ann is working on this now" while Ann's agent works on it, a sign to leave the branch alone, else "Ann committed 10m ago". Ann's Gitnetix tells it, so a commit she hasn't pushed yet counts. Gitnetix tells your team only about branches origin has and projects on the enterprise's list, encrypted with the enterprise key. It tells them when an agent starts or stops and when branches move, and every 2 minutes while an agent works. A teammate whose Gitnetix stopped telling for 5 minutes no longer shows as working.
- When a fetch finds that origin deleted a branch you have here, merged from another computer or by a pull request, its work moves to the branch it merges into. If it was checked out, the checkout switches there with your uncommitted changes. Commits you never pushed go on top of that branch, ready to push. Then the branch is deleted here too, and a toast says what moved. A branch renamed on origin, open in a worktree, used by a running agent or stopped in a rebase or merge stays as it was. The Logs page keeps the commit each deleted branch was on, with the command that brings it back.
- With Sync on, Open a project lists the projects on your other computers that are not on this one, next to the projects on this computer. Each row shows its remote and the folder it clones into: next to your other projects, or a folder you pick with Change. One click clones a project and opens it. Clone all clones them one after another, and × forgets a project on the account.
- A ticket's title and description can be refined from its branch work, and its acceptance criteria can be checked. Jira, Trello, Asana, Linear and GitHub save the new title and description back to the tracker, and a guard stops them from overwriting edits made since the ticket was read. Jira descriptions convert to and from Markdown, with nested lists, tables and quotes, and a line diff shows the edits for review.
- Ctrl+F in the chat panel searches the chat instead of the branch map. The find bar marks matches in your messages, replies and notes, opens folds that contain a match, and steps through matches from the newest.
- The new ticket dialog has an Affects version choice when the ticket goes to a Jira project with versions. Jira workflows that require one no longer refuse the ticket with a 400 error.
- On the branch map, Mine also shows the branches your teammates worked on lately. A branch a teammate's agent works on now shows whatever the filters, like one your own agent works on.
- A branch only on origin says who made its last commit and when, as in "only on origin · Jules committed 10m ago", on any plan.
- Cloning into a folder that already holds a clone of the same repository adds that clone instead of failing.
- The Welcome page has a close button in its header when a project is open. It returns to the page the "+" button was pressed on, or opens the first open project if none is selected. Escape does the same unless a dialog or menu is open.
- The pull request header has a button that copies the pull request link, and the overflow menu has a "Copy link" item.

### Changed (App)
- Questions are detected by the question mark of the reply's language ("?", "？", "؟", ";"), not only by English and French words. A list becomes answer options only when the line above it asks something, so a summary that says "which" no longer shows cards. A worktree run whose reply asks nothing shows its finish box.
- Changing the default pick clears each project's last pick, so new runs follow the default. Permission and ultracode settings are kept. A change from another computer's settings sync does the same. The pickers in the new-item, start and workspace screens say when a pick is per project.
- The Pro and Team tips and the new enterprise form say the 7 free days come with your first subscription. Someone who had a free trial before, on Pro or on a Team they bought, pays from the first day.
- In the new ticket dialog, the Title and Description labels sit above their fields, so both fields take the dialog's full width. The Write and Preview tabs sit above the description, at the end of its label's line.
- In every dialog, field labels sit above their controls at full width. The clone dialog is 640px wide, and its repository list is at most 420px or 45% of the window height, whichever is smaller.
- Connection boxes on the ticket connections, account and enterprise pages stack in two columns, so a short box leaves no gap beside a tall one. Below 616px they use one column.
- Sign-in links keep their English "Sign in" text in replies written in any language, and a localhost link no longer counts as a sign-in.

### Changed (Website)
- The pricing page's answer on the 7 free days says they come once per person. A new enterprise bought by someone who already had a free trial pays from the first day.
- The pricing page lists Who works on what under Team, and the home page's Team line mentions it. In the demo, Riya's fix/drag-pan is only on origin and says "Riya is working on this now".

### Fixed (App)
- An agent stopped by GitHub Copilot's monthly quota now shows when it resets, on the 1st of the month at 00:00 UTC, and continues by itself after it. Before, it said its CLI did not say when the limit resets and waited for you.
- On the Tickets screen, a ticket shows its new status, priority, type, assignee, sprint, parent, fix versions, estimate, time left and release as soon as you change them. Before, a ticket opened from outside the filtered list (a new ticket from a branch, one not assigned to you or not in the sprint) kept its old values for up to 5 minutes. A ticket in the list could go back to its old values, because Jira's search shows a change a few seconds late. A ticket opened from outside the list now also shows its release and branch.
- The list of uncommitted files and the diff no longer show files as changed while git switches a branch or removes a worktree. They wait until git finishes, and the branch menu offers only Copy for the branch being left until then.
- The publish dialog waits for a release merge that is still running before it suggests a version. It disables Publish with a note naming the merge. Before, the suggested version and the tag target could be stale.
- Stop now holds its session until the stopped process exits, so a message sent meanwhile waits and no longer starts a second run beside it.
- A list under "Where to start" or "Par où commencer" now opens a pick prompt, because it asks which item to do first. Lists under "Pour commencer" or "Changes" still ask nothing.
- A sign-in word inside a code span or fenced block no longer counts as a request to sign in. A server name in code still counts, so a reply that names a server in backticks can still show its card.
- A dialog's close button stays at the top right when the title wraps, and the rebase dialog no longer has a Back button, so branch names fit on one row.
- Profile card action buttons keep their icon and label aligned at 90% page zoom.
- WebKit no longer clips the last letter of wrapped text.
- Phones refresh on a pairing event instead of polling, and the Team enterprise picker reuses an unpaid enterprise.

## [0.37.3] - 2026-11-29

### Added (App)
- The Your phone from anywhere box links to the phone page, app.gitnetix.app, with a button that copies the link. Its tip explains how to keep the page on the home screen.

### Changed (App)
- Gitnetix on your phone, beside your profile in Settings, is now a Pro feature that works from anywhere. Without Pro, the card shows what Pro unlocks. With Pro, it turns the feature on, then shows the pairing QR code with a link to app.gitnetix.app.
- The Gitnetix on your phone card shows a Pro tag and what Pro gives a phone, with its button at the bottom of the card.

### Changed (Website)
- The download page explains how to connect a phone from anywhere through app.gitnetix.app, with Pro.
- The home, pricing and compare pages list the phone as a Pro feature. The Free plan no longer lists the phone on your network.
- The pricing page no longer marks Your phone from anywhere as coming soon.
- The pricing page shows Your phone from anywhere with a phone icon and two notes. One says the web app is available at app.gitnetix.app. The other says the iOS and Android apps are coming soon.

### Fixed (App)
- The Pair a phone window now sends you to app.gitnetix.app and names the button that page shows. It used to point to a phone app that isn't in the stores.

### Removed (App)
- Local network access. The companion API listens on this computer only, over plain HTTP, so the Devices on my network switch, the network QR code, the self-signed HTTPS certificate and Allow through firewall are gone. Phones connect from anywhere through the Gitnetix relay, with Pro.

## [0.37.2] - 2026-11-29

### Added (App)
- Team subscription starts from the account box and the Enterprises box. The new enterprise modal asks for the enterprise name and seat count, then opens Stripe checkout in the browser.

### Fixed (App)
- Agent runs now wait for the sign-in renewal to finish before they are killed.

### Changed (Website)
- The backup documentation explains what a backup contains and how long it is kept, and lists the new prices.
- The pricing and account pages point to the in-app Subscribe flow.

## [0.37.1] - 2026-11-29

### Changed (App)
- The update prompt is larger and lists the notes of every release since the version you have, newest first, each with its date. It ends with your version and a See all releases button that opens the releases page on gitnetix.app. If GitHub doesn't answer, it shows the new version's notes as before.

## [0.37.0] - 2026-11-29

### Added (App)
- A Gitnetix account, in Settings: sign in with GitHub and your project list and settings follow you to every computer. They are encrypted on your devices, so the Gitnetix server can't read them. A new computer opens them once a computer already signed in approves it, after both show the same code, or with the recovery key you keep. Enterprises share a project list with your team, with owner, admin, member and viewer roles: an admin gives each member the team's key after checking their code, and makes a new key when someone leaves. It needs the Pro or Team plan, and a first subscription starts with 7 free days. Signing out removes this computer from the account and forgets what it synced, enterprise policies included.
- Your phone from anywhere, in Settings, Gitnetix account: pair the Gitnetix phone app once and it reaches this computer on any network, through the Gitnetix relay, not only on your Wi-Fi. Press Show QR code, scan it from the app, and sign in there with the GitHub account this computer uses. What the phone and the computer send each other is encrypted with a key only they hold, so the Gitnetix server passes it on without reading it and can't send commands of its own. The box lists your phones and whether each is connected. When the phone or this computer changes networks, both notice the lost connection within half a minute and connect again by themselves. Without the app, open app.gitnetix.app on the phone, add it to the home screen, and take a photo of the QR code from there: it reaches this computer the same way, encrypted the same way. Remove a phone you lose, or turn the switch off to keep phones out for a while. It needs the Pro or Team plan.
- Live updates, in Settings, Gitnetix account: turn them on and pull requests, checks and pushes show as they happen instead of at the next check. Gitnetix adds a webhook to each GitHub repository you administer, and this computer receives them through the Gitnetix relay; the server only passes on which repository changed, and Gitnetix reads the change with its own GitHub sign-in. Turning it off, or signing out, removes the webhooks. Repositories you don't administer keep being checked as before.
- Backups, in Settings, Gitnetix account: a save point of your Gitnetix data on your account, encrypted with your account key. It holds every profile's settings, projects, templates and AI setup, and your agent sessions, never your tokens. Back up now, or let Gitnetix do it once a day when something changed; the newest 100 are kept. Restore one here or on a new computer: the files it replaces are kept in a before-restore folder.
- Enterprise policies, all off until an admin turns them on: protected branches (no direct push to the default branch or a release branch), signed commits, the branch types new branches may use, and which agents may run on the enterprise's projects, with Bypass allowed or not. Each member's Gitnetix follows them on the projects of the enterprise's list and says which policy refused an action.
- Logs: your account's security log (sign-ins, approved installs, devices, plan changes) and, for an enterprise's admins, its log (members, roles, keys, policies, projects), newest first, kept a year.
- Gitnetix now has a source-available license in LICENSE and a use and liability policy in POLICY.md. You can use the app for free, read the code and send contributions, but you can't redistribute it, sell it or release a copy of it. You use it at your own risk.

### Added (Website)
- A Pricing page with the Free, Pro and Team plans: what each plan adds, how the 7 free days and billing work, what the Gitnetix server can and can't read, and how to subscribe from the app. A short Pro and Team box on the home page links to it, and so do the header and footer.
- The page Stripe opens after a checkout or the billing portal, at /account/, says whether the checkout went through and sends you back to Gitnetix.

### Changed (Website)
- The FAQ's "Is Gitnetix free?" answer and the comparison's price row mention the optional Pro and Team plans.

### Fixed (App)
- package.json scripts in a subfolder of a Bun project now run from the terminal's project commands menu. The menu showed `bun --cwd <folder> run <script>`, which Bun reads as a bare `bun run`, so it printed Bun's help and ran nothing. It now shows `bun run --cwd <folder> <script>`.

## [0.36.10] - 2026-11-28

### Added (App)
- Jira and Linear tickets now let you read and set the sprint, parent and original estimate, with the new `tickets.sprints` and `tickets.parents` methods.
- A new `taskOutput` method reads the tail of a background command's output.

### Changed (App)
- AI resolves conflicts with Sonnet 5.5 at medium effort by default, instead of Opus 5.5 at high effort. In a benchmark of 9 conflict cases it settled every one as well, 23 to 41% faster. Settings still on the old default move over once; to keep Opus, pick it again for Conflict resolution in the AI settings.
- AI works on up to 6 conflicted files at once instead of 3, so a commit that conflicts in many files settles in fewer rounds.

## [0.36.9] - 2026-11-26

### Added (App)
- Conflicts that need no choice are settled without AI, in milliseconds, before AI is asked: lines both sides added at the same place (both kept), changes to lines next to each other, a side that only changed line endings. AI gets the rest, such as a line both sides changed or two additions that declare the same name. A file edited by hand since the conflict appeared goes to AI as it is.
- Nested tasks show under their own entry in the log.

### Changed (App)
- AI resolves conflicts faster. Claude Code and Copilot now answer each file without tools, MCP servers, hooks or project instructions, which starts them about 2 s sooner and sends a fraction of the tokens. A slow file no longer holds up the next ones. Copilot's commit messages, branch names and pull request texts start the same lean way.
- An agent started on a new worktree waits for the branch and worktree created hooks to finish before it starts, up to 30 seconds, so it finds the settings and links those hooks set up. When a hook runs longer, the agent starts anyway and its log says so.

### Fixed (App)
- When an agent in a worktree asks you to choose, its options show as answer buttons more often, instead of the close and merge card. Options listed with bullets, a bold number (`**1.**`) or a question inside one of them now count.
- Agents get the question layout with every message, not only the first one. Claude Code takes it as a system rule that comes before templates, global skills, skills and CLAUDE.md, so a skill that asks for another reply ending no longer breaks the answer buttons.
- Rebasing a work branch onto another work branch now makes that branch its parent. Rebasing onto trunk, a release or a commit keeps the existing parent.
- A file with CRLF line endings resolved by AI no longer ends with an LF line.

## [0.36.8] - 2026-11-26

### Fixed (App)
- The Emoji, Photo and Gravatar tabs in the avatar dialog now sit on their own row above the emoji grid, and the grid uses the dialog's full width. The profile form uses the same layout rules.

## [0.36.7] - 2026-11-26

### Added (App)
- The publish dialog has a notes field, shown when the changelog generation step is on. A request such as "keep it short" in it carries into the generated changelog.

## [0.36.6] - 2026-11-26

### Fixed (App)
- The CLI no longer loses a refreshed sign-in. It waits for the reply, closes stdin, and lets the child process exit on its own, killing it only after 30 seconds, so an expired sign-in renews without asking you to sign in again.

## [0.36.5] - 2026-11-25

### Added (App)
- Set up the first branch for a folder with no commit yet, and name it during setup.
- Add an `init` option to `projects.add`.
- Add `stop_task` to stop one background task.
- Show a sign-in card when sign-in is required.

## [0.36.4] - 2026-11-24

### Added (App)

- Show a dot when a newer release is available, and check for updates periodically.

### Removed (App)

- Remove the look-at-code button from the selected card on the branch map.

## [0.36.3] - 2026-11-24

### Changed (App)

- Theme pickers group themes under "Gitnetix Original themes" and "Other popular themes". The Appearance settings screen shows one group per section, and a search hides any group with no match.
- The agent panel can widen up to the files panel.
- The default provider box in AI setup now sits above task routing.

### Fixed (App)

- Worktree finish buttons stack vertically, so their labels show in full.

## [0.36.2] - 2026-11-24

### Changed (Website)
- The workspace demo matches the app's branch map: tiles show their open pull request with its status dot, and the selected branch card has a PR and ticket row that opens the item on the Pull requests or Tickets page. Merged branches fold into one "N merged branches" line with a Clean up button.
- Three more acme-web branches run Claude in their own worktrees: one still working, one waiting on a question and one done with changes to merge.

## [0.36.0] - 2026-11-23

### Added (App)
- A Hooks settings page where each project sets terminal commands that run when Gitnetix creates, switches, merges or deletes a branch, creates or removes a worktree, or creates or publishes a release. Commands run in the login shell with GITNETIX_* variables. Output goes to the Logs, and the page shows the last run of each moment. A failing worktree removal hook stops the removal unless the hook keeps going.

## [0.35.0] - 2026-11-23

### Added (App)
- Branch map tiles show the open pull request as a status dot and number, and the selected branch card has a PR and ticket row. The status is failing, changes, draft, ready or pending.
- Pull request and ticket links from the branch map open in the app.
- The pull request diff has a collapsible conversation margin.

### Changed (App)
- The last pick for a project is saved in the project's profile settings instead of view state. A project added to a profile takes the pick from another profile with the same path, and existing picks move into their projects on first load.
- The branch map folds merged branches into one expandable line.

### Fixed (App)
- The skill marks overlay lines up with the textarea caret in the log input.

## [0.34.1] - 2026-11-23

### Changed (App)
- The Templates model picker reads its models from the installed command line tools, including `ollama list`, and caches them for an hour. A failed read falls back to the built-in list and retries after a minute.
- The built-in model list has Fable 5.2 in place of 5.1.

## [0.34.0] - 2026-11-22

### Added (App)
- Create a branch from a commit in the commit list with "Create a branch from that commit" in the commit menu. The branch starts at that commit and merges into the branch the commit was picked on.
- Branches reset onto a shipped release's commit, or made from a tag, are marked as started from that release. The branch map draws their line out of that release and keeps them in view. The commit menu on a shipped release resets the checked-out branch onto that commit.

### Changed (App)
- Frontend tooling uses Bun instead of pnpm. Install dependencies and run scripts with `bun`, and `bun.lock` replaces the pnpm lockfiles.
- Debug builds keep line tables only for the workspace, which cuts the desktop binary from 531 MB to 128 MB and a gitnetix-core rebuild from 6.1 s to 4.1 s. Set `debug = true` in the root Cargo.toml when you need a debugger. Before `bun run ios` or `bun run android`, restore ["staticlib", "cdylib", "rlib"] as the src-tauri library crate types.

### Fixed (App)
- Ctrl+arrow keys move the caret by word in text boxes and terminals instead of changing project.

## [0.33.1] - 2026-11-22

### Added (Website)
- The release notes demo now walks through four steps: choose a range, pick the changes to include, write the notes, then publish them or add them to CHANGELOG.md. Each change shows its PR or commit reference and linked tickets.

### Changed (Website)
- The release notes demo's narrow layouts now fit the demo width.

## [0.33.0] - 2026-11-22

### Changed (App)
- Settings subpages now share one layout built from the same sheet components, at the same width as the home screen.

## [0.32.0] - 2026-11-22

### Changed (App)

- Redesign the settings panel as a spec sheet. Each setting shows a short label and its current value, grouped in boxes by scope. On/off settings are switches, menu values change in place, and the branch types and worktree files sub-pages open from the project box.

## [0.31.0] - 2026-11-22

### Added (App)
- Draft a ticket title and description from a request, or from a branch's diff and commits.
- Add ticket studies. A study reads throwaway checkouts of the default branch of one or more projects, runs them when useful, and writes the ticket. The checkouts are removed once the ticket is created or the session is deleted.
- Create tickets in Jira, Linear, Trello, Asana or GitHub issues, and make a new ticket the ticket of a branch.
- Add feature, task and bug ticket templates and a ticket language setting.
- Add the GITNETIX_DEV_PORT variable to run the dev server on another port when port 1420 is taken. The HMR port is the dev port plus one.

### Changed (App)
- Widen the new session dialog to 760 px and move the picker beside project, branch and ticket. The request box starts at 10 rows and grows with the text until the dialog reaches the window height, then scrolls.

## [0.30.0] - 2026-11-21

### Added (App)

- An open ticket's assignee can be changed from its menu in the ticket's header, or set to Unassigned. It works with Jira, Linear, GitHub, Trello and Asana. The menu lists the people the tracker allows: Jira's assignable users, the Linear team's members, the GitHub repository's assignable users, the Trello board's members or the Asana workspace's users. On Trello and GitHub, the picked person becomes the only member or assignee.
- Ticket comments on Linear, Jira, Trello, Asana and GitHub can carry emoji reactions. Each thread sits in its own box, with replies on a rail under the first comment.
- Files attach to a ticket comment by paperclip, drag and drop, or paste. The app uploads them to the tracker first, and the comment links them. Linear shows pictures inline. GitHub comments reject files because its API takes none.
- The comment composer links repo files as commit permalinks and reads the linked lines from the local clone. Repo links come from the origin remote without signing in.
- The release notes screen lists the changes in the range by type, each with a checkbox. Unchecking a change leaves it out, and the notes rewrite.
- Two-finger pinch on the branch map zooms around the midpoint between the fingers. The zoom level is saved when the fingers lift and stays between 0.4 and 1.4.
- Skills named in prompt boxes are marked with the rainbow.

### Changed (App)

- Analytics, Sprints and Weekly share one layout. A rail on the left lists days, releases, sprints or weeks, each with its own bar, and picking a row shows its detail on the right without a modal. On phones the rail comes first and a tap opens the detail with a back row.
- The headline figures on Analytics, Sprints and Weekly sit in one row without boxes. Release tags show on their day in the commits chart, and charts use shades of the text colour instead of blue, orange and green. Loading shows grey placeholder blocks, and empty and error states keep the rail in place.
- A day's "Open in the workspace" button opens the release branch of a version tagged that day, or else the busiest branch. Each commit's branch is a link.
- The Submodules page draws where each submodule stands as a line: the commit the project pins, the one checked out and the tip of its remote, merged where they are the same commit, with how far apart they are. Each fix sits under the commit it moves the submodule to: Back to pin, Pin this commit, Pull latest, Clone or Go commit. The list groups the submodules into Needs you and Up to date, each with a status ring, and the toolbar holds the filter, Check remotes, Add submodule and Update all. On a phone the line runs top to bottom.
- The toolbar says when the remotes were last checked. When a check cannot reach some remotes, the list stays and names the submodules whose new commit counts are from the check before, with Try again.
- Uncommitted files and a local URL that differs from .gitmodules show as notes under the line, the second with Sync URL. Update, Edit, Sync URL, Copy URL and Remove are in the page's ⋯ menu.
- Hints beside menu items, such as "then pin them" or "nothing to commit", are in the regular font instead of the code font. A commit ID in a hint stays in the code font.

### Changed (Website)

- The demo's Submodules page matches the app's: the list grouped into Needs you and Up to date, the line from the pin through the checked-out commit to the remote with each fix under its commit, the notes under it, and the toolbar with Check remotes, Add submodule and Update all.

## [0.29.0] - 2026-11-21

### Added (App)

- The Markdown preview of a changed file tints blocks with added lines green. Removed text shows as a red notch in the left margin of the next block, with the removed text in a tooltip.
- Markdown files in a turn's diff can be previewed.

### Changed (App)

- The Tickets page reads like a page. The list shows one row a ticket: a status ring, the key, the title and the priority. With Everyone on, each row ends with the assignee's avatar, which shows their full name on hover; a phone shows their first name beside it. An open ticket shows its text in a centred column, and beside it the ticket's way to a release as a line of stations: the ticket, its branch, pull request, release and shipping, each with what can be done there, such as starting a branch, going to the branch, opening the pull request or accepting the AI's release.
- A ticket says how long it has had its status, when it was opened and by whom, read from Jira, Linear, GitHub, Trello or Asana.
- Jira issue types and Linear labels no longer get a colour dot: they show as text.
- Avatars are a neutral grey disc everywhere, with larger initials: two letters on the larger ones, the first letter alone on the small ones, so they stay readable. A Gravatar or profile photo still shows when one is set.
- Theme pickers list the two Gitnetix themes first under "Gitnetix original", with the other themes under "More themes".

### Changed (Website)

- The demo's Workspace matches the app's branch map. The selected branch's card is shorter, and its files show in a panel under it, with stage, unstage, discard and the commit box. Clicking a file opens its diff over the map. A branch without uncommitted changes shows its files from the card's Files button. The legend is a one-line box with "See all", and the trunk line ends under main.
- The demo's Pull requests page matches the app's redesign. A toolbar holds the filters, search and New pull request, and the list rows use state rings. Each pull request is a line from its branch through Checks, Review and Unresolved to its base, and the base can be changed. The Conversation and Files changed tabs show the threads and a diff with comments under their lines. The new pull request panel picks From and To and lists the commits.
- The demo's Tickets page matches the app's: one-line rows, the reader with its line of stations, and the toolbar with Mine and Everyone, the sprint filter, grouping, search and triage.
- The theme picker lists the two Gitnetix themes first under "Gitnetix original", with the other themes under "More themes".

### Fixed (App)

- On Linux, scrollbar thumbs are a fixed gray and show above toasts and dialogs.
- The map legend sits 16px from the left edge and stays clear of the selected branch column.

### Fixed (Website)

- Saved theme choices are reset, so every visitor starts from the current theme list.

## [0.28.0] - 2026-11-21

### Added (App)

- Pushing to a GitHub project you can't push to (a clone of someone else's repository) no longer ends on git's "Permission denied". The app offers to fork the project to your GitHub account and push the branch to your fork, signing in to GitHub first if needed. It then explains that you can open a pull request from your fork, with a button that opens one.
- Pull requests on GitHub projects you can't push to: **Fork and open pull request** forks the repository to your account (or reuses your fork), pushes the branch there and opens the pull request on the original repository. It works from the Pull requests page and from a branch's menu on the branch map. Later pushes of that branch go to your fork.
- When the project's origin is your GitHub fork, the Pull requests page asks where pull requests go, the repository you forked from or your fork. With the original repository picked, the list, reviews and new pull requests are on it, and new pull requests come from your fork. The choice is saved per project in `prRepo`.
- The branch map shows the selected branch's files in a panel under its card. Clicking a file opens its diff over the map, and a collapse-all toggle folds the panel. When the branch has no uncommitted changes, a button on the card shows its files.
- The branch menu can rebase a branch onto the checked-out branch.
- Typing `/` (or `$` for Codex) in a prompt box opens a menu of the skills and commands found in that CLI's folders and inserts the one you pick by name.
- Links to files in log replies, and code spans that look like paths such as `src/app.ts:12`, open the file in the map's diff view or on the Worktrees page. Files outside the working folder show in the file manager on desktop.
- Links to an image or Markdown file outside the working folder open in the app's viewer. Markdown renders with its pictures, and a Markdown file opened from a link starts on Preview. The map and worktree file views have an "Open in file explorer" button.
- The map file view shows history, preview and blame.
- Changes to an SVG file in the log preview as images, with a Code view toggle to switch back to the source.
- The menu has a "Check and update" button that checks for a new release on demand and reports "up to date" or the error. Dev builds show the newest `v*` git tag with "dev" next to it, and only a newer release is offered.
- The branch map legend fits on one line, and a "See all" button opens the full legend in a modal.

### Changed (App)

- The Pull requests page follows the app's new look, with dark and light themes. A card beside the conversation shows passed checks, approvals and unresolved conversations as large numbers, says what still blocks the merge, and lists the checks and reviewers. The list rows put the title first, and the new pull request panel shows the branch and the repository it opens on. When a pull request is already open from the branch, the panel and the branch menu show it instead of offering another one.
- The Gemini provider is now called Antigravity / Gemini. Agents and AI tasks run the Antigravity CLI (`agy`), and the API key option still takes a Gemini API key. Agent labels say Antigravity CLI.
- When only the older Gemini CLI is installed, AI setup and Agent setup say they found `gemini`, not `agy`. That CLI works only with a paid Gemini API key.
- The commit list shows one row per first-parent commit. Commits a merge brought in are listed under that merge, with a count on the map row. The ahead and unreleased counts, the reset preview and the unpushed flag include those commits.
- Pasted images without a name get the next free letter (A, B, C) instead of `image.png`, so a message can refer to "image A".
- The default zoom is now the webview's 100%, and saved zoom levels from the old default are dropped.
- User messages in the log no longer have a border.
- Both Gitnetix black and white themes set explicit colors for added, deleted, warning, release and property text.

### Changed (Website)

- Agent lists name Antigravity instead of Gemini, and the download page asks for the `agy` CLI.

### Fixed (App)

- A sentence after an option list, such as a note saying "which makes it stale", no longer marks the block as a question. Only a sentence ending in "?" or asking you to pick or respond counts.
- Sessions saved by another instance of the app now show up in the list.
- File counts such as `+212` no longer overflow and overlap in file rows. They use a smaller font and grow with their content.
- The split and unified diff controls stay visible on narrow screens.
- Workspace scrollbars no longer show through the menu overlay.
- The branch map legend sits over the map's scrollbar, pinned at the bottom of the map, instead of pushing it apart from the map, and tiles are no longer hidden behind it.

## [0.27.1] - 2026-11-20

### Fixed (App)

- The branch map starts from the trunk furthest behind the default branch, so it works when main ships to prod through merge commits and prod holds the release tag
- Branches open in a worktree, or with a running or waiting session, stay on the branch map whatever the who and merged filters say, and no longer collapse into a station once merged

## [0.27.0] - 2026-11-20

### Added (App)
- Branches built on another work branch are filed under it in the branch map. When the parent's commits are missing upstream, Pull replays only the branch's own commits.
- The Logs page entries are also written to `logs/gitnetix.log` in the data folder, which only the owner can read. At 5 MB the file moves to `gitnetix.old.log`, so logs stay under 10 MB. Each run starts with a "Started Gitnetix" line that shows the version.

### Changed (App)
- A branch behind origin with no commits of its own suggests "Reset to origin" instead of Pull. This also covers a branch that a teammate force pushed over: its local commits were on origin before, so the reset loses nothing. Uncommitted changes don't stop it: they are set aside and put back on top of origin's copy. If they conflict with it, the files are left in conflict and the stash is kept. Pull stays suggested while an agent is running or an operation is in progress. It runs in one click. The app checks the branch again first and refuses if it has gained a commit since.
- The "Reset to origin" dialog warns about lost uncommitted changes only when the checkout has some.
- Large repositories load faster. Branch history and ahead and behind counts are read once for all branches instead of branch by branch.
- The branch map filters start on my branches, with merged and behind branches shown.
- Suggested branch names keep the type you picked. When you pick none, the type is chosen from the project's branch types.
- Writes to symlinked files are refused, and force push only targets origin/<branch>.

### Fixed (App)
- AI resolves conflicts in a file that shows conflict markers as text, such as a page about git. It used to take the example for a conflict and give up after three tries, leaving the file in conflict.
- A second instance using the same settings folder follows a profile switch made by the other one.
- A branch that git no longer has is hidden from the branch map even when its settings remain. Deleting a branch also forgets its settings.
- A new branch appears under its parent even when the map refreshes during a slow checkout. If git fails after creating the branch, its previous record is restored.

### Changed (Website)
- The spine and timeline lines end in diagonal cuts.

## [0.26.2] - 2026-11-19

### Changed (App)
- A branch that is behind origin shows "↓N to pull" in red on its map box, in the focus header and in the selected card's Origin row.

### Fixed (App)
- The branch map's box no longer shows a "Checked out" tag. The tag stays on the branch's list and the map's Checked out row.
- On a version's box, its tags sit centred on the version, as the branch name's tags do.
- Project tab names and close buttons are laid out correctly.
- Agent chip content stays on one line.

### Fixed (Website)
- The demo page's header shows only on narrow screens.

## [0.26.1] - 2026-11-19

### Added (App)
- GitHub Copilot agents take the Permissions setting, as Claude Code agents do. Bypass allows everything, and Auto-approve lets Copilot's safety judge decide. At Accept edits (file edits allowed) and Use agent permissions (Copilot's own rules), Copilot asks before anything else with an Allow / Refuse card in the chat, and Refuse has it look for another way. A level you picked for Claude Code now applies to Copilot too.
- At Accept edits and Use agent permissions, a follow-up message to a Copilot agent continues its conversation instead of starting over.
- The "Rebase onto" dialog (a ↓ chip, the Update button, or "Rebase onto…" in the menu) has AI resolve the conflicts and force pushes the branch after. A checkbox turns the push off. Then it offers to update the branches under it.
- After a pull or an update brings new commits into a branch, a dialog offers to rebase the local branches under it onto their parents too, top down, releases included. A work branch under a branch being rebased gets that branch pinned as its parent first, so it stays under it on the map. AI resolves the conflicts. A branch that fails stays as it was, and so do the branches under it. The branches with an upstream are pushed after, the one that moved included, and a rebased branch already on origin is force pushed. A checkbox in the dialog turns pushing off.
- Each minimized new branch dialog closes into its own chip, stacked bottom up in the corner. The chip shows the branch name it would create. The Minimize animation can be turned off in settings.
- On the branch map, the ↓ chip on a release or trunk line rebases it onto its parent, like a work branch's chip. Before, it did nothing.
- A release or trunk behind its parent shows Update on its card: it opens the "Rebase onto" dialog, like its ↓ chip. "Merge … into this" stays in the menu.

### Added (API)
- `workspace.rebase` takes `resolve`: AI resolves the conflicts even when the project's merge option leaves them to the user.

### Changed (App)
- "Use as default AI" in AI Setup now hands it every task (commit messages, merges, conflicts, agents…): before, tasks stayed on Claude. Agent permissions stay. Task routing shows "Use … for every task" when some tasks run on another AI.
- The app icon follows the Black & White theme: a white faceted G on a slate tile, on the desktop, on a phone's home screen and in the Android and iOS builds.
- The Clean up label on the branch map is now a broom icon.
- Third-party theme colors are tuned to meet contrast minimums.

### Changed (Website)
- The website takes the app's new look: Black & White by default, Inter and Antonio type, hairline boxes and square corners. The other 37 themes still repaint it.
- The playable demo draws with the app's own styles and its new branch map: shipped releases as stations on the trunk, two-row branch boxes, commits under each branch, and behind counts on the lines.
- "Git without the subway map" is now "Branch first. Commits second.", with a map of open branches and the latest commits under each one.
- The favicon, the social card and the phone screenshot follow the new look.

### Fixed (App)
- A Copilot agent in a worktree could not open the files you attached, look outside its worktree or open URLs, and the chat showed "Permission denied because no interactive user response was available". Bypass now allows these, and Copilot gets your attached images with the prompt.
- The branch map's trunk line stops at the default branch block.
- In a branch's menu, a long stash message next to "Pop latest stash" no longer covers the label and spills into the right column. It is cut short with "…" and reads in full on hover.

## [0.26.0] - 2026-11-19

### Changed (App)
- The app has a new look. The shell, theme, components, and screens follow a new design direction.
- The branch map no longer has the Commits filter (Hidden, Latest, List). Every branch lists its 4 newest commits, with "See all" for the rest.
- Branch tiles no longer show a commit count bubble, and the "New commit pop" animation setting is gone with it.

### Fixed (App)
- The Default tag no longer appears next to the Checked out tag on the same branch. It shows only when the branch is not checked out.

## [0.25.0] - 2026-11-18

### Added (App)
- The branch map search matches branch names, tag names, and commit subjects. It steps through the matches and unfolds the tile or release that holds each one.
- Each shipped release on the branch map unfolds into the commits it shipped.
- The default branch shows how many commits it holds since its latest tag, which the next release ships.

## [0.24.0] - 2026-11-18

### Added (App)
- Review pull request diffs from the local clone. The app reads a pull request's changed files and diffs, and fetches its commits from origin when they are missing. Renamed files keep their old path, and diffs show three lines of context as hosts draw them.
- Comment on lines of a pull request diff for GitHub, GitLab, Azure DevOps, Bitbucket and Gitea. Each comment is pinned to the commit the diff was drawn at.

## [0.23.1] - 2026-11-18

### Changed (Website)
- The branch tree is now called the branch map across the site, including the nav, the Compare table, the download card and the hero demo.
- Astro is upgraded to 7.4.7.

## [0.23.0] - 2026-11-18

### Added (App)
- The branch map replaces the branch tree. It lays out branches left to right, one column per level of nesting, with filters for person, merged, falling behind, and shipped branches, plus zoom, search, and a mini overview.
- The branch map offers a rebase for any local work branch that has nothing running, and for checked-out branches that are behind.
- Branches checked out nowhere can be rebased in a temporary worktree that is removed afterward. If conflicts remain, the branch returns to its previous commit and the error names the conflicting files.
- The map zooms at the pointer and pans by dragging. A two-finger trackpad scroll pans the map, while the mouse wheel and Ctrl+wheel still zoom.
- A claude.ai artifact link in an agent message now offers to open it with your claude.ai sign-in and attach a picture of it, or to attach an export.
- Tiles show commit authors, and a "see all" row on the latest commit tile expands earlier commits.
- The branch menu has a "Stage & commit all" action, and right-clicking a commit on a map tile opens the commit menu.
- The shipped list above the trunk shows the latest 10 releases, with a "see all" row on top that lists the earlier ones.
- Each tile has a "+" button on its right edge, where its lines leave.
- Deleting a checked-out branch now switches to its parent first.

### Added (.ds-sync)
- Scripts convert a design system package or Storybook build into a bundle for claude.ai/design, with an IIFE build, styles, fonts, and per-component prompt docs. A `.design-sync/config.json` file holds the project ID.

### Changed (App)
- The branch timeline is replaced by a files panel. The focus view's left pane lists the branch's files with WIP, Branch, and Project views, and the "Look at the code" button opens the branch on its WIP, its changes, or the project files.
- On wide screens the terminal panel docks on the right of the branch map, so the map and file log get the full window height. The panel width is saved between sessions.
- Once a worktree's work is done, the card's primary button suggests merging into the parent and deleting the worktree. The merge menu item reads "Finish and merge" for worktrees.
- The suggested action and its "..." menu form one split button, and the separate "+" create button is gone from the card.
- Folded cards keep their actions and take less map space.
- The rebase button stays focusable but disabled while the branch has work running, and its tooltip explains why.
- On phones, the card sits above the map, and keyboard and screen reader users still reach the map first.
- The closed terminal bar shows the status in its colour, and the waiting status uses the warning colour.
- Secondary buttons on the branch map are tinted with the theme accent.
- The commit pill follows the state of its tile, and the WIP chip sits inside the "Look at the code" button.
- The Falling behind toggle and its Clean up button form one split control.
- The checked-out branch streak moves at 60 steps a second instead of 12.

### Fixed (App)
- The folded state of branch cards is remembered across restarts.
- The latest commit tile shows the author's avatar, with a green ring only when the branch is checked out and up to date.
- Tiles near the top left of the map can now be scrolled to the middle of the view.
- Long log lines no longer widen the terminal panel.
- The dictation mic button is hidden when its field is removed while focused.
- A selected checked-out tile keeps its orange outline.
- WebKit no longer clips the corners of the checked-out tile.
- A long label on a branch chip truncates with an ellipsis and keeps its state visible.
- The long "Finish and merge" label truncates with an ellipsis.
- The avatar lines up with the label in the Mine filter.
- The terminal icon is hidden when the closed terminal is sideways, since it duplicated the chevron.
- The map scrollbar gutter is dark instead of black.

### Removed (App)
- The "New branch" button is removed from the map toolbar.
- The J and K shortcuts and the Browse-all-files search are removed.
- The branch chain is removed from the selected card.

## [0.22.0] - 2026-11-17

### Added (App)
- Publish action in the branch context menu.

### Fixed (App)
- The log now stays at the end when it scrolls, and the jump button is clickable.

## [0.21.4] - 2026-11-16

### Added (App)

- Install the AppImage icon so the Wayland title bar shows it

### Fixed (App)

- Context menus keep their own scrollbar on WebKitGTK while other scrollers under them, including those in an open dialog, stay covered

## [0.21.3] - 2026-11-16

### Added (App)
- Ticket details have a Files section for Jira, Trello, Asana, Linear and GitHub. It lists uploaded files and opens them full size. A new download command saves a data: URL to Downloads.
- Clicking a picture in Markdown opens it full screen. The left and right arrows step through the other pictures in the same text, and a Download button saves the picture shown. Pictures inside links still open the link.
- Markdown files such as README.md render their HTML, and their pictures load from the repository at the version being viewed, including stashes, commits and working-tree changes.

### Changed (App)
- The "Pictures & HTML" project setting replaces the pull request option and now covers Markdown files too. Until it is on, Markdown files show a prompt to enable it and pictures show their alt text.
- Markdown headings keep their level (h1 to h6) instead of always rendering as h3.

### Fixed (App)
- WebKitGTK no longer draws overlay scrollbars above open dialogs.
- The command line tool falls back to the system temp directory when no working directory is set, so it starts even when the app's own directory is a deleted worktree.

## [0.21.2] - 2026-11-15

### Added (App)
- Ticket details list each comment with its replies for GitHub, Jira, Trello, Asana and Linear.
- You can post a new comment or reply to a thread on Linear tickets.
- Projects keep their own list of branch types, edited in Settings and the new branch dialog. A branch name with an unlisted prefix such as `wip/` adds that prefix to the list.
- The ticket list shows each ticket's priority and sorts by it, using each tracker's own priority field.
- Pictures in tickets that need the tracker's or host's sign-in load through the app when the project allows pictures. Pictures from trackers other than GitHub now show too.

### Changed (App)
- The fix/feature label on the ticket start button is replaced.

## [0.21.1] - 2026-11-14

### Added (App)

- Show the tasks a run leaves running in the background in a card above the log and in the terminal bar, and log each task that ends with its result.
- Resume a run that quit mid-task with a message that names the workflows and tasks it cut off, so they start again first.
- Edit priority, type and labels of Jira and Linear tickets from the ticket detail, using each tracker's own options. Linear tickets also show label colors, project and cycle state.
- Show Copilot CLI replies and tool calls in the run log with the same layout as the other CLIs.
- Fold bugfix/ and fix/ branches into one folder in the branch tree.
- Highlight the active terminal tab with an accent bar.

### Changed (App)

- Keep a run open until its background work ends, and set the CLI's background wait ceiling to zero so the work is not stopped after ten minutes.
- Darken the shell pane, run log and branches pane backgrounds by 7%.

### Fixed (App)

- Stop, pause and quit now signal the whole process group of a run, so builds and tests the CLI started end with it. On Windows, taskkill /T ends the process tree.
- A finished rebase reports stashConflicts when the uncommitted changes it set aside conflict with the result.
- A stash that git did not create because only a submodule changed is no longer treated as new.
- Copying a profile skips single-use GitHub, GitLab and Gitea refresh tokens, so the copy signs in again.
- A refused refresh token is no longer retried, and token requests time out after 15 seconds.
- The jump button in the run log clears when the end is back in reach.
- Newly attached files scroll into view.

## [0.21.0] - 2026-11-13

### Added (App)
- Add Linear as a ticket source next to Jira, Trello and Asana, with browser sign-in or a personal API key, optional team limits, and active cycles in the sprint filter.
- Add permission modes for coding runs. Bypass stays the default, and in other modes the chat shows an Allow or Refuse card before each action that needs approval.
- Show pictures and allowed HTML in pull request descriptions, comments and GitHub issues. This is off by default and turns on per project in settings.
- Add worktree links, a list of paths that new worktrees share with the main checkout instead of copying them. Links can be set per project or for all projects.
- Open images added or changed in a turn as a preview with a comparison mode, instead of showing "binary".
- Group branches that share a name prefix, such as fix/a and fix/b, into folders in the branch tree.
- Add an ultracode toggle to routing and the picker, shown only for models that take xhigh effort.

### Changed (App)
- Fold the run settings into one menu button.

### Fixed (App)
- Fix unchecking "All" in the author, project and check-picker filters so it clears every box instead of selecting none.
- Start Windows shells in the checkout folder.
- Scroll menus taller than the screen instead of shrinking their rows, and line up the author filter rows.
- Sort the branch picker by most recent commit.
- Skip find bar fields marked data-no-mic when dictating.
- End a top bar drag when the pointer moves with no button held.

## [0.20.9] - 2026-11-11

### Changed (App)
- The buttons to search branches were adjusted.

### Fixed (App)
- An agent reply with a `|` table row and no `|---|` line under it no longer freezes the app. This happens when the 2000-line log cap cuts a table's header off.

## [0.20.8] - 2026-11-10

### Added (App)
- Disabled context menu items take a `why` string that shows as a tooltip on hover. The worktree detail menu sets it when a worktree is busy, rebasing, or pushing.

### Fixed (App)
- The tooltip layer now hides only when a scroll moves its anchor, so a streaming log scrolling beside the anchor no longer dismisses the tooltip.

## [0.20.7] - 2026-11-09

### Fixed (Website)
- The website shows the latest releases, and release card text is limited to 3 lines.

## [0.20.6] - 2026-11-09

### Fixed (App)

- Gitnetix stops asking you to sign in to GitHub again every few hours. A GitHub sign-in lasts 8 hours, and Gitnetix now renews it with the refresh token GitHub sends along, for up to 6 months without use. Copies of the app open on the same computer, such as a dev build next to the installed app, pick up each other's renewals. Sign in to GitHub once more after this update: a sign-in saved by an older version can't be renewed.

## [0.20.5] - 2026-11-09

### Added (App)

- A branch's commit list ends with the commit where the branch left its base, in a separate "Branched from" section with its own reset actions. A reset there moves the branch back to the fork point and drops all of its commits, and the reset dialog says so. The unpushed check skips that commit, because a reset there loses nothing.

### Fixed (App)

- GitHub Copilot, Codex and Gemini pick their model from a menu instead of a text field, in the agent picker, AI setup and task routing. Each lists the models your account can use, read from its CLI: Copilot's, `codex app-server`, and `agy models` for Gemini. The effort menu shows only the levels the chosen model takes, such as `none` for GPT-5.6 on Copilot, `ultra` for GPT-6 Sol on Codex, or low to high for Gemini 3.8 Flash, and hides for a model without effort, such as Claude Haiku 4.5. Picking a model that lacks the current effort resets it to the model's default, and the CLI never gets an effort its model rejects.
- Gemini through Antigravity runs at the effort you pick: Gemini 3.8 Flash's High, Medium and Low variants are one model with an effort menu, passed to `agy --effort`.
- The avatar emoji on the profile button stays centered on hover. The hover state shows only the ring, because scaling the avatar to a fractional size pushed the emoji off center in WebKit.

## [0.20.4] - 2026-11-09

### Changed (App)

- Blame moves into the diff: hover a line, or select some, and the author of the commit that last changed it shows over its line number in Split, Unified and Full. A removed line shows who wrote it in the old version. In a diff you stage from, the avatar sits beside the line number, which still picks lines. Click the avatar to open that commit in the file's history. The separate Blame view and its menu item are gone.

### Fixed (App)

- Blame of a file's staged changes follows the staged version, not the working copy.

## [0.20.3] - 2026-11-09

(empty)

## [0.20.2] - 2026-11-08

### Fixed
- Playback no longer stalls in the AppImage on systems with PipeWire, because the AppImage now clears the host GStreamer variables that made it use the bundled plugin scanner and plugins
- The audio player loads a file on first play instead of before playback starts

## [0.20.1] - 2026-11-08

### Changed

- Update the website compare table claims and its check date.

## [0.20.0] - 2026-11-08

### Added (App)

- Blame a file from its diff: each run of lines shows the commit that last changed it, with its author and age. Click a run's label to open that commit in the file's history.
- Show a file's history: the commits of the branch that changed it, renames included. Pick one to see what it changed in the file, or blame the file as of that commit.
- Play WAV and MP3 files from the shared folder in the log, with a waveform you can click or drag to seek.
- Zoom gallery images in the log to full screen.

## [0.19.6] - 2026-11-08

### Added (App)

- Ask once for consent before the first launch.

### Changed (App)

- Accept an OAuth callback only when it carries the state of this sign-in.
- Refuse a saved API token or key when the server or site changes.
- Refuse to remove a submodule with unpushed commits.
- Push before moving main and creating the tag, so a refused push leaves the release open.
- Redact user and password from logged URLs.
- Time out stalled connections.
- Check the token before reading the RPC body.
- Serve dev assets only from dist.
- Bump rustls-webpki, webpki-root-certs and webpki-roots.

### Fixed (App)

- Split keychain values longer than the Windows limit across several items.
- Count days in local time instead of UTC.
- Drop ref names that start with a dash so no git command reads them as options.

## [0.19.5] - 2026-11-07

### Added (App)
- Agents start on a new branch when the main branch is reserved.
- A prompt asks you to sign in to GitHub again when GitHub revokes the token.

### Fixed (App)
- Publishing the checked-out branch no longer switches back to the parent branch.
- Icon stroke width displays correctly under WebKitGTK zoom.
- The secrets store no longer restores an old token that another copy of the app replaced.

## [0.19.4] - 2026-11-07

### Fixed (App)
- Switching to another project from the import page ("+" in the tab bar) now reopens the page "+" was pressed on, falling back to the workspace route, instead of the import page.

## [0.19.3] - 2026-11-06

### Added (App)
- Analytics has a new Tickets tab with Sprints and Weekly views.
- Analytics commits can be filtered by person.
- Commit rows in Analytics show ticket keys, and clicking a key opens the ticket.

### Fixed (App)
- Ask AI on the Analytics tickets tab no longer breaks the page in recent Chrome and other Chromium-based views.
- Chart headers on the Analytics tickets tab wrap on screens under 640 px wide, so the title and its hint keep the card's width.

### Fixed (Website)
- The social card now appears in Discord after it changes, because its image URL includes a content hash.

## [0.19.2] - 2026-11-06

### Added (App)
- GitHub issues are now a ticket source. Tickets include the open issues of a project's origin repository, using the GitHub account from Git providers.
- Each issue takes its status from its column on a project board, or from open and closed when it is on no board. Labels show as labels, and the milestone shows as the release hint.
- You can find an issue by its number, such as #128. A branch named after an issue, such as 128-crash or fix/128-crash, links to that issue.
- Changing a ticket's status moves the card on its board, or closes or reopens the issue.
- The weekly report adds a breakdown by label.

### Changed (App)
- The weekly report counts issues closed as completed and skips those closed as not planned or duplicate.

### Fixed (App)
- Field mics stay visible above the mobile keyboard in dictation.

## [0.19.1] - 2026-11-05

### Added (App)
- Rebases resolve conflicts for every commit they replay, including binary files that git cannot merge line by line. A second pass settles files the first pass could not resolve.
- Rebase progress appears in the UIs as rebase run events, and `workspace.rebaseRuns` lists the runs in flight.

### Changed (App)
- Stopping a rebase run aborts its rebase. Branches locked by a running rebase refuse changes until it finishes.

### Removed (App)
- The `conflictPropose` and `conflictApply` RPC methods and the `ConflictModal` screen. `RebaseRun` and `AbortModal` replace them.

## [0.19.0] - 2026-11-04

### Added (App)
- Analytics has a tab named after the connected ticket trackers, next to Commits. For Jira it charts the running sprint and the ones before it: burndown against the ideal line, velocity and bugs fixed, estimated hours left over on tickets not completed, and completion per person and sprint. Every chart opens as a table and exports its rows as CSV.
- Analytics can be filtered by person. Pick one or more people to count only their commits, merges, releases and tickets. Each person's emails are grouped under one name, so commits made under a second address count too. The day view, sprint charts and weekly view follow the same pick.
- When a coding CLI stops at a usage limit, the session waits until the limit resets, then continues with its queued messages. Stop cancels the wait, and Continue runs it now.
- The tab also shows tickets done per week and per person, for Jira, Trello and Asana.
- Sprint tickets show how long they took from the start of work to done, from their Jira history, and where that time went, waiting or blocked time apart. Tickets open longer than 85% of the finished ones took are flagged. Cancelled tickets ("Annulé", "Won't Do") stay out of the figures.
- Each sprint ticket lists its commits and branches in every project linked to its Jira connection, with links to the workspace and to that day on the Commits tab. Ticket keys in a day's commits open the ticket on the tickets tab.
- Ask AI on that tab answers questions about the sprints or weeks on screen.

### Changed (App)
- Ticket statuses named in French (« En révision », « Prêt à fusionner », « Terminé », « En cours ») land in the right columns.

## [0.18.1] - 2026-11-04

### Added (App)
- Release notes have a Template base language. AI writes in each language the template asks for, so a template that asks for French and English gets both.
- Release note prompts include the pull requests, the net changed files and the diff.

## [0.18.0] - 2026-11-03

### Added (App)
- Connect GitLab, Bitbucket Cloud and Gitea under Git providers. Their pull requests, reviews, conversations, protected branches and repository lists for cloning work as with GitHub, and releases publish to GitLab and Gitea.
- Sign in to GitLab with a code, on gitlab.com or on a self-managed server with an OAuth app registered there. Bitbucket and Gitea sign in through the browser. A personal access token or API token works on all three.
- Clone a Git repository from the welcome screen. With GitHub linked, the dialog lists your repositories, last pushed first, and clones over HTTPS or SSH.
- The log lists the files each turn changed, with added and removed line counts. Click a file to open its diff for that turn.
- Messages in the log have timestamps and a copy button, long ones collapse, and finished turns fold into one row. Queued messages can be edited, removed or sent immediately, and a failed run can be retried.
- Sign in to Trello and Asana with OAuth instead of pasting a token. Pick the boards or projects per connection.
- When Git cannot sign in to an HTTPS host, you are asked for a username and a token. They are saved in the OS keychain per host, and the failed action runs again. For github.com, the connected GitHub token is used when no saved login exists.
- Find provider CLIs that are not on PATH, including those installed through nvm or shell profiles. Gemini uses the Antigravity CLI (agy) and falls back to gemini.

### Changed (App)
- Agent setup replaces the AI step of the first-run setup, right after the theme, and is the only step that can't be skipped. Continue waits until a coding agent CLI (Claude Code, Codex, Antigravity, GitHub Copilot or Ollama) answers a test. Each agent has an Install button that opens its download page.
- A profile without a tested agent opens on Agent setup at launch, even when its first-run setup is long done.
- Fetch, pull, push and ls-remote retry over HTTPS when ssh fails. If HTTPS also fails, the ssh error is shown.
- Focusing the window rechecks CLI status, so an install or sign-in in another window is picked up.
- Trello cards are keyed by their short link, and saved links move to the new keys.

### Fixed (App)
- Git sign-in helpers send saved logins only to the hosts a call reaches, so hooks no longer see every saved login.
- Renaming a branch on GitLab, Bitbucket or Gitea now refuses when an open or draft pull request uses it, as GitHub renames already did.
- Commits from the first minutes of a day are no longer dropped from the commit history.

## [0.17.4] - 2026-11-03

### Added (App)
- Watch each checkout's files and refresh on save, replacing the 4-second poll of uncommitted files. Changes to git-ignored paths do not trigger a refresh.

### Changed (App)
- Fetch origin only when its branch or tag tips moved. The app checks with `ls-remote` every 5 seconds while the window is visible, retries failed checks once a minute, and no longer fetches every five minutes.
- Ask origin at most every 4 seconds per project, however many windows are open. A check that starts while another runs waits for it.
- Read all refs in one git call, since each git process costs about 40 ms on Windows.
- Read-only git calls set `GIT_OPTIONAL_LOCKS=0` so they do not rewrite the index.

### Fixed (App)
- Discard stash-apply conflicts back to HEAD.
- Find the desktop app's CLI in Store (MSIX) and Mac installs, including the nested `<version>/<hash>/` and `.app` bundle layouts.
- Quote the program path in the macOS Terminal sign-in script, so paths with spaces work.
- Show a sign-in hint when the CLI reports `/login`.
- Keep the hidden console window on Windows when lowering the priority of agent processes.
- Join worktree paths with `/` so they match the `C:/...` paths git returns on Windows.
- Run `taskkill` on Windows without the AppImage environment.

## [0.17.3] - 2026-11-02

### Added (App)
- GitHub sign-in now explains organization OAuth restrictions and links to the page where you can grant organization access.
- New profiles prefill the Git name and email from your git config.

### Changed (App)
- Dialogs open faster. Modal windows no longer draw a blurred shadow, and animations pause while a dialog is open.
- Text fields show a static focus ring instead of an animated glow, which uses less CPU.
- Squash merges are detected with one `rev-list` call, so branch views load faster.
- AI commit, branch, PR and release messages start faster because they no longer open a full Claude Code session in the repository.

### Fixed (App)
- The app stays responsive while agents build or test in their worktrees. Agents and every command they start now run below the app's CPU priority, so a build on every core no longer slows the app's own drawing about 4 times.
- On Windows, the app no longer fails to open with "MSVCP140.dll is missing" on PCs without the Visual C++ Redistributable. The installer now puts the Visual C++ runtime files next to Gitnetix.exe.
- On Windows, the app finds the Claude CLI, including Desktop installs.
- On Windows, child processes no longer flash a console window.

## [0.17.2] - 2026-11-02

### Added (App)
- A branch stopped in the middle of a rebase, merge, cherry-pick or revert can be aborted from the banner above its files, its "⋯" menu, or its worktree's menu in Worktrees & agents. After a confirmation, the branch goes back to where it was before the operation started.
- Global skills, a new list at the top of Templates: each one that is on goes in front of every other template (commits, branch names, PRs and review replies, release notes, changelogs, agents), conflict resolution and voice dictation aside. The shipped Unslop skill is on by default and keeps the writing free of the words and patterns that give machine-written text away. Each global skill has its own on/off switch and can apply to all projects or one.
- Clicking a draft attachment opens a preview before sending: images at full size, text up to the first MiB, or a "No preview" notice. Arrow keys and buttons step through the drafts, and Remove drops the file shown.
- The branch list marks a stopped merge, cherry-pick or revert too: "conflict" while conflicts are left, else "mid-merge", "mid-rebase"…

### Changed (App)
- An agent's questions show as its chat bubbles under "Your turn!", one bubble per question with its title and answer buttons, and the agent's mark beside them. Question titles are bigger and in the accent color, and show for a single question too.
- One question can take several answers: picking an option no longer drops the other one picked for that question.
- New worktrees get `graphify-out/`, `.claude/settings.local.json`, `.env`, `.env.local`, `.env.example` and `.env.example.local` copied from the main checkout by default, in new and existing profiles. Remove any of them in Settings > Worktrees and it stays removed.
- A failed tool call in an agent's chat shows its exit code next to the error.
- The agent template suggests sharing an example image.

### Fixed (App)
- Copying from selected diff rows copies only the code, without line numbers or markers.

## [0.17.1] - 2026-11-02

### Added (App)
- Welcome screen shows each project's own icon (favicon, app icon, PWA icon or logo) instead of initials when one exists.
- Projects saved in other profiles are offered on a new profile's empty project list, and under "From your other profiles" once it has projects, so they can be added back in one click.
- Fresh profiles open on the setup, which skips the profile step and names the profile in its heading.

### Changed (App)
- Endless animations now run on one shared 12 fps tick, so typing no longer lags on fast screens.
- The Gravatar setting for commit authors now lives in the profile dialog, so each profile keeps its own choice.
- The remove X on the Welcome screen fills its slot and turns red on hover.
- AI provider cards in the setup have equal width.
- A copied profile keeps its source's settings and skips the setup, even if the source was mid-setup.

### Fixed (App)
- The default profile avatar body is now drawn as a closed shape.

### Removed (App)
- The Avatars settings page and its menu row.

## [0.17.0] - 2026-11-01

### Added (App)
- Settings > Shortcuts page lists every keyboard shortcut and lets you edit each one. Changes save per computer, and a shortcut stays empty until you change it.

## [0.16.0] - 2026-11-01

### Added (App)
- First-run setup for new profiles: theme, profile, AI CLI, Git host, Jira, then commit identity, dictation shortcut and phone pairing. Each step can be skipped and resumes where you left off after a restart.

### Changed (App)
- A profile now has one Git identity that applies to every project, replacing per-project Git profiles. Leave it empty to keep the Git default.

## [0.15.0] - 2026-11-01

### Added (App)
- User profiles: each keeps its own projects, connections, tokens, AI setup and settings, with a name, emoji, photo or Gravatar avatar and a color
- Ctrl+F (Cmd+F) find in the diff view and the branch tree, marking every match and stepping with the arrows
- Merge worktree branches that have uncommitted changes
- Copy listed ignored files into new worktrees, from a global list plus a per-project list set in the menu
- Running agents show in the top bar with a glow and a count in the tooltip

### Changed (App)
- Settings, AI setup and templates open inside the menu panel instead of separate screens, and the menu now includes project settings
- Author filter moved into the branch tree header, with a search button beside it
- The terminal find bar uses the shared find bar

## [0.14.1] - 2026-10-31

### Fixed (App)
- Typing in text boxes no longer lags, "What should the agent do?" most: the focus ring's glow moves 12 times a second instead of repainting the box and its text on every frame.
- The web app's home-screen icon is back. Since the companion moved to HTTPS, the phone could not fetch the icon past the self-signed certificate, so the icon now comes inside the page.

## [0.14.0] - 2026-10-31

### Added (App)
- Worktrees & agents opens as its own tab: a square button beside the menu, with its own view slot in the nav. Opening it no longer disturbs the open project's page, dialogs or scroll.
- Running agent rows in worktrees glow on the dot and status label.
- The branch tree's worktree link glows while an agent works.
- Worktree rows are boxed and groups show a count badge.
- Input, select and textarea focus rings glow with a slow ring-flow animation, with a reduced-motion guard and a per-animation off switch.

### Changed (App)
- Commit messages are written ahead when a worktree session ends, so a commit made afterwards takes the message at once.
- Selected tree rows get an accent-tinted border.
- Hovered tree rows are tinted with the accent color instead of the warning color.
- Half-screen media queries now depend on pointer type.
- Branch base label in worktree rows is offset.

### Fixed (App)
- Big untracked files no longer stall the workspace: line counts use an 8 MiB budget per listing.
- Row margin is reset in the non-compact agent picker.

## [0.13.2] - 2026-10-30

### Added (App)
- A Shipped cleanup button deletes shipped release branches locally and on origin, keeping their tags. Only the branches filed under them are rebuilt.
- On narrow screens, a left-to-right swipe in Pull requests, Submodules, Tickets and Worktrees steps back from the detail pane to the list.
- On touch screens, every text box in view shows a dictation mic. A tap explains why dictation is unavailable.

### Changed (App)
- A branch's worktree tag shows its agent's status (working, waiting or done) in place of "worktree", with the icon in the status color. A worktree with no agent working or waiting still reads "worktree".
- In the agent message box, the microphone button shows at all times, not only while typing, at the far right. The attach button moved next to it, at its size: left of it on one line, above it from two lines. The text keeps the full width on the left, and no longer rewraps when the box gets focus.
- A branch's worktree details fit on one row, and the kind chip moved.

### Fixed (App)
- A dev build no longer overwrites the installed app's config. Config saved by another instance on the same folder is picked up.
- The dictation mic button stays below the top corner of the text field.

## [0.13.1] - 2026-10-30

### Added (App)
- The new branch dialog can be minimized to a chip in the corner of the window.
- Terminal menu rows have a close icon.

### Changed (App)
- Dictation now runs on the Parakeet Ultra model, which detects the language itself, so the per-language models and vocabulary setup are gone.
- Endless animations (activity pulses, branch shine and path, WIP badge, push nudge, spinners) pause after 30 seconds without mouse, wheel or keyboard input, or while the window is hidden, and pick up again at the next input. Dictation keeps moving.
- On Linux, WebKitGTK's DMA-BUF renderer is no longer turned off. If Gitnetix closes at start with "Error 71 (Protocol error) dispatching to Wayland display" (seen with some NVIDIA drivers), start it with `WEBKIT_DISABLE_DMABUF_RENDERER=1`.
- Commit and stash list panes have a full-height square back button on the left edge, and the diff pane's close button mirrors it on the right edge.
- Long context menus split into two columns.
- The microphone button in text fields is a small square, and its shortcut moved to the tooltip.
- Narrow diffs size their line-number columns from the highest line number.

### Fixed (App)
- Typing in the agent message box stays fast with long agent logs and long messages: a key no longer redraws the whole log.
- An agent's new output redraws only its own log, not the other agents' logs, the branch tree and the top bar.
- Words after a hyphen in an agent's question are no longer taken as pick words.
- Switching to the current branch in the new branch dialog turns the agent off.
- The worktree list, refreshed every 10 seconds, no longer carries every agent's full log.
- In a narrow window, the agent message box's placeholder stays on one line, cut with "…": it no longer grows the empty box to two or three lines, or shows half a line after the window shrinks.

## [0.13.0] - 2026-10-29

### Added (App)
- A branch's commit list loads older commits as you scroll near its end, back to the first commit; a filtered list loads them with a "Load older commits" button.
- Several terminals per checkout: the button beside the Shell tab lists them, opens a new one and closes the one shown.
- Agent prompt drafts and the new session dialog are kept across page changes and restarts, and the dialog can be minimized to a chip.
- On desktop, pasting images and files from the clipboard into the agent message box works, with a preview of local image paths.

### Changed (App)
- The app and website start on the tokyo-night-storm theme until you pick one, in both light and dark computer modes; "system" no longer follows the computer's color scheme.
- Branch tree polish: icons sit level with branch names, every row keeps one height, the filter, group labels and branch names share one column, row actions have larger icons, and the stash count in the Branches header matches Fetch and Release.
- The new branch dialog remembers your worktree and agent choices per project for the next new branch.
- Author avatars fade into a soft glow tinted with the author's color.

### Removed (App)
- The commit graph preview beside the branch tree, with its action previews.

### Fixed (App)
- Agent sessions saved by another instance on the same folder are merged instead of being lost.
- The context menu stays open while logs and terminals scroll.
- Keyboard focus on a branch row rings the whole row, and the ring is no longer cut off on its action buttons.
- The chat input row keeps its size when the text wraps to three lines.

## [0.12.0] - 2026-10-28

### Added (App)
- Commit graph preview beside the branch tree: it shows the selected branches down to where they meet, with local and origin tips, tags and HEAD.
- Previewed and hovered rows are peeked in the graph.
- Chat images open in a gallery that steps through the message's images with arrows and ←/→. On desktop, Copy puts the file on the clipboard and Download saves a copy to Downloads.

### Changed (App)
- Tokyo Night is the default theme, in the app and on the website: Storm when the computer is in dark mode, Day in light mode. Installs left on System switch to it. Gitnetix Dark and Light are still in the theme list, and the light / dark toggle on a theme without the other mode now goes to Tokyo Night.
- The logo is drawn in the theme's colors, in the app, in the website's header and footer, and in its favicon. The app icon, the home-screen icons and the website's fallback icons use the new logo in Tokyo Night Storm.
- The worktree start modal preselects the checked-out branch.

### Fixed (App)
- The merge action on pull requests shows at once, and the list refetches after an Azure merge completes.
- The graph no longer drifts when zoomed in WebKit, and the branch list keeps a minimum width.

## [0.11.2] - 2026-10-28

### Added (App)
- Pulling a branch when uncommitted changes are in the way now asks what to do with them: keep them on top of the pulled branch, or stash them and pull a clean branch. Before, the pull failed with git's error.
- The reset dialog now lists unpushed local commits that a hard reset would lose.
- Worktree rows have an eye button that opens the branch in the workspace.
- State badges in the branch tree (AI working, worktree, waiting, done) now open the matching row in Worktrees & agents.
- The pull request list has a search box and a sync button.

### Changed (App)
- Desktop zoom defaults to 1.5.

### Fixed (App)
- Staging, unstaging and discarding tens of thousands of files no longer hits the OS argument limit and runs faster.
- Resetting forward onto origin's unpulled commits now works.
- Pulling a branch with uncommitted changes no longer fails when git's `pull.rebase` setting is on and the changes don't touch the files the pull brings in.

## [0.11.1] - 2026-10-28

### Added (App)
- Switching branch when uncommitted changes are in the way now asks what to do with them: bring them along to the other branch, or stash them and switch to a clean branch. Before, the switch failed with git's error.
- Worktrees have a Change target branch action.
- The worktrees list can be filtered by project.
- Long context menus and pickers (merge, fix version, branch, author filter) have a search field to narrow the choices.

### Changed (App)
- Merging, deleting a branch or a worktree, continuing on a branch and clearing a session close their dialog at once and run in the background. What they remove leaves the lists right away, and comes back if the action fails.
- A toast with a spinner shows a background action until it is done, then how it went. A failure stays on screen until clicked.

### Fixed (App)
- AI conflict resolution now sees the whole file instead of a few lines around each conflict, so a resolution can rename or import things outside the markers. Edits that don't apply are retried, resolutions that leave conflict markers behind are rejected, and CRLF line endings are kept.
- Gitnetix no longer stalls on huge diffs or on a project with an unignored `node_modules` full of untracked files.
- Settings › Companion & MCP no longer shows a pairing QR code phones can't reach. Until Gitnetix restarts after the companion settings change, it says so and offers a Restart button.

## [0.11.0] - 2026-10-27

### Added (App)
- Stage or unstage part of a file from its WIP diff: select lines in the line numbers (pointing at a changed line shows its checkbox; click, drag or shift-click), or take a whole hunk from its header. A file can then be both staged and unstaged.
- Discard selected unstaged lines or a whole unstaged hunk from the diff, after a confirmation.
- Rebase a branch onto any other branch from the branch menu with "Rebase onto…". The branch's target stays as it was.

### Changed (App)
- The Worktrees screen shows the last known list while the fresh one loads.

### Fixed (App)
- A merge, rebase merge or pull that went through no longer shows an error when its temporary checkout can't be deleted. The leftover folder is noted in Menu › Logs instead.
- Text boxes no longer show a horizontal scrollbar on wrapped text.
- The dictation mic button now sits at the edge of its box and fits short boxes.

## [0.10.0] - 2026-10-27

### Added (App)
- Voice dictation in any text box with a shortcut (or the mic on phones), transcribed locally with Whisper and a downloaded-once model checked against its SHA-256.
- Dictation splits speech by language, transcribes each stretch in its own language, and saves the main one as the spoken language. A new "Spoken" generation language option follows it.
- Dictation uses voice activity detection, the project's names, branch and changed files as vocabulary, and an optional rewrite into clear text. The rewrite can be turned off in settings.
- Dedicated French dictation model, downloaded on first French use.
- Dictation settings pane for the shortcut, the allowed dictation languages and the microphone permission.
- Phone microphone dictation through the companion API, which now answers HTTPS on its existing port.
- Mine / Others / All author filter under the Open and Closed pull request tabs, remembered between visits.
- "Create tag…" in the commit context menu to tag any commit.
- Branch menu action to merge the Unreleased changelog section into the latest version.
- Syntax colors in diffs, loaded per language without blocking the UI.
- Colour swatch before hex values in diff lines.
- Code view for SVG diffs.
- `a11y` branch kind (alias `accessibility`).
- Ctrl/Cmd +, - and 0 shortcuts to zoom the desktop app.

### Changed (App)
- Branch views refresh faster and show their progress, reusing saved views for branches that did not move.
- Destructive actions ask for confirmation before running.
- Dictation runs on the Metal GPU on Apple Silicon.
- Desktop dictation records with the native microphone, so it works on Linux installs without webview audio codecs.
- Dictation can be cancelled from the footer or the field mic, including while text is being written out.
- The field mic shows its shortcut beside the icon on desktop.
- Dictation vocabulary and rewrite name the user's other projects.
- Text-only AI completions start faster.
- Changelog templates list highlights first, and old defaults are migrated.
- The New Item type picker puts Release where Build was; a typed `build/` prefix still works.
- Desktop zoom defaults to 1.3.
- Modal footer buttons split the row equally.
- "New PR from" button sits at the bottom of the pull request list, like "New agent session".
- "Generate notes" and "Triage" buttons sit at the bottom of their panels, like "New agent session".
- Submodules "Update all" button sits at the bottom of the submodule list, like "New agent session".
- Submodules top bar fits on one row: the filter with small fetch and add buttons, all hidden until a submodule exists.

### Fixed (App)
- SVG diffs stay sharp.
- Closing the selected worktree returns to the worktree list.
- Close options show for worktree runs with nothing to merge.
- Agent input no longer overlaps on mobile in hidden panes.
- Terminal input no longer shows a horizontal scrollbar.

### Removed (App)
- Cancel, Close, Later and Not now buttons from modal footers.

## [0.9.3] - 2026-10-26

### Added (App)
- Open the pairing QR scanner from the More menu on mobile.

## [0.9.2] - 2026-10-26

### Added (App)
- Message an agent while it works: your messages wait in a queue and go out together when its run ends. If it had asked you questions, it asks them again after answering, unless you told it not to ask questions. Stopping the agent puts the queued messages back in the prompt box.
- Scan QR code button on the pairing screen on iOS and Android: it opens the camera and pairs with the desktop from the scanned link.
- Pair from a photo of the QR code when the camera is unavailable.
- The app can be installed to a home screen with its own icon and name.
- Settings › Terminal sets the tab a branch's terminal opens on until one is picked there: Agent (the default) or Shell. Branches with an agent session open on Agent.
- Attach files and pick the agent in the new item modal.

### Fixed (App)
- The Agent or Shell tab picked in a terminal is remembered per branch instead of for every branch and worktree. Worktrees open on Agent every time you come back to them.
- Localhost links open on the desktop host when you use the app remotely.

## [0.9.1] - 2026-10-26

### Added (App)
- Ship dialog can update and date the changelog as the release ships, when AI is on for releases and the project has a `CHANGELOG.md`. A Settings toggle controls the default.
- Pulling a diverged branch now offers to rebase or merge.
- Delete tag action in the commit menu.
- Images sent to an agent, and images it shows, preview on hover or focus in the agent log.
- Click a sent image to open it full size.

### Changed (App)
- Main tabs in the top bar are reordered.

### Fixed (App)
- Shipping a release is refused only when uncommitted changes touch release files.

## [0.9.0] - 2026-10-26

### Added (App)
- Project commands menu in the terminal for Cargo, Go, Make, just, Docker, Compose, Gradle, Maven, .NET, CMake, Python, Ruby, Godot, LÖVE, Odin and shell scripts, plus package.json scripts. Commands whose program is not installed are hidden.
- Rebase a worktree onto its base and resolve conflicts from the worktree actions.
- Rename branches and open releases, locally and on origin when asked.
- Claude runs cut off by quit are resumed on next start.
- Phone notification when an agent is waiting or failed.
- Hide and show command sections per project. Hidden sections fold into a small pill.
- Right-click actions menu and an actions button on worktree rows.
- Worktree rows show how many commits they are behind base.
- Copy workspace name action for worktrees.
- Setting to expand the terminal by default in worktrees.
- AI answers fit in conflict resolution, and modify/delete conflicts can be resolved.
- Finished worktree agent runs show as done instead of waiting.
- First task is pinned to the top of the agent log.
- Analytics: click a day bar to see its commits by person and type, and a release bar to see its features, fixes and merged branches.
- Pairing QR code in the settings menu panel.
- Appearance settings open from the theme row in the menu.

### Added (Website)
- Theme picker on the website header and home page.

### Changed (App)
- Worktree detail layout is wider, up to 1400px.
- Page header is hidden on wide layouts in tickets, pull requests and other tabbed pages; the back button shows only on narrow layouts.
- The dev app restarts on Rust changes only when idle.

### Fixed (App)
- Terminal always shows at least one command section, and the folded pill is tidier.
- Opening a worktree focuses the agent tab.
- Rename is refused mid-rebase, and a failed CHANGELOG.md commit after a rename is reported instead of failing the rename.
- Upstream tracking is correct after a local branch rename.
- Deleted or pruned worktrees no longer break the rebase check.
- Merging with branch delete no longer fails with "Directory not empty" when a build is still writing in the worktree.
- Authors sharing an email or name are merged into one person.
- Child processes started from the AppImage no longer fail on bundled library variables.
- Pinch zoom and double-tap zoom are blocked on mobile.
- Day range bar in analytics lines up with the page content width.

## [0.8.0] - 2026-10-25

### Added (App)
- Selectable color themes beyond light and dark, with an Appearance pane in Settings showing swatches.
- Commit or discard uncommitted work before continuing on a branch.
- Attach files to a new agent session by button, paste or drop.
- New worktrees clone their submodules at the branch's pinned commits.

### Changed (App)
- The header toggle switches to the same theme's other mode when one exists, and the menu theme picker lists every theme.
- Removing a worktree is refused when a submodule holds commits that are not on any remote, unless forced.
- Codex and Copilot now receive the picked model and reasoning effort, and Gemini receives the model.

### Fixed (App)
- Lettered question lists in agent replies are detected as answer groups when any list in the reply is a question.

## [0.7.1] - 2026-10-25

### Changed (Website)
- Website now served from the gitnetix.app custom domain.

## [0.7.0] - 2026-10-25

### Added (App)
- Files and images can be attached to agent messages and new agent starts, up to 25 MB each.
- Mobile: a More menu in the tab bar opens the pages that do not fit as tabs.
- Agent sessions take an optional ticket, linked to the branch before the agent starts.
- Ctrl+Enter (⌘+Enter on macOS) in the commit summary or description commits.
- Settings › Animations has three more switches: Page fade, List entrances and Dialog pop.
- Notifications can be clicked away, and show a check or a cross on success and errors.
- Each project stores defaults for the finish, new branch, new agent, ship, delete origin and cleanup origin dialogs.

### Added (Website)
- The website has a Compare page with Gitnetix, GitKraken, Fork and Sourcetree side by side.

### Changed (App)
- A refreshed look across the app: softer corners, layered shadows on menus and dialogs, an accent halo on focused fields, thin scrollbars, and buttons that ease into their hover and give a little when pressed.
- Smoother motion: pages fade up when opened and the page tabs' underline slides to the open page; dialogs, context menus, notifications and the agent panel animate in; new branches, files, commits and agent replies fade in as they appear; analytics bars grow from the axis.
- Panes with nothing selected yet (pull request, ticket, worktree, submodule, release notes) show an icon, a title and what to do next.
- The welcome and pairing screens were redrawn: the logo, a drop zone that lights up while folders are dragged over it, and numbered pairing steps.
- Light theme: branch tree group headers are much lighter and the checked-out branch gets a warm amber tint; segmented controls show a white selected chip.
- Mobile: the open tab's icon sits in an accent pill, and the page bar scrolls to keep the open page's tab in view.
- Disconnect from this desktop is a quieter red text button instead of a solid one.
- The branch tree filter is a full-width bar with an author segment.
- Pull request load errors show the empty-state view.
- The worktrees list is grouped by project, with a new-session button on each header and status and base branch shown under each branch name.
- Planning a branch into a release also plans its ticket into that release.
- Suggestions picked in the agent prompt box queue there instead of sending on their own.
- The agent question Send button sits below all questions.
- Task routing pickers wrap below their label when the pane is narrow.
- The default finish action in the finish dialog is now merge, not continue.
- The terminal's open bar highlights on hover toward the collapse button.

### Changed (Website)
- The website's release page lists each release's changes inline and has a "See all release notes" link.
- The website's home page comparison shows the app's branch pane.
- Release version chips on the website use the accent color.

### Fixed (App)
- The worktree list no longer says "None currently running" for a project that simply has no worktree yet.
- A double line no longer shows under the page tabs.
- Branch path dots stay lined up across elbows in the branch tree.
- Icon buttons stay square at touch height on mobile.
- Scrollbars no longer show through dialogs.
- The terminal no longer uses the WebGL renderer on Linux, where it failed to draw.
- The terminal starts the login shell from the system account instead of an inherited SHELL.

## [0.6.2] - 2026-10-24

### Fixed (App)
- A release is now forgotten once its branch is gone everywhere, so it no longer lingers in the app.

## [0.6.1] - 2026-10-23

### Added (App)
- Azure: PR checks now show a "waiting" status for policies not yet running, and the PR screen shows "Checks waiting".

### Changed (App)
- Azure: only build policies with a current pipeline run count as running; other unmet policies report as waiting.
- Azure: PR statuses come from the latest iteration, as on Azure's PR page, and the newest status per name wins.
- Azure: pending code coverage statuses are hidden, since the pipeline's own policy carries the result.
- The PR screen blocks merge while any check is waiting, as it does for running checks.

### Fixed (App)
- Azure: the merge strategy policy no longer appears in PR checks.

## [0.6.0] - 2026-10-23

### Added (App)
- Agents started on a branch linked to a Jira, Trello or Asana ticket get the ticket's title, description and acceptance criteria in their first prompt, with a copy in the checkout's git dir to read again later. Agent templates can place it with `{ticket}`.
- Replies with several questions show as one group of buttons per question, lettered when the reply letters them, with a single Send.
- Merge, rebase, cherry-pick, revert and stash apply now resolve conflicts automatically and carry on. If a file cannot be resolved, the operation is aborted, the checkout is left unchanged, and the error gives the reason. Turn it off in the Menu.
- Logs page under Menu: the last 2000 operations and errors, with copy and clear actions. The conflict toast and merge dialog link to it.
- `tickets.get` API method (and `tickets_get` MCP tool): one ticket with its full description, by key or by branch.
- Switching branch while the main checkout is stopped mid-rebase, merge, cherry-pick or revert asks to abort that operation first. `workspace.switch` accepts `abort` to do it before the checkout.
- Merging a branch with uncommitted changes asks for confirmation first.
- Offer grouped answer buttons for agent questions, one group per question with a single Send
- Resolve merge, rebase, cherry-pick, revert and stash conflicts automatically and carry on, with a Menu toggle to turn it off
- Add an in-app Logs page under Menu to view, copy and clear recent operations and errors
- Include the linked Jira, Trello or Asana ticket in the agent prompt when a branch has one
- Add `tickets.get` RPC method and `tickets_get` MCP tool to fetch one ticket by key or branch
- Ask before merging a branch with uncommitted changes
- Offer to abort a stuck rebase, merge, cherry-pick or revert before switching branch

### Added (Website)
- The website install script falls back to a user-level install when permission is denied.
- Add user-level install fallback on the website when permission is denied

### Changed (App)
- Commits are refused while staged changes still contain conflict markers, and the affected files are listed.
- Conflict resolution sends only the conflicted excerpts instead of the whole file, so big files resolve faster.
- Send only the conflicted excerpt to AI conflict resolution so big files resolve faster
- Roll the branch back to its old tip when a squash merge fails

### Changed (Website)
- Mirror the app workspace layout in the website hero demo

### Fixed (App)
- Squash rolls the branch back to its old tip when the merge that follows fails.
- Block commits that still contain conflict markers and list the affected files
- Preserve CRLF line endings and keep the stash after AI conflict resolution

## [0.5.2] - 2026-10-23

### Added (Website)
- Interactive hero demo on the website: pick branches, open file diffs, send prompts and commit in a playable copy of the Workspace screen
- Animated path to the checked-out branch in the website hero demo

## [0.5.1] - 2026-10-23

### Added (Website)
- Dedicated remote section with the phone mockup.
- Worktree mockup now mirrors the agent pane.

### Changed (App)
- Author is credited as Guillaume Huard Hughes, linking to the A Dev Journey home page, in the README and website footers.
- README intro rewritten, with a new tagline and a link to the project website.

### Fixed (Website)
- Comparison panel now uses border-box sizing.
- Spine gradient fades in from the top edge.
- CI builds now show the release tag as the latest version.

## [0.5.0] - 2026-10-23

### Added (Website)
- Website built with Astro, deployed to GitHub Pages, with one release notes page per version.

## [0.4.0] - 2026-10-22

### Added (App)
- Pull request list, detail, create, edit, merge, close, review, comment, reply, resolve and react now work on Azure DevOps, with a personal access token as an alternative to Entra sign-in.
- Each checkout gets a shell terminal beside the agent, with an Agent/Shell tab switch on the workspace and worktree screens.
- Origin is fetched and pruned when a project opens and every five minutes, so branches deleted on PR merge disappear without a manual refresh.
- Jira, Trello and Asana connections can be added several times, each limited to chosen projects. Jira also signs in with Atlassian (OAuth).
- Closing a worktree can merge it into a branch you choose.
- Escape closes the open diff in the workspace.
- Resizable panels on the AI setup, pull request, release notes, settings, submodules, templates, tickets and worktrees screens.
- Tickets gain mine and sprint filters and a place label. Filters are remembered.
- Ticket status can be changed from the detail pane, and Jira fix versions can be edited there.
- Jira tickets show rich descriptions, priority, time tracking and parent.
- Release is guessed from Jira fix versions, and branches are matched to tickets by key, including in other linked projects.
- The terminal can be maximized and restored in the workspace and worktree detail card.
- The agent input has a Stop button while the agent works, and Up and Down recall earlier messages.
- Suggestion choices in the agent log allow multiple selections.
- The worktrees screen has a narrow layout, and the window can be made narrower.
- Publishing a branch now returns checkout to its parent branch.

### Changed (App)
- Workspace diffs open in the left pane above the terminal, and the branches pane is a resizable panel.
- Danger buttons are now solid red.
- Deleting a worktree branch asks for confirmation first, and merging one also removes its worktree.
- Pull request and tag actions are hidden for worktree branches.

### Removed (App)
- Removed the hide-branches toggle from the workspace; the branches pane is always shown.
- Removed status counts from worktrees and moved the session button down.

### Fixed (App)
- Commits can run per branch across worktrees.
- Deleting a remote branch that origin already dropped no longer fails with "stale info".
- The terminal session label now sits after the agent picker.
- The diff pane no longer bounces when scrolled past its end.
- The context menu flips above its button instead of running off screen.
- Choosing an option from the agent input menu no longer submits the prompt form.
- Azure sign-in requests the user_impersonation scope, so consent is granted when needed.
- Deleting a release's tag now reopens the release.
- A shipped release without a tag that is ahead of main is now reopened.
- Deleting a release tag now reopens that release.
- An untagged shipped release that is ahead of main is now reopened.

## [0.3.0] - 2026-10-21

### Added (App)
- Pick the provider, model and effort for each agent session. Agents on a branch always run in that branch's own worktree.
- Search the commit list, with matches highlighted in branch names and commit text.
- Show the contents of unchanged files in the project view.
- Show +/- totals on folder rows in the changed files list.
- Offer a rebase after changing a branch target.
- Right-click a changed file or folder for a menu with copy path, open in file explorer (desktop only) and add to .gitignore. Folder rows and the staged/unstaged lists also gain stage and unstage actions.
- Close agent sessions from a button on each agent tab. Worktree sessions ask whether to delete the worktree, or merge it first and then delete it.
- Filter branches and commits by author.
- Show author avatars on branch and commit rows. Gravatar pictures are optional and off by default, in Settings > Avatars.
- Force push when resetting a branch, and remember the delete-origin choice.
- Show progress while cleaning up branches.
- Add motion preferences in Settings.

### Changed (App)
- Large diffs scroll faster because off-screen rows are skipped.
- The branch commit list always has a commit selected.
- Tune the tree row tints and the commit list separator.
- After a commit or push, only the branches that changed are rebuilt, so the branch tree updates faster. The WIP list and badge update at once.
- Removing a worktree stops its agent.
- Tweak the top bar borders and tab padding, and center the changed files header row.

### Fixed (App)
- Branches named like a tag are listed and resolved as branches, so cleanup no longer fails or hits the wrong ref.
- Closing branch history restores the file view.
- Removing a worktree whose folder was already deleted by hand no longer fails.

## [0.2.0] - 2026-10-20

### Added (App)
- Right-click a changed file or folder in the workspace to copy its path, open it in the file explorer (desktop only), or add it to .gitignore.
- Stage and unstage actions on folder rows and in the staged/unstaged lists.
- Folder rows in the file list now show +/- totals.
- After changing a branch target, the workspace offers to rebase.

### Changed (App)
- The branch commit list in the workspace always has a commit selected.

## [0.1.3] - 2026-10-19

### Changed (App)
- Image diff comparison mode switch moved into the diff header, with the "Before"/"After" meta on the left of the swipe, onion and difference controls

### Fixed (App)
- Release branches that exist only on origin are now imported

## [0.1.2] - 2026-10-19

### Added (App)
- App version now shows in the menu header.
- Analytics can now be filtered by project; no selection means all projects.

### Changed (App)
- Switching projects now returns you to where you left each one: same page, open dialogs and menu, selected branch, and that project's analytics.
- Path dots on branches the path only passes through are now dimmed.
- Dimmed path runs now fade in and out at their ends.
- Tree now shows the checked-out branch or tag as soon as a switch completes.
- Checked-out row in the tree now has a faint yellow tint.
- Analytics now show lead time in hours.
- Analytics now show total commits in place of the AI-share KPI.

### Fixed (App)
- Branch path line now runs past the sibling branches above it.
- Path line now runs through the Shipped separator.
- Path pulse now stays in sync on WebKit.
- Path pulse now keeps its pace as the path length changes.
- Path pulse now carries across layout changes.
- Analytics now count merges into release branches and squashed PRs.
- Commit animations now wait for a merge to end before playing.

## [0.1.1] - 2026-10-19

### Added (App)
- "Move unreleased changelog into x.y.z" release branch action: renames the `Unreleased` section of `CHANGELOG.md` to the release's version, dated today, and commits it on the branch before shipping.
- Release branches can change the branch they were cut from. Trunks can take a parent, and work branches can target any existing branch.
- Branches falling behind are grouped under their parent branch.
- Azure DevOps pull requests are read to place merged branches under the release that shipped them.
- Branches whose ticket key appears in a later pull request squash are shown with a "likely" tag. They are never deleted or cleaned up as merged.
- The push button wiggles when commits are waiting to go to origin.
- The commit link animates when new commits land.
- An empty state is shown when no pull request provider is connected.

### Changed (App)
- Branch views are cached per project, and a quick overview shows first when nothing is cached, so reopening a project is faster.
- The terminal panel is hidden by default.
- Open releases are sorted newest version first.
- Squash merge checks are persisted per commit pair, so they are not repeated.
- Light mode accent colors are tuned.
- Section Clean up buttons are now a brush icon in line with the group row.
- Branch tree rows sit on a raised background, and Shipped has a thin separator above it.

### Fixed (App)
- Branches squashed by pull requests are now detected, including squashes not titled with the branch name.
- Squashed branches are placed under the release that shipped them.
- Releases shipped by a later patch of their line are marked as shipped.
- Older releases whose branch still exists are now listed.
- Ahead/behind counts are batched per base branch, so they load faster.

## [0.1.0] - 2026-10-19

### Added (App)
- Sign in with GitHub through the OAuth device flow in Settings › Git providers, no token to create; personal access tokens still work.
- Sign in with Azure DevOps from Settings › Git providers using a Microsoft device code. The token is renewed automatically before it expires.
- "Update changelog" branch action: AI adds the branch's changes to the `Unreleased` section of `CHANGELOG.md` and commits it on the branch, falling back to the latest tag when the branch has no diff. Shown when the project has a changelog and AI is set up.
- Image and SVG previews in the file diff. A replaced image can be compared side by side, with a swipe slider, as an onion skin or as a pixel difference.
- Submodules page: every submodule of the project with its pinned and checked-out commits, uncommitted files and new commits on its remote. Add, clone, update to the pin or pull the latest, pin the checked-out commit, sync or edit the URL and tracked branch, open its repository page on GitHub, GitLab or Azure DevOps, open one as a project, or remove it. "Update all" clones missing submodules and checks each out at its pin; its menu pulls the latest for all, syncs every URL or checks remotes for updates.
- The app checks for new releases on launch and offers to download, install and restart.
- macOS (universal `.dmg`) and Windows (`-setup.exe`) builds on every release, next to the Linux AppImage.
- Close (abandon) a pull request without merging, after a confirmation, optionally deleting its branch locally and on origin, and reopen a closed one. The "Merged" tab is now "Closed" and also lists your closed PRs.
- Edit your own PR comments, review thread replies and review summaries, with "Improve" to polish the wording with AI.
- "Improve reply" on PR review threads: AI fixes spelling, grammar and wording of a started reply, keeping its meaning, tone and language.
- Shipping a release dates the `Unreleased` section of the project's `CHANGELOG.md` and commits it before tagging.
- Stash management: list stashes per branch or project-wide, view their files and diffs, then pop, apply or drop them.
- Full mode in the file diff to show the whole file around the changes, next to Split and Unified, and a change heatmap beside the diff that doubles as a draggable scrollbar.
- Row actions on stashes and a bulk cleanup to drop several stashes at once.
- "Branches falling behind" group in the branch tree for branches 25 or more commits behind the default branch, with a Clean up action to pick which ones to delete.
- Branch commit list shows origin's commits next to the local branch, with local and origin tips tagged. Unpulled commits can't be reverted or reset until pulled.
- Local-only and origin-only branches get labels in the branch tree.
- 7, 14 and 21 day ranges in analytics, and a richer release tooltip.

### Changed (App)
- Review summaries show as threads labeled Approved, Requested changes or Reviewed, with the text reviewers submit with their vote. Every review thread, comment, review and review request now loads, not just the first 60.
- Branch cleanups run in the background and stay visible in the tree when you change screen or project. Branches are deleted four at a time.
- Branch tree opens only the sections on the checked-out path. Row actions are now icon-only and fill the row height.
- Analytics, Tickets empty state and worktree detail are centered, and the detail column is capped at 1040px.
- The PR list pane has a fixed width.
- Analytics remembers the selected time range and defaults to 14 days.

### Fixed (App)
- Branches merged on origin are detected even when the local base branch lags behind.
- Tab and segment labels no longer widen and shift nearby controls when they turn bold.
- "New PR from …" stays busy while the PR is being created, even after leaving the page and coming back.
- An open release is dropped when its branch is deleted.

## [0.0.6] - 2026-10-18

### Added (App)
- Tags shown on commits, and commit history for the trunk.
- Linux AppImage published on version tags.

## [0.0.5] - 2026-10-18

### Added (App)
- Checkout, branch-from and delete actions for tags.

## [0.0.4] - 2026-10-18

### Added (App)
- Tag branch action, with push to origin.

### Fixed (App)
- Squashed branches are deleted last, locally and on origin.

## [0.0.3] - 2026-10-18

### Added (App)
- Next release version suggested from changes, with branch names generated from it.
- Force push for rebased branches, and retagging of shipped releases.
- Gitnetix logo and app icons.

## [0.0.2] - 2026-10-18

### Added (App)
- Branch tree view with parent tracking, shipped work placed under its release.
- Branch commit list with per-commit diffs, plus revert, cherry-pick and reset.
- Merge into any local branch, with merge options; branch reset; git file watcher.
- Delete remote branches and clean up merged children.
- Stash action and uncommitted file count per branch.
- Resizable panes and collapsible branches panel.

## [0.0.1] - 2026-10-17

### Added (App)
- First release: projects, releases, feature/fix branches, worktrees, ship + tag.
- WIP view with staging, unstaging, discard and collapsible file sections.
- Branch merge and delete, branch type picker with prefix handling.
- Closable, reorderable project tabs.
- Tooltips with truncation hints.
