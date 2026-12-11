# Branch test list

Every branch, commit and worktree behavior Gitnetix must keep, written as plain test cases. Each case says what to do and what should happen, and points to the automated test that checks it, when there is one.

## How this file works

Each case is one row: an ID, what to do, what should happen, a status, and the test that checks it.

- IDs start with the section prefix (`WT`, `BR`, `SA`, `CM`, `TU`, `AI`, `UI`) and a number. A number is never reused or renumbered, even when a case is removed. Other files and test names point to it.
- Automated tests carry the ID in their name. `BR-03` is `br03_rebase_on_parent_from_the_node_button` in `crates/core/tests/branch_regression.rs`. Cases older than this file point to their existing test as `file.rs::test_name`.
- The tests drive the app through the same RPC calls the UI makes (`rpc::call`, see `crates/core/src/rpc.rs` for the list), on throwaway repos with a bare `origin`. They never touch a real project.

| Status | Meaning |
| --- | --- |
| Auto | Checked by a test on every `cargo test` run. |
| Auto, real AI | Checked by an ignored test that calls the machine's real AI. Run on demand, it spends AI usage. |
| Auto, UI script | Checked by `scripts/ui-branch-check.mjs` in a headless browser. Run on demand. |
| Manual | Checked by hand in the app (or with a headless browser). The row says when it was last checked. |
| To automate | Written down, no test yet. |
| Not built | The expected behavior does not exist in the app yet. |
| Fails | A test exists and fails: an open bug, listed under "Findings". |

### Running the tests

From the repo root:

```sh
cargo test -p gitnetix-core --test branch_regression           # the branch suite, about 10 s
cargo test -p gitnetix-core --test branch_regression br03      # one case
cargo test -p gitnetix-core --test two_users                   # two users on one origin, about 25 s
cargo test -p gitnetix-core                                    # every core test, about 2 min
cargo test -p gitnetix-core --test ai_conflict_edges -- --ignored --test-threads=2   # real AI cases, about 2 min
cargo test -p gitnetix-core --test ai_conflict_bench -- --ignored --nocapture       # conflict benchmark, real AI, about 2 min
bun run check:ui-branches                                      # UI cases in a headless browser, about 1 min
```

The real AI cases use the `claude` CLI (installed and signed in). Set `GITNETIX_TEST_AI=codex` (or another provider id) to use another one.

The UI script builds `gitnetix-server`, makes a throwaway repo with one branch per state, and runs the server and Vite on free ports in a temp folder. It never touches your projects and stops only the processes it started. It needs Playwright with Chromium (`bun add -g playwright && bunx playwright install chromium` once). `--out <dir>` saves the screenshots there.

`file_history.rs::history_follows_renames_and_blame_names_each_line` fails about one run in three on an unchanged tree. If it is the only failure, run it again on its own before suspecting a change.

### Adding a case

Add a row at the end of its section with the next free number and the status `To automate`. A short sentence in each column is enough. Steps can be loose; the expected result is what matters.

### Turning a case into a test

These rules keep the suite consistent. Follow them when a case moves from `To automate` to `Auto`.

1. Read the UI code that runs the action (`src/screens/BranchMenu.tsx`, `Workspace.tsx`, `UpdateChildren.tsx`, `NewItem.tsx`, `CommitMenu.tsx`) and note the RPC calls it sends, in order, with their parameters. The test sends the same ones.
2. Add one `#[tokio::test]` to `crates/core/tests/branch_regression.rs`, named `<id>_<what_it_checks>` (`br05_…`), with a doc comment starting with the ID. Use the `env()` helper: a repo on `main` pushed to a bare origin, AI conflict resolution off.
3. Set the repo up with plain `git` (`sh`, `commit_file`), act through `e.call(...)`, and check both git itself (`rev`, `git_out`, `is_ancestor`) and what the map gets (`e.view(branch)`).
4. Cases with two users (TU-*) go in `crates/core/tests/two_users.rs`. Start from `team()`, `shared_branch()` or `stacked()`. The user who acts calls `call(...)`. The other one waits with `sees_branch(...)`, which sends `branches.autoFetch` the way an open window does and fails if the map does not show the change within `SEEN_WITHIN`. End with `same_on_both(branch)` when both maps should agree.
5. Cases about what the map shows (UI-*) go in `scripts/ui-branch-check.mjs`: add a branch in that state to the scenario repo, then a line to `expected` or a `check(...)`. Cases that need a real AI go in `crates/core/tests/ai_conflict_edges.rs`, marked `#[ignore = "uses the machine's real AI"]`. AI picks the wording, so check the facts that must hold (no markers left, both changes kept), never exact text.
6. A suggested action (`SA-*`) is picked in the UI by `primary()` in `src/screens/BranchMenu.tsx`. The test checks the branch view flags that function reads and the call the button sends. When `primary()` changes, update the SA table to match.
7. When a test fails because the app is wrong, keep the test as it is: set the case to `Fails` and add a line under "Findings". Do not loosen the test until it passes.
8. Run the whole suite, then set the row's status to `Auto` and fill in its test name.

## Worktrees (WT)

