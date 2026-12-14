# pr-dashboard

A local dashboard of your GitHub pull requests across every account `gh` is signed in to. For each pull request
it shows the review decision and reviewers, CI (failed, running, cancelled, passed, with links to each check),
comments, unresolved review threads, the next step it needs (fix CI, resolve threads, wait for review, merge it…),
and the PR it is stacked on. An overview sums up what needs you, and groups follow one change across
repositories until it ships.

## Run it

`prm` runs the newest [release](https://github.com/shivamdevs/pr-dashboard/releases) in the background with
alm's `serve`: alm clones this repo, checks out the release's tag, and keeps it running. Needs
[alm](https://github.com/shivamdevs/alm), bun, gh and jq.

The script is [`scripts/prm.sh`](scripts/prm.sh). alm runs it through a symlink, so this file is the one to edit:

```bash
ln -s "$PWD/scripts/prm.sh" ~/.config/alm/scripts/prm.sh
```

Then:

```bash
prm up        # start the newest release → http://localhost:4280 (and https://pr.git)
prm update    # move to the newest release and restart
prm open      # start it if needed and open it
prm down      # stop it
prm status    # running? which version, and what it tracks
prm version
prm logs -f
```

Under the hood that's `alm serve start github.com/shivamdevs/pr-dashboard@release:latest --name prm --port 4280`,
and `alm serve pull prm` to update. `PRM_SOURCE` runs something else: `PRM_SOURCE=. prm up` runs this checkout
while you work on it (`prm restart` after changes), and `PRM_SOURCE=github.com/shivamdevs/pr-dashboard@v0.1.0`
pins a release. Running `prm up` without it switches back to the newest release.

Or by hand: `bun run dev` (live reload) or `bun run start`. `PORT` picks the port.

### Releasing

**Actions → Release → Run workflow**, then pick `patch`, `minor` or `major`; or push a `v*` tag. The workflow
checks the server and the page build, tags the commit and publishes a GitHub release with generated notes.
Then `prm update` picks it up. The sidebar shows the version that's running.

## Using it

Each view has its own address, so a reload or a shared link opens the same thing:

| Path | What it shows |
| --- | --- |
| `/` | **Overview**: what needs you, reviews you're asked for, what's waiting on others, merged this week, where your PRs stand by next step, groups in progress, and each repository at a glance. Every number links to the list behind it. |
| `/prs?…` | **Pull requests**, with the filters in the address. |
| `/groups` | **Groups**, plus suggested groups. |
| `/groups/<id>` | One group: progress, what's left, and its pull requests. |
| `/repos` | The tracked **repositories**, which account reads each, adding and removing them. |

- **Pull requests**: **Mine** lists those opened by any of your signed-in accounts; **Everyone** lists all of
  them. **Filters** hides drafts or bots, and narrows by CI, review, last update, next step, repository, author
  and label. The filters in force show as chips you can remove one by one. The list can be grouped by
  repository, group or next step, and sorted by **Needs attention** (blocked first: conflicts and failing CI,
  then requested changes, open threads, and so on), last update, age, number or size. The tiles count what's
  shown and narrow the list when clicked.
- **Filters persist**: they live in the address, and the last ones used are saved in the browser, so `/prs`
  opens as you left it. Hiding drafts or bots applies to the overview too.
- **Groups** follow one change across repositories, like an API PR, the web PR that uses it and the docs PR.
  Add PRs with **Add to group** in a row's **⋯** menu, by ticking several rows (the box before each title) and
  using the bar that appears, or by pasting links on the group's page; merged and closed PRs can be added too.
  A group shows how many have merged, what each open PR needs next, and copies as a Markdown checklist.
  **Suggested** groups come from open PRs in different repositories that share a branch name or a ticket key
  like `ABC-123`. Groups can be archived, or deleted after a confirmation (with Undo). They're kept in the
  same `state.json` as the tracked repositories.
- Titles, numbers, branches, authors, reviewers, labels and stacked parents link to GitHub. The **⋯** on a row
  opens the PR, its files, checks or commits, and copies its link, a Markdown link, `owner/repo#number`, the
  branch name or a `gh pr checkout` command. Where the browser can't write the clipboard (an app's built-in
  browser), the text comes up selected for ⌘C.
- Click a pull request's CI, or the arrow at the end of its row, for its checks, reviews, links and copy buttons.
  Only the latest run of each check counts: older runs on the same commit (re-runs, cancelled duplicates) are
  left out, so a check that failed and then passed shows as passing.
- Icons carry tooltips, and the **?** next to a heading or number explains it.
- Below 1000 px wide (e.g. a side pane) the sidebar folds to icons; the arrow at its foot folds it at any width.
  When the list is narrow, each row's status sits under its title.
- Keys: `/` searches, `r` refreshes, `g` then `o`, `p`, `g` or `r` opens the overview, pull requests, groups or
  repositories. The page refreshes itself every two minutes while it's open.

## How it works

- `src/github.ts` reads the accounts from `gh auth status` and each account's token from `gh auth token`. The
  tokens stay in the server process: they never reach the page or a log.
- `src/prs.ts` asks GitHub's GraphQL search for the pull requests in the tracked repositories, up to 12
  repositories per query, and reduces each one to what the page shows. Groups' PRs are looked up by number
  (any state, any repository a signed-in account can read), 30 per query.
- `src/server.ts` serves the page and a small JSON API on `127.0.0.1` only. It answers from its cache at once
  and refreshes behind it, warms the open views at start, and the page keeps the last answer per view in the
  browser, so it paints before GitHub answers. It answers only requests addressed
  to localhost, and takes changes only from its own page (same origin, JSON body), so other sites open in the
  browser can't read or change anything through it.
- The tracked repositories and the groups are kept in `~/.config/pr-dashboard/state.json` (`$PRDASH_HOME`
  moves it).
- `src/web/` is the page: plain TypeScript and CSS, bundled by Bun, with no dependencies. `app.ts` is the shell
  and router; `pages/` holds one module per view; `data.ts` loads and caches; `filters.ts` reads and writes the
  list's filters; `rows.ts` draws a pull request; `groupui.ts` has the group dialogs.