| ID | Case | Expected | Status | Test |
| --- | --- | --- | --- | --- |
| WT-01 | New branch from main with "where: worktree", commit twice in the worktree, main moves on, rebase it, squash merge with "delete branch". | The main checkout stays on main. The rebase runs inside the worktree. main gets one `squash \| feat/wt` commit holding both files, plus the merge commit. The branch and the worktree folder are gone. | Auto | `branch_regression.rs::wt01_worktree_create_commit_rebase_and_squash_merge` |
| WT-02 | Open an existing branch in a worktree, leave an untracked file there, close the worktree, then force it. | Closing is refused and the file stays. Forced, the folder goes and the branch stays. | Auto | `branch_regression.rs::wt02_open_an_existing_branch_in_a_worktree_and_remove_it` |
| WT-03 | Merge a worktree's branch with "delete branch" while a build still writes in the worktree. | The merge lands and the branch is deleted. | Auto | `worktree_merge.rs::merge_deletes_the_branch_while_a_build_still_writes_in_its_worktree` |
| WT-04 | Squash, rebase, and squash + rebase merges of worktree branches, with delete and push. A branch whose origin has a commit it never had. A worktree with untracked work. | Each branch is deleted locally and on origin, last. The branch with unseen origin commits stays everywhere. The branch with untracked work is merged and pushed but kept. | Auto | `release_flow.rs::squash_and_rebase_merges_delete_the_branch_last` |
| WT-05 | Create a worktree in a project that lists ignored files to copy. | Only the listed ignored files are copied, never through a symlink the branch holds. A listed path that is a symlink in the main checkout arrives as a symlink, on Windows too. | Auto | `worktree_files.rs::new_worktrees_get_the_listed_ignored_files_only`, `worktree_files.rs::files_are_never_copied_through_a_link_the_branch_holds`, `worktree_files.rs::listed_files_that_are_links_in_the_main_checkout_reach_new_worktrees` |
| WT-06 | Remove a worktree whose path points at another folder. | Only the worktree goes. | Auto | `release_flow.rs::removing_a_worktree_never_deletes_another_folder` |
| WT-07 | Create a worktree in a repo with submodules. | The worktree gets the submodules. | Auto | `submodules.rs::worktree_gets_submodules` |
| WT-08 | Click Continue on a branch open in a worktree. | The worktree is removed and the branch is checked out in the main checkout. Refused while the worktree has uncommitted changes. WIP read meanwhile lists nothing: reads wait while git deletes the worktree or rewrites the checkout. | Auto | `branch_regression.rs::wt08_continue_on_a_worktree_branch_checks_it_out_here` |
| WT-09 | Open two worktrees, merge one branch into main and move main on, then remove that worktree. | `worktrees.list` (Worktrees & agents page) and the map's branch views name the same worktrees at the same paths. The merged one keeps its `worktree`. Once removed, it leaves both. | Auto | `branch_regression.rs::wt09_worktrees_page_and_map_list_the_same_worktrees` |
| WT-10 | With another branch and uncommitted changes in the main checkout, start a ticket study (New ticket, Study the code) on two projects, one without origin, then discard it. | Each project gets a detached checkout of origin's default branch (the local one without origin), named `<project>.ticket-<id>`. The main checkout is left as it was. Discarding deletes the session and every checkout. | Auto | `ticket_study.rs::wt10_tickets_from_a_branch_and_from_a_study_of_each_default_branch` (fake AI CLI, own test binary) |
| WT-11 | On main, start an agent (or a worktree) on a release whose branch is only on origin (made in another clone). | The release branch comes down as a local branch tracking origin. The new branch and its worktree start from it. The main checkout stays on main. | Auto | `branch_regression.rs::wt11_agent_on_a_release_only_origin_has` |
| WT-12 | Start an agent on a branch a commit past main. It starts a subagent with isolation "worktree" that edits a file without committing. | Claude Code is started with `worktree.baseRef` "head", EnterWorktree and ExitWorktree denied, the subagent rules in its system prompt, the rule against AI credit passed to its subagents, and its `attribution` lines off. The subagent's worktree (`.claude/worktrees/agent-<task id>` in the main checkout) is listed with the agent's branch as its base, and the map files its branch under the agent's. `/.claude/worktrees` is in `info/exclude`, so no checkout lists it as new files. | Auto | `subagent_worktrees.rs::wt12_a_subagents_own_worktree_hangs_off_the_agents_branch_and_never_reads_as_new_files` (fake Claude CLI, own test binary) |
| WT-13 | Open a branch in a worktree, then delete only its `.git` file outside the app (a folder deleted halfway, as when a locked file on Windows stops the rest). Read the map and the worktree's uncommitted files, then delete the worktree. | The map still shows the worktree and runs no git in it, so nothing like "not a git repository" reaches the Logs. Its uncommitted files read as none. Delete drops git's record and the files left, so the branch can be checked out again. The branch stays. | Auto | `branch_regression.rs::wt13_remove_a_worktree_whose_git_file_is_gone` |
| WT-14 | Delete a worktree while a folder in it can't be deleted (on Windows, a program with a file open there). | Git no longer lists the worktree. The error names the folder left behind and says to delete it by hand; on Windows, to close the program first. | Auto | `git.rs::worktree_remove_names_the_folder_git_could_not_delete` |

## Branches (BR)

| ID | Case | Expected | Status | Test |
| --- | --- | --- | --- | --- |
| BR-01 | New branch from main ("switch"), commit, switch back, delete. Then a second branch, pushed, deleted with "on origin too". | The new branch is checked out with parent main. Deleting the unmerged branch is refused, forced it goes. The pushed, merged branch goes locally and on origin without force. | Auto | `branch_regression.rs::br01_create_switch_and_delete_a_branch` |
| BR-02 | Two new files. Stage one and commit. Then Stage & commit. Push, commit again, push again. | The first commit holds only the staged file. Stage & commit leaves nothing behind. The first push sets the upstream. The next commit shows 1 to push, and the push sends it. | Auto | `branch_regression.rs::br02_stage_commit_and_push_a_new_branch` |
| BR-03 | Pushed branch, main moves on, click the update button on its node line (rebase onto its parent). Push, then force push. | The branch sits on main, still checked out. The result says it needs a force push. The plain push is refused, the force push replaces origin's copy. | Auto | `branch_regression.rs::br03_rebase_on_parent_from_the_node_button` |
| BR-04 | main → feat/a → feat/b → feat/c, each made from its parent with New branch. main moves on. Rebase feat/a, then "Update the branches under it". | feat/b stays under feat/a after feat/a's rebase. Each child is rebased onto its updated parent, parents first. `main..feat/c` is exactly a, b, c, each once. The checked-out branch stays checked out with a clean tree. A child made with a plain `git switch -c` from a work branch has no declared parent: once it has a commit, it sits under that branch, found from history. | Auto | `branch_regression.rs::br04_group_update_rebases_each_child_onto_its_updated_parent` |
| BR-05 | Rebase a branch onto another branch, local or only on origin. Then rebase work branches onto another work branch: one with a commit of its own, one whose only commit that branch already has. | It lands on that branch. Onto a trunk, a release or a commit, its target (parent) does not change. Onto a work branch, it sits under that branch, even when it ends on that branch's tip. | Auto | `rebase_onto.rs::rebases_onto_another_branch_and_keeps_the_target`, `rebase_onto.rs::rebases_onto_a_branch_only_on_origin`, `rebase_onto.rs::rebased_onto_a_work_branch_it_sits_under_it` |
| BR-06 | A rebase stops on a conflict left to the user. Abort it. Run it again, resolve, continue. | While stopped the map shows the branch as checked out, in a rebase onto that branch. Abort puts it back. Continue finishes and keeps a message that starts with `#`. | Auto | `rebase_onto.rs::a_stopped_rebase_stays_on_its_branch_and_aborts`, `continues_a_stopped_rebase_once_resolved`, `continuing_keeps_a_message_that_looks_like_a_comment` |
| BR-07 | Rebase a branch checked out nowhere. Once cleanly, once with conflicts. | It rebases in a throwaway worktree. With conflicts it goes back to where it was. | Auto | `rebase_onto.rs::rebases_a_branch_checked_out_nowhere_in_a_throwaway_worktree`, `a_branch_checked_out_nowhere_goes_back_when_conflicts_are_left` |
| BR-08 | A rebase finishes but the uncommitted changes it set aside conflict when they come back. | The result lists those files. | Auto | `rebase_onto.rs::a_finished_rebase_reports_the_uncommitted_changes_it_could_not_put_back` |
| BR-09 | Switch branches with uncommitted changes the switch would overwrite. | Refused, then works with stash or carry. Carried changes that conflict keep their stash. | Auto | `switch_with_changes.rs` (2 tests) |
| BR-10 | Switch while a rebase or merge is stuck. | With abort, the stuck operation is aborted first and the tree goes back to before it. | Auto | `switch_in_progress.rs` (2 tests) |
| BR-11 | Pull with uncommitted changes, and a pull on a diverged branch. | Refused, then works with stash or carry. Changes the pull does not touch stay. | Auto | `pull_with_changes.rs` (5 tests), `release_flow.rs::diverged_pull_and_merge_past_uncommitted_work` |
| BR-12 | Rename a branch, on origin too. Another clone follows the rename. | The new name exists everywhere. The other clone is offered to follow it. | Auto | `release_flow.rs::rename_on_origin_and_follow_it_elsewhere` |
| BR-13 | Merge a branch into its parent with delete. Also the checked-out branch. | It merges and goes. The checkout switches to the base. | Auto | `release_flow.rs::merge_and_delete_branches`, `merge_and_delete_the_checked_out_branch_switches_to_its_base` |
| BR-14 | Merge by squash, by rebase, then push. A target that moved meanwhile. | Each mode lands. A rebase merge never rewinds a target that moved. | Auto | `release_flow.rs::merge_by_squash_rebase_and_push`, `rebase_merge_never_rewinds_a_target_that_moved_meanwhile` |
| BR-15 | Point a branch at any branch with "Target". | The map files it under that branch. | Auto | `release_flow.rs::a_branch_can_target_any_branch`, `release_flow.rs::branch_tree_parents_remote_and_sync` |
| BR-16 | Clean up merged branches. | All are deleted on origin in one push. What the cleanup refuses stays. | Auto | `release_flow.rs::cleanup_deletes_on_origin_in_one_push_and_keeps_what_it_refuses` |
| BR-17 | Delete a branch whose worktree holds work. | origin's copy stays. | Auto | `release_flow.rs::deleting_a_branch_keeps_origin_while_its_worktree_holds_work` |
| BR-18 | Force push when origin has a teammate's commit. | Refused: only the branch's own copy is replaced. | Auto | `release_flow.rs::force_push_only_replaces_the_branchs_own_copy` |
| BR-19 | Commit a file that still has conflict markers. | With AI resolving on, AI resolves the markers, then the commit goes through. Off, or what AI can't resolve: refused. | Auto | `commit_guard.rs::commit_with_conflict_markers_is_refused`, `conflict_resolution.rs::ai_resolves_conflicts_and_the_operation_goes_through` |
| BR-20 | Stage, unstage, discard files and single lines. | Each file and line moves to the side it was sent to. | Auto | `release_flow.rs::stage_unstage_discard`, `line_staging.rs::picked_lines_move_between_sides` |
| BR-21 | Stash a branch's changes, list, apply, drop. | The changes come back where they were. | Auto | `release_flow.rs::stash_flow` |
| BR-22 | main ships to a tagged `prod` by merge commits, so prod is behind main. staging sits level with main, dev further behind than prod. Then prod catches up with main. Merge main with no target. | The map starts from prod (no parent, its latest tag shown) with main under it. staging and dev stay under main. Level with main, prod still goes first (prod, preprod, staging, main/master, the others). Main's actions keep it as the default branch: the merge is refused, nothing goes into prod. | Auto | `branch_regression.rs::br22_least_advanced_trunk_is_the_root` |
| BR-23 | An old branch with no commits of its own and no parent given. main moves on past a tag, then a hotfix is cut from that tag. A second branch made with plain git on the hotfix's tip. | The old branch stays under main, so the "Update the branches under" dialog shown after rebasing the hotfix does not list it. The second branch goes under the hotfix. | Auto | `branch_regression.rs::br23_a_hotfix_does_not_take_in_old_branches` |
| BR-24 | Rename a pushed branch, on origin too, where origin refuses `git push --atomic` (Azure DevOps). | The rename goes through: the new name on origin, the old one gone, the local branch tracking the new name. | Auto | `branch_regression.rs::br24_rename_on_origin_without_atomic_push` |
| BR-25 | Add a folder with files and no repository. Then ask for one there, name the first branch, commit its files. Again with the files left out. | The plain add is refused with `not_repo` and the folder's path, and no repository is made. With `init`, the map gets an unborn trunk. A name with a space or a leading dash is refused and changes nothing. The first branch takes the name, its first commit holds the files minus the ignored ones, and a second first branch is refused. Without the files, the first commit is empty even over a file staged by hand. | Auto | `branch_regression.rs::br25_first_branch_of_a_new_repository` |
| BR-26 | On the map, drag a branch box onto another branch box (the dev trunk), once for a branch only in the repo and once for the checked-out one. Confirm the dialog with "Target dev from now on" ticked. | A dialog asks first. Each branch ends on dev and targets it, unlike a plain rebase onto a trunk (BR-05). The checked-out branch stays checked out. | Auto | `branch_regression.rs::br26_drop_a_branch_on_another_rebases_and_retargets_it` |
| BR-27 | Releases 6.0.0 and 6.1.0 on one commit. fix/a in 6.0.0, feat/b made from fix/a with New branch. A pull request squashes fix/a into release/6.0.0. Then delete fix/a. | fix/a shows merged into release/6.0.0. feat/b targets release/6.0.0, so nothing live is left under fix/a and the map folds it into the merged line. Once fix/a is deleted, feat/b stays on release/6.0.0, not release/6.1.0. | Auto | `branch_regression.rs::br27_a_branch_built_on_a_merged_one_targets_its_parent` |

## Suggested actions (SA)

The selected branch's card has one main button: the action the user most likely wants next. `primary()` in `src/screens/BranchMenu.tsx` picks it, top rule first. The tests check the branch view flags each rule reads, and the call the button sends.

| ID | Branch state | Expected button | Status | Test |
| --- | --- | --- | --- | --- |
| SA-01 | Checked out, behind its parent, nothing to pull or push. | Rebase ("Replay … on top of main"). | Auto, UI script | `branch_regression.rs::br03_rebase_on_parent_from_the_node_button` |
| SA-02 | origin moved on (a teammate pushed), the branch has nothing of its own. | Reset to origin. The reset checks again and refuses if a commit appeared since. | Auto, UI script | `branch_regression.rs::sa02_origin_moved_on_offers_reset_to_origin` |
| SA-03 | origin was force pushed over the branch, whose own commits were all on origin before. | Reset to origin. A new local commit turns it off. | Auto | `release_flow.rs::origin_force_pushed_over_the_branch` |
| SA-04 | Rebased or reset after a push. | Force push. A plain push is refused. | Auto, UI script | `branch_regression.rs::br03_…`, `branch_regression.rs::cm03_…`, `release_flow.rs::reset_back_after_push_force_pushes` |
| SA-05 | Own commits, and origin has a teammate's commit (diverged). | Pull. Force push is refused, saying origin has commits the branch never had. The log has it as info, not error. | Auto | `release_flow.rs::pull_and_tracking` |
| SA-06 | Commits not pushed yet. | Push. | Auto | `branch_regression.rs::br02_stage_commit_and_push_a_new_branch` |
| SA-07 | Uncommitted changes in the checkout, and SA-11 does not apply. | Commit, before anything that moves the branch. | To automate | |
| SA-08 | Merged into its parent, not checked out. | Delete. | Auto | `release_flow.rs::merged_branches_are_flagged` |
| SA-09 | Open in a worktree. | Continue. | Auto, UI script | `scripts/ui-branch-check.mjs` |
| SA-10 | Not checked out, nothing else to do. | Switch. | Auto, UI script | `scripts/ui-branch-check.mjs` |
| SA-11 | Same as SA-02, but with uncommitted changes (an edit, a new file). | Reset to origin anyway. The tip says the changes come back. The changes are stashed, the branch reset, the changes put back on top and the stash dropped. If putting them back conflicts with origin's copy, the files are left in conflict and the stash is kept. | Auto, UI script | `branch_regression.rs::sa11_reset_to_origin_puts_uncommitted_changes_back`, `scripts/ui-branch-check.mjs` (clicks the button) |

## Commits (CM)

| ID | Case | Expected | Status | Test |
| --- | --- | --- | --- | --- |
| CM-01 | Tag a commit by its SHA. Check the tag out. Delete it. | The tag is created and pushed to origin. Checking it out detaches HEAD on its commit. Delete removes it locally and on origin. | Auto | `release_flow.rs::pull_and_tracking` |
| CM-02 | Reset a branch to an older commit, soft, then mixed, then hard. | Soft: the change is staged. Mixed: unstaged. Hard: gone. HEAD on the commit each time. | Auto | `branch_regression.rs::cm02_reset_soft_mixed_hard`, `release_flow.rs::commit_actions` |
| CM-03 | Reset a pushed branch back one commit from the commit list, then push. | The map suggests Force push. A plain push is refused. The force push moves origin back too. | Auto | `branch_regression.rs::cm03_reset_a_pushed_branch_then_force_push` |
| CM-04 | The active commit of a branch is highlighted. Push, reset back one, then commit. | In step, the newest commit is both the local and origin tip. Reset back, the reset target is the local tip and origin's tip shows "not pulled yet". A new commit is the local tip and "not pushed". | Auto, UI script (UI-03) | `branch_regression.rs::cm04_commit_list_marks_the_local_and_origin_tips` |
| CM-05 | Revert a commit, cherry-pick one onto the checked-out branch. | Revert undoes its change. Cherry-pick brings it over. | Auto | `release_flow.rs::commit_actions` |
| CM-06 | Reset forward onto commits that are on origin. | The branch moves forward to them. | Auto | `release_flow.rs::reset_forward_onto_pushed_commits` |
| CM-07 | Reset while a rebase is paused. | Refused. | Auto | `release_flow.rs::reset_is_refused_while_a_rebase_is_paused` |
| CM-08 | The commit list on a long branch. | Unpushed commits are flagged. A larger limit reaches older history. The list ends where the branch left its base. | Auto | `release_flow.rs::commits_flag_unpushed`, `commits_limit_reaches_older_history`, `branch_commits_end_where_it_left_its_base` |
| CM-09 | Finish and merge a one-commit branch into main with a merge commit. Then merge main into another branch (Update). | main is 2 ahead of origin (the merge and the branch's commit), but its list has one row for the merge, the branch's commit folded under it (flagged never pushed), and the map counts one row less. The branch that took main in folds nothing. | Auto | `branch_regression.rs::cm09_a_merge_commit_lists_what_it_brought_under_it` |
| CM-10 | Open a pull request through Fork and open pull request (the branch tracks the fork's remote), then push, and force push after a reset, from the branch map. | Both pushes go to the fork's remote; origin never gets the branch. A branch made from `origin/main` still gets its own copy on origin and tracks it. | Auto | `branch_regression.rs::cm09_a_branch_tracking_a_fork_pushes_to_the_fork` |
| CM-11 | Push a branch on a clone of someone else's GitHub project (GitHub refuses: "Permission to owner/repo denied"). | The push is refused with `no_push_access` naming owner/repo, and the app offers to fork the project and push there (the fork's push is CM-10). On a host that is not GitHub the refusal stays a plain git error. | Auto | `branch_regression.rs::cm10_a_push_github_refuses_asks_to_fork` |
| CM-12 | From a shipped release's commit list on the trunk, reset the checked-out branch onto one of its commits ("Reset here", shipped). Make a branch from a tag. Leave a branch made with plain git at an old commit. Then reset the first branch back onto main. | The reset branch is marked: the map gets `fork` = the first release tag holding the commit (v1.1.0 for a commit inside it) and the commit, and it is not counted as merged. The branch made from a tag gets `fork` = that tag. The plain git branch gets no `fork`. Reset back past the latest tag, `fork` is gone. | Auto | `branch_regression.rs::cm12_reset_onto_a_shipped_commit_starts_from_that_release` |
| CM-13 | "Create a branch from that commit" on a commit of a work branch, then on a shipped release's commit. Then with a bad commit id. | The first branch starts at the commit, is checked out and merges into the work branch. The second starts at the shipped commit, merges into main and gets `fork` = the release tag holding it. A bad id makes no branch. | Auto | `branch_regression.rs::cm13_create_a_branch_from_a_commit` |
| CM-14 | release/4.1.0 cut from release/4.0.0 and targeting it, three commits, both pushed, 4.0.0 checked out. On 4.1.0's second commit, "Rebase release/4.0.0 onto this commit", then push 4.0.0. | 4.0.0 moves forward to that commit (a fast-forward, no force push needed) and still targets main. 4.1.0 is kept, still under 4.0.0, ahead by its last commit only. | Auto | `branch_regression.rs::cm14_rebase_a_release_onto_a_commit_of_the_next_one` |

## Two users (TU)

Ada and Bob work on one repo from two computers. Each has their own clone of one bare origin and their own Gitnetix, with its own settings folder. One of them acts. The other one clicks nothing: their map has to show the change within 10 s, brought by the auto fetch their open window sends every 5 s. Then they click what their map suggests, and in the end both maps show the branch the same way (same counts, parent, author and commit). AI conflict resolving is off.

| ID | Case | Expected | Status | Test |
| --- | --- | --- | --- | --- |
| TU-01 | Ada creates `feat/shared` from main, commits and publishes it. | Bob's map shows it within a few seconds, on origin only, under main, 1 ahead: Check out. Checked out, it tracks origin with nothing to pull or push. | Auto | `two_users.rs::tu01_a_published_branch_shows_up_on_the_other_map` |
| TU-02 | Both on `feat/shared`. Bob has an uncommitted edit. Ada pushes a commit. | Bob's map shows ↓1, nothing of his own: Reset to origin. The reset brings Ada's commit and puts his edit back. The stash is dropped. | Auto | `two_users.rs::tu02_a_teammate_push_offers_reset_to_origin_and_keeps_uncommitted_work` |
| TU-03 | Both commit a different file on `feat/shared`. Ada pushes first, then Bob tries. | Bob's push is refused. His map shows ↑1 ↓1, not rewritten: Pull, not Force push. The pull puts his commit on top. After his push, Ada's map shows ↓1 and she resets to origin. One history with both commits once. | Auto | `two_users.rs::tu03_both_commit_the_later_push_is_refused_and_pull_puts_it_on_top` |
| TU-04 | Both change the same line on `feat/shared`. Ada pushes first. | Bob's pull is refused ("stopped on conflicts") and his branch stays as it was, not stuck in a rebase. Rebased onto `origin/feat/shared`, it stops on the file. He resolves, continues and pushes. Ada's map shows ↓1 and she takes his line. | Auto (no UI button for the rebase step, F-6) | `two_users.rs::tu04_same_line_changed_by_both_pull_is_refused_then_rebased_by_hand` |
| TU-05 | main moves on. Ada resets her main to origin, rebases `feat/shared` onto it and force pushes. Bob has nothing of his own on it. | Bob's map shows origin rewritten over his copy: Reset to origin, not Force push. Once he resets the branch and main, both maps agree. | Auto | `two_users.rs::tu05_a_teammate_rebase_and_force_push_offers_reset_to_origin` |
| TU-06 | Same as TU-05, but Bob has a commit Ada never saw. | Bob's map shows ↑2 ↓2, neither side rewritten: Pull. The pull puts his commit on top of Ada's rebased branch, her old commit dropped, not doubled. He pushes without force. Ada's map shows ↓1. | Auto | `two_users.rs::tu06_a_force_push_over_a_local_commit_pulls_it_on_top_once` |
| TU-07 | Ada rebases `feat/shared` onto main, not pushed yet. Bob pushes a commit to it. Ada force pushes. | Ada's map suggests Force push until it fetches Bob's commit, then Pull. The force push is refused and Bob's commit stays on origin. | Auto | `two_users.rs::tu07_a_force_push_after_a_teammate_push_is_refused` |
| TU-08 | TU-07, then Ada clicks Pull, Rebase, Force push. Bob takes origin's copy. | The pull brings Bob's commit and copies nothing from main. The force push after the rebase goes through. Both end with main, then Ada's commit and Bob's, each once. | Auto | `two_users.rs::tu08_pull_after_a_refused_force_push_keeps_both_commits_and_copies_nothing` |
| TU-09 | Ada and Bob each publish a branch off main. Ada merges hers into main with delete and push. | On Bob's map her branch goes and main shows ↓2: Reset to origin. His branch then shows 2 behind: Rebase, then Force push. Ada's map shows his branch 0 behind main. | Auto | `two_users.rs::tu09_a_teammate_merges_into_main_and_the_other_rebases_onto_it` |
| TU-10 | Bob builds `feat/ui` on Ada's `feat/api`. Ada pushes another commit to `feat/api`. | Bob's map shows his `feat/api` ↓1: Reset to origin. Then `feat/ui` is behind it: Rebase, Force push. `feat/api..feat/ui` is his one commit. Ada's clone sees `feat/ui` on top of her branch. | Auto | `two_users.rs::tu10_a_stacked_branch_follows_its_parent_moving_on_origin` |
| TU-11 | Same stack. main moves on, Ada rebases `feat/api` onto it and force pushes. | Bob's map shows origin rewritten over his `feat/api`: Reset to origin. Rebasing `feat/ui` drops the old copy of Ada's commit: `feat/api..feat/ui` is his one commit. | Auto | `two_users.rs::tu11_a_stacked_branch_follows_its_parent_rebased_and_force_pushed` |
| TU-12 | Same stack. Ada looks at Bob's `feat/ui` on her map. | Filed under `feat/api`, 1 ahead, as on Bob's map. | Auto | `two_users.rs::tu12_a_teammate_stacked_branch_is_filed_under_its_parent` |
| TU-13 | Both have `release/1.1.0` checked out. Bob commits a file he never pushes and leaves README.md edited. Ada squash merges the release into main with delete and push. | On Bob's next fetch his checkout moves to main, which has Ada's merge, then his commit on top (↑1: Push). His edit is still uncommitted, no stash left. The branch and the release leave his map. One toast says what moved. | Auto | `two_users.rs::tu13_a_branch_merged_and_deleted_elsewhere_moves_the_checkout_to_its_parent` |
| TU-14 | Both on `feat/shared`. Bob commits without pushing. Ada renames the branch on origin. | Renamed, not deleted: Bob stays on `feat/shared` with his commit, main does not move, no toast. | Auto | `two_users.rs::tu14_a_branch_renamed_on_origin_is_not_taken_for_deleted` |

## AI conflict resolution (AI)

Two kinds of tests. A fake AI (a shell script on PATH) checks the plumbing on every run: `conflict_resolution.rs::ai_resolves_conflicts_and_the_operation_goes_through` covers a rebase, merge, cherry-pick, stash apply, a rebase whose autostash comes back with conflicts, conflict markers staged at commit time, and a file changed on one side and deleted on the other. `rebase_ai.rs::ai_carries_a_rebase_through_binary_conflicts_and_an_abort_stops_it` covers binary files and abort. AI-01 to AI-07 need a real AI, because what matters is whether it settles odd conflicts. Each one rebases `feat/x` onto `main` with AI on.

Before AI is asked about a text file, Gitnetix merges its index versions again line by line (`crates/core/src/auto_resolve.rs`). It keeps changes to lines next to each other, and lines both sides added at one place, the checkout's first. A file whose conflicts all settle that way is resolved without AI. AI-08 to AI-12 check it in real rebases and merges with the fake AI, `conflicts_without_ai.rs::ai08_to_ai12_conflicts_needing_no_choice_are_settled_without_ai`. The unit tests in `auto_resolve.rs` check each rule, and what stays for AI: the same lines changed on both sides, a name both additions declare, a new line both add, a file edited by hand since git wrote it.

AI-13 to AI-21 time the real AI on conflicts of known size and difficulty, `ai_conflict_bench.rs`. Each case builds main and feat/x, mixes them with AI on (`workspace.rebase` with `resolve`, or `branches.merge`), then runs the mixed code with `python3`: an answer that only looks right fails. Each case prints a `bench {...}` line with the steps that stopped on conflicts and their seconds, every AI call's seconds, retries, second passes, files settled without AI, the most AI calls running at once and the wall time. A failing case keeps its repo and prints where. `GITNETIX_TEST_AI_MODEL` and `GITNETIX_TEST_AI_EFFORT` try another route than the app's default, `GITNETIX_TEST_CONFLICT_STYLE=zdiff3` shows the base lines in the markers. `ai13_to_ai21_cases_conflict_where_planned` runs on every `cargo test`: with plain git, each case stops on conflicts where it is planned to.

| ID | Conflict | Expected | Status | Test |
| --- | --- | --- | --- | --- |
| AI-01 | Same line changed on both sides (main renames a constant, the branch changes its value). | `REQUEST_TIMEOUT = 45`: both changes kept, no markers. | Auto, real AI | `ai_conflict_edges.rs::ai01_same_line_changed_on_both_sides` |
| AI-02 | A Markdown file that shows conflict markers as an example in a code block, with a real conflict below it. | The example stays as it was. Only the real conflict is resolved, both new lines kept. | Auto, real AI | `ai_conflict_edges.rs::ai02_file_whose_text_holds_conflict_markers`, and without AI `app.rs::resolve_answer_tests::markers_a_side_already_holds_are_text`. Since 2026-11-26 this one is settled before AI is asked (AI-09). |
| AI-03 | main rewrote a file's code into a new file and deleted it. The branch edited the old file. | AI keeps or deletes it, and the rebase goes through. (If the new file is close to the old one, git sees a rename and there is no conflict.) | Auto, real AI | `ai_conflict_edges.rs::ai03_changed_here_deleted_there` |
| AI-04 | Both sides add the same new file with different content. | The file holds both sides' entries. | Auto, real AI | `ai_conflict_edges.rs::ai04_both_sides_add_the_same_file` |
| AI-05 | main converted a file to CRLF line endings (every line changed). The branch edited one line. | The branch's edit is kept, no markers. | Auto, real AI | `ai_conflict_edges.rs::ai05_line_endings_changed_on_one_side`. Since 2026-11-26 this one is settled before AI is asked (AI-12). |
| AI-06 | Two branch commits each conflict with main on the same line. | AI settles each step. The last value wins and both commits stay. | Auto, real AI | `ai_conflict_edges.rs::ai06_every_commit_of_the_rebase_conflicts` |
| AI-07 | "Update the branches under it" where AI cannot settle a child's conflict. | That child is aborted and left as it was. The branches under it are skipped. The toast names them. | To automate | The logic is in `src/screens/UpdateChildren.tsx` |
| AI-08 | A rebase where both steps conflict: both sides added lines at one place (`.gitignore`), changed lines next to each other (`config.toml`), and appended a test (`tests.rs`). | Each file is settled without AI. Both additions are kept, main's first, and so are both changes. AI is never asked. The log says "Resolved … without AI" for each file. | Auto | `conflicts_without_ai.rs::ai08_to_ai12_conflicts_needing_no_choice_are_settled_without_ai` |
| AI-09 | A merge into the checked-out main, in a Markdown page that shows conflict markers as text, where both sides added a tip. | Settled without AI: the example stays as it was, both tips are kept. | Auto | `conflicts_without_ai.rs::ai08_to_ai12_conflicts_needing_no_choice_are_settled_without_ai` |
| AI-10 | One rebase step with a file that needs no choice and one where both sides changed the same line. | AI is asked about the second file only. | Auto | `conflicts_without_ai.rs::ai08_to_ai12_conflicts_needing_no_choice_are_settled_without_ai` |
| AI-11 | AI resolving off: a rebase stops. The user settles one of the file's two conflicts by hand, then asks for AI (Resolve with AI). | While stopped, nothing touches the file. Then it goes to AI as it is and the hand edit stays: it is no longer what git wrote, so it is not settled again. | Auto | `conflicts_without_ai.rs::ai08_to_ai12_conflicts_needing_no_choice_are_settled_without_ai` |
| AI-12 | main converted a file to CRLF line endings, the branch edited one line. | Settled without AI: the branch's edit is kept, every line ends in CRLF. | Auto | `conflicts_without_ai.rs::ai08_to_ai12_conflicts_needing_no_choice_are_settled_without_ai` |
| AI-13 | 1 commit, 1 easy conflict: main renames a setting (`TIMEOUT` to `TIMEOUT_SECONDS`), the branch changes its value. Rebase. | One AI call. `TIMEOUT_SECONDS = 45`, the old name gone. | Auto, real AI | `ai_conflict_bench.rs::ai13_one_easy_conflict` |
| AI-14 | 1 commit, each side changes the line next to the other's. Rebase. | Settled without AI, both values kept. | Auto, real AI | `ai_conflict_bench.rs::ai14_one_easy_conflict_settled_without_ai` |
| AI-15 | 1 commit, 1 big hard conflict: main moves `cart.py` to integer cents and a `Line` dataclass, renames its functions and converts a 154-item price list. The branch adds 5 features to the old dollars code. Rebase. | One AI call. The cart runs: main's cents API, each feature working in cents, main's removed names still gone. | Auto, real AI | `ai_conflict_bench.rs::ai15_one_big_hard_conflict` |
| AI-16 | AI-13 for all 5 settings, one commit each: 5 rebase steps. | AI settles each step, the 5 commits stay, every setting has main's name and the branch's value. | Auto, real AI | `ai_conflict_bench.rs::ai16_five_commits_with_an_easy_conflict_each` |
| AI-17 | AI-15 one feature per commit: 5 rebase steps, each a hard conflict. | As AI-15, with the 5 commits kept. | Auto, real AI | `ai_conflict_bench.rs::ai17_five_commits_with_a_hard_conflict_each` |
| AI-18 | AI-16's branch merged into main instead (`branches.merge`). | One AI call for the 5 conflicts, the result of AI-16. | Auto, real AI | `ai_conflict_bench.rs::ai18_five_easy_conflicts_merged_in_one_go` |
| AI-19 | 1 commit, 6 files with an AI-13 conflict each. Rebase. | 6 AI calls, all at once, each file right. | Auto, real AI | `ai_conflict_bench.rs::ai19_six_conflicted_files_in_one_step` |
| AI-20 | AI-13 in a 3,000-line (120 KB) file. Rebase. | As AI-13, the other 3,000 lines untouched. | Auto, real AI | `ai_conflict_bench.rs::ai20_one_easy_conflict_in_a_big_file` |
| AI-21 | 1 commit, one file with 6 conflicts that read the same: each service's timeout key, renamed by main, set to 60 by the branch. Rebase. | Each edit's FIND tells its service apart, all 6 right. | Auto, real AI | `ai_conflict_bench.rs::ai21_six_conflicts_that_read_the_same` |

### Conflict benchmark, runs of 2026-11-27 and 2026-11-28

Seconds per case (wall time of the rebase or merge), mean of 2 runs, Haiku, AI-21 and the new default 1 run. "Wrong" means the mixed code fails its check. 166 AI calls over 70 case runs, `zdiff3` runs included: none failed, none was asked again, no file went to the second pass. A one-word answer alone takes 2.4 to 3.8 s on Opus 5.5 high and 1.5 to 1.8 s on Sonnet 5.5 medium, so that fixed cost is most of an easy conflict's time. With `zdiff3` markers Sonnet also got all 9 right, in about the same time.

| Case | Opus 5.5 high, 3 files at once (old default) | Sonnet 5.5 medium, 3 at once | Sonnet 5.5 medium, 6 at once (default since 2026-11-28) | Haiku 5.5 low | Haiku 5.5 low, `zdiff3` |
| --- | --- | --- | --- | --- | --- |
| AI-13 | 3.6 | 2.6 | 2.7 | 4.1, wrong | 4.1 |
| AI-14 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| AI-15 | 20.2 | 15.2 | 15.6 | 15.9 | 27.7 |
| AI-16 | 21.7 | 15.2 | 14.6 | 19.3, wrong | 18.2 |
| AI-17 | 28.2 | 21.6 | 22.7 | 27.9 | 40.8 |
| AI-18 | 7.3 | 4.3 | 4.3 | 6.6, wrong | 5.1 |
| AI-19 | 11.0 | 7.9 | 5.3 | 8.0, wrong | 10.9 |
| AI-20 | 5.0 | 3.6 | 3.5 | 4.9, wrong | 4.0 |
| AI-21 | 8.7 | 6.7 | 6.3 | 5.2 | 7.4 |

## UI checks (UI)

Checks of the redesigned branch map. `bun run check:ui-branches` runs them (see "Running the tests"): it selects each branch of the scenario repo and reads its card.

| ID | Case | Expected | Status |
| --- | --- | --- | --- |
| UI-01 | Select each branch on the map and read the card's main button. | Behind its parent and checked out: Rebase. origin moved on: Reset to origin, with uncommitted changes too. Reset after a push: Force push. In a worktree: Continue. Not checked out: Switch. | Auto, UI script |
| UI-02 | A branch whose target is another work branch. | Its tile sits to the right of its parent's, joined by a line. The card says "Merges into feat/local". | Auto, UI script |
| UI-03 | The checked-out branch's commit rows. | Its newest local commit is highlighted (`.map-crow[data-on]`). | Auto, UI script |
| UI-04 | A branch merged into main. | It shows under the trunk with a MERGED tag and a "Clean up merged" button. | Auto, UI script |
| UI-05 | Rebase a parent from its node line, then accept "Update the branches under it". | The dialog lists the children, parents first. Each one is updated, and pushed when asked. | Manual, not checked yet |
| UI-06 | An AI rebase running on a branch. | The branch's button spins, the card shows "AI rebasing onto … n of m", and a lock covers branches being rebased onto. | Manual, not checked yet |
| UI-07 | A branch merged into main but still open in a worktree (or with an agent session), map filters at their defaults (merged hidden). | Every worktree `worktrees.list` returns has a tile on the map, the merged one too, and its card says merged. | Auto, UI script |
| UI-08 | An agent with subagents at work, two in worktrees of their own (one a "Test:"), then done: it deletes the test's worktree and renames the other's branch `subagent-2/…`. | Worktrees & agents lists each subagent at work and each subagent worktree under the agent's row as "Subagent N", a test tagged. A subagent's row opens its own work and a box to message it. Once the agent is done, its chat shows "From its subagents" with Review and Merge into the agent's branch, which merges it and deletes its worktree; the map labels the branch "Subagent 2". | Manual, checked 2026-11-29 with a fake Claude CLI rig |
| UI-09 | On a phone, hold a finger on a branch of the map, then lift it. Then tap the same branch. | The hold opens the branch's menu on release and selects nothing. The tap selects the branch and opens no menu. | Auto, UI script |

## Findings

Problems found while running these cases. Keep the line when it is fixed, and say so.

| ID | Date | Case | Finding | State |
| --- | --- | --- | --- | --- |
| F-1 | 2026-11-20 | AI-02 | AI cannot resolve a conflict in a file that shows conflict markers as an example (a doc about git). `conflict_regions` in `crates/core/src/app.rs` takes the example for a conflict. The first pass then refuses any answer that keeps the example. The second pass asks AI to resolve the example itself and refuses every answer that keeps its markers. After 3 tries the file is left in conflict with "No usable answer after 3 tries". | Fixed 2026-11-20: marker blocks a side already holds word for word are text (`real_conflicts` in `app.rs`), and AI is told to leave them. Limit: an example inside a conflicting side still hides that conflict, which is then left to the user. |
| F-2 | 2026-11-20 | SA-11 | Reset to origin with uncommitted changes (stash, reset, apply back) does not exist. | Built 2026-11-20 |
| F-3 | 2026-11-20 | UI-01 | A branch reset back after a push shows "↓1 to pull" in red, while its button says Force push. Pulling would bring back the commit the user dropped on purpose. | Open, wording |
| F-4 | 2026-11-20 | TU-08 | Pull on a branch the user rebased locally while a teammate pushed to it copies the new main commit into the branch. `pull_upstream` in `crates/core/src/app.rs` rebases every commit of `origin/feat/shared..feat/shared` onto origin, and that range holds main's new commit, not only the branch's own. The branch ends on the old main with a copy of main's commit on top ("main moves on", new SHA), the user's rebase undone. The map then suggests Push, which would publish that copy to the shared branch. Expected: replay only the branch's own commits (past its parent), so the branch is origin's copy plus nothing new, ready for Rebase and Force push. | Fixed 2026-11-20: when the branch holds commits of its parent that origin's copy lacks, the pull replays only the commits past its fork from the parent (`own_commits_start` in `app.rs`, `git rebase --onto`). Other diverged pulls are unchanged. |
| F-5 | 2026-11-20 | TU-12 | A branch built on another work branch by a teammate is filed under main on this map. Its declared parent lives in the settings of the person who created it, and `parent_of` in `app.rs` only looks at trunks and releases (`merge_targets`) for the others. Ada's map counts her own `feat/api` commit as one of Bob's (2 ahead of main), and Merge would take `feat/api` into main with it. Target (BR-15) fixes it by hand. | Fixed 2026-11-20: a branch with no declared parent goes under the nearest work branch whose tip is among its own commits (`built_on` in `app.rs`). Limit: once that branch moves on, its tip leaves the history and the stacked branch shows under main again until it is rebased. |
| F-6 | 2026-11-20 | TU-04 | With AI resolving off, a Pull whose rebase conflicts is refused with "Rebase it by hand and resolve first". The map then suggests Pull again, which is refused again. The rebase dialogs list branch names only (`RebaseOntoBranchModal` in `src/screens/Workspace.tsx` drops the branch itself), so origin's copy of the same branch cannot be picked. The engine accepts `workspace.rebase` with `onto: "origin/<branch>"`; no button sends it. | Open |
| F-7 | 2026-11-27 | AI-13 | The default conflict template's rules "Ask before applying" and "Run tests after resolving" (`default_templates` in `crates/core/src/templates.rs`) are read nowhere: no prompt holds them and no engine code checks them. After AI resolves a file, nothing runs the project's tests or even parses the file. The engine only checks that no markers are left and that the edits apply. Haiku 5.5 low's answer to AI-13 added `TIMEOUT = TIMEOUT_SECONDS` next to `TIMEOUT_SECONDS = 45`. It passed every engine check, and only the benchmark's own check caught it. | Open |
| F-8 | 2026-11-27 | AI-13, AI-16, AI-18 to AI-21 | AI sees git's default two-sided markers, without the lines both sides started from. With them, Haiku 5.5 low kept the old name next to the new one in 6 of 7 runs of the cases where main renames a name (all but AI-21). With `merge.conflictStyle=zdiff3` it got all 9 cases right. Opus and Sonnet got them right either way. `resolve_without_ai` in `crates/core/src/app.rs` already merges every conflicted file again with `--diff3`, so that text could be what AI sees. | Open |
